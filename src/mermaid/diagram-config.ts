// A diagram type's configuration, where Mermaid reads it: the front
// matter's `config:` → `<type>:` map (and its top-level `title:`), in
// block style or flow style ({…}), keys plain or quoted, and
// %%{init: …}%% (or %%{initialize: …}%%) directives anywhere in the
// source after its front matter, whose `<type>` object wins over the front
// matter, a later directive's over an earlier one's. As Mermaid has it, a
// lone directive's `config` object is the type's settings in place of its
// `<type>` one, and where there are several, `config` is dropped. As
// Mermaid reads a directive, its single quotes are double ones and the
// rest is JSON; where one isn't, none is read. Only scalar settings are
// kept, as text: what a type does with them is its own.

import { yamlScalar } from '../yaml-scalar';

export interface DiagramConfig {
  /** The front matter's top-level title */
  title?: string;
  /** Each setting's value as written: `false`, `2`, `trunk` */
  settings: Map<string, string>;
  /** The settings whose values are strings: in YAML, quoted or a plain
   *  scalar that isn't a number, boolean or null; in a directive, a JSON
   *  string. Some settings Mermaid reads only as one (a treemap's
   *  valueFormat) */
  strings: Set<string>;
}

/** A plain YAML scalar that YAML reads as no string: a number, a
 *  boolean or null (YAML 1.2's core schema) */
const YAML_NON_STRING = /^(?:[-+]?(?:\.\d+|\d+(?:\.\d*)?)(?:[eE][-+]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN)|true|True|TRUE|false|False|FALSE|null|Null|NULL|~|)$/;

/** Whether YAML reads scalar `raw` as written, before any comment (a #
 *  at the start or after a blank), as a string */
function yamlString(raw: string): boolean {
  const text = raw.trim();
  if (text.startsWith('"') || text.startsWith("'")) return true;
  let end = text.length;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) { end = i; break; }
  }
  return !YAML_NON_STRING.test(text.slice(0, end).trim());
}

/** Where a key's value lies, as far as this reader cares: at the top (where
 *  `title` and `config` are), in `config`, in `config` → `<type>` (where
 *  the settings are), or anywhere else */
const enum At { Top, Config, Type, Other }

/** The settings of diagram type `type` (as in `gitGraph`) from the front
 *  matter's YAML `frontMatter` and the directives in `source` */
export function diagramConfig(type: string, frontMatter: string | undefined, source: string): DiagramConfig {
  const config: DiagramConfig = { settings: new Map(), strings: new Set() };
  const inside = (at: At, key: string): At =>
    at === At.Top && key === 'config' ? At.Config : at === At.Config && key === type ? At.Type : At.Other;
  const scalar = (at: At, key: string, raw: string) => {
    const value = yamlScalar(raw) ?? '';
    if (value === '') return;
    if (at === At.Top && key === 'title') config.title = value;
    else if (at === At.Type) {
      config.settings.set(key, value);
      if (yamlString(raw)) config.strings.add(key); else config.strings.delete(key);
    }
  };
  readYaml(frontMatter ?? '', inside, scalar);
  readDirectives(type, source, config);
  return config;
}

/** The scalars of YAML `text`, each given to `scalar` with where its key
 *  lies, by `inside`: block style, by indentation, keys plain or quoted,
 *  values as YAML reads them on their line, or flow collections (see
 *  readFlow), the document itself one where it starts with `{`. Read in
 *  one pass: each line once, and each flow collection from where it starts */
function readYaml(text: string, inside: (at: At, key: string) => At, scalar: (at: At, key: string, raw: string) => void): void {
  // A document that is a flow map from its start, past blanks and comments
  const first = /^(?:\s|#[^\n]*)*/.exec(text)![0].length;
  if (text[first] === '{') {
    readFlow(text, first, At.Top, inside, scalar);
    return;
  }
  const stack: Array<{ indent: number; at: At }> = [];
  for (let pos = 0; pos < text.length;) {
    const nl = text.indexOf('\n', pos);
    const end = nl < 0 ? text.length : nl;
    const line = text.slice(pos, end);
    let next = end + 1;
    // The value after one blank, to the end, trimmed after: a pattern for
    // blanks, the value and blanks to the end would try each split of a
    // long run of blanks
    const m = /^(\s*)("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[A-Za-z_][\w-]*)\s*:(?:\s([\s\S]*))?$/.exec(line);
    if (m) {
      const key = /^["']/.test(m[2]) ? yamlScalar(m[2]) ?? '' : m[2];
      const indent = m[1].length;
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      const parent = stack.length ? stack[stack.length - 1].at : At.Top;
      const value = m[3]?.trimStart() ?? '';
      if (value.startsWith('{') || value.startsWith('[')) {
        const flow = readFlow(text, pos + line.length - value.length, inside(parent, key), inside, scalar);
        // On after the line where it closed, or where it stopped being one
        // this reads: never back over what it read, so a run of unclosed
        // ones is read once
        const stop = text.indexOf('\n', Math.max(flow.end - 1, pos));
        next = stop < 0 ? text.length : stop + 1;
        if (!flow.closed) {
          // Then past the lines of its value, blank or more indented than
          // its key
          while (next < text.length) {
            const e = text.indexOf('\n', next);
            const lineEnd = e < 0 ? text.length : e;
            let k = next;
            while (k < lineEnd && (text[k] === ' ' || text[k] === '\t')) k++;
            if (k < lineEnd && text[k] !== '\r' && k - next <= indent) break;
            next = lineEnd + 1;
          }
        }
      } else if (/^[|>][-+]?[1-9]?[-+]?(?:\s+#.*)?$/.test(value)) {
        // A block scalar: its lines, blank or more indented than its key,
        // without its indent (its indicator's, past the key's, or else the
        // first line's), a literal one's kept apart, a folded one's folded
        // (see foldBlock); and its last line breaks dropped, as a title or
        // setting has no use for them
        const lines: string[] = [];
        const indicator = /[1-9]/.exec(value.slice(0, 3));
        let body = indicator ? indent + Number(indicator[0]) : -1;
        while (next < text.length) {
          const e = text.indexOf('\n', next);
          const lineEnd = e < 0 ? text.length : e;
          const content = text.slice(next, lineEnd).replace(/\r$/, '');
          const lead = /^[ \t]*/.exec(content)![0].length;
          if (lead < content.length && (lead <= indent || lead < body)) break;
          if (body < 0 && lead < content.length) body = lead;
          lines.push(content.slice(Math.max(0, body)));
          next = lineEnd + 1;
        }
        const joined = value[0] === '|' ? lines.join('\n') : foldBlock(lines);
        scalar(parent, key, JSON.stringify(joined.trimEnd()));
      } else if (m[3] !== undefined) {
        scalar(parent, key, value);
      }
      stack.push({ indent, at: inside(parent, key) });
    }
    pos = next;
  }
}

/** The flow collection (`{…}` or `[…]`) at text[start], its scalars given
 *  to `scalar` with where their keys lie (a sequence's items have no key,
 *  and aren't, nor are the one-pair maps a sequence may hold); where it
 *  ends, just past its close, or, where it isn't one this reads (it doesn't
 *  close, or a key isn't a scalar), where it stopped. Read in one
 *  pass, nested ones with a stack of its own, not by recursion, so a deep
 *  one takes no more stack.
 *
 *  As YAML reads flow style: a quote opens a scalar only where one starts,
 *  so in a plain scalar (O'Brien, O:'Brien, O':"Brien) it's a character; a
 *  plain scalar runs to a flow indicator (`,`, `{`, `}`, `[`, `]`), a `:`
 *  followed by a blank or an indicator, or a # after a blank, which starts
 *  a comment to the line's end, over lines, which are folded; a `:` right after a
 *  quoted key ends it too; and a key with no value is null, which sets
 *  nothing */
function readFlow(text: string, start: number, at: At, inside: (at: At, key: string) => At, scalar: (at: At, key: string, raw: string) => void): { end: number; closed: boolean } {
  // Each open collection: a map or not, where its keys lie, its current
  // key, and what comes next in it
  const open: Array<{ map: boolean; at: At; key: string; next: 'key' | 'colon' | 'value' | 'sep' }> = [];
  const push = (c: string, where: At) => open.push({ map: c === '{', at: where, key: '', next: c === '{' ? 'key' : 'value' });
  const QUOTED = { '"': /"(?:[^"\\]|\\.)*"/y, "'": /'(?:[^']|'')*'/y } as const;
  push(text[start], at);
  for (let i = start + 1; i < text.length;) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '#' && /\s/.test(text[i - 1])) {
      const e = text.indexOf('\n', i);
      i = e < 0 ? text.length : e;
      continue;
    }
    const top = open[open.length - 1];
    if (c === '}' || c === ']') {
      if ((c === '}') !== top.map) return { end: i, closed: false };
      open.pop();
      i++;
      if (!open.length) return { end: i, closed: true };
      open[open.length - 1].next = 'sep';
      continue;
    }
    if (c === ',') {
      top.next = top.map ? 'key' : 'value';
      i++;
      continue;
    }
    // A key's colon, or one after a sequence's item, which makes it a
    // one-pair map
    if (c === ':' && (top.map ? top.next === 'colon' : top.next === 'sep')) {
      top.next = 'value';
      i++;
      continue;
    }
    if (top.next === 'sep' || top.next === 'colon') return { end: i, closed: false };
    if (c === '{' || c === '[') {
      if (top.map && top.next === 'key') return { end: i, closed: false };
      push(c, top.map ? inside(top.at, top.key) : At.Other);
      i++;
      continue;
    }
    // A scalar: quoted, or plain
    let raw: string;
    if (c === '"' || c === "'") {
      const re = QUOTED[c];
      re.lastIndex = i;
      if (!re.test(text)) return { end: text.length, closed: false };
      raw = text.slice(i, re.lastIndex);
      i = re.lastIndex;
    } else {
      let j = i;
      for (; j < text.length; j++) {
        const d = text[j];
        if (d === ',' || d === '{' || d === '}' || d === '[' || d === ']') break;
        if (d === ':' && (j + 1 >= text.length || /[\s,{}[\]]/.test(text[j + 1]))) break;
        if (d === '#' && /\s/.test(text[j - 1])) break;
      }
      // Over lines, folded as YAML folds it
      const piece = text.slice(i, j);
      raw = piece.includes('\n') ? fold(piece.split('\n').map(l => l.trim())) : piece;
      i = j;
    }
    if (top.map && top.next === 'key') {
      top.key = /^["']/.test(raw) ? yamlScalar(raw) ?? '' : raw.trim();
      top.next = 'colon';
    } else {
      if (top.map) scalar(top.at, top.key, raw);
      top.next = 'sep';
    }
  }
  return { end: text.length, closed: false };
}

/** A folded block scalar's `lines`, without its indent, folded as YAML
 *  folds them: a line joined to the next by a space, or, past blank ones,
 *  by a line break for each; but beside a more indented line (one starting
 *  with a blank), every line break kept */
function foldBlock(lines: readonly string[]): string {
  let out = '', blanks = 0, last: string | undefined;
  for (const line of lines) {
    if (line === '') { blanks++; continue; }
    if (last === undefined) out = '\n'.repeat(blanks) + line;
    else if (/^[ \t]/.test(line) || /^[ \t]/.test(last)) out += '\n'.repeat(blanks + 1) + line;
    else out += (blanks ? '\n'.repeat(blanks) : ' ') + line;
    last = line;
    blanks = 0;
  }
  return out;
}

/** `lines` folded as YAML folds a scalar's lines: each joined to the next
 *  by a space, or, past blank ones, by a line break for each */
function fold(lines: readonly string[]): string {
  let out = lines[0] ?? '', blanks = 0;
  for (let k = 1; k < lines.length; k++) {
    if (lines[k].trim() === '') { blanks++; continue; }
    out += (blanks ? '\n'.repeat(blanks) : ' ') + lines[k];
    blanks = 0;
  }
  return out;
}

/** The type's settings the init directives in `source` give, over those
 *  in `config` (and which are strings), as Mermaid 12's detectInit reads them: each %%{…}%% whose
 *  name is init or initialize (an unclosed one runs to the end), its single
 *  quotes double ones; nothing after the name (or its colon) is null, a
 *  word is no object, and anything else is JSON, where one that isn't
 *  leaves them all unread. A lone directive's `config` object is the type's
 *  settings in place of its `<type>` one; where there are several, their
 *  `<type>` objects are merged in turn and `config` is dropped */
function readDirectives(type: string, source: string, config: DiagramConfig): void {
  const inits: unknown[] = [];
  // A directive's name, and its colon, after %%{
  const NAME = /\s*(\w+)\s*:?\s*/y;
  for (let at = source.indexOf('%%{'); at >= 0;) {
    NAME.lastIndex = at + 3;
    const m = NAME.exec(source);
    // An opening with no name isn't one: the next may be
    if (!m) { at = source.indexOf('%%{', at + 3); continue; }
    const close = source.indexOf('}%%', NAME.lastIndex);
    const rest = source.slice(NAME.lastIndex, close < 0 ? source.length : close).replace(/'/g, '"');
    at = close < 0 ? -1 : source.indexOf('%%{', close + 3);
    if (!/(?:init|initialize)\b/.test(m[1])) continue;
    if (rest === '') { inits.push(null); continue; }
    if (/^\w/.test(rest)) { inits.push(undefined); continue; }
    try {
      inits.push(JSON.parse(rest.trim()));
    } catch {
      return;
    }
  }
  const object = (v: unknown): Record<string, unknown> | undefined => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
  const lone = inits.length === 1 ? object(inits[0]) : undefined;
  const objects = lone && lone.config !== undefined ? [lone.config] : inits.map(a => object(a)?.[type]);
  // A lone directive's null is put over the front matter's setting, as
  // Mermaid merges them; several directives' are skipped, as Mermaid's
  // assignWithDepth skips them
  const drop = (k?: string) => {
    for (const k2 of k === undefined ? [...config.settings.keys()] : [k]) { config.settings.delete(k2); config.strings.delete(k2); }
  };
  for (const value of objects) {
    if (value === null && inits.length === 1) drop();
    const o = object(value);
    if (!o) continue;
    for (const [k, v] of Object.entries(o)) {
      if (v === null && inits.length === 1) drop(k);
      if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue;
      config.settings.set(k, String(v));
      if (typeof v === 'string') config.strings.add(k); else config.strings.delete(k);
    }
  }
}
