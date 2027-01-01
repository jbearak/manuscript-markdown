// The .docx PDF export lays out, read as blocks with their properties
// resolved: what each paragraph, run, table, note and section looks like
// once its styles, numbering and the document's defaults apply.
//
// It reads the WordprocessingML that md-to-docx.ts writes, with a template's
// styles, numbering, headers and footers, and is no general .docx reader:
// elements export never writes are read as their content, or skipped.
// Elements are known by local name; export and Word write them with the
// usual prefixes (w:, m:, wp:, a:, r:).
//
// Units: everything here is in points (twips / 20, half-points / 2,
// eighths of a point / 8, EMUs / 12700).

import { canonicalPrefixes } from '../import-prefixes';
import { symbolFontCharacter } from '../symbol-font';
import { readsAsText } from '../zip-budget';
import JSZip from 'jszip';
import { posix } from 'path';
import { pushAll } from '../arrays';
import { decodeXml } from '../template-sections';
import { parseOrdered, nameOf, type XmlNode } from '../scoped-xml';
import { MAX_STYLE_CHAIN, xmlNumberId, xmlOn, xmlTwips } from '../xml-elements';
import { wordListCounter, type NumberingInstances, type WordListCounter } from '../word-list-counter';
import type { MdToDocxResult } from '../md-to-docx';
import { acceptChanges } from './accept-changes';
import { imageFormat, type ImageFormat } from './images';

export type RGB = [number, number, number];

export interface RunProps {
  font: string;
  /** Its East Asian font (w:eastAsia), which CJK text is set in where installed */
  eastAsiaFont?: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color?: RGB;
  highlight?: RGB;
  shading?: RGB;
  vertAlign?: 'superscript' | 'subscript';
  caps: boolean;
  smallCaps: boolean;
  hidden: boolean;
}

export interface Border { width: number; space: number; color: RGB }

export interface TabStop { pos: number; align: 'left' | 'center' | 'right' | 'decimal' | 'clear' }

export interface ParaProps {
  styleId: string;
  before: number;
  after: number;
  beforeAuto: boolean;
  afterAuto: boolean;
  line: { rule: 'auto' | 'exact' | 'atLeast'; value: number };
  contextual: boolean;
  left: number;
  right: number;
  /** First-line indent; negative for a hanging indent */
  firstLine: number;
  jc: 'left' | 'center' | 'right' | 'both';
  keepNext: boolean;
  keepLines: boolean;
  pageBreakBefore: boolean;
  widowControl: boolean;
  borders: { top?: Border; left?: Border; bottom?: Border; right?: Border; between?: Border };
  shading?: RGB;
  tabs: TabStop[];
  numbering?: { text: string; props: RunProps; suffix: 'tab' | 'space' | 'nothing' };
}

export type Inline =
  | { kind: 'text'; text: string; props: RunProps; change?: 'ins' | 'del' }
  | { kind: 'tab'; props: RunProps }
  | { kind: 'break'; type: 'line' | 'page' | 'column'; props: RunProps }
  /** `fallback`: the PNG or JPEG Word keeps beside an SVG (asvg:svgBlip), drawn where the SVG can't be.
   *  Its `data` can take long, and throw (see readDocx), so call it only there */
  | { kind: 'image'; width: number; height: number; data?: Uint8Array; format?: ImageFormat; name?: string; fallback?: { data: () => Uint8Array; format: ImageFormat } }
  | { kind: 'noteRef'; id: string; note: 'footnote' | 'endnote'; props: RunProps; mark?: boolean }
  | { kind: 'math'; node: XmlNode; props: RunProps }
  // decimal: a legacy page number block (w:pgNum), which shows the page
  // in decimal whatever the section's page number format
  | { kind: 'field'; field: 'PAGE' | 'NUMPAGES'; props: RunProps; decimal?: boolean };

export interface Paragraph {
  kind: 'p';
  props: ParaProps;
  /** The paragraph mark's run properties: an empty line's height */
  markProps: RunProps;
  inlines: Inline[];
  /** Display math: the paragraph holds an m:oMathPara */
  displayMath?: { jc: 'left' | 'center' | 'right' };
}

export interface Cell {
  span: number;
  vMerge?: 'restart' | 'continue';
  blocks: Block[];
  borders: Partial<Record<'top' | 'left' | 'bottom' | 'right', Border | null>>;
  shading?: RGB;
  vAlign: 'top' | 'center' | 'bottom';
  margins: { top: number; left: number; bottom: number; right: number };
}

export interface Row { cells: Cell[]; gridBefore?: number; gridAfter?: number; header: boolean; cantSplit: boolean; height?: { value: number; rule: 'atLeast' | 'exact' } }

export interface Table {
  kind: 'table';
  grid: number[];
  rows: Row[];
  indent: number;
  jc: 'left' | 'center' | 'right';
  borders: Partial<Record<'top' | 'left' | 'bottom' | 'right' | 'insideH' | 'insideV', Border | null>>;
}

export type Block = Paragraph | Table;

export interface Column { x: number; width: number }

export interface Section {
  width: number;
  height: number;
  margins: { top: number; right: number; bottom: number; left: number; header: number; footer: number };
  type: 'nextPage' | 'continuous' | 'evenPage' | 'oddPage';
  titlePage: boolean;
  /** The number of the section's first page, where it restarts numbering (w:pgNumType) */
  pageNumberStart?: number;
  pageNumberFormat: string;
  /** The columns the section's text flows through (w:cols), left to
   *  right, each its left from the left margin and its width */
  columns: Column[];
  /** The columns its footnotes are set in across the page, where it sets
   *  them apart from its own (w15:footnoteColumns): one, the text's width,
   *  or more, as export sizes a footnote's images (see readFootnoteColumns) */
  footnoteColumns?: Column[];
  /** How the section numbers its footnotes and endnotes (see noteNumbering) */
  footnoteNumbering: NoteNumbering;
  endnoteNumbering: NoteNumbering;
  headers: Partial<Record<'default' | 'first' | 'even', Block[]>>;
  footers: Partial<Record<'default' | 'first' | 'even', Block[]>>;
  blocks: Block[];
}

/** How notes are numbered: the format (w:numFmt), the number of the first
 *  (w:numStart) and where numbering starts again from it (w:numRestart) */
export interface NoteNumbering { format: string; start: number; restart: 'continuous' | 'eachSect' | 'eachPage' }

export interface DocModel {
  sections: Section[];
  footnotes: Map<string, Block[]>;
  endnotes: Map<string, Block[]>;
  defaultTab: number;
  /** Even pages take their sections' even headers and footers (w:evenAndOddHeaders) */
  evenAndOddHeaders: boolean;
  defaultRun: RunProps;
}

// --- XML helpers ---

const local = (name: string) => name.slice(name.indexOf(':') + 1);
const isText = (node: XmlNode) => nameOf(node) === '#text';
const kids = (node: XmlNode): XmlNode[] => (node[nameOf(node)] as XmlNode[] | undefined) ?? [];
const elements = (node: XmlNode) => kids(node).filter(n => !isText(n) && !nameOf(n).startsWith('?'));
const child = (node: XmlNode | undefined, name: string) => node ? elements(node).find(n => local(nameOf(n)) === name) : undefined;
const childrenNamed = (node: XmlNode | undefined, name: string) => node ? elements(node).filter(n => local(nameOf(n)) === name) : [];

/** A header or footer table can wrap a row or cell in a content control
 *  or custom XML. Descend only through those wrappers so a nested table
 *  stays in its cell. */
function* tableChildren(node: XmlNode, name: 'tr' | 'tc'): Iterable<XmlNode> {
  const pending = elements(node).reverse();
  while (pending.length) {
    const el = pending.pop()!;
    const tag = local(nameOf(el));
    if (tag === name) yield el;
    else {
      const content = tag === 'sdt' ? child(el, 'sdtContent') : tag === 'customXml' ? el : undefined;
      if (content) pushAll(pending, elements(content).reverse());
    }
  }
}

function attr(node: XmlNode | undefined, name: string): string | undefined {
  const attrs = node?.[':@'];
  if (!attrs) return undefined;
  for (const [key, value] of Object.entries(attrs)) {
    if (local(key.replace(/^@_/, '')) === name) return value;
  }
  return undefined;
}
const num = (value: string | undefined) => {
  if (value === undefined) return undefined;
  const n = parseFloat(value);
  return isFinite(n) ? n : undefined;
};
const textOf = (node: XmlNode): string => kids(node).map(n => isText(n) ? String(n['#text']) : textOf(n)).join('');
/** A toggle: on when present, unless its value says off */
const on = (node: XmlNode | undefined) => !!node && !/^(0|false|off|none)$/i.test(attr(node, 'val') ?? '');

function parse(xml: string | undefined): XmlNode | undefined {
  if (!xml) return undefined;
  let nodes = parseOrdered(xml);
  if (nodes && xml.includes('AlternateContent')) nodes = canonicalPrefixes(nodes);
  return nodes?.find(n => !isText(n) && !nameOf(n).startsWith('?'));
}

export function hexColor(value: string | undefined): RGB | undefined {
  if (!value || !/^[0-9a-f]{6}$/i.test(value)) return undefined;
  return [parseInt(value.slice(0, 2), 16) / 255, parseInt(value.slice(2, 4), 16) / 255, parseInt(value.slice(4, 6), 16) / 255];
}

const HIGHLIGHTS: Record<string, string> = {
  yellow: 'FFFF00', green: '00FF00', cyan: '00FFFF', magenta: 'FF00FF', blue: '0000FF', red: 'FF0000',
  darkBlue: '000080', darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000',
  darkYellow: '808000', darkGray: '808080', lightGray: 'C0C0C0', black: '000000', white: 'FFFFFF',
};

// --- Properties ---

interface Theme { minor: string; major: string }

function applyRPr(props: RunProps, rPr: XmlNode | undefined, theme: Theme): void {
  if (!rPr) return;
  for (const el of elements(rPr)) {
    switch (local(nameOf(el))) {
      case 'rFonts': {
        const themeFont = attr(el, 'asciiTheme') ?? attr(el, 'hAnsiTheme');
        const font = attr(el, 'ascii') ?? attr(el, 'hAnsi');
        if (font) props.font = font;
        else if (themeFont) props.font = /^major/.test(themeFont) ? theme.major : theme.minor;
        const eastAsia = attr(el, 'eastAsia');
        if (eastAsia) props.eastAsiaFont = eastAsia;
        break;
      }
      case 'b': props.bold = on(el); break;
      case 'i': props.italic = on(el); break;
      case 'u': props.underline = (attr(el, 'val') ?? 'single') !== 'none'; break;
      case 'strike': case 'dstrike': props.strike = on(el); break;
      case 'sz': { const v = num(attr(el, 'val')); if (v) props.size = v / 2; break; }
      case 'color': { const v = attr(el, 'val'); props.color = v === 'auto' ? undefined : hexColor(v) ?? props.color; break; }
      case 'highlight': { const v = attr(el, 'val'); props.highlight = v && v !== 'none' ? hexColor(HIGHLIGHTS[v]) : undefined; break; }
      case 'shd': { const fill = attr(el, 'fill'); props.shading = fill && fill !== 'auto' ? hexColor(fill) : undefined; break; }
      case 'vertAlign': { const v = attr(el, 'val'); props.vertAlign = v === 'superscript' || v === 'subscript' ? v : undefined; break; }
      case 'caps': props.caps = on(el); break;
      case 'smallCaps': props.smallCaps = on(el); break;
      case 'vanish': props.hidden = on(el); break;
    }
  }
}

function readBorder(el: XmlNode | undefined): Border | null | undefined {
  if (!el) return undefined;
  const val = attr(el, 'val');
  if (!val || val === 'nil' || val === 'none') return null;
  const color = attr(el, 'color');
  return {
    width: Math.max((num(attr(el, 'sz')) ?? 4) / 8, 0.25),
    space: num(attr(el, 'space')) ?? 0,
    color: color && color !== 'auto' ? hexColor(color) ?? [0, 0, 0] : [0, 0, 0],
  };
}

// A style's stops are shared by all paragraphs inheriting the same set.
// Keep only the last combination for a given XML element. A paragraph
// with its own stops builds a new array, leaving the style's intact.
const tabSets = new WeakMap<XmlNode, { inherited: TabStop[]; stops: TabStop[] }>();

function tabStops(el: XmlNode, inherited: TabStop[]): TabStop[] {
  const known = tabSets.get(el);
  if (known && (known.inherited === inherited || !known.inherited.length && !inherited.length)) return known.stops;
  // Positions in points, compared exactly after conversion from whole
  // twips. A stop at 0.25in replaces one at 360, including a clear.
  const byPosition = new Map<number, TabStop>();
  for (const tab of inherited) byPosition.set(tab.pos, tab);
  for (const tab of childrenNamed(el, 'tab')) {
    const twips = xmlTwips(attr(tab, 'pos'), true);
    if (twips === undefined || !Number.isFinite(twips)) continue;
    const pos = twips / 20;
    const v = attr(tab, 'val');
    if (v === 'clear') byPosition.delete(pos);
    else byPosition.set(pos, { pos, align: v === 'center' || v === 'right' || v === 'decimal' ? v : v === 'end' ? 'right' : 'left' });
  }
  const stops = [...byPosition.values()].sort((a, b) => a.pos - b.pos);
  tabSets.set(el, { inherited, stops });
  return stops;
}

function applyPPr(props: ParaProps, pPr: XmlNode | undefined): void {
  if (!pPr) return;
  for (const el of elements(pPr)) {
    switch (local(nameOf(el))) {
      case 'spacing': {
        const before = num(attr(el, 'before')), after = num(attr(el, 'after')), line = num(attr(el, 'line'));
        if (before !== undefined) props.before = before / 20;
        if (after !== undefined) props.after = after / 20;
        const beforeAuto = attr(el, 'beforeAutospacing'), afterAuto = attr(el, 'afterAutospacing');
        if (beforeAuto !== undefined) props.beforeAuto = /^(1|true|on)$/.test(beforeAuto);
        if (afterAuto !== undefined) props.afterAuto = /^(1|true|on)$/.test(afterAuto);
        if (line !== undefined) {
          const rule = attr(el, 'lineRule');
          props.line = rule === 'exact' || rule === 'atLeast'
            ? { rule, value: line / 20 }
            : { rule: 'auto', value: line / 240 };
        }
        break;
      }
      case 'ind': {
        const left = num(attr(el, 'left') ?? attr(el, 'start')), right = num(attr(el, 'right') ?? attr(el, 'end'));
        const firstLine = num(attr(el, 'firstLine')), hanging = num(attr(el, 'hanging'));
        if (left !== undefined) props.left = left / 20;
        if (right !== undefined) props.right = right / 20;
        if (hanging !== undefined) props.firstLine = -hanging / 20;
        else if (firstLine !== undefined) props.firstLine = firstLine / 20;
        break;
      }
      case 'jc': {
        const v = attr(el, 'val');
        props.jc = v === 'center' ? 'center' : v === 'right' || v === 'end' ? 'right' : v === 'both' || v === 'distribute' ? 'both' : 'left';
        break;
      }
      case 'keepNext': props.keepNext = on(el); break;
      case 'keepLines': props.keepLines = on(el); break;
      case 'pageBreakBefore': props.pageBreakBefore = on(el); break;
      case 'widowControl': props.widowControl = on(el); break;
      case 'contextualSpacing': props.contextual = on(el); break;
      case 'pBdr': {
        for (const side of ['top', 'left', 'bottom', 'right', 'between'] as const) {
          const b = readBorder(child(el, side));
          if (b !== undefined) props.borders = { ...props.borders, [side]: b ?? undefined };
        }
        break;
      }
      case 'shd': { const fill = attr(el, 'fill'); props.shading = fill && fill !== 'auto' ? hexColor(fill) : undefined; break; }
      case 'tabs': props.tabs = tabStops(el, props.tabs); break;
    }
  }
}

// --- Numbering ---

interface Level { start: number; restart?: number; format: string; legal: boolean; text: string; jc: string; pPr?: XmlNode; rPr?: XmlNode; suffix: 'tab' | 'space' | 'nothing' }

/** Whether `ilvl` is a list level Word has, 0 to 8: Numbering.next counts
 *  every level up to a paragraph's, and one of 3 × 10^8 took 7 s and 4 GB */
const isListLevel = (ilvl: number) => Number.isInteger(ilvl) && ilvl >= 0 && ilvl <= 8;

function readLevels(abstract: XmlNode): Map<string, Level> {
  const levels = new Map<string, Level>();
  for (const lvl of childrenNamed(abstract, 'lvl')) {
    const ilvl = num(attr(lvl, 'ilvl')) ?? 0;
    if (isListLevel(ilvl)) levels.set(String(ilvl), readLevel(lvl));
  }
  return levels;
}

// An instance can override just the number format, leaving the marker
// text and other settings to the abstract level. Word ignores a start in
// the override's level. Only startOverride changes it (see templateListLevels).
function readLevel(lvl: XmlNode, base?: Level, override = false): Level {
  const suff = attr(child(lvl, 'suff'), 'val');
  const legal = child(lvl, 'isLgl');
  return {
    start: base?.start ?? num(attr(child(lvl, 'start'), 'val')) ?? 0,
    // Word ignores lvlRestart in an override ([MS-OI29500] 2.1.282 b),
    // one that adds a level the abstract hasn't too
    restart: override ? base?.restart : num(attr(child(lvl, 'lvlRestart'), 'val')),
    format: attr(child(lvl, 'numFmt'), 'val') ?? base?.format ?? 'decimal',
    legal: legal ? on(legal) : base?.legal ?? false,
    text: attr(child(lvl, 'lvlText'), 'val') ?? base?.text ?? '',
    jc: attr(child(lvl, 'lvlJc'), 'val') ?? base?.jc ?? 'left',
    pPr: child(lvl, 'pPr') ?? base?.pPr,
    rPr: child(lvl, 'rPr') ?? base?.rPr,
    suffix: suff === 'space' || suff === 'nothing' || suff === 'tab' ? suff : base?.suffix ?? 'tab',
  };
}

function roman(n: number): string {
  const table: Array<[number, string]> = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let out = '';
  for (const [value, digits] of table) while (n >= value) { out += digits; n -= value; }
  return out;
}

function letters(n: number): string {
  const letter = String.fromCharCode(97 + ((n - 1) % 26));
  return letter.repeat(Math.floor((n - 1) / 26) + 1);
}

export function formatNumber(n: number, format: string): string {
  // Letters and numerals below 1 or past 32767 in decimal, as note numbers
  // are (see noteNumberText): a list's w:start of 10^9 spelled out in
  // numerals took 6 s and 1.7 GB, and one below 1 has no letters
  if ((n < 1 || n > 32767) && /^(lower|upper)(Letter|Roman)$/.test(format)) return String(n);
  switch (format) {
    case 'lowerLetter': return letters(n);
    case 'upperLetter': return letters(n).toUpperCase();
    case 'lowerRoman': return roman(n);
    case 'upperRoman': return roman(n).toUpperCase();
    case 'decimalZero': return n < 10 ? '0' + n : String(n);
    case 'none': return '';
    default: return String(n);
  }
}

// Private-use bullets of the Symbol and Wingdings fonts, as Unicode
const SYMBOL_BULLETS: Record<string, string> = { '': '•', '': '▪', '': 'o', '': '➢', '': '✓', '': '❖' };

/** The longest list marker drawn, far past any Word writes; one longer is
 *  left out */
export const MAX_MARKER_LENGTH = 1000;

class Numbering {
  private nums = new Map<string, Map<string, Level>>();
  private instances: NumberingInstances = new Map();

  counter(): WordListCounter {
    return wordListCounter(this.nums, this.instances);
  }

  constructor(root: XmlNode | undefined, styles: Styles) {
    if (!root) return;
    const abstracts = new Map<string, XmlNode>();
    const levelsByAbstract = new Map<XmlNode, Map<string, Level>>();
    const links = new Map<XmlNode, string>();
    const definitions = new Map<string, XmlNode>();
    for (const a of childrenNamed(root, 'abstractNum')) {
      abstracts.set(xmlNumberId(attr(a, 'abstractNumId') ?? ''), a);
      const link = attr(child(a, 'numStyleLink'), 'val');
      const style = attr(child(a, 'styleLink'), 'val');
      if (link) links.set(a, link);
      if (style && !definitions.has(style)) definitions.set(style, a);
    }
    const instances = childrenNamed(root, 'num').map(node => ({
      node, id: xmlNumberId(attr(node, 'numId') ?? ''),
      abstract: abstracts.get(xmlNumberId(attr(child(node, 'abstractNumId'), 'val') ?? '')),
    }));

    // Word's built-in lists can name a numbering style instead of
    // declaring levels. Follow its instance to the definition, falling
    // back to styleLink as import does in parseNumberingDefinitions.
    const byId = new Map(instances.map(i => [i.id, i.abstract]));
    for (const [a, style] of links) {
      const props = styles.byId.get(style)?.pPr;
      const id = attr(child(child(props, 'numPr'), 'numId'), 'val');
      const target = id && byId.get(xmlNumberId(id));
      const definition = target && !links.has(target) ? target : definitions.get(style);
      if (!definition || links.has(definition)) continue;
      let levels = levelsByAbstract.get(definition);
      if (!levels) levelsByAbstract.set(definition, levels = readLevels(definition));
      levelsByAbstract.set(a, levels);
    }
    for (const { node: n, id, abstract } of instances) {
      if (!abstract) continue;
      // Read each definition once. Only the nine possible levels carry
      // over to an instance, which can replace any of them independently.
      let base = levelsByAbstract.get(abstract);
      if (!base) levelsByAbstract.set(abstract, base = readLevels(abstract));
      const levels = new Map(base);
      const overrides = new Map<string, number>();
      for (const override of childrenNamed(n, 'lvlOverride')) {
        const ilvl = num(attr(override, 'ilvl')) ?? 0;
        if (!isListLevel(ilvl)) continue;
        const key = String(ilvl);
        const start = num(attr(child(override, 'startOverride'), 'val'));
        if (start !== undefined) overrides.set(key, start);
        const lvl = child(override, 'lvl');
        if (lvl) levels.set(key, readLevel(lvl, base.get(key), true));
      }
      this.nums.set(id, levels);
      this.instances.set(id, {
        abstractNumId: xmlNumberId(attr(abstract, 'abstractNumId') ?? ''),
        restartsAfterBreak: xmlOn(attr(abstract, 'restartNumberingAfterBreak')),
        overrides,
      });
    }
  }

  level(numId: string, ilvl: number): Level | undefined {
    return this.nums.get(numId)?.get(String(ilvl));
  }

  /** The marker of the next paragraph in list `numId` at level `ilvl` */
  next(numId: string, ilvl: number, count: WordListCounter): string | undefined {
    const level = this.level(numId, ilvl);
    if (!level || !count(numId, ilvl)) return undefined;
    // None longer than MAX_MARKER_LENGTH, built no further than that: each
    // paragraph of the list repeats it, and a template's lvlText of 7 MB on
    // 10 items took minutes
    if (level.format === 'bullet') return level.text.length > MAX_MARKER_LENGTH ? '' : [...level.text].map(c => SYMBOL_BULLETS[c] ?? c).join('');
    // Its text but its %ns, then each number they give: a text of twice
    // the most is past it even if half of it is %ns
    if (level.text.length > 2 * MAX_MARKER_LENGTH) return '';
    let length = level.text.replace(/%[1-9]/g, '').length;
    const text = level.text.replace(/%([1-9])/g, (_, d: string) => {
      if (length > MAX_MARKER_LENGTH) return '';
      const l = Number(d) - 1;
      const referenced = this.level(numId, l);
      // ISO/IEC 29500-1 §17.9.4 and [MS-OI29500] §2.1.278. Legal
      // numbering changes every number in this marker to decimal,
      // except a suppressed number. Other markers keep their own format.
      const format = referenced?.format ?? 'decimal';
      const n = referenced ? formatNumber(count.current(numId, l) ?? referenced.start,
        level.legal && format !== 'none' ? 'decimal' : format) : '1';
      length += n.length;
      return n;
    });
    return length > MAX_MARKER_LENGTH ? '' : text;
  }
}

// --- Styles ---

interface Style { type: string; basedOn?: string; pPr?: XmlNode; rPr?: XmlNode; tblPr?: XmlNode; isDefault: boolean }

class Styles {
  readonly byId = new Map<string, Style>();
  readonly defaultPPr?: XmlNode;
  readonly defaultRPr?: XmlNode;
  readonly defaultParagraph?: string;
  readonly defaultTable?: string;

  constructor(root: XmlNode | undefined) {
    if (!root) return;
    const defaults = child(root, 'docDefaults');
    this.defaultPPr = child(child(defaults, 'pPrDefault'), 'pPr');
    this.defaultRPr = child(child(defaults, 'rPrDefault'), 'rPr');
    for (const s of childrenNamed(root, 'style')) {
      const id = attr(s, 'styleId') ?? '';
      const style: Style = {
        type: attr(s, 'type') ?? 'paragraph',
        basedOn: attr(child(s, 'basedOn'), 'val'),
        pPr: child(s, 'pPr'),
        rPr: child(s, 'rPr'),
        tblPr: child(s, 'tblPr'),
        isDefault: /^(1|true|on)$/.test(attr(s, 'default') ?? ''),
      };
      this.byId.set(id, style);
      if (style.isDefault && style.type === 'paragraph') (this as { defaultParagraph?: string }).defaultParagraph = id;
      if (style.isDefault && style.type === 'table') (this as { defaultTable?: string }).defaultTable = id;
    }
  }

  /** A style and those it's based on, the furthest first, at most MAX_STYLE_CHAIN */
  chain(id: string | undefined): Style[] {
    const out: Style[] = [];
    const seen = new Set<string>();
    while (id && !seen.has(id) && out.length < MAX_STYLE_CHAIN) {
      seen.add(id);
      const style = this.byId.get(id);
      if (!style) break;
      out.push(style);
      id = style.basedOn;
    }
    return out.reverse();
  }
}

// --- Reading ---

function defaultRunProps(): RunProps {
  return { font: 'Calibri', size: 10, bold: false, italic: false, underline: false, strike: false, caps: false, smallCaps: false, hidden: false };
}

function defaultParaProps(): ParaProps {
  return {
    styleId: '', before: 0, after: 0, beforeAuto: false, afterAuto: false, line: { rule: 'auto', value: 1 }, contextual: false,
    left: 0, right: 0, firstLine: 0, jc: 'left', keepNext: false, keepLines: false, pageBreakBefore: false, widowControl: true,
    borders: {}, tabs: [],
  };
}

/** A field being read: its instruction, then its result, which a page
 *  number field's (computed) replaces */
interface FieldFrame {
  phase: 'instr' | 'result' | 'computed';
  instr: string;
  outerVisible: boolean;
  /** A hidden separator leaves a page number to the first visible result run. */
  pending?: 'PAGE' | 'NUMPAGES';
}

function computedField(instruction: string): 'PAGE' | 'NUMPAGES' | undefined {
  const name = /^\s*(PAGE|NUMPAGES)\b/i.exec(instruction)?.[1].toUpperCase();
  return name === 'PAGE' || name === 'NUMPAGES' ? name : undefined;
}

type LatePictures = MdToDocxResult['latePictures'];

class Reader {
  private fields: FieldFrame[] = [];
  readonly count: WordListCounter;

  constructor(
    private styles: Styles,
    private numbering: Numbering,
    private theme: Theme,
    private media: Map<string, Uint8Array>,
    /** The relationships of the part being read: a drawing's r:embed is one of its own part's */
    private rels: Map<string, string>,
    private latePictures?: LatePictures,
    count?: WordListCounter,
  ) {
    this.count = count ?? numbering.counter();
  }

  /** A list counter of its own, as for the notes of one notes part */
  listCounter(): WordListCounter {
    return this.numbering.counter();
  }

  /** Fields belong to the story that contains them, and list counters
   *  too, but where `count` is shared, as Word counts a list's items
   *  across all the notes of a part */
  partBlocks(part: Part, node: XmlNode = part.node, count?: WordListCounter): Block[] {
    return new Reader(this.styles, this.numbering, this.theme, this.media, part.rels, this.latePictures, count).blocks(node);
  }

  baseRun(): RunProps {
    const props = defaultRunProps();
    props.font = this.theme.minor;
    applyRPr(props, this.styles.defaultRPr, this.theme);
    return props;
  }

  private paragraphStyle(pPr: XmlNode | undefined): string | undefined {
    return attr(child(pPr, 'pStyle'), 'val') ?? this.styles.defaultParagraph;
  }

  blocks(container: XmlNode | undefined): Block[] {
    const out: Block[] = [];
    if (!container) return out;
    for (const el of elements(container)) this.block(el, out);
    return out;
  }

  block(el: XmlNode, out: Block[]): void {
    switch (local(nameOf(el))) {
      case 'p': out.push(this.paragraph(el)); break;
      case 'tbl': out.push(this.table(el)); break;
      case 'sdt': for (const c of elements(child(el, 'sdtContent') ?? el)) this.block(c, out); break;
      case 'customXml': case 'sdtContent': for (const c of elements(el)) this.block(c, out); break;
      case 'AlternateContent': {
        const branch = child(el, 'Fallback') ?? child(el, 'Choice');
        if (branch) for (const c of elements(branch)) this.block(c, out);
        break;
      }
    }
  }

  paragraph(p: XmlNode): Paragraph {
    const pPr = child(p, 'pPr');
    const styleId = this.paragraphStyle(pPr);
    const chain = this.styles.chain(styleId);
    const props = defaultParaProps();
    props.styleId = styleId ?? '';
    applyPPr(props, this.styles.defaultPPr);
    const run = this.baseRun();
    for (const s of chain) { applyPPr(props, s.pPr); applyRPr(run, s.rPr, this.theme); }

    // Numbering: the style's or the paragraph's own
    let numPr = child(pPr, 'numPr');
    if (!numPr) for (const s of chain) numPr = child(s.pPr, 'numPr') ?? numPr;
    const numId = xmlNumberId(attr(child(numPr, 'numId'), 'val') ?? '');
    const ilvl = num(attr(child(numPr, 'ilvl'), 'val')) ?? 0;
    const level = numId && numId !== '0' ? this.numbering.level(numId, ilvl) : undefined;
    if (level) applyPPr(props, level.pPr);
    applyPPr(props, pPr);

    const markProps = { ...run };
    applyRPr(markProps, child(pPr, 'rPr'), this.theme);

    if (level && numId) {
      const text = this.numbering.next(numId, ilvl, this.count);
      if (text !== undefined) {
        const numProps = { ...run };
        applyRPr(numProps, level.rPr, this.theme);
        if (/^(symbol|wingdings)/i.test(numProps.font)) numProps.font = run.font;
        props.numbering = { text, props: numProps, suffix: level.suffix };
      }
    }

    const paragraph: Paragraph = { kind: 'p', props, markProps, inlines: [] };
    this.inlines(p, run, paragraph, undefined);
    return paragraph;
  }

  private visible(): boolean {
    // The enclosing fields cannot change while this one is open.
    const frame = this.fields.at(-1);
    return !frame || frame.outerVisible && frame.phase === 'result';
  }

  private inlines(container: XmlNode, paraRun: RunProps, paragraph: Paragraph, change: 'ins' | 'del' | undefined): void {
    for (const el of elements(container)) {
      switch (local(nameOf(el))) {
        case 'r': this.run(el, paraRun, paragraph, change); break;
        case 'fldSimple': {
          // A page number field is computed; any other shows its result
          const field = computedField(attr(el, 'instr') ?? '');
          if (field) {
            // Shown as its result run is formatted
            const result = childrenNamed(el, 'r')[0];
            const props = this.runProps(result, paraRun);
            if (this.visible() && !props.hidden) paragraph.inlines.push({ kind: 'field', field, props });
          } else {
            this.inlines(el, paraRun, paragraph, change);
          }
          break;
        }
        case 'hyperlink': case 'smartTag': case 'customXml': case 'bdo': case 'dir':
          this.inlines(el, paraRun, paragraph, change); break;
        case 'sdt': this.inlines(child(el, 'sdtContent') ?? el, paraRun, paragraph, change); break;
        case 'ins': case 'moveTo': this.inlines(el, paraRun, paragraph, 'ins'); break;
        case 'del': case 'moveFrom': this.inlines(el, paraRun, paragraph, 'del'); break;
        case 'oMath':
          if (this.visible()) paragraph.inlines.push({ kind: 'math', node: el, props: { ...paraRun } });
          break;
        case 'oMathPara': {
          if (!this.visible()) break;
          const jc = attr(child(child(el, 'oMathParaPr'), 'jc'), 'val');
          paragraph.displayMath = { jc: jc === 'left' ? 'left' : jc === 'right' ? 'right' : 'center' };
          for (const math of childrenNamed(el, 'oMath')) {
            if (paragraph.inlines.length) paragraph.inlines.push({ kind: 'break', type: 'line', props: { ...paraRun } });
            paragraph.inlines.push({ kind: 'math', node: math, props: { ...paraRun } });
          }
          break;
        }
        case 'AlternateContent': {
          const branch = child(el, 'Fallback') ?? child(el, 'Choice');
          if (branch) this.inlines(branch, paraRun, paragraph, change);
          break;
        }
      }
    }
  }

  /** A run's properties: the paragraph's, its character style's, its own */
  private runProps(r: XmlNode | undefined, paraRun: RunProps): RunProps {
    const rPr = child(r, 'rPr');
    const props = { ...paraRun };
    const rStyle = attr(child(rPr, 'rStyle'), 'val');
    for (const s of this.styles.chain(rStyle)) applyRPr(props, s.rPr, this.theme);
    applyRPr(props, rPr, this.theme);
    return props;
  }

  private run(r: XmlNode, paraRun: RunProps, paragraph: Paragraph, change: 'ins' | 'del' | undefined): void {
    const props = this.runProps(r, paraRun);
    const push = (inline: Inline) => { if (this.visible()) paragraph.inlines.push(inline); };
    for (const el of elements(r)) {
      const tag = local(nameOf(el));
      // Hidden runs can still open or close a field. Skipping an end
      // would hide everything after a computed field in the same story.
      // So can a run's alternate content, read with the run's properties
      if (props.hidden && tag !== 'fldChar' && tag !== 'instrText' && tag !== 'AlternateContent') continue;
      switch (tag) {
        case 't': case 'delText': {
          const text = textOf(el);
          const frame = this.fields.at(-1);
          if (text && frame?.pending) {
            paragraph.inlines.push({ kind: 'field', field: frame.pending, props });
            frame.pending = undefined;
          } else if (text) push({ kind: 'text', text, props, change });
          break;
        }
        case 'pgNum': {
          // A page number a hidden separator left to its result, where
          // this is that result, as for a result's text
          const frame = this.fields.at(-1);
          if (frame?.pending) {
            paragraph.inlines.push({ kind: 'field', field: frame.pending, props });
            frame.pending = undefined;
          } else push({ kind: 'field', field: 'PAGE', props, decimal: true });
          break;
        }
        case 'tab': case 'ptab': push({ kind: 'tab', props }); break;
        case 'br': case 'cr': {
          const type = attr(el, 'type');
          push({ kind: 'break', type: type === 'page' ? 'page' : type === 'column' ? 'column' : 'line', props });
          break;
        }
        case 'noBreakHyphen': push({ kind: 'text', text: '‑', props, change }); break;
        case 'sym': {
          const char = attr(el, 'char') ?? '';
          const code = parseInt(char, 16);
          if (isFinite(code)) {
            const text = symbolFontCharacter(attr(el, 'font') ?? '', char)
              ?? SYMBOL_BULLETS[String.fromCharCode(code)] ?? String.fromCharCode(code >= 0xF000 ? code - 0xF000 : code);
            push({ kind: 'text', text, props, change });
          }
          break;
        }
        case 'footnoteReference': case 'endnoteReference': {
          // Both ends use ST_DecimalNumber (ISO/IEC 29500-1 §§17.11.2,
          // 17.11.7, 17.11.10, 17.11.14 and 17.18.10). Match by value.
          const id = xmlNumberId(attr(el, 'id') ?? '');
          if (id) push({ kind: 'noteRef', id, note: local(nameOf(el)) === 'footnoteReference' ? 'footnote' : 'endnote', props });
          break;
        }
        case 'footnoteRef': case 'endnoteRef':
          push({ kind: 'noteRef', id: '', note: local(nameOf(el)) === 'footnoteRef' ? 'footnote' : 'endnote', props, mark: true });
          break;
        case 'drawing': {
          const image = this.drawing(el);
          if (image) push(image);
          break;
        }
        case 'pict': case 'object': {
          // VML: its size from the shape's style, as an empty box
          const shape = elements(el).find(n => /^(shape|rect)$/.test(local(nameOf(n))));
          const style = attr(shape, 'style') ?? '';
          const w = /width:([\d.]+)pt/.exec(style), h = /height:([\d.]+)pt/.exec(style);
          if (w && h) push({ kind: 'image', width: Number(w[1]), height: Number(h[1]) });
          break;
        }
        case 'fldChar': {
          const type = attr(el, 'fldCharType');
          if (type === 'begin') {
            this.fields.push({ phase: 'instr', instr: '', outerVisible: this.visible() });
          } else if (type === 'separate' || type === 'end') {
            const frame = type === 'end' ? this.fields.pop() : this.fields[this.fields.length - 1];
            // A page number a hidden separator left to a result with no
            // text, at the field's end where that shows, as a field all
            // hidden shows nothing
            if (type === 'end' && frame?.pending && !props.hidden) paragraph.inlines.push({ kind: 'field', field: frame.pending, props });
            if (!frame || frame.phase !== 'instr') break;
            const field = computedField(frame.instr);
            frame.phase = field ? 'computed' : 'result';
            if (field && frame.outerVisible) {
              if (props.hidden) frame.pending = field;
              else paragraph.inlines.push({ kind: 'field', field, props });
            }
          }
          break;
        }
        case 'instrText': {
          const frame = this.fields[this.fields.length - 1];
          if (frame && frame.phase === 'instr') frame.instr += textOf(el);
          break;
        }
        case 'AlternateContent': {
          const branch = child(el, 'Fallback') ?? child(el, 'Choice');
          // With this run's properties, so a hidden run's content stays
          // hidden, and its field characters still open and close fields
          if (branch) this.run({ r: elements(branch) } as unknown as XmlNode, props, paragraph, change);
          break;
        }
      }
    }
  }

  private drawing(el: XmlNode): Inline | undefined {
    const frame = child(el, 'inline') ?? child(el, 'anchor');
    const extent = child(frame, 'extent');
    const cx = num(attr(extent, 'cx')), cy = num(attr(extent, 'cy'));
    if (!cx || !cy) return undefined;
    const find = (node: XmlNode, name: string): XmlNode | undefined => {
      if (local(nameOf(node)) === name) return node;
      for (const c of elements(node)) { const f = find(c, name); if (f) return f; }
      return undefined;
    };
    const blip = frame ? find(frame, 'blip') : undefined;
    // Word keeps an SVG in the blip's asvg:svgBlip, and a PNG of it in the blip
    const svgBlip = blip ? find(blip, 'svgBlip') : undefined;
    const read = (el: XmlNode | undefined) => {
      const target = this.rels.get(attr(el, 'embed') ?? '');
      const data = target ? this.media.get(target) : undefined;
      const detected = data ? imageFormat(data, target?.split('.').pop()) : undefined;
      // No SVG, read as text, in a part a template's budget counted as
      // binary (see readsAsText)
      const format = detected === 'svg' && target !== undefined && !readsAsText(target) ? undefined : detected;
      return { target, data: format ? data : undefined, format };
    };
    const main = read(blip);
    const svg = svgBlip ? read(svgBlip) : undefined;
    const shown = svg?.format === 'svg' ? svg : main;
    const { data, format } = main;
    const fallback = shown !== main && data && format ? { data: this.latePictures?.get(main.target!) ?? (() => data), format } : undefined;
    return { kind: 'image', width: cx / 12700, height: cy / 12700, data: shown.data, format: shown.format, name: shown.target?.slice(shown.target.lastIndexOf('/') + 1), fallback };
  }

  table(tbl: XmlNode): Table {
    const tblPr = child(tbl, 'tblPr');
    const styleId = attr(child(tblPr, 'tblStyle'), 'val');
    const prs = [...this.styles.chain(this.styles.defaultTable), ...this.styles.chain(styleId)].map(s => s.tblPr).filter(Boolean) as XmlNode[];
    if (tblPr) prs.push(tblPr);
    const margins = { top: 0, left: 5.4, bottom: 0, right: 5.4 };
    const borders: Table['borders'] = {};
    let indent = 0;
    let jc: Table['jc'] = 'left';
    for (const pr of prs) {
      const mar = child(pr, 'tblCellMar');
      for (const side of ['top', 'left', 'bottom', 'right'] as const) {
        const m = child(mar, side) ?? child(mar, side === 'left' ? 'start' : side === 'right' ? 'end' : side);
        const w = num(attr(m, 'w'));
        if (w !== undefined) margins[side] = w / 20;
      }
      const b = child(pr, 'tblBorders');
      for (const side of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'] as const) {
        const border = readBorder(child(b, side) ?? (side === 'left' ? child(b, 'start') : side === 'right' ? child(b, 'end') : undefined));
        if (border !== undefined) borders[side] = border;
      }
      const ind = num(attr(child(pr, 'tblInd'), 'w'));
      if (ind !== undefined) indent = ind / 20;
      const j = attr(child(pr, 'jc'), 'val');
      if (j) jc = j === 'center' ? 'center' : j === 'right' || j === 'end' ? 'right' : 'left';
    }
    const grid = childrenNamed(child(tbl, 'tblGrid'), 'gridCol').map(g => (num(attr(g, 'w')) ?? 0) / 20);
    const rows: Row[] = [];
    for (const tr of tableChildren(tbl, 'tr')) {
      const trPr = child(tr, 'trPr');
      const heightEl = child(trPr, 'trHeight');
      const hv = num(attr(heightEl, 'val'));
      const row: Row = {
        cells: [],
        gridBefore: Math.max(0, Math.trunc(num(attr(child(trPr, 'gridBefore'), 'val')) ?? 0)),
        gridAfter: Math.max(0, Math.trunc(num(attr(child(trPr, 'gridAfter'), 'val')) ?? 0)),
        header: on(child(trPr, 'tblHeader')),
        cantSplit: on(child(trPr, 'cantSplit')),
        height: hv ? { value: hv / 20, rule: attr(heightEl, 'hRule') === 'exact' ? 'exact' : 'atLeast' } : undefined,
      };
      for (const tc of tableChildren(tr, 'tc')) {
        const tcPr = child(tc, 'tcPr');
        const vMerge = child(tcPr, 'vMerge');
        const tcBorders = child(tcPr, 'tcBorders');
        const cellBorders: Cell['borders'] = {};
        for (const side of ['top', 'left', 'bottom', 'right'] as const) {
          const border = readBorder(child(tcBorders, side) ?? (side === 'left' ? child(tcBorders, 'start') : side === 'right' ? child(tcBorders, 'end') : undefined));
          if (border !== undefined) cellBorders[side] = border;
        }
        const cellMar = { ...margins };
        const tcMar = child(tcPr, 'tcMar');
        for (const side of ['top', 'left', 'bottom', 'right'] as const) {
          const w = num(attr(child(tcMar, side), 'w'));
          if (w !== undefined) cellMar[side] = w / 20;
        }
        const fill = attr(child(tcPr, 'shd'), 'fill');
        const va = attr(child(tcPr, 'vAlign'), 'val');
        row.cells.push({
          // (a whole number of grid columns, not below 0, as layout indexes the grid with it)
          span: Math.max(0, Math.trunc(num(attr(child(tcPr, 'gridSpan'), 'val')) ?? 1)),
          vMerge: vMerge ? (attr(vMerge, 'val') === 'restart' ? 'restart' : 'continue') : undefined,
          blocks: this.blocks(tc),
          borders: cellBorders,
          shading: fill && fill !== 'auto' ? hexColor(fill) : undefined,
          vAlign: va === 'center' ? 'center' : va === 'bottom' ? 'bottom' : 'top',
          margins: cellMar,
        });
      }
      rows.push(row);
    }
    return { kind: 'table', grid, rows, indent, jc, borders };
  }
}

interface Part { node: XmlNode; rels: Map<string, string>; blocks?: Block[] }

/** How a section numbers its notes, `name` footnotePr or endnotePr
 *  (ECMA-376 Part 1 §17.11.11, §17.11.17 to §17.11.20): each property its
 *  section's, else the document's, in settings.xml, else Word's default.
 *  Word numbers footnotes in decimal and endnotes in lowercase roman
 *  numerals where nothing says how, and notes in a bullet format in
 *  decimal ([MS-OI29500] Part 1 Section 17.11.17), as export's own
 *  numbers, in cross-references, do (noteNumberingOf in md-to-docx.ts).
 *  Endnotes don't restart on each page: Word offers it only for footnotes */
function noteNumbering(sectPr: XmlNode | undefined, settings: XmlNode | undefined, name: 'footnotePr' | 'endnotePr'): NoteNumbering {
  const value = (prop: string) => attr(child(child(sectPr, name), prop), 'val') ?? attr(child(child(settings, name), prop), 'val');
  const format = value('numFmt') ?? (name === 'endnotePr' ? 'lowerRoman' : 'decimal');
  const restart = value('numRestart');
  return {
    format: format === 'bullet' ? 'decimal' : format,
    // An integer, as the schema says; anything else as if unset
    start: Number.isInteger(num(value('numStart'))) ? num(value('numStart'))! : 1,
    restart: restart === 'eachSect' || (restart === 'eachPage' && name === 'footnotePr') ? restart : 'continuous',
  };
}

function readSection(sectPr: XmlNode | undefined, reader: Reader, parts: (rId: string) => Part | undefined, settings?: XmlNode): Omit<Section, 'blocks'> {
  const pgSz = child(sectPr, 'pgSz');
  const pgMar = child(sectPr, 'pgMar');
  const m = (name: string, fallback: number) => (num(attr(pgMar, name)) ?? fallback) / 20;
  let width = (num(attr(pgSz, 'w')) ?? 12240) / 20;
  let height = (num(attr(pgSz, 'h')) ?? 15840) / 20;
  if (attr(pgSz, 'orient') === 'landscape' && width < height) [width, height] = [height, width];
  const typeVal = attr(child(sectPr, 'type'), 'val');
  const headers: Section['headers'] = {};
  const footers: Section['footers'] = {};
  for (const [name, target] of [['headerReference', headers], ['footerReference', footers]] as const) {
    for (const ref of childrenNamed(sectPr, name)) {
      const type = attr(ref, 'type') ?? 'default';
      const part = parts(attr(ref, 'id') ?? '');
      if (part && (type === 'default' || type === 'first' || type === 'even')) {
        part.blocks ??= reader.partBlocks(part);
        target[type] = part.blocks;
      }
    }
  }
  const pgNumType = child(sectPr, 'pgNumType');
  return {
    pageNumberStart: num(attr(pgNumType, 'start')),
    pageNumberFormat: attr(pgNumType, 'fmt') ?? 'decimal',
    footnoteNumbering: noteNumbering(sectPr, settings, 'footnotePr'),
    endnoteNumbering: noteNumbering(sectPr, settings, 'endnotePr'),
    columns: readColumns(child(sectPr, 'cols'), width - m('left', 1440) - m('right', 1440)),
    footnoteColumns: readFootnoteColumns(child(sectPr, 'footnoteColumns'), child(sectPr, 'cols'), width - m('left', 1440) - m('right', 1440)),
    width, height,
    margins: { top: m('top', 1440), right: m('right', 1440), bottom: m('bottom', 1440), left: m('left', 1440), header: m('header', 720), footer: m('footer', 720) },
    type: typeVal === 'continuous' || typeVal === 'evenPage' || typeVal === 'oddPage' ? typeVal : 'nextPage',
    titlePage: on(child(sectPr, 'titlePg')),
    headers, footers,
  };
}

/** The most columns a section has: Word's widest page, 22 inches, holds 44
 *  half an inch wide, and a template's page width is its own to say, so a
 *  huge w:num on a huge page would be as many columns to lay out */
const MAX_COLUMNS = 44;

/**
 * A section's columns in a text `width`, as Word reads w:cols (see
 * fitColumns in md-to-docx-sections.ts): each w:col's width and the space
 * after it where w:equalWidth is off and there are any, and else w:num
 * columns of equal width w:space apart, one and 720 twips if not given.
 * Columns narrower than Word's narrowest, half an inch, are one column.
 */
export function readColumns(cols: XmlNode | undefined, width: number): Column[] {
  const one = [{ x: 0, width }];
  const own = childrenNamed(cols, 'col');
  const out: Column[] = [];
  if (own.length && /^(0|false|off)$/i.test(attr(cols, 'equalWidth') ?? '')) {
    // Each declared column checked for its width, though only the first
    // MAX_COLUMNS are laid out, so one past them narrower than half an inch
    // still makes the section one column
    let x = 0;
    for (const col of own) {
      const w = Math.max(0, xmlTwips(attr(col, 'w')) ?? 0) / 20;
      if (w < 36) return one;
      if (out.length < MAX_COLUMNS) out.push({ x, width: w });
      x += w + Math.max(0, xmlTwips(attr(col, 'space')) ?? 0) / 20;
    }
  } else {
    // As many as declared for the width, then no more than MAX_COLUMNS
    const declared = Math.max(1, Math.floor(num(attr(cols, 'num')) ?? 1));
    const space = Math.max(0, xmlTwips(attr(cols, 'space')) ?? 720) / 20;
    const w = (width - (declared - 1) * space) / declared;
    if (declared === 1 || w < 36) return one;
    const n = Math.min(MAX_COLUMNS, declared);
    for (let i = 0; i < n; i++) out.push({ x: i * (w + space), width: w });
  }
  return out.length > 1 && out.every(c => c.width >= 36) ? out : one;
}

/** A section's footnote columns (w15:footnoteColumns) in a text `width`:
 *  none where it has none, or 0, which is as many as the section's own;
 *  else that many, equal, as far apart as the section's columns (w:space,
 *  half an inch by default), or one, the text's width, where they'd be
 *  narrower than Word's narrowest, half an inch */
function readFootnoteColumns(footnoteColumns: XmlNode | undefined, cols: XmlNode | undefined, width: number): Column[] | undefined {
  // The width as many as declared would have, then no more than MAX_COLUMNS
  const declared = Math.floor(num(attr(footnoteColumns, 'val')) ?? 0);
  if (!(declared >= 1)) return undefined;
  const space = Math.max(0, xmlTwips(attr(cols, 'space')) ?? 720) / 20;
  const w = (width - (declared - 1) * space) / declared;
  if (declared === 1 || w < 36) return [{ x: 0, width }];
  const n = Math.min(MAX_COLUMNS, declared);
  return Array.from({ length: n }, (_, i) => ({ x: i * (w + space), width: w }));
}

/** The document `docx` holds, read for layout, and with `accepted`, as it reads
 *  with its tracked changes accepted. `latePictures`: the pictures it
 *  holds empty, which export left for layout to ask for (see MdToDocxResult) */
export async function readDocx(docx: Uint8Array, latePictures?: LatePictures, accepted = false): Promise<DocModel> {
  const zip = await JSZip.loadAsync(docx);
  // A part in the encoding it declares: a template's part may be UTF-16
  const text = async (name: string) => {
    const file = zip.file(name);
    return file ? decodeXml(await file.async('uint8array')) : undefined;
  };
  // A part with text in it
  const story = async (name: string) => {
    const root = parse(await text(name));
    if (root && accepted) acceptChanges(root);
    return root;
  };
  const document = await story('word/document.xml');
  if (!document) throw new Error('The .docx has no readable word/document.xml');

  // A part's relationships: word/header1.xml's are in word/_rels/header1.xml.rels,
  // each target relative to the part's folder, or to the package's root
  const relTypes = new Map<string, string>();
  const readRels = async (part: string) => {
    const map = new Map<string, string>();
    const dir = posix.dirname(part);
    const root = parse(await text(dir + '/_rels/' + posix.basename(part) + '.rels'));
    for (const rel of childrenNamed(root, 'Relationship')) {
      if (attr(rel, 'TargetMode') === 'External') continue;
      const target = attr(rel, 'Target') ?? '';
      const resolved = target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(dir, target));
      map.set(attr(rel, 'Id') ?? '', resolved);
      if (part === 'word/document.xml') relTypes.set(attr(rel, 'Id') ?? '', attr(rel, 'Type') ?? '');
    }
    return map;
  };
  const rels = await readRels('word/document.xml');
  const media = new Map<string, Uint8Array>();
  for (const name of Object.keys(zip.files)) {
    if (/^word\/media\//.test(name) && !zip.files[name].dir) media.set(name, await zip.files[name].async('uint8array'));
  }

  const themeRoot = parse(await text('word/theme/theme1.xml'));
  const findTheme = (node: XmlNode | undefined, which: string): string | undefined => {
    if (!node) return undefined;
    if (local(nameOf(node)) === which) return attr(child(node, 'latin'), 'typeface');
    for (const c of elements(node)) { const f = findTheme(c, which); if (f) return f; }
    return undefined;
  };
  const theme: Theme = { minor: findTheme(themeRoot, 'minorFont') || 'Calibri', major: findTheme(themeRoot, 'majorFont') || 'Calibri Light' };

  const styles = new Styles(parse(await text('word/styles.xml')));
  const numbering = new Numbering(parse(await text('word/numbering.xml')), styles);
  const settings = parse(await text('word/settings.xml'));
  const defaultTab = (num(attr(child(settings, 'defaultTabStop'), 'val')) ?? 720) / 20;

  const reader = new Reader(styles, numbering, theme, media, rels, latePictures);
  // One story per part, even when several relationships or sections
  // name it. Page numbers are filled in later, when the page is drawn.
  const partXml = new Map<string, Part>();
  const byPath = new Map<string, Part | undefined>();
  for (const [id, target] of rels) {
    // Not a part a template copied that its budget counted as binary (see
    // readsAsText), which XML reads whatever bytes come first
    if (!/\/relationships\/(header|footer)$/.test(relTypes.get(id) ?? '') || !readsAsText(target)) continue;
    if (!byPath.has(target)) {
      const node = await story(target);
      byPath.set(target, node ? { node, rels: await readRels(target) } : undefined);
    }
    const part = byPath.get(target);
    if (part) partXml.set(id, part);
  }

  const body = child(document, 'body');
  const sections: Section[] = [];
  let blocks: Block[] = [];
  for (const el of elements(body ?? document)) {
    if (local(nameOf(el)) === 'sectPr') continue;
    const before = blocks.length;
    const out: Block[] = [];
    // Read through the reader's own block dispatch
    reader.block(el, out);
    pushAll(blocks, out);
    if (local(nameOf(el)) === 'p') {
      const sectPr = child(child(el, 'pPr'), 'sectPr');
      if (sectPr && blocks.length > before) {
        sections.push({ ...readSection(sectPr, reader, id => partXml.get(id), settings), blocks });
        reader.count.sectionBreak();
        blocks = [];
      }
    }
  }
  const finalSect = readSection(child(body, 'sectPr'), reader, id => partXml.get(id), settings);
  sections.push({ ...finalSect, blocks });
  // A section without its own header or footer of a type continues the previous one's
  for (let i = 1; i < sections.length; i++) {
    for (const kind of ['headers', 'footers'] as const) {
      sections[i][kind] = { ...sections[i - 1][kind], ...sections[i][kind] };
    }
  }

  const notes = async (part: string, name: string) => {
    const map = new Map<string, Block[]>();
    const root = await story(part);
    if (!root) return map;
    const own: Part = { node: root, rels: await readRels(part) };
    const count = reader.listCounter();
    for (const note of childrenNamed(root, name)) {
      const type = attr(note, 'type');
      if (type === 'separator' || type === 'continuationSeparator' || type === 'continuationNotice') continue;
      map.set(xmlNumberId(attr(note, 'id') ?? ''), reader.partBlocks(own, note, count));
    }
    return map;
  };

  return {
    sections,
    footnotes: await notes('word/footnotes.xml', 'footnote'),
    endnotes: await notes('word/endnotes.xml', 'endnote'),
    defaultTab,
    evenAndOddHeaders: on(child(settings, 'evenAndOddHeaders')),
    defaultRun: reader.baseRun(),
  };
}
