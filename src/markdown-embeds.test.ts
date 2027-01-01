import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, posix } from 'path';
import { convertDocx } from './converter';
import { parseEmbedDirective, preprocessEmbeds, preprocessEmbedsTracked, type EmbedResolver } from './embed-preprocess';
import { findEmbedPathRanges } from './embed-link-provider';
import { markdownFileOutput } from './markdown-embed-import';
import { convertMdToDocx } from '../test/paper';
import { createMarkdownItWithPlugin } from './test-helpers';
import { resolvedPaper } from './resolved-paper';
import * as XLSX from '@e965/xlsx';
import { crossRefCompletions, findCrossRefProblems, scanCrossRefLabels } from './lsp/crossref-language';

const documentPath = '/paper/paper.md';
const bibtex = '@book{doe, author={Doe, Jane}, title={Evidence}, year={2024}}';
function manuscript(files: Record<string, string>) {
  const reads: string[] = [];
  const embedResolver: EmbedResolver = {
    resolveRelative: (base, file) => posix.resolve(posix.dirname(base), file),
    readFile: path => {
      reads.push(path);
      const source = files[posix.relative('/paper', path)];
      return source === undefined ? null : new TextEncoder().encode(source);
    },
  };
  const md = createMarkdownItWithPlugin();
  md.manuscriptEmbedResolver = embedResolver;
  md.manuscriptCitationOptions = { readBibliography: (_doc, path) => path === 'paper.bib' ? { path: '/paper/paper.bib', text: bibtex } : undefined };
  return {
    reads,
    expand: (source: string, markdownOnly = false) => preprocessEmbeds(source, embedResolver, documentPath, { markdownOnly }),
    preview: (source: string) => md.render(source, { currentDocument: documentPath }),
    tokens: (source: string) => md.parse(source, { currentDocument: documentPath }),
    export: (source: string) => convertMdToDocx(source, { documentPath, embedResolver, bibtex: source.includes('paper.bib') ? bibtex : undefined }),
  };
}

const parent = [
  '---', 'title: A paper', 'bibliography: paper.bib', 'notes: endnotes', 'table-digits: 1', '---', '',
  'Before.[^root]', '', '<!-- include: "parts/intro text.md" -->', '', '<!-- embed: results.md -->', '', 'After.', '', '[^root]: Parent note.', '',
].join('\n');

const sections = {
  'parts/intro text.md': '\uFEFF---\r\ntitle: Wrong title\r\nbibliography: other.bib\r\nnotes: footnotes\r\n---\r\n\r\n# Introduction\r\n\r\n*Original* [@doe].[^a] See @tbl-data.\r\n\r\n[^a]: Child note.\r\n',
  'results.md': '---\ntitle: Another title\ntable-digits: 3\n---\n\n# Results\n\n{++New++} result.\n\n| Data |\n| --- |\n| 1.23 |\n\n: Example {#tbl-data}\n',
};

describe('Markdown sections', () => {
  test('the editor checks and completes labels across sections without reading data files', () => {
    const intro = 'See @tbl-visits and @tbl-absent.';
    const source = '<!-- include: intro.md -->\n\n<!-- embed: results.md -->\n\nSee @tbl-visits.';
    const doc = manuscript({
      'intro.md': intro,
      'results.md': '<!-- include: table.md -->\n\n<!-- embed: data.xlsx -->\n\n<!-- include: other.md tables-only=true -->',
      'table.md': '| Visits |\n| --- |\n| 18 |\n\n: Counts {#tbl-visits}',
    });
    const labels = new Set(scanCrossRefLabels(doc.expand(source, true)).map(def => def.label));
    expect(findCrossRefProblems(source, labels)).toEqual([]);
    expect(findCrossRefProblems(intro, labels).map(p => intro.slice(p.start, p.end))).toEqual(['@tbl-absent']);
    expect(crossRefCompletions(intro, { replaceStart: 5, prefix: 'tbl-' }, labels)).toEqual(['tbl-visits']);
    expect(doc.reads).toEqual(['/paper/intro.md', '/paper/results.md', '/paper/table.md']);
  });

  test.each(['embed', 'include'])('%s accepts the same options, links, and explicit table-only mode', keyword => {
    const one = '<!-- ' + keyword + ': "file one.MD" -->';
    const tables = '<!-- ' + keyword + ': "file one.MD" tables-only=true -->';
    expect(parseEmbedDirective(tables)).toEqual({ path: 'file one.MD', tablesOnly: true });
    expect(findEmbedPathRanges(one + '\n' + tables).map(r => r.path)).toEqual(['file one.MD', 'file one.MD']);
    const file = manuscript({ 'file one.MD': '---\ntitle: Ignored\n---\n\n# Heading\n\n| Data |\n| --- |\n| 9 |' });
    expect(file.expand(one)).toContain('# Heading');
    expect(file.expand(one)).not.toContain('Ignored');
    expect(file.expand(tables)).not.toContain('Heading');
    expect(file.expand(tables)).toContain('<table data-embed-idx="0">');
  });

  test('preview reads the whole paper once, using the parent settings and original line numbers', () => {
    const doc = manuscript(sections);
    const html = doc.preview(parent);
    expect(doc.reads).toEqual(['/paper/parts/intro text.md', '/paper/results.md']);
    expect(html).toContain('<h1>Introduction</h1>');
    expect(html).toContain('<em>Original</em>');
    expect(html).toContain('data-citekeys="doe"');
    expect(html).toContain('Evidence');
    expect(html).toContain('href="#mm-fn-a">ii</a>');
    expect(html).toContain('Child note.');
    expect(html).toContain('<td>1.2</td>');
    expect(html).toContain('Table 1');
    expect(html).not.toContain('Wrong title');
    expect(html).not.toContain('other.bib');
    const tokens = doc.tokens(parent);
    for (const [title, at] of [['Introduction', 9], ['Results', 11], ['After.', 13]] as const) {
      expect(tokens.find(t => t.type === 'inline' && t.content === title)?.map?.[0]).toBe(at);
    }
  });

  test('Word gets normal editable paragraphs, notes, fields and tables, and returns the edits to their sections', async () => {
    const { docx, warnings } = await manuscript(sections).export(parent);
    expect(warnings).toEqual([]);
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('A paper');
    expect(xml).toContain('Introduction');
    expect(xml).toContain('ZOTERO_ITEM');
    expect(xml).toContain('Results');
    expect(xml).toContain('<w:ins ');
    expect(xml).toContain('>1.2</w:t>');
    expect(xml).not.toContain('Wrong title');
    expect(xml).not.toContain('Another title');
    expect(xml).not.toContain('other.bib');
    const notes = await zip.file('word/endnotes.xml')!.async('string');
    zip.file('word/endnotes.xml', notes.replace('Child note.', 'Edited note.'));
    zip.file('word/document.xml', xml.replace('Before.', 'Earlier.').replace('Original', 'Revised').replace('>1.2<', '>9.7<'));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.warnings).toEqual([]);
    expect(back.markdown).toBe(parent.replace('Before.', 'Earlier.'));
    const intro = back.markdownFiles!.get('parts/intro text.md')!;
    expect(intro).toBe(sections['parts/intro text.md'].replace('Original', 'Revised').replace('Child note.', 'Edited note.'));
    expect(intro).toContain('*Revised* [@doe].[^a] See @tbl-data.');
    expect(back.markdown).not.toContain('Wrong title');
    const results = back.markdownFiles!.get('results.md')!;
    expect(results).toContain('# Results');
    expect(results).toContain('{++New++}');
    expect(results).toContain('9.7');
    expect(results).toContain('{#tbl-data}');
    const next = manuscript(Object.fromEntries(back.markdownFiles!)).preview(back.markdown);
    expect(next).toContain('Edited note.');
    expect(next).toContain('<td>9.7</td>');
  });

  test('nested directives use their own file as base and literal examples stay put', async () => {
    const body = '<!-- include: part/section.md -->\n';
    const section = '# Section\n\n<!-- embed: data.csv -->\n\n<!-- include: more/note.md -->\n';
    const note = 'Example\n\n~~~md\n<!-- embed: example.md -->\n~~~\n';
    const doc = manuscript({ 'part/section.md': section, 'part/data.csv': 'Name\nAda', 'part/more/note.md': note });
    const html = doc.preview(body);
    expect(doc.reads).toEqual(['/paper/part/section.md', '/paper/part/data.csv', '/paper/part/more/note.md']);
    expect(html).toContain('<td>Ada</td>');
    expect(html).toContain('Example');
    const back = await convertDocx((await doc.export(body)).docx);
    expect(back.markdown).toBe(body);
    expect(back.markdownFiles?.get('part/section.md')).toBe(section);
    expect(back.markdownFiles?.get('part/more/note.md')).toContain('<!-- embed: example.md -->');
  });

  test('a recursive include ends with a useful error and does not block the next section', () => {
    const source = '<!-- embed: a.md -->\n<!-- include: b.md -->';
    const doc = manuscript({ 'a.md': '<!-- include: ./paper.md -->', 'b.md': 'Last.' });
    const html = doc.preview(source);
    expect(html).toMatch(/circular|cycle/i);
    expect(html).toContain('Last.');
    expect(doc.reads).toEqual(['/paper/a.md', '/paper/b.md']);
  });
});

describe('section boundaries', () => {
  test.each(['', '---\ntitle: Local\n---', '---\ntitle: Local\n---\n'])('an empty section still round-trips, including a YAML-only file %j', async text => {
    const doc = manuscript({ 'part.md': text });
    const source = '<!-- include: part.md -->\n';
    expect(doc.preview(source)).not.toContain('<hr>');
    const result = await convertDocx((await doc.export(source)).docx);
    expect(result.markdown).toBe(source);
    expect(result.markdownFiles?.get('part.md')).toBe(text);
  });

  test.each(['~~~md\nExample', '<pre>\nExample', '<!-- An unfinished comment'])('an unfinished block ends with its own file: %s', async text => {
    const doc = manuscript({ 'part.md': text });
    const source = '<!-- include: part.md -->\n\nAfter.\n';
    expect(doc.preview(source)).toContain('<p>After.</p>');
    const result = await convertDocx((await doc.export(source)).docx);
    expect(result.markdown).toBe(source);
    expect(result.markdownFiles?.get('part.md')).not.toContain('After.');
  });

  test('the same file twice, with different Word edits, saves both versions', async () => {
    const doc = manuscript({ 'data.md': 'First.\n' });
    const first = '<!-- embed: data.md -->';
    const second = '<!-- include: data.md -->';
    const zip = await JSZip.loadAsync((await doc.export(first + '\n\n' + second)).docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const extra = '<w:p><w:r><w:t>Another paragraph.</w:t></w:r></w:p>';
    const end = xml.indexOf('</w:p>', xml.indexOf('First.')) + '</w:p>'.length;
    zip.file('word/document.xml', xml.slice(0, end) + extra + xml.slice(end));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.markdown).toBe(first + '\n\n<!-- include: data.imported.md -->\n');
    expect(back.markdownFiles?.get('data.md')).toBe('First.\n\nAnother paragraph.\n');
    expect(back.markdownFiles?.get('data.imported.md')).toBe('First.\n');
  });

  test('a lost marker keeps the full edited manuscript inline', async () => {
    const doc = manuscript({ 'part.md': 'First.\n' });
    const zip = await JSZip.loadAsync((await doc.export('Start.\n\n<!-- embed: part.md -->\n\nEnd.')).docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const at = xml.indexOf('"_MdEnd');
    expect(at).toBeGreaterThan(0);
    zip.file('word/document.xml', xml.slice(0, xml.lastIndexOf('</w:p>', at) + 6).replace('First.', 'Edited.') + xml.slice(xml.indexOf('</w:p>', at) + 6));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(result.warnings.join(' ')).toContain('inline');
    expect(result.markdownFiles).toBeUndefined();
    expect(result.markdown).toContain('Edited.');
    expect(result.markdown).toContain('End.');
    expect(result.markdown).not.toContain('mm-section');
  });

  test.each(['../parts', 'parts'])('inline recovery keeps the data from %s, even beside a different CSV of the same name', async folder => {
    const doc = manuscript({
      [folder + '/results.md']: '<!-- embed: counts.csv -->\n',
      [folder + '/counts.csv']: 'Patients\n42\n',
      'counts.csv': 'Patients\n7\n',
    });
    let { docx } = await doc.export('<!-- include: ' + folder + '/results.md -->\n');
    if (folder === 'parts') {
      const zip = await JSZip.loadAsync(docx);
      const xml = await zip.file('word/document.xml')!.async('string');
      const at = xml.indexOf('"_MdEnd');
      zip.file('word/document.xml', xml.slice(0, xml.lastIndexOf('<w:p ', at)) + xml.slice(xml.indexOf('</w:p>', at) + 6));
      docx = await zip.generateAsync({ type: 'uint8array' });
    }
    const back = await convertDocx(docx);
    expect(back.warnings.join(' ')).toContain('inline');
    expect(back.markdownFiles).toBeUndefined();
    expect(back.markdown).toContain('<!-- embed: ' + folder + '/counts.csv -->');
    expect(doc.preview(back.markdown)).toContain('<td>42</td>');
    const next = await JSZip.loadAsync((await doc.export(back.markdown)).docx);
    expect(await next.file('word/document.xml')!.async('string')).toContain('>42</w:t>');
  });

  test('older sections recovered inline keep the Word table when its source folder is unknown', async () => {
    const doc = manuscript({ '../parts/results.md': '<!-- embed: n.csv -->', '../parts/n.csv': 'N\n42' });
    const zip = await JSZip.loadAsync((await doc.export('<!-- include: ../parts/results.md -->')).docx);
    const props = await zip.file('docProps/custom.xml')!.async('string');
    zip.file('docProps/custom.xml', props.replace('"parentPaths"', '"oldProperty"'));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.markdown).toContain('42');
    expect(back.markdown).not.toContain('embed:');
    expect(back.warnings.join(' ')).toContain('Word contents');
  });

  test('a blocked alternate name restores parent-relative links, captions and quoted table paths', async () => {
    const doc = manuscript({
      'my parts/part.md': '[Study](source.md)\n\n| Sample |\n|---|\n| 2 |\n\n: [Caption](info.md) {#tbl-data}\n\n<!-- embed: "counts.csv" headers=1 -->\n',
      'my parts/counts.csv': 'Name\nJane\n',
    });
    const { docx } = await doc.export('<!-- include: "my parts/part.md" -->');
    const back = await convertDocx(docx, 'authorYearTitle', { markdownFileAvailable: file => file.endsWith('.imported.md') ? 'blocked' : false });
    expect(back.markdownFiles).toBeUndefined();
    expect(back.markdown).toContain('[Study](my%20parts/source.md)');
    expect(back.markdown).toContain('[Caption](my%20parts/info.md)');
    expect(back.markdown).toContain('<!-- embed: "my parts/counts.csv" headers=1 -->');
  });

  test('moving a Word table between sections keeps its CSV, even if both folders have a counts.csv', async () => {
    const parent = '<!-- include: first/report.md -->\n\n<!-- include: second/intro.md -->\n';
    const files = {
      'first/report.md': 'First section.\n\n<!-- embed: counts.csv -->\n', 'first/counts.csv': 'Patients\n42\n',
      'second/intro.md': 'Other section.\n', 'second/counts.csv': 'Patients\n7\n',
    };
    const zip = await JSZip.loadAsync((await manuscript(files).export(parent)).docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const table = xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/)![0];
    const moved = xml.replace(table, '');
    const at = moved.indexOf('</w:p>', moved.indexOf('Other section.')) + 6;
    zip.file('word/document.xml', moved.slice(0, at) + table + moved.slice(at));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.markdownFiles?.get('second/intro.md')).toContain('<!-- embed: ../first/counts.csv -->');
    expect(manuscript({ ...files, ...Object.fromEntries(back.markdownFiles!) }).preview(back.markdown)).toContain('<td>42</td>');
  });

  test('an unresolved include or picture recovered inline cannot pick up the parent’s unrelated files', async () => {
    const section = '<!-- include: missing.md -->\n\n![Pic](photo.png "Photo")\n\n<img src="image.png">\n\n![Map][m]\n\n[m]: map.png\n';
    const doc = manuscript({ '../parts/a.md': section, 'missing.md': 'Wrong paper.' });
    const back = await convertDocx((await doc.export('<!-- include: ../parts/a.md -->')).docx);
    expect(back.markdown).toContain('<!-- include: ../parts/missing.md -->');
    const html = doc.preview(back.markdown);
    expect(html).not.toContain('Wrong paper.');
    for (const name of ['photo', 'image', 'map']) expect(html).toContain('src="../parts/' + name + '.png"');
    const local = manuscript({ 'parts/a.md': section });
    const restored = await convertDocx((await local.export('<!-- include: parts/a.md -->')).docx);
    expect(restored.markdownFiles?.get('parts/a.md')).toBe(section.replace('![Map][m]\n\n[m]: map.png', '![Map](map.png)'));
  });

  test('encoded absolute image paths keep their spelling on section import and inline recovery', async () => {
    const images = [
      '<img src="&#47;plots/missing.png">',
      '![Plot](&#47;plots/missing.png "Title")',
      '<img src="https&#58;//example.org/plot.png">',
      '![Plot](<%2Fplots/missing picture.png> "100%")',
    ];
    const section = [...images, '![Local](%29plot.png)', '<img src="plot.png">'].join('\n\n') + '\n';
    const doc = manuscript({ 'parts/a.md': section });
    const { docx } = await doc.export('<!-- include: parts/a.md -->');
    expect((await convertDocx(docx)).markdownFiles?.get('parts/a.md')).toBe(section);
    const inline = await convertDocx(docx, 'authorYearTitle', { markdownFileAvailable: () => 'blocked' });
    expect(inline.markdown.trim()).toBe([...images, '![Local](parts/%29plot.png)', '<img src="parts/plot.png">'].join('\n\n'));
  });

  test('moving unresolved includes and pictures in Word keeps them relative to their original folder', async () => {
    const parent = '<!-- include: "my parts/a.md" -->\n\n<!-- include: other/sub/b.md -->\n';
    const files = {
      'my parts/a.md': 'First.\n\n<!-- include: missing.md -->\n\n![Pic](missing.png "Photo")\n\n<img src="missing.jpg">\n',
      'other/sub/b.md': 'Second.\n',
    };
    const zip = await JSZip.loadAsync((await manuscript(files).export(parent)).docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const paragraphs = xml.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)!;
    const moved = paragraphs.filter(p => p.includes('missing.')).join('');
    const rest = xml.replace(moved, '');
    const at = rest.indexOf('</w:p>', rest.indexOf('Second.')) + 6;
    zip.file('word/document.xml', rest.slice(0, at) + moved + rest.slice(at));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    const file = back.markdownFiles?.get('other/sub/b.md');
    expect(file).toContain('<!-- include: ../../my parts/missing.md -->');
    expect(file).toContain('![Pic](../../my%20parts/missing.png "Photo")');
    expect(file).toContain('<img src="../../my%20parts/missing.jpg">');
    const next = manuscript({ ...Object.fromEntries(back.markdownFiles!), 'my parts/missing.md': 'Now available.' });
    expect(next.preview(back.markdown)).toContain('Now available.');
    expect((await next.export(back.markdown)).warnings).toEqual([
      'Image not found: my parts/missing.png', 'Image not found: my parts/missing.jpg',
    ]);
  });

  test.each(['++', '--'])('a tracked %s paragraph break stays in the section that ends with it', async sign => {
    const parent = '<!-- include: parts/a.md -->\n\n<!-- include: b.md -->\n';
    const files = { 'parts/a.md': '[Methods](../notes/n.md)\n', 'b.md': '{' + sign + 'Final words.\n\n' + sign + '}\n' };
    const back = await convertDocx((await manuscript(files).export(parent)).docx);
    expect(back.warnings).toEqual([]);
    expect(back.markdown).toBe(parent);
    expect(Object.fromEntries(back.markdownFiles!)).toEqual(files);
  });

  test.each(['++', '--', '==', '~~'])('a %s span around an included paragraph keeps section markers out of the text', async sign => {
    const include = '<!-- include: parts/intro.md -->';
    const source = '{' + sign + 'Before.\n\n' + include + '\n\nAfter.' + (sign === '~~' ? '~>New.' : '') + sign + '}\n';
    const doc = manuscript({ 'parts/intro.md': 'Section text.\n' });
    const { docx } = await doc.export(source);
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    const markers = xml.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)!.filter(paragraph => /"_Md(?:Sec|End)/.test(paragraph));
    expect(markers).toHaveLength(2);
    for (const marker of markers) expect(marker).not.toContain('<w:r>');
    const back = await convertDocx(docx);
    expect(back.warnings).toEqual([]);
    expect(back.markdown).toContain(include);
    expect(back.markdownFiles?.get('parts/intro.md')).toContain('Section text.');
    const html = manuscript(Object.fromEntries(back.markdownFiles!)).preview(back.markdown);
    const tag = sign === '++' ? 'ins' : sign === '==' ? 'mark' : 'del';
    expect(html).toContain('Section text.</' + tag + '>');
    if (sign === '~~') expect(html).toContain('New.</ins>');
  });

  test('a comment crossing files keeps a single range around the entire selection and a section-local link', async () => {
    const parent = '{#1}Other.{/1}{#1>>Earlier<<}\n\n{==Start.\n\n<!-- include: parts/a.md -->\n\nEnd.==}{>>Check<<}\n';
    const doc = manuscript({ 'parts/a.md': '[Study](study.md).\n' });
    const { docx } = await doc.export(parent);
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.lastIndexOf('<w:commentRangeStart')).toBeLessThan(xml.indexOf('>Start.<'));
    expect(xml.lastIndexOf('<w:commentRangeEnd')).toBeGreaterThan(xml.indexOf('>End.<'));
    const back = await convertDocx(docx);
    expect(back.markdownFiles?.get('parts/a.md')).toBe('[Study](study.md).\n');
    for (const html of [doc.preview(parent), manuscript(Object.fromEntries(back.markdownFiles!)).preview(back.markdown)]) {
      expect(html).toContain('data-comment="Earlier"');
      expect(html.match(/data-comment="Check"/g)).toHaveLength(3);
      expect(html).toContain('href="parts/study.md"');
    }
  });

  test('a comment on just the included text leaves the hidden markers on their own lines', async () => {
    const include = '<!-- include: parts/a.md -->';
    const parent = '{#r}\n\n' + include + '\n\n{/r}{#r>>Check<<}\n';
    const doc = manuscript({ 'parts/a.md': 'Observations.\n' });
    const back = await convertDocx((await doc.export(parent)).docx);
    expect(back.markdown).toContain(include);
    const html = manuscript(Object.fromEntries(back.markdownFiles!)).preview(back.markdown);
    expect(html).toContain('data-comment="Check">Observations.');
  });

  test('a change across files tracks the prose and keeps headings, references, notes and embedded tables intact', async () => {
    const parent = '[g]: guide.md\n\n{++Before.\n\n<!-- include: parts/a.md -->\n\nAfter.++}\n';
    const section = '# Results #\n\nSee [Guide][g] and [local][l].[^1]\n\n<!-- embed: data.csv -->\n\n[l]: guide.md\n\n[^1]: Note text.\n';
    const doc = manuscript({ 'parts/a.md': section, 'parts/data.csv': 'Patients\n42\n' });
    const { docx } = await doc.export(parent);
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:tbl>');
    expect(xml).not.toContain('&lt;table data-embed-idx');
    const back = await convertDocx(docx);
    expect(back.warnings).toEqual([]);
    const file = back.markdownFiles?.get('parts/a.md');
    expect(file).toContain('# {++Results++}');
    expect(file).toContain('[Guide](../guide.md) and [local](guide.md)');
    expect(file).toContain('<!-- embed: data.csv -->');
    expect(file).toContain('[^1]: Note text.');
    const next = manuscript({ ...Object.fromEntries(back.markdownFiles!), 'parts/data.csv': 'Patients\n42\n' });
    for (const html of [doc.preview(parent), next.preview(back.markdown)]) {
      expect(html).toContain('<h1><ins');
      expect(html).toContain('href="guide.md">Guide</a>');
      expect(html).toContain('href="parts/guide.md">local</a>');
      expect(html).toContain('<td>42</td>');
      expect(html).toContain('Note text.');
    }
  });

  test('a quoted link definition cannot swallow a tracked note when resolving section links', async () => {
    const parent = '[g]: guide.md\n\n> [^n]: https://example.org\n\n{++Start.\n\n<!-- include: parts/a.md -->\n\nEnd.++}\n\nOutside [link][^n].\n';
    const doc = manuscript({ 'parts/a.md': '[Guide][g] and [see @doe][^n].\n\n[^n]: Study note.\n' });
    const preview = doc.preview(parent);
    expect(preview).toContain('Study note.');
    expect(preview).toContain('href="guide.md">Guide</a>');
    expect(preview).toContain('href="https://example.org">link</a>');
    const back = await convertDocx((await doc.export(parent)).docx);
    const file = back.markdownFiles?.get('parts/a.md');
    expect(file).toContain('[Guide](../guide.md)');
    expect(file).toContain('[^n]: Study note.');
    expect(back.markdown).toContain('Outside [link](https://example.org).');
  });

  test.each(['[^a]: ', '[^a]: Before.\n\n    '])('imports a section inside a note after %j', async prefix => {
    const doc = manuscript({ 'note.md': 'A note.\n\nMore.' });
    const source = 'Read[^a].\n\n' + prefix + '<!-- embed: note.md -->\n';
    const back = await convertDocx((await doc.export(source)).docx);
    expect(back.warnings).toEqual([]);
    expect(back.markdown).toBe(source);
    expect(back.markdownFiles?.get('note.md')).toBe('A note.\n\nMore.');
  });

  test('frontmatter, code and literal HTML never trigger file reads', () => {
    const doc = manuscript({ 'part.md': '---\ntitle: |\n  <!-- embed: other.md -->\n---\nText.' });
    const source = [
      '---', 'title: |', '  <!-- include: title.md -->', '---', '',
      '<pre>', '<!-- include: html.md -->', '</pre>', '',
      '~~~md', '<!-- embed: fence.md -->', '~~~', '', '    <!-- include: example.md -->', '',
      '<!-- include: part.md -->',
    ].join('\r\n');
    expect(doc.preview(source)).toContain('<p>Text.</p>');
    expect(doc.reads).toEqual(['/paper/part.md']);
  });
});

test('images and links in a subfolder resolve in the section, with code and remote URLs unchanged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mm-section-image-'));
  try {
    mkdirSync(join(root, 'my parts'));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+eUG4GAAAAABJRU5ErkJggg==', 'base64');
    writeFileSync(join(root, 'my parts', 'map.png'), png);
    const section = [
      '# A map', '![Our map [Guide][g] and [local](notes.md)](map.png){#fig-map}', '[data](data.csv) and [web](https://example.org).',
      '[archive](archive/) and [notes](../../notes.md#first).',
      'Example \x60[link](notes)\x60. See [heading](#title).',
    ].join('\n\n');
    const source = '[g]: guide.md\n\n<!-- include: "my parts/figures.md" -->\n';
    const doc = manuscript({ 'my parts/figures.md': section });
    const html = doc.preview(source);
    expect(html).toContain('src="my%20parts/map.png"');
    expect(html).toContain('href="guide.md">Guide</a>');
    expect(html).toContain('href="my%20parts/notes.md">local</a>');
    expect(html).toContain('href="my%20parts/data.csv"');
    expect(html).toContain('href="my%20parts/archive/"');
    expect(html).toContain('href="../notes.md#first"');
    expect(html).toContain('href="https://example.org"');
    expect(html).toContain('<code>[link](notes)</code>');
    expect(html).toContain('href="#title"');
    const { createEmbedFileCache } = await import('./embed-file-cache');
    writeFileSync(join(root, 'my parts', 'figures.md'), section);
    const result = await convertMdToDocx(source, {
      documentPath: join(root, 'paper.md'), sourceDir: root, embedResolver: createEmbedFileCache().resolver,
    });
    expect(result.warnings).toEqual([]);
    const zip = await JSZip.loadAsync(result.docx);
    expect(await zip.file('word/document.xml')!.async('string')).toContain('<w:drawing>');
    expect(await zip.file('word/_rels/document.xml.rels')!.async('string')).toContain('Target="my%20parts/data.csv"');
    const back = await convertDocx(result.docx);
    const file = back.markdownFiles?.get('my parts/figures.md');
    expect(file).toContain('![Our map [Guide](../guide.md) and [local](notes.md)](map.png)');
    expect(file).toContain('[data](data.csv)');
    expect(file).toContain('[archive](archive/)');
    expect(file).toContain('[notes](../../notes.md#first)');
    expect(file).toContain('[web](https://example.org)');
    expect(file).toContain('[heading](#title)');
    expect(back.images?.get('my parts/map.png')).toEqual(new Uint8Array(png));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('older Word documents retain their table-only semantics on import', async () => {
  const { docx } = await manuscript({ 'data.md': '| A |\n|---|\n| 2 |\n' }).export('<!-- embed: data.md tables-only=true -->');
  const zip = await JSZip.loadAsync(docx);
  const props = await zip.file('docProps/custom.xml')!.async('string');
  zip.file('docProps/custom.xml', props.replace(' tables-only=true', ''));
  const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(back.markdown).toBe('<!-- embed: data.md tables-only=true -->\n');
  expect(back.markdownFiles).toBeUndefined();
});

test.each(['', '---\nbibliography: paper.bib\n---\n\n'])('a genuine Sources section can end the parent with settings %j', async settings => {
  const parent = settings + '<!-- include: part.md -->\n\n# Sources\n\nInterview records.\n';
  const doc = manuscript({ 'part.md': 'Introduction.\n' });
  const back = await convertDocx((await doc.export(parent)).docx);
  expect(back.markdown).toBe(parent);
});

/** The .docx after Word's Unlink Field, which leaves the bibliography's text */
async function withUnlinkedBibliography(docx: Uint8Array, edit = (xml: string) => xml): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  const begin = xml.lastIndexOf('<w:p ', xml.indexOf('ZOTERO_BIBL'));
  const entries = xml.indexOf('</w:p>', begin) + 6;
  const end = xml.indexOf('w:fldCharType="end"', entries);
  const unlinked = xml.slice(0, begin) + xml.slice(entries, xml.lastIndexOf('<w:p ', end)) + xml.slice(xml.indexOf('</w:p>', end) + 6);
  expect(unlinked).toContain('>Evidence</w:t>');
  expect(unlinked).not.toContain('ZOTERO_BIBL');
  zip.file('word/document.xml', edit(unlinked));
  return zip.generateAsync({ type: 'uint8array' });
}

test.each(['', 'bibliography-hanging-indent: false\n'])('only an unlinked generated bibliography is removed with settings %j', async setting => {
  const section = '# Sources\n\nSurvey design [@doe].\n';
  const doc = manuscript({ 'part.md': section, 'note.md': 'Important note.\n' });
  const parent = '---\nbibliography: paper.bib\n' + setting + '---\n\n# Sources\n\nField records.[^a]\n\n<!-- include: part.md -->\n\n# Sources\n\n[^a]: <!-- include: note.md -->\n';
  const { docx } = await doc.export(parent);
  const back = await convertDocx(await withUnlinkedBibliography(docx));
  expect(back.markdown).toBe(parent);
  expect(back.markdownFiles?.get('part.md')).toBe(section);
  expect(back.markdownFiles?.get('note.md')).toBe('Important note.\n');
  const edited = await convertDocx(await withUnlinkedBibliography(docx, xml => xml.replace('>Evidence</w:t>', '>Edited entry</w:t>')));
  expect(edited.markdown).toContain('Edited entry');
});

test.each([
  '# **Sources**', '**Sources**\n\n---', '# References', '- Sources', '> Sources', '```\n# Sources\n```',
  '# Sources\n\nInterviews.\n\n# After\n\nText.\n\n# *Sources*', '```r\n# Sources\nsource("a.R")\n```\n\nText.\n\n# *Sources*',
])('an unlinked bibliography goes from after %j, which stays', async end => {
  const parent = '---\nbibliography: paper.bib\n---\n\n<!-- include: part.md -->\n\n' + end + '\n';
  const { docx } = await manuscript({ 'part.md': 'Survey design [@doe].\n' }).export(parent);
  expect((await convertDocx(await withUnlinkedBibliography(docx))).markdown).toBe(parent);
});

test('an unlinked bibliography stays where the sections do too', async () => {
  const { docx } = await manuscript({ 'part.md': 'Survey design [@doe].\n' }).export('---\nbibliography: paper.bib\n---\n\n<!-- include: part.md -->\n\n# Sources\n');
  const back = await convertDocx(await withUnlinkedBibliography(docx, xml => xml.replace('"_MdEnd', '"_MdGone')));
  expect(back.markdown).toContain('Survey design');
  expect(back.markdown).toContain('Evidence');
});

test('a missing bibliography warning identifies the fallback file the caller read', async () => {
  const source = '---\nbibliography: missing.bib\n---\n\nSee [@doe].\n';
  const result = await convertMdToDocx(source, {
    documentPath: '/paper/paper.markdown', bibliographyFallback: 'paper.markdown.bib', bibtex,
  });
  expect(result.warnings).toContain('Bibliography "missing.bib" not found. Using paper.markdown.bib');
});

test.each([
  '| Link |\n| --- |\n| [Guide](guide.md) |',
  '<table><tr><td><a href="guide.md">Guide</a></td></tr></table>',
])('a tables-only embed resolves cell links from the table file in %s', async table => {
  const section = '<!-- embed: ../data/table.md tables-only=true -->\n';
  const doc = manuscript({ 'parts/body.md': section, 'data/table.md': table });
  const parent = '<!-- include: parts/body.md -->\n';
  expect(doc.preview(parent)).toContain('href="data/guide.md"');
  const { docx } = await doc.export(parent);
  const rels = await (await JSZip.loadAsync(docx)).file('word/_rels/document.xml.rels')!.async('string');
  expect(rels).toContain('Target="data/guide.md"');
  expect((await convertDocx(docx)).markdownFiles?.get('parts/body.md')).toBe(section);
});

test('a multi-paragraph change uses the section folder on each original line', () => {
  const doc = manuscript({ 'parts/intro.md': '{++First.\n\nSee [guide](guide.md).++}\n', 'other/end.md': 'End.\n' });
  const html = doc.preview('<!-- include: parts/intro.md -->\n<!-- include: other/end.md -->\n');
  expect(html).toContain('href="parts/guide.md"');
});

test('an alternate section name leaves room for a directory needed by a later section', async () => {
  const doc = manuscript({ 'intro.md': 'First.', 'intro.imported.md/note.md': 'Later.' });
  const parent = '<!-- include: intro.md -->\n\n<!-- include: intro.imported.md/note.md -->\n';
  const back = await convertDocx((await doc.export(parent)).docx, 'authorYearTitle', { markdownFileAvailable: file => file !== 'intro.md' });
  expect(back.markdown).toBe(parent.replace('intro.md', 'intro.imported-2.md'));
  expect(Object.fromEntries(back.markdownFiles!)).toEqual({ 'intro.imported-2.md': 'First.', 'intro.imported.md/note.md': 'Later.' });
});

test('an alternate filename never combines two distinct files with the same contents', async () => {
  const doc = manuscript({ 'intro.md': 'Same.', 'intro.imported.md': 'Same.' });
  const parent = '<!-- include: intro.md -->\n\n<!-- include: intro.imported.md -->\n';
  const back = await convertDocx((await doc.export(parent)).docx, 'authorYearTitle', { markdownFileAvailable: file => file !== 'intro.md' });
  expect(back.markdown).toBe(parent.replace('intro.md', 'intro.imported-2.md'));
  expect(Object.fromEntries(back.markdownFiles!)).toEqual({ 'intro.imported-2.md': 'Same.', 'intro.imported.md': 'Same.' });
});

test('a repeated file shares one portable name and reports the conflict only once', async () => {
  const doc = manuscript({ 'parts\\a.md': 'Text.\n' });
  const parent = '<!-- include: parts\\a.md -->\n\n<!-- embed: parts\\a.md -->\n';
  const { docx } = await doc.export(parent);
  const back = await convertDocx(docx);
  expect(back.markdown).toBe(parent.replaceAll('\\', '/'));
  expect(back.markdownFiles?.get('parts/a.md')).toBe('Text.\n');
  const conflict = await convertDocx(docx, 'authorYearTitle', { markdownFileAvailable: file => file !== 'parts/a.md' });
  expect(conflict.warnings).toHaveLength(1);
  expect(conflict.markdownFiles?.size).toBe(1);
});

test('a section keeps its own YAML through Word, as written, and one without any gets none', async () => {
  const files = {
    'a.md': '---\ntitle: "A: b"  # mine\nauthor:\n  - Bo\n---\n\n\n# A\n', 'b.md': '---\nx: 1\n---\nText.\n', 'c.md': '---\ndraft: true\n---\n', 'd.md': '# D\n', 'n.md': '---\nnote: 1\n---\n\nIn a note.\n',
  };
  const parent = '<!-- include: a.md -->\n\n<!-- include: b.md -->\n\n<!-- include: c.md -->\n\n<!-- include: d.md -->\n\nText.[^1]\n\n[^1]: <!-- include: n.md -->\n';
  const { docx } = await manuscript(files).export(parent);
  const back = await convertDocx(docx, 'authorYearTitle', { markdownFileAvailable: () => 'replaces' });
  expect(Object.fromEntries(back.markdownFiles!)).toEqual(files);
  expect([back.markdown, back.warnings]).toEqual([parent, []]);
});

test('says which files may lose YAML where an older version exported the Word file', async () => {
  const { docx } = await manuscript({ 'a.md': '---\nx: 1\n---\n\nA.\n', 'b.md': 'B.\n' }).export('<!-- include: a.md -->\n\n<!-- include: b.md -->\n');
  const zip = await JSZip.loadAsync(docx), custom = await zip.file('docProps/custom.xml')!.async('string');
  const older = custom.replace(/,(?:"|&quot;)frontmatter(?:"|&quot;):(?:"|&quot;)(?:(?!&quot;|").)*(?:"|&quot;)/g, '');
  expect(older).not.toContain('frontmatter');
  zip.file('docProps/custom.xml', older);
  const old = await zip.generateAsync({ type: 'uint8array' });
  const back = await convertDocx(old, 'authorYearTitle', { markdownFileAvailable: file => file === 'a.md' ? 'replaces' : true });
  expect(back.markdownFiles?.get('a.md')).toBe('A.\n');
  expect(back.warnings).toEqual([expect.stringContaining('If a.md had any, put it back')]);
  expect((await convertDocx(old)).warnings).toEqual([]);
});

test('two edits of a repeated section never write over a file of another name', async () => {
  const { docx } = await manuscript({ 'part.md': 'Text.\n' }).export('<!-- include: part.md -->\n\n<!-- include: part.md -->\n');
  const zip = await JSZip.loadAsync(docx), xml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', xml.replace('Text.', 'Edited.'));
  const there = ['part.md', 'part.imported.md'];
  const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }), 'authorYearTitle', { markdownFileAvailable: file => there.includes(file) ? 'replaces' : true });
  expect(Object.fromEntries(back.markdownFiles!)).toEqual({ 'part.md': 'Edited.\n', 'part.imported-2.md': 'Text.\n' });
  expect(back.warnings).toEqual(['The Word document has two versions of part.md. The later one is in part.imported-2.md.']);
});

test.skipIf(process.platform === 'win32')('writes over a section only where it may, and follows no link', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mm-section-replace-'));
  try {
    const at = (name: string) => join(root, name);
    writeFileSync(at('paper.md'), 'Paper.');
    writeFileSync(at('intro.md'), 'A longer text than what it gets.');
    writeFileSync(at('kept.md'), 'Kept.');
    mkdirSync(at('folder.md'));
    symlinkSync('kept.md', at('link.md'));
    const output = markdownFileOutput(at('paper.md'), file => file !== 'kept.md');
    expect(['intro.md', 'new.md', 'kept.md', 'folder.md', 'link.md', 'paper.md', '../intro.md'].map(output.available)).toEqual(['replaces', true, false, false, false, false, 'blocked']);
    await output.write(new Map([['intro.md', 'Edited.']]), undefined, () => {});
    expect(readFileSync(at('intro.md'), 'utf8')).toBe('Edited.');
    await expect(output.write(new Map([['link.md', 'Edited.']]), undefined, () => {})).rejects.toThrow('following a link');
    expect(readFileSync(at('kept.md'), 'utf8')).toBe('Kept.');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed parent write reports the section files already saved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mm-section-write-'));
  try {
    const output = markdownFileOutput(join(root, 'paper.md'));
    await expect(output.write(new Map([['parts/intro.md', 'Edited.']]), undefined, async () => {
      throw new Error('Read only');
    })).rejects.toThrow(/Read only.*intro\.md/s);
    expect(readFileSync(join(root, 'parts/intro.md'), 'utf8')).toBe('Edited.');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('Replace Target reserves a dangling parent link before section writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mm-section-link-'));
  try {
    const parent = join(root, 'paper.md');
    symlinkSync('intro.md', parent);
    const output = markdownFileOutput(parent);
    await output.reserveLinkTarget(parent);
    expect(output.available('intro.md')).toBe(false);
    expect(output.available('intro.imported.md')).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Word import recovers a missing section directive without creating a file from the error', async () => {
  const doc = manuscript({});
  const source = '<!-- include: missing.md -->\n';
  expect(doc.preview(source)).toContain('file not found');
  const result = await doc.export(source);
  expect(result.warnings.join(' ')).toContain('missing.md');
  const back = await convertDocx(result.docx);
  expect(back.markdown).toBe(source);
  expect(back.markdownFiles).toBeUndefined();
});

test('both spellings work for a data file and for a table-only Markdown file', async () => {
  const doc = manuscript({ 'data.csv': 'A\n2', 'table.md': 'Not included.\n\n| B |\n| --- |\n| 3 |\n' });
  const source = '<!-- include: data.csv -->\n\n<!-- include: table.md tables-only=true -->\n';
  const html = doc.preview(source);
  expect(html).toContain('<td>2</td>');
  expect(html).toContain('<td>3</td>');
  expect(html).not.toContain('Not included.');
  const back = await convertDocx((await doc.export(source)).docx);
  expect(back.markdown).toBe(source);
  expect(back.markdownFiles).toBeUndefined();
});

test('consecutive directives stay consecutive on import', async () => {
  const doc = manuscript({ 'intro.md': '# Introduction\n', 'results.md': '# Results\n' });
  const parent = '<!-- include: intro.md -->\n<!-- embed: results.md -->\n';
  const back = await convertDocx((await doc.export(parent)).docx);
  expect(back.markdown).toBe(parent);
});

test('table formatting stays on its own side of a section marker', async () => {
  const table = '| Total |\n| --- |\n| 12 |\n';
  const section = '<!-- table-font-size: 10 -->\n' + table;
  const parent = '<!-- include: results.md -->\n\n<!-- table-font-size: 11 -->\n' + table;
  const doc = manuscript({ 'results.md': section });
  const back = await convertDocx((await doc.export(parent)).docx);
  expect(back.markdown).toBe(parent);
  expect(back.markdownFiles?.get('results.md')).toBe(section);
});

test('a file inside an unused note does not prevent restoring the rest of the paper', async () => {
  const doc = manuscript({
    'intro.md': 'First.\n\n[^unused]: <!-- include: detail.md -->\n',
    'detail.md': 'A note.\n\n<!-- include: more.md -->\n',
    'more.md': 'More.\n',
    'results.md': 'Last.\n',
  });
  const source = '<!-- embed: intro.md -->\n\n<!-- include: results.md -->\n';
  const exported = await doc.export(source);
  expect(exported.warnings.join(' ')).toContain('no matching reference');
  const back = await convertDocx(exported.docx);
  expect(back.warnings).toEqual([]);
  expect(back.markdown).toBe(source);
  expect(Object.fromEntries(back.markdownFiles!)).toEqual({ 'intro.md': 'First.\n', 'results.md': 'Last.\n' });
});

test('only parent YAML is active when a section starts with a rule after its own YAML', async () => {
  const section = '---\ntitle: Section metadata\n---\n\n---\nbibliography: hidden.bib\n---\n\nReading [@doe].';
  const source = '<!-- include: body.md -->\n';
  const bibs: (string | undefined)[] = [];
  const md = createMarkdownItWithPlugin();
  md.manuscriptEmbedResolver = { resolveRelative: (_base, file) => file, readFile: () => new TextEncoder().encode(section) };
  md.manuscriptCitationOptions = { readBibliography: (_path, bib) => { bibs.push(bib); return undefined; } };
  md.render(source, { currentDocument: documentPath });
  expect(bibs).toEqual([undefined]);
});

// Word for the web shows hidden text
describe('a section\'s ends in Word', () => {
  const files = { 'a.md': 'First.\n', 'n.md': 'A note.\n', 'm.md': 'Another.\n\nIts end.\n' };
  const source = 'One.[^1]\n\n<!-- include: a.md -->\n\nTwo.[^2]\n\n[^1]: <!-- include: n.md -->\n\n[^2]: <!-- include: m.md -->\n';
  const parts = ['word/document.xml', 'word/footnotes.xml'];
  const MARK = /<w:bookmarkStart w:id="\d+" w:name="(_Md(?:Sec|End)[^"]*)"\/><w:bookmarkEnd w:id="\d+"\/>/g;
  const exported = async () => JSZip.loadAsync((await manuscript(files).export(source)).docx);

  test('are marks with no text', async () => {
    const zip = await exported();
    for (const [k, part] of parts.entries()) {
      const xml = await zip.file(part)!.async('string');
      expect(xml.match(MARK)).toHaveLength([2, 4][k]);
      expect(xml).not.toContain('mm-section');
      expect(xml).not.toContain('&lt;!--');
    }
  });

  const asText = (ids: string[]) => (_mark: string, name: string) => '<w:r><w:rPr><w:vanish/></w:rPr><w:t>\u2064' + '\u200B'.repeat(Number(name[6])) + '&lt;!-- ' + (name.startsWith('_MdEnd') ? '/' : '')
    + 'mm-section-' + ids.find(id => parseInt(id.slice(-12), 16) === Number(name.slice(7, -2))) + ' --&gt;</w:t></w:r>';
  test.each([
    ['no edits', xml => xml],
    // As it does a bookmark that starts any note but the first
    ['a save in Word', xml => xml.replace(/(<w:footnote w:id="[2-9]">\s*<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>)?)<w:bookmarkStart [^>]*>/gs, '$1')],
    // And drops one that ends a note
    ['a save in LibreOffice, which renames those in notes', xml => xml.includes('<w:footnotes') ? xml.replace(/<w:bookmarkStart [^>]*><w:bookmarkEnd [^>]*>(?=<\/w:p>\s*<\/w:footnote>)/g, '').replace(MARK, (mark, name) => mark.replace(name, name + '_Copy_1')) : xml],
    ['text pasted from another export of it, with its marks', (xml, _ids, other) => xml.replace(/<w:r><w:t>Two\./, () => other.match(MARK)!.join('') + '<w:r><w:t>Two.')],
    ['an export by an older version, with their text', (xml, ids) => xml.replace(MARK, asText(ids))],
  ] as Array<[string, (xml: string, ids: string[], other: string) => string]>)('bring it back after %s', async (_name, save) => {
    const zip = await exported(), other = await (await exported()).file(parts[0])!.async('string');
    const ids = Array.from((await zip.file('docProps/custom.xml')!.async('string')).matchAll(/(?:"|&quot;)id(?:"|&quot;):(?:"|&quot;)([\w-]{36})/g), ([, id]) => id);
    for (const part of parts) zip.file(part, save(await zip.file(part)!.async('string'), ids, other));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect([back.markdown, Object.fromEntries(back.markdownFiles ?? []), back.warnings]).toEqual([source, files, []]);
  });
});

test('loss of the section properties keeps the Word text together without internal markers', async () => {
  const doc = manuscript({ 'part.md': '# Section\n\nAn *edit*.' });
  const zip = await JSZip.loadAsync((await doc.export('Before.\n\n<!-- include: part.md -->\n\nAfter.')).docx);
  zip.remove('docProps/custom.xml');
  const result = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(result.markdownFiles).toBeUndefined();
  expect(result.warnings.join(' ')).toContain('inline');
  expect(result.markdown).not.toContain('mm-section');
  expect(result.markdown).toContain('An *edit*.');
  expect(result.markdown).toContain('After.');
});

test.each(['../outside.md', '/tmp/moved.md', 'C:\\other.md'])('import never chooses an external section output %s', async file => {
  const source = '<!-- embed: "' + file + '" -->';
  const { docx } = await convertMdToDocx(source, {
    documentPath,
    embedResolver: { resolveRelative: (_base, name) => name, readFile: () => new TextEncoder().encode('Keep me.') },
  });
  const imported = await convertDocx(docx);
  expect(imported.markdown).toContain('Keep me.');
  expect(imported.markdown).not.toContain('mm-section');
  expect(imported.markdownFiles).toBeUndefined();
  expect(imported.warnings.join(' ')).toContain('inline');
});

test('a section in a child’s note returns with the note to that child', async () => {
  const doc = manuscript({
    'parts/one.md': 'In the paper.[^x]\n\n[^x]: <!-- include: long-note.md -->\n',
    'parts/long-note.md': 'The text of the note.\n',
  });
  const source = '<!-- include: parts/one.md -->\n';
  const back = await convertDocx((await doc.export(source)).docx);
  expect(back.warnings).toEqual([]);
  expect(back.markdown).toBe(source);
  expect(back.markdownFiles?.get('parts/one.md')).toBe('In the paper.[^x]\n\n[^x]: <!-- include: long-note.md -->\n');
  expect(back.markdownFiles?.get('parts/long-note.md')).toBe('The text of the note.\n');
});

test('a raw HTML picture and an inline link use the section folder without changing other attributes', () => {
  const doc = manuscript({ 'figures/results.md': [
    '<img data-src="other.png" title="src=example" src="map.png" alt="Map">',
    'See <a href="notes.html">notes</a>.',
    '<!-- <img src="example.png"> -->',
    '<table><tr><td><a href="guide.md">Guide</a>[^n]</td></tr></table>',
    '[^n]: Table note.',
  ].join('\n\n') });
  const html = doc.preview('<!-- include: figures/results.md -->');
  expect(html).toContain('data-src="other.png" title="src=example" src="figures/map.png"');
  expect(html).toContain('<a href="figures/notes.html">notes</a>');
  expect(html).toContain('<!-- <img src="example.png"> -->');
  expect(html).toContain('<a href="figures/guide.md">Guide</a><sup');
  expect(html).toContain('href="#mm-fn-n">1</a>');
  expect(html).not.toContain('[^n]');
});

test('a note added in Word stays with the edited section and a shared definition stays in the parent', async () => {
  const doc = manuscript({ 'intro.md': 'A fact.[^shared]\n' });
  const parent = '<!-- include: intro.md -->\n\n[^shared]: Shared note.\n';
  const zip = await JSZip.loadAsync((await doc.export(parent)).docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', xml.replace('<w:footnoteReference w:id="1"/>',
    '<w:footnoteReference w:id="1"/></w:r><w:r><w:footnoteReference w:id="2"/>'));
  const notes = await zip.file('word/footnotes.xml')!.async('string');
  zip.file('word/footnotes.xml', notes.replace('</w:footnotes>',
    '<w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t> Added in Word.</w:t></w:r></w:p></w:footnote></w:footnotes>'));
  const result = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(result.markdown).toBe(parent);
  expect(result.markdownFiles?.get('intro.md')).toMatch(/^A fact\.\[\^shared\]\[\^(\d+)\]\n\n\[\^\1\]: Added in Word\.\n$/);
});

test.each(['', '\n[^2]: Unused note.\n'])('a new Word note before a numeric note stays in its section, with unused definitions %j', async unused => {
  const results = 'Last.[^1]\n\n[^1]: Original note.\n';
  const doc = manuscript({ 'intro.md': 'First.\n', 'results.md': results + unused });
  const parent = '<!-- include: intro.md -->\n\n<!-- include: results.md -->\n';
  const zip = await JSZip.loadAsync((await doc.export(parent)).docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', xml.replace('First.</w:t></w:r>', 'First.</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r>'));
  const notes = await zip.file('word/footnotes.xml')!.async('string');
  zip.file('word/footnotes.xml', notes.replace('</w:footnotes>',
    '<w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t> Added in Word.</w:t></w:r></w:p></w:footnote></w:footnotes>'));
  const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(back.markdownFiles?.get('intro.md')).toBe('First.[^2]\n\n[^2]: Added in Word.\n');
  expect(back.markdownFiles?.get('results.md')).toBe(results);
});

test('duplicate note labels warn and the winning definition stays with the file that supplied it', async () => {
  const parent = 'Parent.[^1]\n\n<!-- include: child.md -->\n\n[^1]: Parent note.\n';
  const doc = manuscript({ 'child.md': 'Child.[^1]\n\n[^1]: Child note.\n' });
  const { docx, warnings } = await doc.export(parent);
  expect(warnings.join(' ')).toContain('[^1]');
  const back = await convertDocx(docx);
  expect(back.markdown).toBe(parent);
  expect(back.markdownFiles?.get('child.md')).toBe('Child.[^1]\n');
});

test.each([
  ['Same', 'Same', false],
  ['Same {>>Reply<<}', 'Same {>>Reply<<}', false],
  ['One', 'Two', true],
  ['@A | Same', '@B | Same', true],
  ['@A (2025-01-01) | Same', '@A (2025-01-02) | Same', true],
  ['Same {>>First<<}', 'Same {>>Second<<}', true],
] as const)('comment ID 1 in two sections with %j and %j warns only for different bodies', async (a, b, warn) => {
  const doc = manuscript({ 'a.md': '{#1}First{/1}.{#1>>' + a + '<<}\n', 'b.md': '{#1}Second{/1}.{#1>>' + b + '<<}\n' });
  const { warnings } = await doc.export('<!-- include: a.md -->\n\n<!-- include: b.md -->');
  expect(warnings.filter(message => message.includes('comment ID 1'))).toHaveLength(warn ? 1 : 0);
});

test('a file included in a note resolves its own links and still reads as a note if properties are lost', async () => {
  const doc = manuscript({ 'parts/note.md': 'Read [the data](data.csv).\n' });
  const source = 'Read[^a].\n\n[^a]: <!-- include: parts/note.md -->\n';
  expect(doc.preview(source)).toContain('href="parts/data.csv"');
  const { docx } = await doc.export(source);
  const zip = await JSZip.loadAsync(docx);
  expect(await zip.file('word/_rels/footnotes.xml.rels')!.async('string')).toContain('Target="parts/data.csv"');
  const back = await convertDocx(docx);
  expect(back.markdown).toBe(source);
  expect(back.markdownFiles?.get('parts/note.md')).toBe('Read [the data](data.csv).\n');
  zip.remove('docProps/custom.xml');
  const combined = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(combined.markdown).not.toContain('mm-section');
  expect(combined.markdown).toContain('[the data](parts/data.csv)');
  expect(doc.preview(combined.markdown)).toContain('href="parts/data.csv"');
});

test.each(['\n', '\n\n'])('a parent caption after %j still labels the included table', async gap => {
  const table = '| Count |\n| --- |\n| 12 |\n';
  const doc = manuscript({ 'table.md': table });
  const parent = '<!-- include: table.md -->' + gap + ': Observations {#tbl-data}\n\nSee @tbl-data.\n';
  expect(doc.preview(parent)).toContain('href="#tbl-data"');
  const exported = await doc.export(parent);
  expect(exported.warnings).toEqual([]);
  const zip = await JSZip.loadAsync(exported.docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  expect(xml).toContain(' SEQ ');
  expect(xml).toContain(' REF ');
  zip.file('word/document.xml', xml.replace('Observations', 'Edited caption'));
  const imported = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(imported.markdown).toBe(parent.replace('Observations', 'Edited caption'));
  expect(imported.markdownFiles?.get('table.md')).toBe(table);
  const again = manuscript(Object.fromEntries(imported.markdownFiles!));
  expect((await again.export(imported.markdown)).warnings).toEqual([]);
});

test.each([['1.', 1], ['1)', 2]] as const)('an ordered list followed by %s across sections keeps its numbering', async (marker, lists) => {
  const doc = manuscript({ 'one.md': '1. First.\n', 'two.md': marker + ' Second.\n' });
  const parent = '<!-- include: one.md -->\n\n<!-- embed: two.md -->\n';
  expect(doc.preview(parent).match(/<ol\b/g)).toHaveLength(lists);
  const { docx } = await doc.export(parent);
  const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
  const numbers = [...xml.matchAll(/<w:numId w:val="(\d+)"/g)].map(m => m[1]);
  expect(numbers).toHaveLength(2);
  expect(new Set(numbers).size).toBe(lists);
  const back = await convertDocx(docx);
  expect(back.markdown).toBe(parent);
  expect(back.markdownFiles?.get('one.md')).toContain('First.');
  expect(back.markdownFiles?.get('two.md')).toContain('Second.');
  expect(manuscript(Object.fromEntries(back.markdownFiles!)).preview(back.markdown).match(/<ol\b/g)).toHaveLength(lists);
});

test('a list continuation after a section stays in the same list on import', async () => {
  const doc = manuscript({ 'start.md': '1. First.\n' });
  const source = '<!-- include: start.md -->\n\n    Continuation.\n\n2. Next.\n';
  expect(doc.preview(source).match(/<ol\b/g)).toHaveLength(1);
  const back = await convertDocx((await doc.export(source)).docx);
  expect(back.markdown).toMatch(/\n {3,4}Continuation\./);
  expect(manuscript(Object.fromEntries(back.markdownFiles!)).preview(back.markdown).match(/<ol\b/g)).toHaveLength(1);
});

test.each([true, false])('table caption links stay relative to the file with the caption (separate table: %s)', async separate => {
  const table = '| Count |\n| --- |\n| 1 |\n';
  const caption = ': [Guide](guide.md) {#tbl-data}\n';
  const doc = manuscript({ 'other/table.md': table, 'parts/results.md': (separate ? '' : table + '\n') + caption });
  const source = (separate ? '<!-- include: other/table.md -->\n\n' : '') + '<!-- include: parts/results.md -->\n\nSee @tbl-data.\n';
  expect(doc.preview(source)).toContain('href="parts/guide.md"');
  const back = await convertDocx((await doc.export(source)).docx);
  expect(back.markdownFiles?.get('parts/results.md')).toContain(caption);
  expect(manuscript(Object.fromEntries(back.markdownFiles!)).preview(back.markdown)).toContain('href="parts/guide.md"');
});

test('a nested directive in a note remains active when its section is restored', async () => {
  const source = 'Note.[^a]\n\n[^a]: <!-- include: a.md -->\n';
  const nested = '<!-- include: b.md -->\n';
  const doc = manuscript({ 'a.md': nested, 'b.md': 'Nested text.\n' });
  const { docx } = await doc.export(source);
  const notes = await (await JSZip.loadAsync(docx)).file('word/footnotes.xml')!.async('string');
  const paragraphs = notes.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)!;
  expect(paragraphs.find(p => p.includes('<w:footnoteRef/>'))).toContain('Nested text.');
  for (const p of paragraphs.filter(p => /"_Md(?:Sec|End)/.test(p))) expect(p).toContain('w:line="1"');
  const back = await convertDocx(docx);
  expect(back.markdown).toBe(source);
  expect(back.markdownFiles?.get('a.md')).toBe(nested);
  expect(back.markdownFiles?.get('b.md')).toBe('Nested text.\n');
  const result = manuscript(Object.fromEntries(back.markdownFiles!)).preview(back.markdown);
  expect(result).toContain('Nested text.');
  expect(result).not.toContain('<pre>');
});

test('a diagram caption keeps distinct local and parent links across repeated imports', async () => {
  const figure = '~~~mermaid\n%%| label: fig-flow\n%%| fig-cap: "See [local](guide.md) and [parent][p]"\ngraph LR\n  A --> B\n~~~\n';
  let doc = manuscript({ 'parts/figure.md': figure });
  let source = '[p]: guide.md\n\n<!-- include: parts/figure.md -->\n';
  for (let i = 0; i < 2; i++) {
    const html = doc.preview(source);
    expect(html).toContain('href="parts/guide.md">local</a>');
    expect(html).toContain('href="guide.md">parent</a>');
    const { docx } = await doc.export(source);
    const rels = await (await JSZip.loadAsync(docx)).file('word/_rels/document.xml.rels')!.async('string');
    for (const url of ['guide.md', 'parts/guide.md']) expect(rels).toContain('Target="' + url + '"');
    const back = await convertDocx(docx);
    expect(back.markdownFiles?.get('parts/figure.md')).toContain('See [local](guide.md) and [parent](../guide.md)');
    doc = manuscript(Object.fromEntries(back.markdownFiles!));
    source = back.markdown;
  }
});

test('reference links use the definition folder while inline links use the paragraph folder', async () => {
  const doc = manuscript({
    'parts/intro.md': '[Guide][guide] and [local](guide.md).\n\n![Plan][picture]\n\n[other]: files/notes.md\n',
  });
  const parent = '[guide]: guide.md\n[picture]: missing.png\n\n<!-- embed: parts/intro.md -->\n\n[Read][other].\n';
  const html = doc.preview(parent);
  expect(html).toContain('href="guide.md">Guide</a>');
  expect(html).toContain('href="parts/guide.md">local</a>');
  expect(html).toContain('href="parts/files/notes.md">Read</a>');
  expect(html).toContain('src="missing.png"');
  const { docx, warnings } = await doc.export(parent);
  expect(warnings).toEqual(['Image not found: missing.png']);
  const rels = await (await JSZip.loadAsync(docx)).file('word/_rels/document.xml.rels')!.async('string');
  for (const path of ['guide.md', 'parts/guide.md', 'parts/files/notes.md']) expect(rels).toContain('Target="' + path + '"');
  const back = await convertDocx(docx);
  expect(back.markdown).toContain('[Read](parts/files/notes.md)');
  expect(back.markdownFiles?.get('parts/intro.md')).toContain('[Guide](../guide.md) and [local](guide.md).');
  expect(back.markdownFiles?.get('parts/intro.md')).toContain('![Plan](../missing.png)');
});

test.each([
  ['a table\'s digits', '<!-- embed: t.csv -->\n\n<!-- table-digits: 1 -->\n| a |\n| --- |\n| 2.3 |\n'],
  ['another embed\'s font', '<!-- embed: t.csv -->\n\n<!-- table-font: Arial -->\n<!-- embed: t.csv -->\n'],
  ['the settings and comment of a table', '<!-- embed: t.csv -->\n\n<!-- table-font: Arial -->\n<!-- mine -->\n| a |\n| --- |\n| b |\n'],
  ['an embed\'s after one in a quote', '> <!-- embed: t.csv -->\n\n<!-- table-font: Arial -->\n<!-- embed: t.csv -->\n'],
  ['an embed\'s in a note', 'A.[^1]\n\n[^1]: Note.\n\n    <!-- embed: t.csv -->\n\n    <!-- table-font: Arial -->\n    <!-- embed: t.csv -->\n'],
])('%s stay after the embed before it', async (_what, source) => {
  // Import wrote them above that embed, as above a comment of the author's
  expect((await convertDocx((await manuscript({ 't.csv': 'h\n1.23\n' }).export(source)).docx)).markdown).toBe(source);
});

test.each([
  ['with text around it', '{++New.\n\nEMBED\n\nMore.++}\n', '{++New.++}\n\nEMBED\n\n{++More.++}\n'],
  ['on the lines next to it', 'Old. {--New.\nEMBED\nMore.--} Rest.\n', 'Old. {--New.--}\n\nEMBED\n\n{--More.--} Rest.\n'],
  ['between its marks\' lines', '{++\n\nNew.\n\nEMBED\n\n++}\n', '{++New.++}\n\nEMBED\n'],
  ['and another', 'A{++ b.\n\nEMBED\n\nC\nd.\n\nD.\n\nEMBED\n\nE++}.\n', 'A{++ b.++}\n\nEMBED\n\n{++C d.\n\nD.++}\n\nEMBED\n\n{++E++}.\n'],
  ['with its settings', '{++New.\n\n<!-- table-digits: 1 -->\nEMBED\n\nMore.++}\n', '{++New.++}\n\n<!-- table-digits: 1 -->\nEMBED\n\n{++More.++}\n'],
])('a tracked change over an embedded table %s goes on the text around it', async (_where, source, expected) => {
  // Word showed the table's HTML, as text in the change
  const doc = manuscript({ 't.csv': 'h\n1.23\n' }), embed = '<!-- embed: t.csv -->', paper = source.replaceAll('EMBED', embed);
  const xml = await (await JSZip.loadAsync((await doc.export(paper)).docx)).file('word/document.xml')!.async('string');
  expect(xml.match(/<w:tbl>/g)).toHaveLength(source.split('EMBED').length - 1);
  expect(xml.replace(/<[^>]*>/g, '')).not.toMatch(/&lt;(?:t|\/)|[{}]/);
  expect((await convertDocx((await doc.export(paper)).docx)).markdown).toBe(expected.replaceAll('EMBED', embed));
  expect(doc.preview(paper)).toContain('<table');
});

test('a tracked change keeps its author on each part of the text around an embedded table', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), embed = '<!-- embed: t.csv -->';
  expect(expand('{++A.\n\n' + embed + '\n\nB.++}{@Ann (2024-01-01)}\n')).toBe('{++A.++}{@Ann (2024-01-01)}\n\n' + expand(embed + '\n').trimEnd() + '\n\n{++B.++}{@Ann (2024-01-01)}\n');
  // With citations, a cross-reference, a note's mark and emphasis in it
  const cited = '*Costs* rose by 5% (*p* < 0.05), [see @smith, p. 3; @jones].[^1]';
  expect(expand('{++' + cited + '\n\n' + embed + '\n\n@smith and @fig-x agree.++}\n')).toBe('{++' + cited + '++}\n\n' + expand(embed + '\n').trimEnd() + '\n\n{++@smith and @fig-x agree.++}\n');
});

test.each([
  ['alone', '{++\n\nEMBED\n\n++}'], ['with a list', '{++A.\n\nEMBED\n\n- b\n- c++}'], ['with a numbered line', '{++A\n2. b.\n\nEMBED\n\nC.++}'], ['with a table', '{++A.\n\nEMBED\n\n| a |\n| - |\n| 1 |++}'],
  ['in a list', '- A {++b.\n\n    C.\n\nEMBED\n\nd++}'], ['with a comment', '{++A.{>>b<<}\n\nEMBED\n\nC.++}'], ['with a comment on it', '{++A.\n\nEMBED\n\nC.++}{>>b<<}'], ['with a change in it', '{++A {--b--}.\n\nEMBED\n\nC.++}'],
  ['with text that would define a link', '{++[95% CI]: 1.23\n\nEMBED\n\nC.++}'], ['with a note', '{++A.\n\nEMBED\n\n[^1]: N.++}'], ['with an address', '{++See https://example.org/a\n\nEMBED\n\nC.++}'], ['with one without its scheme', '{++See example.org/a\n\nEMBED\n\nC.++}'],
  ['with a plus sign before its closer', '{++A+\n\nEMBED\n\nC.++}'], ['with a caption', '{++A.\n\nEMBED\n\n: Cap {#tbl-a}++}'], ['with a hidden comment', '{++A.\n\n<!-- b -->\n\nEMBED\n\nC.++}'], ['with text and a comment after a setting', '{++A.\n\n<!-- table-font: Arial --> B. <!-- c -->\n\nEMBED\n\nC.++}'], ['with an equation', '{++A $x$.\n\nEMBED\n\nC.++}'],
  ['with a line of code', '{++A.\n\nEMBED\n\n    c++}'], ['in a quote', '> {++A.\n\nEMBED\n\nC.++}'], ['with a word before its citation\'s end', '{++[@a](b).\n\nEMBED\n\nC.++}'],
  ['in a note that it goes over', '{--A.\n\n[^r]: EMBED\n\nC--}'], ['that is a substitution', '{~~A.\n\nEMBED\n\nC.~>d~~}'], ['that is a highlight', '{==A.\n\nEMBED\n\nC.==}{>>d<<}'],
])('a tracked change over an embedded table %s stays as it is', (_what, source) => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), embed = '<!-- embed: t.csv -->', table = expand(embed + '\n').trimEnd();
  const paper = source + ' End.\n';
  expect(expand(paper.replace('EMBED', embed))).toBe(paper.replace('EMBED', table));
  expect(preprocessEmbedsTracked(paper.replace('EMBED', embed), { readFile: () => new TextEncoder().encode('h\n1\n'), resolveRelative: (_from, path) => path }, 'paper.md').warnings.join()).toContain('End it before the table');
  // But not another in the paper
  expect(expand(paper.replace('EMBED', embed) + '\n{++A.\n\n' + embed + '\n\nB.++}\n')).toEndWith('\n\n{++A.++}\n\n' + table.replace('"0"', '"1"') + '\n\n{++B.++}\n');
});

test('a tracked change over an embedded table keeps the YAML right before it and a line of a no-break space alone', async () => {
  const { export: exported, expand } = manuscript({ 't.csv': 'h\n1\n' }), embed = '<!-- embed: t.csv -->', table = expand(embed + '\n').trimEnd();
  const paper = '---\ntitle: The report\nauthor: Jane\n---\n{++Costs rose.\n\n' + embed + '\n\nMore.++}\n';
  expect(expand(paper)).toBe('---\ntitle: The report\nauthor: Jane\n---\n{++Costs rose.++}\n\n' + table + '\n\n{++More.++}\n');
  expect((await convertDocx((await exported(paper)).docx)).markdown).toStartWith('---\ntitle: The report\nauthor: Jane\n---\n');
  expect(expand('{++A.\n\n\u00a0\n\n' + embed + '\n\nB.++}\n')).toBe('{++A.\n\n\u00a0++}\n\n' + table + '\n\n{++B.++}\n');
});

test('an embedded HTML table with a blank line in it shows whatever line of HTML is right above it', () => {
  const css = '<style scoped>\n    td { color: red }\n\n    th { color: blue }\n</style>\n';
  for (const above of ['<img src="logo.png" width="40">\n', '<div>\n' + css, 'Text.\n\n</style>\n', '<iframe src="x"></iframe>\n', '<!-- Table 1 -->\n', '<div>\n']) {
    const file = above + '<table>\n<tr><th>City</th></tr>\n\n<tr><td>Lima</td></tr>\n</table>\n';
    expect({ file, shown: manuscript({ 't.md': file }).expand('<!-- embed: t.md tables-only=true -->\n') }).toEqual({ file, shown: '<table data-embed-idx="0">\n<tr><th>City</th></tr>\n<tr><td>Lima</td></tr>\n</table>\n' });
  }
});

test('a tracked change over an embedded table stays as it is with a mark on a line of its own, or beside a no-break space', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), embed = '<!-- embed: t.csv -->', table = expand(embed + '\n').trimEnd();
  for (const paper of ['{++\nCosts rose.\n\nEMBED\n\nMore.++}\n', '{++\n  Costs rose.\n\nEMBED\n\nMore.++}\n', '{++Costs rose.\n\nEMBED\n\nMore.\n++}\n', 'Old {++\nCosts rose.\n\nEMBED\n\nMore.++}\n', '{++Costs rose.\n\nEMBED\n\nSales fell\n++}.\n', '{++Costs rose.\n\nEMBED\n\n++}\u00a0Next.\n', 'Next.\u00a0{++\n\nEMBED\n\nMore.++}\n', '{++New.\n\nEMBED\n\nLast.  \n++}\n', '{++\n New.\n\nEMBED\n\nLast.++}\n', 'Old.\n{++\n\nEMBED\n\nNew.++}\n', '{++New.\n\nEMBED\n\n++}\nOld.\n', '{++New.\n\n<!-- table-font: Arial --!> Prices rose. <!-- draft -->\n\nEMBED\n\nAfter.++}\n']) expect(expand(paper.replace('EMBED', embed))).toBe(paper.replace('EMBED', table));
});

test('text after a line of a no-break space under an embedded table stays, and a tracked change over both', async () => {
  const cell = '<table>\n<tr><td>First.\n\nSecond.</td></tr>\n</table>\n', { export: exported, expand } = manuscript({ 't.csv': 'h\n1\n', 't.md': cell });
  const csv = '<!-- embed: t.csv -->', table = expand(csv + '\n').trimEnd();
  for (const embed of [csv, '<!-- embed: t.md tables-only=true -->']) {
    for (const [after, shown] of [['Prices rose.', 'Prices rose.'], ['<!-- table-font: Arial -->\n' + csv, 'w:ascii="Arial"'], ['Costs {++rose.\n\n' + csv + '\n\nMore.++}', '>rose.<']]) {
      const { docx } = await exported(embed + '\n\u00a0\n' + after + '\n');
      expect(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).toContain(shown);
      expect((await convertDocx(docx)).markdown).toContain(after.split('\n')[0].replace('rose.', 'rose.' + (after.includes('{++') ? '++}' : '')));
    }
  }
  expect(expand('{++A.\n\u00a0\n' + csv + '\n\u00a0\nB.++}\n')).toBe('{++A.\n\u00a0++}\n\n' + table + '\n\n{++\u00a0\nB.++}\n');
});

test('an embedded table\'s cell keeps a tracked paragraph mark, and an author\'s own references as text', async () => {
  const table = (before: string, after: string) => '<table>\n  <tr>\n    <td>\n      <p>One.' + before + '</p>\n      <p>' + after + 'Two.</p>\n    </td>\n  </tr>\n</table>\n';
  for (const [file, tracked, text] of [[table('{++', '++}'), 'ins', 'One.Two.'], [table('{--', '--}{@Ann (2024-01-01)}'), 'del', 'One.Two.'], ['| a |\n| - |\n| <p>One.{++</p><p>++}Two.</p> |\n', 'ins', 'One.Two.'], [table('&#123;++', '++&#125;'), '', 'One.{++++}Two.'], [table('&#000123;++', '++&#000125;'), '', 'One.{++++}Two.'], [table('&#0000123;++', '++}'), '', 'One.{++++}Two.']]) {
    const { docx } = await manuscript({ 't.md': file }).export('<!-- embed: t.md tables-only=true -->\n');
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'), cell = xml.match(/<w:tc>(?:(?!<\/w:tc>)[^])*<\/w:tc>/g)!.at(-1)!;
    expect([cell.match(/<w:(ins|del) /)?.[1] ?? '', cell.replace(/<[^>]*>/g, '').trim()]).toEqual([tracked, text]);
  }
});

test('a tracked change over an embedded table stays as it is with a tab at a paragraph\'s end, which shows, but not with spaces there', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), embed = '<!-- embed: t.csv -->', table = expand(embed + '\n').trimEnd();
  for (const space of ['\t', ' \t', '\t ']) for (const paper of ['{++A.' + space + '\n\nEMBED\n\nB.++}\n', '{++A.\n\nM.' + space + '\n\nEMBED\n\nB.++}\n']) expect(expand(paper.replace('EMBED', embed))).toBe(paper.replace('EMBED', table));
  expect(expand('{++A.  \n\n' + embed + '\n\nB.++}\n')).toBe('{++A.++}\n\n' + table + '\n\n{++B.++}\n');
});

test('an embedded HTML table with a line of dashes in a comment or a text box keeps its lines', () => {
  for (const cell of ['Boston<!-- Sources\n-------\nCensus -->', '<pre><textarea>Answer 1\n---\nAnswer 2</textarea></pre>']) {
    const file = '<table><tr><td>' + cell + '</td></tr></table>\n';
    expect(manuscript({ 't.md': file }).expand('<!-- embed: t.md tables-only=true -->\n')).toBe(file.replace('<table', '<table data-embed-idx="0"'));
  }
});

test('a tracked change after a long run of spaces over an embedded table is read in time linear in it', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), start = performance.now();
  expand('Summary' + ' '.repeat(200_000) + '(USD) {++\n\n<!-- embed: t.csv -->\n\nTotal.++}\n');
  expect(performance.now() - start).toBeLessThan(1_000);
}, 60_000);

test('an embedded table whose currency has a line end in its Excel format stays one block', async () => {
  const sheet = XLSX.utils.aoa_to_sheet([['Cost'], [0]]), book = XLSX.utils.book_new();
  sheet.A2.z = '[$USD\n\n]0.0;(0.0);-';
  XLSX.utils.book_append_sheet(book, sheet, 'S');
  const embedResolver: EmbedResolver = { resolveRelative: (base, file) => posix.resolve(posix.dirname(base), file), readFile: () => new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })) };
  const paper = '<!-- table-digits: 1 -->\n<!-- embed: t.xlsx -->\n', { docx } = await convertMdToDocx(paper, { documentPath, embedResolver });
  expect((await convertDocx(docx)).markdown).toBe(paper);
});

test('a dollar sign the number step writes from an Excel format is escaped in the paper for other tools', () => {
  const sheet = XLSX.utils.aoa_to_sheet([['Cost'], [0]]), book = XLSX.utils.book_new();
  sheet.A2.z = '$#,##0.00;($#,##0.00);-';
  XLSX.utils.book_append_sheet(book, sheet, 'S');
  const resolver: EmbedResolver = { resolveRelative: (base, file) => posix.resolve(posix.dirname(base), file), readFile: () => new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })) };
  expect(resolvedPaper('<!-- table-digits: 1 -->\n<!-- embed: t.xlsx -->\n', documentPath, '/paper', undefined as never, resolver).markdown).toContain('| \\$0.0 |');
});

test('export warns of a tracked change over an embedded table right before a section, with no blank line between', async () => {
  const { export: exported } = manuscript({ 't.csv': 'h\n1\n', 's.md': 'Section.\n' }), paper = '{++A.\n\n<!-- embed: t.csv -->\n\nB.++}\n\n<!-- embed: s.md -->\n';
  expect((await exported(paper)).warnings.join()).not.toContain('End it before the table');
  expect((await exported(paper.replace('++}\n\n', '++}\n'))).warnings.join()).toContain('End it before the table');
});

test('a tracked change over an embedded table stays as it is with a line of a tab or spaces in it, which shows', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), embed = '<!-- embed: t.csv -->', table = expand(embed + '\n').trimEnd();
  for (const paper of ['Results.{++\n\n\t\nCosts rose.\n\nEMBED\n\nSales fell.++}\n', '{++A.\n  \nM.\n\nEMBED\n\nB.++}\n']) expect(expand(paper.replace('EMBED', embed))).toBe(paper.replace('EMBED', table));
});

test('a tracked change that starts in an item\'s later paragraph, over an embedded table, stays as it is', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), paper = '1. First.\n\n   {++Costs rose.\n\nEMBED\n\nMore.++}\n\n1. Second.\n';
  expect(expand(paper.replace('EMBED', '<!-- embed: t.csv -->'))).toBe(paper.replace('EMBED', expand('<!-- embed: t.csv -->\n').trimEnd()));
});

test('an embedded table with millions of marks keeps them as they are, as references to them all would take too much memory', () => {
  const { expand } = manuscript({ 'big.csv': 'h\n' + '{'.repeat(2_500_000) + '\n', 't.csv': 'h\n$5\n' }), text = expand('<!-- embed: big.csv -->\n\n<!-- embed: t.csv -->\n');
  expect(text.length).toBeLessThan(2_501_000);
  expect(text).toContain('{'.repeat(2_500_000));
  expect(text).toContain('&#00036;5');
});

test('a tracked change over embedded tables whose author would take more room on each paragraph than there is stays as it is', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), embed = '<!-- embed: t.csv -->', table = expand(embed + '\n').trimEnd();
  const paper = (n: number) => '{++A.\n\n' + embed + '\n\n' + ('a.\n\n' + embed + '\n\n').repeat(n / 100) + 'b.++}{@' + 'x'.repeat(n) + '}\n';
  let k = 0;
  expect(expand(paper(30_000))).toBe(paper(30_000).replaceAll(embed, () => table.replace('"0"', '"' + k++ + '"')));
  expect(expand(paper(200))).toContain('{++a.++}{@xxx');
});

test('an embed with no table in it takes no change over it apart', () => {
  expect(manuscript({ 't.md': 'No table.\n' }).expand('{++A.\n\n<!-- embed: t.md tables-only=true -->\n\nB.++}\n')).toBe('{++A.\n\n\n\nB.++}\n');
});

test('tracked changes over embedded tables with a line of a no-break space between each part are read in time linear in them', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), paper = ('{++Site 1.\n\u00a0\n<!-- embed: t.csv -->\n\u00a0\nCosts rose.++}\n\u00a0\n').repeat(12_000);
  const start = performance.now();
  expand(paper);
  expect(performance.now() - start).toBeLessThan(2_000);
}, 60_000);

test('tracked changes over embedded tables in one paragraph that starts with many spaces are read in time linear in them', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), paper = ' '.repeat(240_000) + 'X\n' + '{++Site 1.\n\n<!-- embed: t.csv -->\n\nCosts rose.++}\n'.repeat(12_000);
  const start = performance.now();
  expand(paper);
  expect(performance.now() - start).toBeLessThan(2_000);
}, 60_000);

test('a tracked change over embedded tables is read in time linear in it', () => {
  const { expand } = manuscript({ 't.csv': 'h\n1\n' }), end = '\n\n<!-- embed: t.csv -->\n\nB.++}\n\n';
  const start = performance.now();
  for (const text of ['-@a.b ', '*a ', 'a.a.', '[see ', '_a', 'a.a/', 'w.\n\n', '1. ']) expand('{++' + text.repeat(40_000) + end);
  expand(('{++[@a' + '; @b'.repeat(20) + ']' + end).repeat(3_000));
  expect(performance.now() - start).toBeLessThan(5_000);
}, 60_000);

test('a cell with a line of ---, in a paper that starts with one, ends no YAML', () => {
  const { expand } = manuscript({ 't.md': '<table>\n<tr><td><pre>n\n---\n1</pre></td></tr>\n</table>\n' });
  expect(expand('---\n# Appendix\n\n{++New.\n\n<!-- embed: t.md tables-only=true -->\n\nEnd.++}\n')).toMatch(/\{\+\+New\.\+\+\}[^]*<table[^]*\{\+\+End\.\+\+\}/);
});

test('a change goes on after an embedded table whatever its cells\' lines start', async () => {
  for (const cell of ['\n[^1]: n\n```', '\n[^9]: n\n~~~\n', '\n[^1]: n\n<!-- q', '<!-- '.repeat(6_000) + '-->']) {
    const { docx } = await manuscript({ 't.md': '<table><tr><td>' + cell + '</td></tr></table>\n' }).export('S[^1].\n\n{++In\n\n<!-- embed: t.md tables-only=true -->\n\nout++} end.\n\n[^1]: N.\n');
    expect((await convertDocx(docx)).markdown).toContain('S[^1].\n\n{++In++}\n\n<!-- embed: t.md tables-only=true -->\n\n{++out++} end.\n\n[^1]: N.\n');
  }
});

test('an embedded table whose first two lines could be a pipe table\'s is one table, with its text as it was', async () => {
  const lines = 'Visit | Score\n----- | -----\nBaseline | 4', forms = ['<pre>' + lines + '</pre>', '<pre><textarea readonly>' + lines + '</textarea></pre>', '<pre><textarea readonly>' + lines.replace('----- | -----', '-------------') + '</textarea></pre>'];
  for (const cell of forms) {
    const doc = manuscript({ 't.md': '<table><tr><td>' + cell + '</td></tr></table>\n' }), paper = 'A.\n\n<!-- embed: t.md tables-only=true -->\n\nB.\n';
    const text = cell.replace(/<[^>]*>/g, '');
    expect(doc.preview(paper)).toContain(text);
    const xml = await (await JSZip.loadAsync((await doc.export(paper)).docx)).file('word/document.xml')!.async('string');
    expect(xml.match(/<w:tc>[^]*?<\/w:tc>/g)!.map(cell => cell.replace(/<w:br\/>/g, '\n').replace(/<[^>]*>/g, ''))).toEqual([text]);
  }
});

test('an embedded table\'s <pre> keeps its lines, blank ones and rows of dashes too', async () => {
  // And one that ends with its cell, or a cell a style does so in
  const unclosed = manuscript({ 't.md': '<table><tr><td><pre>a\n---\nb</td></tr></table>\n', 'u.md': '<table><tr><td style="white-space: pre-wrap">a\n---\nb</td></tr></table>\n' });
  for (const file of ['t.md', 'u.md']) expect(unclosed.preview('<!-- embed: ' + file + ' tables-only=true -->\n')).toContain('>a\n---\nb<');
  const doc = manuscript({ 't.md': '<table><tr><td><pre>Estimate\n--------\n1.23\n\n \nN</pre></td><td>a\n\nb</td></tr></table>\n' });
  const zip = await JSZip.loadAsync((await doc.export('<!-- embed: t.md tables-only=true -->\n')).docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  expect(xml.match(/<w:tc>[^]*?<\/w:tc>/g)!.map(cell => cell.replace(/<w:br\/>/g, '\n').replace(/<[^>]*>/g, ''))).toEqual(['Estimate\n--------\n1.23\n\n \nN', 'a b']);
});

test('an embedded Markdown table\'s font may have a $ or a brace in its name', async () => {
  for (const indent of ['', '  ']) {
    const doc = manuscript({ 't.md': indent + '<!-- table-font: A$B {C} -->\n| $a |\n| --- |\n| b |\n' });
    const { docx } = await doc.export('<!-- embed: t.md tables-only=true -->\n');
    expect(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).toContain('w:ascii="A$B {C}"');
  }
});

test('a comment with a run of spaces before a table\'s settings is read in time linear in it', async () => {
  const { docx } = await convertMdToDocx('<!-- references TEXT -->\n\n<!-- table-font-size: 8 -->\n| a |\n| --- |\n| b |\n');
  const zip = await JSZip.loadAsync(docx), xml = await zip.file('word/document.xml')!.async('string');
  expect(xml).toContain('references TEXT');
  zip.file('word/document.xml', xml.replace('references TEXT', () => 'references' + ' '.repeat(200_000) + 'b'));
  const crafted = await zip.generateAsync({ type: 'uint8array' }), start = performance.now();
  await convertDocx(crafted);
  expect(performance.now() - start).toBeLessThan(5_000);
}, 60_000);
