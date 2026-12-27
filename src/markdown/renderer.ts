import type { Token } from './token';
import { escapeHtml, unescapeAll } from './text';
import type { MarkdownOptions } from './index';

/** Writes the token at `idx` as HTML */
// Each parse's environment is its caller's, as markdown-it types it
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RenderRule = (tokens: Token[], idx: number, options: MarkdownOptions, env: any, self: Renderer) => string;

const code: RenderRule = (tokens, idx, _options, _env, self) =>
  '<code' + self.renderAttrs(tokens[idx]) + '>' + escapeHtml(tokens[idx].content) + '</code>';

const fence: RenderRule = (tokens, idx, _options, _env, self) => {
  const token = tokens[idx];
  const language = unescapeAll(token.info).trim().split(/\s+/)[0];
  const attrs = (token.attrs ?? []).map(([name, value]): [string, string] => [name, value]);
  if (language) {
    const classAttr = attrs.find(([name]) => name === 'class');
    if (classAttr) classAttr[1] += ' language-' + language;
    else attrs.push(['class', 'language-' + language]);
  }
  return '<pre><code' + self.renderAttrs({ attrs }) + '>' + escapeHtml(token.content) + '</code></pre>\n';
};

/** Writes tokens as HTML, each by the rule for its type, or as its tag */
export class Renderer {
  rules: Record<string, RenderRule | undefined> = {
    code_inline: code,
    code_block: (tokens, idx, _options, _env, self) => '<pre' + self.renderAttrs(tokens[idx]) + '><code>' + escapeHtml(tokens[idx].content) + '</code></pre>\n',
    fence,
    image: (tokens, idx, options, env, self) => {
      tokens[idx].attrSet('alt', self.renderInlineAsText(tokens[idx].children ?? [], options, env));
      return self.renderToken(tokens, idx, options);
    },
    hardbreak: () => '<br>\n',
    softbreak: (_tokens, _idx, options) => options.breaks ? '<br>\n' : '\n',
    text: (tokens, idx) => escapeHtml(tokens[idx].content),
    html_block: (tokens, idx) => tokens[idx].content,
    html_inline: (tokens, idx) => tokens[idx].content,
  };

  renderAttrs(token: Pick<Token, 'attrs'>): string {
    return (token.attrs ?? []).map(([name, value]) => ' ' + escapeHtml(name) + '="' + escapeHtml(value) + '"').join('');
  }

  /** A token as its tag, with a line end after a block's, but not between
   *  one and the text or the end tag right after it */
  renderToken(tokens: Token[], idx: number, _options?: MarkdownOptions): string {
    const token = tokens[idx];
    if (token.hidden) return '';
    // A tight item's text has no <p>, so what follows it starts a line
    const start = token.block && token.nesting !== -1 && idx > 0 && tokens[idx - 1].hidden ? '\n' : '';
    let lineEnd = token.block;
    if (token.block && token.nesting === 1 && idx + 1 < tokens.length) {
      const next = tokens[idx + 1];
      if (next.type === 'inline' || next.hidden || next.nesting === -1 && next.tag === token.tag) lineEnd = false;
    }
    return start + (token.nesting === -1 ? '</' : '<') + token.tag + this.renderAttrs(token) + (lineEnd ? '>\n' : '>');
  }

  renderInline(tokens: Token[], options: MarkdownOptions, env: unknown): string {
    let html = '';
    for (let i = 0; i < tokens.length; i++) {
      const rule = this.rules[tokens[i].type];
      html += rule ? rule(tokens, i, options, env, this) : this.renderToken(tokens, i, options);
    }
    return html;
  }

  /** Tokens as the plain text of an image's alt */
  renderInlineAsText(tokens: Token[], options: MarkdownOptions, env: unknown): string {
    let text = '';
    for (const token of tokens) {
      if (token.type === 'text' || token.type === 'html_inline' || token.type === 'html_block') text += token.content;
      else if (token.type === 'image') text += this.renderInlineAsText(token.children ?? [], options, env);
      else if (token.type === 'softbreak' || token.type === 'hardbreak') text += '\n';
    }
    return text;
  }

  render(tokens: Token[], options: MarkdownOptions, env: unknown): string {
    let html = '';
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const rule = this.rules[token.type];
      if (token.type === 'inline') html += this.renderInline(token.children ?? [], options, env);
      else html += rule ? rule(tokens, i, options, env, this) : this.renderToken(tokens, i, options);
    }
    return html;
  }
}
