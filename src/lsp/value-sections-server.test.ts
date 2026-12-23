import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, type MessageConnection } from 'vscode-languageserver/node';

// A section's values in the language server, by the paper it names, open or
// not, and by its own settings, which an open paper's may differ from
const dir = mkdtempSync(join(tmpdir(), 'section-server-'));
const uriOf = (name: string) => pathToFileURL(join(dir, name)).href;
const problems = new Map<string, string[]>();
let server: ChildProcess;
let connection: MessageConnection;

beforeAll(async () => {
  writeFileSync(join(dir, 'm.csv'), 'term,estimate\nr,0.2149\n');
  writeFileSync(join(dir, 'paper.md'), '---\nvalues: m.csv digits=1\n---\n\n<!-- include: s.md -->\n');
  server = spawn(process.execPath, [join(import.meta.dir, 'server.ts'), '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
  connection = createMessageConnection(new StreamMessageReader(server.stdout!), new StreamMessageWriter(server.stdin!));
  connection.onNotification('textDocument/publishDiagnostics', (params: { uri: string; diagnostics: { message: string }[] }) => { problems.set(params.uri, params.diagnostics.map(d => d.message)); });
  connection.listen();
  await connection.sendRequest('initialize', { processId: null, rootUri: null, capabilities: {} });
  await connection.sendNotification('initialized', {});
});
afterAll(() => {
  connection.dispose();
  server.kill();
  rmSync(dir, { recursive: true, force: true });
});

const open = (name: string, text: string) => connection.sendNotification('textDocument/didOpen', { textDocument: { uri: uriOf(name), languageId: 'markdown', version: 1, text } });
const change = (name: string, text: string, version: number) => connection.sendNotification('textDocument/didChange', { textDocument: { uri: uriOf(name), version }, contentChanges: [{ text }] });
async function shown(name: string, line: number): Promise<string> {
  const hover = await connection.sendRequest<{ contents: { value: string } } | null>('textDocument/hover', { textDocument: { uri: uriOf(name) }, position: { line, character: 6 } });
  return hover?.contents.value.split('\n')[0] ?? '';
}
/** Whether `check` holds within ten seconds */
async function until(check: () => boolean | Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return true;
    await Bun.sleep(50);
  }
  return false;
}

test('shows a section\'s values by the paper it names, as that is on disk or in the editor', async () => {
  await open('s.md', '---\nvalues: paper.md\n---\n\n{{< var r.estimate >}}\n');
  expect(await until(async () => await shown('s.md', 4) === '**0\\.2**')).toBe(true);
  writeFileSync(join(dir, 'paper.md'), '---\nvalues: m.csv digits=3\n---\n\n<!-- include: s.md -->\n');
  await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf('paper.md'), type: 2 }] });
  expect(await until(async () => await shown('s.md', 4) === '**0\\.215**')).toBe(true);
  // Unsaved
  await open('paper.md', '---\nvalues: m.csv digits=2\n---\n\n<!-- include: s.md -->\n');
  expect(await until(async () => await shown('s.md', 4) === '**0\\.21**')).toBe(true);
  expect(problems.get(uriOf('s.md'))).toEqual([]);
}, 60_000);

test('flags a section whose own settings show a value otherwise than the open paper', async () => {
  await change('s.md', '---\nvalues: m.csv digits=1\n---\n\n{{< var r.estimate >}}\n', 2);
  const message = '1 value here shows otherwise in paper.md, whose settings are used: {{< var r.estimate >}} (line 5) shows 0.21, and 0.2 with this file\'s own. Write values: paper.md to use the paper\'s.';
  expect(await until(() => problems.get(uriOf('s.md'))?.[0] === message)).toBe(true);
  // Cleared once the paper is changed to show the same
  await change('paper.md', '---\nvalues: m.csv digits=1\n---\n\n<!-- include: s.md -->\n', 2);
  expect(await until(() => problems.get(uriOf('s.md'))?.length === 0)).toBe(true);
}, 60_000);

// Before the tests below make the folder a Quarto project
test('compares a section with its paper when a file listing no values includes that paper', async () => {
  writeFileSync(join(dir, 'low.md'), '---\nvalues: m.csv digits=1\n---\n\n{{< var r.estimate >}}\n');
  writeFileSync(join(dir, 'mid.md'), '---\nvalues: m.csv digits=3\n---\n\n<!-- include: low.md -->\n');
  await open('binder.md', '<!-- include: mid.md -->\n');
  await open('mid.md', '---\nvalues: m.csv digits=3\n---\n\n<!-- include: low.md -->\n');
  await open('low.md', '---\nvalues: m.csv digits=1\n---\n\n{{< var r.estimate >}}\n');
  expect(await until(() => !!problems.get(uriOf('low.md'))?.[0]?.includes('otherwise in mid.md'))).toBe(true);
}, 60_000);

test('looks for the paper\'s _variables.yml once a var is typed in the section', async () => {
  writeFileSync(join(dir, '_quarto.yml'), '');
  writeFileSync(join(dir, '_variables.yml'), 'n: 12\n');
  writeFileSync(join(dir, 'book.md'), '---\nvalue-digits: 1\n---\n');
  await open('q.md', '---\nvalues: book.md\n---\n\nText.\n');
  expect(await until(() => problems.get(uriOf('q.md'))?.length === 0)).toBe(true);
  await change('q.md', '---\nvalues: book.md\n---\n\n{{< var n >}}\n', 2);
  expect(await until(async () => await shown('q.md', 4) === '**12\\.0**')).toBe(true);
  expect(problems.get(uriOf('q.md'))).toEqual([]);
}, 60_000);

test('compares a nested section with the paper alone, and follows a paper that doesn\'t include it', async () => {
  const values = (digits: number) => '---\nvalues: m.csv digits=' + digits + '\n---\n\n';
  writeFileSync(join(dir, 'x.csv'), 'k,v\nw,1.5\n');
  writeFileSync(join(dir, 'inner.md'), values(1) + '{{< var r.estimate >}}\n');
  writeFileSync(join(dir, 'outer.md'), values(3) + '{{< var r.estimate >}}\n\n<!-- include: inner.md -->\n');
  await open('top.md', values(1) + '<!-- include: outer.md -->\n');
  await open('outer.md', values(3) + '{{< var r.estimate >}}\n\n<!-- include: inner.md -->\n');
  await open('inner.md', values(1) + '{{< var r.estimate >}}\n');
  expect(await until(() => !!problems.get(uriOf('outer.md'))?.[0]?.includes('otherwise in top.md'))).toBe(true);
  expect(await until(() => problems.get(uriOf('inner.md'))?.length === 0)).toBe(true);

  await open('letter.md', '---\nvalues: top.md\n---\n\n{{< var w >}}\n');
  expect(await until(() => !!problems.get(uriOf('letter.md'))?.[0]?.includes('`w` isn\'t in any file'))).toBe(true);
  await change('top.md', '---\nvalues: [m.csv digits=1, x.csv prefix=x, x.csv]\n---\n\n<!-- include: outer.md -->\n', 2);
  expect(await until(() => !problems.get(uriOf('letter.md'))?.some(message => message.includes('isn\'t in any file')))).toBe(true);
}, 60_000);

test('keeps a paper\'s own warnings when only its sections use _variables.yml', async () => {
  writeFileSync(join(dir, 'var.md'), '{{< var n >}}\n');
  await open('quarto.md', '---\nvalue-digits: x\n---\n\n<!-- include: var.md -->\n');
  expect(await until(() => !!problems.get(uriOf('quarto.md'))?.[0]?.includes('value-digits must be'))).toBe(true);
  // Which aren't the section's
  await open('var.md', '{{< var n >}}\n');
  expect(await until(() => problems.get(uriOf('var.md'))?.length === 0)).toBe(true);
}, 60_000);

test('checks the sections of a file that names a paper as that paper is edited', async () => {
  writeFileSync(join(dir, 'part.md'), '{{< var w >}}\n');
  await open('lead.md', '---\nvalues: m.csv\n---\n');
  await open('sup.md', '---\nvalues: lead.md\n---\n\n<!-- include: part.md -->\n');
  await open('part.md', '{{< var w >}}\n');
  expect(await until(() => !!problems.get(uriOf('part.md'))?.[0]?.includes('isn\'t in any file'))).toBe(true);
  await change('lead.md', '---\nvalues: x.csv\n---\n', 2);
  expect(await until(() => problems.get(uriOf('part.md'))?.length === 0)).toBe(true);
  await change('lead.md', '---\nvalues: m.csv\n---\n', 3);
  expect(await until(() => problems.get(uriOf('part.md'))?.length === 1)).toBe(true);
}, 60_000);

test('offers a fix to a paper\'s format in the paper, not in its section', async () => {
  const fixes = (name: string, line: number) => connection.sendRequest<{ title: string }[]>('textDocument/codeAction', { textDocument: { uri: uriOf(name) }, range: { start: { line, character: 0 }, end: { line, character: 1 } }, context: { diagnostics: [] } });
  writeFileSync(join(dir, 'titled.md'), '---\ntitle: S\nauthor: Me\nlang: en\n---\n\n{{< var n >}}\n');
  await open('formats.md', '---\nvalue-format-est: "{estimate}"\nvalue-format-b: {estimate} [{lo}]\n---\n\n<!-- include: titled.md -->\n');
  await open('titled.md', '---\ntitle: S\nauthor: Me\nlang: en\n---\n\n{{< var n >}}\n');
  expect(await until(() => !!problems.get(uriOf('formats.md'))?.length)).toBe(true);
  expect(await until(() => problems.get(uriOf('titled.md'))?.length === 0)).toBe(true);
  expect((await fixes('formats.md', 2)).map(fix => fix.title)).toEqual(['Quote the value template']);
  expect(await fixes('titled.md', 2)).toEqual([]);
}, 60_000);

test('compares a section with an outer paper that uses _variables.yml', async () => {
  mkdirSync(join(dir, 'q'));
  const texts = {
    '_quarto.yml': '', '_variables.yml': 'r:\n  estimate: 0.2149\n', 'm.csv': 'term,estimate\nr,0.2149\n',
    'low.md': '---\nvalues: m.csv digits=1\n---\n\n{{< var r.estimate >}}\n',
    'mid.md': '---\nvalues: m.csv digits=3\n---\n\n<!-- include: low.md -->\n',
    'binder.md': '---\nvalue-digits: 3\n---\n\n<!-- include: mid.md -->\n',
  };
  for (const [name, text] of Object.entries(texts)) writeFileSync(join(dir, 'q', name), text);
  for (const name of ['binder.md', 'mid.md', 'low.md'] as const) await open('q/' + name, texts[name]);
  expect(await until(() => !!problems.get(uriOf('q/low.md'))?.some(message => message.includes('otherwise in binder.md')))).toBe(true);
  expect(problems.get(uriOf('q/low.md'))).toHaveLength(1);
}, 60_000);
