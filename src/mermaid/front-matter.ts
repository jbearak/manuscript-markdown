// What a diagram's front matter (the YAML between --- lines before its
// header) sets, for a kind whose config there changes what it draws: each
// scalar, with the keys that lead to it, as `config: sankey: showValues:
// false` is ['config', 'sankey', 'showValues'] → 'false'. Block-style YAML
// only, read line by line by its indentation: a key plain or quoted (and
// so with spaces, as a node's name in `nodeColors:`), a value quoted or to
// a comment. Flow style ({a: b}), lists and block scalars aren't read.

import { yamlScalar } from '../frontmatter';

export interface FrontMatterEntry {
  path: string[];
  value: string;
}

const KEY_LINE = /^(\s*)(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s"'#:-][^#:]*?|-[^\s#:][^#:]*?))\s*:(?:[ \t]+(.*?))?\s*$/;

/** Each key with a value of the front matter `yaml`, in order, with the
 *  keys above it */
export function frontMatterEntries(yaml: string | undefined): FrontMatterEntry[] {
  const out: FrontMatterEntry[] = [];
  const stack: Array<{ indent: number; key: string }> = [];
  for (const line of (yaml ?? '').split('\n')) {
    const m = KEY_LINE.exec(line);
    if (!m) continue;
    const indent = m[1].length;
    const key = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3] !== undefined ? m[3].replace(/''/g, "'") : m[4];
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const value = m[5] === undefined || m[5].startsWith('#') ? undefined : yamlScalar(m[5]);
    if (value !== undefined) out.push({ path: [...stack.map(s => s.key), key], value });
    stack.push({ indent, key });
  }
  return out;
}

/** The settings under `config:` → `<kind>:` in the front matter `yaml`,
 *  each by the keys under that (one for a setting, two for a map's entry) */
export function diagramConfig(yaml: string | undefined, kind: string): FrontMatterEntry[] {
  return frontMatterEntries(yaml)
    .filter(e => e.path.length > 2 && e.path[0] === 'config' && e.path[1] === kind)
    .map(e => ({ path: e.path.slice(2), value: e.value }));
}
