import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { maxOf } from '../arrays';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MermaidError } from './common';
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
    expect(error('  participant A@{ "type": "cloud" }')).toBe('Unknown participant type "cloud" (line 2)');
    expect(error('  create participant C')).toBe('C is created, but no message after it goes to C (line 2)');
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


type Message = Extract<SequenceEvent, { kind: 'message' }>;
type Rect = Extract<Shape, { kind: 'rect' }>;
type Line = Extract<Shape, { kind: 'line' }>;
type Ellipse = Extract<Shape, { kind: 'ellipse' }>;
type Polygon = Extract<Shape, { kind: 'polygon' }>;
const lifelinesOf = (shapes: Shape[]) => shapes.filter((x): x is Line => x.kind === 'line' && x.paint.stroke === S.lifelineColor);
const textAt = (shapes: Shape[], line: string) => shapes.filter((x): x is Extract<Shape, { kind: 'text' }> => x.kind === 'text' && x.lines.includes(line));
/** The y of each message line (not a head, a patch or a lifeline) */
const messageLines = (shapes: Shape[]) => shapes.filter((x): x is Line => x.kind === 'line' && x.paint.stroke === S.messageColor && x.y1 === x.y2 && x.paint.strokeWidth === S.messageWidth && Math.abs(x.x2 - x.x1) > S.arrowLength);

describe('sequence diagrams: participant types', () => {
  const TYPES = ['participant', 'actor', 'boundary', 'control', 'entity', 'database', 'collections', 'queue'] as const;

  it('reads each participant type, quoted or not, with an alias inside or after it', () => {
    for (const type of TYPES) expect(parse('  participant A@{ "type" : "' + type + '" }').participants.get('A')!.kind).toBe(type);
    const chart = parse([
      '  participant API@{ "type": "boundary" } as Public API',
      '  actor DB@{ "type": "database" } as User Database',
      '  participant Auth@{ "type": "control", "alias": "Auth Service" }',
      '  participant X@{ "type": "entity", "alias": "Internal" } as External',
      '  participant Q@{ type: queue }',
      '  actor U@{ "alias": "User" }',
      '  participant M@{',
      '    "type": "collections",',
      '    "alias": "Many"',
      '  }',
      '  API->>Auth: go',
    ].join('\n'));
    expect([...chart.participants.values()].map(p => [p.id, p.kind, p.label])).toEqual([
      ['API', 'boundary', 'Public API'], ['DB', 'database', 'User Database'], ['Auth', 'control', 'Auth Service'],
      ['X', 'entity', 'External'], ['Q', 'queue', 'Q'], ['U', 'actor', 'User'], ['M', 'collections', 'Many'],
    ]);
  });

  it('says what it can\'t read in a participant\'s settings, and on which line', () => {
    const error = (body: string) => { const r = renderMermaid('sequenceDiagram\n' + body); return r.ok ? '' : r.error; };
    expect(error('  A->>B: x\n  participant A@{ "type": "database" } extra')).toBe('Expected "as" and a label after a participant\'s settings (line 3)');
    expect(error('  participant A@{ "type": "database"')).toBe('A participant\'s settings (@{ … }) have no closing } (line 2)');
    expect(error('  participant A@{ "type": "nope" }')).toBe('Unknown participant type "nope" (line 2)');
  });

  it('draws each type with its label at the top and the bottom, its symbol in the picture\'s shapes', () => {
    for (const type of TYPES) {
      const s = scene('  participant A@{ "type": "' + type + '", "alias": "Label ' + type + '" }\n  participant B\n  A->>B: hi');
      expect(textAt(s.shapes, 'Label ' + type)).toHaveLength(2);
    }
    const kinds = (type: string) => scene('  participant A@{ "type": "' + type + '" }').shapes.map(x => x.kind).join(' ');
    // Circles for boundary, control and entity; paths for the cylinders
    for (const type of ['boundary', 'control', 'entity']) expect(kinds(type)).toContain('ellipse');
    for (const type of ['database', 'queue']) expect(kinds(type)).toContain('path');
    expect(scene('  participant A@{ "type": "collections" }').shapes.filter(x => x.kind === 'rect' && x.paint.fill === S.actorFill)).toHaveLength(4);
  });

  it('starts each lifeline under its participant\'s label, a symbol\'s too', () => {
    const s = scene('  participant A@{ "type": "database" }\n  participant B\n  participant C@{ "type": "boundary" }\n  A->>C: hi');
    const tops = lifelinesOf(s.shapes).map(l => l.y1);
    expect(new Set(tops).size).toBe(1);
    for (const label of ['A', 'C']) {
      const [top] = textAt(s.shapes, label).sort((p, q) => p.y - q.y);
      expect(top.y).toBeLessThan(tops[0]);
    }
  });

  it('spaces a boundary\'s bar clear of the participant before it', () => {
    const s = scene('  participant A\n  participant B@{ "type": "boundary" }\n  A->>B: hi');
    const box = (s.shapes.filter((x): x is Rect => x.kind === 'rect' && x.paint.fill === S.actorFill))[0];
    const bar = Math.min(...s.shapes.filter((x): x is Line => x.kind === 'line' && x.paint.stroke === S.actorStroke).map(l => Math.min(l.x1, l.x2)));
    expect(bar).toBeGreaterThan(box.x + box.w);
  });
});

describe('sequence diagrams: create and destroy', () => {
  it('reads a participant created by the message after it, and one destroyed by the message after it', () => {
    const chart = parse('  Alice->>Bob: Hi\n  create participant Carl\n  Alice->>Carl: Hi Carl\n  create actor D as Donald\n  Carl->>D: Hi\n  destroy Carl\n  Alice-xCarl: Bye\n  destroy Bob\n  Bob->>Alice: Agreed');
    expect([...chart.participants.values()].map(p => [p.id, p.kind, p.label])).toEqual([['Alice', 'participant', 'Alice'], ['Bob', 'participant', 'Bob'], ['Carl', 'participant', 'Carl'], ['D', 'actor', 'Donald']]);
    const ms = chart.events.filter((e): e is Message => e.kind === 'message');
    expect(ms.map(m => [m.creates ?? false, m.destroysFrom ?? false, m.destroysTo ?? false])).toEqual([
      [false, false, false], [true, false, false], [true, false, false], [false, false, true], [false, true, false],
    ]);
    expect(parse('  create participant X@{ "type": "database" } as Store\n  A->>X: put').participants.get('X')).toMatchObject({ kind: 'database', label: 'Store' });
  });

  it('says where a create or a destroy has no message for it', () => {
    const error = (body: string) => { const r = renderMermaid('sequenceDiagram\n' + body); return r.ok ? '' : r.error; };
    expect(error('  A->>B: hi\n  create participant B\n  A->>B: again')).toBe('B is already a participant, so it can\'t be created (line 3)');
    expect(error('  create participant C\n  A->>B: hi')).toBe('C is created, but the message after it goes to B (line 3)');
    expect(error('  A->>B: hi\n  destroy B\n  A->>C: hi')).toBe('B is destroyed, but the message after it is from A to C (line 4)');
    expect(error('  A->>B: hi\n  destroy B')).toBe('B is destroyed, but no message after it is from or to B (line 3)');
  });

  it('draws a created participant at the message that creates it, its lifeline from there, the arrow to its edge', () => {
    const s = scene('  participant A\n  participant B\n  A->>B: first\n  create participant C\n  A->>C: make');
    const boxes = s.shapes.filter((x): x is Rect => x.kind === 'rect' && x.paint.fill === S.actorFill);
    const cTop = boxes.filter(b => textAt(s.shapes, 'C').some(t => t.x > b.x && t.x < b.x + b.w)).sort((p, q) => p.y - q.y)[0];
    const lines = messageLines(s.shapes).sort((p, q) => p.y1 - q.y1);
    const make = lines[1];
    // Centered on the message's line, below the first message
    expect(cTop.y + cTop.h / 2).toBeCloseTo(make.y1, 5);
    expect(cTop.y).toBeGreaterThan(lines[0].y1);
    // Its lifeline from its box down
    const lifelines = lifelinesOf(s.shapes);
    const cLine = lifelines.find(l => Math.abs(l.x1 - (cTop.x + cTop.w / 2)) < 0.01)!;
    expect(cLine.y1).toBeCloseTo(cTop.y + cTop.h, 5);
    expect(cLine.y1).toBeGreaterThan(lifelines[0].y1);
    // The arrow's head at the box's left edge, short of it
    const head = s.shapes.filter((x): x is Polygon => x.kind === 'polygon' && x.paint.fill === S.messageColor).sort((p, q) => p.points[0][1] - q.points[0][1])[1];
    expect(head.points[0][0]).toBeLessThan(cTop.x);
    expect(head.points[0][0]).toBeGreaterThan(cTop.x - 6);
  });

  it('draws a destroyed participant\'s bottom box at the message that destroys it, its lifeline ending there', () => {
    const s = scene('  participant A\n  participant B\n  A->>B: hi\n  destroy B\n  A-xB: bye\n  A->>A: alone');
    const bBoxes = s.shapes.filter((x): x is Rect => x.kind === 'rect' && x.paint.fill === S.actorFill).filter(b => textAt(s.shapes, 'B').some(t => t.x > b.x && t.x < b.x + b.w)).sort((p, q) => p.y - q.y);
    expect(bBoxes).toHaveLength(2);
    const bye = messageLines(s.shapes).sort((p, q) => p.y1 - q.y1)[1];
    expect(bBoxes[1].y + bBoxes[1].h / 2).toBeCloseTo(bye.y1, 5);
    const [aLine, bLine] = lifelinesOf(s.shapes);
    expect(bLine.y2).toBeCloseTo(bBoxes[1].y, 5);
    // A's goes on past it, to the self message
    expect(aLine.y2).toBeGreaterThan(bBoxes[1].y + bBoxes[1].h);
    // The cross short of the box
    expect(Math.max(bye.x1, bye.x2)).toBeLessThan(bBoxes[1].x);
  });

  it('ends a destroyed sender\'s lifeline at its message', () => {
    const s = scene('  A->>B: hi\n  destroy B\n  B->>A: bye\n  A->>A: alone');
    const [aLine, bLine] = lifelinesOf(s.shapes);
    expect(bLine.y2).toBeLessThan(aLine.y2);
  });
});

describe('sequence diagrams: arrows', () => {
  it('reads half arrows, their reverse forms and dotted ones', () => {
    const arrows = ['-|\\', '-|/', '-\\\\', '-//', '--|\\', '--|/', '--\\\\', '--//', '/|-', '\\|-', '//-', '\\\\-', '/|--', '\\|--', '//--', '\\\\--'];
    expect(messages(arrows.map(a => '  A' + a + 'B: m').join('\n')).map(m => [m.from, m.to, m.line, m.head, m.reverse ?? false])).toEqual([
      ['A', 'B', 'solid', 'halfTop', false], ['A', 'B', 'solid', 'halfBottom', false], ['A', 'B', 'solid', 'stickTop', false], ['A', 'B', 'solid', 'stickBottom', false],
      ['A', 'B', 'dotted', 'halfTop', false], ['A', 'B', 'dotted', 'halfBottom', false], ['A', 'B', 'dotted', 'stickTop', false], ['A', 'B', 'dotted', 'stickBottom', false],
      ['A', 'B', 'solid', 'halfTop', true], ['A', 'B', 'solid', 'halfBottom', true], ['A', 'B', 'solid', 'stickTop', true], ['A', 'B', 'solid', 'stickBottom', true],
      ['A', 'B', 'dotted', 'halfTop', true], ['A', 'B', 'dotted', 'halfBottom', true], ['A', 'B', 'dotted', 'stickTop', true], ['A', 'B', 'dotted', 'stickBottom', true],
    ]);
  });

  it('draws a half head on one side of its line, top or bottom as the arrow runs left to right', () => {
    const head = (body: string) => {
      const s = scene(body);
      const line = messageLines(s.shapes)[0];
      const poly = s.shapes.find((x): x is Polygon => x.kind === 'polygon' && x.paint.fill === S.messageColor)!;
      return { ys: poly.points.map(p => p[1] - line.y1), xs: poly.points.map(p => p[0]), line };
    };
    const top = head('  A-|\\B: m');
    expect(Math.max(...top.ys)).toBeCloseTo(0, 5);
    expect(Math.min(...top.ys)).toBeLessThan(-2);
    expect(Math.max(...head('  A-|/B: m').ys)).toBeGreaterThan(2);
    // Mirrored right to left, as Mermaid turns the marker with the line
    expect(Math.max(...head('  participant A\n  participant B\n  B-|\\A: m').ys)).toBeGreaterThan(2);
    // A reverse head at the sender, pointing back at it
    const rev = head('  A/|-B: m');
    expect(Math.min(...rev.xs)).toBeLessThan(Math.min(rev.line.x1, rev.line.x2) + 1);
    expect(Math.min(...rev.ys)).toBeLessThan(-2);
  });

  it('reads central connections, and draws a dot on the lifeline at each', () => {
    const ms = messages('  participant Alice\n  participant John\n  Alice->>()John: a\n  Alice()->>John: b\n  John()->>()Alice: c');
    expect(ms.map(m => [m.from, m.to, m.centralFrom ?? false, m.centralTo ?? false])).toEqual([
      ['Alice', 'John', false, true], ['Alice', 'John', true, false], ['John', 'Alice', true, true],
    ]);
    const s = scene('  participant Alice\n  participant John\n  Alice->>()John: a');
    const dots = s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill === S.messageColor);
    expect(dots).toHaveLength(1);
    const john = lifelinesOf(s.shapes)[1];
    expect(dots[0].cx).toBeCloseTo(john.x1, 5);
    expect(dots[0].cy).toBeCloseTo(messageLines(s.shapes)[0].y1, 5);
    expect(texts(s.shapes)).not.toContain('()John');
  });

  it('puts a two-way self message\'s number clear of its head', () => {
    const s = scene('  autonumber\n  A<<->>A: both');
    const badge = s.shapes.find((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill === S.numberFill)!;
    // The head at its start, on the badge's row
    const heads = s.shapes.filter((x): x is Polygon => x.kind === 'polygon' && x.paint.fill === S.messageColor && x.points.some(p => p[1] === badge.cy));
    expect(heads).toHaveLength(1);
    for (const h of heads) expect(Math.min(...h.points.map(p => p[0]))).toBeGreaterThanOrEqual(badge.cx + badge.rx - 0.01);
  });
});

describe('sequence diagrams: other forms', () => {
  it('reads par_over as par, an hsl box color, and drops a multi-line accDescr', () => {
    expect(parse('  par_over Both\n  A->>B: m\n  and Other\n  B->>A: n\n  end').events[0]).toEqual({ kind: 'start', block: 'par', text: 'Both' });
    expect(parse('  box hsl(240, 100%, 90%) Team\n  participant A\n  end').boxes[0]).toEqual({ title: 'Team', fill: '#ccccff', members: ['A'] });
    expect(parse('  box hsla(240, 100%, 50%, 0.5)\n  participant A\n  end').boxes[0].fill).toBe('#8080ff');
    expect(parse('  accDescr {\n  A->>B: not a message\n  }\n  A->>B: m').events).toHaveLength(1);
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('participant', 'actor', 'create', 'destroy', 'A', 'B', '@{', '}', '"type":', '"database"', '"alias"', ',', ' as ', '->>', '-|\\', '/|-', '//--', '()', '<<->>', '+', '-', ':', 'x', 'autonumber', 'loop', 'par_over', 'and', 'end', 'box', 'hsl(1, 2%, 3%)', 'accDescr {', 'Note over', '\n', ' ', ';');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(' '), parts.join(''), noise]) {
        try {
          parseSequence('sequenceDiagram\n' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        const r = renderMermaid('sequenceDiagram\n' + body);
        if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
      }
    }), { numRuns: 400 });
  });

  it('draws the same picture each time', () => {
    const src = '  participant A@{ "type": "queue" }\n  create actor B\n  A->>()B: hi\n  destroy B\n  B-|\\A: bye';
    expect(renderSequence(parse(src))).toEqual(renderSequence(parse(src)));
  });
});

describe('sequence diagrams: review round 1', () => {
  it('reads @{ in a message\'s text as text, and the message after it', () => {
    expect(messages('  A->>B: literal @{\n  B->>A: back').map(m => m.text)).toEqual(['literal @{', 'back']);
  });

  it('reads a participant\'s settings as a block over lines, quoted values with semicolons and escapes', () => {
    const chart = parse([
      '  participant A@{',
      '    type: database',
      '    alias: Store',
      '  }',
      '  participant B@{ "type": "queue", "alias": "Store; read/write" }; B->>A: go',
      '  participant C@{ "alias": "Two\\nlines" } as Shown; participant D@{ \'alias\': \'It\'\'s\' }',
    ].join('\n'));
    expect([...chart.participants.values()].map(p => [p.id, p.kind, p.label])).toEqual([
      ['A', 'database', 'Store'], ['B', 'queue', 'Store; read/write'], ['C', 'participant', 'Shown'], ['D', 'participant', 'It\'s'],
    ]);
    expect(parse('  participant C@{ "alias": "Two\\nlines" }').participants.get('C')!.label).toBe('Two\nlines');
    expect(chart.events).toHaveLength(1);
    const r = renderMermaid('sequenceDiagram\n  participant A@{ "alias": "open }');
    expect(r.ok ? '' : r.error).toBe('Can\'t read a participant\'s settings (line 2)');
  });

  it('reads the statements after an accessibility description\'s closing brace', () => {
    expect(messages('  accDescr { note }; A->>B: next')).toHaveLength(1);
    expect(messages('  accDescr {\n  more\n  }; A->>B: next\n  B->>A: back')).toHaveLength(2);
  });

  it('ends a created or destroyed box\'s lifeline at the box as drawn, where an actor makes the row taller', () => {
    const s = scene('  actor U\n  participant A\n  U->>A: hi\n  create participant C\n  A->>C: make\n  destroy C\n  A->>C: end\n  A->>U: done');
    const cX = textAt(s.shapes, 'C')[0].x;
    const boxes = s.shapes.filter((x): x is Rect => x.kind === 'rect' && x.paint.fill === S.actorFill && x.x < cX && x.x + x.w > cX).sort((p, q) => p.y - q.y);
    expect(boxes).toHaveLength(2);
    const line = lifelinesOf(s.shapes).find(l => Math.abs(l.x1 - cX) < 0.01)!;
    expect(line.y1).toBeCloseTo(boxes[0].y + boxes[0].h, 5);
    expect(line.y2).toBeCloseTo(boxes[1].y, 5);
  });

  it('stops an arrow creating a symbol at the symbol\'s edge on the message\'s row', () => {
    const s = scene('  participant A\n  create participant B@{ "type": "boundary" }\n  A->>B: make');
    const circle = s.shapes.find((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill === S.actorFill)!;
    const line = messageLines(s.shapes)[0];
    const head = s.shapes.find((x): x is Polygon => x.kind === 'polygon' && x.paint.fill === S.messageColor)!;
    const dy = line.y1 - circle.cy;
    const edgeX = circle.cx - Math.sqrt(circle.rx * circle.rx - dy * dy);
    expect(Math.abs(dy)).toBeLessThan(circle.rx);
    expect(edgeX - head.points[0][0]).toBeCloseTo(S.createGap, 5);
  });

  it('reads a negative hue, around the circle', () => {
    expect(fillColor('hsl(-120, 100%, 90%)')).toBe('#ccccff');
    expect(parse('  box hsl(-120, 100%, 90%) Group\n  participant A\n  end').boxes[0]).toEqual({ title: 'Group', fill: '#ccccff', members: ['A'] });
  });
});

describe('sequence diagrams: review round 2', () => {
  const error = (body: string) => { const r = renderMermaid('sequenceDiagram\n' + body); return r.ok ? '' : r.error; };

  it('gives a settings block its first line, and what follows its } the line it\'s on', () => {
    expect(error('  participant A@{\n    type: database\n  }; create participant A')).toBe('A is already a participant, so it can\'t be created (line 4)');
    expect(error('  participant A@{\n    type: nope\n  }')).toBe('Unknown participant type "nope" (line 2)');
  });

  it('reads accDescr { after a semicolon as a description, and leaves it alone in a message\'s text', () => {
    const chart = parse('  participant A; accDescr {\n  Text; with A->>: in it\n  }; A->>B: hi');
    expect([...chart.participants.keys()]).toEqual(['A', 'B']);
    expect(chart.events).toHaveLength(1);
    expect(messages('  A->>B: mentions accDescr { here\n  B->>A: back').map(m => m.text)).toEqual(['mentions accDescr { here', 'back']);
  });

  it('spaces a message\'s text clear of a created boundary\'s bar, the arrow still at its circle', () => {
    const s = scene('  participant A\n  create participant B@{ "type": "boundary" }\n  A->>B: MMMMMMMMMMMM');
    const patch = s.shapes.find((x): x is Rect => x.kind === 'rect' && x.paint.fill === THEME.background && !x.paint.stroke)!;
    const bars = s.shapes.filter((x): x is Line => x.kind === 'line' && x.paint.stroke === S.actorStroke && x.x1 === x.x2);
    expect(patch.x + patch.w).toBeLessThan(Math.min(...bars.map(b => b.x1)));
    const circle = s.shapes.find((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill === S.actorFill)!;
    const head = s.shapes.find((x): x is Polygon => x.kind === 'polygon' && x.paint.fill === S.messageColor)!;
    const dy = messageLines(s.shapes)[0].y1 - circle.cy;
    expect(circle.cx - Math.sqrt(circle.rx * circle.rx - dy * dy) - head.points[0][0]).toBeCloseTo(S.createGap, 5);
  });

  it('ends a self message\'s () return at its dot, over the sender\'s bars', () => {
    const s = scene('  participant A\n  activate A\n  activate A\n  A->>()A: call');
    const dot = s.shapes.find((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill === S.messageColor)!;
    const head = s.shapes.find((x): x is Polygon => x.kind === 'polygon' && x.paint.fill === S.messageColor)!;
    expect(head.points[0][1]).toBeCloseTo(dot.cy, 5);
    expect(head.points[0][0]).toBeCloseTo(dot.cx + dot.rx, 5);
  });

  it('puts a numbered self message\'s () dot clear of its number, the loop leaving the dot', () => {
    const s = scene('  autonumber\n  A()->>A: call');
    const badge = s.shapes.find((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill === S.numberFill)!;
    const dot = s.shapes.find((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill === S.messageColor)!;
    expect(dot.cx - dot.rx).toBeGreaterThanOrEqual(badge.cx + badge.rx);
    expect(dot.cy).toBeCloseTo(badge.cy, 5);
    const loop = s.shapes.find((x): x is Extract<Shape, { kind: 'path' }> => x.kind === 'path')!;
    expect(Number(/^M(-?[\d.]+)/.exec(loop.d)![1])).toBeCloseTo(dot.cx + dot.rx, 1);
  });
});
