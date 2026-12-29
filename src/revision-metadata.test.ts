import { expect, test } from 'bun:test';
import { createMarkdownItWithPlugin } from './test-helpers';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from '../test/paper';
import { markedRevisionHeader, placeRevisionHeaders, revisionHeaderAt } from './revision-metadata';

// bun test runs in UTC, the timezone a paper with none writes credits in
const date = '2025-04-01T09:08:07.125+02:00';
const minute = '2025-04-01 07:08';
const saved = '2025-04-01T07:08:00Z';
const by = '{@Alex Kim (' + minute + ')}';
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

test('an unfinished mark leaves the rest of the text alone', () => {
  const change = '{++' + markedRevisionHeader({ author: 'Jo' }) + 'one++}';
  const rest = ' and {\u0010two';
  expect(placeRevisionHeaders(change + rest)).toBe('{++one++}{@Jo}' + rest);
});

test('reads a credit after a change as a comment reads its author and date', () => {
  expect(revisionHeaderAt('{@Jo Kim (2025-04-01 09:08)}', 0)).toEqual({ end: 28, metadata: { author: 'Jo Kim', date: '2025-04-01 09:08' } });
  expect(revisionHeaderAt('{@Jo}', 0)).toEqual({ end: 5, metadata: { author: 'Jo' } });
  // A group that isn't a date is the name's
  expect(revisionHeaderAt('{@Kim (Editor)}', 0)?.metadata).toEqual({ author: 'Kim (Editor)' });
  expect(revisionHeaderAt('{@Kim (2024-02-30 10:00)}', 0)?.metadata).toEqual({ author: 'Kim (2024-02-30 10:00)' });
  expect(revisionHeaderAt('{@A%7CB}', 0)?.metadata).toEqual({ author: 'A|B' });
  expect(revisionHeaderAt('{@50%}', 0)?.metadata).toEqual({ author: '50%' });
  for (const text of ['{@}', '{@ }', '{@Jo', '{@Jo\n}', '{by=Jo}', '\\{@Jo}']) expect(revisionHeaderAt(text, 0)).toBeUndefined();
});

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
  // A change with a date and no name has no credit, as a comment has none,
  // and a deletion and an insertion credited alike are a substitution
  expect(imported).toBe('{~~old~>new~~}' + by + '{++extra++}{@Unknown}{~~less~>plain~~}');
  const edited = '{++plain++}{++same name++}{@Alex Kim} ' + imported.replace('new', '**edited**');
  let md = edited;
  for (const author of ['Alex Kim', 'Someone else', '']) {
    const again = await exported(md, author);
    expect(again.xml.match(/w:author="Alex Kim" w:date="[^"]+"/g)).toEqual(Array(2).fill('w:author="Alex Kim" w:date="' + saved + '"'));
    expect(again.xml).not.toContain('{@');
    md = await body(again.docx);
    expect(md).toBe(edited);
  }
});

test('a configured author stays in Word only, even alongside a real Word edit with the same name', async () => {
  const md = '{++new++} {--gone--} {~~old~>replacement~~}';
  const { zip, xml } = await exported(md);
  expect(xml.match(/w:author="Alex Kim"/g)).toHaveLength(4);
  expect(xml).not.toContain('w:date=');
  // Word gives an existing insertion a time, and one of its own, which
  // tells them from export's: it can give any change another ID
  zip.file(path, xml.replace('w:author="Alex Kim"', 'w:author="Alex Kim" w:date="' + date + '"')
    .replace('</w:p>', '<w:del w:id="91" w:author="Alex Kim" w:date="' + date + '"><w:r><w:delText>x</w:delText></w:r></w:del></w:p>'));
  const expected = md.replace('++}', '++}' + by) + '{--x--}' + by;
  expect(await body(await zip.generateAsync({ type: 'uint8array' }))).toBe(expected);
  for (const author of ['', 'Alex Kim']) {
    expect(await body((await exported(md, author)).docx)).toBe(md);
    expect(await body((await exported(expected, author)).docx)).toBe(expected);
  }
});

test('names with delimiters, XML punctuation, Unicode and a newline stay a credit', async () => {
  const { zip, xml } = await exported('{++x++}');
  const name = 'Zoë &amp; 李 | &quot;50%&quot; `$&lt;a&gt; &#xA;{a} ++} --} ~&gt; ; --';
  zip.file(path, xml.replace('w:author="Alex Kim"', () => 'w:author="' + name + '"'));
  const md = await body(await zip.generateAsync({ type: 'uint8array' }));
  expect(md).toStartWith('{++x++}{@Zoë %26 李 %7C "50%25" %60%24%3Ca%3E %0A%7Ba%7D %2B+%7D %2D-%7D ~%3E ; %2D%2D}');
  const again = await exported(md);
  expect(again.xml).toContain('w:author="' + name + '"');
  expect(await body(again.docx)).toBe(md);
});

test.each([
  '{++### Heading++}{@A}',
  '{++one\n\n++}{@A}{++two++}{@B}',
  '{--one\n\n--}{@A}{--two--}',
  '{++one\n\n++}{++two++}{@B}',
  '{~~one\n\ntwo~>three\n\nfour~~}{@A}',
  '{++a **bold** [link](https://e.com)++}{@A}',
  '{=={++word++}{@A}==}{>>@Bob | note<<}',
  'Literal \\{@Ann} after {++word++}\\{@Ann} or {~~old~>word~~}{@Bo}\\{@Ann}',
  '$x{++y++}{@A}{~~z~>w~~}{@B}{--plain--}$',
  '{++$x^2$++}{@A} {--$z^2$--}',
  'Text[^n]\n\n[^n]: {~~a~>b~~}{@B} {++plain++}',
  '| A | B |\n| --- | --- |\n| {++x++}{@A} | {++y++} |',
  '{++Kim\'s edit++}{@Kim (Editor)} {--x--}{@Kim (Editor) (' + minute + ')}',
])('keeps attribution across two trips through %s', async md => {
  const first = await body((await exported(md)).docx);
  expect(first).toBe(md);
  expect(await body((await exported(first, 'Chris')).docx)).toBe(md);
});

test('a title carries the same credits as the body', async () => {
  const md = '---\ntitle: A {~~draft~>paper~~}' + by + ' {++now++}\n---\n\nText.';
  const { docx, xml } = await exported(md);
  expect(xml.match(/w:date="/g)).toHaveLength(2);
  expect((await convertDocx(docx, undefined, attributed)).markdown.trim()).toBe(md);
});

test('credits are in the paper\'s timezone, as its comments\' dates are', async () => {
  const md = '---\ntimezone: -05:00\n---\n\n{++new++}{@Jo (2025-04-01 02:08)}{>>@Jo (2025-04-01 02:08) | why<<}';
  const { docx, xml } = await exported(md);
  expect(xml).toContain('w:author="Jo" w:date="' + saved + '"');
  expect((await convertDocx(docx, undefined, attributed)).markdown.trim()).toBe(md);
});

test('edits a minute apart stay apart, and edits in the same minute read as one', async () => {
  const { zip, xml } = await exported('Placeholder');
  const ins = (id: number, at: string, text: string) => '<w:ins w:id="' + id + '" w:author="Jo" w:date="2025-04-01T07:08:' + at + 'Z"><w:r><w:t>' + text + '</w:t></w:r></w:ins>';
  zip.file(path, xml.replace('<w:r><w:t>Placeholder</w:t></w:r>', ins(1, '07', 'a') + ins(2, '59', 'b') + '<w:ins w:id="3" w:author="Jo" w:date="2025-04-01T07:09:00Z"><w:r><w:t>c</w:t></w:r></w:ins>'));
  const md = await body(await zip.generateAsync({ type: 'uint8array' }));
  expect(md).toBe('{++ab++}{@Jo (2025-04-01 07:08)}{++c++}{@Jo (2025-04-01 07:09)}');
  expect(await body((await exported(md)).docx)).toBe(md);
});

test('preview shows only the text of a change in every view, leaving comments alone', () => {
  const md = createMarkdownItWithPlugin();
  const input = '{++### Heading++}{@A}\n\n{~~old~>new~~}' + by + ' {--gone--}{@B}{>>@Bob | note<<}';
  for (const view of ['all', 'original', 'none', 'simple'] as const) {
    md.manuscriptPreviewMarkup = view;
    const render = (src: string) => md.render(src).split('</style>\n').pop();
    expect(render(input)).toBe(render(input.replace(/\{@[^}]+\}/g, '')));
  }
});

test('a credit with no change before it, or after a highlight, is text', async () => {
  for (const md of ['Ask {@Jo (2025-04-01 07:08)} later', '{==x==}{@Jo}', '{++x++} {@Jo}']) {
    const { xml } = await exported(md);
    expect(xml).toContain('{@Jo');
  }
});

test('Word text that would read as a credit after a change stays literal, even after backslashes', async () => {
  for (const slashes of ['', '\\', '\\\\']) {
    const { zip, xml } = await exported('---\ntitle: A {++x++}y\n---\n\n{++x++}y');
    const literal = slashes + '{@Jane}';
    zip.file(path, xml.replace(/>y<\/w:t>/g, '>' + literal + 'y</w:t>'));
    for (const on of [false, true]) {
      const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }), undefined, { trackedChangeAttribution: on });
      const again = await exported(markdown);
      expect(again.xml.match(new RegExp('>' + literal.replace(/[\\{}]/g, '\\$&') + 'y</w:t>', 'g'))).toHaveLength(2);
      expect((await convertDocx(again.docx, undefined, { trackedChangeAttribution: on })).markdown).toBe(markdown);
    }
  }
});

test('a replacement equation never inherits one contributor’s name for a mixed side', async () => {
  for (const other of ['', '{@Bob}']) {
    const { docx, warnings } = await convertMdToDocx('$a{++^2++}{@Alex} {++x++}' + other + ' b$', { authorName: 'Editor' });
    expect(warnings.join(' ')).toContain('different revision details');
    expect(await body(docx)).toBe('${~~a  b~>a^2 x b~~}$');
  }
});

test('import writes credits only when asked, still quoting text that would read as one', async () => {
  const md = '---\ntitle: A {~~draft~>paper~~}' + by + '\n---\n\n# {++Heading++}{@Jo}\n\n'
    + 'We met {++weekly++}{@Jo}{--daily--} and {~~18~>24~~}' + by + ', '
    + '$x{++y++}{@A}$ and {++literal++}{@Jo}\\{@Ann}.\n\n| A |\n| --- |\n| {++x++}{@A} |';
  const { docx } = await exported(md, 'Editor');
  const plain = (await convertDocx(docx)).markdown;
  expect(plain).not.toMatch(/(?<!\\)\{@/);
  expect(plain).toContain('title: A {~~draft~>paper~~}');
  expect(plain).toContain('# {++Heading++}');
  expect(plain).toContain('We met {++weekly++}{--daily--} and {~~18~>24~~}, $x{++y++}$ and {++literal++}\\{@Ann}.');
  expect(plain).toContain('| {++x++} |');
  expect((await convertDocx(docx, undefined, attributed)).markdown).toBe(md + '\n');
});

test('without credits, export\'s own changes join as before when a tool renumbers some of them', async () => {
  // A revision whose ID no longer matches export's record keeps the
  // fallback name, which must not split it from one whose ID still matches
  const md = 'A {~~old~>new~~} B.';
  const { zip, xml } = await exported(md, '');
  zip.file(path, xml.replace(/<w:ins w:id="(\d+)"/, (_m, id: string) => '<w:ins w:id="' + (Number(id) + 5000) + '"'));
  const renumbered = await zip.generateAsync({ type: 'uint8array' });
  expect((await convertDocx(renumbered)).markdown).toBe(md + '\n');
});

test('an equation group that looks like a credit after a change stays LaTeX', async () => {
  for (const md of ['$x{++y++}{}{@z}^2$', '$x{--y--}{}{@z}^2$', '$x{~~y~>w~~}{}{@z}^2$']) {
    const { docx } = await exported(md, 'Editor');
    for (const options of [{}, attributed]) {
      const plain = await body(docx, options);
      expect(plain).toBe(md);
      const again = await exported(plain, 'Editor');
      expect(again.xml).not.toContain('w:author="z"');
    }
  }
});

test('a name that would end a span or read as a dated credit keeps its own', async () => {
  const { zip, xml } = await exported('{=={++x++}==}{>>why<<} {--old--}{++new++}');
  const names = ['Jo==', 'Jo (2025-01-01 11:22)', 'Jo'];
  let k = 0;
  zip.file(path, xml.replace(/w:author="Alex Kim"/g, () => 'w:author="' + names[k++] + '"' + (k === 3 ? ' w:date="2025-01-01T11:22:00Z"' : '')));
  const md = await body(await zip.generateAsync({ type: 'uint8array' }));
  expect(md).toBe('{=={++x++}{@Jo%3D%3D}==}{>>why<<} {--old--}{@Jo %282025-01-01 11:22)}{++new++}{@Jo (2025-01-01 11:22)}');
  const again = await exported(md);
  expect(again.xml).toContain('w:author="Jo=="');
  expect(again.xml).toContain('w:author="Jo (2025-01-01 11:22)"');
  expect(again.xml).toContain('w:author="Jo" w:date="2025-01-01T11:22:00Z"');
  expect(await body(again.docx)).toBe(md);
});

test('a name\'s escapes in an equation are no LaTeX comment', async () => {
  const { zip, xml } = await exported('$x{++y++}z\\$q$');
  zip.file(path, xml.replace('w:author="Alex Kim"', 'w:author="A|B"'));
  const md = await body(await zip.generateAsync({ type: 'uint8array' }));
  expect(md).toBe('$x{++y++}{@A%7CB}z\\$q$');
  expect(await body((await exported(md)).docx)).toBe(md);
});

test('a name\'s escapes in an equation\'s part end no line of a heading', async () => {
  const md = '# A $\\frac{x+{++y++}{@A%7CB (' + minute + ')}}{2}$ b';
  const first = await body((await exported(md)).docx);
  expect(first).toBe(md);
  expect(await body((await exported(first)).docx)).toBe(md);
});

test('a name of spaces is none, and spaces at a name\'s edges stay its', async () => {
  const { zip, xml } = await exported('{++x++} {--y--}');
  let k = 0;
  zip.file(path, xml.replace(/w:author="Alex Kim"/g, () => 'w:author="' + ['   ', ' Jo '][k++] + '"'));
  const md = await body(await zip.generateAsync({ type: 'uint8array' }));
  expect(md).toBe('{++x++} {--y--}{@%20Jo%20}');
  expect((await exported(md)).xml).toContain('w:author=" Jo "');
});

test.each(['Jo &amp;copy; Smith', 'Jo  Kim', '\u00a0Jo\u00a0', 'Jo~~Kim', 'A++B==C--D'])('the name %p comes back the same, with no pair of delimiters or & in its credit', async name => {
  const { zip, xml } = await exported('{++x++} y');
  zip.file(path, xml.replace('w:author="Alex Kim"', () => 'w:author="' + name + '"'));
  const md = await body(await zip.generateAsync({ type: 'uint8array' }));
  expect(md).not.toMatch(/\{@[^}]*(?:~~|\+\+|--|==|&)/);
  expect((await exported(md)).xml).toContain('w:author="' + name + '"');
});

test.each(['aligned', 'gathered'])('rows of a %s equation after a credit with escapes stay rows of it', async env => {
  const row = env === 'aligned' ? 'x &= ' : 'x = ';
  const md = '$$\n\\begin{' + env + '}\n' + row + '{++a++}{@Jo %26 K%7CB (' + minute + ')} \\\\\n' + row.replace('x', 'y') + '1\n\\end{' + env + '}\n$$';
  const first = await body((await exported(md)).docx);
  expect(first).toContain('\\begin{' + env + '}');
  expect(first).toContain(' \\\\\n' + row.replace('x', 'y') + '1');
  expect(first).toContain('{@Jo %26 K%7CB (' + minute + ')}');
  expect(await body((await exported(first)).docx)).toBe(first);
});
