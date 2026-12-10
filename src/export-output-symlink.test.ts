// A workspace's settings can choose to replace an existing export without
// asking; through a symlink to a file outside the Markdown's folder and the
// workspace, export still asks, as the repository may have put the link there.
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'export-symlink-')));
const project = join(root, 'project');
mkdirSync(project);
const warnings: string[] = [];

mock.module('vscode', () => {
  const file = (fsPath: string) => ({ fsPath, scheme: 'file', path: fsPath, toString: () => 'file://' + fsPath });
  // The classes the extension's imports extend at load, as the language
  // client's, are stand-ins
  const stub: Record<string, unknown> = {
    Uri: { file, parse: (s: string) => file(s.replace(/^file:\/\//, '')) },
    FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
    workspace: {
      workspaceFolders: [{ uri: file(project) }],
      getConfiguration: () => ({ get: (key: string, fallback: unknown) => key === 'exportToWordExistingFile' ? 'replace' : fallback }),
      fs: { stat: async (uri: { fsPath: string }) => { const s = require('fs').statSync(uri.fsPath); return { type: s.isFile() ? 1 : 2 }; } },
    },
    window: { showWarningMessage: async (message: string) => { warnings.push(message); return undefined; } },
  };
  for (const name of 'CancellationError CallHierarchyIncomingCall CallHierarchyItem CallHierarchyOutgoingCall CancellationTokenSource CodeAction CodeActionKind CodeLens Color ColorInformation ColorPresentation CompletionItem CompletionList Diagnostic DiagnosticRelatedInformation Disposable DocumentHighlight DocumentLink DocumentSymbol EventEmitter FoldingRange Hover InlayHint InlayHintLabelPart InlineCompletionItem InlineCompletionList InlineValueEvaluatableExpression InlineValueText InlineValueVariableLookup LinkedEditingRanges Location MarkdownString ParameterInformation Position Range RelativePattern Selection SelectionRange SemanticTokens SemanticTokensEdit SemanticTokensEdits SemanticTokensLegend SignatureHelp SignatureInformation SnippetString SymbolInformation TabInputCustom TabInputWebview TextEdit ThemeColor TypeHierarchyItem WorkspaceEdit'.split(' ')) stub[name] = class {};
  return stub;
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(process.platform === 'win32')('exportToWordExistingFile: replace', () => {
  test('asks before writing through a symlink to a file outside the folder and the workspace', async () => {
    const { resolveDocxOutputUri } = await import('./extension');
    writeFileSync(join(root, 'outside.docx'), 'x');
    symlinkSync(join(root, 'outside.docx'), join(project, 'paper.docx'));
    const uri = { fsPath: join(project, 'paper.docx') } as never;
    expect(await resolveDocxOutputUri({ uri, basePath: join(project, 'paper') } as never)).toBeUndefined();
    expect(warnings.length).toBe(1);
  });

  test('replaces without asking through a symlink to a file inside the workspace', async () => {
    const { resolveDocxOutputUri } = await import('./extension');
    writeFileSync(join(project, 'inside.docx'), 'x');
    symlinkSync(join(project, 'inside.docx'), join(project, 'paper2.docx'));
    const uri = { fsPath: join(project, 'paper2.docx') } as never;
    warnings.length = 0;
    expect(await resolveDocxOutputUri({ uri, basePath: join(project, 'paper2') } as never)).toEqual({ uri, unlinkSymlink: false, writeThrough: true });
    expect(warnings.length).toBe(0);
  });
});
