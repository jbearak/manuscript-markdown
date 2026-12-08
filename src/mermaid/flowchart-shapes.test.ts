import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { rayExit } from './drawing';
import { SHAPES } from './flowchart-metadata';
import { parseFlowchart, type NodeShape } from './flowchart-parse';
import { metaGeometry } from './flowchart-shapes';
import { renderMermaid } from './index';
import type { Scene, Shape } from './scene';

const parse = (body: string) => parseFlowchart('flowchart TD\n' + body);
const error = (body: string): string => {
  try { parse(body); } catch (e) { return (e as Error).message; }
  return '';
};
const scene = (source: string): Scene => {
  const r = renderMermaid(source);
  if (!r.ok) throw new Error(r.error);
  return r.diagram.scene;
};
const texts = (shapes: Shape[]) => shapes.flatMap(s => s.kind === 'text' ? s.lines : []);

/** Every name and alias in the shape table of Mermaid 12.4.1's flowchart
 *  docs (shapesDefs), with the shape each is drawn as */
const DOCUMENTED: Record<string, string> = {
  rect: 'rect', proc: 'rect', process: 'rect', rectangle: 'rect',
  rounded: 'rounded', event: 'rounded',
  stadium: 'stadium', terminal: 'stadium', pill: 'stadium',
  'fr-rect': 'subroutine', subprocess: 'subroutine', subproc: 'subroutine', 'framed-rectangle': 'subroutine', subroutine: 'subroutine',
  cyl: 'cylinder', db: 'cylinder', database: 'cylinder', cylinder: 'cylinder',
  datastore: 'datastore', 'data-store': 'datastore',
  folder: 'folder', directory: 'folder', bucket: 'bucket', console: 'console', browser: 'browser', person: 'person',
  circle: 'circle', circ: 'circle', bang: 'bang', cloud: 'cloud',
  diam: 'diamond', decision: 'diamond', diamond: 'diamond', question: 'diamond',
  hex: 'hexagon', hexagon: 'hexagon', prepare: 'hexagon',
  'lean-r': 'lean-right', 'lean-right': 'lean-right', 'in-out': 'lean-right',
  'lean-l': 'lean-left', 'lean-left': 'lean-left', 'out-in': 'lean-left',
  'trap-b': 'trapezoid', priority: 'trapezoid', 'trapezoid-bottom': 'trapezoid', trapezoid: 'trapezoid',
  'trap-t': 'trapezoid-alt', manual: 'trapezoid-alt', 'trapezoid-top': 'trapezoid-alt', 'inv-trapezoid': 'trapezoid-alt',
  'dbl-circ': 'doublecircle', 'double-circle': 'doublecircle', doublecircle: 'doublecircle',
  text: 'text',
  'notch-rect': 'notch-rect', card: 'notch-rect', 'notched-rectangle': 'notch-rect',
  'lin-rect': 'lin-rect', 'lined-rectangle': 'lin-rect', 'lined-process': 'lin-rect', 'lin-proc': 'lin-rect', 'shaded-process': 'lin-rect',
  'sm-circ': 'sm-circ', start: 'sm-circ', 'small-circle': 'sm-circ',
  'fr-circ': 'fr-circ', stop: 'fr-circ', 'framed-circle': 'fr-circ',
  fork: 'fork', join: 'fork', hourglass: 'hourglass', collate: 'hourglass',
  brace: 'brace', comment: 'brace', 'brace-l': 'brace', 'brace-r': 'brace-r', braces: 'braces',
  bolt: 'bolt', 'com-link': 'bolt', 'lightning-bolt': 'bolt',
  doc: 'doc', document: 'doc', delay: 'delay', 'half-rounded-rectangle': 'delay',
  'h-cyl': 'h-cyl', das: 'h-cyl', 'horizontal-cylinder': 'h-cyl',
  'lin-cyl': 'lin-cyl', disk: 'lin-cyl', 'lined-cylinder': 'lin-cyl',
  'curv-trap': 'curv-trap', 'curved-trapezoid': 'curv-trap', display: 'curv-trap',
  'div-rect': 'div-rect', 'div-proc': 'div-rect', 'divided-rectangle': 'div-rect', 'divided-process': 'div-rect',
  tri: 'tri', extract: 'tri', triangle: 'tri',
  'win-pane': 'win-pane', 'internal-storage': 'win-pane', 'window-pane': 'win-pane',
  'f-circ': 'f-circ', junction: 'f-circ', 'filled-circle': 'f-circ',
  'notch-pent': 'notch-pent', 'loop-limit': 'notch-pent', 'notched-pentagon': 'notch-pent',
  'flip-tri': 'flip-tri', 'manual-file': 'flip-tri', 'flipped-triangle': 'flip-tri',
  'sl-rect': 'sl-rect', 'manual-input': 'sl-rect', 'sloped-rectangle': 'sl-rect',
  docs: 'docs', documents: 'docs', 'st-doc': 'docs', 'stacked-document': 'docs',
  'st-rect': 'st-rect', procs: 'st-rect', processes: 'st-rect', 'stacked-rectangle': 'st-rect',
  'bow-rect': 'bow-rect', 'stored-data': 'bow-rect', 'bow-tie-rectangle': 'bow-rect',
  'cross-circ': 'cross-circ', summary: 'cross-circ', 'crossed-circle': 'cross-circ',
  'tag-doc': 'tag-doc', 'tagged-document': 'tag-doc',
  'tag-rect': 'tag-rect', 'tagged-rectangle': 'tag-rect', 'tag-proc': 'tag-rect', 'tagged-process': 'tag-rect',
  flag: 'paper-tape', 'paper-tape': 'paper-tape', odd: 'flag',
  'lin-doc': 'lin-doc', 'lined-document': 'lin-doc',
};
/** Shapes Mermaid draws with no label */
const UNLABELED = new Set(['sm-circ', 'fr-circ', 'f-circ', 'fork', 'hourglass', 'bolt', 'cross-circ']);
const META_SHAPES = [...new Set([...SHAPES.values()])].filter(s => metaGeometry(s, 40, 18, 72, 36, 'TB') !== undefined);

/** Whether `p` is on the polygon's outline */
function near(p: readonly number[], poly: ReadonlyArray<readonly [number, number]>): boolean {
  return poly.some((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]) < 0.5;
  });
}

const pathPoints = (d: string) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])]);

/** Points along a path as drawn: its lines and cubics sampled finely */
function samplePath(d: string): number[][] {
  const out: number[][] = [];
  let cur = [0, 0];
  for (const m of d.matchAll(/([MLC])([^MLCZ]*)/g)) {
    const n = m[2].trim().split(/[\s,]+/).map(Number);
    if (m[1] === 'M') { cur = [n[0], n[1]]; out.push(cur); continue; }
    for (let k = 1; k <= 40; k++) {
      const t = k / 40, u = 1 - t;
      out.push(m[1] === 'L'
        ? [cur[0] + (n[0] - cur[0]) * t, cur[1] + (n[1] - cur[1]) * t]
        : [u * u * u * cur[0] + 3 * u * u * t * n[0] + 3 * u * t * t * n[2] + t * t * t * n[4], u * u * u * cur[1] + 3 * u * u * t * n[1] + 3 * u * t * t * n[3] + t * t * t * n[5]]);
    }
    cur = m[1] === 'L' ? [n[0], n[1]] : [n[4], n[5]];
  }
  return out;
}

function inside(pt: readonly [number, number], poly: ReadonlyArray<readonly [number, number]>): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}

describe('flowchart node metadata: reading', () => {
  it('reads every shape name and alias in Mermaid\'s shape table', () => {
    for (const [name, shape] of Object.entries(DOCUMENTED)) {
      expect(parse('A@{ shape: ' + name + ' }').nodes.get('A')!.shape, name).toBe(shape as NodeShape);
    }
  });

  it('reads the docs\' undocumented lowercase names as the nearest documented shape', () => {
    expect(parse('A@{ shape: state }').nodes.get('A')!.shape).toBe('rounded');
    expect(parse('A@{ shape: choice }').nodes.get('A')!.shape).toBe('diamond');
    expect(parse('A@{ shape: bpmn-data-store }').nodes.get('A')!.shape).toBe('cylinder');
  });

  it('reads a label, quoted or not, with commas, colons, semicolons and line breaks in quotes', () => {
    const c = parse('A@{ shape: doc, label: "One, two: three; four" }\nB@{ label: Plain text }\nC@{ label: \'It\'\'s\' }\nD@{ label: "a<br>b" }');
    expect(c.nodes.get('A')!.label).toBe('One, two: three; four');
    expect(c.nodes.get('B')!.label).toBe('Plain text');
    expect(c.nodes.get('C')!.label).toBe('It\'s');
    expect(c.nodes.get('D')!.label).toBe('a\nb');
    expect(c.nodes.size).toBe(4);
  });

  it('reads an apostrophe in a plain value as text, not as a quote', () => {
    expect(parse('A@{ label: It\'s ready, shape: doc }').nodes.get('A')).toMatchObject({ shape: 'doc', label: 'It\'s ready' });
    expect(parse('A@{ label: \'One, two\', shape: doc }').nodes.get('A')).toMatchObject({ shape: 'doc', label: 'One, two' });
  });

  it('reads a # after a space in a block\'s line as a comment, but not in a quoted value or a block label', () => {
    const c = parse('A@{\n  shape: doc # output\n  label: "Item #3" # its name\n}\nB@{\n  label: Item#4\n}\nC@{\n  label: |\n    Line # one\n  shape: tri\n}');
    expect(c.nodes.get('A')).toMatchObject({ shape: 'doc', label: 'Item #3' });
    expect(c.nodes.get('B')!.label).toBe('Item#4');
    expect(c.nodes.get('C')).toMatchObject({ shape: 'tri', label: 'Line # one' });
  });

  it('reads an escaped quote in a quoted value as part of it, so a # or comma after it is too', () => {
    const c = parse('A@{\n  shape: doc\n  label: "Item \\" #3\\"" # its name\n}\nB@{\n  label: \'It\'\'s # 4\'\n}\n'
      // Pairs of escaped quotes on one line, as Mermaid finds the } that
      // ends one there by its quotes alone
      + 'C@{ label: "a \\"b\\", c", shape: doc }\nD@{ label: \'it\'\'s, ok\', shape: tri }');
    expect(c.nodes.get('A')).toMatchObject({ shape: 'doc', label: 'Item " #3"' });
    expect(c.nodes.get('B')!.label).toBe('It\'s # 4');
    expect(c.nodes.get('C')).toMatchObject({ shape: 'doc', label: 'a "b", c' });
    expect(c.nodes.get('D')).toMatchObject({ shape: 'tri', label: 'it\'s, ok' });
  });

  it('reads metadata over several lines on a node whose id starts with a keyword', () => {
    const c = parse('class-doc@{\n  shape: doc\n}\nstyle_x@{\n  shape: tri\n}\nB');
    expect(c.nodes.get('class-doc')!.shape).toBe('doc');
    expect(c.nodes.get('style_x')!.shape).toBe('tri');
    expect(c.nodes.has('B')).toBe(true);
  });

  it('reads metadata over several lines, a key on each', () => {
    const c = parse('A@{\n  shape: cyl\n  label: "Two\n  lines"\n}\nA --> B');
    expect(c.nodes.get('A')).toMatchObject({ shape: 'cylinder', label: 'Two\nlines' });
    expect(c.edges.map(e => e.from + e.to)).toEqual(['AB']);
  });

  it('reads a label written as a YAML block, literal (|) or folded (>)', () => {
    const c = parse('A@{\n    label: |\n      This is a\n      multiline string\n    other: "clock"\n    shape: doc\n  }\nB@{\n  label: >-\n    one\n    two\n\n    three\n}');
    expect(c.nodes.get('A')).toMatchObject({ shape: 'doc', label: 'This is a\nmultiline string' });
    expect(c.nodes.get('B')!.label).toBe('one two\nthree');
  });

  it('reads metadata on a node already named, after its brackets and classes, in chains and groups', () => {
    const c = parse('A[Old] --> B\nA@{ shape: doc }\nB[Text]:::hot @{ label: "New" }\nC@{ shape: tri } & D --> E@{ shape: cyl } --> F\nG@{label: "x"}');
    expect(c.nodes.get('A')).toMatchObject({ shape: 'doc', label: 'Old' });
    expect(c.nodes.get('B')).toMatchObject({ shape: 'rect', label: 'New', classes: ['hot'] });
    expect(c.nodes.get('C')!.shape).toBe('tri');
    expect(c.nodes.get('E')!.shape).toBe('cylinder');
    expect(c.edges.map(e => e.from + e.to)).toEqual(['AB', 'CE', 'DE', 'EF']);
    expect(c.nodes.get('G')!.label).toBe('x');
  });

  it('keeps a label an empty one would replace, and ignores keys that draw nothing', () => {
    const c = parse('A[Kept]@{ label: "", w: 50, h: 40, constraint: on, priority: High, labelType: string }');
    expect(c.nodes.get('A')).toMatchObject({ shape: 'rect', label: 'Kept' });
  });

  it('reads an icon or an image, its form, label position and size, with no label of its id', () => {
    const c = parse('A@{ icon: "fa:user", form: "square", label: "User", pos: "t", h: 60 }\nB@{ img: "https://x/y.png", w: 80, h: 50, constraint: "on" }\nC@{ icon: "fa:x" }\nD@{ img: "x.png", w: 99999 }');
    expect(c.nodes.get('A')).toMatchObject({ shape: 'icon', label: 'User', asset: { kind: 'icon', form: 'square', pos: 't', height: 60 } });
    expect(c.nodes.get('B')).toMatchObject({ shape: 'image', label: '', asset: { kind: 'image', pos: 'b', width: 80, height: 50 } });
    expect(c.nodes.get('C')).toMatchObject({ shape: 'icon', label: '' });
    expect(c.nodes.get('D')!.asset!.width).toBeLessThanOrEqual(600);
  });

  it('reads @{ in a node\'s label, an edge\'s label or an ignored line as text, not as metadata', () => {
    const c = parse('A[Look @{ here]\nB\nA -- mail @{ x --> C\nC -->|so @{| D\nclick D call f("@{")\nE');
    expect([...c.nodes.keys()]).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(c.nodes.get('A')!.label).toBe('Look @{ here');
    expect(c.edges.map(e => e.label)).toEqual(['mail @{ x', 'so @{']);
  });

  it('reads @{ in a flag\'s label, and in an ignored statement after a semicolon, as text', () => {
    expect([...parse('A>Look @{ here]\nB').nodes.keys()]).toEqual(['A', 'B']);
    expect([...parse('A; click A @{ ignored\nB').nodes.keys()]).toEqual(['A', 'B']);
  });

  it('says what it can\'t read, and on which line', () => {
    expect(error('A --> B\nB@{ shape: blob }')).toBe('No such shape: blob (line 3)');
    expect(error('A@{ shape: Rect }')).toBe('No such shape: Rect. Shape names should be lowercase. (line 2)');
    expect(error('A@{ shape: lean_right }')).toContain('should be lowercase');
    expect(error('A --> B\nA@{ shape: rect')).toContain('Expected } to close @{ (line 3)');
    expect(error('A@{ label: "open }')).toContain('line 2');
    expect(error('subgraph one\n  A\nend\none@{ view: collapsed }')).toBe('A collapsed subgraph (view: collapsed) isn\'t drawn yet (line 5)');
  });

  it('ignores grid placement, as Mermaid\'s default layout does', () => {
    expect(parse('A@{ row: 1, column: 2, shape: doc }').nodes.get('A')!.shape).toBe('doc');
  });

  it('reads a subgraph\'s expanded view as nothing to draw', () => {
    expect(error('subgraph one\n  A\nend\none@{ view: expanded }')).toBe('');
  });
});

describe('flowchart edge ids: reading', () => {
  it('reads an edge\'s id before its arrow, with any stroke and label', () => {
    const c = parse('A e1@--> B\nB e2@==> C\nC e3@-->|miss| D\nD e4@-- text --> E\nE e5@-.-> F');
    expect(c.edges.map(e => e.id + ':' + e.from + e.to + ':' + e.stroke + ':' + e.label)).toEqual([
      'e1:AB:solid:', 'e2:BC:thick:', 'e3:CD:solid:miss', 'e4:DE:solid:text', 'e5:EF:dotted:',
    ]);
  });

  it('gives a fanned edge\'s id to the last start and first end only, and a taken id to none', () => {
    const c = parse('A & B e1@--> C & D\nX e1@--> Y');
    expect(c.edges.map(e => e.from + e.to + ':' + (e.id ?? ''))).toEqual(['AC:', 'AD:', 'BC:e1', 'BD:', 'XY:']);
  });

  it('reads an edge\'s metadata as the edge\'s, making no node of its id', () => {
    const c = parse('A e1@==> B\nA e2@--> C\ne1@{ curve: linear }\ne2@{ curve: natural }\ne2');
    expect(c.edges.map(e => e.curve)).toEqual(['linear', 'natural']);
    expect([...c.nodes.keys()]).toEqual(['A', 'B', 'C']);
  });

  it('makes a node of metadata named before the edge it would be', () => {
    expect([...parse('e1@{ animate: true }\nA e1@--> B').nodes.keys()]).toEqual(['e1', 'A', 'B']);
  });

  it('dashes an animated edge as Mermaid\'s animation classes do, over its own style', () => {
    const c = parse('A e1@--> B\nB e2@--> C\nC e3@--> D\nD e4@--> E\nE e5@--> F\ne1@{ animate: true }\ne2@{ animation: slow }\ne3@{ animation: medium }\ne4@{ animate: false }\ne5@{ step: 1 }\nlinkStyle 0 stroke-dasharray: 2 2');
    expect(c.edges.map(e => e.style.dash)).toEqual([[9, 5], [9, 5], undefined, undefined, undefined]);
  });

  it('styles an edge by its classes, under its linkStyle', () => {
    const c = parse('A e1@--> B\nclassDef hot stroke:#ff0000,stroke-width:3px\nclassDef animate stroke-dasharray: 9,5,stroke-dashoffset: 900,animation: dash 25s linear infinite;\nclass e1 hot\nclass e1 animate\nlinkStyle 0 stroke-width:1px');
    expect(c.edges[0].style).toEqual({ stroke: '#ff0000', strokeWidth: 1, dash: [9] });
    expect(c.nodes.has('e1')).toBe(false);
  });

  it('reads an arrow before an edge id where both could start, so an @ in a label stays in it', () => {
    const c = parse('A --send@example.com--> B\nC == to@x ==> D');
    expect(c.edges.map(e => e.from + e.to + ':' + e.label + ':' + (e.id ?? ''))).toEqual(['AB:send@example.com:', 'CD:to@x:']);
  });

  it('reads an arrow straight after an edge id as starting there, and spaces between them', () => {
    const c = parse('A e1@x--x B\nC e2@ --> D\nE e3@o--o F');
    expect(c.edges.map(e => e.id + ':' + e.from + e.to + ':' + e.tail + ':' + e.head)).toEqual(['e1:AB:cross:cross', 'e2:CD:none:arrow', 'e3:EF:circle:circle']);
  });

  it('ends an edge id at its own @, so an @ in the arrow\'s label stays in the label', () => {
    const c = parse('A e1@--send@example.com--> B');
    expect(c.edges.map(e => e.id + ':' + e.label)).toEqual(['e1:send@example.com']);
  });

  it('still says an arrow is missing where an id has none after it', () => {
    expect(error('A e1@ B')).toContain('Expected an arrow or the end of the line, at "e1@ B" (line 2)');
  });
});

describe('flowchart metadata shapes: drawing', () => {
  it('sizes each shape around its label, which sits inside its outline, and keeps everything in its box', () => {
    for (const shape of META_SHAPES) for (const dir of ['TB', 'LR'] as const) {
      const g = metaGeometry(shape, 60, 18, 92, 36, dir)!;
      const eps = 0.01;
      for (const [x, y] of g.outline) {
        expect(Math.abs(x), shape).toBeLessThanOrEqual(g.width / 2 + eps);
        expect(Math.abs(y), shape).toBeLessThanOrEqual(g.height / 2 + eps);
      }
      expect(!!g.noLabel, shape).toBe(UNLABELED.has(shape));
      if (!g.noLabel && shape !== 'icon' && shape !== 'image') {
        expect(inside([g.labelDx, g.labelDy], g.outline), shape).toBe(true);
        expect(Math.abs(g.labelDx) + 30, shape).toBeLessThanOrEqual(g.width / 2 + eps);
        expect(Math.abs(g.labelDy) + 9, shape).toBeLessThanOrEqual(g.height / 2 + eps);
      }
      // Its parts, drawn at the origin, stay within its box
      for (const s of g.draw(0, 0, { fill: '#eeeeee', stroke: '#333333', strokeWidth: 1 })) {
        const pts: number[][] = s.kind === 'path' ? [...s.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])])
          : s.kind === 'polygon' ? s.points.map(p => [...p]) : s.kind === 'rect' ? [[s.x, s.y], [s.x + s.w, s.y + s.h]]
            : s.kind === 'ellipse' ? [[s.cx - s.rx, s.cy - s.ry], [s.cx + s.rx, s.cy + s.ry]] : s.kind === 'line' ? [[s.x1, s.y1], [s.x2, s.y2]] : [];
        for (const [x, y] of pts) {
          // A curve's control points may stand a little outside it
          expect(Math.abs(x), shape).toBeLessThanOrEqual(g.width / 2 + 3);
          expect(Math.abs(y), shape).toBeLessThanOrEqual(g.height / 2 + 3);
        }
        if (s.kind === 'path') expect(s.d, shape).toMatch(/^M[-\d. MLCZ]*$/);
      }
    }
  });

  it('ends edges on each shape\'s outline, from either side', () => {
    for (const shape of META_SHAPES) {
      const g = metaGeometry(shape, 60, 18, 92, 36, 'TB')!;
      for (const dir of [{ x: 0, y: 1 }, { x: 0, y: -1 }, { x: 1, y: 0 }, { x: -1, y: 0 }]) {
        // An hourglass's waist is its center: an edge from beside it ends there
        if (shape === 'hourglass' && dir.x) continue;
        const p = rayExit({ x: 0, y: 0 }, dir, g.outline);
        expect(Math.hypot(p.x, p.y), shape).toBeGreaterThan(0);
      }
    }
  });

  it('ends edges spread across a shape on its outermost side, not on an edge inside it', () => {
    const s = scene('flowchart TD\n  X & Y --> A@{ shape: hourglass }');
    const glass = s.shapes.find(x => x.kind === 'polygon' && x.points.length === 4)!;
    if (glass.kind !== 'polygon') throw new Error();
    const top = Math.min(...glass.points.map(p => p[1]));
    const tips = s.shapes.filter(x => x.kind === 'polygon' && x.points.length === 3).map(x => x.kind === 'polygon' ? x.points[0] : [0, 0]);
    expect(tips.length).toBe(2);
    for (const [, y] of tips) expect(Math.abs(y - top)).toBeLessThan(0.5);
  });

  it('starts and ends a self-loop on the shape\'s outline, each way', () => {
    for (const dir of ['TD', 'LR']) {
      const s = scene('flowchart ' + dir + '\n  A@{ shape: tri } --> A');
      const tri = s.shapes.find(x => x.kind === 'polygon' && x.points.length === 3 && x.paint.fill === '#eef2f8')!;
      const head = s.shapes.find(x => x.kind === 'polygon' && x.points.length === 3 && x !== tri)!;
      const loop = s.shapes.find(x => x.kind === 'path')!;
      if (tri.kind !== 'polygon' || head.kind !== 'polygon' || loop.kind !== 'path') throw new Error();
      const start = /^M(-?[\d.]+) (-?[\d.]+)/.exec(loop.d)!.slice(1).map(Number);
      expect(near(start, tri.points), dir).toBe(true);
      expect(near(head.points[0], tri.points), dir).toBe(true);
    }
  });

  it('draws every docs shape in a diagram, with its label but where Mermaid draws none', () => {
    for (const name of Object.keys(DOCUMENTED)) {
      const s = scene('flowchart LR\n  A --> B@{ shape: ' + name + ', label: "Shape label" } --> C');
      expect(texts(s.shapes).includes('Shape label'), name).toBe(!UNLABELED.has(DOCUMENTED[name]));
    }
  });

  it('turns the fork bar across the flow', () => {
    const bar = (dir: string) => scene('flowchart ' + dir + '\n  A@{ shape: fork }').shapes.find(s => s.kind === 'rect' && s.w !== s.h && s.paint.fill === '#50617d');
    expect(bar('TB')).toMatchObject({ w: 70, h: 10 });
    expect(bar('LR')).toMatchObject({ w: 10, h: 70 });
  });

  it('draws an icon it can\'t fetch as a "?" box, with its label above or below', () => {
    const s = scene('flowchart TD\n  A@{ icon: "fa:user", form: "circle", label: "User", pos: "t" }');
    const text = s.shapes.filter(x => x.kind === 'text');
    expect(text.map(t => t.kind === 'text' && t.lines[0])).toEqual(['?', 'User']);
    const [q, label] = text as Array<Extract<Shape, { kind: 'text' }>>;
    expect(label.y).toBeLessThan(q.y);
    expect(s.shapes.some(x => x.kind === 'ellipse')).toBe(true);
  });

  it('ends an edge on an unlabelled circle icon\'s circle, not its square', () => {
    for (const dir of ['TD', 'LR']) {
      const s = scene('flowchart ' + dir + '\n  X & Y & Z --> A@{ icon: "fa:x", form: "circle" }');
      const ring = s.shapes.find(x => x.kind === 'ellipse' && x.paint.fill === '#eef2f8')!;
      if (ring.kind !== 'ellipse') throw new Error();
      const tips = s.shapes.filter(x => x.kind === 'polygon' && x.points.length === 3).map(x => x.kind === 'polygon' ? x.points[0] : [0, 0]);
      expect(tips.length).toBe(3);
      for (const [x, y] of tips) expect(Math.abs(Math.hypot(x - ring.cx, y - ring.cy) - ring.rx), dir).toBeLessThan(0.6);
    }
  });

  it('draws a linear edge straight, and other curves as the default', () => {
    const paths = scene('flowchart LR\n  A e1@--> B\n  A e2@--> C\n  e1@{ curve: linear }\n  e2@{ curve: natural }').shapes.filter(s => s.kind === 'path');
    expect(paths.some(p => p.kind === 'path' && !p.d.includes('C'))).toBe(true);
    expect(paths.some(p => p.kind === 'path' && p.d.includes('C'))).toBe(true);
  });

  it('draws step curves as horizontal and vertical runs, their heads along the last, on routes and loops', () => {
    for (const curve of ['step', 'stepBefore', 'stepAfter']) for (const dir of ['TD', 'LR']) {
      const s = scene('flowchart ' + dir + '\n  A e1@--> B\n  A e2@--> C\n  A e3@--> D --> E\n  A e4@--> E\n  B e5@--> B\n  e1@{ curve: ' + curve + ' }\n  e2@{ curve: ' + curve + ' }\n  e4@{ curve: ' + curve + ' }\n  e5@{ curve: ' + curve + ' }');
      const paths = s.shapes.filter((x): x is Extract<Shape, { kind: 'path' }> => x.kind === 'path');
      const stepped = paths.filter(p => !p.d.includes('C'));
      expect(stepped.length, curve + dir).toBe(4);
      for (const p of stepped) {
        const pts = [...p.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])]);
        for (let i = 1; i < pts.length; i++) {
          const straight = Math.abs(pts[i][0] - pts[i - 1][0]) < 0.02 || Math.abs(pts[i][1] - pts[i - 1][1]) < 0.02;
          expect(straight, curve + dir + ' ' + p.d).toBe(true);
        }
      }
      // Every head points along an axis
      for (const h of s.shapes.filter(x => x.kind === 'polygon' && x.points.length === 3)) {
        if (h.kind !== 'polygon') continue;
        const [tip, b1, b2] = h.points;
        const bx = (b1[0] + b2[0]) / 2 - tip[0], by = (b1[1] + b2[1]) / 2 - tip[1];
        expect(Math.min(Math.abs(bx), Math.abs(by)), curve + dir).toBeLessThan(0.05);
      }
    }
  });

  it('draws a step edge whose ends line up as one run, stopping at its head', () => {
    const s = scene('flowchart TD\n  A e1@--> B\n  e1@{ curve: stepBefore }');
    const path = s.shapes.find(x => x.kind === 'path')!;
    if (path.kind !== 'path') throw new Error();
    const ys = pathPoints(path.d).map(p => p[1]);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]);
  });

  it('ends edges into a shape on its outline where the line across it meets it behind the edge\'s port', () => {
    const s = scene('flowchart LR\n  X & Y --> A@{ shape: bolt }');
    const bolt = s.shapes.find(x => x.kind === 'polygon' && x.points.length === 6)!;
    if (bolt.kind !== 'polygon') throw new Error();
    const tips = s.shapes.filter(x => x.kind === 'polygon' && x.points.length === 3).map(x => x.kind === 'polygon' ? x.points[0] : [0, 0]);
    expect(tips.length).toBe(2);
    for (const tip of tips) expect(near(tip, bolt.points)).toBe(true);
  });

  it('puts a self-loop\'s ends on a flipped triangle in LR, and ends a headless one on the outline', () => {
    const ends = (src: string) => {
      const s = scene(src);
      const tri = s.shapes.find(x => x.kind === 'polygon' && x.points.length === 3 && x.paint.fill === '#eef2f8')!;
      const loop = s.shapes.find(x => x.kind === 'path')!;
      if (tri.kind !== 'polygon' || loop.kind !== 'path') throw new Error();
      const pts = pathPoints(loop.d);
      return [near(pts[0], tri.points), near(pts[pts.length - 1], tri.points)];
    };
    expect(ends('flowchart LR\n  A@{ shape: flip-tri } --> A')[0]).toBe(true);
    expect(ends('flowchart TD\n  A@{ shape: tri } --- A')).toEqual([true, true]);
  });

  it('draws a subgraph\'s loop back to itself beside its box, straight or curved, with its label clear of it', () => {
    for (const curve of ['linear', 'basis', 'step']) {
      const s = scene('flowchart TB\nsubgraph Review\n  Draft\nend\nReview retry@-->|Try again| Review\nretry@{ curve: ' + curve + ' }');
      const box = s.shapes.find(x => x.kind === 'rect' && x.paint.fill === '#f7f9fc' && !!x.paint.stroke)!;
      const loop = s.shapes.find(x => x.kind === 'path')!;
      if (box.kind !== 'rect' || loop.kind !== 'path') throw new Error();
      const pts = pathPoints(loop.d);
      expect(Math.max(...pts.map(p => p[0])), curve).toBeGreaterThan(box.x + box.w + 10);
      // The label's ground covers no point of the loop
      const label = s.shapes.find(x => x.kind === 'rect' && x.paint.fill === '#ffffff' && !x.paint.stroke)!;
      if (label.kind !== 'rect') throw new Error();
      const sampled = curve === 'basis' ? pts : pts.flatMap((p, i) => i ? Array.from({ length: 20 }, (_, k) => [pts[i - 1][0] + (p[0] - pts[i - 1][0]) * k / 20, pts[i - 1][1] + (p[1] - pts[i - 1][1]) * k / 20]) : [p]);
      for (const [x, y] of sampled) expect(x > label.x && x < label.x + label.w && y > label.y && y < label.y + label.h, curve).toBe(false);
    }
  });

  it('draws both ends of a subgraph\'s two-headed loop, and ends a headless one on its box', () => {
    for (const dir of ['TB', 'LR']) {
      const s = scene('flowchart ' + dir + '\nsubgraph Review\n  Draft\nend\nReview <-->|Retry| Review');
      expect(s.shapes.filter(x => x.kind === 'polygon' && x.points.length === 3).length, dir).toBe(2);
      const t = scene('flowchart ' + dir + '\nsubgraph Review\n  Draft\nend\nReview --- Review');
      const box = t.shapes.find(x => x.kind === 'rect' && x.paint.fill === '#f7f9fc' && !!x.paint.stroke)!;
      const loop = t.shapes.find(x => x.kind === 'path')!;
      if (box.kind !== 'rect' || loop.kind !== 'path') throw new Error();
      const pts = samplePath(loop.d), end = pts[pts.length - 1];
      expect(dir === 'TB' ? Math.abs(end[0] - (box.x + box.w)) : Math.abs(end[1] - (box.y + box.h)), dir).toBeLessThan(0.5);
    }
  });

  it('keeps a subgraph loop\'s label clear of the curve as drawn, each way', () => {
    for (const curve of ['basis', '']) for (const dir of ['TB', 'BT', 'LR', 'RL']) {
      const s = scene('flowchart ' + dir + '\nsubgraph Review\n  Draft\nend\nReview retry@-->|Try again| Review' + (curve ? '\nretry@{ curve: ' + curve + ' }' : ''));
      const loop = s.shapes.find(x => x.kind === 'path')!;
      const label = s.shapes.find(x => x.kind === 'rect' && x.paint.fill === '#ffffff' && !x.paint.stroke)!;
      if (loop.kind !== 'path' || label.kind !== 'rect') throw new Error();
      for (const [x, y] of samplePath(loop.d)) expect(x > label.x && x < label.x + label.w && y > label.y && y < label.y + label.h, curve + dir).toBe(false);
    }
  });

  it('keeps several loops on a short subgraph\'s side, each way and nested', () => {
    for (const nested of [false, true]) for (const dir of ['TB', 'BT', 'LR', 'RL']) {
      const body = 'subgraph Review\nend\nReview retry@-->|Try again| Review\nReview retry2@-->|Send back| Review\nretry@{ curve: linear }\nretry2@{ curve: linear }';
      const s = scene('flowchart ' + dir + '\n' + (nested ? 'subgraph Outer\n' + body.split('\n').slice(0, 2).join('\n') + '\nend\n' + body.split('\n').slice(2).join('\n') : body));
      const boxes = s.shapes.filter(x => x.kind === 'rect' && x.paint.fill === '#f7f9fc' && !!x.paint.stroke);
      const box = boxes[boxes.length - 1];
      if (box.kind !== 'rect') throw new Error();
      const loops = s.shapes.filter(x => x.kind === 'path');
      expect(loops.length).toBe(2);
      const vertical = dir === 'TB' || dir === 'BT';
      for (const loop of loops) {
        if (loop.kind !== 'path') continue;
        const pts = pathPoints(loop.d);
        for (const p of [pts[0], pts[pts.length - 1]]) {
          const along = vertical ? p[1] : p[0], lo = vertical ? box.y : box.x, hi = vertical ? box.y + box.h : box.x + box.w;
          expect(along >= lo - 0.01 && along <= hi + 0.01, (nested ? 'nested ' : '') + dir).toBe(true);
        }
      }
    }
  });

  it('never turns a step edge back on itself where its ends are close', () => {
    for (const curve of ['stepBefore', 'step', 'stepAfter']) {
      const s = scene('flowchart TB\nsubgraph Intake\n  A\nend\nsubgraph Review\n  B\nend\nIntake e1@==> Review\nIntake --> Reject\ne1@{ curve: ' + curve + ' }');
      const path = s.shapes.find(x => x.kind === 'path' && !x.d.includes('C'))!;
      if (path.kind !== 'path') throw new Error();
      const ys = samplePath(path.d).map(p => p[1]);
      for (let i = 1; i < ys.length; i++) expect(ys[i], curve).toBeGreaterThanOrEqual(ys[i - 1] - 0.01);
    }
  });

  it('ends a step edge with a run straight into the node\'s side, its head clear of the node', () => {
    const s = scene('flowchart TB\nStart e1@--> Approve\nStart --> Reject\ne1@{ curve: stepBefore }');
    const path = s.shapes.find(x => x.kind === 'path' && !x.d.includes('C'))!;
    if (path.kind !== 'path') throw new Error();
    const pts = pathPoints(path.d);
    const [a, b] = pts.slice(-2);
    expect(Math.abs(a[0] - b[0])).toBeLessThan(0.01);
    expect(b[1]).toBeGreaterThan(a[1]);
  });

  it('draws a straight self-loop for a linear curve', () => {
    const paths = scene('flowchart TD\n  A e1@--> A\n  e1@{ curve: linear }').shapes.filter(x => x.kind === 'path');
    expect(paths.length).toBe(1);
    expect(paths[0].kind === 'path' && paths[0].d.includes('C')).toBe(false);
  });

  it('draws the docs\' new shape and edge id examples alike each time', () => {
    const src = 'flowchart RL\n  A@{ shape: manual-file, label: "File Handling"}\n  B@{ shape: manual-input, label: "User Input"}\n  C@{ shape: docs, label: "Multiple Documents"}\n  D@{ shape: procs, label: "Process Automation"}\n  E@{ shape: paper-tape, label: "Paper Records"}\n  A e1@==> B\n  e1@{ animate: true }';
    const a = renderMermaid(src), b = renderMermaid(src + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
  });

  it('never throws on any text', () => {
    const pieces = ['A', 'B', 'e1', ' ', '\n', '@{', '}', 'shape: ', 'doc', 'label: ', '"x"', ',', '-->', 'e1@', '@', '"', 'icon: ', 'img: ', 'w: ', '9e9', 'curve: linear', 'class e1 c', '&', ';', ':::c', '[', ']', '{', 'animate: true', 'view: collapsed', 'subgraph S', 'end'];
    fc.assert(fc.property(fc.array(fc.constantFrom(...pieces), { maxLength: 40 }), fc.string({ maxLength: 40 }), (parts, junk) => {
      const r = renderMermaid('flowchart LR\n' + parts.join('') + junk);
      expect(typeof r.ok).toBe('boolean');
    }), { numRuns: 400 });
  });

  it('keeps a hostile icon or image size from making a huge picture', () => {
    const s = scene('flowchart TD\n  A@{ img: "x.png", w: 1e12, h: 1e12 }\n  B@{ icon: "fa:x", h: 99999999 }');
    expect(s.width).toBeLessThan(2000);
    expect(s.height).toBeLessThan(2000);
  });
});
