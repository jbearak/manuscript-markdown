import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';
import { pathToFileURL } from 'url';
import JSZip from 'jszip';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-languageserver/node';
import { createEmbedFileCache } from './embed-file-cache';
import { convertMdToDocx } from './md-to-docx';
import { inPapers, localFolders, projectFiles } from './project-files';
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
const has = (root: string, file: string, opened: string[] = [], paper = 'p/papers/a/paper.md') =>
  projectFiles(() => opened.map(folder => join(root, folder)), '').has(join(root, file), join(root, paper));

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

  test('are those in a folder that was opened', () => {
    const root = folderWith({ 'p/papers/a/paper.md': '' });
    expect(has(root, 'elsewhere/x.png', ['p', 'elsewhere'])).toBe(true);
    expect(has(root, 'x.png', ['p', 'elsewhere'])).toBe(false);
  });

  test('are none of a remote folder\'s, or a remote paper\'s, whose path is this disk\'s root', () => {
    expect(localFolders([{ uri: { scheme: 'file', fsPath: '/p' } }, { uri: { scheme: 'ssh', fsPath: '/' } }])).toEqual(['/p']);
    expect(localFolders(undefined)).toEqual([]);
    expect(projectFiles(() => [], '').has(join(dir, 'x.csv'), '/paper.md')).toBe(false);
  });

  test('are found of a path longer than any disk takes', () => {
    const root = folderWith({ 'p/papers/a/paper.md': '' });
    for (const names of [2_000, 100_000]) expect(has(root, 'q' + '/a'.repeat(names) + '.png')).toBe(false);
  });

  test('are those that any of the papers a file is shown in may show', () => {
    const root = folderWith({ 'p/papers/a/paper.md': '' });
    const { project } = inPapers({ project: projectFiles(() => [], '') }, join(root, 'p/parts/s.md'), join(root, 'p/paper.md'));
    expect(project.has(join(root, 'p/data/x.csv'), join(root, 'elsewhere/m.md'))).toBe(true);
    expect(project.has(join(root, 'elsewhere/x.csv'), join(root, 'elsewhere/m.md'))).toBe(false);
  });

  test('are those a link in the project leads to, and those of the project a linked folder is in', () => {
    const root = folderWith({ 'p/papers/a/paper.md': '', 'shared/x.png': '', 'q/.git/HEAD': '', 'q/paper/paper.md': '', 'q/output/x.png': '' });
    symlinkSync(join(root, 'shared'), join(root, 'p/papers/a/data'));
    symlinkSync(join(root, 'q/paper'), join(root, 'linked'));
    expect(has(root, 'p/papers/a/data/x.png')).toBe(true);
    expect(has(root, 'shared/x.png')).toBe(false);
    expect(has(root, 'q/output/x.png', [], 'linked/paper.md')).toBe(true);
    // And those of a folder the user opened by a link, by its other path
    expect(has(root, 'q/output/x.png', ['linked'])).toBe(false);
    expect(has(root, 'q/paper/paper.md', ['linked'])).toBe(true);
    // Also where there's none, which is then said to be missing
    expect(has(root, 'q/paper/gone/x.png', ['linked'])).toBe(true);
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

async function cli(cwd: string, args: string[], home = join(dir, 'home'), exit = 0): Promise<string> {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'cli.ts'), ...args], { cwd, env: { ...process.env, HOME: home, USERPROFILE: home }, stdout: 'pipe', stderr: 'pipe' });
  const [stderr] = await Promise.all([new Response(child.stderr).text(), new Response(child.stdout).text(), child.exited]);
  expect({ exit: child.exitCode, stderr }).toEqual({ exit, stderr });
  return stderr;
}

test('a paper shows none of the values of another that are outside its own project', async () => {
  const root = folderWith({ 'q/.git/HEAD': '', 'q/n.json': '{"n": 777001}', 'q/paper/other.md': '---\nvalues: ../n.json\n---\n' });
  const source = '---\nvalues: ../q/paper/other.md\n---\n\nN is {{< var n >}}.\n';
  const { resolver: embedResolver } = createEmbedFileCache({ project: projectFiles(() => [join(root, 'q/paper')], 'Do this.') });
  const { docx, warnings } = await convertMdToDocx(source, { documentPath: join(root, 'p/paper.md'), sourceDir: join(root, 'p'), embedResolver });
  expect(await shown(docx)).toEqual([]);
  expect(warnings.join('\n')).toContain('Values file ../n.json is outside the project, so it wasn\'t read. Do this.');
});

test('import takes --root for a picture outside the project of the Markdown it writes', async () => {
  const root = folderWith({ 'papers/a/paper.md': '![A](../../output/x.png)\n', 'output/x.png': PNG });
  const paper = join(root, 'papers/a');
  const allow = ['--root', '../../output'];
  expect(await cli(paper, ['paper.md', '--output', '../../sent.docx', ...allow])).toBe('');
  expect(await cli(paper, ['../../sent.docx', '--output', 'back.md', ...allow])).toBe('');
  expect(readRegularFileSync(join(paper, 'back.md')).toString()).toContain('![A](../../output/x.png)');
  expect(await cli(paper, ['../../sent.docx', '--output', 'copy.md'])).toContain('../../output/x.png is outside the project');
  expect(readRegularFileSync(join(paper, 'copy.md')).toString()).toContain('![A](copy/x.png)');
  expect(await cli(paper, ['copy.md'])).toBe('');
  expect(await shown(readRegularFileSync(join(paper, 'copy.docx')))).toEqual(['word/media/image0.png']);
}, 60_000);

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
  // The folder it runs in, wherever the paper is
  expect((await run(root, ['paper/paper.md'])).shown).toEqual(ALL);
  expect((await run(join(root, 'out'), ['../paper/paper.md'])).shown).toEqual(ALL);
  // But not the home folder, which can hold everything, by any path to it
  mkdirSync(join(root, '.git'));
  symlinkSync(root, root + '-home');
  const homes = [root, root + '-home', ...process.platform === 'darwin' ? [join(dirname(root), basename(root).toUpperCase())] : []];
  for (const [home, place] of homes.flatMap(home => [[home, root], [root, home]])) expect((await run(place, [join(place, 'paper/paper.md')], home)).shown).toEqual([]);
  rmSync(join(root, '.git'), { recursive: true });
  // Its own folder counts even so, with the home folder in it or by another path to it
  for (const home of ['repo/.home', 'repo/']) {
    mkdirSync(join(root, home), { recursive: true });
    writeFileSync(join(root, 'repo/beside.md'), '![A](a.png)\n');
    expect((await run(join(root, 'repo'), ['beside.md'], join(root, home) + (home.endsWith('/') ? '/' : ''))).shown).toEqual(['word/media/image0.png']);
  }
  // What checks its values says how to allow them too
  expect((await run(paper, ['paper.md', '--root', '../out'])).stderr).toBe('');
  const check = ['paper.md', '--check', join(root, 'out.docx')];
  expect(await cli(paper, check, undefined, 1)).toContain('To use it, pass --root with a folder it is in.');
  expect(await cli(paper, [...check, '--root', '../out'])).toBe('');
  expect((await run(join(root, 'repo/paper'), ['paper.md'])).shown).toEqual(['word/media/image0.png']);
  expect(await cli(paper, ['paper.md', '--root', 'missing'], undefined, 1)).toContain('--root is not a folder: missing');
}, 60_000);

/** A language server with `folders` of `root` as its workspace */
async function languageServer(root: string, folders: string[]) {
  const server = spawn(process.execPath, [join(import.meta.dir, 'lsp/server.ts'), '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const connection = createMessageConnection(new StreamMessageReader(server.stdout!), new StreamMessageWriter(server.stdin!));
  const problems = new Map<string, string[]>();
  const uri = (path: string) => pathToFileURL(join(root, path)).href;
  const folder = (name: string) => ({ uri: uri(name), name });
  connection.onNotification('textDocument/publishDiagnostics', (params: { uri: string; diagnostics: { message: string }[] }) => { problems.set(params.uri, params.diagnostics.map(d => d.message)); });
  connection.onRequest('client/registerCapability', () => null);
  connection.listen();
  await connection.sendRequest('initialize', { processId: null, rootUri: null, capabilities: { workspace: { workspaceFolders: true } }, workspaceFolders: folders.map(folder) });
  await connection.sendNotification('initialized', {});
  return {
    open: (path: string) => connection.sendNotification('textDocument/didOpen', { textDocument: { uri: uri(path), languageId: 'markdown', version: 1, text: readRegularFileSync(join(root, path)).toString() } }),
    change: (path: string, version: number, text: string) => connection.sendNotification('textDocument/didChange', { textDocument: { uri: uri(path), version }, contentChanges: [{ text }] }),
    add: (name: string) => connection.sendNotification('workspace/didChangeWorkspaceFolders', { event: { added: [folder(name)], removed: [] } }),
    until: async (path: string, expected: string[]) => {
      for (let i = 0; i < 200 && problems.get(uri(path))?.join('\n') !== expected.join('\n'); i++) await Bun.sleep(50);
      expect(problems.get(uri(path))).toEqual(expected);
    },
    stop: () => { connection.dispose(); server.kill(); },
  };
}
const outside = (path: string) => 'Could not embed ' + path + ' \u2014 it is outside the project. To use it, add a folder it is in to the workspace.';

test('the language server marks a file outside the workspace, until its folder is added', async () => {
  const root = folderWith({ 'paper/paper.md': 'See @fig-a.\n\n<!-- include: ../shared/s.md -->\n', 'shared/s.md': '![A](a.png){#fig-a}\n' });
  const server = await languageServer(root, ['paper']);
  try {
    await server.open('paper/paper.md');
    await server.until('paper/paper.md', [outside('../shared/s.md'), 'No figure or table is labeled {#fig-a}, so Word gets @fig-a as text.']);
    await server.add('shared');
    await server.until('paper/paper.md', []);
  } finally { server.stop(); }
}, 60_000);

test('the language server takes a section\'s files from the project of an open paper it\'s in', async () => {
  const section = '---\nvalues: ../n.json\n---\n\nN is {{< var n >}}.\n\n<!-- embed: ../data/t.csv -->\n';
  const root = folderWith({ 'paper/paper.md': '---\nvalues: n.json\n---\n\n<!-- include: parts/s.md -->\n', 'paper/parts/s.md': section, 'paper/n.json': '{"n": 5}', 'paper/data/t.csv': 'h\n1\n' });
  const server = await languageServer(root, []);
  try {
    const alone = [outside('../data/t.csv'), '1 value may be in ../n.json, so it shows its shortcode.', 'Values file ../n.json is outside the project, so it wasn\'t read. To use it, add a folder it is in to the workspace.'];
    await server.open('paper/parts/s.md');
    await server.until('paper/parts/s.md', alone);
    await server.open('paper/paper.md');
    await server.until('paper/parts/s.md', []);
    await server.until('paper/paper.md', []);
    // Nor once it isn't in it, though the section was just edited too
    await server.change('paper/paper.md', 2, 'No sections.\n');
    await server.change('paper/parts/s.md', 2, section + '\nMore.\n');
    await server.until('paper/parts/s.md', alone);
  } finally { server.stop(); }
}, 60_000);
