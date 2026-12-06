// Mermaid Venn diagram source (`venn-beta`) read as Mermaid 12's venn
// grammar reads it. Statements may share a line, or run one to a line:
//
//   title Some text           to a # or ; (kept as written, quotes and all)
//   set A["Label"]:20         a set, its label and size optional
//   union A,B["Label"]:3      an overlap of two or more sets set before it
//   text A,B id["Label"]      a text node in a set's or union's part
//   style A,B fill:#f00, color:#333
//
// A text line indented under a set or union, `text id["Label"]`, names no
// sets: it's in the last set's or union's part, as long as every line
// since that set or union has been such a line (blank lines and comments
// aside), as Mermaid's lexer has it. Keywords are read in any case, and as
// whole words only (Mermaid reads `set Settings` as `set Set tings`; this
// reads a set named Settings). Names are words of letters, digits, _ and
// -, or in double quotes; a size Mermaid doesn't give is 10 over the
// square of the count of sets, as its db has it. A union's names are
// sorted, as Mermaid sorts them, so `union B,A` is `union A,B`; one written
// again replaces the first in its place. %% starts a comment, to the
// line's end. Anything else is an error, with its line.

import { colorAlpha, decodeLabel, frontMatterTitle, MermaidError, parseColor } from './common';
import { areaKey } from './venn-layout';

export interface VennArea {
  /** One name for a set; two or more, sorted, for a union */
  sets: string[];
  size: number;
  label?: string;
}

export interface VennText {
  /** Its set's or union's names, sorted */
  sets: string[];
  /** As written, its quotes dropped: what it's styled by, and what it
   *  shows where it has no label */
  id: string;
  label?: string;
}

export interface VennStyle {
  fill?: string;
  /** The fill color's own opacity, where it gives one below 1 */
  fillAlpha?: number;
  stroke?: string;
  strokeWidth?: number;
  fillOpacity?: number;
  color?: string;
}

export interface VennChart {
  title?: string;
  /** Sets and unions, in the order written */
  areas: VennArea[];
  texts: VennText[];
  /** By the names styled (a set's, a union's or a text node's), as
   *  areaKey has them, the later statements' properties over the earlier */
  styles: Map<string, VennStyle>;
}

/** The most sets a diagram may have; its parts are drawn for each group
 *  of sets that overlap, of which there are up to 2^n */
export const MAX_SETS = 12;
/** The most sets and unions, which layout measures the overlaps of at
 *  each step */
export const MAX_AREAS = 150;
export const MAX_TEXTS = 300;

type TokenKind = 'word' | 'string' | 'bracket' | 'number' | 'hex' | 'rgb' | 'comma' | 'colon' | 'title' | 'newline';

interface Token {
  kind: TokenKind;
  text: string;
  line: number;
  /** A line's first token, after blanks: whether the line is indented */
  lineStart?: { indented: boolean };
}

const KEYWORDS = new Set(['set', 'union', 'text', 'style', 'venn-beta']);

// Tried in order, from where the last token ended (sticky)
const PATTERNS: Array<[TokenKind, RegExp]> = [
  ['title', /title[\t ][^#\n;]*/iy],
  ['bracket', /\["[^"\n]*"\]|\[[^\]"\n]+\]/y],
  ['number', /[+-]?(?:\d+(?:\.\d+)?|\.\d+)/y],
  ['hex', /#[0-9a-fA-F]{3,8}/y],
  ['rgb', /rgba\(\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*[0-9.]+\s*\)|rgb\(\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*[0-9.]+\s*\)/iy],
  ['word', /[A-Za-z_][A-Za-z0-9\-_]*/y],
  ['string', /"[^"\n]*"/y],
  ['comma', /,/y],
  ['colon', /:/y],
];

function tokenize(src: string, firstLine: number): Token[] {
  const tokens: Token[] = [];
  let pos = 0, line = firstLine, atLineStart = true, indented = false;
  while (pos < src.length) {
    const c = src[pos];
    if (c === '\n') {
      tokens.push({ kind: 'newline', text: '\n', line });
      line++; pos++; atLineStart = true; indented = false;
      continue;
    }
    if (c === ' ' || c === '\t') { if (atLineStart) indented = true; pos++; continue; }
    if (src.startsWith('%%', pos)) { while (pos < src.length && src[pos] !== '\n') pos++; continue; }
    let match: Token | undefined;
    for (const [kind, re] of PATTERNS) {
      re.lastIndex = pos;
      const m = re.exec(src);
      if (m) { match = { kind, text: m[0], line }; break; }
    }
    // A title's pattern ends where a word starting `title` would
    if (!match) throw new MermaidError('Unexpected "' + String.fromCodePoint(src.codePointAt(pos)!) + '"', line);
    if (atLineStart) match.lineStart = { indented };
    atLineStart = false;
    tokens.push(match);
    pos += match.text.length;
  }
  return tokens;
}

/** A name or label as written: its outer quotes dropped, as Mermaid's db
 *  drops them */
function unquote(text: string): string {
  const t = text.trim();
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

function bracketText(token: string): string {
  return token.startsWith('["') ? token.slice(2, -2) : token.slice(1, -1).trim();
}

/** The Venn diagram `source` holds, its header on line `firstLine`; its
 *  title, where it has none, the front matter's (`frontMatter`, YAML) */
export function parseVenn(source: string, firstLine = 1, frontMatter?: string): VennChart {
  const tokens = tokenize(source.replace(/\r\n?/g, '\n'), firstLine);
  const chart: VennChart = { areas: [], texts: [], styles: new Map() };
  const known = new Set<string>();
  const byKey = new Map<string, number>();
  let current: string[] | undefined;
  let indentMode = false;
  let i = 0;

  const peek = (): Token | undefined => tokens[i];
  const isKeyword = (t: Token | undefined, word: string) => t?.kind === 'word' && t.text.toLowerCase() === word;
  const unexpected = (): never => {
    const t = tokens[i];
    if (!t || t.kind === 'newline') {
      const last = tokens[i - 1];
      throw new MermaidError('Unexpected end of the diagram after "' + last.text + '"', last.line);
    }
    throw new MermaidError('Unexpected "' + t.text + '"', t.line);
  };
  const take = (kind: TokenKind): Token | undefined => {
    const t = tokens[i];
    if (t?.kind !== kind) return undefined;
    i++;
    return t;
  };
  /** A name: a word that's no keyword, or a quoted string */
  const name = (): string | undefined => {
    const t = tokens[i];
    if (t?.kind === 'string') { i++; return unquote(t.text); }
    if (t?.kind === 'word' && !KEYWORDS.has(t.text.toLowerCase())) { i++; return t.text; }
    return undefined;
  };
  const names = (): string[] => {
    const list: string[] = [];
    for (;;) {
      const n = name();
      if (n === undefined) unexpected();
      list.push(n!);
      if (!take('comma')) return list;
    }
  };
  const label = (): string | undefined => {
    const t = take('bracket');
    return t ? decodeLabel(unquote(bracketText(t.text))) : undefined;
  };
  /** A text node's id and label, after its sets */
  const textNode = (sets: string[]) => {
    const t = tokens[i];
    let id: string | undefined, labelled = true;
    if (t?.kind === 'number') { i++; id = t.text; labelled = false; } else id = name();
    if (id === undefined) unexpected();
    if (chart.texts.length >= MAX_TEXTS) throw new MermaidError('Too many text nodes to draw (at most ' + MAX_TEXTS + ')', tokens[i - 1].line);
    const node: VennText = { sets: [...sets].sort(), id: id! };
    const l = labelled ? label() : undefined;
    if (l !== undefined) node.label = l;
    chart.texts.push(node);
  };
  const area = (sets: string[], at: Token) => {
    const sorted = [...sets].sort();
    const entry: VennArea = { sets: sorted, size: 10 / Math.pow(sets.length, 2) };
    const l = label();
    if (l !== undefined) entry.label = l;
    if (take('colon')) {
      const n = take('number');
      if (!n) unexpected();
      const size = parseFloat(n!.text);
      const display = sets.length === 1 ? '"' + sets[0] + '"' : 'The union of ' + sorted.join(', ');
      if (size < 0) throw new MermaidError(display + ' has a negative size, ' + n!.text, n!.line);
      entry.size = size;
    }
    const key = areaKey(sorted);
    const at2 = byKey.get(key);
    if (at2 !== undefined) chart.areas[at2] = entry;
    else {
      if (chart.areas.length >= MAX_AREAS) throw new MermaidError('Too many sets and unions to draw (at most ' + MAX_AREAS + ')', at.line);
      byKey.set(key, chart.areas.length);
      chart.areas.push(entry);
    }
    current = sorted;
    indentMode = true;
  };

  // The header, and what may share its line
  while (take('newline'));
  if (!isKeyword(peek(), 'venn-beta')) unexpected();
  i++;
  for (;;) {
    const t = peek();
    if (!t) break;
    if (t.kind === 'newline') { i++; continue; }
    // Mermaid's lexer reads an indented `text` as one under the last set
    // or union where every line since it has been one; any other line
    // ends that
    let indentedText = false;
    if (t.lineStart) {
      indentedText = t.lineStart.indented && indentMode && isKeyword(t, 'text');
      if (!indentedText) indentMode = false;
    }
    i++;
    if (t.kind === 'title') {
      chart.title = decodeLabel(t.text.slice(6).trim());
    } else if (indentedText) {
      textNode(current!);
    } else if (isKeyword(t, 'set')) {
      const n = name();
      if (n === undefined) unexpected();
      if (!known.has(n!) && known.size >= MAX_SETS) throw new MermaidError('Too many sets to draw (at most ' + MAX_SETS + ')', t.line);
      known.add(n!);
      area([n!], t);
    } else if (isKeyword(t, 'union')) {
      const list = names();
      if (list.length < 2) throw new MermaidError('A union needs two sets or more', t.line);
      const unknown = list.find(n => !known.has(n));
      if (unknown !== undefined) throw new MermaidError('The union names "' + unknown + '", which no set line before it defines', t.line);
      const twice = list.find((n, k) => list.indexOf(n) !== k);
      if (twice !== undefined) throw new MermaidError('The union names "' + twice + '" twice', t.line);
      area(list, t);
    } else if (isKeyword(t, 'text')) {
      textNode(names());
    } else if (isKeyword(t, 'style')) {
      const key = areaKey(names());
      const style = chart.styles.get(key) ?? {};
      do {
        const prop = take('word');
        if (!prop) unexpected();
        if (!take('colon')) throw new MermaidError('Expected a colon after "' + prop!.text + '"', prop!.line);
        let value: string;
        const quoted = take('string');
        if (quoted) value = unquote(quoted.text);
        else {
          const parts: string[] = [];
          for (let v = peek(); v && (v.kind === 'number' || v.kind === 'hex' || v.kind === 'rgb' || (v.kind === 'word' && !KEYWORDS.has(v.text.toLowerCase()))); v = peek()) {
            parts.push(v.text);
            i++;
          }
          if (parts.length === 0) unexpected();
          value = parts.join(' ');
        }
        applyStyle(style, prop!.text.toLowerCase(), value);
      } while (take('comma'));
      chart.styles.set(key, style);
    } else {
      i--;
      unexpected();
    }
  }
  if (chart.title === undefined) {
    const title = frontMatterTitle(frontMatter);
    if (title !== undefined) chart.title = decodeLabel(title);
  }
  return chart;
}

/** `style`, with `property: value` over what it had, where it's one drawn
 *  and its value is one this reads */
function applyStyle(style: VennStyle, property: string, value: string): void {
  switch (property) {
    case 'fill': case 'stroke': case 'color': {
      const c = parseColor(value);
      if (!c || (property === 'color' && c === 'none')) break;
      style[property] = c;
      if (property === 'fill') {
        const alpha = colorAlpha(value);
        if (alpha < 1) style.fillAlpha = alpha; else delete style.fillAlpha;
      }
      break;
    }
    case 'stroke-width': {
      const n = parseFloat(value);
      if (Number.isFinite(n) && n >= 0 && n <= 20) style.strokeWidth = n;
      break;
    }
    case 'fill-opacity': {
      const n = parseFloat(value);
      if (Number.isFinite(n)) style.fillOpacity = Math.max(0, Math.min(1, n));
      break;
    }
  }
}
