// Use the destinations the Markdown readers found. Rewriting the source
// would change examples, link labels, and possibly a grid table's layout.
import { posix } from 'path';
import { htmlAttribute, htmlPieceAt } from './html-table-parser';
import { escapeHtmlText } from './gfm';
import type MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { linkDefinition } from './link-definitions';
import { LONGEST_PATH, countPath, readingBack, tooMuch } from './read-limits';
import type { MdRun, MdToken } from './md-to-docx-parse';

/** Folder of each line in the assembled paper, relative to the parent.
 * Only sections in a different folder need an entry. */
export type SectionFolders = Map<number, string>;

// A reference and an inline link can have identical destinations but
// come from different files. Mark a reference's already resolved URL
// until we visit its uses. Markdown-it replaces NUL in the source and
// percent-encodes it in URLs, so no authored URL has this prefix.
export const RESOLVED = '\0';
const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:|[\\/#?])/i;

/** Let markdown-it read the definition, including its title and any
 * continuation lines. Only its location decides the destination. */
export function sectionReferenceLinks(md: MarkdownIt): void {
  md.block.ruler.at('reference', (state, line, end, silent) => {
    const folderAt = state.env.sectionFolderAt;
    if (!folderAt || silent || state.src[state.bMarks[line] + state.tShift[line]] !== '[') return linkDefinition(state, line, end, silent);
    const previous = state.env.references;
    const found: Record<string, { href: string; title: string }> = {};
    state.env.references = found;
    try {
      if (!linkDefinition(state, line, end, silent)) return false;
    } finally {
      state.env.references = previous;
    }
    const links = state.env.references ??= {};
    for (const [name, ref] of Object.entries(found)) {
      if (links[name] !== undefined) continue;
      if (ref.href && !ABSOLUTE.test(ref.href)) ref.href = RESOLVED + relativeTo(folderAt(line) ?? '', ref.href, true);
      links[name] = ref;
    }
    return true;
  });
}

/** Markdown-it has encoded a URL already, but an image file's name in
 * Word (wp:docPr) is a filesystem path. Leave schemes, anchors and absolute
 * paths alone. A fragment or query may contain slashes of its own. */
function relativeTo(folder: string, value: string, url: boolean, back = false): string {
  if (!back && value.startsWith(RESOLVED)) return value.slice(1);
  if (!value || !folder || folder === '.') return value;
  // Each of a link's words has its URL, which can be as long as a line
  if (value.length > LONGEST_PATH && readingBack() && !ABSOLUTE.test(value.slice(0, 100))) tooMuch();
  if (ABSOLUTE.test(value)) return value;
  const dir = url ? folder.split('/').map(encodeURIComponent).join('/') : folder;
  const at = url ? value.search(/[?#]/) : -1;
  const path = at === -1 ? value : value.slice(0, at);
  let result: string;
  if (!back) result = posix.join(dir, path);
  else {
    // A link can point above the paper's own folder. Resolving it from
    // the filesystem root would silently drop its leading ../ steps.
    const target = posix.normalize(path);
    result = target === '..' || target.startsWith('../')
      ? posix.join(posix.relative('/' + dir, '/'), target)
      : posix.relative('/' + dir, '/' + target) || '.';
    if (url && path.endsWith('/') && !result.endsWith('/')) result += '/';
  }
  if (at !== -1) result += value.slice(at);
  countPath(result.length);
  return result;
}

export function inSection(folder: string, value: string, url: boolean): string {
  return relativeTo(folder, value, url, true);
}

/** `value`, a destination in a file in `folder`, from the paper's folder */
export function outOfSection(folder: string, value: string, url: boolean): string {
  return relativeTo(folder, value, url);
}

/** A missing image goes back as Markdown in the file that used it. */
export function imageUrlAsWritten(src: string, folder: string): string {
  return src.startsWith(RESOLVED) ? inSection(folder, src.slice(1), true) : src;
}

/** A raw HTML image, or a link in an HTML block. Skip comments and
 * attribute text, which may contain examples of either. */
function previewHtml(html: string, folder: string): string {
  let output = '', copied = 0;
  for (let at = 0; at < html.length;) {
    const piece = htmlPieceAt(html, at);
    if (piece.kind === 'tag') {
      const tag = html.slice(at, piece.end);
      const name = /^<img\s/i.test(tag) ? 'src' : /^<a\s/i.test(tag) ? 'href' : undefined;
      const attr = name && htmlAttribute(tag, name);
      if (attr) {
        const path = relativeTo(folder, attr.value, true);
        if (path !== attr.value) {
          output += html.slice(copied, at + attr.start) + name + '="' + escapeHtmlText(path).replace(/"/g, '&quot;') + '"';
          copied = at + attr.end;
        }
      }
    }
    at = piece.end;
  }
  return output + html.slice(copied);
}

/** The preview asks for a URL from the parent document. A cell with
 * no source map of its own belongs to the preceding row or table. */
export function previewSectionPaths(tokens: Token[], folderAt: (line: number, original?: boolean) => string | undefined): void {
  let folder: string | undefined;
  const visit = (children: Token[], folder: string) => {
    for (const child of children) {
      if (child.type === 'html_inline') child.content = previewHtml(child.content, folder);
      const attr = child.type === 'image' ? 'src' : child.type === 'link_open' ? 'href' : undefined;
      const value = attr && child.attrGet(attr);
      if (attr && value) child.attrSet(attr, relativeTo(folder, value, true));
      // Alt text renders as plain text. A figure's caption shares those
      // attributes, so resolve its links only in the visible caption.
      if (child.children && child.type !== 'image') visit(child.children, folder);
    }
  };
  for (const token of tokens) {
    if (token.map) folder = folderAt(token.map[0], token.meta?.manuscriptMapIsOriginal);
    if (folder && token.type === 'html_block') token.content = previewHtml(token.content, folder);
    if (token.children) visit(token.children, folder ?? '');
  }
}

/** A .docx's relationships and pictures share one base folder. */
export function wordSectionPaths(tokens: MdToken[], folderAt: (line: number) => string | undefined): void {
  const visit = (runs: MdRun[], folder: string) => {
    for (const run of runs) {
      if (run.imageSrc) {
        run.imageSrc = relativeTo(folder, run.imageSrc, false);
        const source = run.imageSource;
        // Missing images travel as hidden Markdown. A reference's URL
        // already uses the parent's base. For a file outside the output
        // tree import can only keep that URL inline.
        if (folder && source && !(typeof source === 'function' && (folder === '..' || folder.startsWith('../')))) {
          run.imageFolder = folder;
          if (typeof source === 'function') run.imageSource = () => source(folder);
        }
      }
      if (run.href) run.href = relativeTo(folder, run.href, true);
      if (run.innerRuns) visit(run.innerRuns, folder);
      if (run.oldRuns) visit(run.oldRuns, folder);
      if (run.newRuns) visit(run.newRuns, folder);
      if (run.figure) visit(run.figure.captionRuns, folder);
    }
  };
  for (const token of tokens) {
    const folder = (token.sourceRange && folderAt(token.sourceRange[0])) ?? '';
    if (folder && token.type === 'code_block') token.sectionFolder = folder;
    visit(token.runs, folder);
    for (const row of token.rows ?? []) for (const cell of row.cells) visit(cell.runs, folder);
  }
}
