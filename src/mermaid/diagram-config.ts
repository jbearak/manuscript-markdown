// A diagram type's configuration, where Mermaid reads it: the front
// matter's `config:` → `<type>:` block (and its top-level `title:`), and
// %%{init: …}%% (or %%{initialize: …}%%) directives anywhere in the
// source, whose `<type>` object (or `config` object, which Mermaid gives
// the diagram's own type) wins over the front matter, a later directive
// over an earlier one. As Mermaid reads a directive, its single quotes are
// double ones and the rest is JSON; one that isn't is ignored. Only
// scalar settings are kept, as text: what a type does with them is its own.

import { yamlScalar } from '../frontmatter';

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
  // Block-style YAML, by indentation: values as YAML reads them on their line
  const stack: Array<{ indent: number; key: string }> = [];
  for (const line of (frontMatter ?? '').split('\n')) {
    const m = /^(\s*)([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?\s*$/.exec(line);
    if (!m) continue;
    const indent = m[1].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const path = stack.map(s => s.key).join('.');
    const value = m[3] === undefined ? undefined : yamlScalar(m[3]);
    if (value !== undefined && value !== '') {
      if (path === '' && m[2] === 'title') config.title = value;
      else if (path === 'config.' + type) config.settings.set(m[2], value);
    }
    stack.push({ indent, key: m[2] });
  }
  for (const m of source.matchAll(/%%\{\s*(?:init|initialize)\s*:([\s\S]*?)\}%%/g)) {
    let args: unknown;
    try {
      args = JSON.parse(m[1].replace(/'/g, '"'));
    } catch {
      continue;
    }
    if (!args || typeof args !== 'object') continue;
    for (const key of ['config', type]) {
      const own = (args as Record<string, unknown>)[key];
      if (!own || typeof own !== 'object' || Array.isArray(own)) continue;
      for (const [k, v] of Object.entries(own)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') config.settings.set(k, String(v));
      }
    }
  }
  return config;
}
