// How a note number format shows a note's number, which Word export writes
// in cross-references (md-to-docx.ts) and PDF export draws (src/pdf/layout.ts)

/** A note's number, `n`, as a note number format shows it: in decimal,
 *  roman numerals, letters, which Word repeats past z, as aa, or the
 *  symbols of the Chicago Manual of Style, *, †, ‡ and §, which Word
 *  repeats past them, as **. Others, which notes seldom have, in decimal,
 *  as are numbers below 1 or above 32767 */
export function noteNumberText(n: number, format: string): string {
  // Past 32767, far beyond any document's notes, in decimal: numerals and
  // letters would spell a larger number out at a length that never finishes
  if (n < 1 || n > 32767) return String(n);
  if (format === 'lowerRoman' || format === 'upperRoman') {
    let roman = '', rest = n;
    for (const [value, numeral] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']] as const) {
      for (; rest >= value; rest -= value) roman += numeral;
    }
    return format === 'lowerRoman' ? roman.toLowerCase() : roman;
  }
  if (format === 'lowerLetter' || format === 'upperLetter') {
    const letter = String.fromCharCode((format === 'lowerLetter' ? 97 : 65) + (n - 1) % 26);
    return letter.repeat(Math.floor((n - 1) / 26) + 1);
  }
  if (format === 'chicago') return '*\u2020\u2021\u00A7'[(n - 1) % 4].repeat(Math.floor((n - 1) / 4) + 1);
  if (format === 'decimalZero') return n < 10 ? '0' + n : String(n);
  return String(n);
}
