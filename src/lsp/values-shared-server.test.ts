import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import * as XLSX from '@e965/xlsx';
import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, type MessageConnection } from 'vscode-languageserver/node';
import { createEmbedFileCache } from '../embed-file-cache';
import { convertMdToHtml } from '../html-export';
import { convertMdToDocx } from '../md-to-docx';
import { manuscriptMarkdownPlugin } from '../preview/manuscript-markdown-plugin';

// The files the language server reads for values and embedded workbooks, and
// how often it opens and parses each, which a preload logs, however many
// documents show them. The preload also gives a file named coarse the times
// of a drive that keeps only the second it was written in, and puts
// new.yml in the place of a race folder's _variables.yml once that's first read.
const dir = mkdtempSync(join(tmpdir(), 'values-shared-')), log = join(dir, 'log.txt');
const uriOf = (name: string) => pathToFileURL(join(dir, name)).href;
const problems = new Map<string, string[]>();
const lines = new Map<string, number[]>();
let server: ChildProcess;
let connection: MessageConnection;

beforeAll(async () => {
  const preload = join(dir, 'preload.cjs');
  writeFileSync(preload, `const fs = require('fs'), { openSync, readSync, statSync, appendFileSync, renameSync } = fs, { stat } = fs.promises, { decode } = TextDecoder.prototype;
const note = line => appendFileSync(${JSON.stringify(log)}, line + '\\n');
let racing; const raced = new Set();
fs.openSync = function (file, ...rest) { note('open ' + require('path').basename(String(file))); const fd = openSync.call(this, file, ...rest); if (/race-\\w+._variables.yml$/.test(file) && !raced.has(file)) { raced.add(file); racing = { fd, file }; } return fd; };
fs.readSync = function (fd, ...rest) { const n = readSync.call(this, fd, ...rest); if (!n && racing?.fd === fd) { renameSync(racing.file.replace('_variables', 'new'), racing.file); racing = undefined; } return n; };
const coarse = (file, stat) => { if (stat && /coarse/.test(file)) stat.ctimeMs = stat.mtimeMs = Math.floor(stat.mtimeMs / 1000) * 1000; return stat; };
fs.statSync = (file, ...rest) => coarse(file, statSync(file, ...rest));
fs.promises.stat = async (file, ...rest) => coarse(file, await stat(file, ...rest));
TextDecoder.prototype.decode = function (...bytes) { const text = decode.apply(this, bytes); if (text.startsWith('{"results"')) note('parse'); return text; };`);
  server = spawn(process.execPath, ['--preload', preload, join(import.meta.dir, 'server.ts'), '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
  connection = createMessageConnection(new StreamMessageReader(server.stdout!), new StreamMessageWriter(server.stdin!));
  connection.onNotification('textDocument/publishDiagnostics', (params: { uri: string; diagnostics: { message: string; range: { start: { line: number } } }[] }) => { lines.set(params.uri, params.diagnostics.map(d => d.range.start.line)); problems.set(params.uri, params.diagnostics.map(d => d.message)); });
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

const open = (name: string, text: string) => connection.sendNotification('textDocument/didOpen', { textDocument: { uri: uriOf(name), languageId: 'markdown', version: 1, text } });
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
/** Closes a document, and waits till the server has, as it may be checking
 *  it still, and read its files after what the test does next */
async function close(name: string): Promise<void> {
  await connection.sendNotification('textDocument/didClose', { textDocument: { uri: uriOf(name) } });
  await shown(name);
}
async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400 && !await check(); i++) await Bun.sleep(25);
  expect(await check()).toBe(true);
}
const results = (n: number) => '{"results": {"n": ' + n + '}}\n';
const section = '---\nvalues: paper.md\n---\n\n{{< var results.n >}}\n';
const sections = Array.from({ length: 6 }, (_, i) => 's' + i + '.md');
/** A paper on disk with the results `n` */
const paper = (n: number) => {
  writeFileSync(join(dir, 'm.json'), results(n));
  writeFileSync(join(dir, 'paper.md'), '---\nvalues: m.json\n---\n');
};

test('reads and parses a paper\'s results once for all its open sections, and again once they change', async () => {
  paper(1);
  for (const name of sections) await open(name, section);
  for (const name of sections) expect(await shown(name)).toBe('**1**');
  expect([logged('open m.json'), logged('parse')]).toEqual([1, 1]);
  writeFileSync(join(dir, 'm.json'), results(2));
  await changed('m.json');
  for (const name of sections) await until(async () => await shown(name) === '**2**');
  expect([logged('open m.json'), logged('parse')]).toEqual([2, 2]);
  // With no word of it, as of a file outside the workspace
  writeFileSync(join(dir, 'm.json'), results(3));
  const later = Math.floor(Date.now() / 1000) + 5.5;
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
  for (const name of ['o.md', 'own.md', ...sections]) await close(name);
}, 60_000);

test('reads a file written with its old time again, for a document opened since', async () => {
  paper(3);
  const time = Math.floor(Date.now() / 1000) - 60.5;
  utimesSync(join(dir, 'm.json'), time, time);
  await open('early.md', section);
  expect(await shown('early.md')).toBe('**3**');
  writeFileSync(join(dir, 'm.json'), results(4));
  utimesSync(join(dir, 'm.json'), time, time);
  await open('late.md', section);
  expect(await shown('late.md')).toBe('**4**');
  for (const name of ['early.md', 'late.md']) await close(name);
}, 60_000);

test('reads a file again that may be written in the second it was read in, where a drive keeps no finer time', async () => {
  const text = (name: string) => section.replace('paper.md', name);
  // A minute past or ahead, so how long this takes doesn't matter
  const write = (n: number, ahead: number) => {
    writeFileSync(join(dir, 'coarse.json'), results(n));
    const time = Math.floor(Date.now() / 60_000 + ahead) * 60;
    utimesSync(join(dir, 'coarse.json'), time, time);
  };
  write(1, 2);
  await open('c1.md', text('coarse.json'));
  expect(await shown('c1.md')).toBe('**1**');
  write(2, 2);
  await open('c2.md', text('coarse.json'));
  expect(await shown('c2.md')).toBe('**2**');
  for (const name of ['c1.md', 'c2.md']) await close(name);
  // But one written before is read once
  write(3, -2);
  writeFileSync(log, '');
  for (const name of ['c3.md', 'c4.md']) {
    await open(name, text('coarse.json'));
    expect(await shown(name)).toBe('**3**');
  }
  expect(logged('open coarse.json')).toBe(1);
  for (const name of ['c3.md', 'c4.md']) await close(name);
}, 60_000);

test.each([
  ['written long before', -2],
  // So its time doesn't tell it from one written next, but its bytes are the first's
  ['just written, where a drive keeps no finer time', 2],
])('reads a file again that was replaced as it was read, %s, for a document opened since', async (_name, ahead) => {
  const folder = 'race-' + (ahead > 0 ? 'late' : 'early');
  mkdirSync(join(dir, folder));
  for (const [name, text] of [['_quarto.yml', ''], ['_variables.yml', 'n: 1\n'], ['new.yml', 'n: 22\n']]) writeFileSync(join(dir, folder, name), text);
  const time = Math.floor(Date.now() / 60_000 + ahead) * 60;
  utimesSync(join(dir, folder, '_variables.yml'), time, time);
  utimesSync(join(dir, folder, 'new.yml'), time + 0.5, time + 0.5);
  // Which looks for _variables.yml, then reads it, by when it's another
  const text = '---\ntitle: T\n---\n\n{{< var n >}}\n';
  await open(folder + '/first.md', text);
  expect(await shown(folder + '/first.md')).toBe('**1**');
  await open(folder + '/next.md', text);
  expect(await shown(folder + '/next.md')).toBe('**22**');
  for (const name of ['first', 'next']) await close(folder + '/' + name + '.md');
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
  paper(4);
  for (const name of sections) await open(name, section);
  for (const name of sections) expect(await shown(name)).toBe('**4**');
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

const book = (sheet: string, name = 'book.xlsx') => {
  const made = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(made, XLSX.utils.aoa_to_sheet([['a', 1]]), sheet);
  writeFileSync(join(dir, name), XLSX.write(made, { type: 'buffer', bookType: 'xlsx' }));
};
const missing = 'Sheet "Results" not found in workbook';
/** The document's problems, once it's checked */
const checked = async (name: string, change: () => Promise<void>) => {
  problems.delete(uriOf(name));
  await change();
  await until(() => problems.has(uriOf(name)));
  await Bun.sleep(400);
  return problems.get(uriOf(name));
};

test('reads a workbook again that may be written in the second it was read in, where a drive keeps no finer time', async () => {
  const text = '<!-- embed: coarse.xlsx sheet=Results -->\n', time = Math.floor(Date.now() / 60_000 + 2) * 60;
  const write = (sheet: string) => {
    book(sheet, 'coarse.xlsx');
    utimesSync(join(dir, 'coarse.xlsx'), time, time);
    return statSync(join(dir, 'coarse.xlsx')).size;
  };
  const size = write('Results');
  expect(await checked('w.md', () => open('w.md', text))).toEqual([]);
  expect(write('Another')).toBe(size);
  expect(await checked('w.md', () => change('w.md', text + '\na\n'))).toEqual([missing]);
  await close('w.md');
}, 60_000);

test('reads an embedded workbook\'s sheets\' names once as its document is edited, and again once it changes', async () => {
  const text = '<!-- embed: book.xlsx sheet=Results -->\n';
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

test('says which workbooks aren\'t read, as the preview, Word export and HTML export show', async () => {
  const made = XLSX.utils.book_new();
  for (const name of ['Results', 'More']) XLSX.utils.book_append_sheet(made, XLSX.utils.aoa_to_sheet([['a', 1]]), name);
  const zip = await JSZip.loadAsync(XLSX.write(made, { type: 'buffer', bookType: 'xlsx' }));
  zip.file('xl/media/pad.bin', new Uint8Array(30 * 2 ** 20));
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  for (const name of ['p', 'q', 'r']) writeFileSync(join(dir, name + '.xlsx'), bytes);
  // 30 MB each, and two kept at a time: p, q, r and q again are 120 MB, so nothing's left for p, or what's after it
  const text = ['p', 'p', 'q sheet=Results', 'p sheet=More', 'r', 'p', 'r sheet=More', 'q sheet=More', 'p sheet=Results', 'q']
    .map(embed => '<!-- embed: ' + embed.replace(/^./, '$&.xlsx') + ' -->\n').join('\n');
  const file = join(dir, 'i.md'), embedResolver = createEmbedFileCache().resolver;
  // Each embed is on every other line
  const refused = (shown: string) => (shown.match(/<table|<w:tbl>|would read more than 128 MB/g) ?? []).flatMap((found, k) => /^</.test(found) ? [] : [2 * k]);
  const md = new MarkdownIt({ html: true });
  md.use(manuscriptMarkdownPlugin);
  Object.assign(md, { manuscriptEmbedResolver: embedResolver });
  const preview = refused(md.render(text, { currentDocument: { fsPath: file } }));
  expect(preview).toEqual([16, 18]);
  const { docx } = await convertMdToDocx(text, { documentPath: file, embedResolver });
  expect(refused(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'))).toEqual(preview);
  expect(refused((await convertMdToHtml(text, { documentPath: file, embedResolver })).html)).toEqual(preview);
  await open('i.md', text);
  await until(() => !!problems.get(uriOf('i.md'))?.length);
  expect(new Set(problems.get(uriOf('i.md')))).toEqual(new Set(['Not checked: the document\u2019s embeds would read more than 128 MB']));
  expect(lines.get(uriOf('i.md'))).toEqual(preview);
}, 60_000);
