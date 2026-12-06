// A time axis, as d3's time scale draws one: where its ticks go, chosen
// as d3 chooses them for about ten (or at a given interval), and how each
// is written, by d3-time-format's directives in its en-US locale. Times
// are wall-clock times in ms (a date and time's fields read as UTC), so
// there are no time zones or daylight saving here: a day is always 24
// hours, and months and years go by the calendar.

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR, WEEK = 7 * DAY;
const MONTH = 30 * DAY, YEAR = 365 * DAY;

/** The most ticks a given interval may make: past these, d3's own choice */
export const MAX_TICKS = 1000;

/** A run of times, as d3-time's intervals: the latest at or before a time,
 *  and a time stepped by some of them */
interface Interval {
  floor(t: number): number;
  offset(t: number, n: number): number;
}

/** `t` in ms as a Date, with years before 100 left as they are */
function at(t: number): Date {
  return new Date(t);
}

/** A wall-clock time of these fields, overflowing days and months carried
 *  in year `y`'s own calendar, years 0 to 99 included (which Date.UTC
 *  takes as 1900 to 1999: made 400 years on, the same calendar, and back) */
export function utc(y: number, mo = 0, d = 1, h = 0, mi = 0, s = 0, ms = 0): number {
  const short = y >= 0 && y < 100;
  const date = new Date(Date.UTC(short ? y + 400 : y, mo, d, h, mi, s, ms));
  if (short) date.setUTCFullYear(date.getUTCFullYear() - 400);
  return date.getTime();
}

const fixed = (size: number): Interval => ({
  floor: t => Math.floor(t / size) * size,
  offset: (t, n) => t + n * size,
});

const millisecond = fixed(1), second = fixed(SECOND), minute = fixed(MINUTE), hour = fixed(HOUR), day = fixed(DAY);

/** Weeks from `weekday` (0 Sunday to 6 Saturday) */
function weekFrom(weekday: number): Interval {
  return {
    floor: t => { const d = day.floor(t); return d - ((at(d).getUTCDay() + 7 - weekday) % 7) * DAY; },
    offset: (t, n) => t + n * WEEK,
  };
}

const month: Interval = {
  floor: t => { const d = at(t); return utc(d.getUTCFullYear(), d.getUTCMonth()); },
  offset: (t, n) => { const d = at(t); d.setUTCMonth(d.getUTCMonth() + n); return d.getTime(); },
};

const year: Interval = {
  floor: t => utc(at(t).getUTCFullYear()),
  offset: (t, n) => { const d = at(t); d.setUTCFullYear(d.getUTCFullYear() + n); return d.getTime(); },
};

/** `interval`'s times that pass `test`, as d3's interval.filter, looked
 *  for over at most SEARCH of them: NaN where none passes there */
const SEARCH = 10000;
function filtered(interval: Interval, test: (t: number) => boolean): Interval {
  return {
    floor: t => {
      let f = interval.floor(t);
      for (let i = 0; !test(f); i++) {
        if (i >= SEARCH) return NaN;
        f = interval.floor(f - 1);
      }
      return f;
    },
    offset: (t, n) => {
      for (; n > 0; n--) {
        t = interval.offset(t, 1);
        for (let i = 0; !test(t); i++) {
          if (i >= SEARCH) return NaN;
          t = interval.offset(t, 1);
        }
      }
      return t;
    },
  };
}

/** Every `k`th of `interval`, as d3's interval.every: those whose `field`
 *  is a multiple of k, or, without one, those a multiple of k from 1970 */
function every(interval: Interval, k: number, field?: (d: Date) => number): Interval | undefined {
  k = Math.floor(k);
  if (!Number.isFinite(k) || k <= 0) return undefined;
  if (k === 1) return interval;
  if (interval === millisecond) return fixed(k);
  if (interval === year) {
    return {
      floor: t => utc(Math.floor(at(t).getUTCFullYear() / k) * k),
      offset: (t, n) => year.offset(t, n * k),
    };
  }
  if (field) return filtered(interval, t => field(at(t)) % k === 0);
  // Weeks: every kth from the one 1970 starts in, worked out, not looked for
  const origin = interval.floor(0), step = k * WEEK;
  return {
    floor: t => origin + Math.floor((interval.floor(t) - origin) / step) * step,
    offset: (t, n) => t + n * step,
  };
}

/** The times of `interval` from `start` to `stop`, both included; none
 *  where there are more than MAX_TICKS or its times can't be found */
function range(interval: Interval, start: number, stop: number): number[] | undefined {
  const out: number[] = [];
  let t = interval.floor(interval.offset(interval.floor(start - 1), 1));
  while (t <= stop) {
    if (out.length >= MAX_TICKS) return undefined;
    out.push(t);
    const next = interval.floor(interval.offset(t, 1));
    if (Number.isNaN(next)) return undefined;
    if (!(next > t)) break;
    t = next;
  }
  return Number.isNaN(t) ? undefined : out;
}

const e10 = Math.sqrt(50), e5 = Math.sqrt(10), e2 = Math.sqrt(2);

/** d3-array's tickStep: a step of 1, 2 or 5 times a power of ten that
 *  divides start to stop into about `count` */
function tickStep(start: number, stop: number, count: number): number {
  const step = (stop - start) / Math.max(0, count);
  const power = Math.floor(Math.log10(step));
  const error = step / Math.pow(10, power);
  const factor = error >= e10 ? 10 : error >= e5 ? 5 : error >= e2 ? 2 : 1;
  return power < 0 ? 1 / (Math.pow(10, -power) / factor) : Math.pow(10, power) * factor;
}

const seconds = (d: Date) => d.getUTCSeconds(), minutes = (d: Date) => d.getUTCMinutes(), hours = (d: Date) => d.getUTCHours();
const dates = (d: Date) => d.getUTCDate() - 1, months = (d: Date) => d.getUTCMonth();

// d3's intervals for a time scale's ticks, each with its length
const TICK_INTERVALS: ReadonlyArray<readonly [Interval, number, ((d: Date) => number) | undefined, number]> = [
  [second, 1, seconds, SECOND], [second, 5, seconds, 5 * SECOND], [second, 15, seconds, 15 * SECOND], [second, 30, seconds, 30 * SECOND],
  [minute, 1, minutes, MINUTE], [minute, 5, minutes, 5 * MINUTE], [minute, 15, minutes, 15 * MINUTE], [minute, 30, minutes, 30 * MINUTE],
  [hour, 1, hours, HOUR], [hour, 3, hours, 3 * HOUR], [hour, 6, hours, 6 * HOUR], [hour, 12, hours, 12 * HOUR],
  [day, 1, dates, DAY], [day, 2, dates, 2 * DAY], [weekFrom(0), 1, undefined, WEEK],
  [month, 1, months, MONTH], [month, 3, months, 3 * MONTH], [year, 1, undefined, YEAR],
];

/** The ticks d3's time scale puts from `start` to `stop`, about `count` */
export function timeTicks(start: number, stop: number, count = 10): number[] {
  if (stop < start) [start, stop] = [stop, start];
  const target = (stop - start) / count;
  let i = TICK_INTERVALS.findIndex(x => x[3] > target);
  if (i < 0) i = TICK_INTERVALS.length;
  let interval: Interval | undefined;
  if (i === TICK_INTERVALS.length) interval = every(year, tickStep(start / YEAR, stop / YEAR, count));
  else if (i === 0) interval = every(millisecond, Math.max(tickStep(start, stop, count), 1));
  else {
    const [base, k, field] = TICK_INTERVALS[target / TICK_INTERVALS[i - 1][3] < TICK_INTERVALS[i][3] / target ? i - 1 : i];
    interval = every(base, k, field);
  }
  return (interval && range(interval, start, stop)) || [];
}

export type TickUnit = 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month';
export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
export type Weekday = typeof WEEKDAYS[number];

const UNIT_LENGTH: Record<TickUnit, number> = { millisecond: 1, second: SECOND, minute: MINUTE, hour: HOUR, day: DAY, week: WEEK, month: MONTH };

/** The ticks every `k` `unit`s from `start` to `stop`, weeks starting on
 *  `weekday`; undefined where there would be more than MAX_TICKS or none,
 *  for d3's own choice instead */
export function intervalTicks(start: number, stop: number, k: number, unit: TickUnit, weekday: Weekday): number[] | undefined {
  if (stop < start) [start, stop] = [stop, start];
  if ((stop - start) / (k * UNIT_LENGTH[unit]) > MAX_TICKS) return undefined;
  const interval = unit === 'millisecond' ? every(millisecond, k)
    : unit === 'second' ? every(second, k, seconds)
      : unit === 'minute' ? every(minute, k, minutes)
        : unit === 'hour' ? every(hour, k, hours)
          : unit === 'day' ? every(day, k, dates)
            : unit === 'week' ? every(weekFrom(WEEKDAYS.indexOf(weekday)), k)
              : every(month, k, months);
  const ticks = interval && range(interval, start, stop);
  return ticks && ticks.length ? ticks : undefined;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function pad(value: number, fill: string, width: number): string {
  const sign = value < 0 ? '-' : '';
  const s = String(Math.abs(value));
  return sign + (s.length < width ? fill.repeat(width - s.length) + s : s);
}

/** Weeks of `weekday` from the one at or before `a` to the one at or
 *  before `b`, as d3's interval.count */
function weeksBetween(weekday: number, a: number, b: number): number {
  const w = weekFrom(weekday);
  return Math.floor((w.floor(b) - w.floor(a)) / WEEK);
}

/** The Thursday of `t`'s ISO week */
function isoThursday(t: number): number {
  const thursday = weekFrom(4);
  const dow = at(t).getUTCDay();
  return dow >= 4 || dow === 0 ? thursday.floor(t) : thursday.floor(thursday.offset(thursday.floor(t - 1), 1));
}

const DIRECTIVES: Record<string, (t: number, d: Date, p: string) => string> = {
  a: (_, d) => DAY_NAMES[d.getUTCDay()].slice(0, 3),
  A: (_, d) => DAY_NAMES[d.getUTCDay()],
  b: (_, d) => MONTH_NAMES[d.getUTCMonth()].slice(0, 3),
  B: (_, d) => MONTH_NAMES[d.getUTCMonth()],
  c: t => formatTime(t, '%-m/%-d/%Y, %-I:%M:%S %p'),
  d: (_, d, p) => pad(d.getUTCDate(), p, 2),
  e: (_, d, p) => pad(d.getUTCDate(), p, 2),
  f: (_, d, p) => pad(d.getUTCMilliseconds() * 1000, p, 6),
  g: (t, _, p) => pad(at(isoThursday(t)).getUTCFullYear() % 100, p, 2),
  G: (t, _, p) => pad(at(isoThursday(t)).getUTCFullYear() % 10000, p, 4),
  H: (_, d, p) => pad(d.getUTCHours(), p, 2),
  I: (_, d, p) => pad(d.getUTCHours() % 12 || 12, p, 2),
  j: (t, d, p) => pad(1 + Math.round((day.floor(t) - utc(d.getUTCFullYear())) / DAY), p, 3),
  L: (_, d, p) => pad(d.getUTCMilliseconds(), p, 3),
  m: (_, d, p) => pad(d.getUTCMonth() + 1, p, 2),
  M: (_, d, p) => pad(d.getUTCMinutes(), p, 2),
  p: (_, d) => d.getUTCHours() >= 12 ? 'PM' : 'AM',
  q: (_, d) => String(1 + Math.floor(d.getUTCMonth() / 3)),
  Q: t => String(t),
  s: t => String(Math.floor(t / 1000)),
  S: (_, d, p) => pad(d.getUTCSeconds(), p, 2),
  u: (_, d) => String(d.getUTCDay() || 7),
  U: (t, d, p) => pad(weeksBetween(0, utc(d.getUTCFullYear()) - 1, t), p, 2),
  V: (t, _, p) => {
    const th = isoThursday(t);
    const jan1 = utc(at(th).getUTCFullYear());
    return pad(weeksBetween(4, jan1, th) + (at(jan1).getUTCDay() === 4 ? 1 : 0), p, 2);
  },
  w: (_, d) => String(d.getUTCDay()),
  W: (t, d, p) => pad(weeksBetween(1, utc(d.getUTCFullYear()) - 1, t), p, 2),
  x: t => formatTime(t, '%-m/%-d/%Y'),
  X: t => formatTime(t, '%-I:%M:%S %p'),
  y: (_, d, p) => pad(d.getUTCFullYear() % 100, p, 2),
  Y: (_, d, p) => pad(d.getUTCFullYear() % 10000, p, 4),
  // A wall-clock time has no zone: UTC's
  Z: () => '+0000',
  '%': () => '%',
};

const PADS: Record<string, string> = { '-': '', _: ' ', '0': '0' };

/** `t` written by a d3-time-format `specifier`, as %Y-%m-%d; a % before a
 *  letter that's no directive is dropped, as d3 drops it */
export function formatTime(t: number, specifier: string): string {
  const d = at(t);
  let out = '';
  for (let i = 0; i < specifier.length; i++) {
    const ch = specifier[i];
    if (ch !== '%' || i === specifier.length - 1) { out += ch; continue; }
    let c = specifier[++i];
    let p = PADS[c];
    if (p !== undefined && i < specifier.length - 1) c = specifier[++i];
    else p = c === 'e' ? ' ' : '0';
    const directive = DIRECTIVES[c];
    out += directive ? directive(t, d, p) : c;
  }
  return out;
}
