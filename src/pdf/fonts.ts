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
//   else in the bundled face of its kind, with a warning.
// Line height is Word's: the face's Windows ascent plus descent (OS/2
// usWinAscent + usWinDescent), which is what Word sets a single line in.

import fontkit from '@pdf-lib/fontkit';
import { existsSync, readdirSync, readFileSync } from 'fs';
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
  readonly warnings = new Set<string>();

  constructor(private doc: PDFDocument, private findSystemFont: (family: string, style: FaceStyle) => string | undefined = findSystemFontFile) {
    doc.registerFontkit(fontkit);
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

  /** The face `name` is drawn in, in `style` */
  async face(name: string, style: FaceStyle): Promise<Face> {
    const key = name.trim().toLowerCase();
    if (!QUIET_SUBSTITUTES.has(key) && key) {
      const cacheKey = key + '|' + style;
      if (!this.systemFiles.has(cacheKey)) this.systemFiles.set(cacheKey, this.findSystemFont(name, style));
      const file = this.systemFiles.get(cacheKey);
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
        if (!this.systemFiles.has(key + '|Regular')) this.systemFiles.set(key + '|Regular', this.findSystemFont(name, 'Regular'));
        if (this.systemFiles.get(key + '|Regular')) {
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
