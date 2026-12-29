import { expect, test } from 'bun:test';
import { join, relative } from 'path';

// In a process of its own, as bun's mock.module, for vscode, is global
test('import merges into the .bib file it writes, and replaces a paper\'s sections (isolated)', async () => {
  const proc = Bun.spawn([process.execPath, 'test', './' + relative(process.cwd(), join(import.meta.dir, 'import-bibliography.isolated.ts')).replace(/\\/g, '/')], { stdout: 'pipe', stderr: 'pipe' });
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (code !== 0) console.error(err);
  expect(err).toMatch(/ 7 pass/);
  expect(code).toBe(0);
}, 60000);
