import { describe, expect, spyOn, test, setDefaultTimeout } from 'bun:test';
import * as XLSX from '@e965/xlsx';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { formatNumber, formatSections } from './excel-number-format';
import { preprocessEmbeds } from './embed-preprocess';
import type { HtmlTableMeta } from './html-table-parser';
import { formatTableNumbers } from './table-number-format';
import { cellObject, MAX_XLSX_CELLS, MAX_XLSX_INFLATED, openXlsx, parseXlsx, valueCell, valueSheets, valueWorkbook, type XlsxParseOptions } from './xlsx-parser';
import { parseNumber } from './xlsx-xml';

// CI takes up to seven times as long as a laptop, past the 5 s a test has
setDefaultTimeout(120_000);

// A workbook as our reader reads it (see xlsx-workbook.ts), for a values
// file and an embed, against SheetJS, which read both before it

/** A part of an archive, deflated unless `stored`, with what its headers
 *  say of it where that isn't so, and its deflated data where that isn't
 *  its data's */
interface Part { name: string; data: Uint8Array | string; deflated?: Buffer; stored?: boolean; size?: number; compressed?: number; flags?: number; zip64?: boolean; descriptor?: boolean; at?: number }

function zip(parts: Part[], comment = ''): Uint8Array {
  const out: Buffer[] = [], directory: Buffer[] = [];
  let length = 0;
  const push = (bytes: Buffer) => { out.push(bytes); length += bytes.length; };
  for (const part of parts) {
    const data = Buffer.from(part.data as string);
    const body = part.stored ? data : part.deflated ?? zlib.deflateRawSync(data);
    const size = part.size ?? data.length, compressed = part.compressed ?? body.length;
    const name = Buffer.from(part.name);
    const at = part.at ?? length;
    const flags = (part.flags ?? 0) | (part.descriptor ? 8 : 0);
    const header = (central: boolean) => {
      const extra = part.zip64 ? Buffer.alloc(central ? 28 : 20) : Buffer.alloc(0);
      if (part.zip64) {
        extra.writeUInt16LE(1, 0);
        extra.writeUInt16LE(extra.length - 4, 2);
        extra.writeBigUInt64LE(BigInt(size), 4);
        extra.writeBigUInt64LE(BigInt(compressed), 12);
        if (central) extra.writeBigUInt64LE(BigInt(at), 20);
      }
      const fixed = Buffer.alloc(central ? 46 : 30);
      const shift = central ? 2 : 0;
      fixed.writeUInt32LE(central ? 0x02014b50 : 0x04034b50, 0);
      if (central) fixed.writeUInt16LE(20, 4);
      fixed.writeUInt16LE(20, 4 + shift);
      fixed.writeUInt16LE(flags, 6 + shift);
      fixed.writeUInt16LE(part.stored ? 0 : 8, 8 + shift);
      const known = central || !part.descriptor;
      fixed.writeUInt32LE(known ? zlib.crc32(data) : 0, 14 + shift);
      fixed.writeUInt32LE(part.zip64 ? 0xffffffff : known ? compressed : 0, 18 + shift);
      fixed.writeUInt32LE(part.zip64 ? 0xffffffff : known ? size : 0, 22 + shift);
      fixed.writeUInt16LE(name.length, 26 + shift);
      fixed.writeUInt16LE(extra.length, 28 + shift);
      if (central) fixed.writeUInt32LE(part.zip64 ? 0xffffffff : at, 42);
      return Buffer.concat([fixed, name, extra]);
    };
    directory.push(header(true));
    if (part.at !== undefined) continue;
    push(header(false));
    push(body);
    if (part.descriptor) {
      const descriptor = Buffer.alloc(16);
      [0x08074b50, zlib.crc32(data), compressed, size].forEach((value, i) => descriptor.writeUInt32LE(value, i * 4));
      push(descriptor);
    }
  }
  const start = length;
  directory.forEach(push);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(length - start, 12);
  end.writeUInt32LE(start, 16);
  end.writeUInt16LE(comment.length, 20);
  push(end);
  push(Buffer.from(comment));
  return new Uint8Array(Buffer.concat(out));
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATED = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';

interface Book {
  /** Each sheet's rows, or its whole part's XML */
  sheets: { name?: string; rows?: string; xml?: string; type?: string; target?: string }[];
  /** The shared strings' items, and the styles part's contents */
  strings?: string;
  styles?: string;
  workbook?: string;
  /** The workbook part's XML past its sheets */
  after?: string;
}

/** A workbook's parts, of the XML given */
function parts({ sheets, strings = '', styles = '', workbook = '', after = '' }: Book): Part[] {
  const target = (i: number) => sheets[i].target ?? 'worksheets/sheet' + (i + 1) + '.xml';
  return [
    { name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="' + TYPE + 'sheet.main+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="' + TYPE + 'sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="' + TYPE + 'styles+xml"/></Types>' },
    { name: 'xl/workbook.xml', data: '<workbook xmlns="' + MAIN + '" xmlns:r="' + RELATED + '">' + workbook + '<sheets>' + sheets.map((sheet, i) => '<sheet name="' + (sheet.name ?? 'S' + (i + 1)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets>' + after + '</workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((sheet, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + RELATED + '/' + (sheet.type ?? 'worksheet') + '" Target="' + target(i) + '"/>').join('') + '</Relationships>' },
    { name: 'xl/sharedStrings.xml', data: '<sst xmlns="' + MAIN + '">' + strings + '</sst>' },
    { name: 'xl/styles.xml', data: '<styleSheet xmlns="' + MAIN + '">' + styles + '</styleSheet>' },
    ...sheets.map((sheet, i) => ({ name: 'xl/' + target(i), data: sheet.xml ?? '<worksheet xmlns="' + MAIN + '"><sheetData>' + (sheet.rows ?? '') + '</sheetData></worksheet>' })),
  ];
}

/** How many parts there are before the sheets' */
const FIXED = 5;

const bookOf = (book: Book) => zip(parts(book));

type Cells = { name: string; cells: [address: string, cell: XLSX.CellObject, value: ReturnType<typeof valueCell>][] }[];

/** Each sheet's cells, as our reader has them */
function ours(bytes: Uint8Array): Cells {
  return valueWorkbook(bytes).sheets.map(sheet => ({
    name: sheet.name,
    cells: [...sheet.rowNumbers].flatMap((r, k) => Array.from(sheet.cols.subarray(sheet.cellStart[k], sheet.cellStart[k + 1]), (c, i) => {
      const cell = cellObject(sheet.cells, sheet.cellStart[k] + i);
      return [XLSX.utils.encode_cell({ r, c }), { ...cell }, valueCell(cell)] as Cells[number]['cells'][number];
    })),
  }));
}

const TEXT_WITH_ZERO = '0;0;0;"0"@';

/** A cell of SheetJS's, its error by its name, and its number as our own
 *  formatter shows it, which excel-number-format.test.ts checks */
function sheetJsCell({ t, v, w, z }: XLSX.CellObject, book: XLSX.WorkBook): XLSX.CellObject {
  if (t === 'n') w = formatNumber(formatSections(String(z ?? 'General')), v as number, Boolean(book.Workbook?.WBProps?.date1904));
  // It can't read a format of one quote, and takes this one's 0 for a
  // number's place, and the text for a number
  const text = typeof v === 'boolean' ? String(v).toUpperCase() : String(v ?? '');
  if ((t === 's' || t === 'b') && text && z === TEXT_WITH_ZERO) w = '0' + text;
  w ??= text;
  return { t, v: t === 'e' ? w : v, w, ...(z === undefined ? {} : { z }) };
}

/** The same, as SheetJS reads them, without those that show nothing */
function theirs(bytes: Uint8Array): Cells {
  const book = XLSX.read(Buffer.from(bytes), { type: 'buffer', cellNF: true, cellDates: false, dense: true, cellFormula: true });
  return book.SheetNames.map(name => {
    const rows = (book.Sheets[name] as { '!data'?: (XLSX.CellObject | undefined)[][] } | undefined)?.['!data'] ?? [];
    const cells: Cells[number]['cells'] = [];
    for (const r in rows) {
      for (const c in rows[r]) {
        const cell = rows[r][c];
        if (!cell || Number(r) < 0 || Number(c) < 0 || cell.t === 'z' || cell.v === undefined && cell.w === undefined) continue;
        const kept = sheetJsCell(cell, book);
        const value = valueCell({ ...kept });
        if (kept.w!.trim()) cells.push([XLSX.utils.encode_cell({ r: Number(r), c: Number(c) }), kept, value]);
      }
    }
    return { name, cells };
  });
}

/** Each cell's text by its address, of the first sheet */
const shown = (sheets: Cells) => Object.fromEntries(sheets[0].cells.map(([address, , value]) => [address, value.display]));

/** Random numbers from 0 to 1, the same each run */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NUMBERS = ['0', '1', '-1', '5', '42', '100', '0.5', '-0.004', '3.14159', '0.30000000000000004', '1234567.891', '12345678901234567890', '1E-9', '1.5e+300', '-2.5E-300', '9007199254740993', '0.1234567890123456789', '1e400', '.5', '5.', '+7', '-0', ' 12 ', '12abc', 'abc', '45000', '45000.75', '59', '60', '61', '2958465', '2958466', '2957003', '2957004', '-45000', '0.000011574', '1.005', '99999999999'];
const TEXTS = ['abc', 'a b', ' padded ', 'é漢😀', 'a&amp;b', '&lt;p&gt; &quot;q&quot; &apos;', '&#65;&#x42;', 'x_x000D_\ny', '_x0041_', '_x005F_x0041_', 'line\r\nline', 'tab\there', '5', '12.50', '&#160;', '1&amp;#50;'];
const FORMATS = ['0', '0.00', '0.000', '#', '#.##', '#,##0', '#,##0.00;(#,##0.00);"-"', '0%', '0.0%;;', ';;;', ';;;@', '0;-0;;@', '"n="@', '"n="0', '0.00E+00', '##0.0E+0', '# ?/?', 'yyyy-mm-dd', 'mmm d, yyyy h:mm AM/PM', '[h]:mm:ss', 'mm:ss.0', '[Red]0.0', '[&lt;5]"&lt;5";0', '[&gt;=100]0;[&lt;0]"neg";0.0', '$#,##0.00', '[$€-407] #,##0.00', '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)', '"', '[bad', 'General', 'General "x"', '"General"', '@', '0.0,', '00000', '000-00-0000', '""', ' ', '\\ \\ ', '*x', '_x_x', 'd.m', TEXT_WITH_ZERO, '?', '??', '"a"0"b"', 'y', 'ss', 'A/P'];

/** Text for an element, at times in more than one piece, or a CDATA section */
const pick = <T,>(next: () => number, list: readonly T[]): T => list[Math.floor(next() * list.length)];

/**
 * A random workbook in XML by hand, as valid writers may have it, and in
 * ways SheetJS reads as we do: references, rows and cells left out, in
 * either quote, elements with a prefix, cells out of order or given twice,
 * each type of value, with a value or without, formulas, shared and of
 * arrays, strings in runs and with a phonetic guide, builtin, custom and
 * missing formats, and dates from 1904
 */
function randomBook(next: () => number, seen: Map<string, number>, merges: string[] = []): Uint8Array {
  const saw = (what: string) => { seen.set(what, (seen.get(what) ?? 0) + 1); };
  const chance = (p: number, what: string) => { const hit = next() < p; if (hit) saw(what); return hit; };
  const from = <T,>(list: readonly T[]) => pick(next, list);
  const strings: string[] = [];
  for (let i = 0; i < 12; i++) {
    const t = (text = from(TEXTS)) => '<t' + from(['', ' xml:space="preserve"']) + '>' + text + '</t>';
    const guide = '<rPh sb="0" eb="1"><t>GUIDE</t></rPh><phoneticPr fontId="1"/>';
    if (chance(0.3, 'runs')) strings.push('<si>' + '<r><rPr><b/></rPr>' + t() + '</r><r>' + t() + '</r>' + (chance(0.3, 'guide in runs') ? guide : '') + '</si>');
    else if (chance(0.1, 'CDATA')) strings.push('<si><t>a<![CDATA[<b> & ]]>c</t></si>');
    else strings.push('<si>' + t() + (chance(0.2, 'guide') ? guide : '') + '</si>');
  }
  if (chance(0.3, 'an empty string')) strings.push('<si><t></t></si>');
  // Styles of builtin formats, of the workbook's own, some past SheetJS's
  // 392, and of one it hasn't
  const own = Array.from({ length: 8 }, (_, i) => ({ id: chance(0.2, 'a format past 392') ? 400 + i : chance(0.1, 'a builtin format redefined') ? 1 + i : 164 + i, code: from(FORMATS) }));
  // Builtin formats SheetJS has in its table: it reads the first cell in
  // one of the rest as in none (see below)
  const builtin = [0, 1, 2, 3, 4, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 37, 38, 39, 40, 45, 46, 47, 48, 49, 56];
  const ids = Array.from({ length: 14 }, (_, i) => (i === 0 && next() < 0.7 ? 0 : next() < 0.5 ? from(own).id : from(builtin)));
  const escaped = (code: string) => code.replace(/&(?!lt;|gt;)/g, '&amp;').replace(/"/g, '&quot;');
  const styles = '<numFmts count="8">' + own.map(({ id, code }) => '<numFmt numFmtId="' + id + '" formatCode="' + escaped(code) + '"/>').join('') + '</numFmts>'
    + '<cellStyleXfs count="1"><xf numFmtId="9"/></cellStyleXfs><cellXfs>' + ids.map(id => (next() < 0.8 ? '<xf numFmtId="' + id + '" fontId="0"/>' : '<xf numFmtId=\'' + id + '\'><alignment horizontal="left"/></xf>')).join('') + '</cellXfs>';
  const sheet = () => {
    const x = chance(0.2, 'a prefix') ? 'x:' : '';
    const q = chance(0.2, 'apostrophes') ? '\'' : '"';
    const tag = (name: string, attributes: string[], inner: string | undefined) => '<' + x + name + attributes.map(a => ' ' + a).join('') + (inner === undefined ? '/>' : '>' + inner + '</' + x + name + '>');
    const is = (name: string, value: string | number) => name + '=' + q + value + q;
    const rows: string[] = [];
    let r = 0;
    for (let k = 0; k < 8; k++) {
      r += chance(0.2, 'a gap') ? 5 : 1;
      if (chance(0.04, 'a row out of order')) r = 1 + Math.floor(next() * r);
      let c = -1;
      const cells: string[] = [];
      for (let j = 0; j < 5; j++) {
        c += chance(0.1, 'a cell left out') ? 3 : 1;
        if (chance(0.05, 'a cell given twice')) c = Math.max(0, c - 1);
        const attributes: string[] = [];
        if (chance(0.15, 'a cell with no reference')) c = c === -1 ? 0 : c;
        else attributes.push(is('r', XLSX.utils.encode_cell({ r: r - 1, c })));
        // Without a reference, a cell is the next one's place
        const placed = attributes.length > 0;
        if (!placed && cells.length === 0) c = 0;
        else if (!placed) c = last + 1;
        const s = Math.floor(next() * 16);
        if (next() < 0.7) attributes.push(is('s', s));
        const type = from(['', '', 'n', 's', 's', 'b', 'e', 'str', 'inlineStr', 'd', 'none']);
        saw('type ' + type);
        const f = chance(0.2, 'a formula') ? from([
          () => tag('f', [], 'A1+1'),
          () => { saw('a shared formula'); return tag('f', ['t="shared"', 'ref="A1:A9"', 'si="' + Math.floor(next() * 2) + '"'], '$B$1*2'); },
          () => { saw('a shared formula\'s other cell'); return tag('f', ['t="shared"', 'si="' + Math.floor(next() * 2) + '"'], undefined); },
          () => { saw('an array formula'); return tag('f', ['t="array"', 'ref="' + XLSX.utils.encode_range({ s: { r: r - 1, c }, e: { r: r - 1 + Math.floor(next() * 5), c: c + Math.floor(next() * 3) } }) + '"'], 'C1:C9'); },
        ])() : '';
        const v = (text: string) => (chance(0.15, 'no value') ? from(['', tag('v', [], undefined), tag('v', [], '')]) : tag('v', [], text));
        let inner: string;
        if (type === 'none') inner = f;
        else if (type === '' || type === 'n') inner = f + v(from(NUMBERS));
        else if (type === 's') inner = v(String(Math.floor(next() * strings.length)));
        else if (type === 'b') inner = f + v(from(['0', '1', 'true', 'false']));
        else if (type === 'e') inner = f + v(from(['#N/A', '#DIV/0!', '#REF!', '#SPILL!', '#NUM!']));
        // SheetJS decodes a formula's string twice (see below)
        else if (type === 'str') inner = f + v(from(TEXTS.filter(text => !/&amp;|_x005F_|&#160;/.test(text))));
        else if (type === 'd') inner = tag('v', [], from(['2024-02-29', '2024-02-29T12:30:00', '2024-02-29T12:30:15.250', '1900-01-05', '12:30:00', '1904-01-02', '2024-02-29T00:00:00Z']));
        else inner = next() < 0.9 ? from([tag('is', [], tag('t', [], from(TEXTS))), tag('is', [], tag('r', [], tag('t', [], 'a')) + tag('r', [], tag('t', [], from(TEXTS))))]) : '';
        if (type && type !== 'none') attributes.push(is('t', type));
        cells.push(tag('c', attributes, inner || next() < 0.5 ? inner : undefined));
        last = c;
      }
      const row = cells.join(chance(0.2, 'blanks between cells') ? '\n  ' : '');
      rows.push(tag('row', [...(chance(0.15, 'a row with no number') && !rows.at(-1)?.endsWith('/>') && r === lastRow + 1 ? [] : [is('r', r)]), ...(next() < 0.3 ? [is('spans', '1:5'), is('ht', 15)] : [])], row));
      lastRow = r;
    }
    lastRow = 0;
    return '<?xml version="1.0"?>\n<' + x + 'worksheet xmlns' + (x ? ':x' : '') + '="' + MAIN + '"><' + x + 'dimension ref="A1"/><' + x + 'sheetData>' + rows.join('') + '</' + x + 'sheetData>' + tag('mergeCells', [], merges.map(ref => tag('mergeCell', [is('ref', ref)], undefined)).join('')) + '</' + x + 'worksheet>';
  };
  let last = -1, lastRow = 0;
  return bookOf({
    strings: strings.join(''), styles,
    workbook: chance(0.2, 'dates from 1904') ? '<workbookPr date1904="' + from(['1', 'true']) + '"/>' : '<workbookPr/>',
    // As Excel 2013 and later write of a workbook, after its own workbookPr
    after: chance(0.3, 'a workbookPr in an extension') ? '<extLst><ext uri="{140A7094-0E35-4892-8432-C4D2E57EDEB5}" xmlns:x15="http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"><x15:workbookPr chartTrackingRefBase="1"/></ext></extLst>' : '',
    sheets: Array.from({ length: 1 + Math.floor(next() * 3) }, (_, i) => ({ name: from(['Results', 'A &amp; B', 'é']) + i, xml: sheet() })),
  });
}

describe('a workbook\'s cells, against SheetJS\'s', () => {
  test('are the same of 3000 random workbooks in XML by hand', () => {
    const next = random(20270301);
    const seen = new Map<string, number>();
    const kinds = new Map<string, number>();
    let cells = 0;
    for (let i = 0; i < 3000; i++) {
      const bytes = randomBook(next, seen);
      const read = ours(bytes);
      expect({ i, read }).toEqual({ i, read: theirs(bytes) });
      for (const sheet of read) {
        for (const [, cell, value] of sheet.cells) {
          cells++;
          const kind = cell.t + ' ' + (value.value.kind === 'number' ? value.value.excel?.kind : value.date ? 'date' : 'text');
          kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
        }
      }
    }
    expect(cells).toBeGreaterThan(100_000);
    // Enough of each kind of cell, and of each way to write one
    for (const kind of ['n number', 'n percent', 'n scientific', 'n currency', 'n date', 'n text', 's text', 'b text', 'e text']) expect([kind, (kinds.get(kind) ?? 0) > 500]).toEqual([kind, true]);
    expect([...seen].filter(([, count]) => count < 250)).toEqual([]);
    expect(seen.size).toBeGreaterThan(30);
  }, 120_000);
});

test('a cell\'s value is SheetJS\'s where it has more than one, or cells are past the sheet\'s data', () => {
  const string = '<is><t>in</t></is>';
  const rows = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1">' + string + '<v>3</v></c><c r="C1" t="inlineStr"><v>4</v>' + string + '</c><c r="D1" t="inlineStr">' + string + '<v>4</v></c><c r="E1" t="n"><v>5</v><v>6</v></c><c r="F1" t="s"><v>0</v>' + string + '</c><c r="G1" t="inlineStr"><v>4</v></c></row>';
  const bytes = bookOf({ strings: '<si><t>a</t><r><t>b</t></r></si>', sheets: [{ xml: '<worksheet><sheetData>' + rows + '</sheetData><extLst><c r="H1"><v>7</v></c></extLst></worksheet>' }] });
  expect(shown(ours(bytes))).toEqual({ A1: 'a', B1: '3', C1: 'in', D1: 'in', E1: '5', F1: 'a' });
  expect(ours(bytes)).toEqual(theirs(bytes));
});

describe('a workbook\'s cells, other than SheetJS\'s', () => {
  // Valid XML SheetJS misreads: what we show of the first sheet, and it.
  // Where it changes to agree, its reading here fails, so this list is what
  // differs
  const cases: [what: string, book: Book, ours: Record<string, string>, theirs: Record<string, string>][] = [
    ['a formula\'s string is decoded once', { sheets: [{ rows: '<row r="1"><c r="A1" t="str"><v>&amp;lt;</v></c><c r="B1" t="str"><v>a&#160;b</v></c><c r="C1" t="str"><v>_x005F_x0041_</v></c></row>' }] },
      { A1: '&lt;', B1: 'a\u00a0b', C1: '_x0041_' }, { A1: '<', B1: 'a\ufffdb', C1: 'A' }],
    ['a character past 65535 written as a number', { sheets: [{ rows: '<row r="1"><c r="A1" t="inlineStr"><is><t>&#x1F600;</t></is></c></row>' }] }, { A1: '😀' }, { A1: '\uf600' }],
    ['a cell in a comment isn\'t there', { sheets: [{ rows: '<row r="1"><!-- <c r="A1"><v>1</v></c> --><c r="B1"><v><!-- 7 -->2</v></c><!-- </row></sheetData> --><c r="C1"><v>3</v></c></row>' }] }, { B1: '2', C1: '3' }, { A1: '1', B1: '#NUM!' }],
    ['a number in a CDATA section, and text in runs', { sheets: [{ rows: '<row r="1"><c r="A1" t="inlineStr"><is><r><t>a</t></r><r><t><![CDATA[<b>]]></t></r></is></c></row>' }] }, { A1: 'a<b>' }, { A1: 'a' }],
    ['a line break or tab after a cell\'s name', { sheets: [{ rows: '<row r="1"><c\nr="A1"><v>1</v></c><c\tr="B1"><v>2</v></c><c r="C1"><v>3</v></c ></row >' }] }, { A1: '1', B1: '2', C1: '3' }, { C1: '3' }],
    ['a reference in lowercase, or with entities', { sheets: [{ rows: '<row r="1"><c r="b1"><v>1</v></c><c r="&#67;1"><v>2</v></c></row>' }] }, { B1: '1', C1: '2' }, {}],
    ['a > in an attribute', { styles: '<cellXfs><xf numFmtId="9"/></cellXfs>', sheets: [{ rows: '<row r="1"><c r="A1" note="a>b" s="0"><v>1</v></c></row>' }] }, { A1: '100%' }, { A1: '1' }],
    ['a row with no cells or number counts as one', { sheets: [{ rows: '<row/><row><c><v>1</v></c></row>' }] }, { A2: '1' }, { A1: '1' }],
    ['a string that\'s empty, or has an attribute, counts as one', { strings: '<si/><si xml:space="preserve"><t>a</t></si><si><t/><phoneticPr fontId="1"/></si><si><t>b</t></si>', sheets: [{ rows: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>' }] },
      { B1: 'a', D1: 'b' }, { B1: '<phoneticPr fontId="1"/>', C1: 'b' }],
    // Each of these loses SheetJS the sheet's every cell
    ['a string the workbook hasn\'t is only its cell\'s', { strings: '<si><t>a</t></si>', sheets: [{ rows: '<row r="1"><c r="A1" t="s"><v>9</v></c><c r="B1"><v>1</v></c></row>' }] }, { B1: '1' }, {}],
    ['a shared formula that goes off the sheet', { sheets: [{ rows: '<row r="1"><c r="B1"><f t="shared" ref="A1:B1" si="0">A1*2</f><v>1</v></c><c r="A1"><f t="shared" si="0"/><v>2</v></c></row>' }] }, { A1: '2', B1: '1' }, {}],
    ['a date with no value', { sheets: [{ rows: '<row r="1"><c r="A1" t="d"/><c r="B1"><v>1</v></c></row>' }] }, { B1: '1' }, {}],
    // SheetJS gives the first cell in one of these no format
    ['a builtin currency format the workbook leaves out', { styles: '<cellXfs><xf numFmtId="0"/><xf numFmtId="7"/></cellXfs>', sheets: [{ rows: '<row r="1"><c r="A1" s="1"><v>5</v></c><c r="B1" s="1"><v>5</v></c></row>' }] }, { A1: '$5.00', B1: '$5.00' }, { A1: '5', B1: '$5.00' }],
    ['a format of thousands of characters, which Excel refuses, is General', { styles: '<numFmts><numFmt numFmtId="200" formatCode="0&quot;' + 'x'.repeat(5000) + '&quot;"/></numFmts><cellXfs><xf numFmtId="200"/></cellXfs>', sheets: [{ rows: '<row r="1"><c r="A1" s="0"><v>1</v></c></row>' }] }, { A1: '1' }, { A1: '1' + 'x'.repeat(5000) }],
    ['more formats than SheetJS has places for', { styles: '<numFmts>' + Array.from({ length: 400 }, (_, i) => '<numFmt numFmtId="' + (1000 + i) + '" formatCode="&quot;' + i + ' &quot;0"/>').join('') + '</numFmts><cellXfs><xf numFmtId="1000"/><xf numFmtId="1399"/></cellXfs>', sheets: [{ rows: '<row r="1"><c r="A1" s="0"><v>1</v></c><c r="B1" s="1"><v>1</v></c></row>' }] },
      { A1: '0 1', B1: '399 1' }, { A1: '0 1', B1: '1' }],
  ];
  for (const [what, book, own, other] of cases) {
    test(what, () => {
      const bytes = bookOf(book);
      expect(shown(ours(bytes))).toEqual(own);
      expect(shown(theirs(bytes))).toEqual(other);
    });
  }

  test('two sheets of one name, each with its own', () => {
    const bytes = bookOf({ sheets: [{ name: 'S', rows: '<row r="1"><c r="A1"><v>1</v></c></row>' }, { name: 'S', rows: '<row r="1"><c r="A1"><v>2</v></c></row>' }] });
    expect(ours(bytes).map(sheet => sheet.cells.map(([, cell]) => cell.v))).toEqual([[1], [2]]);
    expect(theirs(bytes).map(sheet => sheet.cells.map(([, cell]) => cell.v))).toEqual([[2], [2]]);
  });
});

describe('a workbook\'s parts', () => {
  // C1 is a string SheetJS reads otherwise (see above), as an archive we
  // can't read it does
  const rows = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"><v>0.5</v></c><c r="C1" t="str"><v>&amp;lt;</v></c></row>';
  const book: Book = { strings: '<si><t>é</t></si>', styles: '<cellXfs><xf numFmtId="0"/><xf numFmtId="9"/></cellXfs>', sheets: [{ rows }] };
  const want = { A1: 'é', B1: '50%', C1: '&lt;' };
  const other = { ...want, C1: '<' };
  const change = (how: (part: Part) => Part) => zip(parts(book).map(how));

  test('are read however the archive has them, as SheetJS reads them', () => {
    for (const [i, bytes] of [
      bookOf(book),
      change(part => ({ ...part, stored: true })),
      change(part => ({ ...part, descriptor: true })),
      // In UTF-16, and with a byte order mark
      change(part => ({ ...part, data: Buffer.from('\ufeff' + part.data, 'utf16le') })),
      change(part => ({ ...part, data: '\ufeff' + part.data })),
      // Names in another case, with \, and targets from the archive's root
      change(part => ({ ...part, name: part.name.replace('sheet1', 'SHEET1') })),
      change(part => ({ ...part, name: part.name.replace(/\//g, '\\') })),
      change(part => ({ ...part, data: String(part.data).replace('Target="', 'Target="/xl/') })),
      change(part => ({ ...part, data: String(part.data).replace('Target="', 'Target="xl/') })),
      // Strict OOXML's namespaces and relationships
      change(part => ({ ...part, data: String(part.data).replaceAll(RELATED, 'http://purl.oclc.org/ooxml/officeDocument/relationships').replaceAll(MAIN, 'http://purl.oclc.org/ooxml/spreadsheetml/main') })),
      // Elements with a prefix, as some writers have them
      change(part => ({ ...part, data: part.name.startsWith('xl/') && !part.name.endsWith('.rels') ? String(part.data).replace(/<(\/?)(?=\w)/g, '<$1m:').replaceAll('xmlns=', 'xmlns:m=') : part.data })),
      // A sheet that names no part, read by its place
      change(part => ({ ...part, data: String(part.data).replace('Id="rId1"', 'Id="other"') })),
      zip(parts(book), 'a comment'),
    ].entries()) {
      expect([i, shown(ours(bytes)), shown(theirs(bytes))]).toEqual([i, want, other]);
    }
  });

  test('are read where SheetJS doesn\'t', () => {
    for (const bytes of [
      // ZIP64's sizes and places in the directory's extra field
      change(part => ({ ...part, zip64: true })),
      change(part => ({ ...part, data: Buffer.from('\ufeff' + part.data, 'utf16le').swap16() })),
      change(part => ({ ...part, data: Buffer.from(String(part.data), 'utf16le') })),
      // Strings and styles no content type names, by their relationships
      change(part => (part.name === '[Content_Types].xml' ? { ...part, data: String(part.data).replace(/<Override PartName="\/xl\/s[^>]*>/g, '') } : part.name.endsWith('workbook.xml.rels') ? { ...part, data: String(part.data).replace('</Rel', '<Relationship Id="s" Type="' + RELATED + '/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="t" Type="' + RELATED + '/styles" Target="styles.xml"/></Rel') } : part)),
      // A workbook elsewhere, by the archive's relationships
      zip([...parts(book).filter(part => part.name !== '[Content_Types].xml').map(part => ({ ...part, name: part.name.replace('xl/', 'other/') })),
        { name: '_rels/.rels', data: '<Relationships><Relationship Id="a" Type="' + RELATED + '/officeDocument" Target="/other/workbook.xml"/></Relationships>' }]
        .map(part => (part.name === 'other/_rels/workbook.xml.rels' ? { ...part, data: String(part.data).replace('</Rel', '<Relationship Id="s" Type="' + RELATED + '/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="t" Type="' + RELATED + '/styles" Target="styles.xml"/></Rel') } : part))),
      // A target up a folder and back, and a name with a space, written %20
      change(part => ({ ...part, data: String(part.data).replace('Target="', 'Target="./../xl/') })),
      change(part => ({ ...part, name: part.name.replace('sheet1', 'sheet 1'), data: String(part.data).replace('sheet1.xml', 'sheet%201.xml') })),
      // A part that isn't read broken, as a picture
      zip([...parts(book), { name: 'xl/media/a.png', data: 'x', flags: 1 }]),
    ]) {
      expect(shown(ours(bytes))).toEqual(want);
      let read: Record<string, string> = {};
      try {
        read = shown(theirs(bytes));
      } catch { /* none at all */ }
      expect(read).not.toEqual(other);
    }
  });

  test('of a chart\'s, dialog\'s or macro\'s sheet have no cells, as SheetJS has it, and later sheets are read', () => {
    for (const type of ['chartsheet', 'dialogsheet']) {
      const bytes = bookOf({ sheets: [{ name: 'Chart', type, target: 'chartsheets/sheet1.xml', xml: '<chartsheet xmlns="' + MAIN + '"><sheetData>' + rows + '</sheetData></chartsheet>' }, { rows: '<row r="1"><c r="A1"><v>7</v></c></row>' }] });
      expect(ours(bytes)).toEqual(theirs(bytes));
      expect(ours(bytes).map(sheet => sheet.cells.length)).toEqual([0, 1]);
    }
  });

  test('missing leave their sheet with no cells, as SheetJS has it', () => {
    const bytes = zip(parts({ sheets: [{ rows }, { rows: '<row r="1"><c r="A1"><v>7</v></c></row>' }, { rows: '' }, { xml: '<worksheet><sheetData/><sheetData><row><c><v>1</v></c></row></sheetData></worksheet>' }] }).filter(part => part.name !== 'xl/worksheets/sheet1.xml'));
    expect(ours(bytes).map(sheet => sheet.cells.length)).toEqual([0, 1, 0, 0]);
    expect(theirs(bytes).map(sheet => sheet.cells.length)).toEqual([0, 1, 0, 0]);
  });

  test('of the workbooks in test/fixtures are read as SheetJS reads them', () => {
    let cells = 0;
    for (const name of ['embed.xlsx', 'openxlsx.xlsx']) {
      const bytes = new Uint8Array(readFileSync(join(import.meta.dir, '../test/fixtures/tables', name)));
      const read = ours(bytes);
      expect(read).toEqual(theirs(bytes));
      for (const sheet of read) cells += sheet.cells.length;
    }
    expect(cells).toBeGreaterThan(70);
  });

  test('that make no workbook are refused, saying why, as a values file and as an embed', () => {
    const refused = (bytes: Uint8Array) => [valueWorkbook, parseXlsx].map(read => {
      try {
        read(bytes);
      } catch (e) {
        return (e as Error).message;
      }
      return 'read';
    });
    const both = (message: string) => [message, message];
    const other = both('It isn\'t an Excel .xlsx workbook. Save it as .xlsx in Excel.');
    const made = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(made, XLSX.utils.aoa_to_sheet([['key', 'n'], ['a', 1.5]]), 'First');
    const as = (bookType: XLSX.BookType) => new Uint8Array(XLSX.write(made, { type: 'array', bookType }));
    for (const bookType of ['xlsb', 'ods', 'csv', 'html', 'xlml'] as const) expect([bookType, refused(as(bookType))]).toEqual([bookType, other]);
    for (const bookType of ['biff8', 'biff5'] as const) expect([bookType, refused(as(bookType))]).toEqual([bookType, both('It\'s an older Excel workbook (.xls). Save it as .xlsx in Excel.')]);
    // As Excel writes one with a password, in a compound file of two parts
    const locked = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(locked, '/EncryptionInfo', Buffer.from('info'));
    XLSX.CFB.utils.cfb_add(locked, '/EncryptedPackage', Buffer.alloc(5000, 7));
    expect(refused(new Uint8Array(XLSX.CFB.write(locked, { type: 'buffer' }) as Buffer))).toEqual(both('The workbook has a password. Save it without one in Excel.'));
    for (const bytes of [new Uint8Array(0), Buffer.from('PK'), new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from('a,b\n1,2'), zip([{ name: 'a.txt', data: 'a' }])]) {
      if (bytes.length !== 2) expect(refused(bytes)).toEqual(other);
      else expect(refused(bytes)).toEqual(both('The workbook is not a readable archive'));
    }
    expect(refused(Buffer.from('PK\x03\x04 cut short'))).toEqual(both('The workbook is not a readable archive'));
    expect(refused(change(part => ({ ...part, flags: part.name.includes('sheet1') ? 1 : 0 })))).toEqual(both('Unsupported ZIP encryption'));
    expect(refused(bookOf(book).subarray(0, 900))).toEqual(both('The workbook is not a readable archive'));
  });
});

/**
 * An embedded table made from SheetJS's workbook, as embeds were, without
 * its cells' kinds: each cell of the range, or of the rectangle of those
 * there are, and merged cells cut to it
 */
function sheetJsTable(book: XLSX.WorkBook, sheet: number, { range, headers = 1 }: XlsxParseOptions): HtmlTableMeta {
  const cells = book.Sheets[book.SheetNames[sheet]];
  const places = Object.keys(cells).filter(key => !key.startsWith('!')).map(XLSX.utils.decode_cell);
  const { s, e } = range ? XLSX.utils.decode_range(range) : {
    s: { r: Math.min(...places.map(({ r }) => r)), c: Math.min(...places.map(({ c }) => c)) },
    e: { r: Math.max(...places.map(({ r }) => r)), c: Math.max(...places.map(({ c }) => c)) },
  };
  if (!range && !places.length) throw new Error('Sheet is empty');
  const merges = (cells['!merges'] ?? []).filter(m => m.s.r <= e.r && m.e.r >= s.r && m.s.c <= e.c && m.e.c >= s.c);
  const rows: HtmlTableMeta['rows'] = [];
  for (let r = s.r; r <= e.r; r++) {
    const row: HtmlTableMeta['rows'][number]['cells'] = [];
    for (let c = s.c; c <= e.c; c++) {
      const merge = merges.findLast(m => r >= m.s.r && r <= m.e.r && c >= m.s.c && c <= m.e.c);
      const [r0, c0] = merge ? [Math.max(merge.s.r, s.r), Math.max(merge.s.c, s.c)] : [r, c];
      if (r !== r0 || c !== c0) continue;
      const found = merge && (r0 !== merge.s.r || c0 !== merge.s.c) ? undefined : cells[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
      const cell = found && sheetJsCell(found, book);
      const text = cell?.w ?? '';
      const colspan = merge ? Math.min(merge.e.c, e.c) - c + 1 : 1, rowspan = merge ? Math.min(merge.e.r, e.r) - r + 1 : 1;
      row.push({
        runs: [{ type: 'text', text }],
        ...(cell ? { source: { kind: 'text' as const, display: text, ...(typeof cell.v === 'number' ? { rawValue: cell.v } : {}), sourceFormat: cell.z as string } } : {}),
        ...(colspan > 1 ? { colspan } : {}), ...(rowspan > 1 ? { rowspan } : {}),
      });
    }
    rows.push({ cells: row, header: r - s.r < headers });
  }
  return { rows };
}

/** A table without its cells' kinds, by which some keep no number */
function withoutKinds(table: HtmlTableMeta, other: HtmlTableMeta): HtmlTableMeta {
  return { rows: table.rows.map((row, r) => ({ ...row, cells: row.cells.map(({ source, ...cell }, c) => {
    if (!source) return cell;
    const theirs = other.rows[r]?.cells[c]?.source;
    return { ...cell, source: { ...source, kind: 'text' as const, ...(source.rawValue === undefined && theirs?.rawValue !== undefined && /^(?:date|identifier|text)$/.test(source.kind) ? { rawValue: theirs.rawValue } : {}) } };
  }) })) };
}

describe('an embedded table, against one of SheetJS\'s cells', () => {
  const sameTables = (bytes: Uint8Array, asks: (sheets: number) => { sheet?: number; range?: string; headers?: number }[], what: string) => {
    const book = XLSX.read(Buffer.from(bytes), { type: 'buffer', cellNF: true, cellDates: false });
    const table = openXlsx(bytes);
    let tables = 0;
    for (const { sheet = 0, ...ask } of asks(book.SheetNames.length)) {
      const read = (from: () => HtmlTableMeta) => {
        try {
          return from();
        } catch (e) {
          return (e as Error).message;
        }
      };
      // SheetJS gives no fonts, so without ours, whose text is the same
      const own = read(() => table({ ...ask, sheet: String(sheet + 1), textFormatting: false }));
      const styled = read(() => table({ ...ask, sheet: String(sheet + 1) }));
      const texts = (of: string | HtmlTableMeta) => typeof of === 'string' ? of : of.rows.map(row => row.cells.map(cell => cell.runs.map(run => run.text).join('')));
      expect(texts(styled)).toEqual(texts(own));
      const theirs = read(() => sheetJsTable(book, sheet, ask));
      expect({ what, sheet, ask, table: typeof own === 'string' || typeof theirs === 'string' ? own : withoutKinds(own, theirs) }).toEqual({ what, sheet, ask, table: theirs });
      if (typeof own !== 'string') tables++;
    }
    return tables;
  };

  test('is the same of 1500 random workbooks in XML by hand', () => {
    const next = random(20261221);
    const seen = new Map<string, number>();
    let tables = 0;
    for (let i = 0; i < 1500; i++) {
      const range = (r = Math.floor(next() * 12), rows = 12) => {
        const c = Math.floor(next() * 5);
        return XLSX.utils.encode_cell({ r, c }) + ':' + XLSX.utils.encode_cell({ r: r + Math.floor(next() * rows), c: c + Math.floor(next() * 5) });
      };
      // Merges in rows of their own, so they don't overlap
      const merges = [0, 4, 8, 12].filter(() => next() < 0.5).map(r => range(r, 4));
      const bytes = randomBook(next, seen, merges);
      tables += sameTables(bytes, sheets => [{}, { range: range() }, { sheet: sheets - 1, headers: Math.floor(next() * 4) }, { sheet: Math.floor(next() * sheets), range: range() }], 'book ' + i);
    }
    expect(tables).toBeGreaterThan(5900);
  }, 120_000);

  test('is the same of the workbooks in test/fixtures', () => {
    let tables = 0;
    for (const name of ['embed.xlsx', 'openxlsx.xlsx']) {
      const bytes = new Uint8Array(readFileSync(join(import.meta.dir, '../test/fixtures/tables', name)));
      tables += sameTables(bytes, sheets => Array.from({ length: sheets }, (_, sheet) => [{ sheet }, { sheet, range: 'B1:D9', headers: 2 }]).flat(), name);
    }
    expect(tables).toBeGreaterThan(5);
  });

  test('is one of no cells of a chart\'s sheet, of which SheetJS gives its chart\'s numbers', () => {
    const bytes = bookOf({ sheets: [{ name: 'Chart', type: 'chartsheet', target: 'chartsheets/sheet1.xml', xml: '<chartsheet xmlns="' + MAIN + '"/>' }, { rows: '<row r="1"><c r="A1"><v>7</v></c></row>' }] });
    expect(() => parseXlsx(bytes)).toThrow('Sheet is empty');
    expect(parseXlsx(bytes, { sheet: '2' }).rows[0].cells[0].runs[0].text).toBe('7');
  });

  test('holds a sheet\'s cells that show nothing, at its edges too', () => {
    const bytes = bookOf({ styles: '<numFmts><numFmt numFmtId="200" formatCode=";;;"/></numFmts><cellXfs><xf numFmtId="200"/></cellXfs>', sheets: [{ rows: '<row r="2"><c r="B2" s="0"><v>5</v></c><c r="C2"><v>1</v></c></row><row r="4"><c r="D4" t="str"><v></v></c><c r="F4" s="0"/></row>' }] });
    expect(parseXlsx(bytes).rows.map(row => row.cells.map(cell => cell.runs[0].text))).toEqual([['', '1', ''], ['', '', ''], ['', '', '']]);
  });

  test('is the second\'s of two sheets of one name, by its number', () => {
    const bytes = bookOf({ sheets: [{ name: 'S', rows: '<row r="1"><c r="A1"><v>1</v></c></row>' }, { name: 'S', rows: '<row r="1"><c r="A1"><v>2</v></c></row>' }] });
    expect(['S', '1', '2'].map(sheet => parseXlsx(bytes, { sheet }).rows[0].cells[0].runs[0].text)).toEqual(['1', '1', '2']);
  });
});

describe('an embed of a workbook made to be read slowly', () => {
  /** Quickly on a machine seven times slower than a laptop too, which takes
   *  each of these at most half a second */
  const quickly = (run: () => void) => {
    const start = performance.now();
    run();
    expect(performance.now() - start).toBeLessThan(6000);
  };
  const cell = '<row r="1"><c r="A1"><v>1</v></c></row>';
  const merged = (refs: string[], rows = cell) => bookOf({ sheets: [{ xml: '<worksheet><sheetData>' + rows + '</sheetData><mergeCells>' + refs.map(ref => '<mergeCell ref="' + ref + '"/>').join('') + '</mergeCells></worksheet>' }] });

  test('of 500,000 merged cells, apart from its range, in it, or over each other', () => {
    const n = 500_000;
    const apart = merged(Array.from({ length: n }, (_, i) => 'B' + (2 * i % 1_000_000 + 1) + ':C' + (2 * i % 1_000_000 + 2)));
    quickly(() => expect(parseXlsx(apart).rows.length).toBe(1));
    // Each directive reads them again, at the cost of the workbook's bytes
    const table = openXlsx(apart);
    quickly(() => { for (let i = 0; i < 20; i++) table({ range: 'A1:A3' }); });
    for (const ref of ['A1:XFD1048576', 'A1:B2', 'A1', 'A1:A1']) {
      const over = merged(Array.from({ length: n }, () => ref));
      quickly(() => expect(() => parseXlsx(over, { range: 'A1:C9' })).toThrow('Merged cells overlap too much to embed'));
    }
    quickly(() => expect(parseXlsx(merged(['', 'x', 'A1:', 'A:B', '1:2', '#REF!', 'A0:B0', 'ZZZZZZZZZZ1:A2', 'A' + '9'.repeat(1e6)])).rows[0].cells.length).toBe(1));
  });

  test('of a cell at the sheet\'s last place, alone or with one at its first', () => {
    const last = '<row r="1048576"><c r="XFD1048576"><v>2</v></c></row>';
    quickly(() => expect(parseXlsx(bookOf({ sheets: [{ rows: last }] })).rows).toHaveLength(1));
    quickly(() => expect(() => parseXlsx(bookOf({ sheets: [{ rows: cell + last }] }))).toThrow('Range A1:XFD1048576 is too large to embed (limit ' + MAX_XLSX_CELLS + ' cells)'));
  });

  test('of 200,000 defined names, and of one of a million characters', () => {
    const named = (names: string) => zip(parts({ sheets: [{ rows: cell }], after: '<definedNames>' + names + '</definedNames>' }));
    const many = named(Array.from({ length: 200_000 }, (_, i) => '<definedName name="n' + i + '" localSheetId="' + i + '">S1!A1</definedName>').join('') + '<definedName name="last">S1!$A$1</definedName>');
    quickly(() => expect(parseXlsx(many, { range: 'LAST' }).rows[0].cells[0].runs[0].text).toBe('1'));
    for (const ref of ['\'' + '\'\''.repeat(500_000), 'a'.repeat(1_000_000), '$'.repeat(1_000_000), 'A1:'.repeat(300_000), 'S1!A' + '1'.repeat(1_000_000)]) {
      quickly(() => expect(() => parseXlsx(named('<definedName name="x">' + ref + '</definedName>'), { range: 'x' })).toThrow());
    }
  });

  test('of formats and strings of thousands of characters, in each of 100,000 cells', () => {
    const rows = (style: string) => Array.from({ length: 1000 }, (_, r) => '<row r="' + (r + 1) + '">' + ('<c s="0" t="' + style + '"><v>0</v></c>').repeat(100) + '</row>').join('');
    const formatted = (code: string) => '<numFmts><numFmt numFmtId="200" formatCode="' + code + '"/></numFmts><cellXfs><xf numFmtId="200"/></cellXfs>';
    const strings = '<si><t>' + 'long '.repeat(6000) + '</t></si>';
    for (const code of ['0'.repeat(900), '#,'.repeat(450), '@'.repeat(900), '['.repeat(900), '\\'.repeat(900), 'y;'.repeat(450), '?/'.repeat(450), '0'.repeat(1_000_000)]) {
      quickly(() => expect(parseXlsx(bookOf({ styles: formatted(code), sheets: [{ rows: rows('n') }] }), { range: 'A1:CV100' }).rows[99].cells.length).toBe(100));
      quickly(() => expect(parseXlsx(bookOf({ styles: formatted(code), strings, sheets: [{ rows: rows('s') }] }), { range: 'A1:B1000' }).rows[999].cells.length).toBe(2));
      const all = () => parseXlsx(bookOf({ styles: formatted(code), strings, sheets: [{ rows: rows('s') }] }));
      // Of four sections, the last shows in place of text
      quickly(() => (code.includes(';') ? expect(all().rows[999].cells.length).toBe(100) : expect(all).toThrow('64 million characters')));
    }
    const runs = '<si>' + '<r><rPr><b/></rPr><t>a</t></r>'.repeat(300_000) + '</si>';
    quickly(() => expect(parseXlsx(bookOf({ strings: runs, sheets: [{ rows: rows('s') }] }), { range: 'A1:CV2' }).rows[1].cells[99].runs[0].text.length).toBe(300_000));
    quickly(() => expect(() => parseXlsx(bookOf({ strings: runs, sheets: [{ rows: rows('s') }] }))).toThrow('64 million characters'));
  }, 120_000);

  test('of 50 sheets, only those it names inflated', () => {
    const sheets = Array.from({ length: 50 }, () => ({ rows: cell }));
    const broken = zip(parts({ sheets }).map(part => (/sheet(?!7\.)\d+\.xml/.test(part.name) ? { ...part, data: String(part.data).replace('<v>1', '<v>2') } : part)));
    expect(parseXlsx(broken, { sheet: '7' }).rows[0].cells[0].runs[0].text).toBe('1');
  });
});

describe('a workbook made to be read slowly', () => {
  const quickly = (run: () => void) => {
    const start = performance.now();
    run();
    expect(performance.now() - start).toBeLessThan(6000);
  };
  const sheetOf = (rows: string, rest: Partial<Book> = {}) => bookOf({ ...rest, sheets: [{ rows }] });

  test('is refused once what\'s read inflates past the most, whatever size it declares', () => {
    const large = Buffer.alloc(MAX_XLSX_INFLATED + 1, 32);
    const bomb = (part: Partial<Part>) => zip([...parts({ sheets: [{ rows: '' }] }).slice(0, -1), { name: 'xl/worksheets/sheet1.xml', data: large, ...part }]);
    for (const part of [{}, { size: 10 }, { size: 0 }, { size: 0xfffffff0 }, { size: 10, compressed: 10 }, { stored: true }]) {
      quickly(() => expect(() => valueWorkbook(bomb(part))).toThrow('The workbook is too large once decompressed'));
    }
  }, 120_000);

  test('is inflated no further than the most', () => {
    // 1 MiB of blanks, deflated to end at a whole byte, over and over
    const once = zlib.deflateRawSync(Buffer.alloc(1048576, 32), { finishFlush: zlib.constants.Z_FULL_FLUSH });
    const refusal = (mib: number) => {
      const bytes = zip(parts({ sheets: [{ rows: '' }] }).map(part => (part.name.includes('sheet1') ? { ...part, deflated: Buffer.concat([...Array.from({ length: mib }, () => once), Buffer.from([3, 0])]) } : part)));
      const start = performance.now();
      expect(() => valueWorkbook(bytes)).toThrow(/too large/);
      return performance.now() - start;
    };
    const past = Math.min(refusal(100), refusal(100));
    expect(Math.min(refusal(1500), refusal(1500))).toBeLessThan(past * 4 + 50);
  }, 120_000);

  test('counts one part named by many sheets, or by many names, each time it\'s read', () => {
    const part = '<worksheet><sheetData><row><c><v>1</v></c></row></sheetData></worksheet>' + ' '.repeat(4_000_000);
    const many = Array.from({ length: 30 }, () => ({ target: 'worksheets/sheet1.xml' }));
    const shared = parts({ sheets: many.map(sheet => ({ ...sheet, xml: part })) });
    quickly(() => expect(() => valueWorkbook(zip(shared.slice(0, FIXED + 1)))).toThrow(/too large/));
    // Overlapping entries: each name's directory entry gives the first's data
    const named = parts({ sheets: many.map(() => ({ xml: part })) });
    const first = zip(named.slice(0, FIXED + 1));
    const at = Buffer.from(first).indexOf(Buffer.from('xl/worksheets/sheet1.xml')) - 30;
    quickly(() => expect(() => valueWorkbook(zip(named.map((p, i) => (i > FIXED ? { ...p, at } : p))))).toThrow(/too large/));
  }, 120_000);

  test('takes a part whose size is declared wrong as it inflates', () => {
    for (const size of [0, 5, 0x7fffffff]) {
      const bytes = zip(parts({ sheets: [{ rows: '<row r="1"><c r="A1"><v>1</v></c></row>' }] }).map(part => ({ ...part, size })));
      expect(shown(ours(bytes))).toEqual({ A1: '1' });
    }
  });

  test('takes time as its size, not more, of tags left open, or nested, and marks never closed', () => {
    const n = 300_000;
    for (const rows of [
      '<row>'.repeat(n), '<c>'.repeat(n), '<row><c><v>'.repeat(n), '<row><c t="inlineStr"><is>'.repeat(n), '<c><v>1'.repeat(n),
      '<'.repeat(n * 4), '<c r="'.repeat(n), '<!--'.repeat(n), '<c><v><!--'.repeat(n), '<c><v><![CDATA['.repeat(n), '<c><v><?x'.repeat(n), '<![CDATA[]]><!-- --><?a?>'.repeat(n),
      '<c><v>&#x'.repeat(n), '<c r="A1" ' + 'a="b" '.repeat(n) + '/>', '<c r="' + 'A'.repeat(n * 4) + '1"><v>1</v></c>', '<c><v>' + '1'.repeat(n * 4) + '</v></c>',
      '<c t="str"><v>' + '_x'.repeat(n * 2) + '</v></c>', '<c><v>' + '<a>'.repeat(n) + '</v></c>', '</c>'.repeat(n), '<!DOCTYPE ['.repeat(n),
    ]) quickly(() => valueWorkbook(sheetOf(rows)));
    for (const strings of ['<si>'.repeat(n), '<si><t>'.repeat(n), '<si><rPh>'.repeat(n), '<si><r><t>a'.repeat(n)]) quickly(() => valueWorkbook(sheetOf('', { strings })));
    for (const styles of ['<cellXfs>'.repeat(n), '<cellXfs>' + '<xf numFmtId="14"/>'.repeat(n) + '</cellXfs>', '<numFmts>' + Array.from({ length: 70_000 }, (_, i) => '<numFmt numFmtId="' + (i + 164) + '" formatCode="0.0&quot;' + i + '&quot;"/>').join('') + '</numFmts>']) quickly(() => valueWorkbook(sheetOf('', { styles })));
  }, 120_000);

  test('lists a million sheets that aren\'t there, each without arrays of its own', () => {
    const listed = Array.from({ length: 1_000_000 }, (_, i) => '<sheet name="' + i + '" r:id="none"/>').join('');
    const bytes = zip(parts({ sheets: [{ rows: '' }] }).map(part => (part.name === 'xl/workbook.xml' ? { ...part, data: '<workbook><sheets>' + listed + '</sheets></workbook>' } : part)));
    quickly(() => {
      const { sheets } = valueWorkbook(bytes);
      expect([sheets.length, sheets[5].cols === sheets[999_999].cols]).toEqual([1_000_000, true]);
    });
  });

  test('sorts a sheet whose rows are all out of order', () => {
    const n = 200_000;
    const rows = Array.from({ length: n }, (_, i) => '<row r="' + (n - i) + '"><c r="B' + (n - i) + '"><v>' + i + '</v></c><c r="A' + (n - i) + '"><v>7</v></c></row>').join('');
    quickly(() => {
      const [sheet] = valueWorkbook(sheetOf(rows)).sheets;
      expect([sheet.rowNumbers.length, sheet.rowNumbers[0], sheet.rowNumbers[n - 1], sheet.cols[1], sheet.cells.values[1], sheet.cells.values[2 * n - 1]]).toEqual([n, 0, n - 1, 1, n - 1, 0]);
    });
  });
});

describe('a workbook of more cells than are read', () => {
  // SheetJS's own cells, cut as valueWorkbook cut them, by row, then column
  const cut = (bytes: Uint8Array) => theirs(bytes).flatMap(sheet => sheet.cells.map(([address]) => sheet.name + '!' + address)).slice(0, 1_000_000);
  const read = (bytes: Uint8Array) => {
    const book = valueWorkbook(bytes);
    return { truncated: book.truncated, sheets: book.sheets.map(sheet => sheet.cols.length), last: book.sheets.map(sheet => sheet.rowNumbers.at(-1)) };
  };
  const rows = (n: number, value = '1') => ('<row>' + ('<c><v>' + value + '</v></c>').repeat(100) + '</row>').repeat(n / 100);

  test('is cut at the 1,000,000th, on any sheet, and isn\'t where it has as many', () => {
    expect(read(bookOf({ sheets: [{ rows: rows(600_000) }, { rows: rows(400_000) }, { rows: '' }] }))).toEqual({ truncated: false, sheets: [600_000, 400_000, 0], last: [5999, 3999, undefined] });
    // The next sheet isn't read, nor is one past it that can't be
    const past = parts({ sheets: [{ rows: rows(600_000) }, { rows: rows(400_100) }, { rows: '' }] });
    past.at(-1)!.flags = 1;
    expect(read(zip(past))).toEqual({ truncated: true, sheets: [600_000, 400_000], last: [5999, 3999] });
  }, 120_000);

  test('is cut by row, then column, where its rows are out of order, as SheetJS\'s are', () => {
    const bytes = bookOf({ sheets: [{ rows: '<row r="2">' + rows(1_000_000).slice(5) + '<row r="1"><c r="B1"><v>5</v></c></row><row r="3"><c r="A3"/><c r="B3" t="str"><v/></c></row>' }] });
    const book = valueWorkbook(bytes);
    const [sheet] = book.sheets;
    const kept = [...sheet.rowNumbers].flatMap((r, k) => Array.from(sheet.cols.subarray(sheet.cellStart[k], sheet.cellStart[k + 1]), c => 'S1!' + XLSX.utils.encode_cell({ r, c })));
    // toEqual on a million takes long
    const want = cut(bytes);
    expect([book.truncated, kept.length, kept[0], kept.findIndex((address, i) => address !== want[i])]).toEqual([false, 1_000_000, 'S1!B1', -1]);
    const over = bookOf({ sheets: [{ rows: '<row r="2">' + rows(1_000_000).slice(5) + '<row r="1"><c r="B1"><v>5</v></c></row><row r="99999"><c><v>1</v></c></row>' }] });
    expect(read(over)).toEqual({ truncated: true, sheets: [1_000_000], last: [10000] });
  }, 120_000);
});

test('a sheet out of order, read again past a million cells, counts once to the most a workbook may inflate to', () => {
  // Over half of it, of rows from the last to the first
  const cell = '<c><v>1</v></c>' + ' '.repeat(40);
  const rows = Array.from({ length: 1001 }, (_, i) => '<row r="' + (1001 - i) + '">' + cell.repeat(1000) + '</row>').join('');
  expect(rows.length * 2).toBeGreaterThan(MAX_XLSX_INFLATED);
  const book = valueWorkbook(bookOf({ sheets: [{ rows }] }));
  expect([book.truncated, book.sheets[0].cols.length, book.sheets[0].rowNumbers[0]]).toEqual([true, 1_000_000, 0]);
}, 120_000);

test('cells of the fewest characters XML can be misread as, each a blank boolean, are all counted', () => {
  // 7 characters each, not closed, which Excel doesn't write
  const book = valueWorkbook(bookOf({ sheets: [{ rows: '<row>' + '<c t=b>'.repeat(1000) }] }));
  expect([book.sheets[0].cols.length, valueSheets(book).sheets[0].cells.length, book.truncated]).toEqual([1000, 1000, false]);
});

test('a cell that shows nothing past the last kept isn\'t one that wasn\'t read', () => {
  const rows = ('<row>' + '<c><v>1</v></c>'.repeat(1000) + '</row>').repeat(1000);
  const blank = '<row><c t="str"><v/></c></row>';
  expect(valueWorkbook(bookOf({ sheets: [{ rows: rows + blank }, { rows: blank }] })).truncated).toBe(false);
  expect(valueWorkbook(bookOf({ sheets: [{ rows: rows + blank }, { rows: '<row><c><v>1</v></c></row>' }] })).truncated).toBe(true);
}, 120_000);

test('a sheet out of order, read again past a million cells, keeps its strings once', () => {
  const rows = Array.from({ length: 1001 }, (_, i) => '<row r="' + (1001 - i) + '">' + '<c t="str"><v>a</v></c>'.repeat(1000) + '</row>').join('');
  const [{ cells }] = valueWorkbook(bookOf({ sheets: [{ rows }] })).sheets;
  expect(cells.strings.length).toBe(1_001_000);
}, 120_000);

test('a cell of a shared string the workbook hasn\'t is none, not another cell\'s own string', () => {
  const book = valueWorkbook(bookOf({ strings: '<si><t>s</t></si>', sheets: [{ rows: '<row><c t="str"><v>own</v></c></row>' }, { rows: '<row><c t="s"><v>1</v></c><c t="s"><v>0</v></c></row>' }] }));
  expect(valueSheets(book).sheets.map(({ cells }) => cells.map(({ c, display }) => [c, display]))).toEqual([[[0, 'own']], [[1, 's']]]);
  // Nor where the sheet is read again
  const rows = '<row r="2000"><c t="s"><v>5</v></c></row>' + Array.from({ length: 1001 }, (_, i) => '<row r="' + (1001 - i) + '">' + '<c t="str"><v>a</v></c>'.repeat(1000) + '</row>').join('');
  const again = valueWorkbook(bookOf({ strings: '<si><t>s</t></si>', sheets: [{ rows }] }));
  expect([again.truncated, again.sheets[0].cols.length, again.sheets[0].cells.strings.length]).toEqual([true, 1_000_000, 1_001_001]);
}, 120_000);

describe('a sheet of more than a megabyte', () => {
  const rows = Array.from({ length: 40_000 }, (_, r) => '<row r="' + (r + 1) + '"><c r="A' + (r + 1) + '" t="str"><v>r' + r + '</v></c><c r="B' + (r + 1) + '"><v>' + r + '</v></c></row>').join('');
  const xml = '<worksheet xmlns="' + MAIN + '"><sheetData>' + rows + '</sheetData><mergeCells><mergeCell ref="A2:B2"/></mergeCells></worksheet>';
  const book = (stored: boolean) => zip(parts({ sheets: [{ xml }, { xml }] }).map((part, i) => ({ ...part, stored: stored && i >= FIXED })));
  const table = (open: ReturnType<typeof openXlsx>, sheet: string) => open({ sheet, range: 'A1:B3' }).rows.map(row => row.cells.map(cell => cell.runs[0].text));
  const shown = [['r0', '0'], ['r1'], ['r2', '2']];

  test('is inflated into one array, freed once it\'s read', () => {
    const inflate = spyOn(zlib, 'inflateRawSync');
    try {
      const data = book(false);
      const large = () => inflate.mock.calls.flatMap(([, options], i) => (options!.chunkSize! > 1 << 20 ? [{ chunk: options!.chunkSize!, left: (inflate.mock.results[i].value as Buffer).length }] : []));
      const freed = { chunk: xml.length + 1, left: 0 };
      const open = openXlsx(data);
      // Both, as its archive is checked
      expect(large()).toEqual([freed, freed]);
      expect(table(open, 'S1')).toEqual(shown);
      expect(table(open, 'S2')).toEqual(shown);
      expect(large()).toEqual([freed, freed, freed, freed]);
      inflate.mockClear();
      expect(ours(data).map(sheet => sheet.cells.length)).toEqual([80_000, 80_000]);
      expect(large()).toEqual([freed, freed]);
    } finally {
      inflate.mockRestore();
    }
  });

  test('is left in the file\'s bytes where it\'s stored in them', () => {
    const data = book(true);
    const before = data.slice();
    const open = openXlsx(data);
    for (const sheet of ['S1', 'S2']) expect(table(open, sheet)).toEqual(shown);
    expect(ours(data)).toEqual(ours(data));
    expect(Buffer.compare(data, before)).toBe(0);
  });
});

test('dates count from 1904 where the workbook says so and an extension of it after has a workbookPr too', () => {
  const book = (after: string) => shown(ours(bookOf({
    styles: '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>', workbook: '<workbookPr date1904="1" defaultThemeVersion="124226"/>', after,
    sheets: [{ rows: '<row r="1"><c r="A1" s="1"><v>40000</v></c></row>' }],
  })));
  expect(book('<extLst><ext uri="{140A7094-0E35-4892-8432-C4D2E57EDEB5}" xmlns:x15="x"><x15:workbookPr chartTrackingRefBase="1"/></ext></extLst>')).toEqual(book(''));
  expect(book('')).toEqual({ A1: '7/7/13' });
});

test('parseNumber gives what parseFloat does, of 200,000 random decimals', () => {
  const next = random(20270302);
  const digits = (n: number) => Array.from({ length: Math.floor(next() * n) }, () => Math.floor(next() * 10)).join('');
  for (let i = 0; i < 200_000; i++) {
    const text = pick(next, ['', '-', '', '+']) + digits(next() < 0.5 ? 6 : 20) + pick(next, ['.', '', '.']) + digits(next() < 0.5 ? 6 : 20) + (next() < 0.4 ? pick(next, ['e', 'E']) + pick(next, ['', '-', '+']) + digits(3) : '') + (next() < 0.05 ? pick(next, [' ', 'x', '.', 'e']) : '');
    const bytes = Buffer.from('>' + text + '<');
    const read = parseNumber(bytes, 1, bytes.length - 1);
    if (!Object.is(read, parseFloat(text))) throw new Error(JSON.stringify(text) + ' read as ' + read + ', not ' + parseFloat(text));
  }
});

describe('an embed\'s fonts', () => {
  const FONTS = '<fonts><font><sz val="11"/></font><font><b/><i val="0"/><u val="none"/></font><font><i val="true"/><strike val="1"/></font><font><u val="double"/></font></fonts>';
  const STYLES = '<numFmts><numFmt numFmtId="164" formatCode="0.0"/><numFmt numFmtId="165" formatCode="&quot;x &quot;@"/></numFmts>' + FONTS
    + '<cellStyleXfs><xf fontId="3"/></cellStyleXfs><cellXfs><xf fontId="0"/><xf fontId="1" numFmtId="164"/><xf fontId="2"/><xf fontId="1" numFmtId="165"/><xf fontId="9"/></cellXfs><dxfs><dxf><font><b/></font></dxf></dxfs>';
  const RICH = '<si><r><t xml:space="preserve">Mean </t></r><r><rPr><i/><sz val="9"/></rPr><t>n</t></r><r><rPr><vertAlign val="superscript"/></rPr><t>a</t></r><r><rPr><sz val="9"/></rPr><t>b</t></r></si>';
  const book = (rows: string, strings = RICH, styles = STYLES) => zip(parts({ sheets: [{ rows }], strings, styles }));
  const runs = (data: Uint8Array, options?: XlsxParseOptions) => parseXlsx(data, options).rows.flatMap(row => row.cells.map(cell => cell.runs));

  test('are its cells\' own, by their styles', () => {
    expect(runs(book('<row r="1"><c r="A1" s="1"><v>1.25</v></c><c r="B1" s="2" t="str"><v>t</v></c><c r="C1" s="0"><v>1</v></c><c r="D1"><v>2</v></c><c r="E1" s="4"><v>3</v></c></row>'))).toEqual([
      [{ type: 'text', text: '1.3', bold: true }], [{ type: 'text', text: 't', italic: true, strikethrough: true }],
      [{ type: 'text', text: '1' }], [{ type: 'text', text: '2' }], [{ type: 'text', text: '3' }],
    ]);
  });

  test('are the first style\'s of a cell that names none', () => {
    expect(runs(book('<row r="1"><c r="A1"><v>1</v></c></row>', '', '<fonts><font><b/></font></fonts><cellXfs><xf fontId="0"/></cellXfs>'))).toEqual([[{ type: 'text', text: '1', bold: true }]]);
  });

  test('are a string\'s runs\', which have the cell\'s only where they give none', () => {
    const [plain, bold, formatted] = runs(book('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1" t="s"><v>0</v></c><c r="C1" s="3" t="s"><v>0</v></c></row>'));
    expect(plain).toEqual([{ type: 'text', text: 'Mean ' }, { type: 'text', text: 'n', italic: true }, { type: 'text', text: 'a', superscript: true }, { type: 'text', text: 'b' }]);
    expect(bold).toEqual([{ type: 'text', text: 'Mean ', bold: true }, ...plain.slice(1)]);
    // Text the number format adds is in no run
    expect(formatted).toEqual([{ type: 'text', text: 'x Mean nab', bold: true }]);
  });

  test('are an inline string\'s too, in a sheet out of order', () => {
    const inline = '<c r="A1" t="inlineStr"><is>' + RICH.replace(/<\/?si>/g, '') + '</is></c>';
    expect(runs(book('<row r="2"><c r="A2" s="1"><v>5</v></c></row><row r="1">' + inline + '</row>'))).toEqual([
      [{ type: 'text', text: 'Mean ' }, { type: 'text', text: 'n', italic: true }, { type: 'text', text: 'a', superscript: true }, { type: 'text', text: 'b' }],
      [{ type: 'text', text: '5.0', bold: true }],
    ]);
  });

  test('keep the text as it is where a run has an escape, or two share one', () => {
    const cell = '<row r="1"><c r="A1" t="s"><v>0</v></c></row>';
    expect(runs(book(cell, '<si><r><t>a_x0041_</t></r><r><rPr><b/></rPr><t>b</t></r></si>'))).toEqual([[{ type: 'text', text: 'aA' }, { type: 'text', text: 'b', bold: true }]]);
    expect(runs(book(cell, '<si><r><t>a_x00</t></r><r><rPr><b/></rPr><t>41_</t></r></si>'))).toEqual([[{ type: 'text', text: 'aA' }]]);
    // An emoji's two halves
    expect(runs(book(cell, '<si><r><rPr><b/></rPr><t>_xD83D_</t></r><r><t>_xDE00_</t></r></si>'))).toEqual([[{ type: 'text', text: '\u{1F600}' }]]);
    expect(runs(book(cell, '<si><r><rPr><b/></rPr><t>_xD83D__xDE00_</t></r><r><t>b</t></r></si>'))).toEqual([[{ type: 'text', text: '\u{1F600}', bold: true }, { type: 'text', text: 'b' }]]);
  });

  test('are left out with text-formatting=false', () => {
    expect(runs(book('<row r="1"><c r="A1" s="1" t="s"><v>0</v></c></row>'), { textFormatting: false })).toEqual([[{ type: 'text', text: 'Mean nab' }]]);
  });

  test('count toward the text a document\'s embeds may write', () => {
    const many = '<si>' + '<r><rPr><b/></rPr><t>a</t></r><r><t>b</t></r>'.repeat(5000) + '</si>';
    const rows = Array.from({ length: 300 }, (_, r) => '<row r="' + (r + 1) + '"><c r="A' + (r + 1) + '" t="s"><v>0</v></c></row>').join('');
    expect(() => parseXlsx(book(rows, many))).toThrow('million characters');
    expect(parseXlsx(book(rows, many), { textFormatting: false }).rows).toHaveLength(300);
  });

  test('are tags in the table\'s HTML, which table-digits keeps', () => {
    const data = book('<row r="1"><c r="A1" s="1" t="s"><v>0</v></c></row><row r="2"><c r="A2" s="1"><v>1.256</v></c></row>');
    const resolver = { readFile: () => data, resolveRelative: (_: string, path: string) => path };
    const html = (option = '') => preprocessEmbeds('<!-- embed: a.xlsx' + option + ' -->', resolver, '/d.md');
    expect(html()).toContain('<b>Mean </b><i>n</i><sup>a</sup>b</th>');
    expect(html()).not.toContain('pre-wrap');
    expect(formatTableNumbers(html(), { digits: 2 }).output).toContain('><b>1.26</b></td>');
    expect(html(' text-formatting=false')).toContain('>Mean nab</th>');
  });

  test.each(['superscript', 'subscript'])('let table-digits round a number all in %s', align => {
    const data = book('<row r="1"><c r="A1"><v>1.23456</v></c></row>', '', '<fonts><font><vertAlign val="' + align + '"/></font></fonts><cellXfs><xf fontId="0"/></cellXfs>');
    const html = preprocessEmbeds('<!-- embed: a.xlsx -->', { readFile: () => data, resolveRelative: (_, path) => path }, '/d.md');
    const tag = align.slice(0, 3);
    expect(formatTableNumbers(html, { digits: 2 }).output).toContain('<' + tag + '>1.23</' + tag + '>');
  });
});
