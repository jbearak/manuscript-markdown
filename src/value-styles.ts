// -----------------------------------------------------------
// How a value's number is styled beyond its digits (see values.ts): as a
// p-value (style=p), a percent (style=percent), to significant digits
// (sig=), without a leading zero, or with a true minus sign. One reading
// of the options, for a shortcode's and a template placeholder's, as
// `{p.value:p}`, and of the frontmatter settings, so the three agree.
// -----------------------------------------------------------

/** A number's style beyond its digits and marks */
export interface NumberStyle {
  /** `p`: a p-value, `< 0.001` below the smallest it can show; `p2`: a
   *  p-value to two decimals, three below 0.01, as NEJM and gtsummary write
   *  one; `percent`: times 100, with %; `sci`: as 2.6 × 10⁻²⁰ */
  style?: 'p' | 'p2' | 'gtsummary' | 'percent' | 'sci';
  /** Significant digits, in place of digits after the mark */
  sig?: number;
  /** false to drop a leading zero, as APA writes `.05` */
  leadingZero?: boolean;
  /** `minus` for a minus sign (U+2212) in place of a hyphen, `hyphen`
   *  for a hyphen in place of a minus sign */
  minus?: 'minus' | 'hyphen';
  /** `half-even` to round a tie to an even digit, as R's round() does */
  rounding?: 'half-even';
}

/** The options of a shortcode that style a number, beside digits= */
export const STYLE_OPTIONS = ['style', 'sig', 'leading-zero'];

/** Whether `style` writes a p-value. Its digits are its own, 3 for `p`, which
 *  digits= given for it changes, never a file's digits= or the document's
 *  value-digits, which are chosen for estimates and would write 0.034 as
 *  `< 0.1` */
export const isPStyle = (style: NumberStyle['style']) => style === 'p' || style === 'p2' || style === 'gtsummary';

/** A shortcode's style options as a style, or why one can't be read */
export function styleOfOptions(options: Record<string, string>): { style: NumberStyle; error?: string } {
  const style: NumberStyle = {};
  if (options.style !== undefined) {
    if (options.style === 'p' || options.style === 'p2' || options.style === 'gtsummary' || options.style === 'percent' || options.style === 'sci') style.style = options.style;
    else return { style, error: '`style=' + options.style + '` isn\'t p, p2, gtsummary, percent or sci' };
  }
  if (options.sig !== undefined) {
    if (/^(?:[1-9]|1[0-5])$/.test(options.sig)) style.sig = Number(options.sig);
    else return { style, error: '`sig=' + options.sig + '` isn\'t a number from 1 to 15' };
  }
  if (isPStyle(style.style) && style.sig !== undefined) return { style, error: '`sig=` doesn\'t apply with `style=' + style.style + '`, which sets its own digits' };
  if (style.sig !== undefined && options.digits !== undefined) return { style, error: 'Give `digits=` or `sig=`, not both' };
  const zero = options['leading-zero'];
  if (zero !== undefined) {
    if (zero === 'yes' || zero === 'no') style.leadingZero = zero === 'yes';
    else return { style, error: '`leading-zero=' + zero + '` isn\'t yes or no' };
  }
  return { style };
}

/** A template placeholder's spec, after its colon, as `p`, `2`,
 *  `percent,1` or `sig=3,leading-zero=no`: its digits (or `source`) and
 *  style, or why it can't be read */
export function specOf(spec: string): { digits?: number | 'source'; style: NumberStyle } | string {
  const options: Record<string, string> = {};
  let digits: number | 'source' | undefined;
  for (const token of spec.split(',').map(part => part.trim())) {
    if (/^\d{1,2}$/.test(token)) digits = Number(token);
    else if (token === 'source') digits = 'source';
    else if (token === 'p' || token === 'p2' || token === 'gtsummary' || token === 'percent' || token === 'sci') options.style = token;
    else if (/^(?:sig|leading-zero|style|digits)=[^=]*$/.test(token)) {
      const [name, value] = token.split('=');
      if (name === 'digits') {
        if (!/^(?:\d{1,2}|source)$/.test(value)) return '`digits=' + value + '` isn\'t source or a number from 0 to 99.';
        digits = value === 'source' ? 'source' : Number(value);
      } else options[name] = value;
    } else return '`' + token + '` isn\'t a placeholder format: write digits, as 2, p, p2, percent, sci, sig=3 or leading-zero=no, separated by commas.';
  }
  const { style, error } = styleOfOptions({ ...options, ...(typeof digits === 'number' ? { digits: String(digits) } : {}) });
  return error ? error + '.' : { digits, style };
}

/**
 * A number's text, as JSON writes one, with its point moved `shift`
 * places right, written without an exponent, exactly: `0.4123` and 2 give
 * `41.23`, `2.5e-3` and 0 `0.0025`. Undefined if it isn't such a number.
 */
export function plainDecimal(text: string, shift = 0): string | undefined {
  // A number below 1 as Stata writes it, `.497`, with no digit before its mark
  const match = /^(-?)(\d+|(?=\.\d))(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) return undefined;
  const [, sign, integerPart, fractionPart = '', exponentPart = '0'] = match;
  const exponent = Number(exponentPart) + shift;
  if (Math.abs(exponent) > 400) return undefined;
  let digits = integerPart + fractionPart;
  let point = integerPart.length + exponent;
  if (point < 0) { digits = '0'.repeat(-point) + digits; point = 0; }
  if (point > digits.length) digits = digits.padEnd(point, '0');
  const integer = digits.slice(0, point).replace(/^0+(?=\d)/, '') || '0';
  const fraction = digits.slice(point).replace(/0+$/, '');
  const zero = /^0*$/.test(integer + fraction);
  return (sign && !zero ? '-' : '') + integer + (fraction ? '.' + fraction : '');
}

/** The decimals that give `text`, a plain decimal, `sig` significant
 *  digits, which may be fewer than none, as -2 to round to hundreds */
export function decimalsForSig(text: string, sig: number): number {
  const [integer, fraction = ''] = text.replace('-', '').split('.');
  const lead = integer.replace(/^0+/, '');
  if (lead) return sig - lead.length;
  const zeros = /^0*/.exec(fraction)![0].length;
  return zeros === fraction.length ? sig - 1 : sig + zeros;
}

/** A number's sign, `sign` as written, as `style.minus` says: a minus
 *  sign, a hyphen, or as written */
export function signOf(style: NumberStyle, sign: string): string {
  if (sign !== '-' && sign !== '\u2212') return sign;
  return style.minus === 'minus' ? '\u2212' : style.minus === 'hyphen' ? '-' : sign;
}

/** `text`, a number shown, without its leading zero where `leadingZero`
 *  is false, as `.05`, and its sign as `minus` says (see NumberStyle) */
export function finishedNumber(text: string, style: NumberStyle): string {
  let out = text;
  if (style.leadingZero === false) out = out.replace(/^([<>]\s?)?([-−]?)0(?=[.,·]\d)/, (_, op: string | undefined, sign: string) => (op ?? '') + sign);
  if (style.minus) out = out.replace(/^([<>]\s?)?[-\u2212](?=[\d.,·])/, (_, op: string | undefined) => (op ?? '') + signOf(style, '-'));
  return out;
}
