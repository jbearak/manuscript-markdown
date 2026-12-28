import type { Markdown } from './index';
import { Token } from './token';
import { isMdAsciiPunct, isPunctChar, isWhiteSpace } from './text';

/** A run's * or _, or two of its ~, which may start or end emphasis */
export interface Delimiter {
  marker: number;
  /** How many its run has, by which CommonMark's rule of three pairs them,
   *  or 0 for ~~, which it doesn't bind */
  length: number;
  /** Its text's token, by its index */
  token: number;
  /** The delimiter that ends what it starts, by its index in its list, or -1 */
  end: number;
  open: boolean;
  close: boolean;
}

/** What an inline rule reads: a paragraph's text, from `pos`, and the tokens
 *  so far. Its fields are markdown-it's, whose rules VS Code's preview runs
 *  beside ours (see index.ts). */
export class StateInline {
  pos = 0;
  posMax: number;
  level = 0;
  /** Text read since the last token, which the next one puts in its own */
  pending = '';
  private pendingLevel = 0;
  /** Where the token at each offset ends, as skipToken found it */
  cache: Record<number, number | undefined> = {};
  /** The delimiters at hand, those of the text between a pair of tokens,
   *  as a link's, and every list of them */
  delimiters: Delimiter[] = [];
  readonly delimiterLists: Delimiter[][] = [this.delimiters];
  private readonly outerDelimiters: Delimiter[][] = [];
  /** How many links the text is in, in which a bare address is none */
  linkLevel = 0;
  readonly Token = Token;

  // The environment is the caller's, as markdown-it types it
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(public src: string, public md: Markdown, public env: any, public tokens: Token[]) {
    this.posMax = src.length;
  }

  /** Put the text read so far in a token */
  pushPending(): Token {
    const token = new Token('text', '', 0);
    token.content = this.pending;
    token.level = this.pendingLevel;
    this.tokens.push(token);
    this.pending = '';
    return token;
  }

  push(type: string, tag: string, nesting: -1 | 0 | 1): Token {
    if (this.pending) this.pushPending();
    const token = new Token(type, tag, nesting);
    if (nesting < 0) {
      this.level--;
      this.delimiters = this.outerDelimiters.pop() ?? [];
    }
    token.level = this.level;
    if (nesting > 0) {
      this.level++;
      this.outerDelimiters.push(this.delimiters);
      this.delimiterLists.push(this.delimiters = []);
    }
    this.pendingLevel = this.level;
    this.tokens.push(token);
    return token;
  }

  /** The run of delimiters at `start`: how many, and whether they can start
   *  or end emphasis, by the characters beside them (CommonMark §6.2) */
  scanDelims(start: number, canSplitWord: boolean): { can_open: boolean; can_close: boolean; length: number } {
    const { src, posMax } = this;
    const marker = src.charCodeAt(start);
    let end = start;
    while (end < posMax && src.charCodeAt(end) === marker) end++;
    // The text's start and end count as spaces
    const before = start > 0 ? src.charCodeAt(start - 1) : 0x20;
    const after = end < posMax ? src.charCodeAt(end) : 0x20;
    const isPunctuation = (code: number) => isMdAsciiPunct(code) || isPunctChar(String.fromCharCode(code));
    const punctuationBefore = isPunctuation(before);
    const punctuationAfter = isPunctuation(after);
    const spaceBefore = isWhiteSpace(before);
    const spaceAfter = isWhiteSpace(after);
    const left = !spaceAfter && (!punctuationAfter || spaceBefore || punctuationBefore);
    const right = !spaceBefore && (!punctuationBefore || spaceAfter || punctuationAfter);
    return {
      can_open: left && (canSplitWord || !right || punctuationBefore),
      can_close: right && (canSplitWord || !left || punctuationAfter),
      length: end - start,
    };
  }
}
