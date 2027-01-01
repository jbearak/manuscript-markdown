import { expect, test } from 'bun:test';
import JSZip from 'jszip';
import { convertDocx, extractTableHtmlAroundMapping } from './converter';
import { parseMd } from './md-to-docx';
import { convertMdToOlderDocx as convertMdToDocx } from '../test/paper';
import { chunkCustomProps, customPropsXml } from './md-to-docx-custom-props';

const CITIES = '<table>\n<tr><th>City</th></tr>\n<tr><td>York</td></tr>\n</table>';
const PAPER = '<div>\n' + CITIES + '\n</div>\n';

const exported = async (paper: string) => (await convertMdToDocx(paper)).docx;

/** A custom property with different HTML for the first table, keeping its identity. */
async function stored(docx: Uint8Array, before: string, after: string) {
  const zip = await JSZip.loadAsync(docx);
  const mapping = (await extractTableHtmlAroundMapping(zip))!;
  const first = mapping.get('0')!;
  first[0] = before;
  first[1] = after;
  zip.file('docProps/custom.xml', customPropsXml(chunkCustomProps('MANUSCRIPT_TABLE_HTML_AROUND_', JSON.stringify(Object.fromEntries(mapping)))));
  return zip.generateAsync({ type: 'uint8array' });
}

async function edited(docx: Uint8Array, edit: (xml: string) => string) {
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  const changed = edit(xml);
  expect(changed).not.toBe(xml);
  zip.file('word/document.xml', changed);
  return zip.generateAsync({ type: 'uint8array' });
}

// A tracked insertion leaves the first row alone but makes a pipe table.
const inserted = (xml: string) => xml.replace(/<w:r>(?:(?!<w:r>)[^])*York<\/w:t><\/w:r>/, run =>
  '<w:ins w:id="90" w:author="A"><w:r><w:t xml:space="preserve">New </w:t></w:r></w:ins>' + run);

/** The next export must see the same tables and ask for no files. */
async function reexport(markdown: string, count = 1) {
  const files: string[] = [];
  const { docx, warnings } = await convertMdToDocx(markdown, {
    sourceDir: '/doc', documentPath: '/doc/paper.md',
    embedResolver: {
      resolveRelative: (_from, path) => '/doc/' + path,
      readFile: path => { files.push(path); return null; },
    },
  });
  expect(files).toEqual([]);
  expect(warnings.filter(warning => warning.includes('s.png'))).toEqual([]);
  const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
  expect(xml).not.toContain('<w:drawing>');
  expect(xml.match(/<w:tbl>/g)).toHaveLength(count);
  expect(xml).toContain('>York</w:t>');
}

test.each([
  ['an image block', '<img src="s.png">\n<div>\n', '\n</div>'],
  ['a paragraph', 'Results\n', '\nSource: Census'],
  ['a heading', '<div>\n', '\n</div>\r\n\r\n# Results'],
  ['a Markdown image', '<div>\n', '\n</div>\n\n![S](s.png)'],
  ['another table', '<div>\n', '\n<table><tr><td>Other</td></tr></table>'],
  ['a table around this one', '<div>\n<table><tr><td>Other</td></tr><tr><td>\n', '\n</td></tr></table>\n</div>'],
  ['another table in place of this one', '<div>\n<table><tr><td>Other</td></tr></table>\n<!--\n', '\n-->\n</div>'],
  ['an unclosed element', '<pre>Results\n', '\nSource: Census'],
])('warns where the HTML stored with a table would make %s', async (_name, before, after) => {
  const { markdown, warnings } = await convertDocx(await stored(await exported(PAPER), before, after));
  expect(parseMd(markdown).map(token => token.type)).toEqual(['table']);
  expect(markdown).toStartWith('<table>');
  expect(warnings.join()).toContain(before.trim().split('\n')[0]);
  await reexport(markdown);
});

test.each([
  '<!-- embed: s.csv -->', '{{< include s.md >}}', '<!-- include: s.md -->',
  '<!-- embed: s.csv format=pipe--> y -->', '<!-- embed: s.csv caption="--><!-- x" -->',
  '\n<!-- embed: s.csv -->', '\n{{< include s.md >}}',
])('keeps a stored %s from bringing a file into the paper', async line => {
  const docx = await stored(await exported(PAPER), '<div>\n', '\nSource: Census\n' + line + '\n</div>');
  const { markdown, warnings } = await convertDocx(docx);
  expect(warnings.join()).toContain(line.includes('s.csv') ? 's.csv' : 's.md');
  if (!line.startsWith('\n')) expect(markdown).toContain('Source: Census');
  await reexport(markdown);
});

test.each(['', CITIES + '\n<!-- old\n'])('a missing include stays out of a table’s HTML, even where it ends a comment after %s', async before => {
  const { docx } = await convertMdToDocx('<div>\n' + before + '{{< include missing.md >}}\n' + CITIES + '\n<p>Source</p>\n</div>\n', {
    documentPath: '/doc/paper.md', embedResolver: { resolveRelative: () => '/doc/missing.md', readFile: () => null },
  });
  const { markdown, warnings } = await convertDocx(docx);
  expect(warnings.join()).toContain('missing.md');
  expect(markdown).toContain('<div>');
  expect(markdown).toContain('<p>Source</p>');
  if (before) expect(markdown).toContain('</table>\n<!-- old\n-->\n<table>');
  await reexport(markdown, before ? 2 : 1);
});

test('a comment in a cell can end the block before the source after the table', async () => {
  const docx = await exported('<pre>Results\n' + CITIES + '\nSource: Census\n![S](s.png)\n</pre>\n\nEnd.\n');
  const { markdown, warnings } = await convertDocx(await edited(docx, xml => xml.replace('York</w:t></w:r>', run =>
    run + '<w:r><w:rPr><w:vanish/></w:rPr><w:t>\u200B&lt;!-- &lt;/pre&gt; --&gt;</w:t></w:r>')));
  expect(markdown).toContain('York<!-- </pre> -->');
  expect(markdown).toEndWith('\n\nEnd.\n');
  expect(warnings.join()).toContain('Source: Census');
  expect(parseMd(markdown).map(token => token.type)).toEqual(['table', 'paragraph']);
  expect(parseMd(markdown)[1].runs[0].text).toBe('End.');
});

test('an open comment between tables cannot hide the next one', async () => {
  const docx = await exported('<div>\n' + CITIES + '\n' + CITIES + '\n</div>\n');
  const { markdown, warnings } = await convertDocx(await stored(docx, '<div>\n', '\n<!-- old\n'));
  expect(warnings.join()).toContain('old');
  await reexport(markdown, 2);
});

test.each([
  '<img src="s.png">', '<!-- Source --> <!-- Old\n<img src="s.png">\n-->',
  '<!-- Source --> <!-- Old\n<table><tr><td>Other</td></tr></table>\n-->',
  '<!-- x ---->>\n<!<!---- embed: s.csv --<!-->\n<img src="s.png">',
])('a tracked change makes no image or table of %s', async html => {
  const docx = await exported('<div>\n' + CITIES + '\n' + html + '\n</div>\n');
  const { markdown, warnings } = await convertDocx(await edited(docx, inserted));
  expect(markdown).toContain('| {++New ++}York |');
  expect(warnings.join()).toContain(html.includes('Other') ? 'Other' : 's.png');
  await reexport(markdown);
});

test.each([
  '<p>Notes: ' + 'Rates are per 1,000 women. '.repeat(10) + 'See the <a href="https://e.org/map">map</a>.</p>\n<p><img src="s.png" alt="Map"></p>',
  '<figure>\n<img src="s.png">\n</figure>',
  '<p title="--<!-->">x</p>\n![S](s.png)\n<img src="s.png">',
])('a tracked change keeps a picture export reads as text: %s', async html => {
  const docx = await exported('<div>\n' + CITIES + '\n' + html + '\n</div>\n');
  const { markdown, warnings } = await convertDocx(await edited(docx, inserted));
  expect(markdown).toContain('| {++New ++}York |');
  expect(markdown).toContain(html);
  expect(warnings).toEqual([]);
  await reexport(markdown);
});

test('a warning names the pictures and links past what it quotes', async () => {
  const { warnings } = await convertDocx(await stored(await exported(PAPER), '<div>\n', '\n<p>Notes: ' + 'Rates are per 1,000 women. '.repeat(10) + 'See the <a href="https://e.org/map">map</a>.</p>\n\n<img src="s.png">\n</div>'));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('Notes: Rates are');
  expect(warnings[0]).toContain('… https://e.org/map s.png');
});

test('a control character in the HTML goes, and the HTML stays', async () => {
  const docx = await exported(PAPER);
  for (const character of ['\f', '\u0010']) {
    const { markdown, warnings } = await convertDocx(await stored(docx, '<div>\n<p>Rates' + character + ' by city</p>\n', '\n</div>'));
    expect(markdown).toStartWith('<div>\n<p>Rates by city</p>\n<table>');
    expect(warnings).toEqual([]);
  }
});

test('a tracked change leaves a warning for the text in a pre around the table', async () => {
  const docx = await exported('<pre>Results\n' + CITIES + '\nSource: Census\n</pre>\n');
  const { markdown, warnings } = await convertDocx(await edited(docx, inserted));
  expect(markdown).toContain('| {++New ++}York |');
  expect(warnings.join()).toContain('Results');
  expect(warnings.join()).toContain('Source: Census');
});

test('a tracked change keeps the source on the table’s line and warns of the dropped include', async () => {
  const docx = await exported('<div>\n' + CITIES + '<!-- include: source.html --><p>Source: Registry</p><!-- /include -->\n</div>\n');
  const { markdown, warnings } = await convertDocx(await edited(docx, inserted));
  expect(markdown).toContain('<p>Source: Registry</p>');
  expect(warnings.join()).toContain('source.html');
  await reexport(markdown);
});

test.each(['figure', 'pre'])('comments sharing the table’s lines in a <%s> stay where export reads no include', async tag => {
  const source = '<' + tag + '>\n<p>Results</p>\n<!-- include: source.html -->' + CITIES + '<!-- /include -->\n<p>Source: Registry</p>\n</' + tag + '>\n';
  const docx = await exported(source);
  const { markdown, warnings } = await convertDocx(docx);
  expect(markdown).toStartWith('<' + tag + '>\n<p>Results</p>\n<!-- include: source.html --><table>');
  expect(markdown).toEndWith('</table><!-- /include -->\n<p>Source: Registry</p>\n</' + tag + '>\n');
  expect(warnings).toEqual([]);
  await reexport(markdown);
});

test('a changed first row leaves a warning naming the unmatched HTML', async () => {
  const paper = '<figure>\n<img alt="Map" src="s.png">\n<p>Results</p>\n' + CITIES + '\n<p>Source: Registry</p>\n</figure>\n';
  const docx = await exported(paper);
  const { warnings } = await convertDocx(await edited(docx, xml => xml.replace('>City<', '>Town<')));
  expect(warnings.join()).toContain('<img alt="Map" src="s.png">');
  expect(warnings.join()).toContain('Source: Registry');
});

test('a damaged property leaves a warning even where the HTML cannot be read', async () => {
  for (const value of ['{"0":["<div>', '{"0":["<div>","</div>"]}']) {
    const zip = await JSZip.loadAsync(await exported(PAPER));
    zip.file('docProps/custom.xml', customPropsXml(chunkCustomProps('MANUSCRIPT_TABLE_HTML_AROUND_', value)));
    const { warnings } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(warnings.join()).toContain('HTML');
  }
});
