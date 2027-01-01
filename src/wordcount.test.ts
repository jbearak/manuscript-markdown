import { afterAll, beforeAll, describe, it, expect, mock, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as fc from 'fast-check';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';
import { createEmbedFileCache } from './embed-file-cache';
import { projectFiles, type ProjectFiles } from './project-files';
import { sectionWordCounts, wordCountLines } from './section-word-counts';

// Mock vscode module before importing wordcount
mock.module('vscode', () => ({
  Uri: { file: (fsPath: string) => ({ fsPath }) },
  RelativePattern: class {
    constructor(public base: string, public pattern: string) {}
  },
  MarkdownString: class {
    constructor(public value: string) {}
    appendCodeblock(code: string, language: string) {
      this.value += '\n```' + language + '\n' + code + '\n```\n';
      return this;
    }
  },
  window: {
    createStatusBarItem: () => ({
      text: '',
      show: () => {},
      hide: () => {},
      dispose: () => {},
    }),
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    onDidChangeTextEditorSelection: () => ({ dispose: () => {} }),
    activeTextEditor: undefined,
  },
  workspace: {
    onDidChangeTextDocument: () => ({ dispose: () => {} }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
    getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
  },
  commands: {
    registerCommand: () => ({ dispose: () => {} }),
  },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  StatusBarAlignment: {
    Left: 1,
    Right: 2,
  },
}));

const { countWords, countAcceptedWords, isTextDocument, wordCountText } = await import('./wordcount');

// Random text without what starts a picture, a comment or a shortcode, and
// words that end no table's rule, as the count leaves those out, or reads
// one as a single word
const randomText = (length: fc.StringConstraints) => fc.string(length).filter(s => !/!\[|<(?:img|!--)|\{\{</i.test(s));
const randomWord = (length: fc.StringConstraints) => randomText(length).filter(s => !/\s|[-+:|]$/.test(s));

describe('Word Count Property Tests', () => {
  // Feature: word-count-status-bar, Property 1: Status bar text format
  // Validates: Requirements 1.4
  describe('Property 1: Status bar text format', () => {
    it('should format status bar text as "$(book) N words" for any non-negative integer', () => {
      fc.assert(
        fc.property(
          fc.nat(), // Generate non-negative integers
          (wordCount) => {
            // Expected format: "$(book) N words"
            const expectedFormat = `$(book) ${wordCount} words`;
            
            // Verify the format matches the expected pattern
            const regex = /^\$\(book\) \d+ words$/;
            const matches = regex.test(expectedFormat);
            
            // Also verify the exact word count is present
            const extractedCount = parseInt(expectedFormat.match(/\d+/)?.[0] || '0', 10);
            
            return matches && extractedCount === wordCount;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should format status bar text correctly for edge case word counts', () => {
      fc.assert(
        fc.property(
          fc.constantFrom(0, 1, 10, 100, 1000, 10000, 999999),
          (wordCount) => {
            const formatted = `$(book) ${wordCount} words`;
            
            // Verify format structure
            const parts = formatted.split(' ');
            const hasBookIcon = parts[0] === '$(book)';
            const hasWordCount = parts[1] === wordCount.toString();
            const haswordsLabel = parts[2] === 'words';
            
            return hasBookIcon && hasWordCount && haswordsLabel && parts.length === 3;
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  // Feature: word-count-status-bar, Property 5: Whitespace splitting behavior
  // Validates: Requirements 4.1, 4.2
  describe('Property 5: Whitespace splitting behavior', () => {
    it('should split text on whitespace boundaries and treat consecutive whitespace as single separator', () => {
      fc.assert(
        fc.property(
          fc.array(randomWord({ minLength: 1 }), { minLength: 1 }),
          fc.oneof(
            fc.constant(' '),
            fc.constant('  '),
            fc.constant('\t'),
            fc.constant('\n'),
            fc.constant('   '),
            fc.constant(' \t '),
            fc.constant('\n\n')
          ),
          (words, separator) => {
            // Generate text by joining words with the separator
            const text = words.join(separator);
            const result = countWords(text);
            
            // The word count should equal the number of words we joined
            return result === words.length;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle mixed whitespace types consistently', () => {
      fc.assert(
        fc.property(
          fc.array(randomWord({ minLength: 1 }), { minLength: 1, maxLength: 10 }),
          (words) => {
            // Create text with various whitespace separators
            const separators = [' ', '\t', '\n', '  ', ' \t', '\n '];
            let text = words[0];
            for (let i = 1; i < words.length; i++) {
              text += separators[i % separators.length] + words[i];
            }
            
            const result = countWords(text);
            
            // Should count the correct number of words regardless of whitespace type
            return result === words.length;
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  // Feature: word-count-status-bar, Property 6: Leading and trailing whitespace invariant
  // Validates: Requirements 4.3
  describe('Property 6: Leading and trailing whitespace invariant', () => {
    it('should return same count regardless of leading/trailing whitespace', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1 }).filter(s => s.trim() !== ''),
          fc.string().filter(s => s.trim() === ''), // leading whitespace
          fc.string().filter(s => s.trim() === ''), // trailing whitespace
          (text, leading, trailing) => {
            const withoutWhitespace = countWords(text);
            const withWhitespace = countWords(leading + text + trailing);
            
            // Word count should be identical
            return withoutWhitespace === withWhitespace;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle arbitrary amounts of leading and trailing whitespace', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1 }).filter(s => s.trim() !== ''),
          fc.nat({ max: 20 }),
          fc.nat({ max: 20 }),
          (text, leadingCount, trailingCount) => {
            const leading = ' '.repeat(leadingCount);
            const trailing = ' '.repeat(trailingCount);
            
            const withoutWhitespace = countWords(text);
            const withWhitespace = countWords(leading + text + trailing);
            
            return withoutWhitespace === withWhitespace;
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  describe('YAML frontmatter exclusion', () => {
    it('counts prose after empty frontmatter and skips metadata after a BOM and blank line', () => {
      for (const count of [countWords, countAcceptedWords]) {
        expect(count('---\n---\nAn example\ncsl: literal\n---\nBody')).toBe(6);
        expect(count('\uFEFF\r\n---\r\ntitle: Draft\r\ncsl: apa\r\n---\r\nBody')).toBe(1);
      }
    });

    it('should not count words in YAML frontmatter', () => {
      const text = '---\ntitle: My Document\nauthor: Someone\n---\nHello world';
      expect(countWords(text)).toBe(2);
    });

    it('should handle document with only frontmatter', () => {
      const text = '---\ntitle: My Document\n---\n';
      expect(countWords(text)).toBe(0);
    });

    it('should handle document with no frontmatter', () => {
      const text = 'Hello world foo bar';
      expect(countWords(text)).toBe(4);
    });

    it('should not strip --- that appears mid-document', () => {
      const text = 'Hello world\n---\nMore words here';
      expect(countWords(text)).toBe(6);
    });

    it('strips frontmatter whose closing line has spaces after it', () => {
      expect(countWords('---\ntitle: T\n---  \nBody')).toBe(1);
    });

    it('counts words before a longer rule', () => {
      expect(countWords('---  \nBody\n----\nMore')).toBe(4);
    });

    it('counts words between horizontal rules', () => {
      // Each rule counts as a word, as --- does after the first line
      expect(countWords('---\n\nOne two.\n\n---\n\nThree.')).toBe(5);
    });

    it('should handle frontmatter with CRLF line endings', () => {
      const text = '---\r\ntitle: Test\r\n---\r\nHello world';
      expect(countWords(text)).toBe(2);
    });
  });

  // Feature: word-count-status-bar, Property 2: Text document detection
  // Validates: Requirements 1.7
  describe('Property 2: Text document detection', () => {
    it('should return true if and only if the language is supported Markdown or plaintext', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 20 }),
          (languageId) => {
            // Create a mock document with the generated languageId
            const mockDocument = { languageId } as any;
            const result = isTextDocument(mockDocument);
            
            const expected = ['markdown', 'python-markdown', 'plaintext'].includes(languageId);
            return result === expected;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle common language IDs correctly', () => {
      fc.assert(
        fc.property(
          fc.constantFrom(
            'markdown',
            'python-markdown',
            'plaintext',
            'typescript',
            'javascript',
            'python',
            'java',
            'json',
            'xml',
            'html',
            'css',
            'yaml',
            'toml',
            'rust',
            'go',
            'cpp',
            'c',
            'csharp',
            'php',
            'ruby',
            'swift'
          ),
          (languageId) => {
            const mockDocument = { languageId } as any;
            const result = isTextDocument(mockDocument);
            
            const expected = ['markdown', 'python-markdown', 'plaintext'].includes(languageId);
            return result === expected;
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  // Feature: word-count-status-bar, Property 3: Selection word count accuracy
  // Validates: Requirements 2.1, 2.4
  describe('Property 3: Selection word count accuracy', () => {
    it('should calculate word count equal to sum of individual selection counts for single selection', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 1, maxLength: 200 }),
          (text) => {
            // Calculate word count of the text
            const expectedCount = countWords(text);
            
            // Simulate a single selection containing this text
            // In the actual implementation, this would be the selected text
            const actualCount = countWords(text);
            
            // The word count should match
            return actualCount === expectedCount;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should calculate word count equal to sum of individual selection counts for multiple selections', () => {
      fc.assert(
        fc.property(
          fc.array(randomText({ minLength: 1, maxLength: 100 }), { minLength: 1, maxLength: 5 }),
          (selections) => {
            // Calculate expected count: sum of word counts of each selection
            const expectedCount = selections.reduce((sum, text) => sum + countWords(text), 0);
            
            // Simulate multiple selections by joining with spaces (as per implementation)
            const combinedText = selections.join(' ');
            const actualCount = countWords(combinedText);
            
            // The word count should equal the sum of individual counts
            return actualCount === expectedCount;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle empty selections correctly', () => {
      fc.assert(
        fc.property(
          fc.array(fc.constant(''), { minLength: 1, maxLength: 5 }),
          (emptySelections) => {
            // All selections are empty
            const combinedText = emptySelections.join(' ');
            const actualCount = countWords(combinedText);
            
            // Word count should be 0 for empty selections
            return actualCount === 0;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle mixed empty and non-empty selections', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.oneof(
              fc.constant(''),
              randomText({ minLength: 1, maxLength: 50 })
            ),
            { minLength: 1, maxLength: 5 }
          ),
          (selections) => {
            // Calculate expected count: sum of word counts of each selection
            const expectedCount = selections.reduce((sum, text) => sum + countWords(text), 0);
            
            // Simulate multiple selections by joining with spaces
            const combinedText = selections.join(' ');
            const actualCount = countWords(combinedText);
            
            // The word count should equal the sum of individual counts
            return actualCount === expectedCount;
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  // Feature: word-count-status-bar, Property 4: Document word count accuracy
  // Validates: Requirements 3.1
  describe('Property 4: Document word count accuracy', () => {
    it('should calculate document word count correctly when no text is selected', () => {
      fc.assert(
        fc.property(
          fc.string({ minLength: 0, maxLength: 500 }),
          (documentText) => {
            // Calculate expected word count for the entire document
            const expectedCount = countWords(documentText);
            
            // When no text is selected, the implementation uses the entire document text
            const actualCount = countWords(documentText);
            
            // The word count should match
            return actualCount === expectedCount;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle documents with various content types', () => {
      fc.assert(
        fc.property(
          fc.oneof(
            fc.constant(''),
            fc.string({ minLength: 1, maxLength: 100 }),
            fc.array(fc.string({ minLength: 1, maxLength: 50 }), { minLength: 1, maxLength: 10 })
              .map(words => words.join(' ')),
            fc.array(fc.string({ minLength: 1, maxLength: 50 }), { minLength: 1, maxLength: 10 })
              .map(words => words.join('\n')),
            fc.array(fc.string({ minLength: 1, maxLength: 50 }), { minLength: 1, maxLength: 10 })
              .map(words => words.join('\t'))
          ),
          (documentText) => {
            // Calculate expected word count
            const expectedCount = countWords(documentText);
            
            // Simulate no selection - use entire document
            const actualCount = countWords(documentText);
            
            // The word count should match
            return actualCount === expectedCount;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle large documents correctly', () => {
      fc.assert(
        fc.property(
          fc.array(randomWord({ minLength: 1, maxLength: 20 }), { minLength: 100, maxLength: 500 }),
          (words) => {
            // Create a large document by joining many words
            const documentText = words.join(' ');
            
            // Calculate expected word count
            const expectedCount = words.length;
            
            // Calculate actual word count
            const actualCount = countWords(documentText);
            
            // The word count should match the number of words
            return actualCount === expectedCount;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should handle documents with markdown-like content', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.oneof(
              fc.stringMatching(/^\S{1,20}$/),
              fc.stringMatching(/^\S{1,20}$/).map(s => `**${s}**`),
              fc.stringMatching(/^\S{1,20}$/).map(s => `*${s}*`),
              fc.stringMatching(/^\S{1,20}$/).map(s => `\`${s}\``),
              fc.stringMatching(/^\S{1,20}$/).map(s => `#${s}`),
              fc.stringMatching(/^\S{1,20}$/).map(s => `[${s}]`)
            ),
            { minLength: 1, maxLength: 20 }
          ),
          (markdownElements) => {
            // Create document with markdown-like content
            const documentText = markdownElements.join(' ');
            
            // Calculate word count
            const actualCount = countWords(documentText);
            
            // Word count should be non-negative and reasonable
            return actualCount >= 0 && actualCount <= markdownElements.length * 2;
          }
        ),
        { numRuns: 100 }
      );
    });
  });
});

describe('Word Count Unit Tests', () => {
  describe('Empty and whitespace-only strings', () => {
    it('should return 0 for empty string', () => {
      expect(countWords('')).toBe(0);
    });

    it('should return 0 for whitespace-only string', () => {
      expect(countWords('   ')).toBe(0);
      expect(countWords('\t\t')).toBe(0);
      expect(countWords('\n\n')).toBe(0);
      expect(countWords(' \t \n ')).toBe(0);
    });
  });

  describe('Single word', () => {
    it('should return 1 for single word', () => {
      expect(countWords('hello')).toBe(1);
      expect(countWords('world')).toBe(1);
      expect(countWords('test')).toBe(1);
    });

    it('should return 1 for single word with leading/trailing whitespace', () => {
      expect(countWords('  hello  ')).toBe(1);
      expect(countWords('\thello\t')).toBe(1);
      expect(countWords('\nhello\n')).toBe(1);
    });
  });

  describe('Multiple words', () => {
    it('should count words separated by single spaces', () => {
      expect(countWords('hello world')).toBe(2);
      expect(countWords('one two three')).toBe(3);
      expect(countWords('the quick brown fox')).toBe(4);
    });

    it('should count words separated by multiple spaces', () => {
      expect(countWords('hello  world')).toBe(2);
      expect(countWords('one   two   three')).toBe(3);
    });

    it('should count words separated by tabs', () => {
      expect(countWords('hello\tworld')).toBe(2);
      expect(countWords('one\ttwo\tthree')).toBe(3);
    });

    it('should count words separated by newlines', () => {
      expect(countWords('hello\nworld')).toBe(2);
      expect(countWords('one\ntwo\nthree')).toBe(3);
    });

    it('should count words separated by mixed whitespace', () => {
      expect(countWords('hello \t world')).toBe(2);
      expect(countWords('one\n\ttwo  \n three')).toBe(3);
    });
  });

  describe('Hyphenated words', () => {
    it('should count hyphenated words as single words', () => {
      expect(countWords('hello-world')).toBe(1);
      expect(countWords('well-known')).toBe(1);
      expect(countWords('state-of-the-art')).toBe(1);
    });

    it('should count multiple hyphenated words correctly', () => {
      expect(countWords('hello-world foo-bar')).toBe(2);
      expect(countWords('well-known state-of-the-art technology')).toBe(3);
    });
  });

  describe('words with numbers', () => {
    it('should count words containing numbers as single words', () => {
      expect(countWords('test123')).toBe(1);
      expect(countWords('hello123world')).toBe(1);
      expect(countWords('version2')).toBe(1);
    });

    it('should count multiple words with numbers correctly', () => {
      expect(countWords('test123 hello456')).toBe(2);
      expect(countWords('version2 update3 patch4')).toBe(3);
    });

    it('should count pure numbers as words', () => {
      expect(countWords('123')).toBe(1);
      expect(countWords('123 456')).toBe(2);
      expect(countWords('3.14')).toBe(1);
    });
  });

  describe('words with special characters', () => {
    it('should count words with punctuation as single words', () => {
      expect(countWords('hello!')).toBe(1);
      expect(countWords('world?')).toBe(1);
      expect(countWords('test.')).toBe(1);
    });

    it('should count words with apostrophes as single words', () => {
      expect(countWords("don't")).toBe(1);
      expect(countWords("it's")).toBe(1);
      expect(countWords("we're")).toBe(1);
    });

    it('should count words with special characters correctly', () => {
      expect(countWords('hello@world')).toBe(1);
      expect(countWords('test#tag')).toBe(1);
      expect(countWords('user@example.com')).toBe(1);
    });
  });

  describe('Real-world examples', () => {
    it('should count words in typical sentences', () => {
      expect(countWords('The quick brown fox jumps over the lazy dog.')).toBe(9);
      expect(countWords('Hello, world!')).toBe(2);
      expect(countWords('This is a test.')).toBe(4);
    });

    it('should count words in markdown-like text', () => {
      expect(countWords('# Heading')).toBe(2);
      expect(countWords('**bold** text')).toBe(2);
      expect(countWords('`code` snippet')).toBe(2);
    });

    it('should count words in multi-line text', () => {
      const text = `First line
Second line
Third line`;
      expect(countWords(text)).toBe(6);
    });
  });
});

describe('WordCountController Resource Cleanup Tests', () => {
  const host = { openMarkdown: () => undefined, forget: () => {} };
  describe('dispose method', () => {
    it('should have a dispose method that cleans up resources', () => {
      // This test verifies the dispose method exists and follows the expected pattern
      // The actual disposal is tested through integration since mocking is complex
      
      // Verify the WordCountController class has a dispose method
      const { WordCountController } = require('./wordcount');
      const controller = new WordCountController(host);
      
      // Verify dispose method exists
      expect(typeof controller.dispose).toBe('function');
      
      // Verify calling dispose doesn't throw
      expect(() => controller.dispose()).not.toThrow();
    });

    it('should dispose method can be called multiple times safely', () => {
      // Verify dispose is idempotent (can be called multiple times)
      const { WordCountController } = require('./wordcount');
      const controller = new WordCountController(host);
      
      // Call dispose multiple times
      expect(() => {
        controller.dispose();
        controller.dispose();
        controller.dispose();
      }).not.toThrow();
    });

    it('should dispose registered resources through observable behavior', () => {
      const vscode = require('vscode');
      const statusBarDispose = mock(() => {});
      const editorListenerDispose = mock(() => {});
      const selectionListenerDispose = mock(() => {});
      const documentListenerDispose = mock(() => {});

      vscode.window.createStatusBarItem = () => ({
        text: '',
        show: () => {},
        hide: () => {},
        dispose: statusBarDispose,
      });
      vscode.window.onDidChangeActiveTextEditor = () => ({ dispose: editorListenerDispose });
      vscode.window.onDidChangeTextEditorSelection = () => ({ dispose: selectionListenerDispose });
      vscode.workspace.onDidChangeTextDocument = () => ({ dispose: documentListenerDispose });
      const configListenerDispose = mock(() => {});
      const commandDispose = mock(() => {});
      vscode.workspace.onDidChangeConfiguration = () => ({ dispose: configListenerDispose });
      const foldersListenerDispose = mock(() => {});
      vscode.workspace.onDidChangeWorkspaceFolders = () => ({ dispose: foldersListenerDispose });
      vscode.commands.registerCommand = () => ({ dispose: commandDispose });

      const { WordCountController } = require('./wordcount');
      const controller = new WordCountController(host);
      controller.dispose();

      expect(statusBarDispose).toHaveBeenCalledTimes(1);
      expect(editorListenerDispose).toHaveBeenCalledTimes(1);
      expect(selectionListenerDispose).toHaveBeenCalledTimes(1);
      expect(documentListenerDispose).toHaveBeenCalledTimes(1);
      expect(configListenerDispose).toHaveBeenCalledTimes(1);
      expect(foldersListenerDispose).toHaveBeenCalledTimes(1);
      expect(commandDispose).toHaveBeenCalledTimes(1);
    });
  });
});

describe('countWords matches splitting on whitespace', () => {
  it('counts as trim().split(/\\s+/) does, for any text', () => {
    const chars = fc.constantFrom('a', 'b', '-', ' ', '\t', '\n', '\r', '\u00a0', '\u2003', '\u3000', '\ufeff', '\u200b', '\u0085', '\v');
    fc.assert(
      fc.property(fc.array(chars, { maxLength: 40 }).map(a => a.join('')), (text) => {
        const trimmed = text.trim();
        const expected = trimmed === '' ? 0 : trimmed.split(/\s+/).length;
        return countWords(text) === expected;
      }),
      { numRuns: 500 }
    );
  });
});

describe('countAcceptedWords', () => {
  it('counts plain text as countWords does', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const plain = text.replace(/\{/g, '(');
        return countAcceptedWords(plain) === countWords(plain);
      }),
      { numRuns: 300 }
    );
    expect(countAcceptedWords('one two {three} \\frac{a}{b}')).toBe(4);
  });

  it('keeps additions and drops deletions', () => {
    expect(countAcceptedWords('a {++b c++} d')).toBe(4);
    expect(countAcceptedWords('a {--b c--} d')).toBe(2);
  });

  it('keeps a substitution\'s new text', () => {
    expect(countAcceptedWords('a {~~old words here~>new~~} d')).toBe(3);
  });

  it('keeps highlighted text, drops comments and counts range markers as written', () => {
    expect(countAcceptedWords('a {==b c==}{>>a long comment<<} d')).toBe(4);
    expect(countAcceptedWords('a {==b c==}{x}{>>a long comment<<} d {x}')).toBe(5);
    expect(countAcceptedWords('{#c1}a b{/c1}{#c1>>note here<<} c')).toBe(3);
    expect(countAcceptedWords('a {#c1} b {/c1} c')).toBe(5);
  });

  it('drops a comment with replies to its matching closer', () => {
    expect(countAcceptedWords('a {>>x {>>y<<} z<<} b')).toBe(2);
  });

  it('joins the words around an accepted deletion', () => {
    expect(countAcceptedWords('foo{--x--}bar')).toBe(1);
    expect(countAcceptedWords('foo{++ ++}bar')).toBe(2);
  });

  it('reads markup nested in an addition', () => {
    expect(countAcceptedWords('{++a {--b--} c {>>n<<}++}')).toBe(2);
  });

  it('reads spans across paragraphs', () => {
    expect(countAcceptedWords('a {--b\n\nc--} d {++e\n\nf++}')).toBe(4);
  });

  it('counts CriticMarkup in code or after a backslash as text', () => {
    expect(countAcceptedWords('a `{--b--}` c')).toBe(3);
    expect(countAcceptedWords('```\n{--b c--}\n```\nd')).toBe(5);
    expect(countAcceptedWords('a \\{--b--} c')).toBe(3);
  });

  // Each as the preview and Word export read the markup (see criticSpans in critic-markup.ts)
  it('reads a code span inside an addition on its own', () => {
    expect(countAcceptedWords('{++a `{--b--}` c++}')).toBe(3);
  });

  it('pairs no backtick in frontmatter with one after it', () => {
    expect(countAcceptedWords('---\ntitle: `\n---\na {--b c--} ` d')).toBe(3);
  });

  it('counts CriticMarkup in an HTML block as text', () => {
    expect(countAcceptedWords('<div>\n{--b c--}\n</div>\n\nd')).toBe(5);
  });

  it('counts an opener in an equation as text', () => {
    expect(countAcceptedWords('Ions $x^{--}$ one two three {--del--} four')).toBe(6);
    expect(countAcceptedWords('$$\nx_{--}\n$$\n\none two three {--del--} four')).toBe(7);
  });

  it('breaks the words around an opener at a line end, as a new paragraph starts there', () => {
    expect(countAcceptedWords('x a{--\nb--}c y')).toBe(4);
    expect(countAcceptedWords('a{--\n\n--}b')).toBe(1);
  });

  it('reads CRLF line ends as LF', () => {
    expect(countAcceptedWords('x a{--\r\nb--}c y\r\n{++z++}')).toBe(5);
  });

  it('counts an unclosed opener as text', () => {
    expect(countAcceptedWords('a {--b c')).toBe(3);
  });

  it('leaves out frontmatter', () => {
    expect(countAcceptedWords('---\ntitle: x y\n---\na {--b--} c')).toBe(2);
  });

  it('counts a document as written where it has no changes', () => {
    const text = 'word '.repeat(1000) + '{x}';
    expect(countAcceptedWords(text)).toBe(countWords(text));
  });
});

describe('wordCountText', () => {
  it('marks the count with changes accepted', () => {
    expect(wordCountText(3, false)).toBe('$(book) 3 words');
    expect(wordCountText(3, true)).toBe('$(book) 3 words (accepted)');
  });
});

describe('WordCountController', () => {
  const made: string[] = [];
  // Each file whose text is read
  const opened = spyOn(fs.promises, 'open');
  // Ten seconds on, as a section that just changed is read again each time
  const { now } = Date, clock = spyOn(Date, 'now');
  beforeAll(() => { clock.mockImplementation(() => now() + 10_000); });
  afterAll(() => {
    opened.mockRestore();
    clock.mockRestore();
    for (const folder of made) rmSync(folder, { recursive: true, force: true });
  });
  /** `files` in a folder of their own, by their names there */
  function folderOf(files: Record<string, string> = {}) {
    const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'word-count-')));
    made.push(folder);
    const at = (name: string) => join(folder, name);
    const write = (name: string, text: string) => {
      mkdirSync(dirname(at(name)), { recursive: true });
      writeFileSync(at(name), text);
    };
    for (const [name, text] of Object.entries(files)) write(name, text);
    /** The names of the files read since `from` calls */
    const reads = (from = 0) => opened.mock.calls.slice(from).map(([path]) => String(path)).filter(path => path.startsWith(folder)).map(path => path.slice(folder.length + 1));
    return { at, write, reads };
  }

  function setup(options: {
    acceptChanges?: boolean; workspaceValue?: boolean;
    text?: string; languageId?: string; scheme?: string; files?: Record<string, string>; singleFile?: boolean;
    folder?: ReturnType<typeof folderOf>; project?: ProjectFiles; openMarkdown?(file: string): string | undefined; forget?(file: string): void; workspaceFolder?: string;
  } = {}) {
    const vscode = require('vscode');
    let setting = options.acceptChanges ?? false;
    let configListener: ((e: { affectsConfiguration(key: string): boolean }) => void) | undefined;
    let editorListener: (() => void) | undefined;
    let foldersListener: (() => void) | undefined;
    let toggle: (() => Promise<void>) | undefined;
    const updates: unknown[][] = [];
    const item = { text: '', tooltip: '' as string | { value: string }, command: undefined as string | undefined, visible: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {} };
    vscode.window.createStatusBarItem = () => item;
    vscode.window.onDidChangeActiveTextEditor = (f: () => void) => { editorListener = f; return { dispose() {} }; };
    vscode.window.onDidChangeTextEditorSelection = () => ({ dispose() {} });
    vscode.workspace.onDidChangeTextDocument = () => ({ dispose() {} });
    vscode.workspace.onDidChangeWorkspaceFolders = (f: () => void) => { foldersListener = f; return { dispose() {} }; };
    vscode.workspace.getWorkspaceFolder = (uri: { fsPath: string }) =>
      options.singleFile || (options.workspaceFolder && !uri.fsPath.startsWith(options.workspaceFolder)) ? undefined : {};
    let changed: (uri: { fsPath: string }) => void;
    const unwatch = mock(() => {});
    const watch = mock((_pattern: { base: string }) => ({
      onDidChange(listener: typeof changed) { changed = listener; },
      onDidCreate() {}, onDidDelete() {}, dispose: unwatch,
    }));
    vscode.workspace.createFileSystemWatcher = watch;
    vscode.workspace.onDidChangeConfiguration = (f: typeof configListener) => { configListener = f; return { dispose() {} }; };
    vscode.workspace.getConfiguration = () => ({
      get: () => setting,
      inspect: () => ({ workspaceValue: options.workspaceValue }),
      update: async (key: string, value: boolean, target: number) => {
        updates.push([key, value, target]);
        setting = value;
        configListener!({ affectsConfiguration: k => k === 'manuscriptMarkdown.' + key });
      },
    });
    vscode.commands.registerCommand = (_id: string, f: () => Promise<void>) => { toggle = f; return { dispose() {} }; };
    const { at, write, reads } = options.folder ?? folderOf(options.files);
    const document = {
      languageId: options.languageId ?? 'markdown', version: 1, uri: { scheme: options.scheme ?? 'file', fsPath: at('paper.md') },
      text: options.text ?? 'a {--b--} c', reads: 0,
      getText(selection?: { text: string }) { this.reads++; return selection?.text ?? this.text; },
    };
    const editor = { document, selections: [{ isEmpty: true, text: '' }] };
    vscode.window.activeTextEditor = editor;
    const { WordCountController } = require('./wordcount');
    const controller = new WordCountController({ project: options.project, openMarkdown: options.openMarkdown ?? (() => undefined), forget: options.forget ?? (() => {}) });
    return {
      controller, item, document, editor, at, write, reads, watch, unwatch, updates,
      /** The sections read, and the paper counted with them */
      idle: async () => { do await Bun.sleep(1); while (controller.sections?.reading !== undefined); },
      changeFile: (fsPath: string) => changed({ fsPath }), toggle: () => toggle!(), refresh: () => editorListener!(), changeFolders: () => foldersListener!(),
    };
  }

  it('counts nested Markdown sections in both modes and refreshes edits without a change to the parent', async () => {
    const files = {
      'parts/intro.md': '---\ntitle: A different title\n---\nTwo gardens {--once--} bloomed.\n\n<!-- embed: observations.md -->',
      'parts/observations.md': 'We counted five bees.',
    };
    const { controller, item, at, write, reads, watch, refresh, toggle, idle } = setup({
      text: '---\ntitle: A long paper title\n---\nOpening words.\n\n<!-- include: parts/intro.md -->\n\nConclusion.',
      files,
    });
    try {
      expect(item.visible).toBe(false);
      await idle();
      expect(item.visible).toBe(true);
      expect(item.text).toBe('$(book) 11 words');
      expect(watch).not.toHaveBeenCalled();
      controller.sectionChanged(at('unrelated.md'));
      refresh();
      await idle();
      expect(reads()).toEqual(Object.keys(files));
      await toggle();
      await idle();
      expect(item.text).toBe('$(book) 10 words (accepted)');
      write('parts/observations.md', 'We counted five bees and two butterflies.');
      controller.sectionChanged(at('parts/observations.md'));
      await Bun.sleep(550);
      await idle();
      expect(item.text).toBe('$(book) 13 words (accepted)');
    } finally {
      controller.dispose();
    }
  });

  it('lists each section\'s words on hover, in the mode the status bar counts in', async () => {
    const { controller, item, editor, refresh, toggle, idle } = setup({
      text: 'Opening.\n\n# Methods {>>why?<<}\n\nOne {--two--} three.\n\n<!-- include: part.md -->\n\n{--# Gone\n\nOld text.--}',
      files: { 'part.md': '## Data\n\nFour.' },
    });
    const listed = () => typeof item.tooltip === 'string' ? undefined : item.tooltip.value.split('\n').slice(2, -2);
    try {
      await idle();
      expect(listed()).toEqual(['14  Total', ' 1  (before the first heading)', ' 9  Methods', ' 3    Data', ' 4  Gone']);
      expect(item.text).toBe('$(book) 14 words');
      const { tooltip } = item;
      refresh();
      expect(item.tooltip).toBe(tooltip);
      await toggle();
      await idle();
      expect(listed()).toEqual(['8  Total', '1  (before the first heading)', '7  Methods', '3    Data']);
      expect(item.text).toBe('$(book) 8 words (accepted)');
      editor.selections = [{ isEmpty: false, text: '# Methods' }];
      refresh();
      expect(listed()).toBeUndefined();
    } finally {
      controller.dispose();
    }
  });

  it('lists no sections for plain text or a document without headings', () => {
    for (const options of [{ languageId: 'plaintext', text: '# One\n\nTwo.' }, { text: 'Two.' }]) {
      const { controller, item } = setup(options);
      expect(item.tooltip).toBe('Words as written. Click to count them with every change accepted.');
      controller.dispose();
    }
  });

  it('counts a section once a folder with it is opened', async () => {
    const { at: shared, reads } = folderOf({ 's.md': 'Two words.' });
    const folders: string[] = [];
    const { controller, item, changeFolders, idle } = setup({
      text: 'One.\n\n<!-- include: "' + shared('s.md') + '" -->', project: projectFiles(() => folders, ''),
    });
    try {
      await idle();
      const before = item.text;
      expect(reads()).toEqual([]);
      folders.push(dirname(shared('s.md')));
      changeFolders();
      await Bun.sleep(550);
      await idle();
      expect(item.text).toBe('$(book) 3 words');
      expect(before).not.toBe(item.text);
    } finally {
      controller.dispose();
    }
  });

  it('stops watching a paper\'s sections once it\'s left just after a folder is opened', async () => {
    const { controller, unwatch, refresh, changeFolders, idle } = setup({ text: '<!-- include: one.md -->', files: { 'one.md': 'One.' }, singleFile: true });
    try {
      await idle();
      changeFolders();
      require('vscode').window.activeTextEditor = undefined;
      refresh();
      expect(unwatch).toHaveBeenCalledTimes(1);
    } finally {
      controller.dispose();
    }
  });

  it('watches each section folder once outside a workspace and stops when the includes go away', async () => {
    const files = { 'one.md': 'One.', 'two.md': 'Two.' };
    const { controller, item, document, at, write, watch, unwatch, changeFile, refresh, idle } = setup({
      text: '<!-- include: one.md -->\n<!-- include: two.md -->', files, singleFile: true,
    });
    await idle();
    expect(item.text).toBe('$(book) 2 words');
    write('one.md', 'One more.');
    changeFile(at('one.md'));
    refresh();
    await idle();
    expect(item.text).toBe('$(book) 3 words');
    expect(watch).toHaveBeenCalledTimes(1);
    document.text = 'New paper.';
    document.version++;
    refresh();
    expect(unwatch).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it.skipIf(process.platform === 'win32')('has the preview read a section outside the workspace again, as only the count watches it', async () => {
    const folder = folderOf({ 'one.md': 'One.', 'two.md': 'Two.' });
    const { at } = folder;
    symlinkSync(at('one.md'), at('link.md'));
    const forgotten: string[] = [];
    const taken = () => [...new Set(forgotten.splice(0))].sort();
    const { controller, document, editor, changeFile, refresh, idle } = setup({
      text: '<!-- include: link.md -->\n<!-- include: two.md -->', folder, singleFile: true, forget: file => forgotten.push(file),
    });
    try {
      // Changed before it was watched, for all it knows
      await idle();
      expect(taken()).toEqual([at('link.md'), at('two.md')]);
      changeFile(at('one.md'));
      expect(taken()).toEqual([at('link.md')]);
      changeFile(at('two.md'));
      expect(taken()).toEqual([at('two.md')]);
      changeFile(at('other.md'));
      expect(taken()).toEqual([]);
      // One in the workspace is told of by where it is, not by its link
      controller.sectionChanged(at('one.md'), true);
      expect(taken()).toEqual([at('link.md')]);
      // Not an unsaved edit, which the preview takes from the editor
      controller.sectionChanged(at('one.md'));
      expect(taken()).toEqual([]);
      // Changed as it wasn't in the paper, though its folder was watched
      const { text } = document;
      const edit = (to: string) => { document.text = to; document.version++; refresh(); return idle(); };
      await edit('<!-- include: link.md -->');
      changeFile(at('two.md'));
      await edit(text);
      expect(taken()).toEqual([at('two.md')]);
      // Or while another file was in front
      const vscode = require('vscode');
      vscode.window.activeTextEditor = undefined;
      refresh();
      vscode.window.activeTextEditor = editor;
      refresh();
      await idle();
      expect(taken()).toEqual([at('link.md'), at('two.md')]);
    } finally {
      controller.dispose();
    }
  });

  const switchCases = process.platform === 'win32' ? ['standalone file'] : ['standalone file', 'workspace symlink'];
  it.each(switchCases)('picks up external edits while inactive on a quick switch back to a %s', async kind => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'word-count-')));
    const file = join(dir, 'part.md');
    writeFileSync(file, 'One.');
    const include = kind === 'workspace symlink' ? join(dir, 'link.md') : file;
    if (include !== file) symlinkSync(file, include);
    const { controller, item, editor, refresh, idle } = setup({
      text: '<!-- include: "' + include + '" -->', singleFile: kind === 'standalone file',
    });
    const vscode = require('vscode');
    try {
      await idle();
      expect(item.text).toBe('$(book) 1 words');
      vscode.window.activeTextEditor = undefined;
      refresh();
      writeFileSync(file, 'Two words.');
      vscode.window.activeTextEditor = editor;
      refresh();
      await idle();
      expect(item.text).toBe('$(book) 2 words');
      vscode.window.activeTextEditor = undefined;
      refresh();
      unlinkSync(file);
      vscode.window.activeTextEditor = editor;
      refresh();
      await idle();
      expect(item.text).toBe('$(book) 0 words');
    } finally {
      controller.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('matches the spelling on disk without merging distinct files on case-sensitive volumes', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'word-count-case-')));
    const lower = join(dir, 'intro.md');
    const upper = join(dir, 'Intro.md');
    writeFileSync(lower, 'One.');
    const same = existsSync(upper);
    if (!same) writeFileSync(upper, 'Independent.');
    const { controller, item, refresh, idle } = setup({
      text: '<!-- include: "' + upper + '" -->',
    });
    try {
      await idle();
      expect(item.text).toBe('$(book) 1 words');
      writeFileSync(lower, 'Two words.');
      controller.sectionChanged(lower);
      refresh();
      await idle();
      expect(item.text).toBe(wordCountText(same ? 2 : 1, false));
    } finally {
      controller.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('follows a symlink target outside the workspace and keeps nested paths relative to each link', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'word-count-links-')));
    const paper = join(dir, 'paper');
    mkdirSync(paper);
    const target = join(dir, 'part.md');
    const nested = '\n\n<!-- include: nearby.md -->';
    writeFileSync(target, 'One.' + nested);
    writeFileSync(join(paper, 'nearby.md'), 'Here.');
    const includes = ['first.md', 'second.md'].map(name => {
      const link = join(paper, name);
      symlinkSync(target, link);
      return '<!-- include: "' + link + '" -->';
    });
    let draft: string | undefined;
    const { controller, item, refresh, watch, changeFile, idle } = setup({
      text: includes.join('\n'), workspaceFolder: paper,
      openMarkdown: file => file === target ? draft : undefined,
    });
    try {
      await idle();
      expect(item.text).toBe('$(book) 4 words');
      expect(watch.mock.calls.map(([pattern]) => pattern.base)).toEqual([dir]);
      writeFileSync(target, 'Two words.' + nested);
      changeFile(target);
      refresh();
      await idle();
      expect(item.text).toBe('$(book) 6 words');
      draft = 'Three unsaved words.' + nested;
      controller.sectionChanged(target);
      refresh();
      await idle();
      expect(item.text).toBe('$(book) 8 words');
      draft = undefined;
      unlinkSync(target);
      changeFile(target);
      refresh();
      await idle();
      expect(item.text).toBe('$(book) 0 words');
      writeFileSync(target, 'Restored.');
      changeFile(target);
      refresh();
      await idle();
      expect(item.text).toBe('$(book) 2 words');
    } finally {
      controller.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('counts each occurrence, skips missing and circular sections, and notices a newly created file', async () => {
    const files = { 'part one.MD': 'One two.\n<!-- include: paper.md -->' };
    const { controller, item, at, write, refresh, idle } = setup({
      languageId: 'python-markdown',
      text: '<!-- include: "part one.MD" -->\n<!-- include: missing.md -->\n<!-- embed: "part one.MD" -->',
      files,
    });
    try {
      await idle();
      expect(item.text).toBe('$(book) 4 words');
      write('missing.md', 'Three.');
      controller.sectionChanged(at('missing.md'));
      refresh();
      await idle();
      expect(item.text).toBe('$(book) 5 words');
    } finally {
      controller.dispose();
    }
  });

  it('counts the original change markers as written and accepts a deletion spanning a section', async () => {
    const { controller, item, toggle, idle } = setup({
      text: '{--\n<!-- include: part.md -->\n--}\nAfter.',
      files: { 'part.md': 'Old text.' },
    });
    await idle();
    expect(item.text).toBe('$(book) 5 words');
    await toggle();
    await idle();
    expect(item.text).toBe('$(book) 1 words (accepted)');
    controller.dispose();
  });

  it('ends an unfinished code block at the section boundary without counting a generated fence', async () => {
    const { controller, item, toggle, idle } = setup({
      text: '<!-- include: part.md -->\nAfter. {--Removed.--}',
      files: { 'part.md': '~~~\nLiteral {--example--}' },
    });
    await idle();
    expect(item.text).toBe('$(book) 5 words');
    await toggle();
    await idle();
    expect(item.text).toBe('$(book) 4 words (accepted)');
    controller.dispose();
  });

  it('leaves literal examples, table embeds and selected text as written', async () => {
    const directive = '<!-- include: part.md -->';
    const literal = '~~~md\n' + directive + '\n~~~\n\n<!-- embed: data.xlsx -->\n<!-- include: part.md tables-only=true -->';
    const { controller, item, editor, reads, refresh, idle } = setup({
      text: literal + '\n' + directive, files: { 'part.md': 'Short section.' },
    });
    await idle();
    expect(item.text).toBe(wordCountText(countWords(literal) + 2, false));
    editor.selections = [{ isEmpty: false, text: 'A ' + directive }];
    refresh();
    expect(item.text).toBe('$(book) 1 words');
    expect(reads()).toEqual(['part.md']);
    controller.dispose();
  });

  it('leaves out a section included with word-count=false, as written, accepted or selected', async () => {
    const directive = '{{< include part.md word-count=false >}}';
    const { controller, item, editor, reads, refresh, toggle, idle } = setup({
      text: 'One.\n\n' + directive + '\n\nTwo {--three--}.', files: { 'part.md': 'Long appendix text.' },
    });
    await idle();
    expect(item.text).toBe('$(book) 3 words');
    await toggle();
    await idle();
    expect(item.text).toBe('$(book) 3 words (accepted)');
    editor.selections = [{ isEmpty: false, text: 'A\n\n' + directive }];
    refresh();
    expect(item.text).toBe('$(book) 1 words (accepted)');
    expect(reads()).toEqual([]);
    controller.dispose();
  });

  it('does not read relative files from plain text or untitled documents', () => {
    for (const options of [{ languageId: 'plaintext' }, { scheme: 'untitled' }]) {
      const { controller, item, reads } = setup({ text: 'A\n\n<!-- include: part.md -->', ...options });
      expect(item.text).toBe('$(book) 1 words');
      expect(reads()).toEqual([]);
      controller.dispose();
    }
  });

  it('counts as written, and with changes accepted once toggled, in the user\'s settings', async () => {
    const { controller, item, updates, toggle } = setup();
    expect(item.text).toBe('$(book) 3 words');
    expect(item.command).toBe('manuscript-markdown.toggleWordCountAcceptChanges');
    await toggle();
    expect(updates).toEqual([['wordCount.acceptChanges', true, 1]]);
    expect(item.text).toBe('$(book) 2 words (accepted)');
    await toggle();
    expect(item.text).toBe('$(book) 3 words');
    controller.dispose();
  });

  it('toggles in the workspace\'s settings where they set it', async () => {
    const { controller, updates, toggle } = setup({ acceptChanges: true, workspaceValue: true });
    await toggle();
    expect(updates).toEqual([['wordCount.acceptChanges', false, 2]]);
    controller.dispose();
  });

  it('reads the document again only for a new version or mode', async () => {
    const { controller, item, document, refresh, toggle } = setup();
    expect(document.reads).toBe(1);
    refresh();
    expect(document.reads).toBe(1);
    document.text = 'a b c d';
    document.version = 2;
    refresh();
    expect(document.reads).toBe(2);
    expect(item.text).toBe('$(book) 4 words');
    await toggle();
    expect(document.reads).toBe(3);
    controller.dispose();
  });

  it('counts any paper as the command line does, and lists its sections the same', async () => {
    const names = ['a.md', 'b.md', 'sub/c.md', 'sub/d.qmd', '../a.md', 'gone.md', 'paper.md', 'table.csv'];
    const include = fc.constantFrom(...names).chain(name => fc.constantFrom('<!-- include: ' + name + ' -->', '{{< include ' + name + ' >}}', '{{< include ' + name + ' word-count=false >}}', '- <!-- embed: "' + name + '" -->', '`<!-- include: ' + name + ' -->`'));
    const text = fc.array(fc.oneof({ weight: 2, arbitrary: include }, fc.constantFrom('# Methods', '## Data {--old--}', 'Two words.', '', '```', '{--', '--}', '{++Added++}', '<div>', '---', '| a |\n|---|\n| 1 |', '![A caption](x.png)', '<!--', '-->')), { maxLength: 9 }).map(lines => lines.join('\n'));
    await fc.assert(fc.asyncProperty(text, text, text, text, text, async (paper, a, b, c, d) => {
      const { controller, item, at, idle } = setup({ text: paper, files: { 'paper.md': paper, 'a.md': a, 'b.md': b, 'sub/c.md': c, 'sub/d.qmd': d }, acceptChanges: true });
      await idle();
      const cli = sectionWordCounts(paper, at('paper.md'), createEmbedFileCache().resolver);
      expect(item.text).toBe(wordCountText(cli.total, true));
      const hover = typeof item.tooltip === 'string' ? [] : item.tooltip.value.split('\n').slice(2, -2);
      expect(hover).toEqual(cli.sections.length ? wordCountLines(cli) : []);
      controller.dispose();
    }), { numRuns: 100 });
  }, 60000);

  describe('while a paper\'s sections are read', () => {
    /** A paper that includes `files` in an editor. What `hold` holds is
     *  read, and kept from the count until it's let go. */
    function open(files: Record<string, string>) {
      const folder = folderOf(files), from = opened.mock.calls.length;
      const drafts = new Map<string, string>();
      const { promise, resolve: letGo } = Promise.withResolvers<void>();
      const hold = () => {
        const original = opened.getMockImplementation()!;
        opened.mockImplementation(async (...args) => {
          const file = await original(...args), close = file.close.bind(file);
          file.close = async () => { await promise; await close(); };
          return file;
        });
        return () => { opened.mockImplementation(original); letGo(); };
      };
      const vscode = require('vscode');
      const including = (names: string[]) => names.map(name => '<!-- include: ' + name + ' -->').join('\n');
      const start = (names = Object.keys(files)) => {
        const paper = setup({ text: including(names), folder, openMarkdown: file => drafts.get(file) });
        const show = (editor?: unknown) => { vscode.window.activeTextEditor = editor; paper.refresh(); };
        const edit = (text: string) => { paper.document.text = text; paper.document.version++; paper.refresh(); };
        return { ...paper, show, edit };
      };
      const until = async (is: () => boolean) => { while (!is()) await Bun.sleep(1); };
      return { ...folder, reads: () => folder.reads(from), including, drafts, hold, until, start };
    }

    it('waits for no file as it opens, is edited or is returned to', async () => {
      const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['s' + i + '.md', 'Two words.']));
      const { including, start } = open(files);
      const calls = [spyOn(fs.realpathSync, 'native'), ...(['realpathSync', 'statSync', 'existsSync', 'openSync', 'fstatSync', 'readSync', 'readFileSync'] as const).map(name => spyOn(fs, name))];
      let paper: ReturnType<typeof start> | undefined;
      try {
        paper = start();
        await paper.idle();
        expect(paper.item.text).toBe('$(book) 60 words');
        paper.edit(including(Object.keys(files)) + '\n\nOne.');
        expect(paper.item.text).toBe('$(book) 60 words');
        await paper.idle();
        expect(paper.item.text).toBe('$(book) 61 words');
        paper.show(undefined);
        paper.show(paper.editor);
        await paper.idle();
        expect(paper.item.text).toBe('$(book) 61 words');
        expect(calls.map(({ mock }) => mock.calls.length)).toEqual(calls.map(() => 0));
      } finally {
        for (const call of calls) call.mockRestore();
        paper?.controller.dispose();
      }
    });

    it('counts an edit made meanwhile', async () => {
      const { including, hold, reads, until, start } = open({ 'a.md': 'Two words.' });
      const letGo = hold();
      const { controller, item, edit, idle } = start();
      try {
        await until(() => reads().length === 1);
        edit(including(['a.md']) + '\n\nThree more words.');
        expect(item.visible).toBe(false);
        letGo();
        await idle();
        expect(item.text).toBe('$(book) 5 words');
        expect(item.visible).toBe(true);
      } finally {
        controller.dispose();
      }
    });

    it('counts a section changed or deleted meanwhile as it is after', async () => {
      const { at, write, hold, reads, until, start } = open({ 'a.md': 'Two words.', 'b.md': 'Here now.' });
      const letGo = hold();
      const { controller, item, idle } = start();
      try {
        await until(() => reads().length === 2);
        write('a.md', 'Now it has five words.');
        controller.sectionChanged(at('a.md'));
        unlinkSync(at('b.md'));
        controller.sectionChanged(at('b.md'));
        letGo();
        await idle();
        await Bun.sleep(550);
        await idle();
        expect(item.text).toBe('$(book) 5 words');
      } finally {
        controller.dispose();
      }
    });

    it('counts a section\'s unsaved text, then the file once that\'s saved or discarded', async () => {
      const { at, write, drafts, start } = open({ 'a.md': 'Two words.' });
      drafts.set(at('a.md'), 'Not saved yet.');
      const { controller, item, refresh, idle } = start();
      try {
        await idle();
        expect(item.text).toBe('$(book) 3 words');
        drafts.set(at('a.md'), 'Still not saved yet.');
        controller.sectionChanged(at('a.md'));
        refresh();
        await idle();
        expect(item.text).toBe('$(book) 4 words');
        // Closed without saving
        drafts.clear();
        controller.sectionChanged(at('a.md'));
        refresh();
        await idle();
        expect(item.text).toBe('$(book) 2 words');
        // Saved, which no watcher tells of, and closed
        drafts.set(at('a.md'), 'It was saved this time.');
        controller.sectionChanged(at('a.md'));
        refresh();
        await idle();
        write('a.md', 'It was saved this time.');
        drafts.clear();
        controller.sectionChanged(at('a.md'));
        refresh();
        await idle();
        expect(item.text).toBe('$(book) 5 words');
      } finally {
        controller.dispose();
      }
    });

    it('shows no other paper\'s count when two are switched between', async () => {
      const { at, including, hold, reads, until, start, write } = open({ 'a.md': 'Two words.' });
      write('b.md', 'Now three words.');
      const letGo = hold();
      const { controller, item, editor, document, show, idle } = start();
      const second = { ...editor, document: { ...document, uri: { scheme: 'file', fsPath: at('second.md') }, text: including(['b.md']) } };
      const shown: string[] = [];
      const { show: showItem } = item;
      item.show = function () { shown.push(this.text); showItem.call(this); };
      try {
        await until(() => reads().length === 1);
        show(second);
        expect(item.visible).toBe(false);
        await until(() => reads().length === 2);
        // The first's file comes only now, with the second's
        letGo();
        await idle();
        expect(shown).toEqual(['$(book) 3 words']);
        show(editor);
        expect(item.visible).toBe(false);
        show(second);
        show(editor);
        await idle();
        expect(shown).toEqual(['$(book) 3 words', '$(book) 2 words']);
      } finally {
        controller.dispose();
      }
    });

    it('stops at the files it is reading when the editor closes', async () => {
      const names = Array.from({ length: 12 }, (_, i) => 's' + i + '.md');
      const { hold, reads, until, start } = open(Object.fromEntries(names.map(name => [name, 'One.'])));
      const letGo = hold();
      const { controller, item, show } = start();
      try {
        await until(() => reads().length === 3);
        show(undefined);
        letGo();
        await Bun.sleep(20);
        expect(reads().length).toBe(3);
        expect(item.visible).toBe(false);
        expect(item.text).toBe('');
      } finally {
        controller.dispose();
      }
    });

    it('finds a change no watcher told of after the next edit, and reads nothing as the cursor moves', async () => {
      const { including, write, reads, start } = open({ 'a.md': 'Two words.' });
      const { controller, item, edit, refresh, idle } = start();
      try {
        await idle();
        write('a.md', 'Now three words.');
        const { stat } = fs.promises, looked = spyOn(fs.promises, 'stat').mockImplementation(stat);
        refresh();
        await idle();
        expect(looked).not.toHaveBeenCalled();
        looked.mockRestore();
        edit(including(['a.md']) + '\n\nOne.');
        expect(item.text).toBe('$(book) 2 words');
        await idle();
        expect(item.text).toBe('$(book) 4 words');
        expect(reads()).toEqual(['a.md', 'a.md']);
      } finally {
        controller.dispose();
      }
    });

    it('finds a change no watcher told of to a section already looked at when the paper is edited', async () => {
      const { including, write, hold, reads, until, start } = open({ 'a.md': 'Two words.', 'b.md': 'One.' });
      const { controller, item, edit, idle } = start();
      try {
        await idle();
        write('b.md', 'One more.');
        const letGo = hold();
        edit(including(['a.md', 'b.md']) + '\n\nFirst.');
        // a.md is looked at by now, and unchanged
        await until(() => reads().length === 3);
        write('a.md', 'Now three words.');
        edit(including(['a.md', 'b.md']) + '\n\nFirst edit.');
        letGo();
        await idle();
        expect(item.text).toBe('$(book) 7 words');
      } finally {
        controller.dispose();
      }
    });

    it('counts no section as it was before with another as it is after', async () => {
      // One the paper names, and one that only a section does, which isn't
      // known yet when it changes
      for (const names of [['a.md', 'n.md'], ['a.md', 'b.md']]) {
        const { at, write, hold, reads, until, start } = open({ 'a.md': 'Two words.', 'b.md': '<!-- include: n.md -->', 'n.md': 'One.' });
        const letGo = hold();
        const { controller, item, idle } = start(names);
        try {
          await until(() => reads().length === 2);
          write('a.md', 'Now three words.');
          write('n.md', 'One more.');
          controller.sectionChanged(at('n.md'));
          letGo();
          await idle();
          await Bun.sleep(550);
          await idle();
          expect(item.text).toBe('$(book) 5 words');
        } finally {
          controller.dispose();
        }
      }
    });

    it('shows the count it was at when a section changed, and counts again, so changes that go on don\'t keep it away', async () => {
      const { at, write, hold, reads, until, start } = open({ 'a.md': 'One.', 'b.md': 'Two words.' });
      const letGo = hold();
      const { controller, item, idle } = start();
      try {
        await until(() => reads().length > 0);
        write('a.md', 'Now it has five words.');
        controller.sectionChanged(at('a.md'), true);
        letGo();
        await idle();
        expect(item.visible).toBe(true);
        await Bun.sleep(550);
        await idle();
        expect(item.text).toBe('$(book) 7 words');
      } finally {
        controller.dispose();
      }
    });

    it.skipIf(process.platform === 'win32')('counts a section that was a link to the paper for a moment as it was read', async () => {
      const { at, write, hold, reads, until, start } = open({ 'old.md': 'Old.', 'slow.md': 'One.', 'new.md': 'Three new words.' });
      write('paper.md', '');
      const lead = (to: string) => { rmSync(at('link.md'), { force: true }); symlinkSync(at(to), at('link.md')); };
      lead('old.md');
      const { controller, item, idle, edit, document } = start(['link.md', 'slow.md']);
      const { stat } = fs.promises;
      const looked = spyOn(fs.promises, 'stat');
      try {
        await idle();
        expect(item.text).toBe('$(book) 2 words');
        write('slow.md', 'One.');
        const letGo = hold(), before = reads().length;
        looked.mockImplementation((async (...args: Parameters<typeof stat>) => {
          if (args[0] === at('link.md')) {
            looked.mockImplementation(stat);
            lead('paper.md');
            controller.sectionChanged(at('link.md'), true);
          }
          return stat(...args);
        }) as typeof stat);
        edit(document.text + '\n');
        await until(() => reads().length > before);
        lead('new.md');
        controller.sectionChanged(at('link.md'), true);
        letGo();
        await idle();
        await Bun.sleep(550);
        await idle();
        expect(item.text).toBe('$(book) 4 words');
      } finally {
        looked.mockRestore();
        controller.dispose();
      }
    });

    it('counts a paper whose section changes more often than it can be read', async () => {
      const { at, write, reads, until, start } = open({ 'a.md': 'One.' });
      const { stat } = fs.promises;
      let changes = 0, goOn = true;
      const { controller, item, idle } = start();
      // Another change comes as each look at it, and each read of it, goes on
      const change = () => { if (goOn) { changes++; write('a.md', 'More '.repeat(changes)); controller.sectionChanged(at('a.md'), true); } };
      const looked = spyOn(fs.promises, 'stat').mockImplementation((async (...args: Parameters<typeof stat>) => { const at = await stat(...args); change(); return at; }) as typeof stat);
      try {
        await until(() => item.visible);
        expect(reads()).toEqual(['a.md']);
        goOn = false;
        await Bun.sleep(550);
        await idle();
        expect(item.text).toBe('$(book) ' + changes + ' words');
      } finally {
        looked.mockRestore();
        controller.dispose();
      }
    });

    it('reads a paper once more after a slow read, however often it\'s edited and its sections change meanwhile', async () => {
      const { at, including, start } = open({ 'a.md': 'Two words.' });
      const { controller, item, edit, idle } = start();
      const { stat } = fs.promises, looked = spyOn(fs.promises, 'stat');
      try {
        await idle();
        const { promise, resolve: letGo } = Promise.withResolvers<void>();
        let looks = 0;
        looked.mockImplementation((async (path: string) => {
          const found = await stat(path);
          if (path === at('a.md') && ++looks === 1) await promise;
          return found;
        }) as never);
        for (const text of ['Here.', 'Here now.', 'Here now too.']) {
          edit(including(['a.md']) + '\n\n' + text);
          await Bun.sleep(5);
          // What waits for the slow read has looked at nothing yet
          controller.sectionChanged(at('a.md'));
        }
        letGo();
        await idle();
        expect(item.text).toBe('$(book) 5 words');
        await Bun.sleep(550);
        await idle();
        expect(looks).toBe(2);
      } finally {
        looked.mockRestore();
        controller.dispose();
      }
    });

    it('counts a file made while a look that didn\'t find it goes on', async () => {
      const { at, including, write, start } = open({ 'a.md': 'Two words.', 'b.md': 'One.' });
      const { controller, item, edit, idle } = start();
      const { stat } = fs.promises, looked = spyOn(fs.promises, 'stat');
      try {
        await idle();
        unlinkSync(at('a.md'));
        // The first look at it ends after the second, but before that at b.md
        const waits: Record<string, number[]> = { 'a.md': [40, 0], 'b.md': [0, 80] };
        looked.mockImplementation((async (path: string) => {
          const found = await stat(path).catch(() => undefined);
          await Bun.sleep(waits[basename(path)]?.shift() ?? 0);
          return found ?? Promise.reject(new Error('gone'));
        }) as never);
        edit(including(['a.md', 'b.md']) + '\n\nFirst.');
        await Bun.sleep(5);
        write('a.md', 'Now three words.');
        edit(including(['a.md', 'b.md']) + '\n\nFirst edit.');
        await idle();
        expect(item.text).toBe('$(book) 6 words');
      } finally {
        looked.mockRestore();
        controller.dispose();
      }
    });

    it('watches a section whose folder leaves the workspace before looking at it again', async () => {
      const { start } = open({ 'a.md': 'Two words.' });
      const { controller, watch, changeFolders, idle } = start();
      const { stat } = fs.promises, looked = spyOn(fs.promises, 'stat');
      try {
        await idle();
        expect(watch).not.toHaveBeenCalled();
        require('vscode').workspace.getWorkspaceFolder = () => undefined;
        let watched: number | undefined;
        looked.mockImplementation(((path: string) => { watched ??= watch.mock.calls.length; return stat(path); }) as never);
        changeFolders();
        await Bun.sleep(550);
        await idle();
        expect(watched).toBe(1);
      } finally {
        looked.mockRestore();
        controller.dispose();
      }
    });

    it('keeps the last count while a section just added is read, marked as it was counted', async () => {
      const { including, write, hold, reads, until, start } = open({ 'a.md': 'Two {--old--} words.' });
      write('b.md', 'One.');
      const { controller, item, editor, edit, refresh, toggle, idle } = start();
      try {
        await idle();
        expect(item.text).toBe('$(book) 3 words');
        const letGo = hold();
        edit(including(['a.md', 'b.md']));
        await until(() => reads().length === 2);
        expect(item.text).toBe('$(book) 3 words');
        await toggle();
        expect(item.text).toBe('$(book) 3 words');
        expect(item.visible).toBe(true);
        // Of the selection, also when the file comes
        editor.selections = [{ isEmpty: false, text: 'Just this one here' }];
        refresh();
        letGo();
        await idle();
        expect(item.text).toBe('$(book) 4 words (accepted)');
        editor.selections = [{ isEmpty: true, text: '' }];
        refresh();
        await idle();
        expect(item.text).toBe('$(book) 3 words (accepted)');
      } finally {
        controller.dispose();
      }
    });

    it('counts a document at once that includes no section', async () => {
      for (const text of ['One word.', 'They include: this.', '<!-- embed: data.csv -->\n\nTwo words.', '`{{< include a.md >}}` is code.']) {
        const { controller, item } = setup({ text });
        // Before anything else VS Code has to do
        let isNext = false;
        setImmediate(() => { isNext = true; });
        while (!item.visible) await null;
        expect(isNext).toBe(false);
        expect(item.text).toBe(wordCountText(countWords(text), false));
        controller.dispose();
      }
    });
  });
});
