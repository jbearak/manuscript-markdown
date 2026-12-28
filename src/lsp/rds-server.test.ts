import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, type MessageConnection } from 'vscode-languageserver/node';
import { RDS_READ_NOTIFICATION, RDS_WANTED_NOTIFICATION, rdsStamp, type RdsFile } from '../rds-values';

// The language server's side of .rds files: it reads those it can, and for
// a model it runs no R, asks the extension to, and shows what it's told.
const dir = mkdtempSync(join(tmpdir(), 'rds-server-'));
const fixtures = join(import.meta.dir, '../../test/fixtures/rds');
const model = join(dir, 'model.rds');
const uri = pathToFileURL(join(dir, 'paper.md')).href;
let server: ChildProcess;
let connection: MessageConnection;
const wanted: string[] = [];
const values = { path: model, part: 'values' };
const tables = { path: model, part: 'tables' };
let problems: string[] | undefined;

beforeAll(async () => {
  copyFileSync(join(fixtures, 'model.rds'), model);
  copyFileSync(join(fixtures, 'lists.rds'), join(dir, 'lists.rds'));
  writeFileSync(join(dir, 'kept.json'), '{"wt":{"estimate":-5.25}}');
  server = spawn(process.execPath, [join(import.meta.dir, 'server.ts'), '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
  connection = createMessageConnection(new StreamMessageReader(server.stdout!), new StreamMessageWriter(server.stdin!));
  connection.onNotification(RDS_WANTED_NOTIFICATION, ({ path, part }: RdsFile) => { wanted.push(part + ' ' + path); });
  connection.onNotification('textDocument/publishDiagnostics', (params: { diagnostics: { message: string }[] }) => { problems = params.diagnostics.map(d => d.message); });
  connection.listen();
  await connection.sendRequest('initialize', { processId: null, rootUri: null, capabilities: {}, initializationOptions: { readRds: 'off' } });
  await connection.sendNotification('initialized', {});
});
afterAll(() => {
  connection.dispose();
  server.kill();
  rmSync(dir, { recursive: true, force: true });
});

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(50);
  expect(problems ?? []).toEqual(done() ? problems ?? [] : ['timed out']);
}
const document = { textDocument: { uri }, position: { line: 4, character: 10 } };

test('asks for an .rds file only once R is on, and shows its values once it\'s told of them', async () => {
  await connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'markdown', version: 1, text: '---\nvalues: model.rds\n---\n\n{{< var wt.estimate >}}\n' } });
  await until(() => !!problems?.some(message => message.includes('running R is off')));
  expect(wanted).toEqual([]);

  // Where the user hasn't said, the extension is told of it, to ask them
  await connection.sendNotification('workspace/didChangeConfiguration', { settings: { readRds: 'ask' } });
  await until(() => !!problems?.some(message => message.includes('VS Code asks before it runs R')) && wanted.length > 0);
  wanted.length = 0;

  await connection.sendNotification('workspace/didChangeConfiguration', { settings: { readRds: 'on' } });
  await until(() => !!problems?.includes('Reading model.rds with R…') && wanted.length > 0);
  expect(new Set(wanted)).toEqual(new Set(['values ' + model]));

  await connection.sendNotification(RDS_READ_NOTIFICATION, { ...values, stamp: rdsStamp(model), json: { message: 'It failed.' } });
  await until(() => !!problems?.includes('It failed.'));

  await connection.sendNotification(RDS_READ_NOTIFICATION, { ...values, stamp: rdsStamp(model), json: { file: join(dir, 'kept.json') } });
  await until(() => problems?.length === 0);
  const hover = await connection.sendRequest<{ contents: { value: string } }>('textDocument/hover', document);
  expect(hover.contents.value).toBe('**\\-5\\.25**\n\n`wt.estimate` from model\\.rds');
  expect(await connection.sendRequest('textDocument/definition', document)).toBeNull();
}, 60_000);

test('says what R said of an embedded file, and which tables it has', async () => {
  const embed = (text: string, version: number) => connection.sendNotification('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] });
  const shown = async (message: string) => {
    await until(() => problems?.length === 1 && problems[0].includes(message));
    expect(problems![0]).toContain(message);
  };
  wanted.length = 0;
  await embed('<!-- embed: model.rds -->\n', 2);
  await shown('Reading model.rds with R…');
  expect(new Set(wanted)).toEqual(new Set(['tables ' + model]));
  await connection.sendNotification(RDS_READ_NOTIFICATION, { ...tables, stamp: rdsStamp(model), json: { message: 'it wasn\'t read with R. Why.' } });
  await shown('Could not embed model.rds — it wasn\'t read with R. Why.');
  writeFileSync(join(dir, 'tables.json'), JSON.stringify({ tables: [{ name: '', place: 1, header: true, rows: 1, columns: [{ name: 'a', type: 'number', values: ['1'] }] }] }));
  await connection.sendNotification(RDS_READ_NOTIFICATION, { ...tables, stamp: rdsStamp(model), json: { file: join(dir, 'tables.json') } });
  await until(() => problems?.length === 0);
  // Which is told with no need of R
  await embed('<!-- embed: model.rds sheet=second -->\n', 3);
  await shown('it has no table "second". It holds one table, with no name');
}, 60_000);

test('reads one that holds no model itself, asking nothing, and again once it changes', async () => {
  const other = join(dir, 'lists.rds');
  await connection.sendNotification('workspace/didChangeConfiguration', { settings: { readRds: 'ask' } });
  wanted.length = 0;
  await connection.sendNotification('textDocument/didChange', { textDocument: { uri, version: 4 }, contentChanges: [{ text: '---\nvalues: lists.rds\n---\n\n{{< var age.estimate >}}\n\n<!-- embed: lists.rds sheet=nothing -->\n' }] });
  await until(() => problems?.length === 1 && problems[0].includes('it has no table "nothing". Its tables: counts, single, share, grid'));
  const hover = await connection.sendRequest<{ contents: { value: string } }>('textDocument/hover', document);
  expect(hover.contents.value).toBe('**41\\.237**\n\n`age.estimate` from lists\\.rds');
  writeFileSync(other, 'not one');
  await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: pathToFileURL(other).href, type: 2 }] });
  await until(() => !!problems?.includes('Could not embed lists.rds — it is not a file saveRDS() or save() wrote') && problems.includes('Values file lists.rds wasn\'t read: it is not a file saveRDS() or save() wrote.'));
  expect(wanted).toEqual([]);
}, 60_000);
