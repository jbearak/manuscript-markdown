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

  describe('pasted in the Markdown', () => {
    const uri = (data: string | Uint8Array, type = 'png') => 'data:image/' + type + ';base64,' + Buffer.from(data).toString('base64');
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
    const jpg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z', 'base64');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><path/></svg>';

    test('keeps the label, title and attributes, and gives repeated pictures one file by their contents', async () => {
      put('paper/m/image.png', OTHER);
      const paper = '![A *map*](' + uri(PNG, 'jpeg') + ' "T"){width=30}\n\nAgain ![A][r] and <img alt="B" src="' + uri(svg, 'svg+xml') + '" title="T" width="2">.\n\n[r]: ' + uri(PNG) + ' "R"\n';
      const docx = await exported(paper);
      const back = await imported(docx);
      expect(back.markdown).toBe('![A *map*](m/image-2.png "T"){width=30}\n\nAgain ![A](m/image-2.png "R") and <img alt="B" src="m/image.svg" title="T" width="2">.\n');
      expect(back.warnings).toEqual(['Saved 2 pictures from the Word document: m/image-2.png, m/image.svg.']);
      expect(readFileSync(join(root, 'paper/m/image.png')).equals(OTHER)).toBe(true);
      expect(readFileSync(join(root, 'paper/m/image-2.png')).equals(PNG)).toBe(true);
      expect(readFileSync(join(root, 'paper/m/image.svg'), 'utf8')).toBe(svg);
      expect((await convertDocx(docx)).markdown).toContain(uri(PNG));
    });

    test.each([['gif', gif], ['jpg', jpg]] as const)('the next export embeds the %s, and import keeps it', async (format, bytes) => {
      const back = await imported(await exported('![A](<' + uri(bytes) + '>){width=1 height=1}\n'));
      expect(back.markdown).toBe('![A](m/image.' + format + '){width=1 height=1}\n');
      const docx = await exported(back.markdown);
      const zip = await JSZip.loadAsync(docx);
      expect(await zip.file('word/media/image0.' + format)!.async('nodebuffer')).toEqual(bytes);
      const again = await imported(docx);
      expect(again.markdown).toBe(back.markdown);
      expect(again.written).toEqual([]);
      expect(again.warnings).toEqual([]);
    });

    test('is saved with what comes after its end, as in a phone\'s HDR photo', async () => {
      for (const [format, bytes] of [['png', PNG], ['gif', gif], ['jpg', jpg]] as const) {
        const more = Buffer.concat([bytes, jpg]);
        const back = await imported(await exported('![A](' + uri(more) + ')\n'));
        expect(back.written).toEqual(['paper/m/image.' + format]);
        expect(readFileSync(join(root, back.written[0])).equals(more)).toBe(true);
        rmSync(join(root, back.written[0]));
      }
    });

    test('uses the section\'s own path, even in a note, and keeps changes and comments', async () => {
      const image = '![A](' + uri(PNG) + ')';
      put('paper/parts/s.md', 'In a section ' + image + '.[^n]\n\n[^n]: See ' + image + '.\n');
      const paper = '<!-- include: parts/s.md -->\n\n- {++' + image + '++}\n\n| Map |\n| --- |\n| ' + image + ' |\n\n{==' + image + '==}{>>@Ann (2026-01-01 10:00) | note<<}\n';
      const docx = await exported(paper);
      rmSync(join(root, 'paper/parts/s.md'));
      const back = await imported(docx);
      expect(back.markdownFiles!.get('parts/s.md')).toBe('In a section ![A](../m/image.png).[^n]\n\n[^n]: See ![A](../m/image.png).\n');
      expect(back.markdown).toBe(paper.replaceAll(uri(PNG), 'm/image.png'));
      expect(back.written).toEqual(['paper/parts/s.md', 'paper/m/image.png']);
    });

    test('leaves incomplete or unsupported data and commented-out pictures alone', async () => {
      const broken = Buffer.from(PNG);
      broken.writeUInt32BE(50, 33); // no whole IDAT before IEND
      const data = [PNG.subarray(0, 8), PNG.subarray(0, -1), broken, gif.subarray(0, -1), jpg.subarray(0, -2),
        Buffer.from('ffd8ffc00002ffda0002ffd9', 'hex'), '<svg><g/>', '<svg/', 'not a picture', 'RIFFxxxxWEBP'];
      const paper = [...data.map(bytes => '![A](' + uri(bytes) + ')'), 'A <!-- ![A](' + uri(PNG) + ') --> b.'].join('\n\n') + '\n';
      const back = await imported(await exported(paper));
      expect(back.markdown).toBe(paper);
      expect(back.written).toEqual([]);
      expect(back.warnings).toEqual([]);
    });

    test('writes no file for a note nothing references', async () => {
      const docx = await exported('A.[^n]\n\n[^n]: ![A](' + uri(PNG) + ')\n');
      const back = await imported(await edited(docx, (_zip, xml) => xml.replace(/<w:footnoteReference [^>]*\/>/g, '')));
      expect(back.markdown).toBe('A.\n');
      expect(back.written).toEqual([]);
    });
  });
});
