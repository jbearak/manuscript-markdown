// The current time, for the few things Mermaid draws from it (a Gantt
// chart's today marker, and dates it fills in from today), so tests and
// galleries can fix it. Times are wall-clock: the local date and time's
// fields read as UTC, as every Gantt time is held (see gantt-dates.ts).

let clock: () => Date = () => new Date();

/** `run`'s result, with `now` as the clock while it runs */
export function withClock<T>(now: () => Date, run: () => T): T {
  const before = clock;
  clock = now;
  try {
    return run();
  } finally {
    clock = before;
  }
}

/** Sets the clock from now on (for a script that hashes the gallery) */
export function setClock(now: () => Date): void {
  clock = now;
}

/** The current local date and time, as a wall-clock time in ms */
export function wallClockNow(): number {
  const d = clock();
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}
