// How a paper's Markdown lays out its blocks, which Word has no place for:
// the blank lines before each, its markers and indents, and how its lines
// end. Word holds the text, and import writes it with a layout of its own,
// so export marks each block the paper lays out otherwise, and import lays
// it out as marked. The mark is a hidden bookmark at the start of the
// block's paragraph, so it goes wherever Word's edits move the paragraph,
// and what it says is in a custom property, once for all the blocks laid out
// alike. A table and a block of code have one at each end, as either can be
// deleted, and a table's row one of its own. It holds no text of the paper's
// but what Word gets nothing of, as code in a list item. An equation, and a
// citation, link or image that Word holds in a form of its own, has such a
// mark before it too, with how the paper writes it, which import writes
// while that still reads as what Word has.
import { pushAll } from './arrays';
import { shortHash } from './libreoffice';
import { keepParagraphEdgeWhitespace } from './html-entities';
import { getDisplayWidth, readGridTableCells } from './grid-table-preprocess';
import { findMatchingClose } from './critic-markup';
import { compareNoteLabels, holdsOnlyCommentBodies, type LinkDefinitionLines, type MdRun, type MdTableRow, type MdToken, withoutCommentBodyLines } from './md-to-docx-parse';
import { breaksAsWritten, breakWriter, isBreaks } from './break-forms';
import { codeForms, type CodeForms, codeWriter, isCodeForms } from './code-forms';
import { adjoins, type BlockKind, breaksParagraph, codeBlockMarkdown, inlineCodeMarkdown, interruptsParagraph } from './converter';
import { emphasisForms, type EmphasisForms, emphasisWriter, isEmphasisForms, usualEmphasis, type UsualEmphasis } from './emphasis-forms';
import { asComment } from './embed-preprocess';
import { SECTION_MARKER } from './section-marker';
import { includeShortcode } from './inline-syntax';
import { toGfmAlertMarker } from './gfm';
import { readWithDefinitions, withoutLinksByText } from './inline-reading';
import { notDefinition, withReferencesByText } from './link-forms';
import { normalizeReference } from './markdown/text';
import { type FileForm, isFileForm } from './newlines';
import { cellHtmlOf, isPlainCell, type HtmlLayout, htmlLayoutOf, isHtmlLayout } from './html-table-layout';
import { bracedHighlights, type HighlightForm, highlightWriter, isBracedHighlights } from './highlight-forms';
import { type CommentedSpans, commentedSpans, isCommentedSpans, spanWriter } from './commented-spans';
import { emphasizedSubstitutions, isEmphasizedSubstitutions, substitutionWriter } from './substitution-forms';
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
  /** Whether a blank line is before it in its list, for each item of a list
   *  with some, so one added in Word can take after those around it */
  loose?: boolean;
  /** The lines above it start the paper, and don't where it only does once
   *  what was before it is deleted in Word */
  leads?: true;
  /** A table's directives where comments are between them and it, with the
   *  lines before the first, and how many are */
  hoisted?: [lines: string, comments: number];
  /** An alert's marker as it's written, with what its line has before it and
   *  up to its text, or nothing for a paragraph the alert goes on in after a
   *  quote in it */
  alert?: string;
  /** The lines after it up to the end of the last block in its list item or
   *  quote that Word doesn't show, as code in a list item, which only the
   *  Markdown has */
  below?: string;
  /** How code is fenced, where that isn't as import would, or code in a
   *  quote, which Word has as the quote's text */
  fence?: Fence;
  /** The language of code, which is its own wherever other code goes */
  language?: string;
  /** What its first line starts with, up to its text. A list item's number
   *  is # where it's the next in its list. A heading's marker is in a
   *  tracked change where that's a change of its own. */
  first?: string;
  /** What a list item with nothing Word shows has on its marker's line, as
   *  a fence, which only the Markdown has, or one with text after such lines
   *  has up to that */
  hidden?: string;
  /** What is between the text of each of its lines and the next: spaces or
   *  a backslash before the line end, and the indent or markers after it */
  joins?: string[];
  /** What comes after its text: spaces, a heading's closing #s, or the
   *  underline that makes its text a heading, with the line end before it */
  after?: string;
  /** What is between a note's label and this, its first block, on its line,
   *  where that isn't a space */
  label?: string;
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
  /** A table's row's, whose mark is in the row, so it goes where that does */
  row?: RowLayout;
  /** How an HTML table's tags are written */
  html?: HtmlLayout;
  /** The characters of its text written with a backslash, or as references */
  characters?: WrittenCharacters;
  /** Its emphasis in another form than most of the paper's */
  emphases?: EmphasisForms;
  /** The same from exports whose numbers count tracked changes too */
  emphasis?: EmphasisForms;
  /** Its code in another form than import's */
  code?: CodeForms;
  /** What each of its line breaks in a line is, as <br/>, where one isn't
   *  <br> */
  breaks?: string[];
  /** Which of its highlights with no comment are in braces, or name the color
   *  they have without one (see highlight-forms.ts) */
  highlights?: HighlightForm[];
  /** Which of its substitutions are in emphasis (see substitution-forms.ts) */
  substitutions?: Array<[number, string]>;
  /** Which of its links have a comment on part of them, and which of its
   *  highlights (see commented-spans.ts) */
  links?: CommentedSpans;
  commentedHighlights?: CommentedSpans;
  /** A table's caption's, which is a paragraph after it */
  caption?: BlockLayout;
}

/** How a block of code is fenced: the line before it up to its language, or
 *  none for code that's only indented, the line after it, or none where the
 *  file ends first, and what each of its lines starts with, and what is on
 *  each blank one, in turn where that's not alike. `empty` code has no line, where Word has one of nothing. */
export interface Fence { open: string | null; close: string | null; indent?: string; blank?: string | string[]; empty?: true }

/** Code in `language` as `fence` has it, or undefined where that doesn't
 *  hold it */
export function fencedCode(code: readonly string[], language: string, { open, close, indent = '', blank = '', empty }: Fence): string | undefined {
  let blanks = 0;
  const lines = empty && code.join('') === '' && code.length === 1 ? [] : code.map(line => line ? indent + line : typeof blank === 'string' ? blank : blank[blanks++] ?? '');
  if (open === null) {
    return language || !code[0]?.trim() || !code[code.length - 1].trim() || !/^(?:(?:[ \t]*>)+ ?)?(?: {4}|\t)/.test(indent) ? undefined : lines.join('\n');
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
  // Up to its language, which can start with the space before it
  const opener = /^[ \t>]*(?:`{3,}|~{3,})/.test(lines[0]) && lines[0].endsWith(language) ? [lines[0].slice(0, lines[0].length - language.length)] : null;
  const text = code.findIndex(line => line !== '');
  if (opener && code.length === 1 && !code[0] && lines.length < 3) {
    const fence: Fence = { open: opener[0], close: lines[1] ?? null, empty: true };
    if (fencedCode(code, language, fence) === source) return fence;
  }
  // Code that's only indented can start with what would be a fence
  for (const open of opener ? [opener[0], null] : [null]) {
    const body = open !== null ? lines.slice(1) : lines, inside = body.slice(0, code.length);
    const blanks = inside.filter((_, k) => !code[k]);
    const fence: Fence = {
      open, close: open !== null ? body[code.length] ?? null : null,
      ...text !== -1 && inside[text]?.endsWith(code[text]) ? { indent: inside[text].slice(0, inside[text].length - code[text].length) } : {},
      ...blanks.length > 0 ? { blank: blanks.every(line => line === blanks[0]) ? blanks[0] : blanks } : {},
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
  /** The spaces on each side of its cells, where that isn't one */
  pad?: CellPad;
  /** The spaces and tabs after that line */
  tail?: string;
  /** Those before it that the table's other lines don't all have */
  indent?: string;
  /** Which end of each line has no |: its start, 1, its end, 2, or both, 3 */
  bare?: number;
}

/** The spaces before a cell's text and after it, how many, or as they are
 *  where some are others, as tabs */
type CellPad = [number | string, number | string];

/** How a row of a pipe table is laid out, where that isn't as its table's */
export interface RowLayout {
  /** The spaces on each side of a cell with others, by its column */
  pads?: Record<string, CellPad>;
  /** The spaces and tabs after its line */
  tail?: string;
  /** Which of an HTML table's rows it is, from 0 */
  place?: number;
  /** How many cells it's written with, where that's fewer than its header's */
  count?: number;
  /** What it has past its header's cells, which Word hasn't */
  past?: string;
  /** Which end of its line has no |, where that isn't as its table's */
  bare?: number;
  /** The spaces and tabs before its line, past its table's */
  indent?: string;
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
   *  its ID, as Word numbers its comments again once there's another. And
   *  what else tells each of those apart, and each whose replies are after
   *  it and not in it (see commentPrint), as LibreOffice gives comments'
   *  paragraphs IDs of its own, or none. And those in the order they're on
   *  the text, as it puts them, where the paper writes them in another. */
  comments?: { gaps: string[][]; of: Record<string, CommentForm>; prints?: Record<string, string>; order?: string[] };
  /** What its file has that its text lacks: a byte order mark, and the line
   *  ends Windows writes on every line, on its sections' too */
  file?: FileForm;
  /** Changes in it are credited, so one from Word is too */
  credits?: true;
  /** Its notes have marks of their own (see noteMarkName), and so has each
   *  link or citation that one before it could leave its mark to once it's
   *  deleted. So a note without one is one someone added, and a mark is that
   *  of the item after it past text someone typed between (see AFTER_TEXT). */
  own?: true;
  /** For a caption's text, which import writes by this first and then as the
   *  paper has it (see textWriter). No file holds it. */
  isFirst?: true;
  /** The include shortcodes Word has as comments, in turn */
  shortcodes?: string[];
  /** Equations, citations, links and images as the paper writes them, where
   *  import would write what Word holds of one otherwise, each by its number
   *  in the mark before it */
  written?: string[];
}

export type CommentForm = [gaps: number, byId: 0 | 1, around?: number, id?: string];

export interface CommentText { author: string; date: string; text: string }
/** What tells a comment apart from others: who wrote it and when, then its
 *  text's letters and digits, a hash of five characters each */
export function commentPrint({ author, date, text }: CommentText): string {
  const at = Date.parse(date);
  return shortHash(author + '\n' + (Number.isNaN(at) ? '' : Math.floor(at / 60_000))) + shortHash(text.replace(/[^\p{L}\p{N}]+/gu, ''));
}

/** The part of that for who wrote it and when */
const who = (print: string): string => print.slice(0, 5);

/** The ID each comment import has read had for its paragraph as exported,
 *  by its number now: by that ID, where the program that saved the file
 *  `keepsIds`, as Word does, then by what else tells it apart, and last by
 *  who wrote it and when alone, where that's one comment, as its text can be
 *  edited. Those in the paper are in the `order` they're on its text, or as
 *  it writes them. */
export function exportedCommentIds<Id>(comments: ReadonlyMap<Id, CommentText & { paraId?: string }>, prints: Readonly<Record<string, string>>, keepsIds: boolean, order: readonly string[] = []): Map<Id, string> {
  // Which an object isn't in, as its number-like keys come first
  const ids = new Map<Id, string>(), left = new Set([...order.filter(paraId => prints[paraId] !== undefined), ...Object.keys(prints).sort()]);
  let read = [...comments].map(([id, comment]) => ({ id, paraId: comment.paraId ?? '', print: commentPrint(comment) }));
  const groupsOf = <Item>(items: Iterable<Item>, keyOf: (item: Item) => string): Map<string, Item[]> => {
    const groups = new Map<string, Item[]>();
    for (const item of items) {
      const group = groups.get(keyOf(item));
      if (group) group.push(item);
      else groups.set(keyOf(item), [item]);
    }
    return groups;
  };
  const give = (id: Id, paraId: string) => {
    ids.set(id, paraId);
    left.delete(paraId);
  };
  /** Gives each comment the first left with its key, or the only one, where it's the only comment */
  const match = (keyOf: (paraId: string, print: string) => string, only = false) => {
    const paraIds = groupsOf(left, paraId => keyOf(paraId, prints[paraId])), uses = groupsOf(read, ({ paraId, print }) => keyOf(paraId, print));
    for (const alike of paraIds.values()) alike.reverse();
    read = read.filter(({ id, paraId, print }) => {
      const key = keyOf(paraId, print), alike = paraIds.get(key);
      if (!alike?.length || only && (alike.length > 1 || uses.get(key)!.length > 1)) return true;
      give(id, alike.pop()!);
      return false;
    });
  };
  if (keepsIds) match(paraId => paraId);
  // As many by one person in one minute as in the paper are each the one in
  // its place, unless more have their text in others, as once someone moves
  // them. So where one of two alike is edited, the other is still itself.
  const now = groupsOf(read, ({ print }) => who(print));
  for (const [key, paraIds] of groupsOf(left, paraId => who(prints[paraId]))) {
    const group = now.get(key), texts = groupsOf(paraIds, paraId => prints[paraId]);
    if (group?.length !== paraIds.length) continue;
    const inPlace = group.filter(({ print }, k) => print === prints[paraIds[k]]).length, anywhere = group.filter(({ print }) => texts.get(print)?.pop() !== undefined).length;
    if (inPlace === anywhere) group.forEach(({ id }, k) => give(id, paraIds[k]));
  }
  read = read.filter(({ id }) => !ids.has(id));
  match((_paraId, print) => print);
  match((_paraId, print) => who(print), true);
  return ids;
}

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
 *  undefined with none, given the names of those with one, `ids`, and the
 *  numbers of all in the order they're on the text, `places` */
export function commentLayouts(comments: ReadonlyArray<CommentText & { id: number; paraId: string; layout?: CommentLayout }>, ids: ReadonlyMap<number, string>, consecutive: ReadonlySet<string>, places: readonly number[]): DocumentLayout['comments'] {
  const uses = new Map<string, number>();
  for (const { layout } of comments) if (layout?.gaps) uses.set(JSON.stringify(layout.gaps), (uses.get(JSON.stringify(layout.gaps)) ?? 0) + 1);
  const keys = [...uses.keys()].sort((a, b) => uses.get(b)! - uses.get(a)!);
  const gaps = keys.map(key => JSON.parse(key) as string[]);
  // Whether some have an ID and some don't, which import can't tell where
  // they are in another's range
  const mixed = comments.some(comment => comment.layout?.byId) && comments.some(comment => comment.layout && !comment.layout.byId);
  const usual = gaps.every(gap => JSON.stringify(gap) === JSON.stringify(replyGapsAsImported(gap.length - 1)));
  const of: Record<string, CommentForm> = {}, prints: Record<string, string> = {};
  for (const comment of comments) {
    const { id, paraId, layout } = comment;
    if (layout && mixed || layout?.byId || layout?.around || layout?.within || layout?.gaps && !usual) {
      const own = layout.byId ? ids.get(id) : undefined, around = (layout.around ? 1 : 0) + (layout.within ? 2 : 0);
      of[paraId] = [layout.gaps && !usual ? keys.indexOf(JSON.stringify(layout.gaps)) : -1, layout.byId ? 1 : 0, ...(own !== undefined ? [around, own] : around ? [around] : []) as [number?, string?]];
    }
  }
  // With those of the same person and minute, one of which import would take for
  // it, were it deleted
  const printed = comments.map(comment => [comment.paraId, commentPrint(comment)]), noted = new Set(printed.flatMap(([paraId, print]) => of[paraId] || consecutive.has(paraId) ? [who(print)] : []));
  for (const [paraId, print] of printed) if (noted.has(who(print))) prints[paraId] = print;
  const byNumber = new Map(comments.map(({ id, paraId }) => [id, paraId])), order = places.map(id => byNumber.get(id) ?? '').filter(paraId => prints[paraId] !== undefined);
  return Object.keys(prints).length > 0 ? { gaps: usual ? [] : gaps, of, prints, ...order.some((paraId, k) => k > 0 && paraId < order[k - 1]) ? { order } : {} } : undefined;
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
const MARK_NAME = /^_MdLayout(\d+)_\d+(\+?)$/;
/** After the name import has for a mark that's after some of its paragraph's
 *  text, whose place between the blocks around it says nothing of that text's */
export const AFTER_TEXT = '+';
export const layoutMarkName = (layout: number, mark: number): string => '_MdLayout' + layout + '_' + mark;
export const isLayoutMark = (name: string): boolean => MARK_NAME.test(name);
export function layoutOfMark(name: string, layouts: DocumentLayout | undefined): BlockLayout | undefined {
  const match = MARK_NAME.exec(name) ?? ROW_NAME.exec(name), layout = match ? layouts?.blocks[Number(match[1])] : undefined;
  return layout && match![2] ? { ...layout, above: undefined, under: undefined } : layout;
}

/** The name of the mark before an equation, citation, link or image that
 *  `written` has */
const WRITTEN_NAME = /^_Md(?:Written|Cell|Stray)(\d+)_\d+$/;
export const writtenMarkName = (index: number, mark: number): string => '_MdWritten' + index + '_' + mark;
export function writtenOfMark(name: string | undefined, layouts: DocumentLayout | undefined): string | undefined {
  const isAfterText = !!name?.endsWith(AFTER_TEXT);
  const match = name === undefined || isAfterText && !layouts?.own ? null : WRITTEN_NAME.exec(isAfterText ? name.slice(0, -AFTER_TEXT.length) : name);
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

/** The name of the mark in a note, which has the ID export gave it, as Word
 *  numbers its notes again once someone adds one, and LibreOffice whenever it
 *  saves */
const NOTE_NAME = /^_MdNote(\d+)$/;
export const noteMarkName = (id: string | number): string => '_MdNote' + id;
export const noteOfMark = (name: string): string | undefined => NOTE_NAME.exec(name)?.[1];

/** The name of the mark in a table's cell with a number that table-digits or
 *  the like writes otherwise than the paper, whose `written` has the cell's
 *  Markdown in the paper, and as export wrote it */
export const cellMarkName = (index: number, mark: number): string => '_MdCell' + index + '_' + mark;
export const isCellMark = (name: string): boolean => name.startsWith('_MdCell') && WRITTEN_NAME.test(name);
/** The name of the mark of how a table's row is laid out, in its first cell */
const ROW_NAME = /^_MdRow(\d+)_\d+$/;
export const rowMarkName = (layout: number, mark: number): string => '_MdRow' + layout + '_' + mark;
export const isRowMark = (name: string): boolean => ROW_NAME.test(name);
/** The name of the mark in place of a label or a comment's range marker that
 *  Word gets nothing of, as {#sec} in text, whose `written` has it and the
 *  spaces before and after it that went with it, or of the [ before and the
 *  ]() after the text of a link that goes nowhere */
export const strayMarkName = (index: number, mark: number): string => '_MdStray' + index + '_' + mark;
export const isStrayMark = (name: string): boolean => name.startsWith('_MdStray') && WRITTEN_NAME.test(name);
const EMPTY_TARGET = /^\([ \t]*(?:<>)?(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?[ \t]*\)$/;
/** Whether what goes after a link's text, `tail`, names no place */
export const isEmptyTarget = (tail: string): boolean => EMPTY_TARGET.test(tail);
/** The formatting the ends of a link that goes nowhere can be in, a bit each */
export const FORMATS = ['bold', 'italic', 'underline', 'strikethrough', 'highlight', 'superscript', 'subscript'] as const;
export const formatBits = (formatting: { [format in typeof FORMATS[number]]?: boolean }): number => FORMATS.reduce((bits, format, k) => formatting[format] ? bits | 1 << k : bits, 0);
/** Which end of the text of a link that goes nowhere a mark's text is */
export const nowhereEnd = (text: string): 'start' | 'end' | undefined => text === '[' ? 'start' : text[0] === ']' && isEmptyTarget(text.slice(1)) ? 'end' : undefined;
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

const matches = (read: unknown, form: RegExp): read is string => typeof read === 'string' && form.test(read);
const isRecord = (read: unknown): read is Record<string, unknown> => typeof read === 'object' && read !== null && !Array.isArray(read);
const isPad = (pad: unknown): pad is CellPad => Array.isArray(pad) && pad.length === 2 && pad.every(n => typeof n === 'string' ? !/[^\s]|[\r\n]/.test(n) : Number.isInteger(n) && n >= 0 && n < 1000);
const isTail = (tail: unknown): tail is string => typeof tail === 'string' && /^[ \t]+$/.test(tail);

/** Whether a block's layout, from a document, is one */
export function isBlockLayout({ above, first, joins, after, table, characters, comments, directives, emphasis, emphases, code, fence, below, row, label, language, breaks, hidden, under, caption, open, highlights, substitutions, links, commentedHighlights, html, inline, alert, hoisted, goesOn, seam, opensAbove, closesBelow, loose }: BlockLayout): boolean {
  if (![undefined, true, false].includes(loose)) return false;
  if (opensAbove !== undefined && !(typeof opensAbove === 'string' && !/[^ \t]/.test(opensAbove)) || closesBelow !== undefined && closesBelow !== true) return false;
  if (seam !== undefined && !matches(seam, SEAM) || label !== undefined && !(typeof label === 'string' && !/[^ \t]/.test(label))) return false;
  if (goesOn !== undefined && !(Number.isInteger(goesOn) && goesOn > 0 && goesOn < 100)) return false;
  if (hoisted !== undefined && !(Array.isArray(hoisted) && typeof hoisted[0] === 'string' && Number.isInteger(hoisted[1]) && hoisted[0].endsWith('\n') && hoisted[0].split('\n').every(line => !line.trim() || TABLE_DIRECTIVE.test(line)))) return false;
  if (alert !== undefined && alert !== '' && !matches(alert, ALERT_LINE)) return false;
  if (breaks !== undefined && !isBreaks(breaks) || highlights !== undefined && !isBracedHighlights(highlights) || substitutions !== undefined && !isEmphasizedSubstitutions(substitutions) || [links, commentedHighlights].some(spans => spans !== undefined && !isCommentedSpans(spans))) return false;
  if (html !== undefined && !isHtmlLayout(html)) return false;
  if (below !== undefined && typeof below !== 'string' || open !== undefined && open !== true || inline !== undefined && inline !== true) return false;
  if (under !== undefined && !matches(under, /^[a-z]+$/)) return false;
  if (hidden !== undefined && typeof hidden !== 'string' || language !== undefined && !(typeof language === 'string' && !/[\r\n]/.test(language))) return false;
  if (fence !== undefined && !(isFenceLine(fence.open) && isFenceLine(fence.close) && [fence.indent, ...[fence.blank].flat()].every(text => text === undefined || typeof text === 'string' && !/[^ \t>]/.test(text)))) return false;
  if (code !== undefined && !isCodeForms(code)) return false;
  if ([emphasis, emphases].some(forms => forms !== undefined && !isEmphasisForms(forms))) return false;
  if (directives !== undefined && !(typeof directives === 'string' && directives.endsWith('\n') && directives.split('\n').every(line => !line.trim() || TABLE_DIRECTIVE.test(line) || INDENT_DIRECTIVE.test(line)))) return false;
  if (comments !== undefined && !(Array.isArray(comments) && comments.every(id => typeof id === 'string' && /^[^\s{}>]+$/.test(id)))) return false;
  if (characters !== undefined && !isWrittenCharacters(characters)) return false;
  if (table !== undefined && !(typeof table.rule === 'string' && (table.bare === undefined || [1, 2, 3].includes(table.bare)) && pipeCells(table.rule, table.bare)?.every(cell => RULE_CELL.test(cell))
    && (table.pad === undefined || isPad(table.pad)) && [table.tail, table.indent].every(space => space === undefined || isTail(space)))) return false;
  if (row !== undefined && !(isRecord(row) && (row.bare === undefined || [0, 1, 2, 3].includes(row.bare as number)) && (row.indent === undefined || isTail(row.indent)) && (row.pads === undefined || isRecord(row.pads) && Object.values(row.pads).every(isPad)) && (row.tail === undefined || isTail(row.tail))
    && (row.place === undefined || typeof row.place === 'number' && Number.isInteger(row.place) && row.place >= 0) && (row.count === undefined || typeof row.count === 'number' && Number.isInteger(row.count) && row.count > 0) && (row.past === undefined || typeof row.past === 'string' && !/[\r\n]/.test(row.past)))) return false;
  if (above !== null && above !== undefined && !isGap(above) || first !== undefined && !matches(first, /^(?:[\s>#*+\-\d.)[\]xX_]*|\{(\+\+|--)#{1,6} \1\})$/)
    || joins !== undefined && !(Array.isArray(joins) && joins.every(join => matches(join, /^(?:[ \t]*|\\|`)\n[ \t>]*$|^<br\s*\/?>[ \t]*$/i)))
    || after !== undefined && !matches(after, /^(?:(?:[ \t]*\{#[^\s{}>]+\})?[ \t]*(?:#+[ \t]*)?|(?:[ \t]*\{#[^\s{}>]+\})?[ \t]*\n[ \t>]*(?:=+|-+)[ \t]*)$/)) return false;
  return caption === undefined || caption.caption === undefined && isBlockLayout(caption);
}

/** The document's layouts from the text of their property, or undefined
 *  where it isn't theirs, as where another program changed it */
export function readDocumentLayout(json: string): DocumentLayout | undefined {
  try {
    const read = JSON.parse(json) as DocumentLayout;
    const isSpace = (text: unknown) => text === undefined || typeof text === 'string' && !/[^\s]/.test(text);
    if (read.comments !== undefined && !(Array.isArray(read.comments.gaps) && read.comments.gaps.every(gaps => Array.isArray(gaps) && gaps.length > 1 && gaps.every(isSpace))
      && Object.values(read.comments.of).every(of => Array.isArray(of) && of.length >= 2 && of.length <= 4 && of.every((part, k) => k === 3 ? typeof part === 'string' && /^[^\s{}>]+$/.test(part) : Number.isInteger(part)))
      && Object.values(read.comments.prints ?? {}).every(print => matches(print, /^[a-z\d]{10}$/))
      && (read.comments.order === undefined || Array.isArray(read.comments.order) && read.comments.order.every(id => typeof id === 'string')))) return undefined;
    if (!Array.isArray(read.blocks) || read.end !== undefined && !isGap(read.end) || !(read.written ?? []).every(text => typeof text === 'string')) return undefined;
    if (!read.blocks.every(isBlockLayout)) return undefined;
    const { emphasis, bullet, delimiter, bareChanges, credits, own } = read;
    if (emphasis !== undefined && !(isRecord(emphasis) && [undefined, '_'].includes(emphasis.italic as undefined) && [undefined, '__'].includes(emphasis.bold as undefined))
      || ![undefined, '*', '+'].includes(bullet) || ![undefined, ')'].includes(delimiter) || ![undefined, true].includes(bareChanges) || ![undefined, true].includes(credits) || ![undefined, true].includes(own)) return undefined;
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
  const start = line.startsWith('|'), end = /(?<!\\)\|$/.test(line) && line.length > 1;
  if (start !== !(bare & NO_START) || end !== !(bare & NO_END) || /^\s|\s$/.test(line)) return undefined;
  return line.slice(start ? 1 : 0, end ? -1 : undefined).split(/(?<!\\)\|/);
}

const RULE_CELL = /^[ \t]*(:?)-+(:?)[ \t]*$/;

/** Whether a table's line that starts with no | would be a block's */
const endsTable = (line: string): boolean => breaksParagraph(line) && !(line[0] === '<' && !interruptsParagraph(line));

/** The lines of a pipe table with cells of `texts`, laid out as `layout`
 *  says, and each row as its own of `rows` does, or undefined where its rule
 *  isn't one of the table's */
function pipeLines(texts: string[][], { rule, wide, pad: usual = [1, 1], bare: tableBare = 0, tail: ruleTail = '', indent: ruleIndent = '' }: PipeLayout, rows: ReadonlyArray<RowLayout | undefined> = []): string[] | undefined {
  const rules = pipeCells(rule, tableBare);
  if (!rules || texts.some(row => row.length !== rules.length)) return undefined;
  const lines = texts.map((row, r) => {
    const { count, past, pads, tail = '', bare: own = tableBare, indent = '' } = rows[r] ?? {};
    const shown = count !== undefined && row.slice(count).every(text => !text) ? row.slice(0, count) : row;
    // An empty cell at an end is none without its |, as one emptied in Word
    const bare = (shown[0] ? own & NO_START : 0) | (shown[shown.length - 1] || past !== undefined ? own & NO_END : 0);
    const line = shown.map((text, c) => {
      let [before, after]: CellPad = text ? [bare & NO_START && c === 0 ? 0 : usual[0], bare & NO_END && c === shown.length - 1 ? 0 : usual[1]] : [usual[0], 0];
      if (wide) {
        const space = rules[c].length - getDisplayWidth(text);
        const [, left, right] = RULE_CELL.exec(rules[c])!;
        before = !text ? space : right && !left ? Math.max(1, space - 1) : right ? Math.max(1, Math.floor(space / 2)) : 1;
        after = text ? Math.max(1, space - (before as number)) : 0;
      }
      [before, after] = pads?.[c] ?? [before, after];
      const pad = (space: number | string) => typeof space === 'string' ? space : ' '.repeat(Math.max(0, space));
      // A | right after a backslash is the cell's
      return pad(before) + text + (pad(after) || (text.endsWith('\\') ? ' ' : ''));
    }).join('|') + (past === undefined ? '' : '|' + past) + (bare & NO_END ? '' : '|') + tail;
    // Nor can a row that has none start as a block, as > 0 does. The first
    // can as any but a quote
    return indent + (bare & NO_START && !(r > 0 ? endsTable(line) : line[0] === '>') ? '' : '|') + line;
  });
  return [lines[0], ruleIndent + rule + ruleTail, ...lines.slice(1)];
}

/** How the pipe table on `source` is laid out, where that isn't as import
 *  would, with a space on each side of each cell, and each of its rows that
 *  isn't as the rest */
function pipeLayoutOf(source: string[]): { table?: PipeLayout; rows: Array<RowLayout | undefined>; cells?: string[][] } {
  const lines = source.map(line => line.trim()), bares = lines.map(line => (line.startsWith('|') ? 0 : NO_START) | (line.length > 1 && /(?<!\\)\|$/.test(line) ? 0 : NO_END));
  const bare = bares[1];
  const read = lines.map((line, k) => pipeCells(line, bares[k]));
  if (read.length < 2 || !read.every(row => row !== undefined) || read[1]!.length !== read[0]!.length || !read[1]!.every(cell => RULE_CELL.test(cell))) return { rows: [] };
  const all = [read[0]!, ...(read as string[][]).slice(2)], width = read[0]!.length, tails = source.map(spacesAtEnd);
  const cells = all.map(row => row.slice(0, width));
  const texts = cells.map(row => Array.from(read[0]!, (_, c) => (row[c] ?? '').trim()));
  const shape = all.map((row, r): RowLayout => {
    const line = r && r + 1, [indent] = /^[ \t]*/.exec(source[line])!;
    return {
      ...tails[line] ? { tail: tails[line] } : {}, ...row.length < width ? { count: row.length } : {}, ...row.length > width ? { past: row.slice(width).join('|') } : {},
      ...bares[line] !== bare ? { bare: bares[line] } : {}, ...indent ? { indent } : {},
    };
  });
  const padOf = (space: string) => /[^ ]/.test(space) ? space : space.length;
  const padsOf = (own: string, text: string): CellPad => text ? [padOf(/^\s*/.exec(own)![0]), padOf(own.slice(own.trimEnd().length))] : [padOf(own), 0];
  // The spaces most of its cells have, but for those at an end with no |
  const uses = new Map<string, number>();
  cells.forEach((row, r) => row.forEach((cell, c) => {
    const own = shape[r].bare ?? bare;
    if (!texts[r][c] || own & NO_START && c === 0 || own & NO_END && c === row.length - 1) return;
    const key = JSON.stringify(padsOf(cell, texts[r][c]));
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }));
  const [most] = [...uses].sort(([, a], [, b]) => b - a)[0] ?? ['[1,1]'];
  const [ruleIndent] = /^[ \t]*/.exec(source[1])!;
  const base: PipeLayout = { rule: lines[1], ...bare ? { bare } : {}, ...tails[1] ? { tail: tails[1] } : {}, ...ruleIndent ? { indent: ruleIndent } : {} };
  let best: { table: PipeLayout; rows: Array<RowLayout | undefined>; others: number } | undefined;
  for (const own of [{}, { wide: true as const }, ...most === '[1,1]' ? [] : [{ pad: JSON.parse(most) as CellPad }]]) {
    const table: PipeLayout = { ...base, ...own };
    let others = 0;
    const written = pipeLines(texts, table, shape.map(({ count, bare, past }) => ({ count, bare, ...past === undefined ? {} : { past: '' } })))!;
    const rows = [written[0], ...written.slice(2)].map((line, r) => {
      const pads: Record<string, CellPad> = {}, own = shape[r].bare ?? bare;
      // Not pipeCells, as a cell at an open end can start or end with a space
      line.slice(own & NO_START ? 0 : 1, own & NO_END ? undefined : -1).split(/(?<!\\)\|/).forEach((cell, c) => {
        if (c < cells[r].length && cell !== cells[r][c]) pads[c] = padsOf(cells[r][c], texts[r][c]);
      });
      others += Object.keys(pads).length;
      const row = { ...shape[r], ...Object.keys(pads).length > 0 ? { pads } : {} };
      return Object.keys(row).length > 0 ? row : undefined;
    });
    if (!best || others < best.others) best = { table, rows, others };
  }
  const { table, rows } = best!;
  return { ...table.wide || table.pad || bare || table.tail || ruleIndent || !/^\|(?: :?---:? \|)+$/.test(table.rule) ? { table } : {}, rows, cells: cells.map(row => row.map(cell => cell.trim())) };
}

/** Writes a block's text, in turn, with its characters, emphasis and code as
 *  the paper has them. A text written twice, as a caption's, has its links
 *  told from other brackets the `first` time, and named by their text the
 *  `last`, as the text is the paper's only then. */
export function textWriter(layout: Pick<BlockLayout, 'characters' | 'emphasis' | 'emphases' | 'code' | 'breaks' | 'highlights' | 'substitutions' | 'links' | 'commentedHighlights' | 'joins'> | undefined, usual: UsualEmphasis | undefined, startsBlock: (line: string, continues: boolean) => boolean, time?: 'first' | 'last'): (markdown: string, ends?: boolean) => string {
  // A table's rule the paper has in an item's or a quote's text, on a line
  // outside it, is text there
  const characters = characterWriter(layout?.characters, startsBlock, true, !!layout?.joins?.some(join => /\n[ \t>]*$/.test(join))), emphasis = emphasisWriter(layout?.emphases ?? layout?.emphasis, usual, !layout?.emphases), code = codeWriter(layout?.code), breaks = breakWriter(layout?.breaks), highlights = highlightWriter(layout?.highlights), substitutions = substitutionWriter(layout?.substitutions), links = spanWriter(layout?.links, 'link'), commentedHighlights = spanWriter(layout?.commentedHighlights, 'highlight');
  return (markdown, ends) => {
    const written = breaks(characters(emphasis(highlights(substitutions(commentedHighlights(links(code(time === 'last' ? markdown : withoutLinksByText(markdown))))))), ends));
    return time === 'first' ? written : withReferencesByText(written);
  };
}

/** `write` for a paragraph's text, which starts with what it's first given */
export function paragraphWriter(write: (markdown: string, ends?: boolean) => string): (markdown: string, ends?: boolean) => string {
  let starts = true;
  return (markdown, ends) => {
    const written = write(markdown, ends);
    if (!starts) return written;
    starts = false;
    return notDefinition(written);
  };
}

/** A pipe table as import wrote it, first in `markdown`, before its caption,
 *  laid out as `layout` says, each row as its own of `rows` does, and with
 *  its text as `write` has it, with the rows, columns and alignments it has
 *  now */
export function layOutPipeTable(markdown: string, layout: PipeLayout = { rule: '' }, rows: ReadonlyArray<BlockLayout | undefined>, write: (cell: string, row: number, column: number) => string): string {
  const all = markdown.split('\n');
  const end = all.findIndex(line => !line.startsWith('|'));
  const lines = end === -1 ? all : all.slice(0, end);
  const cells = lines.map(line => pipeCells(line));
  if (cells.length < 2 || cells.some(row => row === undefined)) return markdown;
  const texts = [cells[0]!, ...(cells as string[][]).slice(2)].map((row, r) => row.map((cell, c) => write(cell.trim(), r, c)));
  const alignment = (cell: string) => RULE_CELL.exec(cell)?.slice(1).join();
  const rules = pipeCells(layout.rule || lines[1], layout.rule ? layout.bare : 0), rule = cells[1]!;
  // One with other columns now, in its rule's style
  const alike = rules?.length === rule.length && rules.every((cell, c) => alignment(cell) === alignment(rule[c]));
  const written = alike ? layout.rule || lines[1] : '|' + rule.map(cell => /^\|:?-/.test(layout.rule) ? cell.trim() : cell).join('|') + '|';
  const laidOut = pipeLines(texts, { ...alike ? layout : {}, rule: written }, alike ? rows.map(row => row?.row) : []);
  return laidOut ? [...laidOut, ...end === -1 ? [] : all.slice(end)].join('\n') : markdown;
}

/** Text in a cell of a pipe table, whose | don't end it */
export const inPipeCell = (text: string): string => keepParagraphEdgeWhitespace(text, true, true).replace(/(?<!\\)((?:\\\\)*)\|/g, '$1\\|');
/** `text` of a cell with the spaces after what's before them at its start,
 *  as &nbsp;, as they are, as only those at the edge need references */
export const withSpacesPastEdge = (text: string): string => text.replace(/^(&(?!#(?:32|9);)(?:nbsp|#\d+);)((?:&(?:nbsp|#\d+);)*)(?=.)/, (_edge, first: string, rest: string) => first + rest.replace(/&#32;/g, ' ').replace(/&#9;/g, '\t'));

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
    if (from < at && (from === 0 || /[ \t]/.test(line[from - 1]))) at = from - spacesAtEnd(line.slice(0, from)).length;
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
const COMMENT_PLACES = /^[ \t>]*(?:\{#[^\s{}>]+\}[ \t]*)+$/;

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

/** The order import writes the text of the comments that end in a paragraph in */
export function byCommentId(a: string, b: string): number {
  const first = parseInt(a, 10), second = parseInt(b, 10);
  return !isNaN(first) && !isNaN(second) ? first - second : a.localeCompare(b);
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
 *  label alone, as [^1], but for one no text refers to, or that another of
 *  its label replaces (`isReplaced`), which Word hasn't.
 *  Each comment's text in a paragraph of its own, whose lines `comments`
 *  gives by its first, as its ID, as {#1}, and `definitionEnd` where the
 *  link's definition that starts on a line ends. Undefined where one is
 *  something else, or holds a picture's data. */
function gapOf(lines: readonly string[], placeOf: (name: string, text: string) => string, comments: (line: number) => number | undefined, definitionEnd: (line: number) => number | undefined, isReplaced: (line: number) => boolean): string | undefined {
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
      const text = lines.slice(k, end).map(line => line + '\n').join('');
      gap += isReplaced(k) ? text : placeOf('^' + label, text);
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

const WRITTEN_LABELS = new WeakMap<DocumentLayout, Map<string, string>>();
/** The label of each links' definition the layouts hold, by how it's
 *  matched, read once for the body and all its notes */
export function writtenLabels(layouts: DocumentLayout): Map<string, string> {
  let labels = WRITTEN_LABELS.get(layouts);
  if (!labels) {
    labels = new Map([layouts.end, ...layouts.blocks.flatMap(block => [block.above, block.below])]
      .flatMap(gap => gap?.includes(']:') ? linkDefinitionsIn(gap) : []).flatMap((definition): Array<[string, string]> => {
        const label = /\[((?:[^\[\]\\\n]|\\.)*)\]:/.exec(definition)?.[1];
        return label ? [[normalizeReference(label), label]] : [];
      }));
    WRITTEN_LABELS.set(layouts, labels);
  }
  return labels;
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

/** The definitions of notes in a gap, which are those no text refers to,
 *  each with its lines */
export function noteDefinitionsIn(gap: string): string[] {
  const lines = gap.split('\n'), found: string[] = [];
  for (let line = 0; line < lines.length; line++) {
    if (!NOTE_DEFINITION.test(lines[line])) continue;
    const end = noteDefinitionEnd(lines, line);
    found.push(lines.slice(line, end).join('\n').trimEnd());
    line = end - 1;
  }
  return found;
}

/** The labels of the notes the layouts hold, as Word has none of them */
export const heldNoteLabels = (layouts: DocumentLayout): string[] => [layouts.end, ...layouts.blocks.flatMap(block => [block.above, block.below])]
  .flatMap(gap => gap?.includes(']:') ? noteDefinitionsIn(gap).map(definition => NOTE_DEFINITION.exec(definition)![1]) : []);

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

/** A table's directives as import writes them, each on a line, with its
 *  numbers as it writes them, as 2, 1 or [2.0, 1] is 2 1 */
const directivesOf = (text: string): string[] => text.split('\n').filter(line => line.trim()).map(line => {
  const [, name, value] = /<!--\s*([a-z-]+):?([^]*?)\s*-->/i.exec(line) ?? ['', '', line];
  const own = name.toLowerCase() === 'table-col-widths' ? value.replace(/[[\],]+/g, ' ') : value;
  return '<!-- ' + name + ': ' + own.replace(/(?<![\w.])(?:\d+\.\d*|\.\d+)(?![\w.])/g, number => String(Number(number))).trim().replace(/\s+/g, ' ') + ' -->';
});

/** The table directives import wrote, laid out as the paper's, `written`,
 *  where they're the same, each with the line end after it */
export const layOutDirectives = (directives: string, written: string | undefined): string =>
  written !== undefined && directives && directivesOf(written).sort().join() === directivesOf(directives).sort().join() ? written : directives;

/** What is between the text of each of a paragraph's lines, from `start` up
 *  to `end`, and the next, whose text comes after `prefix`: each line end, a
 *  line break where `breaks` says, and each <br>. Undefined where they
 *  aren't as many, or where all are as import writes them, a line end with
 *  `standard` after it. */
function joinsOf(...args: Parameters<typeof allJoinsOf>): string[] | undefined {
  const all = allJoinsOf(...args);
  return all && !all.usual ? all.joins : undefined;
}

const SPACES_AT = /[ \t]*/y;
/** Those, and whether all are as import writes them */
function allJoinsOf(lines: readonly string[], start: number, end: number, breaks: readonly LineEnd[], prefix: RegExp, standard: string, afterBreak = ''): { joins: string[]; usual: boolean } | undefined {
  if (breaks.length === 0 || breaks.filter(one => typeof one !== 'string').length !== end - start - 1) return undefined;
  let line = start, past = 0, outsideCode: string | undefined;
  const joins = breaks.flatMap(one => {
    if (typeof one === 'string') {
      // With the spaces after it, which import has as text's
      outsideCode ??= lines[line].replace(/(`+)[^`]+\1/g, code => '`'.repeat(code.length));
      const at = outsideCode.indexOf(one, past);
      if (at === -1) return one;
      past = at + one.length;
      SPACES_AT.lastIndex = past;
      return one + SPACES_AT.exec(lines[line])![0];
    }
    const text = lines[line++];
    [past, outsideCode] = [0, undefined];
    if (one === null) return [];
    if (typeof one === 'number') {
      const own = prefix.exec(lines[line])![0];
      return (one > 0 || /[ \t]$/.test(text) ? IN_CODE : '') + '\n' + own.slice(0, own.length - one);
    }
    // A tab there is text, which Word has
    const spaces = spacesAtEnd(text);
    return (!one ? spaces.slice(spaces.lastIndexOf('\t') + 1) : text.endsWith('\\') ? '\\' : / {2,}$/.exec(spaces)?.[0] ?? '') + '\n' + prefix.exec(lines[line])![0];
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

const isSectionMarker = (token: MdToken): boolean => isCommentAlone(token) && SECTION_MARKER.test(token.runs[0].text.trim());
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
  const characters = writtenCharacters(texts), code = codeForms(texts, inlineCodeMarkdown), highlights = bracedHighlights(texts), substitutions = emphasizedSubstitutions(texts), links = commentedSpans(texts, 'link'), commentedHighlights = commentedSpans(texts, 'highlight');
  return { ...characters ? { characters } : {}, ...code ? { code } : {}, ...highlights ? { highlights } : {}, ...substitutions ? { substitutions } : {}, ...links ? { links } : {}, ...commentedHighlights ? { commentedHighlights } : {} };
}
/** How a paragraph's text is written, its emphasis too, where most of the
 *  paper's is as `usual` says */
export function textForms(text: string, usual: UsualEmphasis | undefined): BlockLayout {
  const emphases = emphasisForms([text], usual);
  return { ...formsOf([text]), ...emphases ? { emphases } : {} };
}

/** Lines before a quote that are its own, of > alone, before its text */
const QUOTE_START = /^(?:[ \t]*\n)*(?:[ \t]*>[ \t>]*\n)+$/;

/** What is after a list item's marker where the next item can have it too */
export const ITEM_SPACE = /^(?: {1,4}|\t)$/;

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
  notes: ReadonlySet<string>;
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
  inNote?: { emphasis?: UsualEmphasis; label: string };
}

/**
 * Notes on each of `tokens` how its source lays it out, where that isn't
 * how import does. Returns the rest of the document's layout.
 */
export function noteBlockLayouts(tokens: MdToken[], { lines, lineAt, definitions, labels: links, notes, placeTexts, held, added = new Set(), tabs = false, bodyStart = 0, inNote }: BlockSource): NotedLayout {
  const document: NotedLayout = {};
  readWithDefinitions(links, notes);
  // Not where a line starts with one and a colon, which defines it
  const labels = [...lines.join('\n').matchAll(/(^[ \t>]*)?\[\^([a-zA-Z0-9_-]+)\](:?)/gm)].flatMap(([, start, label, colon]) => start !== undefined && colon ? [] : [label]);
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
  const textsOf = new Map<MdToken | MdTableRow, string[]>();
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
  // The line of the last definition of each note, which is the one Word has
  const lastDefinitions = new Map(lines.flatMap((line, k): Array<[string, number]> => { const label = NOTE_DEFINITION.exec(line)?.[1]; return label === undefined ? [] : [[label, k]]; }));
  const gapFrom = (from: number, to: number) => {
    const at = Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k).filter(line => !added.has(line));
    const past = (end: number | undefined, k: number) => end === undefined ? undefined : k + end - at[k];
    return gapOf(at.map(line => lines[line]), placeOf, k => past(commentsEnd(at[k]), k), k => past(definitionEnds.get(at[k]), k), k => at[k] !== lastDefinitions.get(NOTE_DEFINITION.exec(lines[at[k]])![1]));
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
  let markersAt: Array<{ mark: string; space?: string; column: number; text: number }> = [];
  // The lines of each block a list item holds that Word doesn't show
  const hidden = new Set<number>();
  for (const token of tokens) for (const [from, to] of token.itemDropped ?? []) for (let line = lineAt(from); line < lineAt(to); line++) hidden.add(line);
  /** Notes those before line `to`, what export leaves out of a quote, and
   *  the quote's lines with no text after its last, as below the block
   *  before them */
  const addBelow = (block: { token: MdToken; end: number }, to: number) => {
    block.token.layout = { ...block.token.layout, below: (block.token.layout?.below ?? '') + lines.slice(block.end, to).map(line => '\n' + line).join('') };
    hold(block.end, to);
    block.end = to;
  };
  const noteBelow = (to: number): void => {
    if (!before) return;
    let end = before.end;
    // The lines of a > alone a quote ends with, where no more of it follows
    if (before.token.type === 'blockquote') {
      while (end < to && /^[ \t]*>[ \t>]*$/.test(lines[end])) end++;
      if (/^[ \t]*>/.test(lines[end] ?? '')) end = before.end;
    }
    for (let line = end; line < to; line++) {
      const past = commentsEnd(line);
      if (past !== undefined) line = past - 1;
      else if (NOTE_DEFINITION.test(lines[line])) line = noteDefinitionEnd(lines, line) - 1;
      else if (lines[line].trim() && (hidden.has(line) || /^[ \t]*>[ \t>]*[^ \t>]/.test(lines[line]))) end = line + 1;
    }
    if (end === before.end) return;
    addBelow(before, end);
  };
  let began = false;
  // The blocks of the last change that goes over more than one
  let parts = new Map<MdToken, ChangePart>();
  let lead: { token: MdToken; texts: string[]; joins: string[]; usual: boolean; after?: string; isJoined?: true } | undefined;
  /** Notes how the text of one the parts after it are in the text of is
   *  written, once for all, as each time would take time in their square */
  const finishLead = () => {
    if (!lead?.isJoined) return;
    const own = { ...lead.token.layout, ...formsOf(lead.texts), ...lead.usual ? {} : { joins: lead.joins } };
    // Its end is the last one's, and each one's before is in the seam
    delete own.after;
    if (lead.after) own.after = lead.after;
    lead.token.layout = Object.keys(own).length > 0 ? own : undefined;
  };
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
  for (let from = 0, to; !inNote && from < tokens.length; from = to + 1) {
    for (to = from; tokens[to]?.type === 'list_item' || tokens[to]?.listContinuation; to++);
    // Which have one is told where the item is written (see generateParagraph)
    const items = tokens.slice(from, to).filter(token => token.type === 'list_item');
    if (items.some(token => token.blankLineBefore)) for (const token of items) token.layout = { ...token.layout, loose: false };
  }
  // A comment whose blank lines export notes with it, which is any but one in
  // an item, a quote or a note
  const isCounted = (token: MdToken) => isCommentAlone(token) && !(token.htmlCommentIndex === undefined && (!!inNote || !!token.listContinuation || token.type === 'blockquote'));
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
    // The line of a list item's text, which can be after its marker's
    const textLine = start;
    if (token.itemLine !== undefined && token.taskChecked === undefined && lineAt(token.itemLine) >= (before ? before.token.type === 'list_item' ? before.start : before.end : bodyStart)) start = lineAt(token.itemLine);
    const isPartOf = (other: MdToken | undefined) => !!token.splitPart && !!other?.splitPart && other.sourceRange?.[0] === range?.[0];
    // One of the blocks a change goes over, which is on lines of its own
    if (token.splitPart && !isPartOf(tokens[k - 1])) {
      let count = 1;
      while (isPartOf(tokens[k + count])) count++;
      const found = end > start ? changeParts(lines, start, end) : [];
      parts = found.length === count && count > 1 ? new Map(found.map((part, n) => [tokens[k + n], part])) : new Map();
    }
    const part = token.splitPart && parts.get(token);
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
      textsOf.set(token, texts);
    };
    /** Notes how the text of each of a table's rows is written, in its row */
    const noteRows = (cells: string[][], rows: ReadonlyArray<RowLayout | undefined> = []) => token.rows?.forEach((row, r) => {
      const breaks = breaksAsWritten(cells[r]), own: BlockLayout = { ...rows[r] ? { row: rows[r] } : {}, ...formsOf(cells[r]), ...breaks ? { breaks } : {} };
      if (Object.keys(own).length > 0) row.layout = own;
      textsOf.set(row, cells[r]);
    });
    /** What is between this part and the one before it (see
     *  BlockLayout.seam), where that isn't a blank line */
    const seamBefore = (): string | undefined => {
      const last = parts.get(tokens[k - 1]);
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
        finishLead();
        lead = { token, texts: [...texts], joins: [...all.joins], usual: all.usual };
        return false;
      }
      pushAll(lead.texts, texts);
      pushAll(lead.joins, all.joins);
      lead.usual &&= all.usual;
      [lead.after, lead.isJoined] = [layout.after, true];
      const seam = seamBefore();
      if (seam) token.layout = { seam };
      textsOf.delete(token);
      textsOf.set(lead.token, lead.texts);
      return true;
    };
    const sameLine = !!before && start < before.end;
    /** The first line of its directives after `past`, or its own */
    const directivesFrom = (past: number): number => {
      const first = token.type === 'table' ? lines.slice(past, start).findIndex(line => TABLE_DIRECTIVE.test(line)) : -1;
      return indentFrom ?? (first === -1 ? start : past + first);
    };
    const fence = (isCommentAlone(token) || token.itemFence !== undefined) && end === start + 1 && FENCE_LINE.test(lines[start]);
    if (fence) fencedAfter ??= { block: before };
    else if (isCounted(token) && !TABLE_DIRECTIVE.test(lines[start]) && !INDENT_DIRECTIVE.test(lines[start])) fencedAfter = undefined;
    if (token.itemFence !== undefined) continue;
    const isDirective = isCommentAlone(token) && end === start + 1 && (TABLE_DIRECTIVE.test(lines[start]) || INDENT_DIRECTIVE.test(lines[start]));
    const leads = !began && !inNote && !isDirective;
    // Comments' text, which is between the blocks around it
    if (holdsOnlyCommentBodies(token) && !sameLine && (before || leads || fencedAfter)) {
      comments.set(start, end);
      continue;
    }
    const inList = token.type === 'list_item' && !!before && (before.token.type === 'list_item' || !!before.token.listContinuation);
    if (fencedAfter && !isCounted(token) && !isDirective && !fence) {
      const { block } = fencedAfter;
      fencedAfter = undefined;
      const from = block?.end ?? bodyStart;
      let to = indentFrom ?? start;
      if (token.type === 'table') for (let line = start - 1; line >= from && (!lines[line].trim() || TABLE_DIRECTIVE.test(lines[line])); line--) if (lines[line].trim()) to = line;
      const above = gapFrom(from, to);
      // After a comment, whose blank lines are noted with it, a definition or
      // a comment's text
      if (above !== undefined && (!block || !isCounted(block.token) || above.split('\n').some(line => line.trim() && !FENCE_LINE.test(line)))) {
        layout.above = above;
        hold(from, to);
      }
    } else if (before && token.type === 'list_item' && isSectionMarker(before.token)) {
      // In a list that goes on past where a section starts or ends
      const above = gapFrom(before.end, start);
      if (above !== undefined) {
        layout.above = above;
        hold(before.end, start);
      }
    } else if (before && !isCommentAlone(token) && !isCommentAlone(before.token)) {
      if (sameLine) {
        if (start === before.start) layout.above = null;
      } else {
        const to = directivesFrom(before.end), above = gapFrom(before.end, to);
        const startsQuote = token.type === 'blockquote' && QUOTE_START.test(above ?? '') && (before.token.type !== 'blockquote' || /^[ \t]*\n/.test(above!));
        const inQuotes = !startsQuote && !(inNote && !above?.includes('>')) && token.type === 'blockquote' && before.token.type === 'blockquote' && !/[^\s>]/.test(above ?? '');
        if (!inQuotes && above !== undefined && (!above.includes('>') || startsQuote || token.type === 'code_block' || /[^\s>]/.test(above) || !!before.token.layout?.below) && (above !== '\n' || inList && token.listStart && (token.level ?? 1) <= levelOf(before.token)) && !(inList && !inNote && above === '' && !before.token.layout?.below && !(token.listStart && (token.level ?? 1) <= levelOf(before.token)))) {
          layout.above = above;
          if (above === '' && (indentFrom !== undefined || token.underlined || !adjoins(blockKindOf(before.token), blockKindOf(token)))) layout.under = blockKindOf(before.token);
          hold(before.end, to);
        }
      }
    } else if (before && !sameLine && !fence) {
      // Beside a comment
      const isUncounted = [token, before.token].some(one => isCommentAlone(one) && !isCounted(one));
      const to = directivesFrom(before.end), above = gapFrom(before.end, to);
      if (above !== undefined && (/[^\s>]|^[ \t]+$/m.test(above) || isUncounted && above !== '\n' && !/^[ \t]*>/m.test(above) || token.type === 'blockquote' && QUOTE_START.test(above)) && fencesOn(above).length === 0 && !TABLE_DIRECTIVE.test(above)) {
        layout.above = above;
        hold(before.end, to);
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
        layout.leads = true;
        hold(bodyStart, from);
      }
    }
    // Under its label, or on more than its line, which import starts so
    if (inNote && token === tokens[0]) {
      if (start > 0) {
        layout.above = lines.slice(0, start).map(line => line + '\n').join('');
        if (inNote.label !== (lines[0].trim() ? ' ' : '')) layout.label = inNote.label;
        hold(0, start);
      }
      else {
        if (end > start + 1) layout.above = null;
        if (inNote.label !== ' ') layout.label = inNote.label;
      }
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
        // As import writes it after the item before it, and as it would where
        // someone deletes that one
        const asAfter = (item: typeof open, indent: string) => indent + (number === undefined ? item?.mark ?? bullet : number + (item?.mark ?? delimiter)) + (item?.space ?? (tabs ? '\t' : ' ')) + box;
        const own = asAfter(open, indent), first = asAfter(undefined, sameLine || tabs ? indent : ' '.repeat(parent));
        const isEmpty = token.runs.length === 0 && token.taskChecked === undefined;
        // With nothing else on its line, as a quote in it
        const alone = !text.slice(written.length).trim();
        // In a note, Word has it as a paragraph
        if (inNote) layout.first = written;
        // With its own number at the start of a section, or after one
        else if (number !== undefined && before && isSectionMarker(before.token)) layout.first = written;
        else if (isEmpty ? alone ? text.slice(0, end === start + 1 ? undefined : written.length) !== own.trimEnd() : written !== own || written !== first : written !== own || written !== first) {
          layout.first = number !== undefined && marker[2].slice(0, -1) === String(number) ? marker[1] + '#' + marker[2].slice(-1) + written.slice(marker[1].length + marker[2].length) : written;
        }
        if (textLine > start) layout.hidden = lines.slice(start, textLine).join('\n').slice((sameLine ? before!.prefix.length : 0) + written.length) + '\n' + /^[ \t]*(?:#{1,6}[ \t]+)?/.exec(lines[textLine])![0];
        const next = tokens[k + 1]?.itemLine ?? tokens[k + 1]?.sourceRange?.[0];
        const rest = isEmpty && !(next !== undefined && lineAt(next) === start) ? text.slice(written.length).trimEnd() : '';
        if (rest) layout.hidden = rest;
        prefix = (sameLine ? before!.prefix : '') + written;
        const at = columnOf((sameLine ? before!.prefix : '') + marker[1]);
        markersAt = [...markersAt.slice(0, level - 1), { mark: marker[2].slice(-1), space: ITEM_SPACE.test(marker[3]) ? marker[3] : open?.space, column: at, text: at + columnOf(marker[2] + marker[3]) }];
        // An item with no text of its own has its text one column past its marker
        columns = [...columns.slice(0, level - 1), columnOf((sameLine ? before!.prefix : '') + marker[1] + marker[2]) + (columnOf(marker[3]) || 1)];
        numbers = [...numbers.slice(0, level - 1), number];
        if (textLine > start) [start, prefix] = [textLine, layout.hidden!.slice(layout.hidden!.lastIndexOf('\n') + 1)];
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
    // Nor does import's tab go before a comment's in an item, as Word has the spaces past the item's
    const column = ' '.repeat(columns[columns.length - 1] ?? 0);
    if (tabs && column && isCommentAlone(token) && lines[start].startsWith(column)) layout.first = column;
    if (!isHtml && (token.type === 'paragraph' || token.type === 'list_item' || token.type === 'heading')) {
      const { underlined } = token;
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
      const closes = !underlined && (token.type === 'heading' || /#[ \t]+$/.test(layout.first ?? ''));
      const after = afterText(closes ? text : last, token.headingLabel, closes) + (underlined ? '\n' + lines[end - 1] : '');
      if (after && !(token.type === 'list_item' && token.runs.length === 0)) layout.after = after;
      const first = sameLine ? text.slice(prefix.length - before!.prefix.length) : prefix ? lines[start].slice(prefix.length) : lines[start].slice(layout.first?.length ?? (token.type === 'heading' ? (token.level ?? 1) + 1 : indent.length));
      // Raw HTML's around its images are line breaks in Word
      const besideImages = token.runs.every(run => run.rawHtml || run.type === 'image' && run.imageSyntax === 'html');
      const breaks = besideImages ? Array.from({ length: textEnd - start - 1 }, () => true) : lineEndsAmong(token.runs, lines.slice(start, textEnd));
      const own = [first, ...withoutPrefixes(lines.slice(start + 1, textEnd), breaks, /^[ \t]*/)].join('\n');
      noteText([closes ? own.slice(0, own.length - after.length) : own]);
      const joins = joinsOf(lines, start, textEnd, breaks, /^[ \t]*/, indent);
      if (joins) layout.joins = joins;
      if (joinPart(allJoinsOf(lines, start, textEnd, breaks, /^[ \t]*/, indent))) {
        before = { token, start, end, prefix };
        continue;
      }
    }
    noteBareLatex(token.runs, lines.slice(start, end).join('\n').slice(prefix.length));
    // The comments whose text is on its lines, in a quote not those export
    // moved there from paragraphs of their own, but for those with a mark of
    // their own, as they're beside its text (see inPlace)
    if (token.type !== 'code_block' && token.type !== 'table') {
      const inPlace = new Set<string | undefined>(), note = (runs: MdRun[] = []) => {
        for (const run of runs) {
          if (run.inPlace) inPlace.add(run.commentId);
          for (const side of [run.innerRuns, run.oldRuns, run.newRuns]) note(side);
        }
      };
      note(withoutCommentBodyLines(token.runs));
      const texts = [...lines.slice(start, end).join('\n').matchAll(COMMENT_TEXT_START)].flatMap(match => inPlace.has(match[1]) ? [] : [match[1]]);
      const ended = token.runs.flatMap(run => run.type === 'comment_range_end' && run.commentId !== undefined && !inPlace.has(run.commentId) ? [run.commentId] : []);
      if (texts.join('\n') !== ended.sort(byCommentId).join('\n')) layout.comments = texts;
    }
    if (token.type === 'code_block') {
      const code = token.runs[0]?.text ?? '';
      const codeLines = code.split('\n').slice(0, code.endsWith('\n') ? -1 : undefined), language = token.language ?? '';
      if (language) layout.language = language;
      let codeEnd = end;
      while (codeEnd > start + 1 && !lines[codeEnd - 1].trim() && codeEnd - start > codeLines.length + (/^[ \t>]*(?:`{3}|~{3})/.test(lines[start]) ? 1 : 0)) codeEnd--;
      const fence = fenceOf(lines.slice(start, codeEnd), codeLines, language, codeBlockMarkdown(codeLines, language));
      if (fence) layout.fence = fence;
    }
    if (token.type === 'hr') {
      const written = lines[start];
      if (written !== '---') layout.first = written;
    }
    if (token.type === 'blockquote' && before && !sameLine) {
      // The lines of the quote before it in the quote
      const between = lines.slice(before.end, start);
      if (before.token.type === 'blockquote' && between.every(line => /^[ \t>]*>[ \t]*$/.test(line)) && !(!inNote && between.length === 1 && !token.quoteStart && !token.alertLead && before.token.level === token.level
        && (token.listContinuation ? between[0].trimStart() : between[0]) === '> '.repeat(token.level ?? 1).trimEnd())) {
        layout.above = between.map(line => line + '\n').join('');
        if (!layout.above) layout.under = 'quote';
      }
      if (token.alertType && !token.alertLead && before.token.type === 'blockquote' && (before.token.level ?? 1) > (token.level ?? 1)) layout.alert = '';
    }
    // Not an alert's with text on its marker's line
    const quoteStart = token.type !== 'blockquote' ? undefined : !token.alertLead ? start : /\]\s*\\?$/.test(lines[start]) ? start + 1 : undefined;
    if (token.alertLead) {
      const line = sameLine ? text : lines[start], written = ALERT_LINE.exec(line)?.[0];
      const standard = (token.listContinuation && !sameLine ? indent : '') + '> '.repeat(token.level ?? 1) + toGfmAlertMarker(token.alertType!);
      // In a note, always, as Word shows none there
      if (written !== undefined && (inNote || written !== standard + (written === line ? '' : ' '))) layout.alert = written;
    }
    // What its first line has before its text
    const quoteMarks = quoteStart === undefined || quoteStart === end ? '' : /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})(?:[ \t]+|$))*(?:(?<=[-+*.)][ \t]+)\[[ xX]\][ \t]+)?/.exec(sameLine && quoteStart === start ? text : lines[quoteStart])![0];
    const quotedCode = quoteStart === start && (/^[ \t>]*(?:`{3,}|~{3,})/.test(lines[start]) || token.fromCode && /^(?:[ \t]*>)+ ?(?: {4}|\t)/.test(lines[start]));
    if (quotedCode) {
      const code = token.runs.map(run => run.type === 'hardbreak' ? '\n' : run.text).join('').split('\n');
      const opener = /^[ \t>]*(?:`{3,}|~{3,})[ \t]*/.exec(lines[start])?.[0];
      const fence = fenceOf(lines.slice(start, end), code, opener === undefined ? '' : lines[start].slice(opener.length), '');
      if (fence) layout.fence = opener === undefined ? fence : { ...fence, open: lines[start] };
    } else if (quoteStart !== undefined && quoteStart < end) {
      const standard = (token.listContinuation ? indent : '') + '> '.repeat(token.level ?? 1);
      const own = sameLine && quoteStart === start;
      if ((inNote || quoteMarks !== (own ? standard.trimStart() : standard)) && token.runs.length > 0 && !startsWithSpace) layout.first = quoteMarks;
      const textEnd = end - (token.underlined ? 1 : 0);
      const after = afterText(lines[textEnd - 1], undefined, !token.underlined && /#[ \t]+$/.test(quoteMarks)) + (token.underlined ? '\n' + lines[end - 1] : '');
      if (after) layout.after = after;
      const joins = joinsOf(lines, quoteStart, textEnd, lineEndsAmong(token.runs, lines.slice(start, textEnd)).slice(quoteStart - start), /^[ \t>]*/, inNote ? '' : standard, inNote ? '' : standard);
      if (joins) layout.joins = joins;
    }
    if (token.type === 'blockquote') {
      const textEnd = end - (token.underlined ? 1 : 0), breaks = lineEndsAmong(token.runs, lines.slice(start, textEnd));
      const own = [quoteStart === start ? (sameLine ? text : lines[start]).slice(quoteMarks.length) : lines[start].replace(/^[ \t>]*/, ''), ...withoutPrefixes(lines.slice(start + 1, textEnd), breaks, /^[ \t>]*/)].join('\n').replace(token.alertLead ? /^\[![A-Za-z]+\]\s*/ : '', '');
      noteText([own]);
      const standard = inNote ? '' : (token.listContinuation ? indent : '') + '> '.repeat(token.level ?? 1), from = quoteStart ?? start;
      if (joinPart(allJoinsOf(lines, from, textEnd, breaks.slice(from - start), /^[ \t>]*/, standard, standard))) {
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
      // More than one can be in another order than import's
      const own = directivesOf(directives);
      if (own.length > 1 || directives !== own.map(line => line + '\n').join('') || token.html && directives) layout.directives = directives;
    }
    if (token.type === 'table' && token.sourceFormat === 'grid') {
      let last = start;
      while (last < lines.length && /^[ \t]*[+|]/.test(lines[last])) last++;
      const cells = last > start ? readGridTableCells(lines.slice(start, last)) : undefined;
      if (cells && cells.length === token.rows?.length) noteRows(cells);
    }
    // The indent of its lines, as in a list item, which Word has it after
    let tableIndent = token.type === 'table' ? /^[ \t]*/.exec(lines[start])![0] : '';
    if (token.html) {
      const html = htmlLayoutOf(token.html.source, token.html.indent);
      if (html) layout.html = html;
      // Each its place, where they aren't all alike
      if (html && (html.rows.length > 1 || html.gaps.length > 1 || html.gaps[0]?.includes('<')) && html.of.length === token.rows?.length) token.rows.forEach((row, r) => { row.layout = { ...row.layout, row: { place: r } }; });
      const written = cellHtmlOf(token.html.source), formatted = cellHtmlOf(token.html.formatted);
      token.rows?.forEach((row, r) => row.cells.forEach((cell, c) => {
        const own = written?.[r]?.[c], now = formatted?.[r]?.[c];
        if (own !== undefined && now !== undefined && (own !== now || !isPlainCell(own, html?.bare))) cell.written = [own, now];
      }));
      if (tableIndent.endsWith(token.html.indent)) tableIndent = tableIndent.slice(0, tableIndent.length - token.html.indent.length);
    }
    const pipes = token.type === 'table' && token.sourceFormat === 'pipe' ? lines.slice(start, start + (token.rows?.length ?? 0) + 1) : undefined;
    // What they all have, as a line can have less than the first
    for (const line of pipes ?? []) while (!line.startsWith(tableIndent)) tableIndent = tableIndent.slice(0, -1);
    if (tableIndent) layout.first = tableIndent;
    if (pipes) {
      const rows = pipes.map(line => line.slice(tableIndent.length));
      const table = pipeLayoutOf(rows);
      if (table.table) layout.table = table.table;
      if (table.cells) noteRows(table.cells, table.rows);
    }
    if (Object.keys(layout).length > 0) token.layout = { ...token.layout, ...layout };
    before = { token, start, end, prefix };
  }
  finishLead();
  // The form of the most of its emphasis, or in a note, of the paper's, and
  // each block's in another
  const emphasis = inNote ? inNote.emphasis : usualEmphasis([...textsOf.values()].flat());
  if (emphasis) document.emphasis = emphasis;
  for (const [token, texts] of textsOf) {
    const forms = emphasisForms(texts, emphasis);
    if (forms) token.layout = { ...token.layout, emphases: forms };
  }
  leaveOpen('section');
  leaveOpen('style');
  // In a note, after the fence that closes its last style's block too
  if (inNote && fencedAfter?.block && !isCounted(fencedAfter.block.token)) before = fencedAfter.block;
  noteBelow(lines.length);
  // The definitions and comments' text a note ends with, which are its own
  if (inNote && before) {
    let end = before.end;
    for (const [start, past] of [...definitions, ...comments].sort((a, b) => a[0] - b[0])) if (start >= end && lines.slice(end, start).every(line => !line.trim())) end = past;
    const gap = end > before.end ? gapFrom(before.end, end) : undefined;
    if (gap !== undefined) {
      before.token.layout = { ...before.token.layout, below: (before.token.layout?.below ?? '') + '\n' + gap.slice(0, -1) };
      hold(before.end, end);
      before.end = end;
    }
  }
  let last = lines.length;
  while (last > 0 && !lines[last - 1].trim()) last--;
  // The fence that closes the note's last style's block
  if (fencedAfter?.block && inNote && !isCounted(fencedAfter.block.token) && last > fencedAfter.block.end && gapFrom(fencedAfter.block.end, lines.length) !== undefined) addBelow(fencedAfter.block, last);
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
