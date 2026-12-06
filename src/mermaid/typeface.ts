// The typeface a diagram's text is drawn and measured in, from the font
// the document names (frontmatter's diagram-font), Calibri by default.
//
// Text is measured from width tables (font-widths.ts), never from the
// fonts installed, so the preview and export lay a diagram out alike on
// any machine. A font whose metrics a table has is measured exactly:
// Calibri as Carlito, Arial and Helvetica as Liberation Sans, Times New
// Roman as Liberation Serif, Courier New as Liberation Mono; Consolas, a
// little narrower, as Liberation Mono too, so with room to spare. Any other
// is measured in the table of its kind, Liberation Sans for a sans-serif
// or one whose kind isn't known, with room to spare, as no box may be
// narrower than the text it holds: as wide as Verdana, the widest of the
// common fonts, with Liberation Sans's widths. That's room for text of
// ordinary letters, not for a long run of one narrow letter that's
// wider in the font than in the table, as Verdana's i.

import { FONT_METRICS, type FaceMetrics } from './font-widths';

/** A face of the bundled ones, which the PNG of a diagram is drawn in */
export type RasterFace = 'Carlito' | 'LiberationSerif' | 'LiberationMono';

export interface Typeface {
  /** The SVG's font-family: the font, its metric twin, its generic family */
  family: string;
  metrics: FaceMetrics;
  /** How much wider than its table's widths the text may be */
  slack: number;
  raster: RasterFace;
}

/** Calibri, as diagrams are drawn without a diagram-font */
export const DEFAULT_TYPEFACE: Typeface = {
  family: 'Calibri, Carlito, sans-serif',
  // The cap height and average letter diagrams have been drawn with
  metrics: { ...FONT_METRICS.carlito, capHeight: 0.644, average: 480 },
  slack: 1,
  raster: 'Carlito',
};

/** Verdana's widths over Liberation Sans's, the widest of the common fonts */
const UNKNOWN_SLACK = 1.15;

const key = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, '');

// Fonts by their metrics' table, as their names are written without
// spaces, in lower case
const EXACT: Record<string, [FaceMetrics, string, RasterFace, string]> = {
  calibri: [FONT_METRICS.carlito, 'Carlito', 'Carlito', 'sans-serif'],
  carlito: [FONT_METRICS.carlito, 'Calibri', 'Carlito', 'sans-serif'],
  arial: [FONT_METRICS.liberationSans, 'Liberation Sans', 'Carlito', 'sans-serif'],
  helvetica: [FONT_METRICS.liberationSans, 'Liberation Sans', 'Carlito', 'sans-serif'],
  liberationsans: [FONT_METRICS.liberationSans, 'Arial', 'Carlito', 'sans-serif'],
  arimo: [FONT_METRICS.liberationSans, 'Arial', 'Carlito', 'sans-serif'],
  timesnewroman: [FONT_METRICS.liberationSerif, 'Liberation Serif', 'LiberationSerif', 'serif'],
  times: [FONT_METRICS.liberationSerif, 'Liberation Serif', 'LiberationSerif', 'serif'],
  liberationserif: [FONT_METRICS.liberationSerif, 'Times New Roman', 'LiberationSerif', 'serif'],
  tinos: [FONT_METRICS.liberationSerif, 'Times New Roman', 'LiberationSerif', 'serif'],
  couriernew: [FONT_METRICS.liberationMono, 'Liberation Mono', 'LiberationMono', 'monospace'],
  courier: [FONT_METRICS.liberationMono, 'Liberation Mono', 'LiberationMono', 'monospace'],
  liberationmono: [FONT_METRICS.liberationMono, 'Courier New', 'LiberationMono', 'monospace'],
  cousine: [FONT_METRICS.liberationMono, 'Courier New', 'LiberationMono', 'monospace'],
  consolas: [FONT_METRICS.liberationMono, 'Liberation Mono', 'LiberationMono', 'monospace'],
};

// Serif and monospaced fonts' names, of those not measured exactly
const SERIF = /serif|roman|georgia|cambria|caladea|garamond|palatino|baskerville|bookantiqua|bookman|centuryschoolbook|constantia|didot|minion|charter|sabon|caslon|bodoni|hoefler|newyork|literata|merriweather|sourceserif|notoserif|ptserif|crimson|lora/;
const MONO = /mono|courier|consol|menlo|monaco|code|inconsolata|lucidaconsole|andale/;

/** A font's name as a CSS font-family list holds it without quotes, as
 *  the default's names are: its words, without quotes, commas,
 *  backslashes, semicolons, braces or angle brackets */
function familyName(name: string): string {
  return name.replace(/["',\\;{}<>]/g, '').replace(/\s+/g, ' ').trim();
}

/** The typeface of the font named `name`, or the default without one */
export function diagramTypeface(name: string | undefined): Typeface {
  const written = name === undefined ? '' : familyName(name);
  if (!written) return DEFAULT_TYPEFACE;
  const k = key(written);
  // In quotes where a word of it isn't a CSS identifier, as one that starts
  // with a digit or holds a period, which CSS reads as no name, and with it
  // the whole list
  const font = written.split(' ').every(word => /^-?[A-Za-z_\u0080-\uffff][\w\u0080-\uffff-]*$/.test(word)) ? written : "'" + written + "'";
  if (k === 'calibri') return DEFAULT_TYPEFACE;
  // Its own keys only, not an object's, as constructor
  const exact = Object.hasOwn(EXACT, k) ? EXACT[k] : undefined;
  if (exact) {
    const [metrics, twin, raster, generic] = exact;
    return { family: font + ', ' + twin + ', ' + generic, metrics, slack: 1, raster };
  }
  // Sans-serif fonts' kind isn't named: measured as the widest of them
  const serif = SERIF.test(k) && !/sansserif|sans$/.test(k);
  const mono = !serif && MONO.test(k);
  return serif
    ? { family: font + ', Liberation Serif, serif', metrics: FONT_METRICS.liberationSerif, slack: UNKNOWN_SLACK, raster: 'LiberationSerif' }
    : mono
      ? { family: font + ', Liberation Mono, monospace', metrics: FONT_METRICS.liberationMono, slack: UNKNOWN_SLACK, raster: 'LiberationMono' }
      : { family: font + ', Liberation Sans, Arial, sans-serif', metrics: FONT_METRICS.liberationSans, slack: UNKNOWN_SLACK, raster: 'Carlito' };
}
