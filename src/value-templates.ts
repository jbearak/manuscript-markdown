import { yamlScalar } from './yaml-scalar';
import type { ValueIssue } from './values';

export interface Template {
  text: string;
  tokens: Array<{ literal: string } | { name: string }>;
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
      const name = text.slice(i + 1, close);
      if (name.includes(':')) return 'A colon in a placeholder is reserved.';
      if (!/^[\w.-]+$/.test(name)) return 'Expected a field name inside the braces.';
      if (literal) tokens.push({ literal });
      literal = '';
      tokens.push({ name });
      i = close;
    }
  }
  if (literal) tokens.push({ literal });
  return { text, tokens };
}

const builtin = new Map(Object.entries({
  est: '{est}', lo: '{lo}', hi: '{hi}', ci: '{lo} to {hi}', 'est-ci': '{est} ({lo} to {hi})',
}).map(([name, text]) => [name, parse(text) as Template]));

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
