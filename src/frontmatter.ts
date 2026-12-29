export type NoteType = 'in-text' | 'footnotes' | 'endnotes';

import { pushAll } from './arrays';
import { normalizeNewlines } from './newlines';
import {
  parseTableDigits,
  parseTableDecimalMark,
  parseTableDigitGrouping,
  type TableDigits,
  type TableDecimalMark,
  type TableDigitGrouping,
} from './table-number-format';
import { yamlScalar } from './yaml-scalar';
import { hasNonXmlCharacter } from './xml-parser';

export { yamlScalar };

export type { TableDigits, TableDecimalMark, TableDigitGrouping } from './table-number-format';

const NOTE_TYPE_NAMES: Record<string, NoteType> = {
  'in-text': 'in-text',
  'footnotes': 'footnotes',
  'endnotes': 'endnotes',
  '0': 'in-text',
  '1': 'footnotes',
  '2': 'endnotes',
};

const NOTE_TYPE_TO_NUMBER: Record<NoteType, number> = {
  'in-text': 0,
  'footnotes': 1,
  'endnotes': 2,
};

export function noteTypeFromNumber(n: number): NoteType {
  if (n === 1) return 'footnotes';
  if (n === 2) return 'endnotes';
  return 'in-text';
}

export function noteTypeToNumber(nt: NoteType): number {
  return NOTE_TYPE_TO_NUMBER[nt];
}

export type NotesMode = 'footnotes' | 'endnotes';

export function parseLineSpacing(value: string): string | number | undefined {
  const lower = value.toLowerCase();
  if (lower === 'single' || lower === '1.5' || lower === 'double') return lower;
  const n = parseFloat(value);
  return isFinite(n) && n > 0 ? n : undefined;
}

/** A user-defined custom paragraph style declared in the `styles:` frontmatter block. */
export interface CustomStyleDef {
  font?: string;
  fontSize?: number;       // points
  fontStyle?: string;      // normalized: bold-italic-...-center
  lineSpacing?: string | number;
  spacingBefore?: number;  // points
  spacingAfter?: number;   // points
  paragraphIndent?: number | 'none'; // inches; 'none' = explicit zero first-line indent
  undeclared?: true;       // in Word alone: a directive uses it, and the frontmatter doesn't define it
}

/**
 * The keys whose list export reads as an inline array, as
 * `header-font: [Georgia, Arial]`, so a block list under one too, as
 * `header-font:` then `  - Georgia` and `  - Arial` (see readBlockLists).
 */
export const ARRAY_KEYS: ReadonlySet<string> = new Set([
  'header-font', 'header-font-size', 'header-font-style',
  'title-font', 'title-font-size', 'title-font-style', 'table-col-widths',
]);

/**
 * The keys parseFrontmatter reads that take one value, aliases among them.
 * A block list under one reads as the key repeated, which keeps one of its
 * items, as a repeated key keeps one of its values. Of the other keys it
 * reads, `title` takes several, one for each time it's written, and
 * `styles` and `crossref` a mapping.
 */
export const SINGLE_VALUE_KEYS: ReadonlySet<string> = new Set([
  'author', 'csl', 'locale', 'zotero-notes', 'note-type', 'notes', 'timezone',
  'bibliography', 'bib', 'bibtex', 'font', 'code-font', 'font-size', 'code-font-size',
  'code-background-color', 'code-background', 'code-font-color', 'code-color', 'code-block-inset',
  'table-font', 'table-font-size', 'pipe-table-max-line-width', 'grid-table-max-line-width',
  'table-borders', 'table-digits', 'table-decimal-mark', 'table-digit-grouping',
  'blockquote-style', 'callout-labels', 'colors', 'breaks', 'line-spacing', 'paragraph-indent',
  'bibliography-hanging-indent', 'fig-cap-location', 'tbl-cap-location', 'fig-cap-style', 'tbl-cap-style', 'diagram-font',
]);

/** The keys parseFrontmatter reads, each of which import writes from what the Word document has */
const READ_KEYS: ReadonlySet<string> = new Set([...SINGLE_VALUE_KEYS, ...ARRAY_KEYS, 'title', 'styles', 'crossref']);

/** The keys parseFrontmatter reads as another, by their names, as `bib` for `bibliography` */
const KEY_ALIASES: Readonly<Record<string, string>> = {
  'note-type': 'zotero-notes',
  'bib': 'bibliography',
  'bibtex': 'bibliography',
  'code-background': 'code-background-color',
  'code-color': 'code-font-color',
};

/** The name of the key parseFrontmatter reads a key as, past its aliases */
function canonicalKey(key: string): string {
  return Object.hasOwn(KEY_ALIASES, key) ? KEY_ALIASES[key] : key;
}

/** Whether settings read from an entry give one, which empty values, as of `title:` alone, don't */
function givesSetting(metadata: Frontmatter): boolean {
  return Object.values(metadata).some(value => Array.isArray(value) ? value.some(item => item !== '') : value !== '');
}

/** Quarto's mappings, of whose keys export reads some: `crossref`'s
 *  fig-title, tbl-title and title-delim. One with none of those, as
 *  `crossref: {fig-prefix: Fig.}`, gives no setting import could write
 *  back, so it goes as written, as a key export reads nothing from (see
 *  frontmatterLayout). */
const PARTLY_READ_KEYS: ReadonlySet<string> = new Set(['crossref']);

/** An item of a block list in frontmatter, as `  - One` after `title:` */
export interface BlockListItem {
  /** The index of its line among the frontmatter's */
  line: number;
  /** The offset in that line of its text, past the `-` and the spaces after it, those that end the line too */
  start: number;
  /** The offset in that line past its text, before the spaces that end the line */
  end: number;
  /**
   * The indices of the lines after it more indented than its `-`. They're
   * no value: export reads them as it reads the lines after a key's value,
   * each as a key's line where it has a colon.
   */
  more: number[];
  /** Its text, on its line, as a value is after a key: an item is one line */
  text: string;
  /** Whether it's a mapping, as `- name: Jane`, not text */
  mapping: boolean;
  /**
   * Whether it's text YAML would read on past its line: it has lines in
   * `more`, or it opens a quote its line doesn't close, which YAML would
   * close on a later line, past blank lines and lines that start with #
   */
  continued: boolean;
}

/** A line's indentation, of spaces and tabs */
function indentOf(line: string): number {
  let k = 0;
  while (line[k] === ' ' || line[k] === '\t') k++;
  return k;
}

/** Whether a line is blank, as the line after frontmatter's opening one can't be */
function isBlankLine(line: string): boolean {
  return /^[ \t]*\r?$/.test(line);
}

/** Whether text after a line's indentation is an item of a block list: a `-`, then a space, a tab or the line's end */
function isListItem(content: string): boolean {
  return content[0] === '-' && (content.length === 1 || content[1] === ' ' || content[1] === '\t');
}

/**
 * For text that starts with a quote, the index of the quote that closes
 * it, past \" in double quotes and '' in single, or -1 where none does
 */
function closingQuoteAt(text: string): number {
  return closingQuoteFrom(text, 0);
}

/** For a quote at `start` in text, the index of the quote that closes it, as closingQuoteAt has it */
export function closingQuoteFrom(text: string, start: number): number {
  const quote = text[start];
  for (let k = start + 1; k < text.length; k++) {
    if (quote === '"' && text[k] === '\\') k++;
    else if (text[k] === quote && quote === "'" && text[k + 1] === "'") k++;
    else if (text[k] === quote) return k;
  }
  return -1;
}

/**
 * Whether an item's text is a mapping, as YAML reads it: a key, plain or
 * quoted, then a `:` before a space, a tab or the end, as `name: Jane` or
 * `"a": b`. A `:` inside quotes, as in `"a: b"`, or in a comment, after a
 * space and a `#`, as in `One # note: x` or `#1: x`, isn't one, nor is one
 * before other text, as in `https://x.org`.
 */
function isMappingItem(text: string): boolean {
  if (text[0] === '"' || text[0] === "'") {
    let k = closingQuoteAt(text);
    if (k < 0) return false;
    k++;
    while (text[k] === ' ' || text[k] === '\t') k++;
    return text[k] === ':' && (k + 1 === text.length || text[k + 1] === ' ' || text[k + 1] === '\t');
  }
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    // A comment, which a space before the item's text starts too
    if (c === '#' && (k === 0 || text[k - 1] === ' ' || text[k - 1] === '\t')) return false;
    if (c === ':' && (k + 1 === text.length || text[k + 1] === ' ' || text[k + 1] === '\t')) return true;
  }
  return false;
}

/**
 * The block list after the key that starts the line at index `at`, where
 * the key's value is empty or a comment, as `title:` then `  - One` and
 * `  - Two`: the lines after the key of its items, each a `-` then a space
 * or the line's end, with blank lines and comments between them. A line
 * more indented than an item's `-` goes with that item. Returns the items
 * and the index of the list's last line, or undefined where no item
 * follows the key. A key indented, as in a mapping, opens none, nor does
 * a comment or an item.
 *
 * Linear time: it reads the list's lines once each, and where the key opens
 * none, the blank lines and comments after it, which no other key has after
 * it.
 */
export function blockListAfter(lines: readonly string[], at: number): { items: BlockListItem[]; last: number } | undefined {
  const header = lines[at].replace(/\r$/, '');
  if (header[0] === ' ' || header[0] === '\t' || header[0] === '#' || isListItem(header)) return undefined;
  const colon = header.indexOf(':');
  if (colon <= 0 || !/^(?:[ \t]*|[ \t]+#.*)$/.test(header.slice(colon + 1))) return undefined;
  const items: BlockListItem[] = [];
  let last = at;
  // The indentation of the last item's `-`
  let dash = -1;
  for (let k = at + 1; k < lines.length; k++) {
    const line = lines[k].replace(/\r$/, '');
    const indent = indentOf(line);
    const content = line.slice(indent).trimEnd();
    // Blank lines and comments don't end it
    if (!content.trim() || content[0] === '#') continue;
    if (items.length > 0 && indent > dash) {
      items[items.length - 1].more.push(k);
      last = k;
      continue;
    }
    if (!isListItem(content)) break;
    const start = indent + 1 + indentOf(line.slice(indent + 1));
    const text = content.slice(1).trim();
    items.push({ line: k, start, end: Math.max(start, indent + content.length), more: [], text, mapping: isMappingItem(text), continued: false });
    dash = indent;
    last = k;
  }
  if (items.length === 0) return undefined;
  for (const item of items) {
    item.continued = !item.mapping && (item.more.length > 0 || ((item.text[0] === '"' || item.text[0] === "'") && closingQuoteAt(item.text) < 0));
  }
  return { items, last };
}

/**
 * The block list readBlockLists reads after line `at`, with its key: that
 * of blockListAfter, after any key but `styles`, which takes a mapping
 * that parseFrontmatter reads itself. Where it isn't undefined, the next
 * list is past `last`.
 */
export function blockListOf(lines: readonly string[], at: number): { key: string; items: BlockListItem[]; last: number } | undefined {
  const line = lines[at];
  const colon = line.indexOf(':');
  const key = colon > 0 ? line.slice(0, colon).trim() : '';
  const list = key && key !== 'styles' ? blockListAfter(lines, at) : undefined;
  return list && { key, items: list.items, last: list.last };
}

/**
 * The lines a block list in frontmatter stands for, which parseFrontmatter
 * then reads, as a key's lines: for a key in ARRAY_KEYS, the inline array of
 * its items, and for another key, as `title`, the key once for each item,
 * each as the key written with that value is read. An item is its line:
 * the lines after it that go with it are read as before, as the lines
 * after a key's value are, and so are a mapping's, which is no value.
 * Where no item is text, the key is as written. `warnings` gets what
 * export reads differently from what the list holds, under a key it
 * reads: a mapping, an item that goes on past its line, and more than one
 * value for a key that takes one.
 */
function readBlockLists(lines: string[], warnings: string[]): string[] {
  const read: string[] = [];
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k];
    const list = blockListOf(lines, k);
    if (!list) {
      read.push(line);
      continue;
    }
    const key = list.key;
    k = list.last;
    const array = ARRAY_KEYS.has(key);
    const known = array || key === 'title' || SINGLE_VALUE_KEYS.has(key);
    // The items of text, and in their order each item's lines but an
    // array's, which is one line
    const texts: string[] = [];
    const itemLines: string[] = [];
    for (const item of list.items) {
      const shown = '`- ' + (item.text.length > 60 ? item.text.slice(0, 60) + '…' : item.text) + '`';
      if (item.mapping) {
        itemLines.push(lines[item.line]);
        if (known) warnings.push('Frontmatter `' + key + '` has a list item that is a mapping, which export doesn\'t read: ' + shown + '. Put the item in quotes to read it as text.');
      } else {
        texts.push(item.text);
        if (!array) itemLines.push(key + ': ' + item.text);
      }
      for (const more of item.more) itemLines.push(lines[more]);
      if (item.continued && known) {
        warnings.push('Frontmatter `' + key + '` has a list item that goes on past its line, or opens a quote that doesn\'t close on it, and export reads only its line: '
          + shown + '. Write the item on one line, with any quote it opens closed.');
      }
    }
    if (texts.length === 0) {
      read.push(line);
    } else if (array) {
      // Its items, each as a value after the key is read, as the inline
      // array reads its own, without those that are empty
      // A size's comment goes here, before the items join and its commas
      // or brackets could read as the list's (parseSizeList)
      const values = texts.map(text => key === 'header-font' || key === 'title-font'
        ? writtenArrayItem(documentText(text))
        : SIZE_KEYS.has(key) ? unquote(text).replace(SIZE_COMMENT, '').trim() : unquote(text)).filter(Boolean);
      read.push(values.length > 0 ? key + ': [' + values.join(', ') + ']' : key + ':');
    }
    pushAll(read, itemLines);
    const count = texts.filter(text => unquote(text).length > 0).length;
    if (SINGLE_VALUE_KEYS.has(key) && count > 1) {
      warnings.push('Frontmatter `' + key + '` takes one value, but its list has ' + count
        + ' items. Export used only one, as it does for `' + key + '` repeated.');
    }
  }
  return read;
}

/**
 * The keys export reads that frontmatter has indented, which export
 * doesn't read, as YAML reads them as part of the value of the key above:
 * each line's index, its key, and that key above, `parent`, as `title`
 * and `author` for `author:` then `  title: Prof`. A line more indented
 * than a key, or a list item, whose value starts on its line, as
 * `abstract: |` or `- One`, at any indentation, is part of that value, not
 * a key, nor is one under `styles:` or `crossref:`, whose keys
 * parseFrontmatter reads itself. Where no key at a line's start is above,
 * as in frontmatter indented as a whole, `parent` is undefined.
 */
export function nestedKeys(lines: readonly string[]): { line: number; key: string; parent?: string }[] {
  const nested: { line: number; key: string; parent?: string }[] = [];
  let parent: string | undefined;
  // Whether the lines indented under the key above are a mapping's, which
  // they are before any key, as YAML reads them
  let mapping = true;
  // The column of the last key, or item, whose value starts on its line,
  // past which a line is part of that value, or -1
  let value = -1;
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k].replace(/\r$/, '');
    const indent = indentOf(line);
    if (indent === line.length || line[indent] === '#') continue;
    if (value >= 0 && indent > value) continue;
    value = -1;
    if (indent === 0 && !isListItem(line)) {
      const colon = line.indexOf(':');
      parent = colon > 0 ? line.slice(0, colon).trim() : undefined;
      mapping = colon > 0 && /^(?:[ \t]*|[ \t]+#.*)$/.test(line.slice(colon + 1));
      continue;
    }
    if (!mapping || parent === 'styles' || parent === 'crossref') continue;
    // A value in quotes or a flow collection that goes on past its line,
    // whose lines can be at its key's indentation: the lines up to the
    // next key at a line's start are read as no key's, which only warns less
    if (yamlLineEnd(line) === 'open') {
      mapping = false;
      continue;
    }
    // The text past a list item's `-`, as `name: Jane` in `- name: Jane`,
    // and its column, and that of the innermost item's `-`
    let at = indent;
    let dash = indent;
    while (isListItem(line.slice(at))) {
      dash = at;
      at += 1 + indentOf(line.slice(at + 1));
    }
    // A key's colon, before a space, a tab or the line's end, as YAML reads
    // one: `title:subtitle` is text
    const found = line.slice(at).search(/:(?=[ \t]|$)/);
    const colon = found < 0 ? -1 : at + found;
    if (colon < 0) {
      // An item's text, or a plain value's next line
      if (at < line.length) value = dash;
      continue;
    }
    if (!/^(?:[ \t]*|[ \t]+#.*)$/.test(line.slice(colon + 1))) value = at;
    const key = line.slice(at, colon).trim();
    if (at === indent && READ_KEYS.has(key)) nested.push({ line: k, key, ...(parent !== undefined ? { parent } : {}) });
  }
  return nested;
}

/** The warning for a key of nestedKeys', which export doesn't read */
export function nestedKeyMessage(key: string, parent?: string): string {
  return 'Frontmatter `' + key + '` is indented'
    + (parent !== undefined ? ' under `' + parent + '`, which makes it part of `' + parent + '`,' : ',')
    + ' so export doesn\'t read it. To set `' + key + '`, move it to the start of its line.';
}

/** `value` as a YAML scalar yamlScalar reads back as it is: as written
 *  where it's words, digits and periods YAML reads as text, in double
 *  quotes otherwise */
export function yamlScalarText(value: string): string {
  if (/^[\p{L}\p{N}.(](?:[\p{L}\p{N} .()]*[\p{L}\p{N}.)])?$/u.test(value) && !/^(?:null|true|false|yes|no|on|off|y|n|[-+.\d][\d.e+-]*)$/i.test(value)) return value;
  return JSON.stringify(value);
}

/** A value as parseFrontmatter reads it after a key, without a quote at its start or end */
function unquote(value: string): string {
  return value.trim().replace(/^["']|["']$/g, '');
}

// YAML 1.2.2 §§7.3.1–2. Decode a complete quoted title or author once.
// In plain text a phrase like On "authorship" keeps both quotes. Keep
// the old handling of a lone closing quote from a previous line.
function documentText(raw: string): string {
  if (raw[0] === '"' || raw[0] === "'") {
    const text = yamlScalar(raw);
    // Keep the spelling of an escape that Word would drop, as the
    // backspace in \beta (XML 1.0 §2.2).
    return text === undefined || hasNonXmlCharacter(text) ? unquote(raw) : text;
  }
  const last = raw.at(-1);
  if ((last === '"' || last === "'") && raw.indexOf(last) === raw.length - 1) return raw.slice(0, -1);
  return raw;
}

// Quoting protects literal quotes and brackets in Word's text from
// becoming delimiters on the next export.
function writtenDocumentText(value: string): string {
  const text = value.trim();
  return /^["'\[]|["']$/.test(text) ? JSON.stringify(text) : value;
}

// Only unquoted brackets introduce a title list. Bare commas belong to
// the title, while font settings also accept bare comma-separated lists.
function titleValues(lines: string[]): string[] {
  const first = lines[0];
  if (lines.length !== 1 || !first.startsWith('[') || !first.endsWith(']')) return lines.map(documentText);
  return parseInlineArray(first);
}

/** YAML 1.2.2 §§7.3.1–2, 7.4.1. Quotes belong to an individual item
 * and a comma inside them stays with it. A bare name can contain an
 * apostrophe, so only look for quotes at the start of an item. */
export function parseInlineArray(value: string): string[] {
  const bracketed = value.startsWith('[') && value.endsWith(']');
  const inner = bracketed ? value.slice(1, -1) : value;
  const plain = () => inner.split(',').map(s => s.trim()).filter(Boolean);
  if (!bracketed || !/["']/.test(inner)) return plain();
  const items: string[] = [];
  for (let at = 0; at < inner.length;) {
    while (inner[at] === ' ' || inner[at] === '\t') at++;
    const quoted = inner[at] === '"' || inner[at] === "'";
    const close = quoted ? closingQuoteFrom(inner, at) : at;
    if (close < 0) return plain();
    const comma = inner.indexOf(',', close);
    const raw = inner.slice(at, comma < 0 ? inner.length : comma).trim();
    if (raw) items.push(quoted ? documentText(raw) : raw);
    if (comma < 0) break;
    at = comma + 1;
  }
  return items;
}

/** A list of sizes, as `header-font-size: 14pt 12pt`: a size has no
 *  space in it, so spaces separate items as commas do, as in
 *  table-col-widths. A unit after a space stays with its number (`14 pt`).
 *  Styles keep commas only, since `bold italic` likely means `bold-italic`,
 *  and font names can have spaces. */
export function parseSizeList(value: string): string[] {
  // No size has a #, so one at the start or after a space begins a comment
  // (YAML 1.2.2 §6.6): `14pt # 12pt` is one size. A block list's items
  // come here with theirs removed (readBlockLists).
  let sizes = value.replace(SIZE_COMMENT, '').trim();
  // An unclosed bracket, as while `[14, 12` is typed, can't be part of a size.
  if (!(sizes.startsWith('[') && sizes.endsWith(']'))) sizes = sizes.replace(/^\[/, '');
  // A lone `pt` goes with the size before it in its item. Splitting with
  // a lookahead for it backtracked through each space of a long run:
  // quadratic time.
  return parseInlineArray(sizes).flatMap(item => {
    const words: string[] = [];
    for (const word of item.split(/\s+/)) {
      if (!word) continue;
      if (words.length > 0 && word.toLowerCase() === 'pt') words[words.length - 1] += word;
      else words.push(word);
    }
    return words;
  });
}

const SIZE_COMMENT = /(^|\s)#.*$/s;
const SIZE_KEYS: ReadonlySet<string> = new Set(['header-font-size', 'title-font-size']);

// Keep an ambiguous font name in a bracketed list even for one level.
function writtenArrayItem(item: string | number): string {
  return typeof item === 'string' && /[,"'\[\]\r\n]/.test(item) ? JSON.stringify(item) : String(item);
}

/** The most characters a font's name, or a caption's word or delimiter,
 *  may have; a longer value is ignored, as an invalid one is. Each is
 *  written at each use: a code font's name twice at each line of code, and
 *  a caption's word at each cross-reference, so a 100 KB name wrote 200 MB.
 *  Windows' longest font name is 31 characters (LF_FACESIZE). */
export const MAX_NAME_LENGTH = 64;

function isBoundedName(value: string): boolean {
  return value.length <= MAX_NAME_LENGTH;
}

// Design rationale: A single combined header-font-style field was chosen over
// separate CSS-style fields (font-style, font-weight, font-decoration) because:
// 1. One field is simpler for authors than three separate fields.
// 2. Manuscript authors are not web developers — CSS distinctions between
//    font-style, font-weight, and text-decoration are unfamiliar.
// 3. Word only supports bold on/off (no numeric weights 100–900), so a
//    separate font-weight field accepting numbers would be misleading.
const VALID_STYLE_PARTS = new Set(['bold', 'italic', 'underline', 'smallcaps', 'allcaps', 'center']);
const CANONICAL_ORDER = ['bold', 'italic', 'underline', 'smallcaps', 'allcaps', 'center'];

/** Validate and normalize a Font_Style value to canonical order (bold-italic-underline-smallcaps-allcaps-center). */
export function normalizeFontStyle(raw: string): string | undefined {
  const lower = raw.toLowerCase().trim();
  if (!lower) return undefined;
  if (lower === 'normal') return 'normal';
  const parts = lower.split('-');
  const unique = [...new Set(parts)];
  if (unique.length !== parts.length) return undefined;
  if (!unique.every(p => VALID_STYLE_PARTS.has(p))) return undefined;
  // smallcaps and allcaps are mutually exclusive (Word only supports one at a time)
  if (unique.includes('smallcaps') && unique.includes('allcaps')) return undefined;
  return unique.sort((a, b) => CANONICAL_ORDER.indexOf(a) - CANONICAL_ORDER.indexOf(b)).join('-');
}

export type BlockquoteStyle = 'Quote' | 'IntenseQuote' | 'GitHub';

const BLOCKQUOTE_STYLE_NAMES: Record<string, BlockquoteStyle> = {
  'quote': 'Quote',
  'intensequote': 'IntenseQuote',
  'github': 'GitHub',
};

/** Normalize a raw blockquote-style value (case-insensitive). */
export function normalizeBlockquoteStyle(raw: string): BlockquoteStyle | undefined {
  return BLOCKQUOTE_STYLE_NAMES[raw.toLowerCase().trim()];
}

export type ColorScheme = 'github' | 'guttmacher';

const COLOR_SCHEME_NAMES: Record<string, ColorScheme> = {
  'github': 'github',
  'guttmacher': 'guttmacher',
};

/** Normalize a raw colors value (case-insensitive). */
export function normalizeColorScheme(raw: string): ColorScheme | undefined {
  return COLOR_SCHEME_NAMES[raw.toLowerCase().trim()];
}

export interface Frontmatter {
  title?: string[];
  author?: string;
  csl?: string;
  locale?: string;
  zoteroNotes?: NoteType;
  notes?: NotesMode;
  timezone?: string;
  bibliography?: string;
  font?: string;
  codeFont?: string;
  fontSize?: number;
  codeFontSize?: number;
  headerFont?: string[];
  headerFontSize?: number[];
  headerFontStyle?: string[];
  titleFont?: string[];
  titleFontSize?: number[];
  titleFontStyle?: string[];
  codeBackgroundColor?: string;
  codeFontColor?: string;
  codeBlockInset?: number;
  pipeTableMaxLineWidth?: number;
  gridTableMaxLineWidth?: number;
  tableFont?: string;
  tableFontSize?: number;
  /** The font Mermaid diagrams' text is in (see mermaid/typeface.ts) */
  diagramFont?: string;
  tableColWidths?: number[] | 'equal' | 'auto';
  tableBorders?: 'horizontal' | 'solid' | 'none';
  tableDigits?: TableDigits;
  tableDecimalMark?: TableDecimalMark;
  tableDigitGrouping?: TableDigitGrouping;
  blockquoteStyle?: BlockquoteStyle;
  calloutLabels?: boolean;
  colors?: ColorScheme;
  styles?: Record<string, CustomStyleDef>;
  breaks?: boolean;
  lineSpacing?: string | number;
  paragraphIndent?: number | 'none';
  bibliographyHangingIndent?: boolean;
  /** Quarto's `crossref` keys export reads, the words and delimiter a caption shows (see captions.ts) */
  crossref?: CrossrefOptions;
  /** Explicit names only. Inferred caption styles stay out of the YAML. */
  figCapStyle?: string;
  tblCapStyle?: string;
  /** Quarto's fig-cap-location: whether a figure's caption goes above or below it */
  figCapLocation?: 'top' | 'bottom';
  /** Quarto's tbl-cap-location: whether a table's caption goes above or below it */
  tblCapLocation?: 'top' | 'bottom';
}

/** The keys of Quarto's `crossref` mapping export reads */
export interface CrossrefOptions {
  figTitle?: string;
  tblTitle?: string;
  titleDelim?: string;
}

/**
 * The line that opens frontmatter: just ---, with YAML right after it. As
 * Pandoc has it, --- before a blank line is a horizontal rule, as is ----.
 * Keep the frontmatter patterns elsewhere in step with this one.
 */
export const FRONTMATTER_OPENING_RE = /^---[ \t]*(?:\r\n|[\r\n])(?![ \t]*[\r\n])/;
/** Match only the last character of the preceding line ending, including
 *  for CRLF, so the closing delimiter starts one past the match index. */
export const FRONTMATTER_CLOSING_RE = /[\r\n]---[ \t]*(?=[\r\n]|$)/;

/** Offsets in the original document, including any leading BOM or blank
 *  lines. Search from the opening line's newline so an empty block ends
 *  at its second delimiter, even when a later horizontal rule follows. */
export function frontmatterRange(markdown: string) {
  const trimmed = markdown.trimStart();
  const opening = FRONTMATTER_OPENING_RE.exec(trimmed);
  if (!opening) return undefined;
  const start = markdown.length - trimmed.length;
  const yamlStart = start + opening[0].length;
  const close = FRONTMATTER_CLOSING_RE.exec(markdown.slice(yamlStart - 1));
  if (!close) return undefined;
  const closingStart = yamlStart + close.index;
  const end = closingStart + close[0].length - 1;
  const bodyStart = end + (markdown.startsWith('\r\n', end) ? 2 : end < markdown.length ? 1 : 0);
  return { start, yamlStart, closingStart, end, bodyStart };
}

/** Replace YAML frontmatter characters with spaces while preserving length and newlines. */
export function maskFrontmatter(markdown: string): string {
  const bodyStart = frontmatterRange(markdown)?.bodyStart;
  if (bodyStart === undefined) return markdown;
  return markdown.slice(0, bodyStart).replace(/[^\r\n]/g, ' ') + markdown.slice(bodyStart);
}

/** Parse a col-widths value: "2 1 1", "2,1,1", "[2, 1, 1]", "equal", "auto". */
export function parseColWidths(raw: string): number[] | 'equal' | 'auto' | undefined {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === 'equal') return 'equal';
  if (trimmed === 'auto') return 'auto';
  let inner = trimmed;
  if (inner.startsWith('[') && inner.endsWith(']')) inner = inner.slice(1, -1);
  const parts = inner.split(/[\s,]+/).filter(s => s.length > 0);
  if (parts.length === 0) return undefined;
  const nums = parts.map(s => Number(s));
  if (nums.some(n => !Number.isFinite(n) || n <= 0)) return undefined;
  return nums;
}

/** Expand ratios to match numCols by repeating the last value. */
export function expandColWidths(ratios: number[] | 'equal', numCols: number): number[] {
  if (ratios === 'equal') return Array(numCols).fill(1);
  if (ratios.length >= numCols) return ratios.slice(0, numCols);
  const result = [...ratios];
  const last = ratios[ratios.length - 1];
  while (result.length < numCols) result.push(last);
  return result;
}

/** Convert ratios to OOXML fiftieths-of-percent (sum = 5000). */
export function colWidthsToPct(ratios: number[]): number[] {
  const total = ratios.reduce((a, b) => a + b, 0);
  if (total === 0) return ratios.map(() => Math.floor(5000 / ratios.length));
  const raw = ratios.map(r => r / total * 5000);
  // Largest-remainder rounding to ensure exact sum of 5000
  const widths = raw.map(v => Math.floor(v));
  const remaining = 5000 - widths.reduce((a, b) => a + b, 0);
  const byRemainder = raw
    .map((v, i) => ({ i, frac: v - widths[i] }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < remaining; k++) widths[byRemainder[k].i] += 1;
  return widths;
}

/**
 * Split YAML frontmatter (delimited by `---`) from the markdown body.
 * Returns the parsed metadata and the remaining body text, with `warnings`
 * where it reads something other than what's written (see readBlockLists).
 */
export function parseFrontmatter(markdown: string): { metadata: Frontmatter; body: string; fieldOrder: string[]; warnings?: string[] } {
  const range = frontmatterRange(markdown);
  if (!range) {
    return { metadata: {}, body: markdown, fieldOrder: [] };
  }
  const body = markdown.slice(range.bodyStart);
  const warnings: string[] = [];
  const { metadata, fieldOrder } = readFrontmatterLines(normalizeNewlines(markdown.slice(range.yamlStart, range.closingStart)).trimEnd().split('\n'), warnings);

  return warnings.length > 0 ? { metadata, body, fieldOrder, warnings } : { metadata, body, fieldOrder };
}

/** The settings frontmatter's lines give, and the keys they have, in order, as parseFrontmatter reads them */
function readFrontmatterLines(lines: string[], warnings: string[]): { metadata: Frontmatter; fieldOrder: string[] } {
  const metadata: Frontmatter = {};
  const fieldOrder: string[] = [];
  const seenFields = new Set<string>();
  // Each block list as the lines it stands for, as `title:` then `  - One`
  // and `  - Two` as `title: One` and `title: Two`
  const yamlLines = readBlockLists(lines, warnings);
  for (const { key, parent } of nestedKeys(lines)) warnings.push(nestedKeyMessage(key, parent));
  for (let lineIdx = 0; lineIdx < yamlLines.length; lineIdx++) {
    const line = yamlLines[lineIdx];
    // A key indented is part of the value of the key above, as YAML reads
    // it, as `title:` under `author:`, not a setting (see nestedKeys).
    // `styles:` and `crossref:` read the lines under them themselves.
    if (line[0] === ' ' || line[0] === '\t') continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx < 0) continue;
    const key = line.slice(0, colonIdx).trim();
    const raw = line.slice(colonIdx + 1).trim();
    const value = unquote(raw);
    if (!seenFields.has(key)) {
      seenFields.add(key);
      fieldOrder.push(key);
    }

    // Handle nested `styles:` block specially
    if (key === 'styles') {
      // Null prototype and own-key lookups: a style named __proto__ in an
      // untrusted file must not reach Object.prototype.
      const styles: Record<string, CustomStyleDef> = Object.create(null);
      let currentName: string | undefined;
      let nameIndent = -1; // indent of the first style-name line (auto-detected)
      // Scan subsequent indented lines
      while (lineIdx + 1 < yamlLines.length) {
        const nextLine = yamlLines[lineIdx + 1];
        // Stop at non-indented lines (next top-level key or blank)
        if (nextLine.length > 0 && !nextLine.startsWith(' ') && !nextLine.startsWith('\t')) break;
        lineIdx++;
        const trimmed = nextLine.trimStart();
        if (!trimmed) continue; // skip blank lines within the block
        const indent = nextLine.length - trimmed.length;
        const innerColon = trimmed.indexOf(':');
        if (innerColon < 0) continue;
        const innerKey = trimmed.slice(0, innerColon).trim();
        const innerVal = trimmed.slice(innerColon + 1).trim().replace(/^["']|["']$/g, '');
        // Auto-detect the style-name indent level from the first indented line
        if (nameIndent < 0) nameIndent = indent;
        if (indent <= nameIndent) {
          // Style name level
          currentName = innerKey;
          if (!Object.hasOwn(styles, currentName)) styles[currentName] = {};
        } else if (currentName) {
          // Property level (4-space indent)
          const def = styles[currentName];
          switch (innerKey) {
            case 'font':
              if (innerVal && isBoundedName(innerVal)) def.font = innerVal;
              break;
            case 'font-size': {
              const n = parseFloat(innerVal);
              if (isFinite(n) && n > 0) def.fontSize = n;
              break;
            }
            case 'font-style': {
              const norm = normalizeFontStyle(innerVal);
              if (norm) def.fontStyle = norm;
              break;
            }
            case 'line-spacing': {
              const spacing = parseLineSpacing(innerVal);
              if (spacing !== undefined) def.lineSpacing = spacing;
              break;
            }
            case 'spacing-before': {
              const n = parseFloat(innerVal);
              if (isFinite(n) && n >= 0) def.spacingBefore = n;
              break;
            }
            case 'spacing-after': {
              const n = parseFloat(innerVal);
              if (isFinite(n) && n >= 0) def.spacingAfter = n;
              break;
            }
            case 'paragraph-indent': {
              const lower = innerVal.toLowerCase();
              if (lower === 'none') {
                def.paragraphIndent = 'none';
              } else {
                const n = parseFloat(innerVal);
                if (isFinite(n) && n >= 0) def.paragraphIndent = n;
              }
              break;
            }
          }
        }
      }
      if (Object.keys(styles).length > 0) metadata.styles = styles;
      continue;
    }

    // Quarto's `crossref:` mapping, of whose keys export reads fig-title,
    // tbl-title and title-delim, each a value of YAML's, in quotes or none,
    // on its line, at the indentation of the mapping's first key: a line
    // indented more is a value of a key it doesn't read. A comment, at any
    // indentation, ends no mapping in YAML, nor here.
    if (key === 'crossref') {
      const crossref: CrossrefOptions = {};
      let keyIndent = -1;
      while (lineIdx + 1 < yamlLines.length) {
        const nextLine = yamlLines[lineIdx + 1];
        if (nextLine.length > 0 && !nextLine.startsWith(' ') && !nextLine.startsWith('\t') && !nextLine.startsWith('#')) break;
        lineIdx++;
        const inner = nextLine.trimStart();
        if (!inner || inner.startsWith('#')) continue;
        const indent = nextLine.length - inner.length;
        if (keyIndent < 0) keyIndent = indent;
        const innerColon = inner.indexOf(':');
        if (indent !== keyIndent || innerColon < 0) continue;
        const innerVal = yamlScalar(inner.slice(innerColon + 1));
        if (innerVal === undefined) continue;
        switch (inner.slice(0, innerColon).trim()) {
          case 'fig-title':
            if (innerVal && isBoundedName(innerVal)) crossref.figTitle = innerVal;
            break;
          case 'tbl-title':
            if (innerVal && isBoundedName(innerVal)) crossref.tblTitle = innerVal;
            break;
          case 'title-delim':
            if (isBoundedName(innerVal)) crossref.titleDelim = innerVal;
            break;
        }
      }
      if (Object.keys(crossref).length > 0) metadata.crossref = crossref;
      continue;
    }

    // A key with no value on its line, past a comment, whose value is the
    // lines indented under it, as `title:` then `  text: My title`, a
    // mapping, gives no setting, as no line of it does (see nestedKeys)
    if (/^(?:[ \t]*|[ \t]+#.*)\r?$/.test(line.slice(colonIdx + 1))) {
      let next = lineIdx + 1;
      while (next < yamlLines.length && /^[ \t]*(?:#.*)?\r?$/.test(yamlLines[next])) next++;
      if (next < yamlLines.length && (yamlLines[next][0] === ' ' || yamlLines[next][0] === '\t')) continue;
    }

    switch (key) {
      case 'title':
        if (!metadata.title) metadata.title = [];
        metadata.title.push(raw);
        break;
      case 'author': {
        const author = documentText(raw);
        if (author) metadata.author = author;
        break;
      }
      case 'csl':
        metadata.csl = value;
        break;
      case 'locale':
        metadata.locale = value;
        break;
      case 'zotero-notes':
      case 'note-type': {
        const nt = NOTE_TYPE_NAMES[value];
        if (nt) metadata.zoteroNotes = nt;
        break;
      }
      case 'notes': {
        if (value === 'footnotes' || value === 'endnotes') {
          metadata.notes = value;
        }
        break;
      }
      case 'timezone':
        if (value && /^[+-]\d{2}:\d{2}$/.test(value)) metadata.timezone = value;
        break;
      // Implementation note: accepts bibliography / bib / bibtex (first match wins).
      // Normalize with normalizeBibPath(); resolution order: relative to .md dir →
      // workspace root → fallback {basename}.bib. CLI --bib takes precedence.
      case 'bibliography':
      case 'bib':
      case 'bibtex':
        if (value && !metadata.bibliography) metadata.bibliography = value;
        break;
      case 'font':
        if (value && isBoundedName(value)) metadata.font = value;
        break;
      case 'code-font':
        if (value && isBoundedName(value)) metadata.codeFont = value;
        break;
      case 'font-size': {
        const n = parseFloat(value);
        if (isFinite(n) && n > 0) metadata.fontSize = n;
        break;
      }
      case 'code-font-size': {
        const n = parseFloat(value);
        if (isFinite(n) && n > 0) metadata.codeFontSize = n;
        break;
      }
      case 'header-font': {
        const fonts = value ? parseInlineArray(value) : [];
        if (fonts.length > 0 && fonts.every(isBoundedName)) metadata.headerFont = fonts;
        break;
      }
      case 'header-font-size': {
        const arr = parseSizeList(value).map(s => parseFloat(s)).filter(n => isFinite(n) && n > 0);
        if (arr.length > 0) metadata.headerFontSize = arr;
        break;
      }
      case 'header-font-style': {
        const arr = parseInlineArray(value).map(s => normalizeFontStyle(s)).filter((s): s is string => s !== undefined);
        if (arr.length > 0) metadata.headerFontStyle = arr;
        break;
      }
      case 'title-font': {
        const fonts = value ? parseInlineArray(value) : [];
        if (fonts.length > 0 && fonts.every(isBoundedName)) metadata.titleFont = fonts;
        break;
      }
      case 'title-font-size': {
        const arr = parseSizeList(value).map(s => parseFloat(s)).filter(n => isFinite(n) && n > 0);
        if (arr.length > 0) metadata.titleFontSize = arr;
        break;
      }
      case 'title-font-style': {
        const arr = parseInlineArray(value).map(s => normalizeFontStyle(s)).filter((s): s is string => s !== undefined);
        if (arr.length > 0) metadata.titleFontStyle = arr;
        break;
      }
      case 'code-background-color':
      case 'code-background': {
        if (/^[0-9A-Fa-f]{6}$/.test(value) || value === 'none' || value === 'transparent') {
          metadata.codeBackgroundColor = value;
        }
        break;
      }
      case 'code-font-color':
      case 'code-color': {
        if (/^[0-9A-Fa-f]{6}$/.test(value)) {
          metadata.codeFontColor = value;
        }
        break;
      }
      case 'code-block-inset': {
        const n = parseInt(value, 10);
        if (Number.isInteger(n) && n > 0 && value.trim() === String(n)) {
          metadata.codeBlockInset = n;
        }
        break;
      }
      case 'table-font':
        if (value && isBoundedName(value)) metadata.tableFont = value;
        break;
      case 'diagram-font':
        if (value && isBoundedName(value)) metadata.diagramFont = value;
        break;
      case 'table-font-size': {
        const n = parseFloat(value);
        if (isFinite(n) && n > 0) metadata.tableFontSize = n;
        break;
      }
      // 0 = disable pipe tables (always HTML); positive = max line width
      case 'pipe-table-max-line-width': {
        const n = parseInt(value, 10);
        if (Number.isInteger(n) && n >= 0 && value.trim() === String(n)) {
          metadata.pipeTableMaxLineWidth = n;
        }
        break;
      }
      case 'grid-table-max-line-width': {
        const n = parseInt(value, 10);
        if (Number.isInteger(n) && n >= 0 && value.trim() === String(n)) {
          metadata.gridTableMaxLineWidth = n;
        }
        break;
      }
      case 'table-col-widths': {
        const parsed = parseColWidths(value);
        if (parsed) metadata.tableColWidths = parsed;
        break;
      }
      case 'table-borders': {
        const v = value.toLowerCase();
        if (v === 'horizontal' || v === 'solid' || v === 'none') metadata.tableBorders = v;
        break;
      }
      case 'table-digits': {
        const parsed = parseTableDigits(value);
        if (parsed !== undefined) metadata.tableDigits = parsed;
        break;
      }
      case 'table-decimal-mark': {
        const parsed = parseTableDecimalMark(value);
        if (parsed !== undefined) metadata.tableDecimalMark = parsed;
        break;
      }
      case 'table-digit-grouping': {
        const parsed = parseTableDigitGrouping(value);
        if (parsed !== undefined) metadata.tableDigitGrouping = parsed;
        break;
      }
      case 'blockquote-style': {
        const style = normalizeBlockquoteStyle(value);
        if (style) metadata.blockquoteStyle = style;
        break;
      }
      case 'callout-labels':
        if (value === 'true') metadata.calloutLabels = true;
        else if (value === 'false') metadata.calloutLabels = false;
        break;
      case 'colors': {
        const scheme = normalizeColorScheme(value);
        if (scheme) metadata.colors = scheme;
        break;
      }
      case 'breaks':
        if (value === 'true') metadata.breaks = true;
        else if (value === 'false') metadata.breaks = false;
        break;
      case 'line-spacing': {
        const spacing = parseLineSpacing(value);
        if (spacing !== undefined) metadata.lineSpacing = spacing;
        break;
      }
      case 'paragraph-indent': {
        const lower = value.toLowerCase();
        if (lower === 'none') {
          metadata.paragraphIndent = 'none';
        } else {
          const n = parseFloat(value);
          if (isFinite(n) && n >= 0) metadata.paragraphIndent = n;
        }
        break;
      }
      case 'bibliography-hanging-indent':
        if (value === 'true') metadata.bibliographyHangingIndent = true;
        else if (value === 'false') metadata.bibliographyHangingIndent = false;
        break;
      case 'fig-cap-style':
      case 'tbl-cap-style': {
        const name = yamlScalar(raw);
        if (name && isBoundedName(name)) metadata[key === 'fig-cap-style' ? 'figCapStyle' : 'tblCapStyle'] = name;
        break;
      }
      case 'fig-cap-location':
        if (value === 'top' || value === 'bottom') metadata.figCapLocation = value;
        break;
      case 'tbl-cap-location':
        if (value === 'top' || value === 'bottom') metadata.tblCapLocation = value;
        break;
    }
  }
  if (metadata.title) metadata.title = titleValues(metadata.title);
  return { metadata, fieldOrder };
}

/**
 * Frontmatter's top-level keys in their order, for a Word document to keep
 * for import: the name of each key parseFrontmatter reads, whose value
 * import takes from the document, so that an edit in Word wins, and as
 * written each key it reads nothing from, as `date`, `abstract` or
 * Quarto's `format`, which import puts back where it was among them.
 */
export type FrontmatterLayout = Array<string | {
  text: string;
  /**
   * The key export reads that the text is, where the key gives no
   * setting, as the lines under it are its value, as `author:` then
   * `  name: Jane`, which import writes in place of the key's value from
   * the document, which can't hold them.
   */
  key?: string;
} | {
  /** A key export reads, and its lines as written, with the comments and
   *  blank lines before them, which import writes where they still give the
   *  value the document has. */
  as: string;
  text: string;
  /** Its value is the one the document would have without it, which import
   *  can read as none (see fontKeyChangesNothing) */
  implied?: boolean;
}>;

/**
 * The key of a line YAML reads as a key of a block mapping at the line's
 * start, without its quotes: one in quotes, with no escape, as `\x74` or
 * `''`, or plain, which starts with no character YAML reads otherwise
 * there, as `{`, `[`, `-`, `?`, `&` or `%`, and has no comment, then a
 * colon before a space, a tab or the line's end. Undefined where YAML
 * reads no such key there, as at a flow mapping's `{` or `}`, a document's
 * end, `...`, or a directive, and for a key with an escape, which could
 * spell one parseFrontmatter reads, as `"\x74itle"` does `title`.
 */
function blockKeyOf(line: string): string | undefined {
  if (line[0] === '"' || line[0] === "'") {
    const close = closingQuoteAt(line);
    if (close < 0) return undefined;
    const key = line.slice(1, close);
    if (key.includes(line[0] === '"' ? '\\' : "''")) return undefined;
    let k = close + 1;
    while (line[k] === ' ' || line[k] === '\t') k++;
    if (line[k] !== ':' || !(k + 1 === line.length || line[k + 1] === ' ' || line[k + 1] === '\t')) return undefined;
    return key;
  }
  if (/^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(line)) return undefined;
  const colon = line.search(/:(?=[ \t]|$)/);
  if (colon < 0) return undefined;
  const key = line.slice(0, colon).trimEnd();
  return /[ \t]#/.test(key) ? undefined : key;
}

/**
 * How a line of frontmatter's YAML ends, for its splitting into entries:
 * 'open' where a value in quotes or a flow collection, as `[a,` or
 * `{a: 1,`, that starts in it goes on past it, as onto a line at its start
 * that looks like a key's, or where a literal or folded value starts in
 * it, as at `|` or `>-`, the column its lines are past, or undefined. A
 * quote in plain text, as in `it's`, starts no value, nor does one in a
 * comment. Some lines YAML reads otherwise read as 'open', which only
 * keeps less.
 */
function yamlLineEnd(line: string): 'open' | number | undefined {
  let depth = 0;
  // Whether a value can start here, where a quote opens one
  let nodeStart = true;
  // The column of the node a value here is under, and of the last value
  // that started outside flow collections, as a key
  let parent = indentOf(line);
  let scalarStart = -1;
  for (let k = parent; k < line.length; k++) {
    const c = line[k];
    if (c === ' ' || c === '\t') continue;
    // A comment
    if (c === '#' && (k === 0 || line[k - 1] === ' ' || line[k - 1] === '\t')) break;
    const spaceAfter = k + 1 === line.length || line[k + 1] === ' ' || line[k + 1] === '\t';
    if (nodeStart && (c === '"' || c === "'")) {
      const close = closingQuoteFrom(line, k);
      if (close < 0) return 'open';
      if (depth === 0) scalarStart = k;
      k = close;
      nodeStart = false;
    } else if ((c === '[' || c === '{') && (nodeStart || depth > 0)) {
      depth++;
      nodeStart = true;
    } else if ((c === ']' || c === '}') && depth > 0) {
      depth--;
      nodeStart = false;
    } else if (c === ',' && depth > 0) {
      nodeStart = true;
    } else if ((c === '-' || c === '?') && nodeStart && spaceAfter) {
      if (depth === 0) parent = k;
    } else if (c === ':' && (spaceAfter || depth > 0)) {
      if (depth === 0 && scalarStart >= 0) parent = scalarStart;
      nodeStart = true;
    } else if ((c === '|' || c === '>') && nodeStart && depth === 0) {
      return parent;
    } else if ((c === '&' || c === '!') && nodeStart) {
      // An anchor or a tag, before the value
      while (k + 1 < line.length && line[k + 1] !== ' ' && line[k + 1] !== '\t') k++;
    } else {
      if (nodeStart && depth === 0) scalarStart = k;
      nodeStart = false;
    }
  }
  return depth > 0 ? 'open' : undefined;
}

/**
 * An anchor, as `&base` before a value, which an alias, `*base`, refers to
 * elsewhere, in a line of frontmatter. Some text that isn't one matches
 * too, which only keeps less.
 */
const ANCHOR_RE = /(?:^|[ \t[{,])&[^ \t[\]{},]/;

/**
 * Frontmatter's top-level entries, by the indices of their lines, where
 * it's a block mapping, as YAML reads it, of keys at their lines' start:
 * each a key's line, with the comments and blank lines right before it and
 * the lines after it up to the next one's, those indented, as a mapping's
 * or a literal value's, and a list's items. The comments and blank lines at
 * the end go with the last entry. Undefined where a line is none of those,
 * as in a flow mapping, `{`, then its keys, then `}`, or frontmatter
 * indented as a whole, or where a value goes on past its line other than
 * as a literal or folded one, whose lines are indented, as a value in
 * quotes or a flow collection does, which a line at its start that looks
 * like a key's could be part of (see yamlLineEnd). Their entries would read
 * otherwise apart. A line at its start in a plain value of several lines,
 * as YAML reads one, is no key's, and none of the others.
 */
function topLevelEntries(lines: readonly string[]): { key: string; yamlKey: string; start: number; end: number }[] | undefined {
  const entries: { key: string; yamlKey: string; start: number; end: number }[] = [];
  // The last line not a comment or blank, after which the next entry starts
  let content = -1;
  // The column a literal or folded value's lines are past, in one
  let literal = -1;
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k].replace(/\r$/, '');
    if (literal >= 0) {
      if (isBlankLine(line)) continue;
      if (indentOf(line) > literal) {
        content = k;
        continue;
      }
      literal = -1;
    }
    if (isBlankLine(line) || line[0] === '#') continue;
    const end = yamlLineEnd(line);
    if (end === 'open') return undefined;
    if (end !== undefined) literal = end;
    if (line[0] === ' ' || line[0] === '\t' || isListItem(line)) {
      // A line of the key before it
      if (entries.length === 0) return undefined;
    } else {
      const yamlKey = blockKeyOf(line);
      if (yamlKey === undefined) return undefined;
      if (entries.length > 0) entries[entries.length - 1].end = content + 1;
      // The key as parseFrontmatter reads it too, to the first colon
      entries.push({ key: line.slice(0, line.indexOf(':')).trim(), yamlKey, start: content + 1, end: lines.length });
    }
    content = k;
  }
  return entries;
}

/**
 * The layout of the Markdown's frontmatter (see FrontmatterLayout), where
 * it has a key export reads nothing from: one whose name parseFrontmatter
 * doesn't read, as YAML reads it or as parseFrontmatter does, none of whose
 * lines gives a setting, or a key it reads whose value is the lines under
 * it, as `author:` then `  name: Jane`, which give none (see nestedKeys),
 * and which the key as import writes it from Word would lose. Each key held is
 * its lines as written, quotes, comments, spaces at line ends and all, with
 * the comments and blank lines before it, and those at the frontmatter's
 * end after the last, which a literal value that keeps its line ends, as
 * `|+`, has. Undefined, so that the keys go as before, where the
 * frontmatter isn't a block mapping topLevelEntries reads, or a key that
 * goes has an anchor, which a key held could refer to.
 */
export function frontmatterLayout(markdown: string): FrontmatterLayout | undefined {
  return readFrontmatterLayout(markdown, false);
}

/** The frontmatter's layout with each key export reads as it's written,
 *  where that's not as import writes it: its quotes, units, comments and
 *  blank lines */
export function frontmatterAsWritten(markdown: string, changesNothing?: (key: string) => boolean): FrontmatterLayout | undefined {
  return readFrontmatterLayout(markdown, true, changesNothing);
}

function readFrontmatterLayout(markdown: string, asWritten: boolean, changesNothing?: (key: string) => boolean): FrontmatterLayout | undefined {
  const range = frontmatterRange(markdown);
  if (!range) return undefined;
  const lines = normalizeNewlines(markdown.slice(range.yamlStart, range.closingStart)).slice(0, -1).split('\n');
  const entries = topLevelEntries(lines);
  // Comments alone, or lines export reads nothing from
  if (!entries?.length) return lines.some(line => !isBlankLine(line)) && !lines.some(line => line.includes(':') && line.trimStart()[0] !== '#') ? [{ text: lines.join('\n') }] : undefined;
  const layout: FrontmatterLayout = [];
  const named = new Set<string>();
  let unused = false;
  // The keys that entries give settings for, past their aliases
  const setKeys = new Set<string>();
  for (const entry of entries) {
    const { metadata, fieldOrder } = readFrontmatterLines(lines.slice(entry.start, entry.end), []);
    if (givesSetting(metadata)) for (const key of fieldOrder) setKeys.add(canonicalKey(key));
  }
  for (const entry of entries) {
    const entryLines = lines.slice(entry.start, entry.end);
    // As parseFrontmatter reads its lines among the others', as no block
    // list or mapping it reads goes past an entry's
    const { metadata, fieldOrder } = readFrontmatterLines(entryLines, []);
    const last = layout[layout.length - 1];
    // A key export reads, but not from the lines under it, its value
    const nestedValue = !givesSetting(metadata) && READ_KEYS.has(entry.key) && !PARTLY_READ_KEYS.has(entry.key)
      && entry.key !== 'styles' && entryLines.some(line => /^[ \t]+[^ \t\r#]/.test(line));
    if (nestedValue) {
      // In place of the key's value from Word, but where another entry
      // gives it one, as `bibliography: refs` after `bib:` and a mapping,
      // which goes as before, as import writes it
      const held: { text: string; key?: string } = { text: entryLines.join('\n') };
      if (!setKeys.has(canonicalKey(entry.key))) held.key = entry.key;
      layout.push(held);
      unused = true;
      continue;
    }
    if ((PARTLY_READ_KEYS.has(entry.key) || !READ_KEYS.has(entry.key) && !READ_KEYS.has(entry.yamlKey)) && Object.keys(metadata).length === 0) {
      // With those right before it, as nothing goes between them
      if (typeof last === 'object' && !('as' in last) && last.key === undefined) last.text += '\n' + entryLines.join('\n');
      else layout.push({ text: entryLines.join('\n') });
      unused = true;
      continue;
    }
    if (entryLines.some(line => ANCHOR_RE.test(line))) return undefined;
    // The blank lines it starts with, after a key held, go with that key,
    // as a literal value's that keeps its line ends, as `|+`, do
    let blank = 0;
    while (blank < entryLines.length && isBlankLine(entryLines[blank])) blank++;
    if (typeof last === 'object' && !('as' in last) && blank > 0) last.text += '\n' + entryLines.slice(0, blank).join('\n');
    else blank = 0;
    if (asWritten) {
      const key = fieldOrder[0];
      const text = entryLines.slice(blank).join('\n');
      const canonical = key === undefined ? undefined : canonicalKey(key);
      if (fieldOrder.length === 1 && READ_KEYS.has(key)) {
        if (!named.has(canonical!)) {
          named.add(canonical!);
          const isImplied = changesNothing?.(canonical!);
          const isStandard = keyLines(settingsAsRead(metadata, metadata.title?.length ? Infinity : 1), key)?.join('\n') === text && !isImplied;
          if (!isStandard) unused = true;
          layout.push(isStandard ? key : { as: key, text, ...isImplied ? { implied: true } : {} });
          continue;
        }
        // Another line of the title
        const before = typeof last === 'string' ? last : last && 'as' in last ? last.as : undefined;
        if (before === key && key === 'title') {
          layout[layout.length - 1] = { as: key, text: (typeof last === 'string' ? keyLines(readFrontmatterLines(lines.slice(entries[entries.indexOf(entry) - 1].start, entry.start), []).metadata, key)!.join('\n') : (last as { text: string }).text) + '\n' + text };
          unused = true;
          continue;
        }
      }
    }
    for (const key of fieldOrder) {
      if (!READ_KEYS.has(key) || named.has(key)) continue;
      named.add(key);
      layout.push(key);
    }
  }
  return unused ? layout : undefined;
}

/** What writes each key's lines, from `metadata`, to `lines` */
function frontmatterEmitters(metadata: Frontmatter, lines: string[]): Record<string, () => void> {
  const emitArr = (key: string, arr: (string | number)[] | undefined) => {
    if (!arr || arr.length === 0) return;
    const items = arr.map(writtenArrayItem);
    if (items.length === 1 && !items[0].startsWith('"')) lines.push(key + ': ' + items[0]);
    else lines.push(key + ': [' + items.join(', ') + ']');
  };

  // Map from YAML key name to emission function
  const emitters: Record<string, () => void> = {
    'title': () => { for (const title of metadata.title ?? []) lines.push('title: ' + writtenDocumentText(title)); },
    'author': () => { if (metadata.author) lines.push('author: ' + writtenDocumentText(metadata.author)); },
    'csl': () => { if (metadata.csl) lines.push(`csl: ${metadata.csl}`); },
    'locale': () => { if (metadata.locale) lines.push(`locale: ${metadata.locale}`); },
    'zotero-notes': () => { if (metadata.zoteroNotes) lines.push(`zotero-notes: ${metadata.zoteroNotes}`); },
    'note-type': () => emitters['zotero-notes'](),
    'notes': () => { if (metadata.notes) lines.push(`notes: ${metadata.notes}`); },
    'timezone': () => { if (metadata.timezone) lines.push(`timezone: ${metadata.timezone}`); },
    'bibliography': () => { if (metadata.bibliography) lines.push(`bibliography: ${metadata.bibliography}`); },
    'bib': () => emitters['bibliography'](),
    'bibtex': () => emitters['bibliography'](),
    'font': () => { if (metadata.font) lines.push('font: ' + metadata.font); },
    'code-font': () => { if (metadata.codeFont) lines.push('code-font: ' + metadata.codeFont); },
    'font-size': () => { if (metadata.fontSize !== undefined) lines.push('font-size: ' + metadata.fontSize); },
    'code-font-size': () => { if (metadata.codeFontSize !== undefined) lines.push('code-font-size: ' + metadata.codeFontSize); },
    'header-font': () => emitArr('header-font', metadata.headerFont),
    'header-font-size': () => emitArr('header-font-size', metadata.headerFontSize),
    'header-font-style': () => emitArr('header-font-style', metadata.headerFontStyle),
    'title-font': () => emitArr('title-font', metadata.titleFont),
    'title-font-size': () => emitArr('title-font-size', metadata.titleFontSize),
    'title-font-style': () => emitArr('title-font-style', metadata.titleFontStyle),
    'table-font': () => { if (metadata.tableFont) lines.push('table-font: ' + metadata.tableFont); },
    'diagram-font': () => { if (metadata.diagramFont) lines.push('diagram-font: ' + metadata.diagramFont); },
    'table-font-size': () => { if (metadata.tableFontSize !== undefined) lines.push('table-font-size: ' + metadata.tableFontSize); },
    'table-col-widths': () => { if (metadata.tableColWidths) lines.push('table-col-widths: ' + (typeof metadata.tableColWidths === 'string' ? metadata.tableColWidths : metadata.tableColWidths.join(' '))); },
    'table-borders': () => { if (metadata.tableBorders) lines.push('table-borders: ' + metadata.tableBorders); },
    'table-digits': () => { if (metadata.tableDigits !== undefined) lines.push('table-digits: ' + metadata.tableDigits); },
    'table-decimal-mark': () => { if (metadata.tableDecimalMark) lines.push('table-decimal-mark: ' + metadata.tableDecimalMark); },
    'table-digit-grouping': () => { if (metadata.tableDigitGrouping) lines.push('table-digit-grouping: ' + metadata.tableDigitGrouping); },
    'code-background-color': () => { if (metadata.codeBackgroundColor) lines.push('code-background-color: ' + metadata.codeBackgroundColor); },
    'code-background': () => emitters['code-background-color'](),
    'code-font-color': () => { if (metadata.codeFontColor) lines.push('code-font-color: ' + metadata.codeFontColor); },
    'code-color': () => emitters['code-font-color'](),
    'code-block-inset': () => { if (metadata.codeBlockInset !== undefined) lines.push('code-block-inset: ' + metadata.codeBlockInset); },
    'pipe-table-max-line-width': () => { if (metadata.pipeTableMaxLineWidth !== undefined) lines.push('pipe-table-max-line-width: ' + metadata.pipeTableMaxLineWidth); },
    'grid-table-max-line-width': () => { if (metadata.gridTableMaxLineWidth !== undefined) lines.push('grid-table-max-line-width: ' + metadata.gridTableMaxLineWidth); },
    'blockquote-style': () => { if (metadata.blockquoteStyle) lines.push('blockquote-style: ' + metadata.blockquoteStyle); },
    'callout-labels': () => { if (metadata.calloutLabels !== undefined) lines.push('callout-labels: ' + metadata.calloutLabels); },
    'colors': () => { if (metadata.colors) lines.push('colors: ' + metadata.colors); },
    'styles': () => {
      if (!metadata.styles || Object.keys(metadata.styles).length === 0) return;
      lines.push('styles:');
      for (const [name, def] of Object.entries(metadata.styles)) {
        lines.push('  ' + name + ':');
        if (def.font) lines.push('    font: ' + def.font);
        if (def.fontSize !== undefined) lines.push('    font-size: ' + def.fontSize);
        if (def.fontStyle) lines.push('    font-style: ' + def.fontStyle);
        if (def.lineSpacing !== undefined) lines.push('    line-spacing: ' + def.lineSpacing);
        if (def.spacingBefore !== undefined) lines.push('    spacing-before: ' + def.spacingBefore);
        if (def.spacingAfter !== undefined) lines.push('    spacing-after: ' + def.spacingAfter);
        if (def.paragraphIndent !== undefined) lines.push('    paragraph-indent: ' + def.paragraphIndent);
      }
    },
    'breaks': () => { if (metadata.breaks !== undefined) lines.push('breaks: ' + metadata.breaks); },
    'line-spacing': () => { if (metadata.lineSpacing !== undefined) lines.push('line-spacing: ' + metadata.lineSpacing); },
    'paragraph-indent': () => { if (metadata.paragraphIndent !== undefined) lines.push('paragraph-indent: ' + metadata.paragraphIndent); },
    'bibliography-hanging-indent': () => { if (metadata.bibliographyHangingIndent !== undefined) lines.push('bibliography-hanging-indent: ' + metadata.bibliographyHangingIndent); },
    'crossref': () => {
      const crossref = metadata.crossref;
      if (!crossref) return;
      const keys: string[] = [];
      if (crossref.figTitle !== undefined) keys.push('  fig-title: ' + yamlScalarText(crossref.figTitle));
      if (crossref.tblTitle !== undefined) keys.push('  tbl-title: ' + yamlScalarText(crossref.tblTitle));
      if (crossref.titleDelim !== undefined) keys.push('  title-delim: ' + yamlScalarText(crossref.titleDelim));
      if (keys.length === 0) return;
      lines.push('crossref:');
      pushAll(lines, keys);
    },
    'fig-cap-style': () => { if (metadata.figCapStyle) lines.push('fig-cap-style: ' + yamlScalarText(metadata.figCapStyle)); },
    'tbl-cap-style': () => { if (metadata.tblCapStyle) lines.push('tbl-cap-style: ' + yamlScalarText(metadata.tblCapStyle)); },
    'fig-cap-location': () => { if (metadata.figCapLocation) lines.push('fig-cap-location: ' + metadata.figCapLocation); },
    'tbl-cap-location': () => { if (metadata.tblCapLocation) lines.push('tbl-cap-location: ' + metadata.tblCapLocation); },
  };
  return emitters;
}

/** `metadata` with each list of the headings' and the title's settings
 *  as import reads it from Word: without the values at its end that repeat
 *  the one before them, which the rest take anyway, or, of a title of
 *  `titleLines` lines, those of no line. A paper with no title has the
 *  first. */
function settingsAsRead(metadata: Frontmatter, titleLines = Infinity): Frontmatter {
  const short = { ...metadata };
  for (const key of ['headerFont', 'headerFontSize', 'headerFontStyle', 'titleFont', 'titleFontSize', 'titleFontStyle'] as const) {
    const values: Array<string | number> | undefined = metadata[key];
    let end = Math.min(values?.length ?? 0, key.startsWith('title') ? titleLines : Infinity);
    while (end > 1 && values![end - 1] === values![end - 2]) end--;
    if (values && end < values.length) Object.assign(short, { [key]: values.slice(0, end) });
  }
  return short;
}

/** A key's lines as import writes them from `metadata`, or undefined for a
 *  key it writes none for. Each is one line, though a value read from a
 *  .docx, as its author or a style's font, has a line end, which would
 *  start a key of its own, as bibliography, or end the front matter and
 *  put the rest in the body. Its own keys only, as a stored field order can
 *  name __proto__. */
function keyLines(metadata: Frontmatter, key: string): string[] | undefined {
  const lines: string[] = [];
  const emitters = frontmatterEmitters(metadata, lines);
  if (!Object.hasOwn(emitters, key)) return undefined;
  emitters[key]();
  return lines.map(line => line.replace(/[\r\n]+/g, ' '));
}

/** A key's line `now`, as `title: A: B`, with its value in quotes as that of
 *  `written` is, which other YAML readers need around some, or undefined
 *  where that has none */
function inQuotesOf(written: string | undefined, now: string): string | undefined {
  const quote = /^[^\s"':]+:[ \t]+(["']).*\1[ \t]*$/.exec(written ?? '')?.[1], at = now.indexOf(': ') + 2;
  const value = now.slice(at);
  if (!quote || /^["']/.test(value)) return undefined;
  return now.slice(0, at) + (quote === '"' ? JSON.stringify(value) : "'" + value.replace(/'/g, "''") + "'");
}

/**
 * Serialize a Frontmatter object to a YAML frontmatter string.
 * Returns empty string if metadata has no fields. With a layout (see
 * frontmatterLayout), its keys export reads nothing from go back where they
 * were among the keys written from `metadata`, whose order is the
 * layout's, then `fieldOrder`'s for the rest, and a key in neither, as one
 * added in Word, goes after them all.
 */
export function serializeFrontmatter(metadata: Frontmatter, fieldOrder?: string[], layout?: FrontmatterLayout): string {
  const lines: string[] = [];
  // Default emission order (backward compatible)
  const defaultOrder = [
    'title', 'author', 'csl', 'locale', 'zotero-notes', 'notes', 'timezone',
    'bibliography', 'font', 'code-font', 'font-size', 'code-font-size',
    'header-font', 'header-font-size', 'header-font-style',
    'title-font', 'title-font-size', 'title-font-style',
    'table-font', 'table-font-size', 'table-col-widths', 'table-borders',
    'table-digits', 'table-decimal-mark', 'table-digit-grouping',
    'code-background-color', 'code-font-color', 'code-block-inset',
    'pipe-table-max-line-width', 'grid-table-max-line-width',
    'blockquote-style', 'callout-labels', 'colors', 'styles', 'breaks',
    'line-spacing', 'paragraph-indent', 'bibliography-hanging-indent',
    'crossref', 'fig-cap-location', 'tbl-cap-location', 'fig-cap-style', 'tbl-cap-style', 'diagram-font',
  ];

  const aliasToCanonical = KEY_ALIASES;
  const canonicalToAliases: Record<string, string[]> = {};
  for (const [alias, canonical] of Object.entries(aliasToCanonical)) {
    if (!canonicalToAliases[canonical]) canonicalToAliases[canonical] = [];
    canonicalToAliases[canonical].push(alias);
  }

  const order = fieldOrder && fieldOrder.length > 0 ? fieldOrder : defaultOrder;
  const emitted = new Set<string>();

  const runEmitter = (key: string) => { pushAll(lines, keyLines(metadata, key) ?? []); };
  const emit = (key: string) => {
    if (emitted.has(key)) return;
    markEmitted(key);
    runEmitter(key);
  };
  // A key, with its aliases, as written, which goes no more
  function markEmitted(key: string): void {
    emitted.add(key);
    const canonical = Object.hasOwn(aliasToCanonical, key) ? aliasToCanonical[key] : undefined;
    if (canonical) {
      emitted.add(canonical);
      const siblingAliases = canonicalToAliases[canonical];
      if (siblingAliases) for (const a of siblingAliases) emitted.add(a);
    }
    const aliases = Object.hasOwn(canonicalToAliases, key) ? canonicalToAliases[key] : undefined;
    if (aliases) for (const a of aliases) emitted.add(a);
  }
  // The keys export read nothing from, as written, each after the keys
  // before it in the Markdown that are written here and before those after
  // it. One that's first goes without the blank lines it starts with,
  // which would make the opening --- a rule.
  for (const item of layout ?? []) {
    if (typeof item === 'string') {
      emit(item);
      continue;
    }
    if ('as' in item) {
      if (!READ_KEYS.has(item.as) || emitted.has(item.as)) continue;
      const written = item.text.split('\n');
      const now = keyLines(metadata, item.as);
      markEmitted(item.as);
      if (item.implied && !now?.length || now?.join('\n') === keyLines(settingsAsRead(readFrontmatterLines(written, []).metadata, metadata.title?.length || 1), item.as)?.join('\n')) pushAll(lines, written);
      else {
        // With the comments before it, and in the quotes it had
        const start = written.findIndex(line => !isBlankLine(line) && line[0] !== '#');
        const quoted = now?.length === 1 ? inQuotesOf(written[start], now[0]) : undefined;
        const same = quoted !== undefined && keyLines(settingsAsRead(readFrontmatterLines([quoted], []).metadata, metadata.title?.length || 1), item.as)?.join('\n') === now![0];
        pushAll(lines, [...written.slice(0, start), ...same ? [quoted] : now ?? []]);
      }
      continue;
    }
    // A key held as written, which import writes in place of its value
    if (typeof item.key === 'string' && READ_KEYS.has(item.key)) markEmitted(item.key);
    const held = item.text.split('\n');
    let start = 0;
    if (lines.length === 0) while (start < held.length && isBlankLine(held[start])) start++;
    pushAll(lines, held.slice(start));
  }
  for (const key of order) emit(key);

  // Emit any remaining fields not in the provided order
  for (const key of defaultOrder) {
    if (emitted.has(key)) continue;
    emitted.add(key);
    runEmitter(key);
  }

  if (lines.length === 0) return '';
  return '---\n' + lines.join('\n') + '\n---\n';
}

/** Ensure a bibliography path ends with .bib */
export function normalizeBibPath(p: string): string {
  if (!p) return p;
  return p.endsWith('.bib') ? p : p + '.bib';
}
