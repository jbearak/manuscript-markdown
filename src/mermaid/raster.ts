// A diagram's scene as a PNG: the picture Word shows where it can't show
// the SVG beside it (Word before 2016 and other readers of .docx), as Word
// itself keeps a PNG with each SVG it holds. PDF export has one drawn only
// where it can't draw the SVG whole (see latePictures in md-to-docx.ts).
//
// Shapes are filled as polygons by nonzero winding, a scanline at a time
// with four sub-scanlines a pixel and exact coverage across, so edges are
// smooth. A stroke is filled as the union of its segments' quads and round
// joins; a dashed one's dashes are stroked apart. Text is drawn from the
// bundled faces' glyph outlines, Carlito's or the Liberation face its
// typeface names, as PDF export draws it.

import { readFileSync } from 'fs';
import { pushAll } from '../arrays';
import { bundledFontPath } from '../pdf/font-files';
import { rgbaToPng } from '../pdf/images';
import { textLines, type Paint, type Scene, type Shape } from './scene';
import { textWidth, withTypeface } from './text-metrics';
import { DEFAULT_TYPEFACE, type RasterFace, type Typeface } from './typeface';

type Pt = [number, number];

interface GlyphPathCommand { command: string; args: number[] }
interface Face {
  unitsPerEm: number;
  layout(text: string): { glyphs: Array<{ path: { commands: GlyphPathCommand[] } }>; positions: Array<{ xAdvance: number; xOffset: number; yOffset: number }> };
}

const faces = new Map<string, Face>();
function face(family: RasterFace, bold: boolean, italic: boolean): Face {
  const name = family + '-' + (bold && italic ? 'BoldItalic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular') + '.ttf';
  let f = faces.get(name);
  if (!f) {
    // fontkit loaded when a diagram is first drawn, not with export, as
    // its module's setup takes more stack than some callers have
    const fontkit = require('@pdf-lib/fontkit') as { create(data: Buffer): unknown };
    f = fontkit.create(readFileSync(bundledFontPath(name))) as Face;
    faces.set(name, f);
  }
  return f;
}

function rgb(color: string | undefined): [number, number, number] | undefined {
  const m = color && /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return undefined;
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

class Canvas {
  readonly data: Uint8Array;
  private readonly cover: Float32Array;
  constructor(readonly width: number, readonly height: number, background: [number, number, number]) {
    this.data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      this.data[i * 4] = background[0]; this.data[i * 4 + 1] = background[1]; this.data[i * 4 + 2] = background[2]; this.data[i * 4 + 3] = 255;
    }
    this.cover = new Float32Array(width + 2);
  }

  /** Fills the closed polygons `rings` (in pixels) by nonzero winding */
  fill(rings: Pt[][], color: [number, number, number]): void {
    const edges: Array<[number, number, number, number, number]> = []; // x0 y0 x1 y1 dir, y0 < y1
    let top = Infinity, bottom = -Infinity;
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
        if (ay === by) continue;
        if (ay < by) edges.push([ax, ay, bx, by, 1]); else edges.push([bx, by, ax, ay, -1]);
        top = Math.min(top, ay, by); bottom = Math.max(bottom, ay, by);
      }
    }
    if (!edges.length) return;
    const S = 4, W = this.width;
    const y0 = Math.max(0, Math.floor(top)), y1 = Math.min(this.height - 1, Math.ceil(bottom));
    const xs: Array<[number, number]> = [];
    // The edges a sub-scanline crosses, kept as y moves down: those that
    // start above it join, those that end above it leave. Their order
    // differs from the edges', but only crossings at one x tie, and the
    // spans between those are empty, so what's filled is the same
    edges.sort((a, b) => a[1] - b[1]);
    let active: typeof edges = [], next = 0;
    for (let py = y0; py <= y1; py++) {
      let lo = W, hi = -1;
      for (let s = 0; s < S; s++) {
        const y = py + (s + 0.5) / S;
        while (next < edges.length && edges[next][1] <= y) active.push(edges[next++]);
        if (active.some(e => e[3] <= y)) active = active.filter(e => e[3] > y);
        xs.length = 0;
        for (const [ax, ay, bx, by, dir] of active) xs.push([ax + (y - ay) * (bx - ax) / (by - ay), dir]);
        if (xs.length < 2) continue;
        xs.sort((a, b) => a[0] - b[0]);
        let wind = 0;
        for (let k = 0; k + 1 < xs.length; k++) {
          wind += xs[k][1];
          if (wind === 0) continue;
          const xa = Math.max(0, xs[k][0]), xb = Math.min(W, xs[k + 1][0]);
          if (xb <= xa) continue;
          const ia = Math.floor(xa), ib = Math.floor(xb), w = 1 / S;
          if (ia === ib) this.cover[ia] += (xb - xa) * w;
          else {
            this.cover[ia] += (ia + 1 - xa) * w;
            for (let i = ia + 1; i < ib; i++) this.cover[i] += w;
            if (ib < W) this.cover[ib] += (xb - ib) * w;
          }
          lo = Math.min(lo, ia); hi = Math.max(hi, Math.min(ib, W - 1));
        }
      }
      for (let x = lo; x <= hi; x++) {
        const a = Math.min(1, this.cover[x]);
        this.cover[x] = 0;
        if (a <= 0) continue;
        const o = (py * W + x) * 4;
        this.data[o] += (color[0] - this.data[o]) * a;
        this.data[o + 1] += (color[1] - this.data[o + 1]) * a;
        this.data[o + 2] += (color[2] - this.data[o + 2]) * a;
      }
    }
  }
}

/** A ring turning counterclockwise (as y runs down, positive area), so
 *  rings of a stroke add up under nonzero winding, never cancel */
function ccw(ring: Pt[]): Pt[] {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
    area += ax * by - bx * ay;
  }
  return area < 0 ? ring.reverse() : ring;
}

function circle(cx: number, cy: number, r: number, steps = 12): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < steps; i++) out.push([cx + r * Math.cos(i * 2 * Math.PI / steps), cy + r * Math.sin(i * 2 * Math.PI / steps)]);
  return out;
}

/** The rings of a stroke `width` wide along `line` */
function strokeRings(line: Pt[], width: number, closed: boolean): Pt[][] {
  const h = width / 2;
  const out: Pt[][] = [];
  const pts = closed ? [...line, line[0]] : line;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-9) continue;
    const nx = -(by - ay) / len * h, ny = (bx - ax) / len * h;
    out.push(ccw([[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]]));
  }
  // Round joins where segments meet, so corners have no notch
  const joins = closed ? pts.slice(0, -1) : pts.slice(1, -1);
  if (width > 1.2) for (const [x, y] of joins) out.push(ccw(circle(x, y, h, Math.max(8, Math.ceil(h * 3)))));
  return out;
}

/** The most dashes and gaps one line is drawn with */
const MAX_DASHES = 100_000;

/** `line`'s dashes, by `dash`'s on and off lengths */
function dashes(line: Pt[], dash: readonly number[], closed: boolean): Pt[][] {
  const pts = closed ? [...line, line[0]] : line;
  const out: Pt[][] = [];
  let k = 0, left = dash[0], on = true, current: Pt[] = [pts[0]];
  for (let i = 0; i + 1 < pts.length; i++) {
    let [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    let len = Math.hypot(bx - ax, by - ay);
    while (len > 0) {
      const step = Math.min(left, len);
      const t = step / len;
      const nx = ax + (bx - ax) * t, ny = ay + (by - ay) * t;
      if (on) current.push([nx, ny]);
      ax = nx; ay = ny; len -= step; left -= step;
      if (left <= 1e-9) {
        if (on && current.length > 1) out.push(current);
        on = !on;
        k = (k + 1) % dash.length;
        left = dash[k] || 1;
        current = [[ax, ay]];
      }
    }
  }
  if (on && current.length > 1) out.push(current);
  return out;
}

/** A path's d (M, L, C, Z, absolute, as scene.ts writes them) as polylines */
function flattenPath(d: string, scale: number): Array<{ pts: Pt[]; closed: boolean }> {
  const tokens = d.match(/[MLCZ]|-?\d*\.?\d+(?:e-?\d+)?/gi) ?? [];
  const out: Array<{ pts: Pt[]; closed: boolean }> = [];
  let cur: { pts: Pt[]; closed: boolean } | undefined;
  let i = 0, cmd = '';
  const num = () => Number(tokens[i++]) * scale;
  while (i < tokens.length) {
    if (/^[MLCZ]$/i.test(tokens[i])) cmd = tokens[i++].toUpperCase();
    if (cmd === 'M') { cur = { pts: [[num(), num()]], closed: false }; out.push(cur); cmd = 'L'; }
    else if (cmd === 'L') cur!.pts.push([num(), num()]);
    else if (cmd === 'C') {
      const [x0, y0] = cur!.pts[cur!.pts.length - 1];
      const x1 = num(), y1 = num(), x2 = num(), y2 = num(), x3 = num(), y3 = num();
      const n = Math.max(2, Math.min(64, Math.ceil((Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2)) / 3)));
      for (let s = 1; s <= n; s++) {
        const t = s / n, u = 1 - t;
        cur!.pts.push([u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3]);
      }
    } else if (cmd === 'Z') { if (cur) cur.closed = true; cmd = ''; }
    else i++;
  }
  return out;
}

function roundedRect(x: number, y: number, w: number, h: number, r: number): Pt[] {
  r = Math.min(r, w / 2, h / 2);
  if (r <= 0) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const out: Pt[] = [];
  const corner = (cx: number, cy: number, a0: number) => {
    for (let i = 0; i <= 6; i++) { const a = a0 + i * Math.PI / 12; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  };
  corner(x + w - r, y + r, -Math.PI / 2);
  corner(x + w - r, y + h - r, 0);
  corner(x + r, y + h - r, Math.PI / 2);
  corner(x + r, y + r, Math.PI);
  return out;
}

function paint(canvas: Canvas, outlines: Array<{ pts: Pt[]; closed: boolean }>, p: Paint, scale: number): void {
  const fill = rgb(p.fill);
  if (fill) canvas.fill(outlines.filter(o => o.pts.length > 2).map(o => o.pts), fill);
  const stroke = p.stroke && p.stroke !== 'none' ? rgb(p.stroke) : undefined;
  if (!stroke) return;
  const width = Math.max(0.5, (p.strokeWidth ?? 1) * scale);
  const rings: Pt[][] = [];
  for (const o of outlines) {
    // No dash or gap under half a pixel, as each must move along the line
    const dash = p.dash && p.dash.length ? p.dash.map(n => n === 0 ? 0 : Math.max(0.5, n * scale)) : undefined;
    // Solid where its dashes would be too many to draw (a long line of
    // fine dashes), so no line takes more than a bounded number of pieces
    const length = o.pts.reduce((t, q, i) => i ? t + Math.hypot(q[0] - o.pts[i - 1][0], q[1] - o.pts[i - 1][1]) : t, 0);
    const parts = dash && length / dash.reduce((t, n) => t + n, 0) * dash.length <= MAX_DASHES ? dashes(o.pts, dash, o.closed) : [o.pts];
    for (const part of parts) pushAll(rings, strokeRings(part, width, o.closed && part === o.pts));
  }
  canvas.fill(rings, stroke);
}

function drawText(canvas: Canvas, s: Extract<Shape, { kind: 'text' }>, scale: number, typeface: Typeface): void {
  const lines = textLines(s);
  let top = s.y - lines.reduce((t, l) => t + l.height, 0) / 2;
  // Each color's glyphs, a run's own color or the text's
  const byColor = new Map<string, Pt[][]>();
  for (const line of lines) {
    const baseline = (top + line.height / 2 + line.size * typeface.metrics.capHeight / 2) * scale;
    top += line.height;
    // Each run laid out in its own face, then the line placed by its anchor
    const laid = line.runs.map(r => {
      const f = face(typeface.raster, r.bold, r.italic);
      const k = r.size / f.unitsPerEm * scale;
      const run = f.layout(r.text);
      // Narrowed where the face draws it wider than the font it was
      // measured in (Carlito for Arial, say), so it fits the room laid out
      // for it; not for the hundredths of a pixel that kerning or the width
      // tables' rounding make
      const drawn = run.positions.reduce((t, p) => t + p.xAdvance, 0) * k;
      const room = withTypeface(typeface, () => textWidth(r.text, r.size, r.bold, r.italic)) * scale;
      const kx = drawn > room * 1.01 ? k * room / drawn : k;
      return { run, k, kx, width: drawn * kx / k };
    });
    const total = laid.reduce((t, l) => t + l.width, 0);
    let x = s.x * scale - (s.anchor === 'middle' ? total / 2 : s.anchor === 'end' ? total : 0);
    for (const [ri, { run, k, kx }] of laid.entries()) {
      const color = line.runs[ri].color ?? s.color;
      const rings = byColor.get(color) ?? [];
      byColor.set(color, rings);
      run.glyphs.forEach((g, gi) => {
        const pos = run.positions[gi];
        const ox = x + pos.xOffset * kx, oy = baseline - pos.yOffset * k;
        let ring: Pt[] = [];
        let last: Pt = [ox, oy];
        for (const c of g.path.commands) {
          const a = c.args;
          const P = (i: number): Pt => [ox + a[i] * kx, oy - a[i + 1] * k];
          if (c.command === 'moveTo') { if (ring.length > 2) rings.push(ring); ring = [P(0)]; last = P(0); }
          else if (c.command === 'lineTo') { last = P(0); ring.push(last); }
          else if (c.command === 'quadraticCurveTo') {
            const [x1, y1] = P(0), [x2, y2] = P(2), [x0, y0] = last;
            for (let t = 1; t <= 4; t++) { const u = t / 4, v = 1 - u; ring.push([v * v * x0 + 2 * v * u * x1 + u * u * x2, v * v * y0 + 2 * v * u * y1 + u * u * y2]); }
            last = [x2, y2];
          } else if (c.command === 'bezierCurveTo') {
            const [x1, y1] = P(0), [x2, y2] = P(2), [x3, y3] = P(4), [x0, y0] = last;
            for (let t = 1; t <= 6; t++) { const u = t / 6, v = 1 - u; ring.push([v * v * v * x0 + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u * x3, v * v * v * y0 + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * y3]); }
            last = [x3, y3];
          } else if (c.command === 'closePath') { if (ring.length > 2) rings.push(ring); ring = []; }
        }
        if (ring.length > 2) rings.push(ring);
        x += pos.xAdvance * kx;
      });
    }
  }
  if (s.rotate) {
    // Turned about (x, y), as the SVG's rotate(a x y) turns it
    const a = s.rotate * Math.PI / 180, c = Math.cos(a), n = Math.sin(a);
    const ox = s.x * scale, oy = s.y * scale;
    for (const rings of byColor.values()) for (const ring of rings) for (const p of ring) {
      const dx = p[0] - ox, dy = p[1] - oy;
      p[0] = ox + dx * c - dy * n;
      p[1] = oy + dx * n + dy * c;
    }
  }
  for (const [color, rings] of byColor) {
    const fill = rgb(color);
    if (fill) canvas.fill(rings, fill);
  }
}

/** The PNG of `scene` at `scale` pixels to its px */
export function sceneToPng(scene: Scene, scale = 2): Uint8Array {
  const W = Math.max(1, Math.ceil(scene.width * scale)), H = Math.max(1, Math.ceil(scene.height * scale));
  const canvas = new Canvas(W, H, rgb(scene.background) ?? [255, 255, 255]);
  for (const s of scene.shapes) {
    switch (s.kind) {
      case 'rect': paint(canvas, [{ pts: roundedRect(s.x * scale, s.y * scale, s.w * scale, s.h * scale, (s.r ?? 0) * scale), closed: true }], s.paint, scale); break;
      case 'ellipse': {
        const n = Math.max(24, Math.ceil(Math.max(s.rx, s.ry) * scale));
        const pts: Pt[] = [];
        for (let i = 0; i < n; i++) pts.push([(s.cx + s.rx * Math.cos(i * 2 * Math.PI / n)) * scale, (s.cy + s.ry * Math.sin(i * 2 * Math.PI / n)) * scale]);
        paint(canvas, [{ pts, closed: true }], s.paint, scale);
        break;
      }
      case 'polygon': paint(canvas, [{ pts: s.points.map(([x, y]) => [x * scale, y * scale] as Pt), closed: true }], s.paint, scale); break;
      case 'line': paint(canvas, [{ pts: [[s.x1 * scale, s.y1 * scale], [s.x2 * scale, s.y2 * scale]], closed: false }], { ...s.paint, fill: 'none' }, scale); break;
      case 'path': paint(canvas, flattenPath(s.d, scale), s.paint, scale); break;
      case 'text': drawText(canvas, s, scale, scene.typeface ?? DEFAULT_TYPEFACE); break;
    }
  }
  return rgbaToPng(W, H, canvas.data);
}
