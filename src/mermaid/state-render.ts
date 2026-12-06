// A state diagram drawn, as graph-render.ts draws a graph: states as
// rounded boxes (a second description under a divider), start as a filled
// dot, end as a ringed one, choice as a diamond, fork and join as bars
// across the way the diagram runs, notes beside their state joined by a
// dashed line.
//
// A composite state is a box with its title centered in a band at the top.
// Where no transition crosses its border, it is laid out on its own, in
// the direction its body gives (top to bottom where it gives none, as
// Mermaid does), and drawn as one node of the graph around it; otherwise
// its states are laid out with the graph around it, in that graph's
// direction, and it is a cluster drawn round them. Concurrent regions are
// dashed boxes inside their composite, laid out the same way: on their own
// (side by side, as tall as each other) or as clusters.

import { maxOf, pushAll } from '../arrays';
import type { StyleProps } from './common';
import { translate } from './drawing';
import { edgeLabel, renderGraph, type Box, type Direction, type Graph, type GraphCluster, type GraphEdge, type GraphNode } from './graph-render';
import { num, type Scene, type Shape } from './scene';
import type { StateDiagram, StateNode } from './state-parse';
import { linesWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const S = THEME.state, T = THEME.flowchart;
const K = 0.5522847498; // a quarter circle as a cubic

/** A circle's outline as a polygon, around its center */
function circle(r: number): Array<[number, number]> {
  return Array.from({ length: 32 }, (_, i) => [r * Math.cos(i * Math.PI / 16), r * Math.sin(i * Math.PI / 16)] as [number, number]);
}

function rectOutline(w: number, h: number): Array<[number, number]> {
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
}

/** The state diagram as a scene */
export function renderState(d: StateDiagram): Scene {
  // Each container's items (states, regions) in order, and each item's
  // containers, innermost first
  const children = new Map<string | undefined, string[]>();
  const put = (c: string | undefined, id: string) => {
    const list = children.get(c) ?? [];
    list.push(id);
    children.set(c, list);
  };
  for (const s of d.states.values()) put(s.parent, s.id);
  for (const r of d.regions.values()) put(r.composite, r.id);
  const parentOf = (id: string) => d.regions.get(id)?.composite ?? d.states.get(id)?.parent;
  const ancestors = new Map<string, string[]>();
  const ancestorsOf = (id: string): string[] => {
    let a = ancestors.get(id);
    if (!a) {
      a = [];
      for (let p = parentOf(id); p !== undefined; p = parentOf(p)) a.push(p);
      ancestors.set(id, a);
    }
    return a;
  };
  const isContainer = (id: string) => d.composites.has(id) || d.regions.has(id);
  /** Whether no transition crosses the container's border */
  const closed = (c: string) => !d.transitions.some(t => ancestorsOf(t.from).includes(c) !== ancestorsOf(t.to).includes(c));
  const styleOf = (s: StateNode): StyleProps => {
    const out: StyleProps = {};
    for (const c of s.classes) Object.assign(out, d.classDefs.get(c) ?? {});
    return Object.assign(out, s.style);
  };
  /** How deep in composites a composite is, for its body's fill */
  const depthOf = (id: string) => ancestorsOf(id).filter(a => d.composites.has(a)).length;
  const titleOf = (id: string) => {
    const s = d.states.get(id)!;
    return wrapText(s.descriptions[0] ?? id, S.fontSize, S.wrapWidth * 1.5);
  };
  const bandHeight = (lines: string[]) => lines.length * S.lineHeight + 2 * S.bandPadY;

  /** The graph of what is in container `c` (the diagram where undefined) */
  function graphOf(c: string | undefined, direction: Direction, margin?: number): Graph {
    const vertical = direction === 'TB' || direction === 'BT';
    const nodes: GraphNode[] = [], clusters: GraphCluster[] = [], edges: GraphEdge[] = [];
    const members = new Set<string>();
    const regionNodes: GraphNode[] = [];
    const add = (id: string, cluster?: GraphCluster) => {
      members.add(id);
      if (isContainer(id) && !closed(id)) {
        const gc = clusterFor(id);
        clusters.push(gc);
        cluster?.children.push(id);
        for (const ch of children.get(id) ?? []) add(ch, gc);
        // A note on a composite drawn round its states: a node of its own,
        // after it
        for (const [k, note] of (d.states.get(id)?.notes ?? []).entries()) {
          const key = '\u0000note:' + k + ':' + id;
          nodes.push(noteNode(key, note.text, vertical));
          cluster?.nodes.push(key);
          members.add(key);
          const [from, to] = note.side === 'left' ? [key, id] : [id, key];
          edges.push({ from, to, label: '', minlen: 1, color: S.noteStroke, width: S.noteStrokeWidth, dash: S.noteDash, head: 'none', tail: 'none' });
        }
      } else {
        const n = nodeFor(id, direction);
        nodes.push(n);
        if (d.regions.has(id)) regionNodes.push(n);
        cluster?.nodes.push(id);
      }
    };
    for (const ch of children.get(c) ?? []) add(ch);
    // Regions side by side as tall as each other (as wide, one above another)
    if (regionNodes.length > 1) {
      const key = vertical ? 'height' : 'width';
      const max = maxOf(regionNodes.map(n => n[key]));
      for (const n of regionNodes) {
        n[key] = max;
        n.outline = rectOutline(n.width, n.height);
      }
    }
    for (const t of d.transitions) {
      if (!members.has(t.from) || !members.has(t.to)) continue;
      edges.push({ from: t.from, to: t.to, label: t.label, minlen: 1, color: T.edgeColor, width: T.edgeWidth, head: 'arrow', tail: 'none' });
    }
    return { direction, nodes, edges, clusters, margin, clusterLoops: true };
  }

  /** A composite or region whose states are laid out with those round it */
  function clusterFor(id: string): GraphCluster {
    if (d.regions.has(id)) {
      return {
        id, parent: parentOf(id), nodes: [], children: [], titleWidth: 0, titleHeight: 0,
        draw: b => ({ under: [{ kind: 'rect', x: b.x, y: b.y, w: b.width, h: b.height, paint: { fill: S.regionFill, stroke: S.regionStroke, strokeWidth: 1, dash: S.regionDash } }], over: [] }),
      };
    }
    const lines = titleOf(id), bandH = bandHeight(lines);
    const style = styleOf(d.states.get(id)!);
    return {
      id, parent: parentOf(id), nodes: [], children: [],
      titleWidth: linesWidth(lines, S.fontSize, style.bold) + 2 * S.padX, titleHeight: bandH,
      draw: b => compositeFrame(b, lines, bandH, style, depthOf(id)),
    };
  }

  /** A node of the graph: a state, or a composite or region on its own */
  function nodeFor(id: string, direction: Direction): GraphNode {
    const vertical = direction === 'TB' || direction === 'BT';
    if (d.regions.has(id)) {
      const r = d.regions.get(id)!;
      const inner = renderGraph(graphOf(id, r.direction ?? 'TB', S.innerPad));
      const n: GraphNode = {
        id, width: inner.width, height: inner.height, outline: rectOutline(inner.width, inner.height), portSpan: 0,
        draw: (cx, cy) => [
          { kind: 'rect', x: cx - n.width / 2, y: cy - n.height / 2, w: n.width, h: n.height, paint: { fill: S.regionFill, stroke: S.regionStroke, strokeWidth: 1, dash: S.regionDash } },
          ...placed(inner, cx - inner.width / 2, cy - inner.height / 2),
        ],
      };
      return n;
    }
    const s = d.states.get(id)!;
    const style = styleOf(s);
    // A loop back to it on the side no note is on (after it where both or
    // neither have one), with room for its label
    const loops = d.transitions.filter(t => t.from === id && t.to === id);
    const loopSide = s.notes.some(x => x.side === 'right') && !s.notes.some(x => x.side === 'left') ? 'before' : 'after';
    const loop = loops.length ? { side: loopSide, room: T.loopSize * 1.25 + T.labelPadX + maxOf(loops.map(t => t.label ? (vertical ? edgeLabel(t.label).width : edgeLabel(t.label).height) : 0), 0) } as const : undefined;
    const withNote = (n: GraphNode): GraphNode => s.notes.length || loop ? besideNotes(n, s.notes, loop, vertical) : n;
    const special = { fill: style.fill ?? S.special, stroke: style.stroke ?? S.special, strokeWidth: style.strokeWidth ?? 1 };
    if (d.composites.has(id)) {
      const c = d.composites.get(id)!;
      const inner = renderGraph(graphOf(id, c.direction ?? 'TB', S.innerPad));
      const lines = titleOf(id), bandH = bandHeight(lines);
      const w = Math.max(inner.width, linesWidth(lines, S.fontSize, style.bold) + 2 * S.padX), h = bandH + inner.height;
      return withNote({
        id, width: w, height: h, outline: rectOutline(w, h), portSpan: (vertical ? w : h) * 0.8,
        draw: (cx, cy) => {
          const b = { x: cx - w / 2, y: cy - h / 2, width: w, height: h };
          const { under, over } = compositeFrame(b, lines, bandH, style, depthOf(id));
          return [...under, ...placed(inner, cx - inner.width / 2, b.y + bandH), ...over];
        },
      });
    }
    switch (s.kind) {
      case 'start': {
        const r = S.startRadius;
        return withNote({ id, width: 2 * r, height: 2 * r, outline: circle(r), portSpan: 0.7 * r, draw: (cx, cy) => [{ kind: 'ellipse', cx, cy, rx: r, ry: r, paint: special }] });
      }
      case 'end': {
        const r = S.endRadius;
        return withNote({
          id, width: 2 * r, height: 2 * r, outline: circle(r), portSpan: 0.7 * r, draw: (cx, cy) => [
            { kind: 'ellipse', cx, cy, rx: r, ry: r, paint: { fill: THEME.background, stroke: style.stroke ?? S.special, strokeWidth: style.strokeWidth ?? S.endStrokeWidth } },
            { kind: 'ellipse', cx, cy, rx: S.endInner, ry: S.endInner, paint: { fill: style.fill ?? S.special, stroke: style.fill ?? S.special, strokeWidth: 1 } },
          ],
        });
      }
      case 'choice': {
        const h = S.choiceSize / 2;
        const pts: Array<[number, number]> = [[0, -h], [h, 0], [0, h], [-h, 0]];
        return withNote({
          id, width: 2 * h, height: 2 * h, outline: pts, portSpan: 0.7 * h,
          draw: (cx, cy) => [{ kind: 'polygon', points: pts.map(([x, y]) => [x + cx, y + cy] as [number, number]), paint: { fill: style.fill ?? S.stateFill, stroke: style.stroke ?? S.stateStroke, strokeWidth: style.strokeWidth ?? S.strokeWidth, dash: style.dash } }],
        });
      }
      case 'fork': case 'join': {
        const w = vertical ? S.barLength : S.barThickness, h = vertical ? S.barThickness : S.barLength;
        return withNote({ id, width: w, height: h, outline: rectOutline(w, h), portSpan: S.barLength * 0.8, draw: (cx, cy) => [{ kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, paint: special }] });
      }
      case 'state': {
        const text = { size: S.fontSize, bold: style.bold, italic: style.italic, anchor: 'middle' as const, color: style.color ?? S.textColor, lineHeight: S.lineHeight };
        const paint = { fill: style.fill ?? S.stateFill, stroke: style.stroke ?? S.stateStroke, strokeWidth: style.strokeWidth ?? S.strokeWidth, dash: style.dash };
        const title = wrapText(s.descriptions[0] ?? id, S.fontSize, S.wrapWidth, style.bold);
        const rest = s.descriptions.length > 1 ? wrapText(s.descriptions.slice(1).join('\n'), S.fontSize, S.wrapWidth, style.bold) : [];
        const tw = Math.max(linesWidth(title, S.fontSize, style.bold), linesWidth(rest, S.fontSize, style.bold));
        const w = Math.max(S.minWidth, tw + 2 * S.padX);
        const top = title.length * S.lineHeight + 2 * S.padY;
        const h = top + (rest.length ? rest.length * S.lineHeight + 2 * S.padY : 0);
        return withNote({
          id, width: w, height: h, outline: rectOutline(w, h), portSpan: (vertical ? w : h) * 0.7,
          draw: (cx, cy) => {
            const x = cx - w / 2, y = cy - h / 2;
            const out: Shape[] = [{ kind: 'rect', x, y, w, h, r: S.radius, paint }, { kind: 'text', x: cx, y: y + top / 2, lines: title, ...text }];
            if (rest.length) {
              out.push({ kind: 'line', x1: x, y1: y + top, x2: x + w, y2: y + top, paint: { stroke: paint.stroke, strokeWidth: paint.strokeWidth } });
              out.push({ kind: 'text', x: cx, y: y + top + (h - top) / 2, lines: rest, ...text });
            }
            return out;
          },
        });
      }
    }
  }

  return renderGraph(graphOf(undefined, d.direction));
}

/** A drawn scene's shapes, copied, its top left at (x, y) */
function placed(scene: Scene, x: number, y: number): Shape[] {
  return scene.shapes.map(s => {
    // translate gives a polygon new points, so a shallow copy is enough
    const copy = { ...s };
    translate(copy, x, y);
    return copy;
  });
}

function noteLayout(text: string) {
  const lines = wrapText(text, S.noteFontSize, S.noteWrap);
  return { lines, width: linesWidth(lines, S.noteFontSize) + 2 * S.notePadX, height: lines.length * S.noteLineHeight + 2 * S.notePadY };
}

function noteShapes(lines: string[], x: number, y: number, w: number, h: number): Shape[] {
  return [
    { kind: 'rect', x, y, w, h, paint: { fill: S.noteFill, stroke: S.noteStroke, strokeWidth: S.noteStrokeWidth } },
    { kind: 'text', x: x + w / 2, y: y + h / 2, lines, size: S.noteFontSize, anchor: 'middle', color: S.noteColor, lineHeight: S.noteLineHeight },
  ];
}

/** `n` with its notes beside it, across the way the diagram runs, so no
 *  transition runs through them: left of it or right of it top to bottom,
 *  above it (left of) or below it (right of) left to right, as Mermaid
 *  lays out a note and its state there; those on one side one after
 *  another along the ranks, each joined to it by a dashed line. Room for
 *  a loop back to it, where it has one, is kept next to it, the notes on
 *  that side beyond it. */
function besideNotes(n: GraphNode, notes: StateNode['notes'], loop: { side: 'before' | 'after'; room: number } | undefined, vertical: boolean): GraphNode {
  const sides = {
    before: notes.filter(x => x.side === 'left').map(x => noteLayout(x.text)),
    after: notes.filter(x => x.side === 'right').map(x => noteLayout(x.text)),
  };
  type Note = ReturnType<typeof noteLayout>;
  const across = (x: Note) => vertical ? x.width : x.height, along = (x: Note) => vertical ? x.height : x.width;
  const loopRoom = (side: 'before' | 'after') => loop?.side === side ? loop.room : 0;
  const room = (side: 'before' | 'after') => loopRoom(side) + (sides[side].length ? S.noteGap + maxOf(sides[side].map(across)) : 0);
  const depth = (list: Note[]) => list.reduce((t, x) => t + along(x), 0) + Math.max(0, list.length - 1) * S.noteStack;
  return {
    ...n,
    loopSide: loop?.side,
    beside: { before: room('before'), after: room('after'), depth: Math.max(depth(sides.before), depth(sides.after)) },
    draw: (cx, cy) => {
      const shapes = n.draw(cx, cy);
      const dash = { stroke: S.noteStroke, strokeWidth: S.noteStrokeWidth, dash: S.noteDash };
      for (const side of ['before', 'after'] as const) {
        const list = sides[side], sign = side === 'after' ? 1 : -1;
        // Along the ranks, from the state's center; the line leaves the
        // state level with its note, or at its nearest corner
        let at = -depth(list) / 2;
        for (const note of list) {
          const mid = at + along(note) / 2;
          at += along(note) + S.noteStack;
          if (vertical) {
            const edge = cx + sign * n.width / 2, near = edge + sign * (loopRoom(side) + S.noteGap);
            const y = cy + mid, y0 = cy + Math.max(-n.height / 2, Math.min(n.height / 2, mid));
            shapes.push({ kind: 'line', x1: edge, y1: y0, x2: near, y2: y, paint: dash });
            pushAll(shapes, noteShapes(note.lines, side === 'after' ? near : near - note.width, y - note.height / 2, note.width, note.height));
          } else {
            const edge = cy + sign * n.height / 2, near = edge + sign * (loopRoom(side) + S.noteGap);
            const x = cx + mid, x0 = cx + Math.max(-n.width / 2, Math.min(n.width / 2, mid));
            shapes.push({ kind: 'line', x1: x0, y1: edge, x2: x, y2: near, paint: dash });
            pushAll(shapes, noteShapes(note.lines, x - note.width / 2, side === 'after' ? near : near - note.height, note.width, note.height));
          }
        }
      }
      return shapes;
    },
  };
}

/** A note as a node of its own (on a composite drawn round its states) */
function noteNode(id: string, text: string, vertical: boolean): GraphNode {
  const note = noteLayout(text);
  return {
    id, width: note.width, height: note.height, outline: rectOutline(note.width, note.height), portSpan: (vertical ? note.width : note.height) * 0.7,
    draw: (cx, cy) => noteShapes(note.lines, cx - note.width / 2, cy - note.height / 2, note.width, note.height),
  };
}

/** A composite's box: its body, the band at its top with its rounded top
 *  corners, and the title centered in the band */
function compositeFrame(b: Box, lines: string[], bandH: number, style: StyleProps, depth: number): { under: Shape[]; over: Shape[] } {
  const r = S.radius, k = r * K;
  const stroke = style.stroke ?? S.compositeStroke, strokeWidth = style.strokeWidth ?? S.compositeStrokeWidth;
  const { x, y, width: w } = b;
  const band = 'M' + num(x) + ' ' + num(y + bandH) + ' L' + num(x) + ' ' + num(y + r)
    + ' C' + num(x) + ' ' + num(y + r - k) + ' ' + num(x + r - k) + ' ' + num(y) + ' ' + num(x + r) + ' ' + num(y)
    + ' L' + num(x + w - r) + ' ' + num(y)
    + ' C' + num(x + w - r + k) + ' ' + num(y) + ' ' + num(x + w) + ' ' + num(y + r - k) + ' ' + num(x + w) + ' ' + num(y + r)
    + ' L' + num(x + w) + ' ' + num(y + bandH) + ' Z';
  return {
    under: [
      { kind: 'rect', x, y, w, h: b.height, r, paint: { fill: style.fill ?? S.bodyFills[depth % S.bodyFills.length], stroke, strokeWidth, dash: style.dash } },
      { kind: 'path', d: band, paint: { fill: S.bandFill, stroke, strokeWidth, dash: style.dash } },
    ],
    over: [{ kind: 'text', x: x + w / 2, y: y + bandH / 2, lines, size: S.fontSize, bold: style.bold, italic: style.italic, anchor: 'middle', color: style.color ?? S.titleColor, lineHeight: S.lineHeight }],
  };
}
