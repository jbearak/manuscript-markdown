// Export to Markdown, as the extension runs it, over a .bib file the .docx
// names but no .md beside it does, and over a paper with sections.
import { afterAll, expect, mock, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'import-bib-')));
const at = (name: string) => join(folder, name);
const file = (fsPath: string) => ({ scheme: 'file', fsPath, path: fsPath, toString: () => 'file://' + fsPath });
const commands = new Map<string, (uri: unknown) => Promise<void>>();
const errors: string[] = [];
const dialogs: string[] = [];
/** What the user picks in each dialog, and in the one to save a file */
let choice: string | undefined | (() => string) = 'Replace';
let saveAs = 'other.md';

mock.module('vscode', () => {
  const nothing = { dispose() {} };
  const known: Record<string, Record<string, unknown>> = {
    workspace: {
      workspaceFolders: [{ uri: file(folder), name: 'paper', index: 0 }], textDocuments: [], isTrusted: true, findFiles: async () => [],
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
      showWarningMessage: async (message: string) => { dialogs.push(message); return typeof choice === 'function' ? choice() : choice; }, showSaveDialog: async () => file(at(saveAs)), showErrorMessage: async (message: string) => { errors.push(message); },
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
  errors.length = dialogs.length = 0;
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

const INTRO = '---\nstatus: draft\n---\n\nWe counted bees.\n';
const PAPER = '---\nbibliography: refs.bib\n---\n\nText [@cited].\n\n<!-- include: intro.md -->\n';
/** A paper with a section, which a coauthor changed in the .docx and the
 *  author has since here, with another .bib file named */
const returned = async () => {
  await start();
  const { convertMdToDocx } = await import('./md-to-docx');
  const { docx } = await convertMdToDocx(PAPER, {
    bibtex: '@misc{cited, title = {Cited}}\n', documentPath: at('paper.md'), sourceDir: folder,
    embedResolver: { resolveRelative: (_from: string, name: string) => at(name), readFile: () => new TextEncoder().encode(INTRO.replace('counted', 'watched')) },
  });
  for (const name of ['paper.bib', 'other.md', 'intro.imported.md']) rmSync(at(name), { force: true });
  writeFileSync(at('paper.docx'), docx);
  writeFileSync(at('refs.bib'), '@misc{mine, title = {Mine}}\n');
  writeFileSync(at('other.bib'), '@misc{unread, title = {Unread}}\n');
  writeFileSync(at('paper.md'), PAPER.replace('refs.bib', 'other.bib') + '\nMore since.\n');
  writeFileSync(at('intro.md'), INTRO + '\nMore since.\n');
};
const text = (name: string) => readFileSync(at(name), 'utf8');

test('replaces a paper and its sections with what the Word file has, and reads neither', async () => {
  await returned();
  choice = 'Replace';
  await run();
  expect(errors).toEqual([]);
  expect(dialogs[0]).toContain('Replacing also overwrites its section "intro.md".');
  expect([text('paper.md'), text('intro.md')]).toEqual([PAPER, INTRO.replace('counted', 'watched')]);
  expect(existsSync(at('intro.imported.md'))).toBe(false);
  expect(text('refs.bib')).toBe('@misc{mine, title = {Mine}}\n\n@misc{cited, title = {Cited}}\n');
  expect(text('other.bib')).toBe('@misc{unread, title = {Unread}}\n');
});

test('reads no .bib file but the one the Word file names, where there is one', async () => {
  await returned();
  const unused = Buffer.from('% Biblioth\xE8que\n', 'latin1');
  writeFileSync(at('paper.bib'), unused);
  choice = 'Replace';
  await run();
  expect(errors).toEqual([]);
  expect(text('refs.bib')).toContain('cited');
  expect(readFileSync(at('paper.bib')).equals(unused)).toBe(true);
});

test('leaves a paper\'s sections where the user cancels or picks another name', async () => {
  await returned();
  const before = [text('paper.md'), text('intro.md')];
  choice = undefined;
  await run();
  expect([text('paper.md'), text('intro.md'), existsSync(at('intro.imported.md'))]).toEqual([...before, false]);
  // New Name, then Replace for the .bib file, which import adds to
  dialogs.length = 0;
  choice = () => dialogs.length === 1 ? 'New Name' : 'Replace';
  await run();
  expect(errors).toEqual([]);
  expect([text('paper.md'), text('intro.md')]).toEqual(before);
  expect(text('other.md')).toBe(PAPER.replace('intro.md', 'intro.imported.md'));
  expect(text('intro.imported.md')).toBe(INTRO.replace('counted', 'watched'));
});
