// Mermaid packet diagram source (`packet`, `packet-beta`) read into its
// fields and rows, as Mermaid 12's packet grammar and parser read it.
// A field is `start-end: "label"`, `bit: "label"` or `+count: "label"`
// (count bits from the end of the field before), one to a line, blanks
// allowed between its parts, the label in double or single quotes with
// backslash escapes. Fields run on from bit 0 with no gap or overlap;
// a gap, an overlap, a range that ends before it starts and `+0` are
// errors, each with its line. A title (the last one written, else the
// front matter's) and accessibility lines (accTitle, accDescr, which may
// run over lines in braces) may come anywhere, the header line too, and
// %% comments and %%{…}%% directives are dropped. Rows are bitsPerRow
// bits each; a field that crosses a row's end is split there, a part on
// each row, as Mermaid splits it. Config under `config:` → `packet:` in
// the front matter that changes what is drawn (bitsPerRow, bitWidth,
// rowHeight, showBits, bitOrder, paddingX, paddingY) is read; a value out
// of range keeps the default. Anything else is an error, with its line.

import { yamlScalar } from '../frontmatter';
import { decodeLabel, MermaidError } from './common';

export interface PacketField {
  start: number;
  end: number;
  label: string;
  /** The line it's written on */
  line: number;
}

export interface PacketSettings {
  bitsPerRow: number;
  bitWidth: number;
  rowHeight: number;
  showBits: boolean;
  /** descending mirrors each row, its highest bit at the left */
  bitOrder: 'ascending' | 'descending';
  /** Taken off each box's width, the room between boxes */
  paddingX: number;
  /** Between rows, besides the band for bit numbers */
  paddingY: number;
}

export interface PacketChart {
  title?: string;
  settings: PacketSettings;
  /** As written, each from the bit after the one before */
  fields: PacketField[];
  /** Each row's parts of fields, left to right in bit order */
  rows: PacketField[][];
}

/** The most rows, and boxes in all, a packet diagram may have */
export const MAX_ROWS = 500;
export const MAX_BLOCKS = 2000;

const DEFAULTS: PacketSettings = { bitsPerRow: 32, bitWidth: 32, rowHeight: 32, showBits: true, bitOrder: 'ascending', paddingX: 5, paddingY: 5 };

/** The settings under config: packet: in a front matter's YAML, block
 *  style only, each that's in range */
function frontMatterSettings(yaml: string | undefined): { title?: string; settings: PacketSettings } {
  const raw = new Map<string, string>();
  let title: string | undefined;
  const stack: Array<{ indent: number; key: string }> = [];
  for (const line of (yaml ?? '').split('\n')) {
    const m = /^(\s*)([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?\s*$/.exec(line);
    if (!m) continue;
    const indent = m[1].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const path = stack.map(s => s.key).join('.');
    const value = yamlScalar(m[3] ?? '') ?? '';
    if (path === '' && m[2] === 'title' && value) title = value;
    else if (path === 'config.packet') raw.set(m[2], value);
    stack.push({ indent, key: m[2] });
  }
  const settings = { ...DEFAULTS };
  const number = (key: string, ok: (n: number) => boolean) => {
    const v = raw.get(key);
    const n = v === undefined || v === '' ? NaN : Number(v);
    return Number.isFinite(n) && ok(n) ? n : undefined;
  };
  settings.bitsPerRow = number('bitsPerRow', n => Number.isInteger(n) && n >= 1 && n <= 256) ?? DEFAULTS.bitsPerRow;
  settings.bitWidth = number('bitWidth', n => n >= 4 && n <= 200) ?? DEFAULTS.bitWidth;
  settings.rowHeight = number('rowHeight', n => n >= 8 && n <= 200) ?? DEFAULTS.rowHeight;
  settings.paddingX = number('paddingX', n => n >= 0 && n < settings.bitWidth) ?? DEFAULTS.paddingX;
  // Bits no wider than Mermaid's paddingX, which would leave a bit's box
  // no width, keep the default width
  if (settings.paddingX >= settings.bitWidth) settings.bitWidth = DEFAULTS.bitWidth;
  settings.paddingY = number('paddingY', n => n >= 0 && n <= 100) ?? DEFAULTS.paddingY;
  const showBits = raw.get('showBits');
  if (showBits === 'true' || showBits === 'false') settings.showBits = showBits === 'true';
  const bitOrder = raw.get('bitOrder');
  if (bitOrder === 'ascending' || bitOrder === 'descending') settings.bitOrder = bitOrder;
  return { title, settings };
}

// What Mermaid's grammar reads where a statement starts, each from where
// it's tried (sticky)
const TITLE = /title(?:[\t ][^\n]*?(?=%%)|[\t ][^\n]*|(?=%%|\n|$))/y;
const ACC_TITLE = /accTitle[\t ]*:(?:[^\n]*?(?=%%)|[^\n]*)/y;
const ACC_DESCR = /accDescr(?:[\t ]*:(?:[^\n]*?(?=%%)|[^\n]*)|\s*\{[^}]*\})/y;
// A label may run over lines, as Mermaid's may
const STRING = /"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/y;
const INT = /(?:0|[1-9][0-9]*)(?![0-9.])/y;
// Mermaid drops directives before its lexer sees the text, with this
// pattern (its directiveRegex), the line break after one staying; a line
// break inside one is kept as BREAK, which is read as a blank but
// counted, so later lines keep their numbers
const DIRECTIVE = /%{2}\{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!\}%{2}).|\r?\n)*))?\s*(?:\}%{2})?/gi;
const BREAK = '\uE000';
// Blanks and a comment to its line's end
const HIDDEN = /(?:[\t \uE000]+|%%[^\n]*)+/y;
const HEADER = /packet(?:-beta)?(?=%%|\s|$)/y;

const ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '0': '\0' };

/** A quoted label as drawn: its quotes dropped, its escapes and entity
 *  codes read, <br> and a line break in it a line break */
function label(quoted: string): string {
  return decodeLabel(quoted.slice(1, -1).split(BREAK).join('').replace(/\\([\s\S])/g, (_, c: string) => ESCAPES[c] ?? c));
}

/** The packet diagram `source` holds, its header on line `firstLine`,
 *  with the front matter's YAML `frontMatter` */
export function parsePacket(source: string, firstLine = 1, frontMatter?: string): PacketChart {
  const src = source.replace(/\r\n?/g, '\n').replace(DIRECTIVE, d => d.replace(/[^\n]/g, '').split('\n').join(BREAK));
  const fm = frontMatterSettings(frontMatter);
  const { bitsPerRow } = fm.settings;
  const chart: PacketChart = { settings: fm.settings, fields: [], rows: [] };
  let title: string | undefined;
  let pos = 0, line = firstLine, blocks = 0;

  /** What `re` reads at the cursor, which moves past it */
  const take = (re: RegExp): string | undefined => {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) return undefined;
    for (let i = pos; i < re.lastIndex; i++) if (src[i] === '\n' || src[i] === BREAK) line++;
    pos = re.lastIndex;
    return m[0];
  };
  const unexpected = (): never => {
    const end = src.indexOf('\n', pos);
    throw new MermaidError('Unexpected "' + src.slice(pos, end < 0 ? undefined : end).split(BREAK).join('').trim() + '"', line);
  };
  // A statement's end: its line's, or the source's
  const endOfLine = () => {
    take(HIDDEN);
    if (pos < src.length && src[pos] !== '\n') unexpected();
  };

  /** A field from the cursor, at a digit or a + */
  const field = () => {
    const from = pos, at = line;
    const sofar = () => src.slice(from, pos).trim();
    const int = (what: string) => {
      take(HIDDEN);
      const n = take(INT);
      if (n === undefined) throw new MermaidError('Expected ' + what + ' after "' + sofar() + '"', at);
      return Number(n);
    };
    const next = chart.fields.length ? chart.fields[chart.fields.length - 1].end + 1 : 0;
    let start: number, end: number;
    if (take(/\+/y) !== undefined) {
      const bits = int('a number of bits');
      if (bits === 0) throw new MermaidError('+0 is a field of no bits', at);
      start = next;
      end = start + bits - 1;
    } else {
      start = Number(take(INT));
      take(HIDDEN);
      end = take(/-/y) === undefined ? start : int('a bit');
    }
    take(HIDDEN);
    if (take(/:/y) === undefined) throw new MermaidError('Expected a colon and a label after "' + sofar() + '"', at);
    take(HIDDEN);
    const quoted = take(STRING);
    if (quoted === undefined) throw new MermaidError('Expected a label in quotes after "' + sofar() + '"', at);
    const what = start === end ? 'Bit ' + start : 'Bits ' + start + '-' + end;
    const plural = start !== end;
    if (end < start) throw new MermaidError(what + ' end before they start', at);
    if (start > next) {
      throw new MermaidError(what + (plural ? ' leave' : ' leaves') + ' a gap ' + (next === 0 ? 'before ' + (plural ? 'them' : 'it') + ': the first field starts at bit 0' : 'after bit ' + (next - 1) + ': the next field starts at bit ' + next), at);
    }
    if (start < next) {
      throw new MermaidError(what + (plural ? ' overlap' : ' overlaps') + ' the field before, which ends at bit ' + (next - 1) + ': the next field starts at bit ' + next, at);
    }
    if (!(Math.floor(end / bitsPerRow) < MAX_ROWS)) throw new MermaidError('Too many rows to draw (at most ' + MAX_ROWS + ')', at);
    const f: PacketField = { start, end, label: label(quoted!), line: at };
    chart.fields.push(f);
    // Its parts, a row's end apart
    for (let s = start; s <= end;) {
      const row = Math.floor(s / bitsPerRow);
      const e = Math.min(end, (row + 1) * bitsPerRow - 1);
      if (++blocks > MAX_BLOCKS) throw new MermaidError('Too many fields to draw (at most ' + MAX_BLOCKS + ')', at);
      while (chart.rows.length <= row) chart.rows.push([]);
      chart.rows[row].push({ ...f, start: s, end: e });
      s = e + 1;
    }
  };

  take(/\s*/y);
  take(HIDDEN);
  if (take(HEADER) === undefined) unexpected();
  for (;;) {
    take(HIDDEN);
    if (pos >= src.length) break;
    if (src[pos] === '\n') { take(/\n/y); continue; }
    let m: string | undefined;
    if ((m = take(TITLE)) !== undefined) {
      // The last is the one; a bare title sets none, as in Mermaid
      title = decodeLabel(m.slice(5).split(BREAK).join('').trim().replace(/[\t ]{2,}/g, ' ')).replace(/\s*\n\s*/g, ' ');
    } else if (take(ACC_TITLE) === undefined && take(ACC_DESCR) === undefined) {
      if (src[pos] === '+' || /[0-9]/.test(src[pos])) {
        INT.lastIndex = pos;
        if (src[pos] !== '+' && !INT.test(src)) unexpected();
        field();
      } else unexpected();
    }
    endOfLine();
  }
  chart.title = title || fm.title;
  return chart;
}
