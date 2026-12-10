import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import JSZip from 'jszip';
import { readRegularFileSync } from './regular-file';
import { readBibliographyFile } from './preview/preview-citations';
import { convertMdToDocx } from './md-to-docx';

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

  test('the preview reads no bibliography that is not a regular file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
    try {
      symlinkSync('/dev/null', join(dir, 'refs.bib'));
      expect(readBibliographyFile(join(dir, 'paper.md'), 'refs.bib', undefined)).toBeUndefined();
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
    const { docx, warnings } = await convertMdToDocx('![](key.png) ![](key.svg)\n', { sourceDir: dir });
    const zip = await JSZip.loadAsync(docx);
    expect(Object.keys(zip.files).filter(n => n.startsWith('word/media/'))).toEqual([]);
    expect(warnings).toEqual(['Not embedded, as its content is not PNG: key.png', 'Not embedded, as its content is not SVG: key.svg']);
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
