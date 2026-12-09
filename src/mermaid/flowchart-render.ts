// A flowchart drawn: each node's shape sized to its label, laid out and
// joined by edges as graph-render.ts draws a graph; subgraphs as boxes with
// their titles at the top left.

import { fontPx, MermaidError, type StyleProps } from './common';
import type { Direction, FlowAsset, Flowchart, NodeShape } from './flowchart-parse';
import { renderPlaced, type PlacedLabel, type PlacedNode } from './flowchart-placed';
import { metaGeometry } from './flowchart-shapes';
import { renderGraph, type GraphCluster, type GraphEdge, type GraphNode } from './graph-render';
import { num, textLines, type Paint, type Scene, type Shape } from './scene';
import { layoutSpans, type LabelSpan } from './styled-label';
import { linesWidth, wrapLabel, wrapText } from './text-metrics';
import { THEME } from './theme';

/** The most nodes and edges a flowchart may have: past these, layout's
 *  passes would take too long to run on each keystroke */
export const MAX_NODES = 250;
/** The most dummy nodes long edges may add */
const MAX_SPAN_TOTAL = 4000;

export type Geometry = {
  width: number;
  height: number;
  /** Its outline, around its center, which edges are clipped to */
  outline: Array<[number, number]>;
  /** Its shapes, drawn at its center */
  draw: (cx: number, cy: number, paint: Paint) => Shape[];
  /** Where its label's center is, from its own, where not there */
  labelDx?: number;
  labelDy?: number;
  noLabel?: boolean;
  /** Edges meet it near its middle, as a circle's */
  narrow?: boolean;
  /** Edges and loops meet its outline itself (a metadata shape's) */
  outer?: boolean;
};

const T = THEME.flowchart;

/** Points on an ellipse's arc, from angle a0 to a1 (radians) */
function arc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, steps = 16): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * i / steps;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

const K = 0.5522847498; // a quarter ellipse as a cubic

/** A node's shape around a label `tw` by `th`, at the size the label
 *  gives it; or, for a shape that stretches (all but a stadium, a circle
 *  and a diamond), at `cell`'s size where given, as a block diagram draws
 *  a block in its cell. A slanted or pointed side keeps the inset its own
 *  height gives it, so in a taller cell its corners never cross */
export function geometry(shape: NodeShape, tw: number, th: number, dir: Direction = 'TB', asset?: FlowAsset, cell?: { width: number; height: number }): Geometry {
  const px = T.padX, py = T.padY;
  let w = Math.max(T.minWidth, tw + 2 * px), h = th + 2 * py;
  const ownH = h;
  if (cell && !['stadium', 'circle', 'doublecircle', 'diamond'].includes(shape)) ({ width: w, height: h } = cell);
  const rect = (rw: number, rh: number): Array<[number, number]> => [[-rw / 2, -rh / 2], [rw / 2, -rh / 2], [rw / 2, rh / 2], [-rw / 2, rh / 2]];
  const shift = (pts: Array<[number, number]>, cx: number, cy: number) => pts.map(([x, y]) => [x + cx, y + cy] as [number, number]);
  switch (shape) {
    case 'rect': case 'rounded': {
      const r = shape === 'rect' ? T.cornerRadius : Math.min(T.roundedRadius, h / 2);
      return { width: w, height: h, outline: rect(w, h), draw: (cx, cy, paint) => [{ kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, r, paint }] };
    }
    case 'stadium': {
      w = Math.max(T.minWidth, tw + h);
      const r = h / 2;
      const outline = [...arc(w / 2 - r, 0, r, r, -Math.PI / 2, Math.PI / 2), ...arc(-w / 2 + r, 0, r, r, Math.PI / 2, Math.PI * 1.5)];
      return { width: w, height: h, outline, draw: (cx, cy, paint) => [{ kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, r, paint }] };
    }
    case 'subroutine': {
      if (!cell) w += 2 * T.subroutineInset;
      const i = T.subroutineInset;
      return {
        width: w, height: h, outline: rect(w, h), draw: (cx, cy, paint) => [
          { kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, paint },
          { kind: 'line', x1: cx - w / 2 + i, y1: cy - h / 2, x2: cx - w / 2 + i, y2: cy + h / 2, paint: { ...paint, fill: 'none' } },
          { kind: 'line', x1: cx + w / 2 - i, y1: cy - h / 2, x2: cx + w / 2 - i, y2: cy + h / 2, paint: { ...paint, fill: 'none' } },
        ],
      };
    }
    case 'cylinder': {
      const ry = Math.min(T.cylinderRy, w / 6);
      if (!cell) h += 2 * ry;
      return {
        width: w, height: h, outline: rect(w, h), draw: (cx, cy, paint) => {
          const l = cx - w / 2, r = cx + w / 2, top = cy - h / 2 + ry, bot = cy + h / 2 - ry, rx = w / 2;
          const kx = rx * K, ky = ry * K;
          // The body: down the left side, the bottom's front arc, up the
          // right side, the top's back arc
          const body = 'M' + num(l) + ' ' + num(top) + ' L' + num(l) + ' ' + num(bot)
            + ' C' + num(l) + ' ' + num(bot + ky) + ' ' + num(cx - kx) + ' ' + num(bot + ry) + ' ' + num(cx) + ' ' + num(bot + ry)
            + ' C' + num(cx + kx) + ' ' + num(bot + ry) + ' ' + num(r) + ' ' + num(bot + ky) + ' ' + num(r) + ' ' + num(bot)
            + ' L' + num(r) + ' ' + num(top)
            + ' C' + num(r) + ' ' + num(top - ky) + ' ' + num(cx + kx) + ' ' + num(top - ry) + ' ' + num(cx) + ' ' + num(top - ry)
            + ' C' + num(cx - kx) + ' ' + num(top - ry) + ' ' + num(l) + ' ' + num(top - ky) + ' ' + num(l) + ' ' + num(top) + ' Z';
          // The top's front arc
          const rim = 'M' + num(l) + ' ' + num(top)
            + ' C' + num(l) + ' ' + num(top + ky) + ' ' + num(cx - kx) + ' ' + num(top + ry) + ' ' + num(cx) + ' ' + num(top + ry)
            + ' C' + num(cx + kx) + ' ' + num(top + ry) + ' ' + num(r) + ' ' + num(top + ky) + ' ' + num(r) + ' ' + num(top);
          return [{ kind: 'path', d: body, paint }, { kind: 'path', d: rim, paint: { ...paint, fill: 'none' } }];
        },
      };
    }
    case 'circle': case 'doublecircle': {
      const r0 = Math.max(tw / 2 + px * 0.6, th / 2 + py, T.minCircleRadius);
      const r = shape === 'doublecircle' ? r0 + T.doubleCircleGap : r0;
      return {
        width: 2 * r, height: 2 * r, outline: arc(0, 0, r, r, 0, Math.PI * 2, 48), draw: (cx, cy, paint) => {
          const out: Shape[] = [{ kind: 'ellipse', cx, cy, rx: r, ry: r, paint }];
          if (shape === 'doublecircle') out.push({ kind: 'ellipse', cx, cy, rx: r0, ry: r0, paint: { ...paint, fill: 'none' } });
          return out;
        },
      };
    }
    case 'diamond': {
      // A rhombus around the label's box (half sizes x0, y0): half
      // diagonals a, b with x0/a + y0/b = 1, a little wider than tall
      const x0 = tw / 2 + px * 0.5, y0 = th / 2 + py * 0.6;
      const a = x0 + y0 * 1.25, b = y0 * a / (a - x0);
      const pts: Array<[number, number]> = [[0, -b], [a, 0], [0, b], [-a, 0]];
      return { width: 2 * a, height: 2 * b, outline: pts, draw: (cx, cy, paint) => [{ kind: 'polygon', points: shift(pts, cx, cy), paint }] };
    }
    case 'hexagon': {
      const i = ownH / 4;
      if (!cell) w += 2 * i;
      const pts: Array<[number, number]> = [[-w / 2 + i, -h / 2], [w / 2 - i, -h / 2], [w / 2, 0], [w / 2 - i, h / 2], [-w / 2 + i, h / 2], [-w / 2, 0]];
      return { width: w, height: h, outline: pts, draw: (cx, cy, paint) => [{ kind: 'polygon', points: shift(pts, cx, cy), paint }] };
    }
    case 'flag': {
      const i = ownH / 4;
      if (!cell) w += i;
      const pts: Array<[number, number]> = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2 + i, 0]];
      return { width: w, height: h, outline: pts, draw: (cx, cy, paint) => [{ kind: 'polygon', points: shift(pts, cx, cy), paint }] };
    }
    case 'lean-right': case 'lean-left': case 'trapezoid': case 'trapezoid-alt': {
      const s = ownH * 0.35;
      if (!cell) w += s * (shape.startsWith('lean') ? 1 : 2);
      const pts: Array<[number, number]> =
        shape === 'lean-right' ? [[-w / 2 + s, -h / 2], [w / 2, -h / 2], [w / 2 - s, h / 2], [-w / 2, h / 2]]
          : shape === 'lean-left' ? [[-w / 2, -h / 2], [w / 2 - s, -h / 2], [w / 2, h / 2], [-w / 2 + s, h / 2]]
            : shape === 'trapezoid' ? [[-w / 2 + s, -h / 2], [w / 2 - s, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
              : [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2 - s, h / 2], [-w / 2 + s, h / 2]];
      return { width: w, height: h, outline: pts, draw: (cx, cy, paint) => [{ kind: 'polygon', points: shift(pts, cx, cy), paint }] };
    }
    default:
      return metaGeometry(shape, tw, th, w, h, dir, asset)!;
  }
}

/** A shape that keeps its own proportions in a block's cell (a stadium,
 *  a circle, a diamond), stretched to fill a box w by h, as a placed node's
 *  box gives it (see flowchart-layout.ts); undefined for any other */
function stretched(shape: NodeShape, w: number, h: number): Geometry | undefined {
  const rect = (r: number): Geometry => ({ width: w, height: h, outline: [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], draw: (cx, cy, paint) => [{ kind: 'rect', x: cx - w / 2, y: cy - h / 2, w, h, r, paint }] });
  switch (shape) {
    case 'stadium': {
      // Its round ends on its shorter sides: left and right, or top and bottom
      const r = Math.min(w, h) / 2;
      const outline = w >= h
        ? [...arc(w / 2 - r, 0, r, r, -Math.PI / 2, Math.PI / 2), ...arc(-w / 2 + r, 0, r, r, Math.PI / 2, Math.PI * 1.5)]
        : [...arc(0, h / 2 - r, r, r, 0, Math.PI), ...arc(0, -h / 2 + r, r, r, Math.PI, Math.PI * 2)];
      return { ...rect(r), outline };
    }
    case 'circle': case 'doublecircle': {
      const gap = shape === 'doublecircle' ? T.doubleCircleGap : 0;
      return {
        width: w, height: h, outline: arc(0, 0, w / 2, h / 2, 0, Math.PI * 2, 48), draw: (cx, cy, paint) => {
          const out: Shape[] = [{ kind: 'ellipse', cx, cy, rx: w / 2, ry: h / 2, paint }];
          if (gap) out.push({ kind: 'ellipse', cx, cy, rx: Math.max(0, w / 2 - gap), ry: Math.max(0, h / 2 - gap), paint: { ...paint, fill: 'none' } });
          return out;
        },
      };
    }
    case 'diamond': {
      const pts: Array<[number, number]> = [[0, -h / 2], [w / 2, 0], [0, h / 2], [-w / 2, 0]];
      return { width: w, height: h, outline: pts, draw: (cx, cy, paint) => [{ kind: 'polygon', points: pts.map(([x, y]) => [x + cx, y + cy] as [number, number]), paint }] };
    }
    default: return undefined;
  }
}

function mergeStyle(base: StyleProps, ...over: StyleProps[]): StyleProps {
  const out = { ...base };
  for (const o of over) Object.assign(out, o);
  return out;
}


/** A label laid out in its style: at the font-size the style gives it
 *  (`size` px where none), in its bold and italic, its styled pieces each
 *  in their own (see styled-label.ts); its lines wrapped as wrapLabel
 *  wraps them, or as wrapText (`ownLines` false). Its text shape's fields
 *  but for where it's drawn, and the room it takes */
function layoutLabel(text: string, spans: readonly LabelSpan[] | undefined, style: StyleProps, size: number, lineHeight: number, maxW: number, ownLines = true): PlacedLabel {
  const px = fontPx(style.fontSize, size), lh = style.lineHeight ?? lineHeight * px / size;
  const face = { ...(style.bold ? { bold: true } : {}), ...(style.italic ? { italic: true } : {}) };
  if (spans) {
    const l = layoutSpans(spans, { size: px, lineHeight: lh, bold: !!style.bold, italic: !!style.italic }, maxW, ownLines);
    return { width: l.width, height: l.height, text: { lines: l.lines, runs: l.runs, size: px, ...face, lineHeight: lh }, ...(l.rules ? { rules: l.rules } : {}) };
  }
  const lines = ownLines ? wrapLabel(text, px, maxW, style.bold, style.italic) : wrapText(text, px, maxW, style.bold, false, style.italic);
  return { width: linesWidth(lines, px, style.bold, style.italic), height: lines.length * lh, text: { lines, size: px, ...face, lineHeight: lh } };
}

/** The flowchart as a scene */
export function renderFlowchart(chart: Flowchart): Scene {
  if (chart.nodes.size > MAX_NODES) throw new MermaidError('Too many nodes to draw (' + chart.nodes.size + '; at most ' + MAX_NODES + ')');
  if (chart.edges.reduce((s, e) => s + e.length, 0) > MAX_SPAN_TOTAL) throw new MermaidError('Edges too long to draw');
  const vertical = chart.direction === 'TB' || chart.direction === 'BT';

  const nodes: GraphNode[] = [];
  const looks: PlacedNode[] = [];
  for (const node of chart.nodes.values()) {
    // The default class only where no class of the node's is defined
    const own = node.classes.filter(c => chart.classDefs.has(c));
    const style = mergeStyle({}, ...(own.length ? own.map(c => chart.classDefs.get(c)!) : [chart.classDefs.get('default') ?? {}]), node.style);
    const paint: Paint = { fill: style.fill ?? T.nodeFill, stroke: style.stroke ?? T.nodeStroke, strokeWidth: style.strokeWidth ?? T.nodeStrokeWidth, dash: style.dash };
    const color = style.color ?? T.textColor;
    const ruleColor = paint.stroke && paint.stroke !== 'none' ? paint.stroke : color;
    /** Its shape around a label tw by th, in a box of its own size or of
     *  `cell`'s; a box's corners rounded as its style's rx says */
    const shapeOf = (tw: number, th: number, cell?: { width: number; height: number }) => {
      const geo = geometry(node.shape, tw, th, chart.direction, node.asset, cell);
      const radius = style.radius !== undefined && (node.shape === 'rect' || node.shape === 'rounded') ? Math.min(style.radius, geo.width / 2, geo.height / 2) : undefined;
      const draw = radius === undefined ? geo.draw : (cx: number, cy: number, p: Paint) => geo.draw(cx, cy, p).map(sh => sh.kind === 'rect' ? { ...sh, r: radius } : sh);
      return { ...geo, draw };
    };
    if (chart.layout) {
      looks.push({
        id: node.id, color, ruleColor,
        label: maxW => layoutLabel(node.label, node.spans, style, T.fontSize, T.lineHeight, maxW),
        shape: (tw, th, w, h) => {
          const geo = stretched(node.shape, w, h) ?? shapeOf(tw, th, { width: w, height: h });
          // A cylinder's label sits below its top's rim
          const rim = node.shape === 'cylinder' ? Math.min(T.cylinderRy, w / 6) / 2 : 0;
          return { outline: geo.outline, draw: (cx, cy) => geo.draw(cx, cy, paint), labelDx: geo.labelDx ?? 0, labelDy: (geo.labelDy ?? 0) + rim, noLabel: !!geo.noLabel };
        },
      });
      continue;
    }
    // A diamond's narrower wrap keeps a long label from making it huge; a
    // label broken into lines of its own, as with <br>, has its lines
    // kept as wide as any node's (see wrapLabel)
    const maxW = node.shape === 'diamond' && !node.label.includes('\n') ? T.diamondWrap : T.wrapWidth;
    const label = layoutLabel(node.label, node.spans, style, T.fontSize, T.lineHeight, maxW);
    const tw = label.width, th = label.height;
    const geo = shapeOf(tw, th);
    const narrow = ['diamond', 'circle', 'doublecircle'].includes(node.shape) || geo.narrow;
    nodes.push({
      id: node.id, width: geo.width, height: geo.height, outline: geo.outline,
      portSpan: (vertical ? geo.width : geo.height) * (narrow ? 0.35 : 0.7),
      onOutline: geo.outer,
      draw: (cx, cy) => {
        // A cylinder's label sits below its top's rim
        const ty = node.shape === 'cylinder' ? cy + Math.min(T.cylinderRy, geo.width / 6) / 2 : cy;
        const shapes = geo.draw(cx, cy, paint);
        if (geo.noLabel) return shapes;
        const text: Shape = { kind: 'text', x: cx + (geo.labelDx ?? 0), y: ty + (geo.labelDy ?? 0), ...label.text, anchor: 'middle', color };
        shapes.push(text);
        // Each rule across the label, at its line's middle
        if (label.rules && text.kind === 'text') {
          let top = text.y - th / 2;
          textLines(text).forEach((line, i) => {
            const ry = top + line.height / 2;
            top += line.height;
            if (label.rules!.has(i)) shapes.push({ kind: 'line', x1: text.x - tw / 2, y1: ry, x2: text.x + tw / 2, y2: ry, paint: { stroke: label.rules!.get(i) ?? ruleColor, strokeWidth: 1 } });
          });
        }
        return shapes;
      },
    });
  }

  const edges: GraphEdge[] = chart.edges.map(e => {
    const style = e.style;
    return {
      from: e.from, to: e.to, label: e.label, invisible: e.stroke === 'invisible', minlen: e.length,
      color: style.stroke && style.stroke !== 'none' ? style.stroke : T.edgeColor,
      width: style.strokeWidth ?? (e.stroke === 'thick' ? T.thickWidth : T.edgeWidth),
      dash: style.dash ?? (e.stroke === 'dotted' ? T.dottedDash : undefined),
      labelColor: style.color, head: e.head,
      ...(e.labelSpans ? { labelSpans: e.labelSpans } : {}),
      ...(style.fontSize || style.bold || style.italic || style.lineHeight ? { labelStyle: { size: fontPx(style.fontSize, T.labelFontSize), bold: style.bold, italic: style.italic, lineHeight: style.lineHeight } } : {}), tail: e.tail, curve: e.curve,
    };
  });

  // A title's room: its width in Calibri, and some to spare for a wider
  // font where Calibri isn't, as the preview's on macOS or Linux, which a
  // node's padding gives its label
  const clusters: GraphCluster[] = [...chart.subgraphs.values()].map(sg => {
    const style = mergeStyle({}, ...sg.classes.map(c => chart.classDefs.get(c) ?? {}), sg.style);
    const title = sg.title ? layoutLabel(sg.title, sg.titleSpans, { bold: true, ...style }, T.titleFontSize, T.titleLineHeight, T.wrapWidth * 1.5, false) : undefined;
    const fill = style.fill ?? T.clusterFill;
    return {
      id: sg.id, parent: sg.parent, nodes: sg.nodes, children: sg.children,
      titleWidth: (title?.width ?? 0) * T.fallbackSlack,
      titleHeight: title ? title.height + T.titleGap : 0,
      // Its title at the top left, on the box's fill
      draw: b => {
        const under: Shape[] = [{ kind: 'rect', x: b.x, y: b.y, w: b.width, h: b.height, r: T.clusterRadius, paint: { fill, stroke: style.stroke ?? T.clusterStroke, strokeWidth: style.strokeWidth ?? T.clusterStrokeWidth, dash: style.dash } }];
        const over: Shape[] = [];
        if (title) {
          const ty = b.y + T.clusterPad * 0.6 + title.height / 2;
          const w = title.width, h = title.height;
          if (fill !== 'none') over.push({ kind: 'rect', x: b.x + T.clusterPad - 3, y: ty - h / 2, w: w + 6, h, r: 2, paint: { fill } });
          over.push({ kind: 'text', x: b.x + T.clusterPad, y: ty, ...title.text, anchor: 'start', color: style.color ?? T.titleColor });
        }
        return { under, over };
      },
    };
  });
  const scene = chart.layout ? renderPlaced(chart.layout, looks, edges, clusters) : renderGraph({ direction: chart.direction, nodes, edges, clusters });
  const warnings = [...chart.layoutWarnings ?? [], ...scene.warnings ?? []];
  if (warnings.length) scene.warnings = warnings;
  return scene;
}
