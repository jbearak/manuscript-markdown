import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { pathToFileURL } from 'url';
import JSZip from 'jszip';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-languageserver/node';
import { createEmbedFileCache } from './embed-file-cache';
import { convertMdToDocx } from './md-to-docx';
import { projectFiles } from './project-files';
import { readRegularFileSync } from './regular-file';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let dir: string;
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'project-files-'))); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Writes `files`, by their paths from a new folder, which it returns */
function folderWith(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(dir, 'case-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}
const has = (root: string, file: string, { opened = [], workingFolder }: { opened?: string[]; workingFolder?: string } = {}, paper = 'p/papers/a/paper.md') =>
  projectFiles(() => opened.map(folder => join(root, folder)), '', workingFolder === undefined ? undefined : join(root, workingFolder)).has(join(root, file), join(root, paper));

describe('the files a paper may show', () => {
  test('are those in its folder, whatever is above it', () => {
    const root = folderWith({ 'p/papers/a/paper.md': '' });
    expect(has(root, 'p/papers/a/figures/x.png')).toBe(true);
    expect(has(root, 'p/papers/output/x.png')).toBe(false);
    expect(has(root, 'p/papers/ab/x.png')).toBe(false);
  });

  test.each(['.git/HEAD', '.git', '_quarto.yml', '_quarto.yaml', 'analysis.Rproj'])('are those of the project that %s starts', marker => {
    const root = folderWith({ 'p/papers/a/paper.md': '', ['p/' + marker]: '' });
    expect(has(root, 'p/output/x.png')).toBe(true);
    expect(has(root, 'x.png')).toBe(false);
  });

  test('are the whole repository\'s where the paper is a Quarto project in it', () => {
    const root = folderWith({ 'p/papers/a/paper.md': '', 'p/papers/a/_quarto.yml': '', 'p/.git/HEAD': '' });
    expect(has(root, 'p/output/x.png')).toBe(true);
  });

  test('are those in the working folder that holds the paper, or a folder that was opened', () => {
    const root = folderWith({ 'p/papers/a/paper.md': '' });
    expect(has(root, 'p/output/x.png', { workingFolder: 'p' })).toBe(true);
    expect(has(root, 'elsewhere/x.png', { workingFolder: 'elsewhere' })).toBe(false);
    expect(has(root, 'elsewhere/x.png', { opened: ['p', 'elsewhere'] })).toBe(true);
    expect(has(root, 'x.png', { opened: ['p', 'elsewhere'] })).toBe(false);
  });

  test('are those a link in the project leads to, and those of the project a linked folder is in', () => {
    const root = folderWith({ 'p/papers/a/paper.md': '', 'shared/x.png': '', 'q/.git/HEAD': '', 'q/paper/paper.md': '', 'q/output/x.png': '' });
    symlinkSync(join(root, 'shared'), join(root, 'p/papers/a/data'));
    symlinkSync(join(root, 'q/paper'), join(root, 'linked'));
    expect(has(root, 'p/papers/a/data/x.png')).toBe(true);
    expect(has(root, 'shared/x.png')).toBe(false);
    expect(has(root, 'q/output/x.png', {}, 'linked/paper.md')).toBe(true);
    // And those of a folder the user opened by a link, by its other path
    expect(has(root, 'q/output/x.png', { opened: ['linked'] })).toBe(false);
    expect(has(root, 'q/paper/paper.md', { opened: ['linked'] })).toBe(true);
  });
});

/** Everything in a paper that names a file, each outside its folder */
const PAPER = `---
values: ../out/n.json
---

![A](../out/a.png)

<img src="../out/b.png">

N is {{< var n >}}.

<!-- embed: ../out/t.csv -->

<!-- include: ../out/s.md -->

<!-- include: parts/in.md -->
`;
const FILES = {
  'paper/paper.md': PAPER, 'paper/parts/in.md': 'Inside.\n\n<!-- embed: ../../out/u.csv -->\n',
  'out/a.png': PNG, 'out/b.png': Buffer.concat([PNG, Buffer.from('b')]), 'out/n.json': '{"n": 777001}',
  'out/t.csv': 'h\n777002\n', 'out/u.csv': 'h\n777003\n', 'out/s.md': 'Section 777004.\n',
};
async function shown(docx: Uint8Array): Promise<string[]> {
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  return [...Object.keys(zip.files).filter(name => /^word\/media\/./.test(name)), ...[1, 2, 3, 4].map(n => '77700' + n).filter(text => xml.includes(text))];
}
const ALL = ['word/media/image0.png', 'word/media/image1.png', '777001', '777002', '777003', '777004'];

test('export shows no file outside the project, and says how to let it', async () => {
  const root = folderWith(FILES);
  const export_ = async (opened: string[]) => {
    const { resolver: embedResolver } = createEmbedFileCache({ project: projectFiles(() => opened, 'Do this.') });
    const { docx, warnings } = await convertMdToDocx(PAPER, { documentPath: join(root, 'paper/paper.md'), sourceDir: join(root, 'paper'), embedResolver });
    return { shown: await shown(docx), warnings };
  };
  const refused = await export_([]);
  expect(refused.shown).toEqual([]);
  expect(refused.warnings.filter(warning => warning.includes('outside the project') && warning.endsWith('Do this.')).map(warning => /\.\.\/out\/\w+\.\w+/.exec(warning)![0]).sort())
    .toEqual(['../out/a.png', '../out/b.png', '../out/n.json', '../out/s.md', '../out/t.csv', '../out/u.csv']);
  const allowed = await export_([root]);
  expect(allowed.shown).toEqual(ALL);
  expect(allowed.warnings).toEqual([]);
});

async function cli(cwd: string, args: string[], home = join(dir, 'home')): Promise<string> {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'cli.ts'), ...args], { cwd, env: { ...process.env, HOME: home, USERPROFILE: home }, stdout: 'pipe', stderr: 'pipe' });
  const [stderr] = await Promise.all([new Response(child.stderr).text(), new Response(child.stdout).text(), child.exited]);
  return stderr;
}

test('the command line tool takes the project, the folder it runs in and --root', async () => {
  const root = folderWith({ ...FILES, 'repo/.git/HEAD': '', 'repo/paper/paper.md': '![A](../a.png)\n', 'repo/a.png': PNG });
  const paper = join(root, 'paper');
  const run = async (cwd: string, args: string[], home?: string) => {
    const stderr = await cli(cwd, [...args, '--output', join(root, 'out.docx'), '--force', '--no-template'], home);
    return { shown: await shown(readRegularFileSync(join(root, 'out.docx'))), stderr };
  };
  const [refused, resolved] = [await run(paper, ['paper.md']), await cli(paper, ['paper.md', '--to', 'md', '--output', join(root, 'out.md')])];
  expect(refused.shown).toEqual([]);
  expect(refused.stderr).toContain('Image "../out/a.png" is outside the project, so it wasn\'t embedded. To use it, pass --root with a folder it is in.');
  const markdown = readRegularFileSync(join(root, 'out.md')).toString();
  expect(markdown).not.toMatch(/77700[1-4]/);
  expect(resolved).toContain('outside the project');
  expect((await run(paper, ['paper.md', '--root', '../out'])).shown).toEqual(ALL);
  // The folder it runs in, but not the home folder, which can hold everything
  expect((await run(root, ['paper/paper.md'])).shown).toEqual(ALL);
  expect((await run(root, ['paper/paper.md'], root)).shown).toEqual([]);
  symlinkSync(root, root + '-home');
  expect((await run(root, ['paper/paper.md'], root + '-home')).shown).toEqual([]);
  expect((await run(join(root, 'repo/paper'), ['paper.md'])).shown).toEqual(['word/media/image0.png']);
  expect(await cli(paper, ['paper.md', '--root', 'missing'])).toContain('--root is not a folder: missing');
}, 60_000);

test('the language server marks a table outside the workspace, until its folder is added', async () => {
  const root = folderWith({ 'paper/paper.md': '', 'out/t.csv': 'h\n1\n' });
  const uri = pathToFileURL(join(root, 'paper/paper.md')).href;
  const folder = (name: string) => ({ uri: pathToFileURL(join(root, name)).href, name });
  const server = spawn(process.execPath, [join(import.meta.dir, 'lsp/server.ts'), '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const connection = createMessageConnection(new StreamMessageReader(server.stdout!), new StreamMessageWriter(server.stdin!));
  try {
    let problems: string[] | undefined;
    connection.onNotification('textDocument/publishDiagnostics', (params: { diagnostics: { message: string }[] }) => { problems = params.diagnostics.map(d => d.message); });
    connection.onRequest('client/registerCapability', () => null);
    connection.listen();
    await connection.sendRequest('initialize', { processId: null, rootUri: null, capabilities: { workspace: { workspaceFolders: true } }, workspaceFolders: [folder('paper')] });
    await connection.sendNotification('initialized', {});
    await connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'markdown', version: 1, text: '<!-- embed: ../out/t.csv -->\n' } });
    const until = async (expected: string[]) => {
      for (let i = 0; i < 200 && problems?.join() !== expected.join(); i++) await Bun.sleep(50);
      expect(problems).toEqual(expected);
    };
    await until(['Could not embed ../out/t.csv — it is outside the project. To use it, add a folder it is in to the workspace.']);
    await connection.sendNotification('workspace/didChangeWorkspaceFolders', { event: { added: [folder('out')], removed: [] } });
    await until([]);
  } finally {
    connection.dispose();
    server.kill();
  }
}, 60_000);
