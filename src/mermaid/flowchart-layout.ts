// A flowchart's own layout, where its author gives one: a block of Mermaid
// comments, which Mermaid and every other renderer skip, so the same
// flowchart is laid out by Mermaid (on GitHub, say) and drawn here where
// its author placed it. Its words are Wermaid's
// (https://github.com/LandoCole/Wermaid), with what exact placement needs
// added: a canvas, alignment and baselines of a label's lines, where an
// edge leaves and arrives, a label's place and arrowheads' size.
//
//   %% @layout v1
//   %% @canvas 840x774
//   %% @heads 11x11
//   %% used         at 230,56 ; size 380x72 ; align left 16 ; baselines 30 53
//   %% edge u_no    from 40,56 ; via 18,56 18,559 ; to 36,559 ; label at 24,125
//   %% used->stopped  from 230,92 ; to 230,146
//   %% @end
//
// Block lines: `@canvas WxH`, the drawing's size in px, which places its
// nodes (without one the block draws nothing differently, as it would
// place some nodes and leave others to a layout that doesn't know them);
// `@heads LxW`, every arrowhead's length and width, drawn unstroked over
// its line, which runs to its tip; `@edges`, `@theme` and `@title`,
// Wermaid's, read and ignored, as every edge here runs in straight lines
// between its points and the theme is the document's.
//
// A node's or subgraph's line, by its id: `at X,Y` (its box's center) and
// `size WxH`; `align left INSET` (its label's lines start INSET in from the
// box's left) or `align center`; `baselines B1 B2 …`, each label line's
// baseline, down from the box's top, an <hr>'s rule a line of its own at
// its y, lines past the last on at its spacing. With baselines a label's
// lines are as written, none wrapped.
//
// An edge's line, by `edge ID` (its Mermaid id, A e1@--> B) or by its ends,
// `A->B` where it's the only one, `A->B#2` for the second in the source:
// `from X,Y`, where it leaves its node, `via X,Y X,Y …`, its bends, `to
// X,Y`, the tip of its head; `label at X,Y`, its label's start and first
// baseline, with no fill behind it, its lines at its line height
// (linkStyle's line-height), or Wermaid's `label DX,DY`, moved from its
// place at the edge's middle. One without from or to runs straight from
// (to) its node's box, toward the next point. `style` is read and ignored.
//
// Coordinates are the canvas's, in px, down from its top left. Under a
// canvas every node and subgraph needs `at` and `size`. What the block
// can't use is a warning, and passed over: a line naming no node or edge,
// an instruction it can't read, `nudge`; and the whole block where a node
// has no place, so the flowchart is laid out as without it.

export interface Point { x: number; y: number }

export interface ArrowHead { length: number; width: number }

export interface NodePlace {
  /** Its box's center, and its size */
  at?: Point;
  size?: { width: number; height: number };
  align?: 'left' | 'center';
  inset?: number;
  baselines?: number[];
}

export interface EdgePlace {
  from?: Point;
  via?: Point[];
  to?: Point;
  /** Its start and first line's baseline, or how far it's moved from the
   *  edge's middle */
  label?: Point | { dx: number; dy: number };
}

export interface FlowLayout {
  width: number;
  height: number;
  head?: ArrowHead;
  /** By node or subgraph id */
  nodes: Map<string, NodePlace>;
  /** By the edge's index in the flowchart */
  edges: Map<number, EdgePlace>;
}

/** What the layout is read against: the flowchart's node and subgraph ids,
 *  and its edges, in order, with their ids */
export interface LayoutTargets {
  nodes: ReadonlyMap<string, unknown>;
  subgraphs: ReadonlyMap<string, unknown>;
  edges: ReadonlyArray<{ from: string; to: string; id?: string }>;
}

/** The largest a canvas may be on a side, in px, so its picture's PNG
 *  stays a size export can draw */
export const MAX_CANVAS = 5000;
/** The furthest a coordinate may be from the canvas's corner */
const MAX_COORD = 10 * MAX_CANVAS;
/** The most points or baselines one instruction may have */
const MAX_NUMBERS = 1000;

const NUMBER = '[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)';
const IS_NUMBER = new RegExp('^' + NUMBER + '$');
const PAIR = new RegExp('^(' + NUMBER + '),(' + NUMBER + ')$');
const SIZE = new RegExp('^(' + NUMBER + ')x(' + NUMBER + ')$', 'i');

/** An instruction the block can't read: why */
class Unread extends Error {}

/** The one word an instruction takes */
function one(args: readonly string[], what: string, takes: string): string {
  if (args.length !== 1) throw new Unread(what + ' takes ' + takes);
  return args[0];
}

function number(word: string | undefined): number {
  if (word === undefined || !IS_NUMBER.test(word)) throw new Unread('expected a number' + (word ? ', at "' + word + '"' : ''));
  const n = Number(word);
  if (Math.abs(n) > MAX_COORD) throw new Unread('a number is too large (at most ' + MAX_COORD + ')');
  return n;
}

function pair(word: string | undefined, what: string): Point {
  const m = word === undefined ? null : PAIR.exec(word);
  if (!m) throw new Unread(what + ' takes x,y');
  return { x: number(m[1]), y: number(m[2]) };
}

function size(word: string | undefined, what: string, max = MAX_COORD): { width: number; height: number } {
  const m = word === undefined ? null : SIZE.exec(word);
  if (!m) throw new Unread(what + ' takes WxH');
  const width = number(m[1]), height = number(m[2]);
  if (!(width > 0 && height > 0 && width <= max && height <= max)) throw new Unread(what + '\'s width and height are above 0 and at most ' + max);
  return { width, height };
}

function numbers(words: readonly string[], what: string): number[] {
  if (!words.length) throw new Unread(what + ' takes numbers');
  if (words.length > MAX_NUMBERS) throw new Unread('too many numbers (at most ' + MAX_NUMBERS + ')');
  return words.map(w => number(w));
}

/** The layout the `%% @layout` block in `lines` (the first on line
 *  `firstLine`) gives a flowchart of `targets`, with `warnings` for what
 *  it can't use; undefined where it has no block, or none it can use */
export function readLayout(lines: readonly string[], firstLine: number, targets: LayoutTargets, warnings: string[]): FlowLayout | undefined {
  let start = -1;
  for (let i = 0; i < lines.length; i++) if (/^\s*%%\s*@layout\s+v1\s*$/.test(lines[i])) { start = i; break; }
  if (start < 0) return undefined;
  const warn = (line: number, message: string) => warnings.push('Line ' + line + ': ' + message);
  const block: Array<{ text: string; line: number }> = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^\s*%%(?![{|])(.*)$/.exec(lines[i].replace(/\r$/, ''));
    if (!m) continue;
    const text = m[1].trim();
    if (/^@end\b/.test(text)) break;
    if (text) block.push({ text, line: firstLine + i });
  }
  const canvas = block.find(b => /^@canvas\b/.test(b.text));
  if (!canvas) {
    if (block.some(b => !b.text.startsWith('@'))) warn(firstLine + start, 'the layout block places nothing without @canvas WxH, so the flowchart is laid out as without it');
    return undefined;
  }
  let layout: FlowLayout;
  try {
    layout = { ...size(one(canvas.text.split(/\s+/).slice(1), '@canvas', 'WxH'), '@canvas', MAX_CANVAS), nodes: new Map(), edges: new Map() };
  } catch (e) {
    if (!(e instanceof Unread)) throw e;
    warn(canvas.line, e.message + ', so the layout block is ignored');
    return undefined;
  }

  for (const { text, line } of block) {
    try {
      if (text.startsWith('@')) {
        const [word, ...args] = text.split(/\s+/);
        if (word === '@heads') {
          const { width: length, height: width } = size(one(args, '@heads', 'LxW'), '@heads', 100);
          layout.head = { length, width };
        } else if (word !== '@canvas' && word !== '@edges' && word !== '@theme' && word !== '@title') throw new Unread('unknown layout line ' + word);
        continue;
      }
      // The target, then its instructions, split at ;
      const m = /^(?:edge\s+([^\s;]+)|([^\s;]+?)->([^\s;#]+)(?:#(\d+))?|([^\s;]+))(?:\s*;?\s*(.*))?$/.exec(text);
      if (!m) throw new Unread('expected a node, subgraph or edge, then what to do with it');
      const instructions = (m[6] ?? '').split(';').map(s => s.trim().split(/\s+/).filter(Boolean)).filter(w => w.length);
      if (m[5] === undefined) readEdge(m, instructions, layout, targets, (message) => warn(line, message));
      else readNode(m[5], instructions, layout, targets, (message) => warn(line, message));
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      warn(line, e.message + ', so it\'s ignored');
    }
  }
  // Placed only where every node and subgraph is
  const unplaced = [...targets.nodes.keys(), ...targets.subgraphs.keys()].filter(id => !layout.nodes.get(id)?.at || !layout.nodes.get(id)?.size);
  if (unplaced.length) {
    warn(canvas.line, 'under @canvas every node and subgraph needs at and size, and ' + unplaced.slice(0, 3).join(', ') + (unplaced.length > 3 ? ' and ' + (unplaced.length - 3) + ' more' : '') + ' ha' + (unplaced.length > 1 ? 've' : 's') + ' none, so the flowchart is laid out as without the block');
    return undefined;
  }
  return layout;
}

/** An edge's line: its target (`m`, by id or ends) and instructions */
function readEdge(m: RegExpExecArray, instructions: string[][], layout: FlowLayout, targets: LayoutTargets, warn: (message: string) => void): void {
  let index: number;
  if (m[1] !== undefined) {
    index = targets.edges.findIndex(e => e.id === m[1]);
    if (index < 0) throw new Unread('no edge has the id ' + m[1]);
  } else {
    const matching = targets.edges.flatMap((e, i) => e.from === m[2] && e.to === m[3] ? [i] : []);
    const name = m[2] + '->' + m[3];
    if (m[4] === undefined && matching.length > 1) throw new Unread('there are ' + matching.length + ' edges ' + name + ': name one as ' + name + '#1, #2 and so on');
    const nth = m[4] === undefined ? 1 : Number(m[4]);
    if (!(nth >= 1 && nth <= matching.length)) throw new Unread('no edge ' + name + (m[4] !== undefined ? '#' + m[4] : ''));
    index = matching[nth - 1];
  }
  const place = layout.edges.get(index) ?? {};
  layout.edges.set(index, place);
  for (const [word, ...args] of instructions) {
    try {
      if (word === 'from') place.from = pair(one(args, 'from', 'x,y'), 'from');
      else if (word === 'to') place.to = pair(one(args, 'to', 'x,y'), 'to');
      else if (word === 'via') {
        if (!args.length) throw new Unread('via takes x,y points');
        if (args.length > MAX_NUMBERS) throw new Unread('too many points (at most ' + MAX_NUMBERS + ')');
        place.via = args.map(a => pair(a, 'via'));
      } else if (word === 'label' && args[0] === 'at') {
        place.label = pair(one(args.slice(1), 'label at', 'x,y'), 'label at');
      } else if (word === 'label') {
        const p = pair(one(args, 'label', 'dx,dy, or at x,y'), 'label');
        place.label = { dx: p.x, dy: p.y };
      } else if (word === 'style') continue;
      else throw new Unread('unknown edge instruction ' + word);
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      warn(e.message + ', so it\'s ignored');
    }
  }
}

/** A node's or subgraph's line: its id and instructions */
function readNode(id: string, instructions: string[][], layout: FlowLayout, targets: LayoutTargets, warn: (message: string) => void): void {
  const node = targets.nodes.has(id);
  if (!node && !targets.subgraphs.has(id)) throw new Unread('the flowchart has no node or subgraph ' + id);
  const place = layout.nodes.get(id) ?? {};
  layout.nodes.set(id, place);
  for (const [word, ...args] of instructions) {
    try {
      if (word === 'at') place.at = pair(one(args, 'at', 'x,y'), 'at');
      else if (word === 'size') place.size = size(one(args, 'size', 'WxH'), 'size');
      else if (word === 'align' && node) {
        if (args[0] === 'left' && args.length === 2) {
          place.inset = number(args[1]);
          place.align = 'left';
        } else if (args[0] === 'center' && args.length === 1) {
          place.align = 'center';
          delete place.inset;
        } else throw new Unread('align is left INSET or center');
      } else if (word === 'baselines' && node) place.baselines = numbers(args, 'baselines');
      else if (word === 'nudge') throw new Unread('nudge isn\'t drawn here, as every node under @canvas is placed with at');
      else throw new Unread('unknown ' + (node ? 'node' : 'subgraph') + ' instruction ' + word);
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      warn(e.message + ', so it\'s ignored');
    }
  }
}
