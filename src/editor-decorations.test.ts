import { expect, test } from 'bun:test';
import { join, relative } from 'path';

// In a process of its own, as the stand-in for vscode that
// editor-decorations.isolated.ts loads the extension under would stay in
// place for every test file after it (bun's mock.module is global)
test('typing sends only the colors that VS Code does not have in place (isolated)', async () => {
  const proc = Bun.spawn([process.execPath, 'test', './' + relative(process.cwd(), join(import.meta.dir, 'editor-decorations.isolated.ts'))], { stdout: 'pipe', stderr: 'pipe' });
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (code !== 0) console.error(err);
  expect(err).toMatch(/ 1 pass/);
  expect(code).toBe(0);
}, 60000);
