import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MermaidError } from './common';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { MAX_DEPTH, MAX_STATES, parseState, type StateDiagram } from './state-parse';
import { renderState } from './state-render';
import { THEME } from './theme';

const S = THEME.state;
const parse = (body: string) => parseState('stateDiagram-v2\n' + body);
const scene = (body: string) => renderState(parse(body));
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
type Rect = Extract<Shape, { kind: 'rect' }>;
type Text = Extract<Shape, { kind: 'text' }>;
type Ellipse = Extract<Shape, { kind: 'ellipse' }>;
type Polygon = Extract<Shape, { kind: 'polygon' }>;
const rects = (s: Scene) => s.shapes.filter((x): x is Rect => x.kind === 'rect');
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const textOf = (s: Scene, t: string) => texts(s).find(x => x.lines.join('\n') === t)!;
/** The state box whose text is `t`: the state-colored rect around it */
const boxOf = (s: Scene, t: string): Rect => {
  const tx = textOf(s, t);
  return rects(s).filter(r => r.paint.fill === S.stateFill && r.x <= tx.x && r.x + r.w >= tx.x && r.y <= tx.y && r.y + r.h >= tx.y)
    .sort((a, b) => a.w * a.h - b.w * b.h)[0];
};
const ids = (d: StateDiagram) => [...d.states.keys()].filter(k => !k.startsWith('\u0000'));
const overlaps = (a: Rect, b: Rect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;
const inside = (a: Rect, b: Rect) => a.x >= b.x - 0.01 && a.y >= b.y - 0.01 && a.x + a.w <= b.x + b.w + 0.01 && a.y + a.h <= b.y + b.h + 0.01;

describe('state diagrams: reading', () => {
  it('reads states by id, with descriptions written either way, and transitions with labels', () => {
    const d = parse('  stateId\n  state "This is a state description" as s2\n  s3 : Another description\n  s1 --> s2\n  s2 --> s3: A transition\n  s3-->s4 : with #quot;quotes#quot;');
    expect(ids(d)).toEqual(['stateId', 's2', 's3', 's1', 's4']);
    expect(d.states.get('s2')!.descriptions).toEqual(['This is a state description']);
    expect(d.states.get('s3')!.descriptions).toEqual(['Another description']);
    expect(d.transitions.map(t => t.from + '>' + t.to + ':' + t.label)).toEqual(['s1>s2:', 's2>s3:A transition', 's3>s4:with "quotes"']);
  });

  it('keeps a state\'s descriptions in order, the second form\'s after its colon', () => {
    const d = parse('  s1 : first\n  s1 : second\n  state "Title" as s2:Body');
    expect(d.states.get('s1')!.descriptions).toEqual(['first', 'second']);
    expect(d.states.get('s2')!.descriptions).toEqual(['Title', 'Body']);
  });

  it('makes one start and one end per scope, from where [*] stands in a transition', () => {
    const d = parse('  [*] --> a\n  [*] --> b\n  a --> [*]\n  state C {\n    [*] --> c\n    c --> [*]\n  }\n  [*]');
    const kinds = [...d.states.values()].map(s => s.kind + (s.parent ? '@' + s.parent : ''));
    expect(kinds.filter(k => k.startsWith('start'))).toEqual(['start', 'start@C']);
    expect(kinds.filter(k => k.startsWith('end'))).toEqual(['end', 'end@C']);
    const start = [...d.states.values()].find(s => s.kind === 'start' && !s.parent)!.id;
    expect(d.transitions.filter(t => t.from === start).map(t => t.to)).toEqual(['a', 'b']);
  });

  it('nests composite states, a state in the innermost one it is named in', () => {
    const d = parse('  [*] --> First\n  state First {\n    [*] --> Second\n    state Second {\n      second --> Third\n      state Third {\n        third\n      }\n    }\n  }\n  third --> x');
    expect(d.states.get('Second')!.parent).toBe('First');
    expect(d.states.get('Third')!.parent).toBe('Second');
    expect(d.states.get('third')!.parent).toBe('Third');
    expect(d.states.get('x')!.parent).toBeUndefined();
    expect([...d.composites.keys()]).toEqual(['First', 'Second', 'Third']);
  });

  it('reads a composite\'s title from state "…" as, and from a description', () => {
    const d = parse('  state "Long name" as L {\n    a\n  }\n  N: Another Composite\n  state N {\n    b\n  }');
    expect(d.states.get('L')!.descriptions).toEqual(['Long name']);
    expect(d.states.get('N')!.descriptions).toEqual(['Another Composite']);
  });

  it('reads choice, fork and join, in both spellings', () => {
    const d = parse('  state if_state <<choice>>\n  state fork_state <<fork>>\n  state join_state <<join>>\n  state f2 [[fork]]\n  state j2 [[join]]\n  state c2 [[choice]]');
    expect(['if_state', 'fork_state', 'join_state', 'f2', 'j2', 'c2'].map(id => d.states.get(id)!.kind)).toEqual(['choice', 'fork', 'join', 'fork', 'join', 'choice']);
  });

  it('reads notes on one line and over several', () => {
    const d = parse('  State1: The state with a note\n  note right of State1\n    Important information! You can write\n    notes.\n  end note\n  State1 --> State2\n  note left of State2 : This is the note to the left.');
    expect(d.states.get('State1')!.notes).toEqual([{ side: 'right', text: 'Important information! You can write\nnotes.' }]);
    expect(d.states.get('State2')!.notes).toEqual([{ side: 'left', text: 'This is the note to the left.' }]);
  });

  it('keeps every note on a state, each on its side', () => {
    const d = parse('  note left of A : one\n  note right of A : two\n  note right of A : three');
    expect(d.states.get('A')!.notes).toEqual([{ side: 'left', text: 'one' }, { side: 'right', text: 'two' }, { side: 'right', text: 'three' }]);
  });

  it('reads spaces around :::, as Mermaid does', () => {
    const d = parse('  A ::: green --> B\n  C :::blue');
    expect(d.states.get('A')!.classes).toEqual(['green']);
    expect(d.states.get('C')!.classes).toEqual(['blue']);
    expect(d.transitions.map(t => t.from + '>' + t.to)).toEqual(['A>B']);
  });

  it('merges a classDef written twice, in the order written', () => {
    const d = parse('  classDef c fill:#f00,stroke:#0f0\n  classDef c stroke:#00f');
    expect(d.classDefs.get('c')).toEqual({ fill: '#ff0000', stroke: '#0000ff' });
  });

  it('decodes a quoted description once', () => {
    const d = parse('  state "Literal #lt;br#gt; tag" as A\n  state "x" as B:#lt;br#gt; too');
    expect(d.states.get('A')!.descriptions).toEqual(['Literal <br> tag']);
    expect(d.states.get('B')!.descriptions).toEqual(['x', '<br> too']);
  });

  it('splits a composite at -- into concurrent regions, each with its own start', () => {
    const d = parse('  state Active {\n    [*] --> A1\n    --\n    [*] --> B1\n    --\n    [*] --> C1\n  }');
    const regions = [...d.regions.values()];
    expect(regions.map(r => r.composite)).toEqual(['Active', 'Active', 'Active']);
    expect(d.composites.get('Active')!.regions).toEqual(regions.map(r => r.id));
    expect(['A1', 'B1', 'C1'].map(id => d.states.get(id)!.parent)).toEqual(regions.map(r => r.id));
    expect([...d.states.values()].filter(s => s.kind === 'start').map(s => s.parent)).toEqual(regions.map(r => r.id));
  });

  it('reads the diagram\'s direction and a composite\'s own', () => {
    const d = parse('  direction LR\n  A --> B\n  state B {\n    direction TB\n    a --> b\n  }\n  state C {\n    c\n  }');
    expect(d.direction).toBe('LR');
    expect(d.composites.get('B')!.direction).toBe('TB');
    expect(d.composites.get('C')!.direction).toBeUndefined();
    expect(parse('  A').direction).toBe('TB');
  });

  it('reads classDef, class, ::: and style, on states named before or after', () => {
    const d = parse([
      '  classDef notMoving fill:white', '  classDef movement font-style:italic;', '  classDef badBadEvent fill:#f00,color:white,font-weight:bold,stroke-width:2px,stroke:yellow',
      '  [*] --> Still:::notMoving', '  Still --> Moving', '  Crash:::badBadEvent --> [*]', '  class Moving, Crash movement', '  style Still stroke:#00f', '  class nowhere movement',
    ].join('\n'));
    expect(d.classDefs.get('badBadEvent')).toEqual({ fill: '#ff0000', color: '#ffffff', bold: true, strokeWidth: 2, stroke: '#ffff00' });
    expect(d.states.get('Still')!.classes).toEqual(['notMoving']);
    expect(d.states.get('Still')!.style).toEqual({ stroke: '#0000ff' });
    expect(d.states.get('Moving')!.classes).toEqual(['movement']);
    expect(d.states.get('Crash')!.classes).toEqual(['badBadEvent', 'movement']);
    expect(d.states.has('nowhere')).toBe(false);
  });

  it('ignores comments, accessibility lines, click, scale and hide empty description', () => {
    const d = parse([
      '  accTitle: This is the accessible title', '  accDescr: An accessible description', '  accDescr {', '    over two', '    lines', '  }',
      '  %% a comment', '  # another', '  hide empty description', '  scale 350 width', '  Still --> Moving %% trailing', '  Moving --> Still # trailing',
      '  click Still "https://example.com" "Tip"', '  click Moving href "https://example.com"', '  note "floating" as N1',
    ].join('\n'));
    expect(ids(d)).toEqual(['Still', 'Moving']);
    expect(d.transitions.map(t => t.from + '>' + t.to + ':' + t.label)).toEqual(['Still>Moving:', 'Moving>Still:']);
  });

  it('reads the older header, several statements on a line, and a composite on one line', () => {
    const d = parseState('stateDiagram\n  a b\n  state C { x --> y }');
    expect(ids(d)).toEqual(['a', 'b', 'C', 'x', 'y']);
    expect(d.states.get('y')!.parent).toBe('C');
  });
});

describe('state diagrams: review fixes', () => {
  it('draws a composite drawn round its states inside a composite laid out on its own', () => {
    const r = renderMermaid('stateDiagram-v2\n  state Outer {\n    state Inner {\n      a --> b\n    }\n    b --> c\n  }');
    expect(r.ok ? '' : r.error).toBe('');
  });

  it('leaves a one-line composite\'s } after direction, a class line\'s comment, and a label', () => {
    const d = parse('  state C { direction LR }\n  state E { A --> B : go }\n  classDef hot fill:#f00\n  class A hot %% a comment');
    expect(d.composites.get('C')!.direction).toBe('LR');
    expect(d.transitions).toEqual([{ from: 'A', to: 'B', label: 'go' }]);
    expect(d.states.get('B')!.parent).toBe('E');
    expect(d.states.get('A')!.classes).toEqual(['hot']);
    // A label at the top level keeps a }
    expect(parse('  A --> B : {x}').transitions[0].label).toBe('{x}');
  });

  it('looks for a composite\'s } only before a %% comment', () => {
    const d = parse('  state C {\n    direction LR %% a comment with }\n    a\n  }\n  state E { A --> B : go %% note } }\n  }');
    expect(d.composites.get('C')!.direction).toBe('LR');
    expect(d.states.get('a')!.parent).toBe('C');
    expect(d.states.get('B')!.parent).toBe('E');
    expect(renderMermaid('stateDiagram-v2\n  state C {\n    direction LR %% }\n    a\n  }').ok).toBe(true);
  });

  it('reads a quoted description before any <<kind>>, and a kind only after an unquoted id', () => {
    const d = parse('  state "Wait <<choice>>" as A\n  state C { state D <<choice>> }\n  state F<<fork>>');
    expect(d.states.get('A')!).toMatchObject({ kind: 'state', descriptions: ['Wait <<choice>>'] });
    expect(d.states.get('D')!).toMatchObject({ kind: 'choice', parent: 'C' });
    expect(d.states.get('F')!.kind).toBe('fork');
    expect(d.composites.has('C')).toBe(true);
  });

  it('reads a class after the id of a state declaration', () => {
    const d = parse('  state "Ready" as A:::hot\n  state B:::cold\n  state "Title" as C:Body\n  state "T" as E ::: warm {\n    x\n  }');
    expect(d.states.get('A')!).toMatchObject({ descriptions: ['Ready'], classes: ['hot'] });
    expect(d.states.get('B')!.classes).toEqual(['cold']);
    expect(d.states.get('C')!.descriptions).toEqual(['Title', 'Body']);
    expect(d.states.get('E')!.classes).toEqual(['warm']);
    expect(d.states.get('x')!.parent).toBe('E');
  });

  it('ends a note only at end note as words of their own', () => {
    const d = parse('  note right of A\n    end note-taking here\n  end note');
    expect(d.states.get('A')!.notes).toEqual([{ side: 'right', text: 'end note-taking here' }]);
  });

  it('dashes fork, join and end states where their style says', () => {
    const s = scene('  state f <<fork>>\n  [*] --> f\n  f --> A\n  A --> [*]\n  style f stroke-dasharray:4\n  classDef d stroke-dasharray:3\n  class A d');
    expect(rects(s).find(r => r.paint.fill === S.special)!.paint.dash).toEqual([4]);
    const end = parse('  A --> [*]\n  classDef d stroke-dasharray:3');
    const endId = [...end.states.values()].find(x => x.kind === 'end')!.id;
    end.states.get(endId)!.classes.push('d');
    const ring = renderState(end).shapes.find((x): x is Ellipse => x.kind === 'ellipse' && x.rx === S.endRadius)!;
    expect(ring.paint.dash).toEqual([3]);
  });

  it('gives each of a state\'s loops back to it its own place and label', () => {
    for (const src of ['  A --> A : Retry\n  A --> A : Abort\n  A --> B', '  state C {\n    x --> y\n  }\n  C --> C : Retry\n  C --> C : Abort\n  C --> B']) {
      const s = scene(src);
      const boxes = ['Retry', 'Abort'].map(t => { const l = textOf(s, t); return rects(s).find(r => r.paint.fill === THEME.flowchart.labelFill && r.x <= l.x && r.x + r.w >= l.x && r.y <= l.y && r.y + r.h >= l.y)!; });
      expect(overlaps(boxes[0], boxes[1]), src).toBe(false);
      const loops = s.shapes.filter((x): x is Extract<Shape, { kind: 'path' }> => x.kind === 'path' && x.paint.stroke === THEME.flowchart.edgeColor && /^M[^C]*C/.test(x.d) && x.d.split(' C').length === 2);
      expect(new Set(loops.map(x => x.d)).size, src).toBe(loops.length);
      for (const b of boxes) for (const id of ['B']) expect(overlaps(b, boxOf(s, id))).toBe(false);
    }
  });
});

describe('state diagrams: errors', () => {
  it('names the line of what it can\'t read', () => {
    expect(error('stateDiagram-v2\n  A --> B\n  A -> B')).toMatch(/\(line 3\)$/);
    expect(error('stateDiagram-v2\n  state A {\n    a')).toMatch(/A has no closing \} \(line 2\)$/);
    expect(error('stateDiagram-v2\n  a\n  }')).toBe('} without a composite state (line 3)');
    expect(error('stateDiagram-v2\n  a\n  --\n  b')).toMatch(/\(line 3\)$/);
    expect(error('stateDiagram-v2\n  state Two words {\n  }')).toBe('A state\'s name is one word: "Two words" (line 2)');
    expect(error('stateDiagram-v2\n  note right of A\n    never ends')).toMatch(/end note \(line 2\)$/);
    expect(error('stateDiagram-v2\n  A --> B;')).toMatch(/\(line 2\)$/);
    expect(error('stateDiagram-v2\n  A -->')).toMatch(/\(line 2\)$/);
    expect(error('stateDiagram-v2\n  state X\n  X : a\n  X : b\n  state X {\n    y\n  }')).toMatch(/X.*title.*\(line 4\)$/);
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\nstateDiagram-v2\n  A -> B')).toMatch(/\(line 6\)$/);
  });

  it('refuses a diagram too large or too deep to lay out on each keystroke', () => {
    const many = Array.from({ length: MAX_STATES + 1 }, (_, i) => '  s' + i).join('\n');
    expect(error('stateDiagram-v2\n' + many)).toMatch(/Too many states/);
    const deep = Array.from({ length: MAX_DEPTH + 1 }, (_, i) => 'state c' + i + ' {').join('\n') + '\nx\n' + '}\n'.repeat(MAX_DEPTH + 1);
    expect(error('stateDiagram-v2\n' + deep)).toMatch(/nested too deep/);
    const edges = Array.from({ length: 501 }, (_, i) => '  a' + (i % 20) + ' --> a' + ((i * 7 + 1) % 20)).join('\n');
    expect(error('stateDiagram-v2\n' + edges)).toMatch(/Too many transitions/);
  });

  it('never throws anything but a MermaidError, whatever it reads', () => {
    const pieces = ['state ', 'note ', 'left of ', 'right of ', 'end note', '[*]', '-->', '--', ':', ':::', '{', '}', '"', ' as ', '<<choice>>', '<<fork>>', '<<join>>',
      'direction LR', 'classDef c fill:#f00', 'class a c', 'style a fill:red', 'a', 'b', ' ', '\n', '%%', '#', ';'];
    fc.assert(fc.property(fc.array(fc.oneof(fc.constantFrom(...pieces), fc.string({ maxLength: 4 })), { maxLength: 40 }), parts => {
      const src = 'stateDiagram-v2\n' + parts.join('');
      try {
        renderState(parseState(src));
      } catch (e) {
        if (!(e instanceof MermaidError)) throw e;
      }
    }), { numRuns: 400 });
  });
});

describe('state diagrams: drawing', () => {
  it('draws start as a filled dot, end as a ringed one, choice as a diamond', () => {
    const s = scene('  state if_state <<choice>>\n  [*] --> IsPositive\n  IsPositive --> if_state\n  if_state --> False: if n < 0\n  if_state --> True : if n >= 0\n  True --> [*]');
    const dots = s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse' && x.paint.fill === S.special);
    expect(dots.map(d => d.rx).sort()).toEqual([S.endInner, S.startRadius]);
    const ring = s.shapes.find((x): x is Ellipse => x.kind === 'ellipse' && x.rx === S.endRadius)!;
    expect(ring.paint.fill).toBe(THEME.background);
    const diamond = s.shapes.find((x): x is Polygon => x.kind === 'polygon' && x.points.length === 4)!;
    const xs = diamond.points.map(p => p[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(S.choiceSize, 5);
    expect(texts(s).map(t => t.lines.join(' '))).toEqual(expect.arrayContaining(['IsPositive', 'False', 'True', 'if n < 0', 'if n >= 0']));
  });

  it('draws fork and join as bars across the way it runs', () => {
    const src = '  state fork_state <<fork>>\n  [*] --> fork_state\n  fork_state --> State2\n  fork_state --> State3\n  state join_state <<join>>\n  State2 --> join_state\n  State3 --> join_state\n  join_state --> State4';
    const bars = (s: Scene) => rects(s).filter(r => r.paint.fill === S.special);
    expect(bars(scene(src)).map(r => [r.w, r.h])).toEqual([[S.barLength, S.barThickness], [S.barLength, S.barThickness]]);
    expect(bars(scene('  direction LR\n' + src)).map(r => [r.w, r.h])).toEqual([[S.barThickness, S.barLength], [S.barThickness, S.barLength]]);
    // State2 and State3 side by side between the bars
    const s = scene(src);
    const [fork, join] = bars(s).sort((a, b) => a.y - b.y);
    for (const id of ['State2', 'State3']) {
      const b = boxOf(s, id);
      expect(b.y).toBeGreaterThan(fork.y + fork.h);
      expect(b.y + b.h).toBeLessThan(join.y);
    }
  });

  it('shows one description in place of the id, and a second under a divider', () => {
    const one = scene('  s2 : This is a state description');
    expect(texts(one).map(t => t.lines.join(' '))).toEqual(['This is a state description']);
    const two = scene('  s1 : Title\n  s1 : Body text');
    const [title, body] = texts(two).sort((a, b) => a.y - b.y);
    expect([title.lines, body.lines]).toEqual([['Title'], ['Body text']]);
    const divider = two.shapes.find((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line')!;
    expect(divider.y1).toBeGreaterThan(title.y);
    expect(divider.y1).toBeLessThan(body.y);
    const box = boxOf(two, 'Title');
    expect(divider.x1).toBeCloseTo(box.x, 5);
    expect(divider.x2).toBeCloseTo(box.x + box.w, 5);
  });

  it('runs top to bottom, or left to right with direction LR', () => {
    const down = scene('  A --> B');
    expect(boxOf(down, 'B').y).toBeGreaterThan(boxOf(down, 'A').y + boxOf(down, 'A').h);
    const across = scene('  direction LR\n  A --> B');
    expect(boxOf(across, 'B').x).toBeGreaterThan(boxOf(across, 'A').x + boxOf(across, 'A').w);
    const up = scene('  direction BT\n  A --> B');
    expect(boxOf(up, 'B').y + boxOf(up, 'B').h).toBeLessThan(boxOf(up, 'A').y);
  });

  it('draws a composite as a box with its title centered in a band at the top, its states inside', () => {
    const s = scene('  [*] --> First\n  state First {\n    [*] --> second\n    second --> [*]\n  }\n  First --> Done');
    const title = textOf(s, 'First');
    const frame = rects(s).find(r => r.paint.stroke === S.compositeStroke)!;
    expect(title.anchor).toBe('middle');
    expect(title.x).toBeCloseTo(frame.x + frame.w / 2, 5);
    const band = s.shapes.find(x => x.kind === 'path' && x.paint.fill === S.bandFill)!;
    expect(band).toBeDefined();
    const inner = boxOf(s, 'second');
    expect(inside(inner, frame)).toBe(true);
    expect(inner.y).toBeGreaterThan(title.y + S.lineHeight / 2);
    // Done is outside it, below
    expect(boxOf(s, 'Done').y).toBeGreaterThan(frame.y + frame.h);
  });

  it('draws a composite that transitions reach into as a box around its states, in the diagram\'s layout', () => {
    const s = scene('  [*] --> a\n  state C {\n    a --> b\n  }\n  b --> d');
    const frame = rects(s).find(r => r.paint.stroke === S.compositeStroke)!;
    expect(inside(boxOf(s, 'a'), frame)).toBe(true);
    expect(inside(boxOf(s, 'b'), frame)).toBe(true);
    expect(overlaps(boxOf(s, 'd'), frame)).toBe(false);
  });

  it('lays out a composite of its own in its own direction, top to bottom where it gives none', () => {
    const s = scene('  direction LR\n  [*] --> A\n  A --> B\n  B --> C\n  state B {\n    direction LR\n    a --> b\n  }\n  B --> D\n  state E {\n    e1 --> e2\n  }');
    expect(boxOf(s, 'b').x).toBeGreaterThan(boxOf(s, 'a').x + boxOf(s, 'a').w);
    expect(boxOf(s, 'e2').y).toBeGreaterThan(boxOf(s, 'e1').y + boxOf(s, 'e1').h);
    expect(boxOf(s, 'C').x).toBeGreaterThan(boxOf(s, 'A').x + boxOf(s, 'A').w);
  });

  it('draws concurrent regions as dashed boxes side by side in their composite', () => {
    const s = scene('  [*] --> Active\n  state Active {\n    [*] --> NumLockOff\n    NumLockOff --> NumLockOn : EvNumLockPressed\n    --\n    [*] --> CapsLockOff\n    --\n    [*] --> ScrollLockOff\n  }');
    const regions = rects(s).filter(r => r.paint.dash && r.paint.stroke === S.regionStroke).sort((a, b) => a.x - b.x);
    expect(regions).toHaveLength(3);
    const frame = rects(s).find(r => r.paint.stroke === S.compositeStroke)!;
    for (let i = 0; i < regions.length; i++) {
      expect(inside(regions[i], frame)).toBe(true);
      if (i) expect(regions[i].x).toBeGreaterThan(regions[i - 1].x + regions[i - 1].w);
    }
    expect(inside(boxOf(s, 'NumLockOff'), regions[0])).toBe(true);
    expect(inside(boxOf(s, 'CapsLockOff'), regions[1])).toBe(true);
    expect(inside(boxOf(s, 'ScrollLockOff'), regions[2])).toBe(true);
    // As tall as each other
    expect(new Set(regions.map(r => r.h.toFixed(2))).size).toBe(1);
  });

  it('draws a note beside its state, on the side it names, joined by a dashed line', () => {
    const s = scene('  State1: The state with a note\n  note right of State1\n    Important information! You can write\n    notes.\n  end note\n  State1 --> State2\n  note left of State2 : This is the note to the left.');
    const notes = rects(s).filter(r => r.paint.fill === S.noteFill);
    expect(notes).toHaveLength(2);
    const right = notes.find(n => texts(s).some(t => t.lines[0] === 'Important information! You can write' && t.x > n.x && t.x < n.x + n.w))!;
    const left = notes.find(n => n !== right)!;
    const b1 = boxOf(s, 'The state with a note'), b2 = boxOf(s, 'State2');
    expect(right.x).toBeGreaterThan(b1.x + b1.w);
    expect(left.x + left.w).toBeLessThan(b2.x);
    for (const n of notes) for (const b of [b1, b2]) expect(overlaps(n, b)).toBe(false);
    expect(s.shapes.filter(x => x.kind === 'line' && x.paint.dash)).toHaveLength(2);
  });

  it('puts a note above (left of) or below (right of) its state where the diagram runs across', () => {
    const s = scene('  direction LR\n  A --> B\n  B --> C\n  note left of B : over\n  note right of C : under');
    const note = (t: string) => rects(s).find(r => r.paint.fill === S.noteFill && r.x <= textOf(s, t).x && r.x + r.w >= textOf(s, t).x)!;
    expect(note('over').y + note('over').h).toBeLessThan(boxOf(s, 'B').y);
    expect(note('under').y).toBeGreaterThan(boxOf(s, 'C').y + boxOf(s, 'C').h);
    // A to B comes into B's left side, below the note
    const tip = s.shapes.filter((x): x is Polygon => x.kind === 'polygon' && x.points.length === 3).map(p => p.points[0]).find(([x]) => Math.abs(x - boxOf(s, 'B').x) < 0.5)!;
    expect(tip[1]).toBeGreaterThan(note('over').y + note('over').h);
  });

  it('loops a transition from a composite drawn round its states back to it beside its box, its label clear', () => {
    const s = scene('  [*] --> a\n  state Active {\n    a --> b\n  }\n  Active --> Active : LOG\n  b --> c');
    const frame = rects(s).find(r => r.paint.stroke === S.compositeStroke)!;
    const right = frame.x + frame.w;
    const label = textOf(s, 'LOG');
    const labelBox = rects(s).find(r => r.paint.fill === THEME.flowchart.labelFill && r.x <= label.x && r.x + r.w >= label.x)!;
    expect(labelBox.x).toBeGreaterThan(right);
    const tips = s.shapes.filter((x): x is Polygon => x.kind === 'polygon' && x.points.length === 3).map(p => p.points[0]);
    const tip = tips.find(([x, y]) => Math.abs(x - right) < 0.5 && y > frame.y && y < frame.y + frame.h)!;
    expect(tip).toBeDefined();
    // Nothing else beside it on that side
    for (const id of ['a', 'b', 'c']) expect(overlaps(boxOf(s, id), labelBox)).toBe(false);
    expect(labelBox.x + labelBox.w).toBeLessThanOrEqual(s.width);
  });

  it('gives each of a composite\'s loops back to it its own place and label', () => {
    const s = scene('  [*] --> a\n  state Active {\n    a --> b\n    b --> d\n  }\n  Active --> Active : Retry\n  Active --> Active : Abort\n  d --> c');
    const frame = rects(s).find(r => r.paint.stroke === S.compositeStroke)!;
    const right = frame.x + frame.w;
    const boxes = ['Retry', 'Abort'].map(t => { const l = textOf(s, t); return rects(s).find(r => r.paint.fill === THEME.flowchart.labelFill && r.x <= l.x && r.x + r.w >= l.x && r.y <= l.y && r.y + r.h >= l.y)!; });
    for (const b of boxes) expect(b.x).toBeGreaterThan(right);
    expect(overlaps(boxes[0], boxes[1])).toBe(false);
    const tips = s.shapes.filter((x): x is Polygon => x.kind === 'polygon' && x.points.length === 3).map(p => p.points[0]).filter(([x]) => Math.abs(x - right) < 0.5);
    expect(new Set(tips.map(([, y]) => y.toFixed(1))).size).toBe(2);
    // Two loops leaving the frame's side at different places
    const starts = s.shapes.filter((x): x is Extract<Shape, { kind: 'path' }> => x.kind === 'path' && x.paint.stroke === THEME.flowchart.edgeColor)
      .map(x => x.d.match(/^M(-?[\d.]+) (-?[\d.]+)/)!.slice(1).map(Number)).filter(([x]) => Math.abs(x - right) < 0.5);
    expect(new Set(starts.map(([, y]) => y.toFixed(1))).size).toBe(2);
  });

  it('loops a composite back to itself on the side its note isn\'t', () => {
    const s = scene('  [*] --> a\n  state Active {\n    a --> b\n  }\n  Active --> Active : Retry\n  b --> c\n  note right of Active : Righty');
    const frame = rects(s).find(r => r.paint.stroke === S.compositeStroke)!;
    const label = textOf(s, 'Retry');
    expect(label.x).toBeLessThan(frame.x);
    const tips = s.shapes.filter((x): x is Polygon => x.kind === 'polygon' && x.points.length === 3).map(p => p.points[0]);
    expect(tips.some(([x, y]) => Math.abs(x - frame.x) < 0.5 && y > frame.y && y < frame.y + frame.h)).toBe(true);
  });

  it('puts notes on a composite drawn round its states on the sides they name', () => {
    for (const dir of ['TB', 'LR']) {
      const s = scene('  direction ' + dir + '\n  [*] --> a\n  state Active {\n    a --> b\n  }\n  b --> c\n  note left of Active : Lefty\n  note right of Active : Righty');
      const frame = rects(s).find(r => r.paint.stroke === S.compositeStroke)!;
      const note = (t: string) => rects(s).find(r => r.paint.fill === S.noteFill && r.x <= textOf(s, t).x && r.x + r.w >= textOf(s, t).x && r.y <= textOf(s, t).y && r.y + r.h >= textOf(s, t).y)!;
      const l = note('Lefty'), r = note('Righty');
      if (dir === 'TB') {
        expect(l.x + l.w).toBeLessThan(frame.x);
        expect(r.x).toBeGreaterThan(frame.x + frame.w);
        for (const n of [l, r]) expect(n.y + n.h / 2).toBeCloseTo(frame.y + frame.h / 2, 5);
      } else {
        expect(l.y + l.h).toBeLessThan(frame.y);
        expect(r.y).toBeGreaterThan(frame.y + frame.h);
      }
      for (const id of ['a', 'b', 'c']) for (const n of [l, r]) expect(overlaps(boxOf(s, id), n), dir + id).toBe(false);
      // Each joined to the frame by a dashed line from the side it's on
      const lines = s.shapes.filter((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line' && !!x.paint.dash);
      expect(lines).toHaveLength(2);
      if (dir === 'TB') expect(lines.map(x => x.x1).sort((p, q) => p - q)).toEqual([frame.x, frame.x + frame.w].sort((p, q) => p - q));
    }
  });

  it('loops a transition back to its state on the side its note isn\'t, its label clear of the note', () => {
    for (const [side, dir] of [['right', 'TB'], ['left', 'TB'], ['right', 'LR']]) {
      const s = scene('  direction ' + dir + '\n  A --> A : Retry\n  note ' + side + ' of A : Caution\n  A --> B');
      const note = rects(s).find(r => r.paint.fill === S.noteFill)!;
      const label = textOf(s, 'Retry');
      const labelBox = rects(s).find(r => r.paint.fill === THEME.flowchart.labelFill && r.x <= label.x && r.x + r.w >= label.x)!;
      expect(overlaps(note, labelBox), side + dir).toBe(false);
      const a = boxOf(s, 'A');
      if (dir === 'TB') expect(side === 'right' ? labelBox.x + labelBox.w <= a.x : labelBox.x >= a.x + a.w, side + dir).toBe(true);
      else expect(labelBox.y + labelBox.h <= a.y, side + dir).toBe(true);
    }
  });

  it('draws every note on a state, none over another or the state', () => {
    const s = scene('  note left of A : one\n  note right of A : two\n  note right of A : three\n  A --> B');
    const notes = rects(s).filter(r => r.paint.fill === S.noteFill);
    expect(notes).toHaveLength(3);
    const all = [...notes, boxOf(s, 'A'), boxOf(s, 'B')];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlaps(all[i], all[j])).toBe(false);
    const a = boxOf(s, 'A');
    expect(notes.filter(n => n.x >= a.x + a.w)).toHaveLength(2);
    expect(notes.filter(n => n.x + n.w <= a.x)).toHaveLength(1);
  });

  it('styles states from classDef, class, ::: and style', () => {
    const s = scene('  classDef bad fill:#f00,color:white,font-weight:bold,stroke-width:2px,stroke:yellow\n  classDef movement font-style:italic\n  [*] --> Still\n  Still --> Crash:::bad\n  class Crash movement\n  style Still fill:#abcdef');
    const crash = rects(s).find(r => r.paint.fill === '#ff0000')!;
    expect(crash.paint).toMatchObject({ stroke: '#ffff00', strokeWidth: 2 });
    expect(textOf(s, 'Crash')).toMatchObject({ color: '#ffffff', bold: true, italic: true });
    expect(rects(s).some(r => r.paint.fill === '#abcdef')).toBe(true);
  });

  it('keeps every state apart and everything inside the picture', () => {
    const sources = [
      '  [*] --> Still\n  Still --> [*]\n  Still --> Moving\n  Moving --> Still\n  Moving --> Crash\n  Crash --> [*]',
      '  [*] --> First\n  First --> Second\n  First --> Third\n  state First {\n    [*] --> fir\n    fir --> [*]\n  }\n  state Second {\n    [*] --> sec\n    sec --> [*]\n  }\n  state Third {\n    [*] --> thi\n    thi --> [*]\n  }',
      '  direction RL\n  a --> b : go\n  b --> a : back\n  state b {\n    x --> x\n  }\n  note right of a : hi',
    ];
    for (const src of sources) {
      const s = scene(src);
      const boxes = rects(s).filter(r => r.paint.fill === S.stateFill);
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i], boxes[j]), src).toBe(false);
      for (const r of rects(s)) {
        expect(r.x).toBeGreaterThanOrEqual(-0.01);
        expect(r.y).toBeGreaterThanOrEqual(-0.01);
        expect(r.x + r.w).toBeLessThanOrEqual(s.width + 0.01);
        expect(r.y + r.h).toBeLessThanOrEqual(s.height + 0.01);
      }
      expect(renderState(parse(src))).toEqual(s);
    }
  });

  it('rasterizes', () => {
    const png = sceneToPng(scene('  [*] --> A\n  state A {\n    a --> b\n    --\n    c\n  }\n  A --> [*]'));
    expect(png.length).toBeGreaterThan(100);
  });
});

describe('state diagrams: export', () => {
  it('draws both headers, with its kind as alt text', () => {
    for (const header of ['stateDiagram', 'stateDiagram-v2']) {
      const r = renderMermaid(header + '\n  [*] --> A');
      expect(r.ok && r.diagram.kind).toBe('state diagram');
    }
    expect(renderMermaid('stateDiagram-v2')).toEqual({ ok: false, error: 'Empty diagram' });
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nstateDiagram-v2\n  [*] --> Still\n  Still --> Moving\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});
