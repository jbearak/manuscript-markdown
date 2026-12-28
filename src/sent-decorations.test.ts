import { describe, expect, test } from 'bun:test';
import { editorDecorations } from './highlight-colors';
import { documentCodeRegions } from './lsp/notes-as-text';
import { SentDecorations } from './sent-decorations';

type Ranges = Array<{ start: number; end: number }>;
type Change = { rangeOffset: number; rangeLength: number; text: string };

/** Every set of a text's decorations, as the extension gives them */
function setsOf(text: string): Array<[string, Ranges]> {
  const { highlights, ...rest } = editorDecorations(text, 'yellow', documentCodeRegions(text));
  return [...['yellow', 'red', 'critic'].map((color): [string, Ranges] => [color, highlights.get(color) ?? []]), ...Object.entries(rest) as Array<[string, Ranges]>];
}

/** A window and an extension host that hear of each other late. The window
 *  puts what it's sent in the text it has by then, and moves what it has with
 *  its edits. An end of a range that an edit touches or takes in may go
 *  anywhere in the new text, as where VS Code puts it isn't known here. */
class Session {
  readonly document = {};
  readonly editor = { document: this.document };
  hostText: string;
  now = 0;
  sent: string[] = [];
  readonly shown = new Map<string, Ranges>();
  readonly toWindow: Array<() => void> = [];
  readonly toHost: Array<() => void> = [];
  readonly decorations = new SentDecorations<{ document: object }, string>(
    (_, type, ranges) => { this.sent.push(type); this.toWindow.push(() => this.shown.set(type, ranges.map(range => ({ ...range })))); },
    () => new Promise<void>((done, fail) => this.toWindow.push(() => this.toHost.push(this.answers ? done : () => fail(new Error('no such command'))))),
    () => this.now,
  );

  constructor(public text: string, private readonly random: () => number = () => 0, private readonly answers = true) { this.hostText = text; }

  edit(...changes: Change[]) {
    for (const { rangeOffset: from, rangeLength, text } of changes) {
      const to = from + rangeLength;
      this.text = this.text.slice(0, from) + text + this.text.slice(to);
      const move = (at: number) => at < from ? at : at > to ? at + text.length - rangeLength : from + Math.floor(this.random() * (text.length + 1));
      for (const ranges of this.shown.values()) for (const range of ranges) [range.start, range.end] = [move(range.start), move(range.end)].sort((a, b) => a - b);
    }
    const { text } = this;
    this.toHost.push(() => { this.hostText = text; this.decorations.edited(this.document, changes); });
  }
  async settle() {
    while (this.toWindow.length + this.toHost.length) { this.toWindow.shift()?.(); this.toHost.shift()?.(); await null; await null; }
  }
  update(afterEdit = true) { this.sent = []; this.decorations.update(this.editor, setsOf(this.hostText), afterEdit); return this.sent; }
  /** Type at `at` and take the pause after it */
  async type(at: number, text = 'a') { this.edit({ rangeOffset: at, rangeLength: 0, text }); await this.settle(); const sent = this.update(); await this.settle(); return sent; }
}

const paper = 'Some text.\n\n' + 'Words {++added++} and {--gone--}{@Ann (2026-01-02)}, {~~old~>new~~} {==this==}{>>a note<<} ==hl=={red}.\n\n'.repeat(20) + 'The end.\n';
async function opened(text = paper) { const session = new Session(text); session.update(false); await session.settle(); return session; }

describe('SentDecorations', () => {
  test('sends nothing for a key in prose or within a mark, and only the sets at a mark\'s edge for one there', async () => {
    const session = await opened();
    expect(session.sent.length).toBe(setsOf(paper).length);
    expect(await session.type(5)).toEqual([]);
    expect(await session.type(session.text.length)).toEqual([]);
    expect(await session.type(session.text.indexOf('dded++}'))).toEqual([]);
    expect(await session.type(session.text.indexOf('++}'))).toEqual(['additions', 'additionDelimiters']);
    expect(await session.type(session.text.indexOf('<<}'))).toEqual(['comments', 'commentDelimiters']);
    expect(await session.type(5, '{++')).not.toEqual([]);
    expect(new Map(setsOf(session.text))).toEqual(session.shown);
  });

  test('follows several keys, several cursors and no change of text before a pause', async () => {
    const session = await opened();
    session.edit({ rangeOffset: 2, rangeLength: 0, text: 'x' });
    session.edit({ rangeOffset: 3, rangeLength: 1, text: '\n\n' });
    session.edit(...[session.text.length - 2, session.text.indexOf(' and ') + 2, 1].map(rangeOffset => ({ rangeOffset, rangeLength: 0, text: 'yy' })));
    session.edit();
    await session.settle();
    expect(session.update()).toEqual([]);
    expect(session.shown).toEqual(new Map(setsOf(session.text)));
  });

  test('sends every set for another editor, for all but an edit, for a new whole text, and once a minute', async () => {
    const session = await opened(), all = setsOf(paper).map(([type]) => type);
    expect(session.update(false)).toEqual(all);
    await session.settle();
    expect(session.update()).toEqual([]);
    session.edit({ rangeOffset: 0, rangeLength: session.text.length, text: session.text });
    await session.settle();
    // A set without ranges has none to lose
    expect(session.update()).toEqual(setsOf(paper).filter(([, ranges]) => ranges.length).map(([type]) => type));
    await session.settle();
    session.now += 60_000;
    expect(await session.type(5)).toEqual(all);
    expect(await session.type(5)).toEqual([]);

    // The document in a second editor, which has decorations of its own
    const sent: string[] = [], second = { document: session.document };
    const both = new SentDecorations<{ document: object }, string>((editor, type) => sent.push((editor === second ? '2 ' : '1 ') + type), async () => {}, () => 0);
    for (const editor of [session.editor, second, session.editor]) {
      both.update(editor, setsOf(paper), true);
      expect(sent.splice(0)).toEqual(all.map(type => (editor === second ? '2 ' : '1 ') + type));
      await null;
      both.edited(session.document, [{ rangeOffset: 5, rangeLength: 0, text: 'a' }]);
      both.edited({}, [{ rangeOffset: 5, rangeLength: 0, text: 'a' }]);
      both.update(editor, setsOf(paper.slice(0, 5) + 'a' + paper.slice(5)), true);
      expect(sent).toEqual([]);
    }
  });

  test('sends again what an edit may have crossed on the way', async () => {
    const session = await opened();
    await session.type(session.text.indexOf('++}'));
    session.edit({ rangeOffset: 1, rangeLength: 0, text: '==' });
    await session.settle();
    session.edit({ rangeOffset: session.text.indexOf('++}'), rangeLength: 0, text: 'b' });
    session.toHost.shift()!();
    const sent = session.update().slice();
    // A key pressed before the window has them: it puts them where they were
    session.edit({ rangeOffset: 3, rangeLength: 0, text: 'c' });
    await session.settle();
    expect(session.shown).not.toEqual(new Map(setsOf(session.text)));
    expect(session.update()).toEqual(sent);
    await session.settle();
    expect(session.shown).toEqual(new Map(setsOf(session.text)));
  });

  test('is busy until VS Code answers, with an error too, but not for long', async () => {
    for (const answers of [true, false]) {
      const session = new Session(paper, undefined, answers);
      expect(session.decorations.busy).toBe(false);
      session.update(false);
      expect(session.decorations.busy).toBe(true);
      session.edit({ rangeOffset: 5, rangeLength: 0, text: 'a' });
      session.toHost.shift()!();
      expect(session.decorations.busy).toBe(true);
      session.now += 3_000;
      expect(session.decorations.busy).toBe(false);
      session.now -= 3_000;
      await session.settle();
      expect(session.decorations.busy).toBe(false);
      // Nor does the answer to one update speak for the next
      const { length } = session.update(false);
      session.update(false);
      for (let i = 0; i <= length; i++) session.toWindow.shift()!();
      session.toHost.shift()!();
      await null;
      await null;
      expect(session.decorations.busy).toBe(true);
      await session.settle();
      expect(session.decorations.busy).toBe(false);
    }
  });

  test('leaves the window with the colors of its text, however edits and decorations cross', async () => {
    let seed = 1;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296, below = (n: number) => Math.floor(random() * n);
    const pieces = ['Words ', '\n\n', '{++added++} ', '{--gone--}{@Ann (2026)} ', '{~~old~>new~~} ', '{==this==}{>>a note {>>reply<<}<<} ', '==hl== ', '==hl=={red} ', '`{++code++}` '];
    const keys = ['a', 'b', ' ', '\n', '{++', '++}', '==', '=', '{', '}', '-', '<<}', '{>>', '~>', '`', ''];
    for (let round = 0; round < 150; round++) {
      const session = new Session(Array.from({ length: 5 + below(20) }, () => pieces[below(pieces.length)]).join(''), random, round % 5 !== 0);
      session.update(false);
      for (let step = 0; step < 60; step++) {
        const does = random(), { length } = session.text;
        if (does < .35) {
          const rangeOffset = below(length + 1);
          session.edit({ rangeOffset, rangeLength: random() < .7 ? 0 : below(Math.min(12, length - rangeOffset + 1)), text: keys[below(keys.length)] });
        } else if (does < .37) session.edit({ rangeOffset: 0, rangeLength: length, text: session.text });
        else if (does < .4) session.edit(...[length, length >> 1, 0].map(rangeOffset => ({ rangeOffset, rangeLength: 0, text: keys[below(keys.length)] })));
        else if (does < .65) { session.toHost.shift()?.(); if (random() < .8) await null; } else if (does < .85) session.toWindow.shift()?.();
        else if (!session.decorations.busy || random() < .2) session.update();
        session.now += below(200);
      }
      await session.settle();
      session.update();
      await session.settle();
      expect([round, session.shown]).toEqual([round, new Map(setsOf(session.text))]);
    }
  });
});
