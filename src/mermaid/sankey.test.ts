import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MermaidError, mixColor, parseColor } from './common';
import { diagramConfig } from './front-matter';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import { layoutSankey } from './sankey-layout';
import { MAX_LINKS, parseSankey, type SankeyLink } from './sankey-parse';
import { renderSankey } from './sankey-render';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const S = THEME.sankey;
const parse = (body: string, frontMatter?: string) => parseSankey('sankey\n' + body, 1, frontMatter);
const scene = (body: string, frontMatter?: string) => renderSankey(parse(body, frontMatter));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Path = Extract<Shape, { kind: 'path' }>;
type Rect = Extract<Shape, { kind: 'rect' }>;
type Text = Extract<Shape, { kind: 'text' }>;
const paths = (s: Scene) => s.shapes.filter((x): x is Path => x.kind === 'path');
const rects = (s: Scene) => s.shapes.filter((x): x is Rect => x.kind === 'rect');
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
/** Node bars: rects in a palette or node color, not a label's backing */
const bars = (s: Scene) => rects(s).filter(r => r.paint.fill !== S.outlineFill);
const label = (s: Scene, start: string) => texts(s).find(t => t.lines[0].startsWith(start))!;
const numbers = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);
const front = (yaml: string) => 'config:\n  sankey:\n' + yaml.split('\n').map(l => '    ' + l).join('\n');
const pale = (c: string) => mixColor(c, '#ffffff', S.linkWhite);
const C = THEME.categorical;

const BASIC = 'Electricity grid,Over generation / exports,104.453\nElectricity grid,Heating and cooling - homes,113.726\nElectricity grid,H2 conversion,27.14';

describe('Sankey diagrams: reading', () => {
  it('reads source,target,value records, nodes in the order first named, with either header', () => {
    for (const header of ['sankey', 'sankey-beta']) {
      const chart = parseSankey(header + '\n\n' + BASIC);
      expect(chart.nodes).toEqual(['Electricity grid', 'Over generation / exports', 'Heating and cooling - homes', 'H2 conversion']);
      expect(chart.links).toEqual([
        { source: 'Electricity grid', target: 'Over generation / exports', value: 104.453, line: 3 },
        { source: 'Electricity grid', target: 'Heating and cooling - homes', value: 113.726, line: 4 },
        { source: 'Electricity grid', target: 'H2 conversion', value: 27.14, line: 5 },
      ]);
    }
  });

  it('skips blank lines and %% comments, and trims fields', () => {
    const chart = parse('\n%% source,target,value\nBio-conversion,Losses,26.862\n\n   \n  Bio-conversion , Solid ,280.322  \n\n\tBio-conversion,Gas,81.144\n');
    expect(chart.links.map(l => [l.source, l.target, l.value, l.line])).toEqual([
      ['Bio-conversion', 'Losses', 26.862, 4], ['Bio-conversion', 'Solid', 280.322, 7], ['Bio-conversion', 'Gas', 81.144, 9],
    ]);
  });

  it('reads quoted fields, with commas, doubled quotes and line breaks in them', () => {
    const chart = parse('Pumped heat,"Heating and cooling, ""homes""",193.026\nPumped heat, "Heating and cooling, commercial" ,"70.672"\n"Two\nlines",x,1\ny,z,2');
    expect(chart.nodes).toEqual(['Pumped heat', 'Heating and cooling, "homes"', 'Heating and cooling, commercial', 'Two\nlines', 'x', 'y', 'z']);
    expect(chart.links.map(l => [l.value, l.line])).toEqual([[193.026, 2], [70.672, 3], [1, 4], [2, 6]]);
    // A name with a line break is drawn on one line, as SVG shows it
    expect(texts(renderSankey(chart)).some(t => t.lines[0].startsWith('Two lines'))).toBe(true);
  });

  it('reads values as parseFloat does, keeps a link written twice, and names of any script', () => {
    const chart = parse('a,b,1e2\na,b,7 units\n__proto__,constructor,0\nCafé,日本,.5');
    expect(chart.links.map(l => l.value)).toEqual([100, 7, 0, 0.5]);
    expect(chart.nodes).toEqual(['a', 'b', '__proto__', 'constructor', 'Café', '日本']);
  });

  it('refuses what the grammar has no place for, on its line', () => {
    expect(error('sankey\na,b')).toBe('Expected source,target,value: three fields, not 2 (line 2)');
    expect(error('sankey\n\na,b,1,2')).toBe('Expected source,target,value: three fields, not 4 (line 3)');
    expect(error('sankey\na,b,lots')).toBe('Expected a number for the value of a → b, not "lots" (line 2)');
    expect(error('sankey\na,b,-3')).toBe('The value of a → b is negative, -3; a link\'s value must be 0 or more (line 2)');
    expect(error('sankey\na,b,Infinity')).toBe('The value of a → b is too large to draw (line 2)');
    expect(error('sankey\n,b,1')).toBe('A link needs a source and a target (line 2)');
    expect(error('sankey\na,"b\n\nc,1')).toBe('A quoted field has no closing quote (line 2)');
    expect(error('sankey\na,"b"c,1')).toBe('Unexpected "c,1" after a quoted field (line 2)');
    expect(error('sankey\na,b"c,1')).toMatch(/^Unexpected quote in "b"c,1".*\(line 2\)$/);
    expect(error('sankey a,b,1')).toBe('Unexpected "a,b,1" after sankey; links go on the lines below it (line 1)');
    // Counted from the source's own first line, front matter and all
    expect(error('---\nconfig:\n  sankey:\n    showValues: false\n---\nsankey\na,b')).toMatch(/\(line 7\)$/);
    // A line break inside quotes counts
    expect(error('sankey\n"a\nb",c,1\nd,e')).toMatch(/\(line 4\)$/);
  });

  it('refuses a loop, naming a link of it, as d3-sankey can\'t lay one out', () => {
    expect(error('sankey\na,b,1\nb,c,1\nc,a,1')).toBe('Links can\'t run in a loop: a → b → c → a (line 4)');
    expect(error('sankey\na,b,1\nb,b,1')).toBe('A link can\'t run from b to itself (line 3)');
  });

  it('draws no picture of a diagram with no links, and refuses too many', () => {
    expect(renderMermaid('sankey')).toEqual({ ok: false, error: 'Empty diagram' });
    expect(renderMermaid('sankey\n\n%% nothing yet\n')).toEqual({ ok: false, error: 'Empty diagram' });
    const many = Array.from({ length: MAX_LINKS + 1 }, (_, i) => 'a' + i + ',b,1').join('\n');
    expect(error('sankey\n' + many)).toBe('Too many links to draw (at most ' + MAX_LINKS + ') (line ' + (MAX_LINKS + 2) + ')');
  });

  it('lays out the most links it reads, all into one node and out of one, quickly', () => {
    const fan = Array.from({ length: MAX_LINKS / 2 }, (_, i) => 'a' + i + ',hub,' + (i + 1) + '\nhub,b' + i + ',' + (i + 1)).join('\n');
    const t0 = performance.now();
    expect(renderMermaid('sankey\n' + fan).ok).toBe(true);
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it('reads config: sankey: in the front matter', () => {
    const c = parse('a,b,1', front('showValues: false\nprefix: "$"\nsuffix: " TWh"\nlinkColor: source\nnodeAlignment: left\nnodeWidth: 15\nnodePadding: 20\nwidth: 800\nheight: 300\nlabelStyle: outlined\nnodeColors:\n  Electricity grid: "#4e79a7"\n  "Odd: name": red\n  bad: notacolor')).config;
    expect(c).toMatchObject({ showValues: false, prefix: '$', suffix: ' TWh', linkColor: 'source', nodeAlignment: 'left', nodeWidth: 15, nodePadding: 20, width: 800, height: 300, labelStyle: 'outlined' });
    expect([...c.nodeColors]).toEqual([['Electricity grid', '#4e79a7'], ['Odd: name', '#ff0000']]);
    expect(parse('a,b,1', front('linkColor: "#a1a1a1"')).config.linkColor).toBe('#a1a1a1');
    // Defaults, and what isn't one of the settings' values
    expect(parse('a,b,1').config).toMatchObject({ showValues: true, prefix: '', suffix: '', linkColor: 'gradient', nodeAlignment: 'justify', nodeWidth: 10, nodePadding: 12, width: 600, height: 400, labelStyle: 'legacy' });
    expect(parse('a,b,1', front('linkColor: rainbow\nnodeAlignment: middle\nwidth: 1e9\nnodeWidth: wide')).config).toMatchObject({ linkColor: 'gradient', nodeAlignment: 'justify', width: S.maxExtent, nodeWidth: 10 });
    // A number past a double's range is at the range's nearest end; one that
    // isn't a number, or is blank, is the default
    expect(parse('a,b,1', front('width: 1e400\nheight: -1e400\nnodePadding: Infinity')).config).toMatchObject({ width: S.maxExtent, height: S.minExtent, nodePadding: S.maxNodePadding });
    expect(parse('a,b,1', front('width: NaN\nheight: ""\nnodeWidth: "  "')).config).toMatchObject({ width: S.width, height: S.height, nodeWidth: S.nodeWidth });
    // Another kind's config is not this one's
    expect(parse('a,b,1', 'config:\n  pie:\n    showValues: false').config.showValues).toBe(true);
  });

  it('reads colors as CSS does: hsl() and hsla(), and every named color', () => {
    expect(parseColor('hsl(120, 100%, 50%)')).toBe('#00ff00');
    expect(parseColor('hsla(240 100% 50% / 0.5)')).toBe('#0000ff');
    expect(parseColor('hsl(0deg, 0%, 50%)')).toBe('#808080');
    expect(parseColor('hsl(-120 100% 25%)')).toBe('#000080');
    expect(parseColor('hsl(30, 100%, 50%)')).toBe('#ff8000');
    expect(parseColor('royalblue')).toBe('#4169e1');
    expect(parseColor('RebeccaPurple')).toBe('#663399');
    expect(parseColor('lightgoldenrodyellow')).toBe('#fafad2');
    expect(parseColor('hsl(1, 2)')).toBeUndefined();
    // CSS's numbers: a leading point, exponents, signs, either separator
    expect(parseColor('hsl(.5turn 100% 50%)')).toBe('#00ffff');
    expect(parseColor('hsl(1.2e2, 1e2%, 5e1%)')).toBe('#00ff00');
    expect(parseColor('hsl(+240deg,100%,50%)')).toBe('#0000ff');
    expect(parseColor('hsla(0 100% 50% / .5)')).toBe('#ff0000');
    expect(parseColor('hsl(0 100 50)')).toBe('#ff0000');
    // A number past a double's range is no color, not #NaNNaNNaN
    expect(parseColor('hsl(' + '9'.repeat(309) + ', 100%, 50%)')).toBeUndefined();
    expect(parseColor('hsl(0, 1e400%, 50%)')).toBeUndefined();
    expect(parseColor('hsl(1., 100%, 50%)')).toBeUndefined();
    const huge = renderMermaid('graph TD\n  A\n  style A fill:hsl(' + '9'.repeat(309) + ',100%,50%)');
    expect(huge.ok && huge.diagram.svg).not.toMatch(/NaN/);
    const c = parse('a,b,1', front('linkColor: "hsl(0, 100%, 50%)"\nnodeColors:\n  a: royalblue\n  b: "hsl(120, 100%, 25%)"')).config;
    expect(c.linkColor).toBe('#ff0000');
    expect([...c.nodeColors]).toEqual([['a', '#4169e1'], ['b', '#008000']]);
  });

  it('reads rgb() channels as numbers or percentages, as CSS does', () => {
    expect(parseColor('rgb(100%, 0%, 0%)')).toBe('#ff0000');
    expect(parseColor('rgb(50% 25% 100% / 40%)')).toBe('#8040ff');
    expect(parseColor('rgba(0%, 100%, 0%, 50%)')).toBe('#00ff00');
    expect(parseColor('rgb(255 50% 0)')).toBe('#ff8000');
    expect(parseColor('rgb(.5e3, -4, 12.7)')).toBe('#ff000d');
    expect(parseColor('rgb(120%, 0%, 0%)')).toBe('#ff0000');
    // The comma form takes numbers or percentages, not both
    expect(parseColor('rgb(255, 50%, 0)')).toBeUndefined();
    expect(parseColor('rgb(1e400, 0, 0)')).toBeUndefined();
    expect(parseColor('rgb(1e400%, 0%, 0%)')).toBeUndefined();
    expect(parseColor('rgb(0, 0, 255)')).toBe('#0000ff');
  });

  it('reads YAML\'s true and false in each of their cases', () => {
    for (const no of ['false', 'False', 'FALSE']) expect(parse('a,b,1', front('showValues: ' + no)).config.showValues, no).toBe(false);
    for (const yes of ['true', 'True', 'TRUE', 'fAlSe']) expect(parse('a,b,1', front('showValues: ' + yes)).config.showValues, yes).toBe(true);
  });

  it('keeps a prefix and a suffix to their first 100 characters', () => {
    const c = parse('a,b,1', front('prefix: "' + 'p'.repeat(40000) + '"\nsuffix: "' + '😀'.repeat(150) + '"')).config;
    expect(c.prefix).toBe('p'.repeat(100));
    expect(c.suffix).toBe('😀'.repeat(100));
    expect(parse('a,b,1', front('prefix: "£"\nsuffix: " TWh"')).config).toMatchObject({ prefix: '£', suffix: ' TWh' });
  });

  it('takes a width and height of any size from 1 px up to its limit', () => {
    expect(parse('a,b,1', front('width: 60\nheight: 40')).config).toMatchObject({ width: 60, height: 40 });
    expect(parse('a,b,1', front('width: 0\nheight: -5')).config).toMatchObject({ width: 1, height: 1 });
    expect(scene('a,b,1', front('width: 60\nheight: 40\nshowValues: false')).height).toBeCloseTo(40 + 2 * S.margin, 6);
  });

  it('skips a directive over several lines after the header, counting its lines', () => {
    const chart = parse('%%{init: {\n  "sankey": {"showValues": false}\n}}%%\na,b,1');
    expect(chart.links).toEqual([{ source: 'a', target: 'b', value: 1, line: 5 }]);
    expect(error('sankey\n%%{init: {\n  "theme": "base"\n}}%%\na,b')).toMatch(/\(line 5\)$/);
    // A comment after its close, on its last line or its only one
    expect(parse('%%{init: {\n  "theme": "base"\n}}%% %% a comment\na,b,1').links.map(l => l.line)).toEqual([5]);
    expect(parse('%%{init: {"theme": "base"}}%%   %% note\na,b,1\nc,d,2').links.map(l => l.line)).toEqual([3, 4]);
  });

  it('refuses values whose sum is too large to lay out', () => {
    expect(error('sankey\na,b,1e308\na,c,1e308')).toBe('The links of a add up to more than can be drawn (line 3)');
    expect(error('sankey\na,c,1e308\nb,c,1e308')).toBe('The links of c add up to more than can be drawn (line 3)');
    // Values each in range, weighed by the columns their links span, lay out
    const r = renderMermaid('sankey\na,b,1.5e308\nx,y,1\ny,b,1');
    expect(r.ok && r.diagram.svg).not.toMatch(/NaN|Infinity/);
    expect(r.ok && texts(r.diagram.scene).map(t => t.lines[0])).toEqual(['a 1.5e+308', 'b 1.5e+308', 'x 1', 'y 1']);
  });

  it('reads nested keys of the front matter by their indentation', () => {
    expect(diagramConfig('title: T\nconfig:\n  theme: base\n  sankey:\n    width: 5 # a comment\n    nodeColors:\n      \'It\'\'s\': "#fff"\n  gantt:\n    width: 9', 'sankey'))
      .toEqual([{ path: ['width'], value: '5' }, { path: ['nodeColors', 'It\'s'], value: '#fff' }]);
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('a', 'b', 'c', ',', '"', '""', '1', '-2', '3.5', 'x', '\n', ' ', '%%', 'sankey', '\t', 'é', '1e308', '5e-324', '1e200');
    fc.assert(fc.property(fc.array(piece, { maxLength: 40 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(''), noise]) {
        try {
          renderSankey(parseSankey('sankey\n' + body));
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        expect(() => renderMermaid('sankey\n' + body)).not.toThrow();
        const r = renderMermaid('sankey\n' + body);
        if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
        else expect(r.diagram.svg).not.toMatch(/NaN|Infinity/);
      }
    }), { numRuns: 400 });
  });
});

// Positions d3-sankey 0.12.3 gives this graph in Mermaid's extent, nodes
// [layer, y0, y1] and links [y0, y1, width], each alignment
const D3_LINKS: Array<[string, string, number]> = [['A', 'X', 5], ['A', 'Y', 3], ['B', 'X', 2], ['B', 'Z', 4], ['X', 'P', 6], ['Y', 'P', 2], ['Y', 'Q', 1], ['Z', 'Q', 4], ['X', 'R', 1], ['C', 'P', 2.5], ['A', 'K', 1]];
const D3 = {
  justify: {
    nodes: [[0, 0, 164.057], [1, 0, 127.6], [1, 154.6, 209.286], [0, 263.629, 373.0], [1, 312.668, 385.583], [2, 0, 191.4], [2, 308.857, 400.0], [2, 218.4, 236.629], [0, 191.057, 236.629], [2, 263.629, 281.857]],
    links: [[45.571, 45.571, 91.143], [118.486, 181.943, 54.686], [281.857, 109.371, 36.457], [336.543, 349.126, 72.914], [54.686, 54.686, 109.371], [172.829, 127.6, 36.457], [200.171, 317.971, 18.229], [349.126, 363.543, 72.914], [118.486, 227.514, 18.229], [213.843, 168.614, 45.571], [154.943, 272.743, 18.229]],
  },
  left: {
    nodes: [[0, 0, 177.943], [1, 0, 138.4], [1, 165.4, 224.714], [0, 281.371, 400], [1, 320.914, 400], [2, 0, 207.6], [2, 283.769, 382.626], [2, 234.6, 254.371], [0, 204.943, 254.371], [1, 251.714, 271.486]],
    links: [[49.429, 49.429, 98.857], [128.514, 195.057, 59.314], [301.143, 118.629, 39.543], [360.457, 360.457, 79.086], [59.314, 59.314, 118.629], [185.171, 138.4, 39.543], [214.829, 293.654, 19.771], [360.457, 343.083, 79.086], [128.514, 244.486, 19.771], [229.657, 182.886, 49.429], [168.057, 261.6, 19.771]],
  },
  right: {
    nodes: [[0, 24.054, 188.111], [1, 0, 127.6], [1, 154.6, 209.286], [0, 215.111, 324.483], [1, 308.857, 381.771], [2, 0, 191.4], [2, 308.857, 400.0], [2, 218.4, 236.629], [1, 236.286, 281.857], [2, 263.629, 281.857]],
    links: [[69.626, 45.571, 91.143], [142.54, 181.943, 54.686], [233.34, 109.371, 36.457], [288.026, 345.314, 72.914], [54.686, 54.686, 109.371], [172.829, 127.6, 36.457], [200.171, 317.971, 18.229], [345.314, 363.543, 72.914], [118.486, 227.514, 18.229], [259.071, 168.614, 45.571], [178.997, 272.743, 18.229]],
  },
  center: {
    nodes: [[0, 28.841, 179.012], [1, 0, 116.8], [1, 143.8, 193.857], [0, 230.313, 330.427], [1, 333.257, 400], [2, 0, 175.2], [2, 289.744, 373.173], [2, 202.2, 218.886], [1, 264.543, 306.257], [1, 220.857, 237.543]],
    links: [[70.555, 41.714, 83.429], [137.298, 168.829, 50.057], [246.998, 100.114, 33.371], [297.055, 366.629, 66.743], [50.057, 50.057, 100.114], [160.486, 116.8, 33.371], [185.514, 298.087, 16.686], [366.629, 339.801, 66.743], [108.457, 210.543, 16.686], [285.4, 154.343, 41.714], [170.669, 229.2, 16.686]],
  },
} as const;

describe('Sankey diagrams: layout', () => {
  const links: SankeyLink[] = D3_LINKS.map(([source, target, value], i) => ({ source, target, value, line: i + 2 }));
  const names = ['A', 'X', 'Y', 'B', 'Z', 'P', 'Q', 'R', 'C', 'K'];

  it('puts nodes and links where d3-sankey puts them, in each alignment', () => {
    for (const align of ['justify', 'left', 'right', 'center'] as const) {
      const out = layoutSankey(names, links, { width: 600, height: 400, nodeWidth: 10, nodePadding: 27, align });
      out.nodes.forEach((n, i) => {
        const [layer, y0, y1] = D3[align].nodes[i];
        expect([n.layer, n.x0, n.x1], align + ' ' + n.name).toEqual([layer, layer * 295, layer * 295 + 10]);
        expect(n.y0, align + ' ' + n.name).toBeCloseTo(y0, 2);
        expect(n.y1, align + ' ' + n.name).toBeCloseTo(y1, 2);
      });
      out.links.forEach((l, i) => {
        const [y0, y1, width] = D3[align].links[i];
        expect([l.y0, l.y1, l.width].map(v => Math.round(v * 1000) / 1000), align + ' link ' + i).toEqual([y0, y1, width]);
      });
    }
  });

  it('keeps nodes of a column apart and inside the extent, each as tall as its value', () => {
    const out = layoutSankey(names, links, { width: 600, height: 400, nodeWidth: 10, nodePadding: 27, align: 'justify' });
    const scale = (out.nodes[0].y1 - out.nodes[0].y0) / out.nodes[0].value;
    for (const n of out.nodes) {
      expect(n.y1 - n.y0).toBeCloseTo(n.value * scale, 6);
      expect(n.y0).toBeGreaterThanOrEqual(-1e-6);
      expect(n.y1).toBeLessThanOrEqual(400 + 1e-6);
      for (const m of out.nodes) if (m !== n && m.layer === n.layer) expect(m.y1 <= n.y0 - 27 + 1e-6 || n.y1 <= m.y0 - 27 + 1e-6).toBe(true);
    }
  });

  it('gives nodes and links no height where every value is 0', () => {
    const out = layoutSankey(['a', 'b'], [{ source: 'a', target: 'b', value: 0, line: 2 }], { width: 600, height: 400, nodeWidth: 10, nodePadding: 12, align: 'justify' });
    expect(out.nodes.map(n => n.y1 - n.y0)).toEqual([0, 0]);
    expect(out.links[0].width).toBe(0);
  });
});

describe('Sankey diagrams: drawing', () => {
  const GRAPH = 'A,X,5\nA,Y,3\nB,X,2\nB,Z,4\nX,P,6\nY,P,2\nY,Q,1\nZ,Q,4\nX,R,1\nC,P,2.5\nA,K,1';

  it('draws a bar for each node in the palette\'s colors in the order first named, and links under them', () => {
    const s = scene(GRAPH);
    const b = bars(s);
    expect(b.map(r => r.paint.fill)).toEqual(['A', 'X', 'Y', 'B', 'Z', 'P', 'Q', 'R', 'C', 'K'].map((_, i) => C[i % C.length]));
    expect(b.every(r => !r.paint.stroke && Math.abs(r.w - 10) < 1e-9)).toBe(true);
    const firstBar = s.shapes.indexOf(b[0]);
    const lastPath = s.shapes.lastIndexOf(paths(s).at(-1)!);
    expect(lastPath).toBeLessThan(firstBar);
    // Labels over all
    expect(s.shapes.indexOf(texts(s)[0])).toBeGreaterThan(s.shapes.indexOf(b.at(-1)!));
  });

  it('draws each link as a filled band from its source\'s right side to its target\'s left, as thick as its value', () => {
    const s = scene('a,b,3\na,c,1', front('linkColor: source'));
    const [a, b, c] = bars(s);
    const [ab, ac] = paths(s);
    for (const [p, from, to] of [[ab, a, b], [ac, a, c]] as const) {
      expect(p.d).toMatch(/^M\S+ \S+ C(\S+ \S+ ){2}\S+ \S+ L\S+ \S+ C(\S+ \S+ ){2}\S+ \S+ Z$/);
      expect(p.paint.stroke).toBeUndefined();
      const n = numbers(p.d);
      // Starts at the source's right side, reaches the target's left side
      expect(n[0]).toBeCloseTo(from.x + from.w, 1);
      expect(n[6]).toBeCloseTo(to.x, 1);
      expect(n[7]).toBeGreaterThanOrEqual(to.y - 0.01);
      expect(n[9]).toBeLessThanOrEqual(to.y + to.h + 0.01);
    }
    // a's two links fill its height, 3 to 1, the first on top
    const thick = (p: Path) => { const n = numbers(p.d); return n[9] - n[7]; };
    expect(thick(ab) + thick(ac)).toBeCloseTo(a.h, 1);
    expect(thick(ab) / thick(ac)).toBeCloseTo(3, 1);
    expect(numbers(ab.d)[1]).toBeCloseTo(a.y, 1);
  });

  it('colors links by source, target, a color, or as slices of a gradient from source to target', () => {
    const colorsOf = (yaml?: string) => paths(scene('a,b,1', yaml && front(yaml))).map(p => p.paint.fill);
    expect(colorsOf('linkColor: source')).toEqual([pale(C[0])]);
    expect(colorsOf('linkColor: target')).toEqual([pale(C[1])]);
    expect(colorsOf('linkColor: "#a1a1a1"')).toEqual([pale('#a1a1a1')]);
    const gradient = colorsOf();
    expect(gradient.length).toBeGreaterThan(10);
    expect(gradient[0]).toBe(pale(mixColor(C[0], C[1], 0.5 / gradient.length)));
    expect(gradient.at(-1)).toBe(pale(mixColor(C[0], C[1], 1 - 0.5 / gradient.length)));
    // Slices meet with no gap: each starts where the one before ends, or before
    const ps = paths(scene('a,b,1'));
    for (let i = 1; i < ps.length; i++) expect(numbers(ps[i].d)[0]).toBeLessThanOrEqual(numbers(ps[i - 1].d)[6] + 1e-6);
  });

  it('gives a node its own color from nodeColors, and the palette\'s to the rest in order', () => {
    const s = scene(BASIC, front('nodeColors:\n  Electricity grid: "#4e79a7"\n  Losses: "#bab0ab"'));
    expect(bars(s).map(r => r.paint.fill)).toEqual(['#4e79a7', C[0], C[1], C[2]]);
  });

  it('labels nodes in the left half on their right and the rest on their left, with their values', () => {
    const s = scene(GRAPH);
    const bar = (i: number) => bars(s)[i];
    const a = label(s, 'A '), p = label(s, 'P ');
    expect(a.lines).toEqual(['A 9']);
    expect(a.anchor).toBe('start');
    expect(a.x).toBeCloseTo(bar(0).x + bar(0).w + S.labelGap, 6);
    expect(a.y).toBeCloseTo(bar(0).y + bar(0).h / 2, 6);
    expect(p.lines).toEqual(['P 10.5']);
    expect(p.anchor).toBe('end');
    expect(p.x).toBeCloseTo(bar(5).x - S.labelGap, 6);
    // The middle column is in the right half: its left edge is at 295 of 600
    expect(label(s, 'X ').anchor).toBe('start');
    expect(label(s, 'X ').size).toBe(14);
  });

  it('writes values rounded to two decimals with the prefix and suffix, or none with showValues false', () => {
    expect(texts(scene('a,b,1.23456\na,c,2', front('prefix: "$"\nsuffix: " M"'))).map(t => t.lines[0])).toEqual(['a $3.23 M', 'b $1.23 M', 'c $2 M']);
    expect(texts(scene('a,b,1', front('showValues: false'))).map(t => t.lines[0])).toEqual(['a', 'b']);
  });

  it('narrows the padding where it would leave links less than a third of the height', () => {
    const fan = Array.from({ length: 17 }, (_, i) => 'hub,t' + i + ',' + (i + 1)).join('\n');
    const s = scene(fan);
    const targets = bars(s).slice(1).sort((p, q) => p.y - q.y);
    const total = targets.reduce((a, r) => a + r.h, 0);
    expect(total).toBeGreaterThanOrEqual(400 / 3 - 1e-6);
    // The gaps are even (but where a node under 1 px is drawn 1 px tall),
    // and narrower than the 27 px asked for
    const gaps = targets.slice(1).map((r, i) => r.y - (targets[i].y + targets[i].h));
    for (const g of gaps) expect(Math.abs(g - gaps[0])).toBeLessThan(0.2);
    expect(gaps[0]).toBeLessThan(27);
  });

  it('narrows the nodes where the width leaves no room between columns for links', () => {
    const s = scene('a,b,1', front('width: 20\nlinkColor: source'));
    const [a, b] = bars(s);
    expect(b.x - (a.x + a.w)).toBeGreaterThan(1);
    expect(a.w).toBeLessThan(10);
    const n = numbers(paths(s)[0].d);
    expect(n[6] - n[0]).toBeGreaterThan(1);
    // Where they fit, nodes are as wide as asked, however close
    const wide = bars(scene('a,b,1\nb,c,1', front('nodeWidth: 150')));
    expect(wide.map(r => r.w)).toEqual([150, 150, 150]);
  });

  it('pads nodes 15 px more where values are shown, as Mermaid does', () => {
    const gap = (s: Scene) => { const [, b, c] = bars(s); return c.y - (b.y + b.h); };
    expect(gap(scene('a,b,1\na,c,1'))).toBeCloseTo(27, 6);
    expect(gap(scene('a,b,1\na,c,1', front('showValues: false')))).toBeCloseTo(12, 6);
    expect(gap(scene('a,b,1\na,c,1', front('showValues: false\nnodePadding: 40')))).toBeCloseTo(40, 6);
  });

  it('honors nodeWidth, width, height and nodeAlignment', () => {
    const s = scene('a,b,1\nc,d,1\nd,e,1', front('nodeWidth: 15\nwidth: 400\nheight: 200\nnodeAlignment: left'));
    const b = bars(s);
    expect(b.every(r => Math.abs(r.w - 15) < 1e-9)).toBe(true);
    const xs = b.map(r => r.x - b[0].x);
    // left: b in the middle column, not the last
    expect(xs.map(Math.round)).toEqual([0, 193, 0, 193, 385]);
    expect(Math.max(...b.map(r => r.y + r.h)) - Math.min(...b.map(r => r.y))).toBeCloseTo(200, 6);
  });

  it('places outlined labels by the column of the node of most value, each on a white box', () => {
    const s = scene('a,hub,5\nb,hub,1\nhub,c,6\nc,d,6', front('labelStyle: outlined\nshowValues: false'));
    expect(label(s, 'a').anchor).toBe('end');
    expect(label(s, 'hub').anchor).toBe('start');
    expect(label(s, 'd').anchor).toBe('start');
    const backs = rects(s).filter(r => r.paint.fill === S.outlineFill);
    expect(backs.length).toBe(5);
    const t = label(s, 'a'), w = textWidth('a', S.fontSize);
    expect(backs[0].x + backs[0].w).toBeCloseTo(t.x + S.outlinePadX, 6);
    expect(backs[0].x).toBeCloseTo(t.x - w - S.outlinePadX, 6);
  });

  it('draws a node and link of no value a pixel thick', () => {
    const s = scene('a,b,0', front('linkColor: source'));
    expect(bars(s).map(r => r.h)).toEqual([1, 1]);
    const n = numbers(paths(s)[0].d);
    expect(n[9] - n[7]).toBeCloseTo(1, 6);
  });

  it('keeps everything inside a picture that fits a 6.5-inch column at Mermaid\'s size', () => {
    const s = scene(GRAPH);
    expect(s.width).toBeLessThanOrEqual(624);
    expectInside(s);
    expectInside(scene(BASIC, front('labelStyle: outlined')));
  });

  it('draws alike each time, and draws its PNG', () => {
    const src = 'sankey\n' + GRAPH;
    const a = renderMermaid(src), b = renderMermaid(src + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('Sankey diagram');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nsankey\n\nA,B,10\nA,C,5\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    // A drawing, its picture an SVG in the package, not the fence as code
    const zip = await JSZip.loadAsync(docx);
    const blip = (await zip.file('word/document.xml')!.async('string')).match(/<asvg:svgBlip [^>]*r:embed="(rId\d+)"/);
    expect(blip).not.toBeNull();
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    const target = rels.match(new RegExp('<Relationship [^>]*Id="' + blip![1] + '"[^>]*Target="([^"]+)"'))?.[1] ?? rels.match(new RegExp('<Relationship [^>]*Target="([^"]+)"[^>]*Id="' + blip![1] + '"'))?.[1];
    expect(target).toMatch(/\.svg$/);
    expect(zip.file('word/' + target)).not.toBeNull();
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});

/** Every shape and text of `s` within its picture */
function expectInside(s: Scene) {
  const inside = (x: number, y: number) => {
    expect(x).toBeGreaterThanOrEqual(-0.01);
    expect(y).toBeGreaterThanOrEqual(-0.01);
    expect(x).toBeLessThanOrEqual(s.width + 0.01);
    expect(y).toBeLessThanOrEqual(s.height + 0.01);
  };
  for (const x of s.shapes) {
    if (x.kind === 'path') { const n = numbers(x.d); for (let i = 0; i < n.length; i += 2) inside(n[i], n[i + 1]); }
    else if (x.kind === 'rect') { inside(x.x, x.y); inside(x.x + x.w, x.y + x.h); }
    else if (x.kind === 'text') {
      const w = textWidth(x.lines[0], x.size);
      const left = x.anchor === 'start' ? x.x : x.anchor === 'middle' ? x.x - w / 2 : x.x - w;
      inside(left, x.y - x.lineHeight / 2);
      inside(left + w, x.y + x.lineHeight / 2);
    }
  }
}
