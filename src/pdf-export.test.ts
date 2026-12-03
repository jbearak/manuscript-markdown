import { describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { consolasInstalled, convertDocxToPdf, findSoffice, fontDirs, hasFontFile, knownSofficePaths, sofficeArgs } from './pdf-export';

const existsIn = (paths: string[]) => (p: string) => paths.includes(p);

describe('findSoffice', () => {
  it('uses the configured path, and fails when it is missing', () => {
    expect(findSoffice('/opt/lo/soffice', { exists: existsIn(['/opt/lo/soffice']) })).toBe('/opt/lo/soffice');
    expect(() => findSoffice('/opt/lo/soffice', { exists: () => false })).toThrow('LibreOffice not found at "/opt/lo/soffice"');
  });

  it('expands ~ in the configured path', () => {
    expect(findSoffice('~/lo/soffice', { homeDir: '/home/me', exists: existsIn(['/home/me/lo/soffice']) }))
      .toBe('/home/me/lo/soffice');
  });

  it('prefers soffice on PATH to the install locations', () => {
    const exists = existsIn(['/usr/local/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice']);
    expect(findSoffice(undefined, { platform: 'darwin', env: { PATH: '/usr/bin:/usr/local/bin' }, exists }))
      .toBe('/usr/local/bin/soffice');
  });

  it('falls back to where LibreOffice installs, as for VS Code started without the shell PATH', () => {
    const app = '/Applications/LibreOffice.app/Contents/MacOS/soffice';
    expect(findSoffice('', { platform: 'darwin', env: { PATH: '/usr/bin:/bin' }, exists: existsIn([app]) })).toBe(app);

    const win = 'C:\\Program Files\\LibreOffice\\program\\soffice.exe';
    expect(findSoffice(undefined, { platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' }, exists: existsIn([win]) }))
      .toBe(win);

    expect(findSoffice(undefined, { platform: 'linux', env: {}, exists: existsIn(['/usr/lib/libreoffice/program/soffice']) }))
      .toBe('/usr/lib/libreoffice/program/soffice');
  });

  it('finds soffice.exe on a Windows Path', () => {
    const exe = 'D:\\LO\\program\\soffice.exe';
    expect(findSoffice(undefined, { platform: 'win32', env: { Path: 'C:\\x;D:\\LO\\program' }, exists: existsIn([exe]) }))
      .toBe(exe);
  });

  it('returns undefined when LibreOffice is nowhere', () => {
    expect(findSoffice(undefined, { platform: 'linux', env: { PATH: '/usr/bin' }, exists: () => false })).toBeUndefined();
  });

  it('lists the user Applications folder on macOS', () => {
    expect(knownSofficePaths('darwin', {}, '/Users/me'))
      .toContain('/Users/me/Applications/LibreOffice.app/Contents/MacOS/soffice');
  });
});

describe('consolasInstalled', () => {
  it('looks for consola.ttf in the folders fonts install to, a few folders down', () => {
    const tree: Record<string, { name: string; isDirectory: boolean }[]> = {
      '/usr/share/fonts': [{ name: 'truetype', isDirectory: true }],
      '/usr/share/fonts/truetype': [{ name: 'vista', isDirectory: true }],
      '/usr/share/fonts/truetype/vista': [{ name: 'CONSOLA.TTF', isDirectory: false }],
    };
    const list = (dir: string) => tree[dir] ?? [];
    expect(hasFontFile(fontDirs('linux', {}, '/home/me'), 'consola.ttf', list)).toBe(true);
    expect(hasFontFile(['/usr/share/fonts/truetype/vista'], 'calibri.ttf', list)).toBe(false);
  });

  it('checks the Windows Fonts folders and the macOS font libraries', () => {
    expect(fontDirs('win32', { WINDIR: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'C:\\Users\\me'))
      .toEqual(['C:\\Windows\\Fonts', 'C:\\Users\\me\\AppData\\Local\\Microsoft\\Windows\\Fonts']);
    expect(fontDirs('darwin', {}, '/Users/me')).toContain('/Users/me/Library/Fonts');
  });

  it('is false where no font folder has it', () => {
    expect(consolasInstalled({ platform: 'linux', env: {}, homeDir: '/nonexistent-home' })).toBe(typeof process === 'object' && hasFontFile(['/usr/share/fonts', '/usr/local/share/fonts'], 'consola.ttf'));
  });
});

describe('sofficeArgs', () => {
  it('converts headless to PDF with a profile of its own', () => {
    const args = sofficeArgs('/w/document.docx', '/w/out', '/w/profile');
    expect(args[0]).toBe('-env:UserInstallation=file:///w/profile');
    expect(args).toContain('--headless');
    expect(args.slice(-5)).toEqual(['--convert-to', 'pdf', '--outdir', '/w/out', '/w/document.docx']);
  });
});

// A stand-in soffice: a shell script, so these run where LibreOffice isn't
const posix = process.platform !== 'win32';

function fakeSoffice(dir: string, body: string): string {
  const script = path.join(dir, 'soffice');
  writeFileSync(script, '#!/bin/sh\n' + body + '\n');
  chmodSync(script, 0o755);
  return script;
}

describe.if(posix)('convertDocxToPdf', () => {
  it('returns the PDF soffice writes and leaves no temp files', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-soffice-'));
    try {
      // Copies the input to <outdir>/document.pdf, recording its arguments
      const soffice = fakeSoffice(dir, [
        'for a; do last="$a"; done',
        'while [ "$1" != "--outdir" ]; do shift; done',
        'cp "$last" "$2/document.pdf"',
        'echo "$last" > "' + dir + '/input"',
      ].join('\n'));
      const before = readdirSync(os.tmpdir()).filter(n => n.startsWith('manuscript-markdown-pdf-')).length;
      const pdf = await convertDocxToPdf(new TextEncoder().encode('%PDF-docx'), { sofficePath: soffice });
      expect(new TextDecoder().decode(pdf)).toBe('%PDF-docx');
      const input = readFileSync(path.join(dir, 'input'), 'utf8').trim();
      expect(existsSync(input)).toBe(false);
      const after = readdirSync(os.tmpdir()).filter(n => n.startsWith('manuscript-markdown-pdf-')).length;
      expect(after).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives the run a profile replacing Consolas when asked, and none otherwise', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-soffice-'));
    try {
      // Records the profile's settings, then writes a PDF
      const soffice = fakeSoffice(dir, [
        'profile="${1#-env:UserInstallation=file://}"',
        'cat "$profile/user/registrymodifications.xcu" > "' + dir + '/xcu" 2>/dev/null || echo none > "' + dir + '/xcu"',
        'while [ "$1" != "--outdir" ]; do shift; done',
        'echo pdf > "$2/document.pdf"',
      ].join('\n'));
      await convertDocxToPdf(new Uint8Array([1]), { sofficePath: soffice, substituteConsolas: true });
      const xcu = readFileSync(path.join(dir, 'xcu'), 'utf8');
      expect(xcu).toContain('<value>Consolas</value>');
      expect(xcu).toContain('<value>Liberation Mono</value>');
      await convertDocxToPdf(new Uint8Array([1]), { sofficePath: soffice, substituteConsolas: false });
      expect(readFileSync(path.join(dir, 'xcu'), 'utf8').trim()).toBe('none');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports soffice's error when it writes no PDF, whatever its exit code", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-soffice-'));
    try {
      const soffice = fakeSoffice(dir, 'echo "Error: source file could not be loaded" >&2\nexit 0');
      await expect(convertDocxToPdf(new Uint8Array([1]), { sofficePath: soffice }))
        .rejects.toThrow('LibreOffice did not write a PDF: Error: source file could not be loaded');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives up on a soffice that never finishes', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-soffice-'));
    try {
      const soffice = fakeSoffice(dir, 'exec sleep 30');
      await expect(convertDocxToPdf(new Uint8Array([1]), { sofficePath: soffice, timeoutMs: 300 }))
        .rejects.toThrow('LibreOffice did not finish within 1 second.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says when soffice is not there', async () => {
    await expect(convertDocxToPdf(new Uint8Array([1]), { sofficePath: '/nonexistent/soffice' }))
      .rejects.toThrow('LibreOffice not found at "/nonexistent/soffice"');
  });
});
