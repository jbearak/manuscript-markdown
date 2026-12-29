/** What a parse gives: a block's start, end or text, or a piece of its
 *  inline text, in its inline token's children. Its fields are those of
 *  markdown-it's Token, as VS Code's preview reads its tokens too (see
 *  index.ts). */
export class Token {
  /** For HTML, as [name, value], in order */
  attrs: Array<[string, string]> | null = null;
  /** The lines [start, end) of the text the block came from */
  map: [number, number] | null = null;
  level = 0;
  children: Token[] | null = null;
  content = '';
  /** What it's written with, as ** or a fence's ``` */
  markup = '';
  /** A fence's language and what's after it, an ordered item's number, or
   *  'auto' for a link of a bare address */
  info = '';
  // Whatever each rule keeps on its tokens, as markdown-it types it
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  meta: any = null;
  /** Where the delimiter of emphasis, a link or HTML is in the inline text
   *  it's read in, [start, end), which markdown-it doesn't have */
  at: [number, number] | null = null;
  block = false;
  /** A tight list's paragraph, whose <p> isn't written */
  hidden = false;

  /** `nesting` is 1 for a start, -1 for an end and 0 for neither */
  constructor(public type: string, public tag: string, public nesting: -1 | 0 | 1) {}

  attrIndex(name: string): number {
    return this.attrs ? this.attrs.findIndex(attr => attr[0] === name) : -1;
  }

  attrGet(name: string): string | null {
    const index = this.attrIndex(name);
    return index < 0 ? null : this.attrs![index][1];
  }

  attrPush(attr: [string, string]): void {
    if (this.attrs) this.attrs.push(attr);
    else this.attrs = [attr];
  }

  attrSet(name: string, value: string): void {
    const index = this.attrIndex(name);
    if (index < 0) this.attrPush([name, value]);
    else this.attrs![index] = [name, value];
  }

  /** Add `value` after the attribute's, with a space, as a class */
  attrJoin(name: string, value: string): void {
    const index = this.attrIndex(name);
    if (index < 0) this.attrPush([name, value]);
    else this.attrs![index][1] += ' ' + value;
  }
}
