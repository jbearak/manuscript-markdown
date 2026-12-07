// Mermaid radar chart source (`radar-beta`) read into its axes, curves and
// options, as Mermaid 12's langium grammar and its database read it.
//
// The lexer is langium's: at each place, spaces and tabs are skipped, then
// the keywords are tried longest first, then the terminals in the
// grammar's order; the first that matches wins, except that a keyword made
// of word characters gives way to an id that runs on past it (`axisX` is
// an id). Terminals don't give way: `circle`, `polygon`, `true` and
// `false` are never ids, `title` starts a title wherever it's met, and
// ids are ASCII word characters and hyphens. Numbers have no sign.
// Statements needn't end their line (`axis a curve c{1}` is two), but a
// title or accessibility line takes the rest of its line, and line breaks
// stand only where the grammar has them: between statements, and round a
// curve's values.
//
// What the database does: axes and curves are read in full before a
// curve keyed by axis is resolved, so the axes may come after it; its
// values are put in the axes' order, an axis it has no value for an error;
// a curve of listed values is kept as written, though one whose number of
// values isn't the number of axes isn't drawn. The last of each option
// wins; ticks are at most 32. A title in the front matter is the title
// unless the last title line has text.
//
// Config that changes what is drawn is honored, under `config: radar:` in
// the front matter or `radar` in an init directive (see diagram-config.ts):
// width, height, the four margins, axisScaleFactor, axisLabelFactor and
// curveTension.

import { decodeLabel, MermaidError } from './common';
import { diagramConfig } from './diagram-config';
import { THEME } from './theme';

export interface RadarAxis { name: string; label: string }

export interface RadarCurve {
  name: string;
  label: string;
  /** In the axes' order, where keyed by axis */
  values: number[];
}

export interface RadarConfig {
  width: number;
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  axisScaleFactor: number;
  axisLabelFactor: number;
  curveTension: number;
}

export interface RadarChart {
  title?: string;
  axes: RadarAxis[];
  curves: RadarCurve[];
  showLegend: boolean;
  ticks: number;
  /** Undefined where the largest value is the max */
  max?: number;
  min: number;
  graticule: 'circle' | 'polygon';
  config: RadarConfig;
}

/** The most axes, and curves, a chart may have */
export const MAX_AXES = 100;
export const MAX_CURVES = 100;
const MAX_TICKS = 32;

/** Each setting's default and the range it's held to. Mermaid's margins
 *  are 50 and its size 600; ours are the least room round the chart's
 *  square, the picture growing to fit its labels, legend and title */
const CONFIG: Record<keyof RadarConfig, [number, number, number]> = {
  width: [THEME.radar.width, 20, 2000],
  height: [THEME.radar.height, 20, 2000],
  marginTop: [0, 0, 1000],
  marginRight: [0, 0, 1000],
  marginBottom: [0, 0, 1000],
  marginLeft: [0, 0, 1000],
  axisScaleFactor: [1, 0, 10],
  axisLabelFactor: [1.05, 0, 10],
  curveTension: [0.17, -2, 2],
};

type Kind = 'KW' | 'GRATICULE' | 'BOOLEAN' | 'ACC' | 'TITLE' | 'NUMBER' | 'STRING' | 'ID' | 'NEWLINE' | 'EOF';
interface Token { kind: Kind; text: string; pos: number; line: number }

// Keywords, longest first; those of word characters give way to a longer id
const KEYWORDS = ['radar-beta:', 'showLegend', 'radar-beta', 'graticule', 'curve', 'ticks', 'axis', 'max', 'min', '[', ']', '{', '}', ',', ':']
  .map(k => ({ k, re: new RegExp(k.replace(/[[\]{}]/g, c => '\\' + c) + (k === 'radar-beta' ? '(?:(?=%%)|(?!\\S))' : ''), 'y'), word: /^\w/.test(k) }));
const ID = /[\w](?:[-\w]*\w)?/y;
// The terminals in the grammar's order; a kind of undefined is hidden
const TERMINALS: Array<{ kind?: Kind; re: RegExp; directive?: true; brace?: true }> = [
  { kind: 'GRATICULE', re: /circle|polygon/y },
  { kind: 'BOOLEAN', re: /true|false/y },
  { kind: 'ACC', re: /[\t ]*accDescr[\t ]*:(?:[^\n\r]*?(?=%%)|[^\n\r]*)/y },
  { kind: 'ACC', re: /[\t ]*accDescr\s*\{[^}]*\}/y, brace: true },
  { kind: 'ACC', re: /[\t ]*accTitle[\t ]*:(?:[^\n\r]*?(?=%%)|[^\n\r]*)/y },
  { kind: 'TITLE', re: /[\t ]*title(?:[\t ][^\n\r]*?(?=%%)|[\t ][^\n\r]*|)/y },
  { kind: 'NUMBER', re: /[0-9]+\.[0-9]+(?!\.)|0|[1-9][0-9]*(?!\.)/y },
  { kind: 'STRING', re: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/y },
  { kind: 'ID', re: ID },
  { kind: 'NEWLINE', re: /\r?\n/y },
  { re: /---[\t ]*\r?\n(?:[\S\s]*?\r?\n)?---(?:\r?\n|(?!\S))/y },
  { re: /[\t ]*%%\{[\S\s]*?\}%%(?:\r?\n|(?!\S))/y, directive: true },
  { re: /[\t ]*%%[^\n\r]*/y },
];

// A number but a decimal, which the lexer tries where a decimal can't
// start: past one that failed, to the end of its run of digits
const INTEGER = /0|[1-9][0-9]*(?!\.)/y;

const matchAt = (re: RegExp, src: string, pos: number): string | undefined => {
  re.lastIndex = pos;
  const m = re.exec(src);
  return m && m[0] !== '' ? m[0] : undefined;
};

// Mermaid drops directives before the lexer sees the text, with this
// pattern, the line break after one staying; a line break inside one is
// kept as BREAK, which the lexer skips but counts, so later lines keep
// their numbers
const DIRECTIVE = /%{2}\{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!\}%{2}).|\r?\n)*))?\s*(?:\}%{2})?/gi;
const BREAK = '\uE000';

function tokenize(src: string, firstLine: number): Token[] {
  const tokens: Token[] = [];
  let pos = 0, line = firstLine;
  // Where the run of digits ends in which a decimal failed: the same digits
  // and what follows them fail it from any later place in the run, and a
  // run of zeros is read a digit at a time, so trying it again from each
  // took time that grew as the square of the run
  let noDecimalUntil = -1;
  // Where a directive opening found no close after it: one at a later
  // place finds none either
  let noDirectiveFrom = Infinity;
  // Where an accDescr { found no } after it: one at a later place finds
  // none either
  let noBraceFrom = Infinity;
  while (pos < src.length) {
    const ws = matchAt(/[\t \uE000]+/y, src, pos);
    if (ws) { pos += ws.length; line += lineBreaks(ws); continue; }
    let kind: Kind | undefined, text: string | undefined;
    for (const { re, word } of KEYWORDS) {
      text = matchAt(re, src, pos);
      if (!text) continue;
      kind = 'KW';
      const id = word ? matchAt(ID, src, pos) : undefined;
      if (id && id.length > text.length) { kind = 'ID'; text = id; }
      break;
    }
    let hidden = false;
    if (!kind) {
      for (const t of TERMINALS) {
        // A directive opening with no close after it has none from any
        // later place either: tried once, not from each (see noDirectiveFrom)
        if (t.directive && pos >= noDirectiveFrom) continue;
        if (t.brace && pos >= noBraceFrom) continue;
        const number = t.kind === 'NUMBER';
        text = matchAt(number && pos < noDecimalUntil ? INTEGER : t.re, src, pos);
        if (number && pos >= noDecimalUntil && !text?.includes('.')) {
          let end = pos;
          while (end < src.length && src.charCodeAt(end) >= 48 && src.charCodeAt(end) <= 57) end++;
          noDecimalUntil = end;
        }
        if (t.directive && !text && matchAt(/[\t ]*%%\{/y, src, pos)) noDirectiveFrom = pos;
        if (t.brace && !text && matchAt(/[\t ]*accDescr\s*\{/y, src, pos)) noBraceFrom = pos;
        if (!text) continue;
        kind = t.kind;
        hidden = !t.kind;
        break;
      }
    }
    if (!text) {
      const end = src.indexOf('\n', pos);
      throw new MermaidError('Unexpected "' + src.slice(pos, end < 0 ? undefined : end).trim() + '"', line);
    }
    if (!hidden) tokens.push({ kind: kind!, text, pos, line });
    pos += text.length;
    line += lineBreaks(text);
  }
  tokens.push({ kind: 'EOF', text: '', pos: src.length, line });
  return tokens;
}

/** A quoted string's text, its backslash escapes read as langium reads them */
function unquote(s: string): string {
  const escapes: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '0': '\0' };
  return s.slice(1, -1).replace(/\\(.)/g, (_, c: string) => escapes[c] ?? c);
}

/** Text as drawn: entity codes read, on one line, spaces run together */
const display = (text: string) => decodeLabel(text.split(BREAK).join('')).replace(/\s+/g, ' ').trim();

const lineBreaks = (text: string) => text.split(/\n|\uE000/).length - 1;

/** The radar chart `source` holds, its header on line `firstLine`, with
 *  the front matter's YAML where it has one, and the config of the init
 *  directives in `whole` (the diagram's source, directives before its
 *  header too) */
export function parseRadar(source: string, firstLine = 1, frontMatter?: string, whole = source): RadarChart {
  const src = source.replace(/\r\n?/g, '\n').replace(DIRECTIVE, d => d.replace(/[^\n]/g, '').split('\n').join(BREAK));
  const tokens = tokenize(src, firstLine);
  let k = 0;
  const peek = () => tokens[k];
  const next = () => tokens[k++];
  const fail = (t: Token): never => {
    const end = src.indexOf('\n', t.pos);
    const rest = src.slice(t.pos, end < 0 ? undefined : end).trim();
    throw new MermaidError(rest ? 'Unexpected "' + rest + '"' : 'Unexpected end of line', t.line);
  };
  const is = (t: Token, kw: string) => t.kind === 'KW' && t.text === kw;
  const expect = (kind: Kind, kw?: string): Token => {
    const t = peek();
    return t.kind === kind && (kw === undefined || t.text === kw) ? next() : fail(t);
  };
  const number = (): number => {
    const t = expect('NUMBER');
    const n = Number(t.text);
    if (!Number.isFinite(n)) throw new MermaidError('Value too large to draw: ' + t.text.slice(0, 20) + '…', t.line);
    return n;
  };
  const skipNewlines = () => { while (peek().kind === 'NEWLINE') k++; };
  /** An id and its label, where it has one */
  const named = (): { name: string; label: string } => {
    const name = expect('ID').text;
    if (!is(peek(), '[')) return { name, label: name };
    k++;
    const label = display(unquote(expect('STRING').text));
    expect('KW', ']');
    return { name, label };
  };

  const fm = diagramConfig('radar', frontMatter, whole);
  const config = {} as RadarConfig;
  for (const [key, [fallback, lo, hi]] of Object.entries(CONFIG) as Array<[keyof RadarConfig, [number, number, number]]>) {
    const raw = fm.settings.get(key);
    const n = raw === undefined || raw === '' ? NaN : Number(raw);
    config[key] = Number.isNaN(n) ? fallback : Math.min(hi, Math.max(lo, n));
  }
  const chart: RadarChart = { axes: [], curves: [], showLegend: true, ticks: 5, min: 0, graticule: 'circle', config };
  if (fm.title) chart.title = display(fm.title);
  /** The last title line's text, '' where it has none */
  let titleLine = '';
  /** Curves keyed by axis, resolved once all axes are read */
  const keyed: Array<{ curve: RadarCurve; entries: Array<{ axis: string; value: number }>; line: number }> = [];

  skipNewlines();
  const head = next();
  if (is(head, 'radar-beta')) { if (is(peek(), ':')) k++; } else if (!is(head, 'radar-beta:')) fail(head);
  for (;;) {
    const t = next();
    if (t.kind === 'EOF') break;
    if (t.kind === 'NEWLINE') continue;
    if (t.kind === 'TITLE' || t.kind === 'ACC') {
      if (t.kind === 'TITLE') titleLine = /title([\t ][^\n\r]*|)/.exec(t.text)![1].trim();
      if (peek().kind !== 'NEWLINE' && peek().kind !== 'EOF') fail(peek());
      continue;
    }
    if (t.kind !== 'KW') fail(t);
    const list = (one: () => void) => {
      one();
      while (is(peek(), ',')) { k++; one(); }
    };
    switch (t.text) {
      case 'axis':
        list(() => {
          chart.axes.push(named());
          if (chart.axes.length > MAX_AXES) throw new MermaidError('Too many axes to draw (at most ' + MAX_AXES + ')', t.line);
        });
        break;
      case 'curve':
        list(() => {
          const line = peek().line;
          const curve: RadarCurve = { ...named(), values: [] };
          expect('KW', '{');
          skipNewlines();
          if (peek().kind === 'NUMBER') {
            for (;;) {
              curve.values.push(number());
              if (!is(peek(), ',')) break;
              k++;
              skipNewlines();
            }
          } else {
            const entries: Array<{ axis: string; value: number }> = [];
            for (;;) {
              const axis = expect('ID').text;
              if (is(peek(), ':')) k++;
              entries.push({ axis, value: number() });
              if (!is(peek(), ',')) break;
              k++;
              skipNewlines();
            }
            keyed.push({ curve, entries, line });
          }
          skipNewlines();
          expect('KW', '}');
          chart.curves.push(curve);
          if (chart.curves.length > MAX_CURVES) throw new MermaidError('Too many curves to draw (at most ' + MAX_CURVES + ')', t.line);
        });
        break;
      case 'showLegend': case 'ticks': case 'max': case 'min': case 'graticule': {
        k--;
        list(() => {
          const o = expect('KW');
          switch (o.text) {
            case 'showLegend': chart.showLegend = expect('BOOLEAN').text === 'true'; break;
            case 'ticks': chart.ticks = Math.min(MAX_TICKS, number()); break;
            case 'max': chart.max = number(); break;
            case 'min': chart.min = number(); break;
            case 'graticule': chart.graticule = expect('GRATICULE').text as 'circle' | 'polygon'; break;
            default: fail(o);
          }
        });
        break;
      }
      default: fail(t);
    }
  }

  if (titleLine) chart.title = display(titleLine);
  for (const { curve, entries, line } of keyed) {
    if (!chart.axes.length) throw new MermaidError('Curve "' + curve.label + '" is keyed by axis, but there are no axes', line);
    curve.values = chart.axes.map(a => {
      const entry = entries.find(e => e.axis === a.name);
      if (!entry) throw new MermaidError('Curve "' + curve.label + '" has no value for axis "' + a.label + '"', line);
      return entry.value;
    });
  }
  return chart;
}
