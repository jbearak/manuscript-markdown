// Mermaid entity relationship diagram source (`erDiagram`) read into
// entities, relationships and subgraphs, as Mermaid 12's grammar and ER
// database read it:
//
// - The source is read as tokens, as Mermaid's lexer reads it, so
//   statements may share a line (`ISLAND MAINLAND` is two entities) and
//   one may follow the header on its line. A keyword (`one`, `to`,
//   `class`, `end`…) is one only as a whole word, case aside: TOKEN and
//   CLASSROOM are names.
// - An entity is made by naming it, alone, with an alias (`p[Person]`),
//   with a `{ … }` block of attributes or in a relationship. Its first
//   alias is the one shown. Blocks add to its attributes, in order.
// - An attribute is a type, a name, keys (PK, FK, UK, comma-separated) and
//   a comment in quotes; ~ pairs show as <> in each, as Mermaid shows them.
// - A relationship's cardinalities are named where they're written: the
//   one next to its first entity is `fromCardinality`. `--` and `to` are
//   identifying (a solid line); `..`, `.-`, `-.` and `optionally to` not.
//   `u` is Mermaid's parent cardinality, which it draws no mark for.
// - A relationship's label is a quoted string, read on after its closing
//   quote, or else the rest of its line (Mermaid reads one word there).
// - A subgraph holds what's named in it; an entity named in two is in the
//   first to close (an inner one before the one around it). A name that
//   is a subgraph's id names the subgraph, in a relationship too; a
//   subgraph's relationship to itself is an error, as it can't be drawn.
// - classDef, class, ::: and style are read whatever order they come in;
//   style names an entity or a subgraph.
//
// Accessibility lines and comments are dropped, as is a `direction` inside
// a subgraph, as layout keeps one direction; anything else unknown is an
// error naming its line.

import { pushAll } from '../arrays';
import { genericTypes } from './class-parse';
import { decodeLabel, MAX_EDGES, MermaidError, parseStyle, type StyleProps } from './common';

/** The most entities and subgraphs a diagram may have: past these, layout
 *  would take too long to run on each keystroke */
export const MAX_ENTITIES = 250;

export type ErDirection = 'TB' | 'BT' | 'LR' | 'RL';
export type Cardinality = 'zero-or-one' | 'only-one' | 'zero-or-more' | 'one-or-more' | 'md-parent';

export interface ErAttribute { type: string; name: string; keys: string[]; comment: string }

export interface ErEntity {
  id: string;
  /** Its alias, or else its name, as shown */
  label: string;
  attributes: ErAttribute[];
  classes: string[];
  style: StyleProps;
  subgraph?: string;
}

export interface ErRelationship {
  /** An entity's or a subgraph's id */
  from: string;
  to: string;
  /** The cardinality written next to `from` */
  fromCardinality: Cardinality;
  toCardinality: Cardinality;
  identifying: boolean;
  label: string;
}

export interface ErSubgraph { id: string; title: string; parent?: string; classes: string[]; style: StyleProps }

export interface ErDiagram {
  direction: ErDirection;
  entities: Map<string, ErEntity>;
  relationships: ErRelationship[];
  /** Parents before their children */
  subgraphs: Map<string, ErSubgraph>;
  classDefs: Map<string, StyleProps>;
}

type Tok =
  | { t: 'name' | 'word' | 'label' | 'alias'; v: string; line: number }
  | { t: 'card'; v: Cardinality; line: number }
  | { t: 'rel'; identifying: boolean; line: number }
  | { t: 'block'; attrs: ErAttribute[]; line: number }
  | { t: 'style' | 'classDef'; ids: string[]; spec: string; line: number }
  | { t: 'direction'; v: ErDirection; line: number }
  | { t: 'nl' | ',' | ':::' | 'class' | 'subgraph' | 'end'; line: number };

/** Keywords and marks, as Mermaid's lexer has them: in this order, a word
 *  only where no letter, digit or _ follows it */
const MARKS: Array<[RegExp, Tok['t'], Cardinality | boolean]> = [
  [/^one or zero\b/i, 'card', 'zero-or-one'],
  [/^one or more\b/i, 'card', 'one-or-more'],
  [/^one or many\b/i, 'card', 'one-or-more'],
  [/^1\+/, 'card', 'one-or-more'],
  [/^\|o\b/i, 'card', 'zero-or-one'],
  [/^zero or one\b/i, 'card', 'zero-or-one'],
  [/^zero or more\b/i, 'card', 'zero-or-more'],
  [/^zero or many\b/i, 'card', 'zero-or-more'],
  [/^0\+/, 'card', 'zero-or-more'],
  [/^\}o\b/i, 'card', 'zero-or-more'],
  [/^many\(0\)/i, 'card', 'zero-or-more'],
  [/^many\(1\)/i, 'card', 'one-or-more'],
  [/^many\b/i, 'card', 'zero-or-more'],
  [/^\}\|/, 'card', 'one-or-more'],
  [/^one\b/i, 'card', 'only-one'],
  [/^only one\b/i, 'card', 'only-one'],
  [/^[0-9]+\.[0-9]+/, 'name', false],
  // A 1 before a name, a number or a stroke is a cardinality
  [/^1(?=[ \t]+[A-Za-z_"'])/, 'card', 'only-one'],
  [/^1(?=[ \t]+[0-9])/, 'card', 'only-one'],
  [/^1(?=--|\.\.|\.-|-\.)/, 'card', 'only-one'],
  [/^[0-9]+/, 'name', false],
  [/^\|\|/, 'card', 'only-one'],
  [/^o\|/i, 'card', 'zero-or-one'],
  [/^o\{/i, 'card', 'zero-or-more'],
  [/^\|\{/, 'card', 'one-or-more'],
  [/^u(?=[.\-|])/i, 'card', 'md-parent'],
  [/^\.\./, 'rel', false],
  [/^--/, 'rel', true],
  [/^to\b/i, 'rel', true],
  [/^optionally to\b/i, 'rel', false],
  [/^\.-/, 'rel', false],
  [/^-\./, 'rel', false],
  [/^(?:[\u0080-￿]|[\w*.-])+/, 'name', false],
];

const KEYWORDS: Array<[RegExp, 'style' | 'classDef' | 'class' | 'subgraph' | 'end']> = [
  [/^style\b/i, 'style'], [/^classDef\b/i, 'classDef'], [/^class\b/i, 'class'], [/^subgraph\b/i, 'subgraph'], [/^end\b/i, 'end'],
];

/** `s` without a %% comment after it, outside quotes */
function uncomment(s: string): string {
  let quote = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') quote = !quote;
    else if (!quote && s.startsWith('%%', i)) return s.slice(0, i);
  }
  return s;
}

/** A label as written to what it shows: one quoted string unquoted, and
 *  markdown's emphasis markers dropped, as Mermaid reads it as markdown */
function label(raw: string): string {
  const t = raw.trim();
  const q = /^"([^"]*)"$/.exec(t);
  return decodeLabel('`' + (q ? q[1] : t) + '`');
}

/** The tokens of `src`, whose first line is line `firstLine` */
function tokenize(src: string, firstLine: number): Tok[] {
  const out: Tok[] = [];
  let i = 0, line = firstLine;
  const rest = () => src.slice(i);
  const toEol = () => { const e = src.indexOf('\n', i); const s = src.slice(i, e < 0 ? src.length : e); i = e < 0 ? src.length : e; return s; };
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '\n') { out.push({ t: 'nl', line }); line++; i++; continue; }
    if (src.startsWith('%%', i)) { toEol(); continue; }
    const r = rest();
    let m: RegExpExecArray | null;
    if (/^accTitle\s*:/.test(r) || /^accDescr\s*:/.test(r)) { toEol(); continue; }
    if ((m = /^accDescr\s*\{[^}]*\}?/.exec(r))) { line += m[0].split('\n').length - 1; i += m[0].length; continue; }
    if ((m = /^direction\s+(TB|BT|RL|LR)/i.exec(r))) { out.push({ t: 'direction', v: m[1].toUpperCase() as ErDirection, line }); toEol(); continue; }
    if (c === '"') {
      if ((m = /^"([^"%\r\n\v\b\\]+)"/.exec(r))) out.push({ t: 'name', v: m[1], line });
      else if ((m = /^"([^"]*)"/.exec(r))) out.push({ t: 'word', v: m[1], line });
      else throw new MermaidError('A quote with no end', line);
      line += m[0].split('\n').length - 1;
      i += m[0].length;
      continue;
    }
    if (c === '{') {
      const start = line;
      const { attrs, end, lines } = readBlock(src, i + 1, line);
      out.push({ t: 'block', attrs, line: start });
      line += lines;
      i = end;
      continue;
    }
    if (r.startsWith(':::')) { out.push({ t: ':::', line }); i += 3; continue; }
    if (c === ':') {
      i++;
      // A quoted label ends at its closing quote, and what follows is read
      // on; an unquoted one is the rest of its line
      const q = /^[ \t]*"([^"]*)"/.exec(src.slice(i));
      if (q) {
        out.push({ t: 'label', v: label(q[1]), line });
        line += q[0].split('\n').length - 1;
        i += q[0].length;
      } else out.push({ t: 'label', v: label(uncomment(toEol())), line });
      continue;
    }
    if (c === ',') { out.push({ t: ',', line }); i++; continue; }
    if (c === '[') {
      // Its ], on its line, outside quotes
      let e = -1;
      for (let j = i + 1, quote = false; j < src.length && src[j] !== '\n'; j++) {
        if (src[j] === '"') quote = !quote;
        else if (src[j] === ']' && !quote) { e = j; break; }
      }
      if (e < 0) throw new MermaidError('A [ with no ]', line);
      out.push({ t: 'alias', v: label(src.slice(i + 1, e)), line });
      i = e + 1;
      continue;
    }
    const kw = KEYWORDS.find(([re]) => re.test(r));
    if (kw) {
      const [re, t] = kw;
      i += re.exec(r)![0].length;
      if (t === 'style' || t === 'classDef') {
        const body = uncomment(toEol()).trim().replace(/\s*;+$/, '');
        // Names, with commas between and maybe spaces around them, then styles
        const sp = /^((?:[^\s,]+\s*,\s*)*[^\s,]+)\s+(.+)$/.exec(body);
        if (!sp) throw new MermaidError('Expected ' + t + ' with names and styles', line);
        out.push({ t, ids: sp[1].split(',').map(s => s.trim()).filter(Boolean), spec: sp[2], line });
      } else out.push({ t, line });
      continue;
    }
    const mark = MARKS.find(([re]) => re.test(r));
    if (!mark) throw new MermaidError('Unexpected "' + c + '"', line);
    const [re, t, v] = mark;
    const text = re.exec(r)![0];
    if (t === 'card') out.push({ t, v: v as Cardinality, line });
    else if (t === 'rel') out.push({ t, identifying: v as boolean, line });
    else out.push({ t: 'name', v: text, line });
    i += text.length;
  }
  return out;
}

type BlockTok = { t: 'word' | 'key' | 'comment' | '?' | ','; v: string; line: number };

/** The attributes of the block that starts at `start`, after its {, on
 *  line `line`: where it ends, after its }, and how many lines it spans */
function readBlock(src: string, start: number, line: number): { attrs: ErAttribute[]; end: number; lines: number } {
  const toks: BlockTok[] = [];
  const first = line;
  let i = start;
  for (;;) {
    if (i >= src.length) throw new MermaidError('An attribute block has no }', first);
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (src.startsWith('%%', i)) { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e; continue; }
    if (c === '}') { i++; break; }
    const r = src.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^(?:PK|FK|UK)(?![A-Za-z0-9_])/i.exec(r))) toks.push({ t: 'key', v: m[0], line });
    else if ((m = /^[^\s}"]*~[^\n]*~[^\s}"]*/.exec(r))) toks.push({ t: 'word', v: m[0], line });
    else if ((m = /^[*A-Za-z_À-￿][A-Za-z0-9\-_[\]().,À-￿*]*/.exec(r))) toks.push({ t: 'word', v: m[0], line });
    else if ((m = /^`([^`]+)`/.exec(r))) toks.push({ t: 'word', v: m[1], line });
    else if ((m = /^"([^"]*)"/.exec(r))) toks.push({ t: 'comment', v: m[1], line });
    else if (c === '?' || c === ',') { toks.push({ t: c, v: c, line }); i++; continue; }
    else throw new MermaidError('Unexpected "' + c + '" in an attribute block', line);
    line += m[0].split('\n').length - 1;
    i += m[0].length;
  }

  const attrs: ErAttribute[] = [];
  let k = 0;
  while (k < toks.length) {
    const type = toks[k++];
    if (type.t !== 'word') throw new MermaidError('Expected an attribute\'s type, not "' + type.v + '"', type.line);
    let typeText = type.v;
    if (toks[k]?.t === '?') { typeText += '?'; k++; }
    const name = toks[k++];
    if (!name || (name.t !== 'word' && name.t !== 'key')) throw new MermaidError('Attribute ' + typeText + ' has no name', type.line);
    const keys: string[] = [];
    while (toks[k]?.t === 'key') {
      keys.push(toks[k++].v);
      if (toks[k]?.t === ',') {
        if (toks[k + 1]?.t !== 'key') throw new MermaidError('Expected a key after ","', toks[k].line);
        k++;
      }
    }
    let comment = '';
    if (toks[k]?.t === 'comment') comment = decodeLabel(genericTypes(toks[k++].v));
    attrs.push({ type: genericTypes(typeText), name: genericTypes(name.v), keys, comment });
  }
  return { attrs, end: i, lines: line - first };
}

const DESCRIBE: Record<Tok['t'], string> = {
  name: 'name', word: 'quoted text', label: ':', alias: '[', card: 'cardinality', rel: 'relationship', block: '{',
  style: 'style', classDef: 'classDef', direction: 'direction', nl: 'end of line', ',': ',', ':::': ':::', class: 'class', subgraph: 'subgraph', end: 'end',
};

/** The entity relationship diagram in `source`, whose first line is its header */
export function parseErDiagram(source: string, firstLine = 1): ErDiagram {
  const head = /^\s*erDiagram\b/.exec(source);
  if (!head) throw new MermaidError('Expected erDiagram', firstLine);
  const toks = tokenize(source.slice(head[0].length), firstLine);
  const d: ErDiagram = { direction: 'TB', entities: new Map(), relationships: [], subgraphs: new Map(), classDefs: new Map() };
  const classes: Array<{ ids: string[]; names: string[] }> = [];
  const styles: Array<{ ids: string[]; style: StyleProps }> = [];
  /** The subgraphs open, innermost last, each with the names in it */
  const open: Array<{ id: string; line: number; names: string[] }> = [];
  /** Each name's subgraph, the first to close that names it */
  const claimed = new Map<string, string>();
  const aliased = new Set<string>();
  /** Each relationship's line */
  const relLines: number[] = [];
  let k = 0;

  /** Every entity's and subgraph's name, each once: a subgraph named in a
   *  relationship before or after it's defined is one */
  const seen = new Set<string>();
  const count = (n: string, line: number) => {
    if (!seen.has(n) && seen.size >= MAX_ENTITIES) throw new MermaidError('Too many entities to draw (at most ' + MAX_ENTITIES + ')', line);
    seen.add(n);
  };
  const fail = (tok: Tok | undefined): never => {
    if (!tok) throw new MermaidError('Unexpected end of diagram', toks.length ? toks[toks.length - 1].line : firstLine);
    const what = 'v' in tok && typeof tok.v === 'string' && tok.t === 'name' ? '"' + tok.v + '"' : DESCRIBE[tok.t];
    throw new MermaidError('Unexpected ' + what, tok.line);
  };
  const entity = (name: string, line: number): ErEntity => {
    let e = d.entities.get(name);
    if (!e) {
      count(name, line);
      e = { id: name, label: label(name), attributes: [], classes: [], style: {} };
      d.entities.set(name, e);
    }
    open[open.length - 1]?.names.push(name);
    return e;
  };
  const name = (): { v: string; line: number } => {
    const tok = toks[k];
    if (tok?.t !== 'name') return fail(tok);
    k++;
    if (tok.v === '') throw new MermaidError('An entity needs a name', tok.line);
    return tok;
  };
  const idList = (): string[] => {
    const ids = [name().v];
    while (toks[k]?.t === ',') { k++; ids.push(name().v); }
    return ids;
  };
  const card = (): Cardinality => { const tok = toks[k]; if (tok?.t !== 'card') return fail(tok); k++; return tok.v; };

  while (k < toks.length) {
    const tok = toks[k];
    switch (tok.t) {
      case 'nl': k++; break;
      case 'direction': k++; if (!open.length) d.direction = tok.v; break;
      case 'style': k++; styles.push({ ids: tok.ids, style: parseStyle(tok.spec) }); break;
      case 'classDef': {
        k++;
        const style = parseStyle(tok.spec);
        // A class defined again keeps what it had, the later properties winning
        for (const id of tok.ids) d.classDefs.set(id, { ...d.classDefs.get(id), ...style });
        break;
      }
      case 'class': { k++; const ids = idList(); classes.push({ ids, names: idList() }); break; }
      case 'subgraph': {
        k++;
        const id = name();
        let title = label(id.v);
        if (toks[k]?.t === 'alias') title = (toks[k++] as { v: string }).v;
        if (k < toks.length && toks[k].t !== 'nl') fail(toks[k]);
        if (d.subgraphs.has(id.v)) throw new MermaidError('Subgraph ' + id.v + ' is defined twice', id.line);
        count(id.v, id.line);
        open[open.length - 1]?.names.push(id.v);
        d.subgraphs.set(id.v, { id: id.v, title, classes: [], style: {} });
        open.push({ id: id.v, line: id.line, names: [] });
        break;
      }
      case 'end': {
        k++;
        const sg = open.pop();
        if (!sg) throw new MermaidError('end without a subgraph', tok.line);
        for (const n of sg.names) if (n !== sg.id && !claimed.has(n)) claimed.set(n, sg.id);
        break;
      }
      case 'name': {
        const a = name();
        const first = entity(a.v, a.line);
        const cls: string[][] = [];
        const hasAlias = toks[k]?.t === 'alias';
        if (hasAlias) {
          const alias = (toks[k++] as { v: string }).v;
          if (!aliased.has(a.v) && alias) { first.label = alias; aliased.add(a.v); }
        }
        if (toks[k]?.t === ':::') { k++; cls.push(idList()); }
        const next = toks[k];
        // An entity with an alias is no relationship's first
        if (next?.t === 'card' && hasAlias) fail(next);
        if (next?.t === 'card') {
          const fromCardinality = card();
          const rel = toks[k];
          if (rel?.t !== 'rel') return fail(rel);
          k++;
          const toCardinality = card();
          const b = name();
          const second = entity(b.v, b.line);
          if (toks[k]?.t === ':::') { k++; for (const c of idList()) if (!second.classes.includes(c)) second.classes.push(c); }
          const lbl = toks[k];
          if (lbl?.t !== 'label') throw new MermaidError('A relationship needs a label after a colon', b.line);
          k++;
          if (d.relationships.length >= MAX_EDGES) throw new MermaidError('Too many relationships to draw (at most ' + MAX_EDGES + ')', a.line);
          d.relationships.push({ from: a.v, to: b.v, fromCardinality, toCardinality, identifying: rel.identifying, label: lbl.v });
          relLines.push(a.line);
        } else if (next?.t === 'block') {
          k++;
          pushAll(first.attributes, next.attrs);
        }
        for (const c of cls.flat()) if (!first.classes.includes(c)) first.classes.push(c);
        break;
      }
      default: fail(tok);
    }
  }
  if (open.length) {
    const top = open[open.length - 1];
    throw new MermaidError('Subgraph ' + top.id + ' has no end', top.line);
  }

  // A name that is a subgraph's names the subgraph, not an entity: the
  // classes given it with ::: are the subgraph's
  for (const [id, sg] of d.subgraphs) {
    for (const c of d.entities.get(id)?.classes ?? []) if (!sg.classes.includes(c)) sg.classes.push(c);
    d.entities.delete(id);
  }
  d.relationships.forEach((r, i) => {
    if (r.from === r.to && d.subgraphs.has(r.from)) throw new MermaidError('A relationship of subgraph ' + r.from + ' to itself can\'t be drawn', relLines[i]);
  });
  for (const [n, sg] of claimed) {
    const e = d.entities.get(n);
    if (e) { e.subgraph = sg; continue; }
    const s = d.subgraphs.get(n);
    // A subgraph inside another, unless that would put it inside itself
    if (s && !s.parent) {
      let cycle = false;
      for (let p: string | undefined = sg; p; p = d.subgraphs.get(p)!.parent) if (p === n) { cycle = true; break; }
      if (!cycle) s.parent = sg;
    }
  }
  // In the order defined, but each parent before its children
  const ordered = new Map<string, ErSubgraph>();
  const visit = (sg: ErSubgraph) => {
    if (ordered.has(sg.id)) return;
    if (sg.parent) visit(d.subgraphs.get(sg.parent)!);
    ordered.set(sg.id, sg);
  };
  for (const sg of d.subgraphs.values()) visit(sg);
  d.subgraphs = ordered;

  for (const { ids, names } of classes) for (const id of ids) {
    const target = d.entities.get(id) ?? d.subgraphs.get(id);
    if (target) for (const c of names) if (!target.classes.includes(c)) target.classes.push(c);
  }
  for (const { ids, style } of styles) for (const id of ids) {
    const target = d.entities.get(id) ?? d.subgraphs.get(id);
    if (target) Object.assign(target.style, style);
  }
  return d;
}
