import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { downloadStyle } from './csl-loader';

// A frontmatter csl: names the style to download and the file it is saved
// as, so a name with a path in it must not reach the URL or the file system.
test.each(['../../evil.csl', 'sub/dir/x.csl', '..\\evil.csl', '/abs/x.csl'])(
  'downloadStyle rejects %p without fetching or writing',
  async (name) => {
    const root = mkdtempSync(join(tmpdir(), 'csl-dl-'));
    const target = join(root, 'a', 'b');
    const realFetch = globalThis.fetch;
    let fetched = false;
    globalThis.fetch = (async () => { fetched = true; return new Response('<style xmlns="http://purl.org/net/xbiblio/csl"/>'); }) as unknown as typeof fetch;
    try {
      await expect(downloadStyle(name, target)).rejects.toThrow(/Invalid CSL style name/);
      expect(fetched).toBe(false);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      globalThis.fetch = realFetch;
      rmSync(root, { recursive: true, force: true });
    }
  },
);
