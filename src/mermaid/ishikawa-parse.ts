// Mermaid Ishikawa (fishbone) source (`ishikawa` or `ishikawa-beta`, in
// any case) read into its effect and the tree of its causes, line by line
// as Mermaid 12's grammar reads it:
//
// - the first line of text, on the header's line or after it, is the
//   effect, however far it's indented;
// - each line after it is a cause, a child of the nearest line above it
//   that's less indented. Indentation is counted in characters (a tab is
//   one) from the first cause's, so the effect's own doesn't count, and a
//   cause indented less than the first is a cause of the effect.
//
// A line that is only a %% comment, a blank line and a %%{…}%% directive
// anywhere are dropped; a %% after text is text, as Mermaid's lexer reads
// it. There is no other statement: accTitle, accDescr and title lines are
// causes, as Mermaid draws them. A line starting with the header word is
// an error, as Mermaid's lexer reads it as the header; one where the word
// runs on into a longer one (`ishikawa_analysis`) is text. A label's <br>
// is a line break and its entity codes (#amp;, #9829;) are read, and the
// rest is shown as written (see display).
//
// The front matter's config: ishikawa: diagramPadding is the picture's
// margin; it is read here with a few lines of its own.

import { decodeHtmlCharacterReferences } from '../html-entities';
import { MermaidError } from './common';

export interface IshikawaNode {
  text: string;
  children: IshikawaNode[];
}

export interface IshikawaDiagram {
  /** The effect, with its causes; none where the source has no text */
  root?: IshikawaNode;
  /** The picture's margin, where the front matter gives one */
  padding?: number;
}

/** The most causes a diagram may have */
export const MAX_CAUSES = 500;

// As Mermaid's lexer reads the header word: jison gives a literal rule
// ending in a letter a \b, so `ishikawa_x` is text, `ishikawa-x` the word
const HEADER = /^\s*ishikawa(?:-beta\b|\b)/i;

/** A label as Mermaid shows it: <br> a line break, then its entity codes
 *  read, as Mermaid reads them before parsing. Not markdown, nor HTML's
 *  character references, nor a written \n, which it shows as written */
function display(raw: string): string {
  return raw.replace(/<br\s*\/?>/gi, '\n').replace(/#(\w+);/g, (m, code: string) => {
    if (/^\d+$/.test(code)) {
      const n = Number(code);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
    }
    const decoded = decodeHtmlCharacterReferences('&' + code + ';');
    return decoded === '&' + code + ';' ? m : decoded;
  });
}

/** config: ishikawa: diagramPadding in front matter `yaml`, a number of 0
 *  or more */
function diagramPadding(yaml: string | undefined): number | undefined {
  const path: Array<{ indent: number; key: string }> = [];
  let padding: number | undefined;
  for (const line of (yaml ?? '').split('\n')) {
    // A key, quoted or not, and its value
    const m = /^(\s*)(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))\s*:\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const key = m[2] ?? m[3] ?? m[4];
    while (path.length && path[path.length - 1].indent >= m[1].length) path.pop();
    if (key === 'diagramPadding' && path.map(p => p.key).join('.') === 'config.ishikawa') {
      // To a comment (a # after a blank), unquoted
      const value = m[5].replace(/(^|\s)#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');
      const n = Number(value);
      if (value !== '' && Number.isFinite(n) && n >= 0) padding = n;
    }
    path.push({ indent: m[1].length, key });
  }
  return padding;
}

/** The diagram `source` holds, its header on line `firstLine` */
export function parseIshikawa(source: string, firstLine = 1, frontMatter?: string): IshikawaDiagram {
  // Directives out, their line breaks kept
  const lines = source.replace(/\r\n?/g, '\n')
    .replace(/%%\{[\s\S]*?\}%%/g, m => m.replace(/[^\n]/g, ''))
    .split('\n');
  lines[0] = lines[0].replace(HEADER, '');
  const diagram: IshikawaDiagram = { padding: diagramPadding(frontMatter) };
  let stack: Array<{ level: number; node: IshikawaNode }> = [];
  let baseLevel: number | undefined;
  let causes = 0;
  lines.forEach((raw, i) => {
    const line = firstLine + i;
    if (/^\s*(%%.*)?$/.test(raw)) return;
    const indent = /^\s*/.exec(raw)![0].length;
    const text = raw.trim();
    if (HEADER.test(text)) throw new MermaidError('Unexpected "' + text + '"', line);
    const node: IshikawaNode = { text: display(text), children: [] };
    if (!diagram.root) {
      diagram.root = node;
      stack = [{ level: 0, node }];
      return;
    }
    if (++causes > MAX_CAUSES) throw new MermaidError('Too many causes to draw (at most ' + MAX_CAUSES + ')', line);
    baseLevel ??= indent;
    const level = Math.max(1, indent - baseLevel + 1);
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ level, node });
  });
  return diagram;
}
