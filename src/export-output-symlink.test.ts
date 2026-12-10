import { expect, test } from 'bun:test';
import { join, relative } from 'path';

// export-output-symlink.isolated.ts loads the extension under a stand-in
// for vscode, which would stay in place for every test file after it in
// this process (bun's mock.module is global), so it runs in its own
test.skipIf(process.platform === 'win32')('export asks before replacing through a symlink to outside the workspace (isolated)', async () => {
  const proc = Bun.spawn([process.execPath, 'test', './' + relative(process.cwd(), join(import.meta.dir, 'export-output-symlink.isolated.ts'))], { stdout: 'pipe', stderr: 'pipe' });
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (code !== 0) console.error(err);
  expect(err).toMatch(/ 2 pass/);
  expect(code).toBe(0);
}, 60000);
