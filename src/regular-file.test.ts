import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import JSZip from 'jszip';
import { assertNotSpecialFile, readRegularFile, readRegularFileSync } from './regular-file';
import { readBibliographyFile } from './preview/preview-citations';
import { loadStyle } from './csl-loader';
import { convertMdToDocx } from './md-to-docx';
import { readBibIfRegular } from './cli';

// A path an untrusted document names can be a device or a FIFO, whose read
// never ends; each reader of such a path reads only a regular file.
describe.skipIf(process.platform === 'win32')('reads of paths a document names', () => {
  test('readRegularFileSync reads a file and refuses a device or a FIFO without blocking', () => {
    const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
    try {
      writeFileSync(join(dir, 'a.txt'), 'abc');
      expect(readRegularFileSync(join(dir, 'a.txt')).toString()).toBe('abc');
      expect(() => readRegularFileSync('/dev/null')).toThrow(/Not a regular file/);
      const fifo = join(dir, 'pipe');
      if (spawnSync('mkfifo', [fifo]).status === 0) {
        expect(() => readRegularFileSync(fifo)).toThrow(/Not a regular file/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('assertNotSpecialFile refuses a FIFO or device, which the extension checks before VS Code reads a .docx', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
    try {
      writeFileSync(join(dir, 'a.docx'), 'abc');
      await assertNotSpecialFile(join(dir, 'a.docx'));
      await assertNotSpecialFile(join(dir, 'gone.docx'));
      await expect(assertNotSpecialFile('/dev/zero')).rejects.toThrow(/Not a regular file/);
      symlinkSync('/dev/zero', join(dir, 'zero.docx'));
      await expect(assertNotSpecialFile(join(dir, 'zero.docx'))).rejects.toThrow(/Not a regular file/);
      const fifo = join(dir, 'pipe.docx');
      if (spawnSync('mkfifo', [fifo]).status === 0) {
        await expect(assertNotSpecialFile(fifo)).rejects.toThrow(/Not a regular file/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the CLI imports no .docx that is a FIFO, whose read never ends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
    try {
      const fifo = join(dir, 'pipe.docx');
      if (spawnSync('mkfifo', [fifo]).status !== 0) return;
      const run = spawnSync(process.execPath, [join(__dirname, 'cli.ts'), fifo], { timeout: 20000, encoding: 'utf8' });
      expect(run.signal).toBeNull();
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('Not a regular file');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  test('the preview reads no bibliography that is not a regular file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
    try {
      symlinkSync('/dev/null', join(dir, 'refs.bib'));
      expect(readBibliographyFile(join(dir, 'paper.md'), 'refs.bib', undefined)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reads no CSL style file that links to a device', () => {
    const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
    try {
      symlinkSync('/dev/zero', join(dir, 'style.csl'));
      expect(() => loadStyle(join(dir, 'style.csl'))).toThrow(/Not a regular file/);
      // Nor where it's looked for as a bundled style, its name and .csl
      // in the bundled styles' folder, which a relative name leaves
      symlinkSync('/dev/zero', join(dir, 'other.csl.csl'));
      const name = relative(join(__dirname, 'csl-styles'), join(dir, 'other.csl'));
      expect(() => loadStyle(name)).toThrow(/Not a regular file/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('export embeds no image that links to a device', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
    try {
      symlinkSync('/dev/null', join(dir, 'x.png'));
      const { docx, warnings } = await convertMdToDocx('![](x.png)\n', { sourceDir: dir });
      const zip = await JSZip.loadAsync(docx);
      expect(Object.keys(zip.files).filter(n => n.startsWith('word/media/'))).toEqual([]);
      expect(warnings.join('\n')).toMatch(/x\.png/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('export embeds no file named as an image that is not one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
  try {
    writeFileSync(join(dir, 'key.png'), '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n');
    writeFileSync(join(dir, 'key.svg'), 'password=hunter2\n');
    writeFileSync(join(dir, 'page.svg'), '<html><body>secret <svg></svg></body></html>');
    writeFileSync(join(dir, 'skip.svg'), '<!-- a --><html>secret<!-- b --><svg></svg></html>');
    writeFileSync(join(dir, 'tail.svg'), '<!DOCTYPE x [] secret text ><svg></svg>');
    // A PNG of another name, and an SVG with a prolog, are pictures
    writeFileSync(join(dir, 'photo.jpg'), Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0)));
    writeFileSync(join(dir, 'ok.svg'), '\uFEFF<?xml version="1.0"?>\n<!-- c -->\n<!DOCTYPE svg [<!-- Author\'s note --><!ENTITY a "Pressure [kPa]">]>\n<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
    writeFileSync(join(dir, 'prefixed.svg'), '<svg:svg xmlns:svg="http://www.w3.org/2000/svg" width="1" height="1"/>');
    const { docx, warnings } = await convertMdToDocx('![](key.png) ![](key.svg) ![](page.svg) ![](skip.svg) ![](tail.svg) ![](photo.jpg) ![](ok.svg) ![](prefixed.svg)\n', { sourceDir: dir });
    const zip = await JSZip.loadAsync(docx);
    expect(Object.keys(zip.files).filter(n => n.startsWith('word/media/')).length).toBe(3);
    expect(warnings.filter(w => w.startsWith('Not embedded'))).toEqual(['key.png', 'key.svg', 'page.svg', 'skip.svg', 'tail.svg'].map(f => 'Not embedded, as it is not a PNG, JPEG, GIF or SVG image: ' + f));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reads a file without stopping the process as it does with', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
  try {
    const file = join(dir, 'a.md'), limit = 1_048_576;
    writeFileSync(file, 'x'.repeat(200_000));
    expect((await readRegularFile(file, limit)).equals(readRegularFileSync(file, limit))).toBe(true);
    writeFileSync(join(dir, 'empty.md'), '');
    expect((await readRegularFile(join(dir, 'empty.md'), limit)).length).toBe(0);
    await expect(readRegularFile(file, 199_999)).rejects.toMatchObject({ code: 'EFBIG' });
    await expect(readRegularFile(join(dir, 'gone.md'), limit)).rejects.toMatchObject({ code: 'ENOENT' });
    if (process.platform !== 'win32') {
      await expect(readRegularFile(dir, limit)).rejects.toMatchObject({ code: 'ENOTFILE' });
      spawnSync('mkfifo', [join(dir, 'pipe.md')]);
      await expect(readRegularFile(join(dir, 'pipe.md'), limit)).rejects.toMatchObject({ code: 'ENOTFILE' });
    }
    // One that grows once its size is known: all of it, up to the limit
    const { open } = fs.promises;
    const growing = spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args), stat = handle.stat.bind(handle);
      handle.stat = (async () => { const before = await stat(); fs.appendFileSync(file, 'y'.repeat(100_000)); return before; }) as typeof handle.stat;
      return handle;
    });
    try {
      expect((await readRegularFile(file, limit)).toString()).toBe('x'.repeat(200_000) + 'y'.repeat(100_000));
      await expect(readRegularFile(file, 350_000)).rejects.toMatchObject({ code: 'EFBIG' });
    } finally {
      growing.mockRestore();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('export reads a file that is not an image once, however many times it is named', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
  try {
    // Each use read it whole: a large file named thousands of times
    const big = join(dir, 'big.png');
    writeFileSync(big, Buffer.alloc(1024));
    const open = spyOn(fs, 'openSync');
    let warnings: string[];
    try {
      ({ warnings } = await convertMdToDocx('![](big.png) '.repeat(400) + '![](gone.png) '.repeat(400) + '\n', { sourceDir: dir }));
      expect(open.mock.calls.filter(c => c[0] === big || c[0] === join(dir, 'gone.png')).length).toBe(2);
    } finally {
      open.mockRestore();
    }
    expect(warnings).toEqual(['Not embedded, as it is not a PNG, JPEG, GIF or SVG image: big.png', 'Image not found: gone.png']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('export embeds no image file larger than it holds, without reading it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
  try {
    // A PNG's signature, then 65 MB of nothing: sparse, so cheap to make
    const big = join(dir, 'big.png');
    writeFileSync(big, Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
    truncateSync(big, 65 * 1_048_576);
    const read = spyOn(fs, 'readSync');
    let warnings: string[];
    try {
      ({ warnings } = await convertMdToDocx('![](big.png)\n', { sourceDir: dir }));
      expect(read.mock.calls.length).toBe(0);
    } finally {
      read.mockRestore();
    }
    expect(warnings).toEqual(['Not embedded, as it is larger than the 64 MB left for images: big.png']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('export reads an image\'s size once, however many times it is named', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
  try {
    // Each use with no size decoded the whole SVG again to find its own:
    // 2,000 uses of an 8 MB one decoded it 2,001 times
    writeFileSync(join(dir, 'big.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="20"><!--' + 'x'.repeat(8 * 1_048_576) + '--></svg>');
    const decode = spyOn(TextDecoder.prototype, 'decode');
    let docx: Uint8Array;
    try {
      ({ docx } = await convertMdToDocx('![](big.svg) '.repeat(2000) + '\n', { sourceDir: dir }));
      expect(decode.mock.calls.filter(c => (c[0] as Uint8Array | undefined)?.byteLength! > 1_048_576).length).toBeLessThanOrEqual(2);
    } finally {
      decode.mockRestore();
    }
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.match(/<wp:extent cx="95250" cy="190500"/g)?.length).toBe(2000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60000);

test('export writes a picture of a size DrawingML holds, or the default', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
  try {
    writeFileSync(join(dir, 'tall.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1e18"/>');
    const { docx, warnings } = await convertMdToDocx('![](tall.svg)\n\n![](tall.svg){height=99999999999999999}\n', { sourceDir: dir });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    const sizes = [...xml.matchAll(/<(?:wp:extent|a:ext) cx="([^"]*)" cy="([^"]*)"/g)].flatMap(m => [m[1], m[2]]);
    expect(sizes.length).toBe(8);
    expect(sizes).toEqual(Array(8).fill('952500'));
    expect(warnings).toContain('Could not read dimensions for tall.svg; using default (100x100)');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('export stores no bibliography text that holds no entries', async () => {
  const secret = 'aws_secret_access_key = abc123\n';
  const { docx } = await convertMdToDocx('Text.\n', { bibtex: secret });
  const custom = await (await JSZip.loadAsync(docx)).file('docProps/custom.xml')?.async('string') ?? '';
  expect(custom).not.toContain('MANUSCRIPT_BIB_DATA_');
  expect(custom).not.toContain('abc123');
  // and a .bib's, as before
  const bib = '@article{a, title={T}}\n';
  const kept = await (await JSZip.loadAsync((await convertMdToDocx('Text.\n', { bibtex: bib })).docx)).file('docProps/custom.xml')!.async('string');
  expect(kept).toContain('MANUSCRIPT_BIB_DATA_');
});

test('reads a long run of doctype in linear time', async () => {
  const { hasImageSignature } = await import('./image-utils');
  const start = performance.now();
  expect(hasImageSignature(new TextEncoder().encode('<!DOCTYPE' + ' '.repeat(65536)))).toBe(false);
  expect(hasImageSignature(new TextEncoder().encode('<!DOCTYPE svg [' + ' '.repeat(65536)))).toBe(false);
  // (under 1 ms here; 600 ms when quadratic)
  expect(performance.now() - start).toBeLessThan(150);
});

// Read whole, so a file of any size a document names would be held whole
describe('reads of large files a document names', () => {
  test('the preview reads no .bib file, and loadStyle no style, past its limit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'large-file-'));
    try {
      // Sparse: only their sizes are large
      writeFileSync(join(dir, 'refs.bib'), '');
      truncateSync(join(dir, 'refs.bib'), 64 * 1_048_576 + 1);
      writeFileSync(join(dir, 'style.csl'), '');
      truncateSync(join(dir, 'style.csl'), 8 * 1_048_576 + 1);
      expect(readBibliographyFile(join(dir, 'paper.md'), 'refs.bib', undefined)).toBeUndefined();
      expect(() => loadStyle(join(dir, 'style.csl'))).toThrow(/Larger than/);
      truncateSync(join(dir, 'refs.bib'), 64 * 1_048_576);
      expect(readBibliographyFile(join(dir, 'paper.md'), 'refs.bib', undefined)?.text.length).toBe(64 * 1_048_576);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the CLI refuses a .bib past the limit, which a forced import would write over', () => {
    const dir = mkdtempSync(join(tmpdir(), 'large-file-'));
    try {
      writeFileSync(join(dir, 'refs.bib'), '');
      truncateSync(join(dir, 'refs.bib'), 64 * 1_048_576 + 1);
      expect(() => readBibIfRegular(join(dir, 'refs.bib'))).toThrow(/Larger than/);
      truncateSync(join(dir, 'refs.bib'), 16);
      expect(readBibIfRegular(join(dir, 'refs.bib'))?.length).toBe(16);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
