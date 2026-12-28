import type { Markdown } from './index';
import { Token } from './token';
import { isSpace } from './text';

/** What a block rule reads: the text's lines, each from where its text
 *  starts in the quotes and list items around the block, and the tokens so
 *  far. Its fields are markdown-it's, whose rules VS Code's preview runs
 *  beside ours (see index.ts). */
export class StateBlock {
  /** For each line, where it begins, past a quote's marker, and ends. Those
   *  but eMarks may be others for a quote's lines (see blockquote in
   *  block-rules.ts). */
  bMarks: number[] = [];
  readonly eMarks: number[] = [];
  /** How many spaces and tabs start it, from bMarks */
  tShift: number[] = [];
  /** Its indent, in columns, with a tab to the next multiple of 4, or less
   *  than 0 for a line that goes on a quote's paragraph without its marker */
  sCount: number[] = [];
  /** The columns before bMarks, for its tabs, or 0 outside a quote */
  bsCount: number[] = [];
  /** The indent the block's lines need, a list item's */
  blkIndent = 0;
  /** The line to read, which a rule moves past what it read */
  line = 0;
  lineMax: number;
  /** Whether no blank line was between the blocks read last */
  tight = false;
  /** The indent of the list around the item at hand, or -1 */
  listIndent = -1;
  /** The block being read, for a rule that asks whether one would end it */
  parentType = 'root';
  level = 0;
  readonly Token = Token;

  // The environment is the caller's, as markdown-it types it
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(public src: string, public md: Markdown, public env: any, public tokens: Token[]) {
    for (let start = 0; start < src.length;) {
      let end = src.indexOf('\n', start);
      if (end === -1) end = src.length;
      let pos = start;
      let indent = 0;
      for (let code = src.charCodeAt(pos); isSpace(code); code = src.charCodeAt(++pos)) indent += code === 0x09 ? 4 - indent % 4 : 1;
      // Spaces past the last line end are no line
      if (pos === src.length) break;
      this.addLine(start, end, pos - start, indent);
      start = end + 1;
    }
    this.lineMax = this.bMarks.length;
    // One more, so a rule can look at the line after any
    this.addLine(src.length, src.length, 0, 0);
  }

  private addLine(start: number, end: number, shift: number, indent: number): void {
    this.bMarks.push(start);
    this.eMarks.push(end);
    this.tShift.push(shift);
    this.sCount.push(indent);
    this.bsCount.push(0);
  }

  push(type: string, tag: string, nesting: -1 | 0 | 1): Token {
    const token = new Token(type, tag, nesting);
    token.block = true;
    if (nesting < 0) this.level--;
    token.level = this.level;
    if (nesting > 0) this.level++;
    this.tokens.push(token);
    return token;
  }

  isEmpty(line: number): boolean {
    return this.bMarks[line] + this.tShift[line] >= this.eMarks[line];
  }

  skipEmptyLines(from: number): number {
    while (from < this.lineMax && this.isEmpty(from)) from++;
    return from;
  }

  skipSpaces(pos: number): number {
    while (isSpace(this.src.charCodeAt(pos))) pos++;
    return pos;
  }

  /** Before the spaces that end at `pos`, but not before `min` */
  skipSpacesBack(pos: number, min: number): number {
    while (pos > min && isSpace(this.src.charCodeAt(pos - 1))) pos--;
    return pos;
  }

  skipChars(pos: number, code: number): number {
    while (this.src.charCodeAt(pos) === code) pos++;
    return pos;
  }

  skipCharsBack(pos: number, code: number, min: number): number {
    while (pos > min && this.src.charCodeAt(pos - 1) === code) pos--;
    return pos;
  }

  /** Lines [begin, end), each without its first `indent` columns, a tab's
   *  left over as spaces, and the last without its line end but where
   *  `keepLastLF` */
  getLines(begin: number, end: number, indent: number, keepLastLF: boolean): string {
    const { src } = this;
    let text = '';
    for (let line = begin; line < end; line++) {
      const lineStart = this.bMarks[line];
      const last = this.eMarks[line] + (line + 1 < end || keepLastLF ? 1 : 0);
      let first = lineStart;
      let columns = 0;
      for (; first < last && columns < indent; first++) {
        const code = src.charCodeAt(first);
        if (code === 0x09) columns += 4 - (columns + this.bsCount[line]) % 4;
        else if (code === 0x20 || first - lineStart < this.tShift[line]) columns++;
        else break;
      }
      text += ' '.repeat(Math.max(0, columns - indent)) + src.slice(first, last);
    }
    return text;
  }
}
