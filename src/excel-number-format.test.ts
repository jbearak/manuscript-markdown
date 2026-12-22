import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import * as XLSX from '@e965/xlsx';
import { DATE_FORMATS, DIFFERENCES, NUMBER_FORMATS } from '../test/fixtures/excel-formats';
import { formatNumber, formatSections, formatText } from './excel-number-format';

setDefaultTimeout(60_000);

// What our formatter shows, against SheetJS's (its SSF), which showed cells
// before it, on formats real files have and random ones, but where that's
// wrong (see DIFFERENCES), each of which scripts/excel-format-parity.ts asks
// LibreOffice too

const shown = (format: string, value: number, date1904 = false) => formatNumber(formatSections(format), value, date1904);
const text = (format: string, value: string) => formatText(formatSections(format), value);

/** What SheetJS shows, undefined where it can't read the format */
function sheetJs(format: string, value: number | string, date1904 = false): string | undefined {
  try {
    return (XLSX.SSF as unknown as { format: (format: string, value: unknown, options: object) => string }).format(format, value, { date1904 });
  } catch {
    return undefined;
  }
}

/** Random numbers from 0 to 1, the same each run */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random number of up to 12 digits, the last not a 5, which could be a
 *  half to round, nor with a decimal past ten before the point */
function randomNumber(next: () => number): number {
  const sign = next() < 0.4 ? -1 : 1;
  if (next() < 0.03) return 0;
  const whole = next() < 0.25;
  const digits = 1 + Math.floor(next() * (whole ? 10 : 12));
  let mantissa = Math.floor(next() * 10 ** digits);
  if (/50*$/.test(String(mantissa))) mantissa++;
  if (whole) return sign * mantissa;
  const magnitude = Math.floor(next() * 18) - 7;
  const value = Number(mantissa + 'e' + (magnitude - digits));
  return sign * (value >= 1e9 ? Math.round(value) : value);
}

describe('a number', () => {
  test.each([
    // General
    ['General', 0, '0'], ['General', 0.1, '0.1'], ['General', -1.5, '-1.5'], ['General', 1234567890, '1234567890'], ['General', 12345678901, '12345678901'], ['General', 123456789012, '1.23457E+11'],
    ['General', 0.1 + 0.2, '0.3'], ['General', 1 / 3, '0.333333333'], ['General', 12345.6789012345, '12345.6789'], ['General', 0.0001234567891, '0.000123457'], ['General', 0.0000123456789, '1.23457E-05'], ['General', 1e-10, '1E-10'], ['General', 1e100, '1E+100'],
    ['General', 99999999999.9, '1E+11'], ['General', 9999999999.95, '10000000000'], ['', 1.5, '1.5'], ['general', 5, '5'],
    // Places
    ['0', 1.5, '2'], ['#', 0, ''], ['#.##', 0, '.'], ['0.##', 5, '5.'], ['000', 5, '005'], ['?0', 5, ' 5'], ['0.0?', 5, '5.0 '], ['?.?', 0, ' . '], ['.00', 12.345, '12.35'], ['0.00', 1e21, '1000000000000000000000.00'], ['0', 1e300, '1' + '0'.repeat(300)], ['0.00', 5e-324, '0.00'],
    // Groups, thousands and percents
    ['#,##0', 1234567, '1,234,567'], ['#,##0', 12, '12'], ['0,000,000', 1234, '0,001,234'], ['#,##0,', 1234567, '1,235'], ['0.0,,"M"', 1234567, '1.2M'], ['0%', 0.285, '29%'], ['0.0%', 1.23456, '123.5%'], ['0%%', 0.01, '100%%'],
    // Exponents
    ['0.00E+00', 12345, '1.23E+04'], ['0.00E-00', 12345, '1.23E04'], ['0.00E-00', 0.00012, '1.20E-04'], ['0.0E+0', 999.99, '1.0E+3'], ['##0.0E+0', 12345, '12.3E+3'], ['##0.0E+0', 0.00012345, '123.5E-6'], ['0.00E+00', 0, '0.00E+00'], ['0.00E+000', 1e-7, '1.00E-007'], ['0.00e+00', 12345, '1.23E+04'],
    // Fractions
    ['# ?/?', 2.75, '2 3/4'], ['# ?/?', 0.5, ' 1/2'], ['# ?/?', 3, '3    '], ['# ??/??', 3.14159265, '3  1/7 '], ['# ???/???', 3.14159265, '3  16/113'], ['?/?', 2.5, '5/2'], ['# ?/4', 2.7, '2 3/4'], ['# ??/16', 0.5, '  8/16'], ['# ??/100', 1.25, '1 25/100'], ['# ?/?', 0.99, '1    '], ['# ?/?', -1.5, '-1 1/2'], ['# ?/?', 1e22, '1' + '0'.repeat(22) + '    '], ['?/?', 1e22, '1' + '0'.repeat(22) + '/1'],
    // Literal text
    ['"a"0"b"', 5, 'a5b'], ['\\a0\\b', 5, 'a5b'], ['0_)', 5, '5 '], ['$0', 5, '$5'], ['[$€-407]0', 5, '€5'], ['[$USD] 0', 5, 'USD 5'], ['[$-407]0', 5, '5'], ['[$kr-x-y]0', 5, 'kr-x5'], ['0"."00', 512, '5.12'], ['0 "x', 5, '5 x'], ['[Red]0', 5, '5'], ['0/0', 0.5, '1/2'],
    // Sections and conditions
    ['0;(0);"zero"', 5, '5'], ['0;(0);"zero"', -5, '(5)'], ['0;(0);"zero"', 0, 'zero'], ['0;(0)', -0.4, '(0)'], ['0;(0)', 0, '0'], ['0;', -5, ''], [';;;', 5, ''], ['0;@', -5, '-5'], ['0;-0;@', 0, '0'], ['0;"a;b"', -1, 'a;b'],
    ['[<5]"low";"high"', 4, 'low'], ['[<5]"low";"high"', 5, 'high'], ['[>=100]0;[<-100]0;0.0', -250, '250'],
    // A second section for negative numbers alone writes their sign itself;
    // any other shows it, so none reads as another number
    ['[>0]"▲"0;[<0]"▼"0;0', -5, '▼5'], ['[>=0]0;[<0]-0', -5, '-5'], ['[>=0]0.0;0.00', -5, '5.00'], ['[>-5]0;0.0', -7, '7.0'], ['[>-5]0;0.0', -3, '-3'],
    ['[>=100]0.00;0.000', -10, '-10.000'], ['[<5]"<"0;0', -5, '-<5'], ['[>5]0;[<5]0.0;0.00', -3, '-3.0'], ['[=0]"none";0.0', -3, '-3.0'],
    // A fraction's % and commas scale it, as a number's do
    ['# ?/?%', 0.125, '12 1/2%'], ['# ?/?%', -0.125, '-12 1/2%'], ['?/?%', 1.5, '150/1%'], ['# ?/8%', 0.125, '12 4/8%'], ['# ?/?,', 1250, '1 1/4'], ['# ?/?%', 0, '0    %'], ['# ?/?%', 0.07, '7    %'],
    // A given denominator's half is rounded on the number's decimal digits
    ['# ?/10', 1.15, '1 2/10'], ['# ?/10', -1.15, '-1 2/10'], ['# ?/10', 1.95, '2     '], ['?/10', 1.15, '12/10'], ['# ?/3', 4000000000000.83, '4000000000000 2/3'], ['# ??/16', 999999999999.96875, '1000000000000      '],
    // General beside a date
    ['yyyy" ("General")"', 45000, '2023 (45000)'], ['h General', 0.5, '12 0.5'],
    // A format for text alone
    ['"n="@', 5, '5'], ['@" kg"', -5, '-5'], ['@', 1234.5, '1234.5'],
    ['00.0E+0', 1, '01.0E+0'], ['00.0E+0', 99.96, '01.0E+2'], ['000.0E+0', 1234, '001.2E+3'], ['0000E+0', 0.00123, '0012E-4'],
    ['[>=100]0;[<-100]0;0.0', 2.5, '2.5'], ['[<0](0);0', -5, '(5)'], ['[<=-1e3]-0,"K";0', -5000, '-5K'], ['[=1]"one";[=2]"two";0', 2, 'two'], ['[<>1]0;"one"', 1, 'one'], ['[>.5]0.0;0%', 0.25, '25%'],
  ])('in %p, %p is %p', (format, value, want) => {
    expect(shown(format, value)).toBe(want);
  });

  test('is what SheetJS shows, of 150,000 random ones in formats real files have', () => {
    const next = random(20261222);
    for (let i = 0; i < 150_000; i++) {
      const [format, right] = NUMBER_FORMATS[i % NUMBER_FORMATS.length];
      const value = randomNumber(next);
      if (right && !right(value)) continue;
      const theirs = sheetJs(format, value)!;
      // A zero has no minus (see DIFFERENCES)
      const want = value < 0 && !/[1-9]/.test(theirs) && formatSections(format).length === 1 ? theirs.replace('-', '') : theirs;
      const own = shown(format, value);
      if (own !== want) expect({ format, value, own }).toEqual({ format, value, own: want });
    }
  });

  test('is what SheetJS shows, of 150,000 in random formats of its places, text and sections', () => {
    const next = random(20261223);
    const from = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
    const seen = new Set<string>();
    let compared = 0;
    for (let i = 0; i < 150_000; i++) {
      const section = () => {
        const number = from([from(['00', '000']), from(['0', '#,##0', '#,###']) + from(['', '', '.0', '.00', '.0000', '.0#'])]) + from(['', '', '', ',', ',,', '%']);
        return from(['', '', '', '[Red]', '[Color3]']) + from(['', '', '', '$', '"x "', '\\~', '[$€-2] ', '(', '_(', '_-* ']) + from([number, number, '0.00E+00', '# ?/?', 'General']) + from(['', '', '', ' ', '_)', '" kg"', '\\!', ')']);
      };
      const format = [section(), ...(next() < 0.5 ? ['-' + section()] : []), ...(next() < 0.2 ? [from(['"-"', '0', '""', 'General'])] : [])].join(';');
      const value = randomNumber(next);
      const sections = format.split(';').length;
      // It drops the text beside a General, puts one section's minus in
      // places Excel doesn't, and writes one more in E+ (see DIFFERENCES)
      if (/General/.test(format) || value < 0 && (sections === 1 || /E/.test(format))) continue;
      const theirs = sheetJs(format, value);
      if (theirs === undefined) continue;
      const own = shown(format, value);
      if (own !== theirs) expect({ format, value, own }).toEqual({ format, value, own: theirs });
      compared++;
      seen.add(format);
    }
    expect([compared > 70_000, seen.size > 40_000]).toEqual([true, true]);
  });

  test('is a date SheetJS shows too, of 100,000 random days and times, from 1900 and 1904', () => {
    const next = random(20261224);
    for (let i = 0; i < 100_000; i++) {
      const format = DATE_FORMATS[i % DATE_FORMATS.length];
      const date1904 = next() < 0.3;
      // Far from 1900, a number doesn't hold a time to a thousandth
      const day = Math.floor(next() * (next() < 0.3 ? 70 : /0/.test(format) || next() < 0.5 ? 60000 : 2700000));
      // Not within a second of midnight (see DIFFERENCES), nor at a half
      let tenths = next() < 0.2 ? 0 : Math.floor(next() * 863980);
      if (tenths % 10 === 5) tenths++;
      const value = day + tenths / 864000;
      const own = shown(format, value, date1904), theirs = sheetJs(format, value, date1904);
      if (own !== theirs) expect({ format, value, date1904, own }).toEqual({ format, value, date1904, own: theirs });
    }
  });

  for (const [why, cases] of DIFFERENCES) {
    test('isn\'t what SheetJS shows: ' + why, () => {
      expect(cases.map(([format, value]) => [format, value, shown(format, value), sheetJs(format, value)])).toEqual(cases);
    });
  }

  test('takes a value\'s own digits, decimal mark and groups', () => {
    const as = (format: string, value: number, options: Parameters<typeof formatNumber>[3]) => formatNumber(formatSections(format), value, false, options);
    expect(as('0.0%', 0.12345, { digits: 2 })).toBe('12.35%');
    expect(as('#,##0', 1234.5, { digits: 1, decimalMark: ',' })).toBe('1.234,5');
    expect(as('#,##0', 1234.5, { digits: 1, decimalMark: ',', grouping: '' })).toBe('1234,5');
    expect(as('0.00', 1234567.891, { grouping: '\u202f' })).toBe('1\u202f234\u202f567.89');
    for (const blank of [' ', '\\ ', '" "']) {
      expect(as('#' + blank + '##0', 1234567, { grouping: ',' })).toBe('1,234,567');
      expect(as('#' + blank + '##0.0', 1234.5, { digits: 1, decimalMark: ',', grouping: '.' })).toBe('1.234,5');
      expect(as('#' + blank + '##0', 1234.5, { grouping: ' ' })).toBe('1 235');
    }
    expect(as('#,##0.00', 1.5, { decimalMark: ',', grouping: ',' })).toBeUndefined();
    expect(as('# ?/?', 1.5, { digits: 2 })).toBeUndefined();
    expect(as('General" x"', 1234.5, { digits: 2, grouping: ',' })).toBe('1,234.50 x');
    expect(as('0.0E+0', 12345, { digits: 0 })).toBe('1E+4');
    expect(as(';;"-"??', 0, { digits: 2 })).toBe('-  ');
  });
});

describe('text', () => {
  test('shows in the section for it, and as it is where there\'s none', () => {
    expect([text('0.00', 'a'), text('@', 'a'), text('"n="@', 'a'), text('0;0;0;"t"', 'a'), text(';;;', 'a'), text('0;@" x"', 'a'), text('@@', 'a'), text('_(@_)', 'a'), text('"n="@', '')]).toEqual(['a', 'a', 'n=a', 't', '', 'a x', 'aa', ' a ', '']);
    // Of more than a cell of Excel's holds, once
    expect(text('@@', 'x'.repeat(40_000)).length).toBe(40_000);
    expect(text('0;0;0;' + '@'.repeat(240), 'x'.repeat(32_767)).length).toBe(32_767);
    expect(text('@@', 'ab')).toBe('abab');
  });

  test('is what SheetJS shows', () => {
    for (const format of ['0', '#,##0.00;(#,##0.00);"-"', ';;;', ';;;@', '"n="@', 'yyyy-mm-dd;@', '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)', 'General', '@', '@" "@', '0;0;0;"t"', '[Red]@', '0;"x"@']) {
      for (const value of ['abc', '12.50', ' x', '', 'TRUE', 'é']) expect([format, value, text(format, value)]).toEqual([format, value, sheetJs(format, value)!]);
    }
  });
});

test('the largest and smallest numbers show in any format', () => {
  const fractions = ['# ?/?', '?/?', '# ?/8', '?/8', '?/100', '# ???/???', '0 0/0', '#/#'].flatMap(format => [format, format + '%', format + '%%', format + ',', format + ',,']);
  for (const format of [...fractions, '?/' + '9'.repeat(309), '# ?/' + '9'.repeat(309), ...NUMBER_FORMATS.map(([format]) => format), ...DATE_FORMATS]) {
    for (const size of [Number.MAX_VALUE, 1e308, 9.99999999999999e307, 1e307, 1e21, 2.2250738585072014e-308, Number.MIN_VALUE, 0]) {
      for (const value of [size, -size]) {
        const start = performance.now();
        const text = shown(format, value);
        expect([format, value, typeof text, /NaN|Infinity/.test(text ?? ''), performance.now() - start < 2000]).toEqual([format, value, 'string', false, true]);
      }
    }
  }
});

test('a format of a million characters takes time as its size', () => {
  const n = 1_000_000;
  for (const piece of ['0', '#,', '?', '.', '%', 'y', 'm;', 'h m ', '"', '"a"', '\\', '[', '[h]', '[<5', '_', '*', 'E+', '/', '?/', '@', 'General', 'a', ' ', ';', 'AM/PM', 's.0']) {
    const format = piece.repeat(n / piece.length);
    const start = performance.now();
    const sections = formatSections(format);
    for (const value of [1234.5, -0.5, 0]) {
      formatNumber(sections, value);
      formatNumber(sections, value, false, { digits: 2, grouping: ',' });
    }
    formatText(sections, 'a');
    // On a laptop, up to half a second
    expect([piece, performance.now() - start < 6000]).toEqual([piece, true]);
  }
});
