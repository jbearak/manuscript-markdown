import { htmlBlock, reference } from './block-rules';
import { Markdown } from './index';
import { backticks, htmlInline, linkify } from './inline-rules';
import { LinkFinder } from './link-finder';

/**
 * Make `md`, the markdown-it of its own that VS Code's preview gives the
 * extension, read what markdown-it reads another way, or in time past linear
 * in the text, as ours does, so the preview shows what Word export writes:
 * link definitions, code spans, HTML and bare addresses.
 */
export function readAsExport(md: Markdown): void {
  if (md instanceof Markdown) return;
  const host = md as Markdown;
  host.block.ruler.at('html_block', htmlBlock, { alt: ['paragraph', 'reference', 'blockquote'] });
  host.block.ruler.at('reference', reference);
  host.inline.ruler.at('backticks', backticks);
  host.inline.ruler.at('html_inline', htmlInline);
  const links = new LinkFinder();
  for (const name of ['test', 'match', 'matchAtStart', 'pretest'] as const) Object.assign(host.linkify, { [name]: links[name].bind(links) });
  try {
    host.inline.ruler.at('linkify', linkify);
  } catch {
    // VS Code's markdown-it may be one before 13, with no such rule
  }
}
