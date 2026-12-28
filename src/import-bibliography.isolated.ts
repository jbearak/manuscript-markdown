// Export to Markdown, as the extension runs it: over a .bib file the .docx
// names but no .md beside it does, and into the paper it was exported from.
import { afterAll, expect, mock, spyOn, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import JSZip from 'jszip';

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'import-bib-')));
const at = (name: string) => join(folder, name);
const file = (fsPath: string) => ({ scheme: 'file', fsPath, path: fsPath, toString: () => 'file://' + fsPath });
const commands = new Map<string, (uri: unknown) => Promise<void>>();
const errors: string[] = [];
const notes: string[] = [];
const warnings: [message: string, ...buttons: string[]][] = [];
const opened: { isDirty: boolean; uri: { fsPath: string } }[] = [];
/** What the user picks in each dialog, and in the one to save a file, whose
 *  suggestion it's given */
let choose: () => string | undefined = () => 'Replace';
let saveAs: (suggested: string) => string | undefined = suggested => suggested;

mock.module('vscode', () => {
  const nothing = { dispose() {} };
  const known: Record<string, Record<string, unknown>> = {
    workspace: {
      workspaceFolders: [{ uri: file(folder), name: 'paper', index: 0 }], textDocuments: opened, isTrusted: true, findFiles: async () => [],
      createFileSystemWatcher: () => ({ ...nothing, onDidChange: () => nothing, onDidCreate: () => nothing, onDidDelete: () => nothing }),
      fs: {
        readFile: async (uri: { fsPath: string }) => readFileSync(uri.fsPath),
        writeFile: (uri: { fsPath: string }, data: Uint8Array) => writeFile(uri.fsPath, data),
        stat: async (uri: { fsPath: string }) => ({ type: 1, size: readFileSync(uri.fsPath).length }),
      },
      getConfiguration: () => ({ get: (key: string, fallback: unknown) => key === 'enableCitekeyLanguageServer' ? false : fallback, inspect: () => ({}) }),
    },
    window: {
      activeTextEditor: undefined, visibleTextEditors: [], tabGroups: { all: [], onDidChangeTabs: () => nothing }, createStatusBarItem: () => ({ ...nothing, show() {}, hide() {} }),
      showWarningMessage: async (message: string, _modal?: object, ...buttons: string[]) => { warnings.push([message, ...buttons]); return buttons.length ? choose() : undefined; },
      showSaveDialog: async ({ defaultUri }: { defaultUri: { fsPath: string } }) => { const chosen = saveAs(defaultUri.fsPath); return chosen && file(chosen); },
      showInformationMessage: async (message: string) => { notes.push(message); }, showErrorMessage: async (message: string) => { errors.push(message); },
    },
    commands: { registerCommand: (name: string, run: (uri: unknown) => Promise<void>) => { commands.set(name, run); return nothing; } },
    Uri: { file }, env: { uriScheme: 'vscode', uiKind: 1 }, extensions: { getExtension: () => undefined }, version: { toString: () => '1.151.1' },
  };
  // All else that activation asks for: events, which never come, and classes
  const stub: Record<string, unknown> = {};
  for (const [, kind, name] of readFileSync(require.resolve('@types/vscode/index.d.ts'), 'utf8').matchAll(/^\texport (?:abstract )?(class|namespace|enum|const) (\w+)/gm)) {
    stub[name] = name === 'version' ? known.version : kind === 'class' && !known[name] ? class { constructor(value: unknown) { Object.assign(this, value); } }
      : new Proxy(known[name] ?? {}, { get: (o, key) => key in o ? o[key as string] : () => nothing });
  }
  return stub;
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

const start = async () => {
  const { activate } = await import('./extension');
  if (commands.size === 0) {
    activate({ subscriptions: [], globalStorageUri: file(at('storage')), workspaceState: { get() {} }, extension: { id: 'x.y' }, asAbsolutePath: (path: string) => path } as never);
  }
  for (const list of [errors, notes, warnings, opened]) list.length = 0;
};
const docxOf = async (bibtex: string) => {
  await start();
  const { convertMdToDocx } = await import('./md-to-docx');
  const { docx } = await convertMdToDocx('---\nbibliography: refs.bib\n---\n\nText [@cited].\n', { bibtex });
  for (const name of ['paper.md', 'paper.bib', 'refs.bib']) rmSync(at(name), { force: true });
  writeFileSync(at('paper.docx'), docx);
};
const run = () => commands.get('manuscript-markdown.convertDocx')!(file(at('paper.docx')));

// Which wrote over it, as only the .bib named as the .docx is was read
test.each([['and no paper.bib', undefined], ['and a paper.bib', '@misc{other, title = {Other}}\n']])('merges into the .bib file the document names, with no paper.md %s', async (_name, beside) => {
  const cited = '@string{jj = "My Journal"}\n@article{cited, title = {Cited}, journal = jj}\n';
  await docxOf(cited);
  if (beside) writeFileSync(at('paper.bib'), beside);
  // With a byte order mark, which stays
  const refs = '\uFEFF% mine\n@misc{mine, title = {Mine}}\n';
  writeFileSync(at('refs.bib'), refs);
  await run();
  expect(errors).toEqual([]);
  expect(readFileSync(at('refs.bib'), 'utf8')).toBe(refs + '\n' + cited);
  if (beside) expect(readFileSync(at('paper.bib'), 'utf8')).toBe(beside);
});

// Which wrote it again with U+FFFD for each letter it couldn't read
test.each([['it names', 'refs.bib'], ['named as it is', 'paper.bib']])('stops before it writes anything over a .bib file that isn\'t UTF-8, %s', async (_name, name) => {
  await docxOf('@misc{cited, title = {Cited}}\n');
  const bytes = Buffer.from('% Bibliothèque\n@misc{mine, title = {Mine}}\n', 'latin1');
  writeFileSync(at(name), bytes);
  errors.length = 0;
  await run();
  expect(errors.join()).toContain(at(name) + ' is not UTF-8');
  expect(readFileSync(at(name)).equals(bytes)).toBe(true);
  expect(existsSync(at('paper.md'))).toBe(false);
});

const WAS = '---\nbibliography: refs.bib\n---\n\nText [@mine].\n', NOW = WAS.replace('Text [@mine]', 'Texts [@mine; @cited]');
const MINE = '% mine\n@misc{mine, title = {Mine}}\n', CITED = '@misc{cited, title = {Cited}}\n';
/** `was` beside the .docx a coauthor returned, which says `now` */
const returned = async (was: string, now: string) => {
  await start();
  const { convertMdToDocx } = await import('./md-to-docx');
  const { sourceId } = await import('./embed-preprocess');
  const zip = await JSZip.loadAsync((await convertMdToDocx(now, { bibtex: MINE + '\n' + CITED })).docx);
  const custom = await zip.file('docProps/custom.xml')!.async('string');
  zip.file('docProps/custom.xml', custom.replace(sourceId(now), sourceId(was)));
  for (const name of ['paper.bib', 'refs.bib', 'library.bib']) rmSync(at(name), { force: true });
  writeFileSync(at('paper.docx'), await zip.generateAsync({ type: 'uint8array' }));
  writeFileSync(at('paper.md'), was);
  writeFileSync(at('refs.bib'), MINE);
};
const texts = () => [readFileSync(at('paper.md'), 'utf8'), readFileSync(at('refs.bib'), 'utf8')];

test('puts a coauthor\'s edits and the works they cited in the paper\'s files', async () => {
  await returned(WAS, NOW);
  choose = () => 'Update Paper';
  await run();
  expect(errors).toEqual([]);
  expect(warnings.map(([, ...buttons]) => buttons)).toEqual([['Update Paper', 'New Name']]);
  expect(texts()).toEqual([NOW, MINE + '\n' + CITED]);
});

test.each([
  ['the user cancels', undefined, (suggested: string) => suggested], ['they choose the paper itself', 'New Name', () => at('paper.md')],
  ['they take the name it suggests', 'New Name', (suggested: string) => suggested],
])('doesn\'t replace a paper it can\'t compare with: %s', async (_what, choice, chosen) => {
  await returned(WAS, NOW);
  rmSync(at('paper.imported.md'), { force: true });
  // Then Replace, which adds to the .bib file it names
  choose = () => warnings.length === 1 ? choice : 'Replace';
  saveAs = chosen;
  const failing = spyOn(await import('./md-to-docx'), 'convertMdToDocx').mockRejectedValue(new Error('No such style.'));
  try {
    await run();
  } finally {
    failing.mockRestore();
  }
  expect(warnings[0][0]).toContain('No such style.');
  expect(warnings[0].slice(1)).toEqual(['New Name']);
  expect(texts()[0]).toBe(WAS);
  const isImported = choice !== undefined && chosen(at('other.md')) === at('other.md');
  expect(errors.join().includes('is the paper itself')).toBe(choice !== undefined && !isImported);
  expect(existsSync(at('paper.imported.md'))).toBe(isImported);
  if (isImported) expect(readFileSync(at('paper.imported.md'), 'utf8')).toBe(NOW);
});

test.each(['paper.md', 'refs.bib'])('writes nothing where %s was typed in while the import ran', async name => {
  await returned(WAS, NOW);
  choose = () => { opened.push({ isDirty: true, uri: file(at(name)) }); return 'Update Paper'; };
  await run();
  expect(errors.join()).toContain('"' + name + '" has unsaved edits');
  expect(texts()).toEqual([WAS, MINE]);
});

test('says what to add to a .bib file that\'s a link, and changes the paper', async () => {
  await returned(WAS, NOW);
  writeFileSync(at('library.bib'), MINE);
  rmSync(at('refs.bib'));
  symlinkSync(at('library.bib'), at('refs.bib'));
  for (const args of [['init', '-q'], ['add', 'paper.md'], ['commit', '-q', '-m', 'As sent']]) {
    execFileSync('git', ['-C', folder, '-c', 'user.name=A', '-c', 'user.email=a@example.org', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  }
  choose = () => 'Update Paper';
  await run();
  expect(texts()).toEqual([NOW, MINE]);
  expect(lstatSync(at('refs.bib')).isSymbolicLink()).toBe(true);
  expect(warnings.at(-1)![0]).toContain('refs.bib is a link');
  expect(warnings.at(-1)![0]).toContain(CITED.trim());
  // Again, with nothing to write, so nothing to ask
  warnings.length = 0;
  await run();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toEqual([expect.stringContaining(CITED.trim())]);
});

test('gives the import\'s warnings where there\'s nothing to change', async () => {
  const text = 'Text.\n\n![Fig](gone.png)\n';
  await returned(text, text);
  await run();
  expect(notes.join()).toContain('Import found nothing in "paper.docx"');
  expect(warnings.join()).toContain('gone.png');
  expect(texts()).toEqual([text, MINE]);
});
