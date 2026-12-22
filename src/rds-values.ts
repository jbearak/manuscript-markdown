// What an .rds values file shows before, or in place of, its values: R
// alone reads one, and runs only where the user has turned that on, in a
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

/** Whether R may run: only where the setting, or the command line's flag,
 *  is on, and the workspace is trusted, as opening an .rds file can run
 *  code it holds */
export type RdsAccess = 'on' | 'off' | 'untrusted';

/** The access a setting gives, whatever settings.json has in its place: on
 *  only for true itself, as "false" is text */
export const rdsAccessOf = (setting: unknown, trusted: boolean): RdsAccess => (setting !== true ? 'off' : trusted ? 'on' : 'untrusted');

/** An .rds file as JSON, in the file `file`, or why there's none, or none
 *  yet (`pending`) */
export type RdsJson = { file: string } | { message: string; pending?: true };

/** The language server asks the extension to read an .rds file, by its path */
export const RDS_WANTED_NOTIFICATION = 'manuscriptMarkdown/rdsWanted';
/** The extension tells the language server what it read (RdsRead) */
export const RDS_READ_NOTIFICATION = 'manuscriptMarkdown/rdsRead';
export interface RdsRead { path: string; stamp: string; json: RdsJson }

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
export function rdsBlocked(access: 'off' | 'untrusted', path: string): { message: string } {
  const name = basename(path);
  // As R writes the name's string
  const inR = (text: string) => JSON.stringify(text);
  const recipe = 'jsonlite::write_json(readRDS(' + inR(name) + '), ' + inR(name.replace(/\.rds$/i, '.json')) + ', digits = NA, auto_unbox = TRUE)';
  return { message: access === 'untrusted'
    ? 'Values file ' + name + ' wasn\'t read: only R can read it, and R doesn\'t run in a workspace you don\'t trust. Trust the workspace, or write it as JSON in R: ' + recipe
    : 'Values file ' + name + ' wasn\'t read: only R can read it, and running R is off. Turn on manuscriptMarkdown.values.readRds in VS Code\'s settings, or give the command line --read-rds. Or write it as JSON in R: ' + recipe };
}

/** What reads .rds files with R (see rds-convert.ts) */
export interface RdsConverter {
  /** The file's JSON, or why it has none, or that it's being read, which
   *  this starts; undefined where the file isn't there */
  json(path: string): RdsJson | undefined;
  /** Settles once R isn't reading `path`, or won't */
  settled(path: string): Promise<void>;
  /** Stop, and forget what failed, as a setting that may change it changed */
  reset(): void;
}

export interface RdsReader {
  json(path: string): RdsJson | undefined;
  /** Waits until each of `paths` is read, or can't be: false where `signal`
   *  stops the wait. R goes on then, as the preview may want the file too. */
  ready(paths: readonly string[], signal?: AbortSignal): Promise<boolean>;
}

/** A reader of .rds files that asks for `converter` only where `access`
 *  lets R run */
export function createRdsReader(access: () => RdsAccess, converter: () => RdsConverter): RdsReader {
  const json = (path: string): RdsJson | undefined => {
    const now = access();
    return now === 'on' ? converter().json(path) : rdsBlocked(now, path);
  };
  const isPending = (path: string): boolean => {
    const got = json(path);
    return !!got && 'pending' in got;
  };
  return {
    json,
    async ready(paths, signal) {
      const stopped = new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
      // Again while any is pending, as one read may change while R reads
      // another, but not forever where one changes as fast as it's read
      for (let tries = 0; tries < paths.length + 100 && !signal?.aborted; tries++) {
        const path = paths.find(isPending);
        if (path === undefined) break;
        await Promise.race([converter().settled(path), stopped]);
      }
      return !signal?.aborted;
    },
  };
}
