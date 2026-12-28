// The sections of the paper in the editor, read without blocking, for the
// status bar's word count (wordcount.ts). VS Code runs all extensions on one
// thread, which would wait for each file, for seconds on a network drive.
//
// The paper is put together from what's in memory, by the reader export uses
// (see preprocessEmbedsTracked). What that asks for and isn't there is read,
// and the paper put together again. So that reader alone decides which files
// are read: it's told where a path leads before it asks for the text, as it
// refuses a link to another machine or to a file of another format.
import type { EmbedFileCache } from './embed-file-cache';
import { MAX_EMBED_FILE_BYTES, preprocessEmbedsTracked, readFileIdentity, type PreprocessEmbedsResult } from './embed-preprocess';
import { MAX_DOCUMENT_EMBED_INPUT } from './html-table-parser';

/** How many files are read at once: Node has four threads for the files and
 *  host names of all extensions, and a drive that's gone can hold each for a
 *  minute */
const READS_AT_ONCE = 3;

interface SectionFile {
  /** Where its path leads, null where that isn't there, undefined until it's
   *  known */
  real?: string | null;
  /** `real` as VS Code writes paths, or where it last led, whose file can
   *  come back, or else the path itself */
  target: string;
  /** Whether the paper reads its text, not only where it is */
  wanted: boolean;
  /** Its text on disk (see readAhead), undefined until it's read */
  bytes?: Uint8Array | null | 'large';
  /** The version of the paper it was last looked at for, undefined once it
   *  changed since: set before a look, so a change during one isn't lost */
  version?: number;
}

const sameBytes = (a: SectionFile['bytes'], b: SectionFile['bytes']): boolean =>
  a === b || a instanceof Uint8Array && b instanceof Uint8Array && Buffer.compare(a, b) === 0;

export class SectionsAhead {
  /** Those the paper asked for when last put together, by their path as named */
  private files = new Map<string, SectionFile>();
  /** The version of the paper `read` was last called for */
  private version?: number;
  private reading = false;
  private closed = false;

  constructor(
    private readonly documentPath: string,
    private readonly cache: EmbedFileCache,
    private readonly host: {
      /** The path as VS Code writes it */
      fsPath(path: string): string;
      /** Whether a change to it is told of while no paper that has it is shown */
      isWatched(path: string): boolean;
    },
  ) {}

  /** The paper with its sections, or undefined where `read` has more to read
   *  for it first */
  assemble(markdown: string, wordCount: 'written' | 'accepted'): PreprocessEmbedsResult | undefined {
    const before = this.files;
    const files = this.files = new Map<string, SectionFile>();
    const fileAt = (path: string): SectionFile => {
      let file = files.get(path);
      if (!file) {
        file = before.get(path) ?? { target: path, wanted: false };
        file.wanted = false;
        files.set(path, file);
      }
      return file;
    };
    let isComplete = true;
    const { resolver } = this.cache;
    const paper = preprocessEmbedsTracked(markdown, {
      resolveRelative: (base, path) => resolver.resolveRelative(base, path),
      project: resolver.project,
      realPath: path => {
        const { real } = fileAt(path);
        if (real === undefined) isComplete = false;
        return real ?? undefined;
      },
      readFile: (path, maxBytes = Infinity) => {
        const file = fileAt(path);
        if (file.real === undefined) return null;
        file.wanted = true;
        const target = file.real === null ? undefined : file.target;
        const { bytes } = file;
        const isUnsaved = this.cache.isUnsaved(path, target);
        if (bytes === undefined && !isUnsaved) {
          isComplete = false;
          return null;
        }
        // Unsaved text comes from its editor. The rest waits for the disk,
        // but is a paper past the limits of what one may embed.
        if (isUnsaved || bytes === 'large' || bytes && bytes.byteLength > maxBytes) return resolver.readFile(path, maxBytes, target);
        return bytes ?? null;
      },
    }, this.documentPath, 0, { wordCount });
    return isComplete ? paper : undefined;
  }

  /** The paths of the sections, as named and where they lead */
  *paths(): Generator<string> {
    for (const [path, { wanted, target }] of this.files) if (wanted) yield* [path, target];
  }

  /** Whether `path` is a section's, by either, which changed: in an editor,
   *  whose text can be saved by the time it's closed, or `onDisk`. Either way
   *  the file is looked at again. */
  changed(path: string, onDisk: boolean): boolean {
    const target = this.files.get(path)?.target ?? path;
    let isSection = false;
    for (const [named, file] of this.files) {
      if (!file.wanted || named !== path && file.target !== target) continue;
      isSection = true;
      file.version = undefined;
      if (onDisk) this.cache.invalidate(named);
    }
    return isSection;
  }

  /** Reads what the paper asked for and isn't here, and looks once for each
   *  `version` of it whether the others changed, as a watcher can miss a
   *  change on a network drive. Resolves to whether the paper is to be put
   *  together again. A call during another leaves its files to that one. */
  async read(version: number): Promise<boolean> {
    this.version = version;
    if (this.reading) return false;
    this.reading = true;
    try {
      for (;;) {
        const at = this.version;
        const isDue = (file: SectionFile) => file.version !== at || file.wanted && file.bytes === undefined;
        const due = [...this.files].filter(([, file]) => isDue(file)).values();
        let room = MAX_DOCUMENT_EMBED_INPUT;
        for (const file of this.files.values()) if (!isDue(file) && file.bytes instanceof Uint8Array) room -= file.bytes.byteLength;
        let isRead = false, isChanged = false;
        await Promise.all(Array.from({ length: READS_AT_ONCE }, async () => {
          for (const [path, file] of due) {
            if (this.closed) return;
            isRead = true;
            if (await this.readOne(path, file, at, () => Math.max(0, room))) isChanged = true;
            if (file.bytes instanceof Uint8Array) room -= file.bytes.byteLength;
          }
        }));
        if (this.closed) return false;
        if (isChanged || !isRead) return isChanged;
      }
    } finally {
      this.reading = false;
    }
  }

  /** Whether `file` isn't as it was */
  private async readOne(path: string, file: SectionFile, version: number, room: () => number): Promise<boolean> {
    if (file.version !== version) {
      file.version = version;
      const real = await readFileIdentity(path) ?? null;
      if (real !== file.real) {
        file.real = real;
        if (real !== null) file.target = this.host.fsPath(real);
        // The paper is first asked whether it may read what's there now
        file.bytes = undefined;
        file.wanted = false;
        return true;
      }
    }
    if (!file.wanted || this.closed) return false;
    // What the cache has of a file that's new here can be from before a change
    // no watcher told of, which the file's time needn't show
    if (file.bytes === undefined && (file.target !== path || !this.host.isWatched(path))) this.cache.invalidate(path);
    const bytes = await this.cache.readAhead(path, Math.min(MAX_EMBED_FILE_BYTES, room()));
    const isSame = sameBytes(bytes, file.bytes);
    file.bytes = bytes;
    return !isSame;
  }

  /** Stop reading, as the paper is no longer shown */
  close(): void {
    this.closed = true;
  }
}
