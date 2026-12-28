import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import * as XLSX from '@e965/xlsx';
import JSZip from 'jszip';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, type MessageConnection } from 'vscode-languageserver/node';

// The files the language server reads for values and embedded workbooks, and
// how often it opens and parses each, which a preload logs, however many
// documents show them
const dir = mkdtempSync(join(tmpdir(), 'values-shared-')), log = join(dir, 'log.txt');
const uriOf = (name: string) => pathToFileURL(join(dir, name)).href;
const problems = new Map<string, string[]>();
let server: ChildProcess;
let connection: MessageConnection;

beforeAll(async () => {
  const preload = join(dir, 'preload.cjs');
  writeFileSync(preload, `const fs = require('fs'), { openSync, appendFileSync } = fs, { decode } = TextDecoder.prototype;
const note = line => appendFileSync(${JSON.stringify(log)}, line + '\\n');
fs.openSync = function (file, ...rest) { note('open ' + require('path').basename(String(file))); return openSync.call(this, file, ...rest); };
TextDecoder.prototype.decode = function (...bytes) { const text = decode.apply(this, bytes); if (text.startsWith('{"results"')) note('parse'); return text; };`);
  server = spawn(process.execPath, ['--preload', preload, join(import.meta.dir, 'server.ts'), '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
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
beforeEach(() => writeFileSync(log, ''));

const opened = new Map<string, string>();
const open = (name: string, text: string) => {
  opened.set(name, text);
  return connection.sendNotification('textDocument/didOpen', { textDocument: { uri: uriOf(name), languageId: 'markdown', version: 1, text } });
};
const close = (name: string) => connection.sendNotification('textDocument/didClose', { textDocument: { uri: uriOf(name) } });
let version = 1;
const change = (name: string, text: string) => connection.sendNotification('textDocument/didChange', { textDocument: { uri: uriOf(name), version: ++version }, contentChanges: [{ text }] });
const changed = (name: string) => connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(name), type: 2 }] });
/** How often a line was logged since the test started */
const logged = (line: string) => readFileSync(log, 'utf8').split('\n').filter(other => other === line).length;
/** The value on line 5, as a hover shows it */
async function shown(name: string): Promise<string> {
  const hover = await connection.sendRequest<{ contents: { value: string } } | null>('textDocument/hover', { textDocument: { uri: uriOf(name) }, position: { line: 4, character: 6 } });
  return hover?.contents.value.split('\n')[0] ?? '';
}
async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400 && !await check(); i++) await Bun.sleep(25);
  expect(await check()).toBe(true);
}
const results = (n: number) => '{"results": {"n": ' + n + '}}\n';
const section = '---\nvalues: paper.md\n---\n\n{{< var results.n >}}\n';
const sections = Array.from({ length: 6 }, (_, i) => 's' + i + '.md');

test('reads and parses a paper\'s results once for all its open sections, and again once they change', async () => {
  writeFileSync(join(dir, 'm.json'), results(1));
  writeFileSync(join(dir, 'paper.md'), '---\nvalues: m.json\n---\n');
  for (const name of sections) await open(name, section);
  for (const name of sections) expect(await shown(name)).toBe('**1**');
  expect([logged('open m.json'), logged('parse')]).toEqual([1, 1]);
  writeFileSync(join(dir, 'm.json'), results(2));
  await changed('m.json');
  for (const name of sections) await until(async () => await shown(name) === '**2**');
  expect([logged('open m.json'), logged('parse')]).toEqual([2, 2]);
  // With no word of it, as of a file outside the workspace
  writeFileSync(join(dir, 'm.json'), results(3));
  const later = new Date(Date.now() + 5000);
  utimesSync(join(dir, 'm.json'), later, later);
  for (const name of sections) expect(await shown(name)).toBe('**3**');
  expect([logged('open m.json'), logged('parse')]).toEqual([3, 3]);
  // Another paper's with it, and one that lists it itself, parsed once more
  // for neither
  writeFileSync(join(dir, 'other.md'), '---\nvalues: m.json digits=1\n---\n');
  await open('o.md', section.replace('paper.md', 'other.md'));
  await open('own.md', section.replace('paper.md', 'm.json digits=2'));
  expect([await shown('o.md'), await shown('own.md')]).toEqual(['**3\\.0**', '**3\\.00**']);
  expect([logged('open m.json'), logged('parse')]).toEqual([3, 3]);
  await close('o.md');
  await close('own.md');
}, 60_000);

test('reads a file written with its old time again, for a document opened since', async () => {
  const { mtime } = statSync(join(dir, 'm.json'));
  writeFileSync(join(dir, 'm.json'), results(4));
  utimesSync(join(dir, 'm.json'), mtime, mtime);
  await open('late.md', section);
  expect(await shown('late.md')).toBe('**4**');
  await close('late.md');
}, 60_000);

test('says a file that isn\'t there, or whose folder isn\'t one, couldn\'t be read', async () => {
  for (const file of ['gone.json', 'm.json/in.json']) {
    await open('gone.md', '---\nvalues: ' + file + '\n---\n\n{{< var results.n >}}\n');
    await until(() => !!problems.get(uriOf('gone.md'))?.includes('Values file ' + file + ' couldn\'t be read.'));
    await close('gone.md');
    problems.delete(uriOf('gone.md'));
  }
}, 60_000);

test('keeps results while one of the documents that show them is open, and no longer', async () => {
  await changed('m.json');
  for (const name of sections) await until(async () => await shown(name) === '**4**');
  writeFileSync(log, '');
  for (const name of sections.slice(1)) await close(name);
  await open('s1.md', section);
  expect(await shown('s1.md')).toBe('**4**');
  expect(logged('open m.json')).toBe(0);
  for (const name of sections.slice(0, 2)) await close(name);
  await open('s2.md', section);
  expect(await shown('s2.md')).toBe('**4**');
  expect([logged('open m.json'), logged('parse')]).toEqual([1, 1]);
  await close('s2.md');
}, 60_000);

test('reads an embedded workbook\'s sheets\' names once as its document is edited, and again once it changes', async () => {
  const book = (sheet: string) => {
    const made = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(made, XLSX.utils.aoa_to_sheet([['a', 1]]), sheet);
    writeFileSync(join(dir, 'book.xlsx'), XLSX.write(made, { type: 'buffer', bookType: 'xlsx' }));
  };
  const text = '<!-- embed: book.xlsx sheet=Results -->\n';
  const missing = 'Sheet "Results" not found in workbook';
  /** The document's problems, once it's checked */
  const checked = async (name: string, change: () => Promise<void>) => {
    problems.delete(uriOf(name));
    await change();
    await until(() => problems.has(uriOf(name)));
    await Bun.sleep(400);
    return problems.get(uriOf(name));
  };
  book('Results');
  expect(await checked('e.md', () => open('e.md', text))).toEqual([]);
  for (const more of ['a', 'ab', 'abc']) expect(await checked('e.md', () => change('e.md', text + '\n' + more + '\n'))).toEqual([]);
  expect(await checked('f.md', () => open('f.md', text))).toEqual([]);
  expect(logged('open book.xlsx')).toBe(1);
  book('Others');
  expect(await checked('e.md', () => change('e.md', text + '\nd\n'))).toEqual([missing]);
  expect(await checked('f.md', () => change('f.md', text + '\nd\n'))).toEqual([missing]);
  expect(logged('open book.xlsx')).toBe(2);
}, 60_000);

test('charges a workbook whose names it kept to what a document may read, as one read', async () => {
  // Each 60 MB once inflated, of the 128 a document may read
  const made = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(made, XLSX.utils.aoa_to_sheet([['a', 1]]), 'Results');
  const zip = await JSZip.loadAsync(XLSX.write(made, { type: 'buffer', bookType: 'xlsx' }));
  zip.file('xl/media/pad.bin', new Uint8Array(60 * 2 ** 20));
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const books = ['x', 'y', 'z'].map(name => name + '.xlsx');
  for (const name of books) writeFileSync(join(dir, name), bytes);
  const text = books.map(name => '<!-- embed: ' + name + ' sheet=Results -->\n').join('\n');
  const tooMuch = 'Not checked: the document\u2019s embeds would read more than 128 MB';
  const settled = async () => { await until(() => !!problems.get(uriOf('g.md'))?.length); return problems.get(uriOf('g.md')); };
  await open('g.md', text);
  expect(await settled()).toEqual([tooMuch]);
  problems.delete(uriOf('g.md'));
  await change('g.md', text + '\nMore.\n');
  expect(await settled()).toEqual([tooMuch]);
  expect([logged('open x.xlsx'), logged('open y.xlsx')]).toEqual([1, 1]);
  // Though another document keeps the last one's
  await open('h.md', '<!-- embed: z.xlsx sheet=Results -->\n');
  await until(() => problems.get(uriOf('h.md'))?.length === 0 && logged('open z.xlsx') > 0);
  await Bun.sleep(400);
  problems.delete(uriOf('g.md'));
  await change('g.md', text + '\nMore still.\n');
  expect(await settled()).toEqual([tooMuch]);
}, 60_000);
