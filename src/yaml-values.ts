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
import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument, type Document, type Node } from 'yaml';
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
  const doc = parseDocument(text, { schema: 'failsafe', lineCounter, uniqueKeys: false, prettyErrors: false });
  const lineOf = (offset: number | undefined) => offset === undefined ? 0 : lineCounter.linePos(offset).line - 1;
  if (doc.errors.length > 0) {
    const [error] = doc.errors;
    return { error: error.message.split('\n')[0] + ' at line ' + (lineOf(error.pos[0]) + 1) };
  }
  const warnings: string[] = [];
  let nodes = 0;
  const visit = (node: unknown, depth: number): ValueTree => {
    if (++nodes > MAX_YAML_NODES) throw new Error('More than ' + MAX_YAML_NODES + ' values, counting each use of an alias');
    if (depth > MAX_VALUE_DEPTH) throw new Error('Nested more than ' + MAX_VALUE_DEPTH + ' deep');
    if (isAlias(node)) return visit(node.resolve(doc as Document), depth + 1);
    const line = lineOf((node as Node | null)?.range?.[0]);
    if (isMap(node)) {
      const entries: [string, ValueTree][] = [];
      for (const pair of node.items) {
        const key = isAlias(pair.key) ? pair.key.resolve(doc as Document) : pair.key;
        if (key !== null && !isScalar(key)) {
          warnings.push('Line ' + (lineOf((key as Node).range?.[0]) + 1) + ' has a key that\'s a list or a mapping, which values files don\'t read, so it was skipped.');
          continue;
        }
        entries.push([key === null ? '' : String(key.value ?? ''), visit(pair.value, depth + 1)]);
      }
      return { kind: 'object', entries };
    }
    if (isSeq(node)) return { kind: 'array', items: node.items.map(item => visit(item, depth + 1)) };
    if (isScalar(node)) return { kind: 'leaf', value: scalarValue(String(node.value ?? ''), node.type), line };
    // A key with no value, as `n:`
    return { kind: 'leaf', value: { kind: 'missing' }, line };
  };
  try {
    return { tree: visit(doc.contents, 0), warnings };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

function scalarValue(text: string, type: string | undefined): Value {
  if (type !== undefined && type !== 'PLAIN') return { kind: 'string', text };
  if (/^(?:null|Null|NULL|~|)$/.test(text)) return { kind: 'missing' };
  return JSON_NUMBER_RE.test(text) ? { kind: 'number', text } : { kind: 'string', text };
}
