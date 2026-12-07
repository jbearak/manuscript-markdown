// A Venn diagram drawn as Mermaid draws one: its circles placed by
// venn-layout.ts (venn.js's method), with the pairs of a union of three
// sets or more given an overlap where none is written (a quarter of the
// smaller set), as Mermaid adds them; each set's label in its own part
// and each union's in its overlap, at the point farthest from the part's
// edges; text nodes in a grid in their part; and the title above.
//
// Mermaid fills each circle with its color at 0.1 opacity and outlines it
// in that color; where circles overlap, their fills show through each
// other. A diagram here has no opacity, so each part where circles
// overlap is drawn as its own shape, filled with the color their tints
// laid one over another show: every circle's tint first, then each
// group's overlap, pairs first, then threes, and so on, each over the
// smaller groups' within it. Once the overlaps cover V.overlapBudget
// times the picture's box (as many sets each overlapping all the others
// would), deeper ones are left out, their part showing the tint of the
// overlap round it, so the PNG beside the SVG draws quickly; then, of
// the paints left, one another of them covers whole is left out.
// Outlines go over every fill, then labels. A
// union's own fill (style A,B fill:…) is solid over the tints, as
// Mermaid draws it. Sets take the categorical palette's colors in the
// order written; a set's label is its color darkened, as Mermaid's is;
// a union's label and text nodes are in the text color. Arcs are cubic
// Béziers, as the PNG and PDF drawers read paths of M, L, C and Z only.
// The picture is cropped to what's drawn, and is no wider than a 6.5-inch
// column where its labels fit inside the circles.

import { maxOf, pushAll } from '../arrays';
import { composite, darken, decodeLabel } from './common';
import { arcCurves, fitShapes, translate } from './drawing';
import { num, type Scene, type Shape } from './scene';
import { linesWidth, widestGrapheme, wrapText } from './text-metrics';
import { THEME } from './theme';
import { areaKey, distance, intersectionArea, layoutVenn, type Circle, type Point, type VennInput } from './venn-layout';
import type { VennArea, VennChart, VennText } from './venn-parse';

const V = THEME.venn;

/** `areas` with each pair of a union of three sets or more that has no
 *  union of its own given one a quarter the size of its smaller set, as
 *  Mermaid's renderer adds them, so the larger union has a part to show */
function withImpliedPairs(areas: readonly VennArea[]): VennInput[] {
  const out: VennInput[] = [...areas];
  const have = new Set(areas.map(a => areaKey(a.sets)));
  const sizes = new Map(areas.filter(a => a.sets.length === 1).map(a => [a.sets[0], a.size]));
  for (const area of areas) {
    if (area.sets.length < 3) continue;
    for (let i = 0; i < area.sets.length; i++) for (let j = i + 1; j < area.sets.length; j++) {
      const pair = [area.sets[i], area.sets[j]];
      if (have.has(areaKey(pair))) continue;
      have.add(areaKey(pair));
      out.push({ sets: pair, size: Math.min(sizes.get(pair[0])!, sizes.get(pair[1])!) / 4 });
    }
  }
  return out;
}

/** The outline of where all of `circles` overlap, or undefined where
 *  they don't */
function regionPath(circles: readonly Circle[]): string | undefined {
  return region(circles)?.d;
}

/** Where all of `circles` overlap, its outline and its area, or undefined
 *  where they don't */
function region(circles: readonly Circle[]): { d: string; area: number } | undefined {
  const { arcs, area } = intersectionArea(circles);
  if (arcs.length === 0) return undefined;
  return { d: outline(arcs), area };
}

function outline(arcs: ReturnType<typeof intersectionArea>['arcs']): string {
  const at = (p: Point) => num(p.x) + ' ' + num(p.y);
  if (arcs.length === 1) {
    const c = arcs[0].circle;
    return 'M' + at({ x: c.x + c.radius, y: c.y }) + arcCurves(c.x, c.y, c.radius, 0, 2 * Math.PI) + ' Z';
  }
  // Each arc from its p2 to its p1, clockwise on the page
  let d = 'M' + at(arcs[0].p2);
  for (const { circle: c, p1, p2 } of arcs) {
    const a0 = Math.atan2(p2.y - c.y, p2.x - c.x);
    let sweep = Math.atan2(p1.y - c.y, p1.x - c.x) - a0;
    while (sweep < 0) sweep += 2 * Math.PI;
    d += arcCurves(c.x, c.y, c.radius, a0, a0 + sweep);
  }
  return d + ' Z';
}

/** The groups of circles (by index) that overlap, each circle alone
 *  first, then pairs, threes and so on, each its circles' indexes in
 *  order, with the area where they all overlap */
function overlappingGroups(circles: readonly Circle[]): Array<{ members: number[]; area: number }> {
  const out = circles.map((c, i) => ({ members: [i], area: Math.PI * c.radius * c.radius }));
  let level = out;
  while (level.length) {
    const next: typeof out = [];
    for (const { members } of level) {
      for (let j = members[members.length - 1] + 1; j < circles.length; j++) {
        const c = circles[j];
        if (!members.every(i => distance(circles[i], c) < circles[i].radius + c.radius)) continue;
        const bigger = [...members, j];
        const area = intersectionArea(bigger.map(i => circles[i])).area;
        if (area > 1e-6) next.push({ members: bigger, area });
      }
    }
    pushAll(out, next);
    level = next;
  }
  return out;
}

/** Of `groups`, those whose part no other of them covers whole:
 *  none of one more circle overlapping on all of it. Where circles are
 *  one (A and B, say), the parts of A, of B and of A∩B are one, and only
 *  A∩B's is drawn */
function uncovered<T extends { members: number[]; area: number }>(groups: readonly T[], count: number): T[] {
  const areas = new Map(groups.map(g => [g.members.join(), g.area]));
  return groups.filter(g => {
    for (let j = 0; j < count; j++) {
      if (g.members.includes(j)) continue;
      const bigger = areas.get([...g.members, j].sort((a, b) => a - b).join());
      if (bigger !== undefined && bigger >= g.area * (1 - 1e-6)) return false;
    }
    return true;
  });
}

interface Layer { members: number[]; area: number; fill: string; d: string }

/** Of a union's `layers`, in the order drawn, each its circles' indexes in
 *  order, those no later one covers whole: one of the same circles, or of
 *  one more, with as much area */
function uncoveredLayers(layers: readonly Layer[], count: number): Layer[] {
  const last = new Map<string, { index: number; area: number }>();
  layers.forEach((l, index) => last.set(l.members.join(), { index, area: l.area }));
  return layers.filter((l, k) => {
    const same = last.get(l.members.join())!;
    if (same.index > k) return false;
    for (let j = 0; j < count; j++) {
      if (l.members.includes(j)) continue;
      const bigger = last.get([...l.members, j].sort((a, b) => a - b).join());
      if (bigger && bigger.index > k && bigger.area >= l.area * (1 - 1e-6)) return false;
    }
    return true;
  });
}

interface TextBlock { lines: string[]; size: number; lineHeight: number; color: string }

export function renderVenn(chart: VennChart): Scene {
  const areas = withImpliedPairs(chart.areas);
  const { circles, centres } = layoutVenn(areas, V.width, V.height, V.padding);
  const ids = [...circles.keys()];
  const list = ids.map(id => circles.get(id)!);
  const looks = ids.map((id, i) => {
    const style = chart.styles.get(id) ?? {};
    const palette = THEME.categorical[i % THEME.categorical.length];
    const base = style.fill && style.fill !== 'none' ? style.fill : palette;
    return {
      base,
      alpha: style.fill === 'none' ? 0 : (style.fillAlpha ?? 1) * (style.fillOpacity ?? V.fillOpacity),
      stroke: style.stroke ?? base,
      strokeWidth: style.strokeWidth ?? V.strokeWidth,
      label: style.color ?? darken(base, V.labelDarken),
    };
  });

  const shapes: Shape[] = [];
  // The paints within the budget, then of those, the ones no other of
  // them covers: a fill whose cover is past the budget stays
  let budget = V.overlapBudget * V.width * V.height;
  const painted: Array<{ members: number[]; area: number }> = [];
  for (const g of overlappingGroups(list)) {
    if (g.members.every(i => looks[i].alpha === 0)) continue;
    if (g.members.length > 1 && (budget -= g.area) < 0) break;
    painted.push(g);
  }
  const drawn: Array<{ members: number[]; area: number; fill: string }> = [];
  for (const { members, area } of uncovered(painted, list.length)) {
    let fill = '#ffffff';
    for (const i of members) fill = composite(looks[i].base, looks[i].alpha, fill);
    drawn.push({ members, area, fill });
    if (members.length === 1) {
      const c = list[members[0]];
      shapes.push({ kind: 'ellipse', cx: c.x, cy: c.y, rx: c.radius, ry: c.radius, paint: { fill } });
      continue;
    }
    const d = regionPath(members.map(i => list[i]));
    if (d) shapes.push({ kind: 'path', d, paint: { fill } });
  }
  // A union's fill over its part. Where its color has an opacity, it's
  // laid over each paint drawn in its part, earlier unions' too, in the
  // order they're drawn, from the white under them all: what shows through
  // is what's there. Only the layers no later one covers whole are drawn.
  // Where they'd be past the budget, or need more checks than it allows,
  // the union is one layer, over the last paint found in its part
  let overlayBudget = V.unionBudget * V.width * V.height;
  let checks = V.unionChecks;
  for (const area of areas) {
    const style = chart.styles.get(areaKey(area.sets));
    const alpha = style?.fillAlpha ?? 1;
    if (area.sets.length < 2 || !style?.fill || style.fill === 'none' || !(alpha > 0) || !area.sets.every(s => circles.has(s))) continue;
    const own = area.sets.map(s => ids.indexOf(s)).sort((a, b) => a - b);
    const whole = region(own.map(i => list[i]));
    if (!whole) continue;
    const layer = (members: number[], part: { d: string; area: number }, under: string): Layer =>
      ({ members, area: part.area, fill: composite(style.fill!, alpha, under), d: part.d });
    let layers: Layer[] = [layer(own, whole, '#ffffff')];
    let complete = true, lastUnder = '#ffffff';
    if (alpha < 1) {
      for (const g of drawn) {
        if (--checks < 0) { complete = false; break; }
        const members = [...new Set([...g.members, ...own])].sort((a, b) => a - b);
        const part = region(members.map(i => list[i]));
        if (part) { layers.push(layer(members, part, g.fill)); lastUnder = g.fill; }
      }
      layers = uncoveredLayers(layers, list.length);
      const cost = layers.reduce((sum, l) => sum + l.area, 0);
      if (complete && cost <= overlayBudget) overlayBudget -= cost;
      else layers = [layer(own, whole, lastUnder)];
    }
    for (const { members, area: size, fill, d } of layers) {
      shapes.push({ kind: 'path', d, paint: { fill } });
      drawn.push({ members, area: size, fill });
    }
  }
  list.forEach((c, i) => {
    shapes.push({ kind: 'ellipse', cx: c.x, cy: c.y, rx: c.radius, ry: c.radius, paint: { fill: 'none', stroke: looks[i].stroke, strokeWidth: looks[i].strokeWidth } });
  });

  // Each part's label and text nodes, by its key
  const texts = new Map<string, VennText[]>();
  for (const t of chart.texts) {
    const key = areaKey(t.sets);
    if (!texts.has(key)) texts.set(key, []);
    texts.get(key)!.push(t);
  }
  const labelled = new Map<string, VennArea>(chart.areas.map(a => [areaKey(a.sets), a]));
  const parts = new Map<string, readonly string[]>([...chart.areas, ...chart.texts].map(a => [areaKey(a.sets), a.sets]));
  for (const [key, sets] of parts) {
    const centre = centres.get(key);
    if (!centre) continue;
    const area = labelled.get(key);
    const own = sets.map(s => circles.get(s)!);
    const isSet = sets.length === 1;
    const text = area?.label ?? (isSet ? decodeLabel(sets[0]) : undefined);
    const label: TextBlock | undefined = text ? {
      // As wide as its first circle's radius, as venn.js wraps it
      lines: wrapText(text, isSet ? V.setFontSize : V.unionFontSize, own[0].radius),
      size: isSet ? V.setFontSize : V.unionFontSize,
      lineHeight: isSet ? V.setLineHeight : V.unionLineHeight,
      color: chart.styles.get(key)?.color ?? (isSet ? looks[ids.indexOf(sets[0])].label : V.textColor),
    } : undefined;
    placeBlock(shapes, centre, own, label, texts.get(key) ?? [], chart);
  }

  const fit = fitShapes(shapes, V.margin);
  let { width, height } = fit;
  const title = chart.title ? wrapText(chart.title, V.titleFontSize, V.width - 2 * V.margin, true) : [];
  if (title.length) {
    const titleWidth = linesWidth(title, V.titleFontSize, true) + 2 * V.margin;
    const dx = Math.max(0, (titleWidth - width) / 2), dy = title.length * V.titleLineHeight + V.titleGap;
    for (const s of shapes) translate(s, dx, dy);
    width = Math.max(width, titleWidth);
    height += dy;
    shapes.push({
      kind: 'text', x: width / 2, y: V.margin + title.length * V.titleLineHeight / 2, lines: title,
      size: V.titleFontSize, lineHeight: V.titleLineHeight, color: V.textColor, anchor: 'middle', bold: true,
    });
  }
  return { width, height, background: THEME.background, shapes };
}

/** A part's label and text nodes, centered on `centre` one above the
 *  other: the label, then the nodes in a grid of rows, as many columns as
 *  the square root of their count, as Mermaid sets them out, across the
 *  widest circle about `centre` inside the part's circles */
function placeBlock(shapes: Shape[], centre: Point, own: readonly Circle[], label: TextBlock | undefined, nodes: readonly VennText[], chart: VennChart): void {
  let room = -maxOf(own.map(c => distance(centre, c) - c.radius));
  if (!(room > 0)) room = -maxOf(own.map(c => -c.radius)) * 0.6;
  const innerWidth = Math.max(V.textMinWidth, room * 2 * 0.95);
  const names = nodes.map(n => decodeLabel(n.label ?? n.id));
  // No more columns than leave each cell room for its widest character
  // and the gap after it, so no two side by side run into each other
  const least = maxOf(names.map(s => widestGrapheme(s, V.textFontSize))) + V.textColumnGap;
  const cols = Math.max(1, Math.min(Math.ceil(Math.sqrt(nodes.length)), Math.floor(innerWidth / least)));
  const cell = Math.max(innerWidth / cols, least);
  const gridWidth = cell * cols;
  const cells: TextBlock[] = names.map((name, i) => ({
    // A word too long for its cell is broken, so it keeps clear of the next
    lines: wrapText(name, V.textFontSize, cell - V.textColumnGap, false, true),
    size: V.textFontSize, lineHeight: V.textLineHeight,
    color: chart.styles.get(nodes[i].id)?.color ?? V.textColor,
  }));
  const rows: TextBlock[][] = [];
  for (let i = 0; i < cells.length; i += cols) rows.push(cells.slice(i, i + cols));
  const rowHeights = rows.map(r => maxOf(r.map(b => b.lines.length * b.lineHeight)));
  const labelHeight = label ? label.lines.length * label.lineHeight : 0;
  const parts = (label ? 1 : 0) + rows.length;
  const total = labelHeight + rowHeights.reduce((a, b) => a + b, 0) + Math.max(0, parts - 1) * V.textGap;
  let top = centre.y - total / 2;
  if (label) {
    shapes.push({ kind: 'text', x: centre.x, y: top + labelHeight / 2, ...label, anchor: 'middle' });
    top += labelHeight + V.textGap;
  }
  rows.forEach((row, r) => {
    row.forEach((b, c) => {
      shapes.push({ kind: 'text', x: centre.x - gridWidth / 2 + cell * (c + 0.5), y: top + rowHeights[r] / 2, ...b, anchor: 'middle' });
    });
    top += rowHeights[r] + V.textGap;
  });
}
