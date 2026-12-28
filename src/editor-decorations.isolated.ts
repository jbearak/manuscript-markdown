// What the extension sends VS Code of an editor's colors as it's typed in:
// that it tells SentDecorations of every edit and update as it should
import { expect, mock, test } from 'bun:test';

type Listener = (event: unknown) => unknown;
const listeners: Record<string, Listener[]> = {};
const fire = (name: string, event: unknown) => listeners[name].forEach(listener => listener(event));
const disposable = { dispose() {} };
class Position { constructor(readonly line: number, readonly character: number) {} }
class Range { constructor(readonly start: Position, readonly end: Position) {} }
const file = (fsPath: string) => ({ fsPath, scheme: 'file', path: fsPath, toString: () => 'file://' + fsPath });
let types = 0;

/** A part of VS Code's API: what's given, each event, and for the rest a
 *  function that returns something to dispose of */
const part = (given: Record<string, unknown> = {}) => new Proxy(given, {
  get: (target, name: string) => name in target ? target[name]
    : /^on[DW]/.test(name) ? (listener: Listener) => { (listeners[name] ??= []).push(listener); return disposable; }
    : () => disposable,
});
const window = part({
  activeTextEditor: undefined, visibleTextEditors: [], tabGroups: part({ all: [] }),
  createTextEditorDecorationType: () => ({ key: ++types, ...disposable }),
  createStatusBarItem: () => ({ show() {}, hide() {}, ...disposable }),
});
mock.module('vscode', () => {
  const stub: Record<string, unknown> = {
    Position, Range, window, Uri: { file, parse: file }, env: part(), languages: part(), extensions: part({ getExtension: () => undefined }),
    commands: part({ executeCommand: async () => undefined }), StatusBarAlignment: {}, ConfigurationTarget: {}, FileType: {},
    workspace: part({
      textDocuments: [], getWorkspaceFolder: () => undefined, createFileSystemWatcher: () => part(),
      getConfiguration: () => ({ get: (key: string, fallback: unknown) => key.endsWith('enableCitekeyLanguageServer') ? false : fallback, inspect: () => undefined }),
    }),
  };
  for (const name of 'CancellationError CallHierarchyIncomingCall CallHierarchyItem CallHierarchyOutgoingCall CancellationTokenSource CodeAction CodeActionKind CodeLens Color ColorInformation ColorPresentation CompletionItem CompletionList Diagnostic DiagnosticRelatedInformation Disposable DocumentHighlight DocumentLink DocumentSymbol EventEmitter FoldingRange Hover InlayHint InlayHintLabelPart InlineCompletionItem InlineCompletionList InlineValueEvaluatableExpression InlineValueText InlineValueVariableLookup LinkedEditingRanges Location MarkdownString ParameterInformation RelativePattern Selection SelectionRange SemanticTokens SemanticTokensEdit SemanticTokensEdits SemanticTokensLegend SignatureHelp SignatureInformation SnippetString SymbolInformation TabInputCustom TabInputWebview TextEdit ThemeColor TypeHierarchyItem WorkspaceEdit'.split(' ')) stub[name] = class {};
  return stub;
});

const paper = 'Words {++added++} and {--gone--} {==this==}{>>a note<<} ==hl==.\n\n'.repeat(30);
const document = {
  text: paper, uri: file('/x/paper.md'), fileName: '/x/paper.md', languageId: 'markdown', eol: 1, version: 1, lineCount: 1,
  getText() { return this.text; },
  positionAt(offset: number) { const lines = this.text.slice(0, offset).split('\n'); return new Position(lines.length - 1, lines.at(-1)!.length); },
  offsetAt({ line, character }: Position) { return this.text.split('\n').slice(0, line).join('\n').length + (line ? 1 : 0) + character; },
  lineAt(line: number) { return { text: this.text.split('\n')[line] }; },
};
const editor = (of = document) => {
  const at = new Position(0, 0), selection = { active: at, anchor: at, start: at, end: at, isEmpty: true };
  return { document: of, selection, selections: [selection], sent: 0, setDecorations(_: unknown, ranges: unknown[]) { if (ranges.length) this.sent++; } };
};
const type = (rangeOffset: number, text: string) => {
  document.text = document.text.slice(0, rangeOffset) + text + document.text.slice(rangeOffset);
  fire('onDidChangeTextDocument', { document, contentChanges: [{ rangeOffset, rangeLength: 0, text }] });
};
const show = (shown: ReturnType<typeof editor>) => { window.activeTextEditor = shown; fire('onDidChangeActiveTextEditor', shown); };

// The timers of a pause in typing, run by hand
const { setTimeout: start, clearTimeout: stop } = globalThis, due = new Map<unknown, () => void>();
globalThis.setTimeout = ((then: () => void, ms: number) => { if (ms !== 150) return start(then, ms); const timer = {}; due.set(timer, then); return timer; }) as never;
globalThis.clearTimeout = ((timer: never) => { if (!due.delete(timer)) stop(timer); }) as never;
/** What each editor is sent in a pause, or was before it */
const pause = async (...editors: Array<ReturnType<typeof editor>>) => {
  for (const [timer, then] of [...due]) { due.delete(timer); then(); }
  await Bun.sleep(0);
  return editors.map(each => { const { sent } = each; each.sent = 0; return sent; });
};

test('typing sends only the colors that VS Code does not have in place', async () => {
  const { activate } = await import('./extension');
  activate({ subscriptions: [], globalStorageUri: file('/x/storage'), workspaceState: { get: () => undefined }, extension: { id: 'x.y' } } as never);
  const first = editor(), second = editor();
  show(first);
  const [all] = await pause(first);
  expect(all).toBeGreaterThan(6);
  type(2, 'a');
  type(3, '; ');
  type(document.text.indexOf('dded'), ' ');
  expect(due.size).toBe(1);
  expect(await pause(first)).toEqual([0]);
  type(document.text.indexOf('++}'), 'a');
  expect(await pause(first)).toEqual([2]);
  // The same document in a second editor, then the first again
  show(second);
  expect(await pause(first, second)).toEqual([0, all]);
  type(2, 'a');
  expect(await pause(first, second)).toEqual([0, 0]);
  show(first);
  expect(await pause(first, second)).toEqual([all, 0]);
  // Not before VS Code has the last (its answer comes in the pause)
  type(document.text.indexOf('++}'), 'a');
  for (const [timer, then] of [...due]) { due.delete(timer); then(); }
  type(document.text.indexOf('++}'), 'a');
  for (const [timer, then] of [...due]) { due.delete(timer); then(); }
  expect([first.sent, due.size]).toEqual([2, 1]);
  await Bun.sleep(0);
  expect(await pause(first)).toEqual([4]);
  // Another paper beside it, typed in while the first's last colors wait for VS Code's answer
  const other = { ...document, uri: file('/x/beside.md'), fileName: '/x/beside.md' }, beside = editor(other);
  type(document.text.indexOf('++}'), 'a');
  show(beside);
  for (const [timer, then] of [...due]) { due.delete(timer); then(); }
  expect([first.sent, beside.sent, due.size]).toEqual([0, all, 1]);
  fire('onDidChangeTextDocument', { document: other, contentChanges: [{ rangeOffset: 2, rangeLength: 0, text: 'a' }] });
  expect([first.sent, due.size]).toEqual([all, 1]);
  // Not the same paper in another editor, which nothing would color again after the next edit
  await pause(first, beside);
  show(first);
  await pause(first, beside);
  type(document.text.indexOf('++}'), 'a');
  show(second);
  second.sent = 0;
  type(document.text.indexOf('++}'), 'a');
  expect([first.sent, due.size]).toEqual([0, 1]);
});
