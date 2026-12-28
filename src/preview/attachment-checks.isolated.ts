// The extension's preview looks for the files a .bib entry attaches in the
// background, and refreshes once if any isn't there (see attachment-checks.ts).
import { afterAll, expect, mock, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import MarkdownIt from 'markdown-it';

const dir = fs.mkdtempSync(join(tmpdir(), 'attachment-preview-'));
const commands: string[] = [];

/** Stands for whatever activation reads, calls or makes that isn't below */
function anything(own: Record<string, unknown> = {}): never {
  return new Proxy(function () {}, {
    get: (_target, key) => key in own ? own[key as string]
      : key === 'then' ? undefined
      : key === Symbol.toPrimitive ? () => ''
      : key === Symbol.iterator ? function* () {}
      : anything(),
    construct: () => anything(),
    apply: () => anything(),
  }) as never;
}

mock.module('vscode', () => {
  const file = (fsPath: string) => ({ fsPath, scheme: 'file', path: fsPath, toString: () => 'file://' + fsPath });
  const stub: Record<string, unknown> = {
    Uri: anything({ file, joinPath: (uri: { fsPath: string }, ...parts: string[]) => file(join(uri.fsPath, ...parts)) }),
    commands: anything({ executeCommand: async (command: string) => { commands.push(command); } }),
    workspace: anything({
      textDocuments: [], workspaceFolders: undefined,
      getConfiguration: () => ({ get: (key: string, fallback: unknown) => key === 'enableCitekeyLanguageServer' ? false : fallback, inspect: () => undefined, update: async () => {} }),
    }),
    window: anything({ activeTextEditor: undefined, visibleTextEditors: [] }),
    env: anything({ uriScheme: 'vscode' }),
    extensions: anything(), languages: anything(), l10n: anything(),
  };
  for (const name of 'CancellationError CallHierarchyIncomingCall CallHierarchyItem CallHierarchyOutgoingCall CancellationTokenSource CodeAction CodeActionKind CodeLens Color ColorInformation ColorPresentation CompletionItem CompletionList Diagnostic DiagnosticRelatedInformation Disposable DocumentHighlight DocumentLink DocumentSymbol EndOfLine EventEmitter FoldingRange Hover InlayHint InlayHintLabelPart InlineCompletionItem InlineCompletionList InlineValueEvaluatableExpression InlineValueText InlineValueVariableLookup LinkedEditingRanges Location MarkdownString OverviewRulerLane ParameterInformation Position Range RelativePattern Selection SelectionRange SemanticTokens SemanticTokensEdit SemanticTokensEdits SemanticTokensLegend SignatureHelp SignatureInformation SnippetString StatusBarAlignment SymbolInformation TabInputCustom TabInputText TabInputWebview TextEdit ThemeColor TypeHierarchyItem WorkspaceEdit'.split(' ')) stub[name] = anything();
  return stub;
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a render waits for no attached file, and one that is missing refreshes the preview once', async () => {
  const doc = join(dir, 'paper.md');
  const source = 'See [@here] and [@gone].\n';
  fs.writeFileSync(join(dir, 'here.pdf'), '%PDF-1.4');
  fs.writeFileSync(join(dir, 'paper.bib'), ['here', 'gone'].map(key => '@misc{' + key + ', title={T}, year={2020}, file={Paper:' + key + '.pdf:application/pdf}}').join('\n'));
  const { activate } = await import('../extension');
  const context = { subscriptions: [], extension: { id: 'jbearak.manuscript-markdown' }, globalStorageUri: { fsPath: dir }, workspaceState: { get: () => undefined } };
  const md = activate(anything(context)).extendMarkdownIt(new MarkdownIt({ html: true }) as never) as unknown as MarkdownIt & { manuscriptDocumentPath?: string };
  md.manuscriptDocumentPath = doc;
  const refreshes = () => commands.filter(command => command === 'markdown.preview.refresh').length;
  const exists = spyOn(fs, 'existsSync');
  const waited = () => exists.mock.calls.filter(([path]) => String(path).endsWith('.pdf')).length;
  const earlier = refreshes();

  expect(md.render(source, {})).not.toContain('not found');
  const deadline = performance.now() + 5_000;
  while (refreshes() === earlier && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  const html = md.render(source, {});
  expect(html.match(/>Open file</g)).toHaveLength(1);
  expect(html.match(/not found/g)).toHaveLength(1);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(refreshes()).toBe(earlier + 1);
  expect(waited()).toBe(0);
});
