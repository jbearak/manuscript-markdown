import { expect, test } from 'bun:test';
import { join, relative } from 'path';

// preview-reloads.isolated.ts loads the extension under a stand-in for
// vscode, which would replace other test files' own, so it runs on its own
test('a preview is rendered again for a change to a file it shows, and for no other (isolated)', async () => {
  const proc = Bun.spawn([process.execPath, 'test', './' + relative(process.cwd(), join(import.meta.dir, 'preview-reloads.isolated.ts'))], { stdout: 'pipe', stderr: 'pipe' });
  const output = await new Response(proc.stderr).text();
  expect(await proc.exited, output).toBe(0);
}, 120_000);
