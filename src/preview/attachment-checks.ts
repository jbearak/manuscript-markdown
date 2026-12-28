// Whether each file a .bib entry attaches is there, which the preview's
// citation popups say (entryLinksHtml in preview-citations.ts). The files may
// be on a network drive, a VPN or a sync client's folder, where each call
// takes milliseconds, or half a minute once the drive is gone, and a call that
// blocks holds up every extension. So no render waits for one: it shows each
// file as last found, and it is looked for in the background.

import { promises } from 'fs';
import { posix, win32 } from 'path';

/** How long an answer stands before a render has the file looked for again */
const KEPT_MS = 30_000;
/** A drive that takes this long is as good as gone */
const UNANSWERED_MS = 2_000;
/** How long a drive that didn't answer is left alone once it does */
const PAUSE_MS = 60_000;
/** The most calls out at once, over all drives: each holds one of the four
 *  threads that every extension's file calls share */
const MAX_CALLS = 2;
/** The most files kept: a .bib file may be 64 MB, all of it paths */
const MAX_FILES = 20_000;
/** How long since a render asked about a file it may be dropped for another */
const UNUSED_MS = 5 * 60_000;

export interface AttachmentCheckOptions {
  /** Whether the file at a path is there; by default, asked of the disk */
  exists?: (path: string) => Promise<boolean>;
  keptMs?: number;
  unansweredMs?: number;
  maxFiles?: number;
}

const onDisk = (path: string): Promise<boolean> => promises.access(path).then(() => true, () => false);

/** The drive a path is on, as far as the path says: on Windows its root,
 *  which names a network drive's share, and elsewhere its first two folders,
 *  as /Volumes/share, /mnt/x or /home/me */
export function driveOf(path: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? win32.parse(win32.normalize(path)).root.toLowerCase() : posix.normalize(path).split('/', 3).join('/');
}

export interface AttachmentThere {
  (path: string): boolean;
  /** The file at `path` was made, changed or deleted, so the next render that
   *  asks about it has it looked for, however lately it was. Gives whether
   *  any has asked. */
  lookAgain(path: string): boolean;
}

interface AttachedFile {
  drive: string;
  /** As last found */
  there: boolean;
  /** When it's next looked for */
  due: number;
  /** When a render last asked about it */
  used: number;
}

/**
 * What tells a render, at once, whether the file at a path is there: as last
 * found, and until then as if it is, as most are. `changed` is called once
 * the files asked about have been looked for, if any isn't as it was shown.
 *
 * It must be called for nothing else: it renders again, which asks about the
 * same files, so a call where nothing changed would go on without end.
 */
export function attachmentChecks(changed: () => void, options: AttachmentCheckOptions = {}): AttachmentThere {
  const { exists = onDisk, keptMs = KEPT_MS, unansweredMs = UNANSWERED_MS, maxFiles = MAX_FILES } = options;
  const files = new Map<string, AttachedFile>();
  const asked = new Set<string>();
  // The drives that didn't answer, each with when it may be asked again
  const paused = new Map<string, number>();
  let unanswered = 0;
  let looking = false;
  let dropFrom = 0;

  const mayLook = (file: AttachedFile): boolean => unanswered < MAX_CALLS && (paused.get(file.drive) ?? 0) <= Date.now();

  /** Whether the file is there, or undefined where its drive doesn't answer */
  const look = async (path: string, drive: string): Promise<boolean | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = exists(path);
    const late = new Promise<undefined>(resolve => {
      // An answer that came while a long render ran is read after the timers
      // and before setImmediate's calls, so the drive isn't taken for gone
      timer = setTimeout(() => setImmediate(() => resolve(undefined)), unansweredMs);
    });
    const there = await Promise.race([answer, late]);
    clearTimeout(timer);
    if (there === undefined) {
      // What it says so late may only be that the drive is gone, so it isn't
      // used. Until then, which may be never, the other drives go on
      unanswered++;
      paused.set(drive, Infinity);
      void answer.finally(() => {
        unanswered--;
        paused.set(drive, Date.now() + PAUSE_MS);
      });
    }
    return there;
  };

  // One file at a time, so no more than MAX_CALLS are out with those that
  // drives haven't answered
  const lookForAsked = async (): Promise<void> => {
    looking = true;
    let differs = false;
    // Once the render has asked about them all, so they can be put in order
    await Promise.resolve();
    while (asked.size > 0) {
      // Those due longest first. One whose drive didn't answer is due after
      // those found before it, or it would keep them from their turn
      for (const path of [...asked].sort((a, b) => files.get(a)!.due - files.get(b)!.due)) {
        const file = files.get(path)!;
        // First, so that one that changes as it's looked for is asked about
        // and looked for again
        asked.delete(path);
        // Its drive, or two others, may have stopped answering since
        if (mayLook(file)) {
          file.due = Date.now() + keptMs;
          const there = await look(path, file.drive);
          // Unless it was dropped meanwhile for another, as no render asks about it
          if (there !== undefined && there !== file.there && files.get(path) === file) {
            differs = true;
            file.there = there;
          }
        }
      }
    }
    looking = false;
    if (differs) {
      // The renders this brings drop no file, however long the looks took: one
      // dropped is new to the next render, and could be found changed again
      dropFrom = Date.now() + UNUSED_MS;
      changed();
    }
  };

  /** Drops the files no render has asked about lately, as a closed paper's */
  const dropUnused = (now: number): void => {
    let oldest = now;
    for (const [path, { used }] of files) {
      if (asked.has(path)) continue;
      if (used + UNUSED_MS <= now) files.delete(path);
      else oldest = Math.min(oldest, used);
    }
    // None can be dropped sooner, and to look at each new file would take long
    dropFrom = oldest + UNUSED_MS;
  };

  const isThere = (path: string): boolean => {
    const now = Date.now();
    let file = files.get(path);
    if (!file) {
      if (files.size >= maxFiles && dropFrom <= now) dropUnused(now);
      // Not one still in use, which the next render would ask about again,
      // and find changed again
      if (files.size >= maxFiles) return true;
      files.set(path, file = { drive: driveOf(path), there: true, due: 0, used: now });
    }
    file.used = now;
    if (file.due <= now && mayLook(file)) {
      asked.add(path);
      if (!looking) void lookForAsked();
    }
    return file.there;
  };
  const lookAgain = (path: string): boolean => {
    const file = files.get(path);
    if (file) file.due = 0;
    return !!file;
  };
  return Object.assign(isThere, { lookAgain });
}
