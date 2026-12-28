import { describe, expect, spyOn, test } from 'bun:test';
import { htmlBlockKind, tablesWithoutCells } from './html-blocks';
import * as tables from './html-table-parser';
import { GRID_TABLE_PLACEHOLDER_PREFIX } from './grid-table-preprocess';

/** How many times `work` reads the tables of some HTML */
function tableReads(work: () => void): number {
  const read = spyOn(tables, 'extractHtmlTables');
  try {
    work();
    return read.mock.calls.length;
  } finally {
    read.mockRestore();
  }
}

const table = (cell: string) => '<table>\n<tr><td>' + cell + '</td></tr>\n</table>\n';
const LONG = 'long '.repeat(200);

describe('what an HTML block reads as', () => {
  const blocks: Array<[string, ReturnType<typeof htmlBlockKind>]> = [
    ['<!-- a -->', 'comment'],
    ['<!-- a -->\n<table><tr><td>b</td></tr></table>\n<!-- c -->', 'tables'],
    ['<!-- <table><tr><td>b</td></tr></table> -->', 'comment'],
    ['<script>a</script>', 'raw'],
    ['<img src="a.png">', 'image'],
    ['<br><br>', 'breaks'],
    ['<!-- a --><br>', 'breaks'],
    ['<div>a</div>', 'text'],
    ['<table><!-- <tr><td>a</td></tr> --></table>', 'text'],
    [table('a'), 'tables'],
    ['<div>' + table('a') + '</div>', 'tables'],
    [GRID_TABLE_PLACEHOLDER_PREFIX + 'e30= -->', 'grid'],
  ];

  test('is the same for a short block, a long one, which is kept, and one asked again', () => {
    for (const [block, kind] of blocks) {
      // Spaces at its end, which change no kind
      for (const text of [block, block, block + ' '.repeat(1000), block + ' '.repeat(1000)]) expect([text.trim(), htmlBlockKind(text)]).toEqual([block.trim(), kind]);
    }
  });

  test('is read once for a text, and anew for one an edit changed', () => {
    const block = table(LONG + 'once');
    expect(tableReads(() => { for (let i = 0; i < 5; i++) { htmlBlockKind(block); tablesWithoutCells(block); } })).toBe(1);
    // A text made anew, as each parse makes a block's
    expect(tableReads(() => htmlBlockKind([...block].join('')))).toBe(0);
    const edited = block.replace(/<\/?t[rd]>/g, '');
    expect([htmlBlockKind(block), htmlBlockKind(edited), htmlBlockKind(block)]).toEqual(['tables', 'text', 'tables']);
  });
});

test('the tables of a block without their cells are those extractHtmlTables reads', () => {
  const block = 'before ' + table(LONG) + '<table><!-- <tr><td>hidden</td></tr> --></table>\n'
    + '<table data-embed-idx="3" data-font-size="9"><caption>c</caption><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>';
  const read = tables.extractHtmlTables(block);
  const kept = tablesWithoutCells(block);
  expect(read.map(meta => meta.rows.length)).toEqual([1, 0, 2]);
  expect(kept.map(meta => meta.rows)).toEqual([[{ cells: [], header: false }], [], [{ cells: [], header: false }]]);
  const withoutRows = (metas: readonly tables.HtmlTableMeta[]) => metas.map(meta => ({ ...meta, rows: undefined }));
  expect(withoutRows(kept)).toEqual(withoutRows(read));
});
