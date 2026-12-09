// What every diagram type reads alike: errors with their line, labels'
// entity codes and line breaks, and style properties.

import { yamlScalar } from '../yaml-scalar';
import { decodeHtmlCharacterReferences } from '../html-entities';

/** The most edges a flowchart may have: past these, layout's passes would
 *  take too long to run on each keystroke */
export const MAX_EDGES = 500;

/** A diagram that can't be drawn, and the line of its source that says why */
export class MermaidError extends Error {
  constructor(message: string, readonly line?: number) {
    super(line ? message + ' (line ' + line + ')' : message);
    this.name = 'MermaidError';
  }
}

/** A label as written to what it shows: Mermaid's entity codes (#quot;,
 *  #9829;) and HTML's character references decoded, <br> as a line break,
 *  and a markdown string's backticks (`…`) and ** / * / _ emphasis markers
 *  dropped, as its text is drawn plain */
export function decodeLabel(raw: string): string {
  let s = raw;
  const md = /^`([\s\S]*)`$/.exec(s);
  if (md) s = dropEmphasis(md[1]);
  return decodeBreaksAndEntities(s).replace(/\\n/g, md ? '\n' : '\\n');
}

/** A markdown string's text with its ** / * / _ emphasis markers dropped,
 *  as its text is drawn plain */
export function dropEmphasis(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|[^\w*])[*_]([^*_]+)[*_](?![\w*])/g, '$1$2');
}

/** `<br>` as a line break, and Mermaid's entity codes (#quot;, #9829;) and
 *  HTML's character references decoded: what decodeLabel reads in any
 *  label, markdown or not */
export function decodeBreaksAndEntities(raw: string): string {
  const s = raw.replace(/<br\s*\/?>/gi, '\n').replace(/#(\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, code: string) => {
    if (/^\d+$/.test(code)) {
      const n = Number(code);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
    }
    const decoded = decodeHtmlCharacterReferences('&' + code + ';');
    return decoded === '&' + code + ';' ? m : decoded;
  });
  return decodeHtmlCharacterReferences(s);
}

/** The style properties a diagram draws: colors, stroke width and dashes */
export interface StyleProps {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  dash?: number[];
  color?: string;     // text color
  bold?: boolean;
  italic?: boolean;
  /** Its text's size (font-size) */
  fontSize?: FontSize;
  /** A box's corners' radius (rx, or ry where rx isn't given), in px */
  radius?: number;
  /** Its text's line height (line-height), in px */
  lineHeight?: number;
}

/** A font-size: in px, or a share of the size it's inside (em, %,
 *  smaller, larger) */
export type FontSize = { px: number } | { scale: number };

/** The least and most a font-size may be, in px, so a hostile size can't
 *  make a picture too big to draw */
const MIN_FONT_PX = 1, MAX_FONT_PX = 100;

/** CSS's absolute font-size keywords, in px */
const FONT_KEYWORDS: Record<string, number> = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 };

/** A CSS font-size, as a browser reads one, or undefined where it isn't
 *  one: px, pt, pc, in, cm, mm, em, rem (as em: a label's root is its own
 *  text), %, the keywords, smaller and larger. A unitless number isn't one */
export function parseFontSize(value: string): FontSize | undefined {
  const v = value.trim().toLowerCase();
  if (v === 'smaller') return { scale: 1 / 1.2 };
  if (v === 'larger') return { scale: 1.2 };
  if (Object.hasOwn(FONT_KEYWORDS, v)) return { px: FONT_KEYWORDS[v] };
  const m = new RegExp('^(' + CSS_NUMBER + ')(px|pt|pc|in|cm|mm|em|rem|%)$').exec(v);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const PX: Record<string, number> = { px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 };
  if (m[2] in PX) return { px: Math.min(MAX_FONT_PX, Math.max(MIN_FONT_PX, n * PX[m[2]])) };
  return { scale: m[2] === '%' ? n / 100 : n };
}

/** `size` in px, inside text `base` px, kept to the sizes a font may be */
export function fontPx(size: FontSize | undefined, base: number): number {
  if (!size) return base;
  return 'px' in size ? size.px : Math.min(MAX_FONT_PX, Math.max(MIN_FONT_PX, base * size.scale));
}

// CSS's named colors, all 148 of them
const NAMED_COLORS: Record<string, string> = {
  aliceblue: '#f0f8ff', antiquewhite: '#faebd7', aqua: '#00ffff', aquamarine: '#7fffd4', azure: '#f0ffff',
  beige: '#f5f5dc', bisque: '#ffe4c4', black: '#000000', blanchedalmond: '#ffebcd', blue: '#0000ff',
  blueviolet: '#8a2be2', brown: '#a52a2a', burlywood: '#deb887', cadetblue: '#5f9ea0', chartreuse: '#7fff00',
  chocolate: '#d2691e', coral: '#ff7f50', cornflowerblue: '#6495ed', cornsilk: '#fff8dc', crimson: '#dc143c',
  cyan: '#00ffff', darkblue: '#00008b', darkcyan: '#008b8b', darkgoldenrod: '#b8860b', darkgray: '#a9a9a9',
  darkgreen: '#006400', darkgrey: '#a9a9a9', darkkhaki: '#bdb76b', darkmagenta: '#8b008b', darkolivegreen: '#556b2f',
  darkorange: '#ff8c00', darkorchid: '#9932cc', darkred: '#8b0000', darksalmon: '#e9967a', darkseagreen: '#8fbc8f',
  darkslateblue: '#483d8b', darkslategray: '#2f4f4f', darkslategrey: '#2f4f4f', darkturquoise: '#00ced1',
  darkviolet: '#9400d3', deeppink: '#ff1493', deepskyblue: '#00bfff', dimgray: '#696969', dimgrey: '#696969',
  dodgerblue: '#1e90ff', firebrick: '#b22222', floralwhite: '#fffaf0', forestgreen: '#228b22', fuchsia: '#ff00ff',
  gainsboro: '#dcdcdc', ghostwhite: '#f8f8ff', gold: '#ffd700', goldenrod: '#daa520', gray: '#808080',
  green: '#008000', greenyellow: '#adff2f', grey: '#808080', honeydew: '#f0fff0', hotpink: '#ff69b4',
  indianred: '#cd5c5c', indigo: '#4b0082', ivory: '#fffff0', khaki: '#f0e68c', lavender: '#e6e6fa',
  lavenderblush: '#fff0f5', lawngreen: '#7cfc00', lemonchiffon: '#fffacd', lightblue: '#add8e6', lightcoral: '#f08080',
  lightcyan: '#e0ffff', lightgoldenrodyellow: '#fafad2', lightgray: '#d3d3d3', lightgreen: '#90ee90',
  lightgrey: '#d3d3d3', lightpink: '#ffb6c1', lightsalmon: '#ffa07a', lightseagreen: '#20b2aa',
  lightskyblue: '#87cefa', lightslategray: '#778899', lightslategrey: '#778899', lightsteelblue: '#b0c4de',
  lightyellow: '#ffffe0', lime: '#00ff00', limegreen: '#32cd32', linen: '#faf0e6', magenta: '#ff00ff',
  maroon: '#800000', mediumaquamarine: '#66cdaa', mediumblue: '#0000cd', mediumorchid: '#ba55d3',
  mediumpurple: '#9370db', mediumseagreen: '#3cb371', mediumslateblue: '#7b68ee', mediumspringgreen: '#00fa9a',
  mediumturquoise: '#48d1cc', mediumvioletred: '#c71585', midnightblue: '#191970', mintcream: '#f5fffa',
  mistyrose: '#ffe4e1', moccasin: '#ffe4b5', navajowhite: '#ffdead', navy: '#000080', oldlace: '#fdf5e6',
  olive: '#808000', olivedrab: '#6b8e23', orange: '#ffa500', orangered: '#ff4500', orchid: '#da70d6',
  palegoldenrod: '#eee8aa', palegreen: '#98fb98', paleturquoise: '#afeeee', palevioletred: '#db7093',
  papayawhip: '#ffefd5', peachpuff: '#ffdab9', peru: '#cd853f', pink: '#ffc0cb', plum: '#dda0dd',
  powderblue: '#b0e0e6', purple: '#800080', rebeccapurple: '#663399', red: '#ff0000', rosybrown: '#bc8f8f',
  royalblue: '#4169e1', saddlebrown: '#8b4513', salmon: '#fa8072', sandybrown: '#f4a460', seagreen: '#2e8b57',
  seashell: '#fff5ee', sienna: '#a0522d', silver: '#c0c0c0', skyblue: '#87ceeb', slateblue: '#6a5acd',
  slategray: '#708090', slategrey: '#708090', snow: '#fffafa', springgreen: '#00ff7f', steelblue: '#4682b4',
  tan: '#d2b48c', teal: '#008080', thistle: '#d8bfd8', tomato: '#ff6347', turquoise: '#40e0d0', violet: '#ee82ee',
  wheat: '#f5deb3', white: '#ffffff', whitesmoke: '#f5f5f5', yellow: '#ffff00', yellowgreen: '#9acd32',
};

/** A number as CSS writes one: a sign, digits with a point or a leading
 *  point, and an exponent */
const CSS_NUMBER = '[+-]?(?:\\d*\\.\\d+|\\d+)(?:e[+-]?\\d+)?';
/** hsl() and hsla(): a hue in a unit or none, then saturation and lightness
 *  (in percent, the % optional, as CSS Color 4 has it), separated by
 *  commas or spaces, and an alpha, which a color on white doesn't need */
const HSL = new RegExp('^hsla?\\(\\s*(' + CSS_NUMBER + ')(deg|grad|rad|turn)?\\s*[, ]\\s*(' + CSS_NUMBER + ')%?\\s*[, ]\\s*('
  + CSS_NUMBER + ')%?\\s*(?:[,/]\\s*' + CSS_NUMBER + '%?\\s*)?\\)$');

/** rgb() and rgba(): three channels, each a number to 255 or a
 *  percentage, separated by commas or spaces, and an alpha, which a color
 *  on white doesn't need */
const RGB = new RegExp('^rgba?\\(\\s*(' + CSS_NUMBER + '%?)\\s*[, ]\\s*(' + CSS_NUMBER + '%?)\\s*[, ]\\s*(' + CSS_NUMBER
  + '%?)\\s*(?:[,/]\\s*' + CSS_NUMBER + '%?\\s*)?\\)$');

/** Degrees in one of each unit a CSS hue may be in */
const HUE_UNITS: Record<string, number> = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

/** The color of hue `h` (degrees), saturation `s` and lightness `l` (0 to
 *  1), as #rrggbb, as CSS converts hsl() */
function hslHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360 / 30;
  const sat = Math.max(0, Math.min(1, s)), light = Math.max(0, Math.min(1, l));
  const a = sat * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (n + hue) % 12;
    return light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return '#' + [0, 8, 4].map(n => Math.round(channel(n) * 255).toString(16).padStart(2, '0')).join('');
}

/** A CSS color as #rrggbb, or 'none'; undefined where it isn't one we read */
export function parseColor(value: string): string | undefined {
  const v = value.trim().toLowerCase();
  if (v === 'none' || v === 'transparent') return 'none';
  let m = /^#([0-9a-f]{3,4})$/.exec(v);
  if (m) return '#' + m[1].slice(0, 3).split('').map(c => c + c).join('');
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(v);
  if (m) return '#' + m[1];
  m = RGB.exec(v);
  if (m) {
    const channels = [m[1], m[2], m[3]];
    // With commas, all three are numbers or all percentages
    if (m[0].includes(',') && new Set(channels.map(c => c.endsWith('%'))).size > 1) return undefined;
    const bytes = channels.map(c => c.endsWith('%') ? Number(c.slice(0, -1)) / 100 * 255 : Number(c));
    if (!bytes.every(Number.isFinite)) return undefined;
    return '#' + bytes.map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
  }
  m = HSL.exec(v);
  if (m) {
    const h = Number(m[1]) * HUE_UNITS[m[2] ?? 'deg'], sat = Number(m[3]) / 100, light = Number(m[4]) / 100;
    // A number past a double's range is no color
    return Number.isFinite(h) && Number.isFinite(sat) && Number.isFinite(light) ? hslHex(h, sat, light) : undefined;
  }
  return Object.hasOwn(NAMED_COLORS, v) ? NAMED_COLORS[v] : undefined;
}

/** `spec` split at commas and semicolons, not \, (which Mermaid writes a
 *  comma in a value with, as in stroke-dasharray: 5\, 3) nor those whose
 *  next parenthesis closes one, as in rgb(); in one pass, as a lookahead
 *  for the parenthesis at each comma would rescan the rest of the line */
export function styleParts(spec: string): string[] {
  // Whether the next parenthesis at or after each position is a )
  const closes: boolean[] = new Array<boolean>(spec.length + 1).fill(false);
  for (let i = spec.length - 1; i >= 0; i--) closes[i] = spec[i] === ')' ? true : spec[i] === '(' ? false : closes[i + 1];
  const parts: string[] = [];
  let from = 0;
  for (let i = 0; i < spec.length; i++) {
    if ((spec[i] === ',' || spec[i] === ';') && spec[i - 1] !== '\\' && !closes[i + 1]) {
      parts.push(spec.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(spec.slice(from));
  return parts;
}

/** `fill:#f9f,stroke:#333,stroke-width:4px` as properties; those it can't
 *  read (an unknown color, a font) are left out */
export function parseStyle(spec: string): StyleProps {
  const out: StyleProps = {};
  /** Whether rx was given, which wins over ry */
  let rx = false;
  for (const part of styleParts(spec.replace(/;\s*$/, ''))) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const key = part.slice(0, i).trim().toLowerCase();
    let value = part.slice(i + 1).trim().replace(/\\,/g, ',');
    if (value.endsWith('!important')) value = value.slice(0, -'!important'.length).trimEnd();
    switch (key) {
      case 'fill': case 'background': case 'background-color': { const c = parseColor(value); if (c) out.fill = c; break; }
      case 'stroke': { const c = parseColor(value); if (c) out.stroke = c; break; }
      case 'color': { const c = parseColor(value); if (c && c !== 'none') out.color = c; break; }
      case 'stroke-width': { const n = parseFloat(value); if (Number.isFinite(n) && n >= 0 && n <= 20) out.strokeWidth = n; break; }
      case 'stroke-dasharray': {
        const nums = value.split(/[\s,]+/).filter(Boolean).map(Number);
        if (nums.length && nums.every(n => Number.isFinite(n) && n >= 0 && n <= 100)) out.dash = nums;
        break;
      }
      case 'font-weight': out.bold = /bold|[6-9]00/.test(value); break;
      case 'font-style': out.italic = /italic|oblique/.test(value); break;
      case 'font-size': { const f = parseFontSize(value); if (f) out.fontSize = f; break; }
      case 'rx': case 'ry': {
        // A length in px, as CSS has it (a bare number too, as SVG's attribute)
        const m = /^(\d+(?:\.\d+)?|\.\d+)(px)?$/i.exec(value);
        const ok = !!m && Number(m[1]) <= 1000;
        if (ok && (key === 'rx' || !rx)) out.radius = Number(m[1]);
        // An rx a browser drops leaves ry its say
        if (key === 'rx' && ok) rx = true;
        break;
      }
      case 'line-height': {
        const m = /^(\d+(?:\.\d+)?|\.\d+)px$/i.exec(value);
        if (m && Number(m[1]) >= 1 && Number(m[1]) <= 200) out.lineHeight = Number(m[1]);
        break;
      }
    }
  }
  return out;
}

/** The relative luminance of a #rrggbb color, as WCAG has it */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The contrast between two #rrggbb colors, from 1 to 21, as WCAG has it */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

/** Of a dark and a light text color, the one that reads better on `fill` */
export function legibleText(fill: string, dark: string, light: string): string {
  return contrastRatio(fill, dark) >= contrastRatio(fill, light) ? dark : light;
}

/** The #rrggbb color a share `t` (0 to 1) of the way from `a` to `b` */
export function mixColor(a: string, b: string, t: number): string {
  return '#' + [1, 3, 5].map(i => {
    const p = parseInt(a.slice(i, i + 2), 16), q = parseInt(b.slice(i, i + 2), 16);
    return Math.round(p + (q - p) * t).toString(16).padStart(2, '0');
  }).join('');
}

const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb: readonly number[]) => '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

/** The opacity a CSS color gives itself, from 0 to 1: rgba()'s fourth
 *  number (or percentage), #rrggbbaa's or #rgba's last digits; 1 where
 *  it gives none */
export function colorAlpha(value: string): number {
  const v = value.trim().toLowerCase();
  let m = /^rgba?\(\s*[\d.]+%?\s*[, ]\s*[\d.]+%?\s*[, ]\s*[\d.]+%?\s*[,/]\s*([\d.]+)(%?)\s*\)$/.exec(v);
  if (m) return Math.max(0, Math.min(1, Number(m[1]) / (m[2] ? 100 : 1)));
  if ((m = /^#[0-9a-f]{6}([0-9a-f]{2})$/.exec(v))) return parseInt(m[1], 16) / 255;
  if ((m = /^#[0-9a-f]{3}([0-9a-f])$/.exec(v))) return parseInt(m[1] + m[1], 16) / 255;
  return 1;
}

/** A front matter's top-level `title:`, read as YAML reads it on its
 *  line, which Mermaid gives a diagram that has none of its own */
export function frontMatterTitle(yaml: string | undefined): string | undefined {
  for (const line of (yaml ?? '').split('\n')) {
    const m = /^title[ \t]*:(.*)$/.exec(line);
    if (m) return yamlScalar(m[1]) || undefined;
  }
  return undefined;
}

/** The #rrggbb that `color` (#rrggbb) at opacity `alpha` shows over
 *  `under`, white where none is given: an opacity drawn opaque */
export function composite(color: string, alpha: number, under = '#ffffff'): string {
  const top = channels(color), bottom = channels(under);
  return toHex(top.map((v, i) => v * alpha + bottom[i] * (1 - alpha)));
}

/** `hex` (#rrggbb) with its HSL lightness `points` percentage points
 *  lower, as khroma's darken, which Mermaid's themes use */
export function darken(hex: string, points: number): string {
  const [r, g, b] = channels(hex).map(v => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const l2 = Math.max(0, l - points / 100);
  const c = (1 - Math.abs(2 * l2 - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l2 - c / 2;
  const [r2, g2, b2] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return toHex([r2 + m, g2 + m, b2 + m].map(v => v * 255));
}

/** A directive's opening, its name and the blanks after it, as Mermaid's
 *  directive pattern reads them after %%{ */
const DIRECTIVE_NAME = /\s*(?:\w+\s*:|\w+)\s*/y;

/** `text`'s lines with its directives dropped as Mermaid's removeDirectives
 *  drops them, with the number of the line of `text` each starts on (from
 *  0). As its pattern, /%%{\s*(?:\w+\s*:|\w+)\s*(?:\w+|(?:(?!}%%).|\n)*)?
 *  \s*(?:}%%)?/, reads one: %%{ and a name, then a word, or anything up to
 *  a }%% (or a line separator, or the end), then blanks and its }%% where
 *  it has one. A %%{ with no name stays. Scanned once: the next }%% and
 *  line separator are each found once for every directive after them */
export function withoutDirectives(text: string): { lines: string[]; starts: number[]; lineAt: (offset: number) => number } {
  let out = '', from = 0, line = 0;
  const starts = [0];
  // Where in the text kept each kept line break is, and where each one
  // dropped with a directive was, so any place in it has its source line
  const kept: number[] = [], joined: number[] = [];
  // The next line break at or after i, found once for every i before it
  // (-2: none after here)
  let newline = -1;
  const newlineFrom = (i: number) => {
    if (newline !== -2 && newline < i) { newline = text.indexOf('\n', i); if (newline < 0) newline = -2; }
    return newline;
  };
  // Text kept, its line breaks starting lines; text dropped, its line
  // breaks only counted, and a line with no text kept yet starting where
  // the text after it does
  let blank = true;
  const keep = (to: number) => {
    for (let nl = newlineFrom(from); nl >= 0 && nl < to; nl = newlineFrom(nl + 1)) { starts.push(++line); kept.push(out.length + nl - from); }
    const piece = text.slice(from, to), last = piece.lastIndexOf('\n');
    blank = (last >= 0 || blank) && /^[ \t]*$/.test(piece.slice(last + 1));
    out += piece;
    from = to;
  };
  const drop = (to: number) => {
    for (let nl = newlineFrom(from); nl >= 0 && nl < to; nl = newlineFrom(nl + 1)) { line++; joined.push(out.length); }
    if (blank) starts[starts.length - 1] = line;
    from = to;
  };
  const endOf = directiveEnds(text);
  for (let at = text.indexOf('%%{'); at >= 0; at = text.indexOf('%%{', at)) {
    const end = endOf(at);
    if (end < 0) { at += 3; continue; }
    keep(at);
    drop(end);
    at = end;
  }
  keep(text.length);
  // How many of sorted `at` are before `offset` (or at it, `orAt`)
  const before = (at: number[], offset: number, orAt: boolean) => {
    let lo = 0, hi = at.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (at[mid] < offset || orAt && at[mid] === offset) lo = mid + 1; else hi = mid; }
    return lo;
  };
  // A place after a kept line break is on the next line; one at or after
  // where a dropped one was, on the line the directive ended on
  const lineAt = (offset: number) => before(kept, offset, false) + before(joined, offset, true);
  return { lines: out.split('\n'), starts, lineAt };
}

/** For the %%{ at each `at` in `text`, asked in order, where the directive
 *  it opens ends, as Mermaid's directive pattern reads one (see
 *  withoutDirectives), or -1 where it has no name and so isn't one. The
 *  next }%% and line separator are each found once for every `at` before
 *  them */
export function directiveEnds(text: string): (at: number) => number {
  // -2: none after here
  let close = -1, separator = -1;
  const nextAt = (found: number, at: number, find: () => number) => found >= at || found === -2 ? found : find();
  return at => {
    DIRECTIVE_NAME.lastIndex = at + 3;
    if (!DIRECTIVE_NAME.test(text)) return -1;
    let end = DIRECTIVE_NAME.lastIndex;
    if (/\w/.test(text[end] ?? '')) {
      while (end < text.length && /\w/.test(text[end])) end++;
    } else {
      const from = end;
      close = nextAt(close, from, () => { const i = text.indexOf('}%%', from); return i < 0 ? -2 : i; });
      separator = nextAt(separator, from, () => { const m = /[\u2028\u2029]/g; m.lastIndex = from; return m.exec(text)?.index ?? -2; });
      end = Math.min(close < 0 ? text.length : close, separator < 0 ? text.length : separator);
    }
    while (end < text.length && /\s/.test(text[end])) end++;
    if (text.startsWith('}%%', end)) end += 3;
    return end;
  };
}

/** `text` with each %%{ through the first }%% after it blanked but for
 *  its line breaks, as `text.replace(/%%\{[\s\S]*?\}%%/g, ...)` would,
 *  in one pass: that pattern tries to the end from each %%{ with no }%%
 *  after it */
export function blankDirectives(text: string): string {
  let out = '', from = 0;
  for (let at = text.indexOf('%%{'); at >= 0; at = text.indexOf('%%{', from)) {
    const close = text.indexOf('}%%', at + 3);
    // None after this %%{, so none after a later one either
    if (close < 0) break;
    out += text.slice(from, at) + text.slice(at, close + 3).replace(/[^\n]/g, '');
    from = close + 3;
  }
  return out + text.slice(from);
}

/** `text` with each run of blanks holding a line break as one space, in
 *  one pass. A pattern for blanks, a line break and blanks would try each
 *  start in a long run of blanks with no line break */
export function joinLines(text: string): string {
  if (!text.includes('\n')) return text;
  const parts = text.split('\n');
  let out = parts[0].trimEnd();
  for (let i = 1; i < parts.length; i++) {
    const last = i === parts.length - 1;
    const part = last ? parts[i].trimStart() : parts[i].trim();
    // A run of blanks over several line breaks is one space
    if (part !== '' || last) out += ' ' + part;
  }
  return out;
}
