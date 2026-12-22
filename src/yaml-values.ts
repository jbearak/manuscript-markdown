// A YAML values file's tree (see values.ts), read with the `yaml` package,
// which reads all of YAML 1.2, as Quarto's _variables.yml and R's yaml
// package write it. A bundle of its own (out/yaml.js, see `lazy` in
// esbuild.mjs), which values.ts requires the first time a document lists a
// YAML file, so the extension and the language server start without it.
//
// Data as R's yaml::write_yaml and PyYAML write it, and as people do, block
// and flow, with anchors, aliases, merge keys and tags, is read line by
// line without the package (plainYamlTape), as the package's document of a
// large file takes several times the memory of the tree, into its nodes (see
// value-tape.ts), which values.ts finds keys in lazily, or makes the tree
// of; anything else is read with the package (packageYamlTree). The two
// give the same tree, which yaml-fast.test.ts checks on random YAML.
//
// It reads with the failsafe schema, every scalar as its text, and types
// them as the other readers do: a plain scalar that's a number as JSON
// writes one is a number, `null`, `Null`, `NULL`, `~` or none is missing,
// and anything else, or anything quoted or in a block, is text, so `no`
// stays `no`, as YAML 1.1 would read as false.
import { isAlias, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument, visit as visitYaml, type Alias, type Node } from 'yaml';
import { READ_MISSING, READ_OTHER, READ_PLAIN_YAML, READ_QUOTED, READ_STRING, TAPE_ARRAY, TAPE_OBJECT, TapeWriter, tapeTree, type ValueTape } from './value-tape';
import type { Value, ValueTree } from './values';

// As values.ts's of their names, held here so this bundle holds none of
// values.ts and what it imports (values.test.ts checks they agree)
export const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
export const MAX_VALUE_DEPTH = 256;

/** The most values a file's tree may have, its leaves, as a table's, and
 *  the most lists and mappings, aliases counted each time they're used,
 *  past either of which reading stops, as aliases to aliases can stand for
 *  more nodes than any file holds; so R's yaml::write_yaml of a data frame
 *  of a million values reads, by column, its two lists, or by row, its
 *  records' mappings */
export const MAX_YAML_NODES = 1_000_000;

/** The error past MAX_YAML_NODES */
const TOO_MANY_NODES = 'More than ' + MAX_YAML_NODES + ' values, or lists and mappings, counting each use of an alias';

type YamlRead = { tree: ValueTree; warnings: string[] } | { error: string };

/** The tree of a YAML text, with a warning for each key it skips, or an
 *  error naming the line of the first thing that isn't YAML: read by
 *  plainYamlTree where it can, and by the package where it can't */
export function yamlTree(text: string): YamlRead {
  return plainYamlTree(text) ?? packageYamlTree(text);
}

/** The tree of a YAML text as the `yaml` package reads it, for any YAML */
export function packageYamlTree(text: string): YamlRead {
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
  // Its leaves and its lists and mappings, an alias's each time it's used
  let leaves = 0, containers = 0;
  const visit = (node: unknown, depth: number, keyLine = 0): ValueTree => {
    if (!isAlias(node) && (isMap(node) || isSeq(node) ? ++containers : ++leaves) > MAX_YAML_NODES) throw new Error(TOO_MANY_NODES);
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

// Characters plainYamlTree leaves to the package: control characters,
// the byte order mark and a carriage return that doesn't end a line; but
// not U+2028 and U+2029, which YAML 1.1 read as breaks, and which the
// package reads as any other character, as R's yaml::write_yaml writes
// them in quotes
// eslint-disable-next-line no-control-regex
const NOT_PLAIN_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ufeff\ufffe\uffff]|\r(?!\n)/;
// Characters that start a scalar or key as something other than plain text
// (`-`, `?` and `:` only before a space or the line's end)
const INDICATORS = ',[]{}#&*!|>\'"%@`';
const SPACE = 32, HASH = 35, COLON = 58, DASH = 45, PLUS = 43, QUOTE = 39, DOUBLE_QUOTE = 34, BACKSLASH = 92, PIPE = 124, GREATER = 62, COMMA = 44, QUESTION = 63;
const OPEN_BRACKET = 91, CLOSE_BRACKET = 93, OPEN_BRACE = 123, CLOSE_BRACE = 125;
const AND = 38, STAR = 42, BANG = 33;
// An anchor, alias or tag as PyYAML, R and Quarto write them, `&id001`,
// `*id001`, `!expr`, `!!str` or `!!python/tuple`, from where it starts
const ANCHOR_RE = /[&*]([A-Za-z0-9_-]+)(?=[ \r\n,\]}]|$)/y;
const TAG_RE = /!!?[A-Za-z][A-Za-z0-9_/:.-]*(?=[ \r\n]|$)/y;

/** The characters each one-character escape of a double-quoted scalar
 *  stands for, as the package reads them */
const DOUBLE_ESCAPES: Record<string, string> = {
  0: '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', N: '\u0085', _: '\u00a0', L: '\u2028', P: '\u2029',
  ' ': ' ', '"': '"', '/': '/', '\\': '\\',
};
/** The hex digits of \x, \u and \U */
const HEX_ESCAPES: Record<string, number> = { x: 2, u: 4, U: 8 };

/** How many characters past a backslash at `at - 1` its escape has, or -1
 *  where it isn't one the package reads as a character, as an escaped
 *  line end, or \U past the last code point */
function escapeWidth(text: string, at: number): number {
  const c = text[at];
  if (c in DOUBLE_ESCAPES) return 1;
  const digits = HEX_ESCAPES[c];
  if (digits === undefined) return -1;
  const hex = text.slice(at + 1, at + 1 + digits);
  return hex.length === digits && /^[0-9a-fA-F]+$/.test(hex) && parseInt(hex, 16) <= 0x10ffff ? 1 + digits : -1;
}

/** The text of a double-quoted scalar on one line, from its opening quote
 *  at `from` to past its closing one at `to`, its escapes read */
function doubleQuoted(text: string, from: number, to: number): string {
  let out = '';
  for (let q = from + 1; q < to - 1; q++) {
    const c = text[q];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const next = text[++q];
    const digits = HEX_ESCAPES[next];
    if (digits === undefined) {
      out += DOUBLE_ESCAPES[next];
    } else {
      out += String.fromCodePoint(parseInt(text.slice(q + 1, q + 1 + digits), 16));
      q += digits;
    }
  }
  return out;
}

/** A line's text past the spaces at its start and, where `end`, before
 *  those at its end, found from the ends, as a pattern for the last tries
 *  each space of a long run within the line, and each run's rest again */
function pastSpaces(line: string, end = true): string {
  let a = 0, b = line.length;
  while (a < b && line[a] === ' ') a++;
  if (end) while (b > a && line[b - 1] === ' ') b--;
  return line.slice(a, b);
}

/** A plain scalar's text over lines, from `from` to `to` (see
 *  plainLinesBelow): its lines' texts, past their spaces, each two lines
 *  with no blank line between joined by a space and those with blank
 *  lines between by a line end each */
function plainLines(text: string, from: number, to: number): string {
  let out = '', gap = 0;
  for (const raw of text.slice(from, to).split('\n')) {
    const line = pastSpaces(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
    if (line === '') {
      gap++;
      continue;
    }
    out += out === '' ? line : (gap ? '\n'.repeat(gap) : ' ') + line;
    gap = 0;
  }
  return out;
}

/** The text of a single-quoted scalar over lines, from its opening quote
 *  at `from` to past its closing one at `to`, as YAML folds it: its lines'
 *  spaces at their ends and starts taken, but the first's start and the
 *  last's end, each two lines with no blank line between joined by a
 *  space and those with blank lines between by a line end each, and each
 *  '' one ' */
function singleLines(text: string, from: number, to: number): string {
  const lines = text.slice(from + 1, to - 1).split('\n').map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
  let end = lines[0].length;
  while (end && lines[0][end - 1] === ' ') end--;
  let out = lines[0].slice(0, end), gap = 0;
  for (let i = 1; i < lines.length; i++) {
    const last = i === lines.length - 1;
    const line = pastSpaces(lines[i], !last);
    if (line === '' && !last) {
      gap++;
      continue;
    }
    out += (gap ? '\n'.repeat(gap) : ' ') + line;
    gap = 0;
  }
  return out.replaceAll('\'\'', '\'');
}

/** The text of a double-quoted scalar over lines, from its opening quote
 *  at `from` to past its closing one at `to`, as YAML folds it, as
 *  singleLines does, but a line that ends in `\`, whose line end is
 *  escaped, joined to the next as it is, its spaces before the `\` kept,
 *  and the next's at its start taken, and an escaped space kept; each
 *  escape read as doubleQuoted reads it */
function doubleLines(text: string, from: number, to: number): string {
  const lines = text.slice(from + 1, to - 1).split('\n').map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
  let out = '', gap = 0, joined = false;
  for (let i = 0; i < lines.length; i++) {
    const last = i === lines.length - 1;
    let line = i ? lines[i].replace(/^ +/, '') : lines[i];
    // Where its text ends, past its last escape or character but a space,
    // and whether its line end is escaped
    let end = 0, escaped = false;
    for (let k = 0; k < line.length; k++) {
      if (line[k] === '\\') {
        if (k + 1 === line.length) { escaped = true; break; }
        k += escapeWidth(line, k + 1);
        end = k + 1;
      } else if (line[k] !== ' ') end = k + 1;
    }
    if (escaped) line = line.slice(0, -1);
    else if (!last) line = line.slice(0, end);
    if (i === 0) out = line;
    // A line of `\` alone isn't blank, its line end escaped
    else if (line === '' && !last && !joined && !escaped) {
      gap++;
      continue;
    } else out += (joined ? '' : gap ? '\n'.repeat(gap) : ' ') + line;
    joined = escaped;
    gap = 0;
  }
  return doubleQuoted('"' + out + '"', 0, out.length + 2);
}

/** A block scalar's text, from its header at `from` to past its last line
 *  that isn't blank at `to`, or past the blank lines after it where its
 *  header has `+` (see blockScalar): its lines past their indentation, its
 *  first that isn't blank's or `indent` where the header gives it, a blank
 *  line's empty, joined by line ends, or, folded (`>`), each two lines
 *  with no blank line between joined by a space and those with blank
 *  lines between by a line end each; with a line end after the last, but
 *  where its header has `-` */
function blockText(text: string, from: number, to: number, indent?: number): string {
  if (to === from + 1) return '';
  // Its last line's end, which the file's last line may not have, as the
  // package reads one there all the same
  const body = text.slice(text.indexOf('\n', from) + 1, to);
  const ends = body.endsWith('\n');
  const lines = (ends ? body.slice(0, -1) : body).split('\n').map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
  // Of spaces only, as blockScalar reads a blank line, not U+00A0
  const blank = (line: string) => /^ *$/.test(line);
  // Of none but blank lines, kept, a line end each
  if (lines.every(blank)) return '\n'.repeat(body.split('\n').length - 1);
  const width = indent ?? lines.find(line => !blank(line))!.search(/[^ ]/);
  const content = lines.map(line => (blank(line) ? '' : line.slice(width)));
  let out: string;
  if (text[from] === '|') {
    out = content.join('\n');
  } else {
    out = '';
    let gap = 0, any = false;
    for (const line of content) {
      if (line === '') {
        gap++;
        continue;
      }
      out += any ? (gap ? '\n'.repeat(gap) : ' ') + line : '\n'.repeat(gap) + line;
      any = true;
      gap = 0;
    }
  }
  // Its header's chomping indicator, after its indentation's or before
  const strip = text[from + 1] === '-' || text[from + 2] === '-' && /[1-9]/.test(text[from + 1]);
  return strip ? out : out + '\n';
}

/**
 * The tree of a YAML text of plain data, as packageYamlTree reads it, read
 * line by line without the package, in a fraction of its memory (see
 * plainYamlTape). Undefined for anything else, which packageYamlTree reads
 * instead. yaml-fast.test.ts holds the two to the same trees.
 */
export function plainYamlTree(text: string): YamlRead | undefined {
  const tape = plainYamlTape(text);
  return tape && ('error' in tape ? tape : { tree: tapeTree(tape), warnings: [] });
}

/**
 * Why plainYamlTape leaves a text to the package: a control character, or
 * a tab but in a comment or a string in quotes on one line; a flow collection with an item with no text, a mapping within
 * a sequence with no braces, as `[a: 1]`, or a key over lines; a folded block scalar that keeps its trailing lines (`>+`)
 * or gives its indentation, or one folded with a line more indented, or a
 * literal one that keeps lines that end the file with no line end; an anchor
 * or tag of a key or of no value, or an alias of no anchor or as a key, or
 * a tag that's not a name; a double-quoted scalar with an escape the package doesn't
 * read as a character, or, over lines, a line end escaped before a blank
 * line; a quoted scalar whose line below isn't more indented
 * than its key or dash, or a
 * plain one whose line below has what the package may read otherwise, as
 * `a: b`; a `?` key, a merge, `<<`, of what's no mapping or has an anchor
 * in it, or in an anchor's node an alias uses, or a key longer than
 * 1000 characters; a second document or `---` with more on its line;
 * nothing but comments; deeper than MAX_VALUE_DEPTH; or anything else,
 * as YAML the package reads as an error.
 */
export type YamlNotPlain = 'tab-or-control' | 'flow-collection' | 'block-scalar' | 'anchor' | 'alias' | 'tag' | 'escape' | 'multi-line-scalar'
  | 'complex-key' | 'merge-key' | 'long-key' | 'documents' | 'empty' | 'too-deep' | 'other';

/** A plain YAML leaf's kind, as plainYamlTape records it: a plain scalar,
 *  one in single or double quotes, or none, as `n:` has, one in double
 *  quotes with an escape, a block scalar, literal or folded, and a plain
 *  scalar over lines, one in single or double quotes over lines, and a
 *  plain one with a tag, which is its text */
const Y_PLAIN = 2, Y_SINGLE = 3, Y_DOUBLE = 4, Y_MISSING = 5, Y_ESCAPED = 6, Y_LITERAL = 7, Y_FOLDED = 8, Y_PLAIN_LINES = 9, Y_SINGLE_LINES = 10, Y_DOUBLE_LINES = 11, Y_TAGGED = 12;

/** How each kind's text is read, by the kind (see READ_OTHER) */
const YAML_READS = Array.from({ length: Y_TAGGED + 1 }, (_, kind) => (kind === Y_TAGGED ? READ_STRING : kind === Y_PLAIN ? READ_PLAIN_YAML : kind === Y_DOUBLE ? READ_QUOTED : kind === Y_MISSING ? READ_MISSING : READ_OTHER));

/**
 * The nodes of a YAML text of plain data, as packageYamlTree reads its
 * tree, read line by line without the package: block mappings and
 * sequences, compact (`- key: value`) and at their key's own column
 * (`key:\n- 1`, as R writes them), keys and scalars on one line, plain, in
 * single quotes or in double quotes, with escapes, as `\n`, plain ones
 * over lines (see plainLinesBelow), quoted ones over lines (see
 * quotedLines), block scalars (`|`, `>`, `|-` and
 * `>-`, and literal ones that keep their trailing lines or give their
 * indentation, as `|+` and `|2-`, see blockScalar), flow collections, over
 * lines too (see flow), anchors, whose nodes an alias has a copy of, and
 * tags, comments, and one `---` first. Undefined for anything else, as a
 * `?` key, a merge within an anchor's node an alias uses, a tab but in a comment or quotes, a scalar or empty file, past
 * MAX_VALUE_DEPTH, or YAML the package would read as an error, with why
 * to `notPlain`. A leaf's `first` is where it ends, past its
 * closing quote; a mapping's line is its key's, its dash's, or 0 at the
 * top, as packageYamlTree gives a mapping's row.
 */
export function plainYamlTape(text: string, notPlain?: (reason: YamlNotPlain) => void): ValueTape | { error: string } | undefined {
  if (NOT_PLAIN_RE.test(text)) {
    notPlain?.('tab-or-control');
    return undefined;
  }
  // The line being read: where it starts and ends, before any \r, its
  // number, where the next starts, and the column of what's left to read
  // of it, -1 past the last line and -2 at a document marker
  let lineStart = 0, lineEnd = 0, lineNo = -1, nextStart = 0, col = -1;
  let failed = false;
  // Its tabs, and those read, in comments and strings in quotes on one line,
  // by their places, a bit each: elsewhere a tab may be a space, which only
  // the package tells
  let tabs = 0, tabsRead = 0;
  for (let at = text.indexOf('\t'); at >= 0; at = text.indexOf('\t', at + 1)) tabs++;
  const tabRead = new Uint8Array(tabs ? (text.length >> 3) + 1 : 0);
  const readTabs = (from: number, to: number): void => {
    if (!tabs) return;
    for (let at = from; at < to; at++) {
      if (text.charCodeAt(at) !== 9 || tabRead[at >> 3] & 1 << (at & 7)) continue;
      tabRead[at >> 3] |= 1 << (at & 7);
      tabsRead++;
    }
  };
  // Whether a comment starts at `p`, or the line ends there
  const isRest = (p: number): boolean => {
    if (p === lineEnd) return true;
    if (text.charCodeAt(p) !== HASH) return false;
    readTabs(p, lineEnd);
    return true;
  };
  // Its nodes up to the most a file may have, its leaves and its lists and
  // mappings, past which it's an error
  const tape = new TapeWriter(text, 2 * MAX_YAML_NODES);
  // The indentation of each block scalar whose header gives it, by its leaf
  const indents = new Map<number, number>();
  // Why it isn't plain, the first reason found
  let reason: YamlNotPlain | undefined;
  const fail = (why: YamlNotPlain): -1 => {
    reason ??= why;
    failed = true;
    return -1;
  };
  // Each anchor's node, the last of its name, -1 till it's read, and the
  // most aliases within aliases in it, each of which the package counts as
  // one deeper; `nested`, those so far of the innermost anchor being read;
  // and how many merge keys the file had by its start, then those in it
  const anchors = new Map<string, { id: number; nested: number; merges: number }>();
  let merges = 0, anchored = 0;
  let nested = 0;
  // Why a scalar or key can't start at `p`, by its first character
  const startReason = (p: number): YamlNotPlain => {
    const c = text[p];
    return c === '[' || c === '{' ? 'flow-collection' : c === '|' || c === '>' ? 'block-scalar' : c === '&' ? 'anchor' : c === '*' ? 'alias'
      : c === '!' ? 'tag' : c === '?' ? 'complex-key' : 'other';
  };

  // Moves to the next line with more than spaces and a comment
  const advance = (): void => {
    while (nextStart <= text.length) {
      lineStart = nextStart;
      lineNo++;
      let end = text.indexOf('\n', lineStart);
      if (end < 0) end = text.length;
      nextStart = end + 1;
      lineEnd = end > lineStart && text.charCodeAt(end - 1) === 13 ? end - 1 : end;
      let p = lineStart;
      while (p < lineEnd && text.charCodeAt(p) === SPACE) p++;
      if (isRest(p)) continue;
      col = p - lineStart;
      // A document marker, `---` or `...`, which only the first line may be
      if (col === 0 && (text.startsWith('---', p) || text.startsWith('...', p)) && (p + 3 === lineEnd || text.charCodeAt(p + 3) === SPACE)) col = -2;
      return;
    }
    col = -1;
  };

  // Whether a `- ` or a lone `-` starts the line at `p`
  const isItem = (p: number): boolean => text.charCodeAt(p) === DASH && (p + 1 === lineEnd || text.charCodeAt(p + 1) === SPACE);
  // Whether plain text may start at `p`
  const plainStart = (p: number): boolean => {
    const c = text[p];
    if (INDICATORS.includes(c)) return false;
    if (c === '-' || c === '?' || c === ':') return p + 1 < lineEnd && text.charCodeAt(p + 1) !== SPACE;
    return true;
  };
  // The quoted text that starts at `p`, to its closing quote on the line,
  // and where it ends, and whether it has an escape, as `\n` in double
  // quotes, each of which is one the package reads (see DOUBLE_ESCAPES);
  // or undefined where it doesn't close on the line or has another escape
  const quoted = (p: number): { text: string; end: number; escaped?: true } | undefined => {
    if (text.charCodeAt(p) === DOUBLE_QUOTE) {
      let escaped = false;
      for (let q = p + 1; q < lineEnd; q++) {
        const c = text.charCodeAt(q);
        if (c === DOUBLE_QUOTE) readTabs(p, q);
        if (c === DOUBLE_QUOTE) return escaped ? { text: doubleQuoted(text, p, q + 1), end: q + 1, escaped: true } : { text: text.slice(p + 1, q), end: q + 1 };
        if (c !== BACKSLASH) continue;
        const width = escapeWidth(text, q + 1);
        if (width < 0 || q + 1 + width > lineEnd) return undefined;
        escaped = true;
        q += width;
      }
      return undefined;
    }
    let value = '';
    let from = p + 1;
    for (;;) {
      const close = text.indexOf('\'', from);
      if (close < 0 || close >= lineEnd) return undefined;
      value += text.slice(from, close);
      if (text.charCodeAt(close + 1) !== QUOTE || close + 1 >= lineEnd) {
        readTabs(p, close);
        return { text: value, end: close + 1 };
      }
      value += '\'';
      from = close + 2;
    }
  };
  // The key keyAt found last: where it's written, and its text where it's
  // quoted, which isn't as written
  let keyFrom = 0, keyTo = 0;
  let keyText: string | undefined;
  // Where the colon ends of the key that starts at `p`, or -1 where the
  // line isn't a key and a colon
  const keyAt = (p: number): number => {
    const c = text.charCodeAt(p);
    if (c === QUOTE || c === DOUBLE_QUOTE) {
      const key = quoted(p);
      if (!key || text.charCodeAt(key.end) !== COLON || !(key.end + 1 === lineEnd || text.charCodeAt(key.end + 1) === SPACE)) return -1;
      // YAML's key is at most 1024 characters
      if (key.end - p > 1000) return fail('long-key');
      keyFrom = p;
      keyTo = key.end;
      keyText = key.text;
      return key.end + 1;
    }
    if (!plainStart(p)) return -1;
    for (let j = p + 1; j < lineEnd; j++) {
      const d = text.charCodeAt(j);
      if (d === HASH && text.charCodeAt(j - 1) === SPACE) return -1;
      if (d === COLON && (j + 1 === lineEnd || text.charCodeAt(j + 1) === SPACE)) {
        let end = j;
        while (text.charCodeAt(end - 1) === SPACE) end--;
        if (j - p > 1000) return fail('long-key');
        keyFrom = p;
        keyTo = end;
        keyText = undefined;
        return j + 1;
      }
    }
    return -1;
  };
  // A scalar that starts at `p` and ends the line, as a leaf, and moves past it
  // Whether the line ends at `q`, past spaces and any comment after one
  const endsLine = (q: number): boolean => {
    const from = q;
    while (q < lineEnd && text.charCodeAt(q) === SPACE) q++;
    return (q === lineEnd || q > from) && isRest(q);
  };
  // A scalar that starts at `p`, in a mapping whose keys or a sequence
  // whose dashes are at column `parent`, and ends the line, or a block
  // scalar's lines below it, as a leaf, or a flow collection (see flow),
  // whose row, or an alias's, is at `line`, and moves past it; `tagged`,
  // whether it has a tag, by which a plain scalar is its text
  const scalar = (p: number, depth: number, parent: number, rowLine: number, member: boolean, tagged = false): number => {
    if (depth > MAX_VALUE_DEPTH) return fail('too-deep');
    const c = text.charCodeAt(p);
    if (c === PIPE || c === GREATER) return blockScalar(p, parent);
    if (c === OPEN_BRACKET || c === OPEN_BRACE) {
      const id = flow(p, depth, rowLine, parent, 1);
      if (id < 0) return -1;
      if (!endsLine(flowEnd)) return fail('flow-collection');
      advance();
      return id;
    }
    let kind: number, end: number;
    // Its first line's, which lines below it don't change
    const line = lineNo;
    if ((c === QUOTE || c === DOUBLE_QUOTE) && !quoted(p)) {
      const close = quotedLines(p, parent);
      if (close < 0) return -1;
      const id = tape.leaf(c === QUOTE ? Y_SINGLE_LINES : Y_DOUBLE_LINES, p, close, line);
      advance();
      return id;
    }
    if (c === QUOTE || c === DOUBLE_QUOTE) {
      const read = quoted(p);
      if (!read) {
        const close = text.indexOf(text[p], p + 1);
        return fail(c === DOUBLE_QUOTE && close >= 0 && close < lineEnd ? 'escape' : 'multi-line-scalar');
      }
      if (!endsLine(read.end)) return fail('other');
      kind = c === QUOTE ? Y_SINGLE : read.escaped ? Y_ESCAPED : Y_DOUBLE;
      end = read.end;
    } else {
      if (c === STAR) {
        const id = aliased(p, depth, rowLine);
        if (id < 0 || !endsLine(ANCHOR_RE.lastIndex)) return fail('alias');
        advance();
        return id;
      }
      if (c === AND || c === BANG) return withProps(p, depth, parent, rowLine, member);
      if (!plainStart(p)) return fail(startReason(p));
      end = lineEnd;
      let commented = false;
      for (let j = p + 1; j < lineEnd; j++) {
        const d = text.charCodeAt(j);
        if (d === HASH && text.charCodeAt(j - 1) === SPACE) { readTabs(j, lineEnd); end = j; commented = true; break; }
        if (d === COLON && (j + 1 === lineEnd || text.charCodeAt(j + 1) === SPACE)) return fail('other');
      }
      while (text.charCodeAt(end - 1) === SPACE) end--;
      kind = tagged ? Y_TAGGED : Y_PLAIN;
      // Its lines below, more indented than `parent`, as libyaml, R's
      // yaml::write_yaml's and Python's yaml.dump's, wraps a long string
      // past 80 columns, but where a comment ends its first: to the end of
      // its last, and the line after it next
      if (!commented) {
        const below = plainLinesBelow(parent);
        if (below < 0) return -1;
        if (below > end) {
          kind = Y_PLAIN_LINES;
          end = below;
        }
      }
    }
    const id = tape.leaf(kind, p, end, line);
    advance();
    return id;
  };
  // The position past an anchor and a tag that start at `p`, in either
  // order, and spaces after them, setting `anchor` and `tag`, or -1
  let anchor: ReturnType<typeof anchors.get>, tag = false;
  const pastProps = (p: number): number => {
    anchor = undefined;
    tag = false;
    for (;;) {
      const c = text.charCodeAt(p);
      if (c !== AND && c !== BANG) return p;
      const re = c === AND ? ANCHOR_RE : TAG_RE;
      re.lastIndex = p;
      const found = re.exec(text);
      if (!found || (c === AND ? anchor : tag)) return fail(c === AND ? 'anchor' : 'tag');
      // One's from where it starts, so an alias to it within it is known
      if (c === AND) {
        anchors.set(found[1], anchor = { id: -1, nested, merges });
        nested = 0;
        anchored++;
      }
      else tag = true;
      p = re.lastIndex;
      while (p < lineEnd && text.charCodeAt(p) === SPACE) p++;
    }
  };
  // A value with an anchor or a tag that starts at `p`: on its line, or a
  // block below it, a mapping member's a sequence at its key's column too
  const withProps = (p: number, depth: number, parent: number, rowLine: number, member: boolean): number => {
    const from = p;
    p = pastProps(p);
    if (p < 0) return -1;
    const own = anchor;
    let id: number;
    if (isRest(p)) {
      advance();
      if (col > parent) id = block(depth, member ? rowLine : lineNo, parent);
      else if (member && col === parent && isItem(lineStart + col)) id = sequence(depth);
      else return fail(startReason(from));
    } else if (text.charCodeAt(p) === STAR) {
      return fail(startReason(from));
    } else {
      id = scalar(p, depth, parent, rowLine, member, tag);
    }
    named(own, id);
    return id;
  };
  // An anchor's node, read
  const named = (own: typeof anchor, id: number): void => {
    if (!own) return;
    own.id = id;
    own.merges = merges - own.merges;
    [own.nested, nested] = [nested, Math.max(nested, own.nested)];
  };
  // A copy of the node of the alias that starts at `p`, at `line` where
  // it's a mapping, one deeper than the alias, as the package reads it; or
  // -1, failed, where no anchor before it, or one it's within, has its name
  const aliased = (p: number, depth: number, rowLine: number): number => {
    ANCHOR_RE.lastIndex = p;
    const name = ANCHOR_RE.exec(text)?.[1];
    const from = name === undefined ? undefined : anchors.get(name);
    if (!from || from.id < 0) return fail('alias');
    // The package counts what a merge leaves out each time it's used
    if (from.merges) return fail('merge-key');
    const id = tape.copy(from.id, MAX_VALUE_DEPTH - depth - 1 - from.nested, (was, is) => { if (indents.has(was)) indents.set(is, indents.get(was)!); });
    if (id < 0) return fail('too-deep');
    nested = Math.max(nested, from.nested + 1);
    tape.setLine(id, rowLine);
    return id;
  };
  // Where the last of the lines below the current one that continue a
  // plain scalar ends, past its text, with nextStart and lineNo set past
  // it, or 0 where none does: each more indented than `parent`, and blank
  // lines between them; or -1, failed, where one has text the package may
  // read otherwise, as a colon before a space, or a comment
  const plainLinesBelow = (parent: number): number => {
    let at = nextStart, lines = 0, last = 0, lastLines = 0;
    while (at < text.length) {
      let e = text.indexOf('\n', at);
      if (e < 0) e = text.length;
      const le = e > at && text.charCodeAt(e - 1) === 13 ? e - 1 : e;
      let s = at;
      while (s < le && text.charCodeAt(s) === SPACE) s++;
      lines++;
      if (s < le) {
        if (s - at <= parent || text.charCodeAt(s) === HASH) break;
        const c = text.charCodeAt(s), d = text.charCodeAt(s + 1);
        // Text, whatever it starts with, as `"`, `&` or `- `, but a colon, or
        // at the file's own column, as a document's marker
        if (c === COLON && (s + 1 === le || d === SPACE)) return fail('multi-line-scalar');
        if (s === at && (INDICATORS.includes(text[s]) || (c === DASH || c === QUESTION) && (s + 1 === le || d === SPACE) || text.startsWith('---', s) || text.startsWith('...', s))) return fail('multi-line-scalar');
        for (let j = s + 1; j < le; j++) {
          const f = text.charCodeAt(j);
          if (f === HASH && text.charCodeAt(j - 1) === SPACE || f === COLON && (j + 1 === le || text.charCodeAt(j + 1) === SPACE)) return fail('multi-line-scalar');
        }
        last = le;
        while (text.charCodeAt(last - 1) === SPACE) last--;
        lastLines = lines;
      }
      at = e + 1;
    }
    if (!lastLines) return 0;
    // To the line after its last
    for (let k = 0; k < lastLines; k++) nextStart = text.indexOf('\n', nextStart) + 1 || text.length + 1;
    lineNo += lastLines;
    return last;
  };
  // Where a quoted scalar that starts at `p` and doesn't close on its
  // line closes, past its quote, as R's yaml::write_yaml wraps a long
  // string in quotes, as one with a colon or a tab, past 80 columns, with
  // nextStart and lineNo set past the line it closes on: its lines below,
  // each more indented than `parent`, and blank lines between, each of
  // its escapes one the package reads as a character or a line end, as `\`
  // last on a line, which a blank line doesn't follow, and nothing after
  // its quote but spaces and a comment; or -1, failed
  const quotedLines = (p: number, parent: number, inFlow = false): number => {
    const double = text.charCodeAt(p) === DOUBLE_QUOTE;
    // The line being read: where it starts, its first character past its
    // spaces, and where it ends, from the quote's line, past the quote
    let at = lineStart, s = p + 1, le = lineEnd, e = nextStart - 1, lines = 0, joined = false;
    for (;;) {
      if (s < le) {
        if (lines > 0 && s - at <= parent) return fail('multi-line-scalar');
        // One a document's marker may start, at the file's own column
        if (lines > 0 && s === at && (text.startsWith('---', s) || text.startsWith('...', s))) return fail('multi-line-scalar');
        joined = false;
        for (let q = s; q < le; q++) {
          const c = text.charCodeAt(q);
          if (double && c === BACKSLASH) {
            if (q + 1 === le) { joined = true; break; }
            const width = escapeWidth(text, q + 1);
            if (width < 0 || q + 1 + width > le) return fail('escape');
            q += width;
            continue;
          }
          if (c !== (double ? DOUBLE_QUOTE : QUOTE)) continue;
          if (!double && q + 1 < le && text.charCodeAt(q + 1) === QUOTE) { q++; continue; }
          // Nothing after it but spaces and a comment, but in a flow
          // collection
          let k = q + 1;
          while (k < le && text.charCodeAt(k) === SPACE) k++;
          if (!inFlow && k < le && !(text.charCodeAt(k) === HASH && k > q + 1)) return fail('other');
          // To the line it closes on
          lineStart = at;
          lineEnd = le;
          nextStart = e + 1;
          lineNo += lines;
          return q + 1;
        }
      } else if (joined) return fail('escape');
      // The next line
      at = e + 1;
      if (at >= text.length) return fail('multi-line-scalar');
      e = text.indexOf('\n', at);
      if (e < 0) e = text.length;
      le = e > at && text.charCodeAt(e - 1) === 13 ? e - 1 : e;
      s = at;
      while (s < le && text.charCodeAt(s) === SPACE) s++;
      lines++;
    }
  };
  const missing = (line: number, depth: number): number => (depth > MAX_VALUE_DEPTH ? fail('too-deep') : tape.leaf(Y_MISSING, 0, 0, line));

  // A block scalar, `|` or `>` at `p`, and `-` after it or nothing, as R's
  // yaml::write_yaml writes a string over lines: its lines below, more
  // indented than `parent` and as indented as its first that isn't blank,
  // or, where its header gives the indentation, as a string whose first
  // line starts with a space has it, `|2-`, `parent` and that many more,
  // as a leaf from its header to its last such line's end (see
  // blockText), or, where it keeps its trailing lines, as a string that
  // ends in two line ends has it, `|+`, past the blank lines after it, and
  // moves past them. Fails where it's folded and keeps its trailing lines
  // or gives its indentation, has a blank line more indented than its
  // own, is folded with a line more indented, or keeps lines that end the
  // file with no line end, all rare, which the package reads. One of
  // blank lines only is the empty text, its leaf's end past its header's
  // first character, but where it keeps them, a line end each.
  const blockScalar = (p: number, parent: number): number => {
    const folded = text.charCodeAt(p) === GREATER;
    let q = p + 1;
    // Its chomping and indentation indicators, in either order
    let chomp = 0, given = 0;
    for (let k = 0; k < 2; k++) {
      const c = text.charCodeAt(q);
      if (!chomp && (c === DASH || c === PLUS)) chomp = c;
      else if (!given && c >= 49 && c <= 57) given = c - 48;
      else break;
      q++;
    }
    const keep = chomp === PLUS;
    if (folded && (keep || given)) return fail('block-scalar');
    if (q < lineEnd && text.charCodeAt(q) !== SPACE) return fail('block-scalar');
    if (!endsLine(q)) return fail('block-scalar');
    const header = lineNo;
    // Its lines: where the next starts, how many were read, its
    // indentation, the widest blank line before its first that isn't, and
    // where its last line that isn't blank ends, past its line end
    let at = nextStart, lines = 0, indent = given ? parent + given : -1, leading = 0, end = -1;
    while (at < text.length) {
      let e = text.indexOf('\n', at);
      if (e < 0) e = text.length;
      const le = e > at && text.charCodeAt(e - 1) === 13 ? e - 1 : e;
      let s = at;
      while (s < le && text.charCodeAt(s) === SPACE) s++;
      const width = s - at;
      if (s === le) {
        if (indent < 0) leading = Math.max(leading, width);
        else if (width > indent) return fail('block-scalar');
      } else {
        if (indent < 0) {
          if (width <= parent) break;
          indent = width;
          if (leading > indent) return fail('block-scalar');
        } else if (width < indent) {
          break;
        } else if (folded && width > indent) {
          return fail('block-scalar');
        }
        end = Math.min(e + 1, text.length);
      }
      lines++;
      at = e + 1;
    }
    // Kept lines that end the file with no line end, which the package
    // reads by rules of its own
    if (keep && at >= text.length && !text.endsWith('\n')) return fail('block-scalar');
    // To the end of its last line that isn't blank, or of the last line it
    // read where it keeps its trailing lines; or, of none but blank lines,
    // the empty text, but where it keeps them, a line end each
    const id = tape.leaf(folded ? Y_FOLDED : Y_LITERAL, p, keep ? Math.min(at, text.length) : end < 0 ? p + 1 : end, header);
    if (given) indents.set(id, indent);
    nextStart = Math.min(at, text.length + 1);
    lineNo += lines;
    advance();
    return id;
  };

  // Past spaces, comments and line ends in a flow collection, from `q`, to
  // a character, on a line more indented than `parent`, but the outermost
  // collection's close, which may be at its column; or -1, failed
  const flowSpace = (q: number, parent: number, level: number): number => {
    for (;;) {
      while (q < lineEnd && text.charCodeAt(q) === SPACE) q++;
      if (q < lineEnd && !(text.charCodeAt(q) === HASH && text.charCodeAt(q - 1) === SPACE)) return q;
      readTabs(q, lineEnd);
      q = flowLine(parent, level);
      if (q < 0) return -1;
    }
  };
  // To the next line, of a flow collection, and its first character past
  // its spaces, its end where it's blank; or -1, failed
  const flowLine = (parent: number, level: number): number => {
    if (nextStart > text.length) return fail('flow-collection');
    lineStart = nextStart;
    lineNo++;
    let end = text.indexOf('\n', lineStart);
    if (end < 0) end = text.length;
    nextStart = end + 1;
    lineEnd = end > lineStart && text.charCodeAt(end - 1) === 13 ? end - 1 : end;
    let q = lineStart;
    while (q < lineEnd && text.charCodeAt(q) === SPACE) q++;
    const c = text.charCodeAt(q), width = q - lineStart;
    if (q === lineEnd || c === HASH || width > parent && !(width === 0 && (text.startsWith('---', q) || text.startsWith('...', q)))) return q;
    return width === parent && level === 1 && (c === CLOSE_BRACKET || c === CLOSE_BRACE) ? q : fail('flow-collection');
  };
  // The scalar that starts at `q` in a flow collection, setting `flowEnd`
  // past it, plain ones to a comma, bracket, brace, colon or comment, and
  // over lines, as PyYAML wraps a long one; or -1, failed. `flowKey`: its
  // text where it's a key and on one line
  let flowEnd = 0;
  let flowKey: string | undefined;
  const flowScalar = (q: number, parent: number, level: number, tagged: boolean, key: boolean): number => {
    const c = text.charCodeAt(q), line = lineNo;
    if (c === QUOTE || c === DOUBLE_QUOTE) {
      const read = quoted(q);
      if (!read) {
        const close = key ? fail('flow-collection') : quotedLines(q, parent, true);
        if (close < 0) return -1;
        flowEnd = close;
        return tape.leaf(c === QUOTE ? Y_SINGLE_LINES : Y_DOUBLE_LINES, q, close, line);
      }
      flowEnd = read.end;
      flowKey = read.text;
      return key ? 0 : tape.leaf(c === QUOTE ? Y_SINGLE : read.escaped ? Y_ESCAPED : Y_DOUBLE, q, read.end, line);
    }
    const from = q;
    const isIndicator = (at: number) => { const d = text.charCodeAt(at); return d === COMMA || d === OPEN_BRACKET || d === CLOSE_BRACKET || d === OPEN_BRACE || d === CLOSE_BRACE; };
    const endsAt = (at: number) => at >= lineEnd || text.charCodeAt(at) === SPACE || isIndicator(at);
    if (INDICATORS.includes(text[q]) || (c === DASH || c === QUESTION || c === COLON) && endsAt(q + 1)) return fail('flow-collection');
    let to = q;
    for (;;) {
      while (q < lineEnd) {
        const d = text.charCodeAt(q);
        if (isIndicator(q) || d === COLON && endsAt(q + 1) || d === HASH && text.charCodeAt(q - 1) === SPACE) break;
        if (d !== SPACE) to = q + 1;
        q++;
      }
      flowEnd = q;
      if (q < lineEnd || key) break;
      // Its next line, but where that ends it
      q = flowLine(parent, level);
      if (q < 0) return -1;
      flowEnd = q;
      const d = text.charCodeAt(q);
      if (d === COMMA || d === CLOSE_BRACKET || d === CLOSE_BRACE || d === HASH) break;
      // Text, whatever else it starts with, as plainLinesBelow's
      if (isIndicator(q) || d === COLON && endsAt(q + 1) || q === lineStart && (INDICATORS.includes(text[q]) || (d === DASH || d === QUESTION) && endsAt(q + 1))) return fail('flow-collection');
    }
    flowKey = undefined;
    keyFrom = from;
    keyTo = to;
    return key ? 0 : tape.leaf(lineNo > line && to > text.indexOf('\n', from) ? Y_PLAIN_LINES : tagged ? Y_TAGGED : Y_PLAIN, from, to, line);
  };
  // A value in a flow collection, `depth` deep, that starts at `q`, past any
  // anchor and tag, a mapping's row at `line`, setting `flowEnd` past it
  const flowValue = (q: number, depth: number, line: number, parent: number, level: number): number => {
    if (depth > MAX_VALUE_DEPTH) return fail('too-deep');
    const c = text.charCodeAt(q);
    if (c === STAR) {
      const id = aliased(q, depth, line);
      flowEnd = ANCHOR_RE.lastIndex;
      return id;
    }
    let own: typeof anchor, tagged = false;
    if (c === AND || c === BANG) {
      const at = q;
      q = pastProps(q);
      if (q < 0) return -1;
      own = anchor;
      tagged = tag;
      if (q === lineEnd) return fail(startReason(at));
    }
    const d = text.charCodeAt(q);
    const id = d === OPEN_BRACKET || d === OPEN_BRACE ? flow(q, depth, line, parent, level + 1) : flowScalar(q, parent, level, tagged, false);
    named(own, id);
    return id;
  };
  // A flow collection that starts at `p`, the `level`th in another, in a
  // block at column `parent`: a sequence, as `[1, 2]`, or a mapping, as
  // `{a: 1, b: 2}`, its row at `rowLine`, on one line or over lines, as
  // PyYAML writes the innermost of a tree's, setting flowEnd past its
  // close; or -1, failed, for what this file's head says
  const flow = (p: number, depth: number, rowLine: number, parent: number, level: number): number => {
    if (depth > MAX_VALUE_DEPTH) return fail('too-deep');
    const mapping = text.charCodeAt(p) === OPEN_BRACE, close = mapping ? CLOSE_BRACE : CLOSE_BRACKET;
    const id = tape.node(mapping ? TAPE_OBJECT : TAPE_ARRAY, p, mapping ? rowLine : lineNo);
    const base = tape.top;
    let sources: number[] | undefined;
    let q = p + 1;
    for (;;) {
      q = flowSpace(q, parent, level);
      if (q < 0) return -1;
      if (text.charCodeAt(q) === close) break;
      let item: number;
      if (mapping) {
        const line = lineNo;
        const quote = text.charCodeAt(q) === QUOTE || text.charCodeAt(q) === DOUBLE_QUOTE;
        if (flowScalar(q, parent, level, false, true) < 0) return -1;
        if (flowEnd - q > 1000) return fail('long-key');
        if (quote) { keyFrom = q; keyTo = flowEnd; }
        const merged = isMerge(), were = anchored;
        const name = merged ? -1 : tape.nameOf(depth, tape.top - base, keyFrom, keyTo, flowKey);
        const past = flowSpace(flowEnd, parent, level);
        if (past < 0) return -1;
        const c = text.charCodeAt(past);
        if (c === COLON) {
          // Before a space, but right after a quote
          const next = text.charCodeAt(past + 1);
          if (!(quote && past === flowEnd) && !(past + 1 >= lineEnd || next === SPACE || next === COMMA || next === CLOSE_BRACE)) return fail('flow-collection');
          const colonLine = lineNo;
          q = flowSpace(past + 1, parent, level);
          if (q < 0) return -1;
          const d = text.charCodeAt(q);
          if (d === COMMA || d === CLOSE_BRACE) {
            item = missing(colonLine, depth + 1);
            flowEnd = q;
          } else item = flowValue(q, depth + 1, line, parent, level);
        } else {
          item = missing(line, depth + 1);
          flowEnd = past;
        }
        if (item < 0) return -1;
        if (merged && anchored > were) return fail('merge-key');
        if (merged) (sources ??= []).push(item);
        else {
          tape.name[item] = name;
          tape.push(item);
        }
      } else {
        item = flowValue(q, depth + 1, lineNo, parent, level);
        if (item < 0) return -1;
        tape.push(item);
      }
      q = flowSpace(flowEnd, parent, level);
      if (q < 0) return -1;
      const sep = text.charCodeAt(q);
      if (sep === close) break;
      if (sep !== COMMA) return fail('flow-collection');
      q++;
    }
    if (sources && mergeAll(sources, base) < 0) return -1;
    tape.close(id, base);
    flowEnd = q + 1;
    return id;
  };

  // Whether the key keyAt or flowScalar found is `<<`, whose mapping's, or
  // list of mappings', members are its mapping's too, but those it has
  const isMerge = (): boolean => keyTo - keyFrom === 2 && text.startsWith('<<', keyFrom);
  // The members of the mapping open since `base`, with those of `sources`,
  // the values of its merge keys, after its own; or -1, failed, for one
  // that's no mapping
  const mergeAll = (sources: number[], base: number): number => {
    const given = tape.namesSince(base);
    for (const source of sources) if (!tape.merge(source, given, Y_MISSING)) return fail('merge-key');
    merges += sources.length;
    return 0;
  };

  // The block that starts at the current line's column, in one at column
  // `parent`: a sequence, or a mapping, or a flow one, at `line`
  const block = (depth: number, line: number, parent: number): number => {
    const p = lineStart + col, c = text.charCodeAt(p);
    if (c === OPEN_BRACKET || c === OPEN_BRACE) return scalar(p, depth, parent, line, false);
    return isItem(p) ? sequence(depth) : mapping(depth, line);
  };

  // The sequence whose items' dashes are at the current column
  const sequence = (depth: number): number => {
    if (depth > MAX_VALUE_DEPTH) return fail('too-deep');
    const at = col;
    const id = tape.node(TAPE_ARRAY, lineStart + at, lineNo);
    const base = tape.top;
    while (col === at && isItem(lineStart + at)) {
      const dashLine = lineNo;
      let p = lineStart + at + 1;
      while (p < lineEnd && text.charCodeAt(p) === SPACE) p++;
      let item: number;
      if (isRest(p)) {
        advance();
        item = col > at ? block(depth + 1, lineNo, at) : missing(dashLine, depth + 1);
      } else {
        // On the dash's line: a sequence, a mapping or a scalar
        col = p - lineStart;
        item = isItem(p) ? sequence(depth + 1) : keyAt(p) >= 0 ? mapping(depth + 1, lineNo) : failed ? -1 : scalar(p, depth + 1, at, lineNo, false);
      }
      if (item < 0) return -1;
      tape.push(item);
    }
    if (col > at) return fail('multi-line-scalar');
    tape.close(id, base);
    return id;
  };

  // The mapping whose keys are at the current column
  const mapping = (depth: number, line: number): number => {
    if (depth > MAX_VALUE_DEPTH) return fail('too-deep');
    const at = col;
    const id = tape.node(TAPE_OBJECT, lineStart + at, line);
    const base = tape.top;
    let sources: number[] | undefined;
    while (col === at) {
      const after = keyAt(lineStart + at);
      if (after < 0) return fail(startReason(lineStart + at));
      const merged = isMerge(), were = anchored;
      const name = merged ? -1 : tape.nameOf(depth, tape.top - base, keyFrom, keyTo, keyText);
      const keyLine = lineNo;
      let p = after;
      while (p < lineEnd && text.charCodeAt(p) === SPACE) p++;
      let value: number;
      if (isRest(p)) {
        advance();
        // A block under the key, or a sequence at its column
        value = col > at ? block(depth + 1, keyLine, at) : col === at && isItem(lineStart + at) ? sequence(depth + 1) : missing(keyLine, depth + 1);
      } else {
        value = isItem(p) ? fail('other') : scalar(p, depth + 1, at, keyLine, true);
      }
      if (value < 0) return -1;
      // Not one with an anchor in it, whose node a merge takes apart
      if (merged && anchored > were) return fail('merge-key');
      if (merged) (sources ??= []).push(value);
      else {
        tape.name[value] = name;
        tape.push(value);
      }
    }
    if (col > at) return fail('multi-line-scalar');
    if (sources && mergeAll(sources, base) < 0) return -1;
    tape.close(id, base);
    return id;
  };

  advance();
  // One `---` first
  if (col === -2 && lineEnd - lineStart === 3 && text.startsWith('---', lineStart)) advance();
  if (col < 0) {
    notPlain?.('empty');
    return undefined;
  }
  const top = block(0, 0, -1);
  if (top < 0 || failed || col !== -1 || tabsRead < tabs) {
    notPlain?.(tabs && tabsRead < tabs ? 'tab-or-control' : reason ?? (col === -2 ? 'documents' : 'other'));
    return undefined;
  }
  if (tape.size - tape.containers > MAX_YAML_NODES || tape.containers > MAX_YAML_NODES) {
    // The tape counts the lists of merge keys too, which the package's tree
    // hasn't, so it's the package's to count
    if (merges) {
      notPlain?.('merge-key');
      return undefined;
    }
    return { error: TOO_MANY_NODES };
  }
  return tape.finish(leafReader(indents), YAML_READS);
}

/** A leaf's value, of a tape plainYamlTape wrote, with each block scalar's
 *  indentation its header gives: made here, as one made there would keep
 *  the writer, whose room is about the tape's own size */
function leafReader(indents: Map<number, number>): (tape: ValueTape, id: number) => Value {
  return (tape, id) => plainLeaf(tape, id, indents.get(id));
}

/** A leaf's value, of a tape plainYamlTape wrote */
function plainLeaf(tape: ValueTape, id: number, indent?: number): Value {
  const from = tape.start[id], to = tape.first[id];
  switch (tape.kind[id]) {
    case Y_PLAIN: return scalarValue(tape.text.slice(from, to), 'PLAIN');
    case Y_TAGGED: return { kind: 'string', text: tape.text.slice(from, to) };
    case Y_SINGLE: return { kind: 'string', text: tape.text.slice(from + 1, to - 1).replaceAll('\'\'', '\'') };
    case Y_DOUBLE: return { kind: 'string', text: tape.text.slice(from + 1, to - 1) };
    case Y_ESCAPED: return { kind: 'string', text: doubleQuoted(tape.text, from, to) };
    case Y_LITERAL: case Y_FOLDED: return { kind: 'string', text: blockText(tape.text, from, to, indent) };
    case Y_PLAIN_LINES: return scalarValue(plainLines(tape.text, from, to), 'PLAIN');
    case Y_SINGLE_LINES: return { kind: 'string', text: singleLines(tape.text, from, to) };
    case Y_DOUBLE_LINES: return { kind: 'string', text: doubleLines(tape.text, from, to) };
    default: return { kind: 'missing' };
  }
}
