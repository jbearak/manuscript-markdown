import { describe, expect, it } from 'bun:test';
import { inflateSync } from 'zlib';
import { convertMdToDocx } from '../md-to-docx';
import { decodeStyledLabel } from './styled-label';
import { renderMermaid } from './index';
import { parseFlowchart } from './flowchart-parse';
import { renderFlowchart } from './flowchart-render';
import { sceneToPng } from './raster';
import type { Shape } from './scene';

/** A figure laid out by hand, with every control the layout block has:
 *  boxes, left and centered text with baselines, a rule, explicit points,
 *  bends, label places and arrowheads */
const PLACED = [
  'flowchart TB',
  '  q["<span style=\'font-size:17px;color:#161615\'><b>Had she used no method, or<br>stopped?</b></span><hr style=\'border-color:#b9b7b0\'><span style=\'font-size:14px;color:#52514e\'>A note<br>on two lines</span>"]:::box',
  '  yes("Intended"):::outcome',
  '  no("Not intended"):::outcome',
  '  q -->|Yes| yes',
  '  q -->|Right time,<br>or later| no',
  '  classDef box fill:#f4f3ef,stroke:#716f69,stroke-width:1.4px,rx:8px,ry:8px',
  '  classDef outcome fill:#fff,stroke:#161615,stroke-width:2px,rx:10px,font-size:19px,font-weight:bold,color:#161615',
  '  linkStyle default stroke:#52514e,stroke-width:1.8px,font-size:15px,line-height:18px,color:#52514e',
  '  %% @layout v1',
  '  %% @canvas 800x400',
  '  %% @heads 11x11',
  '  %% q    at 210,90 ; size 340x140 ; align left 16 ; baselines 30 53 68 90 108',
  '  %% yes  at 690,90 ; size 180x52 ; align center ; baselines 33',
  '  %% no   at 115,330 ; size 150x52 ; align center ; baselines 33',
  '  %% q->yes  from 380,90 ; to 596,90 ; label at 400,82',
  '  %% q->no   from 40,67 ; via 18,67 18,330 ; to 36,330 ; label at 24,160',
  '  %% @end',
].join('\n');

const draw = (source: string) => {
  const r = renderMermaid(source, 'Helvetica');
  if (!r.ok) throw new Error(r.error);
  return r.diagram;
};

describe('a flowchart\'s layout block', () => {
  it('draws each node, line, rule, edge and label where the block says', () => {
    const { svg, width, height, scene } = draw(PLACED);
    expect([width, height]).toEqual([800, 400]);
    expect(scene.warnings).toBeUndefined();
    // Boxes: at is the center; rx from the classDef
    expect(svg).toContain('<rect x="40" y="20" width="340" height="140" rx="8" ry="8" fill="#f4f3ef" stroke="#716f69" stroke-width="1.4"/>');
    expect(svg).toContain('<rect x="600" y="64" width="180" height="52" rx="10" ry="10" fill="#ffffff" stroke="#161615" stroke-width="2"/>');
    // Left-aligned lines at their baselines, the rule a line of its own,
    // the notes in their span's size and color
    expect(svg).toContain('<tspan x="56" y="50"><tspan font-size="17" font-weight="bold" fill="#161615">Had she used no method, or</tspan></tspan>');
    expect(svg).toContain('<tspan x="56" y="73">');
    expect(svg).toContain('<line x1="56" y1="88" x2="364" y2="88" fill="none" stroke="#b9b7b0" stroke-width="1"/>');
    expect(svg).toContain('<tspan x="56" y="110"><tspan fill="#52514e">A note</tspan></tspan>');
    expect(svg).toContain('<tspan x="56" y="128"><tspan fill="#52514e">on two lines</tspan></tspan>');
    // A centered outcome
    expect(svg).toContain('<text x="690" y="97" font-size="19" font-weight="bold" text-anchor="middle" fill="#161615">Intended</text>');
    // Edges run to their tips, through their bends, the heads unstroked
    expect(svg).toContain('<path d="M40 67 L18 67 L18 330 L36 330" fill="none" stroke="#52514e" stroke-width="1.8"/>');
    expect(svg).toContain('<polygon points="36,330 25,335.5 25,324.5" fill="#52514e"/>');
    expect(svg).toContain('<polygon points="596,90 585,95.5 585,84.5" fill="#52514e"/>');
    // Labels from their start at their baselines, at linkStyle's line
    // height, with no fill behind them
    expect(svg).toContain('<text x="400" y="82" font-size="15" text-anchor="start" fill="#52514e">Yes</text>');
    expect(svg).toContain('<text x="24" y="160" font-size="15" text-anchor="start" fill="#52514e">Right time,</text>');
    expect(svg).toContain('<text x="24" y="178" font-size="15" text-anchor="start" fill="#52514e">or later</text>');
    expect(svg).not.toContain('fill="#ffffff"/><text x="400"');
  });

  it('draws edges over the nodes they meet, and nothing past the canvas', () => {
    const { scene } = draw(PLACED);
    const kinds = scene.shapes.map(s => s.kind);
    expect(kinds.lastIndexOf('rect')).toBeLessThan(kinds.indexOf('path'));
    expect(scene.shapes.every(s => s.kind !== 'rect' || (s.x >= 0 && s.x + s.w <= 800))).toBe(true);
  });

  it('is skipped by Mermaid\'s own reading: the block is comments, and the flowchart reads as without it', () => {
    const chart = parseFlowchart(PLACED);
    const bare = parseFlowchart(PLACED.split('\n').filter(l => !l.trim().startsWith('%%')).join('\n'));
    expect([...chart.nodes.keys()]).toEqual([...bare.nodes.keys()]);
    expect(chart.edges).toEqual(bare.edges);
    expect(bare.layout).toBeUndefined();
  });

  it('leaves auto-layout as it was without @canvas, and says so', () => {
    const without = PLACED.replace('  %% @canvas 800x400\n', '');
    const bare = PLACED.split('\n').filter(l => !l.trim().startsWith('%%')).join('\n');
    const d = draw(without);
    expect(d.svg).toBe(draw(bare).svg);
    expect(d.scene.warnings).toEqual(['Line 10: the layout block places nothing without @canvas WxH, so the flowchart is laid out as without it']);
  });

  it('lays a flowchart out as without the block where a node has no place, and says which', () => {
    const missing = PLACED.replace(/ {2}%% no {3}at[^\n]*\n/, '');
    const bare = PLACED.split('\n').filter(l => !l.trim().startsWith('%%')).join('\n');
    const d = draw(missing);
    expect(d.svg).toBe(draw(bare).svg);
    expect(d.scene.warnings).toEqual(['Line 11: under @canvas every node and subgraph needs at and size, and no has none, so the flowchart is laid out as without the block']);
  });

  it('passes over what it can\'t read, with a warning, and draws the rest', () => {
    const odd = PLACED
      .replace('  %% @end', '  %% ghost at 1,1 ; size 2x2\n  %% q nudge 10,0\n  %% yes at 690 90\n  %% q->ghost from 1,1\n  %% edge e9 to 1,1\n  %% @end')
      .replace('baselines 33\n  %% no', 'baselines 33 ; wobble 3\n  %% no');
    const d = draw(odd);
    expect(d.width).toBe(800);
    expect(d.scene.warnings).toEqual([
      'Line 14: unknown node instruction wobble, so it\'s ignored',
      'Line 18: the flowchart has no node or subgraph ghost, so it\'s ignored',
      'Line 19: nudge isn\'t drawn here, as every node under @canvas is placed with at, so it\'s ignored',
      'Line 20: at takes x,y, so it\'s ignored',
      'Line 21: no edge q->ghost, so it\'s ignored',
      'Line 22: no edge has the id e9, so it\'s ignored',
    ]);
  });

  it('names an edge by its id, by its ends, or by its ends and which of them it is', () => {
    const src = [
      'flowchart LR', '  a --> b', '  a e2@--> b', '  a --> c',
      '  %% @layout v1', '  %% @canvas 300x100',
      '  %% a at 20,50 ; size 20x20', '  %% b at 200,50 ; size 20x20', '  %% c at 280,50 ; size 20x20',
      '  %% a->b#1 from 30,40 ; to 190,40', '  %% edge e2 from 30,60 ; to 190,60', '  %% a->c via 100,90',
      '  %% @end',
    ].join('\n');
    const { svg, scene } = draw(src);
    expect(scene.warnings).toBeUndefined();
    expect(svg).toContain('<path d="M30 40 L182.35 40"');
    expect(svg).toContain('<path d="M30 60 L182.35 60"');
    // An end not given is where a line from its box's center toward the
    // next point leaves the box
    expect(svg).toMatch(/<path d="M\d+(\.\d+)? \d+(\.\d+)? L100 90 L/);
    const ambiguous = draw(src.replace('a->b#1', 'a->b'));
    expect(ambiguous.scene.warnings).toEqual(['Line 10: there are 2 edges a->b: name one as a->b#1, #2 and so on, so it\'s ignored']);
  });

  it('carries on past the baselines given, at their spacing, and warns of the difference', () => {
    const d = draw(PLACED.replace('baselines 30 53 68 90 108', 'baselines 30 53 68 90'));
    expect(d.svg).toContain('<tspan x="56" y="132">');
    expect(d.scene.warnings).toEqual(['q\'s label has 5 lines (each rule one) and 4 baselines, so the rest follow the last spacing']);
  });

  it('warns in Word export of what the block couldn\'t use', async () => {
    const { warnings } = await convertMdToDocx('```mermaid\n' + PLACED.replace('size 180x52 ; align center ; baselines 33\n  %% no', 'size 180x52 ; tilt 4\n  %% no') + '\n```\n');
    expect(warnings).toEqual(['A Mermaid diagram\'s layout: Line 14: unknown node instruction tilt, so it\'s ignored.']);
  });
});

describe('a flowchart\'s layout block, at its edges', () => {
  const SMALL = (extra: string, body = '  a{Choice} --> b') => ['flowchart TB', body, '  %% @layout v1', '  %% @canvas 400x200', '  %% a at 100,100 ; size 300x120', '  %% b at 350,100 ; size 40x40', extra, '  %% @end'].join('\n');

  it('stretches a diamond, circle or stadium to fill its box', () => {
    for (const [shape, kind] of [['{Choice}', 'polygon'], ['((Choice))', 'ellipse'], ['([Choice])', 'rect']] as const) {
      const { scene } = draw(SMALL('', '  a' + shape + ' --> b'));
      const s = scene.shapes.find(x => x.kind === kind)!;
      const box = s.kind === 'polygon' ? [Math.min(...s.points.map(p => p[0])), Math.max(...s.points.map(p => p[0])), Math.min(...s.points.map(p => p[1])), Math.max(...s.points.map(p => p[1]))]
        : s.kind === 'ellipse' ? [s.cx - s.rx, s.cx + s.rx, s.cy - s.ry, s.cy + s.ry]
          : s.kind === 'rect' ? [s.x, s.x + s.w, s.y, s.y + s.h] : [];
      expect(box).toEqual([-50, 250, 40, 160]);
    }
  });

  it('meets a tall stadium on its side, where it has no from', () => {
    const src = ['flowchart TB', '  a([A]) --> b', '  %% @layout v1', '  %% @canvas 300x300', '  %% a at 100,100 ; size 40x120', '  %% b at 160,250 ; size 20x20', '  %% a->b to 160,240', '  %% @end'].join('\n');
    const path = draw(src).scene.shapes.find(s => s.kind === 'path')!;
    // On its bottom end, a half circle of radius 20 about (100, 140), not
    // inside it, where a wide stadium's outline would put it
    const [x, y] = path.kind === 'path' ? /^M(\S+) (\S+)/.exec(path.d)!.slice(1).map(Number) : [];
    expect(Math.hypot(x - 100, y - 140)).toBeCloseTo(20, 0);
  });

  it('warns of a loop it has no route for, rather than dropping it unsaid', () => {
    const d = draw(SMALL('', '  a{Choice} --> b\n  a -->|again| a'));
    expect(d.scene.warnings).toEqual(['the loop a->a needs via, or both from and to, so it isn\'t drawn']);
  });

  it('changes nothing of a node for an instruction it can\'t read whole', () => {
    const d = draw(SMALL('  %% a at 10,10 size 300x300\n  %% a align left abc'));
    expect(d.svg).toBe(draw(SMALL('')).svg);
    expect(d.scene.warnings).toEqual(['Line 7: at takes x,y, so it\'s ignored', 'Line 8: expected a number, at "abc", so it\'s ignored']);
  });

  it('points a head along the route\'s last run where its last point is repeated', () => {
    const src = ['flowchart LR', '  a --> b', '  %% @layout v1', '  %% @canvas 200x100', '  %% @heads 10x10', '  %% a at 20,50 ; size 20x20', '  %% b at 180,50 ; size 20x20', '  %% a->b from 30,50 ; via 100,50 130,50 ; to 130,50', '  %% @end'].join('\n');
    expect(draw(src).svg).toContain('<polygon points="130,50 120,55 120,45"');
    const one = draw(src.replace('from 30,50 ; via 100,50 130,50 ; to 130,50', 'from 30,50 ; to 30,50'));
    expect(one.scene.warnings).toEqual(['the edge a->b\'s route is one point, so it isn\'t drawn']);
    expect(one.scene.shapes.some(x => x.kind === 'path')).toBe(false);
  });

  it('reads only a v1 block', () => {
    const d = draw(SMALL('').replace('@layout v1', '@layout v2'));
    expect(d.width).not.toBe(400);
  });
});

describe('label rules, span colors and box styles', () => {
  it('reads an <hr> as a rule on a line of its own, in its border color', () => {
    expect(decodeStyledLabel('a<hr style=\'border-top: 1px solid #b9b7b0\'>b')).toEqual({ text: 'a\n\nb', spans: [{ text: 'a' }, { text: '', rule: { color: '#b9b7b0' } }, { text: 'b' }] });
    expect(decodeStyledLabel('a<br><hr/>b').spans).toEqual([{ text: 'a\n' }, { text: '', rule: {} }, { text: 'b' }]);
    expect(decodeStyledLabel('<span style="color:#52514e">gray</span>').spans).toEqual([{ text: 'gray', color: '#52514e' }]);
  });

  it('keeps an ordinary label\'s line breaks at its start and end, and a rule\'s line there', () => {
    expect(decodeStyledLabel('<br>x<br>')).toEqual({ text: '\nx\n' });
    expect(decodeStyledLabel('<hr>x').text).toBe('\nx');
    expect(decodeStyledLabel('x<hr>').text).toBe('x\n');
    const scene = renderFlowchart(parseFlowchart('flowchart TB\n  a["<br>x"]'));
    expect(scene.shapes.find((s): s is Extract<Shape, { kind: 'text' }> => s.kind === 'text')!.lines).toEqual(['', 'x']);
  });

  it('draws a rule across an auto-laid-out label, at its line\'s middle, in the node\'s stroke', () => {
    const scene = renderFlowchart(parseFlowchart('flowchart TB\n  a["Question<hr>Note"]\n  style a stroke:#123456'));
    const text = scene.shapes.find((s): s is Extract<Shape, { kind: 'text' }> => s.kind === 'text')!;
    expect(text.lines).toEqual(['Question', '', 'Note']);
    const rule = scene.shapes.find((s): s is Extract<Shape, { kind: 'line' }> => s.kind === 'line')!;
    expect(rule.paint.stroke).toBe('#123456');
    expect(rule.y1).toBeCloseTo(text.y, 5);
  });

  it('rounds a box\'s corners as its style\'s rx says, in auto-layout too', () => {
    const scene = renderFlowchart(parseFlowchart('flowchart TB\n  a[A]\n  b(B)\n  style a rx:9\n  style b ry:2px'));
    const rects = scene.shapes.filter((s): s is Extract<Shape, { kind: 'rect' }> => s.kind === 'rect');
    expect(rects.map(r => r.r)).toEqual([9, 2]);
    // An rx out of range is dropped, as a browser drops it, leaving ry's
    const c = renderFlowchart(parseFlowchart('flowchart TB\n  a[A]\n  style a rx:1001,ry:8'));
    expect(c.shapes.find((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect')!.r).toBe(8);
  });

  it('draws a line of too many dashes for a PNG solid, in bounded time', () => {
    const d = Array.from({ length: 400 }, (_, i) => (i ? ' L' : 'M') + (i % 2 ? 49000 : 0) + ' ' + i).join('');
    const started = Date.now();
    const png = sceneToPng({ width: 50, height: 50, background: '#ffffff', shapes: [{ kind: 'path', d, paint: { stroke: '#000000', strokeWidth: 1, dash: [0.1, 0.1] } }] }, 1);
    expect(png.length).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('paints each run of a PNG in its own color', () => {
    const scene = renderFlowchart(parseFlowchart('flowchart TB\n  a["<span style=\'color:#ff0000\'>MMMM</span> <span style=\'color:#0000ff\'>MMMM</span>"]'));
    const png = sceneToPng(scene, 2);
    // Its one IDAT's rows, each a filter byte (none) and RGBA pixels
    const view = new DataView(png.buffer, png.byteOffset);
    const w = view.getUint32(16);
    const raw = inflateSync(png.subarray(41, 41 + view.getUint32(33)));
    let red = 0, blue = 0;
    for (let i = 0; i < raw.length; i += 1) {
      if ((i % (w * 4 + 1)) % 4 !== 1) continue;
      const [r, g, b] = [raw[i], raw[i + 1], raw[i + 2]];
      if (r > 200 && g < 60 && b < 60) red++;
      if (b > 200 && r < 60 && g < 60) blue++;
    }
    expect(red).toBeGreaterThan(20);
    expect(blue).toBeGreaterThan(20);
  });
});

describe('subgraph nesting', () => {
  const nested = (n: number) => 'flowchart TD\n' + Array.from({ length: n }, (_, i) => 'subgraph s' + i + '\n').join('') + 'x-->y\n' + 'end\n'.repeat(n);

  // Layout walked each subgraph's ancestors for each pair: 640 levels took
  // seconds, and the source limit allows thousands
  it('draws 20 levels and refuses more, at once', () => {
    expect(renderMermaid(nested(20)).ok).toBe(true);
    const start = performance.now();
    expect(renderMermaid(nested(2000))).toEqual({ ok: false, error: 'Subgraphs nested too deep to draw (at most 20) (line 22)' });
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
