/** numId → its abstract numbering and all its start overrides, 1 included;
 *  restartsAfterBreak when the abstract numbering has
 *  w15:restartNumberingAfterBreak */
export type NumberingInstances = Map<string, { abstractNumId: string; overrides: Map<string, number>; restartsAfterBreak?: boolean }>;

export interface WordListCounter {
  /** The number Word shows for the next list paragraph, in document order,
   *  and whether its level's numbering starts over there */
  (numId: string, ilvl: number): { number: number; starts: boolean } | undefined;
  /** The value at a level for a marker such as %1.%2. */
  current(numId: string, ilvl: number): number | undefined;
  /** Starts over the lists Word restarts after a section break */
  sectionBreak(): void;
}

/**
 * Counts list paragraphs as Word numbers them. The instances of an abstract
 * numbering share one count, so a list goes on across the paragraphs between
 * its parts, even in two w:num elements, and an instance's start override
 * starts that count over for all of them: ECMA-376 Part 1 §17.9.26 numbers
 * numIds 5, 5, 6, 5, where 6 starts level 0 over at 1, as 1, 2, 1, 2. An
 * override applies once, at the instance's first paragraph at its level, as
 * [MS-DOC] 2.4.6.4 has it (step 10, which only paragraphs at the level
 * reach), and as docx4j and LibreOffice apply it; later paragraphs of the
 * instance at that level go on. A level starts
 * over after any higher level, or as its w:lvlRestart has it: after the
 * level it gives or a higher one, or never for 0 ([MS-OI29500] 2.1.282; one
 * that gives a lower level is ignored, ECMA-376 Part 1 §17.9.10). A
 * higher level with no count, as before a list's first paragraph at it,
 * counts from its start there, or the instance's override for it, as if a
 * paragraph had used it, so that its next paragraph is one more: Word
 * numbers a list of 1.1, 1.2 and a top-level item as 1.1, 1.2, 2, where the
 * instance starts both levels at 1 (tdf#153104).
 */
export function wordListCounter(
  defs: ReadonlyMap<string, ReadonlyMap<string, { start?: number; restart?: number }>>,
  instances: NumberingInstances,
): WordListCounter {
  // abstractNumId → its count by level; numId:level where an instance has
  // had a paragraph at a level, which used its start override there
  const lists = new Map<string, number[]>();
  // A break visits only the lists that restart and have been used since
  // the last break. A list that runs on can outlive thousands of sections.
  const restartAtBreak = new Set<string>();
  const used = new Set<string>();
  const count = (numId: string, ilvl: number): { number: number; starts: boolean } | undefined => {
    const instance = instances.get(numId);
    if (!instance) return undefined;
    let levels = lists.get(instance.abstractNumId);
    if (!levels) lists.set(instance.abstractNumId, levels = []);
    if (instance.restartsAfterBreak) restartAtBreak.add(instance.abstractNumId);
    const override = (level: number) => used.has(numId + ':' + level) ? undefined : instance.overrides.get(String(level));
    // A level with no w:start starts at 0, as Word numbers it (ECMA-376
    // 17.9.25)
    const start = (level: number) => override(level) ?? defs.get(numId)?.get(String(level))?.start ?? 0;
    for (let level = 0; level < ilvl; level++) {
      if (levels[level] !== undefined) continue;
      levels[level] = start(level);
      used.add(numId + ':' + level);
    }
    const starts = levels[ilvl] === undefined || override(ilvl) !== undefined;
    levels[ilvl] = starts ? start(ilvl) : levels[ilvl] + 1;
    used.add(numId + ':' + ilvl);
    for (let level = ilvl + 1; level < levels.length; level++) {
      const restart = defs.get(numId)?.get(String(level))?.restart;
      if (restart === undefined || restart > level || ilvl < restart) delete levels[level];
    }
    return { number: levels[ilvl], starts };
  };
  return Object.assign(count, {
    current: (numId: string, ilvl: number) => {
      const instance = instances.get(numId);
      return instance && lists.get(instance.abstractNumId)?.[ilvl];
    },
    sectionBreak: () => {
      for (const id of restartAtBreak) lists.delete(id);
      restartAtBreak.clear();
    },
  });
}
