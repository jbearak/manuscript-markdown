import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { isMarkdownLanguageId } from './markdown-language';

describe('Markdown language IDs', () => {
  it('recognizes only Markdown and Python Markdown', () => {
    for (const id of ['markdown', 'python-markdown']) expect(isMarkdownLanguageId(id)).toBe(true);
    for (const id of [undefined, '', 'plaintext', 'Markdown', 'python', 'other-markdown', 'markdown-extra']) {
      expect(isMarkdownLanguageId(id)).toBe(false);
    }
  });

  const readJson = (file: string) => JSON.parse(readFileSync(join(__dirname, '..', file), 'utf8'));
  const { activationEvents, contributes } = readJson('package.json');

  it('activates and wraps words in either language without registering Python Markdown', () => {
    for (const id of ['markdown', 'python-markdown']) {
      expect(activationEvents).toContain('onLanguage:' + id);
      expect(contributes.configurationDefaults['[' + id + ']']).toEqual(contributes.configurationDefaults['[markdown]']);
    }
    expect(contributes.languages.map((language: { id: string }) => language.id)).not.toContain('python-markdown');
  });

  it('covers both languages in every menu, keybinding and command condition', () => {
    // Check each language comparison independently, even in a compound clause.
    function check(value: unknown) {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        if ((key === 'when' || key === 'enablement') && typeof child === 'string') {
          const rest = child.replace(/\b(?:editor|resource)LangId =~ \/\^\(markdown\|python-markdown\)\$\//g, '');
          expect(rest).not.toMatch(/\b\w*LangId\b[^&|]*\bmarkdown\b/);
        } else {
          check(child);
        }
      }
    }
    check(contributes);
  });

  it('scopes each manuscript snippet to both languages', () => {
    for (const contribution of contributes.snippets) {
      for (const snippet of Object.values(readJson(contribution.path)) as { scope?: string }[]) {
        expect((contribution.language ?? snippet.scope)?.split(',')).toEqual(['markdown', 'python-markdown']);
      }
    }
  });

  it('injects both grammars into the Markdown and Zensical scopes', () => {
    for (const grammar of contributes.grammars) {
      expect(grammar.injectTo).toEqual(['text.html.markdown', 'text.html.markdown.python']);
    }
  });
});
