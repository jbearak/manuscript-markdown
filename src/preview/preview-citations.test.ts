import { describe, test, expect, spyOn } from 'bun:test';
import { heapStats } from 'bun:jsc';
import fc from 'fast-check';
import MarkdownIt from 'markdown-it';
import JSZip from 'jszip';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from './manuscript-markdown-plugin';
import { citationHtml, citationPopups, clearPreviewCitationCaches, MAX_DOCUMENT_POPUP_CHARS, previewCitationCacheSizes, previewCitationFileChanged, previewCitationPrescans, previewCitations, readBibliographyFile, type PreviewCitationOptions } from './preview-citations';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { citationKeysAsExported, prescanCitations, preprocessGridTables } from '../md-to-docx';
import { convertMdToOlderDocx as convertMdToDocx } from '../../test/paper';
import { extractFootnoteDefinitions, parseMd } from '../md-to-docx-parse';
import { convertDocx } from '../converter';
import * as mdToDocx from '../md-to-docx';
import { createCiteprocEngineLocal } from '../md-to-docx-citations';
import { bibliographyShown, CITATION_TEXT_WARNING, citationShown, generateFallbackText, MAX_DOCUMENT_CITATION_TEXT, type CiteprocEngine } from '../citation-engine';
import { parseBibtex } from '../bibtex-parser';

const citeproc = require('citeproc') as { Engine: { prototype: CiteprocEngine } };

const BIB = `@article{smith2020,
  author = {Smith, Alice and Jones, Bob},
  title = {Effects of climate on agriculture},
  journal = {Journal of Testing},
  volume = {10},
  pages = {1--15},
  year = {2020}
}

@book{doe2019,
  author = {Doe, Jane},
  title = {A Book about \\$5 Things},
  publisher = {Test Press},
  year = {2019}
}

@article{lee2021,
  author = {Lee, Kim},
  title = {Pistachio volatiles},
  journal = {Frozen Desserts},
  year = {2021}
}

@article{smith2020b,
  author = {Smith, Alice and Jones, Bob},
  title = {More effects},
  journal = {Journal of Testing},
  year = {2020}
}
`;

const DOC_PATH = '/project/paper.md';
const BIB_PATH = '/project/refs/paper refs.bib';

/** Options that read `bib` as the document's .bib file, or none for null */
function citationOptions(bib: string | null = BIB): PreviewCitationOptions {
  return { readBibliography: () => (bib === null ? undefined : { path: BIB_PATH, text: bib }) };
}

function render(markdown: string, options: PreviewCitationOptions = citationOptions(), docPath: string | undefined = DOC_PATH): string {
  const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
  md.manuscriptCitationOptions = options;
  md.use(manuscriptMarkdownPlugin);
  return md.render(markdown, docPath ? { currentDocument: docPath } : {});
}

function decodeEntities(text: string): string {
  return text.replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** The text a browser shows of `html`: popups out, a <br> a line end */
function shownText(html: string): string {
  let out = html;
  // Each popup, which holds spans in spans
  for (;;) {
    const at = out.indexOf('<span class="manuscript-markdown-citation-popup"');
    if (at < 0) break;
    let depth = 0;
    const tags = /<(\/?)span\b[^>]*>/g;
    tags.lastIndex = at;
    let end = out.length;
    for (let m = tags.exec(out); m; m = tags.exec(out)) {
      depth += m[1] ? -1 : 1;
      if (depth === 0) { end = m.index + m[0].length; break; }
    }
    out = out.slice(0, at) + out.slice(end);
  }
  return decodeEntities(out.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, ''));
}

/** The preview's paragraphs, the bibliography's entries and its notes of missing keys */
function previewParts(html: string): { paragraphs: string[]; entries: string[]; notes: string[] } {
  const bibAt = html.indexOf('<div class="manuscript-markdown-bibliography');
  const body = bibAt >= 0 ? html.slice(0, bibAt) : html;
  const bib = bibAt >= 0 ? html.slice(bibAt) : '';
  return {
    paragraphs: [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map(m => shownText(m[1])),
    entries: [...bib.matchAll(/<div class="csl-entry[^>]*>([\s\S]*?)<\/div>/g)].map(m => shownText(m[1])),
    notes: [...bib.matchAll(/<p class="manuscript-markdown-missing-citation">([\s\S]*?)<\/p>/g)].map(m => shownText(m[1])),
  };
}

/** The text Word shows of a paragraph's XML: its text, tabs and breaks,
 *  not a field's instructions nor deleted text */
function wordText(paragraphXml: string): string {
  let text = '';
  for (const m of paragraphXml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)) {
    text += m[0] === '<w:tab/>' ? '\t' : m[0] === '<w:br/>' ? '\n' : decodeEntities(m[1]);
  }
  return text;
}

/** Word's paragraphs, the bibliography field's entries and the notes of missing keys after it */
async function wordParts(markdown: string, bibtex: string | null = BIB): Promise<{ paragraphs: string[]; entries: string[]; notes: string[] }> {
  const result = await convertMdToDocx(markdown, { bibtex: bibtex ?? undefined });
  const zip = await JSZip.loadAsync(result.docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  const paragraphs = [...xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map(m => m[1]);
  const entries: string[] = [];
  const notes: string[] = [];
  const body: string[] = [];
  let inBibliography = false;
  for (const p of paragraphs) {
    if (p.includes('ZOTERO_BIBL')) { inBibliography = !p.includes('w:fldCharType="end"'); continue; }
    if (inBibliography) {
      if (p.includes('w:fldCharType="end"')) { inBibliography = false; continue; }
      entries.push(wordText(p));
      continue;
    }
    const text = wordText(p);
    if (/^Citation data for @.* was not found in the bibliography file\.$/.test(text)) notes.push(text);
    else if (text) body.push(text);
  }
  return { paragraphs: body, entries, notes };
}

const PARITY_DOC = (csl: string) => `---
csl: ${csl}
---

First [@smith2020] and again [@smith2020, p. 4]. See [see @doe2019, chap. 2; @lee2021].

Author suppressed [-@lee2021], two of a kind [@smith2020b; @smith2020] and a missing one [@nobody; @doe2019].

Missing alone [@ghost]. Inserted {++[@lee2021]++} and highlighted {==[@doe2019, pp. 3-5]==}.

| Source | Note |
|--------|------|
| [@smith2020b] | a table cell |

Last, with a note[^n] whose citation registers where it is.

[^n]: Cited in a note [@lee2021].
`;

describe('preview citations match Word export', () => {
  for (const csl of ['apa', 'chicago-author-date', 'ieee', 'chicago-notes-bibliography', 'modern-language-association']) {
    test(csl + ': each paragraph, bibliography entry and missing-key note', async () => {
      const markdown = PARITY_DOC(csl);
      const word = await wordParts(markdown);
      const preview = previewParts(render(markdown));
      // The paragraphs Word has, with citations as its fields show them;
      // the preview lists the note after the bibliography, and the table's
      // cell is no paragraph there
      const previewParagraphs = preview.paragraphs;
      const wordParagraphs = word.paragraphs.filter(p => p !== 'Source' && p !== 'Note' && p !== 'a table cell' && !p.startsWith('Cited in a note'));
      const previewCell = render(markdown).match(/<td>([\s\S]*?)<\/td>/)![1];
      const wordCell = word.paragraphs[word.paragraphs.indexOf('Note') + 1];
      // Word's note reference is its number, as the preview's is
      expect(previewParagraphs.map(p => p.replace('note1 whose', 'note¹ whose'))).toEqual(wordParagraphs.filter(p => p !== wordCell).map(p => p.replace(/note(\d)? whose/, 'note¹ whose')));
      expect(shownText(previewCell)).toBe(wordCell);
      expect(preview.entries).toEqual(word.entries);
      expect(preview.notes).toEqual(word.notes);
      expect(preview.entries.length).toBeGreaterThan(0);
      expect(preview.notes).toEqual([
        'Citation data for @nobody was not found in the bibliography file.',
        'Citation data for @ghost was not found in the bibliography file.',
      ]);
    });
  }

  test('a numeric style numbers citations in the order Word does, a note\'s where its reference is', async () => {
    const markdown = `---
csl: ieee
---

Note first[^a], then [@doe2019] and [@smith2020].

[^a]: In the note [@lee2021].
`;
    const word = await wordParts(markdown);
    const preview = previewParts(render(markdown));
    expect(preview.paragraphs[0]).toBe('Note first1, then [2] and [3].');
    expect(word.paragraphs[0].endsWith('then [2] and [3].')).toBe(true);
    expect(preview.entries).toEqual(word.entries);
    expect(preview.entries[0].startsWith('[1]')).toBe(true);
    // The note, listed after the bibliography, with its citation first
    const notes = render(markdown).split('class="manuscript-markdown-footnotes"')[1];
    expect(shownText(notes.match(/<p>([\s\S]*?)<\/p>/)![1])).toBe('In the note [1].');
  });

  test('without a style named, APA, as export defaults to', async () => {
    const markdown = 'As shown [@smith2020].\n';
    const word = await wordParts(markdown);
    const preview = previewParts(render(markdown));
    expect(preview.paragraphs).toEqual(word.paragraphs);
    expect(preview.paragraphs[0]).toBe('As shown (Smith & Jones, 2020).');
    expect(preview.entries).toEqual(word.entries);
  });

  test('without a .bib file, each citation as written and a note of each key, as Word', async () => {
    const markdown = 'As shown [@smith2020, p. 3] and [-@doe2019].\n';
    const word = await wordParts(markdown, null);
    const preview = previewParts(render(markdown, citationOptions(null)));
    expect(preview.paragraphs).toEqual(word.paragraphs);
    expect(preview.paragraphs[0]).toBe('As shown [@smith2020, p. 3] and [-@doe2019].');
    expect(preview.notes).toEqual(word.notes);
    expect(preview.notes).toHaveLength(2);
  });

  test('the missing-key notes in the source show nowhere, as export strips them', async () => {
    const markdown = 'Text [@ghost].\n\nCitation data for @ghost was not found in the bibliography file.\n';
    const word = await wordParts(markdown);
    const preview = previewParts(render(markdown));
    expect(preview.paragraphs).toEqual(['Text [@ghost].']);
    expect(preview.paragraphs).toEqual(word.paragraphs);
    expect(preview.notes).toEqual(word.notes);
  });
});

describe('preview citations', () => {
  test('a popup links to the key’s line across CR, LF and CRLF in the bibliography', () => {
    const bib = '@misc{a, title={One}}\r\n\r@misc{b, title={Two}}\n@misc{\rc, title={Three}}';
    const html = render('[@a; @b; @c]', citationOptions(bib));
    for (const line of [1, 3, 5]) expect(html).toContain('data-href="refs/paper%20refs.bib#L' + line + '"');
  });

  test('a citation shows the engine\'s text, with a popup of its entry and a link to its line in the .bib file', () => {
    const html = render('See [@doe2019, p. 3].\n');
    expect(html).toContain('<span class="manuscript-markdown-citation" data-citekeys="doe2019">(Doe, 2019, p. 3)');
    expect(html).toContain('<span class="manuscript-markdown-citation-entry">Doe, J. (2019). <i>A Book about $5 Things</i>. Test Press.</span>');
    // The .bib file from the document's folder, each segment encoded, at the key's line
    expect(html).toContain('<span class="manuscript-markdown-citation-source" data-href="refs/paper%20refs.bib#L10"');
    expect(html).toContain('>@doe2019 — paper refs.bib:10</span>');
  });

  test('the source URI addresses the extension with the key’s line fragment', () => {
    const uriBase = 'vscode://jbearak.manuscript-markdown';
    const html = render('See [@doe2019].\n', { ...citationOptions(), bibliographyActions: { uriBase } });
    expect(html).toContain('data-href="' + uriBase + '/bibliography/open?path=' + encodeURIComponent(BIB_PATH) + '#L10"');
  });

  test('a popup offers no Zotero sync or push, which act on the whole .bib file', () => {
    const uriBase = 'vscode://jbearak.manuscript-markdown';
    const html = render('See [@doe2019].\n', { ...citationOptions(), bibliographyActions: { uriBase, revealLabel: 'Show in Finder' } });
    expect(html).toContain('manuscript-markdown-citation-source');
    expect(html).not.toContain('Zotero');
    // Show in Finder is for an entry's attached file, not the .bib file
    expect(html).not.toContain('/bibliography/reveal?path=' + encodeURIComponent(BIB_PATH));
  });

  test('a popup gives an entry\'s links, as the editor\'s hover does: its DOI and URL, and each attached file to open or show', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preview-files-'));
    try {
      mkdirSync(join(dir, 'pdfs'));
      writeFileSync(join(dir, 'pdfs', 'Doe 2019.pdf'), '%PDF-1.4');
      const bibPath = join(dir, 'refs.bib');
      writeFileSync(join(dir, 'pdfs', 'extra.pdf'), '%PDF-1.4');
      const bib = '@book{doe2019,\n  author = {Doe, Jane},\n  title = {A Book},\n  year = {2019},\n  doi = {10.1000/xyz},\n'
        + '  url = {https://example.org/book},\n'
        + '  file = {Full Text:pdfs/Doe 2019.pdf:application/pdf;Extra:pdfs/extra.pdf:application/pdf;Gone:pdfs/gone.pdf:application/pdf}\n}\n';
      const uriBase = 'vscode://jbearak.manuscript-markdown';
      const options = (revealLabel?: string): PreviewCitationOptions => ({
        readBibliography: () => ({ path: bibPath, text: bib }),
        bibliographyActions: { uriBase, revealLabel },
      });
      const docPath = join(dir, 'paper.md');
      const local = render('See [@doe2019].\n', options('Show in Finder'), docPath);
      expect(local).toContain('data-href="https://doi.org/10.1000/xyz"');
      const openHref = uriBase + '/bibliography/open?path=' + encodeURIComponent(join(dir, 'pdfs', 'Doe 2019.pdf'));
      expect(local).toContain('Full Text — <span class="manuscript-markdown-citation-link" data-href="' + openHref + '"');
      // Show in Finder: the attached file, by the extension's URI handler
      expect(local).toContain('data-href="' + uriBase + '/bibliography/reveal?path=' + encodeURIComponent(join(dir, 'pdfs', 'Doe 2019.pdf')) + '"');
      expect(local).not.toContain('manuscript-markdown-citation-access');
      expect(local).toContain('Extra — ');
      expect(local.indexOf('>DOI</span>')).toBeGreaterThan(local.indexOf('Extra — '));
      expect(local).toMatch(/>Show in Finder<\/span> · <span [^>]+>DOI<\/span> · <span [^>]+>URL<\/span><\/span>/);
      // A file that isn't there offers neither
      expect(local).toContain('Gone — not found</span>');
      expect(local).not.toContain(encodeURIComponent('gone.pdf'));

      // Over SSH, say: open, but no Show in Finder
      const remote = render('See [@doe2019].\n', options(undefined), docPath);
      expect(remote).toContain('data-href="' + openHref + '"');
      expect(remote).not.toContain('/bibliography/reveal');
      expect(remote).not.toContain('Show in Finder');
      expect(remote).toMatch(/>Open file<\/span> · <span [^>]+>DOI<\/span>/);

      rmSync(join(dir, 'pdfs', 'Doe 2019.pdf'));
      rmSync(join(dir, 'pdfs', 'extra.pdf'));
      const missing = render('See [@doe2019].\n', options(), docPath);
      expect(missing).toContain('manuscript-markdown-citation-access');
      expect(missing).toContain('>Access via DOI</span>');
      expect(missing).toContain('>Access via URL</span>');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a key the .bib file hasn\'t shows its note in the popup, with no link', () => {
    const html = render('See [@ghost].\n');
    expect(html).toContain('manuscript-markdown-citation-entry-missing">Citation data for @ghost was not found in the bibliography file.</span>');
    expect(html).not.toContain('manuscript-markdown-citation-source');
  });

  test('live citations in captions share numbering with prose, leaving deletions and ordinary alt text alone', () => {
    const html = render([
      '---\ncsl: ieee\n---',
      '',
      'Kept {--[@doe2019]--} and {~~[@lee2021]~>[@smith2020]~~}.',
      '',
      '![Plain [@smith2020b]](other.png)',
      '',
      '![Map from [@doe2019]](map.png){#fig-map}',
      '',
      '| a |',
      '|---|',
      '| 1 |',
      '',
      ': Data from [@lee2021] {#tbl-data}',
      '',
      'Again [@doe2019] and [@smith2020].',
    ].join('\n'));
    expect(html).toContain('<del class="manuscript-markdown-deletion">[@doe2019]</del>');
    expect(html).toContain('[@lee2021]</del>');
    expect(html).toContain('alt="Plain [@smith2020b]"');
    expect(shownText(html)).toContain('Figure 1: Map from [2]');
    expect(shownText(html)).toContain('Table 1: Data from [3]');
    expect(shownText(html)).toContain('Again [2] and [1].');
    expect((html.match(/class="manuscript-markdown-citation"/g) ?? []).length).toBe(5);
    expect(previewParts(html).entries).toHaveLength(3);
  });

  test.each(['top', 'bottom'])('a %s caption and the cells cite in display order in preview and Word', async location => {
    const markdown = [
      '---\ncsl: ieee\ntbl-cap-location: ' + location + '\n---',
      'Start [@lee2021].',
      '| Source |\n|---|\n| [@smith2020] |',
      ': [@doe2019] {#tbl-data}',
      'Again [@doe2019] and [@lee2021].',
    ].join('\n\n');
    const caption = location === 'top' ? '[2]' : '[3]';
    const cell = location === 'top' ? '[3]' : '[2]';
    const html = render(markdown);
    const preview = previewParts(html);
    const word = await wordParts(markdown);
    expect(preview.paragraphs).toEqual(['Start [1].', 'Table 1: ' + caption, 'Again ' + caption + ' and [1].']);
    expect(shownText(html.match(/<td>([\s\S]*?)<\/td>/)![1])).toBe(cell);
    expect(word.paragraphs.filter(p => p !== cell && p !== 'Source')).toEqual(preview.paragraphs);
    expect(preview.entries).toEqual(word.entries);
    expect(preview.entries).toHaveLength(3);
  });

  test('a caption cites directly and in text a tracked change adds, leaving notes out of the scan', async () => {
    const markdown = [
      '---\ncsl: ieee\n---',
      '| a |\n|---|\n| 1 |',
      ': {++[@doe2019]++} [^n] {--[@lee2021]--}Data [@smith2020] {#tbl-x}',
      '[^n]: [@lee2021]',
    ].join('\n\n');
    const html = render(markdown);
    const word = await wordParts(markdown);
    expect(shownText(html)).toContain('Data [2]');
    expect(html).toContain('[@lee2021]</del>');
    expect(word.paragraphs).toContain('Table 1: [1] [^n] Data [2]');
    expect(previewParts(html).entries).toEqual(word.entries);
    expect(word.entries).toHaveLength(2);
  });

  test('a caption cites in highlighted text too, with a comment on it or none', async () => {
    const markdown = '---\ncsl: ieee\n---\n\n| a |\n|---|\n| 1 |\n\n: {==[@doe2019]==} {=={++[@smith2020]++}==}{>>Why?<<} {#tbl-x}\n\nText [@lee2021].\n';
    const html = render(markdown), word = await wordParts(markdown);
    expect(shownText(html)).toContain('Table 1: [1] [2]');
    expect(shownText(html)).toContain('Text [3].');
    expect(word.paragraphs).toContain('Table 1: [1] [2]');
    expect(previewParts(html).entries).toEqual(word.entries);
  });

  test('a native Mermaid caption registers its citation before prose', async () => {
    const markdown = [
      '---\ncsl: ieee\n---',
      '```mermaid\n%%| label: fig-flow\n%%| fig-cap: Flow [@doe2019]\nflowchart LR\nA-->B\n```',
      'Text [@smith2020].',
    ].join('\n\n');
    const html = render(markdown);
    const word = await wordParts(markdown);
    expect(shownText(html)).toContain('Figure 1: Flow [1]');
    expect(shownText(html)).toContain('Text [2].');
    expect(word.paragraphs).toEqual(['Figure 1: Flow [1]', 'Text [2].']);
    expect(previewParts(html).entries).toEqual(word.entries);
  });

  test('the bibliography goes where <!-- references --> is, or else at the end', () => {
    const marked = render('Text [@doe2019].\n\n<!-- references -->\n\n## Appendix\n\nMore.\n');
    expect(marked.indexOf('manuscript-markdown-bibliography')).toBeLessThan(marked.indexOf('Appendix'));
    const unmarked = render('Text [@doe2019].\n\n## Appendix\n\nMore.\n');
    expect(unmarked.indexOf('manuscript-markdown-bibliography')).toBeGreaterThan(unmarked.indexOf('Appendix'));
    expect(render('No citations.\n')).not.toContain('manuscript-markdown-bibliography');
  });

  test('bibliography-hanging-indent: false drops the hanging indent', () => {
    expect(render('Text [@doe2019].\n')).toContain('manuscript-markdown-bibliography manuscript-markdown-bibliography-hanging');
    expect(render('---\nbibliography-hanging-indent: false\n---\n\nText [@doe2019].\n')).toContain('<div class="manuscript-markdown-bibliography">');
  });

  test('a citation in a heading keeps the heading\'s text tokens, which the host reads its ID from', () => {
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptCitationOptions = citationOptions();
    md.use(manuscriptMarkdownPlugin);
    const tokens = md.parse('# Results [@doe2019]\n', { currentDocument: DOC_PATH });
    const inline = tokens.find(token => token.type === 'inline')!;
    expect(inline.children!.every(child => child.type === 'text')).toBe(true);
    expect(inline.children!.map(child => child.content).join('')).toBe('Results [@doe2019]');
    expect(md.renderer.render(tokens, md.options, { currentDocument: DOC_PATH })).toContain('(Doe, 2019)');
  });

  test('an entry with what a replacement string reads as special shows it as is', () => {
    const bib = BIB.replace('Test Press', "Cash \\$\\& \\$1 Press");
    const html = render('Text [@doe2019].\n', citationOptions(bib));
    expect(previewParts(html).entries[0]).toContain("Cash $& $1 Press");
    expect(shownText(html)).toContain("Cash $& $1 Press");
  });

  test('an engine made for an earlier render shows what a new one shows', () => {
    clearPreviewCitationCaches();
    const entries = parseBibtex(BIB);
    const first = 'A [@lee2021] then [@smith2020b; @smith2020] and [@doe2019].\n';
    const second = '---\ncsl: apa\n---\n\nB [@smith2020] then [@smith2020b] and [@lee2021, p. 2].\n';
    // Its bibliography read, as a render reads it, which makes its engine
    const earlier = previewCitations('---\ncsl: apa\n---\n\n' + first, DOC_PATH, citationOptions());
    expect(earlier.bibliography).toHaveLength(4);
    const reused = previewCitations(second, DOC_PATH, citationOptions());
    expect(reused.engine).toBe(earlier.engine);
    const fresh = createCiteprocEngineLocal(entries, 'apa').engine!;
    fresh.updateItems(['smith2020', 'smith2020b', 'lee2021']);
    for (const keys of [['smith2020'], ['smith2020b'], ['lee2021']]) {
      expect(citationShown({ keys, text: '' }, entries, reused.engine).fieldHtml).toBe(citationShown({ keys, text: '' }, entries, fresh).fieldHtml);
    }
    expect(reused.bibliography.map(entry => entry.keys)).toEqual([['lee2021'], ['smith2020'], ['smith2020b']]);
  });

  test('the .bib file is found as export finds it: the frontmatter\'s, beside the document, then the workspace\'s, then the document\'s name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preview-citations-'));
    try {
      mkdirSync(join(dir, 'docs'));
      const doc = join(dir, 'docs', 'paper.md');
      writeFileSync(join(dir, 'shared.bib'), '@misc{a, title = {Shared}}');
      writeFileSync(join(dir, 'docs', 'paper.bib'), '@misc{b, title = {Own}}');
      expect(readBibliographyFile(doc, 'shared.bib', dir)?.path).toBe(join(dir, 'shared.bib'));
      writeFileSync(join(dir, 'docs', 'shared.bib'), '@misc{c, title = {Beside}}');
      expect(readBibliographyFile(doc, 'shared', dir)?.path).toBe(join(dir, 'docs', 'shared.bib'));
      expect(readBibliographyFile(doc, 'missing.bib', dir)?.path).toBe(join(dir, 'docs', 'paper.bib'));
      expect(readBibliographyFile(doc, undefined, dir)?.text).toBe('@misc{b, title = {Own}}');
      // A change to the file is read again
      writeFileSync(join(dir, 'docs', 'paper.bib'), '@misc{b, title = {Own, changed}}');
      expect(readBibliographyFile(doc, undefined, dir)?.text).toBe('@misc{b, title = {Own, changed}}');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a deleted citation shows as written in every markup view, as Word stores deleted text', () => {
    for (const markup of ['all', 'simple', 'none', 'original'] as const) {
      const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
      md.manuscriptCitationOptions = citationOptions();
      md.manuscriptPreviewMarkup = markup;
      md.use(manuscriptMarkdownPlugin);
      const html = md.render('Kept {--[@doe2019]--} and {++[@lee2021]++}.\n', { currentDocument: DOC_PATH });
      if (markup === 'all' || markup === 'original') expect(shownText(html)).toContain('[@doe2019]');
      expect(html).not.toContain('data-citekeys="doe2019"');
      if (markup !== 'original') expect(html).toContain('data-citekeys="lee2021"');
    }
  });

  test('without a style, the popup shows the .bib file\'s record, with its link', () => {
    const html = render('---\ncsl: no-such-style\n---\n\nText [@doe2019].\n');
    expect(html).toContain('<span class="manuscript-markdown-citation-entry">Doe, Jane (2019). A Book about $5 Things</span>');
    expect(html).toContain('data-href="refs/paper%20refs.bib#L10"');
  });

  test('a citation in a link\'s text leaves the link whole: its popup holds no link', () => {
    const html = render('[before [@doe2019] after](https://example.org)\n');
    const link = html.slice(html.indexOf('<a href="https://example.org">'));
    expect(link.indexOf('</a>')).toBeGreaterThan(link.indexOf('after'));
    expect((link.slice(0, link.indexOf('</a>')).match(/<a\b/g) ?? []).length).toBe(1);
    expect(html).toContain('data-href="refs/paper%20refs.bib#L10"');
  });

  test('a document with no @ reads no .bib file', () => {
    let reads = 0;
    const html = render('# Title\n\nNo citations here.\n', { readBibliography: () => { reads++; return { path: BIB_PATH, text: BIB }; } });
    expect(reads).toBe(0);
    expect(html).not.toContain('manuscript-markdown-bibliography');
  });

  test('an embedded table is read once per render', () => {
    const reads: string[] = [];
    const resolver = {
      readFile: (path: string) => { reads.push(path); return new TextEncoder().encode(path.endsWith('.md') ? 'Embedded [@lee2021].\n' : 'a,b\n1,2\n'); },
      resolveRelative: (base: string, rel: string) => base.replace(/[^/]*$/, '') + rel,
    };
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptCitationOptions = citationOptions();
    md.manuscriptEmbedResolver = resolver;
    md.use(manuscriptMarkdownPlugin);
    md.render('Cited [@doe2019].\n\n<!-- embed: data.csv -->\n\n<!-- embed: part.md -->\n', { currentDocument: DOC_PATH });
    expect(reads.sort()).toEqual(['/project/data.csv', '/project/part.md']);
  });

  test('a .csl file found, or changed, after a render is read on the next', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preview-csl-'));
    try {
      const doc = join(dir, 'paper.md');
      const source = '---\ncsl: mine.csl\n---\n\nText [@doe2019].\n';
      const options = { readBibliography: () => ({ path: join(dir, 'paper.bib'), text: BIB }) };
      const shown = () => previewParts(render(source, options, doc)).paragraphs[0];
      expect(shown()).toBe('Text (Doe 2019).');
      const apa = readFileSync(join(import.meta.dir, '../csl-styles/apa.csl'), 'utf8');
      writeFileSync(join(dir, 'mine.csl'), apa);
      expect(shown()).toBe('Text (Doe, 2019).');
      writeFileSync(join(dir, 'mine.csl'), apa.replace(/<citation\b[\s\S]*<\/citation>/, '<citation><layout prefix="[" suffix="]"><text variable="title"/></layout></citation>'));
      clearPreviewCitationCaches();
      expect(shown()).toBe('Text [A Book about $5 Things].');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      clearPreviewCitationCaches();
    }
  });
});

describe('the popups a document\'s citations hold', () => {
  // Each citation held a copy of its entry: one of 100,000 characters
  // cited 400 times wrote 40 million
  test('show none past 16 million characters, and each citation\'s text still', () => {
    const bib = '@book{long,\n  author = {Doe, Jane},\n  title = {' + 'word '.repeat(20_000) + '},\n  year = {2019}\n}\n';
    const html = render('[@long] '.repeat(400) + '\n', citationOptions(bib));
    const popups = html.match(/manuscript-markdown-citation-popup/g)?.length ?? 0;
    expect(popups).toBeGreaterThan(100);
    expect(popups).toBeLessThan(200);
    expect(html.match(/<span class="manuscript-markdown-citation" /g)?.length).toBe(400);
    expect(html.length).toBeLessThan(20_000_000);
  });

  test('show each of a short entry\'s citations', () => {
    const html = render('[@doe2019] '.repeat(400) + '\n');
    expect(html.match(/manuscript-markdown-citation-popup/g)?.length).toBe(400);
  });
});

describe('preview citations read only what a document needs', () => {
  test('a document whose only @ is an email address reads no .bib file and makes no engine', () => {
    let reads = 0;
    const options: PreviewCitationOptions = { readBibliography: () => { reads++; return { path: BIB_PATH, text: BIB }; } };
    clearPreviewCitationCaches();
    render('Email team@example.org, or see [the site](https://example.org).\n', options);
    expect(reads).toBe(0);
    expect(previewCitationCacheSizes().engines).toBe(0);
  });

  test('a document with no cited entry makes no engine', () => {
    clearPreviewCitationCaches();
    expect(previewParts(render('See [@nobody].\n')).notes).toHaveLength(1);
    expect(previewCitationCacheSizes().engines).toBe(0);
  });

  test('a parse alone, as for the editor\'s outline and folding, makes no engine; rendering its tokens does', () => {
    // VS Code's Markdown language features parse each edit with the
    // preview's plugins and render nothing
    clearPreviewCitationCaches();
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptCitationOptions = citationOptions();
    md.use(manuscriptMarkdownPlugin);
    const source = 'As shown [@doe2019].\n\n# References\n\n<!-- references -->\n\nAfter.\n';
    const tokens = md.parse(source, { currentDocument: DOC_PATH });
    expect(previewCitationCacheSizes().engines).toBe(0);
    const html = md.renderer.render(tokens, md.options, { currentDocument: DOC_PATH });
    expect(previewCitationCacheSizes().engines).toBe(1);
    expect(html).toBe(render(source));
    const parts = previewParts(html);
    expect(parts.paragraphs[0]).toBe('As shown (Doe, 2019).');
    expect(parts.entries).toHaveLength(1);
  });

  test('a parse alone runs no pre-scan of export\'s; rendering its tokens runs one', () => {
    // The pre-scan parses the whole document as export does, the most of
    // a parse's work once citeproc's waits for a render
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptCitationOptions = citationOptions();
    md.use(manuscriptMarkdownPlugin);
    const source = 'As shown [@doe2019], not [@nobody].\n';
    const before = previewCitationPrescans();
    const tokens = md.parse(source, { currentDocument: DOC_PATH });
    expect(previewCitationPrescans()).toBe(before);
    const html = md.renderer.render(tokens, md.options, { currentDocument: DOC_PATH });
    expect(previewCitationPrescans()).toBe(before + 1);
    expect(html).toBe(render(source));
    const parts = previewParts(html);
    expect(parts.entries).toHaveLength(1);
    expect(parts.notes).toHaveLength(1);
  });

  test('a document that shows no bibliography renders as it did', () => {
    // The bibliography's token is there for any document that may cite, and empty for these
    const html = render('See [@fig-map] and write to [a@example.org].\n', citationOptions(null));
    const empty = render('');
    expect(html.startsWith(empty)).toBe(true);
    expect(html.slice(empty.length)).toMatch(/^<p>See .* and write to \[a@example\.org\]\.<\/p>\n$/);
  });

  test('where export\'s pre-scan can\'t read the document, its citations show as written', () => {
    const scan = spyOn(mdToDocx, 'citationKeysAsExported').mockImplementation(() => { throw new Error('unreadable'); });
    try {
      const html = render('As shown [@doe2019, p. 4].\n');
      const empty = render('');
      expect(html.startsWith(empty)).toBe(true);
      expect(html.slice(empty.length)).toBe('<p>As shown [@doe2019, p. 4].</p>\n');
    } finally {
      scan.mockRestore();
    }
  });

  /** How many times the engine of `source` renders a citation or its
   *  bibliography while `work` runs */
  function citeprocCalls(source: string, work: () => void): number {
    const engine = previewCitations(source, DOC_PATH, citationOptions()).engine!;
    const { makeCitationCluster, makeBibliography } = engine;
    let calls = 0;
    engine.makeCitationCluster = (...args) => { calls++; return makeCitationCluster.apply(engine, args); };
    engine.makeBibliography = (...args) => { calls++; return makeBibliography.apply(engine, args); };
    try {
      work();
    } finally {
      engine.makeCitationCluster = makeCitationCluster;
      engine.makeBibliography = makeBibliography;
    }
    return calls;
  }

  /** `markdown` rendered with nothing kept from a render before */
  function renderFresh(markdown: string): string {
    clearPreviewCitationCaches();
    return render(markdown);
  }

  test('an edit that changes no citation renders none again', () => {
    const source = 'As shown [@doe2019] and [@lee2021, p. 4].\n';
    const edited = source.replace('As shown', 'As was shown');
    const fresh = renderFresh(edited);
    clearPreviewCitationCaches();
    render(source);
    let html = '';
    expect(citeprocCalls(source, () => { html = render(edited); })).toBe(0);
    expect(html).toBe(fresh);
  });

  test('a new citation of a key already cited renders alone', () => {
    const source = 'As shown [@doe2019] and [@lee2021].\n';
    const edited = source + '\nAnd [-@lee2021, p. 9; see @doe2019].\n';
    const fresh = renderFresh(edited);
    clearPreviewCitationCaches();
    render(source);
    let html = '';
    expect(citeprocCalls(source, () => { html = render(edited); })).toBeGreaterThan(0);
    expect(html).toBe(fresh);
  });

  test('a citation of a new key renders the others again, as they may read differently', () => {
    const source = 'As shown [@smith2020].\n';
    const edited = source + '\nAnd [@smith2020b].\n';
    const fresh = renderFresh(edited);
    clearPreviewCitationCaches();
    const first = previewParts(render(source)).paragraphs[0];
    const html = render(edited);
    expect(html).toBe(fresh);
    // The year's suffix, which tells the two apart
    expect(first).toBe('As shown (Smith & Jones, 2020).');
    expect(previewParts(html).paragraphs[0]).toBe('As shown (Smith & Jones, 2020a).');
    // And back, where the key is cited no more
    expect(render(source)).toBe(renderFresh(source));
  });

  test('two documents of one .bib file and style each show their own citations', () => {
    const one = 'One [@smith2020].\n';
    const two = 'Two [@smith2020b; @smith2020].\n';
    const freshOne = renderFresh(one);
    const freshTwo = renderFresh(two);
    clearPreviewCitationCaches();
    expect(render(one)).toBe(freshOne);
    expect(render(two)).toBe(freshTwo);
    expect(render(one)).toBe(freshOne);
    expect(previewCitationCacheSizes().engines).toBe(1);
  });

  test('a citation export does not register changes no other, in a style that numbers works', () => {
    const table = '> | A |\n> | --- |\n> | [@doe2019] |\n\n';
    const source = (quoted: string) => '---\ncsl: ieee\n---\n\n' + quoted + 'As shown [@smith2020] and [see @lee2021].\n';
    const { paragraphs, entries } = previewParts(renderFresh(source(table)));
    expect(paragraphs).toEqual(['As shown [1] and see [2].']);
    expect(entries).toEqual(previewParts(renderFresh(source(''))).entries);
    expect(shownText(renderFresh(source(table)))).toContain('(Doe 2019)');
  });

  test('works of a year keep Word\'s letters as citations come and go', () => {
    const options = citationOptions(['a', 'b', 'c'].map(key => '@book{' + key + ',\n author = {Smith, Ann},\n title = {Title ' + key + '},\n year = {2001}\n}').join('\n'));
    const shown = (text: string) => previewParts(render('---\ncsl: chicago-author-date\n---\n\n' + text + '\n', options)).paragraphs[0];
    clearPreviewCitationCaches();
    expect(shown('[@b] [@a]')).toBe('(Smith 2001b) (Smith 2001a)');
    expect(shown('[@c] [@b] [@a]')).toBe('(Smith 2001c) (Smith 2001b) (Smith 2001a)');
    expect(shown('[@c] [@b]')).toBe('(Smith 2001b) (Smith 2001a)');
  });

  test('an author has initials only where another author cited shares the name, as in Word', async () => {
    const bib = '@book{smith, author = {Smith, Ann}, title = {Cities}, year = {2001}}\n'
      + '@incollection{lee, author = {Lee, Carol}, title = {Births}, booktitle = {A handbook}, editor = {Smith, Robert}, publisher = {P}, year = {2004}}\n'
      + '@book{bob, author = {Smith, Bob}, title = {Deaths}, year = {2005}}\n';
    const source = (text: string) => '---\ncsl: apa\n---\n\nBirths fell [@smith], as elsewhere [@lee].' + text + '\n';
    clearPreviewCitationCaches();
    for (const [text, name] of [['', 'Smith'], ['\n\n> | A |\n> | --- |\n> | [@bob] |', 'Smith'], [' And [@bob].', 'A. Smith'], ['', 'Smith']]) {
      expect(previewParts(render(source(text), citationOptions(bib))).paragraphs[0]).toStartWith('Births fell (' + name + ', 2001)');
      const { docx } = await convertMdToDocx(source(text), { bibtex: bib });
      expect(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).toContain('>(' + name + ', 2001)<');
    }
  });

  test('a citation export does not register still shows in the style', () => {
    // A table in a quote, which Word's pre-scan does not reach
    const html = render('> | A |\n> | --- |\n> | [@doe2019] |\n');
    expect(shownText(html)).toContain('(Doe, 2019)');
  });

  test('a citation only in a note still shows as export shows it', () => {
    const html = render('Text.[^1]\n\n[^1]: See [@doe2019].\n');
    expect(shownText(html)).toContain('Doe');
    expect(shownText(html)).not.toContain('@doe2019');
  });

  test('a missing-key note is still hidden in a document with no citation', () => {
    const html = render('Text.\n\nCitation data for @gone was not found in the bibliography file.\n');
    expect(shownText(html)).not.toContain('Citation data');
  });

  test('the text of only the last few .bib files read is kept', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preview-bib-cache-'));
    try {
      clearPreviewCitationCaches();
      for (let i = 0; i < 12; i++) {
        writeFileSync(join(dir, 'paper' + i + '.bib'), BIB);
        expect(readBibliographyFile(join(dir, 'paper' + i + '.md'), undefined, undefined)?.text).toBe(BIB);
      }
      expect(previewCitationCacheSizes().files).toBeLessThanOrEqual(4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      clearPreviewCitationCaches();
    }
  });

  test('a locked preview reads the .bib file of the document it shows, not of the one focused', () => {
    // VS Code parses with no currentDocument; the extension finds the
    // document by its text, while the path it latched onto is the focused one
    const dir = mkdtempSync(join(tmpdir(), 'preview-locked-'));
    try {
      const docs: Record<string, string> = {};
      for (const name of ['Smith', 'Jones']) {
        mkdirSync(join(dir, name));
        const doc = join(dir, name, 'paper.md');
        docs[name] = doc;
        writeFileSync(doc, name + ' manuscript [@key].\n');
        writeFileSync(join(dir, name, 'paper.bib'), '@book{key, author={' + name + ', Alice}, year={2020}, title={' + name + ' title}}\n');
      }
      const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
      md.manuscriptCitationOptions = {};
      md.manuscriptDocumentPath = docs.Jones;
      md.manuscriptGetDocumentPath = src => Object.values(docs).find(doc => readFileSync(doc, 'utf8') === src);
      md.use(manuscriptMarkdownPlugin);
      const tokens = md.parse('Smith manuscript [@key].\n', {});
      const html = md.renderer.render(tokens, md.options, { currentDocument: { fsPath: docs.Smith } });
      expect(previewParts(html).paragraphs[0]).toBe('Smith manuscript (Smith, 2020).');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      clearPreviewCitationCaches();
    }
  });
});

describe('a .bib file changed since the last render', () => {
  const PAPER = 'As shown [@smith2020; @doe2019, p. 4], and elsewhere [see @lee2021].\n\n> | A |\n> | --- |\n> | [@quoted; @unknown] |\n';
  const QUOTED = '@book{quoted,\n  author = {Roe, Rae~Ann},\n  title = {Tables {IN} Quotes},\n  pubstate = {inpress},\n  crossref = {parent},\n  publisher = press # { of } # city,\n  year = {2011}\n}\n';
  const DECLARED = '@string{press = "Old Press"}\n@book{parent,\n  title = {The Parent},\n  publisher = {Parent Press},\n  year = {2009}\n}\n';
  const LIBRARY = DECLARED + BIB + QUOTED;

  /** `markdown` rendered with the library `bib`, as the extension renders it
   *  once the watcher has said that the file changed */
  function renderChanged(markdown: string, bib: string, docPath = DOC_PATH): string {
    previewCitationFileChanged(BIB_PATH);
    return render(markdown, citationOptions(bib), docPath);
  }

  /** The same with nothing kept from a render before */
  function renderNew(markdown: string, bib: string, docPath = DOC_PATH): string {
    clearPreviewCitationCaches();
    return render(markdown, citationOptions(bib), docPath);
  }

  /** How many times `work` has citeproc register keys, and render a citation or a bibliography */
  function citeprocWork(work: () => void): { registered: number; rendered: number } {
    const { prototype } = citeproc.Engine;
    const spies = [spyOn(prototype, 'updateItems'), spyOn(prototype, 'makeCitationCluster'), spyOn(prototype, 'makeBibliography')];
    try {
      work();
      const [registered, clusters, bibliographies] = spies.map(spy => spy.mock.calls.length);
      return { registered, rendered: clusters + bibliographies };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  test('has nothing rendered again where no entry the paper cites changed', () => {
    const added = '@book{first,\n  author = {Smith, Alice},\n  title = {Not cited},\n  year = {2020}\n}\n\n';
    const rewritten = [
      added + LIBRARY,
      LIBRARY.replace('The Parent', 'Another Parent'),
      LIBRARY.replace('Old Press', 'New Press'),
      // The cited entries in another order, on other lines
      DECLARED + QUOTED + BIB.split('\n\n').reverse().join('\n\n\n'),
      // Another of a cited key before it: the last is the one read
      '@book{doe2019,\n  title = {An earlier one}\n}\n' + LIBRARY,
    ];
    const fresh = rewritten.map(bib => renderNew(PAPER, bib));
    expect(new Set(fresh).size).toBeGreaterThan(1);
    expect(citeprocWork(() => { renderNew(PAPER, LIBRARY); }).registered).toBe(1);
    const shown: string[] = [];
    expect(citeprocWork(() => { for (const bib of rewritten) shown.push(renderChanged(PAPER, bib)); })).toEqual({ registered: 0, rendered: 0 });
    // The popups' links to the entries' new lines too
    expect(shown).toEqual(fresh);
  });

  test('shows what a new render shows, however an entry the paper cites changed', () => {
    const changes: Array<[string, string]> = [
      ['its text', LIBRARY.replace('Pistachio volatiles', 'Almond volatiles')],
      ['its type', LIBRARY.replace('@book{doe2019', '@phdthesis{doe2019')],
      ['a group, which keeps its case', LIBRARY.replace('{A Book about', '{A {Book} about')],
      ['a name\'s tie', LIBRARY.replace('Doe, Jane', 'Doe, Jane \\& {Co}')],
      ['a field gone', LIBRARY.replace('  volume = {10},\n', '')],
      ['a field added', LIBRARY.replace('  volume = {10},\n', '  volume = {10},\n  number = {3},\n')],
      ['another of its key after it', LIBRARY + '@book{doe2019,\n  author = {Poe, Jan},\n  title = {A later one},\n  year = {2018}\n}\n'],
      ['its entry gone', LIBRARY.replace('@article{lee2021', '@article{moved')],
      ['an entry it lacked', LIBRARY + '@book{unknown,\n  author = {Found, Ida},\n  title = {Known now},\n  year = {2022}\n}\n'],
      ['one export doesn\'t register', LIBRARY.replace('Roe, Rae~Ann', 'Roe, Rob')],
      ['one\'s state as written', LIBRARY.replace('{inpress}', '{{inpress}}')],
      ['one export doesn\'t register gone', LIBRARY.replace('@book{quoted', '@book{unquoted')],
      ['every entry gone', ''],
    ];
    for (const style of ['apa', 'ieee', 'chicago-notes-bibliography']) {
      const paper = '---\ncsl: ' + style + '\n---\n\n' + PAPER;
      const before = renderNew(paper, LIBRARY);
      const fresh = changes.map(([, bib]) => renderNew(paper, bib));
      clearPreviewCitationCaches();
      for (const [i, [what, bib]] of changes.entries()) {
        expect([style, what, renderChanged(paper, bib)]).toEqual([style, what, fresh[i]]);
        expect([style, what + ' and back', renderChanged(paper, LIBRARY)]).toEqual([style, what + ' and back', before]);
      }
    }
  });

  test('shows a paper what a new render shows through a session of edits to both', () => {
    let state = 11;
    const pick = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const names = ['Smith, Ann', 'Smith, Bob', 'Smith, A.', 'Lee, Kim and Smith, Ann', '{World Health Organization}'];
    const entry = (key: string) => '@article{' + key + ',\n  author = {' + names[pick(names.length)] + '},\n  title = {Title ' + 'xyz'[pick(3)] + '},\n  year = {' + (2001 + pick(2)) + '}\n}\n';
    const keys = [...'abcdefgh'];
    for (const style of ['apa', 'chicago-author-date', 'nature', 'modern-language-association']) {
      const library = new Map(keys.map(key => [key, entry(key)]));
      const cited = ['a', 'b', 'c'];
      clearPreviewCitationCaches();
      const steps: Array<{ markdown: string; bib: string; shown: string }> = [];
      for (let step = 0; step < 16; step++) {
        const key = keys[pick(keys.length)];
        const edit = pick(6);
        if (edit < 2) cited.splice(pick(cited.length + 1), 0, key);
        else if (edit === 2 && cited.length > 1) cited.splice(pick(cited.length), 1);
        else if (edit === 3 && !library.delete(key)) library.set(key, entry(key));
        else if (edit > 3) library.set(key, entry(key));
        const markdown = '---\ncsl: ' + style + '\n---\n\n' + cited.map((key, i) => 'Text [@' + key + (i % 3 ? '' : '; @' + cited[0]) + '].').join('\n\n') + '\n';
        const bib = [...library.values()].join('\n');
        steps.push({ markdown, bib, shown: renderChanged(markdown, bib) });
      }
      for (const { markdown, bib, shown } of steps) expect(shown).toBe(renderNew(markdown, bib));
    }
  });

  test('leaves each of two papers that share it an engine of its own', () => {
    const two = 'Two [@smith2020b; @smith2020].\n';
    const other = '/project/supplement.md';
    const freshOne = renderNew(PAPER, LIBRARY);
    const freshTwo = renderNew(two, LIBRARY, other);
    clearPreviewCitationCaches();
    const shown: string[] = [];
    const show = (bib: string) => { shown.push(renderChanged(PAPER, bib), renderChanged(two, bib, other)); };
    expect(citeprocWork(() => show(LIBRARY)).registered).toBe(2);
    // Each is rendered at each change, and neither registers again
    expect(citeprocWork(() => { for (let i = 1; i < 5; i++) show(LIBRARY + '@misc{new' + i + ',\n}\n'); }).registered).toBe(0);
    for (let i = 0; i < shown.length; i += 2) expect(shown.slice(i, i + 2)).toEqual([freshOne, freshTwo]);
  });

  test('leaves no old version in memory, one a closed preview showed too', async () => {
    const versions: WeakRef<object>[] = [];
    // Each version of a file of 10 MB, with a citation of its own, whose field is kept
    const show = (i: number, docPath: string) => {
      const bib = Buffer.from(LIBRARY + '@misc{big,\n  note = {' + 'x'.repeat(10_000_000) + i + '}\n}\n').toString();
      const citations = previewCitations(PAPER, docPath, citationOptions(bib));
      expect(citations.bibliography).toHaveLength(3);
      expect(citations.shown({ keys: ['lee2021'], text: '', modifiers: [{ locator: String(i) }] }).fieldHtml).toBe('(Lee, 2021, p. ' + i + ')');
      versions.push(new WeakRef(citations.entries));
    };
    // A WeakRef made or read keeps what it refers to until its turn ends
    const textInMemory = async () => {
      await Bun.sleep(0);
      Bun.gc(true);
      return heapStats().extraMemorySize;
    };
    clearPreviewCitationCaches();
    const before = await textInMemory();
    for (let i = 1; i < 4; i++) show(i, '/project/closed' + i + '.md');
    for (let i = 4; i < 12; i++) show(i, DOC_PATH);
    expect(previewCitationCacheSizes()).toEqual({ files: 0, parsed: 1, engines: 4 });
    // The last version, and room for one more, as the collector may take a stale pointer for one in use
    expect((await textInMemory() - before) / 10_000_000).toBeLessThan(2.5);
    expect(versions.filter(version => version.deref()).length).toBeLessThanOrEqual(2);
    clearPreviewCitationCaches();
  });

  test('is read again at a save that leaves its time and size as they were, and so is a .csl file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preview-same-time-'));
    try {
      const doc = join(dir, 'paper.md');
      const write = (name: string, text: string) => {
        writeFileSync(join(dir, name), text);
        utimesSync(join(dir, name), 1_700_000_000, 1_700_000_000);
        previewCitationFileChanged(join(dir, name));
      };
      const style = '<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0" default-locale="en-US"><info><title>t</title><id>t</id><updated>2024-01-01T00:00:00+00:00</updated></info>'
        + '<citation><layout prefix="("><text variable="title"/></layout></citation></style>';
      const shown = () => previewParts(render('---\ncsl: mine.csl\n---\n\nText [@k].\n', {}, doc)).paragraphs[0];
      clearPreviewCitationCaches();
      write('mine.csl', style);
      write('paper.bib', '@book{k,\n  title = {One}\n}\n');
      expect(shown()).toBe('Text (One.');
      write('paper.bib', '@book{k,\n  title = {Two}\n}\n');
      expect(shown()).toBe('Text (Two.');
      write('mine.csl', style.replace('prefix="("', 'prefix="["'));
      expect(shown()).toBe('Text [Two.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      clearPreviewCitationCaches();
    }
  });
});

describe('a style read from a .csl file', () => {
  /** A style whose citations show `word` alone */
  const styleSaying = (word: string) => '<?xml version="1.0" encoding="utf-8"?>'
    + '<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0" default-locale="en-US">'
    + '<info><title>Says ' + word + '</title><id>http://example.org/styles/says</id><updated>2024-01-01T00:00:00+00:00</updated></info>'
    + '<citation><layout><text value="' + word + '"/></layout></citation>'
    + '<bibliography><layout><text variable="title"/></layout></bibliography>'
    + '</style>';

  // The preview reads styles into the cache export reads them from, and a
  // style outside the workspace is one the extension doesn't watch
  test('is read again by the preview and by Word export when it changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-csl-change-'));
    clearPreviewCitationCaches();
    try {
      const style = join(dir, 'outside', 'says.csl');
      mkdirSync(join(dir, 'outside'));
      writeFileSync(style, styleSaying('FIRST'));
      utimesSync(style, 1_700_000_000, 1_700_000_000);
      writeFileSync(join(dir, 'paper.bib'), BIB);
      const doc = join(dir, 'paper.md');
      const markdown = '---\ncsl: ' + style + '\n---\n\nAs shown [@smith2020].\n';
      writeFileSync(doc, markdown);
      const citationText = () => render(markdown, {}, doc);
      expect(citationText()).toContain('FIRST');

      writeFileSync(style, styleSaying('SECOND'));
      utimesSync(style, 1_700_000_100, 1_700_000_100);
      // Export first, from the cache the preview filled
      const { docx } = await convertMdToDocx(markdown, { bibtex: BIB, sourceDir: dir });
      const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
      expect(xml).toContain('SECOND');
      expect(xml).not.toContain('FIRST');
      expect(citationText()).toContain('SECOND');
      expect(citationText()).not.toContain('FIRST');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      clearPreviewCitationCaches();
    }
  });
});

describe('citation text budget', () => {
  // A style that prints the title in each citation, with a long title
  const title = 't'.repeat(100_000);
  const bib = '@article{a,\n author={A B},\n title={' + title + '},\n journal={J},\n year={2020}\n}\n';
  // With a key the .bib hasn't, which shows as written after the field
  const markdown = '---\ncsl: chicago-notes-bibliography\n---\n' + '[@a; @nope] '.repeat(200) + '\n';

  test('the preview and export show at most MAX_DOCUMENT_CITATION_TEXT of citations, then each as written', async () => {
    const html = render(markdown, citationOptions(bib));
    // The citations' text and their popups' (see MAX_DOCUMENT_POPUP_CHARS)
    expect(html.length).toBeLessThan(MAX_DOCUMENT_CITATION_TEXT + MAX_DOCUMENT_POPUP_CHARS + 4_000_000);
    expect(html).toContain(title.slice(1));
    expect(html).toContain('>[@a] [@nope]<');
    expect(html).not.toContain('[@a; @nope]');

    const { docx, warnings } = await convertMdToDocx(markdown, { bibtex: bib });
    expect(warnings).toContain(CITATION_TEXT_WARNING);
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('[@a]');
    expect(xml).not.toContain('[@a; @nope]');
    // The citations' text, again in each field's code as Zotero's
    // formattedCitation, their item data (see MAX_CITATION_ITEM_DATA) and
    // the bibliography
    expect(xml.length).toBeLessThan(2 * MAX_DOCUMENT_CITATION_TEXT + 32_000_000 + 8_000_000);
    // About 2 s here, and CI's runners take several times as long
  }, 60_000);

  test('does not render or cache a field after the budget runs out, even when its locator changes', () => {
    clearPreviewCitationCaches();
    const citations = previewCitations('[@doe2019]', DOC_PATH, citationOptions());
    const popups = citationPopups();
    popups.text.left = 0;
    const renderCluster = spyOn(citations.engine!, 'makeCitationCluster');
    try {
      const cluster = { keys: ['doe2019', 'missing'], text: '', modifiers: [{ locator: 'p. 2' }, {}] };
      expect(citationHtml(cluster, citations, popups)).toContain('>[@doe2019, p. 2] [@missing]<');
      expect(renderCluster).not.toHaveBeenCalled();
      expect(citationHtml(cluster, citations)).toContain('Doe, 2019');
      expect(renderCluster).toHaveBeenCalledTimes(1);
    } finally {
      renderCluster.mockRestore();
      clearPreviewCitationCaches();
    }
  });

  test('evicts long fields edited away even when the same keys stay registered', () => {
    clearPreviewCitationCaches();
    const citations = previewCitations('[@doe2019]', DOC_PATH, citationOptions());
    const renderCluster = spyOn(citations.engine!, 'makeCitationCluster').mockReturnValue('x'.repeat(MAX_DOCUMENT_CITATION_TEXT / 2));
    try {
      const cite = (page: string) => citations.shown({ keys: ['doe2019'], text: '', modifiers: [{ locator: page }] });
      cite('1');
      cite('2');
      cite('2');
      cite('1');
      expect(renderCluster).toHaveBeenCalledTimes(3);
    } finally {
      renderCluster.mockRestore();
      clearPreviewCitationCaches();
    }
  });

  test('the bibliography holds entries up to MAX_DOCUMENT_CITATION_TEXT', () => {
    const entry = '<div class="csl-entry">' + 'x'.repeat(1_000_000) + '</div>';
    const engine = { makeBibliography: () => [{ entry_ids: Array.from({ length: 40 }, (_, i) => ['k' + i]) }, Array(40).fill(entry)] } as unknown as CiteprocEngine;
    let omitted = 0;
    const shown = bibliographyShown(engine, entries => { omitted = entries; })!;
    expect(shown.length).toBe(Math.floor(MAX_DOCUMENT_CITATION_TEXT / entry.length));
    // Which export says
    expect(omitted).toBe(40 - shown.length);
  });

  test('builds no fallback text past MAX_DOCUMENT_CITATION_TEXT, as a key cited again repeats its institution', () => {
    // A 1 MB institution, cited 100 times in one citation, built 100 MB
    const entries = parseBibtex('@misc{a, institution={' + 'I'.repeat(1_000_000) + '}}\n');
    const text = generateFallbackText(Array(100).fill('a'), entries);
    expect(text.length).toBeLessThan(MAX_DOCUMENT_CITATION_TEXT + 2_000_000);
    expect(text.length).toBeGreaterThan(MAX_DOCUMENT_CITATION_TEXT);
  });
});

describe('a key cited again in one citation', () => {
  test('writes a long locator only where given, in export and the preview', async () => {
    const locator = 'p. ' + '1'.repeat(10_000);
    const markdown = '[@smith2020, ' + locator + '; ' + Array(200).fill('@smith2020').join('; ') + ']\n';
    const html = render(markdown);
    expect(html.split(locator).length - 1).toBeLessThanOrEqual(2);
    const { docx } = await convertMdToDocx(markdown, { bibtex: BIB });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.length).toBeLessThan(200_000);
  });
});

test('preview and Word distinguish the pages of a repeated citation in successive groups', async () => {
  const markdown = 'See [@doe2019, p. 1; -@doe2019, p. 2].\n\nSee [@doe2019, p. 3; -@doe2019, p. 2].';
  const preview = previewParts(render(markdown));
  expect(preview.paragraphs).toEqual((await wordParts(markdown)).paragraphs);
  expect(preview.paragraphs[0]).toContain('p. 1');
  expect(preview.paragraphs[0]).toContain('p. 2');
  expect(preview.paragraphs[1]).toContain('p. 3');
  expect(preview.paragraphs[1]).toContain('p. 2');
});

describe('A style that starts each citation with a space', () => {
  // APS puts a no-break space before its bracket
  const NBSP = String.fromCharCode(0xa0);
  test.each([
    ['law [@smith2020].', 'law [1].'],
    ['law[@smith2020].', 'law' + NBSP + '[1].'],
    ['law\n[@smith2020].', 'law [1].'],
    ['law&nbsp;[@smith2020].', 'law' + NBSP + '[1].'],
    ['[@smith2020] law.', '[1] law.'],
    ['law  \n[@smith2020].', 'law[1].'],
    ['**law** [@smith2020].', 'law [1].'],
    ['**law **[@smith2020].', '**law **' + NBSP + '[1].'],
    ['law {++[@smith2020]++}.', 'law [1].'],
    ['law {++new ++}[@smith2020].', 'law new [1].'],
    ['law{++[@smith2020]++}.', 'law' + NBSP + '[1].'],
    ['law {==[@smith2020]==}.', 'law [1].'],
    ['law {>>why<<}[@smith2020].', 'law [1].'],
    ['law{>>why <<}[@smith2020].', 'law' + NBSP + '[1].'],
    ['law {--old--}[@smith2020].', 'law [1].'],
    ['law{--old --}[@smith2020].', 'law' + NBSP + '[1].'],
    ['law {~~a~>b~~}[@smith2020].', 'law b' + NBSP + '[1].'],
    ['law $x$[@smith2020].', 'law x' + NBSP + '[1].'],
    ['law `x `[@smith2020].', 'law x [1].'],
    ['law [@smith2020] [@lee2021].', 'law [1] [2].'],
    ['law [@smith2020][@lee2021].', 'law [1]' + NBSP + '[2].'],
  ])('shows one space before %j, in Word and in the preview', async (body, expected) => {
    const markdown = '---\ncsl: american-physics-society\n---\n\n' + body + '\n';
    const { docx } = await convertMdToDocx(markdown, { bibtex: BIB });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    const word = decodeEntities(xml.match(/<w:p[ >][\s\S]*?<\/w:p>/)![0].replace(/<w:del [\s\S]*?<\/w:del>/g, '').match(/<(?:w|m):t(?:\s[^>]*)?>[^<]*/g)!.map(t => t.replace(/<[^>]*>/, '')).join(''));
    expect(word).toBe(expected);
    const html = render(markdown).match(/<p>[\s\S]*?<\/p>/)![0];
    const field = decodeEntities(html).match(/data-citekeys="[^"]*">([^<]*)/)![1];
    // The style's space is in the field, but the author's &nbsp; isn't
    expect(field).toBe(body.includes('&nbsp;') ? '[1]' : word.match(/\u00a0?\[1\]/)![0]);
  });

  test('keeps one space through Word', async () => {
    const markdown = '---\ncsl: american-physics-society\n---\n\nA law [@smith2020].\n';
    const { docx } = await convertMdToDocx(markdown, { bibtex: BIB });
    expect((await convertDocx(docx)).markdown).toContain('A law [@smith2020].');
  });
});

describe('the keys the preview takes from export\'s pre-scan', () => {
  const entries = parseBibtex(['a1', 'b2', 'c3', 'd4'].map(key => '@book{' + key + ', title = {' + key + '}, year = {2020}}').join('\n'));
  // The whole paper parsed, its HTML tables' cells too, with nothing passed over
  const inFull = (source: string): string[] => {
    const { cleaned, definitions } = extractFootnoteDefinitions(source);
    for (const [label, note] of definitions) definitions.set(label, preprocessGridTables(note));
    return prescanCitations(parseMd(preprocessGridTables(cleaned)), definitions, entries).citedKeys;
  };
  const keys = (source: string): string[] => citationKeysAsExported(source, entries).citedKeys;

  test('are the keys it finds with the whole paper read, however it\'s written', () => {
    const piece = fc.constantFrom('[@a1]', '[see @b2, p. 3; @c3]', '[-@d4]', '[', ']', '@a1', ' @b2', '[^n]', '[^m]', '\n\n[^n]: a note [@b2]\n', '\n[^m]: ', '\n\n    more\n', '\n', '\n\n', ' ', 'text', '{++', '++}', '{--', '--}', '{>>', '<<}', '{==', '==}',
      '> ', '- ', '`', '$', '\\', '<!-- ', ' -->', '\n\n<table><tr><td>[^n] [@a1]</td></tr></table>\n\n', '\n\n<table><tr><td>a [@c3]</td></tr></table>\n\n: Caption [@d4] {#tbl-a}\n\n', '\n\n+---+---+\n| [ | ] |\n| @a1] | b |\n+---+---+\n\n',
      '\n\n| a |\n|---|\n| [@b2] |\n\n', '![c [@c3]](a.png){#fig-a}', '[x]: u\n', '&#91;', '<b>', '</b>');
    let cited = 0;
    fc.assert(fc.property(fc.array(piece, { maxLength: 14 }), pieces => {
      const source = pieces.join('');
      const full = inFull(source);
      if (full.length > 0) cited++;
      expect(keys(source)).toEqual(full);
    }), { numRuns: 1500 });
    expect(cited).toBeGreaterThan(100);
  });

  test('are found where the text between a citation\'s brackets isn\'t the source\'s', () => {
    // A note taken out of a change, a grid table's cell, and a caption's escape
    expect(keys('{==[see\n\n[^n]: a note\n\n@a1]==}\n')).toEqual(['a1']);
    expect(keys('+---+---+\n| [ | ] |\n| @a1] | b |\n+---+---+\n')).toEqual(['a1']);
    expect(keys('```mermaid\n%%| label: fig-f\n%%| fig-cap: "\\x5b@a1]"\nflowchart TD\n  a --> b\n```\n')).toEqual(['a1']);
  });

  test('are found in the notes an HTML table\'s cells refer to', () => {
    const table = (cell: string) => '<table><tr><td>' + cell + '</td></tr></table>\n\n';
    expect(keys('[@b2]\n\n' + table('x[^n]') + table('y') + ': Caption [@c3] {#tbl-a}\n\n[^n]: [@a1]\n')).toEqual(['b2', 'a1', 'c3']);
  });
});
