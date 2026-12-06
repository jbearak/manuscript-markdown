// A laid-out diagram as shapes, and the SVG it is written as.
//
// This is the only place a diagram's SVG is written. It keeps to what Word,
// LibreOffice, browsers and PDF export's SVG drawer (src/pdf/svg.ts) all
// draw alike: svg, g, rect, path, polygon, ellipse, line, text and tspan,
// with presentation attributes only: no <style>, no CSS variables, no
// markers (an arrowhead is a polygon), no ids or references, colors as hex.
// Text is placed by its baseline, as no dominant-baseline is read alike.
// A text may be turned (an axis title), written as transform="rotate(a x
// y)" on it, the one transform any shape has.

import { DEFAULT_TYPEFACE, type Typeface } from './typeface';

export interface Paint {
  fill?: string;          // a color, or 'none'
  stroke?: string;
  strokeWidth?: number;
  dash?: readonly number[];
}

export type Shape =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; r?: number; paint: Paint }
  | { kind: 'path'; d: string; paint: Paint }
  | { kind: 'polygon'; points: Array<readonly [number, number]>; paint: Paint }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; paint: Paint }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; paint: Paint }
  | {
    kind: 'text'; x: number; y: number; lines: readonly string[]; size: number; bold?: boolean; italic?: boolean; anchor: 'start' | 'middle' | 'end'; color: string; lineHeight: number;
    /** Degrees it's turned by, clockwise, about (x, y): -90 reads bottom to top */
    rotate?: number;
  };

export interface Scene {
  width: number;
  height: number;
  background: string;
  shapes: Shape[];
  /** The typeface its text is in, Calibri where none is given */
  typeface?: Typeface;
}

/** A number as the SVG has it: at most two decimals, no trailing zeros */
export function num(n: number): string {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? '0' : String(r);
}

export function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, '&quot;');
}

// Characters XML 1.0 can't hold, which a diagram's text never needs
// eslint-disable-next-line no-control-regex
export const NON_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function paintAttrs(p: Paint): string {
  let s = ' fill="' + escapeAttr(p.fill ?? 'none') + '"';
  if (p.stroke && p.stroke !== 'none') {
    s += ' stroke="' + escapeAttr(p.stroke) + '" stroke-width="' + num(p.strokeWidth ?? 1) + '"';
    if (p.dash && p.dash.length) s += ' stroke-dasharray="' + p.dash.map(num).join(' ') + '"';
  }
  return s;
}

function shapeSvg(s: Shape, capHeight: number): string {
  switch (s.kind) {
    case 'rect':
      return '<rect x="' + num(s.x) + '" y="' + num(s.y) + '" width="' + num(s.w) + '" height="' + num(s.h) + '"'
        + (s.r ? ' rx="' + num(s.r) + '" ry="' + num(s.r) + '"' : '') + paintAttrs(s.paint) + '/>';
    case 'path':
      return '<path d="' + s.d + '"' + paintAttrs(s.paint) + '/>';
    case 'polygon':
      return '<polygon points="' + s.points.map(([x, y]) => num(x) + ',' + num(y)).join(' ') + '"' + paintAttrs(s.paint) + '/>';
    case 'ellipse':
      return '<ellipse cx="' + num(s.cx) + '" cy="' + num(s.cy) + '" rx="' + num(s.rx) + '" ry="' + num(s.ry) + '"' + paintAttrs(s.paint) + '/>';
    case 'line':
      return '<line x1="' + num(s.x1) + '" y1="' + num(s.y1) + '" x2="' + num(s.x2) + '" y2="' + num(s.y2) + '"' + paintAttrs(s.paint) + '/>';
    case 'text': {
      // y is the middle of the block of lines; each line's capitals are
      // centered in its own line box
      const top = s.y - s.lines.length * s.lineHeight / 2;
      const attrs = ' font-size="' + num(s.size) + '"' + (s.bold ? ' font-weight="bold"' : '') + (s.italic ? ' font-style="italic"' : '')
        + ' text-anchor="' + s.anchor + '" fill="' + escapeAttr(s.color) + '"'
        + (s.rotate ? ' transform="rotate(' + num(s.rotate) + ' ' + num(s.x) + ' ' + num(s.y) + ')"' : '');
      const baseline = (i: number) => top + (i + 0.5) * s.lineHeight + s.size * capHeight / 2;
      if (s.lines.length === 1) {
        return '<text x="' + num(s.x) + '" y="' + num(baseline(0)) + '"' + attrs + '>' + escapeText(s.lines[0].replace(NON_XML, '')) + '</text>';
      }
      return '<text' + attrs + '>' + s.lines.map((l, i) =>
        '<tspan x="' + num(s.x) + '" y="' + num(baseline(i)) + '">' + escapeText(l.replace(NON_XML, '')) + '</tspan>').join('') + '</text>';
    }
  }
}

/** The SVG of `scene`: its size in px, and the scene on its background,
 *  with `metadata` (XML) in its <metadata> where given */
export function sceneToSvg(scene: Scene, metadata?: string): string {
  const w = num(scene.width), h = num(scene.height);
  const typeface = scene.typeface ?? DEFAULT_TYPEFACE;
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '"'
    + ' font-family="' + escapeAttr(typeface.family) + '">'
    + (metadata ? '<metadata>' + metadata + '</metadata>' : '')
    + '<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="' + escapeAttr(scene.background) + '"/>'
    + scene.shapes.map(s => shapeSvg(s, typeface.metrics.capHeight)).join('')
    + '</svg>';
}
