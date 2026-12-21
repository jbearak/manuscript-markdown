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
const FLOWS = ['[1, 2]', '[]', '{}', '[ ]', '{ }', '[a, \'b c\', "d\\n"]', '[[1, 2], [3]]', '[x, -1, .5, ~, null]', '[a b,c]', '[-x, a#b]', '[{}, []]', '[\'\', ""]'];
const ROUGH_FLOWS = ['{a: 1}', '&a 1', '*a', '!!str 1', '&b', '"x\\ny"', '[1,]', '[a: 1]', '[a, [b]', '[a', '[a,,b]', '[a #c]', '[? x]', '[- x]', '[a]x', '[a] #c', '[a]#c', '[:x]', '[a, {b}]', '[a\tb]'];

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

/** A plain scalar's lines below its first, more indented than `parent`,
 *  as libyaml wraps a long string, with blank lines between now and then,
 *  and in rough text lines the package reads otherwise */
function wrapped(r: Random, parent: number): string[] {
  const lines: string[] = [];
  for (let n = 1 + r.int(3); n > 0; n--) {
    if (r.chance(0.15)) lines.push(spaces(r.int(parent + 4)));
    const word = r.rough && r.chance(0.2) ? r.pick(['a: b', 'a #b', '- x', '#c', '[a]', 'x:', '? x', '&a', '"q"', '\'q\'']) : r.pick(['word', 'a b', 'x1', '1.5', 'é 中', 'a-b', 'a#b', 'x:y', 'trail  ', '50%', 'null']);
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
  // In clean text, a line end escaped only before a line of text that
  // doesn't start with an escape, as the package reads no other
  const joins = (line: string) => /(^|[^\\])(\\\\)*\\$/.test(line);
  const lines = [quote + word()];
  for (let n = 1 + r.int(3); n > 0; n--) {
    if (r.chance(0.15) && (r.rough || !joins(lines.at(-1)!))) lines.push(spaces(r.int(parent + 4)));
    let next = word();
    while (!r.rough && joins(lines.at(-1)!) && (next === '' || next.startsWith('\\') || n === 1 && joins(next))) next = word();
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
