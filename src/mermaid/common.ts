// What every diagram type reads alike: errors with their line, labels'
// entity codes and line breaks, and style properties.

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
  if (md) s = md[1].replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|[^\w*])[*_]([^*_]+)[*_](?![\w*])/g, '$1$2');
  return decodeBreaksAndEntities(s).replace(/\\n/g, md ? '\n' : '\\n');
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
}

const NAMED_COLORS: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00',
  orange: '#ffa500', purple: '#800080', gray: '#808080', grey: '#808080', silver: '#c0c0c0', maroon: '#800000',
  olive: '#808000', lime: '#00ff00', aqua: '#00ffff', cyan: '#00ffff', teal: '#008080', navy: '#000080',
  fuchsia: '#ff00ff', magenta: '#ff00ff', pink: '#ffc0cb', brown: '#a52a2a', gold: '#ffd700', indigo: '#4b0082',
  violet: '#ee82ee', coral: '#ff7f50', salmon: '#fa8072', khaki: '#f0e68c', crimson: '#dc143c', tomato: '#ff6347',
  lightgray: '#d3d3d3', lightgrey: '#d3d3d3', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', lightblue: '#add8e6',
  lightgreen: '#90ee90', lightyellow: '#ffffe0', darkblue: '#00008b', darkgreen: '#006400', darkred: '#8b0000',
  steelblue: '#4682b4', skyblue: '#87ceeb', lavender: '#e6e6fa', beige: '#f5f5dc', ivory: '#fffff0', wheat: '#f5deb3',
  tan: '#d2b48c', chocolate: '#d2691e', orchid: '#da70d6', plum: '#dda0dd', turquoise: '#40e0d0', slategray: '#708090',
  whitesmoke: '#f5f5f5', gainsboro: '#dcdcdc', honeydew: '#f0fff0', mintcream: '#f5fffa', aliceblue: '#f0f8ff',
};

/** A CSS color as #rrggbb, or 'none'; undefined where it isn't one we read */
export function parseColor(value: string): string | undefined {
  const v = value.trim().toLowerCase();
  if (v === 'none' || v === 'transparent') return 'none';
  let m = /^#([0-9a-f]{3,4})$/.exec(v);
  if (m) return '#' + m[1].slice(0, 3).split('').map(c => c + c).join('');
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(v);
  if (m) return '#' + m[1];
  m = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/.exec(v);
  if (m) return '#' + [m[1], m[2], m[3]].map(n => Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, '0')).join('');
  return NAMED_COLORS[v];
}

/** `spec` split at commas and semicolons, not \, (which Mermaid writes a
 *  comma in a value with, as in stroke-dasharray: 5\, 3) nor those whose
 *  next parenthesis closes one, as in rgb(); in one pass, as a lookahead
 *  for the parenthesis at each comma would rescan the rest of the line */
function styleParts(spec: string): string[] {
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
