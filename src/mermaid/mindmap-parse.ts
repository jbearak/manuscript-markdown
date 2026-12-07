// Mermaid mind map source (`mindmap`) read into its tree, as Mermaid 12's
// mindmap grammar and database read it:
//
// - One node to a line; its indentation (each blank, tab or space, one
//   column) says where it goes. The first node is the root; each later one
//   is a child of the nearest node above it indented less, so an unclear
//   indent (less than the row above's, more than its parent's) still finds
//   a parent. A node indented no more than the root has none: an error, as
//   there is one root.
// - A node is text (`Long history`), or an optional id and a shape around
//   its text: [square], (rounded), ((circle)), ))bang((, )cloud(, {{hexagon}}.
//   The shape is told by the opening mark, and for `(` by the closing one
//   (`(…)` rounded, `(…((` a cloud), as Mermaid's getType tells it; `-)`
//   and `(-` open the default shape. Text alone (or an id) runs to the
//   first ( ) [ { } or the line's end, so a ] is part of it; text in a
//   shape stops at the first ( ) ] or }, so a [ is part of it, unless
//   quoted ("…" or "`…`"); it may run over lines.
// - Every label is read as Mermaid reads it, as markdown: line breaks and
//   <br> break it, matched * and _ runs mark emphasis (drawn plain, the
//   markers dropped; others stay), entity codes are decoded.
// - `::icon(…)` (in any case, as Mermaid's lexer reads it) and `:::classes` on their own line belong to the node
//   before them.
// - A line that starts with %% is a comment; so is %% after a shape's
//   closing mark. After plain text, as in Mermaid, it is part of the text.
// Anything else is an error, with its line.

import { decodeBreaksAndEntities, MermaidError } from './common';

export type MindShape = 'default' | 'rect' | 'rounded' | 'circle' | 'cloud' | 'bang' | 'hexagon';

export interface MindNode {
  id: string;
  /** As shown: its lines split at \n */
  label: string;
  shape: MindShape;
  /** The icon's classes (`fa fa-book`); not drawn, as icon fonts aren't there */
  icon?: string;
  /** CSS classes, which Mermaid's page styles give meaning; not drawn */
  classes: string[];
  children: MindNode[];
  /** The line the node starts on */
  line: number;
}

export interface MindMap {
  root?: MindNode;
}

/** The most nodes a mind map may have */
export const MAX_NODES = 500;

// The marks that open and close a shape, each list in the order Mermaid's
// lexer tries them
const OPENS = ['-)', '(-', '))', ')', '((', '{{', '(', '['];
const CLOSES = ['))', ')', ']', '}}', '(-', '-)', '((', '('];

function shapeOf(open: string, close: string): MindShape {
  switch (open) {
    case '[': return 'rect';
    case '(': return close === ')' ? 'rounded' : 'cloud';
    case '((': return 'circle';
    case ')': return 'cloud';
    case '))': return 'bang';
    case '{{': return 'hexagon';
    default: return 'default';
  }
}

const PUNCTUATION = /[\p{P}\p{S}]/u;
type Run = { ch: string; count: number; length: number; open: boolean; close: boolean };

/** `text` with its emphasis markers dropped, as markdown (CommonMark,
 *  which Mermaid's marked follows) reads them: a run of * or _ opens or
 *  closes emphasis by the characters either side of it, and only a pair
 *  that matches is dropped. Other asterisks and underscores stay, and a
 *  backslash before punctuation makes it plain. */
function flattenEmphasis(text: string): string {
  const parts: Array<string | Run> = [];
  let plain = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '\\' && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? '')) { plain += text[i + 1]; i += 2; continue; }
    if (c !== '*' && c !== '_') { plain += c; i++; continue; }
    let j = i;
    while (text[j] === c) j++;
    // The whole characters either side, an astral one too
    const prev = text.charCodeAt(i - 1);
    const before = i === 0 ? ' ' : prev >= 0xdc00 && prev <= 0xdfff && i >= 2 ? text.slice(i - 2, i) : text[i - 1];
    const after = j >= text.length ? ' ' : String.fromCodePoint(text.codePointAt(j)!);
    const space = (s: string) => /\s/.test(s), punct = (s: string) => PUNCTUATION.test(s);
    const left = !space(after) && (!punct(after) || space(before) || punct(before));
    const right = !space(before) && (!punct(before) || space(after) || punct(after));
    if (plain) parts.push(plain);
    plain = '';
    parts.push({
      ch: c, count: j - i, length: j - i,
      open: c === '*' ? left : left && (!right || punct(before)),
      close: c === '*' ? right : right && (!left || punct(after)),
    });
    i = j;
  }
  if (plain) parts.push(plain);
  // CommonMark's emphasis pass: each closing run against the nearest
  // opening one before it on the stack of runs that can still open or
  // close. Runs between a matched pair leave the stack (they're plain), and
  // where a closer finds no opener, the next closer of its kind searches no
  // further back than it did (openers_bottom), so the pass is linear.
  const runs = parts.filter((p): p is Run => typeof p !== 'string' && (p.open || p.close));
  const prev = runs.map((_, i) => i - 1), next = runs.map((_, i) => i + 1 < runs.length ? i + 1 : -1);
  const unlink = (i: number) => {
    if (prev[i] >= 0) next[prev[i]] = next[i];
    if (next[i] >= 0) prev[next[i]] = prev[i];
  };
  const bottom = new Map<string, number>();
  let at = runs.length ? 0 : -1;
  while (at >= 0) {
    const closer = runs[at];
    if (!closer.close) { at = next[at]; continue; }
    const kind = closer.ch + (closer.length % 3) + (closer.open ? 'o' : '');
    const floor = bottom.get(kind) ?? -1;
    let o = prev[at];
    for (; o > floor; o = prev[o]) {
      const q = runs[o];
      if (q.ch !== closer.ch || !q.open) continue;
      const both = q.close || closer.open;
      if (both && (q.length + closer.length) % 3 === 0 && !(q.length % 3 === 0 && closer.length % 3 === 0)) continue;
      break;
    }
    if (o > floor) {
      const opener = runs[o];
      const used = opener.count >= 2 && closer.count >= 2 ? 2 : 1;
      opener.count -= used;
      closer.count -= used;
      next[o] = at;
      prev[at] = o;
      if (opener.count === 0) unlink(o);
      if (closer.count === 0) { const n = next[at]; unlink(at); at = n; }
    } else {
      bottom.set(kind, prev[at]);
      const n = next[at];
      if (!closer.open) unlink(at);
      at = n;
    }
  }
  return parts.map(p => typeof p === 'string' ? p : p.ch.repeat(p.count)).join('');
}

/** A label as shown: read as markdown, each line's blanks collapsed */
function display(text: string): string {
  return decodeBreaksAndEntities(flattenEmphasis(text)).replace(/\\n/g, '\n').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).join('\n');
}

/** The mind map `source` holds, its header on line `firstLine` */
export function parseMindmap(source: string, firstLine = 1): MindMap {
  const src = source.replace(/\r\n?/g, '\n');
  let pos = 0, line = firstLine;
  const moveTo = (to: number) => {
    for (let i = pos; i < to; i++) if (src.charCodeAt(i) === 10) line++;
    pos = to;
  };
  const lineEnd = () => { const e = src.indexOf('\n', pos); return e < 0 ? src.length : e; };
  /** What `re` (sticky) reads at the cursor */
  const match = (re: RegExp): RegExpExecArray | null => { re.lastIndex = pos; return re.exec(src); };

  const header = match(/\s*mindmap/iy);
  if (!header) throw new MermaidError('Expected "mindmap"', line);
  moveTo(pos + header[0].length);

  const placed: Array<{ node: MindNode; level: number }> = [];
  let base = 0;
  const add = (level: number, node: MindNode) => {
    if (placed.length >= MAX_NODES) throw new MermaidError('Too many nodes to draw (at most ' + MAX_NODES + ')', node.line);
    if (placed.length === 0) {
      base = level;
      placed.push({ node, level: 0 });
      return;
    }
    const rel = level - base;
    let parent: MindNode | undefined;
    for (let i = placed.length - 1; i >= 0; i--) if (placed[i].level < rel) { parent = placed[i].node; break; }
    if (!parent) throw new MermaidError('There can be only one root: "' + node.label.replace(/\n/g, ' ') + '" has no parent', node.line);
    parent.children.push(node);
    placed.push({ node, level: rel });
  };
  const last = () => {
    if (!placed.length) throw new MermaidError('An icon or class comes after the node it is for', line);
    return placed[placed.length - 1].node;
  };
  /** The rest of the line, which may hold only blanks and a comment */
  const endOfStatement = (what: string) => {
    const rest = src.slice(pos, lineEnd());
    if (!/^\s*(%%.*)?$/.test(rest)) throw new MermaidError('Unexpected "' + rest.trim() + '" after ' + what, line);
    moveTo(lineEnd());
  };

  // Each statement: its line's indentation, then what it holds. The
  // header line may hold the root after it.
  let first = true;
  while (pos < src.length) {
    if (!first) {
      if (src[pos] !== '\n') throw new MermaidError('Unexpected "' + src[pos] + '"', line);
      moveTo(pos + 1);
    }
    first = false;
    const rest = src.slice(pos, lineEnd());
    if (/^\s*(%%.*)?$/.test(rest)) { moveTo(lineEnd()); continue; }
    const level = /^[^\S\n]*/.exec(rest)![0].length;
    moveTo(pos + level);
    const at = line;
    if (src.startsWith(':::', pos)) {
      last().classes = src.slice(pos + 3, lineEnd()).trim().split(/\s+/).filter(Boolean);
      moveTo(lineEnd());
      continue;
    }
    if (match(/::icon\(/iy)) {
      const close = src.indexOf(')', pos);
      if (close < 0 || close > lineEnd()) throw new MermaidError('Expected ")" to end the icon', at);
      const icon = src.slice(pos + 7, close).trim();
      const node = last();
      if (icon) node.icon = icon;
      moveTo(close + 1);
      endOfStatement('the icon');
      continue;
    }
    if (match(/mindmap/iy)) throw new MermaidError('Unexpected "mindmap"', at);
    let id: string | undefined;
    let open = OPENS.find(o => src.startsWith(o, pos));
    if (!open) {
      const m = match(/[^()[{}\n]+/y);
      if (!m) throw new MermaidError('Unexpected "' + src[pos] + '"', at);
      id = m[0];
      moveTo(pos + m[0].length);
      open = OPENS.find(o => src.startsWith(o, pos));
      if (!open && (src[pos] === '{' || src[pos] === '}')) throw new MermaidError('Unexpected "' + src[pos] + '" after "' + id.trim() + '"', at);
    }
    if (!open) {
      add(level, { id: id!.trim(), label: display(id!), shape: 'default', classes: [], children: [], line: at });
      continue;
    }
    moveTo(pos + open.length);
    let text: string | undefined;
    if (src[pos] === '"') {
      // A markdown string can't hold a backtick or a quote, a plain one a quote
      const quoted = src.startsWith('"`', pos) ? match(/"`([^`"]+)`"/y) : match(/"([^"]+)"/y);
      if (!quoted) throw new MermaidError('A string in a node is never closed, or holds nothing', at);
      text = quoted[1];
      moveTo(pos + quoted[0].length);
    } else if (!CLOSES.some(c => src.startsWith(c, pos))) {
      const m = match(/[^)\](}]+/y);
      if (m) { text = m[0]; moveTo(pos + m[0].length); }
    }
    if (text === undefined) throw new MermaidError('A node\'s shape holds no text', at);
    const close = CLOSES.find(c => src.startsWith(c, pos));
    if (!close) throw new MermaidError('The shape of "' + text.trim().replace(/\s+/g, ' ') + '" is never closed', at);
    moveTo(pos + close.length);
    const label = display(text);
    endOfStatement('a node');
    add(level, { id: (id ?? text).trim(), label, shape: shapeOf(open, close), classes: [], children: [], line: at });
  }
  return { root: placed[0]?.node };
}
