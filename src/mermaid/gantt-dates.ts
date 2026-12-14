// A Gantt chart's dates, as Mermaid reads them with dayjs: a dateFormat's
// tokens read strictly (the text must be what the date writes back as),
// durations added as dayjs adds them, and a date written in a dateFormat,
// as excludes compares days. Times are wall-clock times in ms, the date
// and time's fields read as UTC, so daylight saving never moves a bar: a
// day is 24 hours, months and years go by the calendar. A time given with
// an offset (Z) is taken to UTC.

import { utc } from './time-scale';

const DAY = 86_400_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The latest and earliest time a Date holds */
const MAX_TIME = 8.64e15;

// A dateFormat's tokens, longest first; anything else is literal text
const TOKENS = /\[[^\]]*\]|Q|YYYY|YY|MMMM|MMM|MM|M|Do|DDDD|DDD|DD|D|dddd|ddd|dd|d|HH|H|hh|h|kk|k|mm|m|ss|s|SSS|SS|S|A|a|ZZ|Z|X|x/g;

const tokenCache = new Map<string, string[]>();

/** `format`'s tokens, a literal as [text] */
function tokens(format: string): string[] {
  const hit = tokenCache.get(format);
  if (hit) return hit;
  const out: string[] = [];
  let last = 0;
  for (const m of format.matchAll(TOKENS)) {
    if (m.index > last) out.push('[' + format.slice(last, m.index) + ']');
    out.push(m[0]);
    last = m.index + m[0].length;
  }
  if (last < format.length) out.push('[' + format.slice(last) + ']');
  if (tokenCache.size > 64) tokenCache.clear();
  tokenCache.set(format, out);
  return out;
}

const pad = (n: number, width: number) => (n < 0 ? '-' : '') + String(Math.abs(n)).padStart(width, '0');

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
}

/** One token of `t` (a wall-clock time), as dayjs writes it */
function formatToken(token: string, t: number, zone?: string): string {
  if (token.startsWith('[')) return token.slice(1, -1);
  const d = new Date(t);
  const y = d.getUTCFullYear(), mo = d.getUTCMonth(), day = d.getUTCDate(), h = d.getUTCHours();
  switch (token) {
    case 'Q': return String(Math.floor(mo / 3) + 1);
    case 'YYYY': return pad(y, 4);
    case 'YY': return String(y).slice(-2);
    case 'MMMM': return MONTHS[mo];
    case 'MMM': return MONTHS[mo].slice(0, 3);
    case 'MM': return pad(mo + 1, 2);
    case 'M': return String(mo + 1);
    case 'Do': return ordinal(day);
    case 'DDDD': return pad(dayOfYear(t), 3);
    case 'DDD': return String(dayOfYear(t));
    case 'DD': return pad(day, 2);
    case 'D': return String(day);
    case 'dddd': return DAYS[d.getUTCDay()];
    case 'ddd': return DAYS[d.getUTCDay()].slice(0, 3);
    case 'dd': return DAYS[d.getUTCDay()].slice(0, 2);
    case 'd': return String(d.getUTCDay());
    case 'HH': return pad(h, 2);
    case 'H': return String(h);
    case 'hh': return pad(h % 12 || 12, 2);
    case 'h': return String(h % 12 || 12);
    case 'kk': return pad(h || 24, 2);
    case 'k': return String(h || 24);
    case 'mm': return pad(d.getUTCMinutes(), 2);
    case 'm': return String(d.getUTCMinutes());
    case 'ss': return pad(d.getUTCSeconds(), 2);
    case 's': return String(d.getUTCSeconds());
    case 'SSS': return pad(d.getUTCMilliseconds(), 3);
    case 'SS': return pad(Math.floor(d.getUTCMilliseconds() / 10), 2);
    case 'S': return String(Math.floor(d.getUTCMilliseconds() / 100));
    case 'A': return h < 12 ? 'AM' : 'PM';
    case 'a': return h < 12 ? 'am' : 'pm';
    case 'ZZ': return zone ?? '+0000';
    case 'Z': return zone ?? '+00:00';
    case 'X': return String(Math.floor(t / 1000));
    case 'x': return String(t);
  }
  return token;
}

function dayOfYear(t: number): number {
  return Math.round((Math.floor(t / DAY) * DAY - utc(new Date(t).getUTCFullYear())) / DAY) + 1;
}

/** `t` written in `format`, as dayjs's format writes it */
export function formatDate(t: number, format: string): string {
  return tokens(format).map(tok => formatToken(tok, t)).join('');
}

// What each token reads, as dayjs's custom parse format matches it
const WORD = '\\d*[^-_:/,()\\s\\d]+';
const READS: Record<string, string> = {
  Q: '\\d', YYYY: '\\d{4}', YY: '\\d\\d', MMMM: WORD, MMM: WORD, MM: '\\d\\d', M: '\\d\\d?', Do: WORD,
  DDDD: '\\d{3}', DDD: '\\d{1,3}', DD: '\\d\\d', D: '\\d\\d?', HH: '\\d\\d?', H: '\\d\\d?', hh: '\\d\\d?', h: '\\d\\d?',
  mm: '\\d\\d?', m: '\\d\\d?', ss: '\\d\\d?', s: '\\d\\d?', SSS: '\\d{3}', SS: '\\d\\d', S: '\\d', A: WORD, a: WORD,
  ZZ: '[+-]\\d\\d:?(?:\\d\\d)?|Z', Z: '[+-]\\d\\d:?(?:\\d\\d)?|Z',
};

// Each token's pattern, whole, to test a slice of the text with
const READS_WHOLE: Record<string, RegExp> = Object.fromEntries(Object.entries(READS).map(([tok, re]) => [tok, new RegExp('^(?:' + re + ')$')]));
// Characters WORD's run reads after its digits
const WORD_CHAR = /[^-_:/,()\s\d]/;
const isDigit = (c: string) => c >= '0' && c <= '9';

/** A date longer than any a dateFormat writes, which isn't read, and a
 *  format of more tokens, which reads nothing, as each is a level of
 *  matchTokens' recursion */
const MAX_DATE_TEXT = 100;
const MAX_FORMAT_TOKENS = 64;

/** The lengths `tok` can read at `pos` in `text`, in the order the regex
 *  dayjs builds tries them: longest first, as each token's pattern is
 *  greedy, and WORD's digits can't give way to its letters */
function tokenLengths(tok: string, text: string, pos: number): number[] {
  if (tok.startsWith('[')) {
    const lit = tok.slice(1, -1);
    return text.startsWith(lit, pos) ? [lit.length] : [];
  }
  const re = READS[tok];
  if (!re) return [0];
  if (re === WORD) {
    let d = pos;
    while (d < text.length && isDigit(text[d])) d++;
    let w = d;
    while (w < text.length && WORD_CHAR.test(text[w])) w++;
    const out: number[] = [];
    for (let end = w; end > d; end--) out.push(end - pos);
    return out;
  }
  // The rest read at most 6 characters (ZZ's +hh:mm)
  const out: number[] = [];
  for (let len = Math.min(6, text.length - pos); len >= 1; len--) {
    if (READS_WHOLE[tok].test(text.slice(pos, pos + len))) out.push(len);
  }
  return out;
}

/** Each of `toks`' slices of `text`, as the regex dayjs builds matches them,
 *  or undefined where it doesn't. Read by backtracking as that regex does,
 *  but each token at each position once: adjacent tokens of more than one
 *  width (hhhh…, MMMMMMMM…) split a date in exponentially many ways. */
function matchTokens(toks: string[], text: string): string[] | undefined {
  const failed = new Set<number>();
  const lens: number[] = [];
  const read = (i: number, pos: number): boolean => {
    if (i === toks.length) return pos === text.length;
    const key = i * (text.length + 1) + pos;
    if (failed.has(key)) return false;
    for (const len of tokenLengths(toks[i], text, pos)) {
      lens[i] = len;
      if (read(i + 1, pos + len)) return true;
    }
    failed.add(key);
    return false;
  };
  if (!read(0, 0)) return undefined;
  const out: string[] = [];
  let pos = 0;
  for (let i = 0; i < toks.length; i++) {
    out.push(text.slice(pos, pos + lens[i]));
    pos += lens[i];
  }
  return out;
}

/** `text` read in `format` strictly, as dayjs(text, format, true) does: a
 *  wall-clock time, or undefined where it isn't one or doesn't write back
 *  as `text`. Fields the format leaves out come from `now`, as dayjs takes
 *  them from today. */
export function parseDate(text: string, format: string, now: number): number | undefined {
  if (format === 'X' || format === 'x') {
    if (!/^(?:0|-?[1-9]\d*)$/.test(text)) return undefined;
    const t = Number(text) * (format === 'X' ? 1000 : 1);
    return Math.abs(t) <= MAX_TIME ? t : undefined;
  }
  if (text.length > MAX_DATE_TEXT) return undefined;
  const toks = tokens(format);
  if (toks.length > MAX_FORMAT_TOKENS) return undefined;
  const slices = matchTokens(toks, text);
  if (!slices) return undefined;
  const today = new Date(now);
  let year: number | undefined, month: number | undefined, date: number | undefined, doy: number | undefined;
  let hours = 0, minutes = 0, seconds = 0, ms = 0, afternoon: boolean | undefined, zone: string | undefined;
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (tok.startsWith('[')) continue;
    const v = slices[i];
    const n = Number(v);
    switch (tok) {
      case 'Q': month = (n - 1) * 3 + 1; break;
      case 'YYYY': year = n; break;
      case 'YY': year = n + (n > 68 ? 1900 : 2000); break;
      case 'MMMM': case 'MMM': {
        const i = (tok === 'MMMM' ? MONTHS : MONTHS.map(x => x.slice(0, 3))).indexOf(v);
        if (i < 0) return undefined;
        month = i + 1;
        break;
      }
      case 'MM': case 'M': month = n; break;
      case 'Do': date = Number(/\d+/.exec(v)?.[0] ?? NaN); break;
      case 'DDDD': case 'DDD': doy = n; break;
      case 'DD': case 'D': date = n; break;
      case 'HH': case 'H': case 'hh': case 'h': hours = n; break;
      case 'mm': case 'm': minutes = n; break;
      case 'ss': case 's': seconds = n; break;
      case 'SSS': ms = n; break;
      case 'SS': ms = n * 10; break;
      case 'S': ms = n * 100; break;
      case 'A': afternoon = v === 'PM'; break;
      case 'a': afternoon = v === 'pm'; break;
      case 'ZZ': case 'Z': zone = v; break;
    }
  }
  if (afternoon !== undefined) {
    if (afternoon && hours < 12) hours += 12;
    else if (!afternoon && hours === 12) hours = 0;
  }
  // As dayjs: a day of today's where no year or month is given, else the
  // 1st; today's month unless a year alone is given
  const y = year ?? today.getUTCFullYear();
  const mo = year !== undefined && month === undefined ? 0 : month !== undefined && month > 0 ? month - 1 : today.getUTCMonth();
  const d = date ?? (doy !== undefined ? doy : year === undefined && month === undefined ? today.getUTCDate() : 1);
  const t = utc(y, doy !== undefined && date === undefined ? 0 : mo, d, hours, minutes, seconds, ms);
  if (!Number.isFinite(t) || Math.abs(t) > MAX_TIME) return undefined;
  // Strict: what it writes back as is what was read
  if (toks.map(tok => formatToken(tok, t, zone)).join('') !== text) return undefined;
  if (zone && zone !== 'Z') {
    const z = /([+-])(\d\d):?(\d\d)?/.exec(zone)!;
    return t - (z[1] === '+' ? 1 : -1) * (Number(z[2]) * 60 + Number(z[3] ?? 0)) * 60_000;
  }
  return t;
}

/** A date as JavaScript's Date reads one in a format of its own: an ISO
 *  8601 date, with a time and an offset or not, years -10000 to 10000, or
 *  YYYY/MM/DD.
 *  Mermaid falls back to this where the dateFormat doesn't read a start. */
export function parseIsoDate(text: string): number | undefined {
  // YYYY/MM/DD, or YYYY/M/D, which Date reads as a local date
  const slash = /^(\d{4})\/(\d\d?)\/(\d\d?)$/.exec(text);
  if (slash) {
    const [y, mo, d] = [Number(slash[1]), Number(slash[2]), Number(slash[3])];
    const t = utc(y, mo - 1, d);
    return mo >= 1 && mo <= 12 && new Date(t).getUTCDate() === d ? t : undefined;
  }
  const m = /^([+-]\d{6}|\d{4})(?:-(\d\d)(?:-(\d\d))?)?(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,3})\d*)?)?)?(Z|[+-]\d\d:?\d\d)?$/.exec(text);
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = [Number(m[1]), Number(m[2] ?? 1), Number(m[3] ?? 1), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)];
  const ms = Number((m[7] ?? '0').padEnd(3, '0'));
  if (y < -10000 || y > 10000 || mo < 1 || mo > 12 || d < 1 || h > 24 || mi > 59 || s > 59) return undefined;
  let t = utc(y, mo - 1, d, h, mi, s, ms);
  if (new Date(t).getUTCDate() !== d && h < 24) return undefined;
  if (m[8] && m[8] !== 'Z') {
    const z = /([+-])(\d\d):?(\d\d)/.exec(m[8])!;
    t -= (z[1] === '+' ? 1 : -1) * (Number(z[2]) * 60 + Number(z[3])) * 60_000;
  }
  return t;
}

export type DurationUnit = 'ms' | 's' | 'm' | 'h' | 'd' | 'w' | 'M' | 'y';

/** A duration as Mermaid reads one: a number, decimals allowed, and a unit */
export function parseDuration(text: string): { value: number; unit: DurationUnit } | undefined {
  const m = /^(\d+(?:\.\d+)?)([Mdhmswy]|ms)$/.exec(text.trim());
  return m ? { value: Number.parseFloat(m[1]), unit: m[2] as DurationUnit } : undefined;
}

/** `t` plus `value` `unit`s, as dayjs adds them: days and weeks rounded
 *  to whole days, months and years to whole ones by the calendar (the day
 *  kept where the month has it, else its last); `t` itself where the sum
 *  is no time a Date holds */
export function addDuration(t: number, value: number, unit: DurationUnit): number {
  let out: number;
  switch (unit) {
    case 'ms': out = t + value; break;
    case 's': out = t + value * 1000; break;
    case 'm': out = t + value * 60_000; break;
    case 'h': out = t + value * 3_600_000; break;
    case 'd': out = t + Math.round(value) * DAY; break;
    case 'w': out = t + Math.round(7 * value) * DAY; break;
    case 'M': case 'y': {
      const d = new Date(t);
      const day = d.getUTCDate();
      d.setUTCDate(1);
      if (unit === 'M') d.setUTCMonth(d.getUTCMonth() + Math.trunc(value));
      else d.setUTCFullYear(d.getUTCFullYear() + Math.trunc(value));
      const m = d.getUTCMonth();
      const lastDay = m === 1 && isLeap(d.getUTCFullYear()) ? 29 : DAYS_IN_MONTH[m];
      d.setUTCDate(Math.min(day, lastDay));
      out = d.getTime();
      break;
    }
  }
  out = Math.trunc(out);
  return Number.isFinite(out) && Math.abs(out) <= MAX_TIME ? out : t;
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** The start of `t`'s day */
export function startOfDay(t: number): number {
  return Math.floor(t / DAY) * DAY;
}

/** The day of the week of `t`, 0 Sunday to 6 Saturday */
export function weekdayOf(t: number): number {
  return new Date(t).getUTCDay();
}

export const DAY_MS = DAY;
export const DAY_NAMES = DAYS;
