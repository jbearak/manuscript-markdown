import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import MarkdownIt from 'markdown-it';
import { attachmentChecks, driveOf, type AttachmentCheckOptions } from './attachment-checks';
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

const names = (n: number, drive = '/Volumes/zotero') => Array.from({ length: n }, (_, i) => drive + '/' + i + '.pdf');

/** Sets what Date.now gives, in seconds, while `run` runs */
async function withClock(run: (at: (seconds: number) => void) => Promise<void>): Promise<void> {
  let now = 1_000_000_000;
  const start = now;
  const clock = spyOn(Date, 'now').mockImplementation(() => now);
  try {
    await run(seconds => { now = start + seconds * 1000; });
  } finally {
    clock.mockRestore();
  }
}

/** Waits until `done`, or for as long as a slow machine could take */
async function until(done: () => boolean): Promise<void> {
  const deadline = performance.now() + 3_000;
  while (!done() && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 2));
}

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

  test('on a drive that stops answering stay as shown, while those on another are looked for', () => withClock(async at => {
    const [gone, slow, unasked] = names(3, '/Volumes/server');
    const [here, added] = names(2, '/home/me');
    const there = new Set([slow, unasked, here]);
    let answer: ((there: boolean) => void) | undefined;
    const looks: string[] = [];
    // The first isn't there, and the server goes at the second
    const page = preview([gone, slow, here, added, unasked], there, {
      unansweredMs: 5,
      exists: path => {
        looks.push(path);
        return path === slow && !answer ? new Promise(resolve => { answer = resolve; }) : Promise.resolve(there.has(path));
      },
    });
    const looked = () => looks.splice(0);
    at(0);
    page.render();
    await until(() => page.refreshes > 0);
    await turn();
    expect(looked()).toEqual([gone, slow, here, added]);
    expect([...page.shown.values()]).toEqual([false, true, true, false, true]);

    // A file added elsewhere shows as soon as with every drive there
    there.add(added);
    at(31);
    page.render();
    await until(() => page.refreshes > 1);
    await turn();
    expect(looked()).toEqual([here, added]);
    expect(page.shown.get(added)).toBe(true);

    // An answer so late says the server is gone, not the file, and the
    // server is left alone a while longer
    answer!(false);
    await turn();
    at(62);
    page.render();
    await turn();
    expect(looked()).toEqual([here, added]);
    expect(page.shown.get(slow)).toBe(true);

    // Then the file it didn't answer for is last
    at(95);
    page.render();
    await turn();
    expect(looked().filter(path => path.startsWith('/Volumes/'))).toEqual([unasked, gone, slow]);
    expect(page.refreshes).toBe(2);
  }));

  test('take two calls at most from drives that don\'t answer, and wait for one of them', () => withClock(async at => {
    const paths = ['/mnt/a/1.pdf', '/mnt/b/1.pdf', '/mnt/c/1.pdf', '/mnt/a/2.pdf'];
    const answers: Array<(there: boolean) => void> = [];
    const looks: string[] = [];
    const page = preview(paths, new Set(), {
      unansweredMs: 5,
      exists: path => {
        looks.push(path);
        return new Promise(resolve => { answers.push(resolve); });
      },
    });
    at(0);
    page.render();
    await until(() => looks.length > 1);
    await new Promise(resolve => setTimeout(resolve, 50));
    at(1000);
    page.render();
    await turn();
    expect(looks).toEqual(paths.slice(0, 2));
    answers[1](true);
    await turn();
    page.render();
    await turn();
    expect(looks).toEqual(paths.slice(0, 3));
    answers[2](false);
    for (let i = 0; i < 5; i++) await turn();
    expect(page.refreshes).toBe(1);
    expect([...page.shown.values()]).toEqual([true, true, false, true]);
  }));

  test('are looked for again where they change, though that comes as they\'re looked for', () => withClock(async at => {
    const [path] = names(1);
    let refreshes = 0, looks = 0, there = false;
    let answer: () => void = () => {};
    const isThere = attachmentChecks(() => { refreshes++; }, {
      exists: () => { const found = there; looks++; return new Promise(resolve => { answer = () => resolve(found); }); },
    });
    expect(isThere.lookAgain(path)).toBe(false);
    at(0);
    isThere(path);
    await turn();
    // Made after the look that finds it missing
    there = true;
    expect(isThere.lookAgain(path)).toBe(true);
    isThere(path);
    answer();
    await turn();
    answer();
    await turn();
    expect([looks, isThere(path)]).toEqual([2, true]);
    // And not once more until it's due
    await turn();
    expect(looks).toBe(2);
    // One whose answer hadn't changed, by a render after
    isThere.lookAgain(path);
    isThere(path);
    await turn();
    expect(looks).toBe(3);
    answer();
    await turn();
    expect(refreshes).toBeLessThanOrEqual(1);
  }));

  test('are on a drive by their root on Windows, and by their first two folders elsewhere', () => {
    expect(driveOf('C:\\Users\\me\\1.pdf', 'win32')).toBe(driveOf('c:/Zotero/2.pdf', 'win32'));
    expect(driveOf('\\\\Server\\Share\\a\\1.pdf', 'win32')).toBe(driveOf('//server/share/2.pdf', 'win32'));
    expect(driveOf('\\\\server\\share\\1.pdf', 'win32')).not.toBe(driveOf('\\\\server\\other\\1.pdf', 'win32'));
    expect(driveOf('/Volumes/share/a/1.pdf', 'darwin')).toBe('/Volumes/share');
    expect(driveOf('/home/me/Zotero/1.pdf', 'linux')).toBe('/home/me');
  });

  test('of a paper closed a while ago make room for another\'s, and of one in use don\'t', () => withClock(async at => {
    const looks: string[] = [];
    let refreshes = 0;
    const isThere = attachmentChecks(() => { refreshes++; }, { maxFiles: 20, exists: async path => { looks.push(path); return false; } });
    const old = names(20);
    const [other] = names(1, '/home/me');
    at(0);
    old.forEach(isThere);
    await turn();
    expect(refreshes).toBe(1);
    // One the first paper still shows is kept, so it's found missing once
    at(200);
    isThere(old[7]);
    expect(isThere(other)).toBe(true);
    await turn();
    at(301);
    expect(isThere(other)).toBe(true);
    await turn();
    expect(refreshes).toBe(2);
    expect(isThere(other)).toBe(false);
    expect(isThere(old[7])).toBe(false);
    expect(looks.filter(path => path === other)).toHaveLength(1);
  }));

  test('refresh nothing for one dropped as it was looked for', () => withClock(async at => {
    let refreshes = 0;
    let answer = () => {};
    const [old, other] = names(2);
    const isThere = attachmentChecks(() => { refreshes++; }, { maxFiles: 1, exists: path => new Promise(resolve => { answer = () => resolve(path === other); }) });
    at(0);
    isThere(old);
    await turn();
    at(301);
    expect(isThere(other)).toBe(true);
    // The first's, then the other's
    answer();
    await turn();
    answer();
    await turn();
    expect([refreshes, isThere(other)]).toEqual([0, true]);
  }));

  // Two papers with more files than are kept, each a render's first in turn,
  // on a drive so slow that every file is old by the time all are looked for
  test('refresh once where a render could drop what the last one found', () => withClock(async at => {
    const papers = [names(15, '/mnt/a'), names(15, '/mnt/b')];
    let seconds = 0;
    let refreshes = 0;
    const render = () => {
      for (const path of papers.reverse().flat()) isThere(path);
    };
    const isThere = attachmentChecks(() => { refreshes++; setImmediate(render); }, {
      maxFiles: 20,
      exists: async () => { at(seconds += 60); return false; },
    });
    at(0);
    render();
    for (let i = 0; i < 20; i++) await turn();
    expect(refreshes).toBe(1);
  }));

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
