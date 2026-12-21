// -----------------------------------------------------------
// A Markdown document with its values filled in (the CLI's --to md): each
// `{{< var >}}` and `{{< cell >}}` the preview and export read, outside
// code, replaced by the text it shows, so Quarto, pandoc or any other tool
// shows the same numbers without reading `values:`.
// -----------------------------------------------------------

import { scanValues } from './lsp/crossref-language';
import { resolveValue, type ValueSet } from './values';

/** Markdown's inline syntax characters, escaped in a value's text so it
 *  reads as the text it is */
function escapedText(text: string): string {
  return text.replace(/[\\`*_[\]<>|~$]/g, c => '\\' + c);
}

/** `markdown` with each value's shortcode as its text from `set`, and
 *  each warning, a value that shows its shortcode kept as written */
export function resolvedMarkdown(markdown: string, set: ValueSet): { markdown: string; warnings: string[] } {
  const warnings: string[] = [];
  const warn = (message: string) => { if (!warnings.includes(message)) warnings.push(message); };
  const parts: string[] = [];
  let at = 0;
  for (const usage of scanValues(markdown)) {
    parts.push(markdown.slice(at, usage.start));
    const src = markdown.slice(usage.start, usage.end);
    at = usage.end;
    if (usage.problem) {
      warn(src + ': ' + usage.problem);
      parts.push(src);
      continue;
    }
    const { text, warnings: own } = resolveValue(set, usage.key, usage.options, usage.shortcode);
    for (const warning of own) warn(warning);
    parts.push(text === undefined ? src : escapedText(text));
  }
  parts.push(markdown.slice(at));
  return { markdown: parts.join(''), warnings };
}
