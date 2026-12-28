import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import MarkdownIt from 'markdown-it';
import { attachmentChecks, type AttachmentCheckOptions } from './attachment-checks';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from './manuscript-markdown-plugin';

/** Once every answer that needn't be waited for has been read */
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

/** A preview of a paper that attaches `paths`, on a drive that holds `there`:
 *  each change renders it again, soon after, as the extension's refresh does */
function preview(paths: string[], there: Set<string>, options: AttachmentCheckOptions = {}) {
  const page = { looks: [] as string[], refreshes: 0, shown: new Map<string, boolean>(), render: () => {} };
  const isThere = attachmentChecks(() => { page.refreshes++; setImmediate(page.render); }, {
    exists: async path => { page.looks.push(path); return there.has(path); },
    ...options,
  });
  page.render = () => { for (const path of paths) page.shown.set(path, isThere(path)); };
  return page;
}

const names = (n: number) => Array.from({ length: n }, (_, i) => '/zotero/' + i + '.pdf');

describe('the files a preview looks for', () => {
  test('show as there until looked for, then as found, after one refresh', async () => {
    const paths = names(50);
    const there = new Set(paths.filter((_, i) => i % 5 > 0));
    const page = preview(paths, there);
    page.render();
    expect([...page.shown.values()].every(Boolean)).toBe(true);
    for (let i = 0; i < 5; i++) await turn();
    expect(page.refreshes).toBe(1);
    expect(paths.filter(path => page.shown.get(path))).toEqual([...there]);
    expect(page.looks.sort()).toEqual([...paths].sort());
  });

  test('cost no refresh where all are there, nor one asked about at each letter typed', async () => {
    const page = preview(names(50), new Set(names(50)));
    for (let i = 0; i < 20; i++) {
      page.render();
      await turn();
    }
    expect(page.refreshes).toBe(0);
    expect(page.looks.length).toBe(50);
  });

  // Each refresh renders, and each render may ask again: here, for all of
  // them at once, as no answer is kept
  test('refresh once and no more, though every render asks again and none is there', async () => {
    const page = preview(names(50), new Set(), { keptMs: 0 });
    page.render();
    for (let i = 0; i < 20; i++) await turn();
    expect(page.refreshes).toBe(1);
    expect(page.looks.length).toBe(100);
  });

  test('refresh once where there are more than are kept, and show the rest as there', async () => {
    const page = preview(names(50), new Set(), { keptMs: 0, maxFiles: 20 });
    page.render();
    for (let i = 0; i < 20; i++) await turn();
    expect(page.refreshes).toBe(1);
    expect(new Set(page.looks)).toEqual(new Set(names(20)));
    expect([...page.shown.values()].filter(Boolean).length).toBe(30);
  });

  test('are looked for again once an answer is old, with a refresh only where it changed', async () => {
    const [first, second] = names(2);
    const there = new Set([first]);
    const page = preview([first, second], there, { keptMs: 0 });
    page.render();
    for (let i = 0; i < 5; i++) await turn();
    expect(page.refreshes).toBe(1);
    there.add(second);
    page.render();
    // As last found, at first
    expect(page.shown.get(second)).toBe(false);
    for (let i = 0; i < 5; i++) await turn();
    expect(page.refreshes).toBe(2);
    expect(page.shown.get(second)).toBe(true);
    page.render();
    for (let i = 0; i < 5; i++) await turn();
    expect(page.refreshes).toBe(2);
  });

  test('are looked for one at a time, so a drive that is gone takes one thread', async () => {
    let now = 0;
    let most = 0;
    const page = preview(names(30), new Set(), {
      exists: async () => {
        most = Math.max(most, ++now);
        await turn();
        now--;
        return true;
      },
    });
    page.render();
    page.render();
    for (let i = 0; i < 60; i++) await turn();
    expect(most).toBe(1);
    expect(now).toBe(0);
  });

  test('on a drive that stops answering stay as shown, and are left alone until it answers', async () => {
    const paths = names(10);
    const answers: Array<(there: boolean) => void> = [];
    const looks: string[] = [];
    // The first isn't there, and the drive goes at the second
    const page = preview(paths, new Set(), {
      unansweredMs: 5,
      pauseMs: 0,
      keptMs: Infinity,
      exists: path => {
        looks.push(path);
        return looks.length === 2 ? new Promise(resolve => { answers.push(resolve); }) : Promise.resolve(looks.length > 2);
      },
    });
    page.render();
    while (page.refreshes === 0) await new Promise(resolve => setTimeout(resolve, 5));
    await turn();
    // What was found is shown without waiting for the drive
    expect(page.shown.get(paths[0])).toBe(false);
    for (let i = 0; i < 5; i++) {
      page.render();
      await turn();
    }
    expect(looks).toEqual(paths.slice(0, 2));

    // An answer so late says the drive is gone, not the file
    answers[0](false);
    await turn();
    page.render();
    await turn();
    expect(page.shown.get(paths[1])).toBe(true);
    expect(page.refreshes).toBe(1);
    // The rest have their turn before the one that didn't answer
    expect(looks.slice(2)).toEqual([...paths.slice(2), paths[1]]);
  });

  // The drive answers past the limit, and both come while the page renders:
  // which is read first is up to the event loop
  test('on a drive that answers are not taken for gone after a long render', async () => {
    const [gone] = names(1);
    const page = preview([gone], new Set(), { unansweredMs: 5, exists: () => new Promise(resolve => { setTimeout(resolve, 10, false); }) });
    page.render();
    await Promise.resolve();
    const until = performance.now() + 60;
    while (performance.now() < until) { /* the rest of the render */ }
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(page.refreshes).toBe(1);
    expect(page.shown.get(gone)).toBe(false);
  });

  test('end up as the drive has them, with no more refreshes than changes', async () => {
    let seed = 7;
    const random = (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
    for (let round = 0; round < 200; round++) {
      const paths = names(1 + random(12));
      const there = new Set(paths.filter(() => random(3) > 0));
      const page = preview(paths, there, { keptMs: 0 });
      let changes = paths.length - there.size;
      for (let step = 0; step < 10; step++) {
        const path = paths[random(paths.length)];
        if (random(3) === 0) {
          changes++;
          if (!there.delete(path)) there.add(path);
        }
        page.render();
        if (random(2)) await turn();
      }
      page.render();
      for (let i = 0; i < 5; i++) await turn();
      for (const path of paths) expect(page.shown.get(path)).toBe(there.has(path));
      expect(page.refreshes).toBeLessThanOrEqual(changes);
      const settled = page.refreshes;
      page.render();
      for (let i = 0; i < 5; i++) await turn();
      expect(page.refreshes).toBe(settled);
    }
  });
});

describe('a citation\'s popup', () => {
  test('shows, once its files are looked for, what a render that waits for each shows, and waits for none', async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'attachment-popups-'));
    const exists = spyOn(fs, 'existsSync');
    try {
      const keys = Array.from({ length: 12 }, (_, i) => 'key' + i);
      for (const [i, key] of keys.entries()) if (i % 3) fs.writeFileSync(join(dir, key + '.pdf'), '%PDF-1.4');
      const bib = keys.map(key => '@misc{' + key + ', title={' + key + '}, year={2020}, doi={10.1/' + key + '}, file={Paper:' + key + '.pdf:application/pdf}}').join('\n');
      const source = keys.map(key => '[@' + key + ']').join(' and ') + '\n';
      let refreshes = 0;
      const render = (attachmentThere?: (path: string) => boolean) => {
        const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
        md.manuscriptCitationOptions = { readBibliography: () => ({ path: join(dir, 'refs.bib'), text: bib }), attachmentThere };
        md.use(manuscriptMarkdownPlugin);
        exists.mockClear();
        const html = md.render(source, { currentDocument: join(dir, 'paper.md') });
        return { html, waited: exists.mock.calls.filter(([path]) => String(path).endsWith('.pdf')).length };
      };
      const today = render();
      expect(today.waited).toBe(12);
      expect(today.html.match(/not found/g)).toHaveLength(4);

      const attachmentThere = attachmentChecks(() => refreshes++);
      const first = render(attachmentThere);
      expect(first.waited).toBe(0);
      expect(first.html).not.toContain('not found');
      expect(first.html.match(/>Open file</g)).toHaveLength(12);
      const deadline = performance.now() + 5_000;
      while (refreshes === 0 && performance.now() < deadline) await turn();
      const second = render(attachmentThere);
      expect(second.waited).toBe(0);
      expect(second.html).toBe(today.html);
    } finally {
      exists.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // attachment-checks.isolated.ts loads the extension under a stand-in for
  // vscode, whose module mock would reach other test files here
  test('waits for no file in the extension\'s preview (isolated)', async () => {
    const proc = Bun.spawn([process.execPath, 'test', './' + relative(process.cwd(), join(import.meta.dir, 'attachment-checks.isolated.ts'))], { stdout: 'pipe', stderr: 'pipe' });
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code === 0 ? '' : stderr).toBe('');
  }, 60_000);
});
