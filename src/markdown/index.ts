import { BLOCK_RULES, type RuleBlock } from './block-rules';
import { CORE_RULES, type RuleCore, StateCore } from './core-rules';
import { emphasisTags, joinText, pairDelimiters, strikethroughTags } from './emphasis';
import { INLINE_RULES, type RuleInline } from './inline-rules';
import { LinkFinder } from './link-finder';
import { parseLinkDestination, parseLinkLabel, parseLinkTitle } from './link-parts';
import { Renderer } from './renderer';
import { Ruler } from './ruler';
import { StateBlock } from './state-block';
import { StateInline } from './state-inline';
import { escapeHtml, isSpace, normalizeReference, unescapeAll } from './text';
import { Token } from './token';
import { normalizeLink, normalizeLinkText, validateLink } from './urls';

export interface MarkdownOptions {
  /** Read HTML, rather than show it as text */
  html: boolean;
  /** Link bare addresses */
  linkify: boolean;
  /** Show each line end in a paragraph as a line break */
  breaks: boolean;
  /** Read no deeper than this, as in many quotes in one another */
  maxNesting: number;
}

/** Reads a text's blocks, each by the first rule that has one at its line */
class BlockParser {
  readonly ruler = new Ruler<RuleBlock>();
  State = StateBlock;

  constructor() {
    for (const [name, read, alt] of BLOCK_RULES) this.ruler.push(name, read, { alt });
  }

  /** The blocks of lines [startLine, endLine), up to one with less indent
   *  than the list item they're in */
  tokenize(state: StateBlock, startLine: number, endLine: number): void {
    const rules = this.ruler.getRules('');
    let blankLines = false;
    for (let line = startLine; line < endLine;) {
      state.line = line = state.skipEmptyLines(line);
      if (line >= endLine || state.sCount[line] < state.blkIndent) break;
      if (state.level >= state.md.options.maxNesting) {
        state.line = endLine;
        break;
      }
      if (!rules.some(rule => rule(state, line, endLine, false))) throw new Error('No block rule read line ' + line);
      if (state.line <= line) throw new Error('A block rule read line ' + line + ' but didn\'t move past it');
      // Loose where a blank line comes before a block, or ends one inside it,
      // but not where it only follows the last
      state.tight = !blankLines;
      if (state.isEmpty(state.line - 1)) blankLines = true;
      line = state.line;
      if (line < endLine && state.isEmpty(line)) {
        blankLines = true;
        state.line = ++line;
      }
    }
  }

  parse(src: string, md: Markdown, env: unknown, tokens: Token[]): void {
    if (!src) return;
    const state = new this.State(src, md, env, tokens);
    this.tokenize(state, state.line, state.lineMax);
  }
}

/** Reads a paragraph's text, each piece by the first rule that has one there */
class InlineParser {
  readonly ruler = new Ruler<RuleInline>();
  /** What's done once the text is read */
  readonly ruler2 = new Ruler<(state: StateInline) => void>();
  State = StateInline;

  constructor() {
    for (const [name, read, starts] of INLINE_RULES) this.ruler.push(name, read, { starts });
    this.ruler2.push('balance_pairs', pairDelimiters);
    this.ruler2.push('strikethrough', strikethroughTags);
    this.ruler2.push('emphasis', emphasisTags);
    this.ruler2.push('fragments_join', joinText);
  }

  /** Move past what's at the state's `pos`, with no tokens, as for the end
   *  of a link's label. Kept, as the labels around it read it again. */
  skipToken(state: StateInline): void {
    const start = state.pos;
    const known = state.cache[start];
    if (known !== undefined) {
      state.pos = known;
      return;
    }
    if (state.level < state.md.options.maxNesting) {
      state.level++;
      const read = this.read(state, true);
      state.level--;
      if (!read) state.pos++;
    } else {
      state.pos = state.posMax + 1;
    }
    state.cache[start] = state.pos;
  }

  private read(state: StateInline, silent: boolean): boolean {
    const start = state.pos;
    for (const rule of this.ruler.startingAt(state.src.charCodeAt(start))) {
      if (!rule(state, silent)) continue;
      if (state.pos <= start) throw new Error('An inline rule read at ' + start + ' but didn\'t move past it');
      return true;
    }
    return false;
  }

  tokenize(state: StateInline): void {
    while (state.pos < state.posMax) {
      if (state.level < state.md.options.maxNesting && this.read(state, false)) continue;
      state.pending += state.src[state.pos++];
    }
    if (state.pending) state.pushPending();
  }

  parse(src: string, md: Markdown, env: unknown, tokens: Token[]): void {
    const state = new this.State(src, md, env, tokens);
    this.tokenize(state);
    for (const rule of this.ruler2.getRules('')) rule(state);
  }
}

class Core {
  readonly ruler = new Ruler<RuleCore>();
  State = StateCore;

  constructor() {
    for (const [name, read] of CORE_RULES) this.ruler.push(name, read);
  }

  process(state: StateCore): void {
    for (const rule of this.ruler.getRules('')) rule(state);
  }
}

/**
 * Reads Markdown, CommonMark and GFM's tables, ~~ and bare links, into
 * tokens, and writes them as HTML. The paper's own syntax, as CriticMarkup
 * and citations, is added to it by rules.
 *
 * VS Code's preview reads with a markdown-it of its own, which the extension
 * gets to add the same rules to (see preview/manuscript-markdown-plugin.ts).
 * So what a rule is given here has the names and meanings it has there: this
 * class, its parsers, their rulers and states, tokens and the renderer.
 */
export class Markdown {
  readonly inline = new InlineParser();
  readonly block = new BlockParser();
  readonly core = new Core();
  readonly renderer = new Renderer();
  readonly linkify = new LinkFinder();
  readonly helpers = { parseLinkLabel, parseLinkDestination, parseLinkTitle };
  readonly utils = { escapeHtml, isSpace, normalizeReference, unescapeAll };
  readonly options: MarkdownOptions = { html: false, linkify: false, breaks: false, maxNesting: 100 };
  validateLink = validateLink;
  normalizeLink = normalizeLink;
  normalizeLinkText = normalizeLinkText;

  constructor(options: Partial<MarkdownOptions> = {}) {
    Object.assign(this.options, options);
  }

  set(options: Partial<MarkdownOptions>): this {
    Object.assign(this.options, options);
    return this;
  }

  /** Add a plugin's rules */
  use(plugin: (md: this) => void): this {
    plugin(this);
    return this;
  }

  /** Disable rules, by name, in each part of the parser that has one */
  disable(names: string | string[]): this {
    for (const name of [names].flat()) {
      const rulers = [this.core.ruler, this.block.ruler, this.inline.ruler, this.inline.ruler2].filter(ruler => ruler.has(name));
      if (rulers.length === 0) throw new Error('No parser rule is named ' + name);
      for (const ruler of rulers) ruler.disable(name);
    }
    return this;
  }

  private read(src: string, env: unknown, inlineMode: boolean): Token[] {
    const state = new this.core.State(src, this, env);
    state.inlineMode = inlineMode;
    this.core.process(state);
    return state.tokens;
  }

  /** The tokens of `src`. `env` is the parse's own, which gets its link
   *  definitions, in `references`, and the lines each is on, up to the one
   *  after it, with its label, in `definitions`. */
  parse(src: string, env: object): Token[] {
    return this.read(src, env, false);
  }

  /** The tokens of `src` as one paragraph's text, in an inline token */
  parseInline(src: string, env: object): Token[] {
    return this.read(src, env, true);
  }

  render(src: string, env: object = {}): string {
    return this.renderer.render(this.parse(src, env), this.options, env);
  }

  renderInline(src: string, env: object = {}): string {
    return this.renderer.render(this.parseInline(src, env), this.options, env);
  }
}

export { StateBlock, StateCore, StateInline, Token };
export type { RuleBlock, RuleCore, RuleInline };
export type { RenderRule } from './renderer';
