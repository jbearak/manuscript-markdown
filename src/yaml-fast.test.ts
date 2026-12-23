// plainYamlTree, the YAML reader that reads plain data line by line, held
// to the tree the `yaml` package's reader gives (packageYamlTree) on random
// YAML, within what plainYamlTree reads and just past it: each text either
// gives the same tree and warnings, or plainYamlTree leaves it to the package.
import { describe, expect, test, setDefaultTimeout } from 'bun:test';
import { MAX_VALUE_DEPTH, MAX_YAML_NODES, packageYamlTree, plainYamlTree, yamlTree } from './yaml-values';

// CI takes up to seven times as long as a laptop, past the 5 s a test has
setDefaultTimeout(120_000);

/** A seeded generator, so a failure names the text that gives it */
function random(seed: number, rough: boolean) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  // Rough text has what plainYamlTree leaves to the package now and then
  return { chance: (p: number) => next() < p, int, pick: <T>(list: readonly T[]): T => list[int(list.length)], rough };
}
type Random = ReturnType<typeof random>;

const NUMBERS = ['1', '0', '-0', '-0.5', '1e5', '1E+2', '1.5e-3', '.5', '1.', '0x1F', '0o17', '+1', '1_000', '007', '12345678901234567890', '-10.25', '.inf', '-.Inf', '.nan', 'NaN'];
const MISSING = ['null', 'Null', 'NULL', '~', 'nULL', 'none'];
const WORDS = ['yes', 'no', 'true', 'False', 'on', 'x', 'a b', 'x1', '(Intercept)', 'age:sex', 'std.error', 'é', '中文', '😀 ok', 'x,y', 'a=b', 'say "hi"', 'it\'s', 'back\\slash', '50%', 'a|b', 'x>y', 'a-b', 'a#b', 'C#', 'a:b:c', 'see\u2028below', 'p\u2029', '\u2028'];
// Text that's a plain scalar only in quotes
const QUOTED = ['a # b', 'x: y', '# x', '- x', '[a]', '{a}', 'a: #b', '&a', '*a', '!a', '|', '> x', ' lead', 'trail ', 'x:', '', '\'', '"', '?', ': x', '---'];
// Characters short random text is made of, every leading character a scalar
// or key may have
const CHARACTERS = ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCXYZ[\\]^_`abcxyz{|}~é中\u2028\u2029';
// Text YAML reads as something other than a plain scalar, or as more than one
const ODD = ['a: b', 'a:', 'a #b', '#a', '- x', '-', '?', '? x', ':', ': x', '?x', ':x', '-x', '[a]', '{a: 1}', '[]', '&a x', '*a', '!t x', '!!str 1', '|', '>', '%x', '@x', '`x', '---', '...', '--- x', 'a, b', 'a]', 'x #', '<<'];
const KEYS = ['a', 'b', 'c', 'a', 'term', 'estimate', 'std.error', 'p.value', 'conf.low', '1', '0.5', '~', 'null', 'yes', 'a b', 'x:y', 'k#1', 'é', '中', '-k', '.k', '(Intercept)', 'a.b.c', ''];

/** One to six random characters */
function randomText(r: Random): string {
  let text = '';
  for (let n = 1 + r.int(6); n > 0; n--) text += r.pick([...CHARACTERS]);
  return text;
}

function scalarText(r: Random): string {
  if (r.rough && r.chance(0.04)) return r.pick(ODD);
  if (r.chance(0.1)) return r.rough ? randomText(r) : '\u0000' + r.pick([randomText(r), r.pick(QUOTED)]);
  if (r.chance(0.35)) return r.pick(NUMBERS);
  if (r.chance(0.15)) return r.chance(0.3) ? '' : r.pick(MISSING);
  return r.pick(WORDS);
}

/** A scalar as YAML writes it: plain, in single quotes or in double quotes,
 *  and always quoted after a \0 */
function scalar(r: Random, text: string): string {
  const quote = text.startsWith('\u0000');
  if (quote) text = text.slice(1);
  const style = quote ? 6 + r.int(4) : r.int(10);
  if (style < 6) return text;
  if (style < 8) return '\'' + text.replace(/'/g, '\'\'') + '\'';
  // An escape now and then, as Python's yaml.dump writes a line end, and
  // rough text's escapes the package doesn't read as a character
  const escaped = text.replace(/["\\]/g, c => '\\' + c);
  return '"' + (r.chance(0.2) ? escaped + r.pick(DOUBLE_ESCAPES) : escaped) + (r.rough && r.chance(0.05) ? r.pick(BAD_ESCAPES) : '') + '"';
}

function key(r: Random): string {
  const odd = r.rough && r.chance(0.05);
  const made = !odd && r.chance(0.1);
  const name = odd ? r.pick(ODD) : made ? randomText(r) : r.pick(KEYS);
  const style = r.int(10);
  // Random text is plain only in rough text
  if (style < 7 && name !== '' && (r.rough || !made)) return name;
  if (style === 9 && r.chance(0.3)) return '"' + name.replace(/["\\]/g, c => '\\' + c) + r.pick(DOUBLE_ESCAPES) + '"';
  if (style < 9 || (!r.rough && /["\\]/.test(name))) return '\'' + name.replace(/'/g, '\'\'') + '\'';
  return '"' + name.replace(/["\\]/g, c => '\\' + c) + '"';
}

// Escapes of a double-quoted scalar the package reads as characters, and
// those it doesn't, or that run past the line
const DOUBLE_ESCAPES = ['\\n', '\\t', '\\"', '\\\\', '\\/', '\\u00e9', '\\x41', '\\U0001F600', '\\ud83d\\ude00', '\\0', '\\e', '\\N', '\\_', '\\L', '\\ ', 'a\\nb', '\\r\\n'];
const BAD_ESCAPES = ['\\q', '\\x4', '\\u12', '\\U00110000', '\\', '\\\t'];
// One-line flow collections plainYamlTree reads, and, in rough text, those
// it leaves to the package
const FLOWS = ['{a: 1}', '{a: 1, b: x, "c": [2, ~]}', '{a: {b: 1}, c: {}}', '[{a: 1}, {a: 2}]', '{a, b: , c: 1}', '[1,]', '[:x]', '!!str 1', '[1, !!float 2]', '[1, 2]', '[]', '{}', '[ ]', '{ }', '[a, \'b c\', "d\\n"]', '[[1, 2], [3]]', '[x, -1, .5, ~, null]', '[a b,c]', '[-x, a#b]', '[{}, []]', '[\'\', ""]'];
const ROUGH_FLOWS = ['{a: 1,}', '{a :1}', '{"a" :1}', '{"a":1}', '{<<: 1}', '{? a: 1}', '&a 1', '*a', '! 1', '!<x> 1', '&a &b 1', '&b', '"x\\ny"', '[1,]', '[a: 1]', '[a, [b]', '[a', '[a,,b]', '[a #c]', '[? x]', '[- x]', '[a]x', '[a] #c', '[a]#c', '[:x]', '[a, {b}]', '[a\tb]'];

/** A block scalar's header and lines below it, at `indent`, in clean text
 *  as plainYamlTree reads them, and in rough text past that: kept trailing
 *  lines, an indentation given, a folded line more indented, a blank line
 *  more indented, or none */
function blockLines(r: Random, indent: number, parent: number): string[] {
  const width = r.chance(0.9) ? Math.max(indent, parent + 1) : parent + 1 + r.int(3);
  // A literal block's indentation given, as R's yaml::write_yaml gives a
  // string's whose first line starts with a space, and its trailing lines
  // kept, as of a string that ends in two line ends; in rough text, an
  // indentation that isn't its lines', or a folded block's
  const given = String(Math.min(9, width - parent + (r.rough && r.chance(0.3) ? r.pick([-1, 1]) : 0)));
  const header = r.pick(r.rough ? ['|', '>', '|-', '>-', '|+', '>+', '|' + given, '>-1', '>' + given, '|#c', '| # c', '|x', '|' + given + '-', '|+' + given, '|0'] : ['|', '>', '|-', '>-', '| # c', '>- #c', '|+', '|+ # c', '|' + given + '-', '|' + given, '|' + given + '+', '|-' + given]);
  const lines = [header];
  const indented = /\d/.test(header);
  let first = true;
  const text = () => r.pick(['text', 'a b', '# not a comment', 'x: y', '- item', 'é 中', '"q"', '\'s\'', 'trail  ', 'a  b', '|', '>', '---']);
  for (let n = r.chance(0.15) ? 0 : 1 + r.int(4); n > 0; n--) {
    if (r.chance(0.2)) lines.push(spaces(r.int(width + (r.rough ? 3 : 1))));
    // A line more indented than the first, which sets the indentation
    const more = (r.rough || header.startsWith('|') && (!first || indented)) && r.chance(0.15) ? spaces(1 + r.int(2)) : '';
    lines.push(spaces(width) + more + text());
    first = false;
  }
  if (r.chance(0.2)) lines.push(spaces(r.int(width + 1)));
  return lines;
}

/** What a plain scalar's line below its first may start with, which its
 *  first may not, as text wrapped before a quotation mark has */
const FIRST_ON_LINE = ['- x', '-', '? x', '?', '---', '--- x', '...', '&a', '& b', '*a', '!a', '! b', '|', '| b', '>', '> b', '|-', '%a', '@a', '`a`', '"q"', '"q', '"q" b', '\'q\'', '\'q', ', a', '[a]', '[', '] a', '{a}', '{', '}', '<<', ':x', '~', '\\'];

/** A plain scalar's lines below its first, more indented than `parent`,
 *  as libyaml wraps a long string, with blank lines between now and then,
 *  and in rough text lines the package reads otherwise */
function wrapped(r: Random, parent: number): string[] {
  const lines: string[] = [];
  for (let n = 1 + r.int(3); n > 0; n--) {
    if (r.chance(0.15)) lines.push(spaces(r.int(parent + 4)));
    const word = r.rough && r.chance(0.2) ? r.pick(['a: b', 'a #b', '#c', 'x:', ': x', ':', '"q": x', '- x: 1']) : r.pick(['word', 'a b', 'x1', '1.5', 'é 中', 'a-b', 'a#b', 'x:y', 'trail  ', '50%', 'null', ...FIRST_ON_LINE]);
    lines.push(spaces(parent + 1 + r.int(r.rough ? 3 : 4) - (r.rough && r.chance(0.1) ? 1 : 0)) + word);
  }
  return lines;
}

/** A quoted scalar over lines, as R's yaml::write_yaml wraps a long string
 *  that needs quotes: its first line, from its opening quote, and lines
 *  below more indented than `parent`, blank lines between now and then,
 *  the last with its closing quote; in double quotes, escapes, a line end
 *  escaped by a `\` last on its line, and an escaped space; in rough
 *  text, a line not indented past `parent`, text after the quote, no
 *  closing quote, or an escape the package doesn't read */
function quotedOverLines(r: Random, parent: number): string[] {
  const double = r.chance(0.5);
  const word = () => double
    ? r.pick(['word', 'a b', 'tab\\there', '\\x41', '\\"q\\"', 'back\\\\', 'x: y', 'a #b', '- x', 'é 中', 'trail  ', '  lead', 'esc\\ ', '\\ sp', 'join\\', 'join \\', '\\', '\\u00e9', ''])
      + (r.rough && r.chance(0.05) ? r.pick(BAD_ESCAPES) : '')
    : r.pick(['word', 'a b', 'it\'\'s', 'x: y', 'a #b', '- x', '"q"', 'é 中', 'trail  ', '  lead', '50%', '[a]', 'see\u2028it', '']);
  const quote = double ? '"' : '\'';
  // In clean text, a line end escaped only before a line of text, as the
  // package reads no other
  const joins = (line: string) => /(^|[^\\])(\\\\)*\\$/.test(line);
  const lines = [quote + word()];
  for (let n = 1 + r.int(3); n > 0; n--) {
    if (r.chance(0.15) && (r.rough || !joins(lines.at(-1)!))) lines.push(spaces(r.int(parent + 4)));
    let next = word();
    while (!r.rough && joins(lines.at(-1)!) && (next === '' || n === 1 && joins(next))) next = word();
    while (!r.rough && n === 1 && joins(next)) next = word();
    lines.push(spaces(Math.max(0, parent + 1 + r.int(3) - (r.rough && r.chance(0.1) ? 1 + r.int(2) : 0))) + next);
  }
  if (!(r.rough && r.chance(0.1))) lines[lines.length - 1] += quote + (r.chance(0.1) ? ' # c' : '') + (r.rough && r.chance(0.1) ? r.pick(['x', ' x', quote]) : '');
  return lines;
}

const comment = (r: Random) => r.pick(['# c', '#', '# a: b', '#- x', '# \'q', '#: :']);
const spaces = (n: number) => ' '.repeat(n);

/** A random block of YAML at `indent`, as lines, which the first line's
 *  start goes on the end of: a mapping, a sequence or a scalar */
function block(r: Random, indent: number, depth: number, lines: string[], start: string, kind: 'map' | 'seq' | 'scalar' | 'any' = 'any'): void {
  const pickKind = kind !== 'any' ? kind : depth > 4 ? 'scalar' : r.pick(['map', 'map', 'seq', 'scalar'] as const);
  const step = () => r.pick([1, 2, 2, 2, 3, 4]);
  const trailing = () => (r.chance(0.08) ? ' # c' : '') + (r.chance(0.05) ? '  ' : '');
  const filler = () => {
    if (r.chance(0.06)) lines.push('');
    if (r.chance(0.06)) lines.push(spaces(r.int(indent + 3)) + comment(r));
  };
  if (pickKind === 'scalar') {
    lines.push(start + scalarOrOdd(r) + trailing());
    return;
  }
  const count = 1 + r.int(4);
  let first = true;
  for (let i = 0; i < count; i++) {
    const lead = first ? start : spaces(indent);
    first = false;
    if (pickKind === 'map') {
      const k = key(r) + ':';
      const inner = depth >= 4 ? 'scalar' : r.pick(['scalar', 'scalar', 'map', 'seq', 'empty', 'flow', 'block'] as const);
      if (inner === 'scalar' && r.chance(0.12)) lines.push(lead + k + ' ' + r.pick(['long', 'a b', '1', 'x:y']), ...wrapped(r, indent));
      else if (inner === 'scalar' && r.chance(0.08)) {
        const [first, ...below] = quotedOverLines(r, indent);
        lines.push(lead + k + ' ' + first, ...below);
      }
      else if (inner === 'scalar') lines.push(lead + k + ' ' + scalarOrOdd(r) + trailing());
      else if (inner === 'empty') lines.push(lead + k + (r.chance(0.3) ? ' ' + comment(r) : '') + trailing());
      else if (inner === 'flow') lines.push(lead + k + ' ' + (r.rough && r.chance(0.5) ? r.pick(ROUGH_FLOWS) : r.pick(FLOWS)) + trailing());
      else if (inner === 'block') {
        const [header, ...below] = blockLines(r, indent + 2, indent);
        lines.push(lead + k + ' ' + header, ...below);
      } else {
        lines.push(lead + k + (r.chance(0.1) ? ' ' + comment(r) : ''));
        filler();
        // A sequence under a key at the key's own column, as R writes one
        const under = inner === 'seq' && r.chance(0.5) ? indent : indent + step();
        block(r, under, depth + 1, lines, spaces(under), inner);
      }
    } else {
      const inner = depth >= 4 ? 'scalar' : r.pick(['scalar', 'scalar', 'map', 'map', 'seq', 'empty', 'flow', 'block'] as const);
      const gap = r.chance(0.85) ? 1 : 1 + r.int(3);
      if (inner === 'scalar' && r.chance(0.12)) lines.push(lead + '-' + spaces(gap) + r.pick(['long', 'a b', '1']), ...wrapped(r, indent));
      else if (inner === 'scalar' && r.chance(0.08)) {
        const [first, ...below] = quotedOverLines(r, indent);
        lines.push(lead + '-' + spaces(gap) + first, ...below);
      }
      else if (inner === 'scalar') lines.push(lead + '-' + spaces(gap) + scalarOrOdd(r) + trailing());
      else if (inner === 'flow') lines.push(lead + '-' + spaces(gap) + (r.rough && r.chance(0.5) ? r.pick(ROUGH_FLOWS) : r.pick(FLOWS)) + trailing());
      else if (inner === 'block') {
        const [header, ...below] = blockLines(r, indent + 2, indent);
        lines.push(lead + '-' + spaces(gap) + header, ...below);
      }
      else if (inner === 'empty') lines.push(lead + '-' + (r.chance(0.5) ? ' ' : '') + (r.chance(0.3) ? ' ' + comment(r) : ''));
      else if (r.chance(0.7)) {
        // Compact: the item's first line on the dash's
        block(r, indent + 1 + gap, depth + 1, lines, lead + '-' + spaces(gap), inner);
      } else {
        lines.push(lead + '-' + (r.chance(0.3) ? ' ' + comment(r) : ''));
        filler();
        const under = indent + step();
        block(r, under, depth + 1, lines, spaces(under), inner);
      }
    }
    filler();
  }
}

const scalarOrOdd = (r: Random) => scalar(r, scalarText(r));

/** A change to a line: an indicator put in, an indent moved, a line joined
 *  to the next, a tab, a line repeated or a marker */
function mutate(r: Random, lines: string[]): void {
  const at = r.int(lines.length);
  const line = lines[at];
  switch (r.int(8)) {
    case 0: {
      const p = r.int(line.length + 1);
      lines[at] = line.slice(0, p) + r.pick([':', ' :', ': ', '#', ' #', '-', '- ', '\'', '"', '[', '{', '&', '*', '!', '|', '>', '?', ',', '%', '@']) + line.slice(p);
      break;
    }
    case 1: lines[at] = (r.chance(0.5) ? ' ' : '') + (r.chance(0.5) ? line.replace(/^ /, '') : ' ' + line); break;
    case 2: if (at + 1 < lines.length) lines.splice(at, 2, line + (r.chance(0.5) ? ' ' : '') + lines[at + 1].trimStart()); break;
    case 3: lines[at] = line.replace(/ /, '\t'); break;
    case 4: lines.splice(at, 0, line); break;
    case 5: lines.splice(at, 0, r.pick(['---', '...', '--- x', '%YAML 1.2', '- x', 'x', ''])); break;
    case 6: lines[at] = spaces(1 + r.int(6)) + line.trimStart(); break;
    default: lines[at] = line + r.pick(['\u00a0', '\ufeff', '\u2028', '\r', '\x85', ' \\', 'é']);
  }
}

function document(r: Random): string {
  const lines: string[] = [];
  if (r.chance(0.15)) lines.push(!r.rough || r.chance(0.8) ? '---' : r.pick(['--- # c', '%YAML 1.2\n---', '---\n---']));
  if (r.chance(0.1)) lines.push(comment(r));
  const indent = r.chance(0.1) ? 1 + r.int(2) : 0;
  // A scalar or empty file, which plainYamlTree leaves to the package, only rough
  block(r, indent, 0, lines, spaces(indent), r.pick(r.rough ? ['map', 'map', 'seq', 'any'] as const : ['map', 'seq'] as const));
  if (r.rough && r.chance(0.04)) lines.push(r.pick(['...', '---', '---\na: 1']));
  if (r.rough && r.chance(0.6)) {
    const changes = 1 + r.int(2);
    for (let i = 0; i < changes; i++) mutate(r, lines);
  }
  const eol = r.chance(0.15) ? '\r\n' : '\n';
  // A file with a block that keeps its trailing lines ends in a line end,
  // as R writes one, in clean text, as plainYamlTree leaves one that
  // doesn't to the package
  const kept = !r.rough && lines.some(line => /\|-?[1-9]?\+/.test(line));
  return lines.join(eol) + (kept || r.chance(0.8) ? eol : '');
}

describe('plainYamlTree', () => {
  test('gives the package\'s tree and warnings, or leaves the text to it', () => {
    // Texts read without the package, of each kind, and rough ones the
    // package gives an error for
    const fast = { clean: 0, rough: 0 };
    let errors = 0;
    // And of those read without it, texts with a string in single or
    // double quotes over lines
    const quotedOver = { single: 0, double: 0 };
    const runs = 20_000;
    for (let seed = 1; seed <= 2 * runs; seed++) {
      const rough = seed % 2 === 0;
      const text = document(random(seed, rough));
      const own = plainYamlTree(text);
      if (own === undefined) continue;
      fast[rough ? 'rough' : 'clean']++;
      for (const quote of ['\'', '"'] as const) {
        if (new RegExp('^[^#\\n]*(?:: |- )' + quote + '[^' + quote + '\\n]*$', 'm').test(text)) quotedOver[quote === '"' ? 'double' : 'single']++;
      }
      const theirs = packageYamlTree(text);
      if ('error' in theirs) errors++;
      // A failure names its seed and text
      expect({ seed, text, read: own }).toStrictEqual({ seed, text, read: theirs });
    }
    console.log('plainYamlTree read ' + fast.clean + ' of ' + runs + ' plain texts and ' + fast.rough + ' of ' + runs + ' rough ones; the package read the rest');
    // Nearly every plain text is read without the package, and rough ones
    // both ways, and never one the package gives an error for
    expect(fast.clean).toBeGreaterThan(runs * 0.99);
    expect(quotedOver.single).toBeGreaterThan(1800);
    expect(quotedOver.double).toBeGreaterThan(1800);
    expect(fast.rough).toBeGreaterThan(runs * 0.1);
    expect(fast.rough).toBeLessThan(runs * 0.9);
    expect(errors).toBe(0);
  }, 120_000);

  test('gives the package\'s tree for the edges of what it reads', () => {
    const edges = [
      'a: b # c: d', 'a:  x  ', 'a: x:', 'a: x: y', 'a: -1', 'a: - 1', 'a: -', '- - - 1', '- -- x', '-- x', '- -1', '- ? x', '? a',
      'a: \'', 'a: \'\'\'\'', 'a: \'x\'  # c', 'a: \'x\'y', 'a: "x"y', 'a: "x" #c', '\'a\' : 1', '\'a\':1', '- \'a\': 1', '- \'a\' # c', '- \'a\':1',
      'key with spaces : v', 'a#: 1', 'a :b: 1', 'a: x !y', 'a: x &y', 'a: x *y', 'a: x | y', 'a: !x', 'a: \'1\'', 'a: "1"',
      '- a: 1\n  - b', 'a:\n  - 1\n - 2', 'a:\n\n  b: 1', 'a:\n# c\n  b: 1', 'a:\n  # c\nb: 1', '-\n# c\n- 1', '- \n  # c\n  a: 1',
      'a: 1\n\n\n', 'a: x\n...\n', '---\n---', '--- \na: 1', '---\na: 1', ' ---\na: 1', 'a: 1\n  # c\nb: 2', 'a:\n  b: 1\n # c\n  c: 2',
      'a: 1 \r\nb: 2\r\n', 'a: "x"\r\n', '😀: 1\n中: 2', '- a: 1\n  b: 2\n -c: 3', 'a:\n- 1\n-\n- b: 1\n  c:\n  - 2\nd: 3',
      'a' + 'x'.repeat(1000) + ': 1', 'a' + 'x'.repeat(1030) + ': 1', '\'' + 'x'.repeat(1030) + '\': 1', '- x\n- y\na: 1', 'a: 1\n- x',
      'a:\n  b: 1\n c: 2', 'a: x\n  y', '- x\n  y', '- a: 1\n   b: 2', '-  a: 1\n   b: 2', 'a:\n    - 1\n    - 2\nb: 1',
    ];
    let fast = 0;
    for (const text of edges) {
      const own = plainYamlTree(text);
      if (own === undefined) continue;
      fast++;
      expect({ text, read: own }).toStrictEqual({ text, read: packageYamlTree(text) });
    }
    expect(fast).toBeGreaterThan(edges.length / 3);
  });

  test('reads R\'s yaml::write_yaml of a data frame by row as the package does', () => {
    const rows = Array.from({ length: 2000 }, (_, i) => '- term: ' + (i % 50 === 0 ? '\'(Intercept): ' + i + '\'' : 'x' + i) + '\n  estimate: ' + (i % 7 ? -i / 3 : '.na.real') + '\n  std.error: ' + (i % 11 ? (i / 7).toFixed(6) : '~') + '\n  p.value: ' + (i * 1e-7).toExponential(3) + '\n  model:\n    name: m' + i + '\n    terms:\n    - a\n    - b\n');
    const text = rows.join('');
    expect(plainYamlTree(text)).toStrictEqual(packageYamlTree(text));
    expect(plainYamlTree(text)).toBeDefined();
  });

  test('reads R\'s yaml::write_yaml of strings that start with a space, end in two line ends or hold a line separator, as the package does', () => {
    // As R writes data.frame(id, note), by column and by row
    const notes = ['  indented\nreply', 'reply\n\n', 'see\u2028below', '  both\n\n'];
    const byColumn = 'id:\n- a\n- b\n- c\n- d\nnote:\n- |2-\n    indented\n  reply\n- |+\n  reply\n\n- \'see\u2028below\'\n- |2+\n    both\n\n';
    const byRow = '- id: a\n  note: |2-\n      indented\n    reply\n- id: b\n  note: |+\n    reply\n\n- id: c\n  note: \'see\u2028below\'\n- id: d\n  note: |2+\n      both\n\n';
    for (const text of [byColumn, byRow]) {
      const own = plainYamlTree(text);
      expect(own).toBeDefined();
      expect(own).toStrictEqual(packageYamlTree(text));
    }
    const read = plainYamlTree(byColumn) as { tree: { entries: [string, { items: { value: { text: string } }[] }][] } };
    expect(read.tree.entries[1][1].items.map(item => item.value.text)).toEqual(notes);
  });

  test('reads a line of a double-quoted string that is an escaped line end alone as the package does, not as a blank one', () => {
    const texts = { 'x: "a\n  \\\n  b"\n': 'a b', 'x: "a\n\n  \\\n  b"\n': 'a\nb', 'x: " a\n  \\\n  "\n': ' a ' };
    for (const [text, value] of Object.entries(texts)) {
      const plain = plainYamlTree(text);
      expect(plain).toEqual(packageYamlTree(text));
      expect(JSON.stringify(plain)).toContain('"text":' + JSON.stringify(value));
    }
  });

  test('reads a string over lines with a long run of spaces within a line in time in its length', () => {
    const gap = ' '.repeat(400_000);
    const started = performance.now();
    for (const [open, close] of [['\'', '\''], ['"', '"'], ['', '']]) {
      const read = plainYamlTree('k: ' + open + 'a' + gap + 'b\n  c' + gap + 'd\n  e' + close + '\n');
      expect(JSON.stringify(read)).toContain('"text":' + JSON.stringify('a' + gap + 'b c' + gap + 'd e'));
    }
    // Under 50 ms, where a try from each space takes most of a minute each
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 120_000);

  test('reads R\'s yaml::write_yaml of a long string that needs quotes, wrapped over lines, as the package does', () => {
    // As R writes a note past 80 columns with a colon or a hash in it, or
    // that starts with a dash, in single quotes, or with a tab or a control
    // character, in double quotes, by column and by row
    const words = Array.from({ length: 16 }, () => 'word').join(' ');
    const byColumn = 'id:\n- a\n- b\n- c\nnote:\n- \'' + words + '\n  ' + words + '\n  end: colon # hash\'\n- \'- ' + words + '\n\n  it\'\'s\'\n- "tab\\there ' + words + '\n  ' + words + '\\x01"\n';
    const byRow = '- id: a\n  note: \'' + words + '\n    ' + words + '\n    end: colon # hash\'\n- id: b\n  note: \'- ' + words + '\n\n    it\'\'s\'\n';
    for (const text of [byColumn, byRow]) {
      const own = plainYamlTree(text);
      expect(own).toBeDefined();
      expect(own).toStrictEqual(packageYamlTree(text));
    }
    const read = plainYamlTree(byColumn) as { tree: { entries: [string, { items: { value: { text: string } }[] }][] } };
    expect(read.tree.entries[1][1].items.map(item => item.value.text)).toEqual([words + ' ' + words + ' end: colon # hash', '- ' + words + '\nit\'s', 'tab\there ' + words + ' ' + words + '\x01']);
  });

  test('leaves files past the depth limit to the package, which gives the error', () => {
    const deep = (n: number) => Array.from({ length: n }, (_, i) => ' '.repeat(i) + 'k:').join('\n') + ' 1\n';
    expect(plainYamlTree(deep(MAX_VALUE_DEPTH))).toStrictEqual(packageYamlTree(deep(MAX_VALUE_DEPTH)));
    expect(plainYamlTree(deep(MAX_VALUE_DEPTH + 1))).toBeUndefined();
    expect(yamlTree(deep(MAX_VALUE_DEPTH + 1))).toEqual({ error: 'Nested more than ' + MAX_VALUE_DEPTH + ' deep' });
    // A flow list's scalar is one deeper than its list, as are its lists
    for (const n of [MAX_VALUE_DEPTH - 2, MAX_VALUE_DEPTH - 1, MAX_VALUE_DEPTH, MAX_VALUE_DEPTH + 1]) {
      for (const item of ['1', '"a"', '[]', '{}']) {
        const text = 'x: ' + '['.repeat(n) + item + ']'.repeat(n) + '\n';
        expect({ n, item, read: yamlTree(text) }).toStrictEqual({ n, item, read: packageYamlTree(text) });
      }
    }
  });

  test('gives an error, not a RangeError, for nesting that overflows the package\'s stack', () => {
    const n = 20_000;
    for (const text of ['['.repeat(n) + '1' + ']'.repeat(n), '{a: '.repeat(n) + '1' + '}'.repeat(n), '- '.repeat(n) + '1\n']) {
      expect(packageYamlTree(text)).toHaveProperty('error');
    }
  });

  test('gives the package\'s error past the node limit, of values or of lists and mappings', () => {
    const error = { error: 'More than ' + MAX_YAML_NODES + ' values, or lists and mappings, counting each use of an alias' };
    // A list of as many values as the limit, its own list not counted
    const just = '- 1\n'.repeat(MAX_YAML_NODES);
    expect(plainYamlTree(just)).toBeDefined();
    expect('error' in plainYamlTree(just)!).toBe(false);
    expect('error' in packageYamlTree(just)).toBe(false);
    const past = just + '- 1\n';
    expect(plainYamlTree(past)).toStrictEqual(error);
    expect(packageYamlTree(past)).toStrictEqual(plainYamlTree(past));
    // A data frame by row, as R's yaml::write_yaml(column.major = FALSE)
    // writes it: a million values and half as many mappings
    const records = '- id: p1\n  score: 1.0\n'.repeat(MAX_YAML_NODES / 2);
    expect('error' in plainYamlTree(records)!).toBe(false);
    expect(plainYamlTree(records + '- id: p2\n')).toStrictEqual(error);
    // Lists past the limit, of fewer values
    const lists = '- - - 1\n'.repeat(MAX_YAML_NODES / 2 + 1);
    expect(plainYamlTree(lists)).toStrictEqual(error);
    expect(packageYamlTree(lists)).toStrictEqual(error);
  }, 120_000);

  test('stops at the limit an alias to aliases of empty lists stands for, which hold no values', () => {
    const lines = ['a0: &a0 []'];
    for (let level = 1; level <= 8; level++) lines.push('a' + level + ': &a' + level + ' [' + Array.from({ length: 10 }, () => '*a' + (level - 1)).join(', ') + ']');
    const started = performance.now();
    expect(packageYamlTree(lines.join('\n') + '\n')).toStrictEqual({ error: 'More than ' + MAX_YAML_NODES + ' values, or lists and mappings, counting each use of an alias' });
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 120_000);
});

// Flow collections over lines, anchors, aliases, tags and tabs, as PyYAML
// writes a tree whose innermost collections it writes so, or one that holds
// an object twice, and as people write them

const ANCHORS = ['a', 'b', 'id001'];

/** Text before a value: an anchor, a tag, both or none */
function props(r: Random): string {
  return (r.chance(0.2) ? '&' + r.pick(ANCHORS) + ' ' : '') + (r.chance(0.12) ? r.pick(['!!str', '!expr', '!!float', '!!python/tuple', '!!python/object/apply:numpy.dtype']) + ' ' : '')
    + (r.rough && r.chance(0.03) ? r.pick(['&b ', '! ', '!<tag:x> ', '&a: ', '!']) : '');
}

const valueText = (r: Random): string => r.pick(['1', '1.5', '-2e-05', 'x', 'a b', '~', 'null', '\'q\'', '"d"', '\'it\'\'s\'', '"n\\n"', 'a:b', 'a#b', '-x', '?x', ':x', '\'\'', '\'a\tb\'', '"\t"', ...(r.rough ? ['a\tb', '\t1', '1\t', '1 #\tc', 'a: b', '- x', '&', '*', '*a'] : [])]);

/** A flow collection or scalar in a block at column `at`, `depth` deep */
function flowText(r: Random, depth: number, at: number): string {
  const odd = (p: number) => r.rough && r.chance(p);
  // A place where a line may end, its next more indented than its block
  const gap = () => r.chance(0.12) ? r.pick(['', '', ' # c', ' # a: "\t', '\n']) + '\n' + spaces(Math.max(0, at + r.pick([1, 2, 2, 4]) - (odd(0.1) ? 2 : 0))) : r.pick(['', '', ' ', '  ']);
  const kind = r.int(20);
  if (kind < 3 && (depth || r.rough)) return '*' + r.pick(ANCHORS);
  if (kind < 12 || depth > 3) {
    if (r.chance(0.1)) return r.pick(['a long', 'x', '1']) + '\n' + spaces(at + 2) + r.pick(['note that', 'goes on', ...(r.chance(0.3) ? FIRST_ON_LINE.filter(first => !/[[\]{},]/.test(first)) : []), ...(r.rough ? ['- f', 'g: h', '#i', '[x'] : [])]);
    return props(r) + (r.chance(0.06) ? r.pick(['\'a\n' + spaces(at + 2) + 'b\'', '"a \n' + spaces(at + 2) + 'b"']) : valueText(r));
  }
  const n = r.int(4);
  const items = Array.from({ length: n }, () => {
    if (kind < 15) return flowText(r, depth + 1, at);
    const name = r.pick(['a', 'b c', '"k"', '\'k\'', '1', 'a:b', '<<', ...(r.rough ? ['&a k', '', '? a'] : [])]);
    return name + (r.chance(0.08) ? '' : r.pick(r.rough ? [': ', ':', ' :', ' : ', ':\n' + spaces(at + 2)] : [': ', ': ', ': ', ' : ', '\n' + spaces(at + 2) + ': ', ':\n' + spaces(at + 2)]) + (r.chance(0.85) ? flowText(r, depth + 1, at) : ''));
  });
  const [open, close] = kind < 15 ? '[]' : '{}';
  return props(r) + open + gap() + items.join(gap() + ',' + gap()) + (n && r.chance(0.08) ? ',' : '') + gap() + close;
}

/** A block of `count` members or items at column `at`, each a line's start
 *  and its value, of flow collections, anchors, aliases, tags and blocks */
function flowBlock(r: Random, at: number, depth: number, seq: boolean): string {
  return Array.from({ length: 1 + r.int(4) }, () => {
    const lead = spaces(at) + (seq ? '-' : r.pick(['a', 'b', 'c', '"k"', 'x y', '<<', ...(r.rough ? ['&a k', '*a ', '!!str k'] : [])]) + ':');
    const kind = r.int(10);
    const trail = r.pick(['', '', '', ' # c', ' # a\tb', ' ']) + '\n';
    if (lead.endsWith('<<:') && (!r.rough || r.chance(0.7))) return lead + r.pick([' *b', ' *id001', ' [*b, *id001]', ' {a: 7, k: 8}']) + trail;
    if (kind < 2) return lead + ' *' + r.pick(ANCHORS) + trail;
    if (kind < 6 || depth > 3) return lead + ' ' + flowText(r, 0, at) + trail;
    if (kind < 7) return lead + ' ' + props(r) + r.pick(['|\n' + spaces(at + 1) + 'x', '|2-\n' + spaces(at + 3) + 'x', '>-\n' + spaces(at + 2) + 'x\n' + spaces(at + 2) + 'y']) + '\n';
    const inner = r.chance(0.5), under = at + (inner && !seq && r.chance(0.5) ? 0 : r.pick([1, 2, 2]));
    return lead + (r.chance(0.5) ? ' ' + props(r) : '') + (r.chance(0.1) ? ' # c' : '') + '\n' + flowBlock(r, under, depth + 1, inner);
  }).join('');
}

describe('plainYamlTree, of flow collections, anchors, aliases, tags and tabs', () => {
  test.each([1, 2, 3])('gives the package\'s tree and warnings, or leaves the text to it, on 15,000 random texts (seed %d)', seed => {
    const counts = { clean: 0, flowMaps: 0, overLines: 0, aliases: 0, aliasOfMap: 0, tags: 0, anchoredBlock: 0, tabs: 0, folded: 0, top: 0, redefined: 0, merged: 0, mergedLess: 0 };
    let clean = 0, rough = 0;
    for (let i = 1; i <= 15_000; i++) {
      const r = random(seed * 1_000_000 + i, i % 3 === 0);
      const top = r.chance(0.1);
      // Each anchor first, so most aliases have one
      const text = top ? flowText(r, 1, -1) + '\n' : r.pick(['', '---\n']) + 'f: &a 1\ng: &b {x: 1, y: [2, z]}\nh: &id001\n  x: 1\n  y:\n  - |3-\n     t\n' + flowBlock(r, 0, 0, false);
      const own = plainYamlTree(text);
      if (!r.rough) clean++;
      else if (own) rough++;
      if (own === undefined) continue;
      expect({ seed, i, text, read: own }).toStrictEqual({ seed, i, text, read: packageYamlTree(text) });
      if (r.rough) continue;
      counts.clean++;
      if (/\{[^{}\n]*\w: /.test(text)) counts.flowMaps++;
      if (/[[{,]\s*(?:#.*)?\n +[^\s#]/.test(text)) counts.overLines++;
      const own_ = text.slice(text.indexOf('- |3-'));
      if (/\*(?:a|b|id001)/.test(own_)) counts.aliases++;
      if (/\*id001/.test(own_)) counts.aliasOfMap++;
      if (/!(?:!|expr)/.test(own_)) counts.tags++;
      if (/&\w+(?: ![^\s]+)? *(?:#.*)?\n/.test(own_)) counts.anchoredBlock++;
      if (text.includes('\t')) counts.tabs++;
      if (/(?:a long|x|1)\n +[^\s#:,\]}]/.test(text)) counts.folded++;
      if (top) counts.top++;
      if (/<<: [*[{]/.test(own_)) counts.merged++;
      // A mapping that has a member its merge gives too
      if (/(?:^|\n)( *)(?:<<: \{a: 7.*\n(?:\1.*\n)*\1a|a:.*\n(?:\1.*\n)*\1<<: \{a: 7)/.test(own_)) counts.mergedLess++;
      if (/&id001/.test(own_) && /\*id001/.test(own_.slice(own_.indexOf('&id001')))) counts.redefined++;
    }
    if (process.env.COUNTS) console.log(JSON.stringify({ ...counts, cleanAll: clean, rough }));
    const floors: typeof counts = { clean: 6200, flowMaps: 6100, overLines: 850, aliases: 4400, aliasOfMap: 2600, tags: 1500, anchoredBlock: 280, tabs: 2600, folded: 6000, top: 130, redefined: 170, merged: 2600, mergedLess: 220 };
    for (const kind of Object.keys(floors) as (keyof typeof counts)[]) expect([kind, counts[kind] >= floors[kind]]).toEqual([kind, true]);
  }, 120_000);

  test('reads text wrapped before a quotation mark, a dash or another indicator, as yaml::write_yaml and PyYAML wrap it, without the package', () => {
    const first = 'Patient reported that the pain had been getting worse since the last clinic visit';
    for (const start of FIRST_ON_LINE) {
      const texts = ['notes:\n- ' + first + '\n  ' + start + '\n- b\n', '- id: 1\n  note: ' + first + '\n    ' + start + '\n    ' + start + '\n  n: 2\n'];
      if (!/[[\]{},]/.test(start)) texts.push('- id: 1\n  tags: [' + first + '\n      ' + start + ', b]\n');
      for (const text of texts) {
        expect([text, plainYamlTree(text)]).toStrictEqual([text, packageYamlTree(text)]);
        expect(JSON.stringify(plainYamlTree(text))).toContain(JSON.stringify(first + ' ' + start).slice(1, -1));
      }
    }
    // PyYAML's, of text it escapes, as a quotation mark past ASCII
    const escaped = 'notes:\n- "It\\u2019s been worse since the last visit, which they put down to the new\\\n  \\ dose.\\n\\\n  \\tMost days"\n';
    expect(plainYamlTree(escaped)).toStrictEqual(packageYamlTree(escaped));
    expect(JSON.stringify(plainYamlTree(escaped))).toContain(JSON.stringify('to the new dose.\n\tMost days').slice(1, -1));
  });

  test('reads what PyYAML writes of nested data and of an object used twice, without the package', () => {
    // yaml.dump(data, default_flow_style=None), its long flow mappings over
    // lines, and yaml.dump(data) of one list and one mapping used twice
    const leaves = 'models:\n  ols: {estimate: 1.25, note: a note long enough that it goes past the eightieth\n      column, se: 0.5}\n  probit: {estimate: -2.5e-05, terms: [age, sex], se: null}\nruns:\n- {id: 1, ok: true}\n- {id: 2, ok: false}\n';
    const shared = 'a: &id001\n- 1\n- 2\nb: *id001\nm1: &id002\n  n: 100\n  terms: *id001\nm2: *id002\nt: !!python/tuple\n- 1\n- x\n';
    // One of many objects, each used again
    const many = Array.from({ length: 1000 }, (_, i) => 'a' + i + ': &id' + i + '\n  n: ' + i + '\nb' + i + ':\n  c: *id' + i + '\n').join('');
    const merged = 'base: &base\n  model: OLS\n  n: 100\nm1:\n  <<: *base\n  n: 90\nm2: {<<: [*base, {se: 1}], estimate: 2}\n';
    for (const text of [leaves, shared, many, merged]) {
      expect(plainYamlTree(text)).toBeDefined();
      expect(plainYamlTree(text)).toStrictEqual(packageYamlTree(text));
    }
  });

  test('gives the package\'s tree for the edges of flow collections, or leaves them to it', () => {
    // Read without the package
    for (const text of ['{"a":1,"b":[{"c":"x"},null]}', 'a: [1, # c\n  2]', 'a: {b: x\n\n    y, c: 1}', 'a: !!str x\n  1', 'a: [!expr f(x)\n    + 1]', 'a: {\n  b: 1\n}', '[\n1,\n2\n]\n', 'a: {b, c: }', '- &a\n  x: 1\n- *a']) {
      expect({ text, read: plainYamlTree(text) }).toStrictEqual({ text, read: packageYamlTree(text) });
    }
    // Or not, where the package reads them so
    for (const text of ['k:\n  <<: &b {x: 1}\nj: *b\n', 'k: {<<: &b {x: 1}}\nj: *b\n', '{a: 1,\n---\n b: 2}', '[1,\n...\n2]', 'a: [1,#c\n  2]', 'a: {b\n  : 1}', 'a: {b:\n  , c: 1}', 'a: {b:\n  }', 'a: {"b"\n  :1}', '- &a *b', 'a: &a 1\nb: &b *a', 'a: &a 1\nb: [&b *a]', '- &a - 1', '- &a x: 1', '- &a "x": 1',
      'a: {b: [1,\n  2\n]}', 'a: {b\n}', 'a: [1, 2]]', 'a: [1}', 'a: [\n', 'a: [1,\n', 'a: {b c\n  d: 1}', 'a: {x: "b\n  c": 1}', 'a: &a', 'a: &a\n', '- !!str\n- 1', 'a: *a\nb: &a 1', 'a: &x 1\n*x : 2', '{a: 1}: 2', 'a: {b: 1}: 2', '[a: 1]', 'a: [*b]', 'a: {b: *a}']) {
      const read = plainYamlTree(text);
      if (read) expect({ text, read }).toStrictEqual({ text, read: packageYamlTree(text) });
    }
  });

  test('stops at the node limit an alias to aliases stands for, and at the depth limit, as the package does', () => {
    const levels = (first: string, items: (name: string) => string, n: number) => 'a0: &a0 ' + first + '\n' + Array.from({ length: n }, (_, i) => 'a' + (i + 1) + ': &a' + (i + 1) + ' ' + items('*a' + i) + '\n').join('');
    const ten = (name: string) => '[' + Array.from({ length: 10 }, () => name).join(', ') + ']';
    const many = { error: 'More than ' + MAX_YAML_NODES + ' values, or lists and mappings, counting each use of an alias' };
    for (const [text, error] of [[levels('[]', ten, 30), many], [levels('{x: 1}', ten, 30), many],
      ['a: &a {' + Array.from({ length: 100_000 }, (_, i) => 'k' + i + ': 1').join(', ') + '}\n' + Array.from({ length: 100_000 }, (_, i) => 'b' + i + ': *a\n').join(''), many]] as const) {
      const started = performance.now();
      expect(plainYamlTree(text)).toStrictEqual(error);
      // Each under 0.1 s
      expect(performance.now() - started).toBeLessThan(5000);
    }
    // Each use of a mapping counts what its merge leaves out too
    const members = Array.from({ length: 1000 }, (_, i) => 'k' + i + ': 1').join(', ');
    const uses = 'a: &a {' + members + '}\nb: &b {' + members + ', <<: *a}\n' + Array.from({ length: 600 }, (_, i) => 'c' + i + ': *b\n').join('');
    expect(yamlTree(uses)).toStrictEqual(many);
    // Each alias is one deeper than its anchor's collection, and its own item
    for (const n of [126, 127, 128, 129]) {
      const text = levels('{x: 1}', name => '{x: ' + name + '}', n);
      expect({ n, read: yamlTree(text) }).toStrictEqual({ n, read: packageYamlTree(text) });
    }
    expect('error' in yamlTree(levels('{x: 1}', name => '{x: ' + name + '}', 129))).toBe(true);
    expect(plainYamlTree('a: &a [1, *a]\n')).toBeUndefined();
    expect(yamlTree('a: &a [1, *a]\n')).toStrictEqual({ error: 'Nested more than ' + MAX_VALUE_DEPTH + ' deep' });
    expect(yamlTree('a: *b\nb: &b 1\n')).toStrictEqual({ error: 'Alias *b has no anchor before it at line 1' });
  }, 120_000);

  test('leaves a file whose merge lists take it past the limit for the package to count', () => {
    // 340,000 mappings, each of a list of one, which the package's tree has
    // no list for: 680,001 of them, not 1,020,001
    const lists = '- <<: [{k0: 1}]\n'.repeat(340_000);
    expect(plainYamlTree(lists)).toBeUndefined();
    expect('error' in yamlTree(lists)).toBe(false);
  }, 120_000);

  test('leaves a quoted string with a line that may start a document to the package, in a flow collection too', () => {
    for (const text of ['["a\n--- b", 1]\n', '{a: "x\n---\n y", b: 2}\n', '{a: \'x\n--- y\'}\n', '["a\n... b", 1]\n', '{a: "x\n...\n y"}\n']) {
      expect(plainYamlTree(text)).toBeUndefined();
      expect(packageYamlTree(text)).toHaveProperty('error');
    }
    // One the package reads
    expect(packageYamlTree('["x\n---"]\n')).toHaveProperty('tree');
    expect(plainYamlTree('["x\n---"]\n')).toBeUndefined();
  });

  test('reads a mapping that merges many in time in their number, a name one gives twice given twice', () => {
    const many = Array.from({ length: 40_000 }, (_, k) => '<<: {k' + k + ': 1}\n').join('');
    const listed = Array.from({ length: 20_000 }, (_, k) => 'd' + k + ': &d' + k + ' {k' + k + ': 1}\n').join('') + 'm:\n  <<: [' + Array.from({ length: 20_000 }, (_, k) => '*d' + k).join(', ') + ']\n';
    for (const text of [many, listed]) {
      const started = performance.now();
      expect(plainYamlTree(text)).toHaveProperty('tree');
      // Under 0.2 s, where each source told from every member before took 2 and 8
      expect(performance.now() - started).toBeLessThan(process.env.CI ? 6000 : 1200);
    }
    for (const text of ['m:\n  <<: {a: 1}\n  <<: {a: 2, b: 3}\n  b: 4\n  <<: [{c: 5}, {c: 6, b: 7}]\n', '- &d {a: 1, b: 2}\n- {<<: [*d, *d], b: 3}\n']) expect(plainYamlTree(text)).toStrictEqual(packageYamlTree(text));
  });

  test('reads tabs in comments and quotes in time in their number and the text\'s length', () => {
    const text = Array.from({ length: 200_000 }, (_, i) => 'k' + i + ': "a' + (i > 199_000 ? '\t' : ' ') + 'b"\n').join('');
    const started = performance.now();
    expect(plainYamlTree(text)).toBeDefined();
    // Under 0.1 s, where a look for the next tab from each string takes minutes
    expect(performance.now() - started).toBeLessThan(5000);
    expect(plainYamlTree(text + 'x:\t1\n')).toBeUndefined();
  }, 120_000);
});

describe('a tape past the most nodes it keeps', () => {
  test('counts the rest without keeping them, as a file past the node limit is an error', async () => {
    const { TapeWriter } = await import('./value-tape');
    const tape = new TapeWriter('', 2000);
    const array = tape.node(2, 0, 0);
    const base = tape.top;
    for (let i = 0; i < 5000; i++) tape.push(tape.leaf(1, 0, 0, i));
    tape.close(array, base);
    expect(tape.size).toBe(5001);
    // Grown to hold 2,000, from 1,024, and no more
    expect(tape.kind.length).toBe(2048);
    expect(tape.top).toBe(base);
  });

  test('keeps no names past them, as a mapping of many keys has', async () => {
    const { TapeWriter } = await import('./value-tape');
    const keys = Array.from({ length: 5000 }, (_, i) => 'k' + i);
    const text = keys.join('\n');
    const tape = new TapeWriter(text, 2000);
    const object = tape.node(3, 0, 0);
    const base = tape.top;
    let at = 0;
    keys.forEach((key, i) => {
      const name = tape.nameOf(1, i, at, at + key.length);
      const value = tape.leaf(1, 0, 0, i);
      tape.name[value] = name;
      tape.push(value);
      at += key.length + 1;
    });
    tape.close(object, base);
    expect(tape.size).toBe(5001);
    expect(tape.raw.length).toBeLessThanOrEqual(2000);
  });
});
