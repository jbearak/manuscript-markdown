// One YAML scalar on one line, as front matter has it, read without the
// rest of frontmatter.ts, so modules that load apart from it (the Mermaid
// renderer, see src/mermaid/load.ts) can read one without what it imports.

/**
 * The text of a YAML scalar on one line, `raw`, as after a key's colon:
 * one in double quotes, with its escapes read, one in single quotes, where
 * '' is a quote, or one in none, to a comment, which a space and a # start.
 * Undefined where a quote doesn't close on the line or text follows it.
 */
export function yamlScalar(raw: string): string | undefined {
  const text = raw.trim();
  const quote = text[0];
  if (quote !== '"' && quote !== "'") return text.replace(/(^|[ \t])#.*$/, '').trim();
  let value = '';
  let at = 1;
  for (; at < text.length; at++) {
    const c = text[at];
    if (quote === "'") {
      if (c !== "'") value += c;
      else if (text[at + 1] === "'") value += text[++at];
      else break;
    } else if (c === '"') {
      break;
    } else if (c !== '\\') {
      value += c;
    } else {
      const e = text[++at];
      const hex = e === 'x' ? 2 : e === 'u' ? 4 : e === 'U' ? 8 : 0;
      if (hex > 0) {
        const digits = text.slice(at + 1, at + 1 + hex);
        const code = parseInt(digits, 16);
        if (digits.length < hex || !/^[0-9A-Fa-f]+$/.test(digits) || code > 0x10FFFF) return undefined;
        value += String.fromCodePoint(code);
        at += hex;
      } else {
        const escaped = YAML_ESCAPES[e];
        if (escaped === undefined) return undefined;
        value += escaped;
      }
    }
  }
  if (at >= text.length) return undefined;
  const rest = text.slice(at + 1).trim();
  return rest === '' || rest.startsWith('#') ? value : undefined;
}

const YAML_ESCAPES: Record<string, string> = {
  '0': '\0', 'a': '\x07', 'b': '\b', 't': '\t', '\t': '\t', 'n': '\n', 'v': '\v', 'f': '\f', 'r': '\r', 'e': '\x1b',
  ' ': ' ', '"': '"', '/': '/', '\\': '\\', 'N': '\x85', '_': '\xa0', 'L': '\u2028', 'P': '\u2029',
};
