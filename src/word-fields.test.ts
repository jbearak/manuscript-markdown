import { expect, test } from 'bun:test';
import JSZip from 'jszip';
import { join } from 'path';
import { convertDocx } from './converter';
import { convertMdToDocx } from '../test/paper';

// Nothing in a citation or an equation should become Markdown of the
// paper's own on the next export, including an image or a file directive.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const FILES: Record<string, string | Buffer> = { '/doc/s.png': PNG, '/doc/s.csv': 'h\nSECRET\n', '/doc/s.md': 'SECRET\n' };
const read: string[] = [];
const embedResolver = {
  resolveRelative: (from: string, path: string) => join(from, '..', path),
  readFile: (path: string) => { read.push(path); const file = FILES[path]; return file === undefined ? null : new Uint8Array(Buffer.from(file)); },
};
const BIB = '@article{a, title={T}, author={Doe, J}, year={2020}, zotero-key={ABCD1234}, zotero-uri={http://zotero.org/users/1/items/ABCD1234}}\n';
const converted = (markdown: string) => convertMdToDocx(markdown, { bibtex: BIB, documentPath: '/doc/paper.md', sourceDir: '/doc', embedResolver });
const exported = async (markdown: string) => (await converted(markdown)).docx;
const xmlText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The .docx with `edit` made to one of its parts, which it changes */
async function edited(docx: Uint8Array, part: string, edit: (xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file(part)!.async('string');
  expect(edit(xml)).not.toBe(xml);
  zip.file(part, edit(xml));
  return zip.generateAsync({ type: 'uint8array' });
}

/** The files that exporting the .docx's Markdown again asks for: those the
 *  resolver reads, and the images, which none of are on disk, by their
 *  warnings */
async function readsAfter(docx: Uint8Array): Promise<{ markdown: string; files: string[] }> {
  const { markdown } = await convertDocx(docx);
  read.length = 0;
  const { warnings } = await converted(markdown);
  return { markdown, files: [...read, ...warnings.filter(warning => warning.includes('s.png'))] };
}

const BLOCKS = [
  'x++}\n\n![S](s.png)\n\ny', 'x==}\n\n![S](s.png)\n\ny',
  'x\n\n![S](s.png)\n\n<!-- embed: s.csv -->\n\ny', 'x\r\r![S](s.png)', 'x\n- ![S](s.png)', '\n- ![S](s.png)', 'x\n\t- ![S](s.png)',
  'x\n# ![S](s.png)', 'x\n> ![S](s.png)', 'x\n===\n![S](s.png)', 'x\n![S](s.png)\ny', 'a|b\n-|-\n![S](s.png)|', '```\n![S](s.png)',
  'x\n<!-- embed: s.csv -->\ny', 'x\n\u00a0<!-- embed: s.csv -->\ny', 'x\n\u3000{{< include s.md >}}\ny', 'x\n<!--\nembed: s.csv -->\ny', 'x\n{{< include s.md >}}\ny', 'x\n<div>\n<img src="s.png">\n</div>',
  'x\n2. ![S](s.png)', 'x\n*\n![S](s.png)', 'x\n\t-|-\n![S](s.png)|', 'x\n+---+\n| ![S](s.png) |\n+---+', 'x\n+---+\n| ![S](s.png) |\n+---+\ny', 'x% $ ![S](s.png)', 'x% $$\n![S](s.png)', 'a|b\n\n-|-\n![S](s.png)|', 'x\n\n-|-\n![S](s.png)|',
];
const PLACES: Record<string, string> = {
  'a paragraph': 'A $x$ b.\n', 'a heading': '# A $x$ b\n', 'a list': '- A $x$ b\n  - c $x$ d\n', 'a list with bars': '- a|b $x$ c\n', 'a quote': '> A $x$ b\n', 'an alert': '> [!NOTE]\n> A $x$ b\n',
  'a table': '| A $x$ b |\n| --- |\n| c |\n', 'a link': 'A [$x$](https://e.com) b\n', 'a change': 'A {++$x$++} b.\n', 'a comment\'s anchor': 'A {==b $x$==}{>>n<<} c.\n',
  'display math': '$$\nx\n$$\n', 'display math in a list': '- A\n\n  $$\n  x\n  $$\n', 'display math in a quote': '> $$\n> x\n> $$\n', 'display math in a paragraph': 'A\n$$\nx\n$$\nb\n', 'display math in a table': '| A $$x$$ b | c |\n| --- | --- |\n| c | d |\n',
};

// Every third text in each place, each in five of them
Object.entries(PLACES).forEach(([place, markdown], n) => test('lines of an equation\'s text in ' + place + ' stay in it', async () => {
  const docx = await exported(markdown);
  for (const block of BLOCKS.filter((_, k) => k % 3 === n % 3)) {
    const back = await readsAfter(await edited(docx, 'word/document.xml', xml => xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>/g, () => '<m:t xml:space="preserve">' + xmlText(block).replace(/\r/g, '&#13;') + '</m:t>')));
    expect({ block, ...back }).toEqual({ block, markdown: back.markdown, files: [] });
  }
}, 60_000));

test('a line of an equation that starts as a note\'s definition does is no note\'s', async () => {
  // Export took the note out, and the rest of the equation and paragraph with it
  for (const markdown of ['T[^1] A $x$ b.\n\n[^1]: note\n', 'T[^1].\n\n$$\nx\n$$\n\n[^1]: note\n', '- T[^1] {++$x$++} b.\n\n[^1]: note\n', 'T[^1].\n\n{++$$\nx\n$$++}\n\n[^1]: note\n', 'T[^1].\n\n{==$$\nx\n$$==}{>>c<<}\n\n[^1]: note\n']) {
    const docx = await edited(await exported(markdown), 'word/document.xml', xml => xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>/, () => '<m:t xml:space="preserve">x\n[^1]: y\nz</m:t>'));
    const { markdown: back } = await convertDocx(docx);
    expect(back).toMatch(/\$x\n? *\[ ?\^1\] ?: y\s+z\$|^x\n? *\[ ?\^1\] ?: y\s+z$/m);
    expect((await convertDocx(await exported(back))).markdown).toBe(back);
  }
});

test('an equation\'s blank lines are taken out in time linear in them', async () => {
  const long = await edited(await exported('A $x$ b\n'), 'word/document.xml', xml => xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>/, () => '<m:t xml:space="preserve">x' + '\n'.repeat(100_000) + 'y\n'.repeat(100_000) + '</m:t>'));
  const start = performance.now();
  await convertDocx(long);
  expect(performance.now() - start).toBeLessThan(5_000);
}, 60_000);

test('an equation\'s delimiter with a blank line in it stays in the equation', async () => {
  const back = await readsAfter(await edited(await exported('A $\\left(x\\right)$ b.\n'), 'word/document.xml',
    xml => xml.replace(/<m:begChr m:val="[^"]*"\/>/, () => '<m:begChr m:val="&#10;&#10;![S](s.png)&#10;&#10;"/>')));
  expect(back.files).toEqual([]);
});

test('an equation whose lines go on in its paragraph comes back the same', async () => {
  for (const markdown of [
    '$$\nx % note\n= y\n    - z\n$$\n', 'A $x % note\n= y\n    - z$ b.\n', '$$\nx = a\n\t- b\n$$\n', '$$\nx\n< y\n| z\n--- w\n$$\n',
    'A {++$x\n\n- y$++} b.\n', 'A {==$x\n\ny$==}{>>c<<} b.\n', '$$\nx {++a\n\nb++}\n$$\n', '- A\n\n  $$\n  x\n      - b\n  $$\n', '> $$\n> x\n>     - b\n> $$\n',
    // The indent of a line in a span is the text's, and a span holds a link's or a highlight's too
    '- A $x {++y\n  z++}$ b\n', '10. A $x {--y\n    z--}$ b\n', '- A {++[c $\\text{a\n  b}$ d](https://e.com)++} b\n', '- A {++==c $\\text{a\n  b}$ d==++} b\n',
    '- A {==[c $\\text{a\n  b}$ d](https://e.com)==}{>>n<<} b\n', '- A {==*c $\\text{a\n  b}$ d*==}{>>n<<} b\n', '# A {==[c $\\text{a\nb}$ d](https://e.com)==}{>>n<<} b\n',
    // A tab that keeps a line in the paragraph
    '> A $x\n> \t\t- y$ b\n', '- a\n\n  > A $x\n  > \t- y$ b\n', '+--------------+\n| A $x         |\n|   <!-- c --> |\n| y$ b         |\n+--------------+\n',
    'A $a|b\n-|-$ b.\n', '$$\nx\n    <!-- c -->\ny\n$$\n', '$$\nx % costs $5, or $6 y\n= z\n$$\n', '+---------+-----+\n| A $x    | b   |\n| - y$ b  | c   |\n+---------+-----+\n',
    // A list item's or a heading's, in a span, whose lines export reads as one
    ...['- ', '# '].flatMap(start => ['{++$x % note\n- y$++}', '{--$x\n\ny$--}', '{==$\\text{a\n b}$==}{>>c<<}', '{~~$x\n- y$~>$z$~~}', '{++$x\n<!-- c -->$++}'].map(span => start + 'A ' + span + ' b\n')),
  ]) expect((await convertDocx(await exported(markdown))).markdown).toBe(markdown);
}, 60_000);

test('a comment that ends at an equation in a list or a quote ends there', async () => {
  for (const [first, prefix] of [['- ', '  '], ['> ', '> ']]) for (const gap of ['', prefix.trimEnd() + '\n']) for (const after of ['', '\nAfter.\n']) {
    const markdown = first + 'A {#1}b\n' + gap + ['$' + '$', 'x', '$' + '${/1}', '{#1>>note<<}'].map(line => prefix + line + '\n').join('') + after;
    expect((await convertDocx(await exported(markdown))).markdown).toBe(markdown);
  }
});

test('an equation in a heading goes on its line', async () => {
  const { markdown } = await convertDocx(await exported('A $x % note\n= 50\\% y$ b\n===\n\nc\n'));
  expect(markdown).toBe('# A $x = 50\\% y$ b\n\nc\n');
  // In time linear in its spaces and comments
  const docx = await exported('# A $x$ b\n');
  for (const text of ['x' + ' '.repeat(150_000) + 'y\nz', 'x\n' + '% a '.repeat(150_000)]) {
    const long = await edited(docx, 'word/document.xml', xml => xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>/, () => '<m:t xml:space="preserve">' + text + '</m:t>'));
    const start = performance.now();
    await convertDocx(long);
    expect(performance.now() - start).toBeLessThan(3_000);
  }
});

test('a citation\'s text stays in its paragraph, and is escaped', async () => {
  const docx = await exported('X [see @a, p. 3 now].\n'), heading = await exported('# X [see @a, p. 3 now].\n');
  for (const [property, text] of [
    ['prefix', 'see <\\u0004img src="s.png">'], ['prefix', 'see <\\u0006img src="s.png">'], ['prefix', 'see <\\u0014img src="s.png">'],
    ['prefix', 'see\\n\\n<!-- embed: s.csv -->\\n\\n'], ['suffix', 'now\\n\\n<img src="s.png">\\n\\n<!-- embed: s.csv -->\\n\\n'], ['suffix', 'now\\r\\r- <img src="s.png">'],
    ['suffix', 'now\\n- a'], ['suffix', 'now\\n<!-- embed: s.csv -->'], ['prefix', 'see\\n{{< include s.md >}}\\nx'],
    ['suffix', 'q\\ny <img src="s.png"> z\\nw'], ['locator', 'q\\ny <img src="s.png"> z\\nw'],
  ]) {
    const start = '&quot;' + property + '&quot;:&quot;';
    const back = await readsAfter(await edited(docx, 'word/document.xml', xml => xml.replace(start, () => start + xmlText(text.replace(/"/g, '\\"')))));
    expect({ text, ...back }).toEqual({ text, markdown: back.markdown, files: [] });
    expect(back.markdown).toMatch(property === 'suffix' && text.startsWith('q') || property === 'locator' ? /^X \[see [^]*@a[^]*\]\.\n/ : /^X \[see .*@a.*\]\.\n/m);
    const inHeading = await convertDocx(await edited(heading, 'word/document.xml', xml => xml.replace(start, () => start + xmlText(text.replace(/"/g, '\\"')))));
    expect(inHeading.markdown).toMatch(/^# X \[see .*@a.*\]\.\n/m);
  }
});

test('a citation\'s text ends no comment\'s anchor', async () => {
  for (const markdown of ['X {==b [see @a, p. 3 now]==}{>>n<<}.\n', '# X {#1}b [see @a, p. 3 now]{/1} c {#2}d{/2}.\n\n{#1>>n<<}\n\n{#2>>m<<}\n']) {
    const docx = await exported(markdown);
    for (const property of ['prefix', 'suffix', 'locator']) {
      const start = '&quot;' + property + '&quot;:&quot;';
      const back = await readsAfter(await edited(docx, 'word/document.xml', xml => xml.replace(start, () => start + xmlText('q ==} <img src=\\"s.png\\">'))));
      expect({ property, ...back }).toEqual({ property, markdown: back.markdown, files: [] });
      expect((await convertDocx(await exported(back.markdown))).markdown).toBe(back.markdown);
    }
  }
});

test('a citation over lines in a tracked change or a comment\'s anchor comes back the same', async () => {
  for (const markdown of [
    '- a\n  - {++[see @a, p. 3\n    now]++}\n', 'A {++[see @a, p. 3\n- now]++} b.\n', 'A {==[see @a, p. 3\n> now]==}{>>n<<} b.\n', '# A {++[see @a, p. 3\n# now]++} b\n',
    'A {++*b* ==[see @a, p. 3\n\nnow]==++} b.\n',
  ]) {
    const { markdown: back } = await convertDocx(await exported(markdown));
    expect(back.replace(/^---\n[^]*?\n---\n\n/, '')).toBe(markdown);
  }
});

test('a citation\'s text with the closers of the change around it stays in it', async () => {
  for (const [change, suffix, deleted] of [['A {++[see @a, p. 3 now]++} b\n', 'x++}~~} <img src="s.png"> '], ['A {++[see @a, p. 3 now]++} b\n', 'x--}~> <img src="s.png"> ', true],
    ['A {++[see @a, p. 3 now] $y$++} b\n', 'x++}~~}'], ['A {=={++[see @a, p. 3 now]++}==}{>>n<<} b\n', 'x==}++}~~} ![S](s.png) ']] as [string, string, boolean?][]) {
    const docx = await edited(await exported(change), 'word/document.xml', xml => (deleted ? xml.replace(/<(\/?)w:ins\b/g, '<$1w:del') : xml).replace('&quot;suffix&quot;:&quot;', prefix => prefix + xmlText(JSON.stringify(suffix).slice(1, -1)))
      .replace(/<m:t(?: [^>]*)?>y<\/m:t>/, () => '<m:t xml:space="preserve">y&#10;&#10;![S](s.png)&#10;&#10;z</m:t>'));
    const back = await readsAfter(docx);
    expect({ suffix, ...back }).toEqual({ suffix, markdown: back.markdown, files: [] });
    // And, but for a deleted one, reads as the citation it was
    if (!deleted) expect((await (await JSZip.loadAsync(await exported(back.markdown))).file('word/document.xml')!.async('string')).replace(/ /g, '')).toContain(xmlText(JSON.stringify(suffix.trim().split(' ')[0]).slice(1, -1)));
  }
});

test('a grid table\'s lines in a change\'s citation or equation stay in it', async () => {
  const table = 'q\n+----+\n| zz |\n+----+\n<img src="s.png"> r';
  for (const [paper, find] of [['A {++==c [see @a, p. 3 now] d==++} b\n', '&quot;suffix&quot;:&quot;'], ['A {==[see @a, p. 3 now]==}{>>n<<} b\n', '&quot;suffix&quot;:&quot;'], ['A {++$x$++} b\n', '']]) {
    const back = await readsAfter(await edited(await exported(paper), 'word/document.xml', xml => find ? xml.replace(find, found => found + xmlText(JSON.stringify(table).slice(1, -1)))
      : xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>/, () => '<m:t xml:space="preserve">' + xmlText(table) + '</m:t>')));
    expect({ paper, ...back }).toEqual({ paper, markdown: back.markdown, files: [] });
    expect(await (await JSZip.loadAsync(await exported(back.markdown))).file('word/document.xml')!.async('string')).toMatch(find ? /zz/ : /<m:oMath>/);
  }
});

test('an equation\'s own line that starts as a grid table\'s border does stays as it is', async () => {
  for (const paper of ['$' + '$\ny = a\n+- b\n$' + '$\n', 'A $a\n+= b$ c.\n', '$' + '$\na\n+---+\n$' + '$\n', 'A $a\n+---+$ c.\n', '- A $a\n==\nb$ c\n']) expect((await convertDocx(await exported(paper))).markdown).toBe(paper);
});

test('an equation or a citation in a change stays in it after one whose last lines are HTML, code or a table', async () => {
  const cite = '[see @a, p. 3 now]', image = 'q\n\n![S](s.png)\n\nr';
  for (const [first, second] of [['$x$', '$y$'], ['$x$', cite], [cite, '$y$']]) for (const [k, block] of ['<div>\nz', '<!-- c -->', '```\nz', '\n    z', 'a|b\n-|-\nz|', 'z`', '> z'].entries()) {
    // In turn in an insertion and a comment's anchor
    for (const paper of [k % 2 ? 'A {++' + first + '++} b {--' + second + '--} c\n' : '- A {==' + first + '==}{>>n<<} b {++' + second + '++} c\n']) {
      const text = 'q\n' + block, json = (line: string) => xmlText(JSON.stringify(line).slice(1, -1));
      const docx = await edited(await exported(paper), 'word/document.xml', xml => xml.replace(/(<m:t(?: [^>]*)?>)([xy])<\/m:t>/g, (_run, open: string, name: string) => open + xmlText(name === 'x' ? text : image) + '</m:t>')
        .replace('&quot;suffix&quot;:&quot;', start => start + json(first === cite ? text : image)));
      const back = await readsAfter(docx);
      expect({ paper, block, ...back }).toEqual({ paper, block, markdown: back.markdown, files: [] });
      const count = async (docx: Uint8Array) => (await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).match(/<m:oMath>|ZOTERO_ITEM/g)?.length;
      expect({ paper, block, count: await count(await exported(back.markdown)) }).toEqual({ paper, block, count: await count(docx) });
    }
  }
}, 60_000);

test('an equation in a change stays in it between two texts that hide its start from export', async () => {
  // Code from a backtick in one equation, or in a comment, to one in another
  // goes over the change's opener, so export would read none there
  const image = 'q\n\n![S](s.png)\n\nr';
  for (const [paper, texts] of [['A {++$x$++} b {==$x$==}{>>n<<} c $x$ d\n', ['`a', image, 'b`']], ['A {==m==}{>>NN<<} b {++$x$++} c {==o==}{>>NN<<} d\n', [image]]] as [string, string[]][]) {
    let k = 0;
    const docx = await edited(await exported(paper), 'word/document.xml', xml => xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>/g, () => '<m:t xml:space="preserve">' + xmlText(texts[k++ % texts.length]) + '</m:t>'));
    const back = await readsAfter(paper.includes('NN') ? await edited(docx, 'word/comments.xml', xml => xml.replace(/NN/g, 'n ` &lt;b title=&quot; m')) : docx);
    expect({ paper, ...back }).toEqual({ paper, markdown: back.markdown, files: [] });
    expect((await (await JSZip.loadAsync(await exported(back.markdown))).file('word/document.xml')!.async('string')).match(/<m:oMath>/g)).toHaveLength(texts.length);
  }
});

test('text that leaves a mark open pairs it with none in a citation or an equation after it', async () => {
  for (const [open, close] of [['==a', 'b=='], ['$a', 'b$'], ['<b title="', '">']]) for (const [paper, latex] of [['A QQ [see @a, p. 3 now] c\n', false], ['# A QQ {++[see @a, p. 3 now]++} c\n', false], ['A QQ $x$ c\n', true]] as [string, boolean][]) {
    const text = close + (latex ? ' ![S](s.png)' : ' <img src="s.png">');
    const back = await readsAfter(await edited(await exported(paper), 'word/document.xml', xml => xml.replace('QQ', () => xmlText(open)).replace(/<m:t(?: [^>]*)?>x<\/m:t>/, () => '<m:t xml:space="preserve">' + xmlText(text) + '</m:t>')
      .replace('&quot;suffix&quot;:&quot;', start => start + xmlText(JSON.stringify(text).slice(1, -1)))));
    expect({ paper, open, ...back }).toEqual({ paper, open, markdown: back.markdown, files: [] });
    expect(await (await JSZip.loadAsync(await exported(back.markdown))).file('word/document.xml')!.async('string')).toMatch(latex ? /<m:oMath>/ : /ZOTERO_ITEM/);
  }
  // An attribute's value with no quotes, and an address in <>
  for (const [open, text] of [['<a x=y', 'z>![S](s.png)'], ['<a x = y', '><img src="s.png">'], ['<http:', '><img src="s.png">'], ['http://', '><img src="s.png">'], ['<b y="<b y="\' s', '"/><img src="s.png">'], ['<mailto:a', '><img src="s.png">'], ['<a', 'b@c.d><img src="s.png">']]) {
    for (const paper of ['A QQ $x$ c\n', 'A QQ $' + '$x$' + '$ c\n']) {
      const back = await readsAfter(await edited(await exported(paper), 'word/document.xml', xml => xml.replace('QQ ', () => xmlText(open)).replace(/<m:t(?: [^>]*)?>x<\/m:t>/, () => '<m:t xml:space="preserve">' + xmlText(text) + '</m:t>')));
      expect({ open, paper, ...back }).toEqual({ open, paper, markdown: back.markdown, files: [] });
      // A URL's start right before a dollar sign takes it for its host
      if (open !== 'http://') expect(await (await JSZip.loadAsync(await exported(back.markdown))).file('word/document.xml')!.async('string')).toMatch(/<m:oMath>/);
    }
  }
  // But not a < that starts no tag up to one in an equation
  for (const paper of ['If x <n and $y > 2$, or p <b [see @a, p. >3].\n', 'A <a title="[see a>b @a] z\n', 'cost $ [@a, p. $3] z\n']) expect((await convertDocx(await exported(paper))).markdown).toContain(paper);
}, 60_000);

test('an equation in a change with a closer of each span that could hold it stays in it', async () => {
  for (const [paper, latex] of [['A {++$x$++} b\n', 'q % ++}~~} ![S](s.png)'], ['A {--$x$--} b\n', 'q % --}~> ![S](s.png)'], ['A {~~q~>$x$~~} b\n', 'q % ~~}++} ![S](s.png)'], ['{++$$\nx\n$$++}\n\nb\n', 'q % ++}~~} ![S](s.png)'], ['A {=={++$x$++}==}{>>n<<} b\n', '% ++}~~}']]) {
    const back = await readsAfter(await edited(await exported(paper), 'word/document.xml', xml => xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>/, () => '<m:t xml:space="preserve">' + xmlText(latex) + '</m:t>')));
    expect({ paper, ...back }).toEqual({ paper, markdown: back.markdown, files: [] });
    expect(await (await JSZip.loadAsync(await exported(back.markdown))).file('word/document.xml')!.async('string')).toMatch(/<m:oMath>/);
  }
});

/** The .docx with `texts` in turn in its equations of x and its citations' suffixes */
async function withTexts(paper: string, texts: string[]): Promise<Uint8Array> {
  let k = 0;
  return edited(await exported(paper), 'word/document.xml', xml => xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>|&quot;suffix&quot;:&quot;/g, start => {
    const text = texts[k++ % texts.length];
    return start.startsWith('<') ? '<m:t xml:space="preserve">' + xmlText(text) + '</m:t>' : start + xmlText(JSON.stringify(text).slice(1, -1));
  }));
}

test('a citation\'s or an equation\'s text that opens a change opens none', async () => {
  const grid = '\n\n+------+-----+\n| cell | two |\n+======+=====+\n| - c  | dd  |\n+------+-----+\n\n';
  for (const [paper, text] of [
    ['A [see @a, p. 3 now] b.\n', ' <img src="s.png"> {--\nz--} y'], ['A [see @a, p. 3 now] b {~~c~>d~~}.\n', ' <img src="s.png"> {~~\nz'], ['# A [see @a, p. 3 now] b {--c--}.\n', ' <img src="s.png"> {--\n'],
    ['A [see @a, p. 3 now] b.' + grid + 'c {--d--} e.\n', ' {-- z'], ['A [see @a, p. 3 now] b.' + grid + 'c {++d++} e.\n', ' \\{++ {++ z'], ['> A $x$ b.' + grid + 'c {--d--} e.\n', 'a {--\\end{align} z'],
  ]) {
    const back = await readsAfter(await withTexts(paper, [text]));
    expect({ paper, text, ...back }).toEqual({ paper, text, markdown: back.markdown, files: [] });
    const xml = await (await JSZip.loadAsync(await exported(back.markdown))).file('word/document.xml')!.async('string');
    expect({ paper, count: xml.match(/<m:oMath>|ZOTERO_ITEM/g)?.length, tables: xml.match(/<w:tbl>/g)?.length }).toEqual({ paper, count: 1, tables: paper.includes(grid) ? 1 : undefined });
  }
  // But stays as it is in a paper where none ends it
  for (const paper of ['A [see @a, p. 3 {-- z now] b {++d++}.\n', '> A [see @a, p. 3 q\n> \\begin{align} now] b.\n', '| c | d |\n| --- | --- |\n| A [see @a, p. 3 {++z{-- now] b {++d++} | e |\n']) {
    expect((await convertDocx(await exported(paper))).markdown.replace(/^---\n[^]*?\n---\n\n/, '')).toStartWith(paper);
  }
});

test('a line of an equation or a citation in a change that starts as a quote does ends none after it', async () => {
  for (const [paper, texts] of [
    ['A {++$x$++} b $x$ c.\n', ['a\n> b', '![S](s.png)\nz']], ['- A {==$x$==}{>>n<<} b [see @a, p. 3 now] c.\n', ['a\n- > b', ' <img src="s.png">\nz']], ['A {~~$x$~>q~~} b $x$ c.\n', ['a\n\n> b', '![S](s.png)\nz']],
    ['A {++$x$++} b\\\n$x$ d.\n', ['a\n> b', 'y']],
  ] as [string, string[]][]) {
    const docx = await withTexts(paper, texts), back = await readsAfter(docx);
    expect({ paper, ...back }).toEqual({ paper, markdown: back.markdown, files: [] });
    const count = async (docx: Uint8Array) => (await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).match(/<m:oMath>|ZOTERO_ITEM|<w:p[ >]|<w:br\/>/g);
    expect({ paper, count: await count(await exported(back.markdown)) }).toEqual({ paper, count: await count(docx) });
  }
});

// Texts that export would read as Markdown of the document's own, each in the
// equations of x or the citations' suffixes of a paper, in turn
test.each([
  ['an include after a line separator, in a change', 'A {++[see @a, p. 3 now]++} b.\n', ['q\n<!--\u2029include: s.md -->\ny'], 1],
  ['a list after comments', '$' + '$\nx\n$' + '$\n', ['\\alpha\n<!-- c -->\n<!-- c -->\n<!-- c -->\n- {++ABC++} ![S](s.png)'], 1],
  ['a carriage return after a comment, in a heading', '# A $x$ b.\n', ['x% foo\r$ ![S](s.png)'], 1],
  ['an address the text opens, after a no-break space', 'A <http:$x$ b.\n', ['x\u00A0>![S](s.png)'], 1],
  ['code the text after it ends', '# A $x$ `q` b.\n', ['x% `\n![S](s.png) `'], 1],
  ['code in a group left open', 'A $x$ b `c` d.\n', ['\\text{![S](s.png)`'], 1],
  ['a highlight from one equation to the next, in a table', '+-------------+\n| A $x$ b $x$ |\n+-------------+\n', ['\\q{==`![S](s.png)', '\\q{==`s'], 2],
  ['a quote\'s line in a change in an equation', '$' + '$\na {++x++} b\n$' + '$\n', ['q\n\n![S](s.png)\n\n> z'], 1],
  ['code from a change in one equation to the next', 'A $a {++x++} b$ c $a {--x--} b$ d.\n', ['q\n\n![S](s.png)`z', 'q\n\n![S](s.png)`z'], 2],
] as [string, string, string[], number][])('text that export would read as %s stays in its field', async (_what, paper, texts, count) => {
  const back = await readsAfter(await withTexts(paper, texts));
  expect({ paper, ...back }).toEqual({ paper, markdown: back.markdown, files: [] });
  const next = await exported(back.markdown), xml = await (await JSZip.loadAsync(next)).file('word/document.xml')!.async('string');
  expect(xml.match(/<m:oMath>|ZOTERO_ITEM/g)).toHaveLength(count);
  // But for the empty groups that keep marks apart, which Word has none of
  const plain = (markdown: string) => markdown.replace(/[\s{}]/g, '');
  expect(plain((await convertDocx(next)).markdown)).toBe(plain(back.markdown));
});

test('a fence or a comment in a change\'s equation hides nothing after it', async () => {
  for (const text of ['q\n~~~\n\nz', 'q\n<!--\n\nz']) {
    const { markdown } = await convertDocx(await withTexts('A {++$x$++} b.\n\n<!-- embed: s.csv -->\n\nLast $x$.\n', [text, 'y']));
    read.length = 0;
    const xml = await (await JSZip.loadAsync(await exported(markdown))).file('word/document.xml')!.async('string');
    expect({ text, read: [...new Set(read)], tables: xml.match(/<w:tbl>/g)?.length, equations: xml.match(/<m:oMath>/g)?.length }).toEqual({ text, read: ['/doc/s.csv'], tables: 1, equations: 2 });
  }
});

test('a citation over lines, as no one edited it, comes back the same', async () => {
  for (const markdown of ['A [@a, p. 3, p\n< 0.05] b.\n', 'A [@a, p. 3, p\n| foo] b.\n', 'A [see @a, p. 3 {-- z now] b.\n', 'A <a href=" p < [see @a, p. 3] b.\n']) {
    expect((await convertDocx(await exported(markdown))).markdown.replace(/^---\n[^]*?\n---\n\n/, '')).toStartWith(markdown);
  }
});

test('an equation\'s text of tags that nothing ends is read in time linear in it', async () => {
  const docx = await withTexts('A $x$ b.\n', ['x\ny ' + '<!x'.repeat(128_000) + ' q']);
  const start = performance.now();
  await convertDocx(docx);
  expect(performance.now() - start).toBeLessThan(3_000);
}, 60_000);

test('an equation over lines in a heading stays in it, with a change\'s credit', async () => {
  for (const paper of ['A $x\n= y$ b.\n===\n', 'A $a {++b++}{@R%26D} + c = d\n= e$ b.\n===\n']) {
    const { markdown } = await convertDocx(await exported(paper), undefined, { trackedChangeAttribution: true });
    expect(markdown).toBe('# ' + paper.replace('\n===', '').replace('\n=', ' ='));
  }
});

test('an equation\'s line that ends in a backslash or holds another line\'s end keeps its text', async () => {
  // And one that starts as an amount of money does
  for (const [text, latex] of [['5%\n- 3', '5\\% - 3'], ['5% of women\n\n- item', '5\\% of women - item'], ['5\n\n- 3', '5{} - 3'], ['d\\\n\ne', 'd\\ e'], ['d\\\u2028TEXT\n\ne', 'd\\ TEXT e'], ['d % c\n\ne', 'd \\% c e']]) {
    expect((await convertDocx(await withTexts('A $x$ b.\n', [text]))).markdown).toBe('A $' + latex + '$ b.\n');
  }
  // In time linear in them
  const docx = await withTexts('A $x$ b.\n', ['z% $ ![S](s.png) ' + '\\'.repeat(200_000) + ' q']), start = performance.now();
  await convertDocx(docx);
  expect(performance.now() - start).toBeLessThan(3_000);
});

test('a citation\'s key stays as it is where the text around it goes plain', async () => {
  const { docx } = await convertMdToDocx('Run it [see @Doe:2020, p. 3 now].\n\nRemove the {--optional--} flag.\n', { bibtex: BIB.replace('{a,', '{Doe:2020,') });
  const { markdown, bibtex } = await convertDocx(await edited(docx, 'word/document.xml', xml => xml.replace('&quot;suffix&quot;:&quot;', start => start + ' {--verbose}')));
  expect(markdown).toBe('Run it [see @Doe:2020, p. 3 { --verbose} now].\n\nRemove the {--optional--} flag.\n');
  expect(await (await JSZip.loadAsync((await convertMdToDocx(markdown, { bibtex })).docx)).file('word/document.xml')!.async('string')).toContain('ZOTERO_ITEM');
});

test('an equation\'s text is read back with each carriage return a line end, as export reads it', async () => {
  const back = await readsAfter(await edited(await exported('$' + '$\nx\n$' + '$\n'), 'word/document.xml', xml => xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>/, () => '<m:t>' + xmlText('\\alpha\r[^1]: {++a\r\r![S](s.png)\r\rb++}').replace(/\r/g, '&#13;') + '</m:t>')));
  expect(back.files).toEqual([]);
  expect(back.markdown).toContain('\\alpha [^1]: {++a ![S](s.png) b++}');
});

test('a citation\'s key with a dollar sign stays as it is where an equation reads as none', async () => {
  const bibtex = BIB.replace('{a,', '{Price$2020,'), { docx } = await convertMdToDocx('See [@Price$2020].\n\nA $x$ b.\n', { bibtex });
  for (const text of ['3%\n\n![S](s.png)\n\n+ 2', 'q % ++}~~} ![S](s.png)']) {
    const { markdown } = await convertDocx(await edited(docx, 'word/document.xml', xml => xml.replace(/<m:t(?: [^>]*)?>x<\/m:t>/, () => '<m:t xml:space="preserve">' + xmlText(text) + '</m:t>')));
    expect(markdown).toStartWith('See [@Price$2020].\n');
  }
});

test('an equation alone in a heading hides no other field that reads otherwise', async () => {
  const heading = '# $' + '$r = 5\\%$' + '$\n\n';
  expect((await convertDocx(await exported(heading + 'A $q\n= y$ b.\n===\n'))).markdown).toBe(heading + '# A $q = y$ b.\n');
  expect((await convertDocx(await withTexts('# $' + '$x$' + '$\n', ['q\n\n- y']))).markdown).toBe('# $' + '$q - y$' + '$\n');
});

test('a field where export reads none, as in a cell of an HTML table, leaves no other as it is', async () => {
  const merged = '<table>\n<tr><td colspan="2">Group $x$</td></tr>\n<tr><td>u</td><td>v</td></tr>\n</table>\n\n';
  // The cell's $x$ is text, so the equation in it is from another table's cell
  const inCell = async (paper: string, latex: string, text: string) => edited(await withTexts(merged + paper, [text]), 'word/document.xml', xml => xml.replace('Group $x$', () => 'Group </w:t></w:r><m:oMath><m:r><m:t>' + xmlText(latex) + '</m:t></m:r></m:oMath><w:r><w:t>'));
  for (const latex of ['p<q', '95%', 'a % b']) for (const [text, plain] of [['5\n- 3', '$5{} - 3$'], ['a\n\n- one\n- two', '$a - one - two$'], ['a\n\n![S](s.png)\n\nb', '$a ![S](s.png) b$'], ['a\n<!-- embed: s.csv -->\nb', '$a <!-- embed: s.csv --> b$']]) {
    const back = await readsAfter(await inCell('I $a {++b++} + c$ j.\n\nThe rate is $x$ here.\n', latex, text));
    expect({ latex, files: back.files }).toEqual({ latex, files: [] });
    expect(back.markdown).toContain('<p>Group $' + xmlText(latex.replace('%', '\\%')) + '$</p>');
    expect(back.markdown).toEndWith('\n\nI $a {++b++} + c$ j.\n\nThe rate is ' + plain + ' here.\n');
  }
  // Nor does one no form of which reads as itself, as a citation with a prefix
  // right before a link
  const { markdown } = await convertDocx(await withTexts('A [see @a, p. 3 now][l](https://e.com) b.\n\nThe rate is $x$ here.\n', ['a\n- b']));
  expect(markdown).toEndWith('\n\nThe rate is $a - b$ here.\n');
});

test('an equation with the text of one that doesn\'t read as itself, or with changes of its own, stays as it is', async () => {
  const fence = '$' + '$', ann = '{@Ann Lee (2024-01-02 03:04)}', tracked = 'I $a {++b++}' + ann + ' + c$ j.\n';
  const back = async (docx: Uint8Array) => (await convertDocx(docx, undefined, { trackedChangeAttribution: true })).markdown;
  // As no one edited it, with the same equation in a heading and alone
  const same = '\n\n' + fence + '\nx\n= y\n' + fence + '\n\n' + tracked;
  expect(await back(await exported('Model $x\n= y$ here\n===' + same))).toBe('# Model $x = y$ here' + same);
  expect(await back(await withTexts('A $x$ b.\n\n' + fence + '\nx\n' + fence + '\n\n' + tracked, ['a\n- b']))).toBe('A $a - b$ b.\n\n' + fence + '\na\n    - b\n' + fence + '\n\n' + tracked);
  // Nor does one with changes lose its comment
  const noted = '\n\n' + fence + '\na % keep this\n= {++b++}' + ann + ' + c\n' + fence + '\n';
  expect(await back(await withTexts('A $x$ b.' + noted, ['a\n- b']))).toBe('A $a - b$ b.' + noted);
  // Or beside one that takes a file in, in an inserted paragraph
  const file = await back(await withTexts('{++A $x$ b.++}\n\n' + tracked, ['a % b\n\n<!-- embed: s.csv -->\n\nc']));
  expect(file).toEndWith('\n\n' + tracked);
  expect(file).toMatch(/^\{\+\+A \$[^$\n]*\$ b\.\+\+\}/);
});

test('a field after a rule the paper starts with, with another rule after it, takes no file in', async () => {
  for (const [field, text] of [['$x$', 'a\n<!-- embed: s.csv -->\nb'], ['[see @a, p. 3 now]', ' a\n<!-- embed: s.csv -->\nb']]) {
    const back = await readsAfter(await withTexts('***\n<!-- note -->\n\nA {++' + field + '++} b.\n\n***\n\nEnd.\n', [text]));
    expect(back).toEqual({ markdown: back.markdown, files: [] });
    expect(back.markdown).toContain('a <!-- embed: s.csv --> b');
  }
});

test('a citation whose key export reads none after a prefix stays in its paragraph', async () => {
  const bibtex = BIB.replace('{a,', '{-Smith2020,'), docx = (await convertMdToDocx('See [@-Smith2020, p. 3 now] also.\n', { bibtex })).docx;
  const { markdown } = await convertDocx(await edited(docx, 'word/document.xml', xml => xml.replace(/&quot;(?:prefix|suffix)&quot;:&quot;[^&]*/g, '').replace('&quot;locator&quot;:&quot;3&quot;', '&quot;locator&quot;:&quot;3&quot;,&quot;prefix&quot;:&quot;see&quot;,&quot;suffix&quot;:&quot; by group\\n- women\\n- men&quot;').replace(/,&quot;(?=[,}])/g, '')));
  expect(markdown).toStartWith('See [see @-Smith2020, p. 3 by group - women - men] also.\n');
});

test('a citation with many escaped characters in its prefix is read in time linear in them', async () => {
  const time = async (n: number) => {
    const docx = await exported('A {++[For ' + Array.from({ length: n }, (_, k) => 'x\\_' + k).join(', ') + ' see @a, p. 3, 95% CI]++} b.\n'), start = performance.now();
    await convertDocx(docx);
    return performance.now() - start;
  };
  await time(100);
  expect(await time(32_000)).toBeLessThan(2_000);
}, 60_000);

test('an equation\'s text of one image many times by a long path is read back in time and space linear in it', async () => {
  const docx = await withTexts('A $x$ b.\n', ['q\n\n' + '![p][id] '.repeat(24_000) + '\n\n[id]: ' + 'a'.repeat(24_000) + '.png\n\nz']), start = performance.now();
  await convertDocx(docx);
  expect(performance.now() - start).toBeLessThan(5_000);
}, 60_000);

test('a comment sign in an equation\'s tracked change takes in none of what comes after the change', async () => {
  const docx = await exported('Rate $a {++x++}{@Ann} + b\n= c$ here\n===\n');
  const percent = await edited(docx, 'word/document.xml', xml => xml.replace('<m:t>x</m:t>', '<m:t>5%</m:t>'));
  expect((await convertDocx(percent, undefined, { trackedChangeAttribution: true })).markdown).toBe('# Rate $a {++5\\%++}{@Ann} + b = c$ here\n');
});

test('a citation that export reads as text has no value from its text', async () => {
  const { docx } = await convertMdToDocx('See [@-Smith2020, p. 3 now] also.\n', { bibtex: BIB.replace('{a,', '{-Smith2020,') });
  const { markdown } = await convertDocx(await edited(docx, 'word/document.xml', xml => xml
    .replace(/&quot;suffix&quot;:&quot; now&quot;/, () => '&quot;suffix&quot;:&quot; by {{&lt; var x &gt;}}&quot;,&quot;prefix&quot;:&quot;see&quot;')));
  expect(markdown).toStartWith('See [see @-Smith2020, p. 3 by { { < var x');
  expect(await (await JSZip.loadAsync(await exported(markdown))).file('word/document.xml')!.async('string')).not.toContain('MANUSCRIPT_VALUE');
});

test('an equation\'s tracked change is found as export finds it, past LaTeX quotes and an indented line', async () => {
  // Read as Markdown, the quotes were a code span over the change, and the line code
  const quotes = await exported('Rate $\\text{``low\'\'} {++x++}{@Ann} + \\text{``high\'\'}$ here.\n\nThen $y$ now.\n');
  const embed = await edited(quotes, 'word/document.xml', xml => xml.replace('<m:t>y</m:t>', () => '<m:t xml:space="preserve">a\n&lt;!-- embed: s.csv --&gt;\nb</m:t>'));
  expect((await convertDocx(embed, undefined, { trackedChangeAttribution: true })).markdown).toBe('Rate $\\text{``low\'\'} {++x++}{@Ann} + \\text{``high\'\'}$ here.\n\nThen $a <!-- embed: s.csv --> b$ now.\n');
  const line = await edited(await exported('Rate $q + {++x++}{@Ann} + b\n= c$ here.\n'), 'word/document.xml', xml => xml.replace('<m:t>x</m:t>', '<m:t>5%</m:t>').replace('<m:t>q</m:t>', () => '<m:t xml:space="preserve">q\n\n    </m:t>'));
  expect((await convertDocx(line, undefined, { trackedChangeAttribution: true })).markdown).toBe('Rate $q + {++5\\%++}{@Ann} + b = c$ here.\n');
});

test('a tag in the text that display math in it splits is text, whose image isn\'t read', async () => {
  const MATH = '$' + '$', paper = 'Example: \\<img src="s.png" alt="' + MATH + 'x' + MATH + '">.\n\nChange $a + {++b++}{@Ann} + c$ here.\n', docx = await exported(paper);
  const markdown = async (docx: Uint8Array) => (await convertDocx(docx, undefined, { trackedChangeAttribution: true })).markdown;
  expect(await markdown(docx)).toBe(paper.replace(MATH + 'x' + MATH, () => '\n' + MATH + '\nx\n' + MATH));
  expect(await markdown(await edited(docx, 'word/document.xml', xml => xml.replace('<m:t>x</m:t>', () => '<m:t xml:space="preserve">x\n\n+ y</m:t>')))).toBe(paper.replace(MATH + 'x' + MATH, () => '\n' + MATH + '\nx + y\n' + MATH));
});

test('a < before display math, or before a > in it, stays as it was written', async () => {
  const MATH = '$' + '$';
  for (const paper of ['When p<q we have\n' + MATH + '\nx > y\n' + MATH + '\nas needed.\n', 'For t<T let\n' + MATH + '\nf: A\n' + MATH + '\nso p>0.05.\n', '- If a<b then\n  ' + MATH + '\n  a\n  ' + MATH + '\n  and c>d.\n']) {
    expect((await convertDocx(await exported(paper))).markdown.split(MATH)[0]).toBe(paper.split(MATH)[0]);
  }
  // But not one whose attribute the math is in, whatever ends its tag
  const tag = 'Example: \\<img src="s.png" alt="' + MATH + 'x' + MATH + '<!-- "> -->.\n', docx = await exported(tag);
  const back = await readsAfter(await edited(docx, 'word/document.xml', xml => xml.replace('<m:t>x</m:t>', () => '<m:t xml:space="preserve">x\n\n+ y</m:t>')));
  expect(back.markdown).toStartWith('Example: \\<img src=');
  expect(back.files).toEqual([]);
});

test('an equation\'s tracked replacement stays one where the text beside it goes plain', async () => {
  const docx = await edited(await exported('The fee is ${~~2~>3~~}{@Ann} + x$.\n'), 'word/document.xml', xml => xml.replace('<m:t>x</m:t>', () => '<m:t xml:space="preserve">10% \u00D7 $ 100</m:t>'));
  const { markdown } = await convertDocx(docx, undefined, { trackedChangeAttribution: true });
  expect(markdown).toContain('{~~2~>3~~}{@Ann}');
  const xml = await (await JSZip.loadAsync(await exported(markdown))).file('word/document.xml')!.async('string');
  expect([/<w:ins /.test(xml), /<w:del /.test(xml)]).toEqual([true, true]);
});

test('a citation\'s prefix keeps its escaped dollar signs where its text goes plain', async () => {
  const docx = await exported('Run it [for the \\$...\\$ syntax, see @a, p. 3 now].\n\nRemove the {--optional--} flag.\n');
  const { markdown } = await convertDocx(await edited(docx, 'word/document.xml', xml => xml.replace('&quot;suffix&quot;:&quot;', start => start + ' {--verbose}')));
  expect(markdown).toContain('for the \\$...\\$ syntax');
  expect(await (await JSZip.loadAsync(await exported(markdown))).file('word/document.xml')!.async('string')).toContain('ZOTERO_ITEM');
});

test('a citation\'s locator, backslash and amount stay as they are where a mark in it goes plain', async () => {
  for (const [locator, suffix, expected] of [
    ['p. 3', ' type \\` or {--verbose}', 'p. 3 type \\\u2018 or { --verbose}'],
    ['p. 3', ' the $5 plan with {--verbose}', 'p. 3 the $5 plan with { --verbose}'],
    ['p. 3', ' US$x with {--verbose}', 'p. 3 US$ x with { --verbose}'],
    ['fig. 2:A\u2013B', ' for {--verbose}', 'figs. 2:A\u2013B for { --verbose}'],
  ]) {
    const docx = await exported('Run it [see @a, ' + locator + ' now].\n\nRemove the {--optional--} flag.\n');
    const { markdown } = await convertDocx(await edited(docx, 'word/document.xml', xml => xml.replace('&quot;suffix&quot;:&quot; now&quot;', () => '&quot;suffix&quot;:&quot;' + JSON.stringify(suffix).slice(1, -1) + '&quot;')));
    expect(markdown).toBe('Run it [see @a, ' + expected + '].\n\nRemove the {--optional--} flag.\n');
  }
});

test('a < before display math after an = is escaped only where the math ends a tag from it', async () => {
  const MATH = '$' + '$';
  for (const [before, math] of [['For a<b let x =', 'b - a'], ['If n<N then x =', 'b - a'], ['- so x<y =', 'b - a'], ['Where a<b and c="d', 'b - a'], ['For a<b let x = $z$ and', 'x > 1'], ['For a<b let *x* = $z$ and', 'x > 1'], ['For a<b let *x* =', 'x > 1'], ['If p<q and **y** =', 'x > 1'], ['If p<q and ==y== =', 'x > 1']]) {
    const indent = before.startsWith('-') ? '  ' : '', paper = before + '\n' + [MATH, math, MATH].map(line => indent + line + '\n').join('');
    expect((await convertDocx(await exported(paper))).markdown).toBe(paper);
  }
  const paper = 'For a\\<b let x =\n' + MATH + '\nb > a\n' + MATH + '\n';
  expect((await convertDocx(await exported(paper))).markdown).toBe(paper);
});

test('a tag before display math in it, in runs of other formatting, is text, whose image isn\'t read', async () => {
  const MATH = '$' + '$', docx = await exported('Example: \\<img src="s.png" width=**300** alt="' + MATH + 'x' + MATH + '">.\n');
  const { markdown } = await convertDocx(await edited(docx, 'word/document.xml', xml => xml.replace('<m:t>x</m:t>', () => '<m:t xml:space="preserve">x\n\n+ y</m:t>')));
  const next = await (await JSZip.loadAsync(await exported(markdown))).file('word/document.xml')!.async('string');
  expect([next.includes('<w:drawing>'), next.includes('&lt;img src=')]).toEqual([false, true]);
});

test('an equation in a heading keeps the spaces in its text where it goes on one line', async () => {
  const docx = await edited(await exported('# Rate $x$\n'), 'word/document.xml', xml => xml.replace('<m:r><m:t>x</m:t></m:r>', () => '<m:r><m:t xml:space="preserve">a\n+ b</m:t></m:r><m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">if  so</m:t></m:r>'));
  const { markdown } = await convertDocx(docx);
  expect(markdown.split('\n')[0]).toMatch(/^# Rate .*\\text\{if {2}so\}/);
});

test('a citation\'s prefix shows no backslash where its text goes plain', async () => {
  const docx = await exported('Run it [for \\`grep\\`, see @a, p. 3 now].\n\nRemove the {--optional--} flag.\n');
  const { markdown } = await convertDocx(await edited(docx, 'word/document.xml', xml => xml.replace('&quot;suffix&quot;:&quot; now&quot;', () => '&quot;suffix&quot;:&quot; for {--verbose}&quot;')));
  expect(markdown).toBe('Run it [for \u2018grep\u2018, see @a, p. 3 for { --verbose}].\n\nRemove the {--optional--} flag.\n');
});

test('an equation keeps its tracked changes where a citation\'s dollar sign hid it', async () => {
  const MATH = '$' + '$';
  for (const change of ['{+++ q++}', '{--+ q--}', '{~~p~>q~~}']) {
    const { markdown } = await convertDocx(await exported('The programme cost \\$US 5 million, so\n' + MATH + '\nC = p ' + change + '{@Ann|2024-01-01}\n' + MATH + '\nas [@a, p. 3, in A$] shows.\n'));
    expect(markdown).toContain('\nC = p ' + change + '\n');
    const xml = await (await JSZip.loadAsync(await exported(markdown))).file('word/document.xml')!.async('string');
    expect([/<w:(?:ins|del) /.test(xml), xml.match(/<m:oMath>/g)?.length, xml.includes('ZOTERO_ITEM')]).toEqual([true, 1, true]);
  }
});

test('an equation in an HTML table\'s cell keeps none in the text from going on one line', async () => {
  const paper = '<table>\n<tr><th colspan="2">Stratum LABEL</th></tr>\n<tr><td>Exposed</td><td>Controls</td></tr>\n</table>\n\nWe calculate\\\n$q=1-p$\\\n$x$.\n';
  const docx = await edited(await exported(paper), 'word/document.xml', xml => xml.replace('Stratum LABEL', () => 'Stratum </w:t></w:r><m:oMath><m:r><m:t>p&lt;q</m:t></m:r></m:oMath><w:r><w:t>').replace('<m:t>x</m:t>', () => '<m:t xml:space="preserve">V=p(1\n- p)</m:t>'));
  expect((await convertDocx(docx)).markdown).toEndWith('We calculate\\\n$q=1-p$\\\n$V=p(1 - p)$.\n');
  // Nor a citation whose text, on lines of its own, has an equation in it
  const cited = await edited(await exported(paper.slice(0, paper.indexOf('We calculate')) + 'As shown [@a, p. 2].\n'), 'word/document.xml', xml => xml.replace('Stratum LABEL', () => 'Stratum </w:t></w:r><m:oMath><m:r><m:t>p&lt;q</m:t></m:r></m:oMath><w:r><w:t>').replace('&quot;locator&quot;:&quot;2', start => start + '\\n\\n- where $y$ is'));
  expect((await convertDocx(cited)).markdown).toEndWith('As shown [@a, {pp. 2 - where $y$ is}].\n');
});

test('an equation whose comment has dollar signs stays one equation inline', async () => {
  const MATH = '$' + '$';
  // Beside a tracked change in another equation, or in it, or one in an HTML table's cell
  for (const [comment, more, equation = 'c=C/N'] of [['columns: year US$ $/person', '', 'c=C/{~~N~>n~~}'], ['in US$ $', '', 'c=C/{~~N~>n % per US$~~}'], ['columns: year US$ $/person', ''], ['columns: year US$ $/person', '\nThe cost is $c {~~+t~>+s~~}$ per person.\n'], ['US$ per patient', '\n<table>\n<tr><th colspan="2">Sites LABEL</th></tr>\n<tr><td>Rural</td><td>Urban</td></tr>\n</table>\n']]) {
    const docx = await exported(MATH + '\n' + equation + ' % ' + comment + '\n' + MATH + '\n\nWe report HERE for each site.\n' + more);
    const inline = await edited(docx, 'word/document.xml', xml => {
      const math = xml.match(/<m:oMath>[^]*?<\/m:oMath>/)![0];
      return xml.replace(/<m:oMathPara>[^]*?<\/m:oMathPara>/, '').replace('HERE', () => '</w:t></w:r>' + math + '<w:r><w:t xml:space="preserve">')
        .replace('Sites LABEL', () => 'Sites </w:t></w:r><m:oMath><m:r><m:t>n&lt;N</m:t></m:r></m:oMath><w:r><w:t>');
    });
    const { markdown } = await convertDocx(inline);
    expect(markdown).toContain('We report $' + equation.replace('% per US$', '') + '$ for each site.');
    if (more.includes('~>')) expect(markdown).toContain('$c {~~+t~>+s~~}$');
  }
});

test('a citation whose amount of money keeps a dollar sign before it from the next one stays as it is', async () => {
  const MATH = '$' + '$', paper = 'Using the daily rate ($/day) [@a, p. 3, at $5 per day], we obtain\n' + MATH + '\nC=5d\n' + MATH + ', where costs are in US$.\n';
  expect((await convertDocx(await exported(paper))).markdown).toBe(paper);
  // And where another field in the paper goes plain
  const both = await edited(await exported(paper + '\nThen $x$ now.\n'), 'word/document.xml', xml => xml.replace('<m:t>x</m:t>', () => '<m:t xml:space="preserve">a\n&lt;!-- embed: s.csv --&gt;\nb</m:t>'));
  expect((await convertDocx(both)).markdown).toBe(paper + '\nThen $a <!-- embed: s.csv --> b$ now.\n');
  // Or where the citation's own text ends its paragraph, which goes on a line
  for (const [suffix, plain] of [['\\n\\n# Head', ' # Head'], ['\\n\\n&lt;!-- embed: s.csv --&gt;\\n\\nmore', ' <!-- embed: s.csv --> more']]) {
    const broken = await edited(await exported(paper), 'word/document.xml', xml => xml.replace('at $5 per day&quot;', () => 'at $5 per day' + suffix + '&quot;'));
    expect((await convertDocx(broken)).markdown).toBe(paper.replace('per day]', () => 'per day' + plain + ']'));
  }
  // Nor does it hide an image between its $ and the one before it
  for (const [before, after] of [['![Map](s.png) ', ''], ['', ' and ![Map](s.png)']]) {
    const map = paper.replace('[@a', () => before + '[@a').replace('per day]', () => 'per day]' + after);
    expect((await convertDocx(await exported(map))).markdown).toBe(map);
  }
});

test('a citation or an equation that a dollar sign of the text\'s hides comes back with it escaped', async () => {
  const MATH = '$' + '$';
  // Where another field is odd
  const map = 'Costs (\\$/day) from [@a, p. 3, in US$] and ![Map](s.png) are\n' + MATH + '\nC=5d\n' + MATH;
  for (const odd of ['a\n\nb', 'a\n- b', 'a\n&lt;!-- embed: s.csv --&gt;\nb']) {
    const typed = await edited(await exported(map + ' in US$.\n\nThen we set $Z$ here.\n'), 'word/document.xml', xml => xml.replace('<m:t>Z</m:t>', () => '<m:t xml:space="preserve">' + odd + '</m:t>'));
    const { markdown, files } = await readsAfter(typed);
    expect(markdown).toBe(map + '&#32;in US\\$.\n\nThen we set $' + odd.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ') + '$ here.\n');
    expect(files).toEqual(['Image not found: s.png']);
  }
  // With that field, or with none odd in the paper
  const plainly = (suffix: string) => 'Using the daily rate (\\$/day) [@a, p. 3' + suffix + '], we obtain\n' + MATH + '\nC=5d\n' + MATH + ', where costs are in US\\$.\n';
  for (const suffix of ['', ', in USD', ', including 5% tax', ', for p<q', '%', ', see https://example.org']) expect((await convertDocx(await exported(plainly(suffix)))).markdown).toBe(plainly(suffix));
  // And where it pairs with one in the field, which stays as it is, beside another that goes plain
  for (const paper of ['At a rate (\\$/day) [@a, p. 3, in US$], we stop.\n', '# Costs (\\$) [@a, in US$]\n', 'Costs (\\$)\n' + MATH + '\nC = p q % in US$ per day\n' + MATH + '\n', 'At a rate (\\$/day) we get\n' + MATH + '\nC = p q % in US$\n' + MATH + '.\n']) {
    expect((await convertDocx(await exported(paper))).markdown).toBe(paper);
    const beside = await edited(await exported(paper + '\nThen $Z$ here.\n'), 'word/document.xml', xml => xml.replace('<m:t>Z</m:t>', () => '<m:t xml:space="preserve">a\n\nb</m:t>'));
    expect((await convertDocx(beside)).markdown).toBe(paper + '\nThen $a b$ here.\n');
  }
  const typed = await edited(await exported(plainly(', including TAX')), 'word/document.xml', xml => xml.replace('including TAX&quot;', 'including\\ntax&quot;'));
  expect((await convertDocx(typed)).markdown).toBe(plainly(', including\ntax'));
  expect((await convertDocx(await exported('Costs (\\$/day) are in ![Map](s.png) and US\\$/day.\n'))).markdown).toBe('Costs (\\$/day) are in ![Map](s.png) and US$/day.\n');
  // Nor does one stay hidden where another, before a link, reads as none in any form
  const { markdown: beforeLink } = await convertDocx(await exported('Costs (\\$/day) [@b, p. 3] and [see @a, in US$]**[data](http://e.org/a)** rose.\n'));
  expect(beforeLink).toStartWith('Costs (\\$/day) [@b, p. 3] and ');
  // But not for a field that export reads as none whatever is in it, as in an HTML table's cell
  const cell = await exported('It costs \\$5 a day.\n\n| Sites | Rate |\n| --- | --- |\n| $n<N$ | 7 |\n| Rural | 8 |\n');
  const { markdown } = await convertDocx(await edited(cell, 'word/document.xml', xml => xml.replace(/<w:tc>((?:(?!<\/w:tc>)[^])*?Sites(?:(?!<\/w:tc>)[^])*<\/w:tc>)\s*<w:tc>(?:(?!<\/w:tc>)[^])*<\/w:tc>/, (_all, first: string) => '<w:tc>' + (first.includes('<w:tcPr>') ? first.replace('<w:tcPr>', '<w:tcPr><w:gridSpan w:val="2"/>') : '<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' + first))));
  expect(markdown).toContain('<th colspan="2">');
  expect(markdown).toStartWith('It costs $5 a day.\n');
}, 30_000);

test('an unedited < before a highlighted or a tracked display equation stays as it is', async () => {
  const MATH = '$' + '$';
  for (const [open, close] of [['{==', '==}'], ['{--', '--}{@A}']]) {
    const paper = 'For i<n set keep =\n' + open + MATH + '\ns_i > 0\n' + MATH + close + '\n';
    expect((await convertDocx(await exported(paper))).markdown).toStartWith('For i<n set keep =\n' + open + MATH);
  }
});

test('an inserted equation with two changes in it stays an equation without their credits', async () => {
  const change = (tag: string, id: number, text: string) => '<m:r><w:' + tag + ' w:id="' + id + '" w:author="B" w:date="2026-01-01T00:00:00Z"><w:rPr/><m:t>' + text + '</m:t></w:' + tag + '></m:r>';
  const docx = await edited(await exported('The cost is {++$c=pq$++}{@A} per case.\n'), 'word/document.xml', xml => xml.replace('<m:r><m:t>q</m:t></m:r>', () => change('del', 97, 'q') + change('ins', 98, 'r')).replace('<m:r><m:t>p</m:t></m:r>', run => change('ins', 99, '2') + run));
  const { markdown } = await convertDocx(docx, 'authorYearTitle', { trackedChangeAttribution: false });
  const again = await (await JSZip.loadAsync(await exported(markdown))).file('word/document.xml')!.async('string');
  expect(again.match(/<m:oMath>/g)).toHaveLength(1);
  expect(again).toContain('<w:ins ');
});

test('an equation with a comment inside a highlight stays one', async () => {
  const docx = await edited(await exported('We estimate $C=pq % verify\n+t$ per case.\n'), 'word/document.xml', xml => xml.replace(/<m:r>(?:(?!<\/m:r>)[^])*<\/m:r>/g, run => !/>[pq+t]<|verify/.test(run) ? run
    : run.includes('<w:rPr>') ? run.replace('</w:rPr>', '<w:highlight w:val="yellow"/></w:rPr>') : run.replace('<m:t>', '<w:rPr><w:highlight w:val="yellow"/></w:rPr><m:t>')));
  expect((await convertDocx(docx)).markdown).toBe('We estimate $C={==pq +t==}$ per case.\n');
  // Or with one that ends it
  const last = await edited(await exported('We estimate $C=pq % verify$ per case.\n'), 'word/document.xml', xml => xml.replace(/<m:r>(?:(?!<\/m:r>)[^])*<\/m:r>/g, run => !/>[pq]<|verify/.test(run) ? run
    : run.includes('<w:rPr>') ? run.replace('</w:rPr>', '<w:highlight w:val="yellow"/></w:rPr>') : run.replace('<m:t>', '<w:rPr><w:highlight w:val="yellow"/></w:rPr><m:t>')));
  expect((await convertDocx(last)).markdown).toMatch(/^We estimate \$C=\{==pq *==\}\$ per case\.\n$/);
  // And none in another paragraph goes plain for it
  const others = '\n\nCosts were high [@a, p. 3, in US$/day, the "low" estimate].\n\nWe set $D=r % Table 2$ here.\n', highlighted = /<m:oMath>(?:(?!<\/m:oMath>)[^])*<\/m:oMath>/;
  const several = await edited(await exported('We estimate $C=pq % verify$ per case.' + others), 'word/document.xml', xml => xml.replace(highlighted, equation => equation.replace(/<m:r>(?:(?!<\/m:r>)[^])*<\/m:r>/g, run => !/>[pq]<|verify/.test(run) ? run
    : run.includes('<w:rPr>') ? run.replace('</w:rPr>', '<w:highlight w:val="yellow"/></w:rPr>') : run.replace('<m:t>', '<w:rPr><w:highlight w:val="yellow"/></w:rPr><m:t>'))));
  expect((await convertDocx(several)).markdown).toEndWith(others);
});

test('a citation keeps its place whatever amount of money is in it', async () => {
  const MATH = '$' + '$', paper = 'Using the daily rate ($/day) [@a, p. 3, at $5 per day], we obtain\n' + MATH + '\nC=5d\n' + MATH + ', where costs are in US$.\n';
  // Whatever the amount, or where its $ and one in the text hide the citation
  for (const [text, amount] of [['Costs ($/day), ![Map](s.png), use [@a, AMOUNT], so', 'at $5/day'], ['Costs ($/day), ![Map](s.png), use [@a, AMOUNT], so', 'p. US$5–10'], ['Costs ($/day), ![Map](s.png), use [@a, AMOUNT], so', 'in A$5k'], ['Costs ($/day) use [@a, AMOUNT] and ![Map](s.png), so', 'at $5–$10']]) {
    const map = text.replace('AMOUNT', () => amount) + '\n' + MATH + '\nC=5d\n' + MATH;
    expect((await convertDocx(await exported(map + ' in US$.\n'))).markdown).toStartWith(map);
  }
  const lost = 'With costs in \\$\n' + MATH + '\nC=5d\n' + MATH + '\nwe follow [@a, in $ per day], as ![Map](s.png) shows, in US$.\n';
  expect((await convertDocx(await exported(lost))).markdown).toContain('[@a, in $ per day], as ![Map](s.png)');
  // Nor does it take a file in, on a line that starts no block
  for (const line of ['\\t&lt;!-- embed: s.csv --&gt;', '\u00A0&lt;!-- embed: s.csv --&gt;', '\\t&lt;!-- include: s.md --&gt;']) {
    const taken = await edited(await exported(paper), 'word/document.xml', xml => xml.replace('at $5 per day&quot;', () => 'at $5 per day\\n' + line + '\\nmore&quot;'));
    const { markdown, files } = await readsAfter(taken);
    expect(markdown).toMatch(/per day\s+<!-- (?:embed: s\.csv|include: s\.md) --> more\], we/);
    expect(files).toEqual([]);
  }
  // Nor where a $ in the text pairs with a later one whatever the citation has
  const costs = 'With costs in \\$\n' + MATH + '\nC = 0.05 p\n' + MATH + '&#32;[@a, p. 3 (A$)][\\$5 in @a]shows in US\\$\n';
  expect((await convertDocx(await exported('With costs in \\$\n' + MATH + '\nC = 0.05 p\n' + MATH + '\n[@a, p. 3 (A$)][$5 in @a]shows in US$\n'))).markdown).toBe(costs);
});

test('an equation keeps its tracked change where a citation before it holds the start of one', async () => {
  const docx = await exported('First [@a, p. 3 now].\n\nThen $a {~~u~>v~~}{@Cy|2024-01-01}$.\n');
  const { markdown } = await convertDocx(await edited(docx, 'word/document.xml', xml => xml.replace('&quot;suffix&quot;:&quot; now&quot;', () => '&quot;suffix&quot;:&quot; now {~~x&quot;')));
  expect(markdown).toContain('$a {~~u~>v~~}$');
  expect(await exported(markdown).then(JSZip.loadAsync).then(zip => zip.file('word/document.xml')!.async('string'))).toMatch(/<w:del [^]*<w:ins /);
});

test('runs that each leave a tag open before display math are read in time linear in them', async () => {
  const MATH = '$' + '$', n = 20_000, run = (text: string, italic = '') => '<w:r>' + italic + '<w:t xml:space="preserve">' + text + '</w:t></w:r>';
  const ranks = Array.from({ length: n }, (_, k) => run('&lt;x' + k + ' = ') + run(String(k), '<w:rPr><w:i/></w:rPr>')).join('');
  const docx = await edited(await exported('RANKS\n' + MATH + '\nx\n' + MATH + '\n'), 'word/document.xml', xml => xml.replace(/<w:r>(?:(?!<w:r>)[^])*?RANKS<\/w:t><\/w:r>/, () => ranks).replace('<m:t>x</m:t>', () => '<m:t>' + 'x + '.repeat(100_000) + 'y</m:t>'));
  const start = performance.now();
  await convertDocx(docx);
  expect(performance.now() - start).toBeLessThan(5_000);
}, 60_000);

test('inequalities with unknowns, as 1<?<3, are read in time linear in them', async () => {
  const many = Array.from({ length: 30_000 }, (_, k) => k % 67 + '<?<' + (k % 67 + 2)).join(', ');
  const docx = await edited(await exported('# Fill in $x$\n'), 'word/document.xml', xml => xml.replace('<m:t>x</m:t>', () => '<m:t xml:space="preserve">' + xmlText('1<?<3,\n' + many) + '</m:t>'));
  const start = performance.now(), { markdown } = await convertDocx(docx);
  await exported(markdown);
  expect(performance.now() - start).toBeLessThan(3_000);
});

test('an edit that opens a change across paragraphs warns about the citation that opened it', async () => {
  const middle = 'Second $q % keep\n= s$ and [@a, in US$/day, "hi"].\n\nKeep {--optional--}.\n';
  const docx = await edited(await exported('Run it [see @a, p. 3 now].\n\n' + middle), 'word/document.xml',
    xml => xml.replace('&quot;suffix&quot;:&quot; now', '&quot;suffix&quot;:&quot; {--verbose} now'));
  const { markdown, warnings } = await convertDocx(docx);
  expect(markdown).toBe('Run it [see @a, p. 3 { --verbose} now].\n\n' + middle);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatch(/citation.*@a.*verbose/);
});

test('a note with an edited equation leaves the other note and the body alone', async () => {
  const paper = 'Costs (\\$/day) [@a, p. 3, in US$].[^1] See also[^2].\n\n[^1]: The rate $x$ per case.\n\n[^2]: The share $r % keep$ in US$.\n';
  const docx = await edited(await exported(paper), 'word/footnotes.xml', xml => xml.replace('<m:t>x</m:t>', () =>
    '<m:t xml:space="preserve">rate\n\n&lt;!-- embed: s.csv --&gt;\n\n- ![S](s.png)</m:t>'));
  const { markdown, warnings } = await convertDocx(docx);
  expect(markdown).toBe(paper.replace('$x$', () => '$rate <!-- embed: s.csv --> - ![S](s.png)$'));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatch(/equation.*rate.*s.csv/);
  expect((await readsAfter(docx)).files).toEqual([]);
});

test('a dollar sign that hides a citation needs an escape only in that paragraph', async () => {
  const prices = 'Costs ($/day) [@a, p. 3, at $5 per day].\n';
  const paper = prices + '\nCosts (\\$/day) [@a, p. 3, in US$].\n\n' + prices;
  const docx = await exported(paper);
  const { markdown, warnings } = await convertDocx(docx);
  expect(markdown).toBe(paper);
  expect(warnings).toEqual([]);
  const next = await JSZip.loadAsync(await exported(markdown));
  expect((await next.file('word/document.xml')!.async('string')).match(/ZOTERO_ITEM/g)).toHaveLength(3);
});

test('the text of a citation closes no highlight around it', async () => {
  const docx = await edited(await exported('A WORD [see @a, p. 3 now] end.\n'), 'word/document.xml',
    xml => xml.replace('WORD', '==before').replace(' now&quot;', ' now==&quot;'));
  const { markdown, warnings } = await convertDocx(docx);
  expect(warnings[0]).toMatch(/citation.*@a.*now==/);
  const next = await JSZip.loadAsync(await exported(markdown));
  const xml = await next.file('word/document.xml')!.async('string');
  expect(xml).not.toContain('<w:highlight ');
  expect(xml).toContain('ZOTERO_ITEM');
});

test('many changes over lines are read back in time linear in them', async () => {
  const paper = Array.from({ length: 4_000 }, () => 'A {++see [see @a, p. 3' + '\nx'.repeat(40) + '] b++} c.\n').join('\n'), docx = await exported(paper);
  const start = performance.now();
  await convertDocx(docx);
  expect(performance.now() - start).toBeLessThan(20_000);
}, 120_000);

test('a citation or an equation no one edited stays as it is beside text with a mark of its own', async () => {
  for (const markdown of [
    // Which import writes as two changes, one right after the other
    '{++It cost US$ 5 [@a, p. 3, in US$] and $x$ in all.++}\n', 'A {++p < 0.05 [@a, pp. 3, x > 2 and y < 3] here.++} b\n', '- {++at $5 or $6 [@a, p. 3, in US$] a day++}\n',
    // A comment that starts a cell starts no HTML block in it
    '| h | i |\n| --- | --- |\n| <!-- hid $ --> $a {++b++} c$ | z |\n',
    // Export makes a header's text bold
    '| $5–$10 [@a, in US$] | b |\n| --- | --- |\n| c | d |\n',
  ]) {
    const { markdown: back, warnings } = await convertDocx(await exported(markdown));
    expect({ markdown, back: back.replace(/\+\+\}\{\+\+/g, ''), warnings }).toEqual({ markdown, back: markdown, warnings: [] });
  }
});

test('a sentence with < or $ that a coauthor tracks changes no citation outside it', async () => {
  const cited = 'Use fell [see @a, p. 3, "low" case, >50%, in US$].';
  for (const sentence of ['Risk was higher among women aged <20 ($p<0.05$).', 'It cost $5 per day [@a, p. 4, in US$].', 'Rates (<5%) and $x>0$ rose [@a, ages >65].']) {
    const { markdown, warnings } = await convertDocx(await exported(cited + ' {++' + sentence + '++} It ended.\n'));
    expect({ markdown: markdown.replace(/\+\+\}\{\+\+/g, ''), warnings }).toEqual({ markdown: cited + ' {++' + sentence + '++} It ended.\n', warnings: [] });
  }
});

test('a quotation in a citation that goes plain keeps its opening and closing marks', async () => {
  const { markdown } = await convertDocx(await withTexts('A [see @a, p. 3 now] b {--c--}.\n', [' "low" {--verbose}']));
  expect(markdown).toContain('“low”');
});

test('an equation with a tracked change keeps it where import writes no highlight around it', async () => {
  for (const around of [['{==', '==}'], ['{====', '=={red}==}'], ['{==', '==}{>>n<<}']]) {
    const { markdown, warnings } = await convertDocx(await exported(around[0] + '$' + '$\nC={~~p~>q~~}d\n$' + '$' + around[1] + '\n'));
    expect({ around, changed: markdown.includes('C={~~p~>q~~}d'), warnings }).toEqual({ around, changed: true, warnings: [] });
  }
  // Nor where the space after it differs from a line end by that
  const { markdown, warnings } = await convertDocx(await exported('We require\n{==$' + '$\n0<p<1.\n$' + '$==}\n${~~q~>p~~}$ denotes the probability.\n'));
  expect({ markdown: markdown.includes('0<p<1.') && markdown.includes('${~~q~>p~~}$'), warnings }).toEqual({ markdown: true, warnings: [] });
});

test('a replacement keeps an equation\'s own tracked change in it, in whichever form import writes it', async () => {
  const { markdown, warnings } = await convertDocx(await exported('A {--old $5--}{++$a$ plain $y {~~p~>q~~} 2$++} b.\n'));
  expect({ markdown, warnings }).toEqual({ markdown: 'A {--old \\$5--}{++$a$ plain $y {~~p~>q~~} 2$++} b.\n', warnings: [] });
});
