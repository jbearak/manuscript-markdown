// Mermaid kanban source (`kanban`) read into its columns and their tasks,
// token by token as Mermaid 12's kanban lexer reads it, in its rules' order,
// and then statement by statement as its grammar does:
//
// - a node is an id, an id with a label in brackets (`id[Label]`), or a
//   label in brackets alone, which is also its id. Mermaid's other brackets
//   (`( )`, `(( ))`, `{{ }}`, `) (`, `)) ((`, `-) (-`) are read too and
//   drawn alike, as Mermaid draws every task the same card whatever its
//   brackets. A label in brackets may run over lines and holds no bracket
//   but `[`, unless it's in quotes ("…", or "`…`" for a markdown string);
//   a bare id runs to its line's end, a %% in it and all, as in Mermaid;
// - each node's indent is its count of blanks, tabs counting one. The first
//   node's indent is the columns': a node there starts a column, and one
//   indented further is a task of the last column, however deep. A node
//   indented less than the first is an error, where Mermaid misplaces it;
// - `@{ … }` after a node is its metadata, YAML in braces (or a block over
//   lines), read for `label`, `assigned`, `ticket` and `priority`; a
//   `shape` not lowercase, or with an _, is an error, as in Mermaid.
//   Values are read as js-yaml's JSON schema reads them (plain ones as
//   null, booleans and numbers where they're those, quoted ones with
//   their escapes, | and > block scalars), and other keys' values, lists
//   and maps included, are skipped. A value read as false, null, 0, NaN
//   or empty is no value, as Mermaid tests them for truth;
// - `::icon(…)` and `:::class` on lines of their own apply to the node
//   before them in Mermaid; neither is drawn, so they're read and dropped;
// - a %% comment runs to its line's end where a statement could start or
//   after a node's brackets. Directives are dropped first, as Mermaid
//   drops them before its lexer sees the text (see withoutDirectives), so
//   one may run over lines or follow a node.
//
// Columns sharing an id each hold the tasks of all of them, as Mermaid
// gathers a column's tasks by its id. The front matter's
// `config: kanban: sectionWidth`, in the front matter or an init
// directive, sets the columns' width; its
// `ticketBaseUrl`, a link, isn't drawn, and nothing else there is read.

import { decodeBreaksAndEntities, dropEmphasis, MermaidError, withoutDirectives } from './common';
import { diagramConfig } from './diagram-config';
import { THEME } from './theme';

export interface KanbanTask {
  id: string;
  label: string;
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
const ENTITY = /#\w+;/y;

/** A token, where it starts in the source, and on which line */
type Token = { at: number; line: number } & (
  | { t: 'node'; id: string; label: string }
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

/** A label as drawn: entity codes read, <br> a line break, markdown
 *  emphasis dropped, and each line's runs of blanks one space, trimmed;
 *  with `markdown` false, a ticket's or an assignee's, as entity codes and
 *  <br> alone */
function display(raw: string, markdown = true): string {
  // Emphasis dropped across the whole label; a \n is text, as Mermaid's
  // markdown keeps it, where a markdown string's reading would break the
  // line there. A ticket's or an assignee's is as written, backticks too
  const decoded = decodeBreaksAndEntities(markdown ? dropEmphasis(raw) : raw);
  const lines = decoded.split('\n').map(l => l.replace(/\s+/g, ' ').trim());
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
  // Where in the text it's met, so its line can be counted from the source
  const unexpected = (): never => { throw Object.assign(unexpectedAt(src, pos, line), { offset: pos }); };
  /** The label in the brackets just opened */
  const bracketed = (): string => {
    const m = take(MD_STRING) ?? take(STRING) ?? take(DESCR);
    if (!m) unexpected();
    if (!take(NODE_END)) unexpected();
    return m![1] ?? m![0];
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
    } else if (take(NODE_START)) {
      const label = bracketed();
      push({ t: 'node', id: label, label });
    } else if ((m = take(SPACELIST))) {
      push({ t: 'space', level: m[0].length });
    } else if ((m = take(NODE_ID))) {
      const id = m[0];
      push({ t: 'node', id, label: take(NODE_START) ? bracketed() : id });
    } else {
      unexpected();
    }
  }
  return tokens;
}

/** What each of YAML's short escapes in double quotes stands for; \x, \u
 *  and \U take two, four and eight hex digits */
const ESCAPES: Record<string, string> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b',
  ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029',
};

/** A plain YAML scalar as js-yaml's JSON schema, which Mermaid reads
 *  metadata with, resolves it, as text: null, true and false in their
 *  three cases each, and numbers; undefined where it's false, null, 0,
 *  NaN or empty, which Mermaid takes as no value */
function plainValue(v: string): string | undefined {
  const x = resolvePlain(v);
  return x ? String(x) : undefined;
}

/** A plain YAML scalar as js-yaml's JSON schema resolves it: null, a
 *  boolean, a number or text */
function resolvePlain(v: string): null | boolean | number | string {
  if (v === '~' || /^(null|Null|NULL)$/.test(v)) return null;
  if (/^(true|True|TRUE|false|False|FALSE)$/.test(v)) return v.toLowerCase() === 'true';
  return yamlNumber(v) ?? v;
}

/** A metadata value: text, or a flow collection's, as String() writes the
 *  list or map js-yaml reads (items joined with commas, a map as
 *  [object Object]); undefined for no value */
type MetaValue = string | { list: string } | undefined;

/** The deepest flow collections ([…] in […]) metadata may nest */
const FLOW_DEPTH = 64;

// js-yaml's numbers: binary, octal and hex integers, decimal ones (any
// leading zeros), and floats, with _ between digits, none at the end
const BASED_INT = /^([-+]?)0([box])([0-9a-fA-F_]+)$/;
const DIGITS: Record<string, RegExp> = { b: /^[01]+$/, o: /^[0-7]+$/, x: /^[0-9a-fA-F]+$/ };
const FLOAT = /^(?:[-+]?[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][-+]?[0-9]+)?|\.[0-9_]+(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

/** The number `v` is in YAML, where it's one */
function yamlNumber(v: string): number | undefined {
  if (v.endsWith('_')) return undefined;
  const based = BASED_INT.exec(v);
  if (based) {
    const digits = based[3].replace(/_/g, '');
    if (!DIGITS[based[2]].test(digits)) return undefined;
    return (based[1] === '-' ? -1 : 1) * parseInt(digits, { b: 2, o: 8, x: 16 }[based[2]]!);
  }
  if (!FLOAT.test(v)) return undefined;
  const plain = v.replace(/_/g, '').toLowerCase();
  const sign = plain.startsWith('-') ? -1 : 1;
  const unsigned = plain.replace(/^[-+]/, '');
  return unsigned === '.inf' ? sign * Infinity : unsigned === '.nan' ? NaN : sign * parseFloat(unsigned);
}

/** The metadata's keys and values, `text` being what was in @{ }: a flow
 *  mapping on one line, its entries split at commas, or a block over
 *  lines, an entry to a line. Read in one pass; a key or value is quoted
 *  only where it starts with a quote, so an apostrophe inside (O'Connor)
 *  is text, and a double-quoted one reads YAML's escapes (see ESCAPES).
 *  A # at the start or after a blank, outside quotes, starts a comment,
 *  to the line's end, unless it starts an entity code */
function metadata(text: string, line: number): Map<string, MetaValue> {
  const out = new Map<string, MetaValue>();
  const fail = (): never => { throw new MermaidError("Can't read the metadata: " + text.trim(), line); };
  const block = text.includes('\n');
  const sep = block ? '\n' : ',';
  let i = 0;
  const blanks = () => { while (text[i] === ' ' || text[i] === '\t') i++; };
  const atQuote = () => text[i] === '"' || text[i] === "'";
  // Not an entity code (#amp;), which Mermaid reads before the YAML
  const atComment = () => {
    if (text[i] !== '#' || (i > 0 && !/\s/.test(text[i - 1]))) return false;
    ENTITY.lastIndex = i;
    return !ENTITY.test(text);
  };
  /** Past a comment at i, to its line's end, where there's one */
  const comment = () => {
    if (!atComment()) return;
    const end = text.indexOf('\n', i);
    i = end < 0 ? text.length : end;
  };
  /** The quoted scalar whose opening quote is at i: '' is a quote in
   *  single quotes, \ starts an escape in double ones */
  const quoted = (): string => {
    const q = text[i++];
    let s = '';
    for (;;) {
      if (i >= text.length) fail();
      const c = text[i++];
      if (c === q) {
        if (q === "'" && text[i] === "'") { s += "'"; i++; continue; }
        return s;
      }
      if (q === '"' && c === '\\') {
        const e = text[i++];
        const digits = e === 'x' ? 2 : e === 'u' ? 4 : e === 'U' ? 8 : 0;
        if (digits) {
          const hex = text.slice(i, i + digits);
          const code = /^[0-9a-fA-F]+$/.test(hex) && hex.length === digits ? parseInt(hex, 16) : NaN;
          if (!(code <= 0x10ffff)) fail();
          s += String.fromCodePoint(code);
          i += digits;
        } else {
          if (!Object.hasOwn(ESCAPES, e)) fail();
          s += ESCAPES[e];
        }
        continue;
      }
      s += c;
    }
  };
  /** Plain text to the entry's end, or a key's to a colon with a blank
   *  or the end after it */
  const plain = (key: boolean): string => {
    const start = i;
    while (i < text.length && text[i] !== sep && !atComment()
      && !(key && text[i] === ':' && (i + 1 === text.length || /\s/.test(text[i + 1])))) i++;
    return text.slice(start, i).trim();
  };
  /** A block scalar (| or >, its header at i), the mapping's keys at
   *  indent `top`: its lines, those blank or indented past `top`, literal
   *  or folded, with its chomping (- none of the line breaks at its end,
   *  + all, else one). Leaves i at the next line's start */
  const blockScalar = (top: number): string => {
    const folded = text[i++] === '>';
    let chomp = '', explicit = 0;
    for (let k = 0; k < 2; k++) {
      const c = text[i];
      if ((c === '-' || c === '+') && !chomp) { chomp = c; i++; } else if (c >= '1' && c <= '9' && !explicit) { explicit = Number(c); i++; }
    }
    blanks();
    comment();
    if (i < text.length && text[i] !== '\n') fail();
    i++;
    const lines: string[] = [];
    let indent = explicit ? top + explicit : 0;
    while (i < text.length) {
      const end = text.indexOf('\n', i), lineEnd = end < 0 ? text.length : end;
      const raw = text.slice(i, lineEnd);
      const lead = raw.length - raw.trimStart().length;
      if (raw.trim() !== '') {
        if (lead <= top) break;
        indent ||= lead;
        if (lead < indent) fail();
      }
      lines.push(raw.trim() === '' ? '' : raw.slice(indent));
      i = Math.min(lineEnd + 1, text.length);
    }
    let last = lines.length;
    while (last > 0 && lines[last - 1] === '') last--;
    const body = lines.slice(0, last);
    // Folded: a line break between lines a blank, an empty line a break,
    // and lines more indented than the rest kept on lines of their own
    const deeper = (l: string) => l.startsWith(' ') || l.startsWith('\t');
    let s = folded ? '' : body.join('\n');
    if (folded) {
      body.forEach((l, k) => {
        const prev = body[k - 1];
        s += k === 0 || prev === '' ? l : l === '' ? '\n' : deeper(l) || deeper(prev) ? '\n' + l : ' ' + l;
      });
    }
    if (body.length && chomp !== '-') s += '\n'.repeat(chomp === '+' ? lines.length - last + 1 : 1);
    return s;
  };

  // In a block, the keys' indent, and the entry being read: a plain value
  // may go on over lines indented past the keys, and lines so indented
  // under a key with nothing after it are its value, a list or a map,
  // skipped as no field drawn has one; so is a list's `- ` lines at the
  // key's own indent, as YAML allows
  let top: number | undefined;
  let entry: { key: string; plain?: string; value?: string; list?: string; nested?: boolean } | undefined;
  const finish = () => {
    if (entry) out.set(entry.key, entry.list !== undefined ? { list: entry.list } : entry.plain !== undefined ? plainValue(entry.plain) : entry.value || undefined);
    entry = undefined;
  };
  /** Past blanks, line breaks and comments, inside a flow collection */
  const space = () => {
    for (;;) {
      blanks();
      comment();
      if (text[i] !== '\n') return;
      i++;
    }
  };
  /** The flow collection ([…] or {…}) at i, read to the text String()
   *  writes for it; nested ones, quoted items and a sequence's pairs
   *  (`[a: b]`, a map each) read as js-yaml reads them */
  const collection = (depth: number): string => {
    if (depth > FLOW_DEPTH) fail();
    const close = text[i++] === '[' ? ']' : '}';
    const items: string[] = [];
    space();
    while (text[i] !== close) {
      if (i >= text.length) fail();
      let item = flowItem(depth);
      space();
      if (text[i] === ':') {
        i++;
        space();
        if (text[i] !== ',' && text[i] !== close) flowItem(depth);
        space();
        item = '[object Object]';
      }
      items.push(item);
      if (text[i] === ',') { i++; space(); } else if (text[i] !== close) fail();
    }
    i++;
    return close === '}' ? '[object Object]' : items.join(',');
  };
  /** An item of a flow collection, or a key of a map in one, as text */
  const flowItem = (depth: number): string => {
    if (text[i] === '[' || text[i] === '{') return collection(depth + 1);
    if (atQuote()) return quoted();
    const start = i;
    while (i < text.length && !',[]{}\n'.includes(text[i]) && !atComment()
      && !(text[i] === ':' && (i + 1 === text.length || /[\s,[\]{}]/.test(text[i + 1])))) i++;
    const v = text.slice(start, i).trim();
    if (v === '') fail();
    const x = resolvePlain(v);
    return x === null ? '' : String(x);
  };
  const lineEnd = () => {
    blanks();
    comment();
    if (i < text.length && text[i] !== sep) fail();
  };
  while (i < text.length) {
    const start = i;
    blanks();
    const indent = i - start;
    comment();
    if (i >= text.length) break;
    if (text[i] === sep) { i++; continue; }
    if (block) {
      top ??= indent;
      if (indent < top) fail();
      if (indent > top) {
        if (entry?.plain !== undefined) {
          entry.plain += ' ' + plain(false);
          lineEnd();
        } else if (entry?.nested) {
          const end = text.indexOf('\n', i);
          i = end < 0 ? text.length : end;
        } else {
          fail();
        }
        continue;
      }
      if (entry?.nested && text[i] === '-' && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
        const end = text.indexOf('\n', i);
        i = end < 0 ? text.length : end;
        continue;
      }
    }
    finish();
    const key = atQuote() ? quoted() : plain(true);
    entry = { key };
    blanks();
    if (text[i] === ':') {
      i++;
      blanks();
      if (block && (text[i] === '|' || text[i] === '>')) {
        entry.value = blockScalar(top!);
        continue;
      }
      if (text[i] === '[' || text[i] === '{') entry.list = collection(0);
      else if (atQuote()) entry.value = quoted();
      else {
        entry.plain = plain(false);
        if (block && entry.plain === '') { entry.plain = undefined; entry.nested = true; }
      }
    } else if (block) {
      fail();
    }
    lineEnd();
  }
  finish();
  return out;
}

/** The section width set under config: kanban: in the front matter's
 *  YAML, or kanban in the init directives in `whole` (see
 *  diagram-config.ts) */
function sectionWidth(frontMatter: string | undefined, whole: string): number {
  const value = diagramConfig('kanban', frontMatter, whole).settings.get('sectionWidth');
  const n = value === undefined || value.trim() === '' ? NaN : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, THEME.kanban.minSectionWidth), THEME.kanban.maxSectionWidth) : THEME.kanban.sectionWidth;
}

/** The board `source` holds, its header on line `firstLine`, its front
 *  matter's YAML `frontMatter`, and the config of the init directives in
 *  `whole` (the diagram's source, directives before its header too) */
export function parseKanban(source: string, firstLine = 1, frontMatter?: string, whole = source): KanbanBoard {
  // Directives out, each line numbered from where it starts in the source:
  // lexed from line 1, then numbered so
  const { lines: kept, starts, lineAt } = withoutDirectives(source.replace(/\r\n?/g, '\n'));
  const src = kept.join('\n');
  const lineOf = (l: number) => firstLine + starts[l - 1];
  let tokens: Token[];
  try {
    // Each token's line where it starts, past a directive over lines too
    tokens = lex(src, 1).map(t => ({ ...t, line: firstLine + lineAt(t.at) }));
  } catch (e) {
    if (e instanceof MermaidError && e.line) {
      const offset = (e as MermaidError & { offset?: number }).offset;
      throw new MermaidError(e.message.slice(0, -(' (line ' + e.line + ')').length), offset === undefined ? lineOf(e.line) : firstLine + lineAt(offset));
    }
    throw e;
  }
  const sections: Array<KanbanColumn & { level: number }> = [];
  let hasNode = false;
  let tasks = 0;
  let i = 0;
  const unexpected = (tok: Token | undefined): never => {
    throw tok ? unexpectedAt(src, tok.at, tok.line) : unexpectedAt(src, src.length, tokens[tokens.length - 1]?.line ?? firstLine);
  };
  // Blanks may come before the header, as Mermaid draws it so
  if (tokens[i]?.t === 'space') i++;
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
      const node: KanbanTask = { id: tok.id.trim(), label: display(tok.label) };
      i++;
      if (tokens[i]?.t === 'data') {
        const data = tokens[i] as Extract<Token, { t: 'data' }>;
        const meta = metadata(data.text, data.line);
        // A list where text goes is the text String() writes for it; as a
        // priority, it's none Mermaid knows
        const textOf = (v: MetaValue) => typeof v === 'object' ? v.list : v;
        const shape = meta.get('shape');
        if (typeof shape === 'string' && (shape !== shape.toLowerCase() || shape.includes('_'))) {
          throw new MermaidError('No such shape: ' + shape + '. Shape names should be lowercase.', data.line);
        }
        const label = textOf(meta.get('label'));
        if (label) node.label = display(label);
        // Entity codes and <br> read: Mermaid reads entity codes in the
        // whole source, and breaks these labels' lines at <br>
        const text = (key: string) => { const v = textOf(meta.get(key)); return v === undefined ? undefined : display(v, false) || undefined; };
        node.assigned = text('assigned');
        node.ticket = text('ticket');
        const priority = meta.get('priority');
        node.priority = typeof priority === 'string' ? priority : undefined;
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
  // A column holds every task of the columns with its id: those it draws
  // counted against the limit before they're gathered
  const byId = new Map<string, number>();
  for (const s of sections) byId.set(s.id, (byId.get(s.id) ?? 0) + s.tasks.length);
  let drawn = 0;
  for (const s of sections) drawn += byId.get(s.id)!;
  if (drawn > MAX_TASKS) throw new MermaidError('Too many tasks to draw (at most ' + MAX_TASKS + '), counting each column that shares an id as holding the tasks of all of them');
  const columns = sections.map(s => ({
    id: s.id, label: s.label, tasks: sections.filter(o => o.id === s.id).flatMap(o => o.tasks),
  }));
  return { columns, sectionWidth: sectionWidth(frontMatter, whole) };
}
