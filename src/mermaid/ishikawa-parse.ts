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
// A line that is only a %% comment and a blank line are dropped, and so
// is a directive anywhere, as Mermaid drops it (see withoutDirectives); a
// %% after text is text, as Mermaid's lexer reads it. There is no other statement: accTitle, accDescr and title lines are
// causes, as Mermaid draws them. A line starting with the header word is
// an error, as Mermaid's lexer reads it as the header; one where the word
// runs on into a longer one (`ishikawa_analysis`) is text. A label's <br>
// is a line break and its entity codes (#amp;, #9829;) are read, and the
// rest is shown as written (see display).
//
// config: ishikawa: diagramPadding, in the front matter or an init
// directive (see diagram-config.ts), is the picture's margin.

import { decodeHtmlCharacterReferences } from '../html-entities';
import { MermaidError } from './common';
import { diagramConfig } from './diagram-config';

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

/** A directive's opening, its name and the blanks after it, as Mermaid's
 *  directive pattern reads them after %%{ */
const DIRECTIVE_NAME = /\s*(?:\w+\s*:|\w+)\s*/y;

/** `text`'s lines with its directives dropped as Mermaid's removeDirectives
 *  drops them, with the number of the line of `text` each starts on (from
 *  0). As its pattern, /%%{\s*(?:\w+\s*:|\w+)\s*(?:\w+|(?:(?!}%%).|\n)*)?
 *  \s*(?:}%%)?/, reads one: %%{ and a name, then a word, or anything up to
 *  a }%% (or a line separator, or the end), then blanks and its }%% where
 *  it has one. A %%{ with no name stays. Scanned once: the next }%% and
 *  line separator are each found once for every directive after them */
function withoutDirectives(text: string): { lines: string[]; starts: number[] } {
  let out = '', from = 0, line = 0;
  const starts = [0];
  // The next line break at or after i, found once for every i before it
  // (-2: none after here)
  let newline = -1;
  const newlineFrom = (i: number) => {
    if (newline !== -2 && newline < i) { newline = text.indexOf('\n', i); if (newline < 0) newline = -2; }
    return newline;
  };
  // Text kept, its line breaks starting lines; text dropped, its line
  // breaks only counted, and a line with no text kept yet starting where
  // the text after it does
  let blank = true;
  const keep = (to: number) => {
    for (let nl = newlineFrom(from); nl >= 0 && nl < to; nl = newlineFrom(nl + 1)) starts.push(++line);
    const kept = text.slice(from, to), last = kept.lastIndexOf('\n');
    blank = (last >= 0 || blank) && /^[ \t]*$/.test(kept.slice(last + 1));
    out += kept;
    from = to;
  };
  const drop = (to: number) => {
    for (let nl = newlineFrom(from); nl >= 0 && nl < to; nl = newlineFrom(nl + 1)) line++;
    if (blank) starts[starts.length - 1] = line;
    from = to;
  };
  let close = -1, separator = -1;
  const nextAt = (found: number, at: number, find: () => number) => found >= at || found === -2 ? found : find();
  for (let at = text.indexOf('%%{'); at >= 0; at = text.indexOf('%%{', at)) {
    DIRECTIVE_NAME.lastIndex = at + 3;
    if (!DIRECTIVE_NAME.test(text)) { at += 3; continue; }
    keep(at);
    let end = DIRECTIVE_NAME.lastIndex;
    if (/\w/.test(text[end] ?? '')) {
      while (end < text.length && /\w/.test(text[end])) end++;
    } else {
      // -2: none after here
      close = nextAt(close, end, () => { const i = text.indexOf('}%%', end); return i < 0 ? -2 : i; });
      separator = nextAt(separator, end, () => { const m = /[\u2028\u2029]/g; m.lastIndex = end; return m.exec(text)?.index ?? -2; });
      end = Math.min(close < 0 ? text.length : close, separator < 0 ? text.length : separator);
    }
    while (end < text.length && /\s/.test(text[end])) end++;
    if (text.startsWith('}%%', end)) end += 3;
    drop(end);
    at = end;
  }
  keep(text.length);
  return { lines: out.split('\n'), starts };
}

/** A label as Mermaid shows it: <br> a line break, then its entity codes
 *  read, as Mermaid reads them before parsing. Not markdown, nor HTML's
 *  character references, nor a written \n, which it shows as written */
function display(raw: string): string {
  return raw.replace(/<br\s*\/?>/gi, '\n').replace(/#(\w+);/g, (m, code: string) => {
    if (/^\d+$/.test(code)) {
      // As the browser reads the &#…; Mermaid makes of it
      return decodeHtmlCharacterReferences('&#' + code + ';');
    }
    const decoded = decodeHtmlCharacterReferences('&' + code + ';');
    return decoded === '&' + code + ';' ? m : decoded;
  });
}

/** The most diagramPadding drawn, as a radar chart's margins */
const MAX_PADDING = 1000;

/** config: ishikawa: diagramPadding, from the front matter's YAML
 *  `frontMatter` or the init directives in `whole`, a number of 0 or more,
 *  held to MAX_PADDING */
function diagramPadding(frontMatter: string | undefined, whole: string): number | undefined {
  const value = diagramConfig('ishikawa', frontMatter, whole).settings.get('diagramPadding');
  const n = Number(value);
  return value !== undefined && value !== '' && !Number.isNaN(n) && n >= 0 ? Math.min(MAX_PADDING, n) : undefined;
}

/** The diagram `source` holds, its header on line `firstLine`, with the
 *  front matter's YAML where it has one, and the config of the init
 *  directives in `whole` (the diagram's source, directives before its
 *  header too) */
export function parseIshikawa(source: string, firstLine = 1, frontMatter?: string, whole = source): IshikawaDiagram {
  const { lines, starts } = withoutDirectives(source.replace(/\r\n?/g, '\n'));
  lines[0] = lines[0].replace(HEADER, '');
  const diagram: IshikawaDiagram = { padding: diagramPadding(frontMatter, whole) };
  let stack: Array<{ level: number; node: IshikawaNode }> = [];
  let baseLevel: number | undefined;
  let causes = 0;
  lines.forEach((raw, i) => {
    const line = firstLine + starts[i];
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
