// Figure and table captions, in Quarto's syntax, which export, import and
// the preview read alike: an image alone in its paragraph, with a `fig-`
// label in the attribute block after it, as `![Caption](img.png){#fig-x}`,
// is a figure, and a paragraph right after a table that starts with `: `
// and ends with a `tbl-` label, as `: Caption {#tbl-x}`, is the table's
// caption. Each is numbered in document order, figures and tables apart
// and each local number pattern in its own series (see CaptionNumbering),
// and Word gets its caption in Caption or a named style, with "Figure " or
// "Table " and a SEQ field, in a bookmark a cross-reference can point at
// (see captionXml in md-to-docx.ts and readCaptions in converter.ts).
//
// A `{#fig-…}` or `{#tbl-…}` is a caption's label, never a comment's range
// start, as Quarto reserves the two prefixes. Export, the preview, the
// grammar and navigation read it so; a {/fig-…} still ends a range, and a
// body {#fig-…>>…<<} is still a comment's.

import { decodeHtmlCharacterReferences } from './html-entities';
import type { Frontmatter } from './frontmatter';
import type { Token } from './markdown';

/** Whether `id`, the ID in a `{#id}`, is a caption's label, `fig-` or `tbl-`
 *  and more, which is no comment's range start */
export function isCaptionLabelId(id: string): boolean {
  return id.length > 4 && (id.startsWith('fig-') || id.startsWith('tbl-'));
}

/** A figure's label as Quarto writes one: `fig-` and the characters of a
 *  comment's ID */
export const FIGURE_LABEL_RE = /^fig-[A-Za-z0-9_-]+$/;

/** A table's label, as a figure's but `tbl-` */
export const TABLE_LABEL_RE = /^tbl-[A-Za-z0-9_-]+$/;

/** A caption's reference key and its optional local numbering pattern. */
export interface CaptionLabel {
  label: string;
  number?: string;
}

/** What a table's caption is in a paragraph's text, `content`, as
 *  markdown-it has it, trimmed: its label, and how many characters it
 *  starts with that are no text of the caption's, the `:` and the
 *  whitespace after it, as `: ` in `: Caption {#tbl-x}`, which ends with
 *  the label. A space written as `&#32;` after them is the caption's.
 *  Undefined where the text isn't so; the label must still be the
 *  paragraph's last token (see tableCaptionOf in md-to-docx.ts). */
export function tableCaptionSource(content: string): CaptionLabel & { lead: number } | undefined {
  const lead = /^:[ \t]+/.exec(content);
  if (!lead || !content.endsWith('}')) return;
  const at = content.lastIndexOf('{#');
  if (at < 0) return;
  const label = content.slice(at + 2, -1);
  if (TABLE_LABEL_RE.test(label)) return { label, lead: lead[0].length };
  // Only number= extends a table's label. Other braces stay ordinary text.
  if (!label.startsWith('tbl-') || /[{}\r\n]/.test(label)) return;
  const block = parseAttributeBlock('#' + label);
  if (!block?.id || !TABLE_LABEL_RE.test(block.id) || block.classes.length
    || block.attributes.length !== 1 || block.attributes[0][0] !== 'number') return;
  return { label: block.id, lead: lead[0].length, number: block.attributes[0][1] };
}

/** An attribute block's attributes, as Pandoc writes them after an image:
 *  `#id`, `.class`, `key=value` and `key="value"`, in order */
export interface AttributeBlock {
  id?: string;
  classes: string[];
  attributes: Array<[string, string]>;
}

/** The text inside an attribute block's braces, `inner`, without its #id and
 *  its attributes `names`, the rest as written */
export function withoutAttributes(inner: string, names: readonly string[]): string {
  const kept: string[] = [];
  parseAttributeBlock(inner, (written, name) => { if (name !== '#' && !names.includes(name)) kept.push(written); });
  return kept.join(' ');
}

/**
 * The attributes in `inner`, the text inside an attribute block's braces,
 * as `#fig-x width=640 fig-alt="A \"map\""`, or undefined where it reads as
 * none: a value in quotes takes a backslash's escape of the character after
 * it, and its character references are read, so `&#10;` is a line end and
 * `&#125;` a }, which import writes for those. A bare value goes to the
 * next whitespace. A second `#id` is undefined, as Pandoc reads none.
 * `onEach` gets each as written, with its name, or its # or its dot.
 */
export function parseAttributeBlock(inner: string, onEach?: (written: string, name: string) => void): AttributeBlock | undefined {
  const block: AttributeBlock = { classes: [], attributes: [] };
  let at = 0;
  const skipSpace = () => { while (at < inner.length && /\s/.test(inner[at])) at++; };
  skipSpace();
  while (at < inner.length) {
    const ch = inner[at], from = at;
    let read = ch;
    if (ch === '#' || ch === '.') {
      let end = at + 1;
      while (end < inner.length && !/\s/.test(inner[end])) end++;
      const name = inner.slice(at + 1, end);
      if (!name) return undefined;
      if (ch === '#') {
        if (block.id !== undefined) return undefined;
        block.id = name;
      } else {
        block.classes.push(name);
      }
      at = end;
    } else {
      const key = /^[A-Za-z_][A-Za-z0-9_:.-]*=/.exec(inner.slice(at));
      if (!key) return undefined;
      at += key[0].length;
      let value = '';
      if (inner[at] === '"') {
        at++;
        let closed = false;
        while (at < inner.length) {
          const c = inner[at];
          if (c === '\\' && at + 1 < inner.length) {
            value += inner[at + 1];
            at += 2;
          } else if (c === '"') {
            at++;
            closed = true;
            break;
          } else {
            value += c;
            at++;
          }
        }
        if (!closed) return undefined;
        value = decodeHtmlCharacterReferences(value);
      } else {
        const start = at;
        while (at < inner.length && !/\s/.test(inner[at])) at++;
        value = inner.slice(start, at);
      }
      block.attributes.push([read = key[0].slice(0, -1), value]);
    }
    if (at < inner.length && !/\s/.test(inner[at])) return undefined;
    onEach?.(inner.slice(from, at), read);
    skipSpace();
  }
  return block;
}

/** The value of attribute `name` in `block`, the last one written */
export function attributeValue(block: AttributeBlock, name: string): string | undefined {
  let value: string | undefined;
  for (const [key, written] of block.attributes) if (key === name) value = written;
  return value;
}

/** Default description of a cited figure. Its adjacent caption already
 *  reads the citations aloud. Drop those tokens, including the extra
 *  space left before punctuation or between words. Leave other images
 *  to their usual alt-text reader. `contentOf` gives a token's text, where
 *  it isn't its content, as a value's shortcode. */
export function citedFigureAlt(children: Token[], contentOf = (child: Token) => child.content): string | undefined {
  const citation = (child: Token) => child.type === 'citation' || child.type === 'manuscript_citation';
  if (!children.some(citation)) return undefined;
  const parts: string[] = [];
  let gap = false;
  for (const child of children) {
    if (citation(child)) {
      gap = true;
      continue;
    }
    const part = child.type === 'softbreak' ? ' ' : child.type === 'hardbreak' ? '\n' : contentOf(child);
    if (!part) continue;
    if (gap && parts.length && /^[\s.,;:!?]/.test(part)) parts[parts.length - 1] = parts[parts.length - 1].trimEnd();
    parts.push(part);
    gap = false;
  }
  return parts.join('').trim();
}

/** A figure's attribute block, after its image, as `{#fig-map width=640}` */
export interface FigureAttributes extends CaptionLabel {
  block: AttributeBlock;
  /** The block as written, inside its braces */
  written: string;
  /** Where it ends in the text, past its } */
  end: number;
}

/**
 * The figure's attribute block at `pos` in `src`, before `max`: `{#fig-`,
 * then the text to the first }, with no { or line end in it, which
 * parseAttributeBlock reads, with a figure's label as its ID. A } or { in
 * a value in quotes is written as a reference, as `&#125;`. `next` finds
 * the next of a character at or after an index (see nextIndexFinder),
 * which keeps the search for each image's block from going over the text
 * after it again.
 */
export function figureAttributesAt(src: string, pos: number, max: number, next: (ch: string, from: number) => number): FigureAttributes | undefined {
  if (!src.startsWith('{#fig-', pos)) return undefined;
  const close = next('}', pos);
  if (close < 0 || close >= max) return undefined;
  const open = next('{', pos + 1);
  const lineEnd = next('\n', pos);
  if (open >= 0 && open < close || lineEnd >= 0 && lineEnd < close) return undefined;
  const written = src.slice(pos + 1, close);
  const block = parseAttributeBlock(written);
  if (!block?.id || !FIGURE_LABEL_RE.test(block.id)) return undefined;
  return { label: block.id, number: attributeValue(block, 'number'), block, written, end: close + 1 };
}

/**
 * A finder of the next of a character in `src` at or after an index, which
 * keeps the last it found of each character, so that over calls whose
 * indices only grow, as a parse's from the start of its text to the end,
 * it reads the text once for each character.
 */
export function nextIndexFinder(src: string): (ch: string, from: number) => number {
  const found = new Map<string, [number, number]>();
  return (ch, from) => {
    const last = found.get(ch);
    if (last && from >= last[0] && (last[1] < 0 || from <= last[1])) return last[1];
    const at = src.indexOf(ch, from);
    found.set(ch, [from, at]);
    return at;
  };
}

/** `value` as an attribute's value in quotes that parseAttributeBlock reads
 *  back as it is: a \ and a " escaped, and a line end, an &, a { and a }
 *  as character references, so the block stays on its line and ends at its
 *  } (see figureAttributesAt) */
export function quotedAttributeValue(value: string): string {
  return '"' + value.replace(/[\\"&\n\r{}]/g, c =>
    c === '\\' ? '\\\\' : c === '"' ? '\\"' : c === '&' ? '&amp;' : c === '\n' ? '&#10;' : c === '\r' ? '&#13;' : c === '{' ? '&#123;' : '&#125;') + '"';
}

/** What a Word caption's paragraph has of its label (see
 *  captionParagraphOf in converter.ts) */
export interface CaptionParagraph {
  /** Its SEQ field's identifier, as Figure, which numbers its series */
  identifier: string;
  /** Its text before the field, as `Figure ` */
  before: string;
  /** The field's result, its number as Word last updated it */
  result: string;
  /** A SEQ \r switch fixes this number even when Word updates its fields. */
  reset?: number;
  /** Zotero fields after the number, each of which must yield a citation */
  citations: number;
  /** The names of the bookmarks that start in it */
  bookmarks: string[];
}

/** A local option stored by bookmark. A SEQ renamed in Word may now
 *  belong to a different series even if its visible title is unchanged. */
export interface StoredCaptionNumber {
  identifier: string;
  number: string;
}

/** Where a figure's or a table's caption goes, as Quarto's
 *  fig-cap-location and tbl-cap-location say */
export type CaptionLocation = 'top' | 'bottom';

/** The words and separator a caption shows, from the frontmatter's Quarto
 *  keys: `crossref`'s fig-title, tbl-title and title-delim, and
 *  fig-cap-location and tbl-cap-location. A figure's caption goes below it
 *  by default, and a table's above it, as in Quarto and Word. */
export interface CaptionOptions {
  figTitle: string;
  tblTitle: string;
  titleDelim: string;
  figCapStyle?: string;
  tblCapStyle?: string;
  figCapLocation: CaptionLocation;
  tblCapLocation: CaptionLocation;
}

export const DEFAULT_CAPTION_OPTIONS: Readonly<CaptionOptions> = { figTitle: 'Figure', tblTitle: 'Table', titleDelim: ':', figCapLocation: 'bottom', tblCapLocation: 'top' };

/** The caption options the frontmatter `fm` sets, Quarto's defaults for
 *  the rest */
export function captionOptions(fm: Frontmatter | undefined): CaptionOptions {
  // A misspelled explicit name falls back to Word's Caption style, never
  // to another custom style. Resolve once per document, including in preview.
  const defined = (name: string) => fm?.styles && Object.hasOwn(fm.styles, name) ? name : undefined;
  return {
    figCapStyle: fm?.figCapStyle ? defined(fm.figCapStyle) : defined('figure-caption') ?? defined('figured-caption'),
    tblCapStyle: fm?.tblCapStyle ? defined(fm.tblCapStyle) : defined('table-caption'),
    figTitle: fm?.crossref?.figTitle ?? DEFAULT_CAPTION_OPTIONS.figTitle,
    tblTitle: fm?.crossref?.tblTitle ?? DEFAULT_CAPTION_OPTIONS.tblTitle,
    titleDelim: fm?.crossref?.titleDelim ?? DEFAULT_CAPTION_OPTIONS.titleDelim,
    figCapLocation: fm?.figCapLocation ?? DEFAULT_CAPTION_OPTIONS.figCapLocation,
    tblCapLocation: fm?.tblCapLocation ?? DEFAULT_CAPTION_OPTIONS.tblCapLocation,
  };
}

/** What follows a caption's number before its text: the delimiter, and a
 *  space, but where the delimiter ends in whitespace, as a tab, which is
 *  its own; nothing where the caption has no text. Quarto puts a space
 *  after the delimiter in every case. */
export function captionSeparator(titleDelim: string, hasText: boolean): string {
  if (!hasText) return '';
  return /\s$/.test(titleDelim) ? titleDelim : titleDelim + ' ';
}

/** Whether `text`, of a caption's, is text it shows after its number,
 *  which takes the delimiter before it: text with more than whitespace in
 *  it, as export, import and the preview read it alike, so that a caption
 *  of spaces alone, as `![ ](map.png){#fig-x}`'s, takes none. An equation
 *  is text too. */
export function isCaptionText(text: string): boolean {
  return /\S/.test(text);
}

/**
 * The delimiter whose separator (see captionSeparator) is `separator`, the
 * text between a caption's number and its text in Word, or undefined where
 * none is: where the separator doesn't end in whitespace, or ends in two
 * spaces read as one plus a space. A space alone is the empty delimiter.
 */
export function delimiterOfSeparator(separator: string): string | undefined {
  if (!/\s$/.test(separator)) return undefined;
  const withoutSpace = separator.endsWith(' ') ? separator.slice(0, -1) : undefined;
  if (withoutSpace !== undefined && !/\s$/.test(withoutSpace)) return withoutSpace;
  return separator;
}

/** The separator between a Word caption's number and its text, at the
 *  start of `rest`: whitespace, a mark of punctuation Word captions use,
 *  and a space or a tab, as `. `, `: ` or ` – `. Whitespace after that is
 *  the text's, as a caption's that starts with a space. */
export function captionSeparatorAt(rest: string): string {
  return /^[ \t]*[.:;,|\u2013\u2014-]?[ \t]?/.exec(rest)![0];
}

// SEQ and bookmark names fit 40 characters. Truncation (including for a
// suffix) must not leave half of a letter outside the BMP.
const WORD_NAME_MAX = 40;
function wordNamePrefix(name: string, length: number): string {
  return name.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');
}

/** The SEQ field identifier of a caption whose title is `title`, as Word's
 *  Insert Caption names one: its letters, digits and underscores, a space
 *  as an underscore, and Figure where it has none to start with */
export function seqIdentifier(title: string, fallback = 'Figure'): string {
  const identifier = title.trim().replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_]/gu, '');
  return /^\p{L}/u.test(identifier) ? wordNamePrefix(identifier, WORD_NAME_MAX) : fallback;
}

/** The SEQ field identifiers of figures' captions and tables', from their
 *  titles (see seqIdentifier), each other than the other's, as Word numbers
 *  the fields of an identifier as one series, so tables don't number on
 *  from the figures: where the titles give one identifier, as `Exhibit`
 *  and `Exhibit` or `Fig.` and `Fig`, whatever their case, the tables' is
 *  `Table`, or `Tbl` where that's the figures'. Import reads a series by
 *  its identifier and its captions' title, which each still shows */
export function seqIdentifiers(figTitle: string, tblTitle: string): { figure: string; table: string } {
  const figure = seqIdentifier(figTitle, 'Figure');
  const table = seqIdentifier(tblTitle, 'Table');
  if (figure.toLowerCase() !== table.toLowerCase()) return { figure, table };
  return { figure, table: figure.toLowerCase() === 'table' ? 'Tbl' : 'Table' };
}

/** A local `number` is the label as it should look, with # for the next
 *  number or digits to set it. "Diagram #" replaces the title, "A#" and
 *  "A2" keep it. Bound the text repeated at each reference as we do for
 *  caption titles in frontmatter. Only the decimal goes into a switch. */
export function captionNumber(value: string, defaultTitle: string): { before: string; reset?: number } | undefined {
  if (value.length > 64) return;
  const space = value.lastIndexOf(' ');
  const title = space < 0 ? defaultTitle : value.slice(0, space);
  if (space >= 0 && (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .&'’()-]*$/u.test(title) || title.endsWith(' '))) return;
  const match = /^(\p{L}*)(#|[1-9]\d{0,8})$/u.exec(value.slice(space + 1));
  if (!match) return;
  return { before: title + ' ' + match[1], reset: match[2] === '#' ? undefined : Number(match[2]) };
}

/** One counter per kind and exact text before the field. Reserve both
 *  default Word names up front, even when the first caption is local.
 *  Word compares identifiers case-insensitively and seqIdentifier strips
 *  punctuation, so distinct series can need a suffix. */
export class CaptionNumbering {
  private readonly series = new Map<string, { identifier: string; last: number }>();
  private readonly taken = new Set<string>();
  readonly kinds = new Set<'figure' | 'table'>();

  constructor(private readonly options: CaptionOptions) {
    const ids = seqIdentifiers(options.figTitle, options.tblTitle);
    this.series.set('figure:' + options.figTitle + ' ', { identifier: ids.figure, last: 0 });
    this.series.set('table:' + options.tblTitle + ' ', { identifier: ids.table, last: 0 });
    for (const id of Object.values(ids)) this.taken.add(id.toLowerCase());
  }

  next(kind: 'figure' | 'table', value?: string) {
    this.kinds.add(kind);
    const title = kind === 'figure' ? this.options.figTitle : this.options.tblTitle;
    const local = value === undefined ? undefined : captionNumber(value, title);
    const before = local?.before ?? title + ' ';
    const key = kind + ':' + before;
    let series = this.series.get(key);
    if (!series) {
      series = { identifier: uniqueWordName(seqIdentifier(before), this.taken), last: 0 };
      this.series.set(key, series);
    }
    series.last = local?.reset ?? series.last + 1;
    return { before, number: series.last, text: before + series.last, identifier: series.identifier, reset: local?.reset, format: local && value };
  }
}

/**
 * A caption's bookmark, as Word can name one, for the label `label`: the
 * label with each character but a letter, a digit or an underscore as an
 * underscore, as `fig_map` for `fig-map`, cut to 40 characters, and, where
 * it's a name in `taken`, the names in lower case of the bookmarks before,
 * as Word compares them, with `_2`, `_3` and so on after it, cut to fit,
 * which then goes in `taken`.
 */
export function captionBookmarkName(label: string, taken: Set<string>): string {
  return uniqueWordName(label.replace(/[^A-Za-z0-9_]/g, '_').slice(0, WORD_NAME_MAX), taken);
}

/** Bookmarks and SEQ names have the same length and case constraints. */
function uniqueWordName(base: string, taken: Set<string>): string {
  let name = base;
  if (taken.has(base.toLowerCase())) {
    // The suffix to try first, past those taken already, for each prefix a
    // suffix of each width is put after, as names are only added: trying
    // each from _2 for each of n captions of one label, or of labels alike
    // but past where a suffix cuts them, took n² / 2 tries
    let next = nextSuffixes.get(taken);
    if (!next) nextSuffixes.set(taken, next = new Map());
    for (let n = 2; ; n++) {
      const width = String(n).length + 1;
      const prefix = wordNamePrefix(base, WORD_NAME_MAX - width);
      const key = width + ':' + prefix.toLowerCase();
      const known = next.get(key);
      // Past those, at this width, unless they are wider
      if (known !== undefined && known > n) {
        if (String(known).length + 1 !== width) { n = 10 ** (width - 1) - 1; continue; }
        n = known;
      }
      name = prefix + '_' + n;
      next.set(key, n + 1);
      if (!taken.has(name.toLowerCase())) break;
    }
  }
  taken.add(name.toLowerCase());
  return name;
}

/** For each set of taken names, the suffix captionBookmarkName tries
 *  first for each width of suffix and prefix before it, in lower case */
const nextSuffixes = new WeakMap<Set<string>, Map<string, number>>();

/** The label a bookmark export named (see captionBookmarkName) stands for,
 *  of a figure's or a table's, where it's the label as written, but its
 *  hyphens: `fig_` or `tbl_` and the rest with each underscore a hyphen.
 *  Export keeps the others' labels in a custom property. */
export function labelOfBookmark(name: string): string | undefined {
  return /^(?:fig|tbl)_[A-Za-z0-9_]+$/.test(name) ? name.slice(0, 3) + '-' + name.slice(4).replace(/_/g, '-') : undefined;
}

/**
 * A label for a figure or a table whose Word caption has none of export's,
 * from the caption's first words, `text`: `prefix`, `fig` or `tbl`, a
 * hyphen and the words, without accents, in lower case, their letters and
 * digits joined by hyphens, as many as fit in 30 characters, at least one,
 * and at most five, as `fig-child-penalties-by-region`. With no letter or
 * digit to take, it's the prefix, a hyphen and the caption's number.
 */
export function captionSlug(text: string, number: number, prefix: 'fig' | 'tbl' = 'fig'): string {
  const words = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  let slug = '';
  for (const word of words.slice(0, 5)) {
    const next = slug ? slug + '-' + word : word.slice(0, 30);
    if (next.length > 30) break;
    slug = next;
  }
  return prefix + '-' + (slug || String(number));
}

/** An XML instruction's text with its references read */
function xmlText(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([0-9A-Fa-f]+)|(amp|lt|gt|quot|apos));/g, (match, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name) return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name]!;
    const code = decimal !== undefined ? Number(decimal) : parseInt(hex!, 16);
    return code <= 0x10FFFF ? String.fromCodePoint(code) : match;
  });
}

/**
 * Counts each SEQ field of the XML of a part, `xml`, by its identifier, in
 * `counts`: each complex field's, whose instruction its w:instrText or
 * w:delInstrText elements hold to its separate or end, a field nested in
 * it apart, and each w:fldSimple's. Word numbers each, wherever it is, as
 * in a table, a text box or a tracked deletion. It reads the XML once.
 */
export function countSeqFields(xml: string, counts: Map<string, number>): void {
  const count = (instruction: string) => {
    const identifier = /^\s*SEQ\s+([^\s\\"]+)/i.exec(xmlText(instruction))?.[1];
    if (identifier) counts.set(identifier, (counts.get(identifier) ?? 0) + 1);
  };
  // The instructions of the complex fields open, each undefined once read
  const open: Array<string | undefined> = [];
  const FIELD_PART = /<w:fldChar\b([^>]*)>|<w:(?:del)?instrText\b[^>]*?(?:\/>|>([^<]*)<\/w:(?:del)?instrText>)|<w:fldSimple\b([^>]*)>/g;
  for (const match of xml.matchAll(FIELD_PART)) {
    if (match[1] !== undefined) {
      const type = /\bw:fldCharType\s*=\s*["']([a-z]+)["']/.exec(match[1])?.[1];
      if (type === 'begin') {
        open.push('');
      } else if ((type === 'separate' || type === 'end') && open.length > 0) {
        const instruction = open[open.length - 1];
        if (instruction !== undefined) count(instruction);
        if (type === 'end') open.pop();
        else open[open.length - 1] = undefined;
      }
    } else if (match[3] !== undefined) {
      const instruction = /\bw:instr\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(match[3]);
      if (instruction) count(instruction[1] ?? instruction[2]);
    } else if (match[2] !== undefined && open.length > 0 && open[open.length - 1] !== undefined) {
      open[open.length - 1] += match[2];
    }
  }
}

