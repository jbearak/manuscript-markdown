// Fonts for PDF export: the faces the PDF draws its text in, and the
// metrics its layout measures that text with.
//
// A PDF breaks lines and pages where Word does only when its text has the
// widths and heights Word's fonts give it. So each font a document asks for
// is drawn in a face with that font's metrics:
// - Calibri (export's default, and the theme's) in Carlito, and Consolas
//   (code) in Liberation Mono, both bundled. Carlito has Calibri's metrics;
//   Liberation Mono is monospaced as Consolas is, a little wider.
// - Times New Roman, Cambria (Math) and other serif fonts in Liberation
//   Serif, bundled, which has Times New Roman's metrics.
// - Any other font in the system's own file of it, where one is found,
//   else in the bundled face of its kind, with a warning. SVG text tries
//   each font of its font-family in turn (installed), as a browser does.
// - Chinese, Japanese and Korean, which no bundled face has (a CJK face
//   is tens of MB), in an installed font that has them: the run's East
//   Asian font (w:eastAsia) where it's installed, else any (see
//   systemFallbackFaces). Only TrueType-outline faces qualify: pdf-lib's
//   subsets of CFF faces (.otf, and PingFang, Hiragino and Noto Sans CJK)
//   are files PDF readers reject. With none, the text shows as boxes, with
//   a warning.
// Line height is Word's: the face's Windows ascent plus descent (OS/2
// usWinAscent + usWinDescent), which is what Word sets a single line in.

import fontkit from '@pdf-lib/fontkit';
import { existsSync, promises as fsp, readdirSync, readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { PDFDocument, PDFFont } from 'pdf-lib';

export type FaceStyle = 'Regular' | 'Bold' | 'Italic' | 'BoldItalic';
export type BundledFamily = 'Carlito' | 'LiberationSerif' | 'LiberationMono';

const BUNDLED_FAMILIES: BundledFamily[] = ['Carlito', 'LiberationSerif', 'LiberationMono'];

/** DejaVu Sans: symbols the text faces lack, as callouts' icons (▲ ◈ ※) */
export const SYMBOL_FONT_FILE = 'DejaVuSans.ttf';

/** The bundled face file names, as built into the CLI binary */
export const BUNDLED_FONT_FILES: string[] = [...BUNDLED_FAMILIES.flatMap(family =>
  (['Regular', 'Bold', 'Italic', 'BoldItalic'] as FaceStyle[]).map(style => family + '-' + style + '.ttf')), SYMBOL_FONT_FILE];

let embeddedFontFiles: Map<string, string> | undefined;
let embeddedNotices: string[] | undefined;

/** The CLI binary's bundled faces: their file names and where it holds them,
 *  and the texts of their licenses, which it prints for --licenses */
export function registerBundledPdfFonts(files: Map<string, string>, notices?: string[]): void {
  embeddedFontFiles = files;
  embeddedNotices = notices;
}

/** The licenses of the bundled fonts, and the project's NOTICE */
export function bundledFontNotices(): string[] {
  if (embeddedNotices) return embeddedNotices;
  for (const dir of [path.join(__dirname, '..', 'pdf-fonts'), path.join(__dirname, 'pdf-fonts')]) {
    if (!existsSync(dir)) continue;
    const notice = [path.join(dir, '..', '..', 'NOTICE.txt'), path.join(dir, '..', 'NOTICE.txt')].find(f => existsSync(f));
    return [...(notice ? [readFileSync(notice, 'utf8')] : []),
      ...readdirSync(dir).filter(f => f.endsWith('.txt')).sort().map(f => readFileSync(path.join(dir, f), 'utf8'))];
  }
  return [];
}

function bundledFontPath(fileName: string): string {
  const embedded = embeddedFontFiles?.get(fileName);
  if (embedded) return embedded;
  // src/pdf/fonts.ts → src/pdf-fonts; out/extension.js → out/pdf-fonts
  for (const dir of [path.join(__dirname, '..', 'pdf-fonts'), path.join(__dirname, 'pdf-fonts')]) {
    const candidate = path.join(dir, fileName);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('PDF export font missing: ' + fileName);
}

// Fonts whose metrics a bundled face has, or the nearest of the bundled
const METRIC_FACES: Record<string, BundledFamily> = {
  'calibri': 'Carlito', 'calibri light': 'Carlito', 'carlito': 'Carlito',
  'consolas': 'LiberationMono', 'courier new': 'LiberationMono', 'liberation mono': 'LiberationMono', 'cousine': 'LiberationMono',
  'times new roman': 'LiberationSerif', 'liberation serif': 'LiberationSerif', 'tinos': 'LiberationSerif',
  'cambria': 'LiberationSerif', 'cambria math': 'LiberationSerif',
};

// Fonts drawn in a bundled face without a warning: those it has the
// metrics of, and those it stands in for closely enough
const QUIET_SUBSTITUTES = new Set(['calibri', 'calibri light', 'carlito', 'consolas', 'courier new', 'liberation mono', 'cousine',
  'times new roman', 'liberation serif', 'tinos', 'cambria', 'cambria math', 'symbol', 'wingdings']);

/** The bundled face of a font's kind: monospaced, serif, or sans-serif */
export function bundledFamilyFor(name: string): BundledFamily {
  const key = name.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(METRIC_FACES, key)) return METRIC_FACES[key];
  if (/mono|code|courier|consol|menlo|monaco/.test(key)) return 'LiberationMono';
  if (/times|serif|roman|georgia|garamond|cambria|palatino|book|minion|baskerville/.test(key) && !/sans/.test(key)) return 'LiberationSerif';
  return 'Carlito';
}

export interface Face {
  key: string;
  pdf: PDFFont;
  font: FontkitFont;
  /** Ascent and descent of a single line, in ems, as Word measures them */
  ascent: number;
  descent: number;
}

interface FontkitFont {
  unitsPerEm: number;
  layout(text: string): { positions: Array<{ xAdvance: number }> };
  hasGlyphForCodePoint(code: number): boolean;
  'OS/2'?: { winAscent: number; winDescent: number };
  hhea: { ascent: number; descent: number };
  familyName?: string;
  subfamilyName?: string;
}

/** Chinese, Japanese and Korean characters: those a system face is sought for */
export function isCjk(cp: number): boolean {
  return (cp >= 0x1100 && cp <= 0x11FF) || (cp >= 0x2E80 && cp <= 0x9FFF) || (cp >= 0xA960 && cp <= 0xA97F)
    || (cp >= 0xAC00 && cp <= 0xD7FF) || (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0xFE30 && cp <= 0xFE4F)
    || (cp >= 0xFF00 && cp <= 0xFFEF) || (cp >= 0x20000 && cp <= 0x3FFFF);
}

/** One font of a font file as a file of its own: the file itself, or the
 *  `index`th of a collection (.ttc), whose tables it copies out, as
 *  pdf-lib embeds only a single font */
export function sfntMember(bytes: Buffer, index: number): Buffer {
  if (bytes.toString('latin1', 0, 4) !== 'ttcf') return bytes;
  const start = bytes.readUInt32BE(12 + 4 * index);
  const count = bytes.readUInt16BE(start + 4);
  const header = Buffer.alloc(12 + 16 * count);
  bytes.copy(header, 0, start, start + 12);
  const tables: Buffer[] = [];
  let offset = header.length;
  for (let i = 0; i < count; i++) {
    const record = start + 12 + 16 * i;
    const at = bytes.readUInt32BE(record + 8), length = bytes.readUInt32BE(record + 12);
    bytes.copy(header, 12 + 16 * i, record, record + 8); // tag and checksum
    header.writeUInt32BE(offset, 12 + 16 * i + 8);
    header.writeUInt32BE(length, 12 + 16 * i + 12);
    const table = Buffer.alloc((length + 3) & ~3);
    bytes.copy(table, 0, at, at + length);
    tables.push(table);
    offset += table.length;
  }
  return Buffer.concat([header, ...tables]);
}

/** An installed font a PDF may embed a subset of for CJK text */
interface FallbackCandidate {
  file: string;
  index: number;
  /** Its family and full names, in each language its name table has, normalized */
  names: string[];
  regular: boolean;
}

interface FontkitFace extends FontkitFont {
  name: { records: Record<string, Record<string, string> | undefined> };
  postscriptName?: string;
  directory: { tables: Record<string, unknown> };
  cmap: { tables?: Array<{ platformID: number; encodingID: number }> };
  glyphForCodePoint(code: number): { path: { commands: unknown[] } } | null;
  characterSet: number[];
}

const normalizeName = (name: string) => name.toLowerCase().replace(/[\s_-]/g, '');

/** Whether a PDF can embed a subset of `font` that readers take: TrueType
 *  outlines, a Unicode cmap, and a license that allows it */
function embeddable(font: FontkitFace): boolean {
  if (!font.directory.tables['glyf']) return false;
  if (!(font.cmap.tables ?? []).some(t => t.platformID === 0 || (t.platformID === 3 && (t.encodingID === 1 || t.encodingID === 10)))) return false;
  const fsType = (font['OS/2'] as { fsType?: Record<string, boolean> } | undefined)?.fsType;
  return !(fsType?.noEmbedding || fsType?.noSubsetting || fsType?.bitmapOnly);
}

/** Whether `font` draws `cp`: has a glyph for it with an outline */
function draws(font: FontkitFace, cp: number): boolean {
  if (!font.hasGlyphForCodePoint(cp)) return false;
  try {
    return (font.glyphForCodePoint(cp)?.path.commands.length ?? 0) > 0;
  } catch {
    return false;
  }
}

const candidateScans = new Map<string, Promise<FallbackCandidate[]>>();

/** The installed fonts with CJK characters a PDF can embed, read once per
 *  process for each list of folders, without blocking on the reads */
function fallbackCandidates(dirs: string[]): Promise<FallbackCandidate[]> {
  const key = dirs.join('\u0000');
  let scan = candidateScans.get(key);
  if (!scan) {
    scan = (async () => {
      const files: string[] = [];
      const visit = async (dir: string, depth: number) => {
        let entries: import('fs').Dirent[];
        try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (depth < 3) await visit(full, depth + 1);
          } else if (/\.(ttf|ttc|otf)$/i.test(entry.name)) {
            files.push(full);
          }
        }
      };
      for (const dir of dirs) await visit(dir, 0);
      const found: FallbackCandidate[] = [];
      for (const file of [...new Set(files)]) {
        try {
          const font = fontkit.create(await fsp.readFile(file)) as unknown as FontkitFace | { fonts: FontkitFace[] };
          const members = 'fonts' in font ? font.fonts : [font];
          members.forEach((member, index) => {
            if (!embeddable(member)) return;
            // Some CJK character it draws (its first may be a blank, as U+3000)
            if (!member.characterSet.some(cp => isCjk(cp) && draws(member, cp))) return;
            const records = member.name.records;
            const names = [records.fontFamily, records.preferredFamily, records.fullName]
              .flatMap(r => Object.values(r ?? {})).concat(member.postscriptName ?? '').filter(Boolean).map(normalizeName);
            found.push({ file, index, names: [...new Set(names)], regular: STYLE_WORDS.Regular.test((member.subfamilyName ?? '').toLowerCase()) });
          });
        } catch {
          // not a font fontkit reads
        }
      }
      return found;
    })();
    candidateScans.set(key, scan);
  }
  return scan;
}

/** Where a system font file may be: the folders fonts install to */
export function systemFontDirs(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, homeDir = os.homedir()): string[] {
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

const STYLE_WORDS: Record<FaceStyle, RegExp> = {
  Regular: /^(regular|roman|normal|book)?$/,
  Bold: /^bold$/,
  Italic: /^(italic|oblique)$/,
  BoldItalic: /^bold ?(italic|oblique)$/,
};

/** A system file of `family` in `style`: .ttf or .otf, whose names say so */
export function findSystemFontFile(family: string, style: FaceStyle, dirs: string[] = systemFontDirs()): string | undefined {
  const wanted = family.toLowerCase().replace(/[\s_-]/g, '');
  const candidates: string[] = [];
  const visit = (dir: string, depth: number) => {
    let entries: import('fs').Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 3) visit(full, depth + 1);
      } else if (/\.(ttf|otf)$/i.test(entry.name) && entry.name.toLowerCase().replace(/[\s_-]/g, '').startsWith(wanted.slice(0, Math.min(wanted.length, 5)))) {
        candidates.push(full);
      }
    }
  };
  for (const dir of dirs) visit(dir, 0);
  for (const file of candidates) {
    try {
      const font = fontkit.create(readFileSync(file)) as unknown as FontkitFont;
      if ((font.familyName ?? '').toLowerCase().replace(/[\s_-]/g, '') !== wanted) continue;
      if (STYLE_WORDS[style].test((font.subfamilyName ?? '').toLowerCase())) return file;
    } catch {
      // not a font fontkit reads
    }
  }
  return undefined;
}

/** The faces a PDF draws in, embedded in its document as it needs them */
export class FontSet {
  private faces = new Map<string, Face>();
  private systemFiles = new Map<string, string | undefined>();
  private widths = new Map<string, number>();
  /** Whether installed() can use each system file it read */
  private embeddableFiles = new Map<string, boolean>();
  readonly warnings = new Set<string>();

  constructor(private doc: PDFDocument, private findSystemFont: (family: string, style: FaceStyle) => string | undefined = findSystemFontFile,
    private fallbackDirs: string[] = systemFontDirs()) {
    doc.registerFontkit(fontkit);
  }

  /** Installed faces that draw `chars`, which no bundled face has, for a
   *  run whose East Asian font is `preferred`: that font where it's
   *  installed and has some of them, then whichever fonts have the most
   *  of the rest. Chars none has are left out. */
  async systemFallbackFaces(chars: string[], preferred?: string): Promise<Face[]> {
    const wanted = preferred ? normalizeName(preferred) : '';
    const candidates = [...await fallbackCandidates(this.fallbackDirs)]
      .sort((a, b) => Number(b.names.includes(wanted)) - Number(a.names.includes(wanted)) || Number(b.regular) - Number(a.regular));
    let remaining = [...new Set(chars)];
    const faces: Face[] = [];
    while (remaining.length) {
      let best: { candidate: FallbackCandidate; bytes: Buffer; covers: string[] } | undefined;
      for (const candidate of candidates) {
        try {
          const bytes = sfntMember(await fsp.readFile(candidate.file), candidate.index);
          const font = fontkit.create(bytes) as unknown as FontkitFace;
          const covers = remaining.filter(ch => draws(font, ch.codePointAt(0)!));
          if (covers.length && (!best || covers.length > best.covers.length)) best = { candidate, bytes, covers };
        } catch {
          // unreadable: skip it
        }
        // The run's own font, where it has any of them, comes first; else the first with all
        if (best && ((wanted && best.candidate.names.includes(wanted)) || best.covers.length === remaining.length)) break;
      }
      if (!best) break;
      faces.push(await this.load(best.candidate.file + '#' + best.candidate.index, best.bytes));
      candidates.splice(candidates.indexOf(best.candidate), 1);
      remaining = remaining.filter(ch => !best!.covers.includes(ch));
    }
    return faces;
  }

  private async load(key: string, bytes: Uint8Array): Promise<Face> {
    const existing = this.faces.get(key);
    if (existing) return existing;
    const font = fontkit.create(bytes as Buffer) as unknown as FontkitFont;
    const pdf = await this.doc.embedFont(bytes, { subset: true });
    const os2 = font['OS/2'];
    const ascent = (os2?.winAscent ?? font.hhea.ascent) / font.unitsPerEm;
    const descent = (os2 ? os2.winDescent : -font.hhea.descent) / font.unitsPerEm;
    const face: Face = { key, pdf, font, ascent, descent };
    this.faces.set(key, face);
    return face;
  }

  symbols(): Promise<Face> {
    if (this.faces.has(SYMBOL_FONT_FILE)) return Promise.resolve(this.faces.get(SYMBOL_FONT_FILE)!);
    return this.load(SYMBOL_FONT_FILE, readFileSync(bundledFontPath(SYMBOL_FONT_FILE)));
  }

  bundled(family: BundledFamily, style: FaceStyle): Promise<Face> {
    const file = family + '-' + style + '.ttf';
    if (this.faces.has(file)) return Promise.resolve(this.faces.get(file)!);
    return this.load(file, readFileSync(bundledFontPath(file)));
  }

  private systemFile(name: string, style: FaceStyle): string | undefined {
    const cacheKey = name.trim().toLowerCase() + '|' + style;
    if (!this.systemFiles.has(cacheKey)) this.systemFiles.set(cacheKey, this.findSystemFont(name, style));
    return this.systemFiles.get(cacheKey);
  }

  /** The face of `name` where the PDF has one, without a warning or a
   *  stand-in: a bundled face with its metrics, else its installed file in
   *  `style`, else in Regular. Only a face readers take a subset of counts
   *  (see embeddable). For SVG text, whose font-family lists fonts to try. */
  async installed(name: string, style: FaceStyle): Promise<Face | undefined> {
    const key = name.trim().toLowerCase();
    if (!key) return undefined;
    if (Object.prototype.hasOwnProperty.call(METRIC_FACES, key)) return this.bundled(METRIC_FACES[key], style);
    for (const s of style === 'Regular' ? [style] : [style, 'Regular' as FaceStyle]) {
      const file = this.systemFile(name, s);
      if (!file || this.embeddableFiles.get(file) === false) continue;
      if (this.embeddableFiles.get(file)) return this.faces.get(file)!;
      try {
        const bytes = readFileSync(file);
        if (embeddable(fontkit.create(bytes) as unknown as FontkitFace)) {
          const face = await this.load(file, bytes);
          this.embeddableFiles.set(file, true);
          return face;
        }
      } catch {
        // unreadable: try the next
      }
      this.embeddableFiles.set(file, false);
    }
    return undefined;
  }

  /** The bundled face of `name`'s kind, for a font the PDF has no face of
   *  (see installed), with a warning */
  standIn(name: string, style: FaceStyle): Promise<Face> {
    if (name.trim()) {
      this.warnings.add('Font "' + name + '" not found; the PDF uses ' + bundledFamilyFor(name).replace('Liberation', 'Liberation ') + ' in its place');
    }
    return this.bundled(bundledFamilyFor(name), style);
  }

  /** The face `name` is drawn in, in `style` */
  async face(name: string, style: FaceStyle): Promise<Face> {
    const key = name.trim().toLowerCase();
    if (!QUIET_SUBSTITUTES.has(key) && key) {
      const file = this.systemFile(name, style);
      if (file) {
        try {
          return await this.load(file, readFileSync(file));
        } catch {
          // fall back to a bundled face
        }
      }
      const stand = bundledFamilyFor(name).replace('Liberation', 'Liberation ');
      if (style === 'Regular') {
        this.warnings.add('Font "' + name + '" not found; the PDF uses ' + stand + ' in its place');
      } else {
        // A family found without this style: say so; one not found at all is warned about once
        if (this.systemFile(name, 'Regular')) {
          this.warnings.add('Font "' + name + '" has no ' + style.replace('BoldItalic', 'bold italic').toLowerCase() + ' face; the PDF uses ' + stand + ' for it');
        } else {
          this.warnings.add('Font "' + name + '" not found; the PDF uses ' + stand + ' in its place');
        }
      }
    }
    return this.bundled(bundledFamilyFor(name), style);
  }

  /** The width of `text` in `face` at `size` points, kerned, as Word
   *  kerns the text of a .docx export writes (w:kern) */
  width(face: Face, text: string, size: number): number {
    const key = face.key + '\u0000' + text;
    let w = this.widths.get(key);
    if (w === undefined) {
      const run = face.font.layout(text);
      w = run.positions.reduce((sum, p) => sum + p.xAdvance, 0) / face.font.unitsPerEm;
      this.widths.set(key, w);
    }
    return w * size;
  }
}
