// Number formats real workbooks have, and where SheetJS's formatter shows a
// number other than Excel does, for src/excel-number-format.test.ts, and for
// scripts/excel-format-parity.ts, which asks LibreOffice

const ACCOUNTING = '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)';

/** Formats of numbers, each with the numbers SheetJS shows as Excel does,
 *  where it doesn't all of them (see DIFFERENCES) */
export const NUMBER_FORMATS: [format: string, right?: (value: number) => boolean][] = [
  ...['General', '@', '0', '0.0', '0.00', '0.000', '0.0000', '0.000000', '#', '#,###', '#,##0', '#,##0.0', '#,##0.00', '#,##0.000', '00000', '0.0#', '0.00###',
    '0%', '0.0%', '0.00%', '0.0E+00', '0.00E+00', '0.000E+00', '0.0,', '0.0,,', '#,##0,', '0.0,,"M"', '#,##0,,"M"',
    '$#,##0', '$#,##0.00', '"$"#,##0', '[$€-407] #,##0.00', '#,##0.00 [$€-1]', '[$£-809]#,##0.00', '#,##0.00\\ "€"', '0.00 "kg"', '0.00"%"', '0.00\\*',
    '#,##0_);(#,##0)', '#,##0_);[Red](#,##0)', '#,##0.00_);(#,##0.00)', '#,##0.00;[Red]-#,##0.00', '"$"#,##0.00_);\\("$"#,##0.00\\)', '#,##0 ;(#,##0)', '#,##0.00;[Red](#,##0.00)',
    ACCOUNTING, '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)', '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-', '_-"£"* #,##0.00_-;-"£"* #,##0.00_-;_-"£"* "-"??_-;_-@_-',
    '0.00;-0.00;"-"', '0;-0;;@', '0.0;(0.0)', '0.0%;(0.0%);"-"', '0.00;0.00', '+0.00;-0.00;0.00', '+0;-0', '\\+0.0;\\-0.0;0.0', '[Blue]0.00;[Red]-0.00', '[Color10]0.0', '[<5]"<5";0', '[<0.001]"<0.001";0.000',
  ].map((format): [string] => [format]),
  ...['#.#', '#.##', '# ?/?', '# ??/??', '# ???/???', '?/?', '# ?/2', '# ?/4', '# ?/8', '# ??/16', '# ?/10', '# ??/100', '"("0.00")"'].map((format): [string, (value: number) => boolean] => [format, value => Math.abs(value) >= 1]),
  ...['000-00-0000', '(000) 000-0000', '# ##0', '# ##0.00', '[>=1000]#,##0;0.0', '[>=1000000]0.0,,"M";[>=1000]0.0,"K";0'].map((format): [string, (value: number) => boolean] => [format, value => value > 0 && value < 1e9]),
  ['##0.0E+0', value => !/^9\.9/.test(Math.abs(value).toExponential())],
];

export const DATE_FORMATS = [
  'm/d/yy', 'm/d/yyyy', 'mm/dd/yyyy', 'd-mmm-yy', 'd-mmm', 'mmm-yy', 'mmm d, yyyy', '[$-409]mmmm d, yyyy;@', '[$-F800]dddd, mmmm dd, yyyy', 'ddd', 'dddd', 'mmmmm', 'yyyy', 'yy', 'yyyy-mm-dd', 'yyyy-mm-dd;@', 'yyyymmdd', 'e/m/d', 'bbbb', 'B1yyyy',
  'h:mm', 'hh:mm', 'h:mm:ss', 'h:mm AM/PM', 'h:mm:ss AM/PM', 'h:mm a/p', '[$-F400]h:mm:ss\\ AM/PM', 'mm:ss', 'mmss.0', 'mm:ss.0;@', 'hh:mm:ss.000', 'ss.00', 's', 'm/d/yy h:mm', 'yyyy-mm-dd hh:mm:ss', 'yyyy\\-mm\\-dd\\Thh:mm:ss', 'd/m h', 'h d m', 's m',
  '[h]:mm', '[h]:mm:ss', '[hh]:mm', '[mm]:ss', '[m]', '[s]', '[ss].00', 'hh"h"mm',
];

/** What Excel shows, and SheetJS doesn't, and why; undefined where SheetJS
 *  throws an error */
export const DIFFERENCES: [why: string, cases: [format: string, value: number, ours: string, theirs: string | undefined][]][] = [
  ['A half is rounded away from zero on the number\'s decimal digits, where SheetJS rounds the binary number, a little less than 1.005, or up, as -1.5 to -1', [
    ['0.00', 1.005, '1.01', '1.00'], ['0.00', 0.145, '0.15', '0.14'], ['0', -0.5, '-1', '0'], ['0', -1234.5, '-1235', '-1234'], ['0.0,', -1150, '-1.2', '-1.1'], ['0.00E+00', 9.895e-8, '9.90E-08', '9.89E-08'], ['# ??/100', 1.005, '1  1/100', '1       '],
  ]],
  ['A number has 15 significant digits', [
    ['0', 12345678901234567890, '12345678901234600000', '12345678901234567000'], ['0.000000', 9468307102.564722, '9468307102.564720', '9468307102.564722'],
  ]],
  ['A number that rounds to zero has no minus, which SheetJS leaves out of some formats and not others', [
    ['#,##0', -0.004, '0', '-0'], ['#,##0.00', -0.004, '0.00', '-0.00'], ['$#,##0.00', -0.004, '$0.00', '-$0.00'], ['00000', -0.4, '00000', '-00000'], ['# ?/?', -0.004, '0    ', '-0    '],
  ]],
  ['General shows 11 digits before the point rounded, not cut, and an exponent of three digits after four decimals, as Excel\'s limits page has 2.2251E-308', [
    ['General', 97489219973.79512, '97489219974', '97489219973'], ['General', 1.7976931348623157e308, '1.7977E+308', '1.79769E+308'], ['General', 2.2250738585072014e-308, '2.2251E-308', '2.22507E-308'],
  ]],
  ['General keeps the text beside it', [
    ['General" x"', 5, '5 x', '5'],
  ]],
  ['An exponent is a multiple of how many places are before the point, and the mantissa has the digits its places give it', [
    ['0E+00', 12345, '1E+04', '1.2E+04'], ['00.0E+0', 12345, '01.2E+4', '1.2E+4'], ['00.0E+0', 1234, '12.3E+2', '1.2E+3'], ['000.0E+0', 0.05, '050.0E-3', '5.0E-2'], ['0E-0', 12345, '1E4', '1.2E4'], ['#.#E+0', 100, '1.E+2', '1.0E+2'], ['##0.0E+0', 9993502, '10.0E+6', '1.0E+7'],
  ]],
  ['Literal text between places takes none of the number\'s digits, or its minus', [
    ['000-00-0000', -5, '-000-00-0005', '000-00-0005'], ['000-00-0000', 123456789012, '123456-78-9012', '456-78-9012'], ['(000) 000-0000', -5, '-(000) 000-0005', '-(00) 000-0005'],
  ]],
  ['A number\'s minus isn\'t one of its digits, whose zeros it would take the place of', [
    ['00.0', -5, '-05.0', '-5.0'], ['0;-00.0', -5, '-05.0', '-5.0'],
  ]],
  ['The minus is before the whole of what\'s shown', [
    ['# ##0.00', -5, '- 5.00', ' -5.00'], ['??', -5, '- 5', '-5'],
  ]],
  ['A second section with an exponent shows only the minus it writes', [
    ['0;-$0.00E+00', -5, '-$5.00E+00', '-$-5.00E+00'],
  ]],
  // LibreOffice too leaves out the minus of these. Apache POI's tests of how
  // Excel shows a number (TestCellFormat.java, [>=100]0.00;0.000 of -10) and
  // numfmt have it, and without it they show another number
  ['A condition\'s section shows a negative number\'s minus, but a second for negative ones alone', [
    ['[>=1000]#,##0;0.0', -5, '-5.0', '5.0'], ['[>=1000000]0.0,,"M";[>=1000]0.0,"K";0', -5, '-5', '5'],
  ]],
  ['A # shows no 0 before the point of a negative number either', [
    ['#.##', -0.5, '-.5', '-0.5'], ['#.00', -0.5, '-.50', '-0.50'],
  ]],
  ['A fraction of a given denominator shows a whole number\'s 0, and one in 0s its own whole number', [
    ['# ?/8', 0, '0    ', '    '], ['# ?/8', 0.01, '0    ', '    '], ['0 0/0', 2.75, '2 3/4', '1 1/4'], ['#/#', 0, '0/1', '/1'],
  ]],
  ['A ? after a 0 is a digit\'s place too', [
    ['0.0?', 2.75, '2.75', '2.8'], ['0.0?', 2.7, '2.7 ', '2.7'],
  ]],
  ['Groups, commas and a % are read in any place', [
    ['0,000', 5, '0,005', undefined], ['#,#', 1234.5, '1,235', undefined], ['0,0.0', 1234.5, '1,234.5', undefined], ['?,???', 5, '    5', undefined], ['#,###.0#', 1234.5, '1,234.5', undefined], ['0,.0', 1234.5, '1.2', undefined], ['%0', 0.5, '%50', undefined], ['?.??', 0.5, ' .5 ', undefined],
  ]],
  ['What fills a cell\'s width (*x) isn\'t in one as wide as its text, so *-0 doesn\'t show 5 as -5', [
    ['*x0', 5, '5', 'x5'], ['*-0', 5, '5', '-5'],
  ]],
  ['A time that rounds up to midnight is the next day\'s first, in the morning', [
    ['h:mm:ss AM/PM', 45000.999999, '12:00:00 AM', '12:00:00 PM'], ['h:mm a/p', 0.999999, '12:00 a', '12:00 p'],
  ]],
  ['The last day Excel shows is a whole one', [
    ['yyyy-mm-dd hh:mm', 2958465.5, '9999-12-31 12:00', ''],
  ]],
  ['A second\'s decimals are shown once, up to thousandths, and zeros past them', [
    ['s.00', 0.12345678, '46.67', '46.67.67'], ['hh:mm:ss.0000', 0.12345678, '02:57:46.6660', undefined],
  ]],
  ['A date\'s parts can have points between them', [
    ['dd.mm.yyyy', 45000, '15.03.2023', undefined], ['d.m.yy h:mm', 45000.5, '15.3.23 12:00', undefined],
  ]],
  ['Letters that aren\'t a date\'s are text', [
    ['yyyy年m月d日', 45000, '2023年3月15日', undefined], ['yyyy-mm-ddThh:mm', 45000.5, '2023-03-15T12:00', undefined], ['ggge', 45000, '2023', 'ggg2023'],
  ]],
];
