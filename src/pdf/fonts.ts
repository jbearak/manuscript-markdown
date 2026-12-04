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
// - Any other font in an installed face of it, where one is found, else
//   in the bundled face of its kind, with a warning. An installed font is
//   known by the family its name table gives, whatever its file is called,
//   and may be one of a collection (.ttc), as Helvetica is on macOS
//   (systemFontFinder). Only a face whose license allows a subset is used,
//   with TrueType or PostScript (CFF, as most .otf) outlines, not CFF2
//   (usable). A CFF face's subset is fixed up as pdf-lib writes it
//   (fixCffEmbedder). SVG text tries each font of its font-family in turn
//   (installed), as a browser does.
// - Chinese, Japanese and Korean, which no bundled face has (a CJK face
//   is tens of MB), in an installed font that has them: the run's East
//   Asian font (w:eastAsia) where it's installed, else any (see
//   systemFallbackFaces), TrueType or CFF (as Hiragino and Noto Sans CJK
//   are). With none, the text shows as boxes, with a warning.
// Line height is Word's: the face's Windows ascent plus descent (OS/2
// usWinAscent + usWinDescent), which is what Word sets a single line in.

import fontkit from '@pdf-lib/fontkit';
import { existsSync, promises as fsp, readdirSync, readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PDFDict, PDFName, type PDFContext, type PDFDocument, type PDFFont, type PDFRef } from 'pdf-lib';
import { pushAll } from '../arrays';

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
 *  or CFF outlines (fontkit subsets a CFF2 face, as a variable .otf, as if
 *  it were TrueType), and a license that allows it */
function usable(font: FontkitFace): boolean {
  if (!font.directory.tables['glyf'] && !font.directory.tables['CFF ']) return false;
  const fsType = (font['OS/2'] as { fsType?: Record<string, boolean> } | undefined)?.fsType;
  return !(fsType?.noEmbedding || fsType?.noSubsetting || fsType?.bitmapOnly);
}

/** Whether `font` is usable (above) with a Unicode cmap too (not only
 *  variation sequences, platform 0 encoding 5), for CJK and SVG text */
function embeddable(font: FontkitFace): boolean {
  return usable(font) && (font.cmap.tables ?? []).some(t => (t.platformID === 0 && t.encodingID !== 5) || (t.platformID === 3 && (t.encodingID === 1 || t.encodingID === 10)));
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

/** An installed font: its file, and which font of a collection (.ttc) it is */
export interface SystemFont {
  file: string;
  index: number;
}

/** The installed fonts of a family in a style, those a PDF can embed first */
export type SystemFontFinder = (family: string, style: FaceStyle) => SystemFont[] | Promise<SystemFont[]>;

interface IndexedFont extends SystemFont {
  /** Its family name, normalized, and subfamily, lowercased (name IDs 1 and 2) */
  family: string;
  style: string;
  /** TrueType or CFF outlines and a license that allows a subset in a PDF (see usable) */
  usable: boolean;
}

// Mac Roman's characters 0x80–0xFF (below, ASCII's), as not every
// runtime's TextDecoder has the encoding
const MAC_ROMAN_HIGH = 'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ';

/** Mac Roman text, as a Mac name record is in */
function macRoman(bytes: Uint8Array): string {
  let text = '';
  for (const b of bytes) text += b < 0x80 ? String.fromCharCode(b) : MAC_ROMAN_HIGH[b - 0x80];
  return text;
}

/** A name table's strings by name ID, English where it has several */
export function nameStrings(table: Buffer): Map<number, string> {
  // Windows English, then Mac English or Unicode, then Windows in another language
  const rank = (platform: number, encoding: number, language: number) =>
    platform === 3 && (encoding === 1 || encoding === 10) ? (language === 0x409 ? 4 : 1)
      : platform === 1 && encoding === 0 && language === 0 ? 3 : platform === 0 ? 2 : 0;
  const best = new Map<number, { rank: number; text: string }>();
  const count = table.readUInt16BE(2), strings = table.readUInt16BE(4);
  for (let i = 0; i < count && 6 + 12 * i + 12 <= table.length; i++) {
    const at = 6 + 12 * i;
    const r = rank(table.readUInt16BE(at), table.readUInt16BE(at + 2), table.readUInt16BE(at + 4));
    const id = table.readUInt16BE(at + 6), length = table.readUInt16BE(at + 8), offset = strings + table.readUInt16BE(at + 10);
    if (!r || (best.get(id)?.rank ?? 0) >= r || offset + length > table.length) continue;
    const bytes = table.subarray(offset, offset + length);
    const text = r === 3 ? macRoman(bytes) : Buffer.from(bytes).swap16().toString('utf16le');
    best.set(id, { rank: r, text });
  }
  return new Map([...best].map(([id, v]) => [id, v.text]));
}

/** The fonts of a font file, read from their table directories, name and
 *  OS/2 tables only, as a scan of every installed font reads each */
async function indexFontFile(file: string): Promise<IndexedFont[]> {
  const handle = await fsp.open(file, 'r');
  try {
    const read = async (position: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead);
    };
    const head = await read(0, 12);
    let starts = [0];
    if (head.toString('latin1', 0, 4) === 'ttcf') {
      const offsets = await read(12, 4 * Math.min(head.readUInt32BE(8), 256));
      starts = Array.from({ length: offsets.length >> 2 }, (_, i) => offsets.readUInt32BE(4 * i));
    }
    const fonts: IndexedFont[] = [];
    for (const [index, start] of starts.entries()) {
      const offsetTable = await read(start, 12);
      const directory = await read(start + 12, 16 * Math.min(offsetTable.readUInt16BE(4), 256));
      const tables = new Map<string, { at: number; length: number }>();
      for (let i = 0; i + 16 <= directory.length; i += 16) {
        tables.set(directory.toString('latin1', i, i + 4), { at: directory.readUInt32BE(i + 8), length: directory.readUInt32BE(i + 12) });
      }
      const name = tables.get('name');
      if (!name) continue;
      const names = nameStrings(await read(name.at, Math.min(name.length, 1 << 20)));
      const os2 = tables.get('OS/2');
      const fsType = os2 && os2.length >= 10 ? (await read(os2.at + 8, 2)).readUInt16BE(0) : 0;
      fonts.push({
        file, index, family: normalizeName(names.get(1) ?? ''), style: (names.get(2) ?? '').toLowerCase(),
        // TrueType or CFF outlines (see usable), and not: restricted license, no subsetting, bitmap only
        usable: (tables.has('glyf') || tables.has('CFF ')) && !(fsType & 0x0302),
      });
    }
    return fonts;
  } finally {
    await handle.close();
  }
}

/** Every font in `dirs` and their subfolders */
async function indexFonts(dirs: string[]): Promise<IndexedFont[]> {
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
  const fonts: IndexedFont[] = [];
  const unique = [...new Set(files)];
  // A few files at a time: each is opened while it's read
  for (let i = 0; i < unique.length; i += 32) {
    for (const found of await Promise.all(unique.slice(i, i + 32).map(f => indexFontFile(f).catch(() => [])))) pushAll(fonts, found);
  }
  return fonts;
}

/** A finder of the fonts installed in `dirs`, which reads their names once,
 *  when it's first asked: a family is known by the name its fonts give
 *  (name ID 1), not their files', and a collection's fonts are each one */
export function systemFontFinder(dirs: string[] = systemFontDirs()): SystemFontFinder {
  let index: Promise<IndexedFont[]> | undefined;
  return async (family, style) => {
    index ??= indexFonts(dirs);
    const wanted = normalizeName(family);
    const matches = (await index).filter(f => f.family === wanted && STYLE_WORDS[style].test(f.style));
    return [...matches.filter(f => f.usable), ...matches.filter(f => !f.usable)].map(({ file, index }) => ({ file, index }));
  };
}

/** The parts of pdf-lib's font embedder that write a font's subset and its
 *  CIDFont dict, which a CFF face's are fixed in */
type SubrIndex = unknown[];
interface FontDict { Private?: { Subrs?: SubrIndex } | null; FontName?: unknown }

/** fontkit's subset of a CFF face, as far as fixCffEmbedder uses it */
interface CffSubset {
  /** Its glyphs' indices in the face, .notdef first */
  glyphs: number[];
  includeGlyph(glyph: number): number;
  font: { getGlyph(gid: number): { path: unknown; _usedSubrs: Record<string, boolean> } };
  cff: {
    fdForGlyph(gid: number): number | null;
    topDict: { FDArray: FontDict[]; FDSelect?: { version: number; ranges?: Array<{ first: number; fd: number }> } };
  };
  subsetSubrs(subrs: SubrIndex, used: Record<string, boolean>): SubrIndex;
  /** Writes a CID-keyed face's font dicts (FDArray), those its glyphs use, and which each glyph uses (FDSelect) */
  subsetFontdict(topDict: { FDArray: FontDict[]; FDSelect: { version: number; fds: number[] } }): void;
}

interface CffEmbedder {
  /** fontkit's subset of the face: its glyphs' indices in the face, .notdef first */
  subset: CffSubset;
  serializeFont(): Promise<Uint8Array>;
  embedCIDFontDict(context: PDFContext): Promise<PDFRef>;
}

/** Fix what pdf-lib writes for `pdf`, a subset of a CFF face, before it
 *  writes it (as the document saves). It writes the subset as a bare CFF
 *  font program (FontFile3, CIDFontType0C) in a CIDFontType0, as it should,
 *  but fontkit gives the program's header a byte that isn't an offset size
 *  (1-4), so poppler can't read it and pdf.js has to guess what it is; and
 *  pdf-lib gives the CIDFont a CIDToGIDMap, which only a CIDFontType2
 *  (TrueType) has. A subset's CIDs are its glyphs' indices (fontkit makes it
 *  CID-keyed, its charset the identity), so Identity-H text needs no map.
 *  And fontkit can't write a subset of .notdef alone (its charset would
 *  have -1 glyphs after it), as a face loaded for a line's height but
 *  drawn nothing in would be, so such a subset gets the face's next glyph.
 *  A CID-keyed face's glyphs (as Hiragino's) each use one of its font dicts,
 *  with its own subroutines, and fontkit gets that wrong twice: it reads a
 *  glyph that starts a range of FDSelect (format 3) as the range before's,
 *  and gives a subset's glyph whose dict an earlier glyph used, after
 *  another's, the latest dict. A glyph with the wrong subroutines is drawn
 *  wrongly or blank. */
function fixCffEmbedder(pdf: PDFFont): void {
  const embedder = (pdf as unknown as { embedder: CffEmbedder }).embedder;
  const subset = embedder.subset;
  const cff = subset.cff;
  const fdForGlyph = cff.fdForGlyph.bind(cff);
  cff.fdForGlyph = gid => {
    const ranges = cff.topDict.FDSelect?.ranges;
    if (!ranges) return fdForGlyph(gid);
    // The dict of the last range that starts at or before the glyph
    let fd: number | null = null;
    for (const range of ranges) {
      if (range.first > gid) break;
      fd = range.fd;
    }
    return fd;
  };
  subset.subsetFontdict = topDict => {
    topDict.FDArray = [];
    topDict.FDSelect = { version: 0, fds: [] };
    const subsetIndex = new Map<number, number>();
    const usedSubrs: Array<Record<string, boolean>> = [];
    for (const gid of subset.glyphs) {
      const fd = subset.cff.fdForGlyph(gid);
      if (fd === null || fd === undefined) continue;
      let index = subsetIndex.get(fd);
      if (index === undefined) {
        index = topDict.FDArray.length;
        subsetIndex.set(fd, index);
        topDict.FDArray.push({ ...subset.cff.topDict.FDArray[fd] });
        usedSubrs.push({});
      }
      topDict.FDSelect.fds.push(index);
      const glyph = subset.font.getGlyph(gid);
      void glyph.path; // parsing its outline finds the subroutines it calls
      Object.assign(usedSubrs[index], glyph._usedSubrs);
    }
    topDict.FDArray.forEach((dict, i) => {
      delete dict.FontName;
      if (dict.Private?.Subrs) dict.Private = { ...dict.Private, Subrs: subset.subsetSubrs(dict.Private.Subrs, usedSubrs[i]) };
    });
  };
  const serialize = embedder.serializeFont.bind(embedder);
  embedder.serializeFont = async () => {
    if (embedder.subset.glyphs.length < 2) embedder.subset.includeGlyph(1);
    const program = await serialize();
    // Header: major version 1, minor, header size, offset size, which is
    // the size of an offset into the program
    if (program[0] === 1 && program.length >= 4) program[3] = program.length < 1 << 8 ? 1 : program.length < 1 << 16 ? 2 : program.length < 1 << 24 ? 3 : 4;
    return program;
  };
  const embedCidFont = embedder.embedCIDFontDict.bind(embedder);
  embedder.embedCIDFontDict = async (context: PDFContext) => {
    const ref = await embedCidFont(context);
    context.lookup(ref, PDFDict).delete(PDFName.of('CIDToGIDMap'));
    return ref;
  };
}

/** The faces a PDF draws in, embedded in its document as it needs them */
export class FontSet {
  private faces = new Map<string, Face>();
  private systemFaces = new Map<string, Promise<{ face?: Face; found: boolean }>>();
  private widths = new Map<string, number>();
  readonly warnings = new Set<string>();

  constructor(private doc: PDFDocument, private findSystemFonts: SystemFontFinder = systemFontFinder(),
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
    if ((font as unknown as FontkitFace).directory.tables['CFF ']) fixCffEmbedder(pdf);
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

  /** The installed face of `name` in `style`: of the fonts the finder
   *  matches, the first a PDF can embed (see usable), and with `unicode`,
   *  that maps Unicode text, as SVG text needs (a symbol font's cmap
   *  doesn't). `found` says whether one matched that the PDF can't use. */
  private systemFace(name: string, style: FaceStyle, unicode = false): Promise<{ face?: Face; found: boolean }> {
    const cacheKey = normalizeName(name) + '|' + style + '|' + unicode;
    let result = this.systemFaces.get(cacheKey);
    if (!result) {
      result = (async () => {
        let found = false;
        for (const { file, index } of await this.findSystemFonts(name, style)) {
          try {
            const bytes = sfntMember(await fsp.readFile(file), index);
            const font = fontkit.create(bytes) as unknown as FontkitFace;
            if (unicode ? embeddable(font) : usable(font)) return { face: await this.load(file + '#' + index, bytes), found: true };
            found = true;
          } catch {
            // unreadable: try the next
          }
        }
        return { found };
      })();
      this.systemFaces.set(cacheKey, result);
    }
    return result;
  }

  private warnMissing(name: string, found: boolean, style?: FaceStyle) {
    const stand = bundledFamilyFor(name).replace('Liberation', 'Liberation ');
    this.warnings.add(found
      ? 'Font "' + name + '" can\'t be embedded in a PDF (it has only symbols or variable PostScript outlines, or its license forbids it); the PDF uses ' + stand + ' in its place'
      : style
        ? 'Font "' + name + '" has no ' + style.replace('BoldItalic', 'bold italic').toLowerCase() + ' face; the PDF uses ' + stand + ' for it'
        : 'Font "' + name + '" not found; the PDF uses ' + stand + ' in its place');
  }

  /** The face of `name` where the PDF has one, without a warning or a
   *  stand-in: a bundled face with its metrics, else its installed face in
   *  `style`, else in Regular, that maps Unicode text. For SVG text, whose
   *  font-family lists fonts to try. */
  async installed(name: string, style: FaceStyle): Promise<Face | undefined> {
    const key = name.trim().toLowerCase();
    if (!key) return undefined;
    if (Object.prototype.hasOwnProperty.call(METRIC_FACES, key)) return this.bundled(METRIC_FACES[key], style);
    for (const s of style === 'Regular' ? [style] : [style, 'Regular' as FaceStyle]) {
      const { face } = await this.systemFace(name, s, true);
      if (face) return face;
    }
    return undefined;
  }

  /** The bundled face of `name`'s kind, for a font the PDF has no face of
   *  (see installed), with a warning */
  async standIn(name: string, style: FaceStyle): Promise<Face> {
    if (name.trim()) {
      const found = (await this.systemFace(name, style, true)).found || (style !== 'Regular' && (await this.systemFace(name, 'Regular', true)).found);
      this.warnMissing(name, found);
    }
    return this.bundled(bundledFamilyFor(name), style);
  }

  /** The face `name` is drawn in, in `style` */
  async face(name: string, style: FaceStyle): Promise<Face> {
    const key = name.trim().toLowerCase();
    if (!QUIET_SUBSTITUTES.has(key) && key) {
      const { face, found } = await this.systemFace(name, style);
      if (face) return face;
      if (found || style === 'Regular') {
        this.warnMissing(name, found);
      } else {
        // A family found without this style: say so; one not found at all is warned about once
        const regular = (await this.findSystemFonts(name, 'Regular')).length > 0;
        if (regular) this.warnMissing(name, false, style);
        else this.warnMissing(name, false);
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
