// Resolve a template against one row. Never look up a field by appending
// its name to a dotted key: the flattened key may belong to another row.
import { displayPart, numberPart, parseValueCell, type ParsedCell, type Part } from './value-cell';
import { fieldName, isScale, levelOf, pairs, type FieldName, type PairGroup } from './value-names';
import type { PlaceholderFormat, Template } from './value-templates';
import { isPStyle, specOf, styleOfOptions } from './value-styles';
import type { Field, FileDigits, LoadedRow, Mapping, Value, ValueFormat, ValueSet, ValueSource } from './values';
import type { ValueShortcode } from './inline-syntax';

interface Candidate extends FieldName {
  field: Field;
  parsed: ParsedCell;
  numeric?: Part;
}
type Role = 'est' | 'lo' | 'hi';
interface Located { part: Part; from: Candidate }
interface Bounds {
  lo: Located;
  hi: Located;
  packed?: Located;
  qualifier: string;
  kind?: string;
  level?: number;
}
interface Search {
  bounds?: Bounds;
  error?: string;
  // An unreadable interval field permits the packed estimate fallback.
  // Ambiguity or an explicit mapping never does.
  ambiguous?: boolean;
}
export interface ResolvedValue {
  text?: string;
  source?: ValueSource;
  template?: string;
  parts: Map<string, { name: string; source: ValueSource }>;
  warnings: string[];
  missing?: boolean;
  /** Of a missing value that may be in files that couldn't be read: those,
   *  and why it shows its shortcode, which isn't among the warnings, as the
   *  files' are */
  unread?: { files: string[]; message: string };
}

function candidate(name: string, field: Field): Candidate {
  const { value, date, list } = field;
  const numeric = date ? undefined : numberPart(value);
  let parsed: ParsedCell = {};
  if (list) {
    const [lo, hi] = list.map(item => numberPart(item.value));
    if (lo && hi) {
      if (lo.number > hi.number) parsed = { error: 'The lower bound exceeds the upper bound.' };
      else if (!!lo.percent !== !!hi.percent) parsed = { error: 'A % written once applies to one bound only.' };
      else parsed = { lo, hi };
    }
  } else if (date) parsed = { error: 'A date or time cannot supply an estimate or bounds.' };
  else if (value.kind === 'string') parsed = parseValueCell(value.text);
  else if (numeric) parsed = { est: numeric };
  // A split interval reserves bare numbers as bounds, but another row
  // in the same columns can give the whole interval in one cell.
  if (field.span && parsed.est && !parsed.lo) parsed = {};
  return { ...fieldName(name), span: field.span, field, parsed, numeric };
}

function interval(from: Candidate): Bounds | undefined {
  const { lo, hi, est, level, kind } = from.parsed;
  if (!lo || !hi) return;
  const [lower, upper] = from.field.list ?? [];
  return {
    lo: { part: lo, from: lower ? { ...from, field: lower } : from },
    hi: { part: hi, from: upper ? { ...from, field: upper } : from },
    packed: est && { part: est, from }, level: level ?? from.level,
    kind: kind ?? from.interval, qualifier: from.interval ? from.qualifier : '',
  };
}

function names(fields: Candidate[]): string {
  return fields.map(field => field.name).join(', ');
}

function duplicate(name: string): string {
  return 'The field ' + name + ' occurs more than once. Use cell or rename the columns.';
}

// The fields, their parsed values and possible pairs belong to the row.
// Which pair wins depends on the shortcode, so never cache that choice.
interface Analysis {
  byName: Map<string, Candidate>;
  fields: Candidate[];
  pairs?: PairGroup<Candidate>[];
}
const analyses = new WeakMap<LoadedRow, Analysis>();
function analyze(row: LoadedRow): Analysis {
  const cached = analyses.get(row);
  if (cached) return cached;
  const byName = new Map<string, Candidate>();
  for (const [name, field] of row.fields) byName.set(name, candidate(name, field));
  const fields = [...byName.values()];
  const analysis = { byName, fields };
  analyses.set(row, analysis);
  return analysis;
}

function pairChoices(groups: Map<Candidate[], Candidate[]>): string {
  // Every low in a group fits every high. Show corresponding columns
  // in file order, never the Cartesian product. Bound the repetition
  // of a long field name when one side has many more candidates.
  const choices: string[] = [];
  for (const [highs, lows] of groups) {
    for (let i = 0; i < Math.max(lows.length, highs.length); i++) {
      if (choices.length === 10) return choices.join(' or ') + ' or …';
      choices.push((lows[i] ?? lows[0]).name + '/' + (highs[i] ?? highs[0]).name);
    }
  }
  return choices.join(' or ');
}

function findBounds(analysis: Analysis, scale: string | undefined): Search {
  const { fields } = analysis;
  const ranked: PairGroup<Candidate>[] = [];
  const numeric = new Map<Candidate[], Candidate[]>();
  analysis.pairs ??= [...pairs(fields)];
  for (const group of analysis.pairs) {
    const { low, highs, rank, qualifier } = group;
    if (rank === 3 && qualifier && (qualifier !== scale || qualifier === 'predicted')) continue;
    if (!low.numeric) continue;
    if (!numeric.has(highs)) numeric.set(highs, highs.filter(h => h.numeric));
    if (numeric.get(highs)!.length) ranked.push(group);
  }
  if (ranked.length) {
    const best = ranked.reduce((rank, p) => Math.min(rank, p.rank), 3);
    const scales = new Set(fields.map(f => f.scale));
    let top = ranked.filter(p => p.rank === best);
    for (const matches of [(p: PairGroup<Candidate>) => p.qualifier === scale, (p: PairGroup<Candidate>) => !!p.qualifier && scales.has(p.qualifier)]) {
      const preferred = top.filter(matches);
      if (preferred.length) top = preferred;
    }
    // Equal pairs are interchangeable (Excel's Lower 95% and Lower 95.0%).
    // Compare each side once, even if every low matches every high.
    const groups = new Map<Candidate[], Candidate[]>();
    for (const { low, highs } of top) {
      const partners = numeric.get(highs)!;
      const lows = groups.get(partners) ?? [];
      lows.push(low);
      groups.set(partners, lows);
    }
    const { low, highs, qualifier, level } = top[0];
    const high = numeric.get(highs)![0];
    for (const [upper, lower] of groups) {
      if (lower.some(l => l.numeric!.number !== low.numeric!.number) || upper.some(h => h.numeric!.number !== high.numeric!.number)) {
        return { ambiguous: true, error: 'Several bound pairs fit (' + pairChoices(groups) + '). Choose with est= or lo= and hi=.' };
      }
    }
    return { bounds: { lo: { part: low.numeric!, from: low }, hi: { part: high.numeric!, from: high }, qualifier, level } };
  }
  const intervals = fields.filter(f => f.interval && f.parsed.lo);
  if (intervals.length > 1) return { ambiguous: true, error: 'Several interval fields fit (' + names(intervals) + '). Choose with ci=.' };
  if (intervals.length) return { bounds: interval(intervals[0]) };
  return { error: fields.find(f => f.interval && f.parsed.error)?.parsed.error };
}

function chooseEstimate(candidates: Candidate[], bounds?: Bounds): Candidate | string | undefined {
  if (!candidates.length) return;
  const repeated = candidates.find(c => c.field.duplicate);
  if (repeated) return duplicate(repeated.name);
  const readable = candidates.filter(c => c.parsed.est);
  if (!readable.length) return candidates[0];
  if (readable.every(c => c.parsed.est!.number === readable[0].parsed.est!.number)) return readable[0];
  if (bounds) {
    let inside = readable.filter(c => c.parsed.est!.number >= bounds.lo.part.number && c.parsed.est!.number <= bounds.hi.part.number);
    const median = bounds.kind === 'iqr' || bounds.kind === 'range';
    for (const [prefer, over] of [median ? ['median', 'mean'] : ['mean', 'median'], ['b', 'beta']]) {
      if (inside.some(c => c.scale === prefer)) inside = inside.filter(c => c.scale !== over);
    }
    if (inside.length && inside.every(c => c.parsed.est!.number === inside[0].parsed.est!.number)) return inside[0];
  }
  return 'Several estimates fit (' + names(readable) + '). Choose with est=.';
}

function owns(row: LoadedRow, field: Field): boolean {
  for (const member of row.fields.values()) if (member.value === field.value) return true;
  return false;
}

export function rowFor(set: ValueSet, key: string, member = set.entry(key)): LoadedRow | undefined {
  const row = set.rows.get(key);
  // A matching dotted name alone does not make a scalar part of a
  // row. Only its own row shorthand or its actual parent may supply parts.
  if (!member || row && owns(row, member.field)) return row;
  if (!member.parent || !member.name || fieldName(member.name).order < 0) return;
  const parent = set.rows.get(member.parent);
  if (parent?.file === member.file && parent.fields.get(member.name)?.value === member.field.value) return parent;
}

function below(field: Field, key: string): Search {
  const valid: Candidate[] = [];
  let error: string | undefined;
  let distance = 0;
  for (let next = field.below; next; next = next.below) {
    const cell = candidate(key + ' (+' + (++distance) + ')', next);
    if (cell.parsed.ambiguousGrouping) error = cell.parsed.error;
    if (cell.parsed.lo) valid.push(cell);
    if (valid.length > 1) break;
  }
  if (valid.length > 1) return { error: 'Several intervals follow this row. Choose with ci=.' };
  if (valid.length) return { bounds: interval(valid[0]) };
  return { error };
}

type Side = 'left' | 'right';
type Neighbour = (origin: Candidate, side: Side) => Candidate | undefined;

// A neighbouring result with its own estimate isn't this estimate's
// interval. When a table alternates estimates and intervals, only one
// of the two intervals may contain the point.
function beside(origin: Candidate | undefined, neighbour: Neighbour, side?: Side): Search {
  if (!origin?.parsed.est) return { error: 'Choose a point estimate with est=.' };
  const point = origin.parsed.est;
  const choices: { bounds: Bounds; direction: Side }[] = [];
  for (const direction of side ? [side] : ['left', 'right'] as const) {
    const next = neighbour(origin, direction);
    if (!side && next?.field.rowLabel && !next.parsed.kind) continue;
    const bounds = next && interval(next);
    if (bounds && !bounds.packed) choices.push({ bounds, direction });
    else if (side) return { error: 'No interval to the ' + side + ' of ' + origin.name + '. Use a cell containing only the limits.' };
  }
  if (side || !choices.length) return { bounds: choices[0]?.bounds };
  const contains = (b: Bounds, p: Part) => b.lo.part.number <= p.number && p.number <= b.hi.part.number;
  const fits = choices.length === 1 ? choices : choices.filter(c => contains(c.bounds, point));
  if (fits.length !== 1) return { error: 'Intervals on both sides. Choose with ci=left or ci=right.' };
  const { bounds, direction } = fits[0];
  // In an estimate/CI/estimate/CI table the last CI may be missing.
  // Don't silently assign the first CI to both estimates. The cell on
  // the far side is only a check, never a source of limits. It can
  // be the first model in column A even if the table uses A as keys.
  const other = neighbour(bounds.lo.from, direction);
  const rowId = other?.field.rowLabel && /^(?:id|identifier|key)$/.test(other.words.at(-1) ?? '');
  if (other?.parsed.est && !rowId && !other.parsed.lo && contains(bounds, other.parsed.est)
      && !readsAsP(other.field.heading ?? '') && !['n', 'se', 'stderr', 'stderror', 'sd', 'df', 'sig', 't', 'z'].includes(other.scale)) {
    return { error: 'The same interval also fits ' + other.name + '. If it belongs to this estimate, use ci=' + direction + '.' };
  }
  return { bounds };
}

function mapping(options: Mapping, row: LoadedRow | undefined, warnings: string[]): Mapping {
  const defaults = row?.defaults;
  const has = (name?: string) => name && row?.fields.has(name);
  const est = options.est ?? (has(defaults?.est) ? defaults?.est : undefined);
  if (!!options.lo !== !!options.hi) warnings.push('Use lo= and hi= together. The incomplete mapping is ignored.');
  if (options.lo && options.hi) return { est, lo: options.lo, hi: options.hi };
  if (options.ci) return { est, ci: options.ci };
  if (has(defaults?.lo) && has(defaults?.hi)) return { est, lo: defaults!.lo, hi: defaults!.hi };
  return { est, ci: has(defaults?.ci) ? defaults?.ci : undefined };
}

function mappedBounds(map: Mapping, lookup: (name: string) => Candidate | undefined): Search {
  if (map.ci) {
    const ci = lookup(map.ci);
    if (!ci) return { error: 'No field or cell for ci=' + map.ci + '.' };
    const bounds = interval(ci);
    return bounds ? { bounds } : { error: ci.parsed.error ?? map.ci + ' has no interval.' };
  }
  if (!map.lo || !map.hi) return {};
  const lo = lookup(map.lo), hi = lookup(map.hi);
  const errors: string[] = [];
  if (!lo?.numeric) errors.push('No numeric field or cell for lo=' + map.lo + '.');
  if (!hi?.numeric) errors.push('No numeric field or cell for hi=' + map.hi + '.');
  if (!lo?.numeric || !hi?.numeric) return { error: errors.join(' ') };
  const pair = pairs([lo, hi]).next().value;
  return { bounds: {
    lo: { part: lo.numeric, from: lo }, hi: { part: hi.numeric, from: hi },
    qualifier: pair?.qualifier ?? '', level: pair?.level,
  } };
}

function findParts(analysis: Analysis | undefined, own: Candidate | undefined, sibling: boolean, map: Mapping,
  lookup: (name: string) => Candidate | undefined, neighbour: Neighbour, needEst: boolean, needBounds: boolean) {
  const errors: Partial<Record<Role, string>> = {};
  const parts: Partial<Record<Role, Located>> = {};
  if (!needEst && !needBounds) return { parts, errors };
  const fields = analysis?.fields ?? [];
  const mapped = map.est ? lookup(map.est) : undefined;
  const hasEstimate = fields.some(f => f.scale === 'estimate');
  const estimates = fields.filter(c => c.order >= 0 && (c.scale !== 'predicted' || !hasEstimate))
    .sort((a, b) => a.order - b.order);
  const numeric = estimates.filter(c => c.parsed.est && !c.field.duplicate);
  const scale = mapped?.scale ?? (sibling ? own?.scale : numeric.length === 1 ? numeric[0].scale : undefined);
  // A packed estimate owns its interval. Only a plain estimate borrows
  // siblings. For a row, separate fields precede the packed fallback.
  const explicit = map.ci || map.lo;
  // A field literally named left or right keeps its existing meaning.
  const side = (map.ci === 'left' || map.ci === 'right') && !analysis?.byName.has(map.ci) ? map.ci : undefined;
  const search = side ? {} : explicit ? mappedBounds(map, lookup)
    : sibling && own?.parsed.lo ? { bounds: interval(own) } : analysis ? findBounds(analysis, scale) : {};
  let { bounds, error } = search;
  // Even if only one bound is printed, both must be usable. Neither
  // side of an ambiguous pair may select an estimate on another scale.
  if (bounds) {
    const { lo, hi } = bounds;
    if (lo.from.field.duplicate || hi.from.field.duplicate) {
      error = duplicate(lo.from.field.duplicate ? lo.from.name : hi.from.name);
      bounds = undefined;
    } else if (lo.part.number > hi.part.number || !!lo.part.percent !== !!hi.part.percent) {
      error = lo.part.number > hi.part.number ? 'The lower bound exceeds the upper bound.' : 'A % written once applies to one bound only.';
      bounds = undefined;
    }
  }
  let chosen: Candidate | string | undefined;
  const qualifier = bounds?.qualifier;
  if (map.est) chosen = mapped ?? 'No field or cell for est=' + map.est + '.';
  else if (sibling && qualifier && isScale(qualifier) && qualifier !== own?.scale) {
    chosen = error = 'These bounds name ' + qualifier + '. Choose est= on the row.';
    bounds = undefined;
  } else if (sibling) chosen = own;
  else if (bounds?.packed) chosen = bounds.packed.from;
  else {
    if (qualifier) {
      const named = fields.filter(c => c.scale === qualifier && !c.interval && (c.order >= 0 || !isScale(qualifier)));
      if (named.length) chosen = chooseEstimate(named, bounds);
      else if (isScale(qualifier)) chosen = 'These bounds name ' + qualifier + ', which is missing. Choose with est=.';
    }
    // A mapped bound may also be the plain row shorthand.
    const pair = search.bounds;
    const isBound = pair && (own?.field.value === pair.lo.from.field.value || own?.field.value === pair.hi.from.field.value);
    chosen ??= chooseEstimate(estimates, bounds) ?? (isBound ? undefined : own);
  }
  const selected = typeof chosen === 'object' ? chosen : undefined;
  if (side) {
    ({ bounds, error } = beside(selected, neighbour, side));
  } else if (!bounds && !explicit && !search.ambiguous && !search.bounds) {
    bounds = (selected && interval(selected)) ?? (own && interval(own));
    // Below the estimate chosen, as a multi-column row has no shorthand
    const origin = selected ?? own;
    // A repeated column name is never read, nor the row below it
    if (!bounds && origin?.field.duplicate) error ??= duplicate(origin.name);
    else if (!bounds && origin?.field.below) {
      const next = below(origin.field, origin.name);
      bounds = next.bounds;
      error ??= next.error;
    }
    if (needBounds && !bounds && !error && selected?.parsed.est) {
      ({ bounds, error } = beside(selected, neighbour));
    }
  }
  if (selected?.parsed.est) parts.est = { part: selected.parsed.est, from: selected };
  else if (needEst) errors.est = typeof chosen === 'string' ? chosen : selected?.parsed.error ?? 'No estimate. Choose a field with est=.';
  if (bounds) {
    parts.lo = bounds.lo;
    parts.hi = bounds.hi;
    bounds.level ??= fields.filter(f => f.scale === 'width' || f.scale === 'ci').map(f => levelOf(f.numeric?.number ?? NaN)).find(n => n !== undefined);
  } else if (needBounds) {
    errors.lo = errors.hi = error ?? own?.parsed.error ?? selected?.parsed.error ??
      'No bounds from a pair of fields or an interval. Map them with lo= and hi= or ci=.';
  }
  return { parts, errors, bounds };
}

/** The document's number format with a file's digits=, where it gives one,
 *  under which a shortcode's or placeholder's own options go */
export function formatOf(set: ValueSet, digits: FileDigits | undefined): ValueFormat {
  return digits === undefined ? set.format : { ...set.format, digits: digits === 'source' ? undefined : digits };
}

export function formattedValue(set: ValueSet, key: string, options: Record<string, string>, shortcode: ValueShortcode,
  template: Template, result: ResolvedValue, show: (value: Value, format: ValueFormat) => { text?: string; warning?: string }) {
  const cell = shortcode === 'cell' ? set.cells.get(key.toLowerCase()) : undefined;
  const entry = shortcode === 'var' ? set.entry(key) : undefined;
  const row = shortcode === 'var' ? rowFor(set, key, entry) : undefined;
  const sibling = !!row && row !== set.rows.get(key);
  const file = row?.file ?? cell?.source.file ?? entry?.file;
  const prefix = row?.prefix ?? cell?.prefix ?? entry?.prefix;
  const ownField = cell?.field ?? entry?.field;
  const placeholders = new Set(template.tokens.flatMap(token => 'name' in token ? [token.name] : []));
  const needEst = placeholders.has('est'), needBounds = placeholders.has('lo') || placeholders.has('hi');
  const own = (needEst || needBounds) && ownField ? candidate(sibling ? entry!.name! : cell?.key ?? key, ownField) : undefined;
  const analysis = row && (needEst || needBounds) ? analyze(row) : undefined;
  const lookup = (name: string) => {
    if (!cell) return analysis?.byName.get(name);
    const prefix = name.includes('.') ? cell.prefix : key.slice(0, key.lastIndexOf('.') + 1);
    const other = set.cells.get((prefix + name).toLowerCase());
    if (other?.source.file === file && other?.prefix === cell.prefix) return candidate(other.key, other.field);
  };
  const neighbour: Neighbour = (origin, side) => {
    const address = origin.field.address ?? (cell && origin.name.slice(cell.prefix.length));
    if (!address || !file || prefix === undefined) return;
    const next = set.beside(file, prefix, address, side === 'left' ? -1 : 1);
    if (!next) return;
    // Only an interval heading or the limits themselves can give a level,
    // never a row number such as C90 or a model number such as Model 90.
    const other = candidate(next.heading ?? '', next);
    if (!other.interval) other.level = undefined;
    other.name = next.address;
    return other;
  };
  const warnings = result.warnings;
  result.template = template.text;
  const map = mapping(options, row, warnings);
  const { parts, errors, bounds } = findParts(analysis, own, sibling, map, lookup, neighbour, needEst, needBounds);
  // Its file's digits= over the document's value-digits, for every part
  const defaults = formatOf(set, row ? row.digits : cell ? cell.source.digits : entry?.digits);
  const format: ValueFormat = { ...defaults, ...styleOfOptions(options).style };
  const digits = options.digits;
  if (digits === 'source') delete format.digits;
  else if (digits && /^\d{1,2}$/.test(digits)) format.digits = Number(digits);
  const grouping = parts.est?.part.grouping ?? parts.lo?.part.grouping ?? parts.hi?.part.grouping;
  // Each placeholder's text in a format, its own over the shortcode's
  const displays = new Map<string, (own?: PlaceholderFormat) => { text?: string; warning?: string }>();
  // Each placeholder's value in its file, for advice on its format
  const shownFrom = new Map<string, Value>();
  let failed = false;
  const fail = (message: string) => {
    failed = true;
    const warning = key + ': ' + message;
    if (!warnings.includes(warning)) warnings.push(warning);
  };
  // A typo is still an error if this template omits the mapped part.
  // A lone lo= or hi= was already warned about and ignored by mapping().
  for (const role of ['est', 'lo', 'hi', 'ci'] as const) {
    const name = options[role];
    if (!name || (role === 'lo' || role === 'hi') && !(options.lo && options.hi)) continue;
    // A direction that found its interval is valid even in format=est.
    if ((role === 'est' ? needEst : needBounds || bounds) && map[role] === name) continue;
    if (!(cell ? lookup(name) : row?.fields.has(name))) fail('No field or cell for ' + role + '=' + name + '.');
  }
  for (const name of placeholders) {
    const role = name === 'est' || name === 'lo' || name === 'hi' ? name : undefined;
    // {level}: the interval's confidence level, never a row's field of the
    // name, as a study's `level` column, which conf.level gives instead
    if (name === 'level') {
      const fileLevel = row?.level ?? ((cell || entry?.field.address) && prefix !== undefined && file ? set.levels?.get(levelKey(prefix, file)) : undefined);
      const level = confidenceLevel(options.level, row, fileLevel, bounds?.level);
      if (typeof level === 'string') { fail(level); continue; }
      if (level.warning && !warnings.includes(key + ': ' + level.warning)) warnings.push(key + ': ' + level.warning);
      displays.set('level', () => ({ text: String(level.level) }));
      continue;
    }
    if (!role && cell) { fail('A cell has no field {' + name + '}.'); continue; }
    if (role && errors[role]) { fail(errors[role]!); continue; }
    const located = role && parts[role];
    const field = row?.fields.get(name);
    let from = located ? located.from : field && { name, field };
    // {p}, where no field is named p: the row's p-value, by p= or its name
    if (name === 'p' && !located && !(field && !(options.p ?? row?.defaults.p))) {
      // A key that's no part of an estimate's row, as `a.n`, takes its
      // parent row's p-value where p= names one, or else where the row has
      // one and the key isn't a p-value itself
      const parent = !row && entry?.parent && entry.name ? set.rows.get(entry.parent) : undefined;
      const lends = parent && (options.p ?? parent.defaults.p ? true : !readsAsP(entry!.name!) && [...parent.fields.keys()].some(isPName));
      const pRow = row ?? (lends && parent.file === entry!.file && parent.fields.get(entry!.name!)?.value === entry!.field.value ? parent : undefined);
      const mapped = options.p ?? pRow?.defaults.p;
      // The parent row's own field p, as the row itself would choose
      const exact = !mapped && pRow !== row ? pRow?.fields.get('p') : undefined;
      const found = exact ? { name: 'p', field: exact } : pValueField(pRow, mapped, sibling ? { name: entry!.name!, field: ownField! } : !pRow && ownField ? { name: key, field: ownField } : undefined);
      if (typeof found === 'string') { fail(found); continue; }
      from = found;
    }
    if (!from || !located && from.field.value.kind === 'missing') { fail('Missing field {' + name + '}.'); continue; }
    if (from.field.duplicate || sibling && row.fields.get(from.name)?.duplicate) { fail(duplicate(from.name)); continue; }
    const value = from.field.value;
    shownFrom.set(name, value);
    displays.set(name, own => {
      const base = withOwn(located ? format : defaults, own, options.digits !== undefined || options.sig !== undefined, !!located && options.digits !== undefined);
      return located ? displayPart(located.part, base, grouping, show) : show(value, base);
    });
    const { line, cell: address } = from.field;
    result.parts.set(name, { name: from.name, source: { file: file!, line, cell: address } });
  }
  if (bounds && needEst && parts.est && (parts.est.part.number < bounds.lo.part.number || parts.est.part.number > bounds.hi.part.number)) {
    warnings.push(key + ': The estimate lies outside its bounds.');
  }
  if (bounds && needBounds) {
    const literal = template.tokens.map(t => 'literal' in t ? t.literal : ' ').join(' ');
    const ci = /(?:(\d+(?:\.\d+)?)\s*%\s*)?\b(CI|confidence)\b/i.exec(literal);
    if (ci && (bounds.kind === 'iqr' || bounds.kind === 'range')) warnings.push(key + ': The template calls a ' + bounds.kind.toUpperCase() + ' a CI.');
    if (ci?.[1] && bounds.level !== undefined && Number(ci[1]) !== bounds.level) warnings.push(key + ': The template says ' + ci[1] + '% CI but the interval is ' + bounds.level + '%.');
  }
  if (digits && digits !== 'source' && !/^\d{1,2}$/.test(digits)) warnings.push('Invalid digits=' + digits + '. Use source or 0 to 99.');
  if (failed) return;
  // Bound each expansion before joining, including in preview and hover.
  let left = 16 * 1_048_576;
  const roundsToZero: string[] = [];
  const chunks: string[] = [];
  for (const token of template.tokens) {
    let chunk: string;
    if ('literal' in token) chunk = token.literal;
    else {
      const shown = displays.get(token.name)!(token.format);
      // A part that rounds to zero is told of once for the format, as
      // style= doesn't apply in one
      const zero = shown.warning && /^`([^`]*)` rounds to .* with \d+ digits?\./.exec(shown.warning);
      // The shortcode's digits= doesn't reach a field's placeholder, nor
      // one with digits of its own
      const reached = (token.name === 'est' || token.name === 'lo' || token.name === 'hi') && parts[token.name]
        && (token.format?.digits === undefined || token.format.weak);
      if (zero && reached) roundsToZero.push(zero[1]);
      else if (zero) {
        const spec = specShowing(displays.get(token.name)!, token.format, shownFrom.get(token.name), isPName(token.name));
        const warning = key + ': `' + zero[1] + '` rounds to zero in this format. Give it its own digits in the template, as `{' + token.name + ':' + spec + '}`.';
        if (!warnings.includes(warning)) warnings.push(warning);
      }
      else if (shown.warning && !warnings.includes(shown.warning)) warnings.push(shown.warning);
      if (shown.text === undefined && shown.warning) return fail('{' + token.name + '} can\'t be shown so.');
      chunk = shown.text ?? '';
      // p = {p:p} with a p-value below what it shows reads p < 0.001, where
      // the = is the template's own text, after a name, as `p =` or `P=`,
      // not after <, >, ! or =, nor another placeholder's text
      const before = chunks.length - 1;
      const previous = template.tokens[template.tokens.indexOf(token) - 1];
      if (/^[<>] /.test(chunk) && before >= 0 && previous && 'literal' in previous && /[^<>!=\s]\s*=\s*$/.test(chunks[before])) {
        const op = chunk[0];
        chunks[before] = chunks[before].replace(/=(\s*)$/, (_, space: string) => op + space);
        chunk = chunk.slice(2);
      }
    }
    left -= chunk.length;
    if (left < 0) return fail('The formatted value exceeds 16 MB of text.');
    chunks.push(chunk);
  }
  if (roundsToZero.length) {
    const which = '`' + roundsToZero[0] + '`' + (roundsToZero.length > 1 ? ' and ' + (roundsToZero.length - 1) + ' more' : '');
    warnings.push(key + ': ' + which + (roundsToZero.length > 1 ? ' round' : ' rounds') + ' to zero in this format. Add digits= or sig= to the shortcode for more digits.');
  }
  result.text = chunks.join('');
}

/** The format to advise for a placeholder whose number rounds to zero: the
 *  first that shows it, with the placeholder's own percent and leading-zero=.
 *  Every row uses the template, so it must suit the others too. Digits do:
 *  sig= rounds their 1234.5 to 1200 and drops a workbook's number format,
 *  percent shows their 31.25 as 3100%, and p, which only a placeholder named
 *  for a p-value gets (`isP`), an estimate of 1 as > 0.999. */
function specShowing(display: (own?: PlaceholderFormat) => { text?: string; warning?: string }, own: PlaceholderFormat | undefined, value: Value | undefined, isP: boolean): string {
  const percent = own?.style.style === 'percent' ? 'percent,' : '';
  const excelPercent = value?.kind === 'number' && value.excel?.kind === 'percent';
  const specs = [
    // Style p refuses a negative number
    ...(isP && !percent && !excelPercent ? ['p,3'] : []),
    ...Array.from({ length: 15 }, (_, i) => percent + (i + 1)),
  ];
  const zero = own?.style.leadingZero === undefined ? '' : ',leading-zero=' + (own.style.leadingZero ? 'yes' : 'no');
  const found = specs.find(spec => {
    const format = specOf(spec + zero);
    if (typeof format === 'string') return false;
    const shown = display(format);
    return !shown.warning && /[1-9]/.test(shown.text ?? '');
  });
  return (found ?? percent + 'sig=2') + zero;
}

/** A p-value field's name, as broom's `p.value`, Stata's `pvalue` or `p`,
 *  regsave's `pval`, R's summary() `Pr(>|t|)` or Stata's `P>|z|` give it,
 *  lowercased without other characters */
const P_NAMES = new Set(['p', 'pvalue', 'pvalues', 'pval', 'pt', 'pz', 'prt', 'prz', 'prf', 'prchi', 'prchisq']);
const isPName = (name: string) => P_NAMES.has(name.toLowerCase().replace(/[^a-z0-9]/g, ''));
/** A name that is a p-value's, or one with a p-value's prefix or suffix, as
 *  `p_trend`, `p_interaction` or `het_p`: a key so named shows itself */
const readsAsP = (name: string) => isPName(name) || /^(p|pval|pvalue)[_.-]|[_.-](p|pval|pvalue)$/i.test(name);

/** The field {p} shows: `mapped`, p= of the shortcode or the file, where
 *  given; `own`, a key itself a p-value, as `age.p.value` or `m.p_trend`, or a key with no
 *  row, as a JSON scalar; else the row's one field named as a p-value; or
 *  why none */
function pValueField(row: LoadedRow | undefined, mapped: string | undefined, own: { name: string; field: Field } | undefined): { name: string; field: Field } | string {
  if (mapped) {
    const field = row?.fields.get(mapped);
    return field ? { name: mapped, field } : 'No field for p=' + mapped + '.';
  }
  if (own && (!row || readsAsP(own.name))) return own;
  const found = [...row?.fields ?? []].filter(([name]) => isPName(name));
  if (found.length === 1) return { name: found[0][0], field: found[0][1] };
  return found.length ? 'Several fields could be the p-value: ' + found.map(([name]) => name).join(', ') + '. Choose one with p=.' : 'No p-value field for {p}. Choose one with p=.';
}

/** Where ValueSet.levels keeps a file's level=: its cells' prefix, with
 *  its ., and its resolved path, as one file listed twice under two
 *  prefixes may say two levels */
export function levelKey(prefix: string, file: string): string {
  return prefix + '\n' + file;
}

/** The fields that give a row's confidence level, as 0.9 or 90 */
const LEVEL_FIELDS = ['conf.level', 'conf_level', 'ci.level', 'ci_level', 'cilevel'];

/** The confidence level {level} shows: the shortcode's level=, else the
 *  row's conf.level field, else its file's level= (`fileLevel`), else the
 *  level the interval itself says, as Stata's min90, else 95, as a
 *  journal's CI most often is; with a warning where one given differs
 *  from the interval's own, or why it can't be read */
function confidenceLevel(option: string | undefined, row: LoadedRow | undefined, fileLevel: string | undefined, known: number | undefined): { level: number; warning?: string } | string {
  const field = LEVEL_FIELDS.map(name => row?.fields.get(name)?.value).find(value => value?.kind === 'number');
  // A workbook's cell as its number, not its shown text, as 90% for 0.9
  const fieldText = field?.kind === 'number' ? (field.excel ? String(field.excel.raw) : field.text) : undefined;
  const asPercent = (number: number) => Number((number < 1 ? number * 100 : number).toPrecision(12));
  // A conf.level field records the interval's own level, which level= is
  // checked against, as an interval's min90 is
  if (fieldText !== undefined && Number(fieldText) > 0 && Number(fieldText) < 100 && Number(fieldText) !== 1) known ??= asPercent(Number(fieldText));
  const given = option ?? fieldText ?? fileLevel;
  if (given === undefined) return { level: known ?? 95 };
  const number = Number(given);
  // Not 1, which as a share is 100% and as a percent 1%, neither a level
  if (!(number > 0 && number < 100) || number === 1) return 'level=' + given + ' isn\'t a confidence level. Use a percent, as 90, or a share, as 0.9.';
  const level = asPercent(number);
  return { level, ...(known !== undefined && known !== level ? { warning: 'The level is ' + level + '% but the interval is ' + known + '%.' } : {}) };
}

/** A format with a placeholder's own over it (see PlaceholderFormat).
 *  `digitsGiven`: `format`'s digits are the shortcode's, not the file's or
 *  the document's, which a p-value's style leaves (see isPStyle) */
function withOwn(format: ValueFormat, own: PlaceholderFormat | undefined, shortcodeDigits: boolean, digitsGiven: boolean): ValueFormat {
  const out: ValueFormat = { ...format, ...own?.style };
  if (!digitsGiven && isPStyle(out.style)) delete out.digits;
  if (!own) return out;
  if (own.weak && shortcodeDigits) return out;
  if (own.digits === 'source') delete out.digits;
  else if (own.digits !== undefined) out.digits = own.digits;
  return out;
}
