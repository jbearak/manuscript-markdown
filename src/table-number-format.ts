import { GRID_TABLE_PLACEHOLDER_PREFIX, decodeGridPlaceholder } from './grid-table-preprocess';
import { extractAttr, type HtmlTableCellSource } from './html-table-parser';
import { computeMarkdownRegions, isInsideCodeRegion, lineInRegions, regionAt } from './code-regions';
import { exportsLiterally } from './html-blocks';
import { maxOf, pushAll } from './arrays';
import type { LineEdit } from './line-map';
import { decodeHtmlCharacterReferences, HTML_CHARACTER_REFERENCE } from './html-entities';
import { isGfmDisallowedRawHtml } from './gfm';
import { computeDollarMathRegions, DOCX_DOLLAR_MATH_OPTIONS } from './math-delimiters';
import { normalizeReference } from 'markdown-it/lib/common/utils.mjs';
import {
  MAX_TABLE_DIGITS,
  parseHtmlTableCellSourceKind,
  parseTableDigits,
  parseTableDecimalMark,
  parseTableDigitGrouping,
  type TableDigits,
  type TableDecimalMark,
  type TableDigitGrouping,
  type TableNumberFormat,
} from './table-metadata';

export {
  MAX_TABLE_DIGITS,
  parseTableDigits,
  parseTableDecimalMark,
  parseTableDigitGrouping,
  type TableDigits,
  type TableDecimalMark,
  type TableDigitGrouping,
  type TableNumberFormat,
} from './table-metadata';

export interface TableNumberFormatResult {
  output: string;
  /** A note parsed separately can still use the document's link definitions. */
  linkDefinitions?: Record<string, unknown>;
  warnings: string[];
  warningDetails: TableNumberFormatWarning[];
  /** Where it wrote a table's cells, in order, which can take its lines
   *  out or put them in, as for a cell of lines of a dash a number takes
   *  the place of, so the lines after it are known (see line-map.ts) */
  edits: LineEdit[];
}

export interface TableNumberFormatWarning {
  message: string;
  start: number;
  end: number;
}

// The directive's name and its value, to the --> that ends its line, with
// the whitespace around it, which its parser trims (see directiveValue). A
// lazy value between runs of whitespace backtracked cubically on a run with
// no --> after it.
const DIRECTIVE_RE = /^\s*<!--\s*table-(digits|decimal-mark|digit-grouping):([\s\S]*)-->\s*$/i;
const NUMERIC_TOKEN_RE = /[+-]?(?:\d{1,3}(?:[ ,.\u00a0\u202f]\d{3})+(?!\d)|\d+)(?:[.,\u00b7]\d+)?(?:[eE][+-]?\d+)?(?:[ \u00a0\u202f]?%)?/g;
// A numeric cell's display can omit the zero before the decimal mark.
// In untyped text a comma can instead separate two numbers.
const TYPED_TOKEN_RE = new RegExp(NUMERIC_TOKEN_RE.source + '|' + /[+-]?[.,·]\d+(?:[eE][+-]?\d+)?(?:[ \u00a0\u202f]?%)?/.source, 'g');
const ALLOWED_REMAINDER_RE = /^[\s()[\]{}$\u00a3\u20ac\u00a5+\-\u2013\u2014\u00b1,;:/]*$/;
const CURRENCY_CODE_RE = /\b(?:USD|EUR|GBP|JPY|CHF|CAD|AUD|NZD|CNY|RMB|INR|KRW|RUB|BRL|MXN|ZAR|SEK|NOK|DKK|PLN|CZK|HUF|TRY|ILS|AED|SAR|SGD|HKD|TWD|THB)\b/;

export function validateTableNumberFormat(format: TableNumberFormat): string | undefined {
  if (typeof format.digits === 'number' && (!Number.isInteger(format.digits) || format.digits < 0 || format.digits > MAX_TABLE_DIGITS)) {
    return 'table-digits must be an integer from 0 to ' + MAX_TABLE_DIGITS;
  }
  if (format.decimalMark === 'point' && format.digitGrouping === 'period') {
    return 'table-decimal-mark point cannot be combined with table-digit-grouping period';
  }
  if (format.decimalMark === 'comma' && format.digitGrouping === 'comma') {
    return 'table-decimal-mark comma cannot be combined with table-digit-grouping comma';
  }
  return undefined;
}

interface ParsedTableNumberDirective {
  format?: Partial<TableNumberFormat>;
  error?: string;
}

/** Whether DIRECTIVE_RE's value, with its whitespace, is one: what's in
 *  it past its whitespace on one line, or, where that's nothing, a space
 *  or a tab, as the directive's lazy value, (.+?), read it */
function directiveValue(value: string): boolean {
  const text = value.trim();
  return text ? !/[\n\r\u2028\u2029]/.test(text) : /[^\S\n\r\u2028\u2029]/.test(value);
}

function parseDirective(line: string): ParsedTableNumberDirective | undefined {
  const match = line.match(DIRECTIVE_RE);
  if (!match || !directiveValue(match[2])) return undefined;
  const key = match[1].toLowerCase();
  const raw = match[2];
  const value = key === 'digits' ? parseTableDigits(raw)
    : key === 'decimal-mark' ? parseTableDecimalMark(raw)
    : parseTableDigitGrouping(raw);
  if (value === undefined) return { error: 'Invalid ' + line.trim() + ' directive ignored.' };
  if (key === 'digits') return { format: { digits: value as TableDigits } };
  if (key === 'decimal-mark') return { format: { decimalMark: value as TableDecimalMark } };
  return { format: { digitGrouping: value as TableDigitGrouping } };
}

function mergeFormat(documentFormat: TableNumberFormat, tableFormat: Partial<TableNumberFormat>): TableNumberFormat {
  return {
    digits: tableFormat.digits ?? documentFormat.digits,
    decimalMark: tableFormat.decimalMark ?? documentFormat.decimalMark,
    digitGrouping: tableFormat.digitGrouping ?? documentFormat.digitGrouping,
  };
}

function decimalCharacter(mark: TableDecimalMark | undefined): string | undefined {
  if (mark === 'point') return '.';
  if (mark === 'comma') return ',';
  if (mark === 'midpoint') return '\u00b7';
  return undefined;
}

function groupingCharacter(grouping: TableDigitGrouping | undefined): string | undefined {
  if (grouping === 'comma') return ',';
  if (grouping === 'period') return '.';
  if (grouping === 'space') return '\u00a0';
  if (grouping === 'thin-space') return '\u202f';
  if (grouping === 'none') return '';
  return undefined;
}

interface NumericParts {
  sign: string;
  integer: string;
  fraction: string;
  exponent: string;
  percent: string;
  decimal: string;
  grouping: string;
}

function parseNumericToken(token: string): NumericParts | undefined {
  const match = token.match(/^([+-]?)(.*?)([eE][+-]?\d+)?([ \u00a0\u202f]?%)?$/);
  if (!match) return undefined;
  const sign = match[1];
  const mantissa = match[2];
  const exponent = match[3] ?? '';
  const percent = match[4] ?? '';
  if (/^[.,·]\d+$/.test(mantissa)) {
    return { sign, integer: '', fraction: mantissa.slice(1), exponent, percent, decimal: mantissa[0], grouping: '' };
  }
  const separators = [...mantissa.matchAll(/[.,\u00b7 \u00a0\u202f]/g)];
  let decimal = '';
  let grouping = '';
  if (separators.length > 0) {
    const last = separators[separators.length - 1];
    const after = mantissa.length - (last.index ?? 0) - 1;
    const distinct = new Set(separators.map(s => s[0]));
    if (last[0] === '\u00b7' || after !== 3 || distinct.size > 1) decimal = last[0];
    else if (separators.length > 1) grouping = last[0];
    else return undefined; // A single separator followed by three digits is ambiguous.
    // A space can group digits on either side of the decimal mark,
    // but cannot be the decimal mark itself, as in 3.141 592.
    if (/\s/.test(decimal)) return undefined;
    for (const separator of separators) {
      if (separator[0] !== decimal) grouping = separator[0];
    }
  }
  const decimalIndex = decimal ? mantissa.lastIndexOf(decimal) : -1;
  const integerRaw = decimalIndex >= 0 ? mantissa.slice(0, decimalIndex) : mantissa;
  const fraction = decimalIndex >= 0 ? mantissa.slice(decimalIndex + 1) : '';
  const integer = integerRaw.replace(/[.,\u00b7 \u00a0\u202f]/g, '');
  if (!/^\d+$/.test(integer) || (fraction && !/^\d+$/.test(fraction))) return undefined;
  return { sign, integer, fraction, exponent, percent, decimal, grouping };
}

function roundDecimal(integer: string, fraction: string, digits: number): { integer: string; fraction: string } {
  if (fraction.length <= digits) return { integer, fraction: fraction.padEnd(digits, '0') };
  const kept = fraction.slice(0, digits);
  if (fraction.charCodeAt(digits) < 53) return { integer, fraction: kept };
  const combined = BigInt(integer + kept) + 1n;
  const padded = combined.toString().padStart(integer.length + digits, '0');
  if (digits === 0) return { integer: padded, fraction: '' };
  return { integer: padded.slice(0, -digits), fraction: padded.slice(-digits) };
}

// Shift the decimal point in the digits themselves: 0.145 * 100 in
// floating point is just below 14.5, so rounding it gives 14% instead of 15%.
function numberToDecimalParts(value: number, shift: number): { integer: string; fraction: string } {
  const [mantissa, exponentRaw] = Math.abs(value).toExponential().split('e');
  const digits = mantissa.replace('.', '');
  const target = 1 + Number(exponentRaw) + shift;
  if (!value || target <= -MAX_TABLE_DIGITS) return { integer: '0', fraction: '' };
  if (target <= 0) return { integer: '0', fraction: '0'.repeat(-target) + digits };
  if (target >= digits.length) return { integer: digits + '0'.repeat(target - digits.length), fraction: '' };
  return { integer: digits.slice(0, target), fraction: digits.slice(target) };
}

export function stripExcelFormatLiterals(sourceFormat: string): string {
	return sourceFormat.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/[_*]./g, '').replace(/\[(?!\$)[^\]]+\]/gi, '');
}

function splitExcelFormatSections(sourceFormat: string): string[] {
	const sections: string[] = [];
	let current = '';
	let quote = false;
	let bracket = false;
	let escaped = false;
	for (const char of sourceFormat) {
		if (escaped) { current += char; escaped = false; continue; }
		if (char === '\\') { current += char; escaped = true; continue; }
		if (char === '"' && !bracket) { quote = !quote; current += char; continue; }
		if (char === '[' && !quote) bracket = true;
		if (char === ']' && !quote) bracket = false;
		if (char === ';' && !quote && !bracket) { sections.push(current); current = ''; continue; }
		current += char;
	}
	sections.push(current);
	return sections;
}

export function selectExcelFormatSection(sourceFormat: string, value: number): string {
	const sections = splitExcelFormatSections(sourceFormat);
	const conditional = sections.map(section => ({
		section,
		match: section.match(/\[(<=|>=|<>|=|<|>)(-?(?:\d+(?:\.\d*)?|\.\d+))\]/),
	}));
	if (conditional.some(item => item.match)) {
		for (const item of conditional) {
			if (!item.match) continue;
			const threshold = Number(item.match[2]);
			const matches = item.match[1] === '<' ? value < threshold
				: item.match[1] === '<=' ? value <= threshold
					: item.match[1] === '>' ? value > threshold
						: item.match[1] === '>=' ? value >= threshold
							: item.match[1] === '<>' ? value !== threshold : value === threshold;
			if (matches) return item.section;
		}
		return conditional.find(item => !item.match)?.section ?? sections[0] ?? '';
	}
	if (value < 0 && sections.length >= 2) return sections[1];
	if (value === 0 && sections.length >= 3) return sections[2];
	return sections[0] ?? '';
}

function hasExcelNegativeSection(sourceFormat: string): boolean {
	return splitExcelFormatSections(sourceFormat).length >= 2;
}

export function isCurrencySourceFormat(sourceFormat: string, value = 1): boolean {
	const active = selectExcelFormatSection(sourceFormat, value);
	const semantic = stripExcelFormatLiterals(active);
	return /\[\$[^\]]+\]/.test(active) || /\p{Sc}/u.test(semantic) || CURRENCY_CODE_RE.test(active);
}

function currencyAffixFromFormat(sourceFormat: string, value = 1): string {
	const primary = selectExcelFormatSection(sourceFormat, value);
	const locale = primary.match(/\[\$([^-\]]+)(?:-[^\]]+)?\]/)?.[1];
	if (locale) return locale;
	const withoutControls = primary.replace(/\[(?!\$)[^\]]+\]/gi, '');
	const quoted = withoutControls.match(/"([A-Z]{3})"/)?.[1];
	if (quoted && CURRENCY_CODE_RE.test(quoted)) return quoted;
	const code = withoutControls.match(CURRENCY_CODE_RE)?.[0];
	if (code) return code;
	return withoutControls.match(/\p{Sc}/u)?.[0] ?? '';
}

function excelScaleExponent(sourceFormat: string, value: number): number {
	if (!sourceFormat.includes(',')) return 0;
	const primary = stripExcelFormatLiterals(selectExcelFormatSection(sourceFormat, value));
	const commas = primary.match(/,+(?=[^0#?]*$)/)?.[0].length ?? 0;
	return -3 * commas;
}

function groupInteger(integer: string, separator: string): string {
  if (!separator) return integer;
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

function hasSeparatorCollision(parts: NumericParts, format: TableNumberFormat): boolean {
  let integer = parts.integer;
  let fraction = parts.fraction;
  if (typeof format.digits === 'number') {
    const rounded = roundDecimal(integer, fraction, format.digits);
    integer = rounded.integer;
    fraction = rounded.fraction;
  }
  const resolvedGrouping = groupingCharacter(format.digitGrouping) ?? parts.grouping;
  const resolvedDecimal = (decimalCharacter(format.decimalMark) ?? parts.decimal)
    || (fraction && typeof format.digits === 'number' ? '.' : '');
  return integer.length > 3 && fraction.length > 0
    && !!resolvedGrouping && !!resolvedDecimal && resolvedGrouping === resolvedDecimal;
}

function formatParsed(parts: NumericParts, format: TableNumberFormat, warnings?: string[], original?: string): string {
  if (original !== undefined && hasSeparatorCollision(parts, format)) {
    warnings?.push('Conflicting decimal and grouping separators left unchanged: ' + original);
    return original;
  }
  let integer = parts.integer;
  let fraction = parts.fraction;
  if (typeof format.digits === 'number') {
    const rounded = roundDecimal(integer, fraction, format.digits);
    integer = rounded.integer;
    fraction = rounded.fraction;
  }
  const group = groupingCharacter(format.digitGrouping);
  if (group !== undefined) integer = groupInteger(integer, group);
  else if (parts.grouping) integer = groupInteger(integer, parts.grouping);
  const decimal = (decimalCharacter(format.decimalMark) ?? parts.decimal)
    || (fraction && typeof format.digits === 'number' ? '.' : '');
  return parts.sign + integer + (fraction ? decimal + fraction : '') + parts.exponent + parts.percent;
}

function formatTextCell(text: string, format: TableNumberFormat, warnings: string[]): string {
  if (format.digits === undefined && format.decimalMark === undefined && format.digitGrouping === undefined) return text;
  const wrapper = text.match(/^(\*\*|__|\*|_|~~)([\s\S]+)\1$/);
  if (wrapper) return wrapper[1] + formatTextCell(wrapper[2], format, warnings) + wrapper[1];
  // A comma without a preceding digit may start a fraction. As with
  // .25, leave it alone instead of formatting just the digits after it.
  if (/(?:^|\D),\d/.test(text)) return text;
  const tokens = [...text.matchAll(NUMERIC_TOKEN_RE)];
  if (tokens.length === 0) return text;
  // Don't round (1,2,3) as 1.2 followed by 3, or 1,23,456.80 as
  // 1.23 followed by 456.80. A decimal point after regular thousands
  // groups disambiguates 1,234,567.89. Start only at a digit run's start.
  for (const run of text.matchAll(/(?<!\d)\d+(?:\s*,\s*[+-]?\d+){2,}/g)) {
    const end = run.index + run[0].length;
    if (/^[.·]\d/.test(text.slice(end, end + 2)) && /^\d{1,3}(?:,\d{3})+$/.test(run[0])) continue;
    warnings.push('Ambiguous numeric table cell left unchanged: ' + text.trim());
    return text;
  }
  // A date can be parenthesized or one end of a range. Don't take
  // part of a decimal range or a pair of fractions (1/2-3/4) for one.
  if (/^\s*\d{1,4}[/-]\d{1,2}[/-]\d{1,4}\s*$/.test(text)
    || /(?<![\d.,·])\d{1,4}([/-])\d{1,2}\1\d{1,4}(?![\d.,·])/.test(text)) return text;
  // A time can be part of a timestamp or an interval, and elapsed hours
  // can exceed 99. Formatting its numbers would also pad the date.
  if (/\b\d+:\d{2}\b/.test(text)) return text;
  const remainder = text.replace(NUMERIC_TOKEN_RE, '');
  if (!ALLOWED_REMAINDER_RE.test(remainder)) return text;
  let output = '';
  let cursor = 0;
  for (const match of tokens) {
    const index = match.index ?? 0;
    output += text.slice(cursor, index);
    const parsed = parseNumericToken(match[0]);
    if (!parsed) {
      warnings.push('Ambiguous numeric table cell left unchanged: ' + text.trim());
      return text;
    }
    if (parsed.integer.length > 1 && parsed.integer.startsWith('0')) return text;
    output += formatParsed(parsed, format, warnings, match[0]);
    cursor = index + match[0].length;
  }
  return output + text.slice(cursor);
}

/**
 * Whether `out`, a typed cell's text after formatting, keeps the text its
 * number format `sourceFormat` writes literally, quoted or escaped, before
 * its first digit's placeholder and after its last, where `display` has
 * it: each at the same place from the start, or from the end, as the
 * number between them changes. So "Fig."0's Fig. and 0.00" kg"'s kg stay,
 * where a point of its own would read as the number's (Fig12.00). Blanks
 * between literals are theirs. A section with no 0 or # placeholder, as
 * an accounting zero's "-" or "-"??, has none.
 * Ends' blanks aren't compared, as a value's text is trimmed.
 */
export function keepsFormatLiterals(display: string, out: string, sourceFormat: string, raw: number): boolean {
  const section = selectExcelFormatSection(sourceFormat, raw);
  let before = '', after = '', seen = false;
  for (let at = 0; at < section.length; at++) {
    const c = section[at];
    let literal: string;
    if (c === '"') {
      const close = section.indexOf('"', at + 1);
      literal = section.slice(at + 1, close < 0 ? section.length : close);
      at = close < 0 ? section.length : close;
    } else if (c === '\\') {
      literal = section[++at] ?? '';
    } else if (c === '[') {
      const close = section.indexOf(']', at);
      at = close < 0 ? section.length : close;
      continue;
    } else if (c === '_' || c === '*') {
      // A width or fill of the next character, which isn't text
      at++;
      continue;
    } else if (c === '0' || c === '#') {
      seen = true;
      after = '';
      continue;
    } else if (c === '?') {
      // A digit's place, or with no 0 or # an accounting zero's blanks,
      // as "-"?? is, which formatting writes as a number
      after = '';
      continue;
    } else if (c === ' ') {
      literal = ' ';
    } else {
      continue;
    }
    if (seen) after += literal;
    else before += literal;
  }
  if (!seen) return true;
  const start = before.trimStart();
  const end = after.trimEnd();
  if (start && out.indexOf(start) !== display.indexOf(start)) return false;
  if (end && out.length - out.lastIndexOf(end) !== display.length - display.lastIndexOf(end)) return false;
  return true;
}

export function formatTypedCell(sourceMeta: HtmlTableCellSource | undefined, display: string, format: TableNumberFormat, warnings: string[]): string {
  const raw = sourceMeta?.rawValue;
  const kind = sourceMeta?.kind;
  if (raw === undefined || !kind) return formatTextCell(display, format, warnings);
  const rawNumber = raw;
  if (!Number.isFinite(rawNumber)) return display;
  const plainDisplay = display;
  const allTokens = plainDisplay.match(TYPED_TOKEN_RE) ?? [];
  const sourceFormat = sourceMeta?.sourceFormat ?? '';
  // A literal can look like part of a number: 0"/100" shows a score,
  // not a fraction. Keep the display when we can't safely separate its
  // digits from the value's (MS-OI29500 §2.1.712, numFmt).
  const sourceLiterals: string[] = [];
  if (/["\\]/.test(sourceFormat)) {
    const active = selectExcelFormatSection(sourceFormat, rawNumber);
    for (const match of active.matchAll(/"([^"]*)"|\\(.)/g)) {
      const literal = match[1] ?? match[2];
      if (/\d/.test(literal)) return display;
      if (literal) sourceLiterals.push(literal);
    }
  }
  const shift = (kind === 'percent' ? 2 : 0) + excelScaleExponent(sourceFormat, rawNumber);
  // A sign before a currency symbol is outside the token we replace.
  const addMinus = rawNumber < 0 && !/^\s*[(−-]/.test(plainDisplay) && !/[-−]\s*$/.test(plainDisplay)
    && !hasExcelNegativeSection(sourceFormat);
	if (allTokens.length === 0 && rawNumber === 0 && typeof format.digits === 'number') {
		const placeholder = plainDisplay.match(/^\s*(?:(?:\p{Sc}|[A-Z]{3})\s*)?[-\u2013\u2014](?:\s*(?:\p{Sc}|[A-Z]{3}))?(?:\s*%)?\s*$/u);
		if (placeholder) {
			const rounded = roundDecimal('0', '', format.digits);
			const zeroParts: NumericParts = { sign: '', integer: rounded.integer, fraction: rounded.fraction,
				exponent: '', percent: '', decimal: '.', grouping: '' };
			if (hasSeparatorCollision(zeroParts, format)) {
				warnings.push('Conflicting decimal and grouping separators left unchanged: ' + plainDisplay);
				return display;
			}
			const displayCurrency = plainDisplay.match(/\p{Sc}|[A-Z]{3}/u)?.[0];
			const formatCurrency = currencyAffixFromFormat(sourceFormat, rawNumber) || currencyAffixFromFormat(sourceFormat, 1);
			const currency = kind === 'currency' ? displayCurrency ?? formatCurrency ?? '' : '';
			const displayCurrencyIndex = displayCurrency ? plainDisplay.indexOf(displayCurrency) : -1;
			const formatCurrencyIndex = formatCurrency ? sourceFormat.indexOf(formatCurrency) : -1;
			const formatNumberIndex = sourceFormat.search(/[0#?]/);
			const currencyIsSuffix = displayCurrencyIndex > plainDisplay.search(/[-\u2013\u2014]/)
				|| (displayCurrencyIndex < 0 && formatCurrencyIndex > formatNumberIndex && formatNumberIndex >= 0);
			const dashIndex = plainDisplay.search(/[-\u2013\u2014]/);
			const displaySpacing = displayCurrency && displayCurrencyIndex >= 0
				? plainDisplay.slice(Math.min(displayCurrencyIndex + displayCurrency.length, dashIndex + 1), Math.max(displayCurrencyIndex, dashIndex)) : undefined;
			const displayPrefixSpacing = displayCurrencyIndex >= 0 && displayCurrencyIndex < dashIndex ? displaySpacing : undefined;
			const displaySuffixSpacing = displayCurrencyIndex > dashIndex ? displaySpacing : undefined;
			const primaryFormat = sourceFormat.split(';')[0] ?? '';
			const formatAffixIndex = formatCurrency ? primaryFormat.indexOf(formatCurrency) : -1;
			const formatPrefixSpacing = formatAffixIndex >= 0 && formatAffixIndex < formatNumberIndex
				? primaryFormat.slice(formatAffixIndex + formatCurrency.length, formatNumberIndex).replace(/[^ \u00a0\u202f]/g, '') : undefined;
			const formatSuffixSpacing = formatAffixIndex > formatNumberIndex
				? primaryFormat.slice(formatNumberIndex + 1, formatAffixIndex).replace(/[^ \u00a0\u202f]/g, '') : undefined;
			const percent = kind === 'percent' ? (plainDisplay.match(/[ \u00a0\u202f]?%/)?.[0] ?? '%') : '';
			const exponent = kind === 'scientific' ? 'E+0' : '';
			const number = formatParsed({ sign: '', integer: rounded.integer, fraction: rounded.fraction,
				exponent, percent, decimal: '.', grouping: '' }, { ...format, digits: 'source' }, warnings);
			const currencySpacing = currencyIsSuffix
				? displaySuffixSpacing ?? formatSuffixSpacing ?? ''
				: displayPrefixSpacing ?? formatPrefixSpacing ?? '';
			return currencyIsSuffix && currency ? number + currencySpacing + currency : currency + currencySpacing + number;
		}
	}
	if (allTokens.length !== 1) {
		const fraction = plainDisplay.match(/[+-]?(?:\d+\s+)?\d+\/\d+/);
		const fractionRemainder = fraction ? plainDisplay.slice(0, fraction.index) + plainDisplay.slice((fraction.index ?? 0) + fraction[0].length) : '';
		const displayedCurrency = kind === 'currency' ? plainDisplay.match(/\p{Sc}/u)?.[0] ?? plainDisplay.match(CURRENCY_CODE_RE)?.[0]
			?? currencyAffixFromFormat(sourceMeta?.sourceFormat ?? '', rawNumber) : undefined;
		let normalizedFractionRemainder = displayedCurrency ? fractionRemainder.replace(displayedCurrency, '') : fractionRemainder;
		for (const literal of sourceLiterals) normalizedFractionRemainder = normalizedFractionRemainder.replace(literal, '');
		const allowedFractionRemainder = ALLOWED_REMAINDER_RE.test(normalizedFractionRemainder.replace(/[ \u00a0\u202f]?%/, ''));
		if (typeof format.digits === 'number' && fraction && allowedFractionRemainder) {
			const parts = numberToDecimalParts(rawNumber, shift);
			const rounded = roundDecimal(parts.integer, parts.fraction, format.digits);
			const displayedSign = fraction[0].startsWith('-') ? '-' : fraction[0].startsWith('+') ? '+' : '';
			const replacement = formatParsed({ sign: displayedSign || (addMinus ? '-' : ''), integer: rounded.integer,
				fraction: rounded.fraction, exponent: '', percent: '', decimal: '.', grouping: '' }, { ...format, digits: 'source' }, warnings, fraction[0]);
			const start = fraction.index ?? 0;
			return plainDisplay.slice(0, start) + replacement + plainDisplay.slice(start + fraction[0].length);
		}
		return display;
	}
  const token = allTokens[0];
  let source = parseNumericToken(token);
  if (!source) {
    const ambiguous = token.match(/^([+-]?)(\d+)([., \u00a0\u202f])(\d{3})([eE][+-]?\d+)?([ \u00a0\u202f]?%)?$/);
    if (ambiguous) {
      const [, sign, integer, separator, fraction, exponent = '', percent = ''] = ambiguous;
      const decimalCandidate = Number(integer + '.' + fraction);
      const groupingCandidate = Number(integer + fraction);
      // Compare at the scale of the displayed mantissa, including a
      // format that shows thousands or millions (1.235M).
      const scaledRaw = Math.abs(rawNumber) * 10 ** (shift - Number(exponent.slice(1)));
      const groupingDistance = Math.abs(groupingCandidate - scaledRaw);
      const decimalDistance = Math.abs(decimalCandidate - scaledRaw);
      const separatorIsGrouping = /\s/.test(separator) || groupingDistance < decimalDistance
        || (groupingDistance === decimalDistance && separator === ',' && (sourceFormat.includes(',') || /fc/i.test(sourceFormat)));
      source = separatorIsGrouping
        ? { sign, integer: integer + fraction, fraction: '', exponent, percent, decimal: '', grouping: separator }
        : { sign, integer, fraction, exponent, percent, decimal: separator, grouping: '' };
    }
  }
  if (!source) return display;
  if (typeof format.digits !== 'number') return plainDisplay.replace(token, formatParsed(source, format, warnings, token));
  const replacementSign = source.sign || (addMinus ? '-' : '');
  let replacement: string;
	if (kind === 'scientific' || source.exponent) {
    const exp = Math.abs(rawNumber).toExponential();
    const expMatch = exp.match(/^(\d+)(?:\.(\d+))?e([+-]?\d+)$/);
    if (!expMatch) return display;
    let rounded = roundDecimal(expMatch[1], expMatch[2] ?? '', format.digits);
    let exponent = rawNumber === 0 ? 0 : Number(expMatch[3]) + shift;
    if (rounded.integer.length > 1) {
      const normalized = rounded.integer + rounded.fraction;
      exponent += rounded.integer.length - 1;
      rounded = { integer: normalized[0], fraction: normalized.slice(1).padEnd(format.digits, '0').slice(0, format.digits) };
    }
		replacement = formatParsed({ sign: replacementSign, integer: rounded.integer, fraction: rounded.fraction,
			exponent: 'E' + (exponent >= 0 ? '+' : '') + exponent, percent: source.percent, decimal: source.decimal || '.', grouping: source.grouping }, { ...format, digits: 'source' }, warnings, token);
  } else {
    const sourceParts = numberToDecimalParts(rawNumber, shift);
    const rounded = roundDecimal(sourceParts.integer, sourceParts.fraction, format.digits);
		replacement = formatParsed({ sign: replacementSign, integer: rounded.integer, fraction: rounded.fraction, exponent: '', percent: source.percent, decimal: source.decimal || '.', grouping: source.grouping }, { ...format, digits: 'source' }, warnings, token);
  }
  return plainDisplay.replace(token, replacement);
}

export interface TableNumberFormatScanStats {
	structuralScans: number;
	structuralCharacters: number;
	structuralTokens: number;
	completedTables: number;
	tableRangeVisits: number;
	decodedPiecesMapped: number;
	decodedRawCharactersMapped: number;
	tableFormatVisits: number;
	visibleTokenVisits: number;
	visiblePieceSearches: number;
	visiblePieceVisits: number;
	sourceEditPasses: number;
	sourceEditsApplied: number;
	sourceCharactersCopied: number;
	htmlTagCharactersVisited: number;
	malformedTagRecoveries: number;
}

interface SourceRange {
	start: number;
	end: number;
}

interface HtmlSourceToken {
	raw: string;
	tag: boolean;
	name?: string;
	closing?: boolean;
	selfClosing?: boolean;
	start: number;
	end: number;
}

interface HtmlElementRange extends SourceRange {
	contentStart: number;
	contentEnd: number;
	openTokenIndex: number;
	closeTokenIndex: number;
}

interface IndexedHtmlTable extends HtmlElementRange {
	parent?: IndexedHtmlTable;
	children: IndexedHtmlTable[];
	cells: HtmlElementRange[];
}

interface HtmlStructuralIndex {
	tokens: HtmlSourceToken[];
	tables: IndexedHtmlTable[];
	tableByOpenToken: Map<number, IndexedHtmlTable>;
	stats?: TableNumberFormatScanStats;
	inertRegions: SourceRange[];
	openTableLines: Set<number>;
	recoveryEndByStartLine: Array<number | undefined>;
	collectionEndByLine: Array<number | undefined>;
}

interface HtmlVisiblePiece {
	sourceStart: number;
	sourceEnd: number;
	decodedStart: number;
	decodedEnd: number;
	decodedToRaw: Uint32Array;
}

interface HtmlVisibleSegment {
	text: string;
	pieces: HtmlVisiblePiece[];
}

interface SourceEdit {
	start: number;
	end: number;
	insert: string;
}

function mergeSourceRanges(ranges: SourceRange[]): SourceRange[] {
	const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
	const merged: SourceRange[] = [];
	for (const range of sorted) {
		const previous = merged[merged.length - 1];
		if (previous && range.start < previous.end) previous.end = Math.max(previous.end, range.end);
		else merged.push({ ...range });
	}
	return merged;
}

function maskSourceRanges(source: string, ranges: SourceRange[]): string {
	if (ranges.length === 0) return source;
	const parts: string[] = [];
	let cursor = 0;
	for (const range of ranges) {
		if (range.end <= cursor) continue;
		const start = Math.max(cursor, range.start);
		parts.push(source.slice(cursor, start));
		parts.push(source.slice(start, range.end).replace(/[^\r\n]/g, ' '));
		cursor = range.end;
	}
	parts.push(source.slice(cursor));
	return parts.join('');
}

function isHtmlRawTextName(name: string): boolean {
	return name === 'template' || isGfmDisallowedRawHtml('<' + name + '>');
}

function scanHtmlSource(html: string, stats?: TableNumberFormatScanStats): { tokens: HtmlSourceToken[]; inertRegions: SourceRange[] } {
	if (stats) {
		stats.structuralScans++;
		stats.structuralCharacters += html.length;
	}
	const tokens: HtmlSourceToken[] = [];
	const inertRegions: SourceRange[] = [];
	let cursor = 0;
	let rawTextName: string | undefined;
	let rawTextStart: number | undefined;
	let closingRawTextName: string | undefined;
	while (cursor < html.length) {
		if (rawTextName) {
			if (rawTextName === 'plaintext') {
				tokens.push({ raw: html.slice(cursor), tag: false, start: cursor, end: html.length });
				inertRegions.push({ start: rawTextStart ?? cursor, end: html.length });
				break;
			}
			// HTML §13.1.2: tag names ignore ASCII case. Search the source
			// itself, since lowercasing İ adds a character and shifts offsets.
			// rawTextName holds only letters, digits, colons and hyphens.
			const close = new RegExp('</' + rawTextName + '(?=[\\s/>]|$)', 'ig');
			close.lastIndex = cursor;
			const closeStart = close.exec(html)?.index ?? -1;
			if (closeStart < 0) {
				tokens.push({ raw: html.slice(cursor), tag: false, start: cursor, end: html.length });
				inertRegions.push({ start: rawTextStart ?? cursor, end: html.length });
				break;
			}
			if (closeStart > cursor) tokens.push({ raw: html.slice(cursor, closeStart), tag: false, start: cursor, end: closeStart });
			cursor = closeStart;
			closingRawTextName = rawTextName;
			rawTextName = undefined;
		}
		const tagStart = html.indexOf('<', cursor);
		if (tagStart < 0) {
			tokens.push({ raw: html.slice(cursor), tag: false, start: cursor, end: html.length });
			break;
		}
		if (tagStart > cursor) tokens.push({ raw: html.slice(cursor, tagStart), tag: false, start: cursor, end: tagStart });
		if (html.startsWith('<![CDATA[', tagStart)) {
			const closeStart = html.indexOf(']]>', tagStart + 9);
			const end = closeStart < 0 ? html.length : closeStart + 3;
			tokens.push({ raw: html.slice(tagStart, end), tag: true, start: tagStart, end });
			inertRegions.push({ start: tagStart, end });
			if (stats) stats.htmlTagCharactersVisited += end - tagStart;
			cursor = end;
			continue;
		}
		if (html.startsWith('<?', tagStart)) {
			const closeStart = html.indexOf('?>', tagStart + 2);
			const end = closeStart < 0 ? html.length : closeStart + 2;
			tokens.push({ raw: html.slice(tagStart, end), tag: true, start: tagStart, end });
			inertRegions.push({ start: tagStart, end });
			if (stats) stats.htmlTagCharactersVisited += end - tagStart;
			cursor = end;
			continue;
		}
		if (html[tagStart + 1] === '!' && /[A-Za-z]/.test(html[tagStart + 2] ?? '')) {
			let quote = '';
			let end = tagStart + 3;
			for (; end < html.length; end++) {
				if (stats) stats.htmlTagCharactersVisited++;
				const char = html[end];
				if (quote) {
					if (char === quote) quote = '';
				} else if (char === '"' || char === "'") quote = char;
				else if (char === '>') { end++; break; }
			}
			tokens.push({ raw: html.slice(tagStart, end), tag: true, start: tagStart, end });
			inertRegions.push({ start: tagStart, end });
			cursor = end;
			continue;
		}
		if (html.startsWith('<!--', tagStart)) {
			const commentEnd = html.indexOf('-->', tagStart + 4);
			const end = commentEnd < 0 ? html.length : commentEnd + 3;
			tokens.push({ raw: html.slice(tagStart, end), tag: true, start: tagStart, end });
			inertRegions.push({ start: tagStart, end });
			cursor = end;
			continue;
		}
		let quote = '';
		let end = tagStart + 1;
		let malformedRestart: number | undefined;
		for (; end < html.length; end++) {
			if (stats) stats.htmlTagCharactersVisited++;
			const char = html[end];
			if (quote) {
				if (char === quote) quote = '';
			} else if (char === '"' || char === "'") quote = char;
			else if (char === '<') { malformedRestart = end; break; }
			else if (char === '>') { end++; break; }
		}
		if (malformedRestart !== undefined) {
			tokens.push({ raw: html.slice(tagStart, malformedRestart), tag: false, start: tagStart, end: malformedRestart });
			if (stats) stats.malformedTagRecoveries++;
			cursor = malformedRestart;
			continue;
		}
		if (end > html.length || html[end - 1] !== '>') {
			tokens.push({ raw: html.slice(tagStart), tag: false, start: tagStart, end: html.length });
			if (stats) stats.malformedTagRecoveries++;
			break;
		}
		const raw = html.slice(tagStart, end);
		let inner = raw.slice(1, -1).trim();
		const closing = inner.startsWith('/');
		if (closing) inner = inner.slice(1).trimStart();
		let nameEnd = 0;
		while (nameEnd < inner.length && /[A-Za-z0-9:-]/.test(inner[nameEnd])) nameEnd++;
		const name = inner.slice(0, nameEnd).toLowerCase() || undefined;
		tokens.push({ raw, tag: true, name, closing, selfClosing: /\/\s*>$/.test(raw), start: tagStart, end });
		if (closing && name && name === closingRawTextName && rawTextStart !== undefined) {
			inertRegions.push({ start: rawTextStart, end });
			rawTextStart = undefined;
			closingRawTextName = undefined;
		}
		if (!closing && !/\/\s*>$/.test(raw) && name && isHtmlRawTextName(name)) {
			rawTextName = name;
			rawTextStart = tagStart;
		}
		cursor = end;
	}
	if (stats) stats.structuralTokens += tokens.length;
	return { tokens, inertRegions };
}

interface OwnedHtmlCellRange extends HtmlElementRange {
	ownerTableOpenTokenIndex?: number;
}

function buildHtmlStructuralIndex(markdown: string, codeRegions: SourceRange[], lineOffsets: number[], stats?: TableNumberFormatScanStats): HtmlStructuralIndex {
	const masked = maskSourceRanges(markdown, codeRegions);
	const scanned = scanHtmlSource(masked, stats);
	interface OpenCell { token: HtmlSourceToken; index: number; ownerTableOpenTokenIndex?: number; implicitEnd?: number }
	const tableStack: Array<{ token: HtmlSourceToken; index: number; cell?: OpenCell }> = [];
	const cellStacks = new Map<string, OpenCell[]>();
	const tableRanges: HtmlElementRange[] = [];
	const cellRanges: OwnedHtmlCellRange[] = [];
	const closeImplicit = (open: OpenCell) => {
		if (open.implicitEnd === undefined) return;
		const end = scanned.tokens[open.implicitEnd].start;
		cellRanges.push({ start: open.token.start, end, contentStart: open.token.end,
			contentEnd: end, openTokenIndex: open.index, closeTokenIndex: open.implicitEnd,
			ownerTableOpenTokenIndex: open.ownerTableOpenTokenIndex });
	};
	for (let index = 0; index < scanned.tokens.length; index++) {
		const token = scanned.tokens[index];
		if (token.selfClosing || !token.name) continue;
		// Only the innermost table's cell can end here. Remember its
		// boundary in case there's no explicit end tag. Still pair explicit
		// tags first so overlapping ranges are rejected as before.
		const table = tableStack[tableStack.length - 1];
		if (table?.cell && (token.name === 'table' ? token.closing : /^(?:td|th|tr|thead|tbody|tfoot)$/.test(token.name))) {
			table.cell.implicitEnd = index;
			table.cell = undefined;
		}
		if (token.name === 'table') {
			if (!token.closing) tableStack.push({ token, index });
			else {
				const open = tableStack.pop();
				// A closing tag in the enclosing table cannot belong to
				// this table, even if its last cell omitted its end tag.
				if (open && tableStack.length) {
					for (const stack of cellStacks.values()) {
						while (stack[stack.length - 1]?.ownerTableOpenTokenIndex === open.index) closeImplicit(stack.pop()!);
					}
				}
				if (open) tableRanges.push({ start: open.token.start, end: token.end, contentStart: open.token.end,
					contentEnd: token.start, openTokenIndex: open.index, closeTokenIndex: index });
			}
			continue;
		}
		if (token.name !== 'td' && token.name !== 'th') continue;
		const stack = cellStacks.get(token.name) ?? [];
		if (!token.closing) {
			const open = { token, index, ownerTableOpenTokenIndex: table?.index };
			stack.push(open);
			if (table) table.cell = open;
			cellStacks.set(token.name, stack);
		} else {
			const open = stack.pop();
			if (open) cellRanges.push({ start: open.token.start, end: token.end, contentStart: open.token.end,
				contentEnd: token.start, openTokenIndex: open.index, closeTokenIndex: index,
				ownerTableOpenTokenIndex: open.ownerTableOpenTokenIndex });
		}
	}
	for (const stack of cellStacks.values()) for (const open of stack) closeImplicit(open);
	tableRanges.sort((a, b) => a.start - b.start || b.end - a.end);
	const tables: IndexedHtmlTable[] = tableRanges.map(range => ({ ...range, children: [], cells: [] }));
	const tableByOpenToken = new Map<number, IndexedHtmlTable>();
	const parentStack: IndexedHtmlTable[] = [];
	for (const table of tables) {
		while (parentStack.length > 0 && table.start >= parentStack[parentStack.length - 1].end) parentStack.pop();
		const parent = parentStack[parentStack.length - 1];
		if (parent && table.end <= parent.end) {
			table.parent = parent;
			parent.children.push(table);
		}
		tableByOpenToken.set(table.openTokenIndex, table);
		parentStack.push(table);
	}
	const cellsByOwner = new Map<IndexedHtmlTable, HtmlElementRange[]>();
	for (const cell of cellRanges) {
		const owner = tableByOpenToken.get(cell.ownerTableOpenTokenIndex ?? -1);
		if (!owner || cell.start < owner.contentStart || cell.end > owner.contentEnd) continue;
		const owned = cellsByOwner.get(owner) ?? [];
		owned.push(cell);
		cellsByOwner.set(owner, owned);
	}
	for (const [owner, owned] of cellsByOwner) {
		owned.sort((a, b) => a.start - b.start || a.end - b.end);
		let group: HtmlElementRange[] = [];
		let groupEnd = -1;
		const flush = () => {
			if (group.length === 1) owner.cells.push(group[0]);
			group = [];
			groupEnd = -1;
		};
		for (const cell of owned) {
			if (group.length > 0 && cell.start >= groupEnd) flush();
			group.push(cell);
			groupEnd = Math.max(groupEnd, cell.end);
		}
		flush();
	}
	const tokenLines = new Array(scanned.tokens.length).fill(0) as number[];
	let tokenLine = 0;
	for (let index = 0; index < scanned.tokens.length; index++) {
		while (tokenLine + 1 < lineOffsets.length && lineOffsets[tokenLine + 1] <= scanned.tokens[index].start) tokenLine++;
		tokenLines[index] = tokenLine;
	}
	const openTableLines = new Set<number>();
	const recoveryEndByStartLine = new Array(lineOffsets.length).fill(undefined) as Array<number | undefined>;
	const lineDelta = new Array(lineOffsets.length).fill(0) as number[];
	for (let index = 0; index < scanned.tokens.length; index++) {
		const token = scanned.tokens[index];
		if (token.name !== 'table') continue;
		const line = tokenLines[index];
		if (!token.closing) openTableLines.add(line);
		if (!token.selfClosing) lineDelta[line] += token.closing ? -1 : 1;
	}
	for (const table of tables) {
		const startLine = tokenLines[table.openTokenIndex];
		const endBoundary = tokenLines[table.closeTokenIndex] + 1;
		recoveryEndByStartLine[startLine] = Math.max(recoveryEndByStartLine[startLine] ?? 0, endBoundary);
	}
	const prefix = new Array(lineOffsets.length + 1).fill(0) as number[];
	for (let line = 0; line < lineDelta.length; line++) prefix[line + 1] = prefix[line] + lineDelta[line];
	const boundaryEnd = new Array(prefix.length).fill(undefined) as Array<number | undefined>;
	const stack: number[] = [];
	for (let boundary = 0; boundary < prefix.length; boundary++) {
		while (stack.length > 0 && prefix[boundary] <= prefix[stack[stack.length - 1]]) {
			boundaryEnd[stack.pop()!] = boundary;
		}
		stack.push(boundary);
	}
	const collectionEndByLine = lineOffsets.map((_, line) => {
		const boundary = boundaryEnd[line];
		return boundary !== undefined && boundary > line ? boundary : undefined;
	});
	if (stats) stats.completedTables += tables.length;
	return { tokens: scanned.tokens, tables, tableByOpenToken, stats, inertRegions: scanned.inertRegions,
		openTableLines, recoveryEndByStartLine, collectionEndByLine };
}

function parseHtmlTableFormat(openingTag: string): Partial<TableNumberFormat> {
	const attr = (name: string) => extractAttr(openingTag, name);
	return {
		digits: parseTableDigits(attr('data-digits') ?? ''),
		decimalMark: parseTableDecimalMark(attr('data-decimal-mark') ?? ''),
		digitGrouping: parseTableDigitGrouping(attr('data-digit-grouping') ?? ''),
	};
}

const HTML_NUMERIC_BOUNDARIES = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'code', 'div', 'dl', 'fieldset',
	'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'iframe', 'li', 'main', 'nav',
	'noembed', 'noframes', 'ol', 'p', 'plaintext', 'pre', 'script', 'section', 'style', 'sub', 'sup', 'table',
	'template', 'textarea', 'title', 'ul', 'xmp']);
const HTML_NUMERIC_INERT = new Set(['code', 'iframe', 'noembed', 'noframes', 'plaintext', 'pre', 'script', 'style',
	'sub', 'sup', 'table', 'template', 'textarea', 'title', 'xmp']);

function firstOverlappingRange(ranges: SourceRange[], start: number): number {
	let low = 0;
	let high = ranges.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (ranges[middle].end <= start) low = middle + 1;
		else high = middle;
	}
	return low;
}

/** How many of the characters a named reference reads as, `value`, are the
 *  rest of it after a name read in part, as text: 4 of £123; for &pound123;,
 *  or 4 of £1234 for &pound1234, which the browser reads by &pound, a
 *  legacy name, or all but the & where it reads no name, as &foo; is text,
 *  and none for one read whole */
function unreadLength(reference: string, value: string): number {
	if (reference[1] === '#') return 0;
	let read = 1;
	while (!reference.endsWith(value.slice(read))) read++;
	return value.length - read;
}

function decodeHtmlTextWithOffsets(raw: string, stats?: TableNumberFormatScanStats): { decoded: string; decodedToRaw: Uint32Array } {
	const offsets = [0];
	let decoded = '';
	const tokenRe = new RegExp(HTML_CHARACTER_REFERENCE + '|[\\s\\S]', 'g');
	let match: RegExpExecArray | null;
	while ((match = tokenRe.exec(raw)) !== null) {
		const token = match[0];
		const value = decodeHtmlCharacterReferences(token);
		decoded += value;
		// The rest of a name read in part keeps its characters' places, so an
		// edit to them lands before the ;
		const rest = unreadLength(token, value);
		const read = value.length - rest;
		const readEnd = tokenRe.lastIndex - rest;
		for (let index = 0; index < read; index++) offsets.push(readEnd);
		for (let index = 1; index <= rest; index++) offsets.push(readEnd + index);
	}
	if (stats) {
		stats.decodedPiecesMapped++;
		stats.decodedRawCharactersMapped += raw.length;
	}
	return { decoded, decodedToRaw: Uint32Array.from(offsets) };
}

function htmlVisibleSegments(source: string, index: HtmlStructuralIndex, ownerTable: IndexedHtmlTable,
	cell: HtmlElementRange, codeRegions: SourceRange[]): HtmlVisibleSegment[] {
	const segments: HtmlVisibleSegment[] = [];
	let text = '';
	let pieces: HtmlVisiblePiece[] = [];
	let inertDepth = 0;
	const inertCounts = new Map<string, number>();
	const flush = () => {
		if (text) segments.push({ text, pieces });
		text = '';
		pieces = [];
	};
	const append = (start: number, end: number) => {
		if (end <= start) return;
		const mapped = decodeHtmlTextWithOffsets(source.slice(start, end), index.stats);
		pieces.push({ sourceStart: start, sourceEnd: end, decodedStart: text.length,
			decodedEnd: text.length + mapped.decoded.length, decodedToRaw: mapped.decodedToRaw });
		text += mapped.decoded;
	};
	for (let tokenIndex = cell.openTokenIndex + 1; tokenIndex < cell.closeTokenIndex; tokenIndex++) {
		if (index.stats) index.stats.visibleTokenVisits++;
		const nestedTable = index.tableByOpenToken.get(tokenIndex);
		if (nestedTable?.parent === ownerTable && nestedTable.end <= cell.contentEnd) {
			flush();
			tokenIndex = nestedTable.closeTokenIndex;
			continue;
		}
		const token = index.tokens[tokenIndex];
		if (token.end <= cell.contentStart || token.start >= cell.contentEnd) continue;
		if (token.tag) {
			if (token.name && HTML_NUMERIC_BOUNDARIES.has(token.name)) flush();
			if (!token.selfClosing && token.name && HTML_NUMERIC_INERT.has(token.name)) {
				const active = inertCounts.get(token.name) ?? 0;
				if (token.closing) {
					if (active > 0) {
						inertCounts.set(token.name, active - 1);
						inertDepth--;
					}
				} else {
					inertCounts.set(token.name, active + 1);
					inertDepth++;
				}
			}
			continue;
		}
		const start = Math.max(token.start, cell.contentStart);
		const end = Math.min(token.end, cell.contentEnd);
		let cursor = start;
		let rangeIndex = firstOverlappingRange(codeRegions, start);
		while (rangeIndex < codeRegions.length && codeRegions[rangeIndex].start < end) {
			const range = codeRegions[rangeIndex];
			if (inertDepth === 0) append(cursor, Math.min(end, range.start));
			flush();
			cursor = Math.max(cursor, Math.min(end, range.end));
			rangeIndex++;
		}
		if (inertDepth === 0) append(cursor, end);
	}
	flush();
	return segments;
}

function visibleRangeEdits(segment: HtmlVisibleSegment, start: number, end: number, replacement: string,
	stats?: TableNumberFormatScanStats, insertionAffinity: 'left' | 'right' = 'left'): SourceEdit[] {
	if (stats) stats.visiblePieceSearches++;
	let low = 0;
	let high = segment.pieces.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		const endsBefore = insertionAffinity === 'right' && start === end
			? segment.pieces[middle].decodedEnd <= start : segment.pieces[middle].decodedEnd < start;
		if (endsBefore) low = middle + 1;
		else high = middle;
	}
	const affected: Array<{ piece: HtmlVisiblePiece; start: number; end: number }> = [];
	for (let pieceIndex = low; pieceIndex < segment.pieces.length; pieceIndex++) {
		const piece = segment.pieces[pieceIndex];
		if (piece.decodedStart > end || (piece.decodedStart === end && start !== end)) break;
		if (stats) stats.visiblePieceVisits++;
		const localStart = Math.max(0, start - piece.decodedStart);
		const localEnd = Math.min(piece.decodedEnd - piece.decodedStart, end - piece.decodedStart);
		if (localEnd > localStart || (start === end && start >= piece.decodedStart && start <= piece.decodedEnd)) {
			affected.push({ piece, start: localStart, end: localEnd });
			if (start === end) break;
		}
	}
	const edits: SourceEdit[] = [];
	let replacementOffset = 0;
	for (let index = 0; index < affected.length; index++) {
		const item = affected[index];
		const oldLength = item.end - item.start;
		const take = index === affected.length - 1 ? replacement.length - replacementOffset
			: Math.min(oldLength, replacement.length - replacementOffset);
		const rawStart = item.piece.decodedToRaw[item.start];
		const rawEnd = item.piece.decodedToRaw[item.end];
		edits.push({ start: item.piece.sourceStart + rawStart, end: item.piece.sourceStart + rawEnd,
			insert: encodeHtmlText(replacement.slice(replacementOffset, replacementOffset + take)) });
		replacementOffset += take;
	}
	return edits;
}

function planHtmlVisibleChange(segment: HtmlVisibleSegment, formatted: string,
	stats?: TableNumberFormatScanStats): SourceEdit[] {
	const visible = segment.text;
	const beforeTokens = [...visible.matchAll(NUMERIC_TOKEN_RE)];
	const afterTokens = [...formatted.matchAll(NUMERIC_TOKEN_RE)];
	const edits: SourceEdit[] = [];
	if (beforeTokens.length === afterTokens.length
		&& visible.replace(NUMERIC_TOKEN_RE, '') === formatted.replace(NUMERIC_TOKEN_RE, '')) {
		for (let index = beforeTokens.length - 1; index >= 0; index--) {
			const beforeToken = beforeTokens[index];
			const afterToken = afterTokens[index][0];
			if (beforeToken[0] === afterToken) continue;
			for (const edit of diffCharacterEdits(beforeToken[0], afterToken)) {
				const start = (beforeToken.index ?? 0) + edit.start;
				const affinity = edit.deleteCount === 0 && edit.start === 0 ? 'right' : 'left';
				pushAll(edits, visibleRangeEdits(segment, start, start + edit.deleteCount, edit.insert, stats, affinity));
			}
		}
		return edits;
	}
	let prefix = 0;
	while (prefix < visible.length && prefix < formatted.length && visible[prefix] === formatted[prefix]) prefix++;
	let suffix = 0;
	while (suffix < visible.length - prefix && suffix < formatted.length - prefix
		&& visible[visible.length - 1 - suffix] === formatted[formatted.length - 1 - suffix]) suffix++;
	return visibleRangeEdits(segment, prefix, visible.length - suffix,
		formatted.slice(prefix, formatted.length - suffix), stats);
}

/** `edits`, after a ; at the end of each numeric reference without one that
 *  the edits would run on into a digit, or a ; that would end it, as
 *  dropping the space of &#x31 234 would make &#x31234, which the browser
 *  reads as U+31234, not 1234, and at the end of each name read in part
 *  that the edits would change the rest of, as &pound123; is £123;, by
 *  &pound, to the browser, which reads &pound123.00; as £123.00;, but
 *  which export reads as no reference, since its ; isn't right after the
 *  name, and &pound;123.00; as both read it */
function terminateReferencesBefore(source: string, segment: HtmlVisibleSegment, edits: SourceEdit[]): SourceEdit[] {
	const editsAt = new Map<number, SourceEdit[]>();
	for (const edit of edits) editsAt.set(edit.start, [...editsAt.get(edit.start) ?? [], edit]);
	const ordered = [...edits].sort((a, b) => a.start - b.start);
	// The first of the edits in order that starts at or after `position`
	const firstFrom = (position: number): number => {
		let low = 0;
		let high = ordered.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (ordered[middle].start < position) low = middle + 1;
			else high = middle;
		}
		return low;
	};
	// The character at `position` once the edits are made, as
	// applySourceEdits makes them: the inserts there in order, or else what
	// follows the most they delete
	const characterAt = (position: number): string | undefined => {
		const at = editsAt.get(position);
		if (!at) return source[position];
		const insert = at.map(edit => edit.insert).join('');
		const end = maxOf(at.map(edit => edit.end));
		return insert ? insert[0] : end > position ? characterAt(end) : source[position];
	};
	const terminations: SourceEdit[] = [];
	for (const piece of segment.pieces) {
		// Read as decodeHtmlTextWithOffsets reads them
		for (const reference of source.slice(piece.sourceStart, piece.sourceEnd).matchAll(new RegExp(HTML_CHARACTER_REFERENCE, 'g'))) {
			const end = piece.sourceStart + reference.index + reference[0].length;
			if (reference[0][1] !== '#') {
				const value = decodeHtmlCharacterReferences(reference[0]);
				const nameEnd = end - (value === reference[0] ? 0 : unreadLength(reference[0], value));
				const next = firstFrom(nameEnd);
				// Where an edit takes in the name's end too, it writes the name's
				// character as text, which leaves no reference
				if (nameEnd < end && next < ordered.length && ordered[next].start < end
					&& !(next > 0 && ordered[next - 1].end > nameEnd)) {
					terminations.push({ start: nameEnd, end: nameEnd, insert: ';' });
				}
				continue;
			}
			if (reference[0].endsWith(';') || !editsAt.has(end)) continue;
			const next = characterAt(end);
			if (next !== undefined && (/[xX]/.test(reference[0][2]) ? /[0-9a-fA-F;]/ : /[0-9;]/).test(next)) {
				terminations.push({ start: end, end, insert: ';' });
			}
		}
	}
	// First, as applySourceEdits joins the inserts at one place in order
	return [...terminations, ...edits];
}

function applySourceEdits(source: string, rangeStart: number, rangeEnd: number, edits: SourceEdit[],
	stats?: TableNumberFormatScanStats): string {
	if (edits.length === 0) return source.slice(rangeStart, rangeEnd);
	if (stats) {
		stats.sourceEditPasses++;
		stats.sourceEditsApplied += edits.length;
	}
	const ordered = edits.map((edit, order) => ({ edit, order }))
		.sort((a, b) => a.edit.start - b.edit.start || a.order - b.order);
	const chunks: string[] = [];
	let cursor = rangeStart;
	for (let index = 0; index < ordered.length;) {
		const groupStart = ordered[index].edit.start;
		const unchanged = source.slice(cursor, groupStart);
		chunks.push(unchanged);
		if (stats) stats.sourceCharactersCopied += unchanged.length;
		let groupEnd = groupStart;
		do {
			const edit = ordered[index++].edit;
			chunks.push(edit.insert);
			groupEnd = Math.max(groupEnd, edit.end);
		} while (index < ordered.length && ordered[index].edit.start === groupStart);
		cursor = groupEnd;
	}
	const suffix = source.slice(cursor, rangeEnd);
	chunks.push(suffix);
	if (stats) stats.sourceCharactersCopied += suffix.length;
	return chunks.join('');
}

/** Apply source-coordinate edits in their declared order; exported for deterministic regression coverage. */
export function applyTableNumberSourceEdits(source: string, edits: SourceEdit[]): string {
	return applySourceEdits(source, 0, source.length, edits);
}

function indexedTablesInRange(index: HtmlStructuralIndex, start: number, end: number): IndexedHtmlTable[] {
	let low = 0;
	let high = index.tables.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (index.tables[middle].start < start) low = middle + 1;
		else high = middle;
	}
	const selected: IndexedHtmlTable[] = [];
	for (let tableIndex = low; tableIndex < index.tables.length; tableIndex++) {
		const table = index.tables[tableIndex];
		if (table.start >= end) break;
		if (index.stats) index.stats.tableRangeVisits++;
		if (table.end <= end) selected.push(table);
	}
	return selected;
}

function rootTablesInRange(index: HtmlStructuralIndex, start: number, end: number): IndexedHtmlTable[] {
	return indexedTablesInRange(index, start, end)
		.filter(table => !table.parent || table.parent.start < start || table.parent.end > end);
}

function formatSingleIndexedTable(table: IndexedHtmlTable, source: string, baseFormat: TableNumberFormat,
	index: HtmlStructuralIndex, codeRegions: SourceRange[], warnings: string[], warningDetails: TableNumberFormatWarning[],
	edits: SourceEdit[]): void {
	if (index.stats) index.stats.tableFormatVisits++;
	const warningsBefore = warnings.length;
	const recordTableWarnings = () => {
		for (const message of warnings.slice(warningsBefore)) {
			warningDetails.push({ message, start: table.start, end: table.end });
		}
	};
	const opening = index.tokens[table.openTokenIndex];
	const effective = mergeFormat(baseFormat, parseHtmlTableFormat(source.slice(opening.start, opening.end)));
	if (effective.digits === undefined && effective.decimalMark === undefined && effective.digitGrouping === undefined) return;
	const error = validateTableNumberFormat(effective);
	if (error) {
		warnings.push(error);
		recordTableWarnings();
		return;
	}
	for (let cellIndex = table.cells.length - 1; cellIndex >= 0; cellIndex--) {
		const cell = table.cells[cellIndex];
		const cellOpening = index.tokens[cell.openTokenIndex];
		const cellSource = parseHtmlCellSource(source.slice(cellOpening.start, cellOpening.end));
		// The source type applies to the whole cell. A line break in a
		// label or text field doesn't turn either line into a number.
		if (cellSource && !['number', 'percent', 'scientific', 'currency'].includes(cellSource.kind)) continue;
		const segments = htmlVisibleSegments(source, index, table, cell, codeRegions);
		for (let segmentIndex = segments.length - 1; segmentIndex >= 0; segmentIndex--) {
			const segment = segments[segmentIndex];
			const formatted = segments.length === 1 ? formatTypedCell(cellSource, segment.text, effective, warnings)
				: formatTextCell(segment.text, effective, warnings);
			if (formatted !== segment.text) {
				pushAll(edits, terminateReferencesBefore(source, segment, planHtmlVisibleChange(segment, formatted, index.stats)));
			}
		}
	}
	recordTableWarnings();
}

function formatIndexedHtmlRange(source: string, start: number, end: number, format: TableNumberFormat,
	index: HtmlStructuralIndex, codeRegions: SourceRange[], warnings: string[],
	warningDetails: TableNumberFormatWarning[]): string {
	const roots = rootTablesInRange(index, start, end);
	const edits: SourceEdit[] = [];
	for (let rootIndex = roots.length - 1; rootIndex >= 0; rootIndex--) {
		const stack: Array<{ table: IndexedHtmlTable; visited: boolean }> = [{ table: roots[rootIndex], visited: false }];
		while (stack.length > 0) {
			const item = stack.pop()!;
			if (item.visited) {
				formatSingleIndexedTable(item.table, source, format, index, codeRegions, warnings, warningDetails, edits);
				continue;
			}
			stack.push({ table: item.table, visited: true });
			for (let childIndex = 0; childIndex < item.table.children.length; childIndex++) {
				stack.push({ table: item.table.children[childIndex], visited: false });
			}
		}
	}
	return applySourceEdits(source, start, end, edits, index.stats);
}

function parseHtmlCellSource(openingTag: string): HtmlTableCellSource | undefined {
	const attr = (name: string) => extractAttr(openingTag, name);
	const kind = parseHtmlTableCellSourceKind(attr('data-mm-kind'));
	if (!kind) return undefined;
	const rawText = attr('data-mm-raw');
	const rawValue = rawText === undefined ? undefined : Number(rawText);
	return { kind, display: '', ...(rawValue !== undefined && Number.isFinite(rawValue) ? { rawValue } : {}),
		...(attr('data-mm-format') ? { sourceFormat: attr('data-mm-format') } : {}) };
}

function diffCharacterEdits(before: string, after: string): Array<{ start: number; deleteCount: number; insert: string }> {
	const matrixCells = (before.length + 1) * (after.length + 1);
	if (before.length > 0xffff || after.length > 0xffff || matrixCells > 1_000_000) {
		let prefix = 0;
		while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
		let suffix = 0;
		while (suffix < before.length - prefix && suffix < after.length - prefix
				&& before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
		return [{ start: prefix, deleteCount: before.length - prefix - suffix,
			insert: after.slice(prefix, after.length - suffix) }];
	}
	const lengths = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
	for (let i = before.length - 1; i >= 0; i--) {
		for (let j = after.length - 1; j >= 0; j--) {
			lengths[i][j] = before[i] === after[j] ? lengths[i + 1][j + 1] + 1
				: Math.max(lengths[i + 1][j], lengths[i][j + 1]);
		}
	}
	const edits: Array<{ start: number; deleteCount: number; insert: string }> = [];
	let i = 0;
	let j = 0;
	let current: { start: number; deleteCount: number; insert: string } | undefined;
	const flush = () => {
		if (current) edits.push(current);
		current = undefined;
	};
	while (i < before.length || j < after.length) {
		if (i < before.length && j < after.length && before[i] === after[j]) {
			flush(); i++; j++; continue;
		}
		current ??= { start: i, deleteCount: 0, insert: '' };
		if (j < after.length && (i === before.length || lengths[i][j + 1] >= lengths[i + 1][j])) {
			current.insert += after[j++];
		} else {
			current.deleteCount++; i++;
		}
	}
	flush();
	return edits;
}

function encodeHtmlText(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Numeric Markdown links (CommonMark §6.3) can consist entirely of
// statistical punctuation. A bracketed number alone is a shortcut link
// only if the block parser found its definition.
function formatMarkdownCell(text: string, format: TableNumberFormat, warnings: string[],
  definitions?: Record<string, unknown>, documentDefinitions?: Record<string, unknown>): string {
  if (text.includes('](') || text.includes('][')) return text;
  // Arithmetic can consist entirely of statistical punctuation. Leave
  // equations to the math reader, but still format currency amounts.
  if (text.indexOf('$') !== text.lastIndexOf('$')
    && computeDollarMathRegions(text, undefined, DOCX_DOLLAR_MATH_OPTIONS).length) return text;
  if ((definitions || documentDefinitions) && text.includes('[')) {
    for (const match of text.matchAll(/\[([^\[\]]+)\]/g)) {
      const label = normalizeReference(match[1]);
      if (definitions?.[label] || documentDefinitions?.[label]) return text;
    }
  }
  return formatTextCell(text, format, warnings);
}

function formatPipeRow(line: string, format: TableNumberFormat, warnings: string[], header: boolean,
  definitions?: Record<string, unknown>, documentDefinitions?: Record<string, unknown>): string {
  // The block parser removes quote markers and a list item's opening
  // marker before reading cells. Keep them outside the numeric text:
  // formatting "1) 12.34" as "1.0) 12.3" would end the list.
  const markers = header ? /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t])))+/ : /^(?:[ \t]*>)+/;
  const prefix = markers.exec(line)?.[0] ?? '';
  // markdown-it splits only at pipes without a backslash immediately
  // before them. Keep any outer pipes and all padding, including CRLF.
  return prefix + line.slice(prefix.length).split(/(?<!\\)\|/).map(cell => {
    const content = cell.trim();
    if (!content) return cell;
    const start = cell.length - cell.trimStart().length;
    return cell.slice(0, start) + formatMarkdownCell(content, format, warnings, definitions, documentDefinitions) + cell.slice(start + content.length);
  }).join('|');
}

function formatGridPlaceholder(line: string, format: TableNumberFormat, warnings: string[],
  definitions?: Record<string, unknown>, documentDefinitions?: Record<string, unknown>): string {
  const start = line.indexOf(GRID_TABLE_PLACEHOLDER_PREFIX);
  if (start < 0) return line;
  // Without the --> that ends it, found from the end, as /\s*-->\s*$/
  // rescanned each run of whitespace from each of its characters
  const rest = line.slice(start + GRID_TABLE_PLACEHOLDER_PREFIX.length);
  const end = rest.trimEnd();
  const encoded = (end.endsWith('-->') ? end.slice(0, -3) : rest).trim();
  try {
    const data = decodeGridPlaceholder(encoded);
    if (!data) return line;
    for (const row of data.rows) row.cells = row.cells.map(cell => formatMarkdownCell(cell, format, warnings, definitions, documentDefinitions));
    return line.slice(0, start) + GRID_TABLE_PLACEHOLDER_PREFIX + Buffer.from(JSON.stringify(data)).toString('base64') + ' -->';
  } catch {
    return line;
  }
}

function maskedSourceRange(source: string, start: number, end: number, ranges: SourceRange[]): string {
	let output = '';
	let cursor = start;
	let index = firstOverlappingRange(ranges, start);
	while (index < ranges.length && ranges[index].start < end) {
		const range = ranges[index];
		const overlapStart = Math.max(cursor, range.start);
		const overlapEnd = Math.min(end, range.end);
		output += source.slice(cursor, overlapStart);
		output += source.slice(overlapStart, overlapEnd).replace(/[^\r\n]/g, ' ');
		cursor = Math.max(cursor, overlapEnd);
		index++;
	}
	return output + source.slice(cursor, end);
}

function isRangeEnclosed(start: number, end: number, ranges: SourceRange[]): boolean {
	let index = firstOverlappingRange(ranges, start);
	while (index < ranges.length && ranges[index].start < end) {
		const range = ranges[index];
		if (start < range.end && end > range.start && (range.start < start || range.end > end)) return true;
		index++;
	}
	return false;
}

/** Apply document and per-table numeric formatting without modifying any embedded source file. */
export function formatTableNumbers(markdown: string, documentFormat: TableNumberFormat = {},
	scanStats?: TableNumberFormatScanStats, documentDefinitions?: Record<string, unknown>): TableNumberFormatResult {
	const warnings: string[] = [];
	const warningDetails: TableNumberFormatWarning[] = [];
	const documentError = validateTableNumberFormat(documentFormat);
	if (documentError) warnings.push(documentError);
	const lines = markdown.split('\n');
	const lineOffsets: number[] = [];
	let nextLineOffset = 0;
	for (const line of lines) { lineOffsets.push(nextLineOffset); nextLineOffset += line.length + 1; }
	// Code as export reads it, with HTML blocks, a fence's line in which
	// opens no code block, and past whose edges no code span runs, and the
	// code blocks alone, whose lines hold no table or directive, nor do the
	// HTML blocks export writes as text, but a directive's own
	const options = { includeTables: true, html: 'all', literalHtml: exportsLiterally, exportQuotes: true } as const;
	const regions = computeMarkdownRegions(markdown, options);
	const { codeRegions, blockCodeRegions, literalHtmlRegions } = regions;
	const structuralIndex = buildHtmlStructuralIndex(markdown, codeRegions, lineOffsets, scanStats);
	const inertRegions = mergeSourceRanges([...codeRegions, ...structuralIndex.inertRegions]);
	// markdown-it ends a declaration at the first >, even inside quotes.
	// In that case a quoted <table> can hide a real pipe table after it.
	const declarations = structuralIndex.inertRegions.filter(({ start, end }) =>
		/^<![A-Za-z]/.test(markdown.slice(start, start + 3)) && markdown.indexOf('>', start) < end - 1);
	const { tableRegions, linkDefinitions } = declarations.length
		? computeMarkdownRegions(maskSourceRanges(markdown, declarations), options)
		: regions;
	const recordWarnings = (from: number, start: number, end: number) => {
		for (const message of warnings.slice(from)) warningDetails.push({ message, start, end });
	};
	const recordHtmlError = (message: string, start: number, end: number) => {
		for (const table of rootTablesInRange(structuralIndex, start, end)) {
			warningDetails.push({ message, start: table.start, end: table.end });
		}
	};
	const output: string[] = [];
	const edits: LineEdit[] = [];
	// The text of [start, end) of the Markdown, formatted as `text`
	const write = (start: number, end: number, text: string) => {
		output.push(text);
		if (text !== markdown.slice(start, end)) edits.push({ start, end, text });
	};
	let pending: Partial<TableNumberFormat> = {};
	let pendingInvalid = false;
	let i = 0;
	while (i < lines.length) {
		// Four spaces in, a line is code, or the text of a paragraph it goes
		// on, which holds no table either, as markdown-it reads none there
		if (isInsideCodeRegion(lineOffsets[i], blockCodeRegions) || /^ {4}/.test(lines[i])) {
			output.push(lines[i++]);
			pending = {};
			pendingInvalid = false;
			continue;
		}
		const literalHtml = lineInRegions(lineOffsets[i], lineOffsets[i + 1] ?? markdown.length, literalHtmlRegions);
		if (literalHtml && !(literalHtml === 'alone' && parseDirective(lines[i]))) {
			output.push(lines[i]);
			if (lines[i].trim() && !/^\s*<!--/.test(lines[i])) { pending = {}; pendingInvalid = false; }
			i++;
			continue;
		}
		const currentLineStart = lineOffsets[i];
		const currentLineEnd = currentLineStart + lines[i].length;
		// A standalone directive/placeholder is itself an HTML comment. Only an
		// enclosing inert region (a fence, outer comment, or raw-text element)
		// should suppress it.
		const lineIsEnclosedInert = isRangeEnclosed(currentLineStart, currentLineEnd, inertRegions);
		const directive = lineIsEnclosedInert ? undefined : parseDirective(lines[i]);
		if (directive) {
			if (directive.error) {
				warnings.push(directive.error);
				warningDetails.push({ message: directive.error, start: lineOffsets[i], end: lineOffsets[i] + lines[i].length });
				pendingInvalid = true;
			} else {
				pending = { ...pending, ...directive.format };
			}
			output.push(lines[i]);
			i++;
			continue;
		}
		const format = mergeFormat(documentFormat, pending);
		const error = validateTableNumberFormat(format);
		if (error) warnings.push(error);
		const detectionLine = maskedSourceRange(markdown, currentLineStart, currentLineEnd, inertRegions);
		const opensHtmlTable = structuralIndex.openTableLines.has(i) || /^\s*<table\b/i.test(detectionLine);
		if (opensHtmlTable) {
			const candidateEnd = structuralIndex.openTableLines.has(i) ? structuralIndex.collectionEndByLine[i] : undefined;
			if (candidateEnd !== undefined) {
				const tableStart = lineOffsets[i];
				const lastLine = candidateEnd - 1;
				const tableEnd = lineOffsets[lastLine] + lines[lastLine].length;
				write(tableStart, tableEnd, pendingInvalid || error ? markdown.slice(tableStart, tableEnd)
					: formatIndexedHtmlRange(markdown, tableStart, tableEnd, format, structuralIndex, codeRegions,
						warnings, warningDetails));
				if (error) recordHtmlError(error, tableStart, tableEnd);
				i = candidateEnd;
				pending = {};
				pendingInvalid = false;
				continue;
			}
			// If collection reaches EOF without balancing, commit only complete
			// tables that begin on this line and leave unmatched siblings untouched.
			const recoveryEnd = structuralIndex.recoveryEndByStartLine[i];
			if (recoveryEnd !== undefined) {
				const tableStart = lineOffsets[i];
				const lastLine = recoveryEnd - 1;
				const tableEnd = lineOffsets[lastLine] + lines[lastLine].length;
				write(tableStart, tableEnd, pendingInvalid || error ? markdown.slice(tableStart, tableEnd)
					: formatIndexedHtmlRange(markdown, tableStart, tableEnd, format, structuralIndex, codeRegions,
						warnings, warningDetails));
				if (error) recordHtmlError(error, tableStart, tableEnd);
				i = recoveryEnd;
				pending = {};
				pendingInvalid = false;
				continue;
			}
		}
		if (lines[i].includes(GRID_TABLE_PLACEHOLDER_PREFIX) && !lineIsEnclosedInert) {
			const warningsBefore = warnings.length;
			const tableStart = lineOffsets[i];
			write(tableStart, tableStart + lines[i].length, formatGridPlaceholder(lines[i], pendingInvalid || error ? {} : format, warnings, linkDefinitions, documentDefinitions));
			if (error) warningDetails.push({ message: error, start: tableStart, end: tableStart + lines[i].length });
			recordWarnings(warningsBefore, tableStart, tableStart + lines[i].length);
			pending = {};
			pendingInvalid = false;
			i++;
			continue;
		}
		// Use the table the block parser already found. A short row can
		// have no pipes, and a heading or list after the table can have one.
		const table = regionAt(currentLineStart, tableRegions);
		if (table?.start === currentLineStart && i + 1 < lines.length && detectionLine.includes('|')) {
			const tableStart = lineOffsets[i];
			const warningsBefore = warnings.length;
			const row = (line: string, header: boolean) => formatPipeRow(line, pendingInvalid || error ? {} : format, warnings, header, linkDefinitions, documentDefinitions);
			write(tableStart, tableStart + lines[i].length, row(lines[i], true));
			output.push(lines[i + 1]);
			i += 2;
			while (i < lines.length && lineOffsets[i] < table.end) {
				const rowStart = lineOffsets[i];
				write(rowStart, rowStart + lines[i].length, row(lines[i++], false));
			}
			const tableEnd = lineOffsets[i - 1] + lines[i - 1].length;
			if (error) warningDetails.push({ message: error, start: tableStart, end: tableEnd });
			recordWarnings(warningsBefore, tableStart, tableEnd);
			pending = {};
			pendingInvalid = false;
			continue;
		}
		output.push(lines[i]);
		if (lines[i].trim() && !/^\s*<!--/.test(lines[i])) { pending = {}; pendingInvalid = false; }
		i++;
	}
	return { output: output.join('\n'), warnings: [...new Set(warnings)], warningDetails, edits, linkDefinitions };
}
