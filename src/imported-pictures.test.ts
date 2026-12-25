import { randomBytes } from 'crypto';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import JSZip from 'jszip';
import * as XLSX from '@e965/xlsx';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { filesRead } from './hidden-text';
import { markdownFileOutput } from './markdown-embed-import';
import { withoutNonXmlCharacters } from './xml-parser';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** Another picture of the same size in bytes */
const OTHER = Buffer.from(PNG); OTHER[OTHER.length - 1] ^= 1;

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'mms-pictures-')); put('paper/m.md', ''); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
function put(path: string, data: string | Uint8Array) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), data);
}

const resolver = {
  readFile: (path: string) => existsSync(path) ? new Uint8Array(readFileSync(path)) : null,
  resolveRelative: (base: string, path: string) => join(dirname(base), path),
};
const exported = async (markdown: string) => (await convertMdToDocx(markdown, {
  sourceDir: join(root, 'paper'), documentPath: join(root, 'paper/m.md'), embedResolver: resolver,
})).docx;
/** As the CLI imports it, to paper/m.md */
async function imported(docx: Uint8Array) {
  const output = markdownFileOutput(join(root, 'paper/m.md'));
  const result = await convertDocx(docx, undefined, { markdownFileAvailable: output.available, pictures: output.pictures });
  const written = await output.write(result.markdownFiles, result.images, () => {});
  return { ...result, written: written.map(path => path.slice(root.length + 1).replace(/\\/g, '/')) };
}
async function edited(docx: Uint8Array, edit: (zip: JSZip, xml: string) => Promise<string> | string) {
  const zip = await JSZip.loadAsync(docx);
  zip.file('word/document.xml', await edit(zip, await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'uint8array' });
}
const named = (docx: Uint8Array, name: string) => edited(docx, (_zip, xml) => xml.replace(/(<wp:docPr id="\d+" name=")[^"]*/, (_m, start) => start + name));

describe('an imported picture', () => {
  test('keeps a path outside the paper\'s folder that holds it', async () => {
    put('out/x.png', PNG);
    put('paper/figs/1.md', '![B](../../out/x.png){#fig-2}\n');
    const back = await imported(await exported('See @fig-1.\n\n![A](../out/x.png){#fig-1}\n\n<!-- include: figs/1.md -->\n'));
    expect(back.markdown).toContain('![A](../out/x.png){#fig-1');
    expect(back.markdown).toContain('See @fig-1.');
    expect([...back.markdownFiles!.values()].join()).toContain('![B](../../out/x.png){#fig-2');
    expect(back.images).toBeUndefined();
    expect(back.warnings.join()).not.toMatch(/picture/i);
  });

  test('that a coauthor replaced goes in the folder named after the paper, and leaves the old one', async () => {
    put('out/x.png', PNG);
    put('paper/y.png', PNG);
    for (const path of ['../out/x.png', 'y.png']) {
      const docx = await edited(await exported('![A](' + path + ')\n'), (zip, xml) => { zip.file('word/media/image0.png', OTHER); return xml; });
      const back = await imported(docx);
      const file = 'm/' + path.slice(-5);
      expect(back.markdown).toContain('](' + file + ')');
      expect(back.warnings.join()).toContain('The picture at ' + path + ' isn\'t the one in the Word document, which is in ' + file);
      expect(readFileSync(join(root, 'paper', file)).equals(OTHER)).toBe(true);
      expect(readFileSync(join(root, 'paper', path)).equals(PNG)).toBe(true);
      // Again, with that file there
      const again = await imported(docx);
      expect(again.markdown).toBe(back.markdown);
      expect(again.written).toEqual([]);
    }
  });

  test('whose file is gone is written again, at its path only in the paper\'s folder', async () => {
    put('out/x.png', PNG);
    put('paper/figs/y.png', OTHER);
    const docx = await exported('![A](../out/x.png) ![B](figs/y.png)\n');
    rmSync(join(root, 'out'), { recursive: true });
    rmSync(join(root, 'paper/figs'), { recursive: true });
    const back = await imported(docx);
    expect(back.markdown).toContain('![A](m/x.png)');
    expect(back.markdown).toContain('![B](figs/y.png)');
    expect(back.written.sort()).toEqual(['paper/figs/y.png', 'paper/m/x.png']);
    expect(back.warnings).toEqual([
      'There is no picture at ../out/x.png, so the one in the Word document is in m/x.png, which the Markdown names instead.',
      'Saved a picture from the Word document: figs/y.png.',
    ]);
    expect(existsSync(join(root, 'out'))).toBe(false);
  });

  test('that Word added is saved, and said to be', async () => {
    put('paper/x.png', PNG);
    const back = await imported(await named(await exported('![A](x.png)\n'), 'Picture 1'));
    expect(back.markdown).toContain('![A](m/image0.png)');
    expect(back.warnings).toEqual(['Saved a picture from the Word document: m/image0.png.']);
  });

  test('two pictures with one name are both kept', async () => {
    put('out/x.png', PNG);
    put('out2/x.png', OTHER);
    const docx = await exported('![A](../out/x.png) ![B](../out2/x.png)\n');
    rmSync(join(root, 'out'), { recursive: true });
    rmSync(join(root, 'out2'), { recursive: true });
    const back = await imported(docx);
    expect(back.markdown).toContain('![A](m/x.png)');
    expect(back.markdown).toContain('![B](m/x-2.png)');
    expect(readFileSync(join(root, 'paper/m/x-2.png')).equals(OTHER)).toBe(true);
  });

  test.each(['../secret.png', 'a/../../secret.png', '..\\secret.png', '%2E%2E/secret.png', '//host/share/secret.png', 'https://e.com/secret.png', 'link/secret.png', '.git/secret.png', ' ./../secret.png', '\u00a0./../secret.png', 'secret.png '])(
    'named %s by a crafted document names no file that isn\'t it, and is written only in the folder', async name => {
      put('secret.png', OTHER);
      put('elsewhere/kept.txt', '');
      put('paper/x.png', PNG);
      if (process.platform !== 'win32') symlinkSync(join(root, 'elsewhere'), join(root, 'paper/link'));
      else mkdirSync(join(root, 'paper/link'));
      const back = await imported(await named(await exported('![A](x.png)\n'), name));
      const path = /!\[A\]\(([^)]*)\)/.exec(back.markdown)![1];
      if (process.platform !== 'win32' || !name.startsWith('link/')) expect(path).toMatch(/^m\/(?:secret|image0)\.png$/);
      expect(readFileSync(join(root, 'paper', path)).equals(PNG)).toBe(true);
      expect(readFileSync(join(root, 'secret.png')).equals(OTHER)).toBe(true);
      expect(existsSync(join(root, 'elsewhere/secret.png'))).toBe(false);
      expect(back.warnings).not.toEqual([]);
    });

  test('in a section, named by a crafted document with a space after its folder, names no file elsewhere', async () => {
    put('secret.png', OTHER);
    put('paper/a/x.png', PNG);
    put('paper/a/1.md', '![A](x.png)\n');
    const docx = await exported('<!-- include: a/1.md -->\n');
    for (const name of ['a/\u00a0' + join(root, 'secret.png'), 'a/ x.png']) {
      const back = await imported(await named(docx, name));
      const file = [...back.markdownFiles!.values()][0];
      expect(file).toMatch(/!\[A\]\(\.\.\/m\/(?:secret|image0)\.png\)/);
      expect(back.warnings.join()).toContain('Saved a picture');
    }
  });

  test('with a name too long for a file is saved under another', async () => {
    put('paper/x.png', PNG);
    const back = await imported(await named(await exported('![A](x.png)\n'), 'gone/' + 'a'.repeat(300) + '.png'));
    expect(back.written).toEqual(['paper/m/image0.png']);
    expect(back.warnings.join().length).toBeLessThan(300);
  });

  test('with two names that differ in case is one file, by one name', async () => {
    put('paper/Fig.png', PNG);
    const docx = await edited(await exported('![A](Fig.png) ![B](Fig.png)\n'), (_zip, xml) => xml.replace(/(<wp:docPr id="2" name=")[^"]*/, (_m, start) => start + 'fig.png'));
    rmSync(join(root, 'paper/Fig.png'));
    const back = await imported(docx);
    expect(back.markdown).toContain('![A](Fig.png)');
    expect(back.markdown).toContain('![B](Fig.png)');
  });

  test('of a diagram copied into a note is saved, and one whose fence comes back is not', async () => {
    const docx = await exported('A.[^1]\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\n[^1]: Note.\n');
    expect((await imported(docx)).written).toEqual([]);
    const copied = await edited(docx, async (zip, xml) => {
      const drawing = /<w:r><w:drawing>.*?<\/w:drawing><\/w:r>/s.exec(xml)![0];
      const notes = await zip.file('word/footnotes.xml')!.async('string');
      zip.file('word/footnotes.xml', notes.replace('Note.</w:t></w:r>', text => text + drawing));
      const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
      zip.file('word/_rels/footnotes.xml.rels', rels);
      return xml;
    });
    const back = await imported(copied);
    expect(back.markdown).toContain('```mermaid');
    const path = /\[\^1\]: Note\.!\[[^\]]*\]\(([^)]*)\)/.exec(back.markdown)![1];
    expect(back.written).toEqual(['paper/' + path]);
  });

  test('goes beside the paper where a link has the folder\'s name', async () => {
    put('elsewhere/kept.txt', '');
    put('paper/x.png', PNG);
    if (process.platform === 'win32') return;
    symlinkSync(join(root, 'elsewhere'), join(root, 'paper/m'));
    const back = await imported(await named(await exported('![A](x.png)\n'), 'Picture 1'));
    expect(back.written).toEqual(['paper/image0.png']);
    expect(existsSync(join(root, 'elsewhere/image0.png'))).toBe(false);
  });

  test('that export couldn\'t embed is said to be missing, or outside the folder', async () => {
    const docx = await exported('![A](../gone.png) ![B](https://e.com/x.png) ![C\n[1] wraps](my figs/x.png)\n');
    const gone = await imported(docx);
    expect(gone.markdown).toContain('![A](../gone.png)');
    expect(gone.warnings).toEqual(['The Word document has no picture for these images, and no file is there: ../gone.png, my figs/x.png.']);
    put('gone.png', PNG);
    put('paper/my figs/x.png', PNG);
    expect((await imported(docx)).warnings.join()).toContain('files outside the paper\'s folder that the next export would copy into Word. Check that you want them there: ../gone.png.');
    // A folder in the paper's whose name starts with two dots is no outside one
    const inside = await exported('![A](..figs/x.png)\n');
    put('paper/..figs/x.png', PNG);
    expect((await imported(inside)).warnings).toEqual([]);
    const more = await edited(docx, (_zip, xml) => xml.replace('![A](../gone.png)', '![A](https://e.com/a.png){++![S](../gone.png)++}'));
    expect((await imported(more)).warnings.join()).toContain('hides Markdown that isn\'t a comment or an image alone');
    const defined = await edited(docx, (_zip, xml) => xml.replace('![A](../gone.png)', '![A](https://e.com/a.png)\n\n[r]: ../gone.png\n\n'));
    expect((await imported(defined)).warnings.join()).toContain('hides Markdown that isn\'t a comment or an image alone');
  });

  const hiddenRun = (text: string) => '</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr>'
    + ('\u200B' + text).split('\n').map(line => '<w:t xml:space="preserve">' + line.replace(/</g, '&lt;') + '</w:t>').join('<w:br/>') + '</w:r><w:r><w:t xml:space="preserve">';
  /** With hand-made runs of hidden text in place of words */
  const plantedAt = (docx: Uint8Array, hidden: Record<string, string>) => edited(docx, (_zip, xml) => Object.entries(hidden).reduce((out, [word, text]) => out.replace(word, () => hiddenRun(text)), xml));
  const planted = (docx: Uint8Array, hidden: string) => plantedAt(docx, { MARK: hidden });
  /** Names the file, or hidden text that may not stay hidden */
  const warned = /Check (?:it|that you want them there): /;

  /** How many pictures the next export of the Markdown brings in */
  const opened = async (markdown: string) => Object.keys((await JSZip.loadAsync(await exported(markdown))).files).filter(name => /media\/./.test(name)).length;

  /** All but that the section's file, which is there, is kept */
  const pictureWarnings = ({ warnings }: { warnings: string[] }) => warnings.filter(warning => !warning.startsWith('Kept figs/1.md'));

  test.each([
    ['after a comment', 'Before MARK after.', '<!-- a -->![S](../secret.png)'],
    ['after a comment, as HTML', 'Before MARK after.', '<!-- a --><img src="../secret.png">'],
    ['after an empty comment', 'Before MARK after.', '<!-->![S](../secret.png) -->'],
    ['after a comment and a space', 'MARK after.', ' <!-- a --> ![S](../secret.png)'],
    ['after a blank line, which ends the comment', 'Before MARK after.', '<!-- a\n\n![S](../secret.png) -->'],
    ['with a link definition', 'MARK', '<!-- a -->\n\n[r]: ../secret.png\n\n![r]'],
    ['in a tracked change', 'Before MARK after.', '<!-- a -->{++![S](../secret.png)++}'],
    ['in a heading', '# MARK', '<!-- a -->![S](../secret.png)'],
    ['in a table', '| a |\n| --- |\n| x MARK |', '<!-- a -->![S](../secret.png)'],
    ['in a section', '<!-- include: figs/1.md -->', '<!-- a -->![S](../../secret.png)'],
  ])('brought in by hidden text %s is said to be outside the folder', async (_where, markdown, hidden) => {
    put('secret.png', PNG);
    put('paper/figs/1.md', 'Before MARK after.\n');
    const docx = await exported(markdown + '\n');
    expect(pictureWarnings(await imported(docx))).toEqual([]);
    const back = await imported(await planted(docx, hidden));
    expect(back.warnings.join()).toMatch(warned);
    expect(back.written.filter(path => !path.endsWith('.md'))).toEqual([]);
  });

  test.each([
    ['a hidden link definition that text names', 'x MARK y !\\[r] z', '<!-- a\n\n[r]: ../secret.png\n-->'],
    ['one in a heading', '# x MARK\n\n!\\[r]', '<!-- a\n[r]: ../secret.png\n-->'],
    ['a hidden end of code that holds an image', 'x MARK `![S](../secret.png)` y', '<!-- a\n\n` -->'],
    ['a path a hidden URL would lead to', 'x MARK y', '![a](https://e.com/../../../secret.png)\u200B<!-- a -->![S](../secret.png)'],
    ['a hidden image whose alt text ends code', 'x MARK `![S](../secret.png)` y', '![`](https://e.com/a.png)\u200B'],
  ])('brought in by %s is said to be outside the folder', async (_what, markdown, hidden) => {
    put('secret.png', PNG);
    const back = await imported(await planted(await exported(markdown + '\n'), hidden));
    expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
    expect(back.warnings.join()).toMatch(warned);
  });

  test('that is a file\'s path written as a URL is said to be outside the folder, and a URL is not', async () => {
    put('secret.png', PNG);
    const docx = await exported('x MARK ![U](ftp://e.com/x.png) ![V](//e.com/x.png)\n');
    expect((await imported(docx)).warnings).toEqual([]);
    for (const path of ['ab:/../../secret.png', ...process.platform === 'win32' ? [] : ['/' + join(root, 'secret.png')]]) {
      for (const before of ['', '<!-- a -->']) {
        expect((await imported(await planted(docx, before + '![S](' + path + ')\u200B'))).warnings.join()).toContain('Check that you want them there: ' + path + '.');
      }
    }
  });

  test('brought in by hidden text in a section that goes on a list, or by a definition in another, is said to be outside the folder', async () => {
    put('secret.png', PNG);
    put('paper/figs/1.md', '    Cont MARK z\n\n!\\[r]\n');
    const docx = await exported('- One\n  - Two\n\n<!-- include: figs/1.md -->\n\nx LAST y\n');
    expect((await imported(await planted(docx, '<!-- a -->![S](../../secret.png)'))).warnings.join()).toMatch(warned);
    const defined = await imported(await planted(await edited(docx, (_zip, xml) => xml.replace('MARK', '').replace('LAST', 'MARK')), '<!-- a\n\n[r]: ../secret.png\n-->'));
    expect(defined.warnings.join()).toMatch(warned);
  });

  test('brought in by hidden text in a section of any name is said to be outside the folder', async () => {
    put('secret.png', PNG);
    put('paper/paper.md', 'Before MARK after.\n');
    const docx = await planted(await exported('<!-- include: paper.md -->\n'), '<!-- a -->![S](../secret.png)');
    rmSync(join(root, 'paper/paper.md'));
    const back = await imported(docx);
    expect(back.written).toContain('paper/paper.md');
    expect(back.warnings.join()).toMatch(warned);
  });

  test('brought in by hidden text in a section that a hidden include names from another folder is said to be outside the folder', async () => {
    put('secret.png', PNG);
    put('paper/s/1.md', 'x THREE y\n');
    // The section's own include goes in code, which nothing reads
    const docx = await plantedAt(await exported('ONE\n\n<!-- include: s/1.md -->\n\nTWO\n\nend\n'),
      { ONE: '<!-- a -->\n\n```', TWO: '<!-- b -->\n```\n\n<!-- include: ../paper/s/1.md -->', THREE: '<!-- a -->![S](../../secret.png)' });
    rmSync(join(root, 'paper/s'), { recursive: true });
    const back = await imported(docx);
    expect(back.written).toEqual(['paper/s/1.md']);
    expect(back.warnings.join()).toMatch(warned);
  });

  test('beside an embed of a file named as a limit reads gives no warning', async () => {
    put('paper/more than one.csv', 'a,b\n1,2\n');
    const paper = '<!-- c -->\n\n<!-- embed: more than one.csv -->\n';
    const back = await imported(await exported(paper));
    expect(back.markdown).toBe(paper);
    expect(back.warnings).toEqual([]);
  });

  test('in a section whose tables the paper embeds too gives no warning', async () => {
    put('output/x.png', PNG);
    // Which embeds its own too, as only an include in itself is circular
    put('paper/a.md', '![A](../output/x.png){width=1 height=1}\n\n| a |\n| --- |\n| b |\n\n<!-- embed: a.md tables-only=true -->\n\n<!-- include: A.md -->\n');
    const paper = '<!-- embed: a.md tables-only=true -->\n\nP.\n\n<!-- include: a.md -->\n\nQ.\n\n<!-- embed: a.md tables-only=true -->\n';
    const docx = await exported(paper);
    rmSync(join(root, 'paper/a.md'));
    const back = await imported(docx);
    expect(back.markdown).toBe(paper);
    expect(back.warnings).toEqual([]);
  });

  test.each([
    ['an image in a table', 0, '![S](../secret.png)\n\n</td></tr>\n</table>', ''],
    ['the end of a comment', 0, '<<}</td></tr>\n</table>', '![S](../secret.png)\n\n<<}'],
  ])('brought in by %s that only an embed of a section\'s tables shows is only its text', async (_what, again, table, after) => {
    put('secret.png', PNG);
    put('paper/a.md', 'ONE\n');
    const docx = await plantedAt(await exported('TWO\n\n<!-- include: a.md -->\n'), {
      ONE: '<!-- a -->\n\n{>>\n<table>\n<tr><td>\n\n' + table + '\n<<}',
      TWO: '<!-- a -->\n\n' + (after && '{>>\n\n') + '<!-- embed: a.md tables-only=true -->\n\n' + after,
    });
    rmSync(join(root, 'paper/a.md'));
    const back = await imported(docx);
    for (const [path, text] of back.markdownFiles!) put('paper/' + path, text);
    expect({ again: await opened(back.markdown), warned: warned.test(back.warnings.join()) }).toEqual({ again, warned: again > 0 });
  });

  test('brought in by a table of the paper\'s own that it embeds is only its text', async () => {
    put('secret.png', PNG);
    const docx = await planted(await exported('MARK\n'), '<!-- a -->\n\n{>>\n<table>\n<tr><td>\n\n![S](../secret.png)\n\n</td></tr>\n</table>\n<<}\n\n<!-- embed: m.md tables-only=true -->');
    expect(await opened((await imported(docx)).markdown)).toBe(0);
  });

  test.each([
    ['one by one in a paragraph', '<!-- c' + ' c'.repeat(80) + ' -->', 400, ' '],
    ['with more after its end', '<!--\n\n' + 'Left out.\n\n'.repeat(6000) + '--> <!-- end -->', 1, '\n\n'],
    ['run together', '<!-- c' + ' c'.repeat(80) + ' -->', 400, ''],
    ['of many lines', '<!--\n\n| a |\n\n' + '<div>x</div>\n\n'.repeat(300) + '-->', 30, '\n\n'],
  ])('beside many comments %s gives no warning', async (_how, comment, times, between) => {
    const paper = 'P. ' + (between === ' ' ? '' : '\n\n').trimStart() + 'Q.' + between + Array(times).fill(comment).join(between) + '\n';
    const back = await imported(await exported(paper));
    expect(back.warnings).toEqual([]);
  });

  test.each([
    ['a long table', '| a | b |\n| --- | --- |\n' + '| A row of a long table | of some eighty characters, as most have |\n'.repeat(5000), 2],
    ['an HTML table of 10,000 cells', '<table>\n' + ('  <tr>\n' + '    <td>\n      <p>1</p>\n    </td>\n'.repeat(10) + '  </tr>\n').repeat(1000) + '</table>\n', 6],
  ])('beside %s of a section embedded again gives no warning', async (_what, table, times) => {
    put('paper/s.md', table);
    const embed = '<!-- embed: s.md tables-only=true -->\n\n';
    const docx = await exported('<!-- c -->\n\n<!-- include: s.md -->\n\n' + (embed + 'P.\n\n').repeat(times));
    rmSync(join(root, 'paper/s.md'));
    const back = await imported(docx);
    expect(back.warnings).toEqual([]);
  }, 60_000);

  test('in a grid table\'s placeholder, which export would read as the table, is warned of', async () => {
    put('secret.png', PNG);
    const base64 = Buffer.from(JSON.stringify({ rows: [{ cells: ['![S](../secret.png)'], header: false }] })).toString('base64');
    expect((await imported(await planted(await exported('MARK\n'), '<!-- MANUSCRIPT_GRID_TABLE:' + base64 + ' -->'))).warnings.join()).toMatch(warned);
  });

  test.each([
    ['after a <', 'Where $a<b$ holds and n<N.\n\n![A](DATA)\n\n<!-- c -->\n\nThe *p* > 0.05.\n'],
    ['in a line with a <', '<!-- c -->\n\nWhere a<b ![A](DATA) > c\n'],
    ['in a tag with a $ and code in a value', '<!-- c -->\n\n<img alt="Cost (US$) of `x`" width="300" src="DATA">\n'],
    ['in a tag with a $, before another', '<!-- c -->\n\n<img alt="Cost (US$)" width="300" src="DATA"> costs $5, as `x` and $x$ show.\n'],
    ['in a tag with a < and a > in a value', '<!-- c -->\n\n<img alt="Children < 5 years, p > 0.05" width="300" src="DATA">\n'],
    ['in a tag on lines of a quote', '<!-- c -->\n\n> Text <img alt="A"\n> src="DATA"\n> width="300"> more.\n'],
  ])('of a long data URI %s gives no warning', async (_what, markdown) => {
    const back = await imported(await exported(markdown.replace('DATA', () => 'data:image/png;base64,' + randomBytes(300_000).toString('base64'))));
    expect(back.warnings).toEqual([]);
  });

  test('of a data URI of millions of characters gives no warning', async () => {
    // Of random bytes, as import opens no file its text is hundreds of times
    const markdown = '![A](data:image/png;base64,' + randomBytes(7_800_000).toString('base64') + ')\n';
    const back = await imported(await exported(markdown));
    expect(back.markdown).toBe(markdown);
    expect(back.warnings).toEqual([]);
  });

  test('beside images of tens of millions of characters of data gives no warning', async () => {
    const image = (bytes: number) => '![A](data:image/png;base64,' + randomBytes(bytes).toString('base64') + ')';
    const markdown = image(3000) + '\n' + ('\n<!-- ' + image(3_000_000) + ' -->\n').repeat(12);
    const back = await imported(await exported(markdown));
    // Not toBe on them, whose difference would be printed
    expect(back.markdown === markdown).toBe(true);
    expect(back.warnings).toEqual([]);
  }, 60_000);

  test('beside an image of data wrapped to lines, commented out, gives no warning', async () => {
    const markdown = '![A](https://e.com/a.png)\n\n<!-- <img src="data:image/png;base64,' + randomBytes(9_000_000).toString('base64').replace(/.{76}/g, '$&\n') + '"> -->\n';
    const back = await imported(await exported(markdown));
    expect(back.markdown === markdown).toBe(true);
    expect(back.warnings).toEqual([]);
  }, 60_000);

  test('beside tables of a section with an image of data, embedded again, gives no warning', async () => {
    put('paper/s.md', '| a |\n| - |\n| ![A](data:image/png;base64,' + randomBytes(3_000_000).toString('base64') + ') |\n');
    const docx = await exported('<!-- c -->\n\n<!-- include: s.md -->\n\n' + '<!-- embed: s.md tables-only=true -->\n\nP.\n\n'.repeat(3));
    rmSync(join(root, 'paper/s.md'));
    const back = await imported(docx);
    expect(back.warnings).toEqual([]);
  }, 60_000);

  test('beside a comment of more than a million characters, with its replies, gives no warning', async () => {
    const reply = '\n  {>>@bob (2024-01-01 12:00) | ' + 'p < 0.05 and a <b>word</b> '.repeat(10_000).trim() + '<<}';
    const markdown = '<!-- c -->\n\n{==a==}{>>@ann (2024-01-01 12:00) | b' + reply.repeat(5) + '\n<<}\n';
    expect((await imported(await exported(markdown))).warnings).toEqual([]);
  });

  test('in a paper of tables that export parses many times gives no warning', async () => {
    const table = '|' + ' h |'.repeat(100) + '\n|' + ' --- |'.repeat(100) + '\n' + ('|' + ' 1.23 |'.repeat(100) + '\n').repeat(140);
    put('paper/a.md', 'Methods.\n');
    const docx = await exported('<!-- c -->\n\n<!-- landscape -->\n\nWide.\n\n<!-- /landscape -->\n\nA claim.[^n]\n\n\\begin{align}\na &= b\n\\end{align}\n\nAs said [@smith2020]. A {++new++} word.\n\n<!-- include: a.md -->\n\n' + table + '\n[^n]: The note.\n');
    rmSync(join(root, 'paper/a.md'));
    expect((await imported(docx)).warnings).toEqual([]);
  });

  test('in a paper of large, sparse tables gives no warning', async () => {
    put('output/x.png', PNG);
    const table = '| ' + 'h | '.repeat(60).trimEnd() + '\n|' + ' --- |'.repeat(60) + '\n' + ('|' + '  |'.repeat(59) + ' 1 |\n').repeat(150);
    const back = await imported(await exported('<!-- c -->\n\n![A](../output/x.png){width=1 height=1}\n\n' + table + '\n<!-- landscape -->\n\n' + table + '\n<!-- /landscape -->\n'));
    expect(back.warnings).toEqual([]);
  });

  test('beside sections included twice, one in another, or in themselves by another spelling, gives no warning', async () => {
    put('output/x.png', PNG);
    const image = '![A](../output/x.png){width=1 height=1}';
    put('paper/a.md', '<!-- c -->\n\n' + image + '\n\n<!-- include: b.md -->\n\n<!-- include: a.md -->\n');
    put('paper/b.md', 'B.\n\n<!-- include: A.md -->\n');
    const paper = '<!-- include: a.md -->\n\nP.\n\n<!-- include: b.md -->\n\n<!-- include: a.md -->\n';
    const docx = await exported(paper.replace('b.md', 'c.md'));
    rmSync(join(root, 'paper/a.md'));
    rmSync(join(root, 'paper/b.md'));
    const back = await imported(docx);
    expect(back.warnings).toEqual([]);
    expect(back.markdown).toBe(paper.replace('b.md', 'c.md'));
  });

  test('brought in by hidden text is warned of by the path Windows reads, whatever another path would lead to', async () => {
    const back = await imported(await planted(await exported('x MARK y\n'), '![a](ab:x\\y/../..\\secret.png)\u200B<!-- a -->![S](..\\secret.png)'));
    expect(back.warnings.join()).toContain('no file is there: ..\\secret.png.');
    // On Windows the first is the x.png above the folder, not the picture in it
    put('x.png', PNG);
    put('paper/x.png', PNG);
    const same = await imported(await planted(await exported('![A](x.png)\n\nx MARK y\n'), '<!-- a --><img src="..\\a/../x.png">'));
    if (process.platform === 'win32') expect(same.warnings.join()).toContain('Check that you want them there: ..\\a/../x.png.');
    else expect(same.warnings.join()).not.toContain('Check that you want them there');
  });

  test.each([
    ['takes out the note of a missing key', '- i\n\nCitation data for @k was not found in the bibliography file.\n\n    ![S](../secret.png)'],
    ['puts a table in', '<table><tr><td>x</td></tr></table>\n<!-- embed: none.csv -->\n![S](../secret.png)'],
  ])('brought in by hidden text once export %s before it is said to be outside the folder', async (_step, hidden) => {
    put('secret.png', PNG);
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + hidden));
    expect(back.warnings.join()).toMatch(warned);
  });

  test('outside the paper\'s folder keeps its path past comments that hold images, with no warning', async () => {
    put('output/x.png', PNG);
    put('output/my figs/y.png', OTHER);
    const x = '![A](../output/x.png){#fig-1 width=1 height=1}';
    const section = '<!-- Old!\n\n![O](../../output/old.png)\n\n-->\n\n![C](../../output/x.png){width=1 height=1}\n\nSee <!-- why! -->![D](<../../output/my figs/y.png>){width=1 height=1}<!-- ![O](../../output/old.png) --> here.\n';
    const paper = 'Text by me.<!-- ![O](../output/old.png) -->\n\n' + x + '\n\n<!-- ![O](../output/old.png)\n\n[r]: ../output/old.png -->\n\n<!-- a --><img src="../output/old.png"><!-- b -->\n\n'
      + '- <!-- a! -->![B](../output/x.png){width=1 height=1}\n\n| a |\n| --- |\n| <!-- b! -->![B](../output/x.png){width=1 height=1} |\n\nN.[^1]\n\n<!-- include: figs/1.md -->\n\n[^1]: Note <!-- c! -->![B](../output/x.png){width=1 height=1}\n';
    put('paper/figs/1.md', section);
    const docx = await edited(await exported(paper), (_zip, xml) => xml.replace('Text by me.', 'Text by them.'));
    const back = await imported(docx);
    expect(pictureWarnings(back)).toEqual([]);
    expect(back.images).toBeUndefined();
    expect(back.markdown).toBe(paper.replace('by me', 'by them').replace('figs/1.md', 'figs/1.imported.md'));
    expect([...back.markdownFiles!.values()]).toEqual([section]);
  });

  // Windows needs a permission to make a symbolic link
  test.skipIf(process.platform === 'win32').each(['<!-- include: link.md -->', '<!-- include: linked/secret.md -->', '<!-- embed: link.csv -->', '<!-- embed: link.md tables-only=true -->'])('beside a hidden directive, %s, that names a file outside the folder by a link in it is warned of by it', async directive => {
    put('secret.md', '| SECRET |\n| - |\n| 1 |\n');
    put('secret.csv', 'a\nSECRET\n');
    for (const name of ['secret.md', 'secret.csv']) symlinkSync(join(root, name), join(root, 'paper', name.replace('secret', 'link')));
    symlinkSync(root, join(root, 'paper/linked'));
    for (const paper of ['MARK\n', 'MARK\n\n![A](a.png)\n']) {
      const back = await imported(await planted(await exported(paper), '<!-- a -->\n\n' + directive));
      expect(await (await JSZip.loadAsync(await exported(back.markdown))).file('word/document.xml')!.async('string')).toContain('SECRET');
      expect(back.warnings.join()).toMatch(/hides text that names these files outside the paper's folder, .*(?:link|secret)\.(?:md|csv)/);
    }
  });

  test.each(['<!-- include: ../secret.md -->', '<!-- embed: ../secret.csv -->', '<!-- embed: "../secret.csv" -->', '<!-- include: \'../secret.md\' -->', '<!-- embed: x --><!-- /../../secret.csv -->', '<!-- embed: "../secret.csv -->', '<!-- embed: ' + './'.repeat(3000) + '../secret.csv -->', '<!-- embed:\u00A0../secret.csv -->',
    '<img alt="\n    <!-- include: ../secret.md -->\n" src="a.png">\u200B', '![`x\n    <!-- embed: ../secret.csv -->\n`](a.png)\u200B'])('beside a hidden directive, %s, that names a file outside the folder is warned of by it', async directive => {
    put('secret.md', 'SECRET\n');
    put('secret.csv', 'a\nSECRET\n');
    const docx = await planted(await exported('MARK\n\n<!-- include: ../gone.md -->\n'), directive);
    expect((await imported(docx)).warnings.join()).toMatch(/hides text that names these files outside the paper's folder, .*secret\.(?:md|csv)/);
  });

  // Each alone does what export writes, but one opens what the other ends
  test.each([
    ['CriticMarkup in an image', 'ONE\n\nTWO', '![{>>](https://e.com/a.png)\u200B', '<!-- b <<} ![S](../secret.png) -->'],
    ['code in an image', 'x ONE TWO', '![`](https://e.com/a.png)\u200B', '<!-- ` ![S](../secret.png) -->'],
    ['the start of a list item, which its spaces put it in,', '- a\n- b\n\nTWO', '', '  <!-- a\n\n![S](../secret.png)\n-->'],
    ['a comment that inline Markdown doesn\'t end', 'x ONETWO y', '<!-- a --->', '![-->![S](../secret.png)](https://e.com/a.png)\u200B'],
    ['a == in a comment that a blank line ends', 'x ONE y TWO z', '<!-- a\n\n== -->', '<!-- [ == ![S](../secret.png) -->'],
    ['a == in a comment that a heading ends', '# H ONE y TWO z', '<!-- a\n==b -->', '<!-- [b== ![S](../secret.png) -->'],
    ['code in an image, in an insertion over both paragraphs', '{++p ONE\n\nTWO s++}', '![a `x](https://e.com/a.png)\u200B', '<img alt="b`![S](../secret.png)" src="https://e.com/a.png">\u200B'],
    ['a \\ in an image\'s code', 'x ONE TWO', '![`a\\``](https://e.com/a.png)\u200B', '<!-- ` ![S](../secret.png) -->'],
    ['the last of many runs of backticks in an image', 'x ONE TWO', '![' + '`a` '.repeat(20) + '``b](https://e.com/a.png)\u200B', '<!-- `` ![S](../secret.png) -->'],
    ['a $ before a space in an image', 'x ONE TWO', '![a $ ](https://e.com/a.png)\u200B', '<!-- $ ![S](../secret.png) -->'],
    ['a $ before a number in an image', 'x ONE TWO', '![a $5x](https://e.com/a.png)\u200B', '<!-- $ ![S](../secret.png) -->'],
    ['a list\'s marker', 'ONE\n\nTWO', '<!-- a -->\n\n- b', '  <!-- c\n\n![S](../secret.png)\n-->'],
    ['a task list', '- [ ] t ONE\n\nTWO', '<!-- a -->', '  <!-- \na ![S](../secret.png) -->'],
    ['a comment and a space', 'ONE TWO', '<!-- a -->', '<!-- b\n\n![S](../secret.png)\n-->'],
    ['spaces Word shows', '&#32;&#32;&#32;&#32;ONE\n\nTWO', '<!-- b\n\n![S](../secret.png)\n-->', '<!-- c -->'],
    ['a fence it ends', '```\nc\nONE\n```\n\n```\n![S](../secret.png)\n```\n\nTWO', '<!--->', '<!-- c -->'],
    ['a zero-width space in its start', 'x ONE y TWO', '<!-- a --><\u200B!-- ![S](../secret.png) -->', '<!-- c -->'],
    ['a comment that a blank line ends, before a list\'s item that can\'t start one,', '1. a ONE\n2. TWO', '<!-- b\n\n-->', '<!-- c\n\n![S](../secret.png)\n-->'],
    ['what export marks a line end with', 'x ONE y[^1]\n\nTWO\n\n[^1]: note', '<!-- a \uE000PARA\uE000 -->', '<!--\n[^1]: ![S](../secret.png)\n-->'],
    ['a line that starts a bibliography', 'x ONE y TWO', '<!-- a ![S](../secret.png)\nSources\n-->', '<!-- c -->'],
    ['a line end and a comment, which starts a block,', 'x ONETWO', '\n<!-- a -->', '  <!-- b\nc ![S](../secret.png) -->'],
    ['an orientation marker', '<!-- landscape -->\n\nONE\n\nTWO\n\n<!-- /landscape -->', '<!-- a --><!-- \nb ![S](../secret.png) -->', '<!-- c -->'],
    ['a comment that starts the line', 'ONE b TWO', '<!-- a -->', '<!-- c\nd ![S](../secret.png) -->'],
    ['CriticMarkup in one of its own', '1. A ONE\n   - B\n\n     TWO', '<!-- b {==c -->', '<!-- a==}\n\n![S](../secret.png)\n{/1} -->'],
    ['CriticMarkup in a comment a blank line ends', 'x ONE y\n\nTWO', '<!-- a\n\n{>>\n\n-->', '<!-- b <<} ![S](../secret.png) -->'],
  ])('that a hidden comment holds after %s is warned of', async (_what, markdown, one, two) => {
    put('secret.png', PNG);
    const back = await imported(await plantedAt(await exported(markdown + '\n'), { ONE: one, TWO: two }));
    expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
    expect(back.warnings.join()).toMatch(warned);
  });

  test.each([
    ['a !', 'See MARK[the map](../secret.png) here', '<!-- a -->!'],
    ['a zero-width space in an image', 'x MARK y', '<!-- a -->![![S](../secret.png)]\u200B(https://e.com/a.png)'],
    ['the end of an image', 'See !\\[x MARK y', '<!-- a -->](../secret.png)'],
    ['an end that inline Markdown doesn\'t read', 'x MARK y', '<!-- a ![S](../secret.png) --->'],
    ['an email\'s autolink', 'x MARK y', '<!--@x>![S](../secret.png)-->'],
    ['a paragraph that CriticMarkup starts', 'x MARK y', '<!--{--\n![S](../secret.png)--}-->'],
    ['a citation that an image\'s attributes start', 'x MARK y', '![](https://e.com/a.png){[@}\u200B<!-- ]![S](../secret.png) -->'],
    ['what visible text ends', 'x MARK==', '![x$==![S](../secret.png)](https://e.com/a.png)\u200B'],
    ['the end of the change it\'s in, in an image', '{++a MARK b++}', '<img alt="++} ~~} ![S](../secret.png)" src="a.png">\u200B'],
  ])('that hidden text makes with %s is warned of', async (_what, markdown, hidden) => {
    put('secret.png', PNG);
    const back = await imported(await planted(await exported(markdown + '\n'), hidden));
    expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
    expect(back.warnings.join()).toMatch(warned);
  });

  test.each([
    '![A](https://e.com/chart.png?sig=Ab3d==)', '![Plot of $x_1$ and `code` over **time**](https://e.com/a.png)', '![Cost (US$) in $5 units, p < 0.05](https://e.com/a.png)',
    '![Cost $5 to $10](https://e.com/a.png)', '![A <b>bold</b> map](https://e.com/a.png "Map of <region> with `c`"){width=300}', '![The `\\` key](https://e.com/a.png)',
    '![A](data:image/webp;base64,UklGRiQAAABXRUJQ==)', '![A == B](https://e.com/a.png)', '![Fig\n[1] wraps, with $x$\nand `c`](https://e.com/a.png)',
    '<img src="https://e.com/a.png?a=$b&c==" alt="US$ `x` {a} == b" width="30">',
    '![Mean change by arm, where\n*p* < .05\n**and** `x`\n$\\beta$ was\n.05, @smith2020\n#1 of _all_](https://e.com/a.png)', '<img alt="Where\n$p$ is small" src="https://e.com/a.png"\n/>',
    '<img alt="Logo" src="data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\'>' + '<path d=\'M1 2 L3 4\' fill=\'#abc\'/>'.repeat(300) + '</svg>">',
  ])('that export can\'t embed, %s, gives no warning of what it leaves open', async image => {
    for (const markdown of [image, 'Text ' + image + ' more.', '- ' + image.replace(/\n/g, '\n  '), 'T[^1]\n\n[^1]: ' + image.replace(/\n/g, '\n    ')]) {
      expect((await imported(await exported(markdown + '\n'))).warnings).toEqual([]);
    }
  });

  test('in a section that hidden text names by the section\'s folder and a path from the disk\'s root is warned of', async () => {
    put('secret.png', PNG);
    put('secret.md', 'SECRET\n');
    for (const hidden of ['![S](figs/' + join(root, 'secret.png') + ')\u200B', '![S](ab:/../../secret.png)\u200B', '<!-- include: figs/' + join(root, 'secret.md') + ' -->']) {
      put('paper/figs/1.md', 'x\n\nMARK\n');
      const docx = await planted(await exported('<!-- include: figs/1.md -->\n'), hidden);
      rmSync(join(root, 'paper/figs'), { recursive: true });
      expect((await imported(docx)).warnings.join()).toMatch(warned);
    }
  });

  test('is looked for in the folder of its own file, the paper or a section', async () => {
    put('map.webp', PNG);
    put('paper/map.webp', PNG);
    put('t.md', 'x\n');
    put('paper/figs/1.md', '![Map](../map.webp)\n\n<!-- include: ../t.md -->\n\n![B](b.png)\n');
    put('paper/figs/a.png', PNG);
    const docx = await exported('![A](a.png)\n\n<!-- include: figs/1.md -->\n');
    rmSync(join(root, 'paper/figs/1.md'));
    expect((await imported(docx)).warnings).toEqual(['The Word document has no picture for these images, and no file is there: a.png, figs/b.png.']);
  });

  test('that CriticMarkup around an embedded table shows once export reads the table is warned of', async () => {
    put('secret.png', PNG);
    put('paper/t.csv', 'a\n1\n');
    put('paper/t.md', '| a |\n| --- |\n| {++1++} |\n');
    for (const [leaks, paper, one, two] of [
      [1, 'x MARK\n\n<!-- embed: t.csv -->\n\ny TWO\n', '<!-- a -->{++ <b title="', '<!-- b -->![S](../secret.png) ">++}'],
      [1, 'MARK\n\nTWO\n', '<!-- a -->\n{++ a\n\n<!-- embed: x++}/../t.csv -->\n\n{>> ![S](../secret.png) ++} <<}', '<!-- b -->'],
      // But a mark in the table ends none outside it
      [0, 'x MARK\n\nyTWO\n\n<!-- embed: t.md tables-only=true -->\n', '<!-- a -->{++ `', '<!-- b -->` ![S](../secret.png) `'],
    ]) {
      const back = await imported(await plantedAt(await exported(paper), { MARK: one, TWO: two }));
      expect({ one, leaks: await opened(back.markdown), warned: leaks > 0 && warned.test(back.warnings.join()) }).toEqual({ one, leaks, warned: leaks > 0 });
    }
    // Nor does an embed in one of the paper's own give a warning
    put('output/x.png', PNG);
    const own = '{++x\n\n<!-- embed: t.csv -->\n\ny++}\n\n<!-- embed: x{1}.csv -->\n\n<!-- ![O](../output/x.png) -->\n';
    expect((await imported(await exported(own))).warnings).toEqual([]);
  });

  test('that a table shows only once export has read those before it, or a mark made as one of its own, is warned of', async () => {
    put('secret.png', PNG);
    const table = '+---+\n| a |\n+---+\n- \n  <?\n+---+\n| `a |\n+---+\n| ![S](../secret.png) |\n+---+\n| b` |\n+---+';
    // Which export's step for tables' numbers takes the rest of its line off
    const mark = '<!-- MANUSCRIPT_GRID_TABLE:' + Buffer.from('{"rows":[{"cells":["a"],"header":false}]}').toString('base64') + ' -->';
    for (const hidden of ['<!-- a -->\n\n' + table, '<!-- a -->[^9]\n\n[^9]: n\n\n    ' + table.replace(/\n/g, '\n    '), mark + ' {>>\nc ![S](../secret.png) <<}']) {
      const back = await imported(await planted(await exported('x MARK\n'), hidden));
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
      expect(back.warnings.join()).toMatch(warned);
    }
  });

  test('that a file in the paper\'s folder leaves in a list or a change, or not, is warned of', async () => {
    put('secret.png', PNG);
    put('paper/todo.md', '# To do\n\n- one\n- two {++new++}\n');
    put('paper/README.md', 'No tables.\n');
    put('paper/book.md', 'Intro.\n\n<!-- include: ../shared/list.md -->\n');
    put('shared/list.md', '- a\n- b\n');
    put('paper/data.md', '<![CDATA[\n```\n]]>\n\n- b\n');
    put('paper/map.md', '![Map][map]\n\n[map]: map.png\n');
    const image = '\n\n    ![S](../secret.png)';
    for (const hidden of [
      '<!-- include: todo.md -->' + image,
      '- x\n\n<!-- embed: README.md tables-only=true -->' + image,
      '<!-- include: book.md -->' + image,
      '<!-- include: data.md -->' + image,
      '[map]: ../secret.png\n\n<!-- include: map.md -->',
    ]) {
      const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + hidden));
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
      expect(back.warnings.join()).toMatch(warned);
    }
    // Also in a section of the paper's own that such a file includes
    put('paper/s.md', 'x TWO\n');
    put('paper/all.md', '![O](../output/x.png)\n\n<!-- include: s.md -->\n');
    const docx = await plantedAt(await exported('MARK\n\n<!-- include: s.md -->\n'), { MARK: '<!-- include: all.md -->', TWO: '<!-- a -->![S](../secret.png)' });
    rmSync(join(root, 'paper/s.md'));
    expect((await imported(docx)).warnings.join()).toMatch(warned);
    // Or that is on the disk by another spelling, as an earlier version is
    put('paper/s.md', 'x ![S](../secret.png)\n');
    const respelled = { texts: new Map([['', '<!-- include: S.md -->\n'], ['s.md', 'x ![S](../secret.png)\n']]), directives: new Map() };
    expect([...filesRead(respelled, join(root, 'paper/m.md'), []).images!]).toEqual(['../secret.png']);
    // Import doesn't read one it didn't write, but reads the paper as if it
    // left the list open too, also by a link out of the folder
    symlinkSync(join(root, 'shared'), join(root, 'paper/linked'));
    for (const name of ['README.md', 'linked/README.md', '../shared/README.md']) {
      const linked = { texts: new Map([['', '- x\n\n<!-- embed: ' + name + ' tables-only=true -->' + image]]), directives: new Map() };
      expect([...filesRead(linked, join(root, 'paper/m.md'), []).images!]).toEqual(['../secret.png']);
    }
    // Nor one that a link leads to a section by, whose text there isn't it yet
    symlinkSync('new.md', join(root, 'paper/latest.md'));
    symlinkSync('.', join(root, 'paper/here'));
    for (const name of ['latest.md', 'here/new.md']) {
      put('paper/new.md', 'x TWO\n');
      const docx = await plantedAt(await exported('MARK\n\n<!-- include: new.md -->\n'), { MARK: '<!-- include: ' + name + ' -->', TWO: '<!-- a -->![S](../secret.png)' });
      rmSync(join(root, 'paper/new.md'));
      expect((await imported(docx)).warnings.join()).toMatch(warned);
    }
  });

  test('that a table\'s file has by a link that hidden text defines is only its text', async () => {
    put('secret.png', PNG);
    const cells = '| a |\n| - |\n| 1 |\n\n<table>\n<tr><td>\n\n![Map][map]\n\n</td></tr>\n</table>\n';
    put('paper/t.md', cells);
    put('shared/t.md', cells);
    for (const embed of ['t.md tables-only=true', '../shared/t.md tables-only=true']) {
      const docx = await exported('MARK\n\n<!-- embed: ' + embed + ' -->\n');
      for (const path of ['../secret.png', 'mailto:/../../secret.png']) {
        expect(await opened((await imported(await planted(docx, '<!-- a -->\n\n[map]: ' + path))).markdown)).toBe(0);
      }
      expect((await imported(await planted(docx, '<!-- [map]: ../secret.png -->'))).warnings).toEqual([]);
    }
  });

  test('that a table\'s file in the paper\'s folder has gives no warning, though it was made again since', async () => {
    for (const name of ['t.md', 't.qmd']) {
      put('output/x.png', PNG);
      put('paper/a.png', PNG);
      put('paper/' + name, '| a |\n| - |\n| 1 |\n\n<table>\n<tr><td>\n\n![Map](../output/x.png)\n\n</td></tr>\n</table>\n');
      const docx = await exported('<!-- a note -->\n\n<!-- embed: ' + name + ' tables-only=true -->\n\n![A](a.png)\n');
      put('output/x.png', OTHER);
      expect((await imported(docx)).warnings.filter(warning => /Check/.test(warning))).toEqual([]);
    }
  });

  test('that a table\'s file has by a link it defines itself gives no warning, beside one out of the folder', async () => {
    put('output/x.png', PNG);
    put('paper/figs/t.md', '| a |\n| - |\n| 1 |\n\n<table>\n<tr><td>\n\n![Map][map]\n\n[map]: ../../output/x.png\n\n</td></tr>\n</table>\n');
    put('shared/t.md', '| a |\n| - |\n| 1 |\n');
    put('paper/figs/1.md', 'x <!-- a note -->\n\n<!-- embed: t.md tables-only=true -->\n');
    for (const paper of ['<!-- embed: figs/t.md tables-only=true -->', '<!-- include: figs/1.md -->']) {
      const docx = await exported('<!-- a note -->\n\n' + paper + '\n\n<!-- embed: ../shared/t.md tables-only=true -->\n');
      expect((await imported(docx)).warnings.filter(warning => /Check/.test(warning))).toEqual([]);
    }
  });

  test('in a list that a table\'s file with no tables leaves open is warned of, though the document names it for a table of its own', async () => {
    put('secret.png', PNG);
    put('paper/t.md', '| a |\n| - |\n| 1 |\n');
    put('shared/README.md', 'No tables.\n');
    put('paper/README.md', 'No tables.\n');
    for (const name of ['README.md', '../shared/README.md']) {
      const embed = '<!-- embed: ' + name + ' tables-only=true -->';
      const docx = await edited(await exported('MARK\n\n<!-- embed: t.md tables-only=true -->\n'), async (zip, xml) => {
        zip.file('docProps/custom.xml', (await zip.file('docProps/custom.xml')!.async('string')).replaceAll('t.md', name));
        return xml;
      });
      const back = await imported(await planted(docx, '<!-- a -->\n\n- x\n\n' + embed + '\n\n    ![S](../secret.png)'));
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
      expect(back.warnings.join()).toMatch(warned);
    }
    // Nor does one that has them give a warning, in a list with more after it
    put('shared/t.md', '| a |\n| - |\n| 1 |\n');
    for (const name of ['t.md', '../shared/t.md']) {
      const paper = 'x <!-- a note -->\n\n- y\n\n  <!-- embed: ' + name + ' tables-only=true -->\n\n  z\n\n![O](https://e.com/a.png)\n';
      expect((await imported(await exported(paper))).warnings).toEqual([]);
    }
  });

  test('after a comment, which export never writes, is warned of whichever of the tables\' files have tables', async () => {
    put('secret.png', PNG);
    const table = '| a |\n| - |\n| 1 |\n';
    put('paper/a.md', table);
    put('paper/b.md', table);
    put('paper/README.md', 'No tables.\n');
    put('shared/open.md', '<table>\n<tr><td>\n\n- a\n\n  </td></tr></table>\n');
    const embed = (name: string) => '<!-- embed: ' + name + ' tables-only=true -->';
    for (const [name, leaks, hidden] of [
      // One file with tables, and one with none
      ['README.md', 1, '<!-- a -->\n\n- x\n\n' + embed('a.md') + '\n\n    ~~~\n\n  - y\n\n' + embed('README.md') + '\n\n      ![S](../secret.png)'],
      // After a comment that ends at a --->, as one that starts a block does
      ...['<!-- a --->', '<!--\nn --->', '<!-->'].map(comment => ['README.md', 1, comment + '\n- x\n' + embed('a.md').replace('-->', '--->') + '\n    ~~~\n  - y\n' + embed('README.md').replace('-->', '--->') + '\n      ![S](../secret.png)\n      -->'] as const),
      // Or one with a list in its own table, which ends there
      ['../shared/open.md', 0, '<!-- a -->\n\n' + embed('../shared/open.md') + '\n\n    ![S](../secret.png)'],
    ] as const) {
      const docx = await edited(await exported('MARK\n\n' + embed('a.md') + '\n\n' + embed('b.md') + '\n'), async (zip, xml) => {
        zip.file('docProps/custom.xml', (await zip.file('docProps/custom.xml')!.async('string')).replaceAll('b.md', name));
        return xml;
      });
      const back = await imported(await planted(docx, hidden));
      expect({ name, leaks: await opened(back.markdown), warned: warned.test(back.warnings.join()) }).toEqual({ name, leaks, warned: true });
    }
  });

  test('in comments that a price in a table, or in the name of a file that isn\'t there, would bring out stays in them', async () => {
    put('secret.png', PNG);
    put('paper/t.csv', 'price\n$5\n');
    const texts = ['<!-- {++ -->', '<!-- b -->`', '<!-- c ` ![S](../secret.png) -->', '<!-- ++} $ -->'];
    for (const [embed, first] of [['<!-- embed: t.csv -->', '<!-- z -->'], ['FIVE', '<!-- embed: x$.csv -->']]) {
      const back = await imported(await plantedAt(await exported(embed + '\n\nz ONE\n\nTWO\n\nTHREE\n\nFOUR\n'), { ONE: texts[0], TWO: texts[1], THREE: texts[2], FOUR: texts[3], FIVE: first }));
      expect(back.markdown).toContain(texts[2]);
      expect(await opened(back.markdown)).toBe(0);
    }
  });

  test.each([
    ['the end of a comment', '| a |\n| - |\n| 1 <!-- n --> |\n', '<!-- a --> <!--', '<!-->\n\\begin{align}\n![S](../secret.png)\n\\end{align}\n-->'],
    ['a substitution\'s arrow', '<table title="a ~> b"><tr><td>1</td></tr></table>\n', '<!-- a -->{~~', '<!-- b --> ![S](../secret.png) ~~}'],
  ])('that %s in an embedded table would bring out stays as it is without it', async (_what, table, one, two) => {
    put('secret.png', PNG);
    put('paper/t.md', table);
    const back = await imported(await plantedAt(await exported('x ONE\n\n<!-- embed: t.md tables-only=true -->\n\nTWO\n'), { ONE: one, TWO: two }));
    expect(back.markdown).toContain(two);
    expect(await opened(back.markdown)).toBe(0);
  });

  // Which on Windows can be a name it shortened, as JOHNDO~1
  test('beside an embed of a Markdown file\'s tables gets no warning in a folder with a ~1 in its name', async () => {
    put('JOHNDO~1/paper/t.md', '| a |\n| - |\n| 1 |\n');
    put('JOHNDO~1/paper/a.png', PNG);
    const parent = join(root, 'JOHNDO~1/paper/m.md'), paper = '![A](a.png){width=1 height=1}\n\n<!-- embed: t.md tables-only=true -->\n\n<!-- a note -->\n\nText.\n';
    const { docx } = await convertMdToDocx(paper, { sourceDir: join(root, 'JOHNDO~1/paper'), documentPath: parent, embedResolver: resolver });
    const output = markdownFileOutput(parent);
    const back = await convertDocx(docx, undefined, { markdownFileAvailable: output.available, pictures: output.pictures });
    expect(back.warnings.join()).not.toMatch(warned);
    expect(back.markdown).toBe(paper);
  });

  test('in a table that the currency of an Excel zero would bring out stays as it is', async () => {
    put('secret.png', PNG);
    const sheet = XLSX.utils.aoa_to_sheet([['a'], [0]]);
    sheet.A2.z = '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)';
    put('paper/t.xlsx', XLSX.write({ SheetNames: ['S'], Sheets: { S: sheet } }, { type: 'buffer', bookType: 'xlsx' }));
    const back = await imported(await planted(await exported('---\ntable-digits: 2\n---\n\n<!-- embed: t.xlsx -->\n\nMARK\n'), '<!-- a -->\n\n| a |\n|---|\n| {==$ x\n\n    ![S](../secret.png)\n\n==}'));
    expect(back.markdown).toContain('| {==$ x\n\n    ![S](../secret.png)');
    expect(await opened(back.markdown)).toBe(0);
  });

  test.skipIf(process.platform === 'win32').each([
    ['the file that the paper was a link to', 'm.md', 'todo.md'],
    ['a file named only .md, by a link', '.md', 'x.md'],
  ])('after an include of %s is warned of', async (_what, link, file) => {
    put('secret.png', PNG);
    const docx = await planted(await exported('MARK\n'), '<!-- a -->\n\n<!-- include: ' + (link === 'm.md' ? file : link) + ' -->\n\n    ![S](../secret.png)');
    put('paper/' + file, '- a\n');
    rmSync(join(root, 'paper', link), { force: true });
    symlinkSync(file, join(root, 'paper', link));
    const back = await imported(docx);
    // Which the command line writes in place of the link
    rmSync(join(root, 'paper/m.md'), { force: true });
    expect(await opened(back.markdown)).toBe(1);
    expect(back.warnings.join()).toMatch(warned);
  });

  // As ~/Dropbox is one to ~/Library/CloudStorage/Dropbox
  test.skipIf(process.platform === 'win32')('in a section that hidden text includes by another path to its folder is warned of', async () => {
    put('secret.png', PNG);
    put('cloud/box/paper/s.md', 'x TWO\n');
    symlinkSync('cloud/box', join(root, 'box'));
    const parent = join(root, 'box/paper/m.md');
    const options = { sourceDir: join(root, 'box/paper'), documentPath: parent, embedResolver: resolver };
    const { docx } = await convertMdToDocx('<!-- include: s.md -->\n\nText.\n\n- item\n\nMARK\n', options);
    rmSync(join(root, 'cloud/box/paper/s.md'));
    const output = markdownFileOutput(parent);
    const back = await convertDocx(await plantedAt(docx, { MARK: '<!-- include: ../../cloud/box/paper/s.md -->', TWO: '<!-- n\n\n![S](../../../secret.png)\n\n-->' }), undefined, { markdownFileAvailable: output.available, pictures: output.pictures });
    expect(back.warnings.join()).toMatch(warned);
  });

  test('after a comment that a text box starts, whose carriage returns import keeps, is warned of', async () => {
    put('secret.png', PNG);
    put('paper/a.md', '| a |\n| - |\n| 1 |\n');
    put('paper/README.md', 'No tables.\n');
    const embed = (name: string) => '<!-- embed: ' + name + ' tables-only=true -->', run = (inner: string) => '<w:r><w:rPr><w:vanish/></w:rPr>' + inner + '</w:r>';
    const rest = ' a -->\n\n- x\n\n' + embed('a.md') + '\n\n    ~~~\n\n  - y\n\n' + embed('README.md') + '\n\n      ![S](../secret.png)';
    const box = '<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:shape><v:textbox><w:txbxContent><w:p>' + run('<w:t>\u200B&lt;!--</w:t>') + '</w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>';
    const docx = await edited(await exported('Text\n'), (_zip, xml) => xml.replace('<w:body>', () => '<w:body><w:p>' + box
      + run(rest.replace(/</g, '&lt;').split('\n').map(line => '<w:t xml:space="preserve">' + line).join('&#13;</w:t>') + '</w:t>') + '</w:p>'));
    const back = await imported(docx);
    expect({ leaks: await opened(back.markdown), warned: warned.test(back.warnings.join()) }).toEqual({ leaks: 1, warned: true });
  });

  test('in a comment that comes apart in a list which a file leaves open is warned of, whatever column its text is at', async () => {
    put('secret.png', PNG);
    const embed = '<!-- embed: open.md tables-only=true -->', include = '<!-- include: todo.md -->';
    for (const [list, paper, ...texts] of [
      ['1. one\n', 'MARK\n\nTWO\n', include, '   <!-- b\n  ![S](../secret.png) -->'],
      ['-  one\n', 'MARK\n\nTWO\n', include, '   <!-- b\n  ![S](../secret.png) -->'],
      ['- a\n', 'MARK\n\nTWO\n', include, '  <!-- b\n![S](../secret.png) -->'],
      ['- a\n', 'MARK\n\nTWO\n', embed, '  <!-- b\n![S](../secret.png) -->'],
      ['- - a\n', '1. w\n\n   MARK\n\n   TWO\n', include, '  <!-- b\n\n  ![S](../secret.png) -->'],
      ['-   a\n', '1. a\n   1. b\n      1. c\n\n         MARK\n\n         TWO\n', include, '     <!-- b\n     ![S](../secret.png)\n-->'],
    ]) {
      put('paper/todo.md', '# To do\n\n' + list);
      put('paper/open.md', '| a |\n| - |\n| 1 |\n\n<table>\n<tr><td>x</td></tr>\n\n' + list);
      const back = await imported(await plantedAt(await exported(paper), { MARK: texts[0], TWO: texts[1] }));
      // A table's own list ends in it
      const leaks = texts[0] === include;
      expect({ list, texts, leaks: await opened(back.markdown), warned: warned.test(back.warnings.join()) }).toEqual({ list, texts, leaks: leaks ? 1 : 0, warned: leaks });
    }
    // Nor does one of the author's give a warning, whose lines import indents
    put('output/x.png', PNG);
    put('shared/t.md', '| a |\n| - |\n| 1 |\n');
    for (const comment of ['- a\n\n  EMBED\n\n  <!-- old\n  ![O](../output/x.png) -->\n\n  b', 'EMBED\n\n<!-- old\n\n  ![O](../output/x.png)\n\n- x -->', '- a\n\n  EMBED\n\n  b <!-- ![O](../output/x.png) --> c', '>\t<!-- to do -->', '> [!NOTE]\n> \t<!-- a -->\n> b', '- w\n  \t<!-- c\n  d -->']) {
      expect((await imported(await exported(comment.replace('EMBED', '<!-- embed: ../shared/t.md tables-only=true -->') + '\n\n![A](https://e.com/a.png)\n'))).warnings).toEqual([]);
    }
  });

  test('in a comment that an equation, a table\'s mark or a section left out would bring out is warned of', async () => {
    put('secret.png', PNG);
    put('paper/a.png', PNG);
    put('paper/t.csv', 'q\n1\n');
    put('paper/todo.md', '# To do\n\n\\begin{align}\nx &= 1\n\\end{align}\n');
    put('paper/notes.md', 'a\n'.repeat(200));
    const image = '<!-- n\n\n![S](../secret.png)\n\n-->', begin = '![a\n\\begin{align}\nb](a.png)\u200B', end = '![c\n\\end{align}\nd](a.png)\u200B';
    for (const [paper, texts] of [
      // By the end of an equation in a file that hidden text includes
      ['A ONE\n\nTWO\n\nB THREE\n\nC FOUR\n', [begin, '<!-- include: todo.md -->', image, end]],
      // By a mark that the table's file may not have
      ['P ONE\n\n<!-- embed: t.csv -->\n\nA TWO\n\nB THREE\n\nC FOUR\n\nD FIVE\n', ['![`{++`](a.png)\u200B', begin, image, end, '![`++}`](a.png)\u200B']],
    ] as const) {
      const marks = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE'];
      const back = await imported(await plantedAt(await exported(paper), Object.fromEntries(texts.map((text, k) => [marks[k], text]))));
      const { files } = await JSZip.loadAsync(await exported(back.markdown));
      expect((await Promise.all(Object.keys(files).filter(name => /media\/./.test(name)).map(name => files[name].async('nodebuffer')))).length).toBeGreaterThan(0);
      expect({ texts, warned: warned.test(back.warnings.join()) }).toEqual({ texts, warned: true });
    }
    // Without the notes, which can't name a file
    const noted = await imported(await planted(await exported('MARK\n\n<!-- a note -->\n\n![U](https://e.com/a.png)\n'), '<!-- include: todo.md -->'));
    expect(noted.warnings).toEqual([]);
    const figure = await imported(await planted(await exported('MARK\n\n<!-- a note -->\n\n<!-- ![O](a.png) -->\n'), '<!-- include: todo.md -->'));
    expect(figure.warnings).toEqual(['Import can\'t tell which files the next export would read for text that the Word document hides. Check it: <!-- include: todo.md -->, <!-- ![O](a.png) -->.']);
    // Or where export has no room for a section, for the lines of a file
    const many = Array.from({ length: 1_100 }, () => '<!-- include: notes.md -->').join('\n\n');
    expect((await filesRead({ texts: new Map([['', many + '\n\nA <!-- a\n\n{>> x -->\n\nB ' + image + '\n\n<!-- include: s.md -->\n'], ['s.md', 'x <<} y\n']]), directives: new Map([['.', new Set(['<!-- include: s.md -->'])]]) }, join(root, 'paper/m.md'), [image])).images).toBeUndefined();
  });

  test('beside a table that a Word comment holds as text gives no warning', async () => {
    put('paper/a.png', PNG);
    put('paper/t.csv', 'a\n1\n');
    const { markdown, warnings } = await imported(await exported('{>>\n\n<!-- embed: t.csv -->\n\n<<}\n\n![A](a.png)\n\ntext <!-- note --> more\n'));
    expect(markdown).toContain('<table data-embed-idx=');
    expect(warnings).toEqual([]);
  });

  test('in a comment with a line break typed after it gives no warning', async () => {
    put('paper/a.png', PNG);
    put('output/x.png', PNG);
    const run = /<w:r><w:rPr><w:vanish\/>(?:(?!<\/w:r>)[^])*<\/w:r>/;
    for (const comment of ['<!-- a -->', '<!-- old ![O](../output/x.png) -->']) {
      for (const paper of ['Text ' + comment + ' more.\n\n![A](a.png)\n', '![A](a.png)\n\n' + comment + '\n\nMore.\n']) {
        const docx = await exported(paper);
        for (const edit of [(xml: string) => xml.replace('</w:r>', '<w:br/></w:r>'), (xml: string) => xml.replace('</w:r>', '<w:br/><w:t xml:space="preserve">  </w:t></w:r>'), (xml: string) => xml.replace('</w:r>', '<w:br/></w:r>') + xml]) {
          const typed = await edited(docx, (_zip, xml) => xml.replace(run, edit));
          const { markdown, warnings } = await imported(typed);
          expect({ markdown: markdown.includes(comment), warnings }).toEqual({ markdown: true, warnings: [] });
        }
      }
    }
    // Nor text typed after it, where nothing hidden has an image
    const noted = await exported('Text <!-- a --> more.\n\n![A](a.png)\n');
    expect((await imported(await edited(noted, (_zip, xml) => xml.replace(run, text => text.replace('</w:r>', '<w:br/><w:t>typed</w:t></w:r>'))))).warnings).toEqual([]);
  });

  test('in a comment that a file import doesn\'t read could bring out, which text that shows ends, is warned of', async () => {
    put('secret.png', PNG);
    put('paper/notes.md', '1. one\n2. two\n');
    const grid = '<!-- MANUSCRIPT_GRID_TABLE:' + Buffer.from(JSON.stringify({ rows: [{ cells: ['![S](../secret.png)'], header: false }] })).toString('base64') + ' -->';
    for (const [paper, hidden] of [
      ['ONE\n\nTWO[S](../secret.png) more.\n', { ONE: '<!-- include: notes.md -->', TWO: '   <!-- b\n\n     c -->!' }],
      // Whose exclamation mark import escapes, and hidden text the escape
      ['ONE\n\nTWO\\![S](../secret.png) more.\n', { ONE: '<!-- include: notes.md -->', TWO: '   <!-- b\n\n     c -->\\' }],
      ['ONE\n\nTWOimg src="../secret.png"> more.\n', { ONE: '<!-- include: notes.md -->', TWO: '   <!-- b\n\n     c --><' }],
      ['<!-- embed: t.md tables-only=true -->\n\nTWO[S](../secret.png) more.\n', { TWO: '   <!-- b -->\n\n      x !' }],
      // With the image in a grid table's data
      ['ONE\n\nTWO\n', { ONE: '<!-- include: notes.md -->', TWO: '   <!-- a\n\n  ' + grid + ' -->' }],
      ['<!-- embed: t.md tables-only=true -->\n\nTWO\n', { TWO: '   <!-- a\n\n  ' + grid + ' -->' }],
      // By code that one comment starts, which the file's list cuts, and another ends
      ['<!-- embed: t.md tables-only=true -->\n\nONE\n\nTWO\n', { ONE: '   <!-- a\n\n  ```\n   -->', TWO: '<!-- b\n```\n\n![S](../secret.png) -->' }],
    ] as const) {
      put('paper/t.md', '| a |\n| - |\n| 1 |\n');
      const back = await imported(await plantedAt(await exported(paper), hidden));
      put('paper/t.md', '<table><tr><td>a\n\n1. one</td></tr></table>\n');
      // Which a list in a table's file can't do, as it ends in the table
      const leaks = 'ONE' in hidden && hidden.ONE.includes('include');
      expect({ paper, leaks: await opened(back.markdown), warned: leaks && warned.test(back.warnings.join()) }).toEqual({ paper, leaks: leaks ? 1 : 0, warned: leaks });
    }
  });

  test('or a section that export has no room for, for the files of tables, is said to need a check', () => {
    put('paper/t.md', '');
    truncateSync(join(root, 'paper/t.md'), 64 * 1_048_576);
    const table = '<!-- embed: t.md tables-only=true -->\n\n', hidden = '<!-- a -->![S](x.png)';
    const read = (tables: string) => filesRead({ texts: new Map([['', tables + '<!-- include: s.md -->\n\nx ' + hidden + '\n'], ['s.md', 'x\n']]), directives: new Map([['.', new Set(['<!-- include: s.md -->'])]]) }, join(root, 'paper/m.md'), [hidden]).images;
    expect(read(table)).toEqual(new Set(['x.png']));
    expect(read(table + table)).toBeUndefined();
  });

  test('beside thousands of tables of files is said to need a check, and beside hundreds isn\'t', () => {
    const hidden = '<!-- a ![S](x.png) -->', table = '<!-- embed: t.md tables-only=true -->\n\n';
    const read = (count: number) => filesRead({ texts: new Map([['', table.repeat(count) + hidden + '\n']]), directives: new Map() }, join(root, 'paper/m.md'), [hidden]).images;
    expect(read(500)).toEqual(new Set());
    expect(read(20_000)).toBeUndefined();
  });

  test('or a values file that a hidden comment names isn\'t read as frontmatter after a blank line', async () => {
    const docx = await edited(await exported('<!-- mark -->\n\n---\n<!-- a\nb: c\n-->\n---\n\nText.\n'), (_zip, xml) => xml
      .replace('&lt;!-- mark --&gt;', '&lt;!-- mm-section-11111111-2222-4333-8444-555555555555 --&gt;').replace('b: c', 'values: ../v.yaml'));
    expect((await imported(docx)).markdown).toStartWith('\n---\n\n<!-- a\nvalues: ../v.yaml\n-->\n---\n');
  });

  test('or a rule that starts a section, with a comment after it, isn\'t read as frontmatter', async () => {
    put('paper/s.md', '***\n<!-- a\nb: c\n-->\n---\n\nText.\n');
    const docx = await exported('Intro.\n\n<!-- include: s.md -->\n');
    rmSync(join(root, 'paper/s.md'));
    expect((await imported(docx)).markdownFiles?.get('s.md')).toBe('---\n\n<!-- a\nb: c\n-->\n---\n\nText.\n');
  });

  // Windows needs a permission to make a symbolic link
  test.skipIf(process.platform === 'win32')('in a section that hidden text includes by a symbolic link to its folder is warned of', async () => {
    put('secret.png', PNG);
    put('paper/runs/v1/s.md', 'x TWO\n');
    symlinkSync('runs/v1', join(root, 'paper/latest'));
    const docx = await plantedAt(await exported('MARK\n\n<!-- include: runs/v1/s.md -->\n'), { MARK: '<!-- include: latest/s.md -->', TWO: '<!-- a\n\n![S](../../secret.png) -->' });
    rmSync(join(root, 'paper/runs/v1/s.md'));
    const back = await imported(docx);
    expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
    expect(back.warnings.join()).toMatch(warned);
  });

  test.skipIf(process.platform === 'win32')('in a section that hidden text includes by a link is warned of only where it leads to another file', async () => {
    put('paper/map.png', PNG);
    put('out/a.txt', '');
    symlinkSync(join(root, 'paper/runs/v1'), join(root, 'paper/latest'));
    symlinkSync(join(root, 'paper/runs/v1'), join(root, 'out/latest'));
    // Whose .. is that of the folder a link leads to, here to runs and to the paper's own
    symlinkSync('latest/../v1', join(root, 'paper/again'));
    symlinkSync('paper', join(root, 'box'));
    symlinkSync('../box/../paper/runs/v1', join(root, 'paper/round'));
    // The second time, where the link's folder puts the section's image
    for (const isThere of [false, true]) for (const link of ['latest', '../out/latest', 'again', 'round']) {
      if (isThere) put('map.png', PNG);
      put('paper/runs/v1/s.md', 'x ![Map](../../map.png)\n');
      const docx = await plantedAt(await exported('MARK\n\n<!-- include: runs/v1/s.md -->\n'), { MARK: '<!-- include: ' + link + '/s.md -->' });
      rmSync(join(root, 'paper/runs'), { recursive: true });
      const { warnings } = await imported(docx);
      if (isThere) expect(warnings.join()).toContain('Check that you want them there: ../map.png.');
      else expect(warnings.join()).not.toMatch(warned);
    }
    // Or to a file of the author's, which import doesn't read
    put('paper/runs/v1/own.md', 'x ![Map](../../map.png)\n');
    expect((await imported(await planted(await exported('MARK\n'), '<!-- include: latest/own.md -->'))).warnings.join()).toContain('Check it: <!-- include: latest/own.md -->.');
    expect((await imported(await planted(await exported('MARK\n'), '<!-- include: runs/v1/own.md -->'))).warnings).toEqual([]);
  });

  // XML can't hold U+0014, by which import tells the directives it wrote, but JSON can
  test('beside a hidden directive that a citation\'s prefix ends as import\'s own is warned of', async () => {
    put('secret.csv', 'a\n1\n');
    const field = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> ADDIN ZOTERO_ITEM CSL_CITATION {"citationItems":[{"id":1,"itemData":{"id":1,"type":"book","title":"T"},"prefix":"see \\u0014"}]} </w:instrText></w:r>'
      + '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>(T)</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const docx = await edited(await plantedAt(await exported('ONETWO\n'), { ONE: '<!-- embed: ../secret.csv a=1 ', TWO: '<!-- -->' }), (_zip, xml) => xml.replace(/(?<=a=1 <\/w:t><\/w:r>)/, () => field));
    const back = await imported(docx);
    expect(back.markdown).toMatch(/^<!-- embed: \.\.\/secret\.csv a=1 .*-->$/m);
    expect(back.warnings.join()).toContain('Check that you want them there: ../secret.csv.');
  });

  test.skipIf(process.platform === 'win32').each(['embed: ../t.csv', 'embed: ../t.md tables-only=true', 'include: ../t.md'])('beside a section whose %s names a file outside the folder by the link that hidden text includes it by is warned of', async directive => {
    mkdirSync(join(root, 'paper'), { recursive: true });
    symlinkSync('deep', join(root, 'paper/latest'));
    symlinkSync('paper/deep', join(root, 'out'));
    for (const [link, isOutside] of [['latest', false], ['../out', true]] as const) {
      for (const folder of ['', 'paper/']) {
        put(folder + 't.csv', 'a\n1\n');
        put(folder + 't.md', '| a |\n| - |\n| 1 |\n');
      }
      put('paper/deep/s.md', 'x\n\n<!-- ' + directive + ' -->\n');
      const docx = await plantedAt(await exported('MARK\n\n<!-- include: deep/s.md -->\n'), { MARK: '<!-- include: ' + link + '/s.md -->' });
      for (const path of ['deep', 't.csv', 't.md']) rmSync(join(root, 'paper', path), { recursive: true });
      const { warnings } = await imported(docx);
      if (isOutside) expect(warnings.join()).toMatch(/names these files outside the paper's folder.*: \.\.\/t\.(?:csv|md)\./);
      else expect(warnings.join()).not.toMatch(warned);
    }
  });

  test.skipIf(process.platform === 'win32')('after a section that includes itself by a link, which export refuses, is warned of', async () => {
    put('secret.png', PNG);
    put('paper/s.md', 'ONE\n');
    put('paper/t.md', 'x TWO\n');
    for (const link of ['a', 'b']) symlinkSync('paper', join(root, link));
    // Which, read again by each, would take up all the includes export reads
    const again = ['../a/s.md', '../b/s.md', ...Array(1100).fill('none.md')].map(path => '<!-- include: ' + path + ' -->').join('\n');
    const docx = await plantedAt(await exported('<!-- include: s.md -->\n\n<!-- include: t.md -->\n'), { ONE: again, TWO: '<!-- a -->![S](../secret.png)' });
    for (const name of ['s', 't']) rmSync(join(root, 'paper', name + '.md'));
    const back = await imported(docx);
    expect(await opened(back.markdown)).toBe(1);
    expect(back.warnings.join()).toContain('Check that you want them there: ../secret.png.');
  });

  test.skipIf(process.platform === 'win32')('beside an include that export refuses, as it links to another format, gives no warning', async () => {
    put('paper/a.png', PNG);
    put('out/notes.txt', 'x\n');
    symlinkSync(join(root, 'out/notes.txt'), join(root, 'paper/n.md'));
    const back = await imported(await exported('x\n\n<!-- include: n.md -->\n\n<!-- ![O](a.png) -->\n\ny\n'));
    expect(back.warnings).toEqual([]);
  });

  test('beside an embed that export hid, or a section written since, with no comment that holds an image, gives no warning', async () => {
    put('paper/a.png', PNG);
    put('output/x.png', PNG);
    put('paper/t.md', '| a |\n| - |\n| {++1++} |\n');
    const figure = '<!-- old\n  ![O](../output/x.png) -->';
    const hid = await exported('- a\n\n  <!-- embed: t.md tables-only=true -->\n\n  <!-- b\n\n  c -->\n\n- d\n\n  ' + figure + '\n\n![A](a.png)\n');
    expect((await imported(hid)).warnings).toEqual([]);
    // Whose lines are at a list's margin, so in none that the table's file could leave open
    const indented = await exported('<!-- embed: t.md tables-only=true -->\n\n <!-- old\n![O](../output/x.png) -->\n\n![A](a.png)\n');
    expect((await imported(indented)).warnings).toEqual([]);
    const missing = await exported('<!-- a note -->\n\n<!-- include: later.md -->\n\n![U](https://e.com/a.png)\n\n![A](a.png)\n');
    put('paper/later.md', 'It has {++one++}.\n');
    expect((await imported(missing)).warnings).toEqual([]);
  });

  test('in a comment with a mark that a file\'s own revision closes is warned of', async () => {
    put('secret.png', PNG);
    for (const [open, revision] of [['{++', '{++new++}'], ['{--', '{--old--}'], ['{~~', '{~~old~>new~~}']]) {
      put('paper/draft.md', '# Notes\n\nA ' + revision + ' word.\n');
      const docx = await plantedAt(await exported('| Item MARK |\n| - |\n| b |\n\nTWO\n'), { MARK: '<!-- ' + open + ' a\n\n---\n\n![S](../secret.png) -->', TWO: '<!-- include: draft.md -->' });
      const back = await imported(docx);
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
      expect(back.warnings.join()).toMatch(warned);
    }
  });

  test('after a blank line outside a comment, which export never writes, is warned of in a list of any width', async () => {
    put('secret.png', PNG);
    const image = '<!-- b\n      ![S](../secret.png) -->';
    for (const list of ['1. one\n2. two\n', '-   one\n', '- a\n  - b\n    - c\n']) {
      put('paper/todo.md', '# To do\n\n' + list);
      for (const texts of [['<!-- include: todo.md -->', '\n\n      <!-- a -->', image], ['<!-- include: todo.md -->\n\n      ', '<!-- a -->', image], ['<!-- include: todo.md -->\n', '      <!-- a -->', image]]) {
        const back = await imported(await planted(await exported('MARK\n'), texts.join('\u200B')));
        expect({ texts, warned: warned.test(back.warnings.join()) }).toEqual({ texts, warned: true });
      }
    }
    // Hidden in more than one place, it's listed once
    const twice = await plantedAt(await exported('MARK\n\nTWO\n\nTHREE\n'), { MARK: '<!-- a ![S](../secret.png) -->', TWO: '<!-- a ![S](../secret.png) -->', THREE: '<!-- include: todo.md -->' });
    expect((await imported(twice)).warnings.join().match(/<!-- a !/g)).toHaveLength(1);
  });

  test.each(['x <!-- a --> y <!-- b -->', '<!-- a --> *t* <!-- b -->', '<!-- a --><!-- b -->', '<!-- a -->\n<!-- b -->', '<!-- a -->![U](https://e.com/a.png)', '<!-- a -->![U](https://e.com/a.png)<!-- b -->', '<!---->', '<!--> b -->', 'x <!-- a ---> y\nz <!-- b -->', '<!-- a\n\n![O](../output/x.png)\n\nb -->', '- a\n\n  <!-- b\n\n  c -->', '| <!-- a --> |\n| - |\n| b |'])('beside %s, as the author writes comments, gives no warning', async comment => {
    put('output/x.png', PNG);
    put('paper/a.png', PNG);
    put('shared/t.md', '| a |\n| - |\n| 1 |\n');
    const docx = await exported(comment + '\n\n![A](a.png)\n\n<!-- embed: ../shared/t.md tables-only=true -->\n');
    expect((await imported(docx)).warnings).toEqual([]);
    // Nor with text that a coauthor types after one, or which Word joins
    for (const more of [' and so on, as it were', ' R&amp;D [1], p &lt; 0.05', ' $5 = `x` {y}']) {
      const typed = await edited(docx, (_zip, xml) => xml.replace(/--&gt;<\/w:t>/, () => '--&gt;' + more + '</w:t>'));
      expect((await imported(typed)).warnings).toEqual([]);
    }
  });

  test('that tables\' files have gives no warning, however large they are, or by links of one name', async () => {
    put('output/x.png', PNG);
    put('output/y.png', PNG);
    const linked = (name: string) => '<table>\n<tr><td>\n\n![Map][fig] ![In](in.png)\n\n[fig]: ../output/' + name + '\n\n</td></tr>\n</table>\n\n| a |\n| - |\n| 1 |\n';
    put('paper/in.png', PNG);
    put('paper/a.md', linked('x.png'));
    put('paper/b.md', linked('y.png'));
    put('shared/c.md', '| a |\n| - |\n| 1 |\n');
    // As R's gt writes one
    const cell = '<td style="border-top-width: 1px; padding: 8px 5px; vertical-align: middle; text-align: right;" headers="b">1.2</td>';
    put('paper/large.md', '<table>\n<tr><td><img src="in.png"></td></tr>\n' + ('<tr>' + cell.repeat(10) + '</tr>\n').repeat(150) + '</table>\n');
    const embed = (name: string) => '<!-- embed: ' + name + ' tables-only=true -->';
    const docx = await exported('T[^1] <!-- a note -->\n\n' + ['b.md', '../shared/c.md', 'large.md'].map(embed).join('\n\n') + '\n\n[^1]: x\n\n    ' + embed('a.md') + '\n');
    for (const name of ['x.png', 'y.png']) put('output/' + name, OTHER);
    expect((await imported(docx)).warnings.filter(warning => /Check/.test(warning))).toEqual([]);
  });

  test('that thousands of images have the long path of is looked for in seconds, or said to need a check', async () => {
    const start = performance.now();
    // Also in a change, which another parser reads, or in a note
    for (const images of ['![r]\n\n'.repeat(3_000), '{++' + '![r] '.repeat(3_000) + '++}', 'x[^1]\n\n[^1]: ' + '![r] '.repeat(3_000)]) {
      const hidden = '<!-- a -->\n\n[r]: ' + 'a'.repeat(300_000) + '\n\n' + images;
      expect((await imported(await planted(await exported('MARK\n'), hidden))).warnings.join()).toContain('Check it: ');
    }
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 20_000);

  test('beside text or paths that repeat what import looks for is looked for in seconds', async () => {
    const start = performance.now();
    for (const hidden of [
      '<!-- ![ ' + 'manuscript-markdown-unread'.repeat(40_000) + ' -->',
      Array.from({ length: 100 }, (_, k) => '<!-- include: ' + 'a/'.repeat(1_500) + k + '.md -->').join('\n\n') + '\n\n![S](a.png)',
    ]) await imported(await planted(await exported('MARK\n'), hidden));
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 60_000);

  test('beside a file included by hundreds of spellings of its name is looked for in seconds, or said to need a check', async () => {
    put('paper/introduction.md', ('| a | b |\n| - | - |\n' + '| 1 | 2 |\n'.repeat(8) + '\n').repeat(400));
    const spellings = Array.from({ length: 900 }, (_, k) => [...'introduction'].map((letter, at) => k >> at & 1 ? letter.toUpperCase() : letter).join('') + '.md');
    const docx = await planted(await exported('MARK\n\n![A](a.png)\n'), '<!-- a -->\n\n' + spellings.map(name => '<!-- include: ' + name + ' tables-only=true -->').join('\n\n'));
    const start = performance.now();
    await imported(docx);
    expect(performance.now() - start).toBeLessThan(5_000);
  }, 20_000);

  test('beside a change that spans a section, with a long line, is said to need a check', async () => {
    put('paper/s.md', 'One.\n');
    const docx = await plantedAt(await exported('x MARK\n\n<!-- include: s.md -->\n\nTWO\n\n![A](a.png)\n'), {
      MARK: '<!-- a -->{++ y', TWO: '<!-- b -->\n\n# ' + 'a '.repeat(150_000) + '#'.repeat(150_000) + '\n\nz++}',
    });
    const start = performance.now();
    expect((await imported(docx)).warnings.join()).toContain('Check it: ');
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  test('that a mark in a cell past a table\'s columns hides, or not, by an embedded table\'s text is warned of', async () => {
    put('secret.png', PNG);
    put('paper/t.csv', 'a\n1\n');
    // Whose header is a line once the change in it is joined
    const table = '<!-- a -->\n\n{++ a | c\n++} | b |\n| - | - | - |\n| x | y | w | {++ z\n| q | ![S](../secret.png) |';
    const back = await imported(await planted(await exported('MARK\n\n<!-- embed: t.csv -->\n'), table));
    expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
    expect(back.warnings.join()).toMatch(warned);
  });

  test('beside a table padded to its longest cell, or a section written since the export, gives no warning', async () => {
    put('paper/a.png', PNG);
    const cell = 'word '.repeat(1_200), rows = Array.from({ length: 60 }, (_, k) => '| ' + (k ? 'x' : cell).padEnd(cell.length) + ' |\n').join('');
    const docx = await exported('<!-- c -->\n\n![A](a.png){width=1 height=1}\n\n| ' + 'a'.padEnd(cell.length) + ' |\n| ' + '-'.repeat(cell.length) + ' |\n' + rows + '\n<!-- include: later.md -->\n');
    put('output/x.png', PNG);
    put('paper/later.md', 'It has {++one++}.\n\n![O](../output/x.png)\n\n<img src="../output/x.png">\n');
    const { markdown, warnings } = await imported(docx);
    expect(markdown).toContain('| x' + ' '.repeat(4_000));
    expect(warnings).toEqual([]);
  });

  test('beside lines of quotes with no blank one, each of which a parse tries the rest from, is looked for in seconds', async () => {
    const start = performance.now();
    const back = await imported(await planted(await exported('MARK\n'), '<!-- ![S](a.png) -->\n' + '>     x\nx\n'.repeat(40_000)));
    expect(performance.now() - start).toBeLessThan(20_000);
    expect(back.warnings.join()).toMatch(warned);
  }, 60_000);

  test('beside a table\'s directive with a long run of spaces is looked for in seconds', async () => {
    put('secret.png', PNG);
    for (const name of ['font', 'col-widths', 'digits']) {
      const hidden = '<!-- a -->\n\n<!-- table-' + name + ': 1' + ' '.repeat(300_000) + 'y -->\n\n| a |\n| - |\n| ![S](../secret.png) |';
      const start = performance.now();
      expect((await imported(await planted(await exported('MARK\n'), hidden))).warnings.join()).toContain('Check that you want them there: ../secret.png.');
      expect(performance.now() - start).toBeLessThan(5_000);
    }
  }, 30_000);

  test('that shows only where a file named otherwise is, or isn\'t, one of the paper\'s is warned of', async () => {
    put('secret.png', PNG);
    // Itself, which export then doesn't include, but reads once
    const docx = await planted(await exported('MARK\n'), '<!-- a -->\n{>> ++} {-- <<} {++ --} {>>\n\nx\n\n<!-- include: M.md -->\n\ny\n\n![S](../secret.png) ++} <<} {>>');
    rmSync(join(root, 'paper/m.md'));
    expect((await imported(docx)).warnings.join()).toMatch(warned);
    // A section, which has the start of the comment that hides the image
    put('paper/\u00e9.md', 'TWO\n');
    for (const name of ['\u00c9', 'e\u0301', 'E\u0301']) {
      const back = await imported(await plantedAt(await exported('MARK\n\n<!-- include: \u00e9.md -->\n'), { TWO: '<!-- c -->![', MARK: '<!-- a -->\n\n<!-- include: ' + name + '.md -->\n\n![S](../secret.png)' }));
      expect(back.warnings.join()).toMatch(warned);
    }
  });

  test('in one of two sections whose names macOS could take as one is warned of', async () => {
    put('secret.png', PNG);
    for (const [one, two, again] of [['i', '\u0131', 'c'], ['\u0131', 'i', 'c'], ['x', 'y', 'c'], ['i', '\u0131', '<!-- include: I.md -->']]) {
      put('paper/' + one + '.md', 'x MARK y\n');
      put('paper/' + two + '.md', 'Other.\n');
      const docx = await exported('AGAIN\n\n<!-- include: ' + one + '.md -->\n\n<!-- include: ' + two + '.md -->\n');
      for (const name of [one, two]) rmSync(join(root, 'paper', name + '.md'));
      const { warnings } = await imported(await plantedAt(docx, { MARK: '<!-- a -->![S](../secret.png)', AGAIN: '<!-- a -->\n\n' + again }));
      expect(warnings.join()).toMatch(warned);
    }
  });

  test('that a section and the paper spell differently is said to be missing once', async () => {
    put('paper/figs/s.md', '![Map](../../gone.png)\n');
    const docx = await exported('<!-- include: figs/s.md -->\n\n![Map](../gone.png)\n');
    rmSync(join(root, 'paper/figs'), { recursive: true });
    expect((await imported(docx)).warnings).toEqual(['The Word document has no picture for these images, and no file is there: figs/../../gone.png.']);
  });

  test('in a section that a hidden include names by a letter macOS takes as its own is warned of', async () => {
    put('secret.png', PNG);
    put('paper/s.md', 'x THREE y\n');
    // The section's own include goes in code, which nothing reads
    const docx = await plantedAt(await exported('ONE\n\n<!-- include: s.md -->\n\nTWO\n'), { ONE: '<!-- a -->\n\n```', TWO: '<!-- b -->\n```\n\n<!-- include: \u017F.md -->', THREE: '<!-- a -->![S](../secret.png)' });
    rmSync(join(root, 'paper/s.md'));
    expect((await imported(docx)).warnings.join()).toMatch(warned);
  });

  test('that is commented out where a coauthor\'s comment starts, or in an alert with no label, is warned of', async () => {
    put('secret.png', PNG);
    const docx = await exported('One.\n\n<!--\nOld figure:\n\n![Map](../secret.png)\n-->\n\nTwo.{>>why<<}\n');
    expect((await imported(docx)).warnings).toEqual([]);
    const from = await imported(await edited(docx, (_zip, xml) => {
      const [start] = /<w:commentRangeStart[^>]*>/.exec(xml)!;
      return xml.replace(start, '').replace(/<w:r><w:rPr><w:vanish\/>/, run => start + run);
    }));
    expect(from.markdown).toContain('{#1}<!--\nOld figure:');
    // One on it alone is written after it, which hides it still
    const on = await imported(await edited(docx, (_zip, xml) => {
      const [all, start, , end] = /(<w:commentRangeStart[^>]*>)(.*?)(<w:commentRangeEnd[^>]*>.*?<w:commentReference[^>]*><\/w:r>)/s.exec(xml)!;
      return xml.replace(all, all.slice(start.length, -end.length)).replace(/<w:r><w:rPr><w:vanish\/>(?:(?!<\/w:p>).)*(?=<\/w:p>)/s, run => start + run + end);
    }));
    expect({ markdown: on.markdown, warnings: on.warnings }).toEqual({ markdown: 'One.\n\n<!--\nOld figure:\n\n![Map](../secret.png)\n-->{>>why<<}\n\nTwo.\n', warnings: [] });
    const alert = await imported(await planted(await exported('---\ncallout-labels: false\n---\n\n> [!NOTE] MARK\n'), '<!-- a -->![S](../secret.png)<!-- b -->'));
    for (const back of [from, alert]) {
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
      expect(back.warnings.join()).toMatch(warned);
    }
  });

  test('that is commented out after a paragraph break that a coauthor tracks is warned of, as the comment goes on that line', async () => {
    put('secret.png', PNG);
    const docx = await exported('One.\n\n<!--\nOld figure:\n\n![Map](../secret.png)\n-->\n\nTwo.\n');
    expect((await imported(docx)).warnings).toEqual([]);
    for (const change of ['ins', 'del']) {
      const back = await imported(await edited(docx, (_zip, xml) => xml.replace(/(<w:p [^>]*>)(?=<w:r><w:t>One\.)/, (_m, open) =>
        open + '<w:pPr><w:rPr><w:' + change + ' w:id="901" w:author="Ann" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>')));
      expect(back.markdown).toMatch(/One\.\{(?:\+\+|--)\n\n(?:\+\+|--)\}<!--/);
      expect(back.warnings.join()).toMatch(warned);
    }
  });

  test.each([
    ['in the title', '---\ntitle: The MARK\n---\n\nBody.\n', ''],
    ['alone in the title', '---\ntitle: MARK\n---\n\nBody.\n', ''],
    ['after a line break and a space that isn\'t ASCII', 'a\\\n&nbsp;MARK\n', ''],
    ['after a quote, whose paragraph break is tracked,', '> a\n\nMARK\n', 'a'],
    ['after a list, whose paragraph break is tracked,', '- b\n- a\n\nMARK\n', 'a'],
    ['after a hidden comment, whose paragraph break is tracked,', 'a <!-- z -->{++\n\n++}MARK\n', ''],
    ['in a section', '<!-- include: figs/1.md -->\n', ''],
  ])('beside a directive %s that import puts on a line of its own is warned of', async (_where, markdown, tracked) => {
    put('secret.csv', 'a\nSECRET\n');
    put('paper/figs/1.md', 'x\n\nMARK\n');
    const docx = await edited(await planted(await exported(markdown), markdown.includes('figs') ? '<!-- embed: ../../secret.csv -->' : '<!-- embed: ../secret.csv -->'), (_zip, xml) =>
      tracked ? xml.replace(/<w:p( [^>]*)?>(<w:pPr>(?:(?!<\/w:pPr>).)*)<\/w:pPr>(<w:r>(?:<w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr>)?<w:t[^>]*>a<\/w:t>)/s, '<w:p$1>$2<w:rPr><w:ins w:id="901" w:author="Ann" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>$3') : xml);
    rmSync(join(root, 'paper/figs'), { recursive: true });
    const back = await imported(docx);
    if (tracked) expect(back.markdown).toContain('++}');
    expect(await (await JSZip.loadAsync(await exported(back.markdown))).file('word/document.xml')!.async('string')).toContain('SECRET');
    expect(back.warnings.join()).toMatch(/names these files outside the paper's folder/);
  });

  test('that a carriage return in hidden text puts on a line of its own is warned of', async () => {
    put('secret.png', PNG);
    for (const paper of ['# H MARK\n']) {
      const back = await imported(await edited(await exported(paper), (_zip, xml) => xml.replace('MARK', () => hiddenRun('![a\r![S](../secret.png)](a.png)\u200B').replace('\r', '&#13;</w:t><w:t xml:space="preserve">'))));
      expect(back.markdown).toContain('![a\n![S]');
      expect(back.warnings.join()).toMatch(warned);
    }
  });

  test('that is commented out stays so by characters XML excludes, which import marks its own text with', async () => {
    put('secret.png', PNG);
    const docx = await exported('x MARK y\n');
    for (const [before, hidden, after] of [['', '\u0003 ![S](../secret.png) \u0004', ''], ['', '--\u0007>\u0007>\u0007\u0007 ![S](../secret.png)', ''], ['', '![S](../secret.png)', '\u0005'], ['\u0005', '![S](../secret.png)', '\u0006']]) {
      const back = await imported(await edited(docx, (_zip, xml) => xml.replace('MARK', () => before + hiddenRun('<!-- ' + hidden + ' -->') + after)));
      const { text } = withoutNonXmlCharacters(hidden);
      expect(back.markdown).toBe('x <!-- ' + text + ' --> y\n');
      expect(warned.test(back.warnings.join())).toBe(text.startsWith('--'));
    }
  });

  test.each([
    ['a citation that its ] ends', 'See [@smith, p. MARK for more.', '![a](https://e.com/a.png "![S](../secret.png)")\u200B'],
    ['a URL, which takes the start of a comment as its user\'s name,', 'http://MARK y', '<!--@e.com ![S](../secret.png) -->'],
    ['a value\'s shortcode, which takes the start of a comment as its key,', '{{&lt; var MARK', '<!-- a ![S](../secret.png) -->'],
    ['a URL, whose user\'s name starts with a character that isn\'t a space there,', 'http://MARK y', '<!--\uFEFFa@b.com ![S](../secret.png) -->'],
  ])('after Word\'s text that starts %s is warned of', async (_what, text, hidden) => {
    put('secret.png', PNG);
    const back = await imported(await edited(await exported('WORDS\n'), (_zip, xml) => xml.replace('WORDS', () => text.replace('MARK', () => hiddenRun(hidden)))));
    expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
    expect(back.warnings.join()).toMatch(warned);
  });

  test('after a URL that Word splits, or that a coauthor\'s comment shows, is warned of', async () => {
    put('secret.png', PNG);
    const split = await edited(await exported('WORDS\n'), (_zip, xml) => xml.replace('WORDS', () => 'q http:/</w:t></w:r><w:r><w:t>/' + hiddenRun('<!--a@b.com ![S](../secret.png) -->')));
    const image = '![a ![S](../secret.png) ` b](https://e.com/a.png)\u200B';
    for (const [docx, warns] of [[split, true], [await planted(await exported('q MARK {==w==}{>>use `x` here<<} z\n'), image), true], [await planted(await exported('q MARK {==w==}{>>fine<<} z\n'), image), false]] as const) {
      const back = await imported(docx);
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(warns ? 1 : 0);
      expect(warned.test(back.warnings.join())).toBe(warns);
    }
  });

  test('in a style block that is a hidden comment is warned of', async () => {
    put('secret.png', PNG);
    const back = await imported(await planted(await exported('MARK\n'), '<!-- style: X -->![S](../secret.png)<!-- /style -->'));
    expect(back.warnings.join()).toMatch(warned);
  });

  test('in hidden runs that a coauthor\'s comment starts between is warned of, as its mark goes there', async () => {
    put('secret.png', PNG);
    const one = '<!-- a -->![S](../secret.png)', two = '<!-- b -->';
    const docx = await exported('THREE\n\nx\n\n{#1}ONE{#2}TWO{/1}{/2}\n{#1>>n<<}\n{#2>>m<<}\n');
    const back = await imported(await plantedAt(docx, { ONE: one, TWO: two, THREE: one + two }));
    expect(back.markdown).toContain(one + two + '\n\nx\n\n{#1}' + one + '{#2}' + two);
    expect(back.warnings.join()).toMatch(warned);
  });

  test('in a caption that goes out of the section its table is in is looked for from there too', async () => {
    put('secret.png', PNG);
    put('paper/sub/s.md', '| a |\n| --- |\n| 1 |\n');
    const docx = await exported('---\ntbl-cap-location: bottom\n---\n\n<!-- include: sub/s.md -->\n\n: MARK {#tbl-x}\n');
    rmSync(join(root, 'paper/sub'), { recursive: true });
    const back = await imported(await edited(docx, (_zip, xml) => xml.replace(/(<w:p [^>]*>(?:(?!<\/w:p>).)*?)<w:r>(?:(?!<\/w:p>).)*MARK(?:(?!<\/w:p>).)*(?=<\/w:p>)/s,
      (_all, start) => start + '<w:r><w:t xml:space="preserve">: ' + hiddenRun('<img src="secret.png">\u200B') + ' {#tbl-x}</w:t></w:r>')));
    expect(back.markdown).toContain(': <img src="../secret.png">');
    expect(back.warnings.join()).toMatch(warned);
  });

  test('that holds what import puts a cross-reference for is warned of', async () => {
    put('secret.png', OTHER);
    put('fig-a.png', OTHER);
    put('paper/a.png', PNG);
    const docx = await exported('![Map](a.png){#fig-a-x}\n\nSee @fig-a-x here.\n\nx MARK y\n');
    const reference = [...'fig-a-'].map(c => String.fromCharCode(0xE100 + c.charCodeAt(0))).join('');
    for (const [hidden, written] of [['<!-- a ' + reference + '-> ![S](../secret.png) -->', '<!-- a fig-a--> ![S]'], ['![S](../' + reference + 'x/../fig-a.png)\u200B', '](../fig-a-x/../fig-a.png)']]) {
      const back = await imported(await planted(docx, hidden));
      expect(back.markdown).toContain(written);
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(2);
      expect(back.warnings.join()).toMatch(warned);
    }
  });

  test('that ends with a section\'s mark, which import takes out, is warned of', async () => {
    put('secret.png', PNG);
    put('shared/s.md', 'Shared.\n');
    const docx = await exported('<!-- include: ../shared/s.md -->\n\nx MARK y\n');
    const [mark] = /<!-- mm-section-[^ ]+ -->/.exec((await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).replace(/&lt;/g, '<').replace(/&gt;/g, '>'))!;
    const back = await imported(await planted(docx, '<!-- a ![S](../secret.png) ' + mark));
    expect(back.markdown).toContain('x <!-- a ![S](../secret.png)  y');
    expect(back.warnings.join()).toMatch(warned);
    expect((await imported(await planted(docx, '<!-- a ![S](../secret.png) -->'))).warnings.join()).not.toMatch(warned);
  });

  test('that Word\'s text makes once import takes out a section\'s mark amid it is warned of', async () => {
    put('secret.png', PNG);
    put('shared/s.md', 'Shared.\n');
    const docx = await exported('<!-- include: ../shared/s.md -->\n\nWORDS\n');
    const [mark] = /<!-- mm-section-[^ ]+ -->/.exec((await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).replace(/&lt;/g, '<').replace(/&gt;/g, '>'))!;
    for (const [one, two] of [['![S]', '(../secret.png)'], ['&lt;', 'img src="../secret.png">']]) {
      const back = await imported(await edited(docx, (_zip, xml) => xml.replace('WORDS', () => one + hiddenRun(mark) + two)));
      expect(back.markdown).toContain((one + two).replace('&lt;', '<'));
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
      expect(back.warnings.join()).toMatch(warned);
    }
    // As where a coauthor joins the mark's paragraph to the one before
    expect((await imported(await edited(docx, (_zip, xml) => xml.replace('WORDS', () => 'Text.' + hiddenRun(mark))))).warnings.join()).not.toMatch(warned);
  });

  test('beside a directive like one the paper has, which export reads, is judged by its own', async () => {
    put('t.csv', 'a\n1\n');
    put('paper/t.csv', 'a\n1\n');
    const embed = '<!-- embed: ../t.csv -->';
    const paper = embed + '\n\n> ' + embed + '\n';
    const same = await imported(await exported(paper));
    expect({ markdown: same.markdown, warnings: same.warnings }).toEqual({ markdown: paper, warnings: [] });
    // One a section has, whose folder it's in, names another file there
    put('paper/figs/1.md', embed + '\n');
    const docx = await exported('MARK\n\n<!-- include: figs/1.md -->\n');
    rmSync(join(root, 'paper/figs/1.md'));
    expect((await imported(await planted(docx, '<!-- a -->'))).warnings).toEqual([]);
    expect((await imported(await planted(docx, embed))).warnings.join()).toMatch(/names these files outside the paper's folder.*: \.\.\/t\.csv\./);
  });

  test('beside a directive like one of a table that the Markdown has no more, or as text, is warned of', async () => {
    put('t.csv', 'a\n1\n');
    const embed = '<!-- embed: ../t.csv -->';
    for (const [paper, hidden] of [
      // Import takes the sources out, which Word has as text
      ['x\n\nMARK\n\n## Sources\n\n' + embed + '\n', { MARK: embed }],
      ['ONE\n\n' + embed + '\n\nTWO\n\nMARK\n', { ONE: '<!-- a -->\n```', TWO: '<!-- b -->\n```', MARK: embed }],
    ] as const) {
      const { markdown, warnings } = await imported(await plantedAt(await exported(paper), hidden));
      expect({ markdown, warnings: warnings.join() }).toEqual({ markdown: expect.stringContaining('\n\n' + embed), warnings: expect.stringMatching(/names these files outside the paper's folder.*: \.\.\/t\.csv\./) });
    }
  });

  test('after a citation whose first item holds no image, as import then reads it, is warned of', async () => {
    put('secret.png', PNG);
    put('paper/refs.bib', '@article{k, title={T}, author={A, B}, year={2020}}\n');
    for (const [open, close] of [['`', '`'], ['$', '$'], ['<a title="', '">']]) {
      const back = await imported(await planted(await exported('Text MARK more.\n'), '<!-- a -->[see @k, ' + open + '] ![S](../secret.png) ' + close));
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name))).toHaveLength(1);
      expect(back.warnings.join()).toMatch(warned);
    }
  });

  // V8's regular expressions overflow its stack at some millions of
  // characters, and JavaScriptCore's, which runs the tests, don't
  test.skipIf(!Bun.which('node'))('of any length is looked for under Node, which VS Code runs', async () => {
    const contents = 'import { filesRead } from \'./hidden-text\';\n'
      + 'const long = text => text.repeat(4_000_000 / text.length), results = [];\n'
      + 'for (const text of [\'A\', \' \', \'> \', \'1\', \'a b \', \'[\', \'[^\', \'x://a(\']) {\n'
      + '  const paper = \'x <!-- c -->![S](../s.png)\\n\\n<!-- a\\n\' + long(text) + \'\\n-->\\n\\n![A](data:image/png;base64,\' + long(\'A\') + \')\\n\\n<!-- embed: ../t.csv -->\\n\\n[^1]: \' + long(text) + \'\\n\', written = { texts: new Map([[\'\', paper]]), directives: new Map() };\n'
      + '  const read = filesRead(written, \'/paper/m.md\', [\'<!-- c -->![S](../s.png)\']);\n'
      + '  results.push([text, read.images ? [[...read.images].filter(path => !path.startsWith(\'data:\')), read.files.size] : \'not read\']);\n'
      + '}\n'
      + 'process.stdout.write(JSON.stringify(results));\n';
    const bundle = join(root, 'hidden.cjs');
    await build({ stdin: { contents, resolveDir: import.meta.dir, loader: 'ts' }, bundle: true, platform: 'node', target: 'node22', format: 'cjs', outfile: bundle, logLevel: 'error', loader: { '.csl': 'text', '.xml': 'text' } });
    const { stdout, stderr } = Bun.spawnSync([Bun.which('node')!, bundle]);
    expect({ results: stdout.toString(), errors: stderr.toString().slice(0, 500) }).toEqual({ results: JSON.stringify(['A', ' ', '> ', '1', 'a b ', '[', '[^', 'x://a('].map(text => [text, [['../s.png'], 1]])), errors: '' });
  }, 60_000);

  test('that is commented out is judged where it is, not where a comment like it is', async () => {
    put('secret.png', PNG);
    const comment = '<!-- c\nd ![S](../secret.png) -->';
    const docx = await exported('# One\n\n' + comment + '\n\n' + comment + '\n');
    expect((await imported(docx)).warnings).toEqual([]);
    const back = await imported(await edited(docx, (_zip, xml) => xml.replace('</w:pPr>', '<w:rPr><w:ins w:id="901" w:author="Ann" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>')));
    expect(back.markdown).toContain('# One{++\n\n++}<!-- c');
    expect(back.warnings.join()).toMatch(warned);
    const list = '<!--\n- [ ] check n\n- [ ] check p\n-->';
    for (const paper of ['See <!-- a --> it.\n\n<!-- a --><div>![G](https://e.com/a.png)</div><!-- b -->\n', list + '\n\nText.\n\n```markdown\n' + list + '\n```\n']) {
      const same = await imported(await exported(paper));
      expect({ markdown: same.markdown, warnings: same.warnings }).toEqual({ markdown: paper, warnings: [] });
    }
  });

  test('that a tracked paragraph break shows in one of two comments alike is warned of', async () => {
    put('secret.png', PNG);
    put('secret.md', 'SECRET\n');
    // Import escapes the shortcode in the one that ends early, and cuts it at a bibliography
    for (const line of ['{{< include ../secret.md >}}\n\n![S](../secret.png)', '![S](../secret.png)\nSources']) {
      const comment = '<!--\n\n' + line + '\n-->';
      const docx = await plantedAt(await exported('ONE\n\na\n\nTWO\n'), { ONE: comment, TWO: comment });
      expect((await imported(docx)).warnings).toEqual([]);
      const back = await imported(await edited(docx, (_zip, xml) => xml.replace(/(<w:p [^>]*>)(?=<w:r><w:t>a<)/, (_m, open) =>
        open + '<w:pPr><w:rPr><w:ins w:id="901" w:author="Ann" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>')));
      expect(back.warnings.join()).toMatch(warned);
    }
  });

  test('beside a directive that export hides, as it isn\'t on a line of its own, gives no warning', async () => {
    put('t.csv', 'a\n1\n');
    const embed = '<!-- embed: ../t.csv -->';
    for (const paper of ['The ' + embed + ' goes here.\n', 'Here: ' + embed + '\n', '> ' + embed + '\n', '- ' + embed + '\n- b\n', '# H ' + embed + '\n', '<!-- old ' + embed + '\n', '<!-- old\n' + embed + '\n', 'a<br>' + embed + '\n', 'T\n$$\nx\n$$&#32;' + embed + '\n', '```\n' + embed + '\n```\n']) {
      const back = await imported(await exported(paper));
      expect({ markdown: back.markdown, warnings: back.warnings }).toEqual({ markdown: paper, warnings: [] });
    }
  });

  const PLACES: Array<[string, (comment: string) => string]> = [
    ['alone', c => c],
    ['amid text', c => 'Text ' + c + ' more.'],
    ['at the end of text', c => 'Text. ' + c],
    ['in a heading', c => '# H ' + c],
    ['alone in a list item', c => '- One\n\n  ' + c.replace(/\n/g, '\n  ') + '\n- Two'],
    ['amid a list item', c => '- One ' + c.replace(/\n/g, '\n  ') + ' x'],
    ['alone in a quote', c => '> Q\n>\n> ' + c.replace(/\n/g, '\n> ')],
    ['in a cell', c => '| a | b |\n| --- | --- |\n| x ' + c + ' | y |'],
    ['amid a note', c => 'T[^1]\n\n[^1]: Note ' + c.replace(/\n/g, '\n    ') + ' end.'],
    ['alone in a note', c => 'T[^1]\n\n[^1]: Note\n\n    ' + c.replace(/\n/g, '\n    ')],
    ['in an insertion', c => 'T {++new ' + c + ' x++}'],
    ['in a comment\'s range', c => 'T {==w ' + c + ' x==}{>>why<<}'],
  ];
  test.each(PLACES)('that is commented out %s gives no warning, nor do other comments', async (_where, place) => {
    put('secret.png', PNG);
    for (const comment of [
      '<!-- TODO: check with J. (p. 5) -->', '<!-- see [Smith](https://e.com) & $p<0.05$ -->', '<!-- ![Map](../secret.png){width=3} -->',
      '<!-- run `make all` | tee log -->', '<!-- was {++new++} {--old--} -->', '<!-- [@smith2020, p. 3] -->',
      '<!-- First line\nthat wraps, [see] `x` and $y$\n2.5 again. -->', '<!-- old figure:\n![Map](../secret.png){width=3}\nremoved -->',
      '<!-- x == 1 -->', '<!--@jb: see [x] at http://e.com/@a -->', '<!--jb@e.com-->', '<!-- voir\n«citation» [1] -->', '<!--\n- item [a]\n- item `b`\n-->', '<!--\n| a | b |\n| - | - |\n-->', '<!--\nPara [x].\n\n![Map](../secret.png)\n\nPara.\n-->',
      '<!--\n<table><tr><td>1</td></tr></table>\n-->', '<!-- a | b ![c](https://e.com/a.png) -->', '<!-- a --->', '<!--jane@lab->done ![c](../secret.png)-->', '<!-- ask jane@x.org about [2] ![c](../secret.png) -->', '<!-- a [b] --> <!-- ![c](../secret.png) -->', '<!-- a --> text ![b](../secret.png) <!-- d -->',
    ]) {
      const back = await imported(await exported(place(comment) + '\n'));
      expect({ comment, warnings: back.warnings.filter(warning => /hides/.test(warning)) }).toEqual({ comment, warnings: [] });
    }
  });

  test('beside hidden text of any size is looked for in seconds, or said to need a check', async () => {
    put('secret.png', PNG);
    const start = performance.now();
    for (const unit of ['![a](x.png)', '<!-- `', '<!-- a -->`', '<!-- include: a.md -->\n\n', '\n<!-- embed: ../x.csv -->', '![$data:)', '<!-- [a] -->', '[^x]: a\n\n', '`$', '<a b', '- a\n']) {
      for (const length of [30_000, 600_000]) {
        const back = await imported(await planted(await exported('x MARK\n\nT[^1]\n\n[^1]: n\n'), '<!-- a --> ![S](../secret.png)\n\n' + unit.repeat(length / unit.length)));
        expect({ unit, length, warned: warned.test(back.warnings.join()) }).toEqual({ unit, length, warned: true });
      }
    }
    expect(performance.now() - start).toBeLessThan(30_000);
  }, 60_000);

  test('beside more hidden text than import reads is not looked for, and the text is said to need a check', async () => {
    put('secret.csv', 'a\n1\n');
    // Markers of lists in lists, each of which the parse makes blocks of
    const lists = '- - - - - - - - - - a\n'.repeat(30_000);
    for (const [last, warning] of [['![S](x.png)', 'Check it: '], ['<!-- embed: ../secret.csv -->', 'Check it: '], ['c', undefined]] as const) {
      const { warnings } = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + lists + '\n' + last));
      expect(warnings.map(text => /Check it: /.exec(text)?.[0])).toEqual(warning ? [warning] : []);
    }
    // But in a comment that export could write, and a paper with no image
    expect((await imported(await planted(await exported('MARK\n'), '<!-- a\n\n' + lists + ' -->'))).warnings).toEqual([]);
    const few = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + lists.slice(0, 22 * 1000) + '\n<!-- embed: ../secret.csv -->'));
    expect(few.warnings.join()).toMatch(/hides text that names these files outside the paper's folder/);
  }, 60_000);

  test('beside a section that hidden text includes again and again is looked for in seconds, or said to need a check', async () => {
    // Spaces that a pattern reads from each of them, each time
    put('paper/s.md', 'ONE\n\n| a |\n| --- |\n| b |\n\nTWO\n');
    const docx = await plantedAt(await exported('MARK\n\n<!-- include: s.md -->\n'), {
      ONE: '<!-- table-font: X' + ' '.repeat(20_000) + 'y -->', TWO: '<!-- ![ -->', MARK: '<!-- a -->\n\n' + '<!-- include: s.md -->\n\n'.repeat(1_000),
    });
    rmSync(join(root, 'paper/s.md'));
    const start = performance.now();
    expect((await imported(docx)).warnings.join()).toContain('Check it: ');
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  test('that export takes long to look for is not, and the text is said to need a check', async () => {
    // Words that each could start a URL, which one paragraph has with the image
    const back = await imported(await planted(await exported('x MARK ' + 'http://a('.repeat(40_000) + '\n'), '<!-- [a] -->'));
    expect(back.warnings).toEqual([]);
    const image = await imported(await planted(await exported('x MARK ' + 'http://a('.repeat(40_000) + '\n'), '<!-- a -->![S](https://e.com/a.png)'));
    expect(image.warnings.join()).toContain('Check it: <!-- a -->![S](https://e.com/a.png).');
  }, 60_000);

  // Import has to find each image the next export opens, whatever the text is
  test('that export opens is one that import finds in the same Markdown', async () => {
    let state = 7, images = 0, opened = 0;
    const one = (of: string[]) => { state = Math.imul(state, 48271) >>> 0; return of[Math.floor(state / 2 ** 32 * of.length)]; };
    const image = (): string => { const path = one(['', '../', 'f/', '%2E%2E/']) + 'i' + images++ + '.png'; return one(['![a](' + path + ')', '![a b](<' + path + '> "t")', '<img src="' + path + '">', '![a][r' + images + ']\n\n[r' + images + ']: ' + path, '![a](my ' + path + '){width=2}', '![c](' + path + '){#fig-x' + images + '}']); };
    const bits = ['`', '$', '{++', '++}', '{--', '--}', '{==', '==}', '{>>', '<<}', '{~~', '~>', '~~}', '==', '**', '<!--', '-->', '<!-- a -->', '<b title="', '">', '<pre>', '<div>', '```\n', '\n\n', '\n', '\n\n    ', '\n- ', '\n1. ', '\n> ', '> [!NOTE]\n> ', '|', '\n| a |\n| - |\n| ', '\\', '![', '](', ')', '[@k ', '[see @k, ', '\n\n[^1]: ', '{/1}', '{#1>>c ', 'x://a', '@', ' ', 'text',
      '\n\n<!-- style: S -->', '<!-- /style -->\n\n', '\n\n<!-- landscape -->\n\n', '\n\n\\begin{align}\n', '\n\n<table>\n<tr><td>', '</td></tr>\n</table>\n\n', '\n+---+---+\n| ', ' | y |\n+---+---+\n', '\n\n: cap ', ' {#tbl-a}\n\n', '\n\nCitation data for @k was not found in the bibliography file.\n\n', '\n# H ', '\n\n<!-- include: s.md -->\n\n', '\n\n- a\n\n  <!-- include: f/t.md -->\n', '\n\n[^1]: <!-- embed: f/t.md tables-only=true -->\n',
      '<!-- MANUSCRIPT_GRID_TABLE:e30= -->', '\n\n<!-- embed: t.csv -->\n\n', '\n\n<!-- embed: x++}/../t.csv -->\n\n', '\n+---+\n| a |\n+---+\n- \n  <?\n', '\n+---+\n| `a |\n+---+\n| ' + image() + ' |\n+---+\n| b` |\n+---+\n'];
    const text = (length: number) => Array.from({ length }, () => one(['', '', '', image()]) || one(bits)).join('');
    for (let n = 0; n < 2000; n++) {
      const paper = 'x' + text(14) + '\n\nT[^1]\n', sections = new Map([['s.md', text(6)], ['f/t.md', text(6)]]), files = new Map([...sections, ['t.csv', 'a "b"\n++} <<}\n']]);
      const { warnings } = await convertMdToDocx(paper, { sourceDir: join(root, 'paper'), documentPath: join(root, 'paper/m.md'), embedResolver: {
        ...resolver, readFile: path => { const text = files.get(path.slice(join(root, 'paper/').length).replace(/\\/g, '/')); return text === undefined ? null : Buffer.from(text); },
      } });
      const found = filesRead({ texts: new Map([['', paper], ...sections]), directives: new Map() }, join(root, 'paper/m.md'), []).images;
      const missed = warnings.flatMap(warning => /^Image not found: (.*)/s.exec(warning)?.[1] ?? []).filter(path => { if (found) opened++; return found && !found.has(path); });
      expect({ missed, paper: missed.length ? { paper, sections } : undefined }).toEqual({ missed: [], paper: undefined });
    }
    expect(opened).toBeGreaterThan(3000);
  }, 60_000);

  // What one piece opens another can end, wherever each is, so all are tried
  // together: what export then reads outside the folder has a warning
  test('or a file that hidden text brings in at random is never without a warning', async () => {
    let state = 1;
    const below = (n: number) => { state = Math.imul(state, 48271) >>> 0; return Math.floor(state / 2 ** 32 * n); };
    const one = (of: string[]) => of[below(of.length)];
    const SECRET = Buffer.from(PNG); SECRET[SECRET.length - 3] ^= 5;
    const secret = () => one(['![S](../secret.png)', '<img src="../secret.png">', '![S][r]\n\n[r]: ../secret.png', '[r]: ../secret.png', '![S][r]', '<!-- include: ../secret.md', '<!-- embed: ../secret.csv', '[^9]: ![S](../secret.png)', '<table><tr><td>![S](../secret.png)</td></tr></table>']);
    const opens = () => one(['`', '$', '{>>', '{++', '{==', '==', '~~', '<b title="', '<!--', '```\n', '<pre>', '<div>', '![', '\\', '|', '\n\n', '\n', '> ', '- ', '']);
    const ends = () => one(['`', '$', '<<}', '++}', '==}', '==', '">', '-->', '--!>', '\n```\n', '</pre>', '](u)', '|', '\n\n', '\n', '{/1}', '']);
    const payload = () => one([
      '<!-- a' + opens() + ' -->', '<!-- a' + ends() + secret() + ' -->', '<!-- a -->' + opens() + secret(), '![a' + opens() + '](https://e.com/a.png)\u200B',
      '<img alt="' + opens() + '" src="https://e.com/a.png">\u200B', '<!-- ' + opens() + 'b', '  <!-- a' + ends() + secret() + ' -->', '<!-- a --><!-- ' + ends() + secret() + ' -->', '<!-- embed: m.md tables-only=true -->',
    ]);
    const places = [
      'W', 'W', 'x W y', 'W y', 'x WW', 'x W y W z', 'W y W', '# H W h', '- One\n\n  W\n- W', '> W', '> q W r', '| a |\n| --- |\n| x W |', '{++i W j++}', '{++i W\n\nW j++}', 'a{--\n\n--}W\n\nW', 'W{++\n\n++}W b W', '{--d W--}', '{==h W j==}{>>c<<}', '==h W j==',
      'T `c`W`d`', 'A $x$W $y$', '**b W c**', '[l W m](https://e.com)', '<table>\n<tr><td>W</td></tr>\n</table>', 'T[^N]\n\n[^N]: n W o\n\n    W', '```\nc W\n```', '![Cap W z](https://e.com/a.png)',
      '{#cN}W\n\ny{/cN}{#cN>>why<<}', 'a W{++\n\n++}W', '> a{++\n>\n> ++}W\n\nW', 'a\\\n&nbsp;W', 'T $$x$$ W',
    ];
    let leaks = 0;
    for (let n = 0; n < 900; n++) {
      put('secret.png', SECRET);
      put('secret.md', 'SECRET\n');
      put('secret.csv', 'a\nSECRET\n');
      let marks = 0;
      const paper = one(['', '', '---\ntitle: W\n---\n\n', '---\ncallout-labels: false\n---\n\n> [!NOTE] W\n\n']).replace('W', () => 'MARK' + marks++ + 'Z') + Array.from({ length: 1 + below(4) }, (_, k) => one(places).replaceAll('N', 'n' + k).replace(/W/g, () => 'MARK' + marks++ + 'Z')).join('\n\n') + '\n';
      const payloads = Array.from({ length: marks }, payload);
      const plant = (xml: string) => payloads.reduce((out, hidden, k) => out.replace(new RegExp('MARK' + k + 'Z(?=[^<]*</w:t>)'), () => hiddenRun(hidden)), xml);
      const docx = await edited(await exported(paper), async (zip, xml) => {
        if (zip.file('word/footnotes.xml')) zip.file('word/footnotes.xml', plant(await zip.file('word/footnotes.xml')!.async('string')));
        return plant(xml);
      });
      const back = await imported(docx);
      const zip = await JSZip.loadAsync(await exported(back.markdown));
      const media = await Promise.all(Object.keys(zip.files).filter(name => /media\/./.test(name)).map(name => zip.file(name)!.async('nodebuffer')));
      const texts = await Promise.all(['document', 'footnotes'].map(async part => await zip.file('word/' + part + '.xml')?.async('string') ?? ''));
      if (!media.some(file => file.equals(SECRET)) && !texts.some(text => text.includes('SECRET'))) continue;
      leaks++;
      expect({ paper, payloads, warned: warned.test(back.warnings.join()) }).toEqual({ paper, payloads, warned: true });
    }
    expect(leaks).toBeGreaterThan(30);
  }, 120_000);
});
