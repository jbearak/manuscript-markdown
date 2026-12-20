// A YAML values file's tree (see values.ts), read with the `yaml` package,
// which reads all of YAML 1.2, as Quarto's _variables.yml and R's yaml
// package write it. A bundle of its own (out/yaml.js, see `lazy` in
// esbuild.mjs), which values.ts requires the first time a document lists a
// YAML file, so the extension and the language server start without it.
//
// It reads with the failsafe schema, every scalar as its text, and types
// them as the other readers do: a plain scalar that's a number as JSON
// writes one is a number, `null`, `Null`, `NULL`, `~` or none is missing,
// and anything else, or anything quoted or in a block, is text, so `no`
// stays `no`, as YAML 1.1 would read as false.
import { isAlias, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument, visit as visitYaml, type Alias, type Node } from 'yaml';
import type { Value, ValueTree } from './values';

// As values.ts's of their names, held here so this bundle holds none of
// values.ts and what it imports (values.test.ts checks they agree)
export const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
export const MAX_VALUE_DEPTH = 256;

/** The most nodes a file's tree may have, aliases counted each time they're
 *  used, past which reading stops, as aliases to aliases can stand for more
 *  nodes than any file holds */
export const MAX_YAML_NODES = 1_000_000;

/** The tree of a YAML text, with a warning for each key it skips, or an
 *  error naming the line of the first thing that isn't YAML */
export function yamlTree(text: string): { tree: ValueTree; warnings: string[] } | { error: string } {
  const lineCounter = new LineCounter();
  // Known tags, as !!binary or !!timestamp, not read, so a scalar is its text
  const doc = parseDocument(text, { schema: 'failsafe', lineCounter, uniqueKeys: false, prettyErrors: false, resolveKnownTags: false });
  const lineOf = (offset: number | undefined) => offset === undefined ? 0 : lineCounter.linePos(offset).line - 1;
  if (doc.errors.length > 0) {
    const [error] = doc.errors;
    const message = error.code === 'MULTIPLE_DOCS' ? 'More than one YAML document (a second ---)' : error.message.split('\n')[0];
    return { error: message + ' at line ' + (lineOf(error.pos[0]) + 1) };
  }
  const warnings: string[] = [];
  // Each anchor's nodes by where they start, found once, which an alias
  // goes to the last of before it, as YAML reads one, without a search of
  // the document for each alias, as Alias.resolve does
  const anchors = new Map<string, { at: number; node: Node }[]>();
  // And the first alias with no anchor before it, anywhere, as under a key
  // that's skipped, which is an error as where it's read
  let unanchored: Alias | undefined;
  visitYaml(doc, (_key, node) => {
    if (isAlias(node) && !anchors.has(node.source)) unanchored ??= node;
    if (isNode(node) && !isAlias(node) && node.anchor) {
      const list = anchors.get(node.anchor) ?? [];
      list.push({ at: node.range?.[0] ?? 0, node });
      anchors.set(node.anchor, list);
    }
  });
  if (unanchored) return { error: 'Alias *' + unanchored.source + ' has no anchor before it at line ' + (lineOf(unanchored.range?.[0]) + 1) };
  const resolve = (alias: Alias): Node => {
    const at = alias.range?.[0] ?? 0;
    const list = anchors.get(alias.source) ?? [];
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].at < at) lo = mid + 1; else hi = mid; }
    if (lo === 0) throw new Error('Alias *' + alias.source + ' has no anchor before it at line ' + (lineOf(at) + 1));
    return list[lo - 1].node;
  };
  let nodes = 0;
  const visit = (node: unknown, depth: number, keyLine = 0): ValueTree => {
    if (++nodes > MAX_YAML_NODES) throw new Error('More than ' + MAX_YAML_NODES + ' values, counting each use of an alias');
    if (depth > MAX_VALUE_DEPTH) throw new Error('Nested more than ' + MAX_VALUE_DEPTH + ' deep');
    if (isAlias(node)) return visit(resolve(node), depth + 1, keyLine);
    // A value's line, or its key's where it has none, as `n:`
    const line = node ? lineOf((node as Node).range?.[0]) : keyLine;
    if (isMap(node)) {
      const entries: [string, ValueTree][] = [];
      // A merge key's mappings' entries, as `<<: *base`, which R's yaml
      // package and Quarto apply: after the mapping's own, which win, the
      // first mapping's over a later one's
      const merged: [string, ValueTree][][] = [];
      for (const pair of node.items) {
        const keyLine = lineOf((pair.key as Node | null)?.range?.[0]);
        const key = isAlias(pair.key) ? resolve(pair.key) : pair.key;
        if (key !== null && !isScalar(key)) {
          warnings.push('Line ' + (keyLine + 1) + ' has a key that\'s a list or a mapping, which values files don\'t read, so it was skipped.');
          continue;
        }
        if (isScalar(key) && key.value === '<<' && key.type === 'PLAIN' && !key.tag) {
          const value = isAlias(pair.value) ? resolve(pair.value) : pair.value;
          const sources = isSeq(value) ? value.items : [value];
          for (const source of sources) {
            const tree = visit(source, depth + 1, keyLine);
            if (tree.kind === 'object') merged.push(tree.entries);
            else warnings.push('Line ' + (keyLine + 1) + ' merges what isn\'t a mapping, which values files don\'t read, so it was skipped.');
          }
          continue;
        }
        entries.push([key === null ? '' : String(key.value ?? ''), visit(pair.value, depth + 1, keyLine)]);
      }
      // A key the mapping gives, or a mapping merged before, wins; one a
      // merged mapping gives twice goes on twice, which flattenTree warns of
      const given = new Set(entries.map(([name]) => name));
      for (const source of merged) {
        const kept = source.filter(([name]) => !given.has(name));
        for (const [name] of kept) given.add(name);
        for (const entry of kept) entries.push(entry);
      }
      return { kind: 'object', entries, line: keyLine };
    }
    // A mapping in a list, or an alias to one, is a row at its own line,
    // not the list's
    if (isSeq(node)) return { kind: 'array', items: node.items.map(item => visit(item, depth + 1, isMap(item) || isAlias(item) ? lineOf(item.range?.[0]) : line)) };
    // A plain scalar with a tag, as `!!str 123`, is its text
    if (isScalar(node)) return { kind: 'leaf', value: scalarValue(String(node.value ?? ''), node.tag ? 'TAGGED' : node.type), line };
    // A key with no value, as `n:`
    return { kind: 'leaf', value: { kind: 'missing' }, line };
  };
  try {
    const tree = visit(doc.contents, 0);
    if (tree.kind === 'leaf' && doc.contents) warnings.push('The file is one value with no key, which values files don\'t read.');
    return { tree, warnings };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

function scalarValue(text: string, type: string | undefined): Value {
  if (type !== undefined && type !== 'PLAIN') return { kind: 'string', text };
  if (/^(?:null|Null|NULL|~|)$/.test(text)) return { kind: 'missing' };
  return JSON_NUMBER_RE.test(text) ? { kind: 'number', text } : { kind: 'string', text };
}
