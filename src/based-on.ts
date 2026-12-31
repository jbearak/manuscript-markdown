/**
 * Each style's value along its w:basedOn chain, as a style shows what it
 * doesn't set from the style it's based on: `combine(base's, own)`, from
 * the chain's far end, which `none` starts. A chain ends at a style `styles`
 * doesn't have, or where it comes back around to a style on it, as Word
 * doesn't write but a document can hold, so each style of such a loop has
 * the others from the one it's based on around to the one based on it.
 * `combine` must group as `{ ...a, ...b }` does, so that its result for a
 * run of styles is the same however it's taken. Each style is read once,
 * from its base's value, so that a chain of any length takes time in
 * proportion to its styles.
 */
export function resolveBasedOn<S extends { basedOn: string }, T>(styles: Map<string, S>, own: (style: S) => T, combine: (base: T, own: T) => T, none: T): Map<string, T> {
  const resolved = new Map<string, T>();
  const ownOf = (id: string) => own(styles.get(id)!);
  for (const start of styles.keys()) {
    // The styles from this one to one read already, or to the chain's end
    const path: string[] = [];
    const onPath = new Map<string, number>();
    let base = none;
    for (let id = start; ;) {
      const known = resolved.get(id);
      if (known !== undefined) {
        base = known;
        break;
      }
      const style = styles.get(id);
      if (style === undefined) break;
      const loopsAt = onPath.get(id);
      if (loopsAt !== undefined) {
        // A loop, c0 to ck-1, each based on the next and the last on c0:
        // ci shows ci-1 down to c0, then ck-1 down to ci, each over the last
        const loop = path.splice(loopsAt);
        const last = new Array<T>(loop.length + 1);
        last[loop.length] = none;
        for (let i = loop.length - 1; i >= 0; i--) last[i] = combine(last[i + 1], ownOf(loop[i]));
        let first = none;
        for (let i = 0; i < loop.length; i++) {
          resolved.set(loop[i], combine(first, last[i]));
          first = combine(ownOf(loop[i]), first);
        }
        base = resolved.get(loop[0])!;
        break;
      }
      onPath.set(id, path.length);
      path.push(id);
      id = style.basedOn;
    }
    for (let i = path.length - 1; i >= 0; i--) {
      base = combine(base, ownOf(path[i]));
      resolved.set(path[i], base);
    }
  }
  return resolved;
}
