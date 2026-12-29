// How a paper's Markdown lays out its blocks, which Word has no place for:
// the blank lines before each, its markers and indents, and how its lines
// end. Word holds the text, and import writes it with a layout of its own,
// so export marks each block the paper lays out otherwise, and import lays
// it out as marked. The mark is a hidden bookmark at the start of the
// block's paragraph, so it goes wherever Word's edits move the paragraph,
// and what it says is in a custom property, once for all the blocks laid out
// alike. It holds no text of the paper's. An equation, citation, link or
// image that Word holds in a form of its own has such a mark before it too,
// with how the paper writes it, which import writes while that still reads
// as what Word has.
import { pushAll } from './arrays';
import { keepParagraphEdgeWhitespace } from './html-entities';
import { getDisplayWidth, readGridTableCells } from './grid-table-preprocess';
import { findMatchingClose } from './critic-markup';
import { compareNoteLabels, holdsOnlyCommentBodies, type LinkDefinitionLines, type MdRun, type MdToken } from './md-to-docx-parse';
import { breaksAsWritten, breakWriter, isBreaks } from './break-forms';
import { codeForms, type CodeForms, codeWriter, isCodeForms } from './code-forms';
import { adjoins, type BlockKind, codeBlockMarkdown, inlineCodeMarkdown } from './converter';
import { emphasisForms, type EmphasisForms, emphasisWriter, isEmphasisForms, usualEmphasis, type UsualEmphasis } from './emphasis-forms';
import { asComment } from './embed-preprocess';
import { includeShortcode } from './inline-syntax';
import { toGfmAlertMarker } from './gfm';
import { readWithDefinitions } from './inline-reading';
import { withReferencesByText } from './link-forms';
import { normalizeReference } from './markdown/text';
import { type FileForm, isFileForm } from './newlines';
import { cellHtmlOf, isPlainCell, type HtmlLayout, htmlLayoutOf, isHtmlLayout } from './html-table-layout';
import { bracedHighlights, highlightWriter, isBracedHighlights } from './highlight-forms';
import { characterWriter, isWrittenCharacters, writtenCharacters, type WrittenCharacters } from './written-characters';

/** How a block is laid out, where that isn't how import would */
export interface BlockLayout {
  /** The lines between the block before it and its own, each with its line
   *  end (see gapOf), or null where it starts on that block's line, as an
   *  item's sublist does in - 1. a. The lines between a note's label and
   *  its first block, or null where that starts on the label's line and
   *  ends on another. */
  above?: string | null;
  /** What it's right under, with no blank line, where import would put one,
   *  as Markdown reads the two apart only in some places */
  under?: BlockKind;
  /** A table's directives where comments are between them and it, with the
   *  lines before the first, and how many are */
  hoisted?: [lines: string, comments: number];
  /** An alert's marker as it's written, with what its line has before it and
   *  up to its text */
  alert?: string;
  /** The lines after it up to the end of the last block in its list item or
   *  quote that Word doesn't show, as code in a list item, which only the
   *  Markdown has */
  below?: string;
  /** How code is fenced, where that isn't as import would, or code in a
   *  quote, which Word has as the quote's text */
  fence?: Fence;
  /** What its first line starts with, up to its text. A list item's number
   *  is # where it's the next in its list. A heading's marker is in a
   *  tracked change where that's a change of its own. */
  first?: string;
  /** What a list item with nothing Word shows has on its marker's line, as
   *  a fence, which only the Markdown has */
  hidden?: string;
  /** What is between the text of each of its lines and the next: spaces or
   *  a backslash before the line end, and the indent or markers after it */
  joins?: string[];
  /** What comes after its text: spaces, a heading's closing #s, or the
   *  underline that makes its text a heading, with the line end before it */
  after?: string;
  /** The change its text starts with opens at the end of the line before
   *  the blank ones above it, as in {--, a blank line and a--}, after these
   *  spaces */
  opensAbove?: string;
  /** The change its text ends with closes on the line after it */
  closesBelow?: true;
  /** The change it starts with is the one the block before it ends with,
   *  which goes on over this many line ends, where Word has it as two */
  goesOn?: number;
  /** What is between its text and that of the block before it, where a
   *  tracked line end is, which a change goes over: the spaces before it,
   *  the blank lines, and what its line starts with. A carriage return is
   *  where the change opens, with spaces before that. */
  seam?: string;
  /** The comments whose text goes on the lines after it, by ID, where
   *  they aren't those that end in it, in turn */
  comments?: string[];
  /** A table's directives, or a paragraph's of its indent, and the lines
   *  between them and up to it, where those aren't one right after another */
  directives?: string;
  /** The fences of its style's block are on its line */
  inline?: true;
  /** The section or the style's block it ends isn't closed in the paper,
   *  which the next one or the paper's end does */
  open?: true;
  /** How a pipe table's lines are written */
  table?: PipeLayout;
  /** How an HTML table's tags are written */
  html?: HtmlLayout;
  /** The characters of its text written with a backslash, or as references */
  characters?: WrittenCharacters;
  /** Its emphasis in another form than most of the paper's */
  emphasis?: EmphasisForms;
  /** Its code in another form than import's */
  code?: CodeForms;
  /** What each of its line breaks in a line is, as <br/>, where one isn't
   *  <br> */
  breaks?: string[];
  /** Which of its highlights with no comment are in braces */
  highlights?: number[];
  /** A table's caption's, which is a paragraph after it */
  caption?: BlockLayout;
}

/** How a block of code is fenced: the line before it up to its language, or
 *  none for code that's only indented, the line after it, or none where the
 *  file ends first, and what each of its lines starts with, and each blank
 *  one. `empty` code has no line, where Word has one of nothing. */
export interface Fence { open: string | null; close: string | null; indent?: string; blank?: string; empty?: true }

/** Code in `language` as `fence` has it, or undefined where that doesn't
 *  hold it */
export function fencedCode(code: readonly string[], language: string, { open, close, indent = '', blank = '', empty }: Fence): string | undefined {
  const lines = empty && code.join('') === '' && code.length === 1 ? [] : code.map(line => line ? indent + line : blank);
  if (open === null) {
    return language || !code[0]?.trim() || !code[code.length - 1].trim() || !/^(?: {4}|\t)/.test(indent) ? undefined : lines.join('\n');
  }
  const [, ticks] = /^[ \t>]*(`{3,}|~{3,})/.exec(open) ?? [];
  if (!ticks || ticks[0] === '`' && language.includes('`') || language.startsWith(ticks[0]) && open.endsWith(ticks)) return undefined;
  const closes = new RegExp('^ {0,3}' + ticks[0] + '{' + ticks.length + ',}[ \\t]*$');
  if (code.some(line => closes.test(line)) || close !== null && !closes.test(close.replace(/^[ \t>]*/, ''))) return undefined;
  return [open + language, ...lines, ...close === null ? [] : [close]].join('\n');
}

/** How the code on `lines`, `code` in `language`, is fenced, where that isn't
 *  as `usual`, or undefined too where this doesn't hold how */
function fenceOf(lines: readonly string[], code: readonly string[], language: string, usual: string): Fence | undefined {
  const source = lines.join('\n');
  if (source === usual) return undefined;
  const opener = /^[ \t>]*(?:`{3,}|~{3,})[ \t]*/.exec(lines[0]);
  const text = code.findIndex(line => line !== ''), blankLine = code.indexOf('');
  if (opener && code.length === 1 && !code[0] && lines.length < 3) {
    const fence: Fence = { open: opener[0], close: lines[1] ?? null, empty: true };
    if (fencedCode(code, language, fence) === source) return fence;
  }
  // Code that's only indented can start with what would be a fence
  for (const open of opener ? [opener[0], null] : [null]) {
    const body = open !== null ? lines.slice(1) : lines, inside = body.slice(0, code.length);
    const fence: Fence = {
      open, close: open !== null ? body[code.length] ?? null : null,
      ...text !== -1 && inside[text]?.endsWith(code[text]) ? { indent: inside[text].slice(0, inside[text].length - code[text].length) } : {},
      ...blankLine !== -1 ? { blank: inside[blankLine] } : {},
    };
    if (!fence.indent) delete fence.indent;
    if (!fence.blank) delete fence.blank;
    if (fencedCode(code, language, fence) === source) return fence;
  }
  return undefined;
}

/** How a pipe table is laid out */
export interface PipeLayout {
  /** The line under its header, of dashes */
  rule: string;
  /** Its cells are padded to the width of the dashes under the header, not
   *  by a space on each side */
  wide?: true;
  /** The spaces on each side of a cell with others, by its row and column,
   *  how many, or as they are where some are others, as tabs */
  pads?: Record<string, [number | string, number | string]>;
  /** The spaces and tabs after a line, by its place in the table */
  tails?: Record<string, string>;
  /** Which end of each line has no |: its start, 1, its end, 2, or both, 3 */
  bare?: number;
  /** How many cells a row is written with, where that's fewer than its
   *  header's, by the row */
  counts?: Record<string, number>;
  /** What each row has past its header's cells, which Word hasn't, by the row */
  past?: Record<string, string>;
}

/** The layouts of a document: each block's, by its number in its mark, and
 *  what isn't one block's */
export interface DocumentLayout {
  blocks: BlockLayout[];
  /** The marker of most of its bullets, which one new in Word takes too */
  bullet?: '*' | '+';
  /** What ends numbers in most of its lists */
  delimiter?: ')';
  /** The lines after its last block, where that isn't one line end after
   *  its notes in import's order */
  end?: string;
  /** The form of most of its emphasis */
  emphasis?: UsualEmphasis;
  /** The lines of a change over more than one paragraph have no backslash
   *  before what would start a heading, a list or a quote elsewhere */
  bareChanges?: true;
  /** The dates of comments and changes that aren't written to the minute in
   *  the paper's timezone, each by Word's */
  dates?: Record<string, string>;
  /** How its comments are written, each by the ID of its paragraph in Word's
   *  comments: what is before each reply and after the last, by its number
   *  in `gaps`, most of theirs first, or -1 with none, whether it has an ID,
   *  and its text goes after the paragraph, whether it's around its text's
   *  emphasis and not in it, 1, in a change it's on all of, 2, or both, and
   *  its ID, as Word numbers its comments again once there's another */
  comments?: { gaps: string[][]; of: Record<string, CommentForm> };
  /** What its file has that its text lacks: a byte order mark, and the line
   *  ends Windows writes on every line, on its sections' too */
  file?: FileForm;
  /** Changes in it are credited, so one from Word is too */
  credits?: true;
  /** The include shortcodes Word has as comments, in turn */
  shortcodes?: string[];
  /** Equations, citations, links and images as the paper writes them, where
   *  import would write what Word holds of one otherwise, each by its number
   *  in the mark before it */
  written?: string[];
}

export type CommentForm = [gaps: number, byId: 0 | 1, around?: number, id?: string];

// A change over more than one paragraph, and where a line of one, which
// starts no block, starts as one, with a backslash or without
const CHANGE_OF_PARAGRAPHS = /\{(\+\+|--|~~)(?:(?!\1\})[^])*?\n[ \t]*\n(?:(?!\1\})[^])*\1\}/g;
const LINE_AS_BLOCK = /((?:^|\n)[ \t]*(?:\{(?:\+\+|--|~~))?(?:\d{1,9})?)(\\?)((?:#{1,6}|[-+*]|[.)])[ \t]|>)/g;
const isBlockStart = (before: string, mark: string): boolean => /\d$/.test(before) === /^[.)]/.test(mark);

/** Whether the lines of the paper's changes over more than one paragraph
 *  that start as a block have no backslash, most of them */
function hasBareChanges(markdown: string): boolean {
  let bare = 0;
  for (const [change] of markdown.matchAll(CHANGE_OF_PARAGRAPHS)) {
    for (const [, before, backslash, mark] of change.matchAll(LINE_AS_BLOCK)) if (isBlockStart(before, mark)) bare += backslash ? -1 : 1;
  }
  return bare > 0;
}

/** `markdown` with no backslash before what starts those lines */
export const withBareChanges = (markdown: string): string => markdown.replace(CHANGE_OF_PARAGRAPHS, change => change.replace(LINE_AS_BLOCK,
  (line, before: string, _backslash: string, mark: string) => isBlockStart(before, mark) ? before + mark : line));

/** How a comment is written: what is before each of its replies, and after
 *  the last, whether it has an ID, and whether it's around its text's
 *  emphasis, as in {==**a**==}, and not in it, and in a change, as in
 *  {++{==a==}{>>b<<}++}, and not around it */
export interface CommentLayout { gaps?: string[]; byId?: true; around?: boolean; within?: boolean }

/** What is around `replies` in a comment as import writes them, each on a
 *  line of its own */
export const replyGapsAsImported = (replies: number): string[] => [...Array.from({ length: replies }, () => '\n  '), '\n'];

/** The layouts of those of `comments` import would write otherwise, or
 *  undefined with none */
export function commentLayouts(comments: ReadonlyArray<{ id: number; paraId: string; layout?: CommentLayout }>, ids: ReadonlyMap<number, string>): DocumentLayout['comments'] {
  const uses = new Map<string, number>();
  for (const { layout } of comments) if (layout?.gaps) uses.set(JSON.stringify(layout.gaps), (uses.get(JSON.stringify(layout.gaps)) ?? 0) + 1);
  const keys = [...uses.keys()].sort((a, b) => uses.get(b)! - uses.get(a)!);
  const gaps = keys.map(key => JSON.parse(key) as string[]);
  // Whether some have an ID and some don't, which import can't tell where
  // they are in another's range
  const mixed = comments.some(comment => comment.layout?.byId) && comments.some(comment => comment.layout && !comment.layout.byId);
  const usual = gaps.every(gap => JSON.stringify(gap) === JSON.stringify(replyGapsAsImported(gap.length - 1)));
  const of: Record<string, CommentForm> = {};
  for (const { id, paraId, layout } of comments) {
    if (layout && mixed || layout?.byId || layout?.around || layout?.within || layout?.gaps && !usual) {
      const own = layout.byId ? ids.get(id) : undefined, around = (layout.around ? 1 : 0) + (layout.within ? 2 : 0);
      of[paraId] = [layout.gaps && !usual ? keys.indexOf(JSON.stringify(layout.gaps)) : -1, layout.byId ? 1 : 0, ...(own !== undefined ? [around, own] : around ? [around] : []) as [number?, string?]];
    }
  }
  return Object.keys(of).length > 0 ? { gaps: usual ? [] : gaps, of } : undefined;
}

/** What is around `replies` in a comment, as the paper has it around as
 *  many, or around most comments' */
export function replyGaps(replies: number, own: number | undefined, layouts: DocumentLayout | undefined): string[] {
  const gaps = layouts?.comments?.gaps[own ?? 0] ?? layouts?.comments?.gaps[0];
  if (!gaps) return replyGapsAsImported(replies);
  return [...Array.from({ length: replies }, (_, k) => gaps[Math.min(k, gaps.length - 2)]), gaps[gaps.length - 1]];
}

/** The name of a layout's mark in Word, a bookmark's, which starts with _
 *  so that Word doesn't list it: the layout's number, and the mark's own, as
 *  no two bookmarks share a name */
const MARK_NAME = /^_MdLayout(\d+)_\d+$/;
export const layoutMarkName = (layout: number, mark: number): string => '_MdLayout' + layout + '_' + mark;
export const isLayoutMark = (name: string): boolean => MARK_NAME.test(name);
export function layoutOfMark(name: string, layouts: DocumentLayout | undefined): BlockLayout | undefined {
  const match = MARK_NAME.exec(name);
  return match ? layouts?.blocks[Number(match[1])] : undefined;
}

/** The name of the mark before an equation, citation, link or image that
 *  `written` has */
const WRITTEN_NAME = /^_Md(?:Written|Cell|Stray)(\d+)_\d+$/;
export const writtenMarkName = (index: number, mark: number): string => '_MdWritten' + index + '_' + mark;
export function writtenOfMark(name: string | undefined, layouts: DocumentLayout | undefined): string | undefined {
  const match = name === undefined ? null : WRITTEN_NAME.exec(name);
  return match ? layouts?.written?.[Number(match[1])] : undefined;
}
/** What a mark says, `written`, where it's a list with a string for each s of
 *  `parts` and a number for each n, those after a ? where it has them. A mark
 *  can be before an item of another kind, as when someone deletes in Word the
 *  one it was for, which it says nothing of then. */
export function partsOf<T extends unknown[]>(written: string | undefined, parts: string): T | undefined {
  if (!written?.startsWith('[')) return undefined;
  const [needed, more = ''] = parts.split('?'), kinds = needed + more;
  try {
    const read = JSON.parse(written) as unknown;
    return Array.isArray(read) && read.length >= needed.length && read.length <= kinds.length
      && read.every((part, k) => typeof part === (kinds[k] === 's' ? 'string' : 'number')) ? read as T : undefined;
  } catch {
    return undefined;
  }
}
export const isWrittenMark = (name: string): boolean => name.startsWith('_MdWritten') && WRITTEN_NAME.test(name);

/** The name of the mark in a table's cell with a number that table-digits or
 *  the like writes otherwise than the paper, whose `written` has the cell's
 *  Markdown in the paper, and as export wrote it */
export const cellMarkName = (index: number, mark: number): string => '_MdCell' + index + '_' + mark;
export const isCellMark = (name: string): boolean => name.startsWith('_MdCell') && WRITTEN_NAME.test(name);
/** The name of the mark in place of a label or a comment's range marker that
 *  Word gets nothing of, as {#sec} in text, whose `written` has it and the
 *  spaces before and after it that went with it */
export const strayMarkName = (index: number, mark: number): string => '_MdStray' + index + '_' + mark;
export const isStrayMark = (name: string): boolean => name.startsWith('_MdStray') && WRITTEN_NAME.test(name);
/** A cell's Markdown as the paper has it, where `text` is still what export
 *  wrote it as */
export function cellAsWritten(text: string, mark: string | undefined, layouts: DocumentLayout | undefined): string {
  const [source, exported] = partsOf<[string, string]>(writtenOfMark(mark, layouts), 'ss') ?? [];
  return text === exported ? source! : text;
}

/** The name of the mark between two tracked changes that the paper writes
 *  apart, as {++a++}{++b++} or {--a--}{++b++}, and Word holds alike */
export const changeMarkName = (mark: number): string => '_MdChange_' + mark;
export const isChangeMark = (name: string): boolean => /^_MdChange_\d+$/.test(name);

/** The name of the mark before an equation, citation or note's reference
 *  beside emphasis that's in it, or isn't, where import would have it
 *  otherwise, as Word shows no emphasis on one (see showsInEmphasis) */
export const edgeMarkName = (inside: boolean, mark: number): string => (inside ? '_MdIn_' : '_MdOut_') + mark;
export const edgeOfMark = (name: string): 'in' | 'out' | undefined => /^_Md(In|Out)_\d+$/.exec(name)?.[1].toLowerCase() as 'in' | 'out' | undefined;

/** The name of the mark before an equation, citation, note's reference or
 *  picture in emphasis with no text beside it, as in **$x$**, of which */
export const EMPHASES = ['bold', 'italic', 'strikethrough'] as const;
export type Emphasis = typeof EMPHASES[number];
export const aloneMarkName = (styles: readonly Emphasis[], mark: number): string => '_MdAlone' + EMPHASES.map(style => +styles.includes(style)).join('') + '_' + mark;
export const emphasisOfMark = (name: string): Emphasis[] | undefined => {
  const on = /^_MdAlone([01]{3})_\d+$/.exec(name)?.[1];
  return on === undefined ? undefined : EMPHASES.filter((_style, k) => on[k] === '1');
};

export const LAYOUT_PROPERTY = 'MANUSCRIPT_LAYOUT_';

const isFenceLine = (text: unknown) => text === null || typeof text === 'string' && /^[ \t>]*(?:`{3,}|~{3,})[^\n]*$/.test(text);

const SEAM = /^(?:[ \t]*\r)?[ \t]*\n(?:[ \t>]*\n)+[ \t>]*$/;

/** Whether a block's layout, from a document, is one */
function isBlockLayout({ above, first, joins, after, table, characters, comments, directives, emphasis, code, fence, below, breaks, hidden, under, caption, open, highlights, html, inline, alert, hoisted, goesOn, seam, opensAbove, closesBelow }: BlockLayout): boolean {
  if (opensAbove !== undefined && !(typeof opensAbove === 'string' && !/[^ \t]/.test(opensAbove)) || closesBelow !== undefined && closesBelow !== true) return false;
  if (seam !== undefined && !SEAM.test(seam)) return false;
  if (goesOn !== undefined && !(Number.isInteger(goesOn) && goesOn > 0 && goesOn < 100)) return false;
  if (hoisted !== undefined && !(Array.isArray(hoisted) && typeof hoisted[0] === 'string' && Number.isInteger(hoisted[1]) && hoisted[0].endsWith('\n') && hoisted[0].split('\n').every(line => !line.trim() || TABLE_DIRECTIVE.test(line)))) return false;
  if (alert !== undefined && !ALERT_LINE.test(alert)) return false;
  if (breaks !== undefined && !isBreaks(breaks) || highlights !== undefined && !isBracedHighlights(highlights)) return false;
  if (html !== undefined && !isHtmlLayout(html)) return false;
  if (below !== undefined && typeof below !== 'string' || open !== undefined && open !== true || inline !== undefined && inline !== true) return false;
  if (under !== undefined && !/^[a-z]+$/.test(String(under))) return false;
  if (hidden !== undefined && !(typeof hidden === 'string' && !/[\r\n]/.test(hidden))) return false;
  if (fence !== undefined && !(isFenceLine(fence.open) && isFenceLine(fence.close) && [fence.indent, fence.blank].every(text => text === undefined || typeof text === 'string' && !/[^ \t>]/.test(text)))) return false;
  if (code !== undefined && !isCodeForms(code)) return false;
  if (emphasis !== undefined && !isEmphasisForms(emphasis)) return false;
  if (directives !== undefined && !(typeof directives === 'string' && directives.endsWith('\n') && directives.split('\n').every(line => !line.trim() || TABLE_DIRECTIVE.test(line) || INDENT_DIRECTIVE.test(line)))) return false;
  if (comments !== undefined && !(Array.isArray(comments) && comments.every(id => typeof id === 'string' && /^[^\s{}>]+$/.test(id)))) return false;
  if (characters !== undefined && !isWrittenCharacters(characters)) return false;
  if (table !== undefined && !(typeof table.rule === 'string' && (table.bare === undefined || [1, 2, 3].includes(table.bare)) && pipeCells(table.rule, table.bare)?.every(cell => RULE_CELL.test(cell))
    && Object.values(table.past ?? {}).every(text => typeof text === 'string' && !/[\r\n]/.test(text))
    && Object.values(table.counts ?? {}).every(n => Number.isInteger(n) && n > 0)
    && Object.values(table.pads ?? {}).every(pad => Array.isArray(pad) && pad.length === 2 && pad.every(n => typeof n === 'string' ? !/[^\s]|[\r\n]/.test(n) : Number.isInteger(n) && n >= 0 && n < 1000))
    && Object.values(table.tails ?? {}).every(tail => typeof tail === 'string' && /^[ \t]+$/.test(tail)))) return false;
  if (above !== null && above !== undefined && !isGap(above) || first !== undefined && !/^(?:[\s>#*+\-\d.)[\]xX_]*|\{(\+\+|--)#{1,6} \1\})$/.test(first)
    || joins !== undefined && !(Array.isArray(joins) && joins.every(join => /^(?:[ \t]*|\\|`)\n[ \t>]*$|^<br\s*\/?>$/i.test(join)))
    || after !== undefined && !/^(?:(?:[ \t]+\{#[^\s{}>]+\})?[ \t]*(?:#+[ \t]*)?|(?:[ \t]+\{#[^\s{}>]+\})?[ \t]*\n[ \t>]*(?:=+|-+)[ \t]*)$/.test(after)) return false;
  return caption === undefined || caption.caption === undefined && isBlockLayout(caption);
}

/** The document's layouts from the text of their property, or undefined
 *  where it isn't theirs, as where another program changed it */
export function readDocumentLayout(json: string): DocumentLayout | undefined {
  try {
    const read = JSON.parse(json) as DocumentLayout;
    const isSpace = (text: unknown) => text === undefined || typeof text === 'string' && !/[^\s]/.test(text);
    if (read.comments !== undefined && !(Array.isArray(read.comments.gaps) && read.comments.gaps.every(gaps => Array.isArray(gaps) && gaps.length > 1 && gaps.every(isSpace))
      && Object.values(read.comments.of).every(of => Array.isArray(of) && of.length >= 2 && of.length <= 4 && of.every((part, k) => k === 3 ? typeof part === 'string' && /^[^\s{}>]+$/.test(part) : Number.isInteger(part))))) return undefined;
    if (!Array.isArray(read.blocks) || read.end !== undefined && !isGap(read.end) || !(read.written ?? []).every(text => typeof text === 'string')) return undefined;
    if (!read.blocks.every(isBlockLayout)) return undefined;
    if (read.shortcodes !== undefined && !(Array.isArray(read.shortcodes) && read.shortcodes.every(text => typeof text === 'string' && !/[\r\n]/.test(text) && !!includeShortcode(text)))) return undefined;
    if (read.file !== undefined && !isFileForm(read.file)) return undefined;
    if (read.dates !== undefined && !Object.values(read.dates).every(date => typeof date === 'string' && /^[^\r\n(){}|<>]*$/.test(date))) return undefined;
    return read;
  } catch {
    return undefined;
  }
}

// Whether a pipe table's lines have no | at their start, and at their end
const NO_START = 1, NO_END = 2;

/** A pipe table line's cells, as they're written, or undefined where it
 *  hasn't a | at each end but for those `bare` says */
function pipeCells(line: string, bare = 0): string[] | undefined {
  const start = line.startsWith('|'), end = /(?<!\\)(?:\\\\)*\|$/.test(line) && line.length > 1;
  if (start !== !(bare & NO_START) || end !== !(bare & NO_END) || /^\s|\s$/.test(line)) return undefined;
  return line.slice(start ? 1 : 0, end ? -1 : undefined).split(/(?<!\\)\|/);
}

const RULE_CELL = /^[ \t]*(:?)-+(:?)[ \t]*$/;

/** The lines of a pipe table with cells of `texts`, laid out as `layout`
 *  says, or undefined where its rule isn't one of the table's */
function pipeLines(texts: string[][], { rule, wide, pads, bare = 0, counts, past, tails }: PipeLayout): string[] | undefined {
  const rules = pipeCells(rule, bare);
  if (!rules || texts.some(row => row.length !== rules.length)) return undefined;
  const lines = texts.map((row, r) => {
    const count = counts?.[r];
    const shown = count !== undefined && row.slice(count).every(text => !text) ? row.slice(0, count) : row;
    return (bare & NO_START ? '' : '|') + shown.map((text, c) => {
      let [before, after]: Array<number | string> = text ? [bare & NO_START && c === 0 ? 0 : 1, bare & NO_END && c === shown.length - 1 ? 0 : 1] : [1, 0];
      if (wide) {
        const space = rules[c].length - getDisplayWidth(text);
        const [, left, right] = RULE_CELL.exec(rules[c])!;
        before = !text ? space : right && !left ? Math.max(1, space - 1) : right ? Math.max(1, Math.floor(space / 2)) : 1;
        after = text ? Math.max(1, space - (before as number)) : 0;
      }
      [before, after] = pads?.[r + ' ' + c] ?? [before, after];
      const pad = (space: number | string) => typeof space === 'string' ? space : ' '.repeat(Math.max(0, space));
      return pad(before) + text + pad(after);
    }).join('|') + (past?.[r] === undefined ? '' : '|' + past[r]) + (bare & NO_END ? '' : '|');
  });
  const all = [lines[0], rule, ...lines.slice(1)];
  return tails ? all.map((line, k) => line + (tails[k] ?? '')) : all;
}

/** How the pipe table on `lines` is laid out, where that isn't as import
 *  would, with a space on each side of each cell */
function pipeLayoutOf(source: string[]): PipeLayout | undefined {
  const lines = source.map(line => line.trimEnd());
  const tails = Object.fromEntries(source.flatMap((line, k) => line === lines[k] ? [] : [[k, line.slice(lines[k].length)]]));
  const bare = (lines[1]?.startsWith('|') ? 0 : NO_START) | (lines[1]?.endsWith('|') ? 0 : NO_END);
  const rows = lines.map(line => pipeCells(line, bare));
  if (rows.length < 2 || !rows.every(row => row !== undefined) || rows[1]!.length !== rows[0]!.length || !rows[1]!.every(cell => RULE_CELL.test(cell))) return undefined;
  const all = [rows[0]!, ...(rows as string[][]).slice(2)], width = rows[0]!.length;
  const past = Object.fromEntries(all.flatMap((row, r) => row.length > width ? [[r, row.slice(width).join('|')]] : []));
  const cells = all.map(row => row.slice(0, width));
  const counts = Object.fromEntries(cells.flatMap((row, r) => row.length < rows[0]!.length ? [[r, row.length]] : []));
  const texts = cells.map(row => Array.from(rows[0]!, (_, c) => (row[c] ?? '').trim()));
  let best: PipeLayout | undefined;
  for (const wide of [false, true]) {
    const layout: PipeLayout = { rule: lines[1], ...wide ? { wide } : {}, ...bare ? { bare } : {}, ...Object.keys(counts).length > 0 ? { counts } : {} };
    const written = pipeLines(texts, layout)!;
    if (Object.keys(past).length > 0) layout.past = past;
    const pads: NonNullable<PipeLayout['pads']> = {};
    const padOf = (space: string) => /[^ ]/.test(space) ? space : space.length;
    [written[0], ...written.slice(2)].forEach((line, r) => {
      // Not pipeCells, as a cell at an open end can start or end with a space
      const row = line.slice(bare & NO_START ? 0 : 1, bare & NO_END ? undefined : -1).split(/(?<!\\)\|/);
      row.forEach((cell, c) => {
        const own = cells[r][c];
        if (cell !== own) pads[r + ' ' + c] = texts[r][c] ? [padOf(/^\s*/.exec(own)![0]), padOf(own.slice(own.trimEnd().length))] : [padOf(own), 0];
      });
    });
    if (Object.keys(pads).length > 0) layout.pads = pads;
    if (Object.keys(tails).length > 0) layout.tails = tails;
    if (!best || Object.keys(pads).length < Object.keys(best.pads ?? {}).length) best = layout;
  }
  return best!.wide || best!.pads || bare || best!.counts || best!.past || best!.tails || !/^\|(?: :?---:? \|)+$/.test(best!.rule) ? best : undefined;
}

/** Writes a block's text, in turn, with its characters, emphasis and code as
 *  the paper has them */
export function textWriter(layout: Pick<BlockLayout, 'characters' | 'emphasis' | 'code' | 'breaks' | 'highlights'> | undefined, usual: UsualEmphasis | undefined, startsBlock: (line: string, continues: boolean) => boolean): (markdown: string, ends?: boolean) => string {
  const characters = characterWriter(layout?.characters, startsBlock, true), emphasis = emphasisWriter(layout?.emphasis, usual), code = codeWriter(layout?.code), breaks = breakWriter(layout?.breaks), highlights = highlightWriter(layout?.highlights);
  return (markdown, ends) => withReferencesByText(breaks(characters(emphasis(highlights(code(markdown))), ends)));
}

/** A pipe table as import wrote it, first in `markdown`, before its caption,
 *  laid out and with its characters written as the source's, with the rows,
 *  columns and alignments it has now */
export function layOutPipeTable(markdown: string, { table: layout = { rule: '' }, ...own }: BlockLayout, startsBlock: (line: string, continues: boolean) => boolean, usual?: UsualEmphasis, asWritten = (text: string, _row: number, _column: number): string => text): string {
  const all = markdown.split('\n');
  const end = all.findIndex(line => !line.startsWith('|'));
  const lines = end === -1 ? all : all.slice(0, end);
  const rows = lines.map(line => pipeCells(line));
  if (rows.length < 2 || rows.some(row => row === undefined)) return markdown;
  const write = textWriter(own, usual, startsBlock);
  const texts = [rows[0]!, ...(rows as string[][]).slice(2)].map((row, r) => row.map((cell, c) => asWritten(keepParagraphEdgeWhitespace(write(cell.trim()), true, true).replace(/(?<!\\)((?:\\\\)*)\|/g, '$1\\|'), r, c)));
  const alignment = (cell: string) => RULE_CELL.exec(cell)?.slice(1).join();
  const rules = pipeCells(layout.rule || lines[1], layout.rule ? layout.bare : 0), rule = rows[1]!;
  // One with other columns now, in its rule's style
  const alike = rules?.length === rule.length && rules.every((cell, c) => alignment(cell) === alignment(rule[c]));
  const written = alike ? layout.rule || lines[1] : '|' + rule.map(cell => /^\|:?-/.test(layout.rule) ? cell.trim() : cell).join('|') + '|';
  const laidOut = pipeLines(texts, { ...alike ? layout : {}, rule: written });
  return laidOut ? [...laidOut, ...end === -1 ? [] : all.slice(end)].join('\n') : markdown;
}

/** The line ends in `runs`, in order: whether each is a line break, or in
 *  code, how many spaces are after it, which are the code's, null in an
 *  equation, whose lines are its own, and a <br>, which ends no line of the
 *  Markdown, as it's written */
type LineEnd = boolean | number | string | null;
function lineEndsOf(runs: readonly MdRun[] | undefined): LineEnd[] {
  return (runs ?? []).flatMap(run => run.codeLineEnds ?? (run.type === 'softbreak' || run.newline ? [false]
    : run.type === 'hardbreak' ? run.htmlBreak ? [run.htmlBreak] : [true]
      : run.type === 'citation' ? Array.from(run.text.matchAll(/\n/g), () => false)
      : run.type === 'math' ? Array.from(run.text.matchAll(/\n/g), () => null)
        : [...lineEndsOf(run.innerRuns), ...lineEndsOf(run.oldRuns), ...lineEndsOf(run.newRuns)]));
}

// What can go over more than one line whose runs don't say so: a comment, a
// picture and a tag, whose lines are their own, and a link's address
const OVER_LINES = /\{(?:#[^\s{}>]+)?>>[^]*?<<\}|<!--[^]*?-->|!\[[^\]]*\](?:\([^()]*\)|\[[^\]]*\])?|<[a-z][^<>]*>|\](?:\([^()]*\)|\[[^\]]*\])/gi;

/** The line ends in `runs`, on `lines`, with those in what of it has none */
function lineEndsAmong(runs: readonly MdRun[], lines: readonly string[]): LineEnd[] {
  const ends = lineEndsOf(runs), missing = lines.length - 1 - ends.filter(one => typeof one !== 'string').length;
  if (missing <= 0) return ends;
  const { text, starts } = wholeText(lines), within = new Map<number, null | false>();
  let line = 1;
  for (const { 0: span, index } of text.matchAll(OVER_LINES)) {
    while (starts[line] <= index) line++;
    for (; starts[line] <= index + span.length; line++) within.set(line, span[0] === ']' ? false : null);
  }
  if (within.size !== missing) return ends;
  // Each <br>, which its lines' ends are among
  const breaks = [...text.matchAll(/<br\s*\/?>/gi)].map(match => match.index);
  const all: LineEnd[] = [];
  let k = 0, passed = 0;
  for (line = 1; line < lines.length; line++) {
    for (; typeof ends[k] === 'string' && breaks[passed] < starts[line]; passed++) all.push(ends[k++]);
    all.push(within.has(line) ? within.get(line)! : ends[k++]);
  }
  return [...all, ...ends.slice(k)];
}

/** The spaces and tabs at the end of `text` */
function spacesAtEnd(text: string): string {
  let at = text.length;
  while (at > 0 && (text[at - 1] === ' ' || text[at - 1] === '\t')) at--;
  return text.slice(at);
}

/** What is after a block's text on its last line: its `label`, the closing
 *  #s of a heading that can have some (`closes`), and spaces */
function afterText(line: string, label: string | undefined, closes = false): string {
  let at = line.length - spacesAtEnd(line).length;
  if (closes) {
    let from = at;
    while (line[from - 1] === '#') from--;
    if (from < at && (from === 0 || /[ \t]/.test(line[from - 1]))) at = Math.max(from - 1, 0);
  }
  if (label !== undefined) {
    const text = line.slice(0, at), end = text.length - spacesAtEnd(text).length - label.length - 3;
    if (text.startsWith('{#' + label + '}', end)) at = end - spacesAtEnd(line.slice(0, end)).length;
  }
  return line.slice(at);
}

/** The spaces before the change that opens at the end of `line`, and those
 *  after its opener, or undefined with none */
function changeOpenedAt(line: string): [string, string] | undefined {
  const after = spacesAtEnd(line), text = line.slice(0, line.length - after.length);
  const opener = /\{(?:\+\+|--|~~)(?:\{@[^{}]*\})?$/.exec(text.slice(-300))?.[0];
  return opener ? [spacesAtEnd(text.slice(0, -opener.length)), after] : undefined;
}

/** One of the blocks a change goes over: its lines, the line ends before it,
 *  and the change open where it starts, and where it ends */
interface ChangePart { start: number; end: number; lineEnds: number; opener: string; closer: string }

/** The blocks of the lines from `start` up to `end`, which a change goes
 *  over: each paragraph, and each display equation */
function changeParts(lines: readonly string[], start: number, end: number): ChangePart[] {
  const parts: ChangePart[] = [];
  const fence = '$'.repeat(2);
  let open = '', from = -1, past = start;
  const close = (to: number) => {
    if (from === -1) return;
    const opener = open;
    for (const [mark] of lines.slice(from, to).join('\n').matchAll(/\{(?:\+\+|--)|(?:\+\+|--)\}/g)) open = mark[0] === '{' ? mark : '';
    parts.push({ start: from, end: to, lineEnds: from - past + 1, opener, closer: open && open.slice(1) + '}' });
    past = to;
    from = -1;
  };
  // The lines a highlight or a comment goes over, which export reads as one
  const { text: whole, starts } = wholeText(lines.slice(start, end)), within = new Set<number>();
  let inside = 0;
  for (const { 0: span, index } of whole.matchAll(/\{==[^]*?==\}|\{>>[^]*?<<\}/g)) {
    if (!span.includes('\n')) continue;
    while (starts[inside] <= index) inside++;
    for (; starts[inside] < index + span.length; inside++) within.add(start + inside);
  }
  for (let line = start; line < end; line++) {
    const text = lines[line].replace(/^[ \t>]*(?:\{(?:\+\+|--))?/, '');
    if (within.has(line)) continue;
    if (/^[ \t>]*$/.test(lines[line])) close(line);
    else if (text.startsWith(fence)) {
      close(line);
      from = line;
      let last = line;
      if (text.indexOf(fence, 2) === -1) do last++; while (last < end - 1 && !lines[last].includes(fence));
      line = last;
      close(line + 1);
    } else if (from === -1) from = line;
  }
  close(end);
  return parts;
}

/** `lines` as one text, and where each starts in it */
function wholeText(lines: readonly string[]): { text: string; starts: number[] } {
  let at = 0;
  return { text: lines.join('\n'), starts: lines.map(line => (at += line.length + 1) - line.length - 1) };
}

const NOTE_DEFINITION = /^\[\^([a-zA-Z0-9_-]+)\]:/;
const LINK_DEFINITION = /^[ \t>]*\[(?!\^)(?:[^\[\]\\]|\\.)*(?:\]:|$)/;
const COMMENT_TEXT_LINE = /^[ \t>]*(?:\{x\})?\{#[^\s{}>]+>>/;
const NOTE_PLACE = /^\[\^([a-zA-Z0-9_-]+)\]$/;

// The text of a comment with an ID, {#1>>text<<}, and its place in a gap
const COMMENT_TEXT_START = /(?:\{x\})?\{#([^\s{}>]+)>>/g;
const COMMENT_PLACES = /^[ \t>]*(?:\{#[^\s{}>]+\})+$/;

/** The lines of a paragraph of comments' text alone, with each comment as
 *  its place. `each` gets its ID and its text as written. */
function commentPlaces(text: string, each?: (id: string, source: string) => void): string {
  let out = '';
  let from = 0;
  for (const match of text.matchAll(COMMENT_TEXT_START)) {
    if (match.index < from) continue;
    let end = findMatchingClose(text, match.index + match[0].length) + 3;
    if (end < 3) break;
    // With the replies after it
    for (let close; text.startsWith('{>>', end) && (close = findMatchingClose(text, end + 3)) !== -1;) end = close + 3;
    out += text.slice(from, match.index) + '{#' + match[1] + '}';
    each?.(match[1], text.slice(match.index, end));
    from = end;
  }
  return out + text.slice(from);
}

/** The comments whose text goes on `line` of a gap */
export const commentsPlacedOn = (line: string): string[] => COMMENT_PLACES.test(line) ? [...line.matchAll(COMMENT_PLACE)].map(match => match[1]) : [];
const COMMENT_PLACE = /\{#([^\s{}>]+)\}/g;

/** Where the definition of a note that starts on a line ends */
function noteDefinitionEnd(lines: readonly string[], start: number): number {
  let end = start + 1;
  for (let next = end; next < lines.length && (/^(?: {4}|\t)/.test(lines[next]) || !lines[next].trim()); next++) if (lines[next].trim()) end = next + 1;
  return end;
}

/** The lines between two blocks: blank ones, link definitions, which Word
 *  has only where links go, as they are, and each note's definition as its
 *  label alone, as [^1], but for one no text refers to, which Word hasn't.
 *  Each comment's text in a paragraph of its own, whose lines `comments`
 *  gives by its first, as its ID, as {#1}, and `definitionEnd` where the
 *  link's definition that starts on a line ends. Undefined where one is
 *  something else, or holds a picture's data. */
function gapOf(lines: readonly string[], placeOf: (name: string, text: string) => string, comments: (line: number) => number | undefined, definitionEnd: (line: number) => number | undefined): string | undefined {
  let gap = '';
  for (let k = 0; k < lines.length; k++) {
    const commentsEnd = comments(k), definition = definitionEnd(k);
    if (definition !== undefined && definition > k && definition <= lines.length) {
      const text = lines.slice(k, definition).join('\n') + '\n';
      if (/\]:\s*<?data:/i.test(text)) return undefined;
      gap += text;
      k = definition - 1;
      continue;
    }
    if (commentsEnd !== undefined && commentsEnd > k) {
      const places = commentPlaces(lines.slice(k, commentsEnd).join('\n'), (id, source) => placeOf('#' + id, source)) + '\n';
      if (!places.split('\n').slice(0, -1).every(line => COMMENT_PLACES.test(line))) return undefined;
      gap += places;
      k = commentsEnd - 1;
      continue;
    }
    const label = NOTE_DEFINITION.exec(lines[k])?.[1];
    if (label !== undefined) {
      const end = noteDefinitionEnd(lines, k);
      gap += placeOf('^' + label, lines.slice(k, end).map(line => line + '\n').join(''));
      k = end - 1;
    } else if (/^[ \t>]*$/.test(lines[k]) || FENCE_LINE.test(lines[k])) gap += lines[k] + '\n';
    else return undefined;
  }
  return gap;
}

/** `gap` with the source of each note and comment Word didn't get in its
 *  place, as where a URL took a note's reference in, or no text has the
 *  comment on it */
export function withPlaceTexts<T extends string | null | undefined>(gap: T, placeTexts: ReadonlyMap<string, string>, isInWord: (name: string) => boolean): T {
  const textOf = (name: string) => isInWord(name) ? undefined : placeTexts.get(name);
  return gap && /\[\^|\{#/.test(gap) ? gap.split('\n').map(line => {
    const label = notePlacedOn(line);
    if (label !== undefined) return textOf('^' + label)?.replace(/\n$/, '') ?? line;
    return commentsPlacedOn(line).length > 0 ? line.replace(COMMENT_PLACE, (place, id: string) => textOf('#' + id) ?? place) : line;
  }).join('\n') as T : gap;
}

/** `gap` with the lines, or what's of one, beside the text of the comments
 *  in it as `written` writes them, and the IDs of those comments */
export function besideCommentTexts(gap: string, written: (lines: string) => string): { gap: string; ids: string[] } {
  const ids: string[] = [], texts: string[] = [];
  if (!gap.includes('>>')) return { gap: written(gap), ids };
  commentPlaces(gap, (id, source) => { ids.push(id); texts.push(source); });
  let out = '', from = 0;
  for (const text of texts) {
    const at = gap.indexOf(text, from);
    out += written(gap.slice(from, at)) + text;
    from = at + text.length;
  }
  return { gap: out + written(gap.slice(from)), ids };
}

/** The line of an alert's marker up to its text */
const ALERT_LINE = /^[ \t>]*\[![A-Za-z]+\](?:[ \t]+|\\$|$)/;

/** An alert's marker's line as it's written, or as import writes it with
 *  `prefix` before it, where that's other than `layout` says */
export function alertLineOf(marker: string, prefix: string, layout: BlockLayout | undefined): string {
  const usual = prefix + marker, written = layout?.alert;
  const same = (line: string) => line.replace(/[ \t]+/g, '').replace(/\\$/, '').toUpperCase();
  return written !== undefined && ALERT_LINE.test(written) && same(written) === same(usual) ? written : usual;
}

/** `markdown` with each include shortcode of `layout`'s in place of the
 *  comment that does the same, on a line of its own */
export function withShortcodes(markdown: string, layout: DocumentLayout | undefined): string {
  let from = 0;
  for (const shortcode of layout?.shortcodes ?? []) {
    const comment = asComment(shortcode), at = ('\n' + markdown + '\n').indexOf('\n' + comment + '\n', from);
    if (at === -1) continue;
    markdown = markdown.slice(0, at) + shortcode + markdown.slice(at + comment.length);
    from = at + shortcode.length;
  }
  return markdown;
}

/** Whether `gap` is lines between blocks */
function isGap(gap: unknown): boolean {
  if (typeof gap !== 'string') return false;
  // In a definition's lines, a link's up to a blank one
  let inLink = false, inNote = false;
  return commentPlaces(gap).split('\n').every(line => {
    if (/^[ \t]*(?:>|$)/.test(line)) inLink = false;
    else if (NOTE_DEFINITION.test(line)) inNote = true;
    else if (LINK_DEFINITION.test(line)) inLink = true;
    else return FENCE_LINE.test(line) || inLink || inNote && /^(?: {4}|\t)/.test(line) || COMMENT_PLACES.test(line) || NOTE_PLACE.test(line);
    return true;
  });
}

/** The labels of the links' definitions the layouts hold */
export function definitionLabels(layouts: DocumentLayout): string[] {
  return [layouts.end, ...layouts.blocks.flatMap(block => [block.above, block.below])].flatMap(gap => gap?.includes(']:') ? linkDefinitionsIn(gap) : [])
    .flatMap(definition => normalizeReference(/\[((?:[^\[\]\\]|\\.)*)\]:/s.exec(definition)?.[1].replace(/\n[ \t>]*/g, '\n') ?? '') || []);
}

/** The links' definitions in a gap, each with its lines */
export function linkDefinitionsIn(gap: string): string[] {
  const found: string[] = [];
  let open = false;
  for (const line of gap.split('\n')) {
    const goesOn = /[^ \t>]/.test(line) && ![NOTE_DEFINITION, NOTE_PLACE, COMMENT_PLACES, COMMENT_TEXT_LINE, FENCE_LINE].some(other => other.test(line));
    if (LINK_DEFINITION.test(line)) found.push(line);
    else if (open && goesOn) found[found.length - 1] += '\n' + line;
    open = goesOn && (open || LINK_DEFINITION.test(line));
  }
  return found;
}

/** The label of the note whose definition goes on `line` of a gap */
export const notePlacedOn = (line: string): string | undefined => NOTE_PLACE.exec(line)?.[1];

const INDENT_DIRECTIVE = /^[ \t]*<!--\s*(?:no-indent|indent)\s*-->[ \t]*$/i;
/** The opening or closing fence of a section, or of a style's block, or the
 *  bibliography's place, alone on its line */
const FENCE_LINE = /^[ \t]*<!--\s*(?:(landscape|portrait)|\/(landscape|portrait)|style:\s*((?:(?!-->).)*?)|(\/style)|(references))\s*-->[ \t]*$/i;

/** What a fence does: opens a section, as `landscape`, or closes one, as an
 *  empty name, or a style's block, or is the bibliography's place */
export type FenceEvent = { section: string } | { style: string } | { references: true };
export const fencesOn = (gap: string): FenceEvent[] => gap.split('\n').flatMap((line): FenceEvent[] => {
  const match = FENCE_LINE.exec(line);
  return !match ? [] : [match[5] ? { references: true } : match[3] !== undefined ? { style: match[3] } : match[4] ? { style: '' } : { section: (match[1] ?? '').toLowerCase() }];
});

/** Whether two rows of fences do the same to the sections of what comes
 *  after them, or where nothing does, in the end. Where Word has no
 *  bibliography, `references` is false, and its place says nothing. */
export function fencesMeanAlike(a: readonly FenceEvent[], b: readonly FenceEvent[], references: boolean, atEnd = false): boolean {
  const meaning = (events: readonly FenceEvent[]) => {
    // A section one opens closes the one before it, with a fence or without
    const sections = events.flatMap(event => 'section' in event ? [event.section] : []);
    // The sections before the bibliography's place, where that isn't the end,
    // which it is with no fence
    const place = references && !(atEnd && 'references' in (events[events.length - 1] ?? {})) ? events.findIndex(event => 'references' in event) : -1;
    return JSON.stringify([place === -1 ? -1 : events.slice(0, place).filter(event => 'section' in event).length, sections.filter((name, k) => name || k === sections.length - 1 && !atEnd)]);
  };
  return meaning(a) === meaning(b);
}

const SECTION_DIRECTIVE = /^<!--\s*(\/?)(landscape|portrait|style)\b/i;
const TABLE_DIRECTIVE = /^[ \t]*<!--\s*table-[a-z-]+:[^\n]*-->[ \t]*$/;

/** A table's directives as import writes them, but for how they're spaced */
const directivesOf = (text: string): string => text.split('\n').filter(line => line.trim()).map(line => line.trim().replace(/\s+/g, ' ')).join('\n');

/** The table directives import wrote, laid out as the paper's, `written`,
 *  where they're the same, each with the line end after it */
export const layOutDirectives = (directives: string, written: string | undefined): string =>
  written !== undefined && directives && directivesOf(written) === directivesOf(directives) ? written : directives;

/** What is between the text of each of a paragraph's lines, from `start` up
 *  to `end`, and the next, whose text comes after `prefix`: each line end, a
 *  line break where `breaks` says, and each <br>. Undefined where they
 *  aren't as many, or where all are as import writes them, a line end with
 *  `standard` after it. */
function joinsOf(...args: Parameters<typeof allJoinsOf>): string[] | undefined {
  const all = allJoinsOf(...args);
  return all && !all.usual ? all.joins : undefined;
}

/** Those, and whether all are as import writes them */
function allJoinsOf(lines: readonly string[], start: number, end: number, breaks: readonly LineEnd[], prefix: RegExp, standard: string, afterBreak = ''): { joins: string[]; usual: boolean } | undefined {
  if (breaks.length === 0 || breaks.filter(one => typeof one !== 'string').length !== end - start - 1) return undefined;
  let line = start;
  const joins = breaks.flatMap(one => {
    if (typeof one === 'string') return one;
    const text = lines[line++];
    if (one === null) return [];
    if (typeof one === 'number') {
      const own = prefix.exec(lines[line])![0];
      return (one > 0 || /[ \t]$/.test(text) ? IN_CODE : '') + '\n' + own.slice(0, own.length - one);
    }
    const spaces = spacesAtEnd(text);
    return (!one ? spaces : text.endsWith('\\') ? '\\' : / {2,}$/.exec(spaces)?.[0] ?? '') + '\n' + prefix.exec(lines[line])![0];
  });
  const own = breaks.filter(one => one !== null);
  return { joins, usual: joins.every((join, k) => join === (own[k] === true ? '\\\n' + afterBreak : '\n' + standard)) };
}

/** A paragraph's lines after its first without what's before each's text,
 *  `prefix`, but for the spaces that are its code's, as `breaks` say */
function withoutPrefixes(lines: readonly string[], breaks: readonly LineEnd[], prefix: RegExp): string[] {
  const ends = breaks.filter(one => typeof one !== 'string');
  return lines.map((line, k) => {
    const end = ends.length === lines.length ? ends[k] : false, { length } = prefix.exec(line)![0];
    return line.slice(length - (typeof end === 'number' ? end : 0));
  });
}

// Before a line end in code with spaces of the code's beside it
const IN_CODE = '`';
const MATH_FENCE = '$'.repeat(2);

const isCommentAlone = (token: MdToken): boolean => token.type === 'paragraph' && token.runs.length === 1 && token.runs[0].type === 'html_comment';

/** The kind of block import would write `token` as */
function blockKindOf(token: MdToken): BlockKind {
  switch (token.type) {
    case 'heading': case 'table': return token.type;
    case 'hr': return 'rule';
    case 'code_block': return 'code';
    case 'blockquote': return 'quote';
    case 'list_item': return token.ordered && token.startNumber !== 1 ? 'numbered' : 'item';
    default: return isCommentAlone(token) ? 'comment' : 'text';
  }
}

/** The column text at the end of `prefix` starts in */
export function columnOf(prefix: string): number {
  let column = 0;
  for (const c of prefix) column += c === '\t' ? 4 - column % 4 : 1;
  return column;
}

/** The level of the list item a block is, or is in */
const levelOf = (token: MdToken): number => token.level ?? token.listContinuation?.level ?? 0;

/** A document's layout but for its blocks, and whether its end is as import
 *  writes it, once each note there is in Word */
export type NotedLayout = Omit<DocumentLayout, 'blocks' | 'written'> & { usualEnd?: boolean };

/** Notes on each display equation of a paragraph that's a LaTeX environment
 *  with no fences in its source that it is */
function noteBareLatex(runs: MdRun[], source: string): void {
  let from = 0;
  for (const run of runs) {
    if (run.type !== 'math' || !run.display) continue;
    // Its lines, each after the last one's, as a quote's have a prefix
    const lines = run.text.trim().split('\n').map(line => line.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    let at = source.indexOf(lines[0], from), before = '';
    // Where a fence or a line's start is before it, not in code, say
    for (; at !== -1; at = source.indexOf(lines[0], at + 1)) {
      before = source.slice(Math.max(from, at - 200), at).replace(/(^|\n)[ \t>]*/g, '$1');
      if (/(?:^|\n|\${2})\s*$/.test(before)) break;
    }
    if (at === -1) return;
    if (lines[0].startsWith('\\begin{') && !/\${2}\s*$/.test(before)) run.bareLatex = true;
    for (const line of lines) at = Math.max(at, source.indexOf(line, at)) + line.length;
    if (!run.bareLatex) at = Math.max(at, source.indexOf(MATH_FENCE, at) + MATH_FENCE.length);
    from = at;
  }
}

/** How a paragraph's or a table's texts are written */
function formsOf(texts: readonly string[]): BlockLayout {
  const characters = writtenCharacters(texts), code = codeForms(texts, inlineCodeMarkdown), highlights = bracedHighlights(texts);
  return { ...characters ? { characters } : {}, ...code ? { code } : {}, ...highlights ? { highlights } : {} };
}

/** What noteBlockLayouts reads blocks in */
interface BlockSource {
  /** The lines of the source */
  lines: readonly string[];
  /** The line of the source a token's line came from */
  lineAt: (line: number) => number;
  /** The lines of its links' definitions */
  definitions: readonly LinkDefinitionLines[];
  /** The labels of those and of the ones the source is read with */
  labels: readonly string[];
  /** The labels of its notes */
  notes: Iterable<string>;
  /** Gets the source of each note and comment whose place the layouts hold,
   *  by `^` and its label, and `#` and its ID */
  placeTexts: Map<string, string>;
  /** Gets the labels of those definitions the layouts hold */
  held: Set<string>;
  /** The lines export put there */
  added?: ReadonlySet<number>;
  /** Whether its lists are indented by tabs */
  tabs?: boolean;
  /** The first line after the frontmatter and its blank lines */
  bodyStart?: number;
  /** For a note's, how the paper writes most of its emphasis */
  inNote?: { emphasis?: UsualEmphasis };
}

/**
 * Notes on each of `tokens` how its source lays it out, where that isn't
 * how import does. Returns the rest of the document's layout.
 */
export function noteBlockLayouts(tokens: MdToken[], { lines, lineAt, definitions, labels: links, notes, placeTexts, held, added = new Set(), tabs = false, bodyStart = 0, inNote }: BlockSource): NotedLayout {
  const document: NotedLayout = {};
  readWithDefinitions(links, notes);
  const labels = [...lines.join('\n').matchAll(/\[\^([a-zA-Z0-9_-]+)\](?!:)/g)].map(match => match[1]);
  const referenced = new Set(labels);
  const placeOf = (name: string, text: string) => {
    if (name[0] === '^' && !referenced.has(name.slice(1))) return text;
    if (!placeTexts.has(name)) placeTexts.set(name, text);
    return '[' + name + ']\n';
  };
  const markers = new Map<string, number>();
  const starts = tokens.map(token => {
    const range = token.type === 'list_item' && !token.splitPart ? token.sourceRange : undefined;
    return range && /^[ \t]*(?:([-*+])|\d{1,9}([.)]))(?=[ \t]|$)/.exec(lines[lineAt(range[0])] ?? '');
  });
  for (const start of starts) if (start) markers.set(start[1] ?? start[2], (markers.get(start[1] ?? start[2]) ?? 0) + 1);
  const most = (...of: string[]) => of.reduce((a, b) => (markers.get(b) ?? 0) > (markers.get(a) ?? 0) ? b : a);
  const bullet = most('-', '*', '+');
  if (bullet !== '-') document.bullet = bullet as '*' | '+';
  if (most('.', ')') === ')') document.delimiter = ')';
  const delimiter = document.delimiter ?? '.';

  if (hasBareChanges(lines.join('\n'))) document.bareChanges = true;

  // Where the block before ends, and what its line has up to its text
  let before: { token: MdToken; start: number; end: number; prefix: string } | undefined;
  const textsOf = new Map<MdToken, string[]>();
  // The end of each paragraph of comments' text since, by its first line
  const comments = new Map<number, number>();
  // Its lines as one text, where a comment's text is looked for in it
  let whole: ReturnType<typeof wholeText> | undefined;
  /** Where the text of the comments that starts on a line ends, with those
   *  on it and the lines after, in a quote too */
  const commentsEnd = (line: number): number | undefined => {
    if (comments.has(line)) return comments.get(line);
    if (!/^[ \t>]*(?:\{x\})?\{#[^\s{}>]+>>/.test(lines[line])) return undefined;
    const { text, starts } = whole ??= wholeText(lines);
    const from = text.indexOf('>>', starts[line]) + 2, close = findMatchingClose(text, from);
    return close === -1 ? undefined : line + text.slice(starts[line], close).split('\n').length;
  };
  const definitionEnds = new Map(definitions.map(([start, end]) => [start, end]));
  const gapFrom = (from: number, to: number) => {
    const at = Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k).filter(line => !added.has(line));
    const past = (end: number | undefined, k: number) => end === undefined ? undefined : k + end - at[k];
    return gapOf(at.map(line => lines[line]), placeOf, k => past(commentsEnd(at[k]), k), k => past(definitionEnds.get(at[k]), k));
  };
  // What a paper starts with that export leaves out of a quote, as a table,
  // which any other quote has below the block before it (see noteBelow)
  const quotedBefore = (to: number): string | undefined => {
    const quoted = lines.slice(bodyStart, to);
    return quoted.every(line => /^[ \t]*(?:>|$)/.test(line)) ? quoted.map(line => line + '\n').join('') : undefined;
  };
  // The lines the layouts hold, of which those of definitions matter
  const heldLines = new Set<number>();
  const hold = (from: number, to: number) => { for (let line = from; line < to; line++) heldLines.add(line); };
  // The column of the text of the open item at each level, and its number
  let columns: number[] = [];
  let numbers: Array<number | undefined> = [];
  // The marker and the column of the last item at each level, which import
  // gives the next one too
  let markersAt: Array<{ mark: string; column: number; text: number }> = [];
  // The lines of each block a list item holds that Word doesn't show
  const hidden = new Set<number>();
  for (const token of tokens) for (const [from, to] of token.itemDropped ?? []) for (let line = lineAt(from); line < lineAt(to); line++) hidden.add(line);
  /** Notes those before line `to`, and what export leaves out of a quote,
   *  as below the block before them */
  const noteBelow = (to: number): void => {
    if (!before) return;
    let end = before.end;
    for (let line = before.end; line < to; line++) {
      const past = commentsEnd(line);
      if (past !== undefined) line = past - 1;
      else if (NOTE_DEFINITION.test(lines[line])) line = noteDefinitionEnd(lines, line) - 1;
      else if (lines[line].trim() && (hidden.has(line) || /^[ \t]*>[ \t>]*[^ \t>]/.test(lines[line]))) end = line + 1;
    }
    if (end === before.end) return;
    before.token.layout = { ...before.token.layout, below: lines.slice(before.end, end).map(line => '\n' + line).join('') };
    hold(before.end, end);
    before.end = end;
  };
  let began = false;
  // The blocks of the last change that goes over more than one
  let parts: Array<[token: MdToken, part: ChangePart]> = [];
  let lead: { token: MdToken; texts: string[]; joins: string[]; usual: boolean } | undefined;
  // The block before the first of the fences before a block, or none
  let fencedAfter: { block: typeof before } | undefined;
  // The first of the directives of a paragraph's indent before a block
  let indentFrom: number | undefined;
  // The last block Word shows, and whether it's in a section and in a
  // style's block that aren't closed yet
  let shown: MdToken | undefined;
  const inOpen = { section: false, style: false };
  const leaveOpen = (kind: keyof typeof inOpen): void => {
    if (inOpen[kind] && shown) shown.layout = { ...shown.layout, open: true };
    inOpen[kind] = false;
  };
  for (const [k, token] of tokens.entries()) {
    const range = token.sourceRange;
    let start = range ? lineAt(range[0]) : -1;
    let end = range ? Math.min(lineAt(range[1]), lines.length) : -1;
    // A grid table's lines are one when it's read, which has none after it at the end
    if (token.sourceFormat === 'grid' && end === start) while (end < lines.length && /^[ \t]*[+|]/.test(lines[end])) end++;
    if (range && end > start && !token.rows) {
      const opensAbove = before && start > before.end ? changeOpenedAt(lines[before.end - 1])?.[0] : undefined;
      // On the first paragraph of one of more, which import writes them as
      const closesBelow = token.splitPart && tokens[k - 1]?.sourceRange?.[0] !== range[0] && /^[ \t>]*(?:\+\+|--|~~)\}(?:\{@[^{}]*\})?[ \t]*$/.test(lines[end - 1]);
      if (opensAbove !== undefined || closesBelow) token.layout = { ...opensAbove !== undefined ? { opensAbove } : {}, ...closesBelow ? { closesBelow } : {} };
    }
    if (added.has(start)) continue;
    const isPartOf = (other: MdToken | undefined) => !!token.splitPart && !!other?.splitPart && other.sourceRange?.[0] === range?.[0];
    // One of the blocks a change goes over, which is on lines of its own
    if (token.splitPart && !isPartOf(tokens[k - 1])) {
      let count = 1;
      while (isPartOf(tokens[k + count])) count++;
      const found = end > start ? changeParts(lines, start, end) : [];
      parts = found.length === count && count > 1 ? found.map((part, n) => [tokens[k + n], part]) : [];
    }
    const part = token.splitPart && parts.find(([one]) => one === token)?.[1];
    if (part) {
      ({ start, end } = part);
      if (isPartOf(tokens[k - 1])) before = undefined;
    }
    if (!range || end <= start || !part && isPartOf(tokens[k - 1])) {
      before = isPartOf(tokens[k - 1]) && !isPartOf(tokens[k + 1]) && end > start ? { token, start, end, prefix: '' } : undefined;
      began = true;
      if (token.type !== 'list_item' && !token.listContinuation) columns = numbers = markersAt = [];
      continue;
    }
    // A rule in a note, which Word doesn't show
    if (inNote && token.type === 'hr' && before) {
      for (let line = start; line < end; line++) hidden.add(line);
      continue;
    }
    noteBelow(start);
    const layout: BlockLayout = {};
    if (part && isPartOf(tokens[k - 1]) && !tokens[k - 1].criticParaMark) {
      const last = tokens[k - 1].runs[tokens[k - 1].runs.length - 1]?.type;
      if ((last === 'critic_add' || last === 'critic_del') && token.runs[0]?.type === last) layout.goesOn = part.lineEnds;
    }
    // With a tracked line end before it, it's in the text of the first one
    // before it that has none, as in {++a, a blank line and b++}
    const isJoined = !!part && isPartOf(tokens[k - 1]) && !!tokens[k - 1].criticParaMark;
    const noteText = (written: string[]) => {
      const texts = part ? written.map(text => part.opener + text + part.closer) : written;
      Object.assign(layout, formsOf(texts));
      const breaks = token.type === 'table' ? breaksAsWritten(texts) : undefined;
      if (breaks) layout.breaks = breaks;
      textsOf.set(token, texts);
    };
    /** What is between this part and the one before it (see
     *  BlockLayout.seam), where that isn't a blank line */
    const seamBefore = (): string | undefined => {
      const last = parts.find(([one]) => one === tokens[k - 1])?.[1];
      if (!last || last.end >= start) return undefined;
      const [spaces, tail] = changeOpenedAt(lines[last.end - 1]) ?? ['', spacesAtEnd(lines[last.end - 1])];
      const seam = (spaces && spaces + '\r') + tail + '\n' + lines.slice(last.end, start).map(line => line + '\n').join('') + /^[ \t>]*/.exec(lines[start])![0];
      const standard = inNote ? '' : token.type === 'blockquote' ? (token.listContinuation ? indent : '') + '> '.repeat(token.level ?? 1) : indent;
      return seam !== '\n' + standard.trimEnd() + '\n' + standard && SEAM.test(seam) ? seam : undefined;
    };
    /** Adds this part's text and its lines' ends, `all`, to those of the
     *  one it's in the text of, whether it's in one */
    const joinPart = (all: ReturnType<typeof allJoinsOf> = { joins: [], usual: true }): boolean => {
      if (!part) return false;
      const texts = textsOf.get(token) ?? [];
      if (!isJoined || !lead) {
        lead = { token, texts: [...texts], joins: [...all.joins], usual: all.usual };
        return false;
      }
      pushAll(lead.texts, texts);
      pushAll(lead.joins, all.joins);
      lead.usual &&= all.usual;
      const own = { ...lead.token.layout, ...formsOf(lead.texts), ...lead.usual ? {} : { joins: lead.joins } };
      // Its end is the last one's, and each one's before is in the seam
      delete own.after;
      if (layout.after) own.after = layout.after;
      lead.token.layout = Object.keys(own).length > 0 ? own : undefined;
      const seam = seamBefore();
      if (seam) token.layout = { seam };
      textsOf.delete(token);
      textsOf.set(lead.token, lead.texts);
      return true;
    };
    const sameLine = !!before && start < before.end;
    const fence = (isCommentAlone(token) || token.itemFence !== undefined) && end === start + 1 && FENCE_LINE.test(lines[start]);
    if (fence) fencedAfter ??= { block: before };
    else if (isCommentAlone(token) && !TABLE_DIRECTIVE.test(lines[start]) && !INDENT_DIRECTIVE.test(lines[start])) fencedAfter = undefined;
    if (token.itemFence !== undefined) continue;
    const isDirective = isCommentAlone(token) && end === start + 1 && (TABLE_DIRECTIVE.test(lines[start]) || INDENT_DIRECTIVE.test(lines[start]));
    const leads = !began && !inNote && !isDirective;
    // Comments' text, which is between the blocks around it
    if (holdsOnlyCommentBodies(token) && !sameLine && (before || leads || fencedAfter)) {
      comments.set(start, end);
      continue;
    }
    const inList = token.type === 'list_item' && !!before && (before.token.type === 'list_item' || !!before.token.listContinuation);
    if (fencedAfter && !isCommentAlone(token)) {
      const { block } = fencedAfter;
      fencedAfter = undefined;
      const from = block?.end ?? bodyStart;
      let to = indentFrom ?? start;
      if (token.type === 'table') for (let line = start - 1; line >= from && (!lines[line].trim() || TABLE_DIRECTIVE.test(lines[line])); line--) if (lines[line].trim()) to = line;
      const above = (!block || !isCommentAlone(block.token)) ? gapFrom(from, to) : undefined;
      if (above !== undefined) {
        layout.above = above;
        hold(from, to);
      }
    } else if (before && !isCommentAlone(token) && !isCommentAlone(before.token)) {
      if (sameLine) {
        if (start === before.start) layout.above = null;
      } else {
        let to = start;
        if (token.type === 'table') {
          const first = lines.slice(before.end, start).findIndex(line => TABLE_DIRECTIVE.test(line));
          if (first !== -1) to = before.end + first;
        }
        if (indentFrom !== undefined) to = indentFrom;
        const above = gapFrom(before.end, to);
        const inQuotes = token.type === 'blockquote' && before.token.type === 'blockquote' && !/[^\s>]/.test(above ?? '');
        if (!inQuotes && above !== undefined && (!above.includes('>') || token.type === 'code_block' || /[^\s>]/.test(above) || !!before.token.layout?.below) && (above !== '\n' || inList && token.listStart && (token.level ?? 1) <= levelOf(before.token)) && !(inList && !inNote && above === '' && !before.token.layout?.below && !(token.listStart && (token.level ?? 1) <= levelOf(before.token)))) {
          layout.above = above;
          if (above === '' && (indentFrom !== undefined || !adjoins(blockKindOf(before.token), blockKindOf(token)))) layout.under = blockKindOf(before.token);
          hold(before.end, to);
        }
      }
    } else if (before && !sameLine && indentFrom === undefined && !fence) {
      // Beside a comment, whose blank lines export notes with it
      const above = gapFrom(before.end, start);
      if (above !== undefined && /[^\s>]/.test(above) && fencesOn(above).length === 0 && !TABLE_DIRECTIVE.test(above)) {
        layout.above = above;
        hold(before.end, start);
      }
    }
    let from = indentFrom ?? start;
    if (indentFrom !== undefined) {
      const directives = lines.slice(indentFrom, start).map(line => line + '\n').join('');
      if (!/^<!-- (?:no-indent|indent) -->\n$/.test(directives)) layout.directives = directives;
      indentFrom = undefined;
    }
    // What the paper starts with: blank lines, comments' text, definitions
    if (!isDirective) began = true;
    if (leads) {
      if (token.type === 'table') for (let line = start - 1; line >= bodyStart && (!lines[line].trim() || TABLE_DIRECTIVE.test(lines[line])); line--) if (lines[line].trim()) from = line;
      const above = bodyStart < from ? gapFrom(bodyStart, from) ?? quotedBefore(from) : undefined;
      if (above) {
        layout.above = above;
        hold(bodyStart, from);
      }
    }
    // Under its label, or on more than its line, which import starts so
    if (inNote && token === tokens[0]) {
      if (start > 0) {
        layout.above = lines.slice(0, start).map(line => line + '\n').join('');
        hold(0, start);
      }
      else if (end > start + 1) layout.above = null;
    }
    // A table's directives, which are between it and the block before
    if (isCommentAlone(token) && TABLE_DIRECTIVE.test(lines[start]) && end === start + 1) continue;
    if (isCommentAlone(token) && INDENT_DIRECTIVE.test(lines[start]) && end === start + 1) {
      indentFrom ??= start;
      continue;
    }
    const section = isCommentAlone(token) ? SECTION_DIRECTIVE.exec(token.runs[0].text) : null;
    if (section) {
      const kind = section[2].toLowerCase() === 'style' ? 'style' : 'section';
      if (section[1]) inOpen[kind] = false;
      else {
        leaveOpen(kind);
        inOpen[kind] = true;
      }
    } else if (!isCommentAlone(token)) shown = token;
    // Of a paragraph a change splits, the first part has what's before it,
    // and the last what's after
    if (token.splitPart && !part) {
      if (token.type !== 'list_item' && !token.listContinuation) columns = numbers = markersAt = [];
      if (Object.keys(layout).length > 0) token.layout = { ...token.layout, ...layout };
      before = isPartOf(tokens[k + 1]) ? undefined : { token, start, end, prefix: '' };
      continue;
    }
    let prefix = '';
    const text = lines[start].slice(sameLine ? before!.prefix.length : 0);
    if (token.type === 'list_item') {
      const level = token.level ?? 1;
      const marker = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]*)/.exec(text);
      if (marker) {
        // With its box, or the #s of a heading, which Word has as its text
        const more = token.taskChecked !== undefined ? /^\[[ xX]\][ \t]*/ : token.runs[0]?.text[0] !== '#' && token.runs.length > 0 ? /^#{1,6}[ \t]+/ : undefined;
        const written = marker[0] + (more?.exec(text.slice(marker[0].length))?.[0] ?? '');
        const box = token.taskChecked === undefined ? '' : token.taskChecked ? '[x] ' : '[ ] ';
        const previous = token.listStart ? undefined : numbers[level - 1];
        const number = token.ordered ? previous === undefined ? token.startNumber ?? 1 : previous + 1 : undefined;
        const parent = columns[level - 2] ?? 0, last = markersAt[level - 1];
        const open = last && /[-*+]/.test(last.mark) === (number === undefined) ? last : undefined;
        const column = open && open.column >= parent && open.column < Math.min(parent + 4, open.text) ? open.column : parent;
        const indent = sameLine ? '' : tabs ? '\t'.repeat(level - 1) : ' '.repeat(column);
        const own = indent + (number === undefined ? open?.mark ?? bullet : number + (open?.mark ?? delimiter)) + (tabs ? '\t' : ' ') + box;
        const isEmpty = token.runs.length === 0 && token.taskChecked === undefined;
        // With nothing else on its line, as a quote in it
        const alone = !text.slice(written.length).trim();
        // In a note, Word has it as a paragraph
        if (inNote) layout.first = written;
        else if (isEmpty ? alone ? text.slice(0, end === start + 1 ? undefined : written.length) !== own.trimEnd() : written.trimEnd() !== own.trimEnd() : written !== own) {
          layout.first = number !== undefined && marker[2].slice(0, -1) === String(number) ? marker[1] + '#' + marker[2].slice(-1) + written.slice(marker[1].length + marker[2].length) : written;
        }
        const next = tokens[k + 1]?.sourceRange;
        const rest = isEmpty && !(next && lineAt(next[0]) === start) ? text.slice(written.length).trimEnd() : '';
        if (rest) layout.hidden = rest;
        prefix = (sameLine ? before!.prefix : '') + written;
        const at = columnOf((sameLine ? before!.prefix : '') + marker[1]);
        markersAt = [...markersAt.slice(0, level - 1), { mark: marker[2].slice(-1), column: at, text: at + columnOf(marker[2] + marker[3]) }];
        // An item with no text of its own has its text one column past its marker
        columns = [...columns.slice(0, level - 1), columnOf((sameLine ? before!.prefix : '') + marker[1] + marker[2]) + (columnOf(marker[3]) || 1)];
        numbers = [...numbers.slice(0, level - 1), number];
      }
    } else if (token.listContinuation) {
      columns = columns.slice(0, token.listContinuation.level);
      markersAt = markersAt.slice(0, token.listContinuation.level);
      numbers = numbers.slice(0, token.listContinuation.level);
    } else {
      columns = numbers = markersAt = [];
    }
    const indent = tabs ? '\t'.repeat(columns.length) : inNote ? '' : ' '.repeat(columns[columns.length - 1] ?? 0);
    // A heading that is a tracked change, whose marker is in it
    if (token.criticParaMark && !(part && token.type !== 'heading')) {
      const marker = /^\{(\+\+|--)#{1,6} \1\}/.exec(text);
      if (marker) layout.first = marker[0];
      if (Object.keys(layout).length > 0) token.layout = { ...token.layout, ...layout };
      before = { token, start, end, prefix };
      continue;
    }
    // The spaces before a comment are Word's, or import's, which keep it in
    // the paragraph
    const firstShown = token.runs.find(run => run.type !== 'softbreak' && !run.newline);
    const startsWithSpace = firstShown?.type === 'html_comment' || firstShown?.type === 'text' && /^[ \t]/.test(firstShown.text);
    // Raw HTML's lines are its text
    const isHtml = isCommentAlone(token) || token.runs.length > 0 && token.runs.every(run => run.rawHtml);
    if (!isHtml && (token.type === 'paragraph' || token.type === 'list_item' || token.type === 'heading')) {
      const underlined = token.type === 'heading' && !/^ {0,3}#/.test(lines[start]);
      if (token.type === 'heading') {
        const written = underlined ? /^[ \t]*/.exec(text)![0] : /^ {0,3}#{1,6}[ \t]*/.exec(text)![0];
        if (inNote || written !== '#'.repeat(token.level ?? 1) + ' ') layout.first = written;
      } else if (token.type === 'paragraph') {
        // And the #s of a heading in a list item, which Word has as a paragraph
        const written = /^[ \t]*(?:#{1,6}(?:[ \t]+|$))?/.exec(text)![0];
        if (written !== indent && !startsWithSpace) layout.first = written;
      }
      const textEnd = underlined ? end - 1 : end;
      const last = lines[textEnd - 1];
      const after = token.type === 'heading' && !underlined ? afterText(text, token.headingLabel, true)
        : afterText(last, token.headingLabel) + (underlined ? '\n' + lines[end - 1] : '');
      if (after && !(token.type === 'list_item' && token.runs.length === 0)) layout.after = after;
      const first = sameLine ? text.slice(prefix.length - before!.prefix.length) : prefix ? lines[start].slice(prefix.length) : lines[start].slice(layout.first?.length ?? (token.type === 'heading' ? (token.level ?? 1) + 1 : indent.length));
      // Raw HTML's around its images are line breaks in Word
      const besideImages = token.runs.every(run => run.rawHtml || run.type === 'image' && run.imageSyntax === 'html');
      const breaks = besideImages ? Array.from({ length: textEnd - start - 1 }, () => true) : lineEndsAmong(token.runs, lines.slice(start, textEnd));
      const own = [first, ...withoutPrefixes(lines.slice(start + 1, textEnd), breaks, /^[ \t]*/)].join('\n');
      noteText([token.type === 'heading' && !underlined ? own.slice(0, own.length - after.length) : own]);
      const joins = joinsOf(lines, start, textEnd, breaks, /^[ \t]*/, indent);
      if (joins) layout.joins = joins;
      if (joinPart(allJoinsOf(lines, start, textEnd, breaks, /^[ \t]*/, indent))) {
        before = { token, start, end, prefix };
        continue;
      }
    }
    noteBareLatex(token.runs, lines.slice(start, end).join('\n').slice(prefix.length));
    // The comments whose text is on its lines, in a quote not those export
    // moved there from paragraphs of their own
    if (token.type !== 'code_block' && token.type !== 'table') {
      const texts = [...lines.slice(start, end).join('\n').matchAll(COMMENT_TEXT_START)].map(match => match[1]);
      const ended = token.runs.flatMap(run => run.type === 'comment_range_end' && run.commentId !== undefined ? [run.commentId] : []);
      if (texts.join('\n') !== ended.join('\n')) layout.comments = texts;
    }
    if (token.type === 'code_block') {
      const code = token.runs[0]?.text ?? '';
      const codeLines = code.split('\n').slice(0, code.endsWith('\n') ? -1 : undefined), language = token.language ?? '';
      let codeEnd = end;
      while (codeEnd > start + 1 && !lines[codeEnd - 1].trim() && codeEnd - start > codeLines.length + (/^[ \t>]*(?:`{3}|~{3})/.test(lines[start]) ? 1 : 0)) codeEnd--;
      const fence = fenceOf(lines.slice(start, codeEnd), codeLines, language, codeBlockMarkdown(codeLines, language));
      if (fence) layout.fence = fence;
    }
    if (token.type === 'hr') {
      const written = lines[start].trimEnd();
      if (written !== '---') layout.first = written;
    }
    if (token.type === 'blockquote' && before && !sameLine) {
      // The lines of the quote before it in the quote
      const between = lines.slice(before.end, start);
      if (before.token.type === 'blockquote' && between.every(line => /^[ \t>]*>[ \t]*$/.test(line)) && !(between.length === 1 && !token.quoteStart && before.token.level === token.level
        && between[0].trimStart() === '> '.repeat(token.level ?? 1).trimEnd())) {
        layout.above = between.map(line => line + '\n').join('');
        if (!layout.above) layout.under = 'quote';
      }
    }
    // Not an alert's with text on its marker's line
    const quoteStart = token.type !== 'blockquote' ? undefined : !token.alertLead ? start : /\]\s*$/.test(lines[start]) ? start + 1 : undefined;
    if (token.alertLead) {
      const written = ALERT_LINE.exec(lines[start])?.[0];
      const standard = (token.listContinuation ? indent : '') + '> '.repeat(token.level ?? 1) + toGfmAlertMarker(token.alertType!);
      if (written !== undefined && written !== standard + (written === lines[start] ? '' : ' ')) layout.alert = written;
    }
    const quotedCode = quoteStart === start && /^[ \t>]*(?:`{3,}|~{3,})/.test(lines[start]);
    if (quotedCode) {
      const code = token.runs.map(run => run.type === 'hardbreak' ? '\n' : run.text).join('').split('\n');
      const [opener] = /^[ \t>]*(?:`{3,}|~{3,})[ \t]*/.exec(lines[start])!;
      const fence = fenceOf(lines.slice(start, end), code, lines[start].slice(opener.length), '');
      if (fence) layout.fence = { ...fence, open: lines[start] };
    } else if (quoteStart !== undefined && quoteStart < end) {
      const standard = (token.listContinuation ? indent : '') + '> '.repeat(token.level ?? 1);
      const own = sameLine && quoteStart === start;
      const written = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})(?:[ \t]+|$))*/.exec(own ? text : lines[quoteStart])![0];
      if ((inNote || written !== (own ? standard.trimStart() : standard)) && token.runs.length > 0 && !startsWithSpace) layout.first = written;
      const after = spacesAtEnd(lines[end - 1]);
      if (after) layout.after = after;
      const joins = joinsOf(lines, quoteStart, end, lineEndsAmong(token.runs, lines.slice(start, end)).slice(quoteStart - start), /^[ \t>]*/, inNote ? '' : standard, inNote ? '' : standard);
      if (joins) layout.joins = joins;
    }
    if (token.type === 'blockquote') {
      const own = [lines[start].replace(/^[ \t>]*/, ''), ...withoutPrefixes(lines.slice(start + 1, end), lineEndsAmong(token.runs, lines.slice(start, end)), /^[ \t>]*/)].join('\n').replace(/^\[![A-Za-z]+\]\s*/, '');
      noteText([own]);
      const standard = inNote ? '' : (token.listContinuation ? indent : '') + '> '.repeat(token.level ?? 1), from = quoteStart ?? start;
      if (joinPart(allJoinsOf(lines, from, end, lineEndsAmong(token.runs, lines.slice(start, end)).slice(from - start), /^[ \t>]*/, standard, standard))) {
        before = { token, start, end, prefix };
        continue;
      }
    }
    if (token.type === 'table') {
      let first = start;
      for (let line = start - 1; line >= 0 && (!lines[line].trim() || TABLE_DIRECTIVE.test(lines[line])); line--) if (lines[line].trim()) first = line;
      const directives = lines.slice(first, start).map(line => line + '\n').join('');
      let from = k - 1;
      while (from >= 0 && isCommentAlone(tokens[from]) && !TABLE_DIRECTIVE.test(tokens[from].runs[0].text)) from--;
      if (from >= 0 && from < k - 1 && isCommentAlone(tokens[from]) && !directives) {
        const past = lineAt(tokens[from + 1].sourceRange![0]);
        let first = past;
        for (let line = past - 1; line >= bodyStart && (!lines[line].trim() || TABLE_DIRECTIVE.test(lines[line])); line--) first = line;
        layout.hoisted = [lines.slice(first, past).map(line => line + '\n').join(''), k - 1 - from];
      }
      if (directives !== directivesOf(directives) + (directives ? '\n' : '') || token.html && directives) layout.directives = directives;
    }
    if (token.type === 'table' && token.sourceFormat === 'grid') {
      let last = start;
      while (last < lines.length && /^[ \t]*[+|]/.test(lines[last])) last++;
      const cells = last > start ? readGridTableCells(lines.slice(start, last)) : undefined;
      if (cells) noteText(cells.flat());
    }
    // The indent of its lines, as in a list item, which Word has it after
    let tableIndent = token.type === 'table' ? /^[ \t]*/.exec(lines[start])![0] : '';
    if (token.html) {
      const html = htmlLayoutOf(token.html.source, token.html.indent);
      if (html) layout.html = html;
      const written = cellHtmlOf(token.html.source), formatted = cellHtmlOf(token.html.formatted);
      token.rows?.forEach((row, r) => row.cells.forEach((cell, c) => {
        const own = written?.[r]?.[c], now = formatted?.[r]?.[c];
        if (own !== undefined && now !== undefined && (own !== now || !isPlainCell(own, html?.bare))) cell.written = [own, now];
      }));
      if (tableIndent.endsWith(token.html.indent)) tableIndent = tableIndent.slice(0, tableIndent.length - token.html.indent.length);
    }
    if (tableIndent) layout.first = tableIndent;
    if (token.type === 'table' && token.sourceFormat === 'pipe') {
      const rows = lines.slice(start, start + (token.rows?.length ?? 0) + 1).map(line => line.startsWith(tableIndent) ? line.slice(tableIndent.length) : line);
      const table = pipeLayoutOf(rows), trimmed = rows.map(line => line.trimEnd());
      if (table) layout.table = table;
      const bare = (trimmed[1]?.startsWith('|') ? 0 : NO_START) | (trimmed[1]?.endsWith('|') ? 0 : NO_END);
      const cells = trimmed.map(line => pipeCells(line, bare));
      if (cells.every(row => row !== undefined)) noteText(cells.filter((_, r) => r !== 1).flatMap(row => row!.slice(0, cells[1]!.length)).map(cell => cell.trim()));
    }
    if (Object.keys(layout).length > 0) token.layout = { ...token.layout, ...layout };
    before = { token, start, end, prefix };
  }
  // The form of the most of its emphasis, or in a note, of the paper's, and
  // each block's in another
  const emphasis = inNote ? inNote.emphasis : usualEmphasis([...textsOf.values()].flat());
  if (emphasis) document.emphasis = emphasis;
  for (const [token, texts] of textsOf) {
    const forms = emphasisForms(texts, emphasis);
    if (forms) token.layout = { ...token.layout, emphasis: forms };
  }
  leaveOpen('section');
  leaveOpen('style');
  noteBelow(lines.length);
  // The definitions a note ends with, which are its own
  if (inNote && before) {
    let end = before.end;
    for (const [start, past] of definitions) if (start >= end && lines.slice(end, start).every(line => !line.trim())) end = past;
    if (end > before.end && gapFrom(before.end, end) !== undefined) {
      before.token.layout = { ...before.token.layout, below: lines.slice(before.end, end).map(line => '\n' + line).join('') };
      hold(before.end, end);
    }
  }
  let last = lines.length;
  while (last > 0 && !lines[last - 1].trim()) last--;
  if (fencedAfter?.block && inNote && !isCommentAlone(fencedAfter.block.token)) {
    // The fence that closes the note's last style's block
    const { token, end } = fencedAfter.block;
    if (gapFrom(end, lines.length) !== undefined) token.layout = { ...token.layout, below: lines.slice(end, lines.length).join('\n').trimEnd().replace(/^/, '\n') };
  }
  if (fencedAfter && !inNote) before = fencedAfter.block;
  const after = before || !began || fencedAfter ? gapFrom(before?.end ?? bodyStart, lines.length) ?? (before ? undefined : quotedBefore(lines.length)) : undefined;
  if (after?.trim()) {
    // Without the line end after the last line, which split made a line of
    const end = '\n' + after.slice(0, -1);
    const notes = after.split('\n').flatMap(line => notePlacedOn(line) ?? []);
    document.end = end;
    document.usualEnd = end === '\n' + [...notes].sort(compareNoteLabels).map(label => '\n[^' + label + ']\n').join('') && notes.length === new Set(labels).size;
    if (!document.usualEnd) hold(before?.end ?? bodyStart, lines.length);
  } else {
    const end = lines.slice(Math.max(0, last - 1)).map((line, k) => k === 0 ? '' : '\n' + line).join('');
    if (last > 0 ? end !== '\n' : lines.length === 1) document.end = end;
  }
  for (const [start, , label] of definitions) if (heldLines.has(start)) held.add(label);
  readWithDefinitions([]);
  return document;
}
