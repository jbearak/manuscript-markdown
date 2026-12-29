// Word edits the assembled manuscript. Split the Markdown only after
// conversion so citations, captions, tracked changes and notes all use the
// same document-wide numbering and the same readers as a one-file paper.
import { dirname, join, posix, relative, resolve, sep } from 'path';
import { closeSync, constants, lstatSync, mkdirSync, openSync, writeFileSync } from 'fs';
import { readlink, realpath } from 'fs/promises';
import { canonicalPath } from './bibliography-paths';
import { MARKDOWN_FILE_RE, MAX_MARKDOWN_EMBEDS, isMarkdownEmbed, parseEmbedDirective, sectionMarker, storedEmbedDirective, withEmbedPath, type MarkdownEmbeds, type SectionFile } from './embed-preprocess';
import { SECTION_MARKER, UUID } from './section-marker';
import { type FileForm, isFileForm } from './newlines';
import type { ContentItem } from './converter';
import { inSection } from './markdown-embed-paths';
import { extractFootnoteDefinitions, imageWithFolder } from './md-to-docx-parse';
import { tableCaptionSource } from './captions';
import { importedPictures, type ImportedPictures } from './imported-pictures';
import type { ProjectFiles } from './project-files';

const PICTURE_FILE_RE = /\.(?:png|jpe?g|gif|svg)$/i;

/** Whether import may write a section to `path`: 'replaces' where a file is
 *  there that it may write over, false where it needs another name */
export type MarkdownFileAvailable = (path: string) => boolean | 'replaces' | 'blocked';
export type SectionTable = (item: ContentItem, raw: string) => string | undefined;

interface Restored {
  markdown: string;
  /** Portable paths, relative to the directory of the parent manuscript. */
  markdownFiles?: Map<string, string>;
  /** The form of each of those files, but one by an older version */
  forms?: Map<string, FileForm>;
  /** The sections' directives, as the files have them */
  directives?: string[];
  warnings: string[];
}

const sectionKey = new RegExp('^' + UUID + '$');
const inlineMarker = new RegExp('\\\\?(<!-- /?mm-section-' + UUID + ' -->)', 'g');

/** Whether `file`, from a document, is what a section's file has beside its text */
const isSectionFile = (file: unknown): file is SectionFile => isFileForm(file)
  && [(file as SectionFile).start, (file as SectionFile).end].every(space => space === undefined || typeof space === 'string' && !/[^ \t\n]/.test(space));

/** null when absent, undefined when present but unreadable. */
export function readMarkdownSections(stored: string | null): MarkdownEmbeds | null | undefined {
  if (stored === null) return null;
  try {
    const value = JSON.parse(stored);
    const labels = (list: unknown) => Array.isArray(list) && list.every(label => typeof label === 'string' && /^[\w-]+$/.test(label));
    if (!labels(value?.parentNotes) || !Array.isArray(value.sections) || !value.sections.length || value.sections.length > MAX_MARKDOWN_EMBEDS) return;
    if (value.beforeCaptions !== undefined && (!Array.isArray(value.beforeCaptions) || value.beforeCaptions.length > 2 * value.sections.length)) return;
    for (const section of value.sections) {
      const text = section?.directive;
      if (typeof text !== 'string' || !labels(section.notes) || typeof section.id !== 'string' || !sectionKey.test(section.id)) return;
      const directive = storedEmbedDirective(text);
      if (!directive || !isMarkdownEmbed(directive)) return;
      if (section.frontmatter !== undefined && typeof section.frontmatter !== 'string' || section.file !== undefined && !isSectionFile(section.file)) return;
    }
    return value;
  } catch {
    return;
  }
}

export function sectionNoteLabels(metadata: MarkdownEmbeds): Set<string> {
  const labels = new Set(metadata.parentNotes);
  for (const section of metadata.sections) for (const label of section.notes) labels.add(label);
  return labels;
}

/** Interpret both slash styles on every platform. A document can name
 * files outside its folder on export, but cannot choose such a destination
 * for import. Check the joined path, so parts/a.md may include ../b.md. */
function outputPath(directory: string, relative: string, type = MARKDOWN_FILE_RE): string | undefined {
  const path = relative.replace(/\\/g, '/');
  if (path.startsWith('/') || !type.test(path) || /[\p{Cc}<>:"|?*]/u.test(path)) return;
  const name = posix.join(directory, path);
  if (name.length > 1024 || name.split('/').some(part =>
    part.startsWith('.') || type !== MARKDOWN_FILE_RE && Buffer.byteLength(part) > 255 || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) return;
  return name;
}

// Word writes notes after the document, regardless of where the definition
// was. Put their *edited* definitions back with the files that defined them.
function* linesWithNotes(markdown: string, sections: MarkdownEmbeds['sections'], markers: Map<string, Marker>) {
  const owners = new Map<string, number>();
  sections.forEach((section, i) => {
    for (const label of section.notes) owners.set(label, i);
  });
  const lines = markdown.split('\n');
  // Word puts each caption beside its table. Move the file boundaries
  // that used to be between them back in front of the edited caption.
  for (let line = 0; line < lines.length; line++) {
    if (!markers.get(lines[line])?.beforeCaption) continue;
    let caption = line - 1;
    while (caption >= 0 && !lines[caption]) caption--;
    if (caption < 1 || lines[caption - 1] || !tableCaptionSource(lines[caption])) continue;
    // Keep each marker's gaps, even between consecutive directives.
    // The blank line Word put before the caption now ends its paragraph.
    let next = line + 1;
    while (next < lines.length && (!lines[next] || markers.get(lines[next])?.beforeCaption)) next++;
    const text = lines[caption];
    lines.copyWithin(caption - 1, caption + 1, next);
    lines[next - 2] = text;
    lines[next - 1] = '';
    line = next - 1;
  }
  const moved = new Map<number, number>();
  const notes = new Map<number, string[][]>();
  if (owners.size) {
    // The section each line is in, as one laid out as the paper's (see
    // block-layout.ts) has its definitions already where they were
    const open: number[] = [];
    const within = lines.map(line => {
      const marker = markers.get(line);
      if (marker?.close) open.pop();
      else if (marker) open.push(marker.index);
      return open[open.length - 1];
    });
    extractFootnoteDefinitions(markdown, (label, body, line) => {
      const index = owners.get(label);
      if (index === undefined || within[line] === index) return;
      const end = line + body.split('\n').length;
      const parts = notes.get(index) ?? [];
      parts.push(lines.slice(line, end));
      notes.set(index, parts);
      moved.set(line > 0 && !lines[line - 1] ? line - 1 : line, end);
    });
  }
  for (let i = 0; i < lines.length;) {
    const next = moved.get(i);
    if (next !== undefined) { i = next; continue; }
    const line = lines[i++];
    const marker = markers.get(line);
    if (marker?.close) {
      // A note can itself include another Markdown file. Feed its lines
      // to the same section reader instead of pasting its markers verbatim.
      const parts = notes.get(marker.index);
      if (parts) {
        for (const part of parts) {
          if (lines[i - 2]) yield '';
          yield* part;
          yield '';
        }
      }
    }
    yield line;
  }
}

/** A section's text, on `lines`, between what its file starts and ends with */
function sectionText(lines: string[], { start = '', end = '\n' }: SectionFile = {}): string {
  const isBlank = (line: string) => start !== '' || end !== '\n' ? !/[^ \t]/.test(line) : !line;
  let first = 0;
  while (first < lines.length && isBlank(lines[first])) first++;
  while (lines.length > first && isBlank(lines[lines.length - 1])) lines.pop();
  return start + (first === lines.length ? '' : lines.slice(first).join('\n') + end);
}

interface Marker { index: number; close: boolean; beforeCaption?: boolean }
interface Note { label: string; body: ContentItem[] }

// Each table in a multi-table embed has the same occurrence number. Word
// can reorder or remove them, so use that number rather than table order.
function tableInFolder(raw: string, folder: string, paths?: string[]): string | undefined {
  const tab = raw.indexOf('\t');
  if (tab < 0 || !Array.isArray(paths)) return;
  const target = paths[Number(raw.slice(0, tab))];
  if (typeof target !== 'string') return;
  if (!target) return raw; // absolute
  const source = raw.slice(tab + 1);
  const original = parseEmbedDirective(source)!.path;
  const path = posix.join(folder, original) === target ? original : inSection(folder, target, false);
  const comment = withEmbedPath(source, path);
  const parsed = storedEmbedDirective(comment);
  if (parsed?.path === path && !isMarkdownEmbed(parsed)) return raw.slice(0, tab + 1) + comment;
}

/** Find the file each pair of hidden comments surrounds before rendering
 * the runs as Markdown. This is where a link or a picture is still a path,
 * without escaping, width attributes or the punctuation of a table. */
export function restoreMarkdownSections(
  metadata: MarkdownEmbeds | null | undefined, content: ContentItem[], notes: ReadonlyMap<string, Note>,
  /** All the Markdown, without what a paper kept in its files leaves out,
   *  as an unlinked bibliography, but where it's kept `inline` */
  render: (sectionTable?: SectionTable, inline?: boolean) => string,
  available?: MarkdownFileAvailable, rebaseCaption?: (item: ContentItem, folder: string) => void,
): Restored | undefined {
  // Some editors and document-inspection tools strip custom properties
  // but keep the hidden paragraphs. Keep the edited text in that case.
  if (metadata === null) {
    const marked = (items: ContentItem[]) => items.some(item => item.type === 'html_comment' && SECTION_MARKER.test(item.text.trim()));
    if (!marked(content) && ![...notes.values()].some(note => marked(note.body))) return;
  }
  const markers = new Map<string, Marker>();
  const tableFolders = new Map<ContentItem, string>();
  const paths = metadata?.parentPaths?.tables;
  let keptTable = false;
  const tableDirective: SectionTable = (item, raw) => {
    const directive = tableInFolder(raw, tableFolders.get(item) ?? '.', paths);
    if (!directive) keptTable = true;
    return directive;
  };
  const tableWarning = 'Some embedded tables have no reliable source path. The imported manuscript keeps their Word contents.';
  const combined = (reason: string): Restored => {
    tableFolders.clear();
    keptTable = false;
    const warnings = [reason + ' The imported manuscript keeps the sections inline.'];
    const markdown = render(tableDirective, true).split('\n').flatMap(line => {
      // A note's opening marker can share its line with the label.
      const label = /^\[\^[\w-]+\]:/.exec(line)?.[0] ?? '';
      if (SECTION_MARKER.test(line.slice(label.length).trim())) return label ? [label] : [];
      // Earlier exports could put the marker inside tracked text. Remove
      // only IDs recorded in this document, including Markdown's escape.
      if (!line.includes('mm-section-')) return [line];
      const text = line.replace(inlineMarker, (raw, marker) => markers.has(marker) ? '' : raw);
      return text ? [text] : [];
    }).join('\n');
    if (keptTable) warnings.push(tableWarning);
    return { markdown, warnings };
  };
  if (!metadata) return combined('The Markdown section information could not be read.');
  const { sections } = metadata;
  sections.forEach(({ id }, index) => {
    for (const close of [false, true]) markers.set(sectionMarker(id, close), { index, close });
  });
  for (const text of metadata.beforeCaptions ?? []) {
    const marker = markers.get(text);
    if (marker) marker.beforeCaption = true;
  }

  const missing = 'The Word document has missing or mismatched Markdown section markers.';
  const files = new Map<number, string>();
  const defined = sectionNoteLabels(metadata);
  const noteFolders = new Map<string, string>();
  const links = new Map<ContentItem, string>();
  function collect(item: ContentItem, folder: string, index: number) {
    if (item.type === 'table') {
      tableFolders.set(item, folder);
      if (item.caption) links.set(item, folder);
      for (const row of item.rows) for (const cell of row.cells) for (const para of cell.paragraphs) {
        for (const child of para) collect(child, folder, index);
      }
      return;
    }
    if (folder !== '.' && (item.type === 'image' || item.type === 'html_comment' || 'href' in item && item.href)) links.set(item, folder);
    if (item.type === 'footnote_ref') {
      // A new Word note belongs with its first reference. Existing notes
      // stay in the file that defined them, even if referenced elsewhere.
      const label = notes.get(item.noteKind + ':' + item.noteId)?.label;
      if (label && !defined.has(label)) {
        defined.add(label);
        if (index >= 0) {
          sections[index].notes.push(label);
          noteFolders.set(label, folder);
        }
      }
    }
  }
  function scan(items: ContentItem[], base: string): string | undefined {
    const stack = [{ index: -1, folder: base }];
    let table: ContentItem | undefined;
    for (const item of items) {
      const current = stack[stack.length - 1];
      const marker = item.type === 'html_comment' ? markers.get(item.text.trim()) : undefined;
      if (!marker) {
        if (item.type === 'table') table = item;
        collect(item, current.folder, current.index);
      } else if (marker.close) {
        if (marker.index !== current.index) return missing;
        stack.pop();
      } else {
        const { index } = marker;
        if (files.has(index)) return missing;
        const section = sections[index];
        const file = outputPath(current.folder, parseEmbedDirective(section.directive)!.path);
        if (!file) return 'A Markdown section has a path outside the output folder or an unsupported filename.';
        if (available?.(file) === 'blocked') return 'Cannot safely create ' + file + ' in the output folder.';
        files.set(index, file);
        const folder = posix.dirname(file);
        for (const label of section.notes) noteFolders.set(label, folder);
        stack.push({ index, folder });
      }
      // The table's cells stay put. Its caption follows the boundaries
      // that linesWithNotes moves back in front of it.
      if (marker?.beforeCaption && table) links.set(table, stack[stack.length - 1].folder);
    }
    return stack.length > 1 ? missing : undefined;
  }
  let problem = scan(content, '.');
  for (const note of notes.values()) problem ??= scan(note.body, noteFolders.get(note.label) ?? '.');
  if (problem || files.size !== sections.length) return combined(problem ?? missing);
  // A destination can turn out to be unavailable only after rendering,
  // when we know which repeated sections require separate names.
  const undo: Array<() => void> = [];
  function change<T, K extends keyof T>(item: T, key: K, value: T[K]) {
    const original = item[key];
    if (value === original) return;
    undo.push(() => { item[key] = original; });
    item[key] = value;
  }
  for (const [item, folder] of links) {
    if (folder === '.') continue;
    if ('href' in item && item.href) change(item, 'href', inSection(folder, item.href, true));
    if (item.type === 'image' && item.src) change(item, 'src', inSection(folder, item.src, false));
    // A pasted picture import saved (it has a src) has a path from the
    // parent's folder even in documents that predate parentPaths.
    if (item.type === 'image' && item.markdown && (metadata.parentPaths || item.src)) {
      change(item, 'markdown', imageWithFolder(item.markdown, folder, true));
    }
    if (metadata.parentPaths && item.type === 'html_comment') {
      const directive = storedEmbedDirective(item.text.trim());
      if (directive && isMarkdownEmbed(directive)) {
        const path = directive.path.startsWith(folder + '/')
          ? directive.path.slice(folder.length + 1) : inSection(folder, directive.path, false);
        change(item, 'text', withEmbedPath(item.text, path));
      }
    }
    const caption = item.type === 'image' ? item.figure : item.type === 'table' ? item.caption : undefined;
    if (caption) {
      const text = caption.caption;
      undo.push(() => { caption.caption = text; });
    }
    if (item.type === 'image' || item.type === 'table') rebaseCaption?.(item, folder);
  }

  const restored = splitSections(render(paths ? tableDirective : undefined), metadata, markers, files, available);
  if (restored) {
    if (keptTable) restored.warnings.push(tableWarning);
    return restored;
  }
  for (const restore of undo) restore();
  return combined(missing);
}

const pathKey = (file: string) => file.normalize().toLowerCase();

/** A repeated file with different edits gets distinct copies. */
function splitSections(
  markdown: string, metadata: MarkdownEmbeds, markers: Map<string, Marker>, paths: Map<number, string>,
  available?: MarkdownFileAvailable,
): Restored | undefined {
  const { sections } = metadata;
  const lines = linesWithNotes(markdown, sections, markers);
  const files = new Map<string, string>(), forms = new Map<string, FileForm>();
  const names = new Set<string>();
  // An alternate name such as intro.imported.md may be another section
  // or its directory. Only repeated uses of the same file can share it.
  const requested = new Set<string>();
  for (const file of paths.values()) {
    requested.add(pathKey(file));
    for (let dir = posix.dirname(pathKey(file)); dir !== '.' && !names.has(dir); dir = posix.dirname(dir)) names.add(dir);
  }
  const warnings: string[] = [];
  const losesFrontmatter = new Set<string>();
  const directives: string[] = [];
  const seen = new Set<number>();
  const root: string[] = [];
  const stack = [{ index: -1, file: '', lines: root, prefix: '' }];
  for (const line of lines) {
    const frame = stack[stack.length - 1];
    const prefix = /^(?:\[\^[\w-]+\]:[ \t]?| {4})(?=<!-- )/.exec(line)?.[0] ?? '';
    const marker = markers.get(line.slice(prefix.length));
    if (!marker) {
      frame.lines.push(frame.prefix && line.startsWith('    ') ? line.slice(4) : line);
      continue;
    }
    const { index, close } = marker;
    const { directive, frontmatter, file: sectionFile } = sections[index];
    if (!close) {
      if (seen.has(index)) return;
      seen.add(index);
      const file = paths.get(index)!;
      stack.push({ index, file, lines: [], prefix });
      continue;
    }
    if (frame.index !== index) return;
    stack.pop();
    const parent = stack[stack.length - 1];
    const sectionBody = sectionText(frame.lines, sectionFile);
    // Its frontmatter on lines of its own, also where text is added in Word
    // to a file that ends with it
    const body = (frontmatter ?? '') + (frontmatter && sectionBody && !frontmatter.endsWith('\n') ? '\n' : '') + sectionBody;
    let file = frame.file;
    let occurrence = 0;
    for (;;) {
      const key = pathKey(file);
      if (!occurrence || !requested.has(key)) {
        if (files.get(file) === body) break;
        const free = !names.has(key) && (available?.(file) ?? true);
        if (free === 'blocked') return;
        // Never a file of another name, which can be anyone's
        if (free === 'replaces' ? !occurrence : free) {
          if (free === 'replaces' && frontmatter === undefined) losesFrontmatter.add(file);
          break;
        }
      }
      if (++occurrence > MAX_MARKDOWN_EMBEDS) return;
      file = frame.file.replace(MARKDOWN_FILE_RE, extension => '.imported' + (occurrence > 1 ? '-' + occurrence : '') + extension.toLowerCase());
    }
    if (file !== frame.file && !files.has(file)) {
      warnings.push(files.has(frame.file) ? 'The Word document has two versions of ' + frame.file + '. The later one is in ' + file + '.' : 'Kept ' + frame.file + ' and put the imported section in ' + file + '.');
    }
    files.set(file, body);
    if (sectionFile) forms.set(file, sectionFile);
    names.add(pathKey(file));
    // A note indents its whole body once, even through nested includes.
    // Only the outermost directive goes back into that indented body.
    const indent = parent.prefix ? '' : frame.prefix;
    const relative = file === frame.file ? parseEmbedDirective(directive)!.path.replace(/\\/g, '/')
      : posix.relative(posix.dirname(parent.file), file);
    const written = withEmbedPath(directive, relative);
    directives.push(written);
    parent.lines.push(indent + written);
  }
  if (stack.length !== 1 || seen.size !== sections.length) return;
  if (losesFrontmatter.size) warnings.push('An older version exported this Word document, without the YAML at the start of its sections. If ' + [...losesFrontmatter].join(', ') + ' had any, put it back.');
  return { markdown: root.join('\n'), markdownFiles: files, forms, directives, warnings };
}

function replaceFile(target: string, text: string): void {
  // Bun refuses numeric flags on Windows, where the lstat before this is
  // what keeps a link from being followed
  const fd = openSync(target, process.platform === 'win32' ? 'w' : constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW);
  try { writeFileSync(fd, text); } finally { closeSync(fd); }
}

/** The CLI and VS Code both choose names before replacing the parent. A
 * section's file is written over only where `replaces` says so, as with
 * --force or once the user has agreed, whatever it has: a conversion reads
 * only the Word file. A directory symlink can put a nominally relative file
 * outside the output tree. Check every directory again when writing, and
 * follow no link. */
export function markdownFileOutput(parent: string, replaces: (relative: string) => boolean = () => false) {
  const outputs = [pathKey(resolve(parent))];
  const root = dirname(resolve(parent));
  const check = (relative: string, create = false, type = MARKDOWN_FILE_RE): boolean | 'replaces' | 'blocked' => {
    if (outputPath('', relative, type) !== relative) return 'blocked';
    const target = join(root, relative);
    // Nor past the longest path macOS opens, where the document's name for it makes it so
    if (Buffer.byteLength(relative) > 255 && Buffer.byteLength(target) > 1000) return 'blocked';
    const key = pathKey(target);
    if (outputs.some(output => output === key || output.startsWith(key + sep))) return false;
    if (outputs.some(output => key.startsWith(output + sep))) return 'blocked';
    let folder = root;
    for (const part of relative.split('/').slice(0, -1)) {
      folder = join(folder, part);
      const stat = lstatSync(folder, { throwIfNoEntry: false });
      if (!stat) {
        if (!create) return true;
        mkdirSync(folder);
      } else if (!stat.isDirectory()) {
        return 'blocked';
      }
    }
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return true;
    return type === MARKDOWN_FILE_RE && stat.isFile() && replaces(relative) && 'replaces';
  };
  // Invalid or inaccessible names must not prevent reading the paper.
  const available = (relative: string, type = MARKDOWN_FILE_RE): boolean | 'replaces' | 'blocked' => {
    try { return check(relative, false, type); }
    catch { return 'blocked'; }
  };
  return {
    // Replace Target can write through a dangling link. Reserve where
    // that write will land even though no file exists there yet.
    async reserveLinkTarget(link: string): Promise<void> {
      const target = await canonicalPath(resolve(dirname(link), await readlink(link)));
      if (target === undefined) throw new Error('Cannot determine the destination of ' + link + '. Choose New Name or Replace Symlink.');
      outputs.push(pathKey(resolve(root, relative(await realpath(root), target))));
    },
    available: (relative: string) => available(relative),
    /** Where to put the paper's pictures, for one conversion */
    pictures: (project: ProjectFiles): ImportedPictures => importedPictures(resolve(parent), path => available(path, PICTURE_FILE_RE) as boolean | 'blocked', project),
    async write(files: ReadonlyMap<string, string> | undefined, pictures: ReadonlyMap<string, Uint8Array> | undefined, writeParent: () => void | Promise<void>): Promise<string[]> {
      const written: string[] = [];
      try {
        for (const [relative, text] of files ?? []) {
          const target = join(root, relative);
          const there = check(relative, true);
          if (there !== true && there !== 'replaces') throw new Error('Cannot create Markdown section without overwriting a file or following a link: ' + target);
          if (there === 'replaces') replaceFile(target, text);
          else writeFileSync(target, text, { flag: 'wx' });
          written.push(target);
        }
        for (const [relative, data] of pictures ?? []) {
          const target = join(root, relative);
          if (check(posix.normalize(relative), true, PICTURE_FILE_RE) !== true) throw new Error('Cannot save a picture without overwriting a file or following a link: ' + target);
          writeFileSync(target, data, { flag: 'wx' });
          written.push(target);
        }
        await writeParent();
      } catch (error) {
        if (!written.length) throw error;
        // Another program could have edited or replaced these files.
        // Tell the user where the recovered text is instead of deleting it.
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(message + '\nThese files were saved before the error.\n' + written.join('\n'), { cause: error });
      }
      return written;
    },
  };
}
