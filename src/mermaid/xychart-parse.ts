// Mermaid XY chart source (`xychart`, `xychart-beta`) read into its axes
// and plots, as Mermaid 12's xychart grammar and its database read it.
//
// The lexer is Mermaid's: rules tried in order, the first that matches
// wins, keywords in any case and (where they end in a letter) as whole
// words, and a stack of states (after `x-axis` or `y-axis`, after `line`
// or `bar`, inside brackets, inside strings) that a line break pops where
// the rule says so. So its quirks are Mermaid's too: unquoted words run
// together with no space between them (`title Sales Revenue` is
// "SalesRevenue"), a keyword can't be an unquoted category, and a comment
// takes the character before its %% with it.
//
// What the database does, in the order statements come: a plot read with
// no x-axis given yet sets the axis to run from 1 to its number of values
// (later plots leave it be); a plot is cut to the number of categories; a
// y range not given is widened to take each plot's values. A plot's
// points are its category's index on a band axis, or its place spread
// evenly across a numeric axis; a plot read before an x-axis of the other
// kind is placed on it as if read after it. Text is trimmed and its entity
// codes read.

import { decodeLabel, MermaidError } from './common';

export interface XYPoint {
  /** The category's index, on a band axis; the value along it, on a numeric one */
  x: number;
  value: number;
  /** A line's point's label */
  label?: string;
}

export interface XYSeries {
  type: 'line' | 'bar';
  /** The legend's name for it, '' where it has none */
  title: string;
  /** Which kind of x-axis its points were placed on */
  on: 'band' | 'linear';
  points: XYPoint[];
}

export type XAxis =
  | { kind: 'band'; title: string; categories: string[] }
  | { kind: 'linear'; title: string; min: number; max: number };

export interface XYChart {
  title?: string;
  horizontal: boolean;
  x: XAxis;
  /** min and max are ±Infinity where neither a range nor a plot set them */
  y: { title: string; min: number; max: number };
  /** In the order written; a plot's color is its place here */
  series: XYSeries[];
}

/** The most plots a chart may have */
export const MAX_SERIES = 100;
/** The most values a plot, or categories an axis, may have */
export const MAX_POINTS = 1000;

type State = 'INITIAL' | 'string' | 'md_string' | 'acc_title' | 'acc_descr' | 'acc_descr_multiline' | 'axis_data' | 'axis_band_data' | 'data' | 'data_inner';
// States whose rules are their own only; the rest take the unconditioned rules too
const EXCLUSIVE = new Set<State>(['string', 'md_string', 'acc_title', 'acc_descr', 'acc_descr_multiline']);

interface Token { type: string; text: string; pos: number; line: number }

type Action = { token?: string; push?: State; pop?: true };
interface Rule { re: RegExp; states?: State[]; action: Action }

const rule = (pattern: string, action: Action, states?: State[]): Rule => ({ re: new RegExp(pattern, 'iy'), action, states });
// Mermaid's lexer rules, in its order
const RULES: Rule[] = [
  rule('%%(?!\\{)[^\\n]*', {}),
  rule('[^}]%%[^\\n]*', {}),
  rule('\\r?\\n', { token: 'NEWLINE', pop: true }, ['axis_data']),
  rule('\\r?\\n', { token: 'NEWLINE', pop: true }, ['data']),
  rule('[\\n\\r]+', { token: 'NEWLINE' }),
  rule('%%[^\\n]*', {}),
  rule('title\\b', { token: 'TITLE' }),
  rule('accTitle\\s*:\\s*', { token: 'ACC_TITLE', push: 'acc_title' }),
  rule('[^\\n]*', { token: 'ACC_VALUE', pop: true }, ['acc_title']),
  rule('accDescr\\s*:\\s*', { token: 'ACC_DESCR', push: 'acc_descr' }),
  rule('[^\\n]*', { token: 'ACC_VALUE', pop: true }, ['acc_descr']),
  rule('accDescr\\s*\\{\\s*', { push: 'acc_descr_multiline' }),
  rule('\\}', { pop: true }, ['acc_descr_multiline']),
  rule('[^}]*', { token: 'ACC_DESCR_MULTILINE' }, ['acc_descr_multiline']),
  rule('xychart-beta\\b', { token: 'XYCHART' }),
  rule('xychart\\b', { token: 'XYCHART' }),
  rule('vertical|horizontal', { token: 'ORIENTATION' }),
  rule('x-axis\\b', { token: 'X_AXIS', push: 'axis_data' }),
  rule('y-axis\\b', { token: 'Y_AXIS', push: 'axis_data' }),
  rule('\\[', { token: '[', push: 'axis_band_data' }, ['axis_data']),
  rule('-->', { token: 'ARROW' }, ['axis_data']),
  rule('line\\b', { token: 'LINE', push: 'data' }),
  rule('bar\\b', { token: 'BAR', push: 'data' }),
  rule('\\[', { token: '[', push: 'data_inner' }, ['data']),
  rule('[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)', { token: 'NUMBER' }, ['axis_data', 'data_inner']),
  rule('\\]', { token: ']', pop: true }, ['data_inner', 'axis_band_data']),
  rule('"`', { push: 'md_string' }),
  rule('(?:(?!`")[^\\n])+', { token: 'MD_STR' }, ['md_string']),
  rule('`"', { pop: true }, ['md_string']),
  rule('"', { push: 'string' }),
  rule('"', { pop: true }, ['string']),
  rule('[^"]*', { token: 'STR' }, ['string']),
  rule('\\[', { token: '[' }),
  rule('\\]', { token: ']' }),
  rule('[A-Za-z]+', { token: 'WORD' }),
  rule(':', { token: ':' }),
  rule('\\+', { token: 'WORD' }),
  rule(',', { token: ',' }),
  rule('=', { token: 'WORD' }),
  rule('\\*', { token: 'WORD' }),
  rule('#', { token: 'WORD' }),
  rule('_', { token: 'WORD' }),
  rule('\\.', { token: 'WORD' }),
  rule('&', { token: 'WORD' }),
  rule('-', { token: 'WORD' }),
  rule('[0-9]+', { token: 'WORD' }),
  rule('\\s+', {}),
  rule(';', { token: 'NEWLINE' }),
];

/** The source's tokens, as Mermaid's lexer reads them; text an
 *  unquoted word may be made of is a WORD, and ; a NEWLINE */
function tokenize(src: string, firstLine: number): Token[] {
  const tokens: Token[] = [];
  // Each state, with where it was entered
  const stack: Array<{ state: State; pos: number; line: number }> = [{ state: 'INITIAL', pos: 0, line: firstLine }];
  let pos = 0, line = firstLine;
  const unexpected = (at: number, atLine: number): never => {
    const end = src.indexOf('\n', at);
    throw new MermaidError('Unexpected "' + src.slice(at, end < 0 ? undefined : end).trim() + '"', atLine);
  };
  while (pos < src.length) {
    const state = stack[stack.length - 1].state;
    let matched = false;
    for (const r of RULES) {
      if (r.states ? !r.states.includes(state) : EXCLUSIVE.has(state)) continue;
      r.re.lastIndex = pos;
      const m = r.re.exec(src);
      // An empty match only where it moves the lexer on, by its state
      if (!m || (m[0] === '' && !r.action.push && !r.action.pop)) continue;
      const { token, push, pop } = r.action;
      if (token) tokens.push({ type: token, text: m[0], pos, line });
      if (pop && stack.length > 1) stack.pop();
      if (push) stack.push({ state: push, pos, line });
      for (let i = pos; i < pos + m[0].length; i++) if (src.charCodeAt(i) === 10) line++;
      pos += m[0].length;
      matched = true;
      break;
    }
    if (!matched) unexpected(pos, line);
  }
  // At the end, Mermaid's lexer tries the state's rules once more on no
  // text: an accessibility line's value may be empty there, and an open
  // accDescr block or markdown string just ends; a string left open
  // gives a second, empty string, which no statement takes
  const last = stack[stack.length - 1];
  if (last.state === 'acc_title' || last.state === 'acc_descr') tokens.push({ type: 'ACC_VALUE', text: '', pos, line });
  else if (last.state === 'string') unexpected(last.pos, last.line);
  tokens.push({ type: 'EOF', text: '', pos: src.length, line });
  return tokens;
}

/** Text as drawn: trimmed, entity codes read, on one line */
function display(text: string, markdown: boolean): string {
  return decodeLabel(markdown ? '`' + text.trim() + '`' : text.trim()).replace(/\s*\n\s*/g, ' ').trim();
}

/** The XY chart `source` holds, its header on line `firstLine` */
export function parseXYChart(source: string, firstLine = 1): XYChart {
  const src = source.replace(/\r\n?/g, '\n');
  const tokens = tokenize(src, firstLine);
  let k = 0;
  const peek = () => tokens[k];
  const next = () => tokens[k++];
  const fail = (t: Token): never => {
    const end = src.indexOf('\n', t.pos);
    const rest = src.slice(t.pos, end < 0 ? undefined : end).trim();
    throw new MermaidError(rest ? 'Unexpected "' + rest + '"' : 'Unexpected end of line', t.line);
  };
  const expect = (type: string): Token => peek().type === type ? next() : fail(peek());

  /** A text: unquoted words run together, a string or a markdown string */
  const text = (): string | undefined => {
    const t = peek();
    if (t.type === 'STR' || t.type === 'MD_STR') { k++; return display(t.text, t.type === 'MD_STR'); }
    if (t.type !== 'WORD') return undefined;
    let s = '';
    while (peek().type === 'WORD') s += next().text;
    return display(s, false);
  };
  const number = (): number => {
    const t = expect('NUMBER');
    const n = Number(t.text);
    if (!Number.isFinite(n)) throw new MermaidError('Value too large to draw: ' + t.text.slice(0, 20) + '…', t.line);
    return n;
  };
  const range = (): [number, number] => {
    const min = number();
    expect('ARROW');
    return [min, number()];
  };

  const chart: XYChart = { horizontal: false, x: { kind: 'band', title: '', categories: [] }, y: { title: '', min: Infinity, max: -Infinity }, series: [] };
  let hasX = false, hasY = false;
  /** Each plot's values as written, before a band axis cut them */
  const written = new Map<XYSeries, Array<{ value: number; label?: string }>>();

  const addSeries = (type: 'line' | 'bar', title: string, at: Token) => {
    expect('[');
    const data: Array<{ value: number; label?: string }> = [];
    for (;;) {
      const value = number();
      const label = peek().type === 'STR' ? display(next().text, false) : undefined;
      data.push(label && type === 'line' ? { value, label } : { value });
      if (data.length > MAX_POINTS) throw new MermaidError('Too many values to draw (at most ' + MAX_POINTS + ')', at.line);
      if (peek().type !== ',') break;
      k++;
    }
    expect(']');
    if (chart.series.length >= MAX_SERIES) throw new MermaidError('Too many plots to draw (at most ' + MAX_SERIES + ')', at.line);
    if (!hasX) {
      const [min, max] = chart.x.kind === 'linear' ? [chart.x.min, chart.x.max] : [Infinity, -Infinity];
      chart.x = { kind: 'linear', title: chart.x.title, min: Math.min(min, 1), max: Math.max(max, data.length) };
      hasX = true;
    }
    const x = chart.x;
    const kept = x.kind === 'band' ? data.slice(0, x.categories.length) : data;
    if (!hasY && kept.length) {
      for (const d of kept) { chart.y.min = Math.min(chart.y.min, d.value); chart.y.max = Math.max(chart.y.max, d.value); }
    }
    const step = x.kind === 'linear' && kept.length > 1 ? (x.max - x.min) / (kept.length - 1) : 0;
    const points = kept.map((d, i) => ({ x: x.kind === 'band' ? i : x.min + i * step, ...d }));
    const series: XYSeries = { type, title, on: x.kind, points };
    chart.series.push(series);
    written.set(series, data);
  };

  // The header, with blank lines and the header again around it, as the grammar's start rule has
  for (;;) {
    const t = peek();
    if (t.type === 'NEWLINE') { k++; continue; }
    if (t.type !== 'XYCHART') break;
    k++;
    if (peek().type === 'ORIENTATION') chart.horizontal = next().text.toLowerCase() === 'horizontal';
  }

  while (peek().type !== 'EOF') {
    const t = next();
    switch (t.type) {
      case 'NEWLINE': break;
      case 'TITLE': {
        const s = text();
        if (s === undefined) fail(peek());
        chart.title = s;
        break;
      }
      case 'X_AXIS': {
        const title = text();
        if (peek().type === '[') {
          k++;
          const categories: string[] = [];
          for (;;) {
            const c = text();
            if (c === undefined) fail(peek());
            categories.push(c!);
            if (categories.length > MAX_POINTS) throw new MermaidError('Too many categories to draw (at most ' + MAX_POINTS + ')', t.line);
            if (peek().type !== ',') break;
            k++;
          }
          expect(']');
          chart.x = { kind: 'band', title: '', categories };
          hasX = true;
        } else if (peek().type === 'NUMBER') {
          const [min, max] = range();
          chart.x = { kind: 'linear', title: '', min, max };
          hasX = true;
        } else if (title === undefined) fail(peek());
        chart.x.title = title ?? '';
        break;
      }
      case 'Y_AXIS': {
        const title = text();
        if (peek().type === 'NUMBER') {
          const [min, max] = range();
          chart.y.min = min;
          chart.y.max = max;
          hasY = true;
        } else if (title === undefined) fail(peek());
        chart.y.title = title ?? '';
        break;
      }
      case 'LINE': case 'BAR':
        addSeries(t.type === 'LINE' ? 'line' : 'bar', text() ?? '', t);
        break;
      case 'ACC_TITLE': case 'ACC_DESCR':
        if (peek().type === 'ACC_VALUE') k++;
        break;
      case 'ACC_DESCR_MULTILINE': break;
      default: fail(t);
    }
  }
  // A plot read before an x-axis of the other kind is placed on that
  // axis, as if read after it, rather than Mermaid's piling its points at
  // the axis's start; a numeric axis given after a numeric plot leaves the
  // plot's places as they are, as Mermaid does. A y range taken from the
  // data is then taken from the values placed.
  const x = chart.x;
  let placed = false;
  for (const s of chart.series) {
    if (s.on === x.kind) continue;
    const data = written.get(s)!;
    const kept = x.kind === 'band' ? data.slice(0, x.categories.length) : data;
    const step = x.kind === 'linear' && kept.length > 1 ? (x.max - x.min) / (kept.length - 1) : 0;
    s.points = kept.map((d, i) => ({ x: x.kind === 'band' ? i : x.min + i * step, ...d }));
    s.on = x.kind;
    placed = true;
  }
  if (placed && !hasY) {
    chart.y.min = Infinity; chart.y.max = -Infinity;
    for (const s of chart.series) for (const p of s.points) { chart.y.min = Math.min(chart.y.min, p.value); chart.y.max = Math.max(chart.y.max, p.value); }
  }
  return chart;
}
