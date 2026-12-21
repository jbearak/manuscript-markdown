import { yamlScalar } from './yaml-scalar';
import { specOf, type NumberStyle } from './value-styles';
import type { ValueIssue } from './values';

/** A placeholder's own number format, after its colon, as `{p.value:p}` or
 *  `{est:2}` (see specOf) */
/** `weak`: digits a shortcode's digits= or sig= overrides, as a built-in
 *  journal format's {est:2} */
export interface PlaceholderFormat { digits?: number | 'source'; style: NumberStyle; weak?: true }

export interface Template {
  text: string;
  tokens: Array<{ literal: string } | { name: string; format?: PlaceholderFormat }>;
}

function parse(text: string): Template | string {
  if (!text.trim()) return 'The template is empty.';
  const tokens: Template['tokens'] = [];
  let literal = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '{' && c !== '}') literal += c;
    else if (text[i + 1] === c) { literal += c; i++; }
    else {
      if (c === '}') return 'Unmatched } in the template.';
      const close = text.indexOf('}', i + 1);
      if (close < 0) return 'Unmatched { in the template.';
      const inside = text.slice(i + 1, close);
      const colon = inside.indexOf(':');
      const name = colon < 0 ? inside : inside.slice(0, colon);
      if (!/^[\w.-]+$/.test(name)) return 'Expected a field name inside the braces.';
      const format = colon < 0 ? undefined : specOf(inside.slice(colon + 1));
      if (typeof format === 'string') return '{' + inside + '}: ' + format;
      if (literal) tokens.push({ literal });
      literal = '';
      tokens.push(format ? { name, format } : { name });
      i = close;
    }
  }
  if (literal) tokens.push({ literal });
  return { text, tokens };
}

// The journal styles' 95% is checked against an interval whose level is
// known (see formattedValue), as `min90` and `max90`
const builtin = new Map(Object.entries({
  est: '{est}', lo: '{lo}', hi: '{hi}', ci: '{lo} to {hi}', 'est-ci': '{est} ({lo} to {hi})',
  apa: '{est:2}, {level}% CI [{lo:2}, {hi:2}], p = {p:p,leading-zero=no}',
  'apa-ci': '{est:2}, {level}% CI [{lo:2}, {hi:2}]',
  nejm: '{est:2} ({level}% CI, {lo:2} to {hi:2}); P={p:p2}',
  'nejm-ci': '{est:2} ({level}% CI, {lo:2} to {hi:2})',
  p: 'p = {p:p}',
}).map(([name, text]) => {
  // A journal format's two digits for the estimate and bounds are its
  // default, which the shortcode's digits= or sig= overrides, as papaja's
  // digits does; the p-value keeps its style
  const template = parse(text) as Template;
  for (const token of template.tokens) {
    if ('name' in token && token.format && ['est', 'lo', 'hi'].includes(token.name)) token.format.weak = true;
  }
  return [name, template];
}));

export function templatesOf(lines: string[], firstLine: number, issues: ValueIssue[]): Map<string, Template> {
  const templates = new Map(builtin);
  const seen = new Set<string>();
  for (const [i, line] of lines.entries()) {
    const match = /^value-format-([^:]*):(.*)$/.exec(line.replace(/\r$/, ''));
    if (!match) continue;
    const [, name, raw] = match;
    const warn = (message: string, fix?: string) => issues.push({ line: firstLine + i, message: 'value-format-' + name + ': ' + message, fix });
    if (!/^[\w-]+$/.test(name)) { warn('Use only letters, digits, _ and - in a format name.'); continue; }
    if (seen.has(name)) { warn('This format is defined twice. The first definition is used.'); continue; }
    seen.add(name);
    // A malformed override must not silently use different punctuation
    // (or a different set of parts) from the built-in template.
    templates.delete(name);
    const text = yamlScalar(raw);
    if (!/^['"]/.test(raw.trim()) || text === undefined) {
      const fix = text === undefined ? undefined : 'value-format-' + name + ': ' + JSON.stringify(text) + raw.slice(raw.indexOf(text) + text.length);
      warn('Quote the template with single or double quotes.', fix);
      continue;
    }
    const template = parse(text);
    if (typeof template === 'string') warn(template);
    else templates.set(name, template);
  }
  return templates;
}
