// What VS Code has of an editor's decorations, so that typing sends it only
// the sets that differ. Each set sent crosses to the window, over the network
// in a remote one, where VS Code takes out and puts back all its ranges on
// the thread that shows typing, and a paper can have thousands.
//
// VS Code moves the decorations it has with the text, so a copy moved alike
// tells what it has. A copy that's wrong leaves a color in the wrong place
// until the set is next sent, so a set in any doubt has none, and is sent:
//   - One with a range that an edit touches, or takes in. Where its ends go
//     then rests on the type's rangeBehavior, and on a flag of the edit that
//     extensions aren't told (forceMoveMarkers). An edit apart from a range,
//     or within it, moves it one way only. A change of line ends comes as an
//     edit of the whole text, so it takes in them all.
//   - One sent just before an edit arrives. VS Code puts what it's sent in the
//     text it has by then, which the edit may have changed first.
//   - All, for another editor than the last, as a document shown twice has
//     decorations in each, and once in a while in any case.
import type { AllDecorationRanges } from './highlight-colors';

type Ranges = AllDecorationRanges['comments'];

/** How long an error could last, if VS Code moved some decoration otherwise */
const RESEND_ALL_MS = 60_000;
/** How long to wait for an answer, should none come */
const LONGEST_WAIT_MS = 3_000;
/** More changes in one edit than this put all sets in doubt, as following
 *  each takes time in the number of ranges */
const MOST_CHANGES = 100;

export class SentDecorations<Editor extends { document: object }, Type> {
  private editor: Editor | undefined;
  private resendAt = 0;
  /** Each set not in doubt, as start, end, start, end..., and the update that
   *  sent it */
  private readonly sets = new Map<Type, { at: Int32Array; run: number }>();
  /** The last update that sent any, by number, and when it did */
  private run = 0;
  private sentAt = 0;
  /** The last one VS Code has answered. An edit that comes after its answer
   *  was made after VS Code had its sets. */
  private answered = 0;

  constructor(
    private readonly send: (editor: Editor, type: Type, ranges: Ranges) => void,
    /** Settles once VS Code has done all it was sent before */
    private readonly answer: () => PromiseLike<unknown>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether what was sent is still on its way, so an update should wait. More
   *  would only queue behind it, and the next edit put that in doubt too: over
   *  a slow connection, typing would keep the queue growing. */
  get busy(): boolean {
    return this.answered < this.run && this.now() < this.sentAt + LONGEST_WAIT_MS;
  }

  /** Follow a change of a document's text. Every one must come here, in
   *  order, or the copy parts from what VS Code has. */
  edited(document: object, changes: ReadonlyArray<{ rangeOffset: number; rangeLength: number; text: string }>): void {
    if (document !== this.editor?.document || !changes.length) return;
    for (const [type, { run }] of this.sets) if (run > this.answered) this.sets.delete(type);
    if (changes.length > MOST_CHANGES) this.sets.clear();
    for (const { rangeOffset: from, rangeLength, text } of changes) {
      const to = from + rangeLength, longer = text.length - rangeLength;
      for (const [type, { at }] of this.sets) {
        for (let i = 0; i < at.length; i += 2) {
          const start = at[i], end = at[i + 1];
          if (end < from) continue;
          if (start > to) at[i] = start + longer;
          else if (start >= from || end <= to) { this.sets.delete(type); break; }
          at[i + 1] = end + longer;
        }
      }
    }
  }

  /** Give `editor` each of `sets` it doesn't have, or all but `afterEdit` */
  update(editor: Editor, sets: Iterable<readonly [Type, Ranges]>, afterEdit: boolean): void {
    if (!afterEdit || editor !== this.editor || this.now() >= this.resendAt) {
      this.editor = editor;
      this.resendAt = this.now() + RESEND_ALL_MS;
      this.sets.clear();
    }
    const run = this.run + 1;
    for (const [type, ranges] of sets) {
      const at = this.sets.get(type)?.at;
      if (at?.length === 2 * ranges.length && ranges.every((r, i) => at[2 * i] === r.start && at[2 * i + 1] === r.end)) continue;
      this.send(editor, type, ranges);
      const sent = new Int32Array(2 * ranges.length);
      ranges.forEach(({ start, end }, i) => { sent[2 * i] = start; sent[2 * i + 1] = end; });
      this.sets.set(type, { at: sent, run });
      this.run = run;
    }
    if (this.run !== run) return;
    this.sentAt = this.now();
    // An error is an answer too: it also comes after what was sent before it
    const answered = () => { this.answered = Math.max(this.answered, run); };
    this.answer().then(answered, answered);
  }
}
