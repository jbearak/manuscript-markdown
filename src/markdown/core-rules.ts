// The steps of a parse, in order: the text's line ends, its blocks, the text
// of each, and what's done to their tokens.
import type { Markdown } from './index';
import { Token } from './token';
import { normalizeNewlines } from '../newlines';

/** A parse: its text, its environment, which is its caller's, and its tokens */
export class StateCore {
  tokens: Token[] = [];
  /** Whether the text is one paragraph's, with no blocks */
  inlineMode = false;
  readonly Token = Token;

  // As markdown-it types it
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(public src: string, public md: Markdown, public env: any) {}
}

export type RuleCore = (state: StateCore) => void;

const normalize: RuleCore = state => {
  state.src = normalizeNewlines(state.src).replace(/\0/g, '\uFFFD');
};

const block: RuleCore = state => {
  if (!state.inlineMode) {
    state.md.block.parse(state.src, state.md, state.env, state.tokens);
    return;
  }
  const token = new Token('inline', '', 0);
  token.content = state.src;
  token.map = [0, 1];
  token.children = [];
  state.tokens.push(token);
};

const inline: RuleCore = state => {
  for (const token of state.tokens) if (token.type === 'inline') state.md.inline.parse(token.content, state.md, state.env, token.children!);
};

/** Links the bare addresses in text, but in a link: those the inline rule
 *  left, as an email address, or a URL whose scheme an escape has */
const linkify: RuleCore = state => {
  const { md } = state;
  if (!md.options.linkify) return;
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !md.linkify.pretest(block.content)) continue;
    const children = block.children!;
    const found = new Map<number, Token[]>();
    // From the end, past each link, by Markdown or HTML
    let htmlLinks = 0;
    for (let i = children.length - 1; i >= 0; i--) {
      const token = children[i];
      if (token.type === 'link_close') {
        for (i--; children[i].level !== token.level && children[i].type !== 'link_open';) i--;
        continue;
      }
      if (token.type === 'html_inline') {
        if (/^<a[>\s]/i.test(token.content) && htmlLinks > 0) htmlLinks--;
        if (/^<\/a\s*>/i.test(token.content)) htmlLinks++;
      }
      if (htmlLinks > 0 || token.type !== 'text') continue;
      const linked = withLinks(md, token, children[i - 1]?.type === 'text_special');
      if (linked) found.set(i, linked);
    }
    if (found.size > 0) block.children = children.flatMap((token, i) => found.get(i) ?? [token]);
  }
};

/** A text's tokens with its bare addresses as links, or undefined for none.
 *  One right after an escape or a character reference is none. */
function withLinks(md: Markdown, token: Token, afterEscape: boolean): Token[] | undefined {
  const { content, level } = token;
  const links = md.linkify.match(content);
  if (!links) return undefined;
  const tokens: Token[] = [];
  const push = (type: string, tag: string, nesting: -1 | 0 | 1, text: string): Token => {
    const piece = new Token(type, tag, nesting);
    piece.level = level;
    piece.content = text;
    tokens.push(piece);
    return piece;
  };
  let from = 0;
  for (const link of links) {
    if (link.index === 0 && afterEscape) continue;
    const href = md.normalizeLink(link.url);
    if (!md.validateLink(href)) continue;
    if (link.index > from) push('text', '', 0, content.slice(from, link.index));
    const open = push('link_open', 'a', 1, '');
    open.attrs = [['href', href]];
    const address = link.schema === 'mailto:' && !/^mailto:/i.test(link.text) ? md.normalizeLinkText('mailto:' + link.text).replace(/^mailto:/, '') : md.normalizeLinkText(link.text);
    push('text', '', 0, address).level = level + 1;
    const close = push('link_close', 'a', -1, '');
    open.markup = close.markup = 'linkify';
    open.info = close.info = 'auto';
    from = link.lastIndex;
  }
  if (from < content.length) push('text', '', 0, content.slice(from));
  return tokens;
}

/** Join text with the text beside it that an escape or a character reference
 *  gave, which the rules before tell apart */
const textJoin: RuleCore = state => {
  for (const { type, children } of state.tokens) {
    if (type !== 'inline' || !children) continue;
    let kept = 0;
    for (const token of children) if (token.type === 'text_special') token.type = 'text';
    for (let i = 0; i < children.length; i++) {
      const next = children[i + 1];
      if (children[i].type === 'text' && next?.type === 'text') next.content = children[i].content + next.content;
      else children[kept++] = children[i];
    }
    children.length = kept;
  }
};

/** Each step, in order */
export const CORE_RULES: Array<[name: string, read: RuleCore]> = [
  ['normalize', normalize],
  ['block', block],
  ['inline', inline],
  ['linkify', linkify],
  ['text_join', textJoin],
];
