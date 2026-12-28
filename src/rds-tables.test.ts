import { describe, expect, test } from 'bun:test';
import { join } from 'path';
import { onlyR } from '../test/fixtures/rds/only-r';
import { convertMdToDocx } from './md-to-docx';
import { convertDocx } from './converter';
import { preprocessEmbedsTracked, rdsEmbedsOf, type EmbedResolver } from './embed-preprocess';
import { rdsTables } from './rds-tables';
import type { RdsJson, RdsPart } from './rds-values';

// .rds embeds with R's JSON given: rds-script.test.ts has R write it.
const column = (name: string, values: (string | null)[], type = 'number') => ({ name, type, values });
const json = Buffer.from(JSON.stringify({ tables: [
  { name: 'main', place: 1, header: true, rows: 2, columns: [column('who', ['A', 'B2'], 'text'), column('est', ['0.33333333333333331', 'NA'])] },
  { name: '2024', place: 2, header: true, rows: 1, columns: [column('id', ['9007199254740993'])] },
] }));
const files: Record<string, string | Uint8Array> = { '/r.json': json, '/doc/part.md': 'Text\n\n<!-- embed: sub/nested.rds -->\n' };
const resolverOf = (rds: (path: string, part?: RdsPart) => RdsJson | undefined = () => ({ file: '/r.json' })): EmbedResolver => onlyR({
  readFile: path => files[path] === undefined ? null : Buffer.from(files[path]),
  resolveRelative: (base, relative) => join(base, '..', relative),
  rdsJson: rds,
});
const embed = (text: string, resolver = resolverOf()) => preprocessEmbedsTracked(text, resolver, '/doc/paper.md');

describe('an .rds embed', () => {
  test('asks for the file\'s tables, and rounds its numbers as they are, not as they show', async () => {
    const parts: unknown[] = [];
    const resolver = resolverOf((...asked) => { parts.push(asked); return { file: '/r.json' }; });
    const { output } = embed('<!-- embed: a.rds sheet=main -->', resolver);
    expect(parts).toEqual([['/doc/a.rds', 'tables']]);
    expect(output).toContain('>0.3333333</td>');
    const source = '<!-- table-digits: 10 -->\n<!-- embed: a.rds sheet=main -->\n';
    const { docx } = await convertMdToDocx(source, { embedResolver: resolver, documentPath: '/doc/paper.md' });
    const JSZip = (await import('jszip')).default;
    expect(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).toContain('0.3333333333<');
    // And its directive comes back from Word
    expect((await convertDocx(docx)).markdown).toContain('<!-- embed: a.rds sheet=main -->');
  });

  test('finds a table by a name of digits, and keeps an integer larger than a number holds', () => {
    const [cell] = rdsTables(json)({ sheet: '2024' }).rows[1].cells;
    expect(cell).toEqual({ runs: [{ type: 'text', text: '9007199254740993' }], source: { kind: 'number', display: '9007199254740993' } });
    expect(rdsTables(json)({ sheet: '2' }).rows).toHaveLength(2);
    expect(rdsTables(json)({ sheet: 'main', headers: 0 }).rows.map(row => row.header)).toEqual([false, false]);
  });

  test('shows why R didn\'t read it, and that it\'s reading it', () => {
    const off = embed('<!-- embed: a.rds -->', { ...resolverOf(), rdsJson: undefined });
    expect(off.output).toContain('could not embed a.rds \u2014 it holds a model, or something else that only R can read, and running R is off.');
    expect(off.output).toContain('write.csv(broom::tidy(readRDS(&quot;a.rds&quot;), conf.int = TRUE), &quot;a.csv&quot;, row.names = FALSE)');
    expect(off.warnings).toHaveLength(1);
    expect(embed('<!-- embed: a.rds -->', resolverOf(() => ({ message: 'Reading a.rds with R\u2026', pending: true }))).output).toBe('<p><strong>Reading a.rds with R\u2026</strong></p>');
    expect(embed('<!-- embed: a.rds -->', resolverOf(() => undefined)).output).toContain('file not found');
  });

  test('is listed for export to wait for, once, with those of sections', () => {
    const text = '---\nvalues: v.rds\n---\n\n<!-- embed: a.rds -->\n\n<!-- embed: a.rds sheet=2 -->\n\n`<!-- embed: code.rds -->`\n\n<!-- include: part.md -->\n';
    expect(rdsEmbedsOf(text, '/doc/paper.md', resolverOf())).toEqual(['/doc/a.rds', '/doc/sub/nested.rds']);
  });
});
