// A flowchart node's or edge's metadata, the `@{ … }` after its id
// (A@{ shape: doc, label: "Report" }, e1@{ curve: linear }), and the shape
// names it takes.
//
// Mermaid reads what is between the braces as YAML (js-yaml's JSON schema):
// on one line, as a flow mapping (`key: value, key: value`); over several, as
// a block mapping, a key on each line. A value is a quoted string ("…", in
// which a line break is a <br>, or '…'), a block scalar over the lines
// indented under its key (| literal, > folded), true, false, null, a
// number, or plain text. Only those forms are read here: a nested mapping or list, which
// no key of a flowchart's takes, is kept as its text.
//
// SHAPES holds every name and alias in the shape table of Mermaid's
// flowchart docs (its shapesDefs), each to the shape drawn for it, and the
// lowercase names Mermaid also takes that the docs leave out (state, note,
// bpmn-*), each to the documented shape nearest it. Mermaid refuses a name
// with a capital or an underscore, and so does this.

import { MermaidError } from './common';

/** The shapes only metadata names, by Mermaid's short names (flag, which a
 *  node's `>…]` already means otherwise, is paper-tape here), and icon and
 *  image for @{ icon: … } and @{ img: … } */
export type MetaShape =
  | 'datastore' | 'folder' | 'bucket' | 'console' | 'browser' | 'person' | 'bang' | 'cloud'
  | 'text' | 'notch-rect' | 'lin-rect' | 'sm-circ' | 'fr-circ' | 'fork' | 'hourglass'
  | 'brace' | 'brace-r' | 'braces' | 'bolt' | 'doc' | 'delay' | 'h-cyl' | 'lin-cyl'
  | 'curv-trap' | 'div-rect' | 'tri' | 'win-pane' | 'f-circ' | 'notch-pent' | 'flip-tri'
  | 'sl-rect' | 'docs' | 'st-rect' | 'bow-rect' | 'cross-circ' | 'tag-doc' | 'tag-rect'
  | 'paper-tape' | 'lin-doc' | 'icon' | 'image';

type Drawn = MetaShape
  | 'rect' | 'rounded' | 'stadium' | 'subroutine' | 'cylinder' | 'circle' | 'doublecircle'
  | 'diamond' | 'hexagon' | 'flag' | 'lean-right' | 'lean-left' | 'trapezoid' | 'trapezoid-alt';

/** Each shape drawn, and the names that mean it */
const NAMES: ReadonlyArray<readonly [Drawn, string]> = [
  ['rect', 'rect proc process rectangle note'],
  ['rounded', 'rounded event state composite bpmn-activity'],
  ['stadium', 'stadium terminal pill'],
  ['subroutine', 'fr-rect subprocess subproc framed-rectangle subroutine'],
  ['cylinder', 'cyl db database cylinder bpmn-data-store'],
  ['datastore', 'datastore data-store'],
  ['folder', 'folder directory'],
  ['bucket', 'bucket'],
  ['console', 'console'],
  ['browser', 'browser'],
  ['person', 'person'],
  ['circle', 'circle circ bpmn-start bpmn-end'],
  ['bang', 'bang'],
  ['cloud', 'cloud'],
  ['diamond', 'diam decision diamond question choice bpmn-gateway'],
  ['hexagon', 'hex hexagon prepare'],
  ['lean-right', 'lean-r lean-right in-out'],
  ['lean-left', 'lean-l lean-left out-in'],
  ['trapezoid', 'trap-b priority trapezoid-bottom trapezoid'],
  ['trapezoid-alt', 'trap-t manual trapezoid-top inv-trapezoid'],
  ['doublecircle', 'dbl-circ double-circle doublecircle bpmn-intermediate bpmn-boundary'],
  ['text', 'text'],
  ['notch-rect', 'notch-rect card notched-rectangle bpmn-data'],
  ['lin-rect', 'lin-rect lined-rectangle lined-process lin-proc shaded-process'],
  ['sm-circ', 'sm-circ start small-circle anchor'],
  ['fr-circ', 'fr-circ stop framed-circle'],
  ['fork', 'fork join'],
  ['hourglass', 'hourglass collate'],
  ['brace', 'brace comment brace-l bpmn-annotation'],
  ['brace-r', 'brace-r'],
  ['braces', 'braces'],
  ['bolt', 'bolt com-link lightning-bolt'],
  ['doc', 'doc document'],
  ['delay', 'delay half-rounded-rectangle'],
  ['h-cyl', 'h-cyl das horizontal-cylinder'],
  ['lin-cyl', 'lin-cyl disk lined-cylinder'],
  ['curv-trap', 'curv-trap curved-trapezoid display'],
  ['div-rect', 'div-rect div-proc divided-rectangle divided-process'],
  ['tri', 'tri extract triangle'],
  ['win-pane', 'win-pane internal-storage window-pane'],
  ['f-circ', 'f-circ junction filled-circle'],
  ['notch-pent', 'notch-pent loop-limit notched-pentagon'],
  ['flip-tri', 'flip-tri manual-file flipped-triangle'],
  ['sl-rect', 'sl-rect manual-input sloped-rectangle'],
  ['docs', 'docs documents st-doc stacked-document'],
  ['st-rect', 'st-rect procs processes stacked-rectangle'],
  ['bow-rect', 'bow-rect stored-data bow-tie-rectangle'],
  ['cross-circ', 'cross-circ summary crossed-circle'],
  ['tag-doc', 'tag-doc tagged-document'],
  ['tag-rect', 'tag-rect tagged-rectangle tag-proc tagged-process'],
  ['paper-tape', 'flag paper-tape'],
  ['flag', 'odd'],
  ['lin-doc', 'lin-doc lined-document'],
  ['icon', 'icon'],
];

export const SHAPES: ReadonlyMap<string, Drawn> = new Map(NAMES.flatMap(([shape, names]) => names.split(' ').map(n => [n, shape] as const)));

/** The shape `name` (a shape: value) is drawn as */
export function shapeNamed(name: string, line: number): Drawn {
  if (name !== name.toLowerCase() || name.includes('_')) throw new MermaidError('No such shape: ' + name + '. Shape names should be lowercase.', line);
  const shape = SHAPES.get(name);
  if (!shape) throw new MermaidError('No such shape: ' + name, line);
  return shape;
}

export type MetaValue = string | number | boolean | null;
export type Metadata = Map<string, MetaValue>;

/** Where the `}` closing metadata whose text starts at `from` (just after
 *  its `@{`) is, past quoted strings; -1 where it isn't closed */
export function shapeDataEnd(s: string, from: number): number {
  let quote = false;
  for (let i = from; i < s.length; i++) {
    if (s[i] === '"') quote = !quote;
    else if (s[i] === '}' && !quote) return i;
  }
  return -1;
}

/** Whether a quote at `i` in `s` opens a quoted string: where a key or a
 *  value starts, as in YAML, not inside plain text (It's) */
function quoteOpens(s: string, i: number): boolean {
  let j = i - 1;
  while (j >= 0 && /\s/.test(s[j])) j--;
  return j < 0 || ',:{['.includes(s[j]);
}

/** Whether the quote `quote` at `i` in `s`, in a string it quotes, is
 *  that string's last: not escaped, as \" is in a double-quoted string,
 *  nor doubled, as '' is in a single-quoted one. A string's escapes are
 *  read from its start, so `quote` is never the second of a '' */
function closesQuote(s: string, i: number, quote: string): boolean {
  if (quote === '\'') return s[i + 1] !== '\'';
  let slashes = 0;
  while (s[i - 1 - slashes] === '\\') slashes++;
  return slashes % 2 === 0;
}

/** A block's line without its comment: from a # after a space (or at its
 *  start) outside a quoted string to its end */
function withoutComment(line: string): string {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) { if (closesQuote(line, i, quote)) quote = ''; else if (quote === '\'') i++; }
      continue;
    }
    if ((c === '"' || c === '\'') && quoteOpens(line, i)) quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

/** `s` split at `sep` outside quoted strings and brackets */
function splitOutside(s: string, sep: string): string[] {
  const out: string[] = [];
  let start = 0, depth = 0, quote = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) { if (closesQuote(s, i, quote)) quote = ''; else if (quote === '\'') i++; }
      continue;
    }
    if ((c === '"' || c === '\'') && quoteOpens(s, i)) quote = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth = Math.max(0, depth - 1);
    else if (c === sep && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}

/** A YAML scalar as js-yaml's JSON schema reads it */
function scalar(raw: string, line: number): MetaValue {
  const v = raw.trim();
  if (v.startsWith('"')) {
    if (v.length < 2 || !v.endsWith('"')) throw new MermaidError('Unclosed quote in @{ … }', line);
    return v.slice(1, -1).replace(/\\(["\\/nt])/g, (_, c: string) => c === 'n' ? '\n' : c === 't' ? '\t' : c);
  }
  if (v.startsWith('\'')) {
    if (v.length < 2 || !v.endsWith('\'')) throw new MermaidError('Unclosed quote in @{ … }', line);
    return v.slice(1, -1).replace(/''/g, '\'');
  }
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null' || v === '') return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(v)) return Number(v);
  return v;
}

/** A YAML block scalar's text from its lines, without their indentation:
 *  literal (|) keeps their breaks, folded (>) joins them with spaces, a
 *  blank line making a break; it ends with one break, or none (-) */
function blockScalar(lines: string[], folded: boolean, chomp: string): string {
  let text = folded
    ? lines.reduce((acc, l, k) => !l.trim() ? acc + '\n' : k === 0 || acc.endsWith('\n') ? acc + l : acc + ' ' + l, '')
    : lines.join('\n');
  if (chomp !== '-' && text) text += '\n';
  return text;
}

/** The metadata between `@{` and `}` */
export function readMetadata(text: string, line: number): Metadata {
  // A quoted string's line breaks are <br>s, as Mermaid's lexer has them
  const body = text.replace(/"[^"]*"/g, q => q.replace(/\n\s*/g, '<br/>'));
  const block = body.includes('\n');
  const entries = block ? body.split('\n') : splitOutside(body, ',');
  const out: Metadata = new Map();
  for (let i = 0; i < entries.length; i++) {
    const entry = block ? withoutComment(entries[i]).replace(/,\s*$/, '') : entries[i];
    if (!entry.trim() || /^\s*#/.test(entry)) continue;
    // A key and a value need a space between them: YAML reads shape:rect
    // as a key with no value
    const m = /^\s*("[^"]*"|'[^']*'|[^"']+?)\s*:(?:\s+|$)([\s\S]*)$/.exec(entry);
    if (!m) { out.set(entry.trim(), null); continue; }
    const key = /^["']/.test(m[1]) ? m[1].slice(1, -1) : m[1];
    const style = block ? /^([|>])([-+]?)\s*$/.exec(m[2]) : null;
    if (style) {
      // A block scalar: the lines indented past the key's
      const indent = (l: string) => /^\s*/.exec(l)![0].length;
      const keyIndent = indent(entries[i]);
      const lines: string[] = [];
      while (i + 1 < entries.length && (!entries[i + 1].trim() || indent(entries[i + 1]) > keyIndent)) lines.push(entries[++i]);
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      const first = lines.find(l => l.trim());
      const cut = first ? indent(first) : 0;
      out.set(key, blockScalar(lines.map(l => l.slice(Math.min(cut, indent(l)))), style[1] === '>', style[2]));
      continue;
    }
    out.set(key, scalar(m[2], line));
  }
  return out;
}
