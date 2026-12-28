// Export to Markdown, as the extension runs it, over a .bib file the .docx
// names but no .md beside it does.
import { afterAll, expect, mock, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'import-bib-')));
const at = (name: string) => join(folder, name);
const file = (fsPath: string) => ({ scheme: 'file', fsPath, path: fsPath, toString: () => 'file://' + fsPath });
const commands = new Map<string, (uri: unknown) => Promise<void>>();
const errors: string[] = [];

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
      showWarningMessage: async () => 'Replace', showErrorMessage: async (message: string) => { errors.push(message); },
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

// Which wrote over it, as only the .bib named as the .docx is was read
test.each([['and no paper.bib', undefined], ['and a paper.bib', '@misc{other, title = {Other}}\n']])('merges into the .bib file the document names, with no paper.md %s', async (_name, beside) => {
  const { activate } = await import('./extension');
  const { convertMdToDocx } = await import('./md-to-docx');
  if (commands.size === 0) {
    activate({ subscriptions: [], globalStorageUri: file(at('storage')), workspaceState: { get() {} }, extension: { id: 'x.y' }, asAbsolutePath: (path: string) => path } as never);
  }
  const cited = '@misc{cited, title = {Cited}}\n';
  const { docx } = await convertMdToDocx('---\nbibliography: refs.bib\n---\n\nText [@cited].\n', { bibtex: cited });
  writeFileSync(at('paper.docx'), docx);
  rmSync(at('paper.md'), { force: true });
  if (beside) writeFileSync(at('paper.bib'), beside);
  // With a byte order mark, which stays
  const refs = '\uFEFF% mine\n@misc{mine, title = {Mine}}\n';
  writeFileSync(at('refs.bib'), refs);
  await commands.get('manuscript-markdown.convertDocx')!(file(at('paper.docx')));
  expect(errors).toEqual([]);
  expect(readFileSync(at('refs.bib'), 'utf8')).toBe(refs + '\n' + cited);
  if (beside) expect(readFileSync(at('paper.bib'), 'utf8')).toBe(beside);
});
