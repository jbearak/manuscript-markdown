import { describe, expect, it } from 'bun:test';
import { growthOverSixteenfold, GROWTH_LIMIT } from '../test-timing';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MermaidError } from './common';
import { renderMermaid } from './index';
import { MAX_BLOCKS, MAX_ROWS, parsePacket } from './packet-parse';
import { renderPacket } from './packet-render';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { linesWidth } from './text-metrics';
import { THEME } from './theme';

const K = THEME.packet;
const parse = (body: string, frontMatter?: string) => parsePacket('packet' + body, 1, frontMatter);
const scene = (body: string, frontMatter?: string) => renderPacket(parse(body, frontMatter));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Rect = Extract<Shape, { kind: 'rect' }>;
type Text = Extract<Shape, { kind: 'text' }>;
const blocks = (s: Scene) => s.shapes.filter((x): x is Rect => x.kind === 'rect');
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const bitNumbers = (s: Scene) => texts(s).filter(t => t.color === K.bitColor);
const labels = (s: Scene) => texts(s).filter(t => t.color === K.textColor && !t.bold);
const title = (s: Scene) => texts(s).find(t => t.bold);
/** The box a text covers */
const textBox = (t: Text) => {
  const w = linesWidth(t.lines, t.size, t.bold);
  const x0 = t.anchor === 'start' ? t.x : t.anchor === 'middle' ? t.x - w / 2 : t.x - w;
  return { x0, x1: x0 + w, y0: t.y - t.lines.length * t.lineHeight / 2, y1: t.y + t.lines.length * t.lineHeight / 2 };
};
const span = (rows: ReturnType<typeof parse>['rows']) => rows.map(r => r.map(f => [f.start, f.end, f.label]));

const TCP = '\n0-15: "Source Port"\n16-31: "Destination Port"\n32-63: "Sequence Number"\n64-95: "Acknowledgment Number"\n96-99: "Data Offset"\n100-105: "Reserved"\n106: "URG"\n107: "ACK"\n108: "PSH"\n109: "RST"\n110: "SYN"\n111: "FIN"\n112-127: "Window"\n128-143: "Checksum"\n144-159: "Urgent Pointer"\n160-191: "(Options and Padding)"\n192-255: "Data (variable length)"';

describe('packet diagrams: reading', () => {
  it('reads ranges, single bits and bit counts, mixed, in order', () => {
    const chart = parse('\n  0-10: "test"\n  11: "single"\n  +4: "four"\n  16-31: "rest"');
    expect(chart.fields.map(f => [f.start, f.end, f.label, f.line])).toEqual([[0, 10, 'test', 2], [11, 11, 'single', 3], [12, 15, 'four', 4], [16, 31, 'rest', 5]]);
  });

  it('reads both headers, a title, accessibility lines, comments and blanks', () => {
    for (const header of ['packet', 'packet-beta']) {
      const chart = parsePacket(header + '\n  %% a comment\n  title  UDP   Packet %% trailing\n  accTitle: UDP\n  accDescr: Its header\n  accDescr {\n    on two\n    lines\n  }\n\n  +16: "Source Port" %% the sender\'s\n  +16 : "Destination Port"');
      expect(chart.title).toBe('UDP Packet');
      expect(chart.fields.map(f => f.label)).toEqual(['Source Port', 'Destination Port']);
    }
  });

  it('reads blanks inside a field, single quotes, escapes and entity codes', () => {
    const chart = parse('\n  0 - 3 :  \'Say \\\'hi\\\'\'\n  + 4: "A #amp; B"\n  8: "x\\"y"');
    expect(chart.fields.map(f => [f.start, f.end, f.label])).toEqual([[0, 3, 'Say \'hi\''], [4, 7, 'A & B'], [8, 8, 'x"y']]);
    // A label over two lines, the lines after it counted
    const two = parse('\n  0: "a\nb"\n  1: "c"');
    expect(two.fields.map(f => [f.label, f.line])).toEqual([['a\nb', 2], ['c', 4]]);
  });

  it('drops a directive as Mermaid does before reading, keeping the line break after it', () => {
    const chart = parse('\n  0-7: "Data" %%{init: {}}%%\n  8-15: "Rest"');
    expect(chart.fields.map(f => [f.label, f.line])).toEqual([['Data', 2], ['Rest', 3]]);
    expect(parse('\n  %%{init: {}}%%\n  0: "a"').fields[0].line).toBe(3);
    // One over lines keeps the lines after it numbered as written
    expect(error('packet\n  %%{init: {\n  "theme": "dark"}}%%\n  0: "a"\n  x')).toBe('Unexpected "x" (line 5)');
  });

  it('reads a statement on the header line, as Mermaid\'s grammar does', () => {
    expect(parsePacket('packet title Header\n0-7: "a"').title).toBe('Header');
    expect(parsePacket('packet-beta 0-7: "a"').fields).toHaveLength(1);
  });

  it('keeps the last title, and takes the front matter\'s where the diagram has none', () => {
    expect(parse('\n  title One\n  title Two\n  0: "a"').title).toBe('Two');
    expect(parse('\n  0: "a"', 'title: "TCP Packet"').title).toBe('TCP Packet');
    expect(parse('\n  title Own\n  0: "a"', 'title: TCP Packet').title).toBe('Own');
    // A bare title sets none, so the front matter's stands
    expect(parse('\n  title\n  0: "a"', 'title: TCP').title).toBe('TCP');
  });

  it('splits fields into rows of bitsPerRow bits, as Mermaid splits them', () => {
    expect(span(parse('\n  0-10: "test"\n  11-90: "multiple"').rows)).toEqual([
      [[0, 10, 'test'], [11, 31, 'multiple']],
      [[32, 63, 'multiple']],
      [[64, 90, 'multiple']],
    ]);
    expect(span(parse('\n  0-16: "test"\n  17-63: "multiple"').rows)).toEqual([
      [[0, 16, 'test'], [17, 31, 'multiple']],
      [[32, 63, 'multiple']],
    ]);
    expect(span(parse('\n  +8: "a"\n  +16: "b"', 'config:\n  packet:\n    bitsPerRow: 12').rows)).toEqual([
      [[0, 7, 'a'], [8, 11, 'b']],
      [[12, 23, 'b']],
    ]);
  });

  it('reads the packet config from an init directive or flow-style front matter too, as Mermaid does', () => {
    const body = 'packet\n  0-15: "a"';
    const want = { bitsPerRow: 16, showBits: false, bitOrder: 'descending' };
    expect(parsePacket(body, 1, 'config: {packet: {bitsPerRow: 16, showBits: false, bitOrder: descending}}').settings).toMatchObject(want);
    const directive = '%%{init: {"packet": {"bitsPerRow": 16, "showBits": false, "bitOrder": "descending"}}}%%\n' + body;
    expect(parsePacket(body, 1, undefined, directive).settings).toMatchObject(want);
    // A directive's setting wins over the front matter's
    expect(parsePacket(body, 1, 'config:\n  packet:\n    bitsPerRow: 8', '%%{init: {"packet": {"bitsPerRow": 16}}}%%\n' + body).settings.bitsPerRow).toBe(16);
    // Drawn so through renderMermaid too
    const drawn = renderMermaid(directive), plain = renderMermaid(body);
    expect(drawn.ok && plain.ok && drawn.diagram.svg !== plain.diagram.svg).toBe(true);
  });

  it('reads the packet config in the front matter, keeping defaults for what it lacks or can\'t use', () => {
    const fm = 'title: x\nconfig:\n  theme: base\n  packet:\n    bitsPerRow: 16 # a comment\n    bitWidth: "20"\n    rowHeight: 40\n    showBits: false\n    bitOrder: descending\n    paddingX: 2\n    paddingY: 8\n    useMaxWidth: false';
    expect(parse('\n  0: "a"', fm).settings).toEqual({ bitsPerRow: 16, bitWidth: 20, rowHeight: 40, showBits: false, bitOrder: 'descending', paddingX: 2, paddingY: 8 });
    const defaults = { bitsPerRow: 32, bitWidth: 32, rowHeight: 32, showBits: true, bitOrder: 'ascending', paddingX: 5, paddingY: 5 };
    expect(parse('\n  0: "a"').settings).toEqual(defaults);
    // Mermaid's paddingX where none is given, though bits are narrow
    expect(parse('\n  0: "a"', 'config:\n  packet:\n    bitWidth: 8').settings).toMatchObject({ bitWidth: 8, paddingX: 5 });
    expect(parse('\n  0: "a"', 'config:\n  packet:\n    bitWidth: 4').settings).toMatchObject({ bitWidth: 32, paddingX: 5 });
    // Out of range, not a number, or not under config.packet
    expect(parse('\n  0: "a"', 'packet:\n  bitsPerRow: 8\nconfig:\n  packet:\n    bitsPerRow: 0\n    bitWidth: wide\n    paddingX: 32\n    showBits: maybe\n    bitOrder: up\n  gantt:\n    rowHeight: 50').settings).toEqual(defaults);
  });

  it('reads showBits as Mermaid does: hidden only where it is falsy', () => {
    const bits = (v: string) => parse('\n  0: "a"', 'config:\n  packet:\n    showBits: ' + v).settings.showBits;
    expect([bits('FALSE'), bits('False'), bits('0'), bits('"false"'), bits('true'), bits('maybe')]).toEqual([false, false, false, true, true, true]);
    const directive = (v: string) => parsePacket('packet\n0: "a"', 1, undefined, '%%{init: {"packet": {"showBits": ' + v + '}}}%%\npacket\n0: "a"').settings.showBits;
    expect([directive('false'), directive('"false"'), directive('0')]).toEqual([false, true, false]);
  });

  it('holds sizes past its ranges to their ends, as Mermaid draws them, rather than dropping them', () => {
    const settings = (fm: string) => parse('\n  0: "a"', 'config:\n  packet:\n' + fm).settings;
    expect(settings('    bitsPerRow: 512\n    rowHeight: 6')).toMatchObject({ bitsPerRow: 512, rowHeight: 6 });
    expect(settings('    bitsPerRow: 5000\n    rowHeight: 900\n    bitWidth: 900\n    paddingY: 900')).toMatchObject({ bitsPerRow: 1024, rowHeight: 200, bitWidth: 200, paddingY: 100 });
    // A row under a pixel high would be drawn as none: the default
    expect(settings('    rowHeight: 0.001').rowHeight).toBe(32);
  });

  it('drops a directive over lines as Mermaid does, joining the text either side, and keeps a header after one', () => {
    expect(parse('\n+1%%{init: {\n}}%%6: "A"').fields.map(f => [f.start, f.end])).toEqual([[0, 15]]);
    // A private-use character in a label is the label's
    expect(parse('\n0: "ab"').fields[0].label).toBe('ab');
    expect(renderMermaid('%%{init: {}}%% packet\n0: "a"').ok).toBe(true);
    expect(renderMermaid('%%{init: {\n}}%% packet-beta\n0: "a"').ok).toBe(true);
    expect(renderMermaid('%%{init: {}}%% pie\n"a": 1').ok).toBe(true);
  });

  it('refuses gaps, overlaps, backward ranges and zero-bit fields, naming the line', () => {
    expect(error('packet\n  0-16: "test"\n  18-20: "error"')).toBe('Bits 18-20 leave a gap after bit 16: the next field starts at bit 17 (line 3)');
    expect(error('packet\n  +16: "test"\n  18: "error"')).toBe('Bit 18 leaves a gap after bit 15: the next field starts at bit 16 (line 3)');
    expect(error('packet\n  1-7: "first"')).toBe('Bits 1-7 leave a gap before them: the first field starts at bit 0 (line 2)');
    expect(error('packet\n  0-16: "test"\n  10-20: "error"')).toBe('Bits 10-20 overlap the field before, which ends at bit 16: the next field starts at bit 17 (line 3)');
    expect(error('packet\n  0-16: "test"\n  16: "error"')).toBe('Bit 16 overlaps the field before, which ends at bit 16: the next field starts at bit 17 (line 3)');
    expect(error('packet\n  0-16: "test"\n  25-20: "error"')).toBe('Bits 25-20 end before they start (line 3)');
    expect(error('packet\n  +0: "test"')).toBe('+0 is a field of no bits (line 2)');
    expect(() => parse('\n  0: "a"\n  5: "b"')).toThrow(MermaidError);
  });

  it('refuses what Mermaid\'s grammar has no place for, on its line', () => {
    expect(error('packet\n  0-1: "a" 2-3: "b"')).toBe('Unexpected "2-3: "b"" (line 2)');
    expect(error('packet\n  0-1 "a"')).toBe('Expected a colon and a label after "0-1" (line 2)');
    expect(error('packet\n  0-1:')).toBe('Expected a label in quotes after "0-1:" (line 2)');
    expect(error('packet\n  0-1: label')).toBe('Expected a label in quotes after "0-1:" (line 2)');
    expect(error('packet\n  0-: "a"')).toBe('Expected a bit after "0-" (line 2)');
    expect(error('packet\n  +: "a"')).toBe('Expected a number of bits after "+" (line 2)');
    for (const bad of ['007: "a"', '1.5: "a"', '-1: "a"', 'a: "b"', 'titles x', 'section x']) {
      expect(error('packet\n  ' + bad), bad).toMatch(/\(line 2\)$/);
    }
    expect(error('packet;\n  0: "a"')).toBe('Unexpected "packet;" (line 1)');
    expect(error('packet-gamma\n  0: "a"')).toBe('Unexpected "packet-gamma" (line 1)');
    // Counted from the source's own first line
    expect(error('%% note\n\npacket\n  0: "a"\n  x')).toBe('Unexpected "x" (line 5)');
  });

  it('refuses a diagram too large to draw, on the line that makes it so', () => {
    expect(error('packet\n  0-31: "a"\n  32-' + (MAX_ROWS * 32) + ': "b"')).toBe('Too many rows to draw (at most ' + MAX_ROWS + ') (line 3)');
    expect(error('packet\n  0-31: "a"\n  +99999999999999999999999: "b"')).toMatch(/^Too many rows to draw .*\(line 3\)$/);
    const many = Array.from({ length: MAX_BLOCKS + 1 }, () => '+1: "x"').join('\n');
    expect(error('---\nconfig:\n  packet:\n    bitsPerRow: 256\n---\npacket\n' + many)).toBe('Too many fields to draw (at most ' + MAX_BLOCKS + ') (line ' + (MAX_BLOCKS + 7) + ')');
  });

  it('never throws anything but a MermaidError, on any text', () => {
    const pieces = fc.constantFrom('packet', 'packet-beta', '\n', ' ', '0', '7', '15', '31', '-', '+', '8', ':', '"a b"', "'c'", '"', 'title T', 'accTitle: x', 'accDescr {', '}', '%%', '%%{init: {}}%%', '#', 'x');
    fc.assert(fc.property(fc.array(pieces, { maxLength: 40 }), parts => {
      try { parsePacket(parts.join('')); } catch (e) { if (!(e instanceof MermaidError)) throw e; }
    }), { numRuns: 400 });
    fc.assert(fc.property(fc.string(), s => {
      try { parsePacket('packet\n' + s); } catch (e) { if (!(e instanceof MermaidError)) throw e; }
    }), { numRuns: 400 });
  });
});

describe('packet diagrams: drawing', () => {
  it('draws each part of a row as a box bitWidth wide per bit, less paddingX, rows paddingY apart', () => {
    const s = scene('\n  0-15: "a"\n  16-31: "b"\n  32-39: "c"');
    const b = blocks(s).filter(r => r.paint.fill === K.blockFill);
    expect(b.map(r => [r.x, r.w, r.h])).toEqual([[1, 16 * 32 - 5, 32], [16 * 32 + 1, 16 * 32 - 5, 32], [1, 8 * 32 - 5, 32]]);
    // Rows: the bit numbers' band of 10 px over each, as Mermaid adds it
    expect(b[0].y).toBe(15);
    expect(b[2].y - b[0].y).toBe(32 + 15);
    expect(s.width).toBe(32 * 32 + 2);
    expect(s.height).toBe(2 * (32 + 15) + 15);
  });

  it('draws a field that wraps as a box on each row, labeled on each', () => {
    const s = scene('\n  0-10: "test"\n  11-90: "multiple"');
    expect(labels(s).map(t => t.lines.join(' '))).toEqual(['test', 'multiple', 'multiple', 'multiple']);
    expect(blocks(s).filter(r => r.paint.fill === K.blockFill)).toHaveLength(4);
  });

  it('numbers each box\'s first and last bit above it, a single bit once, centered', () => {
    const s = scene('\n  0-15: "a"\n  16: "b"\n  17-31: "c"');
    const nums = bitNumbers(s);
    expect(nums.map(t => [t.lines[0], t.anchor])).toEqual([['0', 'start'], ['15', 'end'], ['16', 'middle'], ['17', 'start'], ['31', 'end']]);
    const [a] = blocks(s).filter(r => r.paint.fill === K.blockFill);
    expect(nums[0].x).toBe(a.x);
    expect(nums[1].x).toBe(a.x + a.w);
    for (const t of nums) expect(textBox(t).y1).toBeLessThanOrEqual(a.y);
    // showBits: false leaves them out, and the band
    const off = scene('\n  0-15: "a"\n  16-31: "b"\n  32: "c"', 'config:\n  packet:\n    showBits: false');
    expect(bitNumbers(off)).toEqual([]);
    expect(blocks(off).find(r => r.paint.fill === K.blockFill)!.y).toBe(5);
    expect(off.height).toBe(2 * (32 + 5) + 5);
  });

  it('honors bitWidth, rowHeight, paddingX and paddingY', () => {
    const s = scene('\n  0-3: "a"\n  4-7: "b"\n  8-11: "c"', 'config:\n  packet:\n    bitsPerRow: 8\n    bitWidth: 20\n    rowHeight: 40\n    paddingX: 0\n    paddingY: 10');
    const b = blocks(s).filter(r => r.paint.fill === K.blockFill);
    expect(b.map(r => [r.x, r.y, r.w, r.h])).toEqual([[1, 20, 80, 40], [81, 20, 80, 40], [1, 20 + 40 + 20, 80, 40]]);
    expect(s.width).toBe(8 * 20 + 2);
  });

  it('mirrors each row with bitOrder: descending, numbering from its highest bit', () => {
    const s = scene('\n  0-7: "DATA"\n  8-11: "TYPE"\n  12: "EN"\n  13-15: "RESERVED"\n  16-19: "NEXT"', 'config:\n  packet:\n    bitsPerRow: 16\n    bitOrder: descending');
    const b = blocks(s).filter(r => r.paint.fill === K.blockFill);
    // DATA at the right of row one, RESERVED at its left; the short second row flush right
    expect(b.map(r => r.x)).toEqual([8 * 32 + 1, 4 * 32 + 1, 3 * 32 + 1, 1, 12 * 32 + 1]);
    expect(bitNumbers(s).slice(0, 2).map(t => [t.lines[0], t.anchor])).toEqual([['7', 'start'], ['0', 'end']]);
  });

  it('puts the title below the rows, centered, as Mermaid does', () => {
    const s = scene('\n  title UDP Packet\n  0-31: "a"');
    const t = title(s)!;
    expect(t.lines).toEqual(['UDP Packet']);
    expect(t.x).toBe(s.width / 2);
    const b = blocks(s).find(r => r.paint.fill === K.blockFill)!;
    expect(textBox(t).y0).toBeGreaterThanOrEqual(b.y + b.h);
    expect(s.height).toBe(2 * (32 + 15));
  });

  it('fits each label in its box, wrapping or shrinking it where it must', () => {
    const s = scene('\n  0: "Acknowledgment"\n  1-2: "A rather long label for two bits"\n  3-31: "x"');
    const b = blocks(s).filter(r => r.paint.fill === K.blockFill);
    labels(s).forEach((t, i) => {
      const box = textBox(t);
      expect(box.x0).toBeGreaterThanOrEqual(b[i].x - 0.01);
      expect(box.x1).toBeLessThanOrEqual(b[i].x + b[i].w + 0.01);
      expect(box.y0).toBeGreaterThanOrEqual(b[i].y - 0.01);
      expect(box.y1).toBeLessThanOrEqual(b[i].y + b[i].h + 0.01);
    });
    // A label that fits is drawn whole at the full size
    expect(labels(scene('\n  0-15: "Source Port"'))[0]).toMatchObject({ lines: ['Source Port'], size: K.labelFontSize });
    // A <br> breaks the line
    expect(labels(scene('\n  0-15: "Source<br>Port"'))[0].lines).toEqual(['Source', 'Port']);
  });

  it('keeps labels and bit numbers from overlapping and inside the picture, in Mermaid\'s TCP example', () => {
    const s = scene('\n  title TCP Packet' + TCP);
    const ts = texts(s).map(textBox);
    for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) {
      const a = ts[i], b = ts[j];
      const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.5 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.5;
      expect(overlap, i + ' ' + j).toBe(false);
    }
    for (const t of ts) {
      expect(t.x0).toBeGreaterThanOrEqual(0);
      expect(t.x1).toBeLessThanOrEqual(s.width);
      expect(t.y0).toBeGreaterThanOrEqual(0);
      expect(t.y1).toBeLessThanOrEqual(s.height);
    }
  });

  it('leaves out a label where even one of its characters can\'t fit its box', () => {
    const s = scene('\n  0: "RW"\n  1-7: "Rest"', 'config:\n  packet:\n    bitsPerRow: 8\n    bitWidth: 8\n    paddingX: 5');
    expect(labels(s).map(t => t.lines.join(' '))).toEqual(['Rest']);
    // Every label drawn, at any size, fits its box
    fc.assert(fc.property(fc.integer({ min: 4, max: 40 }), fc.integer({ min: 0, max: 6 }), fc.integer({ min: 8, max: 60 }), fc.string({ minLength: 1, maxLength: 30 }), (bitWidth, paddingX, rowHeight, text) => {
      if (paddingX >= bitWidth) return;
      const fm = 'config:\n  packet:\n    bitsPerRow: 8\n    bitWidth: ' + bitWidth + '\n    paddingX: ' + paddingX + '\n    rowHeight: ' + rowHeight;
      // Mermaid reads a %%{ even in quotes as a directive, which takes the rest
      // of the source, so the label would be no label (see withoutDirectives)
      const sc = scene('\n  0: ' + JSON.stringify(text.replace(/["\\]/g, 'x').replace(/%%\{/g, '%%x')) + '\n  1-2: "AB CD"', fm);
      const b = blocks(sc);
      for (const t of labels(sc)) {
        const box = textBox(t), r = b.find(x => Math.abs(x.x + x.w / 2 - t.x) < 0.01)!;
        expect(box.x0).toBeGreaterThanOrEqual(r.x - 0.01);
        expect(box.x1).toBeLessThanOrEqual(r.x + r.w + 0.01);
      }
    }), { numRuns: 300 });
  });

  it('keeps bit numbers on a row from overlapping where a box is too narrow for both of its own', () => {
    const rowsApart = (sc: Scene) => {
      const nums = bitNumbers(sc).map(t => ({ y: t.y, ...textBox(t) }));
      for (let i = 0; i < nums.length; i++) for (let j = i + 1; j < nums.length; j++) {
        const a = nums[i], b = nums[j];
        if (a.y === b.y) expect(Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), JSON.stringify([a, b])).toBeLessThanOrEqual(0);
      }
    };
    const s = scene('\n  +126: "Payload"\n  +2: "Flags"', 'config:\n  packet:\n    bitsPerRow: 8\n    bitWidth: 12');
    rowsApart(s);
    // The box's first bit is the one kept
    expect(bitNumbers(s).map(t => t.lines[0])).toContain('126');
    expect(bitNumbers(s).map(t => t.lines[0])).not.toContain('127');
    rowsApart(scene('\n  0-999: "a"\n  1000: "b"\n  1001: "c"\n  1002: "d"\n  1003-1007: "e"', 'config:\n  packet:\n    bitsPerRow: 16\n    bitWidth: 8\n    paddingX: 1'));
    // Mirrored too, where the first bit is at the box's right
    const mirrored = scene('\n  +126: "Payload"\n  +2: "Flags"', 'config:\n  packet:\n    bitsPerRow: 8\n    bitWidth: 12\n    bitOrder: descending');
    rowsApart(mirrored);
    expect(bitNumbers(mirrored).map(t => t.lines[0])).toContain('126');
    expect(bitNumbers(mirrored).map(t => t.lines[0])).not.toContain('127');
  });

  it('keeps a single bit\'s number inside the picture where it\'s wider than the bit', () => {
    const s = scene('\n  0-1022: "a"\n  1023: "b"', 'config:\n  packet:\n    bitsPerRow: 64\n    bitWidth: 8\n    paddingX: 1');
    for (const t of bitNumbers(s)) {
      const box = textBox(t);
      expect(box.x0).toBeGreaterThanOrEqual(0);
      expect(box.x1).toBeLessThanOrEqual(s.width);
    }
  });

  it('widens the picture to hold a bit number or title wider than its columns', () => {
    const fm = 'config:\n  packet:\n    bitsPerRow: 1\n    bitWidth: 4\n    paddingX: 0';
    const s = renderPacket(parsePacket('packet\ntitle ABC\n+12: "A"', 1, fm));
    for (const t of texts(s)) {
      const box = textBox(t);
      expect(box.x0).toBeGreaterThanOrEqual(0);
      expect(box.x1).toBeLessThanOrEqual(s.width);
    }
  });

  it('fits long labels and titles in linear time', () => {
    const growth = (make: (n: number) => string, fm?: string) => {
      const time = (n: number) => {
        const src = make(n);
        let best = Infinity;
        for (let k = 0; k < 3; k++) {
          const t = performance.now();
          renderPacket(parsePacket(src, 1, fm));
          best = Math.min(best, performance.now() - t);
        }
        return best;
      };
      return growthOverSixteenfold(time, 1000);
    };
    // Within the 50,000 characters a diagram may have
    for (const [make, fm] of [
      [(n: number) => 'packet\n0-31: "WWW' + '́'.repeat(n) + '\nX"', 'config:\n  packet:\n    rowHeight: 11'],
      [(n: number) => 'packet\n0-2047: "' + 'word '.repeat(n / 5) + '"', undefined],
      [(n: number) => 'packet\ntitle A' + ' '.repeat(n) + 'B\n0: "a"', undefined],
      // A label on one line of a box 1,024 bits wide
      [(n: number) => 'packet\n0-1023: "' + 'a '.repeat(n / 2) + '"', 'config:\n  packet:\n    bitsPerRow: 1024\n    bitWidth: 200'],
    ] as const) {
      expect(growth(make, fm)).toBeLessThan(GROWTH_LIMIT);
    }
  }, 60000);

  it('draws as part of renderMermaid, alike each time, and draws its PNG', () => {
    const src = '---\ntitle: "TCP Packet"\n---\npacket' + TCP;
    const a = renderMermaid(src), b = renderMermaid(src + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('packet diagram');
    expect(a.diagram.svg).toContain('>TCP Packet</text>');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
    expect(renderMermaid('packet\n  title Nothing')).toEqual({ ok: false, error: 'Empty diagram' });
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\npacket\n  title UDP\n  +16: "Source Port"\n  +16: "Destination Port"\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});
