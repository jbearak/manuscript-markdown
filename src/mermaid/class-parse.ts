// Mermaid class diagram source (`classDiagram`, `classDiagram-v2`) read into
// classes, lollipop interfaces, relations, notes and namespaces, as
// Mermaid 12's grammar and class database read it:
//
// - A class is made by `class`, by a `Class : member` line or by a
//   relation; a bare name makes none, nor does `note for`. Its id is its
//   name without its generic type (`Square~Shape~` is Square, shown as
//   Square<Shape>); a backtick name (`Animal Class!`) is the text inside.
// - A member with a ) is a method, any other an attribute; `<<x>>` as a
//   member is an annotation. Each keeps the order it's written in, its
//   text as Mermaid shows it (`+total() Money` is `+total() : Money`,
//   ~ pairs as <>), and its classifier: a trailing $ static, * abstract.
// - A relation's ends are named where they're written: `A <|-- B` has the
//   extension mark at A, its from end. A lollipop end (`()--`, `--()`)
//   facing a plain one is an interface of its own, one per relation.
// - Only classes, notes and namespaces go inside a namespace block; a
//   dotted name (A.B.C) makes the namespaces before it as its parents.
// - A namespace's first statement may follow its {, and its } end the
//   line of its last (namespace N { class C }). Only a quoted field (a
//   note's text) runs on over lines; a quote in a label after : is text.
// - classDef, cssClass, ::: and style are read whatever order they come
//   in; style names an existing class or nothing.
//
// Interaction (click, link, callback) and accessibility lines are read and
// dropped; anything else unknown is an error naming its line.

import { decodeLabel, MAX_EDGES, MermaidError, parseStyle, type StyleProps } from './common';

/** The most classes, interfaces and notes a diagram may have: past these,
 *  layout would take too long to run on each keystroke */
export const MAX_CLASSES = 250;

export type ClassDirection = 'TB' | 'BT' | 'LR' | 'RL';
export type RelationEnd = 'none' | 'extension' | 'composition' | 'aggregation' | 'dependency' | 'lollipop';

export interface ClassMember {
  /** As shown: visibility, name, (parameters) and : return type */
  text: string;
  classifier: '' | 'static' | 'abstract';
}

export interface ClassNode {
  id: string;
  /** Its name or label, with its generic type */
  label: string;
  annotations: string[];
  attributes: ClassMember[];
  methods: ClassMember[];
  classes: string[];
  style: StyleProps;
  namespace?: string;
}

export interface InterfaceNode { id: string; label: string }

export interface ClassRelation {
  from: string;
  to: string;
  /** The mark at `from` */
  tail: RelationEnd;
  /** The mark at `to` */
  head: RelationEnd;
  dashed: boolean;
  label: string;
  fromCardinality: string;
  toCardinality: string;
}

export interface ClassNote { id: string; text: string; target?: string; namespace?: string }

export interface ClassNamespace { id: string; title: string; parent?: string }

export interface ClassDiagram {
  direction: ClassDirection;
  classes: Map<string, ClassNode>;
  interfaces: InterfaceNode[];
  relations: ClassRelation[];
  notes: ClassNote[];
  /** Parents before their children */
  namespaces: Map<string, ClassNamespace>;
  classDefs: Map<string, StyleProps>;
}

const WORD = String.raw`[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*`;
const GENERIC_CHAR = String.raw`[^~\s"{}\[\]:<>|*()]`;
/** A class name: a backtick name or a word (with - and . between its
 *  parts), and a generic type in ~ (one may be nested) */
const NAME = '(?:`[^`]+`|' + WORD + ')(?:~(?:' + GENERIC_CHAR + '|~' + GENERIC_CHAR + '*~)*~)?';
const LABEL = String.raw`\[\s*"([^"]*)"\s*\]`;

const CLASS_RE = new RegExp('^class\\s+(' + NAME + ')\\s*(?:' + LABEL + ')?\\s*(?::::([\\w-]+))?\\s*(?:<<\\s*(.*?)\\s*>>)?\\s*(\\{.*)?$', 'u');
const RELATION_RE = new RegExp('^(' + NAME + ')\\s*(?:"([^"]*)"\\s*)?'
  // A mark may stand apart from its line, as Mermaid's lexer reads it; an o
  // only where a word ends there (jison's \\b: -- obj and --obj are links
  // to obj). Its lexer reads < and > alike, and <| and |>, at either end.
  + '(<\\||\\|>|\\*|(?<![\\p{L}\\p{N}_])o|<|>|\\(\\))?\\s*(--|\\.\\.)\\s*(\\|>|<\\||\\*|>|<|\\(\\)|o(?![\\p{L}\\p{N}_]))?'
  + '\\s*(?:"([^"]*)"\\s*)?(' + NAME + ')\\s*(?::(.*))?$', 'u');
const MEMBER_RE = new RegExp('^(' + NAME + ')\\s*:(.*)$', 'u');
const BARE_RE = new RegExp('^' + NAME + '$', 'u');
const ANNOTATION_RE = new RegExp('^<<\\s*(.*?)\\s*>>\\s*(' + NAME + ')$', 'u');
const NOTE_FOR_RE = new RegExp('^note\\s+for\\s+(' + NAME + ')\\s*"([^"]*)"$', 'u');
const NAMESPACE_RE = new RegExp('^namespace\\s+(`[^`]+`|' + WORD + ')\\s*(?:' + LABEL + ')?\\s*\\{(.*)$', 'u');

const MARKS: Record<string, RelationEnd> = { '<|': 'extension', '|>': 'extension', '*': 'composition', o: 'aggregation', '<': 'dependency', '>': 'dependency', '()': 'lollipop' };

/** A name's id and generic type: `Square~Shape~` is Square and Shape */
function splitName(raw: string): { id: string; type: string } {
  if (raw.startsWith('`')) {
    const end = raw.indexOf('`', 1);
    const rest = raw.slice(end + 1);
    return { id: raw.slice(1, end), type: rest.startsWith('~') ? rest.slice(1, -1) : '' };
  }
  const i = raw.indexOf('~');
  return i < 0 ? { id: raw, type: '' } : { id: raw.slice(0, i), type: raw.slice(i + 1, -1) };
}

/** Mermaid's generic types: in each comma-separated part, ~ pairs from the
 *  outside in as < and > (List~List~int~~ is List<List<int>>), a lone
 *  leading ~ (the package visibility) kept */
export function genericTypes(input: string): string {
  const sets = input.split(/(,)/);
  const out: string[] = [];
  const count = (s: string) => s.split('~').length - 1;
  for (let i = 0; i < sets.length; i++) {
    let set = sets[i];
    // ~K, V~ is one set split at its comma
    if (set === ',' && i > 0 && i + 1 < sets.length && count(sets[i - 1]) === 1 && count(sets[i + 1]) === 1) {
      set = sets[i - 1] + ',' + sets[i + 1];
      i++;
      out.pop();
    }
    out.push(pairTildes(set));
  }
  return out.join('');
}

function pairTildes(input: string): string {
  if (count(input) <= 1) return input;
  let lead = '';
  if (count(input) % 2 !== 0 && input.startsWith('~')) { lead = '~'; input = input.slice(1); }
  const chars = [...input];
  let first = chars.indexOf('~'), last = chars.lastIndexOf('~');
  while (first !== -1 && last !== -1 && first !== last) {
    chars[first] = '<';
    chars[last] = '>';
    first = chars.indexOf('~');
    last = chars.lastIndexOf('~');
  }
  return lead + chars.join('');

  function count(s: string): number { return s.split('~').length - 1; }
}

const VISIBILITY = ['+', '-', '#', '~'];

/** A member line as Mermaid shows it, a method where it has a ) */
function readMember(raw: string): { member: ClassMember; method: boolean } {
  const input = decodeLabel(raw.trim());
  let visibility = '', id = input, classifier = '', text: string;
  const method = input.indexOf(')') > 0;
  if (method) {
    const m = /([#+~-])?(.+)\((.*)\)([\s$*])?(.*)([$*])?/.exec(input);
    let params = '', ret = '';
    if (m) {
      visibility = m[1] ?? '';
      id = m[2];
      params = (m[3] ?? '').trim();
      classifier = (m[4] ?? '').trim();
      ret = (m[5] ?? '').trim();
      if (classifier === '' && /[$*]$/.test(ret)) { classifier = ret.slice(-1); ret = ret.slice(0, -1).trim(); }
    }
    text = visibility + genericTypes(id.trim()) + '(' + genericTypes(params) + ')' + (ret ? ' : ' + genericTypes(ret) : '');
  } else {
    if (VISIBILITY.includes(input[0])) visibility = input[0];
    if (/[$*]$/.test(input)) classifier = input.slice(-1);
    id = input.slice(visibility ? 1 : 0, classifier ? -1 : undefined);
    text = visibility + genericTypes(id.trim());
  }
  return { member: { text: text.trim(), classifier: classifier === '$' ? 'static' : classifier === '*' ? 'abstract' : '' }, method };
}

/** A line's statement, without a %% comment after it or trailing ;s (an
 *  entity code's own ; kept), and whether it ends inside a quoted field,
 *  which runs on to the next line. A quote after a label's colon
 *  (`A --> B : 3.5" disks`) is the label's text, not a field's start. */
function scan(line: string): { text: string; open: boolean } {
  let quote = false, label = false, end = line.length;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"' && !label) quote = !quote;
    else if (quote) continue;
    else if (line.startsWith('%%', i)) { end = i; break; }
    else if (line.startsWith(':::', i)) i += 2;
    else if (line[i] === ':') label = true;
  }
  let text = line.slice(0, end).trim();
  const semi = /;+$/.exec(text);
  if (semi) {
    const before = text.slice(0, semi.index);
    const entity = /#[\p{L}\p{N}]+$/u.exec(before);
    text = entity && decodeLabel(entity[0] + ';') !== entity[0] + ';' ? before + ';' : before.trimEnd();
  }
  return { text, open: quote };
}

/** `t` without its quoted fields and backtick names, whose braces are text */
function structure(t: string): string {
  return t.replace(/"[^"]*"|`[^`]*`/g, '');
}

const DIRECTIONS = new Set(['TB', 'BT', 'LR', 'RL']);

/** The class diagram in `source`, whose first line is its header */
export function parseClassDiagram(source: string, firstLine = 1): ClassDiagram {
  const lines = source.split('\n');
  if (!/^\s*classDiagram(-v2)?\s*$/.test(lines[0] ?? '')) throw new MermaidError('Expected classDiagram', firstLine);
  const d: ClassDiagram = { direction: 'TB', classes: new Map(), interfaces: [], relations: [], notes: [], namespaces: new Map(), classDefs: new Map() };
  const stack: Array<{ id: string; line: number }> = [];
  const cssClasses: Array<{ ids: string[]; cls: string }> = [];
  const styles: Array<{ id: string; style: StyleProps }> = [];
  let body: { cls: ClassNode; line: number } | undefined;
  let accDescr = false;

  /** Each class's generic type, as its first naming gave it */
  const types = new Map<string, string>();
  const size = () => d.classes.size + d.interfaces.length + d.notes.length;
  const addClass = (raw: string, line: number): ClassNode => {
    const { id, type } = splitName(raw);
    let cls = d.classes.get(id);
    if (!cls) {
      if (size() >= MAX_CLASSES) throw new MermaidError('Too many classes to draw (at most ' + MAX_CLASSES + ')', line);
      cls = { id, label: id + (type ? '<' + genericTypes(type) + '>' : ''), annotations: [], attributes: [], methods: [], classes: [], style: {} };
      d.classes.set(id, cls);
      types.set(id, type);
    }
    return cls;
  };
  const addMember = (cls: ClassNode, raw: string) => {
    const t = raw.trim();
    if (!t) return;
    const ann = /^<<(.*)>>$/.exec(t);
    if (ann) { cls.annotations.push(decodeLabel(ann[1].trim())); return; }
    const { member, method } = readMember(t);
    (method ? cls.methods : cls.attributes).push(member);
  };
  const noteText = (s: string) => decodeLabel(s).replace(/\\n/g, '\n');

  /** After a class body's }: nothing, or the }s of the namespaces it's in */
  const afterBody = (tail: string, line: number) => {
    if (!/^[\s}]*$/.test(tail)) throw new MermaidError('Unexpected "' + tail + '" after a class\'s body', line);
    for (const c of tail) {
      if (c !== '}') continue;
      if (!stack.length) throw new MermaidError('} without a namespace', line);
      stack.pop();
    }
  };

  const statement = (t: string, line: number): void => {
    const ns = stack[stack.length - 1];
    let m: RegExpExecArray | null;

    if (t === '}') {
      if (!ns) throw new MermaidError('} without a namespace', line);
      stack.pop();
      return;
    }
    // In a namespace, a } may end the line of its last statement
    if (ns && t.endsWith('}') && !structure(t).includes('{')) {
      statement(t.slice(0, -1).trim(), line);
      statement('}', line);
      return;
    }
    if ((m = NAMESPACE_RE.exec(t))) {
      const name = m[1].startsWith('`') ? m[1].slice(1, -1) : m[1];
      const id = ns ? ns.id + '.' + name : name;
      // Each dotted part a namespace inside the one before it
      const parts = id.split('.');
      for (let k = 0; k < parts.length; k++) {
        const nid = parts.slice(0, k + 1).join('.');
        const leaf = k === parts.length - 1;
        const existing = d.namespaces.get(nid);
        if (!existing) d.namespaces.set(nid, { id: nid, title: leaf && m[2] !== undefined ? decodeLabel(m[2]) : parts[k], parent: k ? parts.slice(0, k).join('.') : undefined });
        else if (leaf && m[2] !== undefined) existing.title = decodeLabel(m[2]);
      }
      stack.push({ id, line });
      // A statement may follow the {, and the } it
      if (m[3].trim()) statement(m[3].trim(), line);
      return;
    }
    if ((m = CLASS_RE.exec(t))) {
      const cls = addClass(m[1], line);
      if (m[2] !== undefined) {
        const type = types.get(cls.id);
        cls.label = decodeLabel(m[2]) + (type ? '<' + genericTypes(type) + '>' : '');
      }
      if (m[3] && !cls.classes.includes(m[3])) cls.classes.push(m[3]);
      if (m[4]) cls.annotations.push(decodeLabel(m[4]));
      if (ns) cls.namespace = ns.id;
      if (m[5]) {
        const rest = m[5].slice(1);
        const close = rest.indexOf('}');
        if (close >= 0) {
          addMember(cls, rest.slice(0, close));
          afterBody(rest.slice(close + 1).trim(), line);
        } else {
          addMember(cls, rest);
          body = { cls, line };
        }
      }
      return;
    }
    if ((m = NOTE_FOR_RE.exec(t)) || (m = /^note\s*"([^"]*)"$/.exec(t))) {
      if (size() >= MAX_CLASSES) throw new MermaidError('Too many classes to draw (at most ' + MAX_CLASSES + ')', line);
      const target = m.length > 2 ? splitName(m[1]).id : undefined;
      d.notes.push({ id: '\u0000note' + d.notes.length, text: noteText(m.length > 2 ? m[2] : m[1]), target, namespace: ns?.id });
      return;
    }
    if (ns) throw new MermaidError('Only classes, notes and namespaces can be inside a namespace', line);

    if ((m = /^direction\s+(\w+)$/.exec(t)) && DIRECTIONS.has(m[1])) { d.direction = m[1] as ClassDirection; return; }
    if ((m = /^classDef\s+([\w-]+(?:\s*,\s*[\w-]+)*)\s+(.*)$/.exec(t))) {
      // A class defined again takes the new properties on top of its old
      const style = parseStyle(m[2]);
      for (const name of m[1].split(',')) d.classDefs.set(name.trim(), { ...d.classDefs.get(name.trim()), ...style });
      return;
    }
    if ((m = /^cssClass\s+"([^"]*)"\s+([\w-]+)$/.exec(t))) { cssClasses.push({ ids: m[1].split(',').map(s => splitName(s.trim()).id), cls: m[2] }); return; }
    if ((m = /^style\s+(\S+)\s+(.*)$/.exec(t))) { styles.push({ id: m[1], style: parseStyle(m[2]) }); return; }
    if (/^(click|link|callback)\s/.test(t) || /^acc(Title|Descr)\s*:/.test(t)) return;
    if (/^accDescr\s*\{/.test(t)) { accDescr = !t.includes('}'); return; }
    if ((m = ANNOTATION_RE.exec(t))) { addClass(m[2], line).annotations.push(decodeLabel(m[1])); return; }
    if ((m = RELATION_RE.exec(t))) {
      const [, a, card1, start, stroke, end, card2, b, label] = m;
      if (d.relations.length >= MAX_EDGES) throw new MermaidError('Too many relations to draw (at most ' + MAX_EDGES + ')', line);
      const tail = start ? MARKS[start] : 'none', head = end ? MARKS[end] : 'none';
      let from: string, to: string;
      // A lollipop facing a plain end is an interface of its own
      const iface = (raw: string) => {
        if (size() >= MAX_CLASSES) throw new MermaidError('Too many classes to draw (at most ' + MAX_CLASSES + ')', line);
        const id = '\u0000interface' + d.interfaces.length;
        d.interfaces.push({ id, label: splitName(raw).id });
        return id;
      };
      if (tail === 'lollipop' && head === 'none') { to = addClass(b, line).id; from = iface(a); }
      else if (head === 'lollipop' && tail === 'none') { from = addClass(a, line).id; to = iface(b); }
      else { from = addClass(a, line).id; to = addClass(b, line).id; }
      d.relations.push({
        from, to, tail, head, dashed: stroke === '..', label: label !== undefined ? decodeLabel(label.trim()) : '',
        fromCardinality: card1 !== undefined ? decodeLabel(card1.trim()) : '', toCardinality: card2 !== undefined ? decodeLabel(card2.trim()) : '',
      });
      return;
    }
    if ((m = MEMBER_RE.exec(t))) { addMember(addClass(m[1], line), m[2]); return; }
    // A name alone makes no class, as in Mermaid
    if (BARE_RE.test(t)) return;
    throw new MermaidError('Unexpected "' + t + '"', line);
  };

  for (let i = 1; i < lines.length; i++) {
    const line = firstLine + i;
    if (body) {
      if (/^\s*%%/.test(lines[i])) continue;
      const close = lines[i].indexOf('}');
      addMember(body.cls, close < 0 ? lines[i] : lines[i].slice(0, close));
      if (close >= 0) {
        body = undefined;
        // Past the body, a %% comment is one again
        afterBody(scan(lines[i].slice(close + 1)).text.trim(), line);
      }
      continue;
    }
    if (accDescr) { if (lines[i].includes('}')) accDescr = false; continue; }
    if (/^\s*%%/.test(lines[i])) continue;
    // A quoted field (a note's text) may run over lines
    let raw = lines[i], scanned = scan(raw);
    while (scanned.open && i + 1 < lines.length) { raw += '\n' + lines[++i]; scanned = scan(raw); }
    if (scanned.text) statement(scanned.text, line);
  }
  if (body) throw new MermaidError('The body of class ' + body.cls.id + ' has no }', body.line);
  if (stack.length) {
    const top = stack[stack.length - 1];
    throw new MermaidError('Namespace ' + top.id + ' has no }', top.line);
  }

  for (const { ids, cls } of cssClasses) for (const id of ids) {
    const c = d.classes.get(id);
    if (c && !c.classes.includes(cls)) c.classes.push(cls);
  }
  for (const { id, style } of styles) {
    const c = d.classes.get(splitName(id).id);
    if (c) Object.assign(c.style, style);
  }
  return d;
}
