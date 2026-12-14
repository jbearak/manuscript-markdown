// SVG images drawn as vector graphics in the PDF.
//
// An SVG is compiled once into PDF operators in its own user space, then
// wrapped in a Form XObject per size it's drawn at, which maps its viewBox
// onto the image's box (preserveAspectRatio) and clips to it. The form holds
// its own fonts and graphics states, so a header's SVG draws on every page,
// and nothing is compiled while pages are drawn, so no SVG can stop an
// export once layout has started.
//
// What is drawn: svg, g, path, rect, circle, ellipse, line, polyline,
// polygon, text and tspan (in the first font of its font-family the PDF has:
// one installed, else a generic family's bundled face, else the first
// font's bundled stand-in, with a warning), use,
// symbol without a viewBox, clipPath, marker (on path, line, polyline and
// polygon), and <style> rules with simple selectors (*, tag, .class, #id);
// fill, stroke and their opacities, fill and clip rules, stroke width, caps,
// joins and dashes, opacity, transform, display and visibility. Everything
// else is noted in `unsupported`: unknown elements, gradients and patterns
// (filled with a gradient's mean color), filters, masks, images, CSS it
// can't read. Layout draws
// the docx's PNG fallback for such an SVG where there is one (Word's
// asvg:svgBlip), else this drawing and a warning.
//
// The SVG is untrusted: its DOCTYPE is dropped unread (no entities), no
// external reference is followed, and use's references are depth-capped.

import { XMLParser } from 'fast-xml-parser';
import {
  appendBezierCurve, beginText, clip, clipEvenOdd, closePath, concatTransformationMatrix, drawObject, endPath, endText, fill, fillAndStroke,
  lineTo, LineCapStyle, LineJoinStyle, moveTo, PDFOperator, PDFOperatorNames, popGraphicsState, pushGraphicsState, setDashPattern,
  setFillingRgbColor, setFontAndSize, setGraphicsState, setLineCap, setLineJoin, setLineWidth, setStrokingRgbColor, setTextMatrix,
  showText, stroke, type PDFDocument, type PDFRef,
} from 'pdf-lib';
import { pushAll } from '../arrays';
import { type BundledFamily, type Face, type FaceStyle } from './fonts';

// --- The parsed tree ---

interface SvgNode { tag: string; attrs: Record<string, string>; children: SvgNode[]; text?: string }

const PARSER = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', preserveOrder: true, parseTagValue: false, parseAttributeValue: false, trimValues: false, processEntities: true, htmlEntities: false });

function toNodes(ordered: Array<Record<string, unknown>>): SvgNode[] {
  const out: SvgNode[] = [];
  for (const item of ordered) {
    const tag = Object.keys(item).find(k => k !== ':@')!;
    if (tag === '#text') { out.push({ tag, attrs: {}, children: [], text: String(item[tag]) }); continue; }
    if (tag.startsWith('?') || tag.startsWith('!')) continue;
    out.push({ tag, attrs: (item[':@'] as Record<string, string>) ?? {}, children: toNodes((item[tag] as Array<Record<string, unknown>>) ?? []) });
  }
  return out;
}

/** `xml` without the first match of /<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>/i,
 *  found in linear time, as that regex, tried from each <!DOCTYPE [ with no
 *  ] after it, took quadratic time. Past `<!DOCTYPE`, a [ skips to the first
 *  ] after it and the first > outside them ends the match; whether that
 *  succeeds from a position outside brackets doesn't depend on the start,
 *  so each start stops where an earlier one failed. */
function dropDoctype(xml: string): string {
  const starts = /<!DOCTYPE/gi;
  let match = starts.exec(xml);
  if (!match) return xml;
  const nextClose = new Int32Array(xml.length + 1).fill(-1);
  for (let k = xml.length - 1; k >= 0; k--) nextClose[k] = xml[k] === ']' ? k : nextClose[k + 1];
  const failed = new Uint8Array(xml.length + 1);
  for (; match; starts.lastIndex = match.index + 1, match = starts.exec(xml)) {
    const visited: number[] = [];
    for (let at = match.index + match[0].length; at < xml.length && !failed[at];) {
      visited.push(at);
      if (xml[at] === '>') return xml.slice(0, match.index) + xml.slice(at + 1);
      if (xml[at] === '[') {
        const close = nextClose[at + 1];
        if (close === -1) break;
        at = close + 1;
      } else {
        at++;
      }
    }
    for (const at of visited) failed[at] = 1;
  }
  return xml;
}

/** The SVG's root element, or none where the bytes aren't an SVG's XML */
export function parseSvg(data: Uint8Array): SvgNode | undefined {
  let xml = new TextDecoder().decode(data).replace(/^\uFEFF/, '');
  // A DOCTYPE, with any internal subset, is dropped: its entities aren't read
  xml = dropDoctype(xml);
  try {
    const root = toNodes(PARSER.parse(xml)).find(n => n.tag !== '#text');
    return root && local(root.tag) === 'svg' ? root : undefined;
  } catch {
    return undefined;
  }
}

const local = (tag: string) => tag.slice(tag.indexOf(':') + 1);
/** An element of SVG's own namespace: unprefixed, or svg: */
const isSvg = (tag: string) => !tag.includes(':') || tag.startsWith('svg:');

// --- Numbers, lengths, colors ---

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

const finite = (n: number, fallback: number) => isFinite(n) ? n : fallback;
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
const numbers = (s: string | undefined): number[] => (s?.match(NUMBER) ?? []).map(Number);

const UNITS: Record<string, number> = { '': 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };

/** A length in user units; `ref` is what 100% is, `em` the font size */
function length(value: string | undefined, ref = 0, em = 16): number | undefined {
  if (value === undefined) return undefined;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(px|pt|pc|in|cm|mm|q|em|ex|rem|%)?\s*$/i.exec(value);
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = (m[2] ?? '').toLowerCase();
  if (unit === '%') return n / 100 * ref;
  if (unit === 'em' || unit === 'rem') return n * em;
  if (unit === 'ex') return n * em / 2;
  return n * UNITS[unit];
}

type RGB = [number, number, number];
interface Color { rgb: RGB; alpha: number }

const NAMED = Object.fromEntries(('aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 black:000000 '
  + 'blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e '
  + 'coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b '
  + 'darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9 darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 '
  + 'darkorchid:9932cc darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f '
  + 'darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff '
  + 'firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 '
  + 'gray:808080 grey:808080 green:008000 greenyellow:adff2f honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 '
  + 'khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 '
  + 'lightcyan:e0ffff lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a '
  + 'lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 '
  + 'lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 '
  + 'mediumpurple:9370db mediumseagreen:3cb371 mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc '
  + 'mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 '
  + 'oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 '
  + 'paleturquoise:afeeee palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 '
  + 'purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 '
  + 'seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd slategray:708090 slategrey:708090 '
  + 'snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee '
  + 'wheat:f5deb3 white:ffffff whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32').split(' ').map(pair => pair.split(':')));

function hslToRgb(h: number, s: number, l: number): RGB {
  h = (h % 360 + 360) % 360;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

/** A CSS color, or none where `value` isn't one */
export function parseColor(value: string): Color | undefined {
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map(c => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return undefined;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
    return { rgb: [n(0), n(2), n(4)], alpha: h.length === 8 ? n(6) : 1 };
  }
  if (NAMED[v]) return parseColor('#' + NAMED[v]);
  if (v === 'transparent') return { rgb: [0, 0, 0], alpha: 0 };
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(v);
  if (fn) {
    const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return undefined;
    const channel = (p: string, scale: number) => p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p) / scale;
    const alpha = parts[3] === undefined ? 1 : channel(parts[3], 1);
    const rgb: RGB = fn[1].startsWith('rgb')
      ? [channel(parts[0], 255), channel(parts[1], 255), channel(parts[2], 255)]
      : hslToRgb(parseFloat(parts[0]), channel(parts[1], 100), channel(parts[2], 100));
    if ([...rgb, alpha].some(c => !isFinite(c))) return undefined;
    const clamp = (c: number) => Math.min(1, Math.max(0, c));
    return { rgb: rgb.map(clamp) as RGB, alpha: clamp(alpha) };
  }
  return undefined;
}

/** An opacity, a number or a percentage, clamped to 0–1; 1 where it isn't one */
function opacityOf(value: string | undefined): number {
  if (value === undefined) return 1;
  const v = value.trim();
  const n = v.endsWith('%') ? parseFloat(v) / 100 : Number(v);
  return isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
}

// --- Transforms ---

/** An SVG transform list's matrix, or none where it isn't one */
export function parseTransform(value: string): Matrix | undefined {
  let m = IDENTITY;
  const re = /\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)\s*,?/gy;
  let match: RegExpExecArray | null;
  let at = 0;
  while ((match = re.exec(value))) {
    at = re.lastIndex;
    const a = numbers(match[2]);
    let t: Matrix | undefined;
    switch (match[1]) {
      case 'matrix': if (a.length === 6) t = a as Matrix; break;
      case 'translate': if (a.length >= 1) t = [1, 0, 0, 1, a[0], a[1] ?? 0]; break;
      case 'scale': if (a.length >= 1) t = [a[0], 0, 0, a[1] ?? a[0], 0, 0]; break;
      case 'rotate': {
        if (!a.length) break;
        const r = a[0] * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
        t = [c, s, -s, c, 0, 0];
        if (a.length >= 3) t = multiply(multiply([1, 0, 0, 1, a[1], a[2]], t), [1, 0, 0, 1, -a[1], -a[2]]);
        break;
      }
      case 'skewX': if (a.length) t = [1, 0, Math.tan(a[0] * Math.PI / 180), 1, 0, 0]; break;
      case 'skewY': if (a.length) t = [1, Math.tan(a[0] * Math.PI / 180), 0, 1, 0, 0]; break;
    }
    if (!t) return undefined;
    m = multiply(m, t);
  }
  return value.slice(at).trim() ? undefined : m;
}

// --- Paths ---

export type Segment = ['M', number, number] | ['L', number, number] | ['C', number, number, number, number, number, number] | ['Z'];

/** The curves of an arc but its last, whose ends are no vertex of the path's, for markers */
const ARC_PIECES = new WeakSet<Segment>();

/** An elliptical arc as cubic Béziers (SVG 1.1 F.6.5) */
function arc(x1: number, y1: number, rx: number, ry: number, angle: number, large: boolean, sweep: boolean, x2: number, y2: number): Segment[] {
  if (x1 === x2 && y1 === y2) return [];
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (!rx || !ry) return [['L', x2, y2]];
  const phi = angle * Math.PI / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const xp = cos * dx + sin * dy, yp = -sin * dx + cos * dy;
  const lambda = xp * xp / (rx * rx) + yp * yp / (ry * ry);
  if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
  const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  const den = rx * rx * yp * yp + ry * ry * xp * xp;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = k * rx * yp / ry, cyp = -k * ry * xp / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angleOf = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const theta = angleOf(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let delta = angleOf((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const parts = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / parts, t = 4 / 3 * Math.tan(step / 4);
  const point = (a: number): [number, number] => [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
  const deriv = (a: number): [number, number] => [-rx * Math.sin(a) * cos - ry * Math.cos(a) * sin, -rx * Math.sin(a) * sin + ry * Math.cos(a) * cos];
  const out: Segment[] = [];
  for (let i = 0; i < parts; i++) {
    const a1 = theta + i * step, a2 = a1 + step;
    const [px1, py1] = point(a1), [px2, py2] = point(a2), [d1x, d1y] = deriv(a1), [d2x, d2y] = deriv(a2);
    out.push(['C', px1 + t * d1x, py1 + t * d1y, px2 - t * d2x, py2 - t * d2y, px2, py2]);
  }
  const last = out[out.length - 1] as number[] & Segment;
  last[5] = x2; last[6] = y2;
  for (const piece of out.slice(0, -1)) ARC_PIECES.add(piece);
  return out;
}

/** Path data as absolute moves, lines, cubic curves and closes; it stops at
 *  the first error, as SVG renders a path up to its error */
export function parsePath(d: string): Segment[] {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[^\s,]/g) ?? [];
  const out: Segment[] = [];
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0;
  let cx = 0, cy = 0, qx = 0, qy = 0, last = '';
  const isCmd = (t: string | undefined) => t !== undefined && /^[MmLlHhVvCcSsQqTtAaZz]$/.test(t);
  const n = () => {
    const t = tokens[i];
    if (t === undefined || isCmd(t) || !isFinite(Number(t))) throw new Error('end');
    i++;
    return Number(t);
  };
  // Arc flags may be written without separators: a1 1 0 011 1
  const flag = () => {
    const t = tokens[i];
    if (t === undefined || isCmd(t)) throw new Error('end');
    if (t === '0' || t === '1') { i++; return t === '1'; }
    if (/^[01]/.test(t)) { tokens[i] = t.slice(1); return t[0] === '1'; }
    throw new Error('flag');
  };
  try {
    while (i < tokens.length) {
      if (isCmd(tokens[i])) cmd = tokens[i++];
      else if (!cmd || cmd === 'Z' || cmd === 'z' || !isFinite(Number(tokens[i]))) break;
      // A path starts with a move, else it's in error from the start
      if (!out.length && cmd !== 'M' && cmd !== 'm') break;
      const rel = cmd === cmd.toLowerCase();
      const ox = rel ? x : 0, oy = rel ? y : 0;
      switch (cmd.toUpperCase()) {
        case 'M': x = ox + n(); y = oy + n(); sx = x; sy = y; out.push(['M', x, y]); cmd = rel ? 'l' : 'L'; break;
        case 'L': x = ox + n(); y = oy + n(); out.push(['L', x, y]); break;
        case 'H': x = ox + n(); out.push(['L', x, y]); break;
        case 'V': y = oy + n(); out.push(['L', x, y]); break;
        case 'C': {
          const x1 = ox + n(), y1 = oy + n(); cx = ox + n(); cy = oy + n(); x = ox + n(); y = oy + n();
          out.push(['C', x1, y1, cx, cy, x, y]);
          break;
        }
        case 'S': {
          const x1 = /[CS]/i.test(last) ? 2 * x - cx : x, y1 = /[CS]/i.test(last) ? 2 * y - cy : y;
          cx = ox + n(); cy = oy + n(); x = ox + n(); y = oy + n();
          out.push(['C', x1, y1, cx, cy, x, y]);
          break;
        }
        case 'Q': case 'T': {
          if (cmd.toUpperCase() === 'Q') { qx = ox + n(); qy = oy + n(); } else if (/[QT]/i.test(last)) { qx = 2 * x - qx; qy = 2 * y - qy; } else { qx = x; qy = y; }
          const ex = ox + n(), ey = oy + n();
          out.push(['C', x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y), ex + 2 / 3 * (qx - ex), ey + 2 / 3 * (qy - ey), ex, ey]);
          x = ex; y = ey;
          break;
        }
        case 'A': {
          const rx = n(), ry = n(), angle = n(), large = flag(), sweep = flag();
          const ex = ox + n(), ey = oy + n();
          pushAll(out, arc(x, y, rx, ry, angle, large, sweep, ex, ey));
          x = ex; y = ey;
          break;
        }
        case 'Z': out.push(['Z']); x = sx; y = sy; break;
        default: throw new Error('command');
      }
      last = cmd;
    }
  } catch {
    // drawn up to the error
  }
  return out;
}

/** An angle in degrees: a number, or one in deg, grad, rad or turn */
function angle(value: string): number | undefined {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(deg|grad|rad|turn)?$/i.exec(value.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'deg').toLowerCase();
  return unit === 'grad' ? n * 0.9 : unit === 'rad' ? n * 180 / Math.PI : unit === 'turn' ? n * 360 : n;
}

export interface MarkerVertex { x: number; y: number; angle: number }

/** Where a path's markers go: its vertices, each with the angle in degrees
 *  that orient="auto" turns a marker there to. As SVG says, the angle at a
 *  vertex bisects the directions into and out of it; the first vertex has
 *  only the direction out, the last only the direction in, unless its
 *  subpath is closed, where the closing segment is the one in at its start
 *  and its first segment the one out at its end. A curve's direction at an
 *  end is toward its nearest control point that isn't on that end. */
export function markerVertices(segs: Segment[]): MarkerVertex[] {
  type Dir = [number, number];
  interface Vertex { x: number; y: number; in?: Dir; out?: Dir; closes?: number }
  const vs: Vertex[] = [];
  let x = 0, y = 0, start = 0;
  const nonzero = (...ds: Dir[]): Dir => ds.find(d => d[0] || d[1]) ?? [0, 0];
  const to = (nx: number, ny: number, out: Dir, into: Dir, closes?: number) => {
    const last = vs[vs.length - 1];
    if (last && !last.out) last.out = out;
    vs.push({ x: nx, y: ny, in: into, closes });
    x = nx; y = ny;
  };
  for (const s of segs) {
    if (s[0] === 'M') { vs.push({ x: s[1], y: s[2] }); start = vs.length - 1; x = s[1]; y = s[2]; }
    else if (!vs.length) continue;
    else if (s[0] === 'L') { const d: Dir = [s[1] - x, s[2] - y]; to(s[1], s[2], d, d); }
    else if (s[0] === 'C') {
      const [, x1, y1, x2, y2, ex, ey] = s;
      // An arc's inner joins aren't vertices: its first curve gives the direction out of its start
      if (ARC_PIECES.has(s)) { const last = vs[vs.length - 1]; if (!last.out) last.out = nonzero([x1 - x, y1 - y], [x2 - x, y2 - y], [ex - x, ey - y]); x = ex; y = ey; continue; }
      to(ex, ey, nonzero([x1 - x, y1 - y], [x2 - x, y2 - y], [ex - x, ey - y]), nonzero([ex - x2, ey - y2], [ex - x1, ey - y1], [ex - x, ey - y]));
    } else {
      const first = vs[start];
      const d = nonzero([first.x - x, first.y - y], vs[vs.length - 1].in ?? [0, 0]);
      to(first.x, first.y, d, d, start);
      first.in = d;
    }
  }
  const degrees = (d: Dir | undefined) => d && (d[0] || d[1]) ? Math.atan2(d[1], d[0]) * 180 / Math.PI : undefined;
  return vs.map(v => {
    const a = degrees(v.in), b = degrees(v.out ?? (v.closes !== undefined ? vs[v.closes].out : undefined));
    const angle = a === undefined ? b ?? 0 : b === undefined ? a : Math.abs(b - a) > 180 ? (a + b) / 2 + 180 : (a + b) / 2;
    return { x: v.x, y: v.y, angle };
  });
}

const K = 0.5522847498;
function ellipse(cx: number, cy: number, rx: number, ry: number): Segment[] {
  return [
    ['M', cx + rx, cy],
    ['C', cx + rx, cy + K * ry, cx + K * rx, cy + ry, cx, cy + ry],
    ['C', cx - K * rx, cy + ry, cx - rx, cy + K * ry, cx - rx, cy],
    ['C', cx - rx, cy - K * ry, cx - K * rx, cy - ry, cx, cy - ry],
    ['C', cx + K * rx, cy - ry, cx + rx, cy - K * ry, cx + rx, cy],
    ['Z'],
  ];
}

function roundRect(x: number, y: number, w: number, h: number, rx: number, ry: number): Segment[] {
  if (!rx || !ry) return [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];
  const kx = K * rx, ky = K * ry;
  return [
    ['M', x + rx, y], ['L', x + w - rx, y], ['C', x + w - rx + kx, y, x + w, y + ry - ky, x + w, y + ry],
    ['L', x + w, y + h - ry], ['C', x + w, y + h - ry + ky, x + w - rx + kx, y + h, x + w - rx, y + h],
    ['L', x + rx, y + h], ['C', x + rx - kx, y + h, x, y + h - ry + ky, x, y + h - ry],
    ['L', x, y + ry], ['C', x, y + ry - ky, x + rx - kx, y, x + rx, y], ['Z'],
  ];
}

function pathOperators(segments: Segment[], m?: Matrix): PDFOperator[] {
  const p = (x: number, y: number): [number, number] => m ? [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] : [x, y];
  return segments.map(s => {
    switch (s[0]) {
      case 'M': return moveTo(...p(s[1], s[2]));
      case 'L': return lineTo(...p(s[1], s[2]));
      case 'C': return appendBezierCurve(...p(s[1], s[2]), ...p(s[3], s[4]), ...p(s[5], s[6]));
      default: return closePath();
    }
  });
}

// --- Styles ---

const INHERITED = new Set(['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-opacity', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor',
  'visibility', 'clip-rule', 'dominant-baseline', 'letter-spacing', 'word-spacing', 'writing-mode', 'paint-order',
  'marker-start', 'marker-mid', 'marker-end']);
const PROPERTIES = new Set([...INHERITED, 'opacity', 'display', 'clip-path', 'mask', 'filter', 'overflow',
  'transform', 'vector-effect', 'alignment-baseline', 'baseline-shift', 'mix-blend-mode', 'font', 'text-decoration']);
/** Properties that change nothing drawn here, or are read elsewhere */
const QUIET_VALUES: Record<string, RegExp> = {
  'letter-spacing': /^(normal|0(px)?)$/, 'word-spacing': /^(normal|0(px)?)$/, 'writing-mode': /^(horizontal-tb|lr|lr-tb)$/,
  'paint-order': /^normal$/, 'mix-blend-mode': /^normal$/, 'filter': /^none$/, 'mask': /^none$/,
  'vector-effect': /^none$/, 'baseline-shift': /^(baseline|0)$/, 'text-decoration': /^none$/,
};

type Props = Record<string, string>;

interface Rule { tags?: string; id?: string; classes: string[]; specificity: number; order: number; decls: Props }

function declarations(text: string): Props {
  const out: Props = {};
  for (const decl of text.split(';')) {
    const at = decl.indexOf(':');
    if (at < 0) continue;
    const name = decl.slice(0, at).trim().toLowerCase();
    const value = decl.slice(at + 1).replace(/!important/i, '').trim();
    if (!name || !value) continue;
    // The marker shorthand (CSS only) sets all three
    if (name === 'marker') for (const k of ['marker-start', 'marker-mid', 'marker-end']) out[k] = value;
    else out[name] = value;
  }
  return out;
}

// --- Compilation ---

/** What the compiler needs of PDF export's fonts */
export interface SvgFonts {
  /** A font's face, without a warning, where the PDF has one */
  installed(name: string, style: FaceStyle): Promise<Face | undefined>;
  /** The bundled stand-in for a font the PDF has no face of, with a warning */
  standIn(name: string, style: FaceStyle): Promise<Face>;
  bundled(family: BundledFamily, style: FaceStyle): Promise<Face>;
  symbols(): Promise<Face>;
  width(face: Face, text: string, size: number): number;
}

interface Paint { color?: Color; none: boolean }

interface Run { text: string; props: Props; size: number; pos: { x?: number; y?: number; dx: number; dy: number } }

/** An SVG compiled to PDF operators in its own user space, y down */
export class CompiledSvg {
  constructor(
    private doc: PDFDocument,
    readonly operators: PDFOperator[],
    readonly resources: { Font: Record<string, PDFRef>; ExtGState: Record<string, unknown> },
    readonly viewBox: [number, number, number, number] | undefined,
    readonly aspect: string,
    readonly size: { width?: number; height?: number },
    /** What the SVG has that isn't drawn, or is drawn approximately */
    readonly unsupported: Set<string>,
  ) {}

  /** The SVG's drawing, in its own user space: one form however many
   *  places show it, as a document can show one SVG thousands of times */
  private drawing?: PDFRef;

  /** A form drawing the SVG in a `width` by `height` box, its origin the box's bottom left */
  form(width: number, height: number): PDFRef {
    const vb = this.viewBox ?? [0, 0, this.size.width ?? width * 4 / 3, this.size.height ?? height * 4 / 3];
    if (!this.drawing) {
      const resources = this.doc.context.obj({ Font: this.resources.Font, ExtGState: this.resources.ExtGState } as never);
      // Its box any the SVG's user space can hold: the form showing it clips it to the image's box
      const stream = this.doc.context.formXObject(this.operators, { BBox: [-1e9, -1e9, 1e9, 1e9], Resources: resources } as never);
      this.drawing = this.doc.context.register(stream);
    }
    const ops = [concatTransformationMatrix(1, 0, 0, -1, 0, height), concatTransformationMatrix(...viewBoxMatrix(vb, width, height, this.aspect)), drawObject('D')];
    const resources = this.doc.context.obj({ XObject: { D: this.drawing } } as never);
    const stream = this.doc.context.formXObject(ops, { BBox: [0, 0, width, height], Resources: resources } as never);
    return this.doc.context.register(stream);
  }
}

/** The matrix fitting a viewBox to a viewport, as preserveAspectRatio says */
function viewBoxMatrix(vb: number[], width: number, height: number, aspect: string): Matrix {
  const [minX, minY, w, h] = vb;
  if (!(w > 0) || !(h > 0)) return [0, 0, 0, 0, 0, 0];
  const sx = width / w, sy = height / h;
  const words = aspect.trim().split(/\s+/);
  const align = words[0] === 'defer' ? words[1] : words[0];
  if (align === 'none') return [sx, 0, 0, sy, -minX * sx, -minY * sy];
  const slice = words.includes('slice');
  const s = slice ? Math.max(sx, sy) : Math.min(sx, sy);
  const m = /^x(Min|Mid|Max)Y(Min|Mid|Max)$/.exec(align ?? '');
  const f = (k: string | undefined) => k === 'Min' ? 0 : k === 'Max' ? 1 : 0.5;
  return [s, 0, 0, s, -minX * s + (width - w * s) * f(m?.[1]), -minY * s + (height - h * s) * f(m?.[2])];
}

const KNOWN = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'use', 'defs', 'symbol',
  'clipPath', 'marker', 'style', 'title', 'desc', 'metadata', 'linearGradient', 'radialGradient', 'stop']);
const MAX_ELEMENTS = 100000;
const MAX_OPERATORS = 2000000;
/** The text characters an SVG sets: each is shaped, which costs far more
 *  than an element, and a group of uses repeats a text thousands of times */
const MAX_TEXT_CHARACTERS = 50000;
/** The style sheet rules weighed against elements, summed over elements: a
 *  sheet of N rules and N elements is N² of them, without an index */
const MAX_CSS_WORK = 2000000;

/** What a document's SVGs may draw in all: each SVG's own limits alone let
 *  a document of many small SVGs take minutes. Shared, and spent, by each
 *  compileSvg given it. */
export interface SvgAllowance { elements: number; characters: number }
export const documentSvgAllowance = (): SvgAllowance => ({ elements: 5 * MAX_ELEMENTS, characters: 5 * MAX_TEXT_CHARACTERS });
const GEOMETRY = new Set(['x', 'y', 'width', 'height', 'r', 'rx', 'ry', 'cx', 'cy', 'x1', 'y1', 'x2', 'y2', 'd']);
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
/** The shapes markers are drawn on */
const MARKABLE = new Set(['path', 'line', 'polyline', 'polygon']);

class Compiler {
  readonly ops: PDFOperator[] = [];
  readonly unsupported = new Set<string>();
  readonly fonts: Record<string, PDFRef> = {};
  readonly states: Record<string, unknown> = {};
  private fontNames = new Map<Face, string>();
  private stateNames = new Map<string, string>();
  private ids = new Map<string, SvgNode>();
  private parents = new Map<SvgNode, SvgNode>();
  private inheritedProps = new Map<SvgNode, Props>();
  /** Drawing a marker's content, whose shapes draw no markers */
  private inMarker = false;
  /** Style sheet rules, by the id, else the first class, else the tag, else '*' they need */
  private rules = new Map<string, Rule[]>();
  private ruleCount = 0;
  private cssWork = 0;
  /** Text characters still to set, in this SVG */
  private characters = MAX_TEXT_CHARACTERS;
  private useDepth = 0;
  /** Elements drawn so far: use can repeat a group of uses, so depth alone doesn't bound the work */
  private visited = 0;

  constructor(private doc: PDFDocument, private fontSet: SvgFonts, private root: SvgNode, private allowance: SvgAllowance) {
    const index = (n: SvgNode) => {
      if (n.tag === '#text') return;
      if (n.attrs.id && !this.ids.has(n.attrs.id)) this.ids.set(n.attrs.id, n);
      if (local(n.tag) === 'style' && isSvg(n.tag)) this.readCss(n.children.map(c => c.text ?? '').join(''));
      for (const c of n.children) { this.parents.set(c, n); index(c); }
    };
    index(root);
  }

  /** Charges one element drawn, false past this SVG's or the document's limit */
  private charge(): boolean {
    if (++this.visited > MAX_ELEMENTS || this.ops.length > MAX_OPERATORS || --this.allowance.elements < 0) {
      this.note('more than the PDF draws of an SVG');
      return false;
    }
    return true;
  }

  private note(what: string) { this.unsupported.add(what); }

  private readCss(css: string) {
    css = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!\[CDATA\[|\]\]>/g, '');
    if (/@/.test(css)) this.note('CSS at-rules');
    for (const m of css.replace(/@[^{;]*(\{[^}]*\}|;)/g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      const decls = declarations(m[2]);
      // Geometry and transforms set in CSS (SVG 2) aren't read
      if (Object.keys(decls).some(k => GEOMETRY.has(k))) this.note('geometry set in CSS');
      if (decls.transform) this.note('CSS transforms');
      for (const sel of m[1].split(',').map(s => s.trim()).filter(Boolean)) {
        const parts = /^(\*|[A-Za-z][\w-]*)?((?:[.#][\w-]+)*)$/.exec(sel);
        if (!parts) { this.note('CSS selectors'); continue; }
        const ids = [...parts[2].matchAll(/#([\w-]+)/g)].map(x => x[1]);
        const classes = [...parts[2].matchAll(/\.([\w-]+)/g)].map(x => x[1]);
        if (ids.length > 1) continue;
        const tags = parts[1] && parts[1] !== '*' ? parts[1] : undefined;
        const key = ids.length ? '#' + ids[0] : classes.length ? '.' + classes[0] : tags ?? '*';
        let bucket = this.rules.get(key);
        if (!bucket) this.rules.set(key, bucket = []);
        bucket.push({ tags, id: ids[0], classes, specificity: ids.length * 10000 + classes.length * 100 + (tags ? 1 : 0), order: this.ruleCount++, decls });
      }
    }
  }

  /** The properties an element declares: attributes, then style sheet rules, then its style attribute */
  private declared(n: SvgNode): Props {
    const out: Props = {};
    for (const [k, v] of Object.entries(n.attrs)) if (PROPERTIES.has(k)) out[k] = v.trim();
    // Charged for its classes, each read again wherever a use draws it
    if (this.ruleCount && (this.cssWork += (n.attrs.class?.length ?? 0)) > MAX_CSS_WORK) this.note('more style sheet rules than the PDF reads');
    else if (this.ruleCount) {
      // Only the rules filed under the element's id, a class, its tag or '*'
      // can match it, each charged for the classes it tests
      const classes = new Set((n.attrs.class ?? '').split(/\s+/).filter(Boolean));
      const keys = ['*', local(n.tag), ...[...classes].map(c => '.' + c)];
      if (n.attrs.id) keys.push('#' + n.attrs.id);
      const buckets = keys.map(k => this.rules.get(k)).filter(x => x !== undefined);
      this.cssWork += keys.length;
      for (const bucket of buckets) for (const r of bucket) this.cssWork += 1 + r.classes.length;
      if (this.cssWork > MAX_CSS_WORK) {
        this.note('more style sheet rules than the PDF reads');
      } else {
        const candidates = buckets.flat();
        candidates.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
        for (const r of candidates) {
          if (r.tags && r.tags !== local(n.tag)) continue;
          if (r.id && r.id !== n.attrs.id) continue;
          if (!r.classes.every(c => classes.has(c))) continue;
          Object.assign(out, r.decls);
        }
      }
    }
    if (n.attrs.style) {
      const inline = declarations(n.attrs.style);
      if (Object.keys(inline).some(k => GEOMETRY.has(k))) this.note('geometry set in CSS');
      Object.assign(out, inline);
    }
    if (out.font) { this.note('the font shorthand'); delete out.font; }
    return out;
  }

  /** An element's properties: its own, and those it inherits */
  private computed(n: SvgNode, parent: Props): Props {
    const own = this.declared(n);
    const out: Props = {};
    for (const [k, v] of Object.entries(parent)) if (INHERITED.has(k)) out[k] = v;
    for (const [k, v] of Object.entries(own)) {
      if (v === 'inherit') { if (parent[k] !== undefined) out[k] = parent[k]; continue; }
      out[k] = v;
    }
    // Font size is kept in user units, for em lengths below it
    const parentSize = Number(parent['font-size'] ?? 16);
    if (own['font-size'] !== undefined && own['font-size'] !== 'inherit') {
      const named: Record<string, number> = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32 };
      const v = own['font-size'];
      out['font-size'] = String(named[v] ?? (v === 'larger' ? parentSize * 1.2 : v === 'smaller' ? parentSize / 1.2 : length(v, parentSize, parentSize) ?? parentSize));
    } else {
      out['font-size'] = String(parentSize);
    }
    for (const [k, quiet] of Object.entries(QUIET_VALUES)) {
      if (own[k] !== undefined && !quiet.test(own[k])) this.note(k);
    }
    if (own.transform && n.attrs.style && /transform\s*:/.test(n.attrs.style)) this.note('CSS transforms');
    return out;
  }

  private paint(value: string | undefined, props: Props, fallback: Paint): Paint {
    if (value === undefined) return fallback;
    const v = value.trim();
    if (v === 'none') return { none: true };
    if (v === 'currentColor' || v === 'currentcolor') return { color: parseColor(props.color ?? 'black') ?? { rgb: [0, 0, 0], alpha: 1 }, none: false };
    const url = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)\s*(.*)$/.exec(v);
    if (url) {
      const target = this.ids.get(url[1]);
      const kind = target ? local(target.tag) : '';
      if (kind === 'linearGradient' || kind === 'radialGradient') {
        this.note('gradients');
        return this.gradientColor(target!);
      }
      this.note(kind === 'pattern' ? 'patterns' : 'paint servers');
      return url[2] ? this.paint(url[2], props, { none: true }) : { none: true };
    }
    if (/^url\(/.test(v)) { this.note('paint servers'); return { none: true }; }
    const color = parseColor(v);
    return color ? { color, none: false } : fallback;
  }

  /** A gradient's stops' mean color, which a gradient is filled with */
  private gradientColor(g: SvgNode, depth = 0): Paint {
    const stops = g.children.filter(c => local(c.tag) === 'stop');
    const href = g.attrs.href ?? g.attrs['xlink:href'];
    if (!stops.length && href?.startsWith('#') && depth < 8) {
      const target = this.ids.get(href.slice(1));
      if (target) return this.gradientColor(target, depth + 1);
    }
    if (!stops.length) return { none: true };
    const colors = stops.map(s => {
      const p = { ...Object.fromEntries(Object.entries(s.attrs)), ...declarations(s.attrs.style ?? '') };
      const c = parseColor(p['stop-color'] ?? 'black') ?? { rgb: [0, 0, 0] as RGB, alpha: 1 };
      return { rgb: c.rgb, alpha: c.alpha * opacityOf(p['stop-opacity']) };
    });
    const mean = (i: number) => colors.reduce((s, c) => s + c.rgb[i], 0) / colors.length;
    return { color: { rgb: [mean(0), mean(1), mean(2)], alpha: colors.reduce((s, c) => s + c.alpha, 0) / colors.length }, none: false };
  }

  private state(fillAlpha: number, strokeAlpha: number): string {
    const key = fillAlpha.toFixed(3) + '/' + strokeAlpha.toFixed(3);
    let name = this.stateNames.get(key);
    if (!name) {
      name = 'G' + this.stateNames.size;
      this.stateNames.set(key, name);
      this.states[name] = this.doc.context.obj({ Type: 'ExtGState', ca: Number(fillAlpha.toFixed(3)), CA: Number(strokeAlpha.toFixed(3)) });
    }
    return name;
  }

  private fontName(face: Face): string {
    let name = this.fontNames.get(face);
    if (!name) {
      name = 'F' + this.fontNames.size;
      this.fontNames.set(face, name);
      this.fonts[name] = face.pdf.ref;
    }
    return name;
  }

  private transformOf(n: SvgNode): Matrix | undefined {
    const t = n.attrs.transform;
    if (!t) return undefined;
    const m = parseTransform(t);
    if (!m) this.note('transforms it cannot read');
    return m;
  }

  /** The clip a clip-path property gives, in the element's user space */
  private clipOps(props: Props): PDFOperator[] | undefined {
    const value = props['clip-path'];
    if (!value || value === 'none') return undefined;
    const url = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)$/.exec(value.trim());
    const target = url ? this.ids.get(url[1]) : undefined;
    if (!target || local(target.tag) !== 'clipPath') { this.note('clip paths it cannot read'); return undefined; }
    if (target.attrs.clipPathUnits === 'objectBoundingBox') this.note('clip paths in bounding box units');
    const base = this.transformOf(target) ?? IDENTITY;
    const ops: PDFOperator[] = [];
    const clipProps = this.computed(target, {});
    let evenOdd = false, shapes = 0;
    for (const c of target.children) {
      // Charged as drawn, each time an element is clipped by it, its
      // operators with those drawn
      if (!this.charge() || this.ops.length + ops.length > MAX_OPERATORS) { this.note('more than the PDF draws of an SVG'); break; }
      if (c.tag === '#text') continue;
      const tag = local(c.tag);
      if (!SHAPES.has(tag)) { if (!['title', 'desc'].includes(tag)) this.note('clip paths of ' + tag); continue; }
      const cp = this.computed(c, clipProps);
      if (cp.display === 'none' || cp.visibility === 'hidden' || cp.visibility === 'collapse') continue;
      if ((cp['clip-rule'] ?? '') === 'evenodd') evenOdd = true;
      shapes++;
      pushAll(ops, pathOperators(this.geometry(c, cp), multiply(base, this.transformOf(c) ?? IDENTITY)));
    }
    // An empty clip path hides the element
    if (!ops.length) ops.push(moveTo(0, 0), closePath());
    // One PDF clip path can't union several shapes' even-odd regions
    if (evenOdd && shapes > 1) this.note('even-odd clip paths of several shapes');
    ops.push(evenOdd ? clipEvenOdd() : clip(), endPath());
    return ops;
  }

  private geometry(n: SvgNode, p: Props): Segment[] {
    const a = n.attrs;
    const vb = this.viewport;
    // Without a viewBox or a size, percentages are of a box not known here
    if (!this.sized && Object.entries(a).some(([k, v]) => GEOMETRY.has(k) && v.trim().endsWith('%'))) this.note('percentage lengths in an SVG without a size');
    const len = (v: string | undefined, ref: number) => length(v, ref, Number(p['font-size'])) ?? 0;
    switch (local(n.tag)) {
      case 'path': return parsePath(a.d ?? '');
      case 'rect': {
        const w = len(a.width, vb[0]), h = len(a.height, vb[1]);
        if (w <= 0 || h <= 0) return [];
        let rx = length(a.rx, vb[0]), ry = length(a.ry, vb[1]);
        if (rx === undefined) rx = ry; if (ry === undefined) ry = rx;
        return roundRect(len(a.x, vb[0]), len(a.y, vb[1]), w, h, Math.min(Math.max(rx ?? 0, 0), w / 2), Math.min(Math.max(ry ?? 0, 0), h / 2));
      }
      case 'circle': {
        const r = len(a.r, Math.hypot(vb[0], vb[1]) / Math.SQRT2);
        return r > 0 ? ellipse(len(a.cx, vb[0]), len(a.cy, vb[1]), r, r) : [];
      }
      case 'ellipse': {
        const rx = len(a.rx, vb[0]), ry = len(a.ry, vb[1]);
        return rx > 0 && ry > 0 ? ellipse(len(a.cx, vb[0]), len(a.cy, vb[1]), rx, ry) : [];
      }
      case 'line': return [['M', len(a.x1, vb[0]), len(a.y1, vb[1])], ['L', len(a.x2, vb[0]), len(a.y2, vb[1])]];
      case 'polyline': case 'polygon': {
        const pts = numbers(a.points);
        const out: Segment[] = [];
        for (let i = 0; i + 1 < pts.length; i += 2) out.push([i ? 'L' : 'M', pts[i], pts[i + 1]]);
        if (local(n.tag) === 'polygon' && out.length) out.push(['Z']);
        return out;
      }
    }
    return [];
  }

  /** The root has a viewBox, or a width and height not in percentages */
  private sized = true;
  /** The current viewport's width and height, for percentages */
  private viewport: [number, number] = [0, 0];

  private paintOps(p: Props, opacity: number): { pre: PDFOperator[]; paint?: PDFOperator; then?: PDFOperator } {
    const fillPaint = this.paint(p.fill, p, { color: { rgb: [0, 0, 0], alpha: 1 }, none: false });
    const strokePaint = this.paint(p.stroke, p, { none: true });
    const em = Number(p['font-size']);
    const width = length(p['stroke-width'] ?? '1', Math.hypot(...this.viewport) / Math.SQRT2, em) ?? 1;
    const doFill = !fillPaint.none && !!fillPaint.color;
    const doStroke = !strokePaint.none && !!strokePaint.color && width > 0;
    const fa = doFill ? fillPaint.color!.alpha * opacityOf(p['fill-opacity']) * opacity : 1;
    const sa = doStroke ? strokePaint.color!.alpha * opacityOf(p['stroke-opacity']) * opacity : 1;
    const pre: PDFOperator[] = [];
    if (fa < 1 || sa < 1) pre.push(setGraphicsState(this.state(Math.max(0, fa), Math.max(0, sa))));
    if (doFill) pre.push(setFillingRgbColor(...fillPaint.color!.rgb));
    if (doStroke) {
      pre.push(setStrokingRgbColor(...strokePaint.color!.rgb), setLineWidth(width));
      const cap = p['stroke-linecap'], join = p['stroke-linejoin'];
      if (cap === 'round') pre.push(setLineCap(LineCapStyle.Round)); else if (cap === 'square') pre.push(setLineCap(LineCapStyle.Projecting));
      if (join === 'round') pre.push(setLineJoin(LineJoinStyle.Round)); else if (join === 'bevel') pre.push(setLineJoin(LineJoinStyle.Bevel));
      pre.push(PDFOperator.of(PDFOperatorNames.SetLineMiterLimit, [this.doc.context.obj(Math.max(1, finite(Number(p['stroke-miterlimit'] ?? 4), 4)))]));
      const dashes = (p['stroke-dasharray'] ?? 'none') === 'none' ? [] : (p['stroke-dasharray'].split(/[\s,]+/).filter(Boolean).map(d => length(d, Math.hypot(...this.viewport) / Math.SQRT2, em) ?? NaN));
      if (dashes.length && dashes.every(d => d >= 0 && isFinite(d)) && dashes.some(d => d > 0)) {
        pre.push(setDashPattern(dashes.length % 2 ? [...dashes, ...dashes] : dashes, length(p['stroke-dashoffset'] ?? '0', Math.hypot(...this.viewport) / Math.SQRT2, em) ?? 0));
      }
    }
    const evenOdd = p['fill-rule'] === 'evenodd';
    // PDF's fill-and-stroke paints the two as one object, the stroke knocking
    // out the fill under it: right for an element's opacity, which applies to
    // the two together, but a stroke translucent in itself blends over the
    // fill, so they're painted apart. Both at once can't be drawn.
    const strokeOwn = doStroke ? strokePaint.color!.alpha * opacityOf(p['stroke-opacity']) : 1;
    if (doFill && doStroke && strokeOwn < 1 && opacity < 1) this.note('opacity on a translucent stroke');
    if (doFill && doStroke && strokeOwn < 1) return { pre, paint: evenOdd ? PDFOperator.of(PDFOperatorNames.FillEvenOdd) : fill(), then: stroke() };
    const paint = doFill && doStroke
      ? (evenOdd ? PDFOperator.of(PDFOperatorNames.FillEvenOddAndStroke) : fillAndStroke())
      : doFill ? (evenOdd ? PDFOperator.of(PDFOperatorNames.FillEvenOdd) : fill())
        : doStroke ? stroke() : undefined;
    return { pre, paint };
  }

  async element(n: SvgNode, parent: Props, opacity: number): Promise<void> {
    if (n.tag === '#text') return;
    if (!this.charge()) return;
    const tag = local(n.tag);
    if (!isSvg(n.tag)) return; // an editor's own elements (sodipodi:, inkscape:)
    if (!KNOWN.has(tag)) { this.note(tag + ' elements'); return; }
    if (['defs', 'symbol', 'clipPath', 'marker', 'style', 'title', 'desc', 'metadata', 'linearGradient', 'radialGradient', 'stop'].includes(tag)) return;
    const p = this.computed(n, parent);
    if (p.display === 'none') return;
    const own = opacityOf(p.opacity);
    const alpha = opacity * own;
    const m = this.transformOf(n);
    const clipOps = this.clipOps(p);
    const wrap = !!(m || clipOps);
    if (wrap) this.ops.push(pushGraphicsState());
    if (m) this.ops.push(concatTransformationMatrix(...m));
    if (clipOps) pushAll(this.ops, clipOps);
    if (SHAPES.has(tag)) {
      if (p.visibility !== 'hidden' && p.visibility !== 'collapse') {
        const segs = this.geometry(n, p);
        if (segs.length) {
          const { pre, paint, then } = this.paintOps(p, alpha);
          const path = pathOperators(segs);
          if (paint) pushAll(this.ops, [pushGraphicsState(), ...pre, ...path, paint, ...(then ? [...path, then] : []), popGraphicsState()]);
          if (MARKABLE.has(tag)) await this.markers(segs, p, alpha);
        }
      }
    } else if (tag === 'g' || tag === 'svg') {
      if (own < 1 && paintsMoreThanOnce(n)) this.note('group opacity');
      if (tag === 'svg') {
        // A nested svg: a new viewport, which clips
        const vb = this.viewport;
        const x = length(n.attrs.x, vb[0]) ?? 0, y = length(n.attrs.y, vb[1]) ?? 0;
        const w = length(n.attrs.width ?? '100%', vb[0]) ?? vb[0], h = length(n.attrs.height ?? '100%', vb[1]) ?? vb[1];
        const box = numbers(n.attrs.viewBox);
        this.ops.push(pushGraphicsState(), moveTo(x, y), lineTo(x + w, y), lineTo(x + w, y + h), lineTo(x, y + h), closePath(), clip(), endPath());
        this.ops.push(concatTransformationMatrix(1, 0, 0, 1, x, y));
        const saved = this.viewport, savedSized = this.sized;
        this.sized = true;
        // A viewBox of zero width or height draws nothing; a negative one is ignored
        const valid = box.length === 4 && box[2] >= 0 && box[3] >= 0;
        if (valid && box[2] > 0 && box[3] > 0) { this.ops.push(concatTransformationMatrix(...viewBoxMatrix(box, w, h, n.attrs.preserveAspectRatio ?? ''))); this.viewport = [box[2], box[3]]; } else this.viewport = [w, h];
        if (!valid || (box[2] > 0 && box[3] > 0)) for (const c of n.children) await this.element(c, p, alpha);
        this.viewport = saved;
        this.sized = savedSized;
        this.ops.push(popGraphicsState());
      } else {
        for (const c of n.children) await this.element(c, p, alpha);
      }
    } else if (tag === 'use') {
      const href = n.attrs.href ?? n.attrs['xlink:href'] ?? '';
      const target = href.startsWith('#') ? this.ids.get(href.slice(1)) : undefined;
      if (!target) { if (href) this.note('references outside the SVG'); }
      else if (this.useDepth >= 16) this.note('use nested past 16 deep');
      else {
        if (own < 1 && (local(target.tag) === 'use' || (['g', 'symbol', 'svg'].includes(local(target.tag)) && paintsMoreThanOnce(target)))) this.note('group opacity');
        this.useDepth++;
        const vb = this.viewport;
        const x = length(n.attrs.x, vb[0]) ?? 0, y = length(n.attrs.y, vb[1]) ?? 0;
        this.ops.push(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, x, y));
        if (local(target.tag) === 'symbol') {
          if (target.attrs.viewBox) this.note('symbols with a viewBox');
          for (const c of target.children) await this.element(c, this.computed(target, p), alpha);
        } else {
          await this.element(target, p, alpha);
        }
        this.ops.push(popGraphicsState());
        this.useDepth--;
      }
    } else if (tag === 'text') {
      if (p.visibility !== 'hidden') await this.text(n, p, alpha);
    }
    if (wrap) this.ops.push(popGraphicsState());
  }

  /** An element's properties where it is in the tree, as a marker's content
   *  inherits from the marker's ancestors, not from what refers to it */
  private propsOf(n: SvgNode): Props {
    let p = this.inheritedProps.get(n);
    if (!p) {
      const parent = this.parents.get(n);
      p = this.computed(n, parent ? this.propsOf(parent) : {});
      this.inheritedProps.set(n, p);
    }
    return p;
  }

  /** A shape's markers: marker-start at its first vertex, marker-mid at
   *  each between, marker-end at its last, drawn in that order over it */
  private async markers(segs: Segment[], p: Props, opacity: number) {
    if (this.inMarker) return;
    const markerOf = (value: string | undefined) => {
      const url = value && /^url\(\s*['"]?#([^'")\s]+)['"]?\s*\)$/.exec(value.trim());
      const target = url ? this.ids.get(url[1]) : undefined;
      return target && local(target.tag) === 'marker' && isSvg(target.tag) ? target : undefined;
    };
    const [start, mid, end] = [p['marker-start'], p['marker-mid'], p['marker-end']].map(markerOf);
    if (!start && !mid && !end) return;
    const vertices = markerVertices(segs);
    const strokeWidth = length(p['stroke-width'] ?? '1', Math.hypot(...this.viewport) / Math.SQRT2, Number(p['font-size'])) ?? 1;
    this.inMarker = true;
    try {
      for (let i = 0; i < vertices.length; i++) {
        if (this.visited > MAX_ELEMENTS || this.ops.length > MAX_OPERATORS || this.allowance.elements < 0) { this.note('more than the PDF draws of an SVG'); break; }
        if (i === 0 && start) await this.marker(start, vertices[i], true, strokeWidth, opacity);
        if (i > 0 && i < vertices.length - 1 && mid) await this.marker(mid, vertices[i], false, strokeWidth, opacity);
        if (i === vertices.length - 1 && end) await this.marker(end, vertices[i], false, strokeWidth, opacity);
      }
    } finally {
      this.inMarker = false;
    }
  }

  /** One marker at a vertex: its viewBox fit to markerWidth by markerHeight,
   *  scaled by the stroke width (markerUnits), turned as orient says, its
   *  refX, refY on the vertex, clipped to its box unless overflow shows it */
  private async marker(marker: SvgNode, v: MarkerVertex, first: boolean, strokeWidth: number, opacity: number) {
    const a = marker.attrs;
    const mw = length(a.markerWidth ?? '3', this.viewport[0]) ?? 3, mh = length(a.markerHeight ?? '3', this.viewport[1]) ?? 3;
    if (!(mw > 0) || !(mh > 0)) return;
    const box = numbers(a.viewBox);
    if (box.length === 4 && (box[2] <= 0 || box[3] <= 0)) { if (box[2] === 0 || box[3] === 0) return; box.length = 0; }
    const fit: Matrix = box.length === 4 ? viewBoxMatrix(box, mw, mh, a.preserveAspectRatio ?? '') : IDENTITY;
    const content: [number, number] = box.length === 4 ? [box[2], box[3]] : [mw, mh];
    const refX = length(a.refX, content[0]) ?? 0, refY = length(a.refY, content[1]) ?? 0;
    const rx = fit[0] * refX + fit[2] * refY + fit[4], ry = fit[1] * refX + fit[3] * refY + fit[5];
    const orient = (a.orient ?? '0').trim();
    const degrees = orient === 'auto' ? v.angle : orient === 'auto-start-reverse' ? v.angle + (first ? 180 : 0) : angle(orient) ?? 0;
    const scale = a.markerUnits === 'userSpaceOnUse' ? 1 : strokeWidth;
    // Right angles turn exactly, without a cosine of 6e-17
    const r = degrees * Math.PI / 180, snap = (n: number) => Math.abs(n) < 1e-12 ? 0 : n, cos = snap(Math.cos(r)), sin = snap(Math.sin(r));
    const props = this.propsOf(marker);
    this.ops.push(pushGraphicsState(), concatTransformationMatrix(cos, sin, -sin, cos, v.x, v.y), concatTransformationMatrix(scale, 0, 0, scale, -rx * scale, -ry * scale));
    if (!/^(visible|auto)$/.test(props.overflow ?? 'hidden')) this.ops.push(moveTo(0, 0), lineTo(mw, 0), lineTo(mw, mh), lineTo(0, mh), closePath(), clip(), endPath());
    this.ops.push(concatTransformationMatrix(...fit));
    const saved = this.viewport, savedSized = this.sized;
    this.viewport = content;
    this.sized = true;
    for (const c of marker.children) await this.element(c, props, opacity * opacityOf(props.opacity));
    this.viewport = saved;
    this.sized = savedSized;
    this.ops.push(popGraphicsState());
  }

  /** The first font of font-family the PDF has: a generic family in the
   *  bundled face of its kind; with none, the first's stand-in, with a warning */
  private async faceFor(p: Props): Promise<Face> {
    const families = fontFamilies(p['font-family'] ?? 'sans-serif');
    const weight = p['font-weight'] ?? 'normal';
    const bold = weight === 'bold' || weight === 'bolder' || Number(weight) >= 600;
    const italic = /italic|oblique/.test(p['font-style'] ?? '');
    const style: FaceStyle = bold && italic ? 'BoldItalic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular';
    for (const { name, quoted } of families) {
      const generic = quoted || !Object.prototype.hasOwnProperty.call(GENERIC_FAMILIES, name.toLowerCase()) ? undefined : GENERIC_FAMILIES[name.toLowerCase()];
      if (generic) return this.fontSet.bundled(generic, style);
      const face = await this.fontSet.installed(name, style);
      if (face) return face;
    }
    return families.length ? this.fontSet.standIn(families[0].name, style) : this.fontSet.bundled('Carlito', style);
  }

  private async text(n: SvgNode, p: Props, opacity: number) {
    if (this.characters <= 0 || this.allowance.characters <= 0) { this.note('more than the PDF draws of an SVG'); return; }
    const runs: Run[] = [];
    const vb = this.viewport;
    const first = (v: string | undefined, ref: number, em: number) => {
      if (v === undefined) return undefined;
      const list = v.trim().split(/[\s,]+/);
      if (list.length > 1) this.note('per-character text positions');
      return length(list[0], ref, em);
    };
    const posOf = (a: Record<string, string>, em: number) => ({
      x: first(a.x, vb[0], em), y: first(a.y, vb[1], em), dx: first(a.dx, vb[0], em) ?? 0, dy: first(a.dy, vb[1], em) ?? 0,
    });
    const preserve = (el: SvgNode, inherited: boolean) => el.attrs['xml:space'] ? el.attrs['xml:space'] === 'preserve' : inherited;
    let pending: Run['pos'] | undefined = posOf(n.attrs, Number(p['font-size']));
    const collect = (el: SvgNode, props: Props, keep: boolean) => {
      for (const c of el.children) {
        if (c.tag === '#text') {
          // Within the characters left of the SVG's and the document's, as
          // written, before white space collapses
          const length = c.text?.length ?? 0;
          if (length > this.characters || length > this.allowance.characters) {
            this.characters = 0;
            this.note('more than the PDF draws of an SVG');
            return;
          }
          this.characters -= length;
          this.allowance.characters -= length;
          const raw = keep ? (c.text ?? '').replace(/[\n\r\t]/g, ' ') : (c.text ?? '').replace(/[\n\r]/g, '').replace(/\t/g, ' ');
          runs.push({ text: raw, props, size: Number(props['font-size']), pos: pending ?? { dx: 0, dy: 0 } });
          pending = undefined;
        } else if (local(c.tag) === 'tspan' && isSvg(c.tag)) {
          if (!this.charge()) return;
          const cp = this.computed(c, props);
          if (cp.display === 'none') continue;
          const pos = posOf(c.attrs, Number(cp['font-size']));
          pending = pending ? { x: pos.x ?? pending.x, y: pos.y ?? pending.y, dx: pending.dx + pos.dx, dy: pending.dy + pos.dy } : pos;
          collect(c, cp, preserve(c, keep));
        } else if (isSvg(c.tag) && !['title', 'desc'].includes(local(c.tag))) {
          this.note(local(c.tag) + ' in text');
        }
      }
    };
    collect(n, p, preserve(n, false));
    // White space collapses across runs; the text's ends are trimmed
    if (!preserve(n, false)) {
      let space = true;
      for (const r of runs) {
        r.text = r.text.replace(/ +/g, ' ');
        if (space) r.text = r.text.replace(/^ /, '');
        if (r.text) space = r.text.endsWith(' ');
      }
      for (let i = runs.length - 1; i >= 0; i--) {
        if (!runs[i].text) continue;
        runs[i].text = runs[i].text.replace(/ $/, '');
        break;
      }
    }
    // Pieces in chunks, each chunk anchored as its first run's text-anchor says
    interface Piece { text: string; face: Face; size: number; x: number; y: number; props: Props }
    const chunks: { anchor: string; pieces: Piece[]; width: number }[] = [];
    let x = 0, y = 0;
    const symbols = await this.fontSet.symbols();
    for (const r of runs) {
      if (r.pos.x !== undefined || r.pos.y !== undefined || !chunks.length) {
        chunks.push({ anchor: r.props['text-anchor'] ?? 'start', pieces: [], width: 0 });
      }
      if (r.pos.x !== undefined) x = r.pos.x;
      if (r.pos.y !== undefined) y = r.pos.y;
      x += r.pos.dx; y += r.pos.dy;
      if (!r.text) continue;
      const face = await this.faceFor(r.props);
      const baseline = r.props['dominant-baseline'] ?? r.props['alignment-baseline'];
      const shift = baseline === 'middle' || baseline === 'central' ? (face.ascent - face.descent) / 2 * r.size
        : baseline === 'hanging' || baseline === 'text-before-edge' ? face.ascent * 0.8 * r.size
          : baseline === 'text-after-edge' || baseline === 'ideographic' ? -face.descent * r.size : 0;
      // Characters the face lacks are set in the symbols face
      const chunk = chunks[chunks.length - 1];
      for (const part of splitByFace(r.text, face, symbols)) {
        const w = this.fontSet.width(part.face, part.text, r.size);
        chunk.pieces.push({ text: part.text, face: part.face, size: r.size, x, y: y + shift, props: r.props });
        chunk.width += w;
        x += w;
      }
    }
    for (const c of chunks) {
      const dx = c.anchor === 'middle' ? -c.width / 2 : c.anchor === 'end' ? -c.width : 0;
      for (const piece of c.pieces) {
        const { pre, paint } = this.paintOps({ ...piece.props, stroke: 'none' }, opacity);
        if (piece.props.stroke && piece.props.stroke !== 'none') this.note('stroked text');
        if (!paint) continue;
        const name = this.fontName(piece.face);
        pushAll(this.ops, [pushGraphicsState(), ...pre, beginText(), setFontAndSize(name, piece.size),
          setTextMatrix(1, 0, 0, -1, piece.x + dx, piece.y), showText(piece.face.pdf.encodeText(piece.text)), endText(), popGraphicsState()]);
      }
    }
  }

  async compile(): Promise<CompiledSvg> {
    const a = this.root.attrs;
    const box = numbers(a.viewBox);
    const viewBox = box.length === 4 && box[2] > 0 && box[3] > 0 ? box as [number, number, number, number] : undefined;
    // A percentage size is the image box's, which form() fills
    const absolute = (v: string | undefined) => v && !v.trim().endsWith('%') ? length(v) || undefined : undefined;
    const size = { width: absolute(a.width), height: absolute(a.height) };
    this.viewport = viewBox ? [viewBox[2], viewBox[3]] : [size.width ?? 100, size.height ?? 100];
    this.sized = !!viewBox || (size.width !== undefined && size.height !== undefined);
    const rootProps = this.computed(this.root, {});
    // The root's own transform and clip path (SVG 2) aren't drawn
    if (a.transform || (rootProps['clip-path'] && rootProps['clip-path'] !== 'none')) this.note('transforms or clip paths on the root svg');
    if (opacityOf(rootProps.opacity) < 1 && paintsMoreThanOnce(this.root)) this.note('group opacity');
    // A viewBox of zero width or height draws nothing; a negative one is ignored (SVG 2)
    const empty = box.length === 4 && box[2] >= 0 && box[3] >= 0 && (box[2] === 0 || box[3] === 0);
    if (rootProps.display !== 'none' && !empty) for (const c of this.root.children) await this.element(c, rootProps, opacityOf(rootProps.opacity));
    return new CompiledSvg(this.doc, this.ops, { Font: this.fonts, ExtGState: this.states }, viewBox, a.preserveAspectRatio ?? 'xMidYMid meet', size, this.unsupported);
  }
}

/** More than one shape or text within, or any use: overlaps a group's opacity would composite as one */
function paintsMoreThanOnce(n: SvgNode): boolean {
  let count = 0;
  const visit = (el: SvgNode) => {
    for (const c of el.children) {
      if (count > 1 || c.tag === '#text' || !isSvg(c.tag)) continue;
      const tag = local(c.tag);
      // A use may draw several shapes: counted as two, so it's never taken for one
      if (SHAPES.has(tag) || tag === 'text') count++;
      else if (tag === 'use') count += 2;
      else if (tag === 'g' || tag === 'svg') visit(c);
    }
  };
  visit(n);
  return count > 1;
}

const GENERIC_FAMILIES: Record<string, BundledFamily> = {
  serif: 'LiberationSerif', 'ui-serif': 'LiberationSerif', math: 'LiberationSerif', fangsong: 'LiberationSerif',
  monospace: 'LiberationMono', 'ui-monospace': 'LiberationMono',
  'sans-serif': 'Carlito', 'ui-sans-serif': 'Carlito', 'system-ui': 'Carlito', 'ui-rounded': 'Carlito', cursive: 'Carlito', fantasy: 'Carlito', emoji: 'Carlito',
};

/** The fonts of a CSS font-family list, in order; a quoted name is never a generic family */
export function fontFamilies(value: string): { name: string; quoted: boolean }[] {
  const out: { name: string; quoted: boolean }[] = [];
  for (const m of value.matchAll(/\s*(?:"([^"]*)"|'([^']*)'|([^,]+))\s*(?:,|$)/g)) {
    const quoted = m[1] ?? m[2];
    const name = (quoted ?? m[3] ?? '').trim().replace(/\s+/g, ' ');
    if (name) out.push({ name, quoted: quoted !== undefined });
  }
  return out;
}

function splitByFace(text: string, face: Face, symbols: Face): { text: string; face: Face }[] {
  const out: { text: string; face: Face }[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    const f = face.font.hasGlyphForCodePoint(code) || !symbols.font.hasGlyphForCodePoint(code) ? face : symbols;
    const last = out[out.length - 1];
    if (last && last.face === f) last.text += ch; else out.push({ text: ch, face: f });
  }
  return out;
}

/** An SVG compiled to PDF operators, or none where the bytes aren't an SVG */
export async function compileSvg(doc: PDFDocument, data: Uint8Array, fonts: SvgFonts, allowance = documentSvgAllowance()): Promise<CompiledSvg | undefined> {
  const root = parseSvg(data);
  if (!root) return undefined;
  return new Compiler(doc, fonts, root, allowance).compile();
}

