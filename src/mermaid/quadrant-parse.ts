// Mermaid quadrant chart source (`quadrantChart`) read into its texts and
// points, as Mermaid 12's quadrant grammar and its database read it.
//
// The lexer is Mermaid's: rules tried in order, the first that matches
// wins, keywords in any case and not only as whole words, and a stack of
// states (after `title`, inside strings, inside a point's brackets, after
// `:::`). So its quirks are Mermaid's too: a text runs to the end of its
// line, spaces and all, but can't hold ( ) [ ] < > { } | @ ^ ~ unquoted, nor
// start with a dash; an empty string ("") is no text at all; a keyword
// inside a text (`subtitle`, `x-axis`) ends it; a point's values are 0, 1,
// or 0 and a decimal fraction (`1.0` and `.5` are refused); and a comment
// takes the character before its %% with it.
// Before its lexer, Mermaid takes out %%{…}%% directives, over several
// lines or not (their lines kept here, so errors name the right one); takes
// the last ; off a line with `classDef`, a colon and a # (`classDef c
// color:#f00;`), and from one with `style`; and reads entity codes (#quot;,
// #9829;), so here an entity code is one piece of text and its ; doesn't
// end the line.
//
// What the database does: texts are trimmed; an axis written with `-->`
// and nothing after it gets an arrow after its first text (→, which
// Calibri has, not Mermaid's ⟶); a later statement replaces an earlier
// one, but an axis line with one text keeps the second text an earlier one
// gave; a point's style is its class's (defined anywhere, the last
// definition winning) with its own written over it, each value checked as
// Mermaid checks it.

import { decodeLabel, MermaidError } from './common';

export interface QuadrantPointStyle {
  radius?: number;
  /** Its fill, #rrggbb */
  color?: string;
  strokeColor?: string;
  /** In px */
  strokeWidth?: number;
}

export interface QuadrantPoint {
  label: string;
  /** From 0 (left, bottom) to 1 (right, top) */
  x: number;
  y: number;
  style: QuadrantPointStyle;
}

export interface QuadrantChart {
  title?: string;
  /** '' where not given */
  x: { left: string; right: string };
  y: { bottom: string; top: string };
  /** quadrant-1 (top right), quadrant-2 (top left), quadrant-3 (bottom
   *  left) and quadrant-4 (bottom right)'s texts, '' where not given */
  quadrants: [string, string, string, string];
  /** In the order written */
  points: QuadrantPoint[];
}

/** The most points a chart may have */
export const MAX_POINTS = 1000;

type State = 'INITIAL' | 'string' | 'md_string' | 'title' | 'acc_title' | 'acc_descr' | 'acc_descr_multiline' | 'point_start' | 'point_x' | 'point_y' | 'class_name';

interface Token { type: string; text: string; pos: number; line: number }

type Action = { token?: string; push?: State; pop?: true };
// A rule whose pattern starts with blanks (` *` or `\s*`) matches from a
// blank in a run of them only where it does from the run's first: its
// blanks take the run, and what follows is the same. So a failure is
// kept for the run (`blanks` names which blanks), and the rule isn't
// tried again in it, which keeps a long run linear
interface Rule { re: RegExp; states?: State[]; action: Action; blanks?: RegExp }

const rule = (pattern: string, action: Action, states?: State[]): Rule => ({
  re: new RegExp(pattern, 'iy'), action, states,
  blanks: pattern.startsWith(' *') ? / +/y : pattern.startsWith('\\s*') ? /\s+/y : undefined,
});
const VALUE = '1|0(?:\\.\\d+)?';
// Mermaid's lexer rules, in its order. Each of its states is exclusive:
// a rule with no states is the initial state's only
const RULES: Rule[] = [
  rule('#(?:\\d+|[a-z][a-z0-9]*);', { token: 'ENTITY' }),
  rule('%%(?!\\{)[^\\n]*', {}),
  rule('[^}]%%[^\\n]*', {}),
  rule('[\\n\\r]+', { token: 'NEWLINE' }),
  rule('%%[^\\n]*', {}),
  rule('title', { token: 'TITLE', push: 'title' }),
  rule('[^\\n]*', { token: 'TITLE_VALUE', pop: true }, ['title']),
  rule('accTitle\\s*:\\s*', { token: 'ACC_TITLE', push: 'acc_title' }),
  rule('[^\\n]*', { token: 'ACC_VALUE', pop: true }, ['acc_title']),
  rule('accDescr\\s*:\\s*', { token: 'ACC_DESCR', push: 'acc_descr' }),
  rule('[^\\n]*', { token: 'ACC_VALUE', pop: true }, ['acc_descr']),
  rule('accDescr\\s*\\{\\s*', { push: 'acc_descr_multiline' }),
  rule('\\}', { pop: true }, ['acc_descr_multiline']),
  rule('[^}]*', { token: 'ACC_DESCR_MULTILINE' }, ['acc_descr_multiline']),
  rule(' *x-axis *', { token: 'X_AXIS' }),
  rule(' *y-axis *', { token: 'Y_AXIS' }),
  rule(' *--+> *', { token: 'ARROW' }),
  rule(' *quadrant-1 *', { token: 'QUADRANT_1' }),
  rule(' *quadrant-2 *', { token: 'QUADRANT_2' }),
  rule(' *quadrant-3 *', { token: 'QUADRANT_3' }),
  rule(' *quadrant-4 *', { token: 'QUADRANT_4' }),
  rule('classDef', { token: 'CLASSDEF' }),
  rule('"`', { push: 'md_string' }),
  rule('[^`"]+', { token: 'MD_STR' }, ['md_string']),
  rule('`"', { pop: true }, ['md_string']),
  rule('"', { push: 'string' }),
  rule('"', { pop: true }, ['string']),
  rule('[^"]*', { token: 'STR' }, ['string']),
  rule(':::', { push: 'class_name' }),
  rule('\\w+', { token: 'CLASS_NAME', pop: true }, ['class_name']),
  rule('\\s*:\\s*\\[\\s*', { token: 'POINT_START', push: 'point_start' }),
  rule(VALUE, { token: 'POINT_X', push: 'point_x' }, ['point_start']),
  rule('\\s*\\] *', { pop: true }, ['point_start']),
  rule('\\s*,\\s*', { pop: true, push: 'point_y' }, ['point_x']),
  rule(VALUE, { token: 'POINT_Y', pop: true }, ['point_y']),
  rule(' *quadrantChart *', { token: 'QUADRANT' }),
  rule('[A-Za-z]+', { token: 'ALPHA' }),
  rule('[^\\x00-\\x7F]+', { token: 'UNICODE_TEXT' }),
  rule(':', { token: 'COLON' }),
  rule('\\+', { token: 'PLUS' }),
  rule(',', { token: 'COMMA' }),
  rule('=', { token: 'EQUALS' }),
  rule('\\*', { token: 'MULT' }),
  rule('#', { token: 'BRKT' }),
  rule('_', { token: 'UNDERSCORE' }),
  rule('\\.', { token: 'DOT' }),
  rule('&', { token: 'AMP' }),
  rule('-', { token: 'MINUS' }),
  rule('[0-9]+', { token: 'NUM' }),
  rule('\\s', { token: 'SPACE' }),
  rule(';', { token: 'SEMI' }),
  rule('[!"#$%&\'*+,\\-.`?\\\\_/]', { token: 'PUNCTUATION' }),
];

/** The source's tokens, as Mermaid's lexer reads them */
function tokenize(src: string, firstLine: number): Token[] {
  const tokens: Token[] = [];
  // Each state, with where it was entered
  const stack: Array<{ state: State; pos: number; line: number }> = [{ state: 'INITIAL', pos: 0, line: firstLine }];
  let pos = 0, line = firstLine;
  const unexpected = (at: number, atLine: number): never => {
    const end = src.indexOf('\n', at);
    throw new MermaidError('Unexpected "' + src.slice(at, end < 0 ? undefined : end).trim() + '"', atLine);
  };
  /** For a rule that starts with blanks, the end of the run it failed in */
  const failedTo = new Map<Rule, number>();
  /** Where the run of blanks at `at` ends, by `blanks` */
  const runEnd = (blanks: RegExp, at: number): number => {
    blanks.lastIndex = at;
    return blanks.test(src) ? blanks.lastIndex : at;
  };
  const ends = new Map<RegExp, { from: number; to: number }>();
  while (pos < src.length) {
    const state = stack[stack.length - 1].state;
    let matched = false;
    for (const r of RULES) {
      if (r.states ? !r.states.includes(state) : state !== 'INITIAL') continue;
      // The run of blanks this rule's would take, found once per run
      let end = -1;
      if (r.blanks) {
        const run = ends.get(r.blanks);
        if (run && pos >= run.from && pos < run.to) end = run.to;
        else {
          end = runEnd(r.blanks, pos);
          if (end > pos) ends.set(r.blanks, { from: pos, to: end });
        }
        if (end > pos && failedTo.get(r) === end) continue;
      }
      r.re.lastIndex = pos;
      const m = r.re.exec(src);
      // An empty match only where it moves the lexer on, by its state
      if (!m || (m[0] === '' && !r.action.push && !r.action.pop)) {
        if (r.blanks && end > pos) failedTo.set(r, end);
        continue;
      }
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
  // text: a title or accessibility line's value may be empty there, an
  // open accDescr block gives a second, empty value (refused, as two
  // statements on a line) and an open markdown string just ends; a string
  // left open gives a second, empty string, which no statement takes
  const last = stack[stack.length - 1];
  if (last.state === 'title') tokens.push({ type: 'TITLE_VALUE', text: '', pos, line });
  else if (last.state === 'acc_title' || last.state === 'acc_descr') tokens.push({ type: 'ACC_VALUE', text: '', pos, line });
  else if (last.state === 'acc_descr_multiline') tokens.push({ type: 'ACC_DESCR_MULTILINE', text: '', pos, line });
  else if (last.state === 'string' || last.state.startsWith('point') || last.state === 'class_name') unexpected(last.pos, last.line);
  tokens.push({ type: 'EOF', text: '', pos: src.length, line });
  return tokens;
}

// The pieces a text may start with, and those it may go on with
const TEXT_START = new Set(['PUNCTUATION', 'AMP', 'NUM', 'ALPHA', 'COMMA', 'PLUS', 'EQUALS', 'MULT', 'DOT', 'BRKT', 'UNDERSCORE', 'UNICODE_TEXT', 'ENTITY']);
const TEXT_MORE = new Set([...TEXT_START, 'SPACE', 'MINUS']);
// A class's name, and a style's pieces
const ID = new Set(['ALPHA', 'NUM', 'MINUS', 'COMMA', 'COLON', 'AMP', 'BRKT', 'MULT', 'UNICODE_TEXT']);
const STYLE = new Set(['ALPHA', 'NUM', 'COLON', 'SPACE', 'BRKT', 'MINUS']);
const EOL = new Set(['NEWLINE', 'SEMI', 'EOF']);

const HEX = /^#?([\da-f]{6}|[\da-f]{3})$/i;

/** A style's `key: value` pairs as a point's style, each checked as Mermaid checks it */
function readStyles(styles: string[], line: number): QuadrantPointStyle {
  const out: QuadrantPointStyle = {};
  for (const style of styles) {
    const [key, value = ''] = style.trim().split(/\s*:\s*/);
    const invalid = (what: string): never => { throw new MermaidError('Invalid ' + key + ' "' + value + '": use ' + what, line); };
    const color = () => {
      const m = HEX.exec(value) ?? invalid('a hex color');
      return '#' + (m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1]).toLowerCase();
    };
    switch (key) {
      case 'radius':
        if (!/^\d+$/.test(value)) invalid('a whole number');
        out.radius = parseInt(value, 10);
        break;
      case 'color': out.color = color(); break;
      case 'stroke-color': out.strokeColor = color(); break;
      case 'stroke-width':
        if (!/^\d+px$/.test(value)) invalid('a number of px, as 5px');
        out.strokeWidth = parseInt(value, 10);
        break;
      default:
        throw new MermaidError('Unknown point style "' + key + '": use radius, color, stroke-color or stroke-width', line);
    }
  }
  return out;
}

/** `text` with the last ; taken off each line on which `word` is followed
 *  by a colon, characters other than spaces up to a #, and a ; after that,
 *  as Mermaid's /word.*:\S*#.*;/g takes it off before its lexer; in one
 *  pass along the line, where that regex backtracks for seconds on a long
 *  one */
function dropStyleSemicolon(text: string, word: string): string {
  // Lines as the regex's . ends them
  return text.split(/(\n|\u2028|\u2029)/).map(line => {
    const at = line.indexOf(word);
    if (at < 0) return line;
    // Whether the characters since the last colon are all other than spaces
    let afterColon = false, hash = -1;
    for (let i = at + word.length; i < line.length && hash < 0; i++) {
      const c = line[i];
      if (c === ':') afterColon = true;
      else if (/\s/.test(c)) afterColon = false;
      else if (c === '#' && afterColon) hash = i;
    }
    const semicolon = line.lastIndexOf(';');
    return hash >= 0 && semicolon > hash ? line.slice(0, semicolon) + line.slice(semicolon + 1) : line;
  }).join('');
}

/** The quadrant chart `source` holds, its header on line `firstLine` */
export function parseQuadrantChart(source: string, firstLine = 1): QuadrantChart {
  const cleaned = source.replace(/\r\n?/g, '\n')
    .replace(/%%\{[\s\S]*?\}%%/g, d => d.replace(/[^\n]/g, ''));
  const src = dropStyleSemicolon(dropStyleSemicolon(cleaned, 'style'), 'classDef');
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

  /** A text: a string, markdown string or piece of text, and what follows
   *  it on its line; trimmed, its entity codes read */
  const text = (): string => {
    const first = peek();
    let markdown = false;
    let s: string;
    if (first.type === 'STR' || first.type === 'MD_STR') { markdown = first.type === 'MD_STR'; s = first.text; } else if (TEXT_START.has(first.type)) s = first.text;
    else return fail(first);
    k++;
    while (TEXT_MORE.has(peek().type)) s += next().text;
    return decodeLabel(markdown ? '`' + s.trim() + '`' : s.trim()).trim();
  };
  /** One or more styles, each `key: value`, between commas */
  const styles = (): string[] => {
    const out: string[] = [];
    for (;;) {
      let s = '';
      if (!STYLE.has(peek().type)) fail(peek());
      while (STYLE.has(peek().type)) s += next().text;
      out.push(s.trim());
      if (peek().type !== 'COMMA') return out;
      k++;
    }
  };

  const chart: QuadrantChart = { x: { left: '', right: '' }, y: { bottom: '', top: '' }, quadrants: ['', '', '', ''], points: [] };
  const classes = new Map<string, QuadrantPointStyle>();
  const written: Array<{ label: string; x: number; y: number; className?: string; style: QuadrantPointStyle }> = [];

  /** An axis's texts: the first, and the second after --> (or an arrow
   *  after the first, where --> ends the line); the second undefined where
   *  not given, as an earlier line's is kept then */
  const axis = (): [string, string | undefined] => {
    const first = text();
    if (peek().type !== 'ARROW') return [first, undefined];
    k++;
    return EOL.has(peek().type) ? [first + ' →', undefined] : [first, text()];
  };

  // Blank lines and spaces, then the header
  while (peek().type === 'NEWLINE' || peek().type === 'SEMI' || peek().type === 'SPACE') k++;
  expect('QUADRANT');

  while (peek().type !== 'EOF') {
    while (peek().type === 'SPACE') k++;
    const t = peek();
    switch (t.type) {
      case 'NEWLINE': case 'SEMI': case 'EOF': break;
      case 'TITLE': k++; chart.title = decodeLabel(expect('TITLE_VALUE').text.trim()).trim(); break;
      case 'ACC_TITLE': case 'ACC_DESCR': k++; expect('ACC_VALUE'); break;
      case 'ACC_DESCR_MULTILINE': k++; break;
      case 'X_AXIS': { k++; const [left, right] = axis(); chart.x = { left, right: right ?? chart.x.right }; break; }
      case 'Y_AXIS': { k++; const [bottom, top] = axis(); chart.y = { bottom, top: top ?? chart.y.top }; break; }
      case 'QUADRANT_1': case 'QUADRANT_2': case 'QUADRANT_3': case 'QUADRANT_4':
        k++;
        chart.quadrants[Number(t.type.slice(-1)) - 1] = text();
        break;
      case 'CLASSDEF': {
        k++;
        expect('SPACE');
        let name = '';
        if (!ID.has(peek().type)) fail(peek());
        while (ID.has(peek().type)) name += next().text;
        expect('SPACE');
        classes.set(name, readStyles(styles(), t.line));
        break;
      }
      default: {
        // A point: its label, its class, its values and its own styles
        const label = text();
        const className = peek().type === 'CLASS_NAME' ? next().text : undefined;
        expect('POINT_START');
        const x = Number(expect('POINT_X').text), y = Number(expect('POINT_Y').text);
        const style = EOL.has(peek().type) ? {} : readStyles(styles(), t.line);
        if (written.length >= MAX_POINTS) throw new MermaidError('Too many points to draw (at most ' + MAX_POINTS + ')', t.line);
        written.push({ label, x, y, className, style });
      }
    }
    if (!EOL.has(peek().type)) fail(peek());
    k++;
    if (tokens[k - 1].type === 'EOF') break;
  }
  chart.points = written.map(({ label, x, y, className, style }) => ({ label, x, y, style: { ...(className ? classes.get(className) : undefined), ...style } }));
  return chart;
}
