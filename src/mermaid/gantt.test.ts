import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import { withClock } from './clock';
import { formatDate, parseDate } from './gantt-dates';
import { MAX_TASKS, parseGantt, type GanttChart } from './gantt-parse';
import { renderGantt } from './gantt-render';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';
import { formatTime, intervalTicks, timeTicks, utc } from './time-scale';

const G = THEME.gantt;
/** A wall-clock time as the renderer holds it: its fields read as UTC */
const t = (s: string) => Date.parse(s.length === 10 ? s + 'T00:00Z' : s + 'Z');
/** 10:30 on 6 December 2026, local time, as every test's "now" */
const NOW = () => new Date(2026, 11, 6, 10, 30);
const parse = (body: string, frontMatter?: string): GanttChart => withClock(NOW, () => parseGantt('gantt\n' + body, 1, frontMatter));
const scene = (body: string, frontMatter?: string): Scene => withClock(NOW, () => renderGantt(parseGantt('gantt\n' + body, 1, frontMatter)));
const task = (chart: GanttChart, name: string) => chart.tasks.find(x => x.name === name)!;
const span = (chart: GanttChart, name: string) => { const x = task(chart, name); return [new Date(x.start).toISOString().slice(0, 16), new Date(x.end).toISOString().slice(0, 16)]; };
const error = (body: string) => { const r = withClock(NOW, () => renderMermaid('gantt\n' + body)); return r.ok ? '' : r.error; };
const texts = (s: Scene) => s.shapes.filter((x): x is Extract<Shape, { kind: 'text' }> => x.kind === 'text');
const rects = (s: Scene, fill: string) => s.shapes.filter((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect' && x.paint.fill === fill);

describe('Gantt dates: dateFormat, as dayjs reads it strictly', () => {
  const now = t('2026-12-06T10:30');
  it('reads each token of the docs\' table', () => {
    expect(parseDate('2014-01-06', 'YYYY-MM-DD', now)).toBe(t('2014-01-06'));
    expect(parseDate('14', 'YY', now)).toBe(t('2014-01-01'));
    expect(parseDate('70', 'YY', now)).toBe(t('1970-01-01'));
    expect(parseDate('2020-3', 'YYYY-Q', now)).toBe(t('2020-07-01'));
    expect(parseDate('Jan 1st, 2014', 'MMM Do, YYYY', now)).toBe(t('2014-01-01'));
    expect(parseDate('February 22nd 2014', 'MMMM Do YYYY', now)).toBe(t('2014-02-22'));
    expect(parseDate('2014-032', 'YYYY-DDDD', now)).toBe(t('2014-02-01'));
    expect(parseDate('1410715640', 'X', now)).toBe(1410715640000);
    expect(parseDate('1410715640579', 'x', now)).toBe(1410715640579);
    expect(parseDate('1:30 pm', 'h:mm a', now)).toBe(t('2026-12-06T13:30'));
    expect(parseDate('12:05 AM', 'hh:mm A', now)).toBe(t('2026-12-06T00:05'));
    expect(parseDate('2014-01-01 10:00:00.250', 'YYYY-MM-DD HH:mm:ss.SSS', now)).toBe(t('2014-01-01T10:00:00.250'));
    expect(parseDate('2014-01-01 10:00:00.2', 'YYYY-MM-DD HH:mm:ss.S', now)).toBe(t('2014-01-01T10:00:00.200'));
    expect(parseDate('2014-01-01T10:00+02:00', 'YYYY-MM-DDTHH:mmZ', now)).toBe(t('2014-01-01T08:00'));
    expect(parseDate('2014-01-01T10:00-0130', 'YYYY-MM-DDTHH:mmZZ', now)).toBe(t('2014-01-01T11:30'));
  });

  it('reads a day of the year in its own year, leap or not', () => {
    expect(parseDate('2014-061', 'YYYY-DDDD', now)).toBe(t('2014-03-02'));
    expect(parseDate('2016-061', 'YYYY-DDDD', now)).toBe(t('2016-03-01'));
    expect(parseDate('0050-061', 'YYYY-DDDD', now)).toBe(utc(50, 2, 2));
  });

  it('takes the fields a format leaves out from today, as dayjs does', () => {
    expect(parseDate('17:49', 'HH:mm', now)).toBe(t('2026-12-06T17:49'));
    expect(parseDate('5', 'D', now)).toBe(t('2026-12-05'));
    expect(parseDate('1999', 'YYYY', now)).toBe(t('1999-01-01'));
  });

  it('refuses what doesn\'t read back as written', () => {
    expect(parseDate('2014-1-06', 'YYYY-MM-DD', now)).toBeUndefined();
    expect(parseDate('30-02-2014', 'DD-MM-YYYY', now)).toBeUndefined();
    expect(parseDate('05', 'D', now)).toBeUndefined();
    expect(parseDate('Jan 1th, 2014', 'MMM Do, YYYY', now)).toBeUndefined();
    expect(parseDate('1410715640.5', 'X', now)).toBeUndefined();
    expect(parseDate('3d', 'YYYY-MM-DD', now)).toBeUndefined();
  });

  it('backtracks between tokens of more than one width, as dayjs\'s regex does', () => {
    // The first match is taken, as the regex takes it, and then checked
    expect(parseDate('930', 'Hmm', now)).toBeUndefined();
    expect(parseDate('9:30', 'H:mm', now)).toBe(t('2026-12-06T09:30'));
    expect(parseDate('1230', 'Hmm', now)).toBe(t('2026-12-06T12:30'));
    expect(parseDate('March 5th 2024', 'MMMM Do YYYY', now)).toBe(t('2024-03-05'));
    expect(parseDate('2024-03-05T09:30+05:30', 'YYYY-MM-DDTHH:mmZ', now)).toBe(t('2024-03-05T04:00'));
  });

  it('reads a date in time linear in its splits, not one per way of splitting it', () => {
    // Each way of splitting 54 digits into 36 fields of one or two digits
    // was tried, which took 69 s, and words split by MMMM grew as fast
    const start = performance.now();
    expect(parseDate('1'.repeat(54) + 'x', 'hh'.repeat(36), now)).toBeUndefined();
    expect(parseDate('a'.repeat(99) + '-', 'MMMM'.repeat(16), now)).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('writes a date in a dateFormat, as excludes compares them', () => {
    expect(formatDate(t('2025-02-10T09:05'), 'DD-MM-YYYY')).toBe('10-02-2025');
    expect(formatDate(t('2025-02-10T15:05'), 'dddd h:mm a [at] Do MMM')).toBe('Monday 3:05 pm at 10th Feb');
  });
});

describe('Gantt axis: d3\'s ticks and time format', () => {
  it('picks d3\'s automatic interval for about ten ticks', () => {
    const iso = (ts: number[]) => ts.map(x => new Date(x).toISOString().slice(0, 16));
    // 50 days: weeks, on Sundays
    expect(iso(timeTicks(t('2014-01-01'), t('2014-02-20')))).toEqual(['2014-01-05T00:00', '2014-01-12T00:00', '2014-01-19T00:00', '2014-01-26T00:00', '2014-02-02T00:00', '2014-02-09T00:00', '2014-02-16T00:00']);
    // 23 minutes: every five
    expect(iso(timeTicks(t('2026-12-06T17:49'), t('2026-12-06T18:12')))).toEqual(['2026-12-06T17:50', '2026-12-06T17:55', '2026-12-06T18:00', '2026-12-06T18:05', '2026-12-06T18:10']);
    // Two years: quarters
    expect(iso(timeTicks(t('2020-01-01'), t('2021-12-31'))).map(s => s.slice(5, 7))).toEqual(['01', '04', '07', '10', '01', '04', '07', '10']);
    // 35 years: every fifth year, the end included
    expect(iso(timeTicks(t('1900-01-01'), t('1935-01-01'))).map(s => s.slice(0, 4))).toEqual(['1900', '1905', '1910', '1915', '1920', '1925', '1930', '1935']);
    // 71 seconds from the epoch: every five
    expect(timeTicks(0, 71000)).toEqual(Array.from({ length: 15 }, (_, i) => i * 5000));
  });

  it('ticks at a tickInterval, weeks from its weekday', () => {
    expect(intervalTicks(t('2024-01-01'), t('2024-01-04'), 1, 'day', 'sunday')).toEqual([t('2024-01-01'), t('2024-01-02'), t('2024-01-03'), t('2024-01-04')]);
    expect(intervalTicks(t('2024-01-01'), t('2024-01-31'), 1, 'week', 'monday')).toEqual([t('2024-01-01'), t('2024-01-08'), t('2024-01-15'), t('2024-01-22'), t('2024-01-29')]);
    expect(intervalTicks(t('2024-01-01'), t('2024-01-31'), 1, 'week', 'sunday')).toEqual([t('2024-01-07'), t('2024-01-14'), t('2024-01-21'), t('2024-01-28')]);
    expect(intervalTicks(t('2024-01-01'), t('2024-12-31'), 4, 'month', 'sunday')).toEqual([t('2024-01-01'), t('2024-05-01'), t('2024-09-01')]);
    expect(intervalTicks(t('2024-01-01T10:00'), t('2024-01-01T10:00:01'), 250, 'millisecond', 'sunday')).toHaveLength(5);
  });

  it('makes no ticks of an interval whose times it can\'t find', () => {
    expect(intervalTicks(t('2024-01-01'), t('2024-03-01'), 20000, 'week', 'sunday')).toBeUndefined();
  });

  it('makes no ticks of an interval with more than it draws', () => {
    expect(intervalTicks(t('2024-01-01T00:00'), t('2024-01-01T10:00'), 59, 'second', 'sunday')).toBeUndefined();
  });

  it('formats as d3-time-format does, in its en-US locale', () => {
    const d = t('2014-01-05T13:07:09.045');
    expect(formatTime(d, '%Y-%m-%d %H:%M:%S.%L')).toBe('2014-01-05 13:07:09.045');
    expect(formatTime(d, '%a %A %b %B [%e] %I %p %j %U %W %V %u %w %y %q %%')).toBe('Sun Sunday Jan January [ 5] 01 PM 005 01 00 01 7 0 14 1 %');
    expect(formatTime(d, '%-d/%_m/%0e')).toBe('5/ 1/05');
    expect(formatTime(d, '%c|%x|%X|%Z')).toBe('1/5/2014, 1:07:09 PM|1/5/2014|1:07:09 PM|+0000');
    expect(formatTime(71000, '%s %Q')).toBe('71 71000');
  });

  it('keeps a huge range\'s ticks few', () => {
    expect(timeTicks(t('0001-01-01'), t('9999-01-01')).length).toBeLessThan(25);
    expect(intervalTicks(t('1900-01-01'), t('2100-01-01'), 1, 'millisecond', 'sunday')).toBeUndefined();
  });
});

describe('Gantt charts: reading', () => {
  it('reads the settings, sections and tasks of the docs\' example', () => {
    const c = parse('    title A Gantt Diagram\n    dateFormat YYYY-MM-DD\n    section Section\n        A task          :a1, 2014-01-01, 30d\n        Another task    :after a1, 20d\n    section Another\n        Task in Another :2014-01-12, 12d\n        another task    :24d');
    expect(c.title).toBe('A Gantt Diagram');
    expect(c.sections).toEqual(['Section', 'Another']);
    expect(c.tasks.map(x => [x.name, x.id, x.section, x.row])).toEqual([['A task', 'a1', 0, 0], ['Another task', 'task1', 0, 1], ['Task in Another', 'task2', 1, 2], ['another task', 'task3', 1, 3]]);
    expect(span(c, 'Another task')).toEqual(['2014-01-31T00:00', '2014-02-20T00:00']);
    expect(span(c, 'another task')).toEqual(['2014-01-24T00:00', '2014-02-17T00:00']);
  });

  it('reads every row of the metadata table', () => {
    const c = parse([
      'dateFormat YYYY-MM-DD',
      'A :a, 2014-01-01, 2014-01-03', 'B :b, 2014-01-01, 2d', 'C :c, after a, 2014-01-09', 'D :d, after b, 1d',
      'E :e, 2014-01-01, until c', 'F :f, after a, until c', 'G :2014-01-02, 2014-01-04', 'H :2014-01-02, 1d',
      'I :after d, 2014-01-10', 'J :after d, 1d', 'K :2014-01-01, until d', 'L :after a, until d', 'M :2014-01-12', 'N :2d', 'O :until a',
    ].join('\n'));
    expect(c.tasks.map(x => x.name + ' ' + new Date(x.start).toISOString().slice(8, 10) + '-' + new Date(x.end).toISOString().slice(8, 10))).toEqual([
      'A 01-03', 'B 01-03', 'C 03-09', 'D 03-04', 'E 01-03', 'F 03-03', 'G 02-04', 'H 02-03',
      'I 04-10', 'J 04-05', 'K 01-03', 'L 03-03', 'M 03-12', 'N 12-14', 'O 14-01',
    ]);
  });

  it('starts after the latest of several tasks, and runs until the earliest, ahead or behind', () => {
    const c = parse('apple :a, 2017-07-20, 1w\nbanana :crit, b, 2017-07-23, 1d\ncherry :active, c, after b a, 1d\nkiwi   :d, 2017-07-20, until b c\nlate :until z\nzed :z, 2017-08-01, 1d');
    expect(span(c, 'cherry')).toEqual(['2017-07-27T00:00', '2017-07-28T00:00']);
    expect(span(c, 'kiwi')).toEqual(['2017-07-20T00:00', '2017-07-23T00:00']);
    expect(span(c, 'late')).toEqual(['2017-07-23T00:00', '2017-08-01T00:00']);
    expect(task(c, 'banana')).toMatchObject({ crit: true, done: false });
    expect(task(c, 'cherry')).toMatchObject({ active: true });
  });

  it('lets until use a start worked out while that task\'s end waits on others', () => {
    const c = parse('A :a, 2014-01-01, until b\nB :b, 2014-01-05, until c\nBuffer :buf, after a, 2d\nC :c, after buf, 1d');
    expect(span(c, 'A')).toEqual(['2014-01-01T00:00', '2014-01-05T00:00']);
    expect(span(c, 'Buffer')).toEqual(['2014-01-05T00:00', '2014-01-07T00:00']);
    expect(span(c, 'B')).toEqual(['2014-01-05T00:00', '2014-01-07T00:00']);
    expect(span(c, 'C')).toEqual(['2014-01-07T00:00', '2014-01-08T00:00']);
  });

  it('reads tags in any order before the dates, and every duration unit, with decimals', () => {
    const c = parse('dateFormat YYYY-MM-DDTHH:mm\nA :crit, done, milestone, a, 2014-01-31T00:00, 1M\nB :vert, 2016-02-29T00:00, 1y\nC :2014-01-01T00:00, 1.5d\nD :2014-01-01T00:00, 1.5w\nE :2014-01-01T00:00, 1.5h\nF :2014-01-01T00:00, 30m\nG :2014-01-01T00:00, 30s\nH :2014-01-01T00:00, 500ms\nI :2014-01-01T00:00, 1.5M\nJ :2014-01-01T00:00, 3dX');
    expect(task(c, 'A')).toMatchObject({ crit: true, done: true, milestone: true, id: 'a', end: t('2014-02-28') });
    expect(task(c, 'B')).toMatchObject({ vert: true, end: t('2017-02-28') });
    expect(c.tasks.slice(2).map(x => x.end - x.start)).toEqual([2 * 864e5, 11 * 864e5, 90 * 6e4, 30 * 6e4, 30e3, 500, t('2014-02-01') - t('2014-01-01'), 0]);
  });

  it('resolves dates without reparsing every waiting task for each forward reference', () => {
    const time = (n: number) => {
      // The first half run until the last task in a chain written in reverse.
      const source = 'gantt\n' + Array.from({ length: n }, (_, i) => 'Task ' + i + ' :a' + i + ', '
        + (i < n / 2 ? '2026-01-01, until a' + n / 2 : (i === n - 1 ? '2026-01-01' : 'after a' + (i + 1)) + ', 1d')).join('\n');
      const chart = parseGantt(source);
      expect(chart.tasks[0].end).toBe(t('2026-01-01') + (n / 2 - 1) * 864e5);
      return fastestRun(() => parseGantt(source), 5);
    };
    expect(growthOverSixteenfold(time, 30)).toBeLessThan(GROWTH_LIMIT);
  });

  it('looks up excluded dates without scanning the calendar for each day of each task', () => {
    const time = (n: number) => {
      const dates = Array.from({ length: n }, (_, i) => new Date(Date.UTC(2025, 0, 1 + 3 * i)).toISOString().slice(0, 10));
      const tasks = Array.from({ length: 8 }, (_, i) => 'Task ' + i + ' : 2025-01-01, ' + n + 'd');
      const source = 'gantt\nexcludes ' + dates.join(',') + '\n' + tasks.join('\n');
      return fastestRun(() => parseGantt(source));
    };
    expect(growthOverSixteenfold(time, 128)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  it('extends a task past excluded days, and draws it to before them where it ends on them', () => {
    const c = parse('dateFormat YYYY-MM-DD\nexcludes weekends\nexcludes 2014-01-21\nDone :done, des1, 2014-01-06, 2014-01-08\nActive :active, des2, 2014-01-09, 3d\nFuture :des3, after des2, 5d\nShort :2014-01-09, 2d');
    expect(span(c, 'Done')).toEqual(['2014-01-06T00:00', '2014-01-08T00:00']);
    expect(span(c, 'Active')).toEqual(['2014-01-09T00:00', '2014-01-14T00:00']);
    // 15, 16, 17, 20 and (past the 21st) 22
    expect(span(c, 'Future')).toEqual(['2014-01-14T00:00', '2014-01-22T00:00']);
    expect(task(c, 'Short')).toMatchObject({ end: t('2014-01-13'), renderEnd: t('2014-01-11') });
    expect(c.excludes).toEqual(['weekends', '2014-01-21']);
  });

  it('reads a Friday-Saturday weekend, weekday names, dates in the dateFormat, and includes', () => {
    const c = parse('dateFormat DD-MM-YYYY\nweekend friday\nexcludes weekends, monday\nexcludes 14-01-2014\nincludes 2014-01-11\nA :a, 08-01-2014, 5d');
    // Wed 8: 9 Thu, 10 Fri (out), 11 Sat (in), 12 Sun, 13 Mon (out), 14 Tue (out), 15
    expect(span(c, 'A')).toEqual(['2014-01-08T00:00', '2014-01-16T00:00']);
    expect(c.weekend).toBe('friday');
    expect(c.includes).toEqual(['2014-01-11']);
  });

  it('adds a day to an end date with inclusiveEndDates', () => {
    expect(span(parse('inclusiveEndDates\nA :2014-01-01, 2014-01-03'), 'A')).toEqual(['2014-01-01T00:00', '2014-01-04T00:00']);
  });

  it('reads time-only and timestamp dates, as mermaid does', () => {
    const c = parse('dateFormat HH:mm\naxisFormat %H:%M\nInitial milestone : milestone, m1, 17:49, 2m\nTask A : 10m');
    expect(span(c, 'Initial milestone')).toEqual(['2026-12-06T17:49', '2026-12-06T17:51']);
    expect(span(c, 'Task A')).toEqual(['2026-12-06T17:51', '2026-12-06T18:01']);
    // A start of digits alone is milliseconds, an end seconds
    const x = parse('dateFormat X\naxisFormat %s\nsection Issue19062\n71   : 0, 71');
    expect([x.tasks[0].start, x.tasks[0].end]).toEqual([0, 71000]);
  });

  it('reads a start the dateFormat doesn\'t as an ISO date, or as YYYY/MM/DD, as Date does', () => {
    const c = parse('dateFormat DD-MM-YYYY\nA :2014-01-06T09:30, 1d\nB :2014/01/06, 1d\nC :2014/1/7, 1d');
    expect(span(c, 'A')).toEqual(['2014-01-06T09:30', '2014-01-07T09:30']);
    expect(span(c, 'B')).toEqual(['2014-01-06T00:00', '2014-01-07T00:00']);
    expect(span(c, 'C')).toEqual(['2014-01-07T00:00', '2014-01-08T00:00']);
    expect(error('  A :2014/13/01, 1d')).toBe('Invalid date: 2014/13/01 (line 2)');
    expect(error('  A :2014/02/30, 1d')).toBe('Invalid date: 2014/02/30 (line 2)');
  });

  it('numbers tasks without ids task1, task2, … even past an id written so, the later one named by it, as mermaid', () => {
    const c = parse('A :task1, 2014-01-01, 1d\nB :2014-01-05, 1d\nC :after task1, 1d');
    expect(c.tasks.map(x => x.id)).toEqual(['task1', 'task1', 'task2']);
    expect(span(c, 'C')).toEqual(['2014-01-06T00:00', '2014-01-07T00:00']);
  });

  it('starts after an unknown task today, as mermaid does', () => {
    expect(span(parse('A :after nothing, 1d'), 'A')).toEqual(['2026-12-06T00:00', '2026-12-07T00:00']);
  });

  it('reads the axis settings, today\'s marker, and drops interaction and accessibility lines', () => {
    const c = parse([
      'axisFormat %d/%m', 'tickInterval 2week', 'weekday monday', 'topAxis', 'todayMarker stroke-width:5px,stroke:#0f0,opacity:0.5',
      'accTitle: Plan', 'accDescr: A plan', 'accDescr {', 'over', 'lines', '}', '%% a comment',
      'Visit :active, cl1, 2014-01-07, 3d', 'click cl1 href "https://mermaidjs.github.io/"', 'click cl1 call printArguments("test1", "test2", test3)', 'click cl1 call printTask()',
    ].join('\n'));
    expect(c).toMatchObject({ axisFormat: '%d/%m', tickInterval: { every: 2, unit: 'week' }, weekday: 'monday', topAxis: true, todayMarker: 'stroke-width:5px,stroke:#0f0,opacity:0.5' });
    expect(c.tasks).toHaveLength(1);
    expect(parse('todayMarker off\nA :2014-01-01, 1d').todayMarker).toBe('off');
    // An interval mermaid's pattern doesn't read is no interval, as there
    expect(parse('tickInterval 1decade\nA :2014-01-01, 1d').tickInterval).toBeUndefined();
  });

  it('reads front matter with long runs of blanks in linear time', () => {
    const body = 'section S\nA task :a1, 2014-01-01, 30d';
    const time = (n: number) => {
      const t = performance.now();
      parse(body, 'config:\n  gantt:\n    displayMode:' + ' '.repeat(n) + 'x\u2028y');
      parse(body, 'title:' + ' '.repeat(n) + 'x\u2029y');
      return performance.now() - t;
    };
    time(1000);
    const small = time(12_000), large = time(48_000);
    // Four times the length: about four times the time where it's linear
    expect(large).toBeLessThan(8 * small + 20);
    expect(parse(body, 'config:\n  gantt:\n    displayMode:   compact   # yes').compact).toBe(true);
  }, 30000);

  it('reads compact mode from the front matter, at the top or under config: gantt:', () => {
    const body = 'section Section\nA task :a1, 2014-01-01, 30d\nAnother task :a2, 2014-01-20, 25d\nAnother one :a3, 2014-02-10, 20d';
    for (const fm of ['displayMode: compact', 'title: x\nconfig:\n  gantt:\n    displayMode: compact\n    topAxis: true']) {
      const c = parse(body, fm);
      expect(c.compact).toBe(true);
      expect(c.tasks.map(x => x.row)).toEqual([0, 1, 0]);
    }
    expect(parse(body, 'config:\n  gantt:\n    topAxis: true').topAxis).toBe(true);
    expect(parse(body).tasks.map(x => x.row)).toEqual([0, 1, 2]);
    // The front matter's title, where the chart has none
    expect(parse(body, 'title: From YAML').title).toBe('From YAML');
    expect(parse('title Own\n' + body, 'title: From YAML').title).toBe('Own');
    const r = withClock(NOW, () => renderMermaid('---\ndisplayMode: compact\n---\ngantt\n' + body));
    expect(r.ok).toBe(true);
  });

  it('reads a quoted front-matter value, a # in it no comment', () => {
    const body = 'A :2014-01-01, 1d';
    expect(parse(body, 'title: "Release #1"').title).toBe('Release #1');
    expect(parse(body, "title: 'It''s #2' # a comment").title).toBe("It's #2");
    expect(parse(body, 'title: Plan # a comment').title).toBe('Plan');
    expect(parse(body, 'config:\n  gantt:\n    displayMode: "compact"').compact).toBe(true);
  });

  it('gives coincident milestones in compact mode rows of their own', () => {
    const c = parse('A :a, 2014-01-01, 10d\nM1 :milestone, 2014-01-05, 0d\nM2 :milestone, 2014-01-05, 0d\nB :2014-01-05, 2d', 'displayMode: compact');
    const row = (name: string) => task(c, name).row;
    expect(new Set([row('A'), row('M1'), row('M2'), row('B')]).size).toBe(4);
    // A task that starts where another ends still shares its row
    const d = parse('A :a, 2014-01-01, 2d\nB :after a, 2d', 'displayMode: compact');
    expect(task(d, 'B').row).toBe(task(d, 'A').row);
  });

  it('reads keywords in any case, and a section name with a colon', () => {
    const c = parse('DateFormat YYYY-MM-DD\nSECTION Phase: one\nA :2014-01-01, 1d');
    expect(c.sections).toEqual(['Phase: one']);
  });

  it('works out a task once, so long tasks with excludes and a forward reference stay in budget', () => {
    const body = 'excludes weekends\nF :after z, 1d\n' + Array.from({ length: 40 }, (_, i) => 'T' + i + ' :2014-01-01, 3000d').join('\n') + '\nZ :z, 2014-01-01, 1d';
    expect(error(body)).toBe('');
  });

  it('keeps passing while a pass works out something new, and calls only a stalled one a cycle', () => {
    const body = Array.from({ length: 11 }, (_, i) => 'T' + (i + 1) + ' :t' + (i + 1) + ', after t' + (i + 2) + ', 1d').join('\n') + '\nT12 :t12, 2014-01-01, 1d';
    expect(span(parse(body), 'T1')).toEqual(['2014-01-12T00:00', '2014-01-13T00:00']);
    expect(error('  A :a, after b, 1d\n  B :b, after a, 1d')).toContain('leads back to it');
  });

  it('says what it can\'t read, and on which line', () => {
    expect(error('  A : 2014-13-45, 1d')).toBe('Invalid date: 2014-13-45 (line 2)');
    expect(error('  A : 2014-01-01, 1d\n  what is this')).toBe('Unexpected "what is this" (line 3)');
    expect(error('  A : 1d')).toContain('(line 2)');
    expect(error('  A : milestone')).toContain('(line 2)');
    expect(error('  A : a, 2014-01-01, 1d, 2d')).toContain('(line 2)');
    expect(error('  A : 2014-01-01, 1d # note')).toContain('(line 2)');
    expect(error('  A :a, after b, 1d\n  B :b, after a, 1d')).toContain('(line 2)');
    expect(error('  dateFormat YYYY-MM-DD\n')).toBe('Empty diagram');
    expect(error('  dateFormat x\n  A : 99999999999999999999, 1d')).toContain('Invalid date');
    expect(error(Array.from({ length: MAX_TASKS + 1 }, () => '  T :2014-01-01, 1d').join('\n'))).toContain('Too many tasks');
    expect(error('  excludes weekends\n' + Array.from({ length: 60 }, (_, i) => '  T' + i + ' :2014-01-01, 3000d').join('\n'))).toContain('Too many');
  });

  it('never throws, on any text', () => {
    fc.assert(fc.property(fc.string({ maxLength: 200 }), body => {
      const r = withClock(NOW, () => renderMermaid('gantt\n' + body));
      expect(typeof r.ok).toBe('boolean');
    }), { numRuns: 300 });
    const piece = fc.constantFrom('A', 'b', ':', ',', ' ', '\n', 'after ', 'until ', 'a', '2014-01-01', '1d', '3w', '0.5M', '12h', 'milestone', 'vert', 'crit', 'done', 'active',
      'section S', 'excludes weekends', 'dateFormat X', 'dateFormat HH:mm', 'inclusiveEndDates', 'tickInterval 1day', 'todayMarker off', '17:49', '9999-12-31', '0', '%%', ';', '#');
    fc.assert(fc.property(fc.array(piece, { maxLength: 40 }), parts => {
      const r = withClock(NOW, () => renderMermaid('gantt\n' + parts.join('')));
      expect(typeof r.ok).toBe('boolean');
    }), { numRuns: 500 });
  });
});

describe('Gantt charts: drawing', () => {
  const doc = 'title A Gantt Diagram\ndateFormat YYYY-MM-DD\nsection Section\nA task :a1, 2014-01-01, 30d\nAnother task :after a1, 20d\nsection Another\nTask in Another :2014-01-12, 12d\nanother task :24d';

  it('is as wide as a 6.5-inch column, its section names in a column of their own left of the bars', () => {
    const s = scene(doc);
    expect(s.width).toBe(G.width);
    const bars = rects(s, G.taskFill);
    expect(bars).toHaveLength(4);
    const plotLeft = Math.min(...bars.map(b => b.x));
    for (const name of ['Section', 'Another']) {
      const label = texts(s).find(x => x.lines[0] === name)!;
      expect(label.anchor).toBe('start');
      expect(label.x + textWidth(name, label.size)).toBeLessThan(plotLeft);
    }
    // A long name is wrapped, not run into the bars
    const long = scene('section A section with a name much longer than the column is wide\nA :2014-01-01, 3d');
    expect(texts(long).find(x => x.lines[0].startsWith('A section'))!.lines.length).toBeGreaterThan(1);
  });

  it('breaks a section name too long for the column, so the bars keep their room', () => {
    const name = '研究'.repeat(25);
    const s = scene('section ' + name + '\nA :2014-01-01, 3d\nB :2014-01-02, 3d');
    const label = texts(s).find(x => x.lines.join('') === name)!;
    expect(label.lines.length).toBeGreaterThan(1);
    for (const l of label.lines) expect(G.sectionPadX + textWidth(l, label.size)).toBeLessThanOrEqual(G.sectionMaxWidth);
    const bars = rects(s, G.taskFill);
    expect(Math.min(...bars.map(b => b.x))).toBeGreaterThanOrEqual(G.sectionMaxWidth - G.sectionPadX);
    expect(Math.max(...bars.map(b => b.x + b.w)) - Math.min(...bars.map(b => b.x))).toBeGreaterThan(300);
  });

  it('draws a band across the width for each section, alternating its color', () => {
    const s = scene(doc);
    const bands = s.shapes.filter((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect' && x.w === s.width);
    expect(bands.map(b => b.paint.fill)).toEqual([G.sectionFills[0], G.sectionFills[0], G.sectionFills[1], G.sectionFills[1]]);
    for (let i = 1; i < bands.length; i++) expect(bands[i].y).toBeCloseTo(bands[i - 1].y + bands[i - 1].h, 5);
  });

  it('makes a section\'s rows tall enough for its wrapped name', () => {
    const long = 'with a name that runs on for long enough to need four lines in the column at the left of the chart, and a few words more to be sure';
    const s = scene('section First ' + long + '\nA :2014-01-01, 3d\nsection Second ' + long + '\nB :2014-01-02, 3d');
    const bands = s.shapes.filter((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect' && x.w === s.width);
    for (const [k, name] of ['First', 'Second'].entries()) {
      const label = texts(s).find(x => x.lines[0].startsWith(name))!;
      expect(label.lines.length).toBeGreaterThanOrEqual(4);
      expect(label.y - label.lines.length * label.lineHeight / 2).toBeGreaterThanOrEqual(bands[k].y);
      expect(label.y + label.lines.length * label.lineHeight / 2).toBeLessThanOrEqual(bands[k].y + bands[k].h);
      // Its bar in the middle of the band
      const bar = rects(s, G.taskFill)[k];
      expect(bar.y + bar.h / 2).toBeCloseTo(bands[k].y + bands[k].h / 2, 5);
    }
  });

  it('puts a task\'s text in its bar where it fits, else right of it, else left', () => {
    const s = scene('dateFormat YYYY-MM-DD\nA long task that fits :2014-01-01, 60d\nShort one :2014-01-01, 1d\nLate short one :2014-03-01, 1d');
    const bar = (i: number) => rects(s, G.taskFill)[i];
    const label = (name: string) => texts(s).find(x => x.lines[0] === name)!;
    expect(label('A long task that fits')).toMatchObject({ anchor: 'middle', color: G.taskTextColor });
    expect(label('Short one').anchor).toBe('start');
    expect(label('Short one').x).toBeGreaterThan(bar(1).x + bar(1).w);
    expect(label('Late short one').anchor).toBe('end');
    expect(label('Late short one').x).toBeLessThan(bar(2).x);
    expect(label('Late short one').color).toBe(G.outsideTextColor);
  });

  it('keeps a name outside its bar off the next bar on its row, or draws it over the bars', () => {
    const indexOf = (s: Scene, name: string) => s.shapes.findIndex(x => x.kind === 'text' && x.lines[0] === name);
    // Room on neither side: drawn after every bar, so none hides it
    const s = scene('section S\nShort one :2014-01-01, 1d\nLong :2014-01-02, 59d', 'displayMode: compact');
    const bars = rects(s, G.taskFill);
    expect(bars[0].y).toBe(bars[1].y);
    expect(indexOf(s, 'Short one')).toBeGreaterThan(s.shapes.indexOf(bars[1]));
    // Room on the left: there, clear of the next bar
    const t2 = scene('section S\nEarly :2014-01-01, 1d\nShort one :2014-01-20, 1d\nLong :2014-01-21, 40d', 'displayMode: compact');
    const short = rects(t2, G.taskFill)[1];
    const label = texts(t2).find(x => x.lines[0] === 'Short one')!;
    expect(label.anchor).toBe('end');
    expect(label.x).toBeLessThan(short.x);
  });

  it('colors done, active and critical tasks as mermaid\'s classes do', () => {
    const s = scene('A :done, 2014-01-01, 30d\nB :active, 30d\nC :crit, 30d\nD :crit, done, 30d\nE :crit, active, 30d');
    const bars = s.shapes.filter((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect' && x.h === G.barHeight);
    expect(bars.map(b => [b.paint.fill, b.paint.stroke])).toEqual([
      [G.doneFill, G.doneStroke], [G.activeFill, G.activeStroke], [G.critFill, G.critStroke], [G.doneFill, G.critStroke], [G.activeFill, G.critStroke],
    ]);
  });

  it('draws a milestone as a diamond at its start and half its duration, and a vert as a line across', () => {
    const s = scene('dateFormat YYYY-MM-DD\nA :a, 2014-01-01, 10d\nM :milestone, 2014-01-05, 2d\nDeadline :vert, 2014-01-08, 0d');
    const bar = rects(s, G.taskFill)[0];
    const diamond = s.shapes.find((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon')!;
    expect(diamond.points).toHaveLength(4);
    const cx = (Math.min(...diamond.points.map(p => p[0])) + Math.max(...diamond.points.map(p => p[0]))) / 2;
    expect(Math.abs(cx - (bar.x + bar.w / 2))).toBeLessThanOrEqual(1);
    expect(texts(s).find(x => x.lines[0] === 'M')!.italic).toBe(true);
    const vert = rects(s, G.vertColor)[0];
    expect(vert.h).toBeGreaterThan(2 * G.rowHeight);
    expect(Math.abs(vert.x + vert.w / 2 - (bar.x + 0.7 * bar.w))).toBeLessThanOrEqual(1.5);
    // A vert takes no row
    expect(rects(s, G.sectionFills[0])).toHaveLength(2);
    expect(texts(s).some(x => x.lines[0] === 'Deadline' && x.color === G.vertColor)).toBe(true);
  });

  it('shades excluded days', () => {
    const s = scene('dateFormat YYYY-MM-DD\nexcludes weekends\nA :2014-01-06, 10d');
    // Two weekends in the 6th to the 20th
    expect(rects(s, G.excludeFill)).toHaveLength(2);
    expect(rects(scene('A :2014-01-06, 10d'), G.excludeFill)).toHaveLength(0);
  });

  it('labels the axis at d3\'s ticks, at the top too with topAxis', () => {
    const labels = (s: Scene) => texts(s).filter(x => x.size === G.axisFontSize).map(x => x.lines[0]);
    expect(labels(scene(doc))).toEqual(['2014-01-05', '2014-01-12', '2014-01-19', '2014-01-26', '2014-02-02', '2014-02-09', '2014-02-16']);
    expect(labels(scene('topAxis\naxisFormat %d %b\n' + doc))).toHaveLength(14);
    expect(labels(scene('tickInterval 1week\nweekday monday\n' + doc))[0]).toBe('2014-01-06');
    expect(labels(scene('dateFormat X\naxisFormat %s\n71 : 0, 71'))).toEqual(Array.from({ length: 15 }, (_, i) => String(i * 5)));
  });

  it('keeps the axis\'s dates apart, with fewer of d3\'s ticks where ten don\'t fit', () => {
    for (const body of ['A :2014-01-06, 22d', 'A :2014-01-01, 365d', 'dateFormat HH:mm\nA :17:49, 23m', 'axisFormat %A %e %B\nA :2014-01-01, 120d']) {
      const labels = texts(scene(body)).filter(x => x.size === G.axisFontSize).map(x => ({ x0: x.x - textWidth(x.lines[0], x.size) / 2, x1: x.x + textWidth(x.lines[0], x.size) / 2 }));
      expect(labels.length, body).toBeGreaterThan(1);
      for (let i = 1; i < labels.length; i++) expect(labels[i].x0, body).toBeGreaterThan(labels[i - 1].x1);
    }
  });

  it('keeps a tickInterval\'s grid lines, and labels only as many as fit', () => {
    const s = scene('tickInterval 1day\nA :2014-01-01, 30d');
    const grid = s.shapes.filter(x => x.kind === 'line' && x.paint.stroke === G.gridColor);
    expect(grid).toHaveLength(31);
    const labels = texts(s).filter(x => x.size === G.axisFontSize).map(x => ({ x0: x.x - textWidth(x.lines[0], x.size) / 2, x1: x.x + textWidth(x.lines[0], x.size) / 2, text: x.lines[0] }));
    expect(labels.length).toBeGreaterThan(3);
    expect(labels[0].text).toBe('2014-01-01');
    for (let i = 1; i < labels.length; i++) expect(labels[i].x0).toBeGreaterThan(labels[i - 1].x1);
  });

  it('marks today, where it\'s in the chart, unless todayMarker is off, in todayMarker\'s style', () => {
    const today = (s: Scene) => s.shapes.filter((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line' && x.x1 === x.x2 && x.paint.strokeWidth !== G.gridWidth);
    const chart = 'A :2026-11-20, 30d';
    expect(today(scene(chart))).toHaveLength(1);
    expect(today(scene(chart))[0].paint.stroke).toBe(G.todayColor);
    expect(today(scene('todayMarker off\n' + chart))).toHaveLength(0);
    expect(today(scene('A :2014-01-01, 30d'))).toHaveLength(0);
    expect(today(scene('todayMarker stroke-width:5px,stroke:#0f0,opacity:0.5\n' + chart))[0].paint).toMatchObject({ stroke: '#80ff80', strokeWidth: 5 });
    expect(today(scene('todayMarker stroke:rgb(0, 0, 255),stroke-dasharray:4 2\n' + chart))[0].paint).toMatchObject({ stroke: '#0000ff', dash: [4, 2] });
    // Nothing to see: no marker
    for (const style of ['opacity:0', 'OPACITY:0', 'opacity:0.5,opacity:0', 'stroke:none', 'stroke-width:0', 'stroke:transparent']) expect(today(scene('todayMarker ' + style + '\n' + chart)), style).toHaveLength(0);
  });

  it('puts compact mode\'s tasks side by side, one band a row', () => {
    const s = scene('section Section\nA task :a1, 2014-01-01, 30d\nAnother task :a2, 2014-01-20, 25d\nAnother one :a3, 2014-02-10, 20d', 'displayMode: compact');
    expect(s.shapes.filter(x => x.kind === 'rect' && x.w === s.width)).toHaveLength(2);
    const [a, , c] = rects(s, G.taskFill);
    expect(a.y).toBe(c.y);
  });

  it('keeps everything inside the picture, and draws the same every time', () => {
    for (const body of [doc, 'topAxis\n' + doc, 'dateFormat HH:mm\naxisFormat %H:%M\nInitial vert : vert, v1, 17:30, 2m\nTask A : 3m\nTask B : 8m\nFinal vert : vert, v2, 17:58, 4m',
      'A task with a long name at the end :2014-01-01, 30d\nAnother :2014-01-30, 1d\nM :milestone, 2014-01-31, 0d',
      // Words wider than the picture: a title's, a task's and a vert's
      'title ' + '研究'.repeat(40) + '\nA :2014-01-01, 3d', '名'.repeat(80) + ' :2014-01-01, 3d\nB :2014-01-02, 3d',
      'A :2014-01-01, 3d\n' + 'v'.repeat(150) + ' : vert, v1, 2014-01-02, 0d']) {
      const s = scene(body);
      for (const x of s.shapes) {
        if (x.kind === 'rect') { expect(x.x).toBeGreaterThanOrEqual(-0.01); expect(x.x + x.w).toBeLessThanOrEqual(s.width + 0.01); expect(x.y + x.h).toBeLessThanOrEqual(s.height + 0.01); }
        if (x.kind === 'text') {
          const w = Math.max(...x.lines.map(l => textWidth(l, x.size, x.bold)));
          const left = x.anchor === 'start' ? x.x : x.anchor === 'middle' ? x.x - w / 2 : x.x - w;
          expect(left, body + ' ' + x.lines[0]).toBeGreaterThanOrEqual(-0.01);
          expect(left + w, body + ' ' + x.lines[0]).toBeLessThanOrEqual(s.width + 0.01);
          expect(x.y + x.lines.length * x.lineHeight / 2).toBeLessThanOrEqual(s.height + 0.01);
        }
      }
      expect(JSON.stringify(scene(body))).toBe(JSON.stringify(s));
    }
  });

  it('breaks a title word wider than the picture, and cuts short a task\'s or vert\'s name wider than it', () => {
    const title = '研究'.repeat(40);
    expect(texts(scene('title ' + title + '\nA :2014-01-01, 3d')).find(x => x.bold)!.lines.join('')).toBe(title);
    const name = texts(scene('名'.repeat(80) + ' :2014-01-01, 3d')).find(x => x.lines[0].startsWith('名'))!.lines[0];
    expect(name.endsWith('…') && name.length < 80).toBe(true);
    const vert = texts(scene('A :2014-01-01, 3d\n' + 'v'.repeat(150) + ' : vert, v1, 2014-01-02, 0d')).find(x => x.lines[0].startsWith('vvv'))!.lines[0];
    expect(vert.endsWith('…') && vert.length < 150).toBe(true);
  });

  it('rasterizes', () => {
    const png = sceneToPng(scene(doc), 1);
    expect(png.length).toBeGreaterThan(1000);
  });
});
