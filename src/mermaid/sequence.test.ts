import { describe, expect, it } from 'bun:test';
import { maxOf } from '../arrays';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { renderMermaid } from './index';
import type { Shape } from './scene';
import { fillColor, MAX_PARTICIPANTS, parseSequence, type SequenceEvent } from './sequence-parse';
import { renderSequence } from './sequence-render';
import { THEME } from './theme';

const S = THEME.sequence;
const parse = (body: string) => parseSequence('sequenceDiagram\n' + body);
const messages = (body: string) => parse(body).events.filter((e): e is Extract<SequenceEvent, { kind: 'message' }> => e.kind === 'message');
const scene = (body: string) => renderSequence(parse(body));
const texts = (shapes: Shape[]) => shapes.flatMap(s => s.kind === 'text' ? s.lines : []);

describe('sequence diagrams: reading', () => {
  it('reads participants in order, with aliases, actors and those only messages name', () => {
    const chart = parse('  participant B as Bob<br>Smith\n  actor A\n  A->>C: hi');
    expect([...chart.participants.values()]).toEqual([
      { id: 'B', label: 'Bob\nSmith', kind: 'participant' },
      { id: 'A', label: 'A', kind: 'actor' },
      { id: 'C', label: 'C', kind: 'participant' },
    ]);
    // Names with spaces, as Mermaid's
    expect([...parse('  Web server->>Data base: q').participants.keys()]).toEqual(['Web server', 'Data base']);
  });

  it('reads every arrow, and activation shorthands', () => {
    const arrows = ['->', '-->', '->>', '-->>', '-x', '--x', '-)', '--)', '<<->>', '<<-->>'];
    expect(messages(arrows.map(a => '  A' + a + 'B: m').join('\n')).map(m => [m.line, m.head, m.both])).toEqual([
      ['solid', 'none', false], ['dotted', 'none', false], ['solid', 'arrow', false], ['dotted', 'arrow', false],
      ['solid', 'cross', false], ['dotted', 'cross', false], ['solid', 'open', false], ['dotted', 'open', false],
      ['solid', 'arrow', true], ['dotted', 'arrow', true],
    ]);
    expect(messages('  A->>+B: go\n  B-->>-A: back\n  A->>B').map(m => [m.from, m.to, m.text, m.activate, m.deactivate]))
      .toEqual([['A', 'B', 'go', true, false], ['B', 'A', 'back', false, true], ['A', 'B', '', false, false]]);
  });

  it('numbers messages from autonumber on, with a start and a step, until off', () => {
    expect(messages('  A->>B: a\n  autonumber\n  A->>B: b\n  A->>B: c\n  autonumber 10 5\n  A->>B: d\n  A->>B: e\n  autonumber off\n  A->>B: f').map(m => m.number))
      .toEqual([undefined, 1, 2, 10, 15, undefined]);
  });

  it('reads notes, blocks and their sections, boxes, a title, and semicolons outside entity codes', () => {
    const chart = parse('  title: Flow\n  box rgba(0, 0, 255, 0.1) Team\n  participant A\n  end\n  note right of A: x\n  Note over A,B: y #59; z; loop Daily\n  A->>B: m\n  end\n  alt One\n  A->>B: m\n  else Two\n  B->>A: n\n  end');
    expect(chart.title).toBe('Flow');
    expect(chart.boxes).toEqual([{ title: 'Team', fill: '#e6e6ff', members: ['A'] }]);
    expect(chart.events.map(e => e.kind === 'note' ? e.placement + ':' + e.actors.join() + ':' + e.text : e.kind === 'start' ? e.block + ':' + e.text : e.kind === 'section' ? 'section:' + e.text : e.kind))
      .toEqual(['right:A:x', 'over:A,B:y ; z', 'loop:Daily', 'message', 'end', 'alt:One', 'message', 'section:Two', 'message', 'end']);
  });

  it('blends a fill with an alpha onto white', () => {
    expect(fillColor('rgba(0, 0, 255, .1)')).toBe('#e6e6ff');
    expect(fillColor('#ff000080')).toBe('#ff7f7f');
    expect(fillColor('Aqua')).toBe('#00ffff');
  });

  it('says what it can\'t read, and on which line', () => {
    const error = (body: string) => { const r = renderMermaid('sequenceDiagram\n' + body); return r.ok ? '' : r.error; };
    expect(error('  A->>B: x\n  end')).toBe('end without a block (line 3)');
    expect(error('  else no')).toBe('else outside alt (line 2)');
    expect(error('  loop x\n  A->>B: m')).toBe('A loop block has no end (line 3)');
    expect(error('  A->>B: m\n  what is this')).toBe('Unexpected "what is this" (line 3)');
    expect(error('  create participant C')).toContain('not supported yet');
    expect(error('  participant A@{ "type": "database" }')).toContain('not supported yet');
    expect(error(Array.from({ length: MAX_PARTICIPANTS + 1 }, (_, i) => '  participant P' + i).join('\n'))).toContain('Too many participants');
    expect(error('')).toBe('Empty diagram');
  });
});

describe('sequence diagrams: drawing', () => {
  it('draws each participant at the top and bottom, and every message and note text', () => {
    const s = scene('  actor U as User\n  participant W as Web\n  U->>W: Open\n  W-->>U: Page\n  Note over W: Busy');
    const t = texts(s.shapes);
    expect(t.filter(l => l === 'User')).toHaveLength(2);
    expect(t.filter(l => l === 'Web')).toHaveLength(2);
    expect(t).toContain('Open');
    expect(t).toContain('Page');
    expect(t).toContain('Busy');
  });

  it('spaces lifelines apart to fit a message\'s text between them', () => {
    const lifelines = (body: string) => scene(body).shapes.filter(s => s.kind === 'line' && s.paint.stroke === S.lifelineColor).map(s => s.kind === 'line' ? s.x1 : 0);
    const [a, b] = lifelines('  A->>B: hi');
    const [c, d] = lifelines('  A->>B: ' + 'a much longer message than the boxes are wide');
    expect(d - c).toBeGreaterThan(b - a);
    expect(d - c).toBeGreaterThan(260);
  });

  it('ends an arrow at the activation bar it goes to, and draws each bar', () => {
    const s = scene('  A->>+B: go\n  B-->>-A: back');
    const bars = s.shapes.filter(x => x.kind === 'rect' && x.paint.fill === S.activationFill);
    expect(bars).toHaveLength(1);
    const bar = bars[0] as Extract<Shape, { kind: 'rect' }>;
    const heads = s.shapes.filter(x => x.kind === 'polygon' && x.paint.fill === S.messageColor) as Array<Extract<Shape, { kind: 'polygon' }>>;
    // The first arrow's tip at the bar's left edge
    expect(heads[0].points[0][0]).toBeCloseTo(bar.x, 5);
  });

  it('frames a block around what\'s in it, with its kind and condition', () => {
    const s = scene('  participant A\n  participant B\n  participant C\n  loop Every day\n  B->>C: ping\n  end');
    const t = texts(s.shapes);
    expect(t).toContain('loop');
    expect(t).toContain('[Every day]');
    const frame = s.shapes.find(x => x.kind === 'rect' && x.paint.stroke === S.blockStroke) as Extract<Shape, { kind: 'rect' }>;
    const lifeline = (i: number) => (s.shapes.filter(x => x.kind === 'line' && x.paint.stroke === S.lifelineColor)[i] as Extract<Shape, { kind: 'line' }>).x1;
    // Around B and C, not A
    expect(frame.x).toBeGreaterThan(lifeline(0));
    expect(frame.x).toBeLessThan(lifeline(1));
    expect(frame.x + frame.w).toBeGreaterThan(lifeline(2));
  });

  it('draws a self message as a loop back to its lifeline', () => {
    const s = scene('  A->>A: think');
    expect(s.shapes.some(x => x.kind === 'path' && / C/.test(x.d))).toBe(true);
    expect(texts(s.shapes)).toContain('think');
  });

  it('draws an inner rect\'s ground over the outer one\'s, and an inner bar over the outer', () => {
    const s = scene('  rect rgb(200, 200, 200)\n  rect rgb(100, 100, 100)\n  A->>B: m\n  end\n  end\n  A->>+B: a\n  A->>+B: b\n  B-->>-A: c\n  B-->>-A: d');
    const at = (fill: string) => s.shapes.findIndex(x => x.kind === 'rect' && x.paint.fill === fill);
    expect(at('#c8c8c8')).toBeLessThan(at('#646464'));
    const bars = s.shapes.filter(x => x.kind === 'rect' && x.paint.fill === S.activationFill) as Array<Extract<Shape, { kind: 'rect' }>>;
    expect(bars).toHaveLength(2);
    // The outer, longer one first
    expect(bars[0].h).toBeGreaterThan(bars[1].h);
  });

  it('makes room for a box\'s title, so its box covers no other participant', () => {
    const s = scene('  participant A\n  box A very long title for one participant\n  participant B\n  end\n  participant C\n  A->>C: m');
    const box = s.shapes.find(x => x.kind === 'rect' && x.paint.stroke === S.boxStroke) as Extract<Shape, { kind: 'rect' }>;
    const actors = s.shapes.filter(x => x.kind === 'rect' && x.paint.fill === S.actorFill) as Array<Extract<Shape, { kind: 'rect' }>>;
    // Each at the top, left to right
    const [a, , c] = actors.filter(r => r.y === actors[0].y).sort((p, q) => p.x - q.x);
    expect(box.x).toBeGreaterThanOrEqual(a.x + a.w);
    expect(box.x + box.w).toBeLessThanOrEqual(c.x);
    expect(texts(s.shapes)).toContain('A very long title for one participant');
  });

  it('ends a bar a self message deactivates where the message comes back', () => {
    const s = scene('  A->>+B: call\n  B-->>-B: finish');
    const bar = s.shapes.find(x => x.kind === 'rect' && x.paint.fill === S.activationFill) as Extract<Shape, { kind: 'rect' }>;
    const loop = s.shapes.find(x => x.kind === 'path') as Extract<Shape, { kind: 'path' }>;
    const loopBottom = Number(/ (-?[\d.]+)$/.exec(loop.d)![1]);
    expect(bar.y + bar.h).toBeCloseTo(loopBottom, 1);
  });

  it('numbers autonumbered messages in discs', () => {
    const s = scene('  autonumber\n  A->>B: a\n  B->>A: b');
    expect(s.shapes.filter(x => x.kind === 'ellipse' && x.paint.fill === S.numberFill)).toHaveLength(2);
    expect(texts(s.shapes)).toEqual(expect.arrayContaining(['1', '2']));
    // Wide enough for its digits
    const wide = scene('  autonumber 100 5\n  A->>B: a');
    const badge = wide.shapes.find(x => x.kind === 'ellipse' && x.paint.fill === S.numberFill) as Extract<Shape, { kind: 'ellipse' }>;
    expect(badge.rx).toBeGreaterThan(S.numberRadius);
    expect(messages('  autonumber 1.5 0.1\n  A->>B: a\n  A->>B: b\n  A->>B: c').map(m => m.number)).toEqual([1.5, 1.6, 1.7]);
  });
});

describe('sequence diagrams: export', () => {
  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nsequenceDiagram\n  Alice->>Bob: Hi\n  Bob-->>Alice: Hello\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });

  it('gives the picture its kind as alt text', () => {
    const r = renderMermaid('sequenceDiagram\n  A->>B: x');
    expect(r.ok && r.diagram.kind).toBe('sequence diagram');
  });
});

describe('sequence diagrams: edge cases', () => {
  const rects = (shapes: Shape[]) => shapes.filter((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect');
  const bars = (shapes: Shape[]) => rects(shapes).filter(r => r.paint.fill === S.activationFill);
  const loopOf = (shapes: Shape[]) => {
    const d = (shapes.find(x => x.kind === 'path') as Extract<Shape, { kind: 'path' }>).d;
    const n = d.match(/-?[\d.]+/g)!.map(Number);
    return { x0: n[0], y0: n[1], xBack: n[n.length - 2], y1: n[n.length - 1] };
  };

  it('blends a four-digit hex color\'s alpha, as its eight-digit form\'s', () => {
    expect(fillColor('#f008')).toBe(fillColor('#ff000088')!);
    expect(fillColor('#f008')).not.toBe('#ff0000');
  });

  it('puts a participant a message named first in the box it\'s declared in', () => {
    const chart = parse('  A->>B: hi\n  box Team\n  participant A\n  end');
    expect(chart.boxes[0].members).toEqual(['A']);
    expect(chart.participants.get('A')!.box).toBe(0);
  });

  it('says a box can\'t be in a block, rather than closing the block at the box\'s end', () => {
    const r = renderMermaid('sequenceDiagram\n  loop Daily\n  box Team\n  participant A\n  end\n  A->>B: ping\n  end');
    expect(r.ok ? '' : r.error).toBe('A box can\'t be inside a loop block (line 3)');
  });

  it('reads a name that starts with a block\'s keyword as a name', () => {
    expect(messages('  participant loop-worker\n  loop-worker->>B: ping\n  and-worker->>B: pong').map(m => m.from)).toEqual(['loop-worker', 'and-worker']);
    expect(parse('  loop\n  A->>B: m\n  end').events[0]).toEqual({ kind: 'start', block: 'loop', text: '' });
  });

  it('draws a transparent rect with no ground', () => {
    const s = scene('  rect transparent\n  A->>B: m\n  end');
    expect(rects(s.shapes).some(r => r.paint.fill === S.rectFill)).toBe(false);
    expect(rects(scene('  rect rgb(1, 2, 3)\n  A->>B: m\n  end').shapes).some(r => r.paint.fill === '#010203')).toBe(true);
  });

  it('numbers messages by steps finer than a hundredth as written', () => {
    expect(messages('  autonumber 0 0.001\n  A->>B: a\n  A->>B: b\n  A->>B: c').map(m => m.number)).toEqual([0, 0.001, 0.002]);
    expect(texts(scene('  autonumber 0 0.001\n  A->>B: a\n  A->>B: b').shapes)).toContain('0.001');
  });

  it('spaces lifelines for a message\'s text past its sender\'s inner bars', () => {
    const s = scene('  participant A\n  participant B\n' + '  activate A\n'.repeat(8) + '  A->>B: ' + 'M'.repeat(40));
    const barsRight = maxOf(bars(s.shapes).map(r => r.x + r.w), 0);
    const patch = rects(s.shapes).find(r => r.paint.fill === THEME.background && !r.paint.stroke)!;
    expect(patch.x).toBeGreaterThanOrEqual(barsRight);
  });

  it('brings a self message that activates back to its new bar, which starts there', () => {
    const s = scene('  A->>+B: call\n  B->>+B: recurse');
    const [outer, inner] = bars(s.shapes).sort((p, q) => p.x - q.x);
    const loop = loopOf(s.shapes);
    expect(loop.x0).toBeCloseTo(outer.x + outer.w, 5);
    expect(loop.xBack).toBeGreaterThan(loop.x0);
    expect(inner.y).toBeCloseTo(loop.y1, 5);
  });

  it('ends a bar deactivated after a self message where the message comes back', () => {
    const s = scene('  A->>+B: call\n  B->>B: work\n  deactivate B');
    const bar = bars(s.shapes)[0];
    expect(bar.y + bar.h).toBeCloseTo(loopOf(s.shapes).y1, 5);
  });
});

