// What an .rds file shows before, or in place of, its values where it's a
// values file, or its tables where it's embedded (see RdsPart): R
// alone reads one, and runs only where the user has allowed that, in a
// workspace they trust (see RdsAccess). This module decides whether R may
// run and says why not; rds-convert.ts, which runs it, loads the first time
// it's needed. No vscode import, so both are tested without it.
//
// The preview, the language server and export read values without waiting,
// so each asks EmbedResolver.rdsJson for the file R wrote and gets that, or
// the message to show meanwhile. Only the extension and the command line run
// R: the language server asks the extension, by RDS_WANTED_NOTIFICATION, and
// is told of each file's result by RDS_READ_NOTIFICATION.
import { statSync } from 'fs';
import { basename } from 'path';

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

/** An .rds file as JSON, in the file `file`, or why there's none, or none
 *  yet (`pending`) */
export type RdsJson = { file: string } | { message: string; pending?: true };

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

export const readingRds = (path: string): { message: string; pending: true } => ({ message: 'Reading ' + basename(path) + ' with R…', pending: true });

/** Why R may not read the file at `path`, and what to do */
export function rdsBlocked(access: Exclude<RdsAccess, 'on'>, path: string, part: RdsPart = 'values'): { message: string } {
  const name = basename(path);
  // As R writes the name's string
  const inR = (text: string) => JSON.stringify(text);
  const tables = part === 'tables';
  const recipe = tables ? 'write.csv(readRDS(' + inR(name) + '), ' + inR(name.replace(/\.rds$/i, '.csv')) + ', row.names = FALSE)' : 'jsonlite::write_json(readRDS(' + inR(name) + '), ' + inR(name.replace(/\.rds$/i, '.json')) + ', digits = NA, auto_unbox = TRUE)';
  const [why, instead] = {
    untrusted: ['and R doesn\'t run in a workspace you don\'t trust. Trust the workspace', ', or'],
    ask: ['and VS Code asks before it runs R. Answer its question, or run the command ' + RDS_COMMAND, '. Or'],
    off: ['and running R is off. In VS Code, run the command ' + RDS_COMMAND + '. On the command line, give --read-rds', '. Or'],
  }[access];
  return { message: (tables ? '' : 'Values file ' + name + ' wasn\'t read: ') + 'only R can read it, ' + why + instead + ' write ' + (tables ? 'the table as CSV' : 'it as JSON') + ' in R: ' + recipe };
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
