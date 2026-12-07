// Mermaid kanban source (`kanban`) read into its columns and their tasks,
// token by token as Mermaid 12's kanban lexer reads it, in its rules' order,
// and then statement by statement as its grammar does:
//
// - a node is an id, an id with a label in brackets (`id[Label]`), or a
//   label in brackets alone, which is also its id. Mermaid's other brackets
//   (`( )`, `(( ))`, `{{ }}`, `) (`, `)) ((`, `-) (-`) are read too and
//   drawn alike; `[ ]`, `( )` and `{{ }}` give a card Mermaid's wider
//   padding. A label in brackets may run over lines and holds no bracket
//   but `[`, unless it's in quotes ("…", or "`…`" for a markdown string);
//   a bare id runs to its line's end, a %% in it and all, as in Mermaid;
// - each node's indent is its count of blanks, tabs counting one. The first
//   node's indent is the columns': a node there starts a column, and one
//   indented further is a task of the last column, however deep. A node
//   indented less than the first is an error, where Mermaid misplaces it;
// - `@{ … }` after a node is its metadata, YAML in braces (or a block over
//   lines), read for `label`, `assigned`, `ticket` and `priority`; a
//   `shape` not lowercase, or with an _, is an error, as in Mermaid. A
//   value YAML reads as false, null, 0 or empty is no value, as Mermaid
//   tests them for truth;
// - `::icon(…)` and `:::class` on lines of their own apply to the node
//   before them in Mermaid; neither is drawn, so they're read and dropped;
// - a %% comment runs to its line's end where a statement could start or
//   after a node's brackets; a %%{…}%% directive is one too.
//
// Columns sharing an id each hold the tasks of all of them, as Mermaid
// gathers a column's tasks by its id. The front matter's
// `config: kanban: sectionWidth` sets the columns' width; its
// `ticketBaseUrl`, a link, isn't drawn, and nothing else there is read.

import { decodeLabel, MermaidError } from './common';
import { THEME } from './theme';

export interface KanbanTask {
  id: string;
  label: string;
  /** Written in [ ], ( ) or {{ }}, which Mermaid pads twice as wide */
  framed: boolean;
  assigned?: string;
  ticket?: string;
  /** As written: Mermaid marks Very High, High, Low and Very Low */
  priority?: string;
}

export interface KanbanColumn {
  id: string;
  label: string;
  tasks: KanbanTask[];
}

export interface KanbanBoard {
  columns: KanbanColumn[];
  /** Each column's width in px */
  sectionWidth: number;
}

/** The most columns, and the most tasks in all, a board may have */
export const MAX_COLUMNS = 100;
export const MAX_TASKS = 1000;

// The lexer's rules where a statement's tokens are read, from where each
// is tried (sticky)
const SHAPE_DATA = /@\{/y;
const COMMENT = /\s*%%[^\n]*/y;
const KANBAN = /kanban/iy;
const CLASS = /:::/y;
const ICON = /::icon\(/y;
const SPACELINE = /\s+\n/y;
const NL = /\n+/y;
const NODE_START = /-\)|\(-|\)\)|\)|\(\(|\{\{|\(|\[/y;
const SPACELIST = /\s+/y;
const NODE_ID = /[^()[\]\n{}@]+/y;
// And inside a node's brackets
const NODE_END = /\)\)|\)|\]|\}\}|\(-|-\)|\(\(|\(/y;
const MD_STRING = /"`([^`"]*)`"/y;
const STRING = /"([^"]*)"/y;
const DESCR = /[^)\](}]+/y;
// And in metadata, outside quotes
const DATA_TEXT = /[^}^"]+/y;

/** A token, where it starts in the source, and on which line */
type Token = { at: number; line: number } & (
  | { t: 'node'; id: string; label: string; framed: boolean }
  | { t: 'data'; text: string }
  | { t: 'decor' }
  | { t: 'space'; level: number }
  | { t: 'stop' }
  | { t: 'kanban' });

/** What's written from `pos` to its line's end, for an error */
function unexpectedAt(src: string, pos: number, line: number): MermaidError {
  if (pos >= src.length) return new MermaidError('Unexpected end of the diagram', line);
  const end = src.indexOf('\n', pos);
  return new MermaidError('Unexpected "' + src.slice(pos, end < 0 ? undefined : end).trim() + '"', line);
}

/** Text as drawn: entity codes read, <br> a line break, markdown emphasis
 *  dropped, and each line's runs of blanks one space, trimmed */
function display(raw: string): string {
  const lines = decodeLabel('`' + raw + '`').split('\n').map(l => l.replace(/\s+/g, ' ').trim());
  // Empty lines off both ends, counted rather than matched, as a pattern
  // for those at the end retries at each break of a long run inside
  let start = 0, end = lines.length;
  while (start < end && lines[start] === '') start++;
  while (end > start && lines[end - 1] === '') end--;
  return lines.slice(start, end).join('\n');
}

/** The tokens of `src`, its first line numbered `firstLine` */
function lex(src: string, firstLine: number): Token[] {
  const tokens: Token[] = [];
  let pos = 0, line = firstLine;
  const take = (re: RegExp): RegExpExecArray | undefined => {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) return undefined;
    for (let i = pos; i < re.lastIndex; i++) if (src.charCodeAt(i) === 10) line++;
    pos = re.lastIndex;
    return m;
  };
  const unexpected = (): never => { throw unexpectedAt(src, pos, line); };
  /** The label in the brackets `start` opened, and whether Mermaid pads
   *  them twice: a box, a rounded box or a hexagon */
  const bracketed = (start: string): { label: string; framed: boolean } => {
    const m = take(MD_STRING) ?? take(STRING) ?? take(DESCR);
    if (!m) unexpected();
    const end = take(NODE_END);
    if (!end) unexpected();
    return { label: m![1] ?? m![0], framed: start === '[' || start === '{{' || (start === '(' && end![0] === ')') };
  };

  while (pos < src.length) {
    const start = pos;
    const at = line;
    const push = (tok: Record<string, unknown> & { t: Token['t'] }) => tokens.push({ ...tok, at: start, line: at } as Token);
    let m: RegExpExecArray | undefined;
    if (take(SHAPE_DATA)) {
      // Quoted text keeps its } and ^, a line break in it a <br/>
      let text = '';
      for (;;) {
        if (pos >= src.length) unexpected();
        if (src[pos] === '}') { pos++; break; }
        if (src[pos] === '"') {
          const close = src.indexOf('"', pos + 1);
          if (close < 0) { pos = src.length; unexpected(); }
          const quoted = src.slice(pos, close + 1);
          text += quoted.replace(/\n\s*/g, '<br/>');
          for (const c of quoted) if (c === '\n') line++;
          pos = close + 1;
          continue;
        }
        const plain = take(DATA_TEXT);
        if (!plain) unexpected();
        text += plain![0];
      }
      push({ t: 'data', text });
    } else if (take(COMMENT)) {
      push({ t: 'stop' });
    } else if (take(KANBAN)) {
      push({ t: 'kanban' });
    } else if (take(CLASS)) {
      // The class runs to the line's end
      const end = src.indexOf('\n', pos);
      if (end === pos || pos >= src.length) unexpected();
      pos = end < 0 ? src.length : end;
      push({ t: 'decor' });
    } else if (take(ICON)) {
      const close = src.indexOf(')', pos);
      if (close < 0) { pos = src.length; unexpected(); }
      for (let i = pos; i < close; i++) if (src.charCodeAt(i) === 10) line++;
      pos = close + 1;
      push({ t: 'decor' });
    } else if (take(SPACELINE) || take(NL)) {
      push({ t: 'stop' });
    } else if ((m = take(NODE_START))) {
      const { label, framed } = bracketed(m[0]);
      push({ t: 'node', id: label, label, framed });
    } else if ((m = take(SPACELIST))) {
      push({ t: 'space', level: m[0].length });
    } else if ((m = take(NODE_ID))) {
      const id = m[0];
      const open = take(NODE_START);
      push({ t: 'node', id, ...(open ? bracketed(open[0]) : { label: id, framed: false }) });
    } else {
      unexpected();
    }
  }
  return tokens;
}

/** A YAML scalar as written in metadata: unquoted, or as text where it's
 *  quoted; undefined where YAML reads it as false, null, 0 or empty */
function scalar(raw: string, line: number): string | undefined {
  const v = raw.trim();
  if (v.startsWith("'") || v.startsWith('"')) {
    const m = v.startsWith("'") ? /^'((?:[^']|'')*)'$/.exec(v) : /^"((?:[^"\\]|\\.)*)"$/.exec(v);
    if (!m) throw new MermaidError("Can't read the metadata: " + v, line);
    const text = v.startsWith("'") ? m[1].replace(/''/g, "'") : m[1].replace(/\\(.)/g, (_, c: string) => c === 'n' ? '\n' : c === 't' ? '\t' : c);
    return text || undefined;
  }
  if (v === '' || v === 'null' || v === 'false' || /^[-+]?(0+\.?0*|\.0+)(e[-+]?\d+)?$/i.test(v)) return undefined;
  return v;
}

/** The metadata's keys and values, `text` being what was in @{ } */
function metadata(text: string, line: number): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  const entry = (s: string, block: boolean) => {
    const t = s.trim();
    if (t === '') return;
    // The key: quoted, or up to the first colon with a blank or the end
    // after it; searched for once, as a pattern that backtracks over the
    // blanks around it would take time growing with their square
    const close = t[0] === '"' || t[0] === "'" ? t.indexOf(t[0], 1) : -1;
    const colon = close > 0 ? -1 : t.search(/:(?:\s|$)/);
    const key = close > 0 ? t.slice(1, close) : colon < 0 ? t : t.slice(0, colon).trimEnd();
    const rest = close > 0 ? t.slice(close + 1).trimStart() : colon < 0 ? '' : t.slice(colon);
    if ((rest !== '' && !/^:(?:\s|$)/.test(rest)) || (block && rest === '')) throw new MermaidError("Can't read the metadata: " + t, line);
    out.set(key, rest === '' ? undefined : scalar(rest.slice(1), line));
  };
  if (!text.includes('\n')) {
    // A flow mapping, split at commas outside quotes
    let start = 0, quote = '';
    for (let i = 0; i <= text.length; i++) {
      const c = text[i];
      if (quote) { if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === ',' || i === text.length) { entry(text.slice(start, i), false); start = i + 1; }
    }
    if (quote) throw new MermaidError("Can't read the metadata: " + text.trim(), line);
  } else {
    for (const l of text.split('\n')) entry(l, true);
  }
  return out;
}

/** The section width the front matter sets, under config: kanban: */
function sectionWidth(yaml: string | undefined): number {
  const stack: Array<{ indent: number; key: string }> = [];
  for (const l of (yaml ?? '').split('\n')) {
    const m = /^(\s*)([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?$/.exec(l);
    if (!m) continue;
    while (stack.length && stack[stack.length - 1].indent >= m[1].length) stack.pop();
    if (stack.map(s => s.key).join('.') === 'config.kanban' && m[2] === 'sectionWidth') {
      // To a comment: a # after a blank
      const value = m[3] ?? '', hash = value.search(/\s#/);
      const n = Number((hash < 0 ? value : value.slice(0, hash)).trim().replace(/^(["'])(.*)\1$/, '$2'));
      if (Number.isFinite(n) && n > 0) return Math.min(Math.max(n, THEME.kanban.minSectionWidth), THEME.kanban.maxSectionWidth);
    }
    stack.push({ indent: m[1].length, key: m[2] });
  }
  return THEME.kanban.sectionWidth;
}

/** The board `source` holds, its header on line `firstLine`, its front
 *  matter's YAML `frontMatter` */
export function parseKanban(source: string, firstLine = 1, frontMatter?: string): KanbanBoard {
  const src = source.replace(/\r\n?/g, '\n');
  const tokens = lex(src, firstLine);
  const sections: Array<KanbanColumn & { level: number }> = [];
  let hasNode = false;
  let tasks = 0;
  let i = 0;
  const unexpected = (tok: Token | undefined): never => {
    throw tok ? unexpectedAt(src, tok.at, tok.line) : unexpectedAt(src, src.length, tokens[tokens.length - 1]?.line ?? firstLine);
  };
  if (tokens[i]?.t !== 'kanban') unexpected(tokens[i]);
  i++;
  while (i < tokens.length) {
    let tok = tokens[i];
    if (tok.t === 'stop') { i++; continue; }
    let level = 0;
    if (tok.t === 'space') {
      level = tok.level;
      tok = tokens[++i];
      if (!tok || tok.t === 'stop') continue;
    }
    if (tok.t === 'decor') {
      if (!hasNode) throw new MermaidError('An icon or class needs a node before it', tok.line);
      i++;
    } else if (tok.t === 'node') {
      const node: KanbanTask = { id: tok.id.trim(), label: display(tok.label), framed: tok.framed };
      i++;
      if (tokens[i]?.t === 'data') {
        const data = tokens[i] as Extract<Token, { t: 'data' }>;
        const meta = metadata(data.text, data.line);
        const shape = meta.get('shape');
        if (shape && (shape !== shape.toLowerCase() || shape.includes('_'))) {
          throw new MermaidError('No such shape: ' + shape + '. Shape names should be lowercase.', data.line);
        }
        const label = meta.get('label');
        if (label) node.label = display(label);
        node.assigned = meta.get('assigned');
        node.ticket = meta.get('ticket');
        node.priority = meta.get('priority');
        i++;
      }
      const columnLevel = sections[0]?.level ?? level;
      if (level < columnLevel) {
        throw new MermaidError('A column must be at the indent of the first one, "' + sections[0].label + '"', tok.line);
      }
      if (level === columnLevel) {
        if (sections.length >= MAX_COLUMNS) throw new MermaidError('Too many columns to draw (at most ' + MAX_COLUMNS + ')', tok.line);
        sections.push({ id: node.id, label: node.label, tasks: [], level });
      } else {
        if (++tasks > MAX_TASKS) throw new MermaidError('Too many tasks to draw (at most ' + MAX_TASKS + ')', tok.line);
        sections[sections.length - 1].tasks.push(node);
      }
      hasNode = true;
    } else {
      unexpected(tok);
    }
    // A statement ends at a line break, a comment or the end
    if (i < tokens.length && tokens[i].t !== 'stop') unexpected(tokens[i]);
  }
  // A column holds every task of the columns with its id
  const columns = sections.map(s => ({
    id: s.id, label: s.label, tasks: sections.filter(o => o.id === s.id).flatMap(o => o.tasks),
  }));
  return { columns, sectionWidth: sectionWidth(frontMatter) };
}
