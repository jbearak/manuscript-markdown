// What a value shortcode, {{< var key >}}, shows: the files frontmatter
// `values:` lists, the keys each gives, and a value's text with its
// options applied. The preview, Word export and the language server all
// read values here, so each shows a key as the others do; each side only
// wraps the text in its own markup. Where a shortcode starts and ends is
// read in inline-syntax.ts (valueSpanAt), as other inline syntax is.
//
// It reads JSON, YAML, CSV and TSV. A file's keys are its nested objects'
// names joined with dots, as {"m1": {"age": 1.2}} gives `m1.age`, and a
// table's row keys and column names, as `age.estimate`.
import { blockListAfter, closingQuoteFrom, frontmatterRange } from './frontmatter';
import { parseCsv } from './csv-parser';
import { yamlScalar } from './yaml-scalar';
import { embedOptionStart, type EmbedResolver } from './embed-preprocess';
import { isForeignNetworkPath } from './network-path';

/** A value as a file gives it: a number, with its text as the file has
 *  it, so `1.50` shows as `1.50`, a string, or missing (JSON's null) */
export type Value =
  | { kind: 'number'; text: string }
  | { kind: 'string'; text: string }
  | { kind: 'missing' };

/** Where a key came from, for the editor's hover and go to definition */
export interface ValueSource { file: string; line: number }

/** How numbers show, from frontmatter `value-digits`, `value-decimal-mark`
 *  and `value-digit-grouping`, each as the table setting of its name:
 *  digits after the mark, and the characters of the mark and of the
 *  groups of three digits, where they're set and not `source` */
export interface ValueFormat { digits?: number; decimalMark?: string; grouping?: string }

export interface ValueSet {
  values: Map<string, Value>;
  format: ValueFormat;
  sources: Map<string, ValueSource>;
  /** The files listed, resolved, in order */
  files: string[];
  warnings: string[];
}

/** A file frontmatter lists, with its options */
export interface ValueFile { path: string; prefix?: string; line: number }

/** The most bytes a values file may have, which is read whole */
export const MAX_VALUES_FILE_BYTES = 16 * 1_048_576;

/** The Word field a value is exported as, ADDIN MANUSCRIPT_VALUE {json} */
export const VALUE_FIELD = 'MANUSCRIPT_VALUE';

/** The payload of a value's Word field: its shortcode as written and the
 *  text export showed, by which import tells whether someone changed it */
export interface ValueFieldPayload { src: string; shown: string }

/** The payload of a field's instruction, where it's a value's */
export function valueFieldPayload(instruction: string): ValueFieldPayload | undefined {
  const match = /^\s*ADDIN\s+MANUSCRIPT_VALUE\s+(\{[\s\S]*\})\s*$/.exec(instruction);
  if (!match) return undefined;
  try {
    const parsed = JSON.parse(match[1]);
    return typeof parsed?.src === 'string' && typeof parsed?.shown === 'string' ? { src: parsed.src, shown: parsed.shown } : undefined;
  } catch {
    return undefined;
  }
}

/** The files frontmatter `values:` lists: a path, a block list of them or
 *  an inline list, each a path then options, as an embed directive's */
export function valueFilesOf(markdown: string): ValueFile[] {
  const range = frontmatterRange(markdown);
  if (!range) return [];
  const yaml = markdown.slice(range.yamlStart, range.closingStart);
  const lines = yaml.split('\n');
  const firstLine = markdown.slice(0, range.yamlStart).split('\n').length - 1;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at].replace(/\r$/, '');
    const match = /^values:(.*)$/.exec(line);
    if (!match) continue;
    const rest = match[1].trim();
    if (!rest || rest.startsWith('#')) {
      const list = blockListAfter(lines, at);
      return list ? list.items.map(item => valueFileOf(item.text, firstLine + item.line)).filter(isFile) : [];
    }
    if (rest.startsWith('[')) return inlineItems(rest).map(item => valueFileOf(item, firstLine + at)).filter(isFile);
    const one = valueFileOf(rest, firstLine + at);
    return one ? [one] : [];
  }
  return [];
}

/** The items of an inline list, `[a.json, "b c.json" prefix=m]`, each as
 *  written, quotes and all, so valueFileOf can tell a quoted path from the
 *  options after it. A comma or `]` inside quotes is the path's. */
function inlineItems(text: string): string[] {
  const items: string[] = [];
  let item = 1;
  for (let at = 1; at < text.length; at++) {
    const c = text[at];
    if ((c === '"' || c === "'") && /^[ \t]*$/.test(text.slice(item, at))) {
      const close = closingQuoteFrom(text, at);
      if (close < 0) break;
      at = close;
    } else if (c === ',' || c === ']') {
      items.push(text.slice(item, at));
      item = at + 1;
      if (c === ']') return items;
    }
  }
  items.push(text.slice(item));
  return items;
}

function isFile(file: ValueFile | undefined): file is ValueFile {
  return file !== undefined;
}

/** A list item, `text`, as written: its path, in quotes, read as YAML
 *  reads them, where it holds text that reads as an option, then options
 *  as `prefix=m1`, to a comment, which a space and a # start */
function valueFileOf(text: string, line: number): ValueFile | undefined {
  const body = text.trim();
  if (!body) return undefined;
  let path: string | undefined;
  let options: string;
  if (body[0] === '"' || body[0] === "'") {
    const close = closingQuoteFrom(body, 0);
    if (close < 0) return undefined;
    path = yamlScalar(body.slice(0, close + 1));
    options = body.slice(close + 1).replace(/(^|[ \t])#.*$/s, '');
  } else {
    const plain = yamlScalar(body) ?? body;
    const end = embedOptionStart(plain);
    path = (end < 0 ? plain : plain.slice(0, end)).trim();
    options = end < 0 ? '' : plain.slice(end);
  }
  if (!path) return undefined;
  const file: ValueFile = { path, line };
  for (const word of options.split(/\s+/)) {
    const option = /^([\w-]+)=(\S+)$/.exec(word);
    if (option?.[1] === 'prefix') file.prefix = option[2];
  }
  return file;
}

/** The values of the files `markdown`'s frontmatter lists, read with
 *  `resolver` relative to `documentPath`. Of two files, or two places in
 *  one, that give a key, the first is kept, with a warning. */
export function readValues(markdown: string, documentPath: string | undefined, resolver: EmbedResolver | undefined): ValueSet {
  const set: ValueSet = { values: new Map(), sources: new Map(), files: [], warnings: [], format: {} };
  readValueFormat(markdown, set);
  const files = valueFilesOf(markdown);
  if (files.length === 0 || !documentPath || !resolver) return set;
  for (const file of files) {
    const absolute = resolver.resolveRelative(documentPath, file.path);
    set.files.push(absolute);
    // Not a file of a format none reads, which isn't read at all
    const reader = valueReaderFor(file.path);
    if (!reader) {
      set.warnings.push('Values file ' + file.path + ' isn\'t JSON, YAML, CSV or TSV, by its extension, so it wasn\'t read.');
      continue;
    }
    // Not a file on another machine, whose read would connect to it, as
    // an embed's isn't (see isForeignNetworkPath)
    if (isForeignNetworkPath(absolute, documentPath)) {
      set.warnings.push('Values file ' + file.path + ' is on another machine, so it wasn\'t read.');
      continue;
    }
    let bytes: Uint8Array | null;
    try {
      bytes = resolver.readFile(absolute, MAX_VALUES_FILE_BYTES);
    } catch {
      set.warnings.push('Values file ' + file.path + ' is larger than ' + MAX_VALUES_FILE_BYTES / 1_048_576 + ' MB, so it wasn\'t read.');
      continue;
    }
    if (!bytes) {
      set.warnings.push('Values file ' + file.path + ' couldn\'t be read.');
      continue;
    }
    const text = new TextDecoder().decode(bytes);
    let read: FlatValues | { error: string };
    try {
      read = reader.read(text);
    } catch (error) {
      // As the embed reader's limit on a table's cells
      read = { error: (error as Error).message };
    }
    if ('error' in read) {
      set.warnings.push('Values file ' + file.path + ' isn\'t valid ' + reader.name + ': ' + read.error);
      continue;
    }
    for (const warning of read.warnings) set.warnings.push(file.path + ': ' + warning);
    for (const [key, entry] of read.values) {
      const full = file.prefix ? file.prefix + '.' + key : key;
      if (set.values.has(full)) {
        set.warnings.push('Value `' + full + '` in ' + file.path + ' is already given by ' + set.sources.get(full)!.file + ', which is used.');
        continue;
      }
      set.values.set(full, entry.value);
      set.sources.set(full, { file: absolute, line: entry.line });
    }
  }
  return set;
}

const DECIMAL_MARKS: Record<string, string> = { point: '.', comma: ',', midpoint: '\u00b7' };
const DIGIT_GROUPS: Record<string, string> = { none: '', comma: ',', period: '.', space: '\u00a0', 'thin-space': '\u202f' };

/** The frontmatter's number settings for values into `set.format`, with a
 *  warning for a setting it can't read */
function readValueFormat(markdown: string, set: ValueSet): void {
  const range = frontmatterRange(markdown);
  if (!range) return;
  for (const line of markdown.slice(range.yamlStart, range.closingStart).split('\n')) {
    const match = /^(value-digits|value-decimal-mark|value-digit-grouping):(.*)$/.exec(line.replace(/\r$/, ''));
    if (!match) continue;
    const value = (yamlScalar(match[2]) ?? '').trim().toLowerCase();
    if (value === 'source' || !value) continue;
    if (match[1] === 'value-digits') {
      if (/^\d{1,2}$/.test(value)) set.format.digits = Number(value);
      else set.warnings.push('value-digits must be source or a number from 0 to 99.');
    } else if (match[1] === 'value-decimal-mark') {
      if (Object.hasOwn(DECIMAL_MARKS, value)) set.format.decimalMark = DECIMAL_MARKS[value];
      else set.warnings.push('value-decimal-mark must be source, point, comma or midpoint.');
    } else if (Object.hasOwn(DIGIT_GROUPS, value)) {
      set.format.grouping = DIGIT_GROUPS[value];
    } else {
      set.warnings.push('value-digit-grouping must be source, none, comma, period, space or thin-space.');
    }
  }
  // The mark is a point where none is set, as JSON writes one
  if (set.format.grouping !== undefined && (set.format.decimalMark ?? '.') === set.format.grouping) {
    set.warnings.push('value-decimal-mark and value-digit-grouping are the same character, so numbers show without either change.');
    delete set.format.decimalMark;
    delete set.format.grouping;
  }
}

/**
 * A number's text as JSON writes one, `text`, with `format` applied:
 * rounded to its digits, its decimal mark, and its integer's digits in
 * groups of three. A number with an exponent keeps it, and its mark and
 * groups, unless digits are set, which write it without one.
 */
export function formattedNumber(text: string, format: ValueFormat): string {
  let out = format.digits === undefined ? text : roundedNumber(text, format.digits);
  if (/[eE]/.test(out) || (format.decimalMark === undefined && format.grouping === undefined)) return out;
  const [, sign, integer, fraction] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(out) ?? [];
  if (integer === undefined) return out;
  let grouped = integer;
  if (format.grouping) {
    const head = integer.length % 3 || 3;
    const groups = [integer.slice(0, head)];
    for (let k = head; k < integer.length; k += 3) groups.push(integer.slice(k, k + 3));
    grouped = groups.join(format.grouping);
  }
  out = sign + grouped + (fraction !== undefined ? (format.decimalMark ?? '.') + fraction : '');
  return out;
}

/** The reader of a values file, by its extension */
function valueReaderFor(path: string): { name: string; read: (text: string) => FlatValues | { error: string } } | undefined {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1].toLowerCase();
  if (extension === 'json') return { name: 'JSON', read: flattenJson };
  if (extension === 'yaml' || extension === 'yml') return { name: 'YAML', read: flattenYaml };
  if (extension === 'csv') return { name: 'CSV', read: text => flattenTable(text, ',') };
  if (extension === 'tsv' || extension === 'tab') return { name: 'TSV', read: text => flattenTable(text, '\t') };
  return undefined;
}

/** A file's values before their keys are joined: an object's names, an
 *  array's elements, or a value with the line it's on */
export type ValueTree =
  | { kind: 'object'; entries: [string, ValueTree][] }
  | { kind: 'array'; items: ValueTree[] }
  | { kind: 'leaf'; value: Value; line: number };

/** The most a file's objects and arrays may nest, past which reading one
 *  stops with an error, not the stack's */
export const MAX_VALUE_DEPTH = 256;

/** A file's keys and values, in its order, with a warning for each key it
 *  gives twice, of which the first is kept */
export interface FlatValues { values: Map<string, { value: Value; line: number }>; warnings: string[] }

/**
 * The keys of `tree`: nested objects' names joined with dots, an array's
 * elements by index, as `xs.0`, but a one-element array's element as the
 * array, as jsonlite writes 1.2 as [1.2] without auto_unbox, a top-level
 * one's keys without a dot before them. A name that holds a dot and a
 * nested path give one key twice, as `conf.low`, of which the first is
 * kept, with a warning. A name's characters no key can have are `_`.
 * Visits each node once.
 */
export function flattenTree(tree: ValueTree): FlatValues {
  const values = new Map<string, { value: Value; line: number }>();
  const warnings: string[] = [];
  // A name's characters a key can't have (see valueSpanAt) as _, so
  // broom's `(Intercept)` gives `_Intercept_`, and `age 18-24` `age_18-24`
  // A name's dots at either end as _ too, and an empty name as _
  const join = (key: string, name: string) => {
    let safe = name.replace(/[^A-Za-z0-9_.-]/g, '_');
    let start = 0, end = safe.length;
    while (start < end && safe[start] === '.') start++;
    while (end > start && safe[end - 1] === '.') end--;
    safe = '_'.repeat(start) + safe.slice(start, end) + '_'.repeat(safe.length - end) || '_';
    return key ? key + '.' + safe : safe;
  };
  const visit = (node: ValueTree, key: string): void => {
    if (node.kind === 'leaf') {
      if (!key) return;
      if (values.has(key)) warnings.push('Value `' + key + '` is given twice, at lines ' + (values.get(key)!.line + 1) + ' and ' + (node.line + 1) + '; the first is used.');
      else values.set(key, { value: node.value, line: node.line });
    } else if (node.kind === 'object') {
      for (const [name, child] of node.entries) visit(child, join(key, name));
    } else if (node.items.length === 1) {
      visit(node.items[0], key);
    } else {
      node.items.forEach((child, index) => visit(child, join(key, String(index))));
    }
  };
  visit(tree, '');
  return { values, warnings };
}

/** A number as JSON writes one, which a YAML or CSV value also is where its
 *  text matches */
export const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/**
 * The values of a JSON text (see flattenTree), each number with its text
 * as written, true and false as strings, and null missing. Reads the text
 * once, without JSON.parse, which would lose a number's text.
 */
export function flattenJson(text: string): FlatValues | { error: string } {
  const tree = jsonTree(text);
  return 'error' in tree ? tree : flattenTree(tree);
}

function jsonTree(text: string): ValueTree | { error: string } {
  let at = 0;
  let line = 0;
  const fail = (what: string): never => { throw new Error(what + ' at line ' + (line + 1)); };
  const space = () => {
    while (at < text.length) {
      const c = text[at];
      if (c === '\n') line++;
      else if (c !== ' ' && c !== '\t' && c !== '\r' && c !== '﻿') break;
      at++;
    }
  };
  const string = (): string => {
    if (text[at] !== '"') fail('Expected a string');
    let out = '';
    at++;
    while (at < text.length && text[at] !== '"') {
      const c = text[at];
      if (c === '\n') fail('Unclosed string');
      if (c !== '\\') { out += c; at++; continue; }
      const e = text[at + 1];
      if (e === 'u') {
        const hex = text.slice(at + 2, at + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('Bad escape');
        out += String.fromCharCode(parseInt(hex, 16));
        at += 6;
      } else {
        const simple: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (!(e in simple)) fail('Bad escape');
        out += simple[e];
        at += 2;
      }
    }
    if (text[at] !== '"') fail('Unclosed string');
    at++;
    return out;
  };
  const value = (depth: number): ValueTree => {
    if (depth > MAX_VALUE_DEPTH) fail('Nested more than ' + MAX_VALUE_DEPTH + ' deep');
    space();
    const c = text[at];
    const valueLine = line;
    if (c === '{') {
      at++;
      const entries: [string, ValueTree][] = [];
      space();
      if (text[at] === '}') { at++; return { kind: 'object', entries }; }
      for (;;) {
        space();
        const name = string();
        space();
        if (text[at] !== ':') fail('Expected :');
        at++;
        entries.push([name, value(depth + 1)]);
        space();
        if (text[at] === ',') { at++; continue; }
        if (text[at] === '}') { at++; return { kind: 'object', entries }; }
        fail('Expected , or }');
      }
    }
    if (c === '[') {
      at++;
      const items: ValueTree[] = [];
      space();
      if (text[at] === ']') { at++; return { kind: 'array', items }; }
      for (;;) {
        items.push(value(depth + 1));
        space();
        if (text[at] === ',') { at++; continue; }
        if (text[at] === ']') { at++; return { kind: 'array', items }; }
        fail('Expected , or ]');
      }
    }
    if (c === '"') return { kind: 'leaf', value: { kind: 'string', text: string() }, line: valueLine };
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at, at + 400));
    if (number) { at += number[0].length; return { kind: 'leaf', value: { kind: 'number', text: number[0] }, line: valueLine }; }
    for (const word of ['true', 'false', 'null'] as const) {
      if (text.startsWith(word, at)) {
        at += word.length;
        return { kind: 'leaf', value: word === 'null' ? { kind: 'missing' } : { kind: 'string', text: word }, line: valueLine };
      }
    }
    return fail('Unexpected ' + (c === undefined ? 'end of file' : JSON.stringify(c)));
  };
  try {
    const tree = value(0);
    space();
    if (at < text.length) fail('Unexpected text after the value');
    return tree;
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** A shortcode's options as valueSpanAt reads them */
export interface ValueOptions { digits?: string }

/** What a value shows, for the shortcode of key `key` and options
 *  `options`: its text, or undefined where `set` has no value for it,
 *  with any warning about the options */
export function shownValue(set: ValueSet | undefined, key: string, options: Record<string, string>): { text?: string; warning?: string } {
  const shown = shownValueText(set, key, options);
  // A line end or tab as a space, as a sentence's text in Word is read back,
  // and as Word keeps it: a lone surrogate, which UTF-8 can't hold, as
  // U+FFFD, as it's written there, and then without a character XML can't
  // hold, whose removal would otherwise join two lone surrogates into one
  return shown.text === undefined ? shown : {
    ...shown,
    text: shown.text.replace(/[\r\n\t]+/g, ' ').replace(LONE_SURROGATE, '\uFFFD').replace(NON_XML_CHARACTER, ''),
  };
}

// eslint-disable-next-line no-control-regex
const NON_XML_CHARACTER = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function shownValueText(set: ValueSet | undefined, key: string, options: Record<string, string>): { text?: string; warning?: string } {
  const value = set?.values.get(key);
  if (!value || value.kind === 'missing') return { warning: value ? 'Value `' + key + '` is empty in its file.' : undefined };
  const digits = options.digits;
  if (digits !== undefined && digits !== 'source' && !/^\d{1,2}$/.test(digits)) return { text: value.text, warning: '`digits=' + digits + '` isn\'t source or a number from 0 to 99, so `' + key + '` shows as written.' };
  if (value.kind === 'string') return { text: value.text, warning: digits !== undefined ? '`' + key + '` is text, so `digits=' + digits + '` doesn\'t apply.' : undefined };
  // A use's digits over the document's, and `source` for as written
  const format: ValueFormat = { ...set!.format };
  if (digits === 'source') delete format.digits;
  else if (digits !== undefined) format.digits = Number(digits);
  return { text: formattedNumber(value.text, format) };
}

/**
 * A number's text as JSON writes one, `text`, rounded half up, away from
 * zero, to `digits` decimals, or padded with zeros to them, without an
 * exponent: `1.234` to 2 is `1.23`, `1e-5` to 2 is `0.00`, `-0.004` to 2
 * is `0.00`. JSON's `.` is always the decimal mark, so this doesn't guess
 * as a table cell's number does. The text if it isn't a JSON number.
 */
export function roundedNumber(text: string, digits: number): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) return text;
  const [, sign, integerPart, fractionPart = '', exponentPart = '0'] = match;
  const exponent = Number(exponentPart);
  // The digits without a point, and where the point goes in them
  let digitsText = integerPart + fractionPart;
  let point = integerPart.length + exponent;
  // An exponent past the number's few hundred characters isn't one to show
  if (Math.abs(exponent) > 400) return text;
  if (point < 0) { digitsText = '0'.repeat(-point) + digitsText; point = 0; }
  if (point > digitsText.length) digitsText = digitsText.padEnd(point, '0');
  let integer = digitsText.slice(0, point) || '0';
  let fraction = digitsText.slice(point);
  if (fraction.length > digits) {
    const up = fraction.charCodeAt(digits) >= 53; // '5'
    const kept = BigInt(integer + fraction.slice(0, digits)) + (up ? 1n : 0n);
    const all = kept.toString().padStart(integer.length + digits, '0');
    integer = all.slice(0, all.length - digits) || '0';
    fraction = all.slice(all.length - digits);
  } else {
    fraction = fraction.padEnd(digits, '0');
  }
  integer = integer.replace(/^0+(?=\d)/, '');
  const zero = /^0*$/.test(integer + fraction);
  return (sign && !zero ? '-' : '') + integer + (digits > 0 ? '.' + fraction : '');
}

/** A cell's or a plain scalar's value: a number where its text is one as
 *  JSON writes it, missing where it's empty, and otherwise its text */
function plainValue(text: string): Value {
  if (!text) return { kind: 'missing' };
  return JSON_NUMBER_RE.test(text) ? { kind: 'number', text } : { kind: 'string', text };
}

/**
 * The values of a CSV or TSV text, of delimiter `delimiter`: the first
 * row names the fields and the first column holds each row's key, so each
 * other cell gives `key.field`, as broom::tidy() output gives
 * `age.estimate`. With one value column, the row's key alone gives its
 * value too, as a `name,value` table gives `n`. A row with no key is
 * skipped. A cell's line is its row's, counted from 0, which a cell with
 * a line end in it puts off by its lines.
 */
export function flattenTable(text: string, delimiter: ',' | '\t'): FlatValues {
  const rows = parseCsv(text.replace(/^﻿/, ''), delimiter);
  const [header = []] = rows;
  const fields = header.map(name => name.trim());
  const entries: [string, ValueTree][] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const key = (row[0] ?? '').trim();
    if (!key) continue;
    const cells: [string, ValueTree][] = [];
    for (let c = 1; c < fields.length; c++) {
      cells.push([fields[c] || String(c), { kind: 'leaf', value: plainValue((row[c] ?? '').trim()), line: r }]);
    }
    if (fields.length === 2) entries.push([key, cells[0][1]]);
    entries.push([key, { kind: 'object', entries: cells }]);
  }
  return flattenTree({ kind: 'object', entries });
}

interface YamlLine { line: number; indent: number; text: string }

/**
 * The values of a YAML text, as flattenTree joins them: nested block
 * mappings and block lists, with values on one line and comments. A plain
 * value that's a number as JSON writes one is a number, `null`, `~` or
 * none is missing, and anything else, or anything quoted, is text, so
 * `no` stays `no`, as YAML 1.1 would read as false. Flow collections
 * (`{…}`, `[…]`), anchors, aliases, tags, block scalars (`|`, `>`), a
 * plain value that goes on to the next line, and `?` keys each give a
 * warning naming the line, and the rest of the file is read.
 *
 * Linear time: each line is read once, by the block it's in.
 */
export function flattenYaml(text: string): FlatValues {
  const lines: YamlLine[] = [];
  const warnings: string[] = [];
  const all = text.replace(/^﻿/, '').split('\n');
  for (let k = 0; k < all.length; k++) {
    const raw = all[k].replace(/\r$/, '');
    const content = raw.trimStart();
    if (!content || content.startsWith('#')) continue;
    if ((raw === '---' || raw === '...') && lines.length === 0) continue;
    const lead = raw.slice(0, raw.length - content.length);
    if (lead.includes('\t')) { warnings.push('Line ' + (k + 1) + ' is indented with a tab, which YAML doesn\'t allow, so it wasn\'t read.'); continue; }
    lines.push({ line: k, indent: lead.length, text: content.trimEnd() });
  }
  let at = 0;
  const unsupported = (line: YamlLine, what: string) => warnings.push('Line ' + (line.line + 1) + ' has ' + what + ', which values files don\'t read, so it was skipped.');
  // The lines more indented than `indent` after a value that ends on its
  // line, which would continue it, skipped with a warning
  // A value's line's warning, where `warn`, and whether there were any
  const skipDeeper = (indent: number, warn = true): boolean => {
    if (at >= lines.length || lines[at].indent <= indent) return false;
    if (warn) unsupported(lines[at], 'a value that goes on past its line');
    while (at < lines.length && lines[at].indent > indent) at++;
    return true;
  };
  const isItem = (line: YamlLine) => line.text === '-' || line.text.startsWith('- ');
  // A value written on its line: a scalar, or undefined with a warning
  const scalar = (line: YamlLine, raw: string): ValueTree | undefined => {
    const first = raw[0];
    if (first === '{' || first === '[') return void unsupported(line, 'a flow collection');
    if (first === '&' || first === '*') return void unsupported(line, 'an anchor or alias');
    if (first === '!') return void unsupported(line, 'a tag');
    if ((first === '|' || first === '>') && /^[|>][+-]?\d*\s*(?:#.*)?$/.test(raw)) return void unsupported(line, 'a block scalar');
    const quoted = first === '"' || first === "'";
    const value = yamlScalar(raw);
    if (value === undefined) return void unsupported(line, 'a quote that doesn\'t close on its line');
    if (quoted) return { kind: 'leaf', value: { kind: 'string', text: value }, line: line.line };
    return { kind: 'leaf', value: /^(?:null|Null|NULL|~)$/.test(value) ? { kind: 'missing' } : plainValue(value), line: line.line };
  };
  // The block whose lines start at `at`, all at `indent`
  // The block at `indent`, inside one at `parent`, -1 for none
  const block = (indent: number, depth: number, parent: number): ValueTree => {
    if (depth > MAX_VALUE_DEPTH) {
      unsupported(lines[at], 'nesting more than ' + MAX_VALUE_DEPTH + ' deep');
      while (at < lines.length && lines[at].indent >= indent) at++;
      return { kind: 'object', entries: [] };
    }
    // A flow collection on a line of its own, as after an item's bare -,
    // but not one that's a mapping's key, as `[a, b]: 1` (see mapping)
    const first = lines[at];
    if ((first.text[0] === '{' || first.text[0] === '[') && !/^[[{].*[\]}]\s*:(?:\s|$)/.test(withoutComment(first.text))) {
      at++;
      unsupported(first, 'a flow collection');
      // Its lines, which go on past the block it's in, less indented than
      // its first, and its closing bracket
      while (at < lines.length && lines[at].indent > parent) at++;
      return { kind: 'leaf', value: { kind: 'missing' }, line: first.line };
    }
    return isItem(first) ? sequence(indent, depth) : mapping(indent, depth);
  };
  // What goes with a key or an item whose value isn't on its line: the
  // block after it, more indented, or a list at a key's own indent
  const nested = (indent: number, line: YamlLine, depth: number, sameIndentList: boolean): ValueTree => {
    const next = lines[at];
    if (next && (next.indent > indent || (sameIndentList && next.indent === indent && isItem(next)))) return block(next.indent, depth + 1, indent);
    return { kind: 'leaf', value: { kind: 'missing' }, line: line.line };
  };
  const sequence = (indent: number, depth: number): ValueTree => {
    const items: ValueTree[] = [];
    while (at < lines.length && lines[at].indent === indent && isItem(lines[at])) {
      const line = lines[at];
      const rest = line.text.slice(1).trimStart();
      if (!rest || rest.startsWith('#')) {
        at++;
        items.push(nested(indent, line, depth, false));
      } else if (rest[0] === '{' || rest[0] === '[') {
        // A flow collection, warned of, which keeps its place in the list
        at++;
        scalar(line, rest);
        skipDeeper(indent, false);
        items.push({ kind: 'leaf', value: { kind: 'missing' }, line: line.line });
      } else if (rest === '-' || rest.startsWith('- ')) {
        // A list in an item, as `- - 1`, whose other items line up with its first
        lines[at] = { line: line.line, indent: indent + line.text.length - rest.length, text: rest };
        items.push(block(lines[at].indent, depth + 1, indent));
      } else if (keyOf(withoutComment(rest)) !== undefined) {
        // An item that starts a mapping, as `- name: value`, whose other
        // keys line up with its first
        lines[at] = { line: line.line, indent: indent + line.text.length - rest.length, text: rest };
        items.push(block(lines[at].indent, depth + 1, indent));
      } else {
        at++;
        const value = scalar(line, rest);
        // Not a value that goes on, which would be read as its first line,
        // but its place in the list kept, as an empty value, as for one
        // that isn't read, so the items after it keep their indexes
        const goesOn = skipDeeper(indent, !!value);
        items.push(value && !goesOn ? value : { kind: 'leaf', value: { kind: 'missing' }, line: line.line });
      }
    }
    return { kind: 'array', items };
  };
  const mapping = (indent: number, depth: number): ValueTree => {
    const entries: [string, ValueTree][] = [];
    while (at < lines.length && lines[at].indent === indent && !isItem(lines[at])) {
      const line = lines[at++];
      if (/^[?[{]/.test(line.text)) { unsupported(line, 'a complex key'); skipDeeper(indent, false); continue; }
      const pair = keyOf(withoutComment(line.text));
      if (!pair) { unsupported(line, 'text that isn\'t a key and a value'); skipDeeper(indent); continue; }
      if (!pair.value || pair.value.startsWith('#')) {
        entries.push([pair.key, nested(indent, line, depth, true)]);
        continue;
      }
      const value = scalar(line, pair.value);
      if (!skipDeeper(indent, !!value) && value) entries.push([pair.key, value]);
    }
    return { kind: 'object', entries };
  };
  const roots: ValueTree[] = [];
  while (at < lines.length) {
    const before = at;
    roots.push(block(lines[at].indent, 0, -1));
    // A line less indented than the block before it, as the first line of
    // a document indented as a whole, starts the next block
    if (at === before) { unsupported(lines[at], 'text that isn\'t a key and a value'); at++; }
  }
  const tree: ValueTree = roots.length === 1 ? roots[0] : { kind: 'object', entries: roots.flatMap(root => root.kind === 'object' ? root.entries : []) };
  const flat = flattenTree(tree);
  return { values: flat.values, warnings: [...warnings, ...flat.warnings] };
}

/** Whether a quote at `at` of a line's text starts its key or its value:
 *  at its start, or after the key's colon and the spaces after it, not
 *  inside a plain value, as the ' of `Class of '99` */
function opensValue(text: string, at: number): boolean {
  if (at === 0) return true;
  let k = at - 1;
  while (k > 0 && (text[k] === ' ' || text[k] === '\t')) k--;
  return k < at - 1 && text[k] === ':';
}

/** A line's text without its comment, which a space and a # start outside
 *  quotes, as in `k: "Model #2"  # note`. One pass: a quote opens where a
 *  key or a value can start, and closes at its mate, past \" in double
 *  quotes and '' in single. */
function withoutComment(text: string): string {
  let quote = '';
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (quote === '"') {
      if (c === '\\') k++;
      else if (c === '"') quote = '';
    } else if (quote === "'") {
      if (c === "'" && text[k + 1] === "'") k++;
      else if (c === "'") quote = '';
    } else if ((c === '"' || c === "'") && opensValue(text, k)) {
      quote = c;
    } else if (c === '#' && k > 0 && (text[k - 1] === ' ' || text[k - 1] === '\t')) {
      return text.slice(0, k - 1);
    }
  }
  return text;
}

/** A mapping line's key and the text after its colon, or undefined: a key
 *  in quotes, or plain text to the first `: ` or a `:` that ends the line */
function keyOf(text: string): { key: string; value: string } | undefined {
  if (text[0] === '"' || text[0] === "'") {
    const close = closingQuoteFrom(text, 0);
    if (close < 0 || text[close + 1] !== ':' || (close + 2 < text.length && text[close + 2] !== ' ')) return undefined;
    const key = yamlScalar(text.slice(0, close + 1));
    return key === undefined ? undefined : { key, value: text.slice(close + 2).trim() };
  }
  const colon = text.search(/:(?: |$)/);
  if (colon <= 0) return undefined;
  const key = text.slice(0, colon).trim();
  if (key.startsWith('#')) return undefined;
  return { key, value: text.slice(colon + 1).trim() };
}
