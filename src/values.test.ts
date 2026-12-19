import { describe, expect, test } from 'bun:test';
import { flattenJson, readValues, shownValue, valueFieldPayload, valueFilesOf } from './values';
import { valueSpanAt } from './inline-syntax';
import { convertMdToDocx } from './md-to-docx';
import { convertDocx } from './converter';
import type { EmbedResolver } from './embed-preprocess';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';

/** A resolver over files in memory, by absolute path */
function memoryResolver(files: Record<string, string>): EmbedResolver {
  return {
    readFile: path => (path in files ? new TextEncoder().encode(files[path]) : null),
    resolveRelative: (base, relative) => base.slice(0, base.lastIndexOf('/') + 1) + relative,
  };
}

const DOC = '/paper/paper.md';

function flat(text: string): Record<string, unknown> {
  const read = flattenJson(text);
  if ('error' in read) throw new Error(read.error);
  return Object.fromEntries([...read.values].map(([key, { value }]) => [key, value.kind === 'missing' ? null : value.text]));
}

describe('valueSpanAt', () => {
  test.each([
    ['{{< var m1.age.est >}}', 'm1.age.est', {}],
    ['{{<  var\tx   >}}', 'x', {}],
    ['{{< var m1.age digits=2 >}}', 'm1.age', { digits: '2' }],
    ['{{< var x>}}', 'x', {}],
    ['{{< var "age 18-24.est" >}}', 'age 18-24.est', {}],
  ])('reads %s', (src, key, options) => {
    expect(valueSpanAt(src, 0)).toEqual({ key, options, end: src.length });
  });

  test.each([
    '{{<var x >}}', '{{< varx >}}', '{{< var .x >}}', '{{< var x. >}}', '{{< var x digits= >}}',
    '{{< var x\n>}}', '{{< var "" >}}', '{{< var "aé" >}}', '{{< var x >}', '{{< var x y >}}',
  ])('reads no shortcode in %s', src => {
    expect(valueSpanAt(src, 0)).toBeUndefined();
  });

  test.each(['{{< var "', '{{<', '{{< var x ', '{{< var x digits=2 '])('takes linear time on many of %p with no closer', piece => {
    const time = (n: number) => {
      const src = piece.repeat(n);
      return fastestRun(() => { for (let at = 0; at < src.length; at++) valueSpanAt(src, at); });
    };
    expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);
});

describe('flattenJson', () => {
  test('joins nested names with dots and keeps a number as written', () => {
    expect(flat('{"m1": {"age": {"est": 1.50, "lo": 1e-5}}, "n": "4,512"}')).toEqual({ 'm1.age.est': '1.50', 'm1.age.lo': '1e-5', n: '4,512' });
  });

  test('reads a one-element array as its element, as jsonlite writes a number', () => {
    expect(flat('{"est": [1.2], "m": [{"a": [3]}], "xs": [1, 2]}')).toEqual({ est: '1.2', 'm.a': '3', 'xs.0': '1', 'xs.1': '2' });
  });

  test('reads true and false as text and null as missing', () => {
    expect(flat('{"a": true, "b": false, "c": null}')).toEqual({ a: 'true', b: 'false', c: null });
  });

  test('keeps the first of a dotted name and a nested path to the same key, with a warning', () => {
    expect(flat('{"conf.low": 1, "conf": {"low": 2}}')).toEqual({ 'conf.low': '1' });
    expect(flattenJson('{"conf.low": 1,\n"conf": {"low": 2}}')).toMatchObject({ warnings: ['Value `conf.low` is given twice, at lines 1 and 2; the first is used.'] });
  });

  test('keeps a key beside a one-element array that would have given it', () => {
    expect(flat('{"x.0": 3, "x": [2]}')).toEqual({ 'x.0': '3', x: '2' });
  });

  test('reads a top-level array, as jsonlite writes a data frame, without a dot before its keys', () => {
    expect(flat('[{"a": 1}]')).toEqual({ a: '1' });
    expect(flat('[{"a": 1}, {"a": 2}]')).toEqual({ '0.a': '1', '1.a': '2' });
  });

  test('stops at a nesting too deep to read, with an error', () => {
    expect(flattenJson('['.repeat(300) + '1' + ']'.repeat(300))).toEqual({ error: 'Nested more than 256 deep at line 1' });
  });

  test('reads nested one-element arrays in linear time', () => {
    const time = (n: number) => {
      const depth = Math.min(n, 250);
      const text = '{' + Array.from({ length: Math.ceil(n / depth) }, (_, i) => '"k' + i + '": ' + '['.repeat(depth) + i + ']'.repeat(depth)).join(',') + '}';
      return fastestRun(() => flattenJson(text));
    };
    expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  test('reports the line of an error', () => {
    expect(flattenJson('{\n"a": 1,\n"b" 2}')).toEqual({ error: 'Expected : at line 3' });
  });

  test('reads many arrays in linear time', () => {
    expect(Object.keys(flat('{"a": [1], "b": [2]}'))).toHaveLength(2);
    const time = (n: number) => {
      const text = '{' + Array.from({ length: n }, (_, i) => '"k' + i + '": [[' + i + ']]').join(',') + '}';
      return fastestRun(() => flattenJson(text));
    };
    expect(growthOverSixteenfold(time, 500)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);
});

describe('valueFilesOf', () => {
  test('reads options in linear time', () => {
    const time = (n: number) => {
      const markdown = '---\nvalues: x.json prefix=m ' + 'a'.repeat(n) + '\n---\n';
      return fastestRun(() => valueFilesOf(markdown));
    };
    expect(growthOverSixteenfold(time, 4000)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  test.each([
    ['values: results/v.json', [{ path: 'results/v.json', line: 1 }]],
    ['values: "my results/v.json"', [{ path: 'my results/v.json', line: 1 }]],
    ['values:\n  - a.json\n  - b.json prefix=m2', [{ path: 'a.json', line: 2 }, { path: 'b.json', prefix: 'm2', line: 3 }]],
    ['values: [a.json, b.json]', [{ path: 'a.json', line: 1 }, { path: 'b.json', line: 1 }]],
    ['title: x', []],
  ])('reads %s', (yaml, files) => {
    expect(valueFilesOf('---\n' + yaml + '\n---\n\nText\n')).toEqual(files);
  });
});

describe('readValues', () => {
  test('prefixes a file\'s keys and keeps the first of a duplicate, with a warning', () => {
    const resolver = memoryResolver({ '/paper/m1.json': '{"age": 1.2}', '/paper/m2.json': '{"age": 1.3}', '/paper/v.json': '{"m1": {"age": 9}}' });
    const set = readValues('---\nvalues:\n  - m1.json prefix=m1\n  - m2.json prefix=m2\n  - v.json\n---\n', DOC, resolver);
    expect(Object.fromEntries([...set.values].map(([k, v]) => [k, v.kind === 'missing' ? null : v.text]))).toEqual({ 'm1.age': '1.2', 'm2.age': '1.3' });
    expect(set.warnings).toEqual(['Value `m1.age` in v.json is already given by /paper/m1.json, which is used.']);
  });

  test('warns of a file it can\'t read or parse', () => {
    const set = readValues('---\nvalues: [gone.json, bad.json, t.csv]\n---\n', DOC, memoryResolver({ '/paper/bad.json': '{', '/paper/t.csv': 'a,b' }));
    expect(set.warnings).toEqual([
      'Values file gone.json couldn\'t be read.',
      'Values file bad.json isn\'t valid JSON: Expected a string at line 1',
      'Values file t.csv isn\'t JSON, which is the only format read so far.',
    ]);
  });
});

describe('shownValue', () => {
  const set = readValues('---\nvalues: v.json\n---\n', DOC, memoryResolver({ '/paper/v.json': '{"est": 1.2345, "big": 1234.5, "three": 1.234, "eighth": 0.125, "tiny": 1e-5, "negligible": -0.004, "huge": 2.5e3, "s": "1.01-1.50", "n": null}' }));
  test.each([
    ['est', {}, { text: '1.2345' }],
    ['est', { digits: '2' }, { text: '1.23' }],
    ['est', { digits: '0' }, { text: '1' }],
    ['big', { digits: '2' }, { text: '1234.50' }],
    ['three', { digits: '2' }, { text: '1.23' }],
    ['eighth', { digits: '2' }, { text: '0.13' }],
    ['tiny', { digits: '2' }, { text: '0.00' }],
    ['negligible', { digits: '2' }, { text: '0.00' }],
    ['huge', { digits: '1' }, { text: '2500.0' }],
    ['s', { digits: '2' }, { text: '1.01-1.50', warning: '`s` is text, so `digits=2` doesn\'t apply.' }],
    ['n', {}, { warning: 'Value `n` is empty in its file.' }],
    ['nope', {}, {}],
  ])('%s with %p', (key, options, shown) => {
    expect(shownValue(set, key, options as Record<string, string>)).toEqual(shown);
  });
});

describe('valueFieldPayload', () => {
  test('reads the instruction with or without spaces around it', () => {
    const payload = { src: '{{< var x >}}', shown: '1' };
    expect(valueFieldPayload(' ADDIN MANUSCRIPT_VALUE ' + JSON.stringify(payload) + ' ')).toEqual(payload);
    expect(valueFieldPayload('ADDIN MANUSCRIPT_VALUE ' + JSON.stringify(payload))).toEqual(payload);
    expect(valueFieldPayload('ADDIN ZOTERO_ITEM {}')).toBeUndefined();
  });
});

describe('Word round trip', () => {
  const resolver = memoryResolver({ '/paper/values.json': '{"x": 1.2345, "y": "two"}' });
  const FRONT = '---\nvalues: values.json\n---\n\n';

  async function exported(body: string) {
    return convertMdToDocx(FRONT + body + '\n', { documentPath: DOC, embedResolver: resolver });
  }

  async function roundTrip(body: string): Promise<string> {
    const { docx } = await exported(body);
    return (await convertDocx(docx)).markdown;
  }

  test.each([
    'Odds rose by {{< var x digits=2 >}} among {{< var y >}}.',
    'A {~~{{< var x >}}~>1.25~~} b.',
    'A {--{{< var x >}}--} and {++{{< var y >}}++}.',
    'Literal \\{{< var x >}} here.',
    '**{{< var x >}}** and [{{< var y >}}](https://e.org).',
    'A note.[^1]\n\n[^1]: In a note, {{< var x >}}.',
    'A missing {{< var nope >}} key.',
    '# Heading {{< var x >}}',
    '- item {{< var x >}}\n- two',
    '> quote {{< var x >}}',
    '| a | b |\n| --- | --- |\n| {{< var x >}} | c |',
    '==hi {{< var x >}}== there',
    '{==hi {{< var x >}}==}{>>c<<}',
    'Two {{< var x >}}{{< var y >}} side by side.',
    'Text{>>comment {{< var x >}}<<} more.',
    'Tab {{< var\tx >}} between.',
    'Backslash \\\\{{< var x >}} before.',
    'abc<b>{{< var x >}}</b>def and <i>{{< var y >}}</i>ghi',
    '![My {{< var x >}} image](x.png)',
    '![a](a.png){{< var x >}} after',
  ])('%s', async body => {
    expect(await roundTrip(body)).toBe(FRONT + body + '\n');
  });

  test('Word shows the value, and a missing key\'s shortcode, with a warning', async () => {
    const { docx, warnings } = await exported('{{< var x digits=2 >}} and {{< var nope >}}');
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:t>1.23</w:t>');
    expect(xml).toContain('ADDIN MANUSCRIPT_VALUE {"src":"{{&lt; var x digits=2 &gt;}}","shown":"1.23"}');
    expect(xml).toContain('<w:t>{{&lt; var nope &gt;}}</w:t>');
    expect(warnings).toContain('Value `nope` isn\'t in any file frontmatter `values:` lists, so Word gets its shortcode as text.');
  });

  test('a value whose text a coauthor changed comes back for review, with a warning', async () => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:t>1.23</w:t>', '<w:t>1.25</w:t>'));
    const edited = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const result = await convertDocx(edited);
    expect(result.markdown).toBe(FRONT + 'A {~~{{< var x digits=2 >}}~>1.25~~} b.\n');
    expect(result.warnings).toContain('Value {{< var x digits=2 >}} showed 1.23 but the Word file has 1.25, so import marked the change for review.');
  });

  test('a value in a caption goes to Word as its number, with a warning', async () => {
    const body = '| a |\n| --- |\n| 1 |\n\n: Rates {{< var y >}} {#tbl-rates}';
    const { docx, warnings } = await exported(body);
    expect(warnings).toContain('The caption of table {#tbl-rates} has a value, which Word gets as its number, as text: import brings the number back, not the shortcode.');
    expect((await convertDocx(docx)).markdown).toBe(FRONT + body.replace('{{< var y >}}', 'two') + '\n');
  });

  test('the block list of files, with a prefix, comes back from Word as written', async () => {
    const front = '---\nvalues:\n  - values.json prefix=m1\n---\n\n';
    const { docx } = await convertMdToDocx(front + 'A {{< var m1.x >}}.\n', { documentPath: DOC, embedResolver: resolver });
    expect((await convertDocx(docx)).markdown).toBe(front + 'A {{< var m1.x >}}.\n');
  });

  test('a value whose text a coauthor deleted without track changes comes back deleted, with a warning', async () => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:r><w:t>1.23</w:t></w:r>', ''));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).toBe(FRONT + 'A {--{{< var x digits=2 >}}--} b.\n');
    expect(result.warnings).toContain('Value {{< var x digits=2 >}} showed 1.23 but the Word file has nothing, so import marked the change for review.');
  });

  test('a value in an HTML table cell with a highlight comes back as written', async () => {
    const { docx } = await exported('| a | b |\n| --- | --- |\n| v =={{< var x >}}== w | c |\n| d | e |');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    let xml = await zip.file('word/document.xml')!.async('string');
    // Merge the last column's two body cells, which only an HTML table holds
    const cells = [...xml.matchAll(/<w:tcPr>/g)].map(m => m.index!);
    xml = xml.slice(0, cells[5]) + '<w:tcPr><w:vMerge/>' + xml.slice(cells[5] + 8);
    xml = xml.slice(0, cells[3]) + '<w:tcPr><w:vMerge w:val="restart"/>' + xml.slice(cells[3] + 8);
    zip.file('word/document.xml', xml);
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))).markdown;
    expect(markdown).toContain('<table>');
    expect(markdown).toContain('v =={{< var x >}}== w');
    expect(markdown).not.toMatch(/[\uE200-\uE2FF]/);
  });

  test('a document\'s own private-use text in braces after an image stays escaped', async () => {
    const body = 'A ![a](missing.png)\\{\uE241} after.';
    expect(await roundTrip(body)).toBe(FRONT + body + '\n');
  });

  test.each([
    'A {{< var x >}} ![{\uE241}](missing.png) after.',
    'A {{< var x >}} b{>>Own {\uE241} note<<}.',
    'A {{< var x >}} b.\n\n```mermaid\nflowchart LR\n  A["{\uE241}"] --> B\n```',
    'A {{< var x >}} b.\n\n```{\uE241}\ncode\n```',
  ])('a document\'s own private-use text anywhere keeps values as text: %s', async body => {
    const { docx } = await exported(body);
    const result = await convertDocx(docx);
    expect(result.markdown).not.toContain('{{<');
    expect(result.markdown).toContain('\uE241');
  });

  test.each([
    ['UTF-16 XML', (xml: string) => new Uint8Array([0xFF, 0xFE, ...[...xml.replace('encoding="UTF-8"', 'encoding="UTF-16"')].flatMap(c => [c.charCodeAt(0) & 0xFF, c.charCodeAt(0) >> 8])])],
    ['a zero-padded reference', (xml: string) => xml.replace('Own', 'Own &#x000E241;')],
  ])('a document\'s own private-use text in %s keeps values as text', async (_name, edit) => {
    const { docx } = await exported('A {{< var x >}} Own text.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = (await zip.file('word/document.xml')!.async('string')).replace('Own', 'Own \uE241');
    zip.file('word/document.xml', (edit as (xml: string) => string | Uint8Array)(edit.length && _name === 'UTF-16 XML' ? xml : xml.replace('Own \uE241', 'Own')));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).not.toContain('{{<');
  });

  test('an embedded file whose bytes read as text would hold a placeholder\'s characters leaves values alone', async () => {
    const { docx } = await exported('A {{< var x >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    // Bytes that read as UTF-8 hold U+E241, as random bytes often do
    zip.file('word/embeddings/Microsoft_Visio_Drawing.vsdx', new Uint8Array([0x50, 0x4B, 0xEE, 0x89, 0x81, 0x00]));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).toBe(FRONT + 'A {{< var x >}} b.\n');
  });

  test('a custom property with a placeholder\'s characters as JSON escapes keeps values as text', async () => {
    const { docx } = await exported('A {{< var x >}} b.\n\n```r\ncode\n```');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    expect(custom).toContain('MANUSCRIPT_CODE_BLOCK_LANGS');
    zip.file('docProps/custom.xml', custom.replace(/("r")/, '"{\\ue27b\\ue23c\\ue220\\ue276\\ue261\\ue272\\ue220\\ue278\\ue220\\ue23e\\ue27d}"'));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).not.toContain('{{<');
  });

  test('values come back as their text, with a warning, where the document has a placeholder\'s characters', async () => {
    const { docx } = await exported('Own \uE241 text and {{< var x digits=2 >}}.');
    const result = await convertDocx(docx);
    expect(result.markdown).toBe(FRONT + 'Own \uE241 text and 1.23.\n');
    expect(result.warnings).toContain('The document\'s text has private-use characters (U+E209, U+E220 to U+E27E) that import uses for values, so values come back as their text, not their shortcodes.');
  });

  test('a value with a line end in its text comes back unchanged', async () => {
    const lines = memoryResolver({ '/paper/values.json': '{"s": "a\\nb"}' });
    const { docx } = await convertMdToDocx(FRONT + 'A {{< var s >}} b.\n', { documentPath: DOC, embedResolver: lines });
    expect((await convertDocx(docx)).markdown).toBe(FRONT + 'A {{< var s >}} b.\n');
  });

  test.each([
    ['a digit typed in', '<w:r><w:t>1.23</w:t></w:r><w:ins w:id="902" CREDIT><w:r><w:t>4</w:t></w:r></w:ins>', '1.234'],
    ['a digit taken out', '<w:r><w:t>1.2</w:t></w:r><w:del w:id="901" CREDIT><w:r><w:delText>3</w:delText></w:r></w:del>', '1.2'],
  ])('a value with %s, tracked, comes back as one substitution', async (_name, result, newText) => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:r><w:t>1.23</w:t></w:r>', result.replace('CREDIT', 'w:author="Coauthor" w:date="2026-12-01T00:00:00Z"')));
    const edited = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    expect((await convertDocx(edited)).markdown).toBe(FRONT + 'A {~~{{< var x digits=2 >}}~>' + newText + '~~} b.\n');
  });

  test('a value whose text a coauthor changed in part, with track changes, comes back whole', async () => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const credit = 'w:author="Coauthor" w:date="2026-12-01T00:00:00Z"';
    zip.file('word/document.xml', xml.replace('<w:r><w:t>1.23</w:t></w:r>',
      '<w:r><w:t>1.2</w:t></w:r><w:del w:id="901" ' + credit + '><w:r><w:delText>3</w:delText></w:r></w:del><w:ins w:id="902" ' + credit + '><w:r><w:t>5</w:t></w:r></w:ins>'));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).toBe(FRONT + 'A {~~{{< var x digits=2 >}}~>1.25~~} b.\n');
  });
});

describe('preview', () => {
  const resolver = memoryResolver({ '/paper/values.json': '{"x": 1.2345, "y": "two"}' });
  const FRONT = '---\nvalues: values.json\n---\n\n';

  async function render(body: string, markup?: 'all' | 'simple' | 'none' | 'original'): Promise<string> {
    const { createMarkdownItWithPlugin } = await import('./test-helpers');
    const md = createMarkdownItWithPlugin('github');
    md.manuscriptEmbedResolver = resolver;
    if (markup) md.manuscriptPreviewMarkup = markup;
    return md.render(FRONT + body + '\n', { currentDocument: DOC });
  }

  test('shows the value Word shows, with its key and file on hover', async () => {
    const html = await render('Odds {{< var x digits=2 >}}.');
    expect(html).toContain('<span class="manuscript-markdown-value" title="x — values.json:1">1.23</span>');
    expect(html).not.toContain('{{&lt;');
  });

  test('marks a missing key, showing its shortcode', async () => {
    const html = await render('A {{< var nope >}}.');
    expect(html).toContain('class="mm-missing-value"');
    expect(html).toContain('{{&lt; var nope &gt;}}');
  });

  test.each(['all', 'simple', 'none', 'original'] as const)('shows a value in a change in markup %s', async markup => {
    const html = await render('A {~~{{< var y >}}~>three~~} b.', markup);
    if (markup === 'all' || markup === 'original') expect(html).toContain('>two</span>');
    else expect(html).not.toContain('>two</span>');
    expect(html).not.toContain('{{&lt;');
  });

  test('shows the value where the host parses and renders with different environments', async () => {
    const { createMarkdownItWithPlugin } = await import('./test-helpers');
    const md = createMarkdownItWithPlugin('github');
    md.manuscriptEmbedResolver = resolver;
    const tokens = md.parse(FRONT + 'Odds {{< var x digits=2 >}}.\n', { currentDocument: DOC });
    expect(md.renderer.render(tokens, md.options, {})).toContain('>1.23</span>');
  });

  test('keeps a shortcode in an image\'s alt text as written, as Word does', async () => {
    expect(await render('![My {{< var x >}} image](x.png)')).toContain('alt="My {{&lt; var x &gt;}} image"');
  });

  test('leaves an escaped shortcode as text', async () => {
    const html = await render('Literal \\{{< var x >}}.');
    expect(html).toContain('Literal {{&lt; var x &gt;}}.');
    expect(html).not.toContain('manuscript-markdown-value');
  });
});
