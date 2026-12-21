// Only text goes through this grammar. In particular, a workbook number
// shown in parentheses is a number already, and a date is never a part.
import type { Value, ValueFormat } from './values';
import { signOf } from './value-styles';

export interface Part {
  number: number;
  value: Value;
  grouping?: string;
  sign?: string;
  suffix?: string;
  noZero?: boolean;
  exponentMinus?: boolean;
  percent?: boolean;
}

export interface ParsedCell {
  est?: Part;
  lo?: Part;
  hi?: Part;
  level?: number;
  kind?: string;
  error?: string;
  ambiguousGrouping?: boolean;
}

const space = String.raw`[ \t\r\n\u00a0\u2009\u202f]`;
const group = /[, \u00a0\u2009\u202f]/;
const integer = String.raw`(?:\d{1,3}(?:,\d{3})+(?!\d)|(?!0[ \u00a0\u2009\u202f])[0-9]{1,3}(?:[ \u00a0\u2009\u202f]\d{3})+(?!\d)|\d+)`;
const numeric = '[+−–-]?(?:' + integer + String.raw`(?:\.\d+)?|\.\d+)(?:[eE][+−-]?\d+)?(?:` + space + '*%)?';
const single = new RegExp('^' + numeric + '$');
const estimate = new RegExp('^(' + numeric + ')([*†‡]*)');
const label = new RegExp(String.raw`^(?:(\d{1,2}(?:\.\d+)?)` + space + '*%' + space + '*)?(CI|CrI|UI|HDI|PI|IQR)' + space + '*[:,]?', 'i');
const sep = [space + '+to' + space + '+', space + '*,' + space + '+', space + '*;' + space + '*',
  space + '+[-–—]' + space + '+', '[-–—]', '[ \t]+', ','].join('|');
// Commit to the greedy first number. Otherwise each space in a long
// grouped number followed by stray text retries the entire tail as hi.
const interval = new RegExp('^(?=(' + numeric + '))\\1(' + sep + ')(' + numeric + ')$', 'i');

const grouped = 'This reads as one grouped number. Separate the bounds with two spaces or a separator, or map lo= and hi= to their cells.';
const comma = 'A comma without a space may be a decimal comma. Add a space after it, or map the bounds with lo= and hi= or ci=.';

function textPart(text: string, stars = ''): Part {
  const sign = /^[+−–-]/.exec(text)?.[0]?.replace('–', '−');
  const suffix = (/\s*%$/.exec(text)?.[0] ?? '') + stars;
  const core = text.slice(sign ? 1 : 0).replace(/\s*%$/, '');
  const plain = core.split(group).join('').replace(/^\./, '0.').replace('−', '-');
  return {
    number: Number(plain) * (sign && sign !== '+' ? -1 : 1),
    value: { kind: 'number', text: plain }, grouping: group.exec(core)?.[0],
    sign, suffix, exponentMinus: core.includes('−'), noZero: core.startsWith('.'), percent: suffix.includes('%'),
  };
}

export function numberPart(value: Value): Part | undefined {
  if (value.kind === 'number') {
    const percent = value.excel?.kind === 'percent';
    return { number: value.excel ? value.excel.raw * (percent ? 100 : 1) : Number(value.text), value, percent };
  }
  if (value.kind === 'string' && single.test(value.text.trim())) return textPart(value.text.trim());
  return undefined;
}

export function displayPart(part: Part, format: ValueFormat, inherited: string | undefined,
  show: (value: Value, format: ValueFormat) => { text?: string; warning?: string }) {
  let grouping = format.grouping ?? part.grouping ?? inherited;
  if (grouping === ',' && format.decimalMark === ',') grouping = '.';
  // A style shows the signed number, as a p-value must be one, and keeps
  // only stars after it: a percent already one takes no style
  if ((format.style || format.sig !== undefined) && part.suffix !== undefined && part.value.kind === 'number') {
    if (format.style && part.percent) return { warning: '`' + part.value.text + part.suffix + '` is already a percent, so style=' + format.style + ' doesn\'t apply.' };
    // Its sign as written, which a tiny number's underflow to -0 loses
    const negative = part.sign !== undefined && part.sign !== '+';
    const signed: Value = { kind: 'number', text: (negative ? '-' : '') + part.value.text };
    const styled = show(signed, { ...format, grouping });
    if (styled.text === undefined) return styled;
    const sign = signOf(format, part.sign ?? '-');
    // A written + kept, after any < or >, as the unstyled number keeps it
    const text = part.sign === '+' ? styled.text.replace(/^([<>] )?/, (op: string) => op + '+') : styled.text.replace(/^([<>] )?[-\u2212]/, (_, op: string | undefined) => (op ?? '') + sign);
    return { ...styled, text: text + part.suffix };
  }
  const shown = show(part.value, { ...format, grouping });
  if (part.suffix === undefined || !shown.text) return shown;
  let text = part.exponentMinus ? shown.text.replace('-', '−') : shown.text;
  let sign = signOf(format, part.sign ?? '');
  if (format.digits !== undefined && !/[1-9]/.test(text) && sign !== '+') sign = '';
  if (part.noZero && format.leadingZero !== true && text.startsWith('0' + (format.decimalMark ?? '.'))) text = text.slice(1);
  return { text: sign + text + part.suffix };
}

function bounds(text: string, needsLabel: boolean): ParsedCell | undefined {
  let tag = label.exec(text);
  if (tag) text = text.slice(tag[0].length).trim();
  const open = text[0];
  const brackets = open === '(' || open === '[';
  if (brackets) {
    if (!text.endsWith(open === '(' ? ')' : ']')) return;
    text = text.slice(1, -1).trim();
    if (!tag && (tag = label.exec(text))) text = text.slice(tag[0].length).trim();
  }
  if (needsLabel && !tag) return;
  if (single.test(text)) {
    if (text.includes(',')) return { error: 'This reads as one number grouped with commas. Separate the bounds with “ to ” or a comma and a space.' };
    return group.test(text) ? { error: grouped, ambiguousGrouping: true } : invalid(text);
  }
  const match = interval.exec(text);
  if (!match) return;
  const [, left, separator, right] = match;
  if (separator === ',' && (!brackets || !left.includes('.') && !right.includes('.'))) return { error: comma };
  const lo = textPart(left), hi = textPart(right);
  if (lo.percent !== hi.percent) return { error: 'A % written once applies to one bound only. Write it on both or neither.' };
  if (lo.number > hi.number) return { error: 'The lower bound exceeds the upper bound.' };
  return { lo, hi, level: tag?.[1] ? Number(tag[1]) : undefined, kind: tag?.[2].toLowerCase() };
}

export function parseValueCell(text: string): ParsedCell {
  text = text.trim();
  // A whole number wins over a blank separator. A leading label wins
  // over an estimate, so 95% CI never supplies an estimate of 95%.
  if (single.test(text)) {
    const est = textPart(text);
    return est.grouping && est.grouping !== ',' ? { est, error: grouped, ambiguousGrouping: true } : { est };
  }
  const alone = bounds(text, false);
  if (alone?.lo || label.test(text) || /^[([]/.test(text)) return alone ?? invalid(text);
  const start = estimate.exec(text);
  if (!start) return invalid(text);
  let rest = text.slice(start[0].length).trimStart();
  if (!rest) return { est: textPart(start[1], start[2]) };
  const afterComma = rest.startsWith(',');
  if (afterComma) rest = rest.slice(1).trimStart();
  const trailing = /[)\]]([*†‡]+)$/.exec(rest)?.[1];
  if (trailing && (start[2] || afterComma)) return invalid(text);
  if (trailing) rest = rest.slice(0, -trailing.length);
  const parts = bounds(rest, afterComma || !/^[([]/.test(rest));
  if (parts?.lo) return { ...parts, est: textPart(start[1], start[2] || trailing) };
  return parts?.error ? parts : alone?.error ? alone : invalid(text);
}

function invalid(text: string): ParsedCell {
  const quote = text.length > 80 ? text.slice(0, 80).replace(/[\uD800-\uDBFF]$/, '') + '…' : text;
  return { error: /,\d/.test(text) ? comma : 'Cannot read “' + quote + '” as an estimate or interval.' };
}
