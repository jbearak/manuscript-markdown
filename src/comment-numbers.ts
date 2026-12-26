// Which of the hidden comments export numbered each of a Word file's is, by
// what each is found by (see commentKey), as an edit in Word can delete, move,
// copy or change one: what a diff of the two lists keeps in order, and then
// the rest. Each takes the blank lines export recorded for its number.

/** A comment's number, and whether it's out of its place, as one moved or
 *  copied there is */
export interface CommentNumber { number: number; isMoved?: true }

// How many times the comments between two of the same are read again for
// ones that are the only one there, as each time can take all of them
const MAX_DEPTH = 12;

/** The number of each of `keys` in `stored`, or undefined for one that none
 *  there was, as one written in Word */
export function commentNumbers(keys: readonly string[], stored: readonly string[]): (CommentNumber | undefined)[] {
  const numbers: (CommentNumber | undefined)[] = keys.map(() => undefined), taken = new Set<number>();
  const take = (at: number, number: number) => {
    numbers[at] = { number };
    taken.add(number);
  };
  const pending = [{ from: 0, to: keys.length, first: 0, end: stored.length, depth: 0 }];
  for (let range = pending.pop(); range; range = pending.pop()) {
    let { from, to, first, end } = range;
    while (from < to && first < end && keys[from] === stored[first]) take(from++, first++);
    while (from < to && first < end && keys[to - 1] === stored[end - 1]) take(--to, --end);
    if (from === to || first === end) continue;
    const anchors = range.depth < MAX_DEPTH ? inOrder(onlyOnes(keys, from, to), onlyOnes(stored, first, end)) : [];
    if (anchors.length > 0) {
      for (const [at, number] of [...anchors, [to, end] as const]) {
        if (at < to) take(at, number);
        pending.push({ from, to: at, first, end: number, depth: range.depth + 1 });
        [from, first] = [at + 1, number + 1];
      }
    } else if (to - from === end - first) {
      // Ones whose text Word changed, as many as there were
      while (from < to) take(from++, first++);
    } else {
      const places = placesOf(stored, first, end), passed = new Map<string, number>();
      for (; from < to; from++) {
        const all = places.get(keys[from]);
        if (!all) continue;
        let k = passed.get(keys[from]) ?? 0;
        while (k < all.length && all[k] < first) k++;
        passed.set(keys[from], k);
        const next = all[k];
        if (next === undefined) continue;
        take(from, next);
        first = next + 1;
      }
    }
  }
  // One moved, or a copy, has the number after that of the one before it, as
  // in a stretch of them, or else of one that isn't there now, or of any, and
  // one whose text Word changed, the one after the last's
  const places = placesOf(stored, 0, stored.length), left = new Map<string, number>();
  let last = -1, before = -1;
  keys.forEach((key, at) => {
    if (numbers[at]) {
      last = before = numbers[at].number;
      return;
    }
    const all = places.get(key);
    if (all && stored[before + 1] === key) numbers[at] = { number: ++before, isMoved: true };
    else if (all) {
      let k = left.get(key) ?? 0;
      while (k < all.length && taken.has(all[k])) k++;
      left.set(key, k + 1);
      before = all[Math.min(k, all.length - 1)];
      numbers[at] = { number: before, isMoved: true };
    } else if (last + 1 < stored.length && !taken.has(last + 1)) {
      take(at, ++last);
      before = last;
    }
  });
  return numbers;
}

/** The places of `keys` from `from` to `to`, by each */
function placesOf(keys: readonly string[], from: number, to: number): Map<string, number[]> {
  const places = new Map<string, number[]>();
  for (let at = from; at < to; at++) {
    const found = places.get(keys[at]);
    if (found) found.push(at); else places.set(keys[at], [at]);
  }
  return places;
}

/** Those of `keys` from `from` to `to` that are there once, with where */
function onlyOnes(keys: readonly string[], from: number, to: number): Map<string, number> {
  return new Map([...placesOf(keys, from, to)].filter(([, places]) => places.length === 1).map(([key, [at]]) => [key, at]));
}

/** The places of the keys both have, most of those in one order in both */
function inOrder(some: Map<string, number>, others: Map<string, number>): (readonly [number, number])[] {
  // The last of the best run of each length so far, and what's before each
  const ends: number[] = [], pairs: [number, number][] = [], before: number[] = [];
  for (const [key, at] of some) {
    const other = others.get(key);
    if (other === undefined) continue;
    let low = 0, high = ends.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[ends[mid]][1] < other) low = mid + 1; else high = mid;
    }
    before.push(low > 0 ? ends[low - 1] : -1);
    ends[low] = pairs.push([at, other]) - 1;
  }
  const run: [number, number][] = [];
  for (let k = ends[ends.length - 1] ?? -1; k !== -1; k = before[k]) run.push(pairs[k]);
  return run.reverse();
}
