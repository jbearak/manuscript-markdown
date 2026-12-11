// Import of hostile .docx files: tables, pictures and styles whose cost
// once followed a number the file declares, or the square of its size.
// Timing bounds are generous and absolute; each input took 10 to 60 times
// longer before its fix.

import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { buildCitationKeyMap, computeRowspans, convertDocx, type TableRow, type ZoteroCitation } from './converter';
import { convertMdToDocx } from './md-to-docx';

type RawRows = Parameters<typeof computeRowspans>[0];

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';

async function docx(body: string, parts: Record<string, string> = {}, rels = ''): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="' + RELS + 'officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rS" Type="' + RELS + 'styles" Target="styles.xml"/>' + rels + '</Relationships>');
  zip.file('word/document.xml', '<?xml version="1.0"?><w:document ' + W + ' ' + R + '><w:body>' + body + '</w:body></w:document>');
  for (const [name, xml] of Object.entries(parts)) zip.file(name, xml);
  return zip.generateAsync({ type: 'uint8array' });
}

const cell = (text: string, tcPr = '') => '<w:tc>' + (tcPr ? '<w:tcPr>' + tcPr + '</w:tcPr>' : '') + '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p></w:tc>';

async function timed<T>(run: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const start = performance.now();
  const result = await run();
  return { result, ms: performance.now() - start };
}

/** computeRowspans as it was, scanning every grid column, which the
 *  rewrite must agree with wherever that scan is affordable */
function rowspansByColumn(rawRows: RawRows): TableRow[] {
  const numRows = rawRows.length;
  let totalCols = 0;
  for (const row of rawRows) totalCols = Math.max(totalCols, row.cells.reduce((n, c) => n + c.colspan, 0));
  const grid: (number | undefined)[][] = rawRows.map(row => {
    const out = new Array<number | undefined>(totalCols).fill(undefined);
    let col = 0;
    row.cells.forEach((c, ci) => {
      for (let s = 0; s < c.colspan && col + s < totalCols; s++) out[col + s] = ci;
      col += c.colspan;
    });
    return out;
  });
  const rowspans = new Map<string, number>();
  const continuations = new Set<string>();
  for (let col = 0; col < totalCols; col++) {
    for (let r = 0; r < numRows; r++) {
      const ci = grid[r][col];
      if (ci === undefined || rawRows[r].cells[ci].vMergeType !== 'restart') continue;
      let span = 1;
      for (let r2 = r + 1; r2 < numRows; r2++) {
        const ci2 = grid[r2][col];
        if (ci2 === undefined || rawRows[r2].cells[ci2].vMergeType !== 'continue') break;
        span++;
        continuations.add(r2 + ',' + ci2);
      }
      if (span > 1) rowspans.set(r + ',' + ci, span);
    }
  }
  return rawRows.map((row, r) => ({
    isHeader: row.isHeader,
    cells: row.cells.flatMap((raw, ci) => {
      if (continuations.has(r + ',' + ci)) return [];
      const out: TableRow['cells'][number] = { paragraphs: raw.paragraphs };
      if (raw.colspan > 1) out.colspan = raw.colspan;
      const rs = rowspans.get(r + ',' + ci);
      if (rs) out.rowspan = rs;
      return [out];
    }),
  }));
}

describe('table spans and merges', () => {
  test('rowspans agree with a scan of every grid column', () => {
    const rawCell = fc.record({
      colspan: fc.integer({ min: 1, max: 4 }),
      vMergeType: fc.constantFrom<'restart' | 'continue' | undefined>('restart', 'continue', undefined),
    });
    fc.assert(fc.property(fc.array(fc.array(rawCell, { maxLength: 5 }), { maxLength: 6 }), rows => {
      const rawRows: RawRows = rows.map(cells => ({
        isHeader: false,
        cells: cells.map((c, i) => ({ paragraphs: [[{ type: 'text', text: String(i), commentIds: new Set<string>() } as never]], colspan: c.colspan, vMergeType: c.vMergeType })),
      }));
      expect(computeRowspans(rawRows)).toEqual(rowspansByColumn(rawRows));
    }), { numRuns: 2000 });
  });

  // Each row held an array as long as the widest row's declared columns:
  // a 1 KB file with w:gridSpan of 10^8 took 11 GB, and one past 2^32 threw
  test('reads a cell spanning 5,000,000,000 columns', async () => {
    const row = '<w:tr>' + cell('wide', '<w:gridSpan w:val="5000000000"/><w:vMerge w:val="restart"/>') + '</w:tr>'
      + '<w:tr>' + cell('', '<w:gridSpan w:val="5000000000"/><w:vMerge/>') + '</w:tr>';
    const { result, ms } = await timed(async () => convertDocx(await docx('<w:tbl>' + row + '</w:tbl>')));
    expect(result.markdown).toContain('colspan="5000000000" rowspan="2"');
    expect(ms).toBeLessThan(3000);
  });

  // Rows whose cells' edges all differ have as many runs of columns as
  // cells, and each run was read in every row
  test('leaves merges apart in a table of staggered rows too large to scan', () => {
    const rows = 2000, perRow = 100;
    const rawRows: RawRows = Array.from({ length: rows }, (_, r) => ({
      isHeader: false,
      cells: Array.from({ length: perRow }, (_, i) => ({ paragraphs: [], colspan: i === 0 ? r + 1 : rows, vMergeType: r === 0 ? 'restart' as const : 'continue' as const })),
    }));
    const start = performance.now();
    const out = computeRowspans(rawRows);
    expect(performance.now() - start).toBeLessThan(3000);
    expect(out.every((row, r) => row.cells.length === rawRows[r].cells.length)).toBe(true);
  });

  // A pipe or grid table pads each row to the widest: a row of 2,000 cells
  // over 2,000 rows of one, an 18 KB file, took 940 MB, and wrote a table
  // of 4,000,000 cells where any line width let it
  test('writes a table whose padding would far outnumber its cells as HTML', async () => {
    const k = 2000;
    const body = '<w:tbl><w:tr>' + cell('h').repeat(k) + '</w:tr>' + ('<w:tr>' + cell('r') + '</w:tr>').repeat(k) + '</w:tbl>';
    const { markdown } = await convertDocx(await docx(body), undefined, { pipeTableMaxLineWidth: 1e9, gridTableMaxLineWidth: 1e9 });
    expect(markdown).toContain('\n<table>');
    expect(markdown.length).toBeLessThan(1_000_000);
  });

  // One long cell set its column's width, and every other row was padded
  // to it: 20,000 characters over 4,000 rows wrote 160 million
  const longOverShort = (rows: number) => '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>' + 'x'.repeat(20_000) + '</w:t><w:br/><w:t>y</w:t></w:r></w:p></w:tc></w:tr>'
    + ('<w:tr>' + cell('r') + '</w:tr>').repeat(rows) + '</w:tbl>';
  const custom = (props: Record<string, string>) => ({
    'docProps/custom.xml': '<?xml version="1.0"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
      + Object.entries(props).map(([name, value], i) => '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="' + (i + 2) + '" name="' + name + '"><vt:lpwstr>' + value.replace(/"/g, '&quot;') + '</vt:lpwstr></property>').join('')
      + '</Properties>',
  });

  test.each([
    ['of any width', {}, { gridTableMaxLineWidth: 1e9 }],
    ['stored as a grid table', custom({ MANUSCRIPT_TABLE_FORMATS: '{"0":"grid"}' }), {}],
  ])('writes a grid table %s whose padding would take more than 64 million characters as HTML', async (_name, parts, options) => {
    const { markdown } = await convertDocx(await docx(longOverShort(4000), parts), undefined, options);
    expect(markdown).toContain('<table>');
    expect(markdown.length).toBeLessThan(1_000_000);
  });

  test('keeps a grid table whose padding fits', async () => {
    const { markdown } = await convertDocx(await docx(longOverShort(100), custom({ MANUSCRIPT_TABLE_FORMATS: '{"0":"grid"}' })));
    expect(markdown).toContain('+' + '-'.repeat(20_002) + '+');
  });

  test('writes an aligned pipe table unaligned where its padding would take more than 64 million characters', async () => {
    const table = (rows: number) => '<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr>' + cell('x'.repeat(20_000)) + '</w:tr>' + ('<w:tr>' + cell('r') + '</w:tr>').repeat(rows) + '</w:tbl>';
    const parts = custom({ MANUSCRIPT_TABLE_FORMATS: '{"0":"pipe"}', MANUSCRIPT_PIPE_TABLE_ALIGNED: '{"0":"true"}' });
    const wide = await convertDocx(await docx(table(4000), parts));
    expect(wide.markdown).toContain('\n| r |\n');
    expect(wide.markdown.length).toBeLessThan(1_000_000);
    const fits = await convertDocx(await docx(table(100), parts));
    expect(fits.markdown).toContain('\n| r' + ' '.repeat(19_999) + ' |\n');
  });

  // Each cell read the table's style from the table's children, all its
  // rows among them, and its column from the cells before it in its row
  test.each([
    ['200,000 rows', '<w:tr>' + cell('x') + '</w:tr>', 200000],
    ['one row of 120,000 cells', cell('x'), 120000],
  ])('imports a table of %s in linear time', async (_name, unit, n) => {
    const body = unit.startsWith('<w:tr>') ? '<w:tbl>' + unit.repeat(n) + '</w:tbl>' : '<w:tbl><w:tr>' + unit.repeat(n) + '</w:tr></w:tbl>';
    const input = await docx(body);
    const { result, ms } = await timed(() => convertDocx(input));
    expect(result.markdown.length).toBeGreaterThan(n);
    // (2.3 s and 1.1 s here, 60 s and 29 s before; CI runs several times slower)
    expect(ms).toBeLessThan(40000);
  }, 120000);
});

describe('comments', () => {
  // Each item held a copy of the comments open over it: 4,000 nested
  // ranges in one paragraph took 1.9 GB, and 8,000 took 9.6 GB
  test('reads thousands of nested ranges, each past the most that may be open as a point where it ends', async () => {
    const n = 3000;
    let comments = '', body = '';
    for (let i = 0; i < n; i++) {
      comments += '<w:comment w:id="' + i + '" w:author="A"><w:p><w:r><w:t>c' + i + '</w:t></w:r></w:p></w:comment>';
      body += '<w:commentRangeStart w:id="' + i + '"/><w:r><w:t>a' + i + ' </w:t></w:r>';
    }
    for (let i = n - 1; i >= 0; i--) body += '<w:commentRangeEnd w:id="' + i + '"/><w:r><w:commentReference w:id="' + i + '"/></w:r>';
    const input = await docx('<w:p>' + body + '</w:p>', { 'word/comments.xml': '<?xml version="1.0"?><w:comments ' + W + '>' + comments + '</w:comments>' },
      '<Relationship Id="rC" Type="' + RELS + 'comments" Target="comments.xml"/>');
    const { result, ms } = await timed(() => convertDocx(input));
    for (const i of [0, 63, 64, n - 1]) expect(result.markdown).toContain('@A | c' + i + '<<}');
    expect(result.warnings.some(warning => warning.startsWith((n - 64) + ' comments started while 64 others were open'))).toBe(true);
    expect(ms).toBeLessThan(10000);
  }, 60000);

  test('reads a range past the most that ends in a citation\'s result as a point after the citation', async () => {
    const n = 65;
    let comments = '', body = '';
    for (let i = 0; i < n; i++) comments += '<w:comment w:id="' + i + '" w:author="A"><w:p><w:r><w:t>c' + i + '</w:t></w:r></w:p></w:comment>';
    for (let i = 0; i < n - 1; i++) body += '<w:commentRangeStart w:id="' + i + '"/><w:r><w:t>a' + i + ' </w:t></w:r>';
    body += '<w:commentRangeStart w:id="64"/><w:r><w:t>before </w:t></w:r>'
      + '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ADDIN ZOTERO_ITEM CSL_CITATION '
      + '{"citationItems":[{"id":1,"itemData":{"id":1,"type":"book","title":"T","author":[{"family":"Doe","given":"J"}],"issued":{"date-parts":[["2020"]]}}}]} '
      + '</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>(Doe 2020)</w:t></w:r><w:commentRangeEnd w:id="64"/>'
      + '<w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t> after</w:t></w:r>';
    for (let i = n - 2; i >= 0; i--) body += '<w:commentRangeEnd w:id="' + i + '"/>';
    const input = await docx('<w:p>' + body + '</w:p>', { 'word/comments.xml': '<?xml version="1.0"?><w:comments ' + W + '>' + comments + '</w:comments>' },
      '<Relationship Id="rC" Type="' + RELS + 'comments" Target="comments.xml"/>');
    expect((await convertDocx(input)).markdown).toContain('before [@doe2020t]{#65}{/65} after');
  });
});

describe('pictures', () => {
  // A target from the package's root was read under word/, as
  // word//word/media/x.png, so the picture's file was missing
  test('reads a picture whose relationship targets its media from the package\'s root', async () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
    const picture = '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="a.png"/>'
      + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
      + '<pic:nvPicPr><pic:cNvPr id="1" name="a.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rI"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    const input = await docx(picture, { 'word/media/x.png': png }, '<Relationship Id="rI" Type="' + RELS + 'image" Target="/word/media/x.png"/>');
    const { images } = await convertDocx(input);
    expect([...images.entries()]).toEqual([['a.png', png]]);
  });

  // A picture whose name another's took looked for a free one from -2 on
  // each time: 16,000 named x.png took 12 s
  test('names 24,000 pictures of one name in linear time', async () => {
    const n = 24000;
    let body = '', rels = '';
    for (let i = 0; i < n; i++) {
      body += '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="100" cy="100"/>'
        + '<wp:docPr id="' + i + '" name="x.png"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData>'
        + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="p' + i + '"/></pic:blipFill></pic:pic>'
        + '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
      rels += '<Relationship Id="p' + i + '" Type="' + RELS + 'image" Target="media/d' + i + '/x.png"/>';
    }
    const input = await docx(body, {}, rels);
    const { result, ms } = await timed(() => convertDocx(input));
    expect(result.markdown).toContain('![](x.png)');
    expect(result.markdown).toContain('![](x-' + n + '.png)');
    // (about 1 s here, 40 s before; CI runs several times slower)
    expect(ms).toBeLessThan(20000);
  }, 120000);

  test('inflates a media part once for the many names its pictures have', async () => {
    const pic = (id: number, name: string) => '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="100" cy="100"/>'
      + '<wp:docPr id="' + id + '" name="' + name + '"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData>'
      + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rI"/></pic:blipFill></pic:pic>'
      + '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
    const input = await docx(pic(1, 'a.png') + pic(2, 'b.png') + pic(3, 'c.png'), { 'word/media/x.png': png }, '<Relationship Id="rI" Type="' + RELS + 'image" Target="media/x.png"/>');
    const { images } = await convertDocx(input);
    expect([...images.keys()]).toEqual(['a.png', 'b.png', 'c.png']);
    expect(images.get('b.png')).toBe(images.get('a.png')!);
    expect(images.get('c.png')).toBe(images.get('a.png')!);
    expect(images.get('a.png')).toEqual(png);
  });

  test('gives a picture the name its media had before', async () => {
    const pic = (id: number, name: string, rel: string) => '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="100" cy="100"/>'
      + '<wp:docPr id="' + id + '" name="' + name + '"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData>'
      + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="' + rel + '"/></pic:blipFill></pic:pic>'
      + '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    const rels = ['a', 'b', 'c'].map(r => '<Relationship Id="' + r + '" Type="' + RELS + 'image" Target="media/' + r + '/x.png"/>').join('');
    const { markdown } = await convertDocx(await docx(pic(1, 'x.png', 'a') + pic(2, 'x.png', 'b') + pic(3, 'x.png', 'c') + pic(4, 'x.png', 'b'), {}, rels));
    expect(markdown.match(/!\[\]\([^)]*\)/g)).toEqual(['![](x.png)', '![](x-2.png)', '![](x-3.png)', '![](x-2.png)']);
    // and the name it had by another's name, numbered, as this one's would be
    const crossed = await convertDocx(await docx(pic(1, 'x.png', 'a') + pic(2, 'x-2.png', 'b') + pic(3, 'x.png', 'c') + pic(4, 'x.png', 'b'), {}, rels));
    expect(crossed.markdown.match(/!\[\]\([^)]*\)/g)).toEqual(['![](x.png)', '![](x-2.png)', '![](x-3.png)', '![](x-2.png)']);
    // (a name of any characters, a line separator among them)
    const odd = await convertDocx(await docx(pic(1, 'x\u2028.png', 'a') + pic(2, 'x\u2028-2.png', 'b') + pic(3, 'x\u2028.png', 'c') + pic(4, 'x\u2028.png', 'b'), {}, rels));
    expect(odd.markdown.match(/!\[\]\([^)]*\)/g)).toEqual(['![](<x\u2028.png>)', '![](<x\u2028-2.png>)', '![](<x\u2028-3.png>)', '![](<x\u2028-2.png>)']);
  });
});

describe('styles', () => {
  // Each cell's paragraphs walked their style's w:basedOn chain checking
  // every style before for a loop: a 20,000-deep chain took 18 s for 100 cells
  test('reads table cells styled at the end of a 20,000-deep chain quickly', async () => {
    const depth = 20000;
    let styles = '<w:style w:type="paragraph" w:styleId="s0"><w:name w:val="s0"/><w:pPr><w:jc w:val="center"/></w:pPr></w:style>';
    for (let i = 1; i < depth; i++) styles += '<w:style w:type="paragraph" w:styleId="s' + i + '"><w:name w:val="s' + i + '"/><w:basedOn w:val="s' + (i - 1) + '"/></w:style>';
    const styled = '<w:tc><w:p><w:pPr><w:pStyle w:val="s' + (depth - 1) + '"/></w:pPr><w:r><w:t>x</w:t></w:r></w:p></w:tc>';
    const input = await docx('<w:tbl>' + ('<w:tr>' + styled.repeat(10) + '</w:tr>').repeat(10) + '</w:tbl>',
      { 'word/styles.xml': '<?xml version="1.0"?><w:styles ' + W + '>' + styles + '</w:styles>' });
    const { ms } = await timed(() => convertDocx(input));
    expect(ms).toBeLessThan(5000);
  }, 120000);

  // Each custom style's font and size, for the frontmatter, walked its
  // whole chain: 2,000 custom styles each based on the one before took 4.7 s
  test('reads 4,000 chained custom styles quickly', async () => {
    const n = 4000;
    let styles = '';
    for (let i = 0; i < n; i++) {
      styles += '<w:style w:type="paragraph" w:customStyle="1" w:styleId="c' + i + '"><w:name w:val="Custom: c' + i + '"/>'
        + (i ? '<w:basedOn w:val="c' + (i - 1) + '"/>' : '<w:rPr><w:sz w:val="30"/></w:rPr>') + '</w:style>';
    }
    const input = await docx('<w:p><w:r><w:t>x</w:t></w:r></w:p>', { 'word/styles.xml': '<?xml version="1.0"?><w:styles ' + W + '>' + styles + '</w:styles>' });
    const { ms } = await timed(() => convertDocx(input));
    // (1 s here, 19 s before)
    expect(ms).toBeLessThan(14000);
  }, 120000);
});

describe('frontmatter', () => {
  // The blank lines after frontmatter are a count the file stores, which
  // import repeated as given: a billion was a gigabyte of line ends
  test('writes at most 100 of the blank lines a file says follow its frontmatter', async () => {
    const { docx: exported } = await convertMdToDocx('---\ntitle: T\n---\n\n\n\nBody.\n');
    const zip = await JSZip.loadAsync(exported);
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    const patched = custom.replace(/(name="MANUSCRIPT_FRONTMATTER_BLANK_LINES"[^>]*>\s*<vt:lpwstr>)\d+/, '$1' + '1000000000');
    expect(patched).not.toBe(custom);
    zip.file('docProps/custom.xml', patched);
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toContain('---\n' + '\n'.repeat(100) + 'Body.');
    expect(markdown.length).toBeLessThan(1000);
  });

  test('repeats no other stored blank-line count past 100', async () => {
    const { docx: exported } = await convertMdToDocx('Para.\n\n\n<!-- c -->\n\n\nAfter.\n\n> q\n\n\n\n> r\n');
    const zip = await JSZip.loadAsync(exported);
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    let patched = custom;
    for (const name of ['MANUSCRIPT_BLOCKQUOTE_GAPS_1', 'MANUSCRIPT_HTML_COMMENT_GAPS_1', 'MANUSCRIPT_HTML_COMMENT_AFTER_GAPS_1']) {
      const before = patched;
      patched = patched.replace(new RegExp('(name="' + name + '"[^>]*>\\s*<vt:lpwstr>)\\{"0":\\d+\\}'), '$1{"0":1000000000}');
      expect(patched).not.toBe(before);
    }
    zip.file('docProps/custom.xml', patched);
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toContain('<!-- c -->');
    expect(markdown).toContain('> r');
    expect(markdown.length).toBeLessThan(1000);
  });
});

describe('citation keys', () => {
  // Items whose keys share a base each probed suffixes from 2, which took
  // time in the square of their number (42 s for 32,000 before)
  test('gives many items of one base key suffixes in linear time', () => {
    const n = 32000;
    const citations: ZoteroCitation[] = Array.from({ length: n }, (_, i) => ({
      plainCitation: '',
      items: [{ authors: [{ family: 'Smith' }], title: 'Same ' + i, year: '2020', journal: '', volume: '', pages: '', doi: '', type: 'article', fullItemData: {}, zoteroUri: 'http://zotero.org/users/1/items/I' + i }],
    }));
    const start = performance.now();
    const keys = new Set(buildCitationKeyMap(citations).values());
    expect(keys.size).toBe(n);
    expect(keys.has('smith2020same')).toBe(true);
    expect(keys.has('smith2020same2')).toBe(true);
    expect(performance.now() - start).toBeLessThan(10000);
  });
});

describe('padded tables in export', () => {
  // A table's cells past its own are bounded, but each of many tables at
  // that bound wrote as many again
  const padded = '<table>\n<tr><td colspan="300">a</td></tr>\n' + '<tr><td>b</td></tr>\n'.repeat(299) + '</table>\n';
  test('writes one table padded to 90,000 cells, but not two', async () => {
    await convertMdToDocx(padded);
    await expect(convertMdToDocx(padded + '\n' + padded)).rejects.toThrow('The document\u2019s tables are too large to write to Word');
  }, 60000);

  // A colspan's one cell adds none, which tables of wide cells were charged
  test('counts no cells for the columns a colspan covers', async () => {
    const wide = '<table>\n' + '<tr><td colspan="60">x</td></tr>\n'.repeat(1000) + '</table>\n';
    await convertMdToDocx(wide + '\n' + wide);
  }, 60000);
});

describe('hyperlink targets', () => {
  // A target is stored once, in the relationships, but written at each link
  // to it: 2 KB of .docx made 200 MB of Markdown
  const relsXml = (target: string) => '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rH" Type="' + RELS + 'hyperlink" Target="' + target + '" TargetMode="External"/></Relationships>';
  const rel = (target: string) => '<Relationship Id="rH" Type="' + RELS + 'hyperlink" Target="' + target + '" TargetMode="External"/>';
  const links = (n: number) => '<w:hyperlink r:id="rH"><w:r><w:t>x</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> </w:t></w:r>'.repeat(n);
  const url = (length: number) => 'http://a.com/' + 'x'.repeat(length - 13);

  test('drops a target longer than 8192 characters, and keeps its text', async () => {
    const { markdown } = await convertDocx(await docx('<w:p>' + links(2000) + '</w:p>', {}, rel(url(100_000))));
    expect(markdown.length).toBeLessThan(10_000);
    expect(markdown).toContain('x x x');
    expect(markdown).not.toContain('http://a.com/');
  });

  test('keeps a target of 8192 characters', async () => {
    const { markdown } = await convertDocx(await docx('<w:p>' + links(2) + '</w:p>', {}, rel(url(8192))));
    expect(markdown).toContain('[x](' + url(8192) + ')');
  });

  test('refuses links whose targets would make more than 16 MB of Markdown', async () => {
    await expect(convertDocx(await docx('<w:p>' + links(2100) + '</w:p>', {}, rel(url(8000)))))
      .rejects.toThrow('too large to import: their targets, paths and diagram sources');
    const { markdown } = await convertDocx(await docx('<w:p>' + links(1900) + '</w:p>', {}, rel(url(8000))));
    expect(markdown.length).toBeGreaterThan(15_000_000);
  }, 60000);

  test('counts a link at each of its runs, which comment ranges split it at', async () => {
    // One relationship, but its target written once for each piece: 18 KB made 160 MB
    const comments = '<?xml version="1.0"?><w:comments ' + W + '>' + Array.from({ length: 50 }, (_, i) => '<w:comment w:id="' + i + '" w:author="A"><w:p><w:r><w:t>c</w:t></w:r></w:p></w:comment>').join('') + '</w:comments>';
    const pieces = Array.from({ length: 2100 }, (_, i) => '<w:commentRangeStart w:id="' + (i % 50) + '"/><w:r><w:t>a</w:t></w:r><w:commentRangeEnd w:id="' + (i % 50) + '"/>').join('');
    await expect(convertDocx(await docx('<w:p><w:hyperlink r:id="rH">' + pieces + '</w:hyperlink></w:p>', { 'word/comments.xml': comments }, rel(url(8000)))))
      .rejects.toThrow('too large to import: their targets, paths and diagram sources');
  }, 60000);

  test('counts a HYPERLINK field\'s target at each run of its result', async () => {
    const runs = '<w:r><w:rPr><w:b/></w:rPr><w:t>a</w:t></w:r><w:r><w:t>b</w:t></w:r>'.repeat(1100);
    const field = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "' + url(8000) + '" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + runs + '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    await expect(convertDocx(await docx('<w:p>' + field + '</w:p>'))).rejects.toThrow('too large to import: their targets, paths and diagram sources');
  }, 60000);

  test('counts a picture\'s path at each use of it', async () => {
    // A media name is stored once and written at each picture: 128 KB made
    // 120 MB, of a name of 60 KB, which import now drops, as it would 8 KB
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
    const name = 'media/' + 'a'.repeat(8000) + '.png';
    const picture = '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name=""/>'
      + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
      + '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rI"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
    await expect(convertDocx(await docx('<w:p>' + picture.repeat(2200) + '</w:p>', { ['word/' + name]: png as unknown as string },
      '<Relationship Id="rI" Type="' + RELS + 'image" Target="' + name + '"/>'))).rejects.toThrow('too large to import: their targets, paths and diagram sources');
  }, 60000);

  test('counts a diagram\'s source at each picture of it', async () => {
    // One SVG holds the source, but each paragraph of its picture writes
    // the fence again
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><metadata><mm:diagram xmlns:mm="https://github.com/jbearak/manuscript-markdown/mermaid" info="mermaid">'
      + 'flowchart LR\n' + '  A --> B\n'.repeat(10_000) + '</mm:diagram></metadata></svg>';
    const picture = '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name=""/>'
      + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
      + '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rI"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    const rel = '<Relationship Id="rI" Type="' + RELS + 'image" Target="media/d.svg"/>';
    const { markdown } = await convertDocx(await docx(picture.repeat(2), { 'word/media/d.svg': svg }, rel));
    expect(markdown.split('```mermaid').length - 1).toBe(2);
    await expect(convertDocx(await docx(picture.repeat(200), { 'word/media/d.svg': svg }, rel))).rejects.toThrow('too large to import');
  }, 60000);

  test('drops an image path longer than 8192 characters, which each picture read again', async () => {
    // 2,000 pictures of a 1 MB path, in 8 KB of .docx, took 15 s
    const picture = '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name=""/>'
      + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
      + '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rI"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
    const input = await docx('<w:p>' + picture.repeat(2000) + '</w:p>', {}, '<Relationship Id="rI" Type="' + RELS + 'image" Target="media/' + './'.repeat(500_000) + 'x.png"/>');
    const { ms } = await timed(() => convertDocx(input));
    expect(ms).toBeLessThan(3000);
  }, 60000);

  test('reads a note\'s dropped target as no link, not as the body\'s of its ID', async () => {
    const notes = '<?xml version="1.0"?><w:footnotes ' + W + ' ' + R + '><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>' + links(1) + '</w:p></w:footnote></w:footnotes>';
    const body = '<w:p>' + links(1) + '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>';
    const { markdown } = await convertDocx(await docx(body, { 'word/footnotes.xml': notes, 'word/_rels/footnotes.xml.rels': relsXml(url(9000)) }, rel('https://e.com/')));
    expect(markdown.match(/https:\/\/e\.com\//g)?.length).toBe(1);
  });

  test('counts a note\'s links and the body\'s together', async () => {
    const notes = '<?xml version="1.0"?><w:footnotes ' + W + ' ' + R + '><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>' + links(1100) + '</w:p></w:footnote></w:footnotes>';
    const body = '<w:p>' + links(1100) + '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>';
    await expect(convertDocx(await docx(body, { 'word/footnotes.xml': notes, 'word/_rels/footnotes.xml.rels': relsXml(url(8000)) }, rel(url(8000)))))
      .rejects.toThrow('too large to import: their targets, paths and diagram sources');
  }, 60000);
});

describe('grid tables', () => {
  // A grid table's column widths, as its source drew them, are stored in
  // the .docx, and import padded every line of it to them
  const withWidths = async (widths: string) => {
    const md = '+-----+-----+\n| a   | b   |\n+=====+=====+\n| c   | d   |\n+-----+-----+\n';
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    expect(custom).toContain('{"0":"5,5"}');
    zip.file('docProps/custom.xml', custom.replace('{"0":"5,5"}', '{"0":"' + widths + '"}'));
    return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
  };

  test('pads to the stored widths of the source', async () => {
    expect(await withWidths('9,5')).toBe('+---------+-----+\n| a       | b   |\n+=========+=====+\n| c       | d   |\n+---------+-----+\n');
  });

  test('pads no line by more than a thousand characters for stored widths', async () => {
    const markdown = await withWidths('20000000,5');
    expect(markdown).toBe('+-----+-----+\n| a   | b   |\n+=====+=====+\n| c   | d   |\n+-----+-----+\n');
  });
});
