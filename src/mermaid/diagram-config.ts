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
}

/** The settings of diagram type `type` (as in `gitGraph`) from the front
 *  matter's YAML `frontMatter` and the directives in `source` */
export function diagramConfig(type: string, frontMatter: string | undefined, source: string): DiagramConfig {
  const config: DiagramConfig = { settings: new Map() };
  const visit = (path: string[], value: string) => {
    if (value === '') return;
    if (path.length === 1 && path[0] === 'title') config.title = value;
    else if (path.length === 3 && path[0] === 'config' && path[1] === type) config.settings.set(path[2], value);
  };
  // Block-style YAML, by indentation, keys plain or quoted: values as YAML
  // reads them on their line, or a flow map ({…}), which may run on
  const stack: Array<{ indent: number; key: string }> = [];
  // A document that is a flow map from its start
  const whole = withoutComments(frontMatter ?? '');
  const start = whole.search(/\S/);
  const lines = start >= 0 && whole[start] === '{' ? [] : (frontMatter ?? '').split('\n');
  if (!lines.length && start >= 0) flowMap(whole, start, [], visit);
  for (let i = 0; i < lines.length; i++) {
    // The value after one blank, to the end, trimmed after: a pattern for
    // blanks, the value and blanks to the end would try each split of a
    // long run of blanks
    const m = /^(\s*)("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[A-Za-z_][\w-]*)\s*:(?:\s([\s\S]*))?$/.exec(lines[i]);
    if (!m) continue;
    const value = m[3]?.trim();
    const key = /^["']/.test(m[2]) ? yamlScalar(m[2]) ?? '' : m[2];
    const indent = m[1].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const path = [...stack.map(s => s.key), key];
    if (value?.startsWith('{')) {
      const rest = withoutComments([value, ...lines.slice(i + 1)].join('\n'));
      const text = rest.slice(0, flowEnd(rest));
      i += text.split('\n').length - 1;
      flowMap(text, 0, path, visit);
    } else if (value !== undefined) {
      visit(path, yamlScalar(value) ?? '');
    }
    stack.push({ indent, key });
  }
  // Each init directive's object in turn, scanned once: past one with no
  // close, none closes
  const inits: Array<Record<string, unknown>> = [];
  for (let at = source.indexOf('%%{'); at >= 0; at = source.indexOf('%%{', at)) {
    const close = source.indexOf('}%%', at + 3);
    if (close < 0) break;
    const m = /^\s*(?:init|initialize)\s*:/.exec(source.slice(at + 3, close));
    const body = m ? source.slice(at + 3 + m[0].length, close) : undefined;
    at = close + 3;
    if (body === undefined) continue;
    let args: unknown;
    try {
      args = JSON.parse(body.replace(/'/g, '"'));
    } catch {
      // As Mermaid, which reads them all at once
      inits.length = 0;
      break;
    }
    inits.push(args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {});
  }
  const objects = inits.length === 1 && inits[0].config !== undefined ? [inits[0].config] : inits.map(a => a[type]);
  for (const value of objects) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') config.settings.set(k, String(v));
    }
  }
  return config;
}

/** The quoted scalars and comments of flow-style YAML `text`, in order,
 *  read as YAML reads them. A quote opens a scalar only where one starts:
 *  at the start, after a {, [ or , or after a : that ends a key (with a
 *  blank after it, or right after a quoted key), past blanks. Within a
 *  plain scalar (O'Brien, O:'Brien, O':"Brien) a quote is a character. A
 *  comment is a # at the start or after a blank, outside quotes, to the
 *  end of its line. An unclosed quote runs to the end */
function flowSpans(text: string): Array<{ from: number; to: number; comment: boolean }> {
  const spans: Array<{ from: number; to: number; comment: boolean }> = [];
  // Whether a scalar may start here, and whether the last token was a
  // quoted one (so a : right after it ends a key)
  let start = true, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i);
      spans.push({ from: i, to: end < 0 ? text.length : end, comment: true });
      if (end < 0) break;
      i = end - 1;
      continue;
    }
    if (/\s/.test(c)) continue;
    if ((c === '"' || c === "'") && start) {
      const close = c === '"' ? /"(?:[^"\\]|\\.)*"/y : /'(?:[^']|'')*'/y;
      close.lastIndex = i;
      const to = close.test(text) ? close.lastIndex : text.length;
      spans.push({ from: i, to, comment: false });
      i = to - 1;
      start = false;
      quoted = true;
      continue;
    }
    start = '{[,'.includes(c) || (c === ':' && (quoted || i + 1 >= text.length || /\s/.test(text[i + 1])));
    quoted = false;
  }
  return spans;
}

/** `text` with its YAML comments blanked (see flowSpans); lines kept */
function withoutComments(text: string): string {
  let out = '', at = 0;
  for (const span of flowSpans(text)) {
    if (!span.comment) continue;
    out += text.slice(at, span.from);
    at = span.to;
  }
  return out + text.slice(at);
}

/** Where the flow collection `text` starts with closes, past quotes (see
 *  flowSpans): just after its close, or the end where it doesn't */
function flowEnd(text: string): number {
  const spans = flowSpans(text);
  let depth = 0, k = 0;
  for (let i = 0; i < text.length; i++) {
    while (k < spans.length && spans[k].to <= i) k++;
    if (k < spans.length && spans[k].from <= i) { i = spans[k].to - 1; continue; }
    const c = text[i];
    if (c === '{' || c === '[') {
      depth++;
    } else if ((c === '}' || c === ']') && --depth === 0) {
      return i + 1;
    }
  }
  return text.length;
}

/** The scalars of the YAML flow map at text[at], a `{`, each given to
 *  `visit` with its keys after `path`; where it ends, or undefined where
 *  it isn't one we read. A flow sequence's values are skipped. */
function flowMap(text: string, at: number, path: string[], visit: (path: string[], value: string) => void): number | undefined {
  const take = (re: RegExp): string | undefined => {
    re.lastIndex = at;
    const m = re.exec(text);
    if (!m) return undefined;
    at = re.lastIndex;
    return m[0];
  };
  const blank = /\s*/y, quoted = /"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/y;
  at++;
  for (;;) {
    take(blank);
    if (text[at] === '}') return at + 1;
    // A key to the next delimiter, in one pass (a lazy one, looking ahead
    // for its colon past blanks, took each length in turn)
    const rawKey = take(quoted) ?? take(/[^\s:,{}[\]"'][^:,{}[\]\n]*/y);
    if (rawKey === undefined) return undefined;
    const key = /^["']/.test(rawKey) ? yamlScalar(rawKey) ?? '' : rawKey.trim();
    take(blank);
    // A key with no value is null, which sets nothing
    if (text[at] === ',' || text[at] === '}') { if (take(/,/y)) continue; return at + 1; }
    if (!take(/:/y)) return undefined;
    take(blank);
    if (text[at] === '{') {
      const end = flowMap(text, at, [...path, key], visit);
      if (end === undefined) return undefined;
      at = end;
    } else if (text[at] === '[') {
      // Skipped to its close, past quotes
      at += flowEnd(text.slice(at));
    } else {
      const raw = take(quoted) ?? take(/[^,{}[\]\n]*/y) ?? '';
      visit([...path, key], yamlScalar(raw) ?? '');
    }
    take(blank);
    if (take(/,/y)) continue;
    if (text[at] === '}') return at + 1;
    return undefined;
  }
}
