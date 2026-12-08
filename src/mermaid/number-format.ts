// Numbers written to a d3-format specifier, as Mermaid writes a chart's
// values (a treemap's valueFormat): [[fill]align][sign][symbol][0][width]
// [,][.precision][~][type], in d3's default (US English) locale: "." for
// the decimal point, "," between thousands, "$" for currency and "−"
// (U+2212) for minus. Types: e f g r s % p d b o x X c and n; no type is
// d3's ".12~g", the shortest exact form. Unlike d3, a width past 100 is
// taken as 100, so no specifier makes a string without bound. Written
// after d3-format's documented behavior (see NOTICE.txt).

const SPEC = /^(?:(.)?([<>=^]))?([+\-( ])?([$#])?(0)?(\d+)?(,)?(\.\d+)?(~)?([a-z%])?$/i;
const MINUS = '−';
/** The widest a number is padded to, where d3 pads to any width */
const MAX_WIDTH = 100;
const SI = ['y', 'z', 'a', 'f', 'p', 'n', 'µ', 'm', '', 'k', 'M', 'G', 'T', 'P', 'E', 'Z', 'Y'];

/** x's significant digits to `p` of them (all, where p is 0) and its
 *  power of ten, or none where it has none: 0, NaN or Infinity */
function decimalParts(x: number, p: number): [string, number] | undefined {
  if (!Number.isFinite(x) || x === 0) return undefined;
  const s = p ? x.toExponential(p - 1) : x.toExponential();
  const e = s.indexOf('e');
  const coefficient = s.slice(0, e);
  return [coefficient.length > 1 ? coefficient[0] + coefficient.slice(2) : coefficient, Number(s.slice(e + 1))];
}

/** x to `p` significant digits, in plain decimal form */
function rounded(x: number, p: number): string {
  const d = decimalParts(x, p);
  if (!d) return String(x);
  const [c, e] = d;
  if (e < 0) return '0.' + '0'.repeat(-e - 1) + c;
  return c.length > e + 1 ? c.slice(0, e + 1) + '.' + c.slice(e + 1) : c + '0'.repeat(e - c.length + 1);
}

/** x to `p` significant digits, scaled to an SI prefix's thousands, and
 *  the power of a thousand it was scaled by */
function siDigits(x: number, p: number): [string, number] {
  const d = decimalParts(x, p);
  if (!d) return [x.toPrecision(p), 0];
  const [c, e] = d;
  const power = Math.max(-8, Math.min(8, Math.floor(e / 3)));
  const i = e - power * 3 + 1, n = c.length;
  const digits = i === n ? c
    : i > n ? c + '0'.repeat(i - n)
      : i > 0 ? c.slice(0, i) + '.' + c.slice(i)
        : '0.' + '0'.repeat(-i) + decimalParts(x, Math.max(0, p + i - 1))![0];
  return [digits, power];
}

/** An integer's digits, with no exponent however large */
function integer(x: number): string {
  const r = Math.round(x);
  return Math.abs(r) >= 1e21 ? r.toLocaleString('en').replace(/,/g, '') : r.toString(10);
}

/** `s` with the zeros after its point that change nothing dropped */
function trimZeros(s: string): string {
  let i0 = -1, i1 = 0;
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if (c === '.') i0 = i1 = i;
    else if (c === '0') { if (i0 === 0) i0 = i; i1 = i; }
    else if (c >= '1' && c <= '9') { if (i0 > 0) i0 = 0; }
    else break;
  }
  return i0 > 0 ? s.slice(0, i0) + s.slice(i1 + 1) : s;
}

/** Digits with commas between thousands, at most `width` characters */
function group(value: string, width: number): string {
  const parts: string[] = [];
  let i = value.length, length = 0;
  while (i > 0) {
    const g = length + 4 > width ? Math.max(1, width - length) : 3;
    parts.push(value.substring(i - g, i));
    i -= g;
    if ((length += g + 1) > width) break;
  }
  return parts.reverse().join(',');
}

/** The function that writes a number as `spec` says; an Error where d3
 *  doesn't read `spec` */
export function numberFormat(spec: string): (n: number) => string {
  const m = SPEC.exec(spec);
  if (!m) throw new Error('Invalid number format: ' + spec);
  let fill = m[1] ?? ' ', align = m[2] ?? '>', comma = !!m[7], trim = !!m[9], type = m[10] ?? '';
  const sign = m[3] ?? '-', symbol = m[4] ?? '', width = m[6] === undefined ? 0 : Math.min(MAX_WIDTH, Number(m[6]));
  let zero = !!m[5], precision = m[8] === undefined ? undefined : Number(m[8].slice(1));
  if (type === 'n') { comma = true; type = 'g'; } else if (!'efgrs%pdboxXc'.includes(type) || type === '') {
    precision ??= 12;
    trim = true;
    type = 'g';
  }
  if (zero || (fill === '0' && align === '=')) { zero = true; fill = '0'; align = '='; }
  const prefix = symbol === '$' ? '$' : symbol === '#' && /[boxX]/.test(type) ? '0' + type.toLowerCase() : '';
  const suffix = symbol === '$' ? '' : /[%p]/.test(type) ? '%' : '';
  const splitsPoint = /[defgprs%]/.test(type);
  const p = precision === undefined ? 6 : /[gprs]/.test(type) ? Math.max(1, Math.min(21, precision)) : Math.max(0, Math.min(20, precision));

  const digits = (x: number): [string, string] => {
    switch (type) {
      case 'e': return [x.toExponential(p), ''];
      case 'f': return [x.toFixed(p), ''];
      case 'g': return [x.toPrecision(p), ''];
      case 'r': return [rounded(x, p), ''];
      case '%': return [(x * 100).toFixed(p), ''];
      case 'p': return [rounded(x * 100, p), ''];
      case 'd': return [integer(x), ''];
      case 'b': return [Math.round(x).toString(2), ''];
      case 'o': return [Math.round(x).toString(8), ''];
      case 'x': return [Math.round(x).toString(16), ''];
      case 'X': return [Math.round(x).toString(16).toUpperCase(), ''];
      default: { const [d, power] = siDigits(x, p); return [d, SI[8 + power]]; } // 's'
    }
  };

  return (n: number) => {
    let valuePrefix = prefix, valueSuffix = suffix, value: string;
    if (type === 'c') {
      valueSuffix = String(n) + valueSuffix;
      value = '';
    } else {
      let negative = n < 0 || 1 / n < 0;
      let si = '';
      if (Number.isNaN(n)) value = 'NaN';
      else [value, si] = digits(Math.abs(n));
      if (trim) value = trimZeros(value);
      if (negative && Number(value) === 0 && sign !== '+') negative = false;
      valuePrefix = (negative ? (sign === '(' ? '(' : MINUS) : sign === '-' || sign === '(' ? '' : sign) + valuePrefix;
      valueSuffix = si + valueSuffix + (negative && sign === '(' ? ')' : '');
      if (splitsPoint) {
        // The digits before the point are grouped; the rest is suffix
        for (let i = 0; i < value.length; i++) {
          const c = value.charCodeAt(i);
          if (c < 48 || c > 57) {
            valueSuffix = value.slice(i) + valueSuffix;
            value = value.slice(0, i);
            break;
          }
        }
      }
    }
    if (comma && !zero) value = group(value, Infinity);
    const length = valuePrefix.length + value.length + valueSuffix.length;
    let padding = length < width ? fill.repeat(width - length) : '';
    if (comma && zero) {
      value = group(padding + value, padding.length ? width - valueSuffix.length : Infinity);
      padding = '';
    }
    switch (align) {
      case '<': return valuePrefix + value + valueSuffix + padding;
      case '=': return valuePrefix + padding + value + valueSuffix;
      case '^': {
        const half = padding.length >> 1;
        return padding.slice(0, half) + valuePrefix + value + valueSuffix + padding.slice(half);
      }
      default: return padding + valuePrefix + value + valueSuffix;
    }
  };
}
