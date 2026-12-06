// Mermaid requirement diagram source (`requirementDiagram`) read into
// requirements, elements and the relationships between them, as Mermaid
// 12's grammar and requirement database read it:
//
// - A requirement is one of six types (`requirement`,
//   `functionalRequirement`, …, `designConstraint`), a name and a `{ … }`
//   body of `id`, `text`, `risk` (low, medium, high) and `verifymethod`
//   (analysis, inspection, test, demonstration); an element is `element`,
//   a name and a body of `type` and `docref`. The `{` ends the name's line
//   and the `}` stands on a line of its own; each field is a line. A field
//   given twice keeps its last value; a name defined twice, as either kind,
//   keeps its first definition.
// - The fields shown are those given, in Mermaid's order and words: ID,
//   Text, Risk, Verification for a requirement; Type, Doc Ref for an
//   element.
// - A relationship is `source - type -> target` or `target <- type -
//   source`, its type one of contains, copies, derives, satisfies,
//   verifies, refines and traces. Both ends must be defined, before or
//   after it (Mermaid can't draw one to a name it doesn't know).
// - Names and values are quoted or not; an unquoted name stops at what
//   Mermaid's lexer stops it at (`:`, `,`, `{`, `<`, `>`, `-`, `=`), an
//   unquoted value is the rest of its line. Markdown emphasis in them is
//   shown as plain text.
// - Keywords and field names are read whatever their case, as Mermaid's
//   lexer reads them.
// - classDef, class, ::: (on a definition or after it) and style are read
//   whatever order they come in.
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

export interface RequirementRelationship { from: string; to: string; type: RelationshipType }

export interface RequirementDiagram {
  direction: RequirementDirection;
  /** In the order defined */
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
const DEFINITION = new RegExp('^(\\w+)\\s+(' + NAME + ')\\s*(?::::\\s*([^{]+?))?\\s*\\{$', 'iu');
const ARROW_RIGHT = new RegExp('^(' + NAME + ')\\s*-\\s*(' + RELATIONSHIPS + ')\\s*->\\s*(' + NAME + ')$', 'iu');
const ARROW_LEFT = new RegExp('^(' + NAME + ')\\s*<-\\s*(' + RELATIONSHIPS + ')\\s*-\\s*(' + NAME + ')$', 'iu');
const CLASS_SHORTHAND = new RegExp('^(' + NAME + ')\\s*:::\\s*(.+)$', 'u');
/** Names, with commas between and maybe spaces around them, then the rest */
const ID_LIST = /^((?:"[^"]*"|[^\s,"]+)(?:\s*,\s*(?:"[^"]*"|[^\s,"]+))*)\s+(.+)$/;

/** A name or value as written to its text: a quoted one unquoted, an
 *  unquoted one trimmed */
function unquote(raw: string): string {
  const t = raw.trim();
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

/** Text as shown: Mermaid reads it as markdown, whose emphasis markers
 *  (`**`, `__`, `*`, `_`) are dropped, its text drawn plain */
function shown(raw: string): string {
  return decodeLabel('`' + raw.replace(/__(.+?)__/g, '$1') + '`');
}

/** `a, "b c" ,d` as names */
function names(list: string): string[] {
  return list.split(/\s*,\s*/).map(unquote).filter(Boolean);
}

/** The requirement diagram in `source`, whose first line is its header */
export function parseRequirementDiagram(source: string, firstLine = 1): RequirementDiagram {
  const lines = source.split('\n');
  if (!/^\s*requirementDiagram\s*(?:%%.*)?$/.test(lines[0])) throw new MermaidError('Expected requirementDiagram on a line of its own', firstLine);
  const d: RequirementDiagram = { direction: 'TB', nodes: new Map(), relationships: [], classDefs: new Map() };
  const classes: Array<{ ids: string[]; names: string[] }> = [];
  const styles: Array<{ ids: string[]; style: StyleProps }> = [];
  const relLines: number[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = firstLine + i;
    const text = lines[i].replace(/\r$/, '').trim();
    if (text === '' || text.startsWith('%%') || text.startsWith('#')) continue;
    if (/^acc(Title|Descr)\s*:/.test(text)) continue;
    if (/^accDescr\s*\{/.test(text)) {
      while (i < lines.length && !lines[i].includes('}')) i++;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = /^direction\s+(TB|BT|LR|RL)\s*$/i.exec(text))) { d.direction = m[1].toUpperCase() as RequirementDirection; continue; }
    if ((m = /^(style|classDef|class)\s+(.*)$/i.exec(text))) {
      const kw = m[1].toLowerCase();
      const body = m[2].replace(/\s*;+$/, '');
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
    if ((m = DEFINITION.exec(text)) && TYPES[m[1].toLowerCase()]) {
      const kind = m[1].toLowerCase() === 'element' ? 'element' : 'requirement';
      const name = unquote(m[2]);
      const values = new Map<string, string>();
      const start = line;
      for (;;) {
        i++;
        if (i >= lines.length) throw new MermaidError('The body of ' + name + ' has no }', start);
        const l = lines[i].replace(/\r$/, '').trim();
        const at = firstLine + i;
        if (l === '}') break;
        if (l === '' || l.startsWith('%%') || l.startsWith('#')) continue;
        const f = /^(\w+)\s*:(.*)$/.exec(l);
        const field = f && FIELDS[kind].find(([k]) => k === f[1].toLowerCase());
        if (!f || !field) throw new MermaidError('Expected ' + (kind === 'element' ? 'type or docref' : 'id, text, risk or verifymethod') + ' in ' + name, at);
        const value = unquote(f[2]);
        if (!value) throw new MermaidError(f[1] + ' needs a value', at);
        const allowed = field[2];
        if (allowed) {
          const v = allowed[value.toLowerCase()];
          if (!v) throw new MermaidError(f[1] + ' is one of ' + Object.keys(allowed).join(', ') + ', not "' + value + '"', at);
          values.set(field[0], v);
        } else values.set(field[0], shown(value));
      }
      if (!d.nodes.has(name)) {
        if (d.nodes.size >= MAX_REQUIREMENTS) throw new MermaidError('Too many requirements and elements to draw (at most ' + MAX_REQUIREMENTS + ')', start);
        const fields: Array<[string, string]> = [];
        for (const [k, label] of FIELDS[kind]) if (values.has(k)) fields.push([label, values.get(k)!]);
        d.nodes.set(name, { name, label: shown(name), element: kind === 'element', type: TYPES[m[1].toLowerCase()], fields, classes: [], style: {} });
      }
      if (m[3]) classes.push({ ids: [name], names: names(m[3]) });
      continue;
    }
    const right = ARROW_RIGHT.exec(text), left = right ? null : ARROW_LEFT.exec(text);
    if ((m = right ?? left)) {
      // `a <- t - b` is b's relationship to a
      const [a, b] = [unquote(m[1]), unquote(m[3])];
      if (d.relationships.length >= MAX_EDGES) throw new MermaidError('Too many relationships to draw (at most ' + MAX_EDGES + ')', line);
      d.relationships.push({ from: right ? a : b, to: right ? b : a, type: m[2].toLowerCase() as RelationshipType });
      relLines.push(line);
      continue;
    }
    if ((m = CLASS_SHORTHAND.exec(text))) { classes.push({ ids: [unquote(m[1])], names: names(m[2]) }); continue; }
    throw new MermaidError('Unexpected "' + (text.length > 40 ? text.slice(0, 40) + '…' : text) + '"', line);
  }

  d.relationships.forEach((r, k) => {
    for (const n of [r.from, r.to]) if (!d.nodes.has(n)) throw new MermaidError(n + ' is not a requirement or an element', relLines[k]);
  });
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
