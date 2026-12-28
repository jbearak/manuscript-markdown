// What an .rds file shows where it's a values file, or its tables where it's
// embedded (see RdsPart). rds-read.ts reads one here, without R, but for a
// model and what else only R can show (see rdsJsonOf). R runs only for
// those, and where the user has allowed that, in a workspace they trust (see
// RdsAccess). This module decides whether R may run and says why not;
// rds-read.ts and rds-convert.ts, which runs R, load the first time they're
// needed. No vscode import, so all are tested without it.
//
// The preview, the language server and export read values without waiting,
// so each asks EmbedResolver.rdsJson for the file R wrote and gets that, or
// the message to show meanwhile. Only the extension and the command line run
// R: the language server asks the extension, by RDS_WANTED_NOTIFICATION, and
// is told of each file's result by RDS_READ_NOTIFICATION.
import { statSync } from 'fs';
import { basename } from 'path';
import type { EmbedResolver } from './embed-preprocess';
import { MAX_EMBED_CELLS, TOO_MUCH_EMBED_INPUT } from './html-table-parser';
import { tableNeedsR } from './rds-tables';

/** Whether R may run: only where the user has said so, or gave the command
 *  line's flag, and the workspace is trusted, as opening an .rds file can
 *  run code it holds. 'ask' is where they haven't been asked, or answered */
export type RdsAccess = 'on' | 'off' | 'ask' | 'untrusted';

/** The access that manuscriptMarkdown.values.readRds gives, whatever
 *  settings.json has in its place, and what the user answered in this
 *  workspace, if they did, which counts only where the setting is to ask */
export function rdsAccessOf(setting: unknown, trusted: boolean, allowed: boolean | undefined): RdsAccess {
  if (setting === 'never') return 'off';
  if (!trusted) return 'untrusted';
  if (setting === 'always') return 'on';
  return allowed === undefined ? 'ask' : allowed ? 'on' : 'off';
}

/** The command that asks again, by its name in VS Code */
export const RDS_COMMAND = 'Choose Whether R Reads .rds Files';

/** What's read of an .rds file: its values, as `values:` lists it, or its
 *  tables, as an embed names it (see rds-tables.ts). Each is a run of R's of
 *  its own, so a file is read only for what a document uses. */
export type RdsPart = 'values' | 'tables';
export interface RdsFile { path: string; part: RdsPart }

/** An .rds file as JSON, read here, or in the file `file`, which R wrote, or
 *  why there's none, or none yet (`pending`) */
export type RdsJson = { data: Uint8Array } | { file: string } | { message: string; pending?: true };

/** The language server asks the extension to read an .rds file (RdsFile) */
export const RDS_WANTED_NOTIFICATION = 'manuscriptMarkdown/rdsWanted';
/** The extension tells the language server what it read (RdsRead) */
export const RDS_READ_NOTIFICATION = 'manuscriptMarkdown/rdsRead';
export interface RdsRead extends RdsFile { stamp: string; json: RdsJson }

export const isRds = (path: string): boolean => /\.rds$/i.test(path);

/** Which version of the file at `path` is there, by its size and time, or
 *  undefined where there's no regular file */
export function rdsStamp(path: string): string | undefined {
  try {
    const stat = statSync(path);
    return stat.isFile() ? stat.size + ':' + stat.mtimeMs : undefined;
  } catch {
    return undefined;
  }
}

/** The most bytes of an .rds file read here, while the editor waits. R
 *  reads a larger one. */
const MAX_RDS_BYTES = 64 * 1_048_576;
/** The most of its JSON, MAX_VALUES_FILE_BYTES in values.ts */
export const MAX_RDS_JSON_BYTES = 16 * 1_048_576;

// What each file read here gave, by its bytes, which a cache of files keeps
// while the file is as it was
const own = new WeakMap<Uint8Array, Partial<Record<RdsPart, RdsJson | 'needs R'>>>();

/** The .rds file whose bytes are `bytes` as read here, or that R is needed */
function readHere(bytes: Uint8Array, path: string, part: RdsPart): RdsJson | 'needs R' {
  let parts = own.get(bytes);
  if (!parts) own.set(bytes, parts = {});
  if (parts[part]) return parts[part];
  const { NeedsR, readRds } = require('./rds-read') as typeof import('./rds-read');
  let read: RdsJson | 'needs R';
  try {
    read = { data: Buffer.from(readRds(bytes, part, { maxBytes: MAX_RDS_JSON_BYTES, maxCells: MAX_EMBED_CELLS })) };
  } catch (error) {
    const { message } = error as Error;
    read = error instanceof NeedsR ? 'needs R' : { message: part === 'tables' ? message : 'Values file ' + basename(path) + ' wasn\'t read: ' + message + '.' };
  }
  return parts[part] = read;
}

/** The bytes a document's embeds may still read, and the .rds files whose
 *  own are charged to it */
export interface RdsInput { left: number; read: Set<string> }

/** The JSON of the .rds file at `path`, or why there's none: read here, or
 *  where it holds what only R can read, or is too large, what `rdsJson`
 *  gives, which R wrote. An embed's `sheet` names its table, as R isn't
 *  needed for a model it doesn't show, and `input` is what its document may
 *  still read, which the file is charged to, though R is then needed, but
 *  once, however many tables it shows of it. Undefined where the file isn't
 *  there. */
export function rdsJsonOf(resolver: Pick<EmbedResolver, 'readFile' | 'rdsJson'>, path: string, part: RdsPart = 'values', sheet?: string, input?: RdsInput): RdsJson | undefined {
  const left = input && !input.read.has(path) ? input.left : Infinity;
  let bytes: Uint8Array | null | undefined;
  try {
    bytes = resolver.readFile(path, Math.min(MAX_RDS_BYTES, left));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EFBIG') throw error;
    // Not one too large to read here whatever is left, which is R's
    if (left < MAX_RDS_BYTES && (statSync(path, { throwIfNoEntry: false })?.size ?? 0) <= MAX_RDS_BYTES) return { message: TOO_MUCH_EMBED_INPUT };
  }
  if (bytes === null) return undefined;
  if (bytes && input && !input.read.has(path)) {
    input.left -= bytes.byteLength;
    input.read.add(path);
  }
  const read = bytes ? readHere(bytes, path, part) : 'needs R';
  if (read !== 'needs R' && !(part === 'tables' && 'data' in read && tableNeedsR(read.data, sheet))) return read;
  return resolver.rdsJson ? resolver.rdsJson(path, part) : rdsBlocked('off', path, part);
}

/** Whether R is needed to read the .rds file at `path` */
export function needsR(resolver: Pick<EmbedResolver, 'readFile'>, path: string, part: RdsPart): boolean {
  let asked = false;
  rdsJsonOf({ readFile: resolver.readFile.bind(resolver), rdsJson: () => { asked = true; return undefined; } }, path, part);
  return asked;
}

export const readingRds = (path: string): { message: string; pending: true } => ({ message: 'Reading ' + basename(path) + ' with R…', pending: true });

/** Why R may not read the file at `path`, and what to do */
export function rdsBlocked(access: Exclude<RdsAccess, 'on'>, path: string, part: RdsPart = 'values'): { message: string } {
  const name = basename(path);
  // As R writes the name's string
  const inR = (text: string) => JSON.stringify(text);
  const tables = part === 'tables';
  const tidy = 'broom::tidy(readRDS(' + inR(name) + '), conf.int = TRUE)';
  const recipe = tables ? 'write.csv(' + tidy + ', ' + inR(name.replace(/\.rds$/i, '.csv')) + ', row.names = FALSE)' : 'jsonlite::write_json(' + tidy + ', ' + inR(name.replace(/\.rds$/i, '.json')) + ', digits = NA)';
  const [why, instead] = {
    untrusted: ['and R doesn\'t run in a workspace you don\'t trust. Trust the workspace', ', or'],
    ask: ['and VS Code asks before it runs R. Answer its question, or run the command ' + RDS_COMMAND, '. Or'],
    off: ['and running R is off. In VS Code, run the command ' + RDS_COMMAND + '. On the command line, give --read-rds', '. Or'],
  }[access];
  return { message: (tables ? '' : 'Values file ' + name + ' wasn\'t read: ') + 'it holds a model, or something else that only R can read, ' + why + instead + ' write ' + (tables ? 'the table as CSV' : 'its numbers as JSON') + ' in R, as for a model: ' + recipe };
}

/** What reads .rds files with R (see rds-convert.ts) */
export interface RdsConverter {
  /** The file's JSON, or why it has none, or that it's being read, which
   *  this starts; undefined where the file isn't there */
  json(path: string, part?: RdsPart): RdsJson | undefined;
  /** Settles once R isn't reading `path`, or won't */
  settled(path: string, part?: RdsPart): Promise<void>;
  /** Stop, and forget what failed, as a setting that may change it changed */
  reset(): void;
}

export interface RdsReader {
  json(path: string, part?: RdsPart): RdsJson | undefined;
  /** Waits until each of `files` is read, or can't be: false where `signal`
   *  stops the wait. R goes on then, as the preview may want the file too. */
  ready(files: readonly RdsFile[], signal?: AbortSignal): Promise<boolean>;
}

/** A reader of .rds files that asks for `converter` only where `access`
 *  lets R run, and calls `ask` with a file that's there where the user
 *  hasn't said whether it may */
export function createRdsReader(access: () => RdsAccess, converter: () => RdsConverter, ask?: (path: string) => void): RdsReader {
  const json = (path: string, part: RdsPart = 'values'): RdsJson | undefined => {
    const now = access();
    if (now === 'on') return converter().json(path, part);
    if (now === 'ask' && ask && rdsStamp(path)) ask(path);
    return rdsBlocked(now, path, part);
  };
  const isPending = ({ path, part }: RdsFile): boolean => {
    const got = json(path, part);
    return !!got && 'pending' in got;
  };
  return {
    json,
    async ready(files, signal) {
      const stopped = new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
      // Again while any is pending, as one read may change while R reads
      // another, but not forever where one changes as fast as it's read
      for (let tries = 0; tries < files.length + 100 && !signal?.aborted; tries++) {
        const file = files.find(isPending);
        if (!file) break;
        await Promise.race([converter().settled(file.path, file.part), stopped]);
      }
      return !signal?.aborted;
    },
  };
}
