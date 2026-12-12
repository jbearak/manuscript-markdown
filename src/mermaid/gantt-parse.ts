// Mermaid Gantt chart source (`gantt`) read into its settings, sections
// and tasks, each task's start and end worked out as Mermaid's ganttDb
// does: dates read in the dateFormat (strictly, else as an ISO date), a
// start after the latest end of other tasks or the end of the one before,
// an end at a date, after a duration, or until the earliest start of
// others, references ahead resolved as their dates become known, and a task's end
// pushed past the excluded days it spans. A reference to no task starts or
// ends today, as Mermaid's do. Interaction (click, call, href) and
// accessibility lines are read and dropped; config in the front matter
// that changes what is drawn (displayMode, topAxis, axisFormat,
// tickInterval, a title) is honored. Anything else is an error, with its
// line.

import { wallClockNow } from './clock';
import { yamlScalar } from '../yaml-scalar';
import { decodeLabel, MermaidError } from './common';
import { addDuration, DAY_MS, DAY_NAMES, formatDate, parseDate, parseDuration, parseIsoDate, startOfDay, weekdayOf } from './gantt-dates';
import type { TickUnit, Weekday } from './time-scale';

export interface GanttTask {
  name: string;
  id: string;
  /** Its section's index in the chart's sections, or -1 before any */
  section: number;
  /** Its row from the top, or -1 for a vert, which takes none */
  row: number;
  start: number;
  end: number;
  /** Where its bar is drawn to, where that's short of its end: before the
   *  excluded days it ends on */
  renderEnd?: number;
  done: boolean;
  active: boolean;
  crit: boolean;
  milestone: boolean;
  vert: boolean;
  line: number;
}

export interface GanttChart {
  title?: string;
  dateFormat: string;
  axisFormat?: string;
  tickInterval?: { every: number; unit: TickUnit };
  weekday: Weekday;
  weekend: 'friday' | 'saturday';
  excludes: string[];
  includes: string[];
  inclusiveEndDates: boolean;
  topAxis: boolean;
  /** '' for the default marker, 'off' for none, or a style */
  todayMarker: string;
  compact: boolean;
  sections: string[];
  tasks: GanttTask[];
  /** The current time, as a wall-clock time */
  now: number;
}

/** The most tasks a chart may have, and the most days its tasks' excluded
 *  days may take to work out, so a hostile chart can't freeze the preview */
export const MAX_TASKS = 500;
export const MAX_DAY_CHECKS = 200_000;

const TAGS = ['active', 'done', 'crit', 'milestone', 'vert'] as const;
type Tag = typeof TAGS[number];
const TICK_INTERVAL = /^([1-9]\d*)(millisecond|second|minute|hour|day|week|month)$/;

interface RawTask {
  name: string;
  line: number;
  id: string;
  section: number;
  tags: Set<Tag>;
  /** Undefined where it starts at the end of the task before */
  startText?: string;
  endText: string;
  prev: number;
  start?: number;
  end?: number;
  renderEnd?: number;
}

/** The settings a front matter's YAML gives a Gantt chart: displayMode
 *  and title at the top, and those under config: gantt: */
function frontMatterSettings(yaml: string | undefined): { top: Map<string, string>; gantt: Map<string, string> } {
  const top = new Map<string, string>(), gantt = new Map<string, string>();
  const stack: Array<{ indent: number; key: string }> = [];
  for (const line of (yaml ?? '').split('\n')) {
    // The value after one blank, to the end: a pattern for blanks, the
    // value and blanks to the end would try each split of a long run of
    // blanks
    const m = /^(\s*)([A-Za-z_][\w-]*)\s*:(?:\s([\s\S]*))?$/.exec(line);
    if (!m) continue;
    const indent = m[1].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const path = stack.map(s => s.key).join('.');
    // A scalar as YAML reads it on its line: quoted, or to a comment
    const value = yamlScalar(m[3] ?? '') ?? '';
    if (path === '') top.set(m[2], value);
    else if (path === 'config.gantt') gantt.set(m[2], value);
    stack.push({ indent, key: m[2] });
  }
  return { top, gantt };
}

/** Lowercase words of an excludes or includes line, added to `into` */
function mergeTokens(into: Set<string>, text: string): void {
  for (const t of text.toLowerCase().split(/[\s,]+/)) if (t) into.add(t);
}

export function parseGantt(source: string, firstLine = 1, frontMatter?: string): GanttChart {
  const fm = frontMatterSettings(frontMatter);
  const chart: GanttChart = {
    dateFormat: 'YYYY-MM-DD', weekday: 'sunday', weekend: 'saturday', excludes: [], includes: [],
    inclusiveEndDates: false, topAxis: fm.gantt.get('topAxis') === 'true', todayMarker: '',
    compact: fm.top.get('displayMode') === 'compact' || fm.gantt.get('displayMode') === 'compact',
    sections: [], tasks: [], now: wallClockNow(),
  };
  let axisFormat: string | undefined, tickInterval: string | undefined;
  const excludes = new Set<string>(), includes = new Set<string>();
  const raws: RawTask[] = [];
  let autoIds = 0;
  let inAccDescr = false;
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  lines[0] = lines[0].replace(/^\s*gantt\b/i, '');
  lines.forEach((raw, i) => {
    const line = firstLine + i;
    const text = raw.trim();
    if (inAccDescr) { if (text.includes('}')) inAccDescr = false; return; }
    if (text === '' || text.startsWith('%%')) return;
    let m: RegExpExecArray | null;
    const rest = (s: string) => { if (s.trim()) throw new MermaidError('Unexpected "' + s.trim() + '"', line); };
    if (/^accDescr\s*\{/i.test(text)) { inAccDescr = !text.includes('}'); return; }
    if (/^(accTitle|accDescr)\s*:/i.test(text) || /^click\s/i.test(text) || /^accDescription\s/i.test(text)) return;
    if ((m = /^(dateFormat|axisFormat|tickInterval|includes|excludes)\s+([^#;]+)(.*)$/i.exec(text))) {
      rest(m[3]);
      const value = m[2].trim();
      switch (m[1].toLowerCase()) {
        case 'dateformat': chart.dateFormat = value; break;
        case 'axisformat': axisFormat = value; break;
        case 'tickinterval': tickInterval = value; break;
        case 'includes': mergeTokens(includes, value); break;
        case 'excludes': mergeTokens(excludes, value); break;
      }
      return;
    }
    if ((m = /^todayMarker\s+([^;]+)(.*)$/i.exec(text))) { rest(m[2]); chart.todayMarker = m[1].trim(); return; }
    if ((m = /^title\s+(.+)$/i.exec(text))) { chart.title = decodeLabel(m[1].trim()).replace(/\n/g, ' '); return; }
    if ((m = /^section\s+(.+)$/i.exec(text))) { chart.sections.push(decodeLabel(m[1].trim())); return; }
    if (/^inclusiveEndDates$/i.test(text)) { chart.inclusiveEndDates = true; return; }
    if (/^topAxis$/i.test(text)) { chart.topAxis = true; return; }
    if ((m = /^weekday\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.exec(text))) { chart.weekday = m[1].toLowerCase() as Weekday; return; }
    if ((m = /^weekend\s+(friday|saturday)$/i.exec(text))) { chart.weekend = m[1].toLowerCase() as 'friday' | 'saturday'; return; }
    if ((m = /^([^:]+):([^#;]*)(.*)$/.exec(text)) && m[2] !== '') {
      rest(m[3]);
      if (raws.length >= MAX_TASKS) throw new MermaidError('Too many tasks to draw (more than ' + MAX_TASKS + ')', line);
      const items = m[2].split(',');
      const tags = new Set<Tag>();
      for (let found = true; found;) {
        found = false;
        for (const tag of TAGS) if (items.length && items[0].trim() === tag) { tags.add(tag); items.shift(); found = true; }
      }
      if (items.length === 0) throw new MermaidError('A task needs a date or a duration', line);
      if (items.length > 3) throw new MermaidError('A task has at most an id, a start and an end', line);
      const data = items.map(s => s.trim());
      raws.push({
        name: decodeLabel(m[1].trim()).replace(/\n/g, ' '), line, tags,
        id: data.length === 3 ? data[0] : 'task' + ++autoIds,
        section: chart.sections.length - 1,
        startText: data.length > 1 ? data[data.length - 2] : undefined,
        endText: data[data.length - 1],
        prev: raws.length - 1,
      });
      return;
    }
    throw new MermaidError('Unexpected "' + text + '"', line);
  });
  if (inAccDescr) throw new MermaidError('accDescr { has no }', firstLine + lines.length - 1);

  if (!chart.title && fm.top.get('title')) chart.title = fm.top.get('title');
  axisFormat ??= fm.gantt.get('axisFormat') || undefined;
  if (axisFormat) chart.axisFormat = axisFormat;
  const interval = TICK_INTERVAL.exec(tickInterval ?? fm.gantt.get('tickInterval') ?? '');
  if (interval) chart.tickInterval = { every: Number(interval[1]), unit: interval[2] as TickUnit };

  chart.excludes = [...excludes];
  chart.includes = [...includes];
  resolveDates(chart, raws);
  const plain = raws.filter(r => !r.tags.has('vert'));
  const rows = new Map<RawTask, number>();
  if (chart.compact) {
    // Mermaid's compact rows: each section's tasks by start, each on the
    // first row of the section's that's free by then
    let offset = 0;
    const bySection = new Map<number, RawTask[]>();
    for (const r of plain) {
      const list = bySection.get(r.section);
      if (list) list.push(r);
      else bySection.set(r.section, [r]);
    }
    for (const tasks of bySection.values()) {
      const order = new Map(tasks.map((r, k) => [r, k]));
      const sorted = [...tasks].sort((a, b) => a.start! - b.start! || order.get(a)! - order.get(b)!);
      // Each row's last task: where it ends, and whether it's an instant,
      // whose marker takes room where it is, so nothing at that time
      // shares the row, nor an instant at the end of a task
      const free: Array<{ end: number; instant: boolean }> = [];
      for (const r of sorted) {
        const instant = r.end === r.start;
        let j = free.findIndex(f => r.start! > f.end || (r.start === f.end && !f.instant && !instant));
        if (j < 0) j = free.length;
        free[j] = { end: r.end!, instant };
        rows.set(r, offset + j);
      }
      offset += free.length;
    }
  } else {
    plain.forEach((r, k) => rows.set(r, k));
  }
  chart.tasks = raws.map(r => ({
    name: r.name, id: r.id, section: r.section, row: rows.get(r) ?? -1, start: r.start!, end: r.end!,
    ...(r.renderEnd !== undefined ? { renderEnd: r.renderEnd } : {}),
    done: r.tags.has('done'), active: r.tags.has('active'), crit: r.tags.has('crit'), milestone: r.tags.has('milestone'), vert: r.tags.has('vert'),
    line: r.line,
  }));
  return chart;
}

// Index the calendar once per pass, both when scheduling tasks and when
// shading the chart. A list of individual dates otherwise costs a scan
// for every day of every task.
export function excludedDays(chart: GanttChart): (t: number) => boolean {
  const excludes = new Set(chart.excludes), includes = new Set(chart.includes);
  const names = DAY_NAMES.map(day => day.toLowerCase());
  const dated = includes.size > 0 || chart.excludes.some(x => x !== 'weekends' && !names.includes(x));
  const weekend = chart.weekend === 'friday' ? [5, 6] : [6, 0];
  return t => {
    if (dated) {
      const dateOnly = formatDate(t, 'YYYY-MM-DD');
      const formatted = chart.dateFormat === 'YYYY-MM-DD' ? dateOnly : formatDate(t, chart.dateFormat).toLowerCase();
      if (includes.has(formatted) || includes.has(dateOnly)) return false;
      if (excludes.has(formatted) || excludes.has(dateOnly)) return true;
    }
    const dow = weekdayOf(t);
    return excludes.has(names[dow]) || excludes.has('weekends') && weekend.includes(dow);
  };
}

/** Each task's start and end, including references to tasks written later */
function resolveDates(chart: GanttChart, raws: RawTask[]): void {
  const byId = new Map<string, number>();
  raws.forEach((r, i) => byId.set(r.id, i));
  const today = startOfDay(chart.now);
  const format = chart.dateFormat.trim();
  const isExcluded = excludedDays(chart);
  let checks = 0;

  // A start can be known while the end still waits on another task.
  // Retry each phase only once, when the last date it needs is known.
  const ready = [...raws];
  const waiting = { start: new Map<RawTask, RawTask[]>(), end: new Map<RawTask, RawTask[]>() };
  const remaining = new Map<RawTask, number>();
  const waitFor = (task: RawTask, dependencies: RawTask[], date: 'start' | 'end') => {
    let count = 0;
    for (const dependency of dependencies) {
      if (dependency[date] !== undefined) continue;
      const list = waiting[date].get(dependency);
      if (list) list.push(task);
      else waiting[date].set(dependency, [task]);
      count++;
    }
    if (count) remaining.set(task, count);
    return count > 0;
  };
  const resolved = (task: RawTask, date: 'start' | 'end') => {
    for (const other of waiting[date].get(task) ?? []) {
      const left = remaining.get(other)! - 1;
      remaining.set(other, left);
      if (!left) ready.push(other);
    }
    waiting[date].delete(task);
  };

  /** The tasks `text` names after `keyword`, or undefined where it names none */
  const refs = (keyword: string, text: string): RawTask[] | undefined => {
    const m = new RegExp('^' + keyword + '\\s+([\\w -]+)').exec(text);
    if (!m) return undefined;
    return m[1].split(' ').filter(id => id !== '').map(id => byId.get(id)).filter(i => i !== undefined).map(i => raws[i]);
  };

  const startOf = (r: RawTask): number | undefined => {
    if (r.startText === undefined) {
      if (r.prev < 0) throw new MermaidError('The first task needs a start date', r.line);
      const previous = raws[r.prev];
      waitFor(r, [previous], 'end');
      return previous.end;
    }
    const text = r.startText;
    if ((format === 'x' || format === 'X') && /^\d+$/.test(text)) {
      // Milliseconds, whichever the format, as Mermaid reads a start
      if (Number(text) > 8.64e15) throw new MermaidError('Invalid date: ' + text, r.line);
      return Number(text);
    }
    const after = refs('after', text);
    if (after) {
      if (after.length === 0) return today;
      if (waitFor(r, after, 'end')) return undefined;
      return after.reduce((latest, x) => Math.max(latest, x.end!), -Infinity);
    }
    const t = parseDate(text, format, chart.now) ?? parseIsoDate(text);
    if (t === undefined) throw new MermaidError('Invalid date: ' + text, r.line);
    return t;
  };

  const endOf = (r: RawTask, start: number): number | undefined => {
    const text = r.endText;
    const until = refs('until', text);
    if (until) {
      if (until.length === 0) return today;
      if (waitFor(r, until, 'start')) return undefined;
      return until.reduce((earliest, x) => Math.min(earliest, x.start!), Infinity);
    }
    const date = parseDate(text, format, chart.now);
    if (date !== undefined) return chart.inclusiveEndDates ? addDuration(date, 1, 'd') : date;
    const duration = parseDuration(text);
    return duration ? addDuration(start, duration.value, duration.unit) : start;
  };

  /** The end pushed a day past each excluded day the task spans, and where
   *  its bar is drawn to, as Mermaid's fixTaskDates works them out */
  const skipExcluded = (r: RawTask, start: number, end: number): [number, number | undefined] => {
    let day = start + DAY_MS, invalid = false, renderEnd: number | undefined;
    const latest = end + 10_000 * DAY_MS;
    while (day <= end) {
      if (++checks > MAX_DAY_CHECKS) throw new MermaidError('Too many days to check against excludes', r.line);
      if (!invalid) renderEnd = end;
      invalid = isExcluded(day);
      if (invalid) {
        end += DAY_MS;
        if (end > latest) throw new MermaidError('No day in 10,000 after "' + r.name + '" is one excludes leaves', r.line);
      }
      day += DAY_MS;
    }
    return [end, renderEnd];
  };

  for (const r of ready) {
    if (r.start === undefined) {
      r.start = startOf(r);
      if (r.start === undefined) continue;
      resolved(r, 'start');
    }
    const end = endOf(r, r.start);
    if (end === undefined) continue;
    const manual = parseDate(r.endText, 'YYYY-MM-DD', chart.now) !== undefined;
    [r.end, r.renderEnd] = chart.excludes.length && !manual ? skipExcluded(r, r.start, end) : [end, undefined];
    resolved(r, 'end');
  }
  const stuck = raws.find(r => r.end === undefined);
  if (!stuck) return;
  throw new MermaidError('Can\'t work out when "' + stuck.name + '" starts or ends: its after or until leads back to it', stuck.line);
}
