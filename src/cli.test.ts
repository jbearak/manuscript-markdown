import { test, expect, spyOn } from 'bun:test';
import * as fc from 'fast-check';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import JSZip from 'jszip';
import { decodePDFRawStream, PDFArray, PDFDocument, type PDFRawStream } from 'pdf-lib';
import { forgetStyleFiles, loadStyle } from './csl-loader';
import { MAX_DOCX_BYTES } from './zip-budget';
import {
  main,
  targetWriter,
  parseArgs,
  detectDirection,
  deriveDocxToMdPaths,
  deriveMdToDocxPath,
  resolveAuthor,
  assertNoDocxToMdConflicts,
  assertNoMdToDocxConflict,
  mdExportFormat
} from './cli';

test('Property 1: Extension-based dispatch correctness', () => {
  fc.assert(
    fc.property(
      fc.string({ minLength: 1, maxLength: 20 }).filter(s => !s.includes('/')),
      (filename) => {
        const docxPath = filename + '.docx';
        const mdPath = filename + '.md';
        const otherPath = filename + '.txt';

        expect(detectDirection(docxPath)).toBe('docx-to-md');
        expect(detectDirection(mdPath)).toBe('md-to-docx');
        expect(() => detectDirection(otherPath)).toThrow('Unsupported file type ".txt". Use .docx or .md');
      }
    ),
    { numRuns: 100 }
  );
});

test('path derivation strips extension case-insensitively', () => {
  const derivedDocx = deriveDocxToMdPaths('/tmp/paper.DOCX');
  expect(derivedDocx.mdPath).toBe('/tmp/paper.md');
  expect(derivedDocx.bibPath).toBe('/tmp/paper.bib');

  const derivedDocxWithOutput = deriveDocxToMdPaths('/tmp/paper.DOCX', '/tmp/output.MD');
  expect(derivedDocxWithOutput.mdPath).toBe('/tmp/output.md');
  expect(derivedDocxWithOutput.bibPath).toBe('/tmp/output.bib');

  expect(deriveMdToDocxPath('/tmp/paper.MD')).toBe('/tmp/paper.docx');
});

test('Property 2: Argument parser preserves all flag values', () => {
  fc.assert(
    fc.property(
      fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._-]{0,9}$/), // Start with letter to avoid flag-like strings
      fc.option(fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._-]{0,9}$/)),
      fc.boolean(),
      fc.constantFrom('authorYearTitle', 'authorYear', 'numeric'),
      fc.option(fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._-]{0,9}$/)),
      fc.option(fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._-]{0,9}$/)),
      fc.option(fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9 ._-]{0,9}$/)),
      (inputPath, outputPath, force, citationKeyFormat, bibPath, templatePath, authorName) => {
        const args = ['node', 'cli.js', inputPath];
        
        if (outputPath) {
          args.push('--output', outputPath);
        }
        if (force) {
          args.push('--force');
        }
        args.push('--citation-key-format', citationKeyFormat);
        if (bibPath) {
          args.push('--bib', bibPath);
        }
        if (templatePath) {
          args.push('--template', templatePath);
        }
        if (authorName) {
          args.push('--author', authorName);
        }

        const result = parseArgs(args);

        expect(result.inputPath).toBe(inputPath);
        expect(result.outputPath).toBe(outputPath || undefined);
        expect(result.force).toBe(force);
        expect(result.citationKeyFormat).toBe(citationKeyFormat);
        expect(result.bibPath).toBe(bibPath || undefined);
        expect(result.templatePath).toBe(templatePath || undefined);
        expect(result.authorName).toBe(authorName || undefined);
      }
    ),
    { numRuns: 100 }
  );
});

test('parseArgs handles defaults correctly', () => {
  const result = parseArgs(['node', 'cli.js', 'test.md']);
  
  expect(result.inputPath).toBe('test.md');
  expect(result.force).toBe(false);
  expect(result.citationKeyFormat).toBe('authorYearTitle');
  expect(result.cslCacheDir).toMatch(/.manuscript-markdown\/csl-cache$/);
});

test('parseArgs keeps tracked change attribution off unless asked', () => {
  expect(parseArgs(['node', 'cli.js', 'paper.docx']).trackedChangeAttribution).toBe(false);
  expect(parseArgs(['node', 'cli.js', 'paper.docx', '--tracked-change-attribution']).trackedChangeAttribution).toBe(true);
});

test('parseArgs throws on unknown flags', () => {
  expect(() => parseArgs(['node', 'cli.js', '--unknown'])).toThrow('Unknown option "--unknown"');
  expect(() => parseArgs(['node', 'cli.js', 'test.md', '--mixed-citation-style', 'unified']))
    .toThrow('Unknown option "--mixed-citation-style"');
});

test('parseArgs throws on invalid citation key format', () => {
  expect(() => parseArgs(['node', 'cli.js', 'test.md', '--citation-key-format', 'invalid']))
    .toThrow('Invalid citation key format "invalid". Use authorYearTitle, authorYear, or numeric');
});

test('parseArgs defaults tableIndent to 2 spaces', () => {
  const result = parseArgs(['node', 'cli.js', 'test.docx']);
  expect(result.tableIndent).toBe('  ');
});

test('parseArgs parses --table-indent', () => {
  const result = parseArgs(['node', 'cli.js', 'test.docx', '--table-indent', '4']);
  expect(result.tableIndent).toBe('    ');
});

test('parseArgs --table-indent 0 produces empty string', () => {
  const result = parseArgs(['node', 'cli.js', 'test.docx', '--table-indent', '0']);
  expect(result.tableIndent).toBe('');
});

test('parseArgs throws on invalid --table-indent', () => {
  expect(() => parseArgs(['node', 'cli.js', 'test.docx', '--table-indent', 'abc']))
    .toThrow('Invalid table indent "abc". Use a non-negative integer');
});

// Export took the styles of the .docx it replaced unless told not to, and
// scripts written then still pass the flag
test('parseArgs still accepts --no-template, which changes nothing', () => {
  expect(parseArgs(['node', 'cli.js', 'test.md', '--no-template'])).toEqual(parseArgs(['node', 'cli.js', 'test.md']));
});

test('parseArgs throws when value-taking flags are missing values', () => {
  const valueFlags = [
    '--output',
    '--citation-key-format',
    '--bib',
    '--template',
    '--author',
    '--install-csl',
    '--csl-cache-dir',
    '--table-indent'
  ];

  for (const flag of valueFlags) {
    expect(() => parseArgs(['node', 'cli.js', 'test.md', flag])).toThrow(`${flag} requires a value`);
    expect(() => parseArgs(['node', 'cli.js', 'test.md', flag, '--force'])).toThrow(`${flag} requires a value`);
  }
});

test('parseArgs throws when no input specified', () => {
  expect(() => parseArgs(['node', 'cli.js'])).toThrow('No input file specified');
});

test('Property 3: Output path derivation with --output override', () => {
  fc.assert(
    fc.property(
      fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._-]{0,9}$/),
      fc.option(fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._/-]{0,19}$/)),
      (inputBase, outputPath) => {
        const inputPath = inputBase + '.docx';
        const result = deriveDocxToMdPaths(inputPath, outputPath);
        
        if (outputPath) {
          const expectedBase = outputPath.replace(/\.md$/i, '');
          expect(result.mdPath).toBe(expectedBase + '.md');
          expect(result.bibPath).toBe(expectedBase + '.bib');
        } else {
          expect(result.mdPath).toBe(inputBase + '.md');
          expect(result.bibPath).toBe(inputBase + '.bib');
        }
      }
    ),
    { numRuns: 100 }
  );
});

test('Property 5: Dual conflict reporting for DOCX→MD', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  
  try {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._-]{0,9}$/),
        (basename) => {
          const inputPath = path.join(tempDir, basename + '.docx');
          const mdPath = path.join(tempDir, basename + '.md');
          const bibPath = path.join(tempDir, basename + '.bib');
          
          // Create conflicting files
          fs.writeFileSync(mdPath, 'test');
          fs.writeFileSync(bibPath, 'test');

          const { mdPath: derivedMd, bibPath: derivedBib } = deriveDocxToMdPaths(inputPath);
          expect(() => assertNoDocxToMdConflicts(derivedMd, derivedBib, false))
            .toThrow(/Output file\(s\) already exist:.*\.md.*\.bib/);
          
          // Clean up for next iteration
          fs.unlinkSync(mdPath);
          fs.unlinkSync(bibPath);
        }
      ),
      { numRuns: 100 }
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Property 4: Conflict detection respects --force', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  
  try {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9._-]{0,9}$/),
        fc.boolean(),
        (basename, force) => {
          const inputPath = path.join(tempDir, basename + '.md');
          const docxPath = deriveMdToDocxPath(inputPath);
          
          // Create conflicting file
          fs.writeFileSync(docxPath, 'test');
          
          if (force) {
            // Should not throw when force=true
            expect(() => assertNoMdToDocxConflict(docxPath, force)).not.toThrow();
          } else {
            // Should throw when force=false
            expect(() => assertNoMdToDocxConflict(docxPath, force))
              .toThrow(/Output file already exists:.*\.docx/);
          }
          
          // Clean up for next iteration
          fs.unlinkSync(docxPath);
        }
      ),
      { numRuns: 100 }
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Property 6: Author name resolution', () => {
  fc.assert(
    fc.property(
      fc.option(fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9 ._-]{0,19}$/)),
      (authorFlag) => {
        const result = resolveAuthor(authorFlag);
        
        if (authorFlag) {
          expect(result).toBe(authorFlag);
        } else {
          expect(result).toBe(os.userInfo().username);
        }
      }
    ),
    { numRuns: 100 }
  );
});

test('--blockquote-style parses valid values', () => {
  const quoteOpts = parseArgs(['node', 'cli.js', 'file.md', '--blockquote-style', 'Quote']);
  expect(quoteOpts.blockquoteStyle).toBe('Quote');

  const intenseOpts = parseArgs(['node', 'cli.js', 'file.md', '--blockquote-style', 'IntenseQuote']);
  expect(intenseOpts.blockquoteStyle).toBe('IntenseQuote');

  const githubOpts = parseArgs(['node', 'cli.js', 'file.md', '--blockquote-style', 'GitHub']);
  expect(githubOpts.blockquoteStyle).toBe('GitHub');
});

test('--blockquote-style is case-insensitive', () => {
  expect(parseArgs(['node', 'cli.js', 'file.md', '--blockquote-style', 'github']).blockquoteStyle).toBe('GitHub');
  expect(parseArgs(['node', 'cli.js', 'file.md', '--blockquote-style', 'QUOTE']).blockquoteStyle).toBe('Quote');
  expect(parseArgs(['node', 'cli.js', 'file.md', '--blockquote-style', 'intensequote']).blockquoteStyle).toBe('IntenseQuote');
});

test('--blockquote-style rejects invalid values', () => {
  expect(() => parseArgs(['node', 'cli.js', 'file.md', '--blockquote-style', 'Fancy'])).toThrow('Invalid blockquote style');
});

test('blockquoteStyle defaults to GitHub', () => {
  const opts = parseArgs(['node', 'cli.js', 'file.md']);
  expect(opts.blockquoteStyle).toBe('GitHub');
});

test('--colors parses valid values', () => {
  const githubOpts = parseArgs(['node', 'cli.js', 'file.md', '--colors', 'github']);
  expect(githubOpts.colors).toBe('github');

  const guttmacherOpts = parseArgs(['node', 'cli.js', 'file.md', '--colors', 'guttmacher']);
  expect(guttmacherOpts.colors).toBe('guttmacher');
});

test('--colors is case-insensitive', () => {
  expect(parseArgs(['node', 'cli.js', 'file.md', '--colors', 'GitHub']).colors).toBe('github');
  expect(parseArgs(['node', 'cli.js', 'file.md', '--colors', 'GUTTMACHER']).colors).toBe('guttmacher');
  expect(parseArgs(['node', 'cli.js', 'file.md', '--colors', 'Guttmacher']).colors).toBe('guttmacher');
});

test('--colors rejects invalid values', () => {
  expect(() => parseArgs(['node', 'cli.js', 'file.md', '--colors', 'rainbow'])).toThrow('Invalid color scheme');
});

test('colors defaults to guttmacher', () => {
  const opts = parseArgs(['node', 'cli.js', 'file.md']);
  expect(opts.colors).toBe('guttmacher');
});

test('DOCX→MD writes each warning of the conversion to stderr, as for a tracked formatting change it accepts', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  const { argv } = process;
  const { log, error } = console;
  const errors: unknown[] = [];
  try {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
    zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
      + '<w:p><w:r><w:rPr><w:b/><w:rPrChange w:id="1" w:author="Alice" w:date="2024-01-01T00:00:00Z"><w:rPr/></w:rPrChange></w:rPr><w:t>Bold</w:t></w:r></w:p>'
      + '</w:body></w:document>');
    const inputPath = path.join(tempDir, 'paper.docx');
    fs.writeFileSync(inputPath, await zip.generateAsync({ type: 'uint8array' }));
    process.argv = ['node', 'cli.js', inputPath];
    console.log = () => {};
    console.error = (message: unknown) => { errors.push(message); };
    await main();
    expect(fs.readFileSync(path.join(tempDir, 'paper.md'), 'utf8')).toContain('**Bold**');
    expect(errors).toEqual(['Warning: Accepted 1 tracked formatting change by Alice; Markdown has no syntax for it, so the text shows its new formatting.']);
  } finally {
    process.argv = argv;
    console.log = log;
    console.error = error;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('MD export format: --to, else a .pdf or .html --output, else docx', () => {
  expect(parseArgs(['node', 'cli', 'a.md', '--to', 'PDF']).to).toBe('pdf');
  expect(() => parseArgs(['node', 'cli', 'a.md', '--to', 'rtf'])).toThrow('Invalid output format "rtf". Use docx, pdf, html or md');
  expect(mdExportFormat({})).toBe('docx');
  expect(mdExportFormat({ outputPath: 'out/Paper.PDF' })).toBe('pdf');
  expect(mdExportFormat({ outputPath: 'out/Paper.HTML' })).toBe('html');
  expect(mdExportFormat({ outputPath: 'out/paper.docx' })).toBe('docx');
  expect(mdExportFormat({ to: 'docx', outputPath: 'x.pdf' })).toBe('docx');
  expect(deriveMdToDocxPath('/tmp/paper.md', undefined, 'pdf')).toBe('/tmp/paper.pdf');
});

async function runCli(args: string[]): Promise<string[]> {
  const { argv } = process;
  const { log } = console;
  const out: string[] = [];
  try {
    process.argv = ['node', 'cli.js', ...args];
    console.log = (line: unknown) => { out.push(String(line)); };
    await main();
  } finally {
    process.argv = argv;
    console.log = log;
  }
  return out;
}

test('a failed CSL download suggests an install command whose cache the next export uses offline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-csl-'));
  const paper = path.join(dir, 'paper.md');
  const cache = path.join(dir, 'style cache');
  const options = ['--csl-cache-dir', cache];
  const warnings: string[] = [];
  const { error } = console;
  const realFetch = globalThis.fetch;
  const requests: string[] = [];
  try {
    fs.writeFileSync(paper, '---\ncsl: test-journal\n---\n\nSee [@lee].\n');
    fs.writeFileSync(path.join(dir, 'paper.bib'), '@article{lee, author={Lee, Alice}, title={Example}, year={2025}}\n');
    console.error = message => { warnings.push(message); };
    globalThis.fetch = (async (url: string) => {
      requests.push(url);
      return requests.length === 2 ? new Response(loadStyle('nlm-brackets')) : new Response(null, { status: 404 });
    }) as unknown as typeof fetch;

    expect(await runCli([paper, ...options])).toEqual([path.join(dir, 'paper.docx')]);
    expect(warnings.join('\n')).toContain('Export completed without CSL citation formatting.');
    expect(warnings.join('\n')).toContain('HTTP 404');
    expect(warnings.join('\n')).toContain("manuscript-markdown --install-csl test-journal --csl-cache-dir '" + cache + "'");
    expect(fs.existsSync(cache)).toBe(false);

    warnings.length = 0;
    const saved = path.join(cache, 'test-journal.csl');
    expect(await runCli(['--install-csl', 'test-journal', ...options])).toEqual([saved]);
    expect(fs.readFileSync(saved, 'utf8')).toBe(loadStyle('nlm-brackets'));
    forgetStyleFiles();
    expect(await runCli(['--install-csl', 'test-journal.csl', ...options])).toEqual([saved]);
    await runCli([paper, ...options, '--force']);
    expect(warnings).toEqual([]);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEndWith('/test-journal.csl');
    expect(requests[1]).toBe(requests[0]);
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(dir, 'paper.docx')));
    expect(await zip.file('word/document.xml')!.async('string')).toContain('[1]');
  } finally {
    console.error = error;
    globalThis.fetch = realFetch;
    forgetStyleFiles();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--install-csl needs no input and leaves bundled styles and existing cache files alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-csl-'));
  const options = ['--csl-cache-dir', dir];
  try {
    expect(() => parseArgs(['bun', 'cli.ts', 'paper.md', '--install-csl', 'apa'])).toThrow('takes no input file');
    expect(await runCli(['--install-csl', 'apa', ...options])).toEqual(['CSL style "apa" is already bundled.']);
    expect(fs.readdirSync(dir)).toEqual([]);
    const target = path.join(dir, 'test-broken.csl');
    fs.writeFileSync(target, 'unreadable style');
    await expect(runCli(['--install-csl', 'test-broken', ...options])).rejects.toThrow(target);
    expect(fs.readFileSync(target, 'utf8')).toBe('unreadable style');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing local CSL path gets file advice, never an install command', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-csl-'));
  const { error } = console;
  const warnings: string[] = [];
  try {
    const paper = path.join(dir, 'paper.md');
    fs.writeFileSync(paper, '---\ncsl: styles/custom.csl\n---\n\nSee [@lee].\n');
    fs.writeFileSync(path.join(dir, 'paper.bib'), '@article{lee, author={Lee, Alice}, title={Example}, year={2025}}\n');
    console.error = message => { warnings.push(message); };
    await runCli([paper, '--csl-cache-dir', dir]);
    expect(warnings.join('\n')).toContain('CSL file "styles/custom.csl" not found');
    expect(warnings.join('\n')).toContain('local .csl file');
    expect(warnings.join('\n')).not.toContain('--install-csl');
    await expect(runCli(['--install-csl', 'styles/custom.csl', '--csl-cache-dir', dir])).rejects.toThrow('Invalid CSL style name');
  } finally {
    console.error = error;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reads a heading after a byte order mark, as some editors start a file with', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  try {
    const paper = path.join(dir, 'paper.md');
    fs.writeFileSync(paper, '\uFEFF# Bees\n\nText.\n');
    await runCli([paper]);
    const xml = await (await JSZip.loadAsync(fs.readFileSync(path.join(dir, 'paper.docx')))).file('word/document.xml')!.async('string');
    expect(xml).toMatch(/<w:pStyle w:val="Heading1"\/>(?:(?!<\/w:p>).)*<w:t[^>]*>Bees<\/w:t>/);
    await runCli([paper, '--to', 'md']);
    expect(fs.readFileSync(path.join(dir, 'paper.resolved.md'), 'utf8')).toStartWith('# Bees\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MD→PDF writes a PDF, and no .docx beside the source', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  try {
    const inputPath = path.join(tempDir, 'paper.md');
    fs.writeFileSync(inputPath, '# Title\n\nHello PDF.\n');

    expect(await runCli([inputPath, '--to', 'pdf'])).toEqual([path.join(tempDir, 'paper.pdf')]);
    expect(fs.readFileSync(path.join(tempDir, 'paper.pdf')).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(fs.existsSync(path.join(tempDir, 'paper.docx'))).toBe(false);

    await expect(runCli([inputPath, '--to', 'pdf'])).rejects.toThrow(/Output file already exists:.*paper\.pdf/);
    await expect(runCli([inputPath, '--to', 'pdf', '--output', path.join(tempDir, 'paper.docx')]))
      .rejects.toThrow('A PDF export needs a .pdf --output path');
    const other = path.join(tempDir, 'other.pdf');
    expect(await runCli([inputPath, '--output', other])).toEqual([other]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('--accept-changes exports the paper to PDF and HTML as it reads with its changes accepted', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  const file = (name: string) => path.join(tempDir, name);
  // What its pages draw, without the file's own date
  const drawn = async (name: string) => (await PDFDocument.load(fs.readFileSync(file(name)))).getPages().map(page => {
    const contents = page.node.Contents();
    return (contents instanceof PDFArray ? contents.asArray().map(ref => page.doc.context.lookup(ref)) : [contents])
      .map(stream => Buffer.from(decodePDFRawStream(stream as PDFRawStream).decode()).toString('latin1')).join('');
  });
  try {
    fs.writeFileSync(file('changed.md'), 'A {--first--}{++second++} draft.\n\n{--Gone.--}\n');
    fs.writeFileSync(file('accepted.md'), 'A second draft.\n');
    await runCli([file('accepted.md'), '--to', 'pdf']);
    await runCli([file('changed.md'), '--to', 'pdf']);
    expect(await drawn('changed.pdf')).not.toEqual(await drawn('accepted.pdf'));
    await runCli([file('changed.md'), '--to', 'pdf', '--accept-changes', '--force']);
    expect(await drawn('changed.pdf')).toEqual(await drawn('accepted.pdf'));

    await runCli([file('changed.md'), '--output', file('changed.html'), '--accept-changes']);
    expect(fs.readFileSync(file('changed.html'), 'utf8')).toContain('</style>\n<p>A second draft.</p>\n</main>');

    // Not where the changes would stay, unsaid
    for (const to of [[], ['--to', 'docx'], ['--to', 'md']]) {
      await expect(runCli([file('changed.md'), ...to, '--accept-changes'])).rejects.toThrow('--accept-changes needs --to pdf or --to html');
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('MD→DOCX reads no bibliography or embed that links to a device', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  const { error } = console;
  const errors: string[] = [];
  try {
    fs.symlinkSync('/dev/null', path.join(tempDir, 'refs.bib'));
    fs.symlinkSync('/dev/null', path.join(tempDir, 'data.csv'));
    const inputPath = path.join(tempDir, 'paper.md');
    fs.writeFileSync(inputPath, '---\nbibliography: refs.bib\n---\n\nSee [@a].\n\n<!-- embed: data.csv -->\n');
    console.error = (line: unknown) => { errors.push(String(line)); };
    await runCli([inputPath]);
    expect(errors.join('\n')).toContain('Bibliography "refs.bib" not found');
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(tempDir, 'paper.docx')));
    expect(await zip.file('word/document.xml')!.async('string')).toContain('could not embed data.csv');
  } finally {
    console.error = error;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

// A sidecar .bib can be a FIFO, whose read waits for a writer forever; run
// in a process of its own, so a hang is a failure, not a stuck suite
test.skipIf(process.platform === 'win32')('MD→DOCX and DOCX→MD read no sidecar .bib that is a FIFO', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  try {
    const { spawnSync } = await import('child_process');
    if (spawnSync('mkfifo', [path.join(tempDir, 'paper.bib')]).status !== 0) return;
    const inputPath = path.join(tempDir, 'paper.md');
    fs.writeFileSync(inputPath, 'See [@a].\n');
    const cli = path.join(import.meta.dir, 'cli.ts');
    const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { timeout: 15000, encoding: 'utf8' });
    const toDocx = run([inputPath]);
    expect(toDocx.signal).toBeNull();
    expect(toDocx.status).toBe(0);
    fs.renameSync(path.join(tempDir, 'paper.docx'), path.join(tempDir, 'other.docx'));
    fs.renameSync(path.join(tempDir, 'paper.bib'), path.join(tempDir, 'other.bib'));
    const toMd = run([path.join(tempDir, 'other.docx'), '--force']);
    expect(toMd.signal).toBeNull();
    expect({ status: toMd.status, stderr: toMd.stderr }).toEqual({ status: 0, stderr: expect.any(String) });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}, 60000);

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('DOCX→MD --force stops at a sidecar .bib it can\'t read, rather than write over it', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  try {
    const { convertMdToDocx } = await import('./md-to-docx');
    fs.writeFileSync(path.join(tempDir, 'paper.docx'), (await convertMdToDocx('Text.\n')).docx);
    const bib = path.join(tempDir, 'paper.bib');
    fs.writeFileSync(bib, '@article{kept, title={K}}\n');
    fs.chmodSync(bib, 0o000);
    await expect(runCli([path.join(tempDir, 'paper.docx'), '--force'])).rejects.toThrow(/EACCES/);
    fs.chmodSync(bib, 0o600);
    expect(fs.readFileSync(bib, 'utf8')).toContain('kept');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

// Which wrote it again with U+FFFD for each letter it couldn't read
test('DOCX→MD --force stops at a sidecar .bib that isn\'t UTF-8, before it writes anything', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-latin1-'));
  try {
    const { convertMdToDocx } = await import('./md-to-docx');
    const { docx } = await convertMdToDocx('Text [@a].', { bibtex: '@book{a, title = {A}}\n' });
    fs.writeFileSync(path.join(tempDir, 'paper.docx'), docx);
    const bib = Buffer.from('% Bibliothèque\n@book{b, title = {B}}\n', 'latin1');
    fs.writeFileSync(path.join(tempDir, 'paper.bib'), bib);
    await expect(runCli([path.join(tempDir, 'paper.docx'), '--force'])).rejects.toThrow(/paper\.bib is not UTF-8/);
    expect(fs.readFileSync(path.join(tempDir, 'paper.bib')).equals(bib)).toBe(true);
    expect(fs.existsSync(path.join(tempDir, 'paper.md'))).toBe(false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

// A .bib refused after the .md was written left a .md without it
test.skipIf(process.platform === 'win32')('DOCX→MD --force writes no .md where the .bib it writes is no regular file', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  try {
    const { spawnSync } = await import('child_process');
    const { convertMdToDocx } = await import('./md-to-docx');
    const { docx } = await convertMdToDocx('See [@a].\n', { bibtex: '@article{a, author={Doe, Jane}, title={T}, year={2020}}\n' });
    fs.writeFileSync(path.join(tempDir, 'paper.docx'), docx);
    if (spawnSync('mkfifo', [path.join(tempDir, 'paper.bib')]).status !== 0) return;
    fs.writeFileSync(path.join(tempDir, 'paper.md'), 'old\n');
    await expect(runCli([path.join(tempDir, 'paper.docx'), '--force'])).rejects.toThrow(/not a regular file/);
    expect(fs.readFileSync(path.join(tempDir, 'paper.md'), 'utf8')).toBe('old\n');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

// A file of any size can be named .docx, and was read whole before the
// archive's budget refused it
test('reads no .docx larger than an archive export can open', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  try {
    const big = path.join(tempDir, 'big.docx');
    // Sparse, so it takes no space
    fs.writeFileSync(big, '');
    fs.truncateSync(big, MAX_DOCX_BYTES + 1);
    await expect(runCli([big])).rejects.toThrow(/Larger than/);
    const inputPath = path.join(tempDir, 'paper.md');
    fs.writeFileSync(inputPath, 'Hello.\n');
    await expect(runCli([inputPath, '--template', big])).rejects.toThrow(/Larger than/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

// A folder's .bib can link to any file, whose text the merge kept as
// written in the regular file --force puts in the link's place
test.skipIf(process.platform === 'win32')('DOCX→MD --force merges nothing from a sidecar .bib it replaces as a symlink', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-outside-'));
  try {
    const secret = path.join(outside, 'secret.txt');
    fs.writeFileSync(secret, 'machine example.com password hunter2\n');
    fs.copyFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'sample.docx'), path.join(tempDir, 'paper.docx'));
    fs.symlinkSync(secret, path.join(tempDir, 'paper.bib'));
    await runCli([path.join(tempDir, 'paper.docx'), '--force']);
    const bib = fs.readFileSync(path.join(tempDir, 'paper.bib'), 'utf8');
    expect(bib).toContain('@article{');
    expect(bib).not.toContain('hunter2');
    expect(fs.readFileSync(secret, 'utf8')).toContain('hunter2');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

// A folder can hold its output's name as a symlink to a file elsewhere,
// which --force wrote through, over that file
test.skipIf(process.platform === 'win32')('--force replaces an output that is a symlink, leaving the file it points to', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-outside-'));
  try {
    const victim = path.join(outside, 'victim.txt');
    fs.writeFileSync(victim, 'keep me');
    const inputPath = path.join(tempDir, 'paper.md');
    fs.writeFileSync(inputPath, 'Hello.\n');
    fs.symlinkSync(victim, path.join(tempDir, 'paper.docx'));
    await runCli([inputPath, '--force']);
    expect(fs.readFileSync(victim, 'utf8')).toBe('keep me');
    expect(fs.lstatSync(path.join(tempDir, 'paper.docx')).isFile()).toBe(true);

    // And DOCX→MD's .md, and a dangling link's target is not made
    fs.renameSync(path.join(tempDir, 'paper.docx'), path.join(tempDir, 'other.docx'));
    const made = path.join(outside, 'made.md');
    fs.symlinkSync(made, path.join(tempDir, 'other.md'));
    await runCli([path.join(tempDir, 'other.docx'), '--force']);
    expect(fs.existsSync(made)).toBe(false);
    expect(fs.readFileSync(victim, 'utf8')).toBe('keep me');
    expect(fs.readFileSync(path.join(tempDir, 'other.md'), 'utf8')).toContain('Hello.');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

// Export reads the Markdown, and a Word file only where --template names it
test('MD→DOCX and MD→PDF take nothing from the .docx beside the source', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  try {
    const inputPath = path.join(tempDir, 'paper.md');
    const docxPath = path.join(tempDir, 'paper.docx');
    const pdfPath = path.join(tempDir, 'paper.pdf');
    fs.writeFileSync(inputPath, '# Title\n\nHello.\n');
    const parts = async (file: string) => {
      const zip = await JSZip.loadAsync(fs.readFileSync(file));
      return {
        styles: await zip.file('word/styles.xml')!.async('string'),
        // Less its revision ID, which differs with each export
        section: (await zip.file('word/document.xml')!.async('string')).match(/<w:pgSz[\s\S]*(?=<\/w:sectPr>)/)![0],
      };
    };
    const pageOf = async (file: string) => (await PDFDocument.load(fs.readFileSync(file))).getPage(0).getSize();
    await runCli([inputPath]);
    await runCli([inputPath, '--to', 'pdf']);
    const fresh = await parts(docxPath), freshPage = await pageOf(pdfPath);

    // As styled in Word: another font, and a small page
    const zip = await JSZip.loadAsync(fs.readFileSync(docxPath));
    const styled = {
      styles: fresh.styles.replace('</w:styles>', '<w:style w:type="paragraph" w:customStyle="1" w:styleId="FromWord"><w:name w:val="From Word"/></w:style></w:styles>'),
      section: fresh.section.replace(/<w:pgSz[^>]*\/>/, '<w:pgSz w:w="7200" w:h="9000"/>'),
    };
    expect(styled.section).not.toBe(fresh.section);
    zip.file('word/styles.xml', styled.styles);
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(fresh.section, () => styled.section));
    const edited = await zip.generateAsync({ type: 'nodebuffer' });
    fs.writeFileSync(docxPath, edited);

    await runCli([inputPath, '--to', 'pdf', '--force']);
    expect(await pageOf(pdfPath)).toEqual(freshPage);
    await runCli([inputPath, '--force']);
    expect(await parts(docxPath)).toEqual(fresh);

    // Named, even where it's the file replaced, it gives both its look
    fs.writeFileSync(docxPath, edited);
    await runCli([inputPath, '--to', 'pdf', '--force', '--template', docxPath]);
    expect(await pageOf(pdfPath)).toEqual({ width: 360, height: 450 });
    await runCli([inputPath, '--force', '--template', docxPath]);
    const kept = await parts(docxPath);
    expect(kept.styles).toContain('w:styleId="FromWord"');
    expect(kept.section).toContain('<w:pgSz w:w="7200" w:h="9000"/>');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

// A FIFO at the output's name waited for a writer forever, when export read
// the .docx there as a template before its conflict check
test.skipIf(process.platform === 'win32')('MD→DOCX never waits for a FIFO at the output\'s name', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  try {
    const { spawnSync } = await import('child_process');
    if (spawnSync('mkfifo', [path.join(tempDir, 'paper.docx')]).status !== 0) return;
    const inputPath = path.join(tempDir, 'paper.md');
    fs.writeFileSync(inputPath, 'Hello.\n');
    const cli = path.join(import.meta.dir, 'cli.ts');
    const result = spawnSync(process.execPath, [cli, inputPath], { timeout: 15000, encoding: 'utf8' });
    expect(result.signal).toBeNull();
    expect(result.stderr).toContain('Output file already exists');
    // Nor, forced, writes to it, whose open waited for a reader
    const forced = spawnSync(process.execPath, [cli, inputPath, '--force'], { timeout: 15000, encoding: 'utf8' });
    expect(forced.signal).toBeNull();
    expect(forced.stderr).toContain('Output is not a regular file');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}, 60000);

test('Word import restores nested Markdown files, and writes over existing ones only with --force', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-sections-'));
  const { error } = console;
  const warnings: string[] = [];
  try {
    const paper = path.join(dir, 'paper.md');
    const word = path.join(dir, 'paper.docx');
    const parts = path.join(dir, 'parts');
    fs.mkdirSync(parts);
    const source = '<!-- include: "parts/intro text.md" -->\n\n<!-- embed: results.md -->\n';
    const intro = '---\ntitle: Local only\n---\n\n# Introduction\n\n<!-- embed: methods.md -->\n';
    fs.writeFileSync(paper, source);
    fs.writeFileSync(path.join(parts, 'intro text.md'), intro);
    fs.writeFileSync(path.join(parts, 'methods.md'), 'Original.\n');
    fs.writeFileSync(path.join(dir, 'results.md'), 'Results.\n');
    await runCli([paper]);
    const zip = await JSZip.loadAsync(fs.readFileSync(word));
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('Original.', 'Edited.').replace('Results.', 'Revised.'));
    fs.writeFileSync(word, await zip.generateAsync({ type: 'uint8array' }));

    const fresh = path.join(dir, 'fresh');
    fs.mkdirSync(fresh);
    await runCli([word, '--output', path.join(fresh, 'paper.md')]);
    expect(fs.readFileSync(path.join(fresh, 'paper.md'), 'utf8')).toBe(source);
    expect(fs.readFileSync(path.join(fresh, 'parts', 'intro text.md'), 'utf8')).toBe(intro);
    expect(fs.readFileSync(path.join(fresh, 'parts', 'methods.md'), 'utf8')).toBe('Edited.\n');

    console.error = message => { warnings.push(message); };
    fs.writeFileSync(path.join(dir, 'results.imported.md'), 'A different draft.\n');
    const read = (name: string) => fs.readFileSync(path.join(dir, name), 'utf8');
    // To another name, beside the paper's own sections
    const written = await runCli([word, '--output', path.join(dir, 'returned.md')]);
    expect([read('parts/intro text.md'), read('parts/methods.md'), read('results.md'), read('results.imported.md')]).toEqual([intro, 'Original.\n', 'Results.\n', 'A different draft.\n']);
    expect(read('returned.md')).toBe('<!-- include: "parts/intro text.imported.md" -->\n\n<!-- embed: results.imported-2.md -->\n');
    expect(read('parts/intro text.imported.md')).toContain('<!-- embed: methods.imported.md -->');
    expect([read('parts/methods.imported.md'), read('results.imported-2.md')]).toEqual(['Edited.\n', 'Revised.\n']);
    expect(written).toContain(path.join(parts, 'intro text.imported.md'));
    expect(warnings.join('\n')).toContain('results.imported-2.md');

    // In place of the paper, whatever its files have since
    warnings.length = 0;
    fs.writeFileSync(path.join(parts, 'methods.md'), 'Original, and more since.\n');
    const before = fs.readdirSync(dir, { recursive: true }).length;
    const replaced = await runCli([word, '--force']);
    expect([read('paper.md'), read('parts/intro text.md'), read('parts/methods.md'), read('results.md')]).toEqual([source, intro, 'Edited.\n', 'Revised.\n']);
    expect(fs.readdirSync(dir, { recursive: true })).toHaveLength(before);
    expect(warnings).toEqual([]);
    for (const file of [paper, path.join(parts, 'methods.md'), path.join(dir, 'results.md')]) expect(replaced).toContain(file);

    const next = path.join(dir, 'again.docx');
    await runCli([paper, '--output', next]);
    const again = await JSZip.loadAsync(fs.readFileSync(next));
    const second = await again.file('word/document.xml')!.async('string');
    expect(second).toContain('Edited.');
    expect(second).toContain('Revised.');
    expect(second).not.toContain('Original.');
  } finally {
    console.error = error;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// To Word and back in place, with nothing changed there: Git shows no change
test.each([
  ['LF', (text: string) => text],
  ['CRLF', (text: string) => text.replace(/\n/g, '\r\n')],
  ['a byte order mark', (text: string) => '\uFEFF' + text],
])('a paper no one edited in Word leaves every file in its folder as it was, with %s', async (_name, write) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-round-trip-'));
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const files: Record<string, string | Buffer> = {
      'paper.md': write('---\ntitle: A paper\nbibliography: refs\n---\n\nWrapped *lines*, as\nmost editors write [@smith2020].\n\n\n* An item\n* Another\n\n![A *map*](figures/a map.png){#fig-map}\n\n{{< include sections/methods.md >}}\n\n<!-- embed: counts.csv -->\n'),
      'sections/methods.md': write('Methods\n-------\n\nSee __this__ and @fig-map.\n\n![](s.png)\n\n<!-- include: "more/data sources.md" -->'),
      'sections/more/data sources.md': write('1) First\n2) Second\n\n|a|b|\n|-|-|\n|c|d|\n\n\n'),
      'sections/s.png': png,
      'figures/a map.png': png,
      'counts.csv': 'a,b\n1,2\n',
      'refs.bib': write('% My own file\n@article{smith2020,\n  title = "A {Title}",\n  author = {Smith, Ann},\n  year = 2020,\n}\n\n@book{unused,\n  title = {Not cited}\n}'),
    };
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    await runCli([path.join(dir, 'paper.md')]);
    await runCli([path.join(dir, 'paper.docx'), '--force']);
    fs.unlinkSync(path.join(dir, 'paper.docx'));
    const left = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
    expect(left.sort()).toEqual(Object.keys(files).sort());
    for (const [name, text] of Object.entries(files)) expect([name, fs.readFileSync(path.join(dir, name)).toString('latin1')]).toEqual([name, Buffer.from(text as string).toString('latin1')]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The .bib goes by the name the paper reads it by, or it would find none
test('import of a Word file alone writes the bibliography by the name the paper gives it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-bib-name-'));
  try {
    const entry = '@article{smith2020,\n  author = {Smith, Ann},\n  title = {One},\n  year = {2020},\n}\n';
    const write = async (name: string, bibliography: string) => {
      const from = path.join(dir, name + '-from'), to = path.join(dir, name);
      fs.mkdirSync(path.join(from, 'refs'), { recursive: true });
      fs.mkdirSync(to);
      const text = '---\nbibliography: ' + bibliography + '\n---\n\nSee [@smith2020].\n';
      fs.writeFileSync(path.join(from, 'paper.md'), text);
      fs.writeFileSync(path.resolve(from, bibliography.endsWith('.bib') ? bibliography : bibliography + '.bib'), entry);
      await runCli([path.join(from, 'paper.md'), '--output', path.join(to, 'paper.docx')]);
      return { to, text };
    };
    const filesOf = (folder: string) => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(found => found.isFile()).map(found => path.relative(folder, path.join(found.parentPath, found.name)).split(path.sep).join('/')).sort();
    for (const [name, bibliography, file] of [['own', 'my refs', 'my refs.bib'], ['folder', 'refs/all.bib', 'refs/all.bib'], ['above', '../shared.bib', 'paper.bib']]) {
      const { to, text } = await write(name, bibliography);
      if (name === 'above') fs.rmSync(path.join(dir, 'shared.bib'));
      await runCli([path.join(to, 'paper.docx')]);
      expect(filesOf(to)).toEqual([file, 'paper.docx', 'paper.md'].sort());
      expect(fs.readFileSync(path.join(to, 'paper.md'), 'utf8')).toBe(text);
      expect(fs.readFileSync(path.join(to, ...file.split('/')), 'utf8')).toContain('@article{smith2020');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('a section path through a directory symlink stays inline on import', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-section-link-'));
  const { error } = console;
  const warnings: string[] = [];
  try {
    const root = path.join(dir, 'import');
    fs.mkdirSync(root);
    fs.mkdirSync(path.join(dir, 'parts'));
    fs.writeFileSync(path.join(dir, 'parts', 'intro.md'), 'Keep this text.\n');
    fs.writeFileSync(path.join(dir, 'paper.md'), '<!-- include: parts/intro.md -->\n');
    await runCli([path.join(dir, 'paper.md')]);
    fs.symlinkSync(dir, path.join(root, 'parts'));
    console.error = message => { warnings.push(message); };
    await runCli([path.join(dir, 'paper.docx'), '--output', path.join(root, 'paper.md'), '--force']);
    expect(fs.existsSync(path.join(dir, 'intro.md'))).toBe(false);
    expect(fs.readFileSync(path.join(root, 'paper.md'), 'utf8')).toContain('Keep this text.');
    expect(warnings.join('\n')).toContain('inline');
  } finally {
    console.error = error;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the configured bibliography warning sees citations in Markdown sections', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-section-cite-'));
  const { error } = console;
  const warnings: string[] = [];
  try {
    fs.writeFileSync(path.join(dir, 'paper.md'), '---\nbibliography: missing.bib\n---\n\n<!-- include: intro.md -->\n');
    fs.writeFileSync(path.join(dir, 'intro.md'), '---\nbibliography: unused.bib\n---\n\nSee [@example].\n');
    console.error = message => { warnings.push(message); };
    await runCli([path.join(dir, 'paper.md')]);
    expect(warnings.join('\n')).toContain('Bibliography "missing.bib" not found');
    expect(warnings.join('\n')).not.toContain('unused.bib');
  } finally {
    console.error = error;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('--replace-target updates linked Word and PDF files in place', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-link-'));
  try {
    const input = path.join(dir, 'paper.md');
    fs.writeFileSync(input, 'Updated paper.');
    fs.mkdirSync(path.join(dir, 'Shared files'));
    for (const ext of ['docx', 'pdf']) {
      const link = path.join(dir, 'paper.' + ext);
      const relative = 'Shared files/review.' + ext;
      const target = path.join(dir, relative);
      fs.writeFileSync(target, Buffer.alloc(2_000_000));
      const ino = fs.statSync(target).ino;
      fs.symlinkSync(relative, link);
      const args = [input, '--output', link];
      await expect(runCli(args)).rejects.toThrow(/already exists/);
      await runCli([...args, '--replace-target']);
      expect(fs.readlinkSync(link)).toBe(relative);
      expect(fs.statSync(target).ino).toBe(ino);
      const bytes = fs.readFileSync(target);
      expect(bytes.length).toBeLessThan(2_000_000);
      if (ext === 'pdf') expect(bytes.toString('ascii', 0, 5)).toBe('%PDF-');
      else expect(await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string')).toContain('Updated paper.');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('--replace-target requires a live export symlink and cannot overwrite the source', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-link-'));
  try {
    const input = path.join(dir, 'paper.md');
    const link = path.join(dir, 'paper.docx');
    fs.writeFileSync(input, 'Keep source');
    const args = [input, '--replace-target'];
    await expect(runCli(args)).rejects.toThrow(/symlink/);
    fs.writeFileSync(link, 'Keep output');
    await expect(runCli(args)).rejects.toThrow(/symlink/);
    await expect(runCli([link, '--replace-target'])).rejects.toThrow(/Markdown export/);
    expect(fs.readFileSync(link, 'utf8')).toBe('Keep output');
    fs.unlinkSync(link);
    fs.linkSync(input, path.join(dir, 'alias.docx'));
    for (const target of ['missing.docx', '.', 'alias.docx', 'paper.md', '/dev/null']) {
      fs.symlinkSync(target, link);
      await expect(runCli(args)).rejects.toThrow(/--replace-target/);
      await expect(runCli([...args, '--force'])).rejects.toThrow(/--force/);
      expect(fs.readlinkSync(link)).toBe(target);
      fs.unlinkSync(link);
    }
    expect(fs.existsSync(path.join(dir, 'missing.docx'))).toBe(false);
    expect(fs.readFileSync(input, 'utf8')).toBe('Keep source');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('--replace-target stops if sync edits or replaces the file during conversion', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-sync-'));
  try {
    const input = path.join(dir, 'paper.md');
    const link = path.join(dir, 'paper.docx');
    const target = path.join(dir, 'shared.docx');
    fs.writeFileSync(input, 'Draft');
    fs.writeFileSync(target, 'Original');
    fs.symlinkSync(target, link);
    const write = targetWriter(link, input, 'docx');
    fs.writeFileSync(target, 'Edited in Word');
    expect(() => write(new Uint8Array())).toThrow(/changed during export/);
    expect(fs.readFileSync(target, 'utf8')).toBe('Edited in Word');
    const retry = targetWriter(link, input, 'docx');
    fs.renameSync(target, target + '.old');
    fs.writeFileSync(target, 'New Word draft');
    expect(() => retry(new Uint8Array())).toThrow(/changed during export/);
    expect(fs.readFileSync(target, 'utf8')).toBe('New Word draft');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const failure of ['partial write', 'target moved']) {
  test.skipIf(process.platform === 'win32')('--replace-target keeps a recovery copy on ' + failure, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-recovery-'));
    const input = path.join(dir, 'paper.md');
    const link = path.join(dir, 'paper.docx');
    const target = path.join(dir, 'shared.docx');
    fs.writeFileSync(input, 'Draft');
    fs.writeFileSync(target, 'Original Word draft');
    fs.symlinkSync(target, link);
    const truncate = fs.ftruncateSync;
    const hook = spyOn(fs, 'ftruncateSync').mockImplementationOnce((fd, len) => {
      truncate(fd, len);
      if (failure === 'partial write') {
        fs.writeSync(fd, 'partial');
        throw new Error('disk full');
      }
      fs.renameSync(target, target + '.old');
      fs.writeFileSync(target, 'Synced draft');
    });
    try {
      let message = '';
      try { targetWriter(link, input, 'docx')(Buffer.from('Export')); }
      catch (err) { message = String(err); }
      expect(message).toContain(failure === 'partial write' ? 'disk full' : 'changed during export');
      if (failure === 'target moved') expect(fs.readFileSync(link, 'utf8')).toBe('Synced draft');
      const backup = message.split('Recovery copy: ')[1];
      expect(backup).toBeDefined();
      expect(fs.readFileSync(backup, 'utf8')).toBe('Original Word draft');
      fs.unlinkSync(backup);
      fs.rmdirSync(path.dirname(backup));
    } finally {
      hook.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test.skipIf(process.platform === 'win32')('--replace-target leaves the original intact if the recovery copy fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-no-space-'));
  const input = path.join(dir, 'paper.md');
  const link = path.join(dir, 'paper.pdf');
  const target = path.join(dir, 'shared.pdf');
  fs.writeFileSync(input, 'Draft');
  fs.writeFileSync(target, 'Original PDF');
  fs.symlinkSync(target, link);
  const hook = spyOn(fs, 'fsyncSync').mockImplementationOnce(() => { throw new Error('disk full'); });
  try {
    expect(() => targetWriter(link, input, 'pdf')(Buffer.from('Export'))).toThrow(/disk full/);
    expect(fs.readFileSync(link, 'utf8')).toBe('Original PDF');
  } finally {
    hook.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
