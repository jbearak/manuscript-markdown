import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import { build } from 'esbuild';
import { couldNotRead, countBlockTokens, countCopied, countInlineToken, countTable, withParseLimits } from './read-limits';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx, imagesRead } from './md-to-docx';
import { markdownFileOutput } from './markdown-embed-import';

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
    expect((await imported(more)).warnings.join()).toContain('hides Markdown that isn\'t an image alone');
    const defined = await edited(docx, (_zip, xml) => xml.replace('![A](../gone.png)', '![A](https://e.com/a.png)\n\n[r]: ../gone.png\n\n'));
    expect((await imported(defined)).warnings.join()).toContain('hides Markdown that isn\'t an image alone');
  });

  /** With crafted runs of hidden text in place of words */
  const plantedAt = (docx: Uint8Array, hidden: Record<string, string>) => edited(docx, (_zip, xml) => Object.entries(hidden).reduce((out, [word, text]) => out.replace(word, () => '</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr>'
    + ('\u200B' + text).split('\n').map(line => '<w:t xml:space="preserve">' + line.replace(/</g, '&lt;') + '</w:t>').join('<w:br/>') + '</w:r><w:r><w:t xml:space="preserve">'), xml));
  const planted = (docx: Uint8Array, hidden: string) => plantedAt(docx, { MARK: hidden });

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
    expect(back.warnings.join()).toContain('files outside the paper\'s folder that the next export would copy into Word. Check that you want them there: ../secret.png.');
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
    expect(back.warnings.join()).toContain('Check that you want them there: ../secret.png.');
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
    expect((await imported(await planted(docx, '<!-- a -->![S](../../secret.png)'))).warnings.join()).toContain('Check that you want them there: ../secret.png.');
    const defined = await imported(await planted(await edited(docx, (_zip, xml) => xml.replace('MARK', '').replace('LAST', 'MARK')), '<!-- a\n\n[r]: ../secret.png\n-->'));
    expect(defined.warnings.join()).toContain('Check that you want them there: ');
    expect(defined.warnings.join()).toContain('Check it: [R]: ../secret.png.');
  });

  test('brought in by hidden text in a section of any name is said to be outside the folder', async () => {
    put('secret.png', PNG);
    put('paper/paper.md', 'Before MARK after.\n');
    const docx = await planted(await exported('<!-- include: paper.md -->\n'), '<!-- a -->![S](../secret.png)');
    rmSync(join(root, 'paper/paper.md'));
    const back = await imported(docx);
    expect(back.written).toContain('paper/paper.md');
    expect(back.warnings.join()).toContain('Check that you want them there: ../secret.png.');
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
    expect(back.warnings.join()).toContain('Check that you want them there: ../secret.png.');
  });

  // Which disks open the section by each differs, and so does what export
  // reads after it
  test.each([['s', 'S'], ['s', '\u017F'], ['i', '\u0131'], ['\u00e9', 'e\u0301'], ['\u00e9', 'E\u0301'], ['\u1fb7', '\u1fbc\u0342'], ['stra\u00dfe', 'STRASSE'], ['stra\u00dfe', 'stra\u1e9ee'], ['discussion', 'discu\u1e9eion'], ['\u1fb3', '\u03b1\u03b9'], ['s', 's\u200d'], ['s', 's.'], ['s', 'x\\..\\s'], ['s', 'C:s']])('in a section %s that a hidden include names %s are warned of by the include', async (name, other) => {
    put('paper/' + name + '/1.md', 'x\n');
    const docx = await exported('<!-- include: ' + name + '/1.md -->\n\nONE\n');
    rmSync(join(root, 'paper', name), { recursive: true });
    const include = '<!-- include: ' + other + '/1.md -->';
    expect((await imported(await plantedAt(docx, { ONE: '<!-- a -->\n\n' + include }))).warnings.join()).toContain('hides Markdown that isn\'t an image alone, which the next export would read. Check it: ' + include + '.');
  });

  test('beside an include of a path of many dots is read without going over them again and again', async () => {
    const docx = await planted(await exported('MARK\n'), '<!-- a -->\n\n<!-- include: ' + '.'.repeat(200000) + 'x.md -->');
    const start = performance.now();
    await imported(docx);
    expect(performance.now() - start).toBeLessThan(5000);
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
    ['an image in a table', '![S](../secret.png)\n\n</td></tr>\n</table>', ''],
    ['the end of a comment', '<<}</td></tr>\n</table>', '![S](../secret.png)\n\n<<}'],
  ])('brought in by %s that only an embed of a section\'s tables shows is said to be outside the folder', async (_what, table, after) => {
    put('secret.png', PNG);
    put('paper/a.md', 'ONE\n');
    const docx = await plantedAt(await exported('TWO\n\n<!-- include: a.md -->\n'), {
      ONE: '<!-- a -->\n\n{>>\n<table>\n<tr><td>\n\n' + table + '\n<<}',
      TWO: '<!-- a -->\n\n' + (after && '{>>\n\n') + '<!-- embed: a.md tables-only=true -->\n\n' + after,
    });
    rmSync(join(root, 'paper/a.md'));
    const back = await imported(docx);
    for (const [path, text] of back.markdownFiles!) put('paper/' + path, text);
    const again = Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => /media\/./.test(name)).length;
    expect({ again, warned: /them there: \.\.\/secret\.png/.test(back.warnings.join()) }).toEqual({ again: 1, warned: true });
  });

  test.each(['m.md', 'M.md', './'.repeat(17000) + 'm.md'])('brought in by a table of the paper\'s own that it embeds is warned of', async name => {
    put('secret.png', PNG);
    const docx = await planted(await exported('MARK\n'), '<!-- a -->\n\n{>>\n<table>\n<tr><td>\n\n![S](../secret.png)\n\n</td></tr>\n</table>\n<<}\n\n<!-- embed: ' + name + ' tables-only=true -->');
    expect((await imported(docx)).warnings.join()).toMatch(name === 'm.md' ? /them there: \.\.\/secret\.png/ : /Check it: <!-- (?:embed: M\.md|include: \.\/\.\/)/);
  });

  test('in thousands of commented out figures gives no warning, but where a paragraph or heading ends the comment', async () => {
    const figures = '<!--\n\n' + '![O](../output/old.png)\n\n'.repeat(5000) + '-->';
    const paper = 'Text.\n\n' + figures + '\n';
    const back = await imported(await exported(paper));
    expect(back.markdown).toBe(paper);
    expect(back.warnings).toEqual([]);
    for (const markdown of ['x MARK\n', '# MARK\n']) expect((await imported(await planted(await exported(markdown), figures))).warnings.join()).toContain('no file is there: ../output/old.png.');
  });

  test('after a great deal of other hidden text is said to be outside the folder', async () => {
    put('secret.png', PNG);
    const back = await imported(await plantedAt(await exported('ONE\n\nTWO\n'), { ONE: '<!-- a --> ' + 'Notes. '.repeat(8000), TWO: '<!-- a -->\n\n![S](../secret.png)' }));
    expect(back.warnings.join()).toContain('Check that you want them there: ../secret.png.');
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
    ['an orientation directive', '<!-- landscape -->\n\n' + ('|'.repeat(181) + '\n' + '|-'.repeat(180) + '|\n' + 'x\n'.repeat(362) + '\n').repeat(100)],
    ['rows of bars alone', '|' + 'a|'.repeat(1000) + '\n|' + '-|'.repeat(1000) + '\n' + ('|'.repeat(1002) + '\n').repeat(1500)],
    ['the borders of grid tables', ('+' + '-+'.repeat(1000) + '\n' + '|\n+-+\n'.repeat(200) + '\n').repeat(3)],
  ])('beside tables of far more cells than text after %s is warned of by them', async (_what, tables) => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + tables));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('beside sparse tables, in a document whose own table has one wide row, is warned of by them', async () => {
    const cells = (count: number) => '<w:tr>' + '<w:tc><w:p/></w:tc>'.repeat(count) + '</w:tr>';
    const docx = await planted(await exported('MARK\n'), '<!-- a -->\n\n' + ('|'.repeat(256) + '\n' + '|-'.repeat(255) + '|\n' + 'x\n'.repeat(255) + '\n').repeat(10));
    const back = await imported(await edited(docx, (_zip, xml) => xml.replace('<w:body>', '<w:body><w:tbl>' + cells(600) + cells(1).repeat(600) + '</w:tbl>')));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('beside more than a million characters of hidden text is warned of by them', async () => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + '- a\n'.repeat(260_000)));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test.each([
    ['its text', 'LONG', '</w:t><w:br/><w:t>'],
    ['its author', /(?<=w:author=")[^"]*/, '&#10;'],
  ])('that can end a comment early, in %s, and bring in thousands of lines is warned of by them', async (_what, from, lineEnd) => {
    const docx = await planted(await exported('MARK {==a==}{>>@me (2024-01-01 12:00) | LONG<<}\n'), '<!-- a -->\n\n```');
    const zip = await JSZip.loadAsync(docx);
    const part = 'word/comments.xml';
    zip.file(part, (await zip.file(part)!.async('string')).replace(from, () => ['a', '```', ...Array(260_000).fill('- a')].join(lineEnd)));
    const back = await imported(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('that brings in a note\'s long label at each of its references is warned of by them', async () => {
    const docx = await edited(await exported('SEE[^n] here.\n\n[^n]: A note.\n'), async (zip, xml) => {
      const part = 'docProps/custom.xml';
      zip.file(part, (await zip.file(part)!.async('string')).replace(/(?<=:(?:&quot;|"))n(?=&quot;|")/, 'a_'.repeat(10_000)));
      const [reference] = /<w:r>(?:(?!<w:r>)[\s\S])*?<w:footnoteReference [\s\S]*?<\/w:r>/.exec(xml)!;
      return xml.replace(reference, () => ('<w:r><w:rPr><w:vanish/></w:rPr><w:t>\u200B&lt;!----&gt;\\</w:t></w:r>' + reference).repeat(200));
    });
    const back = await imported(docx);
    expect(back.markdown.length).toBeGreaterThan(1_000_000);
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('beside hundreds of thousands of addresses, which make links, is warned of by them', async () => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + 'a@b.co '.repeat(400_000)));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('in a grid table after a cell of thousands of escapes is warned of', async () => {
    put('secret.png', PNG);
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n+-+\n| ' + '\\*'.repeat(1_600_000) + ' |\n+-+\n| ![S](../secret.png) |\n+-+'));
    expect(back.warnings.join()).toMatch(/them there: \.\.\/secret|hides more Markdown than import checks/);
  });

  test.each([
    ['lines', '</w:t><w:br/><w:t>'.repeat(5_000)],
    ['HTML cells', '&lt;table&gt;&lt;tr&gt;' + '&lt;td&gt;'.repeat(5_000)],
  ])('beside a comment of thousands of %s, in hundreds of ranges, is warned of by them', async (_what, text) => {
    const docx = await planted(await exported('MARK {==a==}{>>@me (2024-01-01 12:00) | LONG<<}\n'), '<!-- a -->');
    const zip = await JSZip.loadAsync(docx);
    const comments = 'word/comments.xml';
    zip.file(comments, (await zip.file(comments)!.async('string')).replace('LONG', () => text));
    const ranges = '<w:r><w:t>b</w:t></w:r><w:commentRangeStart w:id="0"/><w:r><w:t>a</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>'.repeat(300);
    const back = await imported(await edited(await zip.generateAsync({ type: 'uint8array' }), (_zip, xml) => xml.replace(/<\/w:p>/, ranges + '</w:p>')));
    expect(back.markdown.length).toBeGreaterThan(1_500_000);
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test.each([
    ['rows in a code block', '```\n', '|' + 'a'.repeat(98) + '|\n+-+\n', '```'],
    ['lines of one row', '', '|' + ' '.repeat(98) + '|\n', '+-+'],
  ])('beside a grid table of hundreds of columns and thousands of %s is warned of by them', async (_what, before, line, after) => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + before + '+' + '-+'.repeat(400) + '\n' + line.repeat(15_000) + after));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  // Bun's engine reads as text what V8 reads as a tag or a comment, so an
  // import in one may miss an image an export in the other copies
  test.each([
    ['a tag of hundreds of thousands of attributes', '<b' + ' a'.repeat(700_000) + ' x="`">![S](../secret.png)`'],
    ['a tag of them, with a < and a > in a value', '<b x="<>"' + ' a'.repeat(700_000) + ' y="`">![S](../secret.png)`'],
    ['a tag of them, with a > in values between', '<b' + (' a'.repeat(140_000) + ' x=">"').repeat(6) + ' y="`">![S](../secret.png)`'],
    ['a tag of them, with an = and a quote in a value', '<b x=">=\'"' + ' a'.repeat(700_000) + ' y="\'" z="`">![S](../secret.png)`'],
    ['a tag of them, on lines of an embedded table', '\n\n<table>\n<tr><td><xmp' + (' a'.repeat(500) + '\n').repeat(400) + '></table></xmp>\n\n` ![S](../secret.png) </td></tr></table>\n` z\n\n<!-- embed: m.md tables-only=true -->'],
    ['a tag of them, whose > starts a line', '\n\nx <b' + (' a'.repeat(250_000) + '\n').repeat(3) + 'y="`"\n    >![S](../secret.png)`'],
    ['a tag of them in a quote, whose > starts a line', '\n\n> x <b' + (' a'.repeat(250_000) + '\n> ').repeat(3) + 'y="`"\n>     >![S](../secret.png)`'],
    ['a tag of a data URI outside quotes', '\n\n<img a=data:,' + 'a'.repeat(1_400_000) + ' src="../secret.png">'],
    ['a tag of them, with a quote in its name', '\n\n<table>\n<tr><td><b\'' + (' a'.repeat(450) + '\n').repeat(400) + ' x="</table>">\n\n` ![S](../secret.png) </td></tr></table>\n` z\n\n<!-- embed: m.md tables-only=true -->'],
    ['a tag of them in a quote, with no-break spaces', '\n\n> <img src="https://e.com/a.png">\n> <b' + (' a'.repeat(450) + '\n>\u00a0').repeat(400) + ' x="<!--"> <img src="../secret.png">'],
    ['an equation of hundreds of thousands of characters', '\n\n- > b $' + 'a'.repeat(900_000) + '$ c\\\nplain\n\n     ![S](../secret.png)'],
    ['a grid table\'s border of a million columns', '\n\n+' + '-+'.repeat(1_000_000) + '\n| ` ![S](../secret.png) |\n+-+\n\n`'],
    ['an equation of them that starts in an image\'s tag', '\n\nx <img alt="$" src="data:,' + 'a'.repeat(900_000) + '">$ ![S](../secret.png)'],
    ['an equation of them, whose image\'s tag starts lines before', '\n\n<img t="\n\n- > b "$ src="data:,' + 'a'.repeat(900_000) + '"$ c\\\nplain\n\n     ![S](../secret.png)'],
    ['an equation that a table\'s numbers formatted make as long', '\n\nx <table data-digits="4"><tr><td>\n<b\n\n- > 5  \n$ ' + '1 '.repeat(140_000) + '$\n\n  </td></tr></table>\n\n     ![S](../secret.png)'],
    ['a list of hundreds of thousands of numbers in a table', '\n\nx <table data-digits="2"><tr><td>\n\n1) 5' + (',1'.repeat(90) + '\n').repeat(4000) + '\n</td></tr></table>\n\n   ![S](../secret.png)'],
    ['a tag of them, whose value opens CriticMarkup', '\n\nx <b' + (' a'.repeat(50_000) + '\n').repeat(14) + 'x="{>>\n" a> ![S](../secret.png) <<}'],
    ['a value\'s number of hundreds of thousands of groups', '\n\nx <table data-digits="0"><tr><td data-mm-kind="number" data-mm-raw="5">\n\n1' + (' 234'.repeat(50_000) + '<b\n>').repeat(26) + ' 567<b\n\n> 999      ![S](../secret.png)\n</td></tr></table>'],
    ['a comment of hundreds of thousands of characters', 'y <!--' + 'a'.repeat(500_000) + '`-->![S](../secret.png)`'],
  ])('after %s is warned of', async (_what, hidden) => {
    put('secret.png', PNG);
    const back = await imported(await planted(await exported(hidden.startsWith('\n') ? 'MARK\n' : 'Intro MARK\n'), '<!-- a -->' + hidden));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('beside an HTML block of hundreds of thousands of tags is read in seconds', async () => {
    const start = performance.now();
    await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n<div>\n' + '<b>xxxxxxxxxx</b>\n'.repeat(60_000) + '</div>'));
    expect(performance.now() - start).toBeLessThan(4000);
  });

  test.each([
    ['an equation over an image\'s data URI', '\r\r<img t="$ \r\r- > b $ " src="data:,' + 'a'.repeat(900_000) + '"$ c\\\rplain\r\r     ![S](../secret.png)\r\rx'],
    ['hundreds of thousands of lines', '\r' + ('\r'.repeat(250_000) + '\n').repeat(4) + 'y'],
  ])('beside a stored frontmatter entry with %s that \\r ends is warned of by them', async (_what, entry) => {
    const docx = await planted(await exported('---\nzz: b\ntitle: T\n---\n\nMARK\n'), '<!-- a -->');
    const zip = await JSZip.loadAsync(docx);
    const part = 'docProps/custom.xml';
    const text = JSON.stringify(entry).slice(1, -1).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    zip.file(part, (await zip.file(part)!.async('string')).replace('zz: b', () => text));
    const back = await imported(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.markdown.length).toBeGreaterThan(entry.length);
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test.each([
    ['numbers', '<table data-digits="1000">\n<tr><td>\n' + ('1 '.repeat(1000) + '\n').repeat(20) + '</td></tr>\n</table>'],
    ['long numbers', '<table data-digit-grouping="comma">\n<tr><td>\n' + (('1'.repeat(800) + ' ').repeat(249) + '\n').repeat(49) + '</td></tr>\n</table>'],
    ['cells of a value', '<table data-digits="1000">\n' + '<tr><td data-mm-kind="number" data-mm-raw="1">1</td></tr>\n'.repeat(20_000) + '</table>'],
  ])('beside a table of thousands of %s, whose text is far longer than its tokens, is warned of by them', async (_what, table) => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + table));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  // A folder's name is thrice as long in a URL
  test.each([
    ['links', ('[a](b) '.repeat(1000) + '\n').repeat(100)],
    ['link definitions', '\n\n' + Array.from({ length: 100_000 }, (_, n) => '[' + n + ']:b').join('\n')],
    ['includes', '\n\n' + '<!-- include: a.md -->\n'.repeat(60_000)],
    ['an image\'s long path', '\n\n![S](' + 'a/../'.repeat(1000) + '../x.png)'],
  ])('beside %s in a section of a long folder is warned of by them', async (_what, hidden) => {
    const section = Array(3).fill('\u6f22'.repeat(79)).join('/') + '/1.md';
    put('paper/' + section, 'MARK\n');
    const back = await imported(await planted(await exported('<!-- include: ' + section + ' -->\n'), '<!-- a -->' + hidden));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('beside a long name of whose change goes on over hundreds of paragraphs and a section is warned of by it', async () => {
    put('paper/s/1.md', 'One.\n');
    const back = await imported(await plantedAt(await exported('P MARK\n\n<!-- include: s/1.md -->\n\nQ NEXT\n'),
      { MARK: '<!-- a -->\n\n{++x', NEXT: '<!-- a -->\n\n' + 'a\n\n'.repeat(600) + 'y++}{@' + 'N'.repeat(290_000) + '}' }));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test.each([
    ['tables that take far more text than they are written in', '[k]: ' + 'x'.repeat(4000) + '\n\n| a |\n| - |\n' + '| [a][k] |\n'.repeat(3300), ''],
    ['embeds of names that take far more text to say they can\'t be read', '', '<!-- embed: a' + '"'.repeat(80) + '.csv -->\n'],
  ])('beside %s is warned of by them', async (_what, table, embed) => {
    put('paper/s/1.md', 'MARK\n');
    const back = await imported(await plantedAt(await exported('NEXT\n\n<!-- include: s/1.md -->\n'),
      { MARK: '<!-- a -->\n\n' + table, NEXT: ('<!-- ' + 'a'.repeat(250_000) + ' -->\n\n').repeat(6) + (embed ? embed.repeat(60_000) : '<!-- embed: s/1.imported.md tables-only=true -->') }));
    expect(back.warnings.join()).toMatch(/hides more Markdown than import checks|<!-- embed: s/);
  });

  // With the most text a document with a table of 100,000 cells allows
  test.each([['a paper', 0, 2900], ['a paper with a large table', 100_000, 600]])('beside a table of quotes in a link\'s title, which take six times the text, is read in little memory in %s', async (_what, cells, rows) => {
    const files = new Map([['s/1.md', '[k]: a \'' + '"'.repeat(30_000) + '\'\n\n| a |\n| - |\n' + '| [a][k] |\n'.repeat(rows)]]);
    const paper = '<!-- embed: s/1.md tables-only=true -->\n\n' + ('<!-- ' + 'a'.repeat(250_000) + ' -->\n\n').repeat(38);
    const start = performance.now();
    expect(withParseLimits({ block: 350_000 + 4 * cells, blocks: 5_000_000 + 160 * cells, inline: 350_000 + 8 * cells, tables: 350_000 + 24 * cells }, () => imagesRead(paper, join(root, 'paper/m.md'), files)).others.size).toBeGreaterThan(0);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test.each([
    ['empty cells', '<td>'.repeat(70_000)],
    ['blank lines', '<td>\n' + '\n'.repeat(100_000) + '</td>'],
  ])('beside embeds again and again of a table of thousands of %s is warned of by them', async (_what, cells) => {
    put('paper/s/1.md', 'MARK\n');
    const docx = await plantedAt(await exported('ONE\n\n<!-- include: s/1.md -->\n'), {
      ONE: '<!-- a -->\n\n' + '<!-- embed: s/1.md tables-only=true -->\n\n'.repeat(19), MARK: '<!-- a -->\n\n<table><tr>' + cells + '</tr></table>' });
    rmSync(join(root, 'paper/s'), { recursive: true });
    expect((await imported(docx)).warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('beside an HTML table of hundreds of thousands of cells is warned of by them', async () => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n<table><tr>' + ('<td>'.repeat(60_000) + '\n').repeat(5) + '</tr></table>'));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('beside a table\'s cell of hundreds of thousands of lines by their character references is warned of by them', async () => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n<table><tr><td><pre>' + ('x&amp;#10;'.repeat(40_000) + '\n').repeat(5) + '</pre></td></tr></table>'));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('beside a table of thousands of empty cells leaves no more room for text than they take', async () => {
    const docx = await planted(await exported('MARK\n\n' + ('|' + '  |'.repeat(50) + '\n|' + ' - |'.repeat(50) + '\n' + ('|' + '  |'.repeat(50) + '\n').repeat(400))), '<!-- a -->\n\n' + ('[a](b) '.repeat(1000) + '\n\n').repeat(320));
    expect((await imported(docx)).warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('is read back with no more text and tables together than Node has room for', () => {
    const limits = { block: 3_000_000, blocks: 60_000_000, inline: 3_000_000, tables: 10_000_000 };
    const read = (text: number, cells: number) => () => {
      withParseLimits(limits, () => {
        for (let k = 0; k < text; k++) countInlineToken();
        countTable(cells);
      });
    };
    expect(read(1_900_000, 0)).not.toThrow();
    expect(read(0, 7_900_000)).not.toThrow();
    expect(read(1_900_000, 7_900_000)).toThrow('more than');
    const cells = { block: 40_000_000, blocks: 400_000_000, inline: 1, tables: 1 };
    expect(() => withParseLimits(cells, () => { for (let k = 0; k < 40; k++) countBlockTokens({}, 1_000_000); })).not.toThrow();
    expect(() => withParseLimits(cells, () => countBlockTokens({}, 5_000_000))).toThrow('more than');
    expect(() => withParseLimits(limits, () => countCopied(47_000_000))).not.toThrow();
    expect(() => withParseLimits(limits, () => countCopied(49_000_000))).toThrow('more than');
    expect(() => withParseLimits({ ...limits, characters: 39_000_000 }, () => {})).not.toThrow();
    expect(() => withParseLimits({ ...limits, characters: 41_000_000 }, () => {})).toThrow('more than');
  });

  test('counts as two tokens of text', () => {
    const read = (inline: number) => () => withParseLimits({ block: 1000, blocks: 10_000, inline, tables: 1 }, () => imagesRead('![](a) '.repeat(100), join(root, 'paper/m.md')));
    expect(read(199)).toThrow('more than');
    expect(read(200)().images).toEqual(new Set(['a']));
  });

  test('of the word data: alone allows the paper no more hidden text', async () => {
    const lines = ('<!-- ' + 'a'.repeat(250_000) + ' -->\n\n').repeat(41);
    const docx = await edited(await exported('MARK\n'), (_zip, xml) => xml.replace('MARK', () => '</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t xml:space="preserve">\u200B![data:](b.png)\n\n'
      + lines.replace(/</g, '&lt;').replace(/a{250000}/g, () => randomBytes(2000).toString('hex') + 'a'.repeat(246_000)) + '</w:t></w:r><w:r><w:t>'));
    expect((await imported(docx)).warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('in a note nothing refers to allows the paper no more hidden text', async () => {
    const docx = await planted(await exported('MARK\n\nA[^1].\n\n[^1]: n\n'), '<!-- a -->\n\n' + Array.from({ length: 41 }, () => '<!-- ' + randomBytes(2000).toString('hex') + 'a'.repeat(246_000) + ' -->\n\n').join(''));
    const zip = await JSZip.loadAsync(docx);
    const part = 'word/footnotes.xml';
    const note = '<w:footnote w:id="99"><w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>\u200B![A](data:image/png;base64,' + randomBytes(750_000).toString('base64') + ')\u200B</w:t></w:r></w:p></w:footnote>';
    zip.file(part, (await zip.file(part)!.async('string')).replace('</w:footnotes>', () => note + '</w:footnotes>'));
    expect((await imported(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))).warnings.join()).toContain('hides more Markdown than import checks');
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

  test.each([
    ['notes nothing refers to, beside thousands of paragraphs,', '<w:p><w:r><w:t>a</w:t></w:r></w:p>'.repeat(20_000), Array.from({ length: 15_000 }, (_, n) => '[^n' + n + ']: x').join('\n')],
    ['lines of code, beside a code block of as many,', '<w:p><w:pPr><w:pStyle w:val="CodeBlock"/></w:pPr><w:r><w:t>a</w:t>' + '<w:br/>'.repeat(900_000) + '</w:r></w:p>', '```\n' + 'a\n'.repeat(4_600_000) + '```'],
  ])('beside %s is warned of by them', async (_what, visible, hidden) => {
    const docx = await edited(await planted(await exported('MARK\n'), '<!-- a -->\n\nHIDDEN'), (zip, xml) => {
      // Past import's guard on how far a file decompresses
      zip.file('docProps/pad.xml', '<a>' + randomBytes(200_000).toString('base64') + '</a>');
      return xml.replace('HIDDEN', () => hidden).replace('<w:sectPr', () => visible + '<w:sectPr');
    });
    expect((await imported(docx)).warnings.join()).toContain('hides more Markdown than import checks');
  }, 60_000);

  test('beside tens of thousands of notes nothing refers to is warned of by them', async () => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + Array.from({ length: 60_000 }, (_, n) => '[^n' + n + ']: x').join('\n')));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  }, 30_000);

  test('beside a grid table of one column and millions of other bars is warned of by them', async () => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n+-+\n' + '|'.repeat(2_000_000) + '\n+-+'));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  // Bun reads the low byte of each character as base64, and in a long text
  // a [, and Node neither
  test.each([
    ['past ASCII', (base64: string) => [...base64].map(character => String.fromCharCode(character.charCodeAt(0) + 0x100)).join('')],
    ['after a [', (base64: string) => '[' + base64],
  ])('in a grid table\'s placeholder of characters %s is no image', async (_what, change) => {
    const base64 = Buffer.from(JSON.stringify({ rows: [{ cells: ['![S](../secret.png)'], header: false }] })).toString('base64');
    put('secret.png', PNG);
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n<!-- MANUSCRIPT_GRID_TABLE:' + change(base64) + ' -->'));
    const zip = await JSZip.loadAsync(await exported(back.markdown));
    expect(Object.keys(zip.files).filter(name => /media\/./.test(name))).toEqual([]);
    expect(back.warnings).toEqual([]);
  });

  // Bun's regexes repeat a group as often without an error, so under Node
  test.skipIf(!Bun.which('node'))('beside a tag with millions of > on lines is read under Node', async () => {
    const contents = 'import { hasEndlessLine } from \'./code-regions\';\n'
      + 'console.log(hasEndlessLine(\'<img\\n\' + \'>\'.repeat(4_000_000)), hasEndlessLine(\'<img\' + (\'\\n\' + \'>\'.repeat(280_000)).repeat(33)));';
    const { outputFiles } = await build({ stdin: { contents, resolveDir: import.meta.dir, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'error' });
    const { stdout, stderr } = spawnSync('node', ['-'], { input: outputFiles[0].text, encoding: 'utf8' });
    expect(stderr).toBe('');
    expect(stdout.trim()).toBe('true false');
  });

  test.each([['after a comment', '<!-- a -->\n\n'], ['alone', '']])('of a path longer than any disk takes, %s, is named and not resolved', async (_what, before) => {
    put('secret.png', PNG);
    const back = await imported(await planted(await exported('MARK\n'), before + '![S](' + 'a/../'.repeat(1000) + '../secret.png)'));
    expect(back.warnings).toHaveLength(1);
    expect(back.warnings[0]).toContain('hides Markdown that isn\'t an image alone, which the next export would read. Check it: a/../a/../');
  });

  // As where V8 has an error in a cell that Bun's engine hasn't
  test('is warned of where the reading back caught an error itself', () => {
    expect(withParseLimits({ block: 1, blocks: 1, inline: 1, tables: 1 }, () => 1)).toBe(1);
    expect(() => withParseLimits({ block: 1, blocks: 1, inline: 1, tables: 1 }, () => { couldNotRead(); return 1; })).toThrow('more than');
    couldNotRead();
    expect(withParseLimits({ block: 1, blocks: 1, inline: 1, tables: 1 }, () => 1)).toBe(1);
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
    const markdown = image(3000) + '\n' + ('\n<!-- ' + image(9_000_000) + ' -->\n').repeat(4);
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

  test('beside tables of a section with an image of data, embedded again and again, gives no warning', async () => {
    put('paper/s.md', '| a |\n| - |\n| ![A](data:image/png;base64,' + randomBytes(3_000_000).toString('base64') + ') |\n');
    const docx = await exported('<!-- c -->\n\n<!-- include: s.md -->\n\n' + '<!-- embed: s.md tables-only=true -->\n\nP.\n\n'.repeat(10));
    rmSync(join(root, 'paper/s.md'));
    const back = await imported(docx);
    expect(back.warnings).toEqual([]);
  }, 60_000);

  // Bun and V8 read these differently, so their length counts, though their
  // data is left out of what import reads back
  test.each([
    ['in a comment', 'b <!-- DATA --> ![S](../secret.png)'],
    ['in a tag', 'b <a DATA> ![S](../secret.png)'],
    ['on the lines of a tag', 'b <a x=LINES> ![S](../secret.png)'],
  ])('after a long data URI %s is warned of', async (_what, text) => {
    put('secret.png', PNG);
    const data = 'data:image/png;base64,' + randomBytes(6_000_000).toString('base64');
    const hidden = text.replace('DATA', () => data).replace('LINES', () => data.replace(/.{20}/g, '$&\n'));
    expect((await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + hidden))).warnings.join()).toContain('hides more Markdown than import checks');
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

  test.each([['```', '```'], ['<pre>', '</pre>'], ['<?', '?>'], ['{>>', '<<}']])('beside comments that end what hidden text opens with %s is warned of by them', async (opener, end) => {
    const cells = '|'.repeat(181) + '\n' + '|-'.repeat(180) + '|\n' + 'x\n'.repeat(362) + '\n';
    const back = await imported(await plantedAt(await exported('ONE\n\nTWO\n'), { ONE: '<!-- a -->\n\n' + opener, TWO: '<!--\n' + end + '\n\n' + cells.repeat(25) + '-->' }));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test('that embedded tables past import\'s cells but not export\'s bring in is warned of', async () => {
    put('secret.png', PNG);
    put('paper/a.md', 'ONE\n');
    const wide = '\n\n' + '| a '.repeat(100) + '|\n' + '|---'.repeat(100) + '|\n' + ('| b '.repeat(100) + '|\n').repeat(40);
    const table = '\n\n<table>\n<tr><td>\n\n![S](../secret.png)\n\n</td></tr>\n</table>\n';
    const embed = '<!-- embed: a.md tables-only=true -->';
    const docx = await plantedAt(await exported('TWO\n\n<!-- include: a.md -->\n'), { ONE: '<!-- a -->\n\n{>>' + wide + wide + table + '<<}', TWO: '<!-- a -->\n\n' + ('{>>\n\n' + embed + '\n\n<<}\n\n').repeat(20) + embed });
    rmSync(join(root, 'paper/a.md'));
    expect((await imported(docx)).warnings.join()).toMatch(/Check it: |them there: \.\.\/secret|hides more Markdown than import checks/);
  });

  test('beside tables whose rows lack most of their cells is warned of by them', async () => {
    put('secret.png', PNG);
    const bare = '\n\n' + '|'.repeat(256) + '\n' + '|-'.repeat(255) + '|\n' + 'x\n'.repeat(255);
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->' + bare.repeat(30) + '\n![S](../secret.png)'));
    expect(back.warnings.join()).toContain('hides more Markdown than import checks');
  });

  test.each([
    ['nested in HTML thousands deep', '<div>\n' + '<table>\n'.repeat(20000) + '</table>\n'.repeat(20000)],
    ['of links that name one long definition', '[r]: http://' + 'a'.repeat(3000) + '\n\n| a |\n| --- |\n' + '| [r] |\n'.repeat(20000)],
  ])('beside an embed of a section\'s tables %s is read within a budget', async (_what, tables) => {
    put('paper/a.md', 'ONE\n');
    const docx = await plantedAt(await exported('<!-- include: a.md -->\n\nTWO\n'), { ONE: '<!-- a -->\n\n' + tables, TWO: '<!-- a -->\n\n<!-- embed: a.md tables-only=true -->' });
    rmSync(join(root, 'paper/a.md'));
    const start = performance.now();
    expect((await imported(docx)).warnings.join()).toMatch(/Check it: |hides more Markdown than import checks/);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  // The tables' links take all but some of what import lets tables write, or
  // pass it, so a.md may not fit after them
  test.each([800, 812, 816, 820, 824, 828, 840])('in a section after a table of %d long links is warned of', async rows => {
    put('secret.png', PNG);
    put('paper/a.md', 'ONE\n');
    put('paper/b.md', 'THREE\n');
    const docx = await plantedAt(await exported('TWO\n\n<!-- include: a.md -->\n\n<!-- include: b.md -->\n'), {
      ONE: '<!-- a -->\n\n![S](../secret.png)\n\n' + 'w '.repeat(20000),
      TWO: '<!-- a -->\n\n<!-- embed: b.md tables-only=true -->',
      THREE: '<!-- a -->\n\n[r]: http://' + 'a'.repeat(3000) + '\n\n| a |\n| --- |\n' + '|[r]|\n'.repeat(rows),
    });
    rmSync(join(root, 'paper/a.md'));
    rmSync(join(root, 'paper/b.md'));
    expect((await imported(docx)).warnings.join()).toMatch(/Check it: .*<!-- include: a\.md -->|them there: \.\.\/secret/);
  });

  test('beside hundreds of embeds of a section\'s tables is read within a budget', async () => {
    put('paper/a.md', '| a |\n| --- |\n' + '| b |\n'.repeat(4000));
    const docx = await planted(await exported('<!-- include: a.md -->\n\nMARK\n'), '<!-- a -->' + '\n\n<!-- embed: a.md tables-only=true -->'.repeat(1000));
    rmSync(join(root, 'paper/a.md'));
    const start = performance.now();
    expect((await imported(docx)).warnings.join()).toMatch(/Check it: <!-- embed: a\.md tables-only=true -->|hides more Markdown than import checks/);
    expect(performance.now() - start).toBeLessThan(10000);
  });

  test('in sections that hidden includes repeat many times over is not read over and over', async () => {
    const names = Array.from({ length: 12 }, (_, i) => 's' + i + '.md');
    names.forEach((name, i) => put('paper/' + name, 'W' + i + 'W\n'));
    const docx = await exported(names.map(name => '<!-- include: ' + name + ' -->').join('\n\n') + '\n');
    names.forEach(name => rmSync(join(root, 'paper', name)));
    const twice = Object.fromEntries(names.map((_, i) => ['W' + i + 'W', '<!-- a -->' + (i < 11 ? ('\n\n<!-- include: s' + (i + 1) + '.md -->').repeat(2) : ' ' + '*a* '.repeat(5000))]));
    const start = performance.now();
    expect((await imported(await plantedAt(docx, twice))).warnings.join()).toContain('Check it: <!-- include: s');
    expect(performance.now() - start).toBeLessThan(5000);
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
    else expect(same.warnings).toEqual([]);
  });

  test.each([
    ['takes out the note of a missing key', '- i\n\nCitation data for @k was not found in the bibliography file.\n\n    ![S](../secret.png)'],
    ['puts a table in', '<table><tr><td>x</td></tr></table>\n<!-- embed: none.csv -->\n![S](../secret.png)'],
  ])('brought in by hidden text once export %s before it is said to be outside the folder', async (_step, hidden) => {
    put('secret.png', PNG);
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n' + hidden));
    expect(back.warnings.join()).toContain('Check that you want them there: ../secret.png.');
  });

  test('that a link definition alone in hidden text could name is warned of', async () => {
    const back = await imported(await planted(await exported('MARK\n'), '<!-- a -->\n\n[r]: ../secret.png'));
    expect(back.warnings.join()).toContain('hides Markdown that isn\'t an image alone, which the next export would read. Check it: [R]: ../secret.png.');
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
});
