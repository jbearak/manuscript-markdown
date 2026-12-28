import { test, expect, describe, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { main } from './cli';
import { DownloadTimeoutError, downloadStyle, forgetStyleFiles, loadLocale, loadLocaleAsync, loadStyle, loadStyleAsync } from './csl-loader';

// A download that stalls, before its headers or in its body. The deadline is
// a signal the test aborts, in place of a wait, and fetch obeys the signal it
// is given: with none, or one that doesn't cover the body, a test hangs.
const STYLE = '<style xmlns="http://purl.org/net/xbiblio/csl"><info><title>Slow</title></info></style>';
const realFetch = globalThis.fetch;
const realTimeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout')!;
let dir: string;
let requests: string[];
let deadlines: number[];
let expire: () => void;

function fetchThat(stalls: 'before headers' | 'in the body' | 'never'): void {
  globalThis.fetch = ((url: string, init?: RequestInit) => new Promise((resolve, reject) => {
    requests.push(url);
    if (stalls === 'never') return resolve(new Response(STYLE));
    const signal = init?.signal;
    if (stalls === 'before headers') {
      signal?.addEventListener('abort', () => reject(signal.reason));
    } else {
      // All of the style but its last byte, so only the abort says it's cut short
      resolve(new Response(new ReadableStream({
        start(body) {
          body.enqueue(new TextEncoder().encode(STYLE.slice(0, -1)));
          signal?.addEventListener('abort', () => body.error(new DOMException('aborted', 'AbortError')));
        },
      })));
    }
    // Once the reader waits on it
    setTimeout(() => expire(), 0);
  })) as unknown as typeof fetch;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'csl-timeout-'));
  requests = [];
  deadlines = [];
  Object.defineProperty(AbortSignal, 'timeout', {
    configurable: true,
    value: (ms: number) => {
      const deadline = new AbortController();
      deadlines.push(ms);
      expire = () => deadline.abort(new DOMException('timed out', 'TimeoutError'));
      return deadline.signal;
    },
  });
  forgetStyleFiles();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.defineProperty(AbortSignal, 'timeout', realTimeout);
  forgetStyleFiles();
  rmSync(dir, { recursive: true, force: true });
});

describe.each(['before headers', 'in the body'] as const)('a download that stalls %s', stalls => {
  test('ends at one deadline, saves nothing, and can be tried again', async () => {
    fetchThat(stalls);
    const cache = join(dir, 'cache');
    const error = await downloadStyle('stalled-style', cache).catch(e => e);
    expect(error).toBeInstanceOf(DownloadTimeoutError);
    expect(error.message).toBe('The download took more than 30 seconds and was stopped');
    expect(deadlines).toEqual([30_000]);
    expect(existsSync(cache)).toBe(false);
    expect(() => loadStyle('stalled-style')).toThrow('not found');

    fetchThat('never');
    expect(await downloadStyle('stalled-style', cache)).toBe(STYLE);
    expect(readFileSync(join(cache, 'stalled-style.csl'), 'utf8')).toBe(STYLE);
  });

  test('fails as any other for loadStyleAsync, and falls back to en-US for loadLocaleAsync', async () => {
    fetchThat(stalls);
    const error = await loadStyleAsync('stalled-style', dir).catch(e => e);
    expect(error.message).toContain('could not be downloaded from');
    expect(error.cause).toBeInstanceOf(DownloadTimeoutError);
    expect(readdirSync(dir)).toEqual([]);
    expect(await loadLocaleAsync('fr-FR')).toBe(loadLocale('en-US'));
    expect(requests).toHaveLength(2);
  });

  test('leaves the CLI a paper without the style, and says why', async () => {
    fetchThat(stalls);
    const paper = join(dir, 'paper.md');
    writeFileSync(paper, '---\ncsl: stalled-style\n---\n\nSee [@lee].\n');
    writeFileSync(join(dir, 'paper.bib'), '@article{lee, author={Lee, Alice}, title={Example}, year={2025}}\n');
    const cache = join(dir, 'cache');
    mkdirSync(cache);
    const { argv } = process;
    const { log, error } = console;
    const warnings: string[] = [];
    const run = (...args: string[]) => {
      process.argv = ['node', 'cli.js', ...args, '--csl-cache-dir', cache];
      return main();
    };
    try {
      console.log = () => {};
      console.error = (line: unknown) => { warnings.push(String(line)); };
      await run(paper);
      expect(existsSync(join(dir, 'paper.docx'))).toBe(true);
      expect(warnings.join('\n')).toContain('CSL style "stalled-style" could not be downloaded. Export completed without CSL citation formatting.\n'
        + 'The download took more than 30 seconds and was stopped\n');
      expect(requests).toHaveLength(1);
      await expect(run('--install-csl', 'stalled-style')).rejects.toThrow(
        'Could not install CSL style "stalled-style" (The download took more than 30 seconds and was stopped).');
      expect(readdirSync(cache)).toEqual([]);
    } finally {
      process.argv = argv;
      console.log = log;
      console.error = error;
    }
  });
});

test('an error before the deadline keeps its own message', async () => {
  globalThis.fetch = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
  await expect(downloadStyle('stalled-style', dir)).rejects.toThrow(/^HTTP 503$/);
  globalThis.fetch = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  await expect(downloadStyle('stalled-style', dir)).rejects.toThrow(/^fetch failed$/);
});
