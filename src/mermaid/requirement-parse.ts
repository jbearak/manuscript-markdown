// Mermaid requirement diagram source (`requirementDiagram`) read into
// requirements, elements and the relationships between them, as Mermaid
// 12's grammar and requirement database read it:
//
// - A requirement is one of six types (`requirement`,
//   `functionalRequirement`, …, `designConstraint`), a name and a `{ … }`
//   body of `id`, `text`, `risk` (low, medium, high) and `verifymethod`
//   (analysis, inspection, test, demonstration); an element is `element`,
//   a name and a body of `type` and `docref`. The `{` ends the name's line
//   and the `}` stands on a line of its own; each field is a line, a
//   quoted value running on over lines to its closing quote. A field given
//   twice keeps its first value (Mermaid's grammar sets the fields from the
//   last up); a name defined twice as one kind keeps its first
//   definition. A requirement and an element may share a name, and both
//   are drawn; the name then means the requirement, in a relationship, a
//   style or a class, as Mermaid's database looks requirements up first.
// - The fields shown are those given, in Mermaid's order and words: ID,
//   Text, Risk, Verification for a requirement; Type, Doc Ref for an
//   element.
// - A relationship is `source - type -> target` or `target <- type -
//   source`, its type one of contains, copies, derives, satisfies,
//   verifies, refines and traces. Both ends must be defined, before or
//   after it (Mermaid can't draw one to a name it doesn't know).
// - Names and values are quoted or not; an unquoted name stops at what
//   Mermaid's lexer stops it at (`:`, `,`, `{`, `<`, `>`, `-`, `=`), an
//   unquoted value is the rest of its line, %% and # and all.
// - A %% or # comment may end a line where Mermaid's lexer reads one: after
//   a direction, a definition's { or }, a risk or a verification method,
//   and a quoted value, right after its quote too. After a relationship,
//   where Mermaid's lexer reads it into the last name, it's a comment where
//   that name is defined without it. Nothing inside quotes is a comment.
// - Markdown emphasis in names and values is shown as plain text: its
//   delimiters are dropped where CommonMark pairs them, not an _ inside a
//   word.
// - Keywords and field names are read whatever their case, as Mermaid's
//   lexer reads them.
// - classDef, class, ::: (on a definition or after it) and style are read
//   whatever order they come in. A % outside quotes in a style, classDef or
//   class line is an error, as Mermaid's lexer has none there.
//
// Accessibility lines and comments (`%%`, and `#` at a line's start) are
// dropped; anything else is an error naming its line.

import { decodeLabel, MAX_EDGES, MermaidError, parseStyle, type StyleProps } from './common';

/** The most requirements and elements a diagram may have: past these,
 *  layout would take too long to run on each keystroke */
export const MAX_REQUIREMENTS = 250;

export type RequirementDirection = 'TB' | 'BT' | 'LR' | 'RL';
export type RelationshipType = 'contains' | 'copies' | 'derives' | 'satisfies' | 'verifies' | 'refines' | 'traces';

export interface RequirementNode {
  /** Its name as written, which relationships name it by */
  name: string;
  /** Its name as shown */
  label: string;
  element: boolean;
  /** What its «» header shows: Requirement, Functional Requirement, …, or Element */
  type: string;
  /** The fields given, each its name as shown and its value, in Mermaid's order */
  fields: Array<[string, string]>;
  classes: string[];
  style: StyleProps;
}

/** What sets apart the key of an element named as a requirement is */
export const ELEMENT_KEY = '\u0000element';

export interface RequirementRelationship { from: string; to: string; type: RelationshipType }

export interface RequirementDiagram {
  direction: RequirementDirection;
  /** In the order defined, each by its name, but an element named as a
   *  requirement is, which is by its name and ELEMENT_KEY */
  nodes: Map<string, RequirementNode>;
  relationships: RequirementRelationship[];
  classDefs: Map<string, StyleProps>;
}

const TYPES: Record<string, string> = {
  requirement: 'Requirement',
  functionalrequirement: 'Functional Requirement',
  interfacerequirement: 'Interface Requirement',
  performancerequirement: 'Performance Requirement',
  physicalrequirement: 'Physical Requirement',
  designconstraint: 'Design Constraint',
  element: 'Element',
};

/** Each kind's fields: as written (lowercased), as shown, and the values
 *  it may take, where they're Mermaid's enumerations */
const FIELDS: Record<'requirement' | 'element', Array<[string, string, Record<string, string>?]>> = {
  requirement: [
    ['id', 'ID'],
    ['text', 'Text'],
    ['risk', 'Risk', { low: 'Low', medium: 'Medium', high: 'High' }],
    ['verifymethod', 'Verification', { analysis: 'Analysis', inspection: 'Inspection', test: 'Test', demonstration: 'Demonstration' }],
  ],
  element: [['type', 'Type'], ['docref', 'Doc Ref']],
};

const RELATIONSHIPS = 'contains|copies|derives|satisfies|verifies|refines|traces';
/** A name: quoted, or as Mermaid's unquoted string, up to a mark it stops
 *  at, ending on no space (so the spaces after it are read once, not
 *  tried both ways on a long line) */
const NAME = '"[^"\\n]*"|[\\p{L}\\p{N}_](?:[^:,{}<>\\-="\\n]*[^:,{}<>\\-="\\s])?';
// Its classes start and end on no space, so no two runs of spaces overlap
const DEFINITION = new RegExp('^(\\w+)\\s+(' + NAME + ')\\s*(?::::\\s*([^{\\s](?:[^{]*[^{\\s])?)\\s*)?\\{$', 'iu');
const ARROW_RIGHT = new RegExp('^(' + NAME + ')\\s*-\\s*(' + RELATIONSHIPS + ')\\s*->\\s*(' + NAME + ')$', 'iu');
const ARROW_LEFT = new RegExp('^(' + NAME + ')\\s*<-\\s*(' + RELATIONSHIPS + ')\\s*-\\s*(' + NAME + ')$', 'iu');
const CLASS_SHORTHAND = new RegExp('^(' + NAME + ')\\s*:::\\s*(\\S.*)$', 'u');
/** Names, with commas between and maybe spaces around them, then the rest */
const ID_LIST = /^((?:"[^"]*"|[^\s,"]+)(?:\s*,\s*(?:"[^"]*"|[^\s,"]+))*)\s+(.+)$/;

/** A name or value as written to its text: a quoted one unquoted, an
 *  unquoted one trimmed */
function unquote(raw: string): string {
  const t = raw.trim();
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

const isSpace = (c: string) => c === '' || /\s/u.test(c);
const isPunct = (c: string) => /[\p{P}\p{S}]/u.test(c);

/** `s` without markdown's emphasis delimiters, paired as CommonMark pairs
 *  them: runs of * or _ (not one escaped by a backslash, which is the character
 *  itself), which open where left-flanking and close where
 *  right-flanking (a run of _ inside a word does neither); a closer takes
 *  the latest opener of its character that the rule of three allows, two
 *  of each run where both have two, again while it has any left, and
 *  what was opened between them is text. A closer that finds no opener
 *  marks where the next of its kind stops looking, so the pairing runs in
 *  time linear in `s`. */
function plain(s: string): string {
  interface Run { char: string; at: number; size: number; rest: number; open: boolean; close: boolean }
  const runs: Run[] = [];
  for (const m of s.matchAll(/\\[*_]|\*+|_+/g)) {
    // An escaped * or _ is that character, opening and closing nothing
    if (m[0][0] === '\\') { runs.push({ char: m[0][1], at: m.index, size: 2, rest: 1, open: false, close: false }); continue; }
    const before = s[m.index - 1] ?? '', after = s[m.index + m[0].length] ?? '', char = m[0][0];
    const left = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
    const right = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
    runs.push({
      char, at: m.index, size: m[0].length, rest: m[0].length,
      open: char === '*' ? left : left && (!right || isPunct(before)),
      close: char === '*' ? right : right && (!left || isPunct(after)),
    });
  }
  const stack: Run[] = [];
  /** For each kind of closer, the stack's height below which it found none */
  const bottom = new Map<string, number>();
  for (const closer of runs) {
    const key = closer.char + (closer.size % 3) + closer.open;
    while (closer.close && closer.rest > 0) {
      const floor = bottom.get(key) ?? 0;
      let j = stack.length - 1;
      for (; j >= floor; j--) {
        const o = stack[j];
        const threes = (closer.open || o.close) && (o.size + closer.size) % 3 === 0 && !(o.size % 3 === 0 && closer.size % 3 === 0);
        if (o.char === closer.char && !threes) break;
      }
      if (j < floor) { bottom.set(key, stack.length); break; }
      const o = stack[j], use = o.rest >= 2 && closer.rest >= 2 ? 2 : 1;
      o.rest -= use;
      closer.rest -= use;
      stack.length = o.rest > 0 ? j + 1 : j;
      for (const [k, h] of bottom) if (h > stack.length) bottom.set(k, stack.length);
    }
    if (closer.open && closer.rest > 0) stack.push(closer);
  }
  let out = '', at = 0;
  for (const r of runs) { out += s.slice(at, r.at) + r.char.repeat(r.rest); at = r.at + r.size; }
  return out + s.slice(at);
}

/** Text as shown: Mermaid reads it as markdown, whose emphasis is drawn
 *  plain; <br> is a line break, entity codes their characters */
function shown(raw: string): string {
  return decodeLabel(plain(raw));
}

/** `a, "b, c" ,d` as names, at the commas outside quotes */
function names(list: string): string[] {
  return (list.match(/"[^"]*"|[^,"\s](?:[^,"]*[^,"\s])?/g) ?? []).map(unquote).filter(Boolean);
}

/** Where `ch` first is in `s` outside quotes, or -1 */
function outsideQuotes(s: string, ch: string): number {
  let quote = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') quote = !quote;
    else if (!quote && s[i] === ch) return i;
  }
  return -1;
}

/** `s` without a %% or # comment ending it, outside quotes, nor the spaces
 *  before that; a # only after a space or a closing quote, so `issue#5`
 *  keeps it */
function uncomment(s: string): string {
  let quote = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') quote = !quote;
    else if (!quote && (s.startsWith('%%', i) || (s[i] === '#' && (i === 0 || /\s/.test(s[i - 1]) || s[i - 1] === '"')))) return s.slice(0, i).trimEnd();
  }
  return s;
}

/** A comment, or nothing, to the end of a line */
const COMMENT_TO_END = '\\s*(?:(?:%%|#).*)?$';

/** The relationship `text` is, if it is one: `a <- t - b` is b's to a */
function relationship(text: string): RequirementRelationship | undefined {
  const right = ARROW_RIGHT.exec(text), m = right ?? ARROW_LEFT.exec(text);
  if (!m) return undefined;
  const [a, b] = [unquote(m[1]), unquote(m[3])];
  return { from: right ? a : b, to: right ? b : a, type: m[2].toLowerCase() as RelationshipType };
}

/** The requirement diagram in `source`, whose first line is its header */
export function parseRequirementDiagram(source: string, firstLine = 1): RequirementDiagram {
  const lines = source.split('\n');
  if (!/^\s*requirementDiagram\s*(?:%%.*)?$/.test(lines[0])) throw new MermaidError('Expected requirementDiagram on a line of its own', firstLine);
  const d: RequirementDiagram = { direction: 'TB', nodes: new Map(), relationships: [], classDefs: new Map() };
  const classes: Array<{ ids: string[]; names: string[] }> = [];
  const styles: Array<{ ids: string[]; style: StyleProps }> = [];
  /** Each relationship's readings, as written and without a comment
   *  ending it, and its line */
  const rels: Array<{ readings: RequirementRelationship[]; line: number }> = [];
  const defined: RequirementNode[] = [];
  const seen = { requirement: new Set<string>(), element: new Set<string>() };

  for (let i = 1; i < lines.length; i++) {
    const line = firstLine + i;
    const text = lines[i].replace(/\r$/, '').trim();
    if (text === '' || text.startsWith('%%') || text.startsWith('#')) continue;
    // Keywords in any case, as Mermaid's lexer reads them
    if (/^acc(Title|Descr)\s*:/i.test(text)) continue;
    if (/^accDescr\s*\{/i.test(text)) {
      while (i < lines.length && !lines[i].includes('}')) i++;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = new RegExp('^direction\\s+(TB|BT|LR|RL)' + COMMENT_TO_END, 'i').exec(text))) { d.direction = m[1].toUpperCase() as RequirementDirection; continue; }
    if ((m = /^(style|classDef|class)\s+(.*)$/i.exec(text))) {
      const kw = m[1].toLowerCase();
      // Mermaid's lexer has no % in a style, so a %% comment is an error
      if (outsideQuotes(m[2], '%') >= 0) throw new MermaidError('Unexpected % in ' + m[1], line);
      // Without the spaces and semicolons ending it (not by a regex, which
      // would try each space in a long run)
      let end = m[2].length;
      while (end > 0 && /[\s;]/.test(m[2][end - 1])) end--;
      const body = m[2].slice(0, end);
      const sp = ID_LIST.exec(body);
      if (!sp) throw new MermaidError('Expected ' + m[1] + ' with names and ' + (kw === 'class' ? 'classes' : 'styles'), line);
      const ids = names(sp[1]);
      if (kw === 'class') {
        classes.push({ ids, names: names(sp[2]) });
      } else if (kw === 'style') {
        styles.push({ ids, style: parseStyle(sp[2]) });
      } else {
        const style = parseStyle(sp[2]);
        // A class defined again keeps what it had, the later properties winning
        for (const id of ids) d.classDefs.set(id, { ...d.classDefs.get(id), ...style });
      }
      continue;
    }
    // A comment may follow the { that ends it, the first outside quotes
    const brace = outsideQuotes(text, '{');
    const definition = brace >= 0 && new RegExp('^' + COMMENT_TO_END).test(text.slice(brace + 1)) ? text.slice(0, brace + 1) : text;
    if (definition.endsWith('{') && (m = DEFINITION.exec(definition)) && TYPES[m[1].toLowerCase()]) {
      const kind = m[1].toLowerCase() === 'element' ? 'element' : 'requirement';
      const name = unquote(m[2]);
      const values = new Map<string, string>();
      const start = line;
      for (;;) {
        i++;
        if (i >= lines.length) throw new MermaidError('The body of ' + name + ' has no }', start);
        const l = lines[i].replace(/\r$/, '').trim();
        const at = firstLine + i;
        if (new RegExp('^\\}' + COMMENT_TO_END).test(l)) break;
        if (l === '' || l.startsWith('%%') || l.startsWith('#')) continue;
        const f = /^(\w+)\s*:(.*)$/.exec(l);
        const field = f && FIELDS[kind].find(([k]) => k === f[1].toLowerCase());
        if (!f || !field) throw new MermaidError('Expected ' + (kind === 'element' ? 'type or docref' : 'id, text, risk or verifymethod') + ' in ' + name, at);
        const allowed = field[2];
        let raw = f[2].trim(), value: string;
        if (raw.startsWith('"')) {
          // Quoted: on to the closing quote, over lines, then maybe a comment
          let close = raw.indexOf('"', 1);
          while (close < 0) {
            if (++i >= lines.length) throw new MermaidError('A quote with no end', at);
            const next = lines[i].replace(/\r$/, '').trim(), q = next.indexOf('"');
            if (q >= 0) close = raw.length + 1 + q;
            raw += '\n' + next;
          }
          if (!new RegExp('^' + COMMENT_TO_END).test(raw.slice(close + 1))) throw new MermaidError('Unexpected text after the quoted ' + f[1], at);
          value = raw.slice(1, close);
        } else value = allowed ? new RegExp('^(\\w+)' + COMMENT_TO_END).exec(raw)?.[1] ?? raw : raw;
        if (!value) throw new MermaidError(f[1] + ' needs a value', at);
        if (allowed) {
          const v = allowed[value.toLowerCase()];
          if (!v) throw new MermaidError(f[1] + ' is one of ' + Object.keys(allowed).join(', ') + ', not "' + value + '"', at);
          if (!values.has(field[0])) values.set(field[0], v);
        } else if (!values.has(field[0])) values.set(field[0], shown(value));
      }
      if (!seen[kind].has(name)) {
        if (defined.length >= MAX_REQUIREMENTS) throw new MermaidError('Too many requirements and elements to draw (at most ' + MAX_REQUIREMENTS + ')', start);
        seen[kind].add(name);
        const fields: Array<[string, string]> = [];
        for (const [k, label] of FIELDS[kind]) if (values.has(k)) fields.push([label, values.get(k)!]);
        defined.push({ name, label: shown(name), element: kind === 'element', type: TYPES[m[1].toLowerCase()], fields, classes: [], style: {} });
      }
      if (m[3]) classes.push({ ids: [name], names: names(m[3]) });
      continue;
    }
    const bare = uncomment(text);
    const readings = [...new Set([text, bare])].map(relationship).filter((r): r is RequirementRelationship => !!r);
    if (readings.length) {
      if (rels.length >= MAX_EDGES) throw new MermaidError('Too many relationships to draw (at most ' + MAX_EDGES + ')', line);
      rels.push({ readings, line });
      continue;
    }
    const first = /^(\w+)\s/.exec(text);
    if (first && TYPES[first[1].toLowerCase()]) throw new MermaidError('Expected ' + first[1] + ', a name and { at the end of the line', line);
    if ((m = CLASS_SHORTHAND.exec(text))) { classes.push({ ids: [unquote(m[1])], names: names(m[2]) }); continue; }
    throw new MermaidError('Unexpected "' + (text.length > 40 ? text.slice(0, 40) + '…' : text) + '"', line);
  }

  for (const n of defined) d.nodes.set(n.element && seen.requirement.has(n.name) ? n.name + ELEMENT_KEY : n.name, n);
  for (const { readings, line } of rels) {
    const r = readings.find(x => d.nodes.has(x.from) && d.nodes.has(x.to));
    if (!r) {
      const missing = [readings[0].from, readings[0].to].find(n => !d.nodes.has(n));
      throw new MermaidError(missing + ' is not a requirement or an element', line);
    }
    d.relationships.push(r);
  }
  for (const { ids, names: cls } of classes) for (const id of ids) {
    const node = d.nodes.get(id);
    if (node) for (const c of cls) if (!node.classes.includes(c)) node.classes.push(c);
  }
  for (const { ids, style } of styles) for (const id of ids) {
    const node = d.nodes.get(id);
    if (node) Object.assign(node.style, style);
  }
  return d;
}
