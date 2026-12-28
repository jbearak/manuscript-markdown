import { isDeepStrictEqual } from 'util';

// Compares the JSON src/rds-read.ts writes of an .rds file with R's.

/** JSON's values, its numbers as they're written */
export const parsed = (json: string): unknown => (JSON.parse as (text: string, reviver: (key: string, value: unknown, context: { source?: string }) => unknown) => unknown)(json, (_, value, context) => typeof value === 'number' ? '#' + context.source : value);

interface Table { needsR?: true; columns?: { type: string; values: (string | null)[]; labels?: unknown }[] }
/** A table with numbers of 17 digits by what they are, as JavaScript may
 *  write the last of them otherwise */
const table = (one: Table) => ({ ...one, columns: one.columns?.map(column => ({ ...column, values: column.type === 'number' ? column.values.map(value => value !== null && /^-?\d+$/.test(value) ? value : String(Number(value?.replace('Inf', 'Infinity')))) : column.values })) });

/** Each table of the two, as they compare, and whether they're the same, or
 *  left to R */
export function tables(ours: string, theirs: string): { ours: unknown; theirs: unknown; same: boolean | 'left to R' }[] {
  const [mine, his] = [ours, theirs].map(json => (JSON.parse(json) as { tables: Table[] }).tables);
  return Array.from({ length: Math.max(mine.length, his.length) }, (_, i) => {
    if (mine[i]?.needsR && his[i]) return { ours: mine[i], theirs: his[i], same: 'left to R' };
    const [a, b] = [mine[i] && table(mine[i]), his[i] && table(his[i])];
    return { ours: a, theirs: b, same: isDeepStrictEqual(a, b) };
  });
}
