// Whether each file a .bib entry attaches is there, which the preview's
// citation popups say (entryLinksHtml in preview-citations.ts). The files may
// be on a network drive, a VPN or a sync client's folder, where each call
// takes milliseconds, or half a minute once the drive is gone, and a call that
// blocks holds up every extension. So no render waits for one: it shows each
// file as last found, and it is looked for in the background.

import { promises } from 'fs';

/** How long an answer stands before a render has the file looked for again */
const KEPT_MS = 30_000;
/** A drive that takes this long is as good as gone */
const UNANSWERED_MS = 2_000;
/** How long a drive that didn't answer is left alone once it does */
const PAUSE_MS = 60_000;
/** The most files looked for: a .bib file may be 64 MB, all of it paths */
const MAX_FILES = 20_000;

export interface AttachmentCheckOptions {
  /** Whether the file at a path is there; by default, asked of the disk */
  exists?: (path: string) => Promise<boolean>;
  keptMs?: number;
  unansweredMs?: number;
  pauseMs?: number;
  maxFiles?: number;
}

const onDisk = (path: string): Promise<boolean> => promises.access(path).then(() => true, () => false);

/**
 * What tells a render, at once, whether the file at a path is there: as last
 * found, and until then as if it is, as most are. `changed` is called once
 * the files asked about have been looked for, if any isn't as it was shown.
 *
 * It must be called for nothing else: it renders again, which asks about the
 * same files, so a call where nothing changed would go on without end.
 */
export function attachmentChecks(changed: () => void, options: AttachmentCheckOptions = {}): (path: string) => boolean {
  const { exists = onDisk, keptMs = KEPT_MS, unansweredMs = UNANSWERED_MS, pauseMs = PAUSE_MS, maxFiles = MAX_FILES } = options;
  // Each file as last found, and when it's next looked for
  const files = new Map<string, { there: boolean; due: number }>();
  const asked = new Set<string>();
  let looking = false;
  let pausedUntil = 0;

  /** Whether the file is there, or undefined where its drive doesn't answer */
  const look = async (path: string): Promise<boolean | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = exists(path);
    const unanswered = new Promise<undefined>(resolve => {
      // An answer that came while a long render ran is read after the timers
      // and before setImmediate's calls, so the drive isn't taken for gone
      timer = setTimeout(() => setImmediate(() => resolve(undefined)), unansweredMs);
    });
    const there = await Promise.race([answer, unanswered]);
    clearTimeout(timer);
    if (there === undefined) {
      // What it says so late may only be that the drive is gone, so it isn't used
      pausedUntil = Infinity;
      void answer.finally(() => { pausedUntil = Date.now() + pauseMs; });
    }
    return there;
  };

  // One file at a time: each call holds one of the four threads that every
  // extension's file calls share, for as long as the drive doesn't answer
  const lookForAsked = async (): Promise<void> => {
    looking = true;
    let differs = false;
    // Once the render has asked about them all, so they can be put in order
    await Promise.resolve();
    while (asked.size > 0) {
      // Those longest without an answer first, and one whose drive didn't give
      // any last, or it would keep the rest from their turn at every render
      for (const path of [...asked].sort((a, b) => files.get(a)!.due - files.get(b)!.due)) {
        const file = files.get(path)!;
        const there = await look(path);
        if (there === undefined) {
          file.due = Date.now();
          asked.clear();
          break;
        }
        asked.delete(path);
        if (there !== file.there) differs = true;
        file.there = there;
        file.due = Date.now() + keptMs;
      }
    }
    looking = false;
    if (differs) changed();
  };

  return path => {
    let file = files.get(path);
    if (!file) {
      // Not one forgotten for another, which the next render would ask about
      // again, and find changed again
      if (files.size >= maxFiles) return true;
      files.set(path, file = { there: true, due: 0 });
    }
    const now = Date.now();
    if (file.due <= now && pausedUntil <= now) {
      asked.add(path);
      if (!looking) void lookForAsked();
    }
    return file.there;
  };
}
