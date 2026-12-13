import { test, expect } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, type Location } from 'vscode-languageserver/node';

test('Find References uses the manuscript’s current bibliography before its same-name fallback', async () => {
	const directory = mkdtempSync(join(tmpdir(), 'manuscript-references-'));
	const uri = (name: string) => pathToFileURL(join(directory, name)).href;
	const server = spawn(process.execPath, [join(import.meta.dir, 'server.ts'), '--stdio']);
	const client = createMessageConnection(new StreamMessageReader(server.stdout), new StreamMessageWriter(server.stdin));
	try {
		client.listen();
		await client.sendRequest('initialize', { processId: process.pid, rootUri: uri(''), capabilities: {} });
		await client.sendNotification('initialized', {});
		const refs = (name: string) => client.sendRequest<Location[]>('textDocument/references', {
			textDocument: { uri: uri(name) }, position: { line: 0, character: 7 }, context: { includeDeclaration: false },
		});
		writeFileSync(join(directory, 'paper.bib'), '@book{key, title={One}}');
		writeFileSync(join(directory, 'other.bib'), '@book{key, title={Two}}');
		const other = '---\nbibliography: other\n---\n\nSee [@key].';
		writeFileSync(join(directory, 'paper.md'), other);
		expect(await refs('paper.bib')).toEqual([]);

		const text = '---\nbibliography: missing\n---\n\nNew [@key].';
		await client.sendNotification('textDocument/didOpen', {
			textDocument: { uri: uri('paper.md'), version: 1, languageId: 'markdown', text },
		});
		expect(await refs('paper.bib')).toHaveLength(1);
		await client.sendNotification('textDocument/didChange', {
			textDocument: { uri: uri('paper.md'), version: 2 }, contentChanges: [{ text: other }],
		});
		expect(await refs('paper.bib')).toEqual([]);
		expect(await refs('other.bib')).toHaveLength(1);
	} finally {
		client.dispose();
		server.kill();
		rmSync(directory, { recursive: true, force: true });
	}
}, 15000);

test('server drops stale edits, links and diagnostics during file lookups', async () => {
	const file = join(import.meta.dir, '../../test/lsp-edits.isolated.ts');
	const proc = Bun.spawn([process.execPath, 'test', file], { stdout: 'pipe', stderr: 'pipe' });
	const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
	if (code !== 0) console.error(err);
	expect(code).toBe(0);
}, 15000);
