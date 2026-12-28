// -----------------------------------------------------------
// Merging the lines of two versions of a text by what each changed of the
// one both come from, as git merges files. Import uses it to put a coauthor's
// edits in the author's own Markdown (see import-into-paper.ts).
// -----------------------------------------------------------

/** For each line of `a`, the line of `b` it's matched with, or -1. Matches
 *  are in order. Lines are matched by those that are in both only once, then
 *  by the ones beside them, so a blank line goes with its paragraph (the
 *  "patience" diff). In the time of a sort, however the texts differ. */
export function matchLines(a: readonly string[], b: readonly string[]): Int32Array {
  const matched = new Int32Array(a.length).fill(-1);
  const ranges: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  for (let range = ranges.pop(); range; range = ranges.pop()) {
    let [from, to, bFrom, bTo] = range;
    const end = to;
    while (from < to && bFrom < bTo && a[from] === b[bFrom]) matched[from++] = bFrom++;
    while (from < to && bFrom < bTo && a[to - 1] === b[bTo - 1]) matched[--to] = --bTo;
    // A blank line goes with the paragraph before it, not with one added
    // after it, or what both added there would be in two places
    if (from < to || bFrom < bTo) while (to < end && !a[to]) { matched[to++] = -1; bTo++; }
    if (from === to || bFrom === bTo) continue;
    let start = from, bStart = bFrom;
    for (const [at, bAt] of uniqueInBoth(a, from, to, b, bFrom, bTo)) {
      ranges.push([start, at, bStart, bAt]);
      matched[at] = bAt;
      start = at + 1;
      bStart = bAt + 1;
    }
    if (start > from) ranges.push([start, to, bStart, bTo]);
    else {
      // No line is in both once, so there's nothing to match by but blank ones
      let at = from, bAt = bFrom;
      while (at < to && a[at]) at++;
      while (bAt < bTo && b[bAt]) bAt++;
      if (at === to || bAt === bTo) continue;
      matched[at] = bAt;
      while (to - 1 > at && bTo - 1 > bAt && !a[to - 1] && !b[bTo - 1]) matched[--to] = --bTo;
    }
  }
  return matched;
}

/** The most lines, in the order of both, that are in each range only once */
function uniqueInBoth(a: readonly string[], from: number, to: number, b: readonly string[], bFrom: number, bTo: number): [number, number][] {
  const counts = new Map<string, { at: number; count: number; bAt: number; bCount: number }>();
  for (let i = from; i < to; i++) {
    const seen = counts.get(a[i]);
    if (seen) seen.count++;
    else counts.set(a[i], { at: i, count: 1, bAt: -1, bCount: 0 });
  }
  for (let i = bFrom; i < bTo; i++) {
    const seen = counts.get(b[i]);
    if (seen && ++seen.bCount === 1) seen.bAt = i;
  }
  // In the order of `a`: the longest run whose lines are in order in `b` too
  const ends: { at: number; bAt: number; before?: (typeof ends)[number] }[] = [];
  for (const { at, count, bAt, bCount } of counts.values()) {
    if (count !== 1 || bCount !== 1) continue;
    let low = 0, high = ends.length;
    while (low < high) {
      const middle = low + high >> 1;
      if (ends[middle].bAt < bAt) low = middle + 1; else high = middle;
    }
    ends[low] = { at, bAt, before: ends[low - 1] };
  }
  const run: [number, number][] = [];
  for (let end = ends.at(-1); end; end = end.before) run.push([end.at, end.bAt]);
  return run.reverse();
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, i) => line === b[i]);

/** What to have of lines both changed, and not alike, by what they were in
 *  the origin, mine and theirs, or undefined where the two can't be merged */
export type Clash = (was: readonly string[], here: readonly string[], there: readonly string[]) => readonly string[] | undefined;

const refused: Clash = () => undefined;
/** Not a blank line, nor one of a comment's or a note's text or a link's
 *  address, which stand anywhere */
const isText = (line: string) => /\S/.test(line) && !/^\s*(?:\{(?:x\}\{)?#[\w-]+>>|(?:\{x\})?\{>>|<<\}|\[[^\]]+\]:)/.test(line);
const linesOfText = (lines: readonly string[]) => lines.filter(isText).length;

/** What to have where both added the same lines at the start or the end, and
 *  only one changed the rest, or undefined */
function withSameEnds(was: readonly string[], here: readonly string[], there: readonly string[]): readonly string[] | undefined {
  const most = Math.min(here.length, there.length);
  let start = 0, end = 0;
  while (start < most && here[start] === there[start]) start++;
  while (end < most - start && here[here.length - 1 - end] === there[there.length - 1 - end]) end++;
  if (!start && !end) return undefined;
  if (same(was, here.slice(start, here.length - end))) return there;
  return same(was, there.slice(start, there.length - end)) ? here : undefined;
}

/** `mine` with what `theirs` changed of `origin`, or undefined where `clash`
 *  gives nothing for lines both changed */
export function mergeLines(origin: readonly string[], mine: readonly string[], theirs: readonly string[], clash = refused): string[] | undefined {
  const inMine = matchLines(origin, mine), inTheirs = matchLines(origin, theirs);
  const merged: string[] = [];
  let at = 0, mineAt = 0, theirsAt = 0;
  // Whether each has more lines of text than the origin since the last one of
  // text all three have
  let mineAdds = false, theirsAdds = false;
  for (;;) {
    // The next line all three have, and what's before it in each
    let next = at;
    while (next < origin.length && (inMine[next] < 0 || inTheirs[next] < 0)) next++;
    const mineNext = next < origin.length ? inMine[next] : mine.length;
    const theirsNext = next < origin.length ? inTheirs[next] : theirs.length;
    const was = origin.slice(at, next), here = mine.slice(mineAt, mineNext), there = theirs.slice(theirsAt, theirsNext);
    const settled = same(was, there) || same(here, there) ? here : same(was, here) ? there
      // Both added there, and one what the other did, and more
      : !was.length && indexOfRun(there, here) >= 0 ? there : !was.length && indexOfRun(here, there) >= 0 ? here
      : withSameEnds(was, here, there) ?? clash(was, here, there);
    if (!settled) return undefined;
    if (!same(here, there)) {
      const [isMineLonger, tisMineLonger] = [here, there].map(lines => linesOfText(lines) > linesOfText(was));
      // Both can have added the same paragraph, one as the other had it before,
      // with no line of text between the two
      if (clash === refused && (isMineLonger && theirsAdds || tisMineLonger && mineAdds)) return undefined;
      mineAdds ||= isMineLonger;
      theirsAdds ||= tisMineLonger;
    }
    for (const line of settled) merged.push(line);
    if (next === origin.length) return merged;
    if (isText(mine[mineNext])) mineAdds = theirsAdds = false;
    merged.push(mine[mineNext]);
    at = next + 1;
    mineAt = mineNext + 1;
    theirsAt = theirsNext + 1;
  }
}

/** Whether `merged` has a line of words more often than either text it's
 *  merged from, as both added it, each in a place of its own */
export function isAddedTwice(merged: readonly string[], mine: readonly string[], theirs: readonly string[]): boolean {
  const counts = [merged, mine, theirs].map(lines => {
    const count = new Map<string, number>();
    for (const line of lines) if (/\S\s+\S/.test(line) && /\p{L}/u.test(line)) count.set(line, (count.get(line) ?? 0) + 1);
    return count;
  });
  return [...counts[0]].some(([line, count]) => count > Math.max(counts[1].get(line) ?? 0, counts[2].get(line) ?? 0));
}

/** A clash that's theirs */
export const theirLines: Clash = (_was, _here, there) => there;

const wordsOf = (lines: readonly string[]) => lines.join('\n').match(/[\p{L}\p{N}]+|[^\S\n]+|[^]/gu) ?? [];

/** Where `part` starts in `whole`, or -1 */
const indexOfRun = (whole: readonly string[], part: readonly string[]) =>
  part.length ? whole.findIndex((_, at) => at + part.length <= whole.length && part.every((line, i) => line === whole[at + i])) : -1;

/** A clash of words: theirs, with what mine adds around the ones they changed,
 *  as quotes, or mine, with what they add around the ones I changed */
const eitherSide: Clash = (was, here, there) => {
  if (!was.length) return [...here, ...there];
  let at = indexOfRun(here, was);
  if (at >= 0) return [...here.slice(0, at), ...there, ...here.slice(at + was.length)];
  at = indexOfRun(there, was);
  return at >= 0 ? [...there.slice(0, at), ...here, ...there.slice(at + was.length)] : there;
};

/** A clash merged by its words, and theirs where both changed the same ones */
export const theirWords: Clash = (was, here, there) => was.length && here.length && there.length
  ? mergeLines(wordsOf(was), wordsOf(here), wordsOf(there), eitherSide)!.join('').split('\n') : eitherSide(was, here, there);
