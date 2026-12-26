import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { markdownFileOutput } from './markdown-embed-import';
import { projectFiles } from './project-files';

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
  const project = projectFiles(() => [], '');
  const result = await convertDocx(docx, undefined, { markdownFileAvailable: output.available, pictures: () => output.pictures(project) });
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
  test.each(['.git/HEAD', '_quarto.yml', 'analysis.Rproj'])('keeps a path in the project that %s starts, in the paper and a section', async marker => {
    put(marker, '');
    put('out/x.png', PNG);
    put('paper/figs/1.md', '![B](../../out/x.png){#fig-2}\n');
    const docx = await exported('See @fig-1.\n\n![A](../out/x.png){#fig-1}\n\n<!-- include: figs/1.md -->\n');
    rmSync(join(root, 'paper/figs/1.md'));
    const back = await imported(docx);
    expect(back.markdown).toContain('![A](../out/x.png){#fig-1');
    expect(back.markdown).toContain('See @fig-1.');
    expect([...back.markdownFiles!.values()].join()).toContain('![B](../../out/x.png){#fig-2');
    expect(back.images).toBeUndefined();
    expect(back.warnings).toEqual([]);
  });

  test('in an edited section keeps a path in the paper\'s own folder without a project', async () => {
    put('paper/x.png', PNG);
    put('paper/figs/1.md', 'Draft.\n\n![A](../x.png)\n');
    const docx = await exported('<!-- include: figs/1.md -->\n');
    rmSync(join(root, 'paper/figs/1.md'));
    const back = await imported(await edited(docx, (_zip, xml) => xml.replace('Draft.', 'Revised.')));
    expect(back.markdownFiles!.get('figs/1.md')).toContain('Revised.\n\n![A](../x.png)');
    expect(back.images).toBeUndefined();
    expect(back.warnings).toEqual([]);
  });

  test.each(['same', 'different', 'missing'])('in a section goes beside the paper for a path outside the project (%s file)', async file => {
    put('out/x.png', PNG);
    put('paper/figs/1.md', '![A](../../out/x.png)\n');
    const docx = await exported('<!-- include: figs/1.md -->\n');
    rmSync(join(root, 'paper/figs/1.md'));
    if (file === 'missing') rmSync(join(root, 'out/x.png'));
    if (file === 'different') put('out/x.png', OTHER);
    const back = await imported(docx);
    expect(back.markdownFiles!.get('figs/1.md')).toContain('![A](../m/x.png)');
    expect(readFileSync(join(root, 'paper/m/x.png')).equals(PNG)).toBe(true);
    expect(back.warnings).toEqual(['The picture\'s path ../out/x.png is outside the project, so the Markdown names the copy in m/x.png.']);
  });

  test('that export couldn\'t embed gives the same warning for a path outside the project whether a file is there or not', async () => {
    const docx = await exported('![A](../out/x.png)\n');
    const missing = await imported(docx);
    put('out/x.png', PNG);
    const present = await imported(docx);
    expect(present.warnings).toEqual(missing.warnings);
    expect(present.warnings).toEqual(['The Word document has no picture for ../out/x.png. Import skips paths outside the project.']);
    expect(present.markdown).toContain('![A](../out/x.png)');
  });

  test('that a coauthor replaced goes in the folder named after the paper, and leaves the old one', async () => {
    put('.git/HEAD', '');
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
    put('.git/HEAD', '');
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
    put('.git/HEAD', '');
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

  /** With a crafted run of hidden text in place of MARK */
  const planted = (docx: Uint8Array, hidden: string) => edited(docx, async (zip, xml) => {
    const run = () => '</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr>'
      + ('\u200B' + hidden).split('\n').map(line => '<w:t xml:space="preserve">' + line.replace(/</g, '&lt;') + '</w:t>').join('<w:br/>')
      + '</w:r><w:r><w:t xml:space="preserve">';
    const notes = await zip.file('word/footnotes.xml')?.async('string');
    if (notes) zip.file('word/footnotes.xml', notes.replace('MARK', run));
    return xml.replace('MARK', run);
  });

  /** All but that the section's file, which is there, is kept */
  const pictureWarnings = ({ warnings }: { warnings: string[] }) => warnings.filter(warning => !/^Kept figs\/\d\.md/.test(warning));

  test.each([
    ['after a comment', 'Before MARK after.', '<!-- a -->![S](../secret.png)'],
    ['after a comment, as HTML', 'Before MARK after.', '<!-- a --><img src="../secret.png">'],
    ['after an empty comment', 'Before MARK after.', '<!-->![S](../secret.png) -->'],
    ['after a comment and a space', 'MARK after.', ' <!-- a --> ![S](../secret.png)'],
    ['on the line after a comment', 'MARK', '<!-- a -->\n![S](../secret.png)'],
    ['in a note', 'Before.[^1]\n\n[^1]: Note MARK.', '<!-- a -->![S](../secret.png)'],
    ['with a link definition', 'MARK', '<!-- a -->\n\n[r]: ../secret.png\n\n![r]'],
    ['in a tracked change', 'Before MARK after.', '<!-- a -->{++![S](../secret.png)++}'],
    ['in a heading', '# MARK', '<!-- a -->![S](../secret.png)'],
    ['in a table', '| a |\n| --- |\n| MARK |', '<!-- a -->![S](../secret.png)'],
    ['after a line break in a heading', '# Before<br>MARK', '<!-- a -->![S](../secret.png)'],
    ['in a section', '<!-- include: figs/1.md -->', '<!-- a -->![S](../../secret.png)'],
    ['in a section\'s note', '<!-- include: figs/2.md -->', '<!-- a -->![S](../../secret.png)'],
  ])('brought in by hidden text %s is said to be outside the folder', async (_where, markdown, hidden) => {
    put('.git/HEAD', '');
    put('secret.png', PNG);
    put('paper/figs/1.md', 'Before MARK after.\n');
    put('paper/figs/2.md', 'Before.[^1]\n\n[^1]: Note MARK after.\n');
    const docx = await exported(markdown + '\n');
    expect(pictureWarnings(await imported(docx))).toEqual([]);
    const back = await imported(await planted(docx, hidden));
    expect(back.warnings.join()).toContain('files outside the paper\'s folder that the next export would copy into Word. Check that you want them there: ../secret.png.');
    expect(back.written.filter(path => !path.endsWith('.md'))).toEqual([]);
  });

  test('brought in by hidden text from outside the project is said to be skipped, whether a file is there or not', async () => {
    const docx = await planted(await exported('Before MARK after.\n'), '<!-- a -->![S](../secret.png)<img src="//e.com/x.png">');
    const gone = await imported(docx);
    put('secret.png', PNG);
    expect(gone.warnings).toEqual(['The Word document has no picture for ../secret.png. Import skips paths outside the project.']);
    expect((await imported(docx)).warnings).toEqual(gone.warnings);
  });

  test('that hidden text names as a file: URL, which export reads from the disk, is said to be outside the folder', async () => {
    put('.git/HEAD', '');
    put('secret.png', PNG);
    const back = await imported(await planted(await exported('Before MARK after.\n'), '<!-- a --><img src="file:/../../secret.png"><img src="ftp://e.com/x.png">'));
    expect(back.warnings).toEqual(['The Word document has no picture for these images, which are files outside the paper\'s folder that the next export would copy into Word. Check that you want them there: file:/../../secret.png.']);
  });

  test('in a hidden note that hidden text or another note refers to is said to be outside the folder', async () => {
    put('.git/HEAD', '');
    put('secret.png', PNG);
    const back = await imported(await planted(await exported('Before MARK after.\n'), '<!-- a -->x[^p]\n\n[^p]: Y.[^q]\n\n[^q]: ![S](../secret.png)'));
    expect(back.warnings.join()).toContain('Check that you want them there: ../secret.png.');
  });

  test('in a figure\'s caption, which export writes as text, gets no warning beside a comment with an image', async () => {
    put('output/x.png', PNG);
    const paper = '![Flow ![icon](../output/x.png) chart](gone.png){#fig-a}\n\nText.<!-- ![O](../output/x.png) -->\n';
    const back = await imported(await exported(paper));
    expect(back.markdown).toBe(paper);
    expect(back.warnings).toEqual(['The Word document has no picture for these images, and no file is there: gone.png.']);
  });

  const outside = 'Check that you want them there: ../secret.png.';
  test('that hidden text names among more than import reads gets no warning, nor does it take long', async () => {
    put('.git/HEAD', '');
    put('secret.png', PNG);
    const docx = await exported('Before MARK after.\n'), image = '<!-- a -->![S](../secret.png)\n\n';
    // Each of which ran out of memory, or took minutes, in V8
    for (const hidden of [
      'a\n\n'.repeat(400_000), '[r]: ' + 'a'.repeat(100_000) + '.png\n\n' + '![r] '.repeat(10_000), '> > \n      - a\n'.repeat(70_000), ';base64,' + '==a'.repeat(400_000),
      '[r]: data:image/png;base64,' + 'iVBORw0KGgoA'.repeat(80_000) + '\n\n' + '![r]'.repeat(1_000),
    ]) expect((await imported(await planted(docx, image + hidden))).warnings).toEqual([]);
  }, 30_000);

  test('that hidden text names is looked for in the first 10,000 characters of it, in all its sections', async () => {
    put('.git/HEAD', '');
    put('secret.png', PNG);
    const sections = Array.from({ length: 12 }, (_, n) => 's' + n + '/a.md');
    for (const file of sections) put('paper/' + file, 'Before MARK after.\n');
    let docx = await exported(sections.map(file => '<!-- include: ' + file + ' -->\n').join('\n'));
    for (const _ of sections) docx = await planted(docx, '<!-- a -->![S](../../secret.png)' + ' word'.repeat(300));
    expect((await imported(docx)).warnings.filter(warning => !warning.startsWith('Kept '))).toEqual([expect.stringMatching(/there: (?:s\d+\/\.\.\/)*\.\.\/secret\.png\.$/)]);
    const long = await planted(await exported('Before MARK after.\n'), '<!-- a -->![S](../secret.png)' + ' word'.repeat(2_100));
    expect((await imported(long)).warnings).toEqual([]);
  });

  test('that hidden text names is told of whatever else the document has, in no longer', async () => {
    // Text that takes minutes to read as Markdown, which import doesn't read
    // for images: in a comment, a Word comment and its author's name, a
    // style's name in a list, or among a lot that Word shows
    put('.git/HEAD', '');
    put('secret.png', PNG);
    const letters = 'abcdefghijklmnopqrstuvwxyz0123456789', image = '<!-- a -->![S](../secret.png)';
    const quotes = Array.from({ length: 20_000 }, (_, i) => '>' + letters[i * 7919 % 36] + '\n>>>><p\n').join('') + '\n\n> q\nz \\begin{align}x\\end{align}\n\n> \\begin{align}\n> x\n> \\end{align}\n';
    const attribute = quotes.replace(/</g, '&lt;').replace(/\n/g, '&#10;');
    expect((await imported(await planted(await exported('Before MARK after.\n'), image + '\u200B<!-- b\n\n' + quotes + '\n-->'))).warnings.join()).toContain(outside);
    const docx = await planted(await exported('---\nstyles:\n  Box:\n    font: Arial\n---\n\nBefore MARK after {==a==}{>>@Ann (2024-01-01 10:00) | WORDS<<}.\n\n- Item\n\n  <!-- style: Box -->\n\n  In box.\n\n  <!-- /style -->\n'), image);
    const part = (name: string, place: string, text: string) => edited(docx, async (zip, xml) => {
      const old = await zip.file(name)!.async('string');
      expect(old).toContain(place);
      zip.file(name, old.replace(place, () => text));
      return xml;
    });
    for (const slow of [
      await part('word/comments.xml', 'WORDS', quotes.replace(/</g, '&lt;').replace(/\n/g, '</w:t><w:br/><w:t xml:space="preserve">')),
      await part('word/comments.xml', 'Ann', attribute),
      await part('docProps/custom.xml', '{"Box"', '{"Box\\n\\n' + '> > \\n      - ?\\n'.repeat(20_000) + '"'),
      await edited(docx, (_zip, xml) => xml.replace('after', () => 'Some words. '.repeat(170_000))),
    ]) expect((await imported(slow)).warnings.join()).toContain(outside);
  }, 30_000);

  test('in a comment that ends in --->, or in one that starts a line, gets no warning', async () => {
    put('output/x.png', PNG);
    const figure = '<!-- old --> ![O](../output/x.png) <!-- /old -->';
    const paper = 'Text <!-- old ---> ![O](../output/x.png) <!-- end --> more.\n\nFirst.\n\n' + figure + '\n\nLast.\n';
    const docx = await exported(paper), back = await imported(docx);
    expect(back.warnings).toEqual([]);
    expect(back.markdown).toBe(paper);
    // As Shift+Enter and Delete at a paragraph's end join the next to it
    const joined = await edited(docx, (_zip, xml) => {
      const at = xml.indexOf('</w:p>', xml.indexOf('First.'));
      return xml.slice(0, at) + '<w:r><w:br/></w:r>' + xml.slice(at + 6).replace(/^<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>)?/s, '');
    });
    const edit = await imported(joined);
    // In one comment then, as the line would start a block that shows it
    expect(edit.markdown).toContain('First.<br><!-- old ![O](../output/x.png) /old -->\n');
    expect(edit.warnings).toEqual([]);
  });

  test('in a hidden figure whose paragraph an edit joins to the one before, which goes in one comment, gets no warning', async () => {
    put('.git/HEAD', '');
    put('output/x.png', PNG);
    const join = (xml: string) => {
      const at = xml.indexOf('</w:p>', xml.indexOf('First.'));
      return xml.slice(0, at) + xml.slice(at + 6).replace(/^\s*<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>)?/s, '');
    };
    for (const shown of ['', '![A](../output/x.png){width=1 height=1}\n\n', 'Text <!-- old ---> ![O](../output/x.png) <!-- end --> more.\n\n', 'See [the flow](../output/x.png).\n\n', 'It was `../output/x.png`, or ../output/x.png.\n\n', '<!-- why --> ![O](../../output/x.png) <!-- /why -->\n\n', '<!-- was --> ![P](../output/x.png) <!-- /was -->\n\n']) {
      const back = await imported(await edited(await exported(shown + 'First.\n\n<!-- old --> ![O](../output/x.png) <!-- /old -->\n\nLast.\n'), (_zip, xml) => join(xml)));
      expect(back.markdown).toBe(shown + 'First.<!-- old ![O](../output/x.png) /old -->\n\nLast.\n');
      expect(back.warnings).toEqual([]);
    }
    // Or in a comment of R Markdown's kind, whether its file is there or not
    put('output/Figure 1.png', PNG);
    for (const old of ['../output/x.png', '../output/gone.png', '../output/Figure%201.png', '<../output/Figure 1.png>']) {
      const back = await imported(await edited(await exported('First.\n\n<!--- ![O](' + old + ') --->\n\nLast.\n'), (_zip, xml) => join(xml)));
      expect(back.markdown).toContain('First.<!--- ![O](' + old + ') -');
      expect(back.warnings).toEqual([]);
    }
  });

  test('in an R Markdown comment in an HTML table\'s cell gets no warning', async () => {
    put('.git/HEAD', '');
    put('output/x.png', PNG);
    // Nor beside a link to it
    for (const text of ['A', '<a href="../output/x.png">Flow</a>']) {
      const paper = '<table>\n  <tr>\n    <td>\n      <p>' + text + '<!--- <img src="../output/x.png"> ---></p>\n    </td>\n  </tr>\n</table>\n';
      expect((await imported(await exported(paper))).warnings).toEqual([]);
    }
  });

  test('in a hidden comment stays in it, also after a blank line, and gets no warning', async () => {
    put('.git/HEAD', '');
    put('secret.png', PNG);
    for (const markdown of ['Before MARK after.', 'MARK after.', 'MARK', '# Before MARK after']) {
      const back = await imported(await planted(await exported(markdown + '\n'), '<!-- a\n\n![S](../secret.png) -->'));
      expect(back.warnings).toEqual([]);
      expect(back.markdown).toContain('![S](../secret.png) -->');
      expect(Object.keys((await JSZip.loadAsync(await exported(back.markdown))).files).filter(name => name.startsWith('word/media/'))).toEqual([]);
    }
  });

  test('commented out gets no warning, however large its data', async () => {
    const data = '<!-- ![A](data:image/png;base64,' + 'iVBORw0KGgoA'.repeat(200_000) + ') -->';
    expect((await imported(await exported('Text.' + data + '\n'))).warnings).toEqual([]);
  });

  test.each([
    ['a link\'s address', '[h]: https://e.com'],
    ['a note that nothing refers to', '[^old]: See ![X](../output/x.png).'],
  ])('gets no warning of %s that typed text brings out of its comment', async (_what, hidden) => {
    put('output/x.png', PNG);
    const paper = 'First.\n\n<!--\nOld text! See [home][h].\n\n' + hidden + '\n-->\n\nLast.\n';
    const docx = await edited(await exported(paper), (_zip, xml) => xml.replace(/<w:r>(?=(?:(?!<\/w:r>).)*&lt;!--)/s, run => '<w:r><w:t xml:space="preserve">New. </w:t></w:r>' + run));
    const back = await imported(docx);
    expect(back.markdown).toContain('New. <!--');
    expect(back.warnings).toEqual([]);
  });

  test('outside the paper\'s folder keeps its path past comments that hold images, with no warning', async () => {
    put('.git/HEAD', '');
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
