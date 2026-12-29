/**
 * The blocks of CommonMark, and GFM's tables, each by a rule: whether one
 * starts at a line, and, but where `silent`, its tokens, with `state.line`
 * moved past it. A `silent` rule only says whether its block would end the
 * one before, as a paragraph.
 *
 * These are markdown-it 14's rules (MIT license, see NOTICE.txt), which read
 * a container's lines by moving each line's start past the container's
 * marker, and then the blocks in them. VS Code's preview runs some of them
 * too (see host.ts), so they use only what its markdown-it's state has.
 */
import type { StateBlock } from './state-block';
import { HTML_BLOCK_NAMES, HTML_OPEN_CLOSE_TAG_RE } from './html';
import { isSpace, normalizeReference, trimSpaces } from './text';
import { type LinkTitle, parseLinkDestination, parseLinkTitle } from './link-parts';
import { isCitationLabel } from '../link-definitions';

export type RuleBlock = (state: StateBlock, startLine: number, endLine: number, silent: boolean) => boolean;

/** Whether a block that can end `block` starts at `line` */
function endsAt(state: StateBlock, block: string, line: number, endLine: number): boolean {
  for (const rule of state.md.block.ruler.getRules(block)) if (rule(state, line, endLine, true)) return true;
  return false;
}

/** Where a line's text starts, past its indent */
const textStart = (state: StateBlock, line: number) => state.bMarks[line] + state.tShift[line];
/** Whether a line is indented as code is, by four columns or more */
const isIndentedCode = (state: StateBlock, line: number) => state.sCount[line] - state.blkIndent >= 4;
const lineText = (state: StateBlock, line: number) => state.src.slice(textStart(state, line), state.eMarks[line]);

function pushInline(state: StateBlock, content: string, map?: [number, number]): void {
  const token = state.push('inline', '', 0);
  token.content = content;
  if (map) token.map = map;
  token.children = [];
}

const code: RuleBlock = (state, startLine, endLine) => {
  if (!isIndentedCode(state, startLine)) return false;
  // The blank lines after its last line aren't its
  let last = startLine + 1;
  for (let line = last; line < endLine; line++) {
    if (state.isEmpty(line)) continue;
    if (!isIndentedCode(state, line)) break;
    last = line + 1;
  }
  state.line = last;
  const token = state.push('code_block', 'code', 0);
  token.content = state.getLines(startLine, last, 4 + state.blkIndent, false) + '\n';
  token.map = [startLine, last];
  return true;
};

const fence: RuleBlock = (state, startLine, endLine, silent) => {
  const { src } = state;
  const start = textStart(state, startLine);
  const marker = src.charCodeAt(start);
  if (marker !== 0x7E /* ~ */ && marker !== 0x60 /* ` */ || isIndentedCode(state, startLine)) return false;
  const infoStart = state.skipChars(start, marker);
  const length = infoStart - start;
  const info = src.slice(infoStart, state.eMarks[startLine]);
  if (length < 3 || marker === 0x60 && info.includes('`')) return false;
  if (silent) return true;

  let line = startLine + 1;
  let closed = false;
  for (; line < endLine; line++) {
    // A line with less indent than its list item's ends it, but not a blank one
    if (!state.isEmpty(line) && state.sCount[line] < state.blkIndent) break;
    const from = textStart(state, line);
    if (src.charCodeAt(from) !== marker || isIndentedCode(state, line)) continue;
    const to = state.skipChars(from, marker);
    if (to - from >= length && state.skipSpaces(to) >= state.eMarks[line]) {
      closed = true;
      break;
    }
  }
  state.line = line + (closed ? 1 : 0);
  const token = state.push('fence', 'code', 0);
  token.info = info;
  // Its text's lines lose as much indent as the fence has
  token.content = state.getLines(startLine + 1, line, state.sCount[startLine], true);
  token.markup = src.slice(start, infoStart);
  token.map = [startLine, state.line];
  return true;
};

const LINE_FIELDS = ['bMarks', 'tShift', 'sCount', 'bsCount'] as const;
type LineFields = Pick<StateBlock, typeof LINE_FIELDS[number]>;

/** The lines a quote had left, [start, end), as its blocks would have read
 *  them */
interface LinesLeft {
  start: number;
  end: number;
  fields: LineFields;
  /** The state's lineMax in the quote, and what the quotes in it left */
  lineMax: number;
  inside: QuotesIn;
  /** What the quote was read with, on which its lines depend (see
   *  readWith) */
  with: unknown[];
}
/** What the last quote in a quote, or in the text, left, if it left any */
interface QuotesIn { left?: LinesLeft }
const quotesIn = new WeakMap<StateBlock, QuotesIn>();
/** Fewer than so many are as soon found again */
const MIN_LINES_LEFT = 32;

/**
 * A quote. Which lines it may hold is found first, up to one that starts
 * another block or follows a blank one, with any that has no marker, as one
 * may go on the quote's paragraph. But where its blocks end in no paragraph,
 * as HTML or a heading, the quote ends before such a line, and the next
 * quote after that has the same lines, so finding them again took time in
 * the square of the text's length. So they're kept for that one, as copies
 * of the state's fields for them, which take the fields' place.
 */
const blockquote: RuleBlock = (state, startLine, endLine, silent) => {
  const { src } = state;
  if (src.charCodeAt(textStart(state, startLine)) !== 0x3E /* > */ || isIndentedCode(state, startLine)) return false;
  if (silent) return true;

  const { parentType, lineMax, blkIndent } = state;
  const around = quotesIn.get(state) ?? {};
  state.parentType = 'blockquote';
  /** Read the quote's blocks, on lines up to `end` */
  const readBlocks = (end: number, inside: QuotesIn) => {
    quotesIn.set(state, inside);
    state.blkIndent = 0;
    const open = state.push('blockquote_open', 'blockquote', 1);
    open.markup = '>';
    open.map = [startLine, 0];
    state.md.block.tokenize(state, startLine, end);
    state.push('blockquote_close', 'blockquote', -1).markup = '>';
    open.map[1] = state.line;
    state.lineMax = lineMax;
    state.parentType = parentType;
    state.blkIndent = blkIndent;
    quotesIn.set(state, around);
  };

  // The last line it could have, and the indents of the list items it's in,
  // with markdown-it's for a definition list, which an extension may read
  const readWith = [endLine, blkIndent, state.listIndent, (state as { ddIndent?: number }).ddIndent];
  // Not where the last quote didn't read the line from this marker, as where a
  // rule another extension adds to the preview moved the line's start, as
  // past a note's label
  const { left } = around;
  if (left && startLine >= left.start && startLine < left.end && left.with.every((value, k) => value === readWith[k])
    && left.fields.bMarks[startLine] > textStart(state, startLine)) {
    const { bMarks, tShift, sCount, bsCount } = state;
    // A line that isn't among them reads as the state has it, as a definition
    // or another extension's rule may look past the quote's
    for (const name of LINE_FIELDS) Object.setPrototypeOf(left.fields[name], state[name]);
    Object.assign(state, left.fields);
    state.lineMax = left.lineMax;
    readBlocks(left.end, left.inside);
    Object.assign(state, { bMarks, tShift, sCount, bsCount });
    return true;
  }

  // Each line's fields, put back after its blocks are read
  const saved: Array<[bMarks: number, tShift: number, sCount: number, bsCount: number]> = [];
  let line = startLine;
  let lastLineEmpty = false;
  for (; line < endLine; line++) {
    const start = textStart(state, line);
    const end = state.eMarks[line];
    if (start >= end) break;
    const save = () => saved.push([state.bMarks[line], state.tShift[line], state.sCount[line], state.bsCount[line]]);

    if (src.charCodeAt(start) === 0x3E && state.sCount[line] >= blkIndent) {
      save();
      let pos = start + 1;
      // The column past the marker, and past the space after it, which is
      // the marker's. A tab there is, or its first column alone is.
      const markerEnd = state.sCount[line] + 1;
      const after = src.charCodeAt(pos);
      let contentStart = markerEnd;
      let tabLeft = 0;
      if (after === 0x20) {
        pos++;
        contentStart++;
      } else if (after === 0x09) {
        if ((state.bsCount[line] + markerEnd) % 4 === 3) {
          pos++;
          contentStart++;
        } else {
          tabLeft = 1;
        }
      }
      state.bMarks[line] = pos;
      let column = contentStart;
      for (; pos < end; pos++) {
        const code = src.charCodeAt(pos);
        if (code === 0x09) column += 4 - (column + state.bsCount[line] + tabLeft) % 4;
        else if (code === 0x20) column++;
        else break;
      }
      lastLineEmpty = pos >= end;
      state.bsCount[line] = markerEnd + (isSpace(after) ? 1 : 0);
      state.sCount[line] = column - contentStart;
      state.tShift[line] = pos - state.bMarks[line];
      continue;
    }

    if (lastLineEmpty) break;
    if (endsAt(state, 'blockquote', line, endLine)) {
      // So a list in the quote doesn't read on into it
      state.lineMax = line;
      if (blkIndent !== 0) {
        save();
        state.sCount[line] -= blkIndent;
      }
      break;
    }
    // A line that may go on the quote's paragraph, and starts no block
    save();
    state.sCount[line] = -1;
  }

  const { lineMax: lineMaxInside } = state;
  const inside: QuotesIn = {};
  readBlocks(line, inside);
  if (line - state.line >= MIN_LINES_LEFT) {
    const fields: LineFields = { bMarks: [], tShift: [], sCount: [], bsCount: [] };
    // And the one that ended them, whose indent may be another (see above)
    for (const name of LINE_FIELDS) for (let at = state.line; at <= line; at++) fields[name][at] = state[name][at];
    around.left = { start: state.line, end: line, fields, lineMax: lineMaxInside, inside, with: readWith };
  }
  saved.forEach((fields, k) => {
    [state.bMarks[startLine + k], state.tShift[startLine + k], state.sCount[startLine + k], state.bsCount[startLine + k]] = fields;
  });
  return true;
};

const hr: RuleBlock = (state, startLine, _endLine, silent) => {
  const start = textStart(state, startLine);
  const marker = state.src.charCodeAt(start);
  if (marker !== 0x2A /* * */ && marker !== 0x2D /* - */ && marker !== 0x5F /* _ */ || isIndentedCode(state, startLine)) return false;
  let count = 0;
  for (let pos = start; pos < state.eMarks[startLine]; pos++) {
    const code = state.src.charCodeAt(pos);
    if (code === marker) count++;
    else if (!isSpace(code)) return false;
  }
  if (count < 3) return false;
  if (silent) return true;
  state.line = startLine + 1;
  const token = state.push('hr', 'hr', 0);
  token.map = [startLine, state.line];
  token.markup = String.fromCharCode(marker).repeat(count);
  return true;
};

/** Past the marker of a list item at `line`'s start, or -1 */
function markerEnd(state: StateBlock, line: number, ordered: boolean): number {
  const { src } = state;
  const start = textStart(state, line);
  const end = state.eMarks[line];
  let pos = start;
  if (ordered) {
    while (pos < end && src.charCodeAt(pos) >= 0x30 && src.charCodeAt(pos) <= 0x39) pos++;
    // Up to nine digits, as a browser may not count further
    if (pos === start || pos - start > 9) return -1;
  }
  const code = pos < end ? src.charCodeAt(pos) : 0;
  if (ordered ? code !== 0x29 /* ) */ && code !== 0x2E /* . */ : code !== 0x2A /* * */ && code !== 0x2D /* - */ && code !== 0x2B /* + */) return -1;
  pos++;
  return pos >= end || isSpace(src.charCodeAt(pos)) ? pos : -1;
}

const list: RuleBlock = (state, startLine, endLine, silent) => {
  const { src, blkIndent } = state;
  if (isIndentedCode(state, startLine)) return false;
  // In an item, a marker indented four or more from the list, but less than
  // the item's text, goes on the item's paragraph
  if (state.listIndent >= 0 && state.sCount[startLine] - state.listIndent >= 4 && state.sCount[startLine] < blkIndent) return false;

  let end = markerEnd(state, startLine, true);
  const ordered = end !== -1;
  if (!ordered) end = markerEnd(state, startLine, false);
  if (end === -1) return false;
  const number = ordered ? Number(src.slice(textStart(state, startLine), end - 1)) : 1;
  // Only a list from 1, and an item with text, ends a paragraph, so a
  // number or a hyphen that starts a line by chance doesn't
  if (silent && state.parentType === 'paragraph' && state.sCount[startLine] >= blkIndent
    && (number !== 1 || state.skipSpaces(end) >= state.eMarks[startLine])) return false;
  if (silent) return true;

  const markerCode = src.charCodeAt(end - 1);
  const marker = String.fromCharCode(markerCode);
  const [type, tag] = ordered ? ['ordered_list', 'ol'] : ['bullet_list', 'ul'];
  const openIndex = state.tokens.length;
  const open = state.push(type + '_open', tag, 1);
  if (number !== 1) open.attrs = [['start', String(number)]];
  open.markup = marker;
  open.map = [startLine, 0];

  const { parentType } = state;
  state.parentType = 'list';
  let tight = true;
  let blankAfterItem = false;
  let line = startLine;
  while (line < endLine) {
    const lineEnd = state.eMarks[line];
    const markerStart = textStart(state, line);
    const afterMarker = state.sCount[line] + end - markerStart;
    let column = afterMarker;
    let pos = end;
    for (; pos < lineEnd; pos++) {
      const code = src.charCodeAt(pos);
      if (code === 0x09) column += 4 - (column + state.bsCount[line]) % 4;
      else if (code === 0x20) column++;
      else break;
    }
    // An item's text starts after up to four spaces. After more, all but one
    // are its first line's own, as code, and one with no text there starts
    // one column after its marker.
    const spaces = pos >= lineEnd || column - afterMarker > 4 ? 1 : column - afterMarker;

    const item = state.push('list_item_open', 'li', 1);
    item.markup = marker;
    item.map = [line, 0];
    if (ordered) item.info = src.slice(markerStart, end - 1);

    const { tight: outerTight, listIndent: outerListIndent } = state;
    const tShift = state.tShift[line];
    const sCount = state.sCount[line];
    state.listIndent = blkIndent;
    state.blkIndent = afterMarker + spaces;
    state.tight = true;
    state.tShift[line] = pos - state.bMarks[line];
    state.sCount[line] = column;
    // An item that starts with two blank lines ends there
    if (pos >= lineEnd && state.isEmpty(line + 1)) state.line = Math.min(state.line + 2, endLine);
    else state.md.block.tokenize(state, line, endLine);
    if (!state.tight || blankAfterItem) tight = false;
    blankAfterItem = state.line - line > 1 && state.isEmpty(state.line - 1);
    state.blkIndent = blkIndent;
    state.listIndent = outerListIndent;
    state.tShift[line] = tShift;
    state.sCount[line] = sCount;
    state.tight = outerTight;
    state.push('list_item_close', 'li', -1).markup = marker;

    line = state.line;
    item.map[1] = line;
    if (line >= endLine || state.sCount[line] < blkIndent || isIndentedCode(state, line) || endsAt(state, 'list', line, endLine)) break;
    end = markerEnd(state, line, ordered);
    // Another marker starts another list
    if (end === -1 || src.charCodeAt(end - 1) !== markerCode) break;
  }

  state.push(type + '_close', tag, -1).markup = marker;
  open.map[1] = line;
  state.line = line;
  state.parentType = parentType;
  if (tight) {
    // Its items' paragraphs have no <p>
    for (let i = openIndex + 2; i < state.tokens.length - 2; i++) {
      if (state.tokens[i].level !== state.level + 2 || state.tokens[i].type !== 'paragraph_open') continue;
      state.tokens[i].hidden = state.tokens[i + 2].hidden = true;
      i += 2;
    }
  }
  return true;
};

/** A link's definition, `[label]: address "title"`, which shows nothing. Its
 *  label, address and title may each go on over lines, which it reads one at a
 *  time, in place, as putting them together would copy them all for each. */
const reference: RuleBlock = (state, startLine, _endLine, silent) => {
  const { src } = state;
  let pos = textStart(state, startLine);
  if (src.charCodeAt(pos) !== 0x5B /* [ */ || isIndentedCode(state, startLine)) return false;

  let line = startLine;
  // Past the line's own line end
  const lineEnd = () => Math.min(state.eMarks[line] + 1, src.length);
  let end = lineEnd();
  /** Go on to the next line, or false where it isn't the paragraph's */
  const nextLine = (): boolean => {
    const next = line + 1;
    if (next >= state.lineMax || state.isEmpty(next)) return false;
    if (!isIndentedCode(state, next) && state.sCount[next] >= 0) {
      const { parentType } = state;
      state.parentType = 'reference';
      const ends = endsAt(state, 'reference', next, state.lineMax);
      state.parentType = parentType;
      if (ends) return false;
    }
    line = next;
    pos = textStart(state, line);
    end = lineEnd();
    return true;
  };
  const skipSpaces = () => {
    do while (pos < end && isSpace(src.charCodeAt(pos))) pos++;
    while (pos < end && src.charCodeAt(pos) === 0x0A && nextLine());
  };
  const endsLine = (at: number) => {
    while (at < end && isSpace(src.charCodeAt(at))) at++;
    return at >= end || src.charCodeAt(at) === 0x0A;
  };

  let label = '';
  let from = ++pos;
  for (; ;) {
    let code = pos < end ? src.charCodeAt(pos) : 0x5B;
    if (code === 0x5B /* [ */) return false;
    if (code === 0x5D /* ] */) break;
    if (code === 0x5C /* \ */) code = src.charCodeAt(++pos);
    pos++;
    if (code !== 0x0A) continue;
    label += src.slice(from, end);
    if (!nextLine()) return false;
    from = pos;
  }
  label += src.slice(from, pos);
  if (src.charCodeAt(pos + 1) !== 0x3A /* : */) return false;

  pos += 2;
  skipSpaces();
  const address = parseLinkDestination(src, pos, end);
  if (!address.ok) return false;
  const href = state.md.normalizeLink(address.str);
  if (!state.md.validateLink(href)) return false;

  // A title comes after a space or a line end, and ends its line. Without
  // one, the definition is its address alone, where that ends its own.
  const addressLine = line;
  const alone = endsLine(address.pos);
  pos = address.pos;
  skipSpaces();
  let title: LinkTitle | undefined;
  if (pos !== address.pos) {
    title = parseLinkTitle(src, pos, end);
    while (title.can_continue && nextLine()) title = parseLinkTitle(src, pos, end, title);
  }
  if (!title?.ok || !endsLine(title.pos)) {
    if (!alone) return false;
    title = undefined;
    line = addressLine;
  }

  const name = normalizeReference(label);
  // Nor do a citation's brackets define one, whatever follows them
  if (!name || isCitationLabel(name)) return false;
  if (silent) return true;
  // Where each is, for export (see noteBlockLayouts in block-layout.ts)
  (state.env.definitions ??= []).push([startLine, line + 1, name]);
  // The first definition of a label is the one
  (state.env.references ??= {})[name] ??= { title: title?.str ?? '', href };
  state.line = line + 1;
  return true;
};

/** The HTML blocks of CommonMark §4.6, by what starts one and ends it, and
 *  whether it ends a paragraph */
const HTML_BLOCKS: Array<{ start: RegExp; end: RegExp; endsParagraph: boolean }> = [
  { start: /^<(?:script|pre|style|textarea)(?=\s|>|$)/i, end: /<\/(?:script|pre|style|textarea)>/i, endsParagraph: true },
  { start: /^<!--/, end: /-->/, endsParagraph: true },
  { start: /^<\?/, end: /\?>/, endsParagraph: true },
  { start: /^<![A-Z]/, end: />/, endsParagraph: true },
  { start: /^<!\[CDATA\[/, end: /\]\]>/, endsParagraph: true },
  { start: new RegExp('^</?(?:' + HTML_BLOCK_NAMES.join('|') + ')(?=\\s|/?>|$)', 'i'), end: /^$/, endsParagraph: true },
  { start: new RegExp(HTML_OPEN_CLOSE_TAG_RE.source + '\\s*$'), end: /^$/, endsParagraph: false },
];

const htmlBlock: RuleBlock = (state, startLine, endLine, silent) => {
  if (state.src.charCodeAt(textStart(state, startLine)) !== 0x3C /* < */ || isIndentedCode(state, startLine) || !state.md.options.html) return false;
  const first = lineText(state, startLine);
  const kind = HTML_BLOCKS.find(({ start }) => start.test(first));
  if (!kind) return false;
  if (silent) return kind.endsParagraph;
  let line = startLine + 1;
  if (!kind.end.test(first)) {
    for (; line < endLine && state.sCount[line] >= state.blkIndent; line++) {
      const text = lineText(state, line);
      if (!kind.end.test(text)) continue;
      // Its last line, but for a blank one
      if (text) line++;
      break;
    }
  }
  state.line = line;
  const token = state.push('html_block', '', 0);
  token.map = [startLine, line];
  token.content = state.getLines(startLine, line, state.blkIndent, true);
  return true;
};

function pushHeading(state: StateBlock, startLine: number, contentEnd: number, level: number, content: string, markup: string): void {
  const open = state.push('heading_open', 'h' + level, 1);
  open.markup = markup;
  open.map = [startLine, state.line];
  pushInline(state, content, [startLine, contentEnd]);
  state.push('heading_close', 'h' + level, -1).markup = markup;
}

const heading: RuleBlock = (state, startLine, _endLine, silent) => {
  const { src } = state;
  const start = textStart(state, startLine);
  if (src.charCodeAt(start) !== 0x23 /* # */ || state.isEmpty(startLine) || isIndentedCode(state, startLine)) return false;
  const lineEnd = state.eMarks[startLine];
  const markerEnd = state.skipChars(start, 0x23);
  const level = markerEnd - start;
  if (level > 6 || markerEnd < lineEnd && !isSpace(src.charCodeAt(markerEnd))) return false;
  if (silent) return true;
  // The #s that end the line, after a space, aren't its text
  let end = state.skipSpacesBack(lineEnd, markerEnd);
  const closing = state.skipCharsBack(end, 0x23, markerEnd);
  if (closing > markerEnd && isSpace(src.charCodeAt(closing - 1))) end = closing;
  state.line = startLine + 1;
  pushHeading(state, startLine, state.line, level, trimSpaces(src.slice(markerEnd, end)), '#'.repeat(level));
  return true;
};

/** Where the paragraph that starts at `startLine` ends: at a blank line, a
 *  line that starts a block that can end it, or one `stops` */
function paragraphEnd(state: StateBlock, startLine: number, endLine: number, stops?: (line: number) => boolean): number {
  const { parentType } = state;
  state.parentType = 'paragraph';
  let line = startLine + 1;
  for (; line < endLine && !state.isEmpty(line); line++) {
    if (isIndentedCode(state, line)) continue;
    if (stops?.(line)) break;
    // One of a quote's paragraph without the quote's marker starts no block
    if (state.sCount[line] >= 0 && endsAt(state, 'paragraph', line, endLine)) break;
  }
  state.parentType = parentType;
  return line;
}

/** A heading underlined with = or - */
const lheading: RuleBlock = (state, startLine, endLine) => {
  if (isIndentedCode(state, startLine)) return false;
  let marker = 0;
  const line = paragraphEnd(state, startLine, endLine, at => {
    const start = textStart(state, at);
    const code = state.src.charCodeAt(start);
    if (state.sCount[at] < state.blkIndent || code !== 0x2D /* - */ && code !== 0x3D /* = */
      || state.skipSpaces(state.skipChars(start, code)) < state.eMarks[at]) return false;
    marker = code;
    return true;
  });
  if (!marker) return false;
  state.line = line + 1;
  pushHeading(state, startLine, line, marker === 0x3D ? 1 : 2, trimSpaces(state.getLines(startLine, line, state.blkIndent, false)), String.fromCharCode(marker));
  return true;
};

const paragraph: RuleBlock = (state, startLine, endLine) => {
  const line = paragraphEnd(state, startLine, endLine);
  state.line = line;
  state.push('paragraph_open', 'p', 1).map = [startLine, line];
  pushInline(state, trimSpaces(state.getLines(startLine, line, state.blkIndent, false)), [startLine, line]);
  state.push('paragraph_close', 'p', -1);
  return true;
};

// The most cells added to rows with fewer than their table's header, so
// that a small text of many short rows under a wide header doesn't make a
// table past all memory
const MAX_ADDED_CELLS = 0x10000;

/** A table's row's cells, by its |s that no backslash escapes, without the
 *  backslash of those that one does */
function rowCells(row: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let from = 0;
  for (let at = row.indexOf('|'); at !== -1; at = row.indexOf('|', at + 1)) {
    if (row[at - 1] === '\\') {
      cell += row.slice(from, at - 1);
      from = at;
    } else {
      cells.push(cell + row.slice(from, at));
      cell = '';
      from = at + 1;
    }
  }
  cells.push(cell + row.slice(from));
  // The |s at the row's ends are its edges
  if (cells[0] === '') cells.shift();
  if (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

/** Each column's alignment by a table's second line, or undefined where the
 *  line isn't one */
function columnAligns(line: string): string[] | undefined {
  // At least two characters, so that a - alone is a list's
  if (!/^[|:-][|: \t-]/.test(line) || /^-[ \t]/.test(line) || /[^|: \t-]/.test(line)) return undefined;
  const columns = line.split('|').map(column => column.trim());
  if (!columns[0]) columns.shift();
  if (columns.length > 0 && !columns[columns.length - 1]) columns.pop();
  if (!columns.every(column => /^:?-+:?$/.test(column))) return undefined;
  return columns.map(column => column.endsWith(':') ? column.startsWith(':') ? 'center' : 'right' : column.startsWith(':') ? 'left' : '');
}

const table: RuleBlock = (state, startLine, endLine, silent) => {
  const second = startLine + 1;
  if (startLine + 2 > endLine || state.sCount[second] < state.blkIndent || isIndentedCode(state, second)) return false;
  const aligns = columnAligns(lineText(state, second));
  if (!aligns || isIndentedCode(state, startLine)) return false;
  const header = lineText(state, startLine).trim();
  if (!header.includes('|')) return false;
  const headerCells = rowCells(header);
  if (headerCells.length === 0 || headerCells.length !== aligns.length) return false;
  if (silent) return true;

  const pushRow = (cells: string[], tag: 'th' | 'td') => {
    aligns.forEach((align, k) => {
      const cell = state.push(tag + '_open', tag, 1);
      if (align) cell.attrs = [['style', 'text-align:' + align]];
      pushInline(state, cells[k]?.trim() ?? '');
      state.push(tag + '_close', tag, -1);
    });
    state.push('tr_close', 'tr', -1);
  };
  const { parentType } = state;
  state.parentType = 'table';
  const open = state.push('table_open', 'table', 1);
  open.map = [startLine, 0];
  state.push('thead_open', 'thead', 1).map = [startLine, second];
  state.push('tr_open', 'tr', 1).map = [startLine, second];
  pushRow(headerCells, 'th');
  state.push('thead_close', 'thead', -1);

  let body: [number, number] | undefined;
  let added = 0;
  let line = startLine + 2;
  for (; line < endLine && state.sCount[line] >= state.blkIndent; line++) {
    if (endsAt(state, 'blockquote', line, endLine)) break;
    const row = lineText(state, line).trim();
    if (!row || isIndentedCode(state, line)) break;
    const cells = rowCells(row);
    added += aligns.length - cells.length;
    if (added > MAX_ADDED_CELLS) break;
    if (!body) state.push('tbody_open', 'tbody', 1).map = body = [line, 0];
    state.push('tr_open', 'tr', 1).map = [line, line + 1];
    pushRow(cells, 'td');
  }
  if (body) {
    state.push('tbody_close', 'tbody', -1);
    body[1] = line;
  }
  state.push('table_close', 'table', -1);
  open.map[1] = line;
  state.parentType = parentType;
  state.line = line;
  return true;
};

export { blockquote, heading, htmlBlock, lheading, paragraph, reference };

/** Each rule, in the order they're tried, with the blocks its own ends */
export const BLOCK_RULES: Array<[name: string, read: RuleBlock, alt?: string[]]> = [
  ['table', table, ['paragraph', 'reference']],
  ['code', code],
  ['fence', fence, ['paragraph', 'reference', 'blockquote', 'list']],
  ['blockquote', blockquote, ['paragraph', 'reference', 'blockquote', 'list']],
  ['hr', hr, ['paragraph', 'reference', 'blockquote', 'list']],
  ['list', list, ['paragraph', 'reference', 'blockquote']],
  ['reference', reference],
  ['html_block', htmlBlock, ['paragraph', 'reference', 'blockquote']],
  ['heading', heading, ['paragraph', 'reference', 'blockquote']],
  ['lheading', lheading],
  ['paragraph', paragraph],
];
