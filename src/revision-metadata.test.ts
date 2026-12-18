import { expect, test } from 'bun:test';
import { createMarkdownItWithPlugin } from './test-helpers';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';

const date = '2025-04-01T09:08:07.125+02:00';
const by = '{by=Alex Kim;at=' + date + '}';
const path = 'word/document.xml';

async function exported(markdown: string, authorName = 'Alex Kim') {
  const { docx } = await convertMdToDocx(markdown, { authorName });
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file(path)!.async('string');
  return { docx, zip, xml };
}

const attributed = { trackedChangeAttribution: true };

async function body(docx: Uint8Array, options: { trackedChangeAttribution?: boolean } = attributed) {
  return (await convertDocx(docx, undefined, options)).markdown.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
}

test('Word revisions stay with the changed words through editing and repeated exports', async () => {
  const { zip, xml } = await exported('Placeholder');
  const change = ' w:author="Alex Kim" w:date="' + date + '"';
  zip.file(path, xml.replace('<w:r><w:t>Placeholder</w:t></w:r>',
    '<w:del w:id="0"' + change + '><w:r><w:delText>old</w:delText></w:r></w:del>'
    + '<w:ins w:id="1"' + change + '><w:r><w:t>new</w:t></w:r></w:ins>'
    + '<w:ins w:id="2" w:author="Unknown"><w:r><w:t>extra</w:t></w:r></w:ins>'
    + '<w:del w:id="3" w:date="' + date + '"><w:r><w:delText>less</w:delText></w:r></w:del>'
    + '<w:ins w:id="4"><w:r><w:t>plain</w:t></w:r></w:ins>'));
  const imported = await body(await zip.generateAsync({ type: 'uint8array' }));
  expect(imported).toBe('{~~' + by + 'old~>new~~}{++{by=Unknown}extra++}{--{at=' + date + '}less--}{++plain++}');
  const edited = '{++plain++}{++{by=Alex Kim}same name++} ' + imported.replace('new', '**edited**');
  let md = edited;
  for (const author of ['Alex Kim', 'Someone else', '']) {
    const saved = await exported(md, author);
    expect(saved.xml.match(/w:author="Alex Kim" w:date="[^"]+"/g)).toEqual(Array(2).fill('w:author="Alex Kim" w:date="' + date + '"'));
    expect(saved.xml).toContain('w:author="" w:date="' + date + '"');
    expect(saved.xml).not.toContain('{by=');
    md = await body(saved.docx);
    expect(md).toBe(edited);
  }
});

test('a configured author stays in Word only, even alongside a real Word edit with the same name', async () => {
  const md = '{++new++} {--gone--} {~~old~>replacement~~}';
  const { zip, xml } = await exported(md);
  expect(xml.match(/w:author="Alex Kim"/g)).toHaveLength(4);
  expect(xml).not.toContain('w:date=');
  // Word gives an existing insertion a time and adds a new deletion without one.
  zip.file(path, xml.replace('w:author="Alex Kim"', 'w:author="Alex Kim" w:date="' + date + '"')
    .replace('</w:p>', '<w:del w:id="91" w:author="Alex Kim"><w:r><w:delText>x</w:delText></w:r></w:del></w:p>'));
  const expected = md.replace('{++', '{++' + by) + '{--{by=Alex Kim}x--}';
  expect(await body(await zip.generateAsync({ type: 'uint8array' }))).toBe(expected);
  for (const author of ['', 'Alex Kim']) {
    expect(await body((await exported(md, author)).docx)).toBe(md);
    expect(await body((await exported(expected, author)).docx)).toBe(expected);
  }
});

test('names with delimiters, XML punctuation, Unicode and a newline stay metadata', async () => {
  const { zip, xml } = await exported('{++x++}');
  const name = 'Zoë &amp; 李 | &quot;50%&quot; &#xA;{a} ++} --} ~&gt; ; --';
  zip.file(path, xml.replace('w:author="Alex Kim"', 'w:author="' + name + '"'));
  const md = await body(await zip.generateAsync({ type: 'uint8array' }));
  expect(md).toStartWith('{++{by=Zoë %26 李 %7C');
  expect(md).not.toContain('\n');
  const saved = await exported(md);
  expect(saved.xml).toContain('w:author="' + name + '"');
  expect(await body(saved.docx)).toBe(md);
});

test.each([
  '{++{by=A}### Heading++}',
  '{++{by=A}one\n\n++}{++{by=B}two++}',
  '{--{by=A}one\n\n--}{--two--}',
  '{++one\n\n++}{++{by=B}two++}',
  '{~~{by=A}one\n\ntwo~>three\n\nfour~~}',
  '{++{by=A}a **bold** [link](https://e.com)++}',
  '{=={++{by=A}word++}==}{>>@Bob | note<<}',
  'Literal {by=Ann} and {++\\{by=Ann}word++} or {~~\\{by=Ann}old~>word~~}',
  '$x{++{by=A}y++}{~~{by=B}z~>w~~}{--plain--}$',
  '{++{by=A}$x^2$++} {--$z^2$--}',
  'Text[^n]\n\n[^n]: {~~{by=B}a~>b~~} {++plain++}',
  '| A | B |\n| --- | --- |\n| {++{by=A}x++} | {++y++} |',
])('keeps attribution across two trips through %s', async md => {
  const first = await body((await exported(md)).docx);
  expect(first).toBe(md);
  expect(await body((await exported(first, 'Chris')).docx)).toBe(md);
});

test('a title carries the same headers as the body', async () => {
  const md = '---\ntitle: A {~~' + by + 'draft~>paper~~} {++now++}\n---\n\nText.';
  const { docx, xml } = await exported(md);
  expect(xml.match(/w:date="/g)).toHaveLength(2);
  expect((await convertDocx(docx, undefined, attributed)).markdown.trim()).toBe(md);
});

test('preview shows only the text of a change in every view, leaving comments alone', () => {
  const md = createMarkdownItWithPlugin();
  const input = '{++{by=A}### Heading++}\n\n{~~' + by + 'old~>new~~} {--{by=B}gone--}{>>@Bob | note<<}';
  for (const view of ['all', 'original', 'none', 'simple'] as const) {
    md.manuscriptPreviewMarkup = view;
    const render = (src: string) => md.render(src).split('</style>\n').pop();
    expect(render(input)).toBe(render(input.replace(/\{by=[^}]+\}/g, '')));
  }
});

test('invalid timestamps are text, including in a title', async () => {
  for (const value of ['home', '2024-02-30T10:30:00Z', '2025-01-01T25:00:00Z', '2025-01-01T00:00:00+16:00']) {
    const text = '{at=' + value + '}x';
    const { xml } = await exported('---\ntitle: Title {++' + text + '++}\n---\n\nBody {--' + text + '--}');
    expect(xml).not.toContain('w:date=');
    expect(xml).toContain('<w:t>' + text + '</w:t>');
    expect(xml).toContain('<w:delText>' + text + '</w:delText>');
  }
});

test('Word title text that looks like a header stays literal, even after backslashes', async () => {
  for (const slashes of ['', '\\', '\\\\']) {
    const { zip, xml } = await exported('---\ntitle: A {++x++} {~~old~>new~~}\n---\n\nText.');
    const literal = slashes + '{by=Jane}';
    zip.file(path, xml.replace('>x</w:t>', '>' + literal + 'x</w:t>').replace('>old</w:delText>', '>' + literal + 'old</w:delText>'));
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toContain('A {++\\' + literal + 'x++} {~~\\' + literal + 'old~>new~~}');
    const saved = await exported(markdown);
    expect(saved.xml).toContain('>' + literal + 'x</w:t>');
    expect(saved.xml).toContain('>' + literal + 'old</w:delText>');
    expect((await convertDocx(saved.docx)).markdown).toBe(markdown);
  }
});

test('a replacement equation never inherits one contributor’s name for a mixed side', async () => {
  for (const other of ['', '{by=Bob}']) {
    const { docx, warnings } = await convertMdToDocx('$a{++{by=Alex}^2++} {++' + other + 'x++} b$', { authorName: 'Editor' });
    expect(warnings.join(' ')).toContain('different revision details');
    expect(await body(docx)).toBe('${~~a  b~>a^2 x b~~}$');
  }
});

test('import writes headers only when asked, still quoting text that would read as one', async () => {
  const md = '---\ntitle: A {~~' + by + 'draft~>paper~~}\n---\n\n# {++{by=Jo}Heading++}\n\n'
    + 'We met {++{by=Jo}weekly++}{--{at=2025-04-01T10:15:00+02:00}daily--} and {~~' + by + '18~>24~~}, '
    + '$x{++{by=A}y++}$ and {++{by=Jo}{by=Ann}literal++}.\n\n| A |\n| --- |\n| {++{by=A}x++} |';
  const { docx } = await exported(md, 'Editor');
  const plain = (await convertDocx(docx)).markdown;
  expect(plain).not.toMatch(/\{(?:by|at)=(?!Ann)/);
  expect(plain).toContain('title: A {~~draft~>paper~~}');
  expect(plain).toContain('# {++Heading++}');
  expect(plain).toContain('We met {++weekly++}{--daily--} and {~~18~>24~~}, $x{++y++}$ and {++\\{by=Ann}literal++}.');
  expect(plain).toContain('| {++x++} |');
  expect((await convertDocx(docx, undefined, attributed)).markdown).toBe(md + '\n');
});

test('an equation group that looks like a header stays LaTeX when import writes no header', async () => {
  for (const md of ['$x{++{by=A}{by=z}^2++}$', '$x{--{by=A}{by=z}^2--}$', '$x{~~{by=A}{by=z}^2~>{by=z}^3~~}$']) {
    const { docx } = await exported(md, 'Editor');
    const plain = await body(docx, {});
    expect(plain).toBe(md.replace('{by=A}', '{}'));
    const again = await exported(plain, 'Editor');
    expect(again.xml).not.toContain('w:author="z"');
    expect(await body(again.docx, {})).toBe(plain);
  }
});
