// -----------------------------------------------------------
// The CLI's --to md: one Markdown file for Quarto, pandoc or any other tool,
// with each value as its text (see resolvedMarkdown), each section in place
// of its include, and each included table as a Markdown one, as Word gets
// them. A relative path in it works from the folder it's written in.
// -----------------------------------------------------------

import { dirname, isAbsolute, relative, sep } from 'path';
import type MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { computeMarkdownRegions, isInsideCodeRegion, mergeRegions } from './code-regions';
import { MARKDOWN_FILE_RE, parseEmbedDirective, preprocessEmbedsTracked, withEmbedPath, type EmbedResolver } from './embed-preprocess';
import { plainTable } from './formatting';
import { frontmatterRange, maskFrontmatter, normalizeBibPath, parseFrontmatter } from './frontmatter';
import { escapeHtmlText } from './gfm';
import { extractHtmlTables, htmlAttribute, htmlPieceAt } from './html-table-parser';
import { readDocumentParts } from './lsp/notes-as-text';
import { DISPLAY_MATH_ENVIRONMENTS } from './latex-env-preprocess';
import { isCitationLabel } from './link-definitions';
import { outOfSection } from './markdown-embed-paths';
import { computeDollarMathRegions, DOCX_DOLLAR_MATH_OPTIONS } from './math-delimiters';
import { createMarkdownIt } from './md-to-docx-parse';
import { formatTableNumbers } from './table-number-format';
import type { TableNumberFormat } from './table-metadata';
import { resolvedMarkdown } from './value-resolve';
import type { ValueSet } from './values';
import { yamlScalar } from './yaml-scalar';

// Export's own parser, so an equation's or a note's brackets are no link
let exportParser: MarkdownIt | undefined;

/** The destinations of the links and images `text` shows, and of its link
 *  definitions, as markdown-it writes them */
function destinations(text: string): Set<string> {
  const found = new Set<string>();
  const env: { references?: Record<string, { href: string }> } = {};
  const visit = (tokens: Token[]) => {
    for (const token of tokens) {
      const url = token.type === 'image' ? token.attrGet('src') : token.type === 'link_open' ? token.attrGet('href') : null;
      if (url) found.add(url);
      if (token.children) visit(token.children);
      // A tracked change's text, which export parses on its own, as its
      // token has it as written; a comment's is no Markdown
      if (token.type === 'critic_markup' && (token as Token & { criticType?: string }).criticType !== 'critic_comment') visit(parser.parse(token.content, env));
    }
  };
  const parser = exportParser ??= createMarkdownIt();
  visit(parser.parse(text, env));
  for (const { href } of Object.values(env.references ?? {})) found.add(href);
  return found;
}

/** `text`, a Markdown file in `folder`, with each relative link and image
 *  path in it, outside code and equations, from where `folder` starts. One
 *  in a grid table's row is kept, as a path of another length would move its
 *  |, and passed to `kept`. */
export function withPathsFrom(folder: string, text: string, kept: (path: string) => void): string {
  if (!folder) return text;
  const edits: { start: number; end: number; text: string }[] = [];
  // Its body, and each note's text on its own, as export reads them
  readDocumentParts(maskFrontmatter(text), (source, offset) => {
    if (!/\]\(|\]:|<(?:img|a)\s/i.test(source)) return;
    const { codeRegions, htmlRegions, inlineBlocks } = computeMarkdownRegions(source, { html: 'all', inlineBlocks: 'separate' });
    const equations = [...source.matchAll(/\\begin\{([A-Za-z]+\*?)\}[\s\S]*?\\end\{\1\}/g)].filter(match => DISPLAY_MATH_ENVIRONMENTS.has(match[1]))
      .map(match => ({ start: match.index, end: match.index + match[0].length }));
    // An equation is within one paragraph or cell, as in two of `Cost ($)`
    for (const { start, end } of source.includes('$') ? inlineBlocks : []) {
      for (const math of computeDollarMathRegions(source.slice(start, end), undefined, DOCX_DOLLAR_MATH_OPTIONS)) equations.push({ start: start + math.start, end: start + math.end });
    }
    const code = mergeRegions([...codeRegions, ...equations]);
    const shown = destinations(source);
    const add = (start: number, end: number, written: string) => {
      if (written === source.slice(start, end) || isInsideCodeRegion(start, code)) return;
      const at = offset(start);
      const line = text.lastIndexOf('\n', at - 1) + 1;
      if (/^[ \t]*\|/.test(text.slice(line, at))) {
        const block = text.slice(text.lastIndexOf('\n\n', line) + 1, (text.indexOf('\n\n', line) + 1 || text.length + 1) - 1);
        if (/^[ \t]*\+(?:[-=:]+\+)+[ \t]*$/m.test(block)) return kept(source.slice(start, end));
      }
      edits.push({ start: at, end: at + end - start, text: written });
    };
    // `](path`, and a definition's `[label]: path`
    for (const match of source.matchAll(/\]\([ \t\n]*|^[ \t>]*\[((?!\^)(?:[^\]\\\n]|\\.)+)\]:[ \t]*\n?[ \t]*/gm)) {
      const start = match.index + match[0].length;
      // Nor what follows a citation and a colon, which is text
      if (isInsideCodeRegion(start, htmlRegions) || match[1] !== undefined && isCitationLabel(match[1])) continue;
      const { ok, pos, str } = exportParser!.helpers.parseLinkDestination(source, start, source.length);
      if (!ok || !str || !shown.has(exportParser!.normalizeLink(str))) continue;
      if (source[start] === '<') add(start + 1, pos - 1, outOfSection(folder, source.slice(start + 1, pos - 1), false));
      else add(start, pos, outOfSection(folder, source.slice(start, pos), true));
    }
    // An <img> or <a>, not one in a comment
    for (let at = source.indexOf('<'); at >= 0 && at < source.length;) {
      if (isInsideCodeRegion(at, code)) { at = source.indexOf('<', at + 1); continue; }
      const piece = htmlPieceAt(source, at);
      const tag = piece.kind === 'tag' ? source.slice(at, piece.end) : '';
      const name = /^<img\s/i.test(tag) ? 'src' : /^<a\s/i.test(tag) ? 'href' : undefined;
      const attribute = name && htmlAttribute(tag, name);
      if (attribute) {
        const path = outOfSection(folder, attribute.value, true);
        if (path !== attribute.value) add(at + attribute.start, at + attribute.end, name + '="' + escapeHtmlText(path).replace(/"/g, '&quot;') + '"');
      }
      at = source.indexOf('<', Math.max(piece.end, at + 1));
    }
  });
  edits.sort((a, b) => a.start - b.start);
  let out = '', from = 0;
  for (const edit of edits) {
    if (edit.start < from) continue;
    out += text.slice(from, edit.start) + edit.text;
    from = edit.end;
  }
  return out + text.slice(from);
}

/** A character that takes an escape in a table, held as two characters
 *  while the table is laid out, as its escape is, so a grid's columns fit */
const held = (mark: string) => String.fromCodePoint(0xF0000 + mark.charCodeAt(0), 0xF005C);
const HELD = /([\u{F0021}-\u{F007E}])\u{F005C}/gu;
const markOf = (character: string) => String.fromCodePoint(character.codePointAt(0)! - 0xF0000);
/** A list's marker as pandoc also reads one, `(1)`, `a)` or `iv.`, that
 *  starts a cell or a line in it: its ( or, without one, its . or ) */
const PANDOC_MARKER = /(<t[dh][^>]*>|<br>)(?:\((?=(?:[a-z]|[ivxlcdm]+|\d+)\)(?:\s|<))|([a-z]|[ivxlcdm]+|#)([.)])(?=\s|<))/gi;

/** `html`, the tables of an included file, each as Word shows its numbers,
 *  by the table-digits and the like in the comments `before` it or its
 *  document's `format`, as a pipe or grid table, which any tool reads, or
 *  as HTML where it holds an image or a caption of its own. `data`: its
 *  cells are a data file's text, not Markdown's. */
function writtenTables(html: string, before: string[], format: TableNumberFormat, data: boolean, warn: (message: string) => void): string {
  // The comments right before the include, which a table's settings are in,
  // to the include before it, whose table they'd be
  let first = before.length;
  while (first > 0 && /^\s*(?:<!--.*-->\s*)?$/.test(before[first - 1]) && !parseEmbedDirective(before[first - 1])) first--;
  let settings = before.slice(first).map(line => line.trim()).join('\n');
  let out = '', from = 0;
  for (const { start = 0, end = 0 } of extractHtmlTables(html)) {
    const lead = html.slice(from, start);
    const above = settings + '\n' + lead;
    const numbers = formatTableNumbers(above + html.slice(start, end), format);
    numbers.warnings.forEach(warn);
    const table = numbers.output.slice(above.length)
      // What a file's cell holds in full, for the formatting just done
      .replace(/ data-mm-(?:kind|raw|format)="[^"]*"/g, '').replace(/<span class="mm-missing-value">(.*?)<\/span>/g, '$1');
    // What pandoc reads as a citation, superscript, subscript, equation,
    // command or tag, in a data file's text, which this extension's escapes
    // leave, as two headers of `Cost ($)`. Word shows no equation in a
    // Markdown file's table either. Code takes no escape. The number step
    // writes some of them as references (see withoutMarks).
    const literal = table.replace(data ? /[@^~$\\]|&lt;|&#000(?:36|92|126);/g : /<code\b[^>]*>[\s\S]*?<\/code>|<!--[\s\S]*?-->|[$\\]|&#000(?:36|92);/g,
      mark => mark === '&lt;' ? held('<') : mark.startsWith('&#') ? held(String.fromCharCode(+mark.slice(2, -1))) : mark.length > 1 ? mark : held(mark));
    // A grid table's cells are blocks to pandoc, where a pipe table's aren't
    const plain = plainTable(literal);
    const grid = plain?.startsWith('+') ? plainTable(literal.replace(PANDOC_MARKER, (_, tag: string, name: string | undefined, end: string) => tag + (name === undefined ? held('(') : name + held(end)))) : null;
    out += lead + (plain === null ? table.replace(/^(<table[^>]*) data-embed-idx="\d+"/, '$1')
      : (grid ?? plain).replace(HELD, (_, character: string) => '\\' + markOf(character)));
    from = end;
    settings = '';
  }
  return out + html.slice(from);
}

/** `markdown` with its frontmatter's bibliography and style files, one or a
 *  list, from where `folder` starts, each that `exists` in the paper's own */
function withFilesFrom(folder: string, markdown: string, exists: (path: string) => boolean): string {
  const range = frontmatterRange(markdown);
  if (!range) return markdown;
  const moved = (written: string, bibliography: boolean): string => {
    const value = yamlScalar(written.trim());
    const file = value && bibliography ? normalizeBibPath(value) : value;
    // Without its .bib too, which other tools need
    return file && (folder || file !== value) && !isAbsolute(file) && exists(file) ? written.replace(written.trim(), () => JSON.stringify(outOfSection(folder, file, false))) : written;
  };
  let key: string | undefined;
  const lines = markdown.slice(range.yamlStart, range.closingStart).split('\n').map(line => {
    const start = /^([\w-]+):/.exec(line);
    if (start) key = /^(?:bibliography|bib|bibtex|csl)$/.test(start[1]) ? start[1] : undefined;
    if (!key) return line;
    const list = /^((?:[\w-]+:)?[ \t]*\[)([^\]]*)(\].*)$/.exec(line);
    if (list) return list[1] + list[2].split(',').map(item => moved(item, key !== 'csl')).join(',') + list[3];
    const one = /^((?:[\w-]+:|[ \t]*-)[ \t]+)(\S.*?)(\s*|\s+#.*)$/.exec(line);
    return one ? one[1] + moved(one[2], key !== 'csl') + one[3] : line;
  });
  return markdown.slice(0, range.yamlStart) + lines.join('\n') + markdown.slice(range.closingStart);
}

export interface ResolvedPaper {
  markdown: string;
  /** Warnings with no place of their own, each with the file it's about,
   *  and whether it's of a value, which --strict stops at */
  warnings: { file: string; message: string; ofValue?: true }[];
}

/** `markdown`, the paper at the absolute path `documentPath`, for other
 *  tools, to be written in the folder `outputFolder` (see above) */
export function resolvedPaper(markdown: string, documentPath: string, outputFolder: string, set: ValueSet, resolver: EmbedResolver): ResolvedPaper {
  const warnings: ResolvedPaper['warnings'] = [];
  const warn = (file: string, message: string, ofValue?: true) => {
    if (!warnings.some(other => other.file === file && other.message === message)) warnings.push({ file, message, ...(ofValue ? { ofValue } : {}) });
  };
  const folderOf = (file: string) => relative(outputFolder, dirname(file)).split(sep).join('/');
  const keptPath = (file: string) => (path: string) => warn(file, 'The path ' + path + ' in a grid table is kept as written, though it starts from another folder.');
  const filled = (text: string, file: string) => {
    const result = resolvedMarkdown(text, set);
    for (const message of result.warnings) warn(file, message, true);
    return withPathsFrom(folderOf(file), result.markdown, keptPath(file));
  };
  const { metadata } = parseFrontmatter(markdown);
  const format: TableNumberFormat = { digits: metadata.tableDigits, decimalMark: metadata.tableDecimalMark, digitGrouping: metadata.tableDigitGrouping };
  const unread = (directive: string, document: string, error: string) => {
    warn(document, error.replace(/^Error: could not embed/, 'Couldn\'t include'));
    const { path } = parseEmbedDirective(directive)!;
    return isAbsolute(path) ? directive : withEmbedPath(directive, outOfSection(folderOf(document), path, false));
  };
  const assembled = preprocessEmbedsTracked(filled(markdown, documentPath), resolver, documentPath, 0, { forOtherTools: {
    section: filled,
    // Its links before its layout, so a grid table's columns fit them
    table: (html, before, path) => writtenTables(withPathsFrom(folderOf(path), html, () => {}), before, format, !MARKDOWN_FILE_RE.test(path), message => warn(path, message)),
    unread,
  } });
  for (const message of assembled.warnings) warn(documentPath, message);
  return { markdown: withFilesFrom(folderOf(documentPath), assembled.output, path => !!resolver.readFile(resolver.resolveRelative(documentPath, path))), warnings };
}
