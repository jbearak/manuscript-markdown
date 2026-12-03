// PDF export: LibreOffice lays out the .docx export builds.
//
// The PDF is the .docx Export to Word writes, laid out by LibreOffice
// (`soffice --headless --convert-to pdf`), so its pages break where the
// .docx's do: same page size, margins, fonts, spacing and styles. There is
// no second renderer to keep in step with md-to-docx.ts. LibreOffice
// substitutes metric-compatible fonts for Word's (Carlito for Calibri,
// Liberation for Times New Roman, Arial and Courier New), so lines wrap as
// they do in Word.
//
// Invariants:
// - Each run gets its own LibreOffice profile (-env:UserInstallation) in a
//   fresh temp dir. A running LibreOffice that shares the default profile
//   otherwise takes the request and the headless convert writes nothing.
// - soffice's exit code isn't trusted: the PDF must exist and be non-empty.
// - The .docx goes only to the temp dir, never next to the source.
// - Code is in Consolas. Where it isn't installed, LibreOffice falls back
//   to a proportional serif, so the run's profile replaces it with
//   LibreOffice's own monospace, Liberation Mono. Only then: LibreOffice
//   applies the replacement even where Consolas is installed.

import { execFile } from 'child_process';
import { existsSync, readdirSync, promises as fsp } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

export interface SofficeLookup {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
  homeDir?: string;
}

export const LIBREOFFICE_NOT_FOUND_MESSAGE =
  'Export to PDF needs LibreOffice, which lays out the exported .docx as Word would. '
  + 'Install it from https://www.libreoffice.org, or give the path to its soffice program '
  + '(the manuscriptMarkdown.libreOfficePath setting, or --soffice on the command line).';

/** The places LibreOffice installs soffice on `platform`, besides PATH */
export function knownSofficePaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, homeDir: string): string[] {
  if (platform === 'darwin') {
    return [
      '/Applications/LibreOffice.app/Contents/MacOS/soffice',
      path.posix.join(homeDir, 'Applications/LibreOffice.app/Contents/MacOS/soffice'),
    ];
  }
  if (platform === 'win32') {
    const roots = [env['ProgramFiles'], env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)']
      .filter((r): r is string => !!r);
    return [...new Set(roots)].map(r => path.win32.join(r, 'LibreOffice', 'program', 'soffice.exe'));
  }
  return [
    '/usr/bin/soffice',
    '/usr/bin/libreoffice',
    '/usr/local/bin/soffice',
    '/usr/lib/libreoffice/program/soffice',
    '/opt/libreoffice/program/soffice',
    '/snap/bin/libreoffice',
    '/var/lib/flatpak/exports/bin/org.libreoffice.LibreOffice',
  ];
}

/**
 * The soffice to run: `configured` when given (an error if it's missing),
 * else the first soffice on PATH, else LibreOffice's usual install
 * location. VS Code started from the Dock or Start menu may not have the
 * shell's PATH, so the install locations matter there.
 */
export function findSoffice(configured: string | undefined, lookup: SofficeLookup = {}): string | undefined {
  const platform = lookup.platform ?? process.platform;
  const env = lookup.env ?? process.env;
  const exists = lookup.exists ?? existsSync;
  const homeDir = lookup.homeDir ?? os.homedir();
  const p = platform === 'win32' ? path.win32 : path.posix;

  if (configured && configured.trim()) {
    const resolved = configured.trim().replace(/^~(?=$|[/\\])/, homeDir);
    if (!exists(resolved)) {
      throw new Error('LibreOffice not found at "' + resolved + '"');
    }
    return resolved;
  }

  const names = platform === 'win32' ? ['soffice.exe', 'soffice.com'] : ['soffice', 'libreoffice'];
  const pathVar = env['PATH'] ?? env['Path'] ?? '';
  const delimiter = platform === 'win32' ? ';' : ':';
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = p.join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return knownSofficePaths(platform, env, homeDir).find(c => exists(c));
}

/** The folders fonts install to on `platform` */
export function fontDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, homeDir: string): string[] {
  if (platform === 'win32') {
    return [
      path.win32.join(env['WINDIR'] ?? env['windir'] ?? 'C:\\Windows', 'Fonts'),
      ...(env['LOCALAPPDATA'] ? [path.win32.join(env['LOCALAPPDATA'], 'Microsoft', 'Windows', 'Fonts')] : []),
    ];
  }
  if (platform === 'darwin') {
    return ['/Library/Fonts', path.posix.join(homeDir, 'Library/Fonts'), '/System/Library/Fonts', '/System/Library/Fonts/Supplemental'];
  }
  return [path.posix.join(homeDir, '.fonts'), path.posix.join(homeDir, '.local/share/fonts'), '/usr/share/fonts', '/usr/local/share/fonts'];
}

/** Whether a font file named `fileName` is in `dirs` or their subfolders, three deep */
export function hasFontFile(dirs: string[], fileName: string, list: (dir: string) => { name: string; isDirectory: boolean }[] = listDir): boolean {
  const wanted = fileName.toLowerCase();
  const search = (dir: string, depth: number): boolean => {
    for (const entry of list(dir)) {
      if (entry.isDirectory) {
        if (depth < 3 && search(path.join(dir, entry.name), depth + 1)) return true;
      } else if (entry.name.toLowerCase() === wanted) {
        return true;
      }
    }
    return false;
  };
  return dirs.some(dir => search(dir, 0));
}

function listDir(dir: string): { name: string; isDirectory: boolean }[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).map(e => ({ name: e.name, isDirectory: e.isDirectory() }));
  } catch {
    return [];
  }
}

/** Whether Consolas, export's code font, is installed where LibreOffice finds it */
export function consolasInstalled(lookup: SofficeLookup = {}): boolean {
  const platform = lookup.platform ?? process.platform;
  return hasFontFile(fontDirs(platform, lookup.env ?? process.env, lookup.homeDir ?? os.homedir()), 'consola.ttf');
}

/** LibreOffice profile settings that replace Consolas with Liberation Mono */
export const CONSOLAS_SUBSTITUTION_XCU = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
  '<item oor:path="/org.openoffice.Office.Common/Font/Substitution"><prop oor:name="Replacement" oor:op="fuse"><value>true</value></prop></item>',
  '<item oor:path="/org.openoffice.Office.Common/Font/Substitution/FontPairs"><node oor:name="_0" oor:op="replace">'
    + '<prop oor:name="Always" oor:op="fuse"><value>true</value></prop>'
    + '<prop oor:name="OnScreenOnly" oor:op="fuse"><value>false</value></prop>'
    + '<prop oor:name="ReplaceFont" oor:op="fuse"><value>Consolas</value></prop>'
    + '<prop oor:name="SubstituteFont" oor:op="fuse"><value>Liberation Mono</value></prop>'
    + '</node></item>',
  '</oor:items>',
  '',
].join('\n');

/** The arguments that convert `docxPath` to a PDF in `outDir` with its own profile */
export function sofficeArgs(docxPath: string, outDir: string, profileDir: string): string[] {
  return [
    '-env:UserInstallation=' + pathToFileURL(profileDir).href,
    '--headless',
    '--norestore',
    '--nolockcheck',
    '--convert-to',
    'pdf',
    '--outdir',
    outDir,
    docxPath,
  ];
}

export interface DocxToPdfOptions {
  sofficePath: string;
  /** How long LibreOffice may take; its first run on a new profile is slow */
  timeoutMs?: number;
  /** Replace Consolas with Liberation Mono; by default, when Consolas isn't installed */
  substituteConsolas?: boolean;
}

/** The PDF LibreOffice lays out from `docx` */
export async function convertDocxToPdf(docx: Uint8Array, options: DocxToPdfOptions): Promise<Uint8Array> {
  const timeoutMs = options.timeoutMs ?? 180_000;
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'manuscript-markdown-pdf-'));
  try {
    const docxPath = path.join(workDir, 'document.docx');
    const outDir = path.join(workDir, 'out');
    const profileDir = path.join(workDir, 'profile');
    await fsp.mkdir(outDir);
    await fsp.writeFile(docxPath, docx);
    if (options.substituteConsolas ?? !consolasInstalled()) {
      await fsp.mkdir(path.join(profileDir, 'user'), { recursive: true });
      await fsp.writeFile(path.join(profileDir, 'user', 'registrymodifications.xcu'), CONSOLAS_SUBSTITUTION_XCU);
    }

    const { stdout, stderr, error } = await new Promise<{ stdout: string; stderr: string; error: (Error & { killed?: boolean; code?: unknown }) | null }>(resolve => {
      execFile(
        options.sofficePath,
        sofficeArgs(docxPath, outDir, profileDir),
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (err, out, errOut) => resolve({ stdout: String(out ?? ''), stderr: String(errOut ?? ''), error: err }),
      );
    });

    if (error?.killed) {
      const seconds = Math.ceil(timeoutMs / 1000);
      throw new Error(
        'LibreOffice did not finish within ' + seconds + (seconds === 1 ? ' second. ' : ' seconds. ')
        + 'If it has never been opened on this computer, open it once so the system lets it run, then export again.'
      );
    }
    if (error && (error as { code?: unknown }).code === 'ENOENT') {
      throw new Error('LibreOffice not found at "' + options.sofficePath + '"');
    }

    const pdfPath = path.join(outDir, 'document.pdf');
    let pdf: Uint8Array | undefined;
    try {
      pdf = new Uint8Array(await fsp.readFile(pdfPath));
    } catch {
      pdf = undefined;
    }
    if (!pdf || pdf.length === 0) {
      const detail = (stderr.trim() || stdout.trim() || error?.message || '').split('\n').filter(l => !/^Fontconfig warning/.test(l)).join('\n').trim();
      throw new Error('LibreOffice did not write a PDF' + (detail ? ': ' + detail : ''));
    }
    return pdf;
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
