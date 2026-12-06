import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MAX_EDGES } from './common';
import { renderMermaid } from './index';
import { MAX_REQUIREMENTS, parseRequirementDiagram, type RequirementDiagram } from './requirement-parse';
import { renderRequirementDiagram } from './requirement-render';
import type { Shape } from './scene';
import { THEME } from './theme';

const R = THEME.requirement;
const parse = (body: string): RequirementDiagram => parseRequirementDiagram('requirementDiagram\n' + body);
const scene = (body: string) => renderRequirementDiagram(parse(body));
const error = (body: string) => { const r = renderMermaid('requirementDiagram\n' + body); return r.ok ? '' : r.error; };
type Rect = Extract<Shape, { kind: 'rect' }>;
type Text = Extract<Shape, { kind: 'text' }>;
type Line = Extract<Shape, { kind: 'line' }>;
type Ellipse = Extract<Shape, { kind: 'ellipse' }>;
type Path = Extract<Shape, { kind: 'path' }>;
const boxes = (shapes: Shape[]) => shapes.filter((s): s is Rect => s.kind === 'rect' && s.paint.stroke !== undefined && s.paint.stroke !== 'none');
const textOf = (shapes: Shape[], line: string) => shapes.find((s): s is Text => s.kind === 'text' && s.lines.includes(line))!;
const boxOf = (shapes: Shape[], name: string): Rect => {
  const t = textOf(shapes, name);
  return boxes(shapes).find(b => t.x >= b.x && t.x <= b.x + b.w && t.y > b.y && t.y < b.y + b.h)!;
};
const edges = (shapes: Shape[]) => shapes.filter((s): s is Path => s.kind === 'path' && s.paint.stroke === R.edgeColor && s.paint.strokeWidth === R.edgeWidth);
/** A path's first and last points */
const ends = (p: Path) => {
  const nums = [...p.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => ({ x: Number(m[1]), y: Number(m[2]) }));
  return [nums[0], nums[nums.length - 1]];
};
const inside = (p: { x: number; y: number }, b: Rect, slack = 0.5) => p.x >= b.x - slack && p.x <= b.x + b.w + slack && p.y >= b.y - slack && p.y <= b.y + b.h + slack;

const FULL = [
  '  requirement test_req {',
  '    id: 1',
  '    text: the test text.',
  '    risk: high',
  '    verifymethod: test',
  '  }',
  '  element test_entity {',
  '    type: simulation',
  '  }',
  '  test_entity - satisfies -> test_req',
].join('\n');

describe('requirement diagrams: reading', () => {
  it('reads a requirement\'s fields and an element\'s, shown in Mermaid\'s order and words', () => {
    const d = parse(FULL);
    expect(d.nodes.get('test_req')).toMatchObject({
      label: 'test_req', element: false, type: 'Requirement',
      fields: [['ID', '1'], ['Text', 'the test text.'], ['Risk', 'High'], ['Verification', 'Test']],
    });
    expect(d.nodes.get('test_entity')).toMatchObject({ label: 'test_entity', element: true, type: 'Element', fields: [['Type', 'simulation']] });
    expect(d.relationships).toEqual([{ from: 'test_entity', to: 'test_req', type: 'satisfies' }]);
    expect(d.direction).toBe('TB');
  });

  it('reads the fields in any order and case, leaving out those not given', () => {
    const d = parse('  requirement r {\n    verifyMethod: Inspection\n    RISK: Medium\n  }\n  element e {\n    docRef: reqs/test_entity\n    type: "word doc"\n  }\n  element bare {\n  }');
    expect(d.nodes.get('r')!.fields).toEqual([['Risk', 'Medium'], ['Verification', 'Inspection']]);
    expect(d.nodes.get('e')!.fields).toEqual([['Type', 'word doc'], ['Doc Ref', 'reqs/test_entity']]);
    expect(d.nodes.get('bare')!.fields).toEqual([]);
  });

  it('reads each type of requirement, risk and verification method', () => {
    const types: Array<[string, string]> = [
      ['requirement', 'Requirement'], ['functionalRequirement', 'Functional Requirement'], ['interfaceRequirement', 'Interface Requirement'],
      ['performanceRequirement', 'Performance Requirement'], ['physicalRequirement', 'Physical Requirement'], ['designConstraint', 'Design Constraint'],
    ];
    for (const [kw, shown] of types) expect(parse('  ' + kw + ' r {\n  }').nodes.get('r')!.type).toBe(shown);
    const risk = (v: string) => parse('  requirement r {\n    risk: ' + v + '\n  }').nodes.get('r')!.fields[0][1];
    expect(['low', 'medium', 'high'].map(risk)).toEqual(['Low', 'Medium', 'High']);
    const method = (v: string) => parse('  requirement r {\n    verifymethod: ' + v + '\n  }').nodes.get('r')!.fields[0][1];
    expect(['analysis', 'inspection', 'test', 'demonstration'].map(method)).toEqual(['Analysis', 'Inspection', 'Test', 'Demonstration']);
  });

  it('reads quoted names and values, with markdown emphasis shown as plain text', () => {
    const d = parse('  requirement "__test_req__" {\n    id: "here is an example"\n    text: "*italicized text* **bold text**"\n  }\n  element "my element" {\n    type: "test suite"\n  }\n  "my element" - verifies -> "__test_req__"');
    const r = d.nodes.get('__test_req__')!;
    expect(r.label).toBe('test_req');
    expect(r.fields).toEqual([['ID', 'here is an example'], ['Text', 'italicized text bold text']]);
    expect(d.nodes.get('my element')!.label).toBe('my element');
    expect(d.relationships[0]).toEqual({ from: 'my element', to: '__test_req__', type: 'verifies' });
  });

  it('reads every relationship type, either way round', () => {
    const types = ['contains', 'copies', 'derives', 'satisfies', 'verifies', 'refines', 'traces'];
    const d = parse('  element a {\n  }\n  element b {\n  }\n' + types.map(t => '  a - ' + t + ' -> b').join('\n') + '\n  a <- copies - b\n  a-traces->b');
    expect(d.relationships.map(r => r.type)).toEqual([...types, 'copies', 'traces']);
    expect(d.relationships[7]).toEqual({ from: 'b', to: 'a', type: 'copies' });
    expect(d.relationships[8]).toEqual({ from: 'a', to: 'b', type: 'traces' });
  });

  it('reads the direction', () => {
    for (const dir of ['TB', 'BT', 'LR', 'RL']) expect(parse('  direction ' + dir + '\n  element a {\n  }').direction).toBe(dir);
  });

  it('reads style, classDef, class and :::, on the definition and after it', () => {
    const d = parse([
      '  requirement r:::important {', '  }', '  element e:::one,two {', '  }', '  element f {', '  }', '  f:::three',
      '  classDef important fill:#f96,stroke:#333,stroke-width:4px', '  classDef one,two color:blue', '  class r,e extra',
      '  style f fill:#f9f,stroke:#333, color: green',
    ].join('\n'));
    expect(d.nodes.get('r')!.classes).toEqual(['important', 'extra']);
    expect(d.nodes.get('e')!.classes).toEqual(['one', 'two', 'extra']);
    expect(d.nodes.get('f')!.classes).toEqual(['three']);
    expect(d.classDefs.get('important')).toEqual({ fill: '#ff9966', stroke: '#333333', strokeWidth: 4 });
    expect(d.classDefs.get('two')).toEqual({ color: '#0000ff' });
    expect(d.nodes.get('f')!.style).toEqual({ fill: '#ff99ff', stroke: '#333333', color: '#008000' });
  });

  it('ignores accessibility lines and comments, and keeps the first of a name defined twice as one kind', () => {
    const d = parse('  accTitle: My title\n  accDescr: My description\n  accDescr {\n    over lines\n  }\n  %% a comment\n  # another\n  element a {\n    type: one\n  }\n  element a {\n    type: two\n  }');
    expect([...d.nodes.values()].map(n => n.fields)).toEqual([[['Type', 'one']]]);
    // In any case, as Mermaid's lexer reads them
    expect(parse('  ACCTITLE: Example\n  AccDescr: More\n  ACCDESCR {\n    over lines\n  }\n  element a {\n  }').nodes.size).toBe(1);
  });

  it('keeps a requirement and an element of the same name apart, as Mermaid does, the name meaning the requirement', () => {
    const d = parse('  element Pump {\n    type: part\n  }\n  requirement Pump {\n    id: 1\n  }\n  element Motor {\n  }\n  Motor - satisfies -> Pump\n  style Pump fill:#ff0000\n  class Pump hot');
    const pumps = [...d.nodes.values()].filter(n => n.name === 'Pump');
    expect(pumps.map(n => n.type)).toEqual(['Element', 'Requirement']);
    const [element, requirement] = pumps;
    expect(requirement).toMatchObject({ style: { fill: '#ff0000' }, classes: ['hot'] });
    expect(element).toMatchObject({ style: {}, classes: [] });
    expect(d.nodes.get(d.relationships[0].to)).toBe(requirement);
    const s = scene('  element Pump {\n    type: part\n  }\n  requirement Pump {\n    id: 1\n  }');
    expect(boxes(s.shapes)).toHaveLength(2);
  });

  it('keeps a field\'s first value where it is given twice, as Mermaid does', () => {
    expect(parse('  requirement r {\n    id: 1\n    id: 2\n    risk: low\n    risk: high\n  }').nodes.get('r')!.fields).toEqual([['ID', '1'], ['Risk', 'Low']]);
  });

  it('reads a quoted value over several lines, keeping its line breaks', () => {
    const d = parse('  requirement r {\n    text: "first line\n    second, with %% in it"\n    risk: high\n  }\n  element e {\n  }');
    expect(d.nodes.get('r')!.fields).toEqual([['Text', 'first line\nsecond, with %% in it'], ['Risk', 'High']]);
    expect(error('  requirement r {\n    text: "never closed\n  }')).toMatch(/line 3/);
  });

  it('reads %% and # comments where Mermaid\'s lexer does, keeping them as text in an unquoted value', () => {
    const d = parse('  direction LR %% across\n  requirement r { %% the first\n    risk: high # critical\n    verifymethod: test%%x\n    text: "quoted # not %% a comment" %% after it\n  } %% safety requirement\n  element e { # c\n    type: plain # kept\n    docref: a %% kept too\n  } # done\n  e - satisfies -> r %% implementation\n  r <- traces - e # why\n  e - copies -> "r" # quoted');
    expect(d.direction).toBe('LR');
    expect(d.nodes.get('r')!.fields).toEqual([['Text', 'quoted # not %% a comment'], ['Risk', 'High'], ['Verification', 'Test']]);
    expect(d.nodes.get('e')!.fields).toEqual([['Type', 'plain # kept'], ['Doc Ref', 'a %% kept too']]);
    expect(d.relationships).toEqual([{ from: 'e', to: 'r', type: 'satisfies' }, { from: 'e', to: 'r', type: 'traces' }, { from: 'e', to: 'r', type: 'copies' }]);
    // A comment right after a closing quote; none looked for inside quotes
    expect(parse('  element A {\n  }\n  element B {\n  }\n  A - traces -> "B"# rationale').relationships).toEqual([{ from: 'A', to: 'B', type: 'traces' }]);
    expect(parse('  requirement "Report figure {#fig-signal}" {\n    id: 1\n  }').nodes.get('Report figure {#fig-signal}')!.label).toBe('Report figure {#fig-signal}');
    // A name with a # in it is still one
    expect(parse('  element "issue #5" {\n  }\n  element issue #5 b {\n  }\n  issue #5 b - traces -> "issue #5"').relationships).toEqual([{ from: 'issue #5 b', to: 'issue #5', type: 'traces' }]);
  });

  it('styles and classes a quoted name with a comma in it', () => {
    const d = parse('  element "Gateway, primary" {\n  }\n  element b {\n  }\n  style "Gateway, primary",b fill:#ff0000\n  class b,"Gateway, primary" hot');
    expect(d.nodes.get('Gateway, primary')).toMatchObject({ style: { fill: '#ff0000' }, classes: ['hot'] });
    expect(d.nodes.get('b')).toMatchObject({ style: { fill: '#ff0000' }, classes: ['hot'] });
  });

  it('drops only markdown\'s emphasis delimiters, not underscores or stars inside words', () => {
    const label = (name: string) => parse('  element "' + name + '" {\n  }').nodes.get(name)!.label;
    expect(label('REQ__001__B')).toBe('REQ__001__B');
    expect(label('snake_case_name')).toBe('snake_case_name');
    expect(label('__test_req__')).toBe('test_req');
    expect(label('*italic* and **bold** and _it_')).toBe('italic and bold and it');
    expect(label('a * b * c')).toBe('a * b * c');
    expect(label('x**y**z')).toBe('xyz');
    expect(label('Maximum **_20 psi_**.')).toBe('Maximum 20 psi.');
    expect(label('***both*** and _**both**_')).toBe('both and both');
    expect(label('Monitor **and *log*** every event.')).toBe('Monitor and log every event.');
    expect(label('*a **b** c*')).toBe('a b c');
    expect(label('*foo**bar**baz*')).toBe('foobarbaz');
    expect(label('*foo**bar*')).toBe('foo**bar');
    // An escaped star or underscore is the character itself, as in markdown
    expect(label('\\*literal\\*')).toBe('*literal*');
    expect(label('a \\_b\\_ *c*')).toBe('a _b_ c');
  });

  it('refuses a % in a style, classDef or class line, as Mermaid does', () => {
    expect(error('  element A {\n  }\n  style A fill:red %% rationale')).toMatch(/line 4/);
    expect(error('  element A {\n  }\n  classDef c fill:red %% why')).toMatch(/line 4/);
    expect(error('  element A {\n  }\n  class A c %% why')).toMatch(/line 4/);
  });

  it('says which line is wrong', () => {
    expect(error('  requirement r {\n    risk: severe\n  }')).toMatch(/line 3/);
    expect(error('  requirement r {\n    verifymethod: guess\n  }')).toMatch(/line 3/);
    expect(error('  requirement r {\n    docref: x\n  }')).toMatch(/line 3/);
    expect(error('  element e {\n    risk: high\n  }')).toMatch(/line 3/);
    expect(error('  element e {\n    type:\n  }')).toMatch(/line 3/);
    expect(error('  element e {\n    type: x')).toMatch(/no }.*line 2/);
    expect(error('  element e')).toMatch(/line 2/);
    expect(error('  element e {\n  }\n  e - likes -> e')).toMatch(/line 4/);
    expect(error('  element e {\n  }\n  e - traces -> nobody')).toMatch(/nobody.*line 4/);
    expect(error('  element e {\n  }\n  bogus')).toMatch(/line 4/);
    expect(error('  element "e {\n  }')).toMatch(/line 2/);
  });

  it('never throws but a MermaidError, on any text', () => {
    const parts = ['a', ' b', '"q x"', ' - ', '->', '<-', ' traces ', ' contains ', '{', '}', '\n', ':::', 'c', ',', 'requirement ', 'element ', 'id: ', 'risk: high', 'type: x', 'style ', 'class ', 'classDef ', 'fill:#f00', '%%', '#', '"', 'direction LR', '__', '**'];
    fc.assert(fc.property(fc.array(fc.constantFrom(...parts), { maxLength: 30 }), arr => {
      const r = renderMermaid('requirementDiagram\n' + arr.join(''));
      if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
    }), { numRuns: 400 });
    fc.assert(fc.property(fc.string({ maxLength: 120 }), s => {
      const r = renderMermaid('requirementDiagram\n' + s);
      if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
    }), { numRuns: 300 });
  });

  it('refuses more requirements and elements, or relationships, than it lays out on each keystroke', () => {
    const many = Array.from({ length: MAX_REQUIREMENTS + 1 }, (_, i) => '  element e' + i + ' {\n  }').join('\n');
    expect(error(many)).toMatch(/Too many requirements/);
    const defs = Array.from({ length: 20 }, (_, i) => '  element e' + i + ' {\n  }').join('\n');
    const rels = Array.from({ length: MAX_EDGES + 1 }, (_, i) => '  e' + (i % 20) + ' - traces -> e' + (i % 7)).join('\n');
    expect(error(defs + '\n' + rels)).toMatch(/Too many relationships/);
  });

  it('reads a long line of spaces between words in time linear in it', () => {
    const spaces = ' '.repeat(45_000);
    const t = performance.now();
    for (const line of [
      'a' + spaces + 'x', 'a' + spaces + ':::', 'requirement a' + spaces + 'b', 'style a' + spaces,
      'requirement a:::' + spaces, 'requirement a:::' + spaces + 'b', 'requirement a:::b' + spaces + '{ {', 'requirement a' + spaces + '<{',
      'requirement r {\n    risk: h' + spaces + 'x\n  }', 'element e {\n  }' + spaces + 'x',
    ]) expect(error('  ' + line)).toMatch(/line [23]/);
    const styled = parse('  element Pump {\n  }\n  style Pump' + spaces + 'fill:#ff6666' + spaces + ';' + spaces);
    expect(styled.nodes.get('Pump')!.style.fill).toBe('#ff6666');
    expect(performance.now() - t).toBeLessThan(500);
  });

  it('reads long runs of emphasis openers and of styles in time linear in them', () => {
    const t = performance.now();
    const d = parse('  requirement r {\n    text: "' + '*x '.repeat(16_000) + '"\n  }\n  style r ' + 'fill:red,'.repeat(5_000) + 'fill:blue');
    expect(d.nodes.get('r')!.fields[0][1]).toStartWith('*x *x');
    expect(d.nodes.get('r')!.style.fill).toBe('#0000ff');
    expect(performance.now() - t).toBeLessThan(100);
  });
});

describe('requirement diagrams: drawing', () => {
  it('draws a box with its «type», its name in bold, a divider, then its fields, left-aligned', () => {
    const s = scene(FULL);
    const b = boxOf(s.shapes, 'test_req');
    const type = textOf(s.shapes, '«Requirement»'), name = textOf(s.shapes, 'test_req');
    expect(type.anchor).toBe('middle');
    expect(name.bold).toBe(true);
    expect(Math.abs(name.x - (b.x + b.w / 2))).toBeLessThan(0.5);
    expect(type.y).toBeLessThan(name.y);
    const fields = ['ID: 1', 'Text: the test text.', 'Risk: High', 'Verification: Test'].map(l => textOf(s.shapes, l));
    for (const f of fields) {
      expect(f.anchor).toBe('start');
      expect(f.x).toBeCloseTo(b.x + R.padX, 1);
      expect(f.y).toBeGreaterThan(name.y);
    }
    expect(fields.map(f => f.y)).toEqual([...fields.map(f => f.y)].sort((p, q) => p - q));
    const divider = s.shapes.find((x): x is Line => x.kind === 'line' && Math.abs(x.x1 - b.x) < 0.5 && Math.abs(x.x2 - (b.x + b.w)) < 0.5)!;
    expect(divider.y1).toBeGreaterThan(name.y);
    expect(divider.y1).toBeLessThan(fields[0].y);
    expect(textOf(s.shapes, '«Element»')).toBeDefined();
    expect(textOf(s.shapes, 'Type: simulation')).toBeDefined();
  });

  it('draws no divider in a box with no fields, and keeps every text inside its box', () => {
    const s = scene('  element bare {\n  }\n  requirement r {\n    text: a requirement whose text is long enough that it has to wrap onto more than one line\n  }');
    const b = boxOf(s.shapes, 'bare');
    expect(s.shapes.some(x => x.kind === 'line' && x.y1 > b.y && x.y1 < b.y + b.h && x.x1 >= b.x - 0.5 && x.x2 <= b.x + b.w + 0.5)).toBe(false);
    const r = boxOf(s.shapes, 'r');
    const text = s.shapes.find((x): x is Text => x.kind === 'text' && x.lines[0].startsWith('Text: '))!;
    expect(text.lines.length).toBeGreaterThan(1);
    expect(text.y + text.lines.length * text.lineHeight / 2).toBeLessThanOrEqual(r.y + r.h);
    expect(r.w).toBeLessThanOrEqual(R.wrapWidth + 2 * R.padX + 1);
  });

  it('draws contains solid, with a crossed circle at the containing end, and the others dashed, with an arrow at the target', () => {
    const s = scene('  element a {\n  }\n  element b {\n  }\n  element c {\n  }\n  a - contains -> b\n  b - derives -> c');
    const a = boxOf(s.shapes, 'a'), b = boxOf(s.shapes, 'b'), c = boxOf(s.shapes, 'c');
    const [contains, derives] = edges(s.shapes);
    expect(contains.paint.dash).toBeUndefined();
    expect(derives.paint.dash).toEqual(R.dashed);
    // The crossed circle by a, touching its box
    const circle = s.shapes.find((x): x is Ellipse => x.kind === 'ellipse')!;
    expect(circle.rx).toBe(R.containsRadius);
    expect(circle.cy - circle.ry).toBeGreaterThanOrEqual(a.y + a.h - 0.5);
    expect(circle.cy - circle.ry).toBeLessThan(a.y + a.h + 2);
    const cross = s.shapes.filter((x): x is Line => x.kind === 'line' && Math.hypot((x.x1 + x.x2) / 2 - circle.cx, (x.y1 + x.y2) / 2 - circle.cy) < 0.5);
    expect(cross).toHaveLength(2);
    // The arrow's tip on c's top
    const [, end] = ends(derives);
    expect(inside(end, c, 12)).toBe(true);
    const tip = s.shapes.filter((x): x is Line => x.kind === 'line' && Math.abs(x.y2 - c.y) < 0.5);
    expect(tip).toHaveLength(2);
    expect(b.y).toBeGreaterThan(a.y);
    expect(c.y).toBeGreaterThan(b.y);
    // Labels on the line, on white
    for (const l of ['«contains»', '«derives»']) {
      const t = textOf(s.shapes, l);
      expect(s.shapes.some(x => x.kind === 'rect' && x.paint.fill === R.labelFill && t.x > x.x && t.x < x.x + x.w && t.y > x.y && t.y < x.y + x.h)).toBe(true);
    }
  });

  it('makes a box wide enough across the ranks that its ends\' marks stay apart', () => {
    const others = ['b', 'c', 'd', 'e'];
    for (const dir of ['TB', 'LR']) {
      const s = scene('  direction ' + dir + '\n  requirement a {\n  }\n' + others.map(o => '  element ' + o + ' {\n  }\n  a - contains -> ' + o).join('\n'));
      const circles = s.shapes.filter((x): x is Ellipse => x.kind === 'ellipse');
      expect(circles).toHaveLength(4);
      for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++) {
        expect(Math.hypot(circles[i].cx - circles[j].cx, circles[i].cy - circles[j].cy)).toBeGreaterThanOrEqual(2 * R.containsRadius + 2);
      }
      // Still inside the box's face
      const a = boxOf(s.shapes, 'a');
      for (const c of circles) expect(dir === 'TB' ? c.cx > a.x && c.cx < a.x + a.w : c.cy > a.y && c.cy < a.y + a.h).toBe(true);
    }
  });

  it('lays out a relationship from its source to its target, down, across for LR, and reversed for BT and RL', () => {
    const src = '  element a {\n  }\n  element b {\n  }\n  a - traces -> b';
    const at = (dir: string) => { const s = scene('  direction ' + dir + '\n' + src); return [boxOf(s.shapes, 'a'), boxOf(s.shapes, 'b')]; };
    let [a, b] = at('TB'); expect(b.y).toBeGreaterThan(a.y + a.h);
    [a, b] = at('BT'); expect(a.y).toBeGreaterThan(b.y + b.h);
    [a, b] = at('LR'); expect(b.x).toBeGreaterThan(a.x + a.w);
    [a, b] = at('RL'); expect(a.x).toBeGreaterThan(b.x + b.w);
    // `<-` points the same relationship the other way
    const s = scene('  element a {\n  }\n  element b {\n  }\n  a <- traces - b');
    expect(boxOf(s.shapes, 'a').y).toBeGreaterThan(boxOf(s.shapes, 'b').y);
  });

  it('colors a box by the default class, then its own, then its style', () => {
    const s = scene('  element a {\n  }\n  element b:::hot {\n  }\n  element c:::hot {\n  }\n  classDef default fill:#eeeeee\n  classDef hot fill:#ff0000,color:#ffffff\n  style c fill:#00ff00,stroke:#123456');
    expect(boxOf(s.shapes, 'a').paint.fill).toBe('#eeeeee');
    expect(boxOf(s.shapes, 'b').paint.fill).toBe('#ff0000');
    expect(textOf(s.shapes, 'b').color).toBe('#ffffff');
    expect(boxOf(s.shapes, 'c').paint).toMatchObject({ fill: '#00ff00', stroke: '#123456' });
  });

  it('sets the whole box in bold for a bold style, its «type» too, as Mermaid does', () => {
    const s = scene('  requirement r:::important {\n    id: 1\n  }\n  classDef important font-weight:bold');
    for (const l of ['«Requirement»', 'r', 'ID: 1']) expect(textOf(s.shapes, l).bold).toBe(true);
  });

  it('draws a relationship of a box to itself as a loop beside it', () => {
    const s = scene('  element a {\n  }\n  a - refines -> a');
    const b = boxOf(s.shapes, 'a');
    const [loop] = edges(s.shapes);
    const [p, q] = ends(loop);
    expect(inside(p, b, 1)).toBe(true);
    expect(textOf(s.shapes, '«refines»').x).toBeGreaterThan(b.x + b.w);
    expect(q).toBeDefined();
  });

  it('keeps boxes and labels apart and inside the picture, and draws alike each time', () => {
    const src = [
      '  requirement test_req {', '  id: 1', '  text: the test text.', '  risk: high', '  verifymethod: test', '  }',
      '  functionalRequirement test_req2 {', '  id: 1.1', '  text: the second test text.', '  risk: low', '  verifymethod: inspection', '  }',
      '  performanceRequirement test_req3 {', '  id: 1.2', '  }', '  element test_entity {', '  type: simulation', '  }',
      '  element test_entity2 {', '  type: word doc', '  docRef: reqs/test_entity', '  }',
      '  test_entity - satisfies -> test_req2', '  test_req - traces -> test_req2', '  test_req - contains -> test_req3', '  test_req <- copies - test_entity2',
    ].join('\n');
    for (const dir of ['TB', 'LR']) {
      const s = scene('  direction ' + dir + '\n' + src);
      const rects = boxes(s.shapes);
      expect(rects).toHaveLength(5);
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        expect(Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1).toBe(false);
      }
      for (const r of rects) {
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(s.width);
        expect(r.y + r.h).toBeLessThanOrEqual(s.height);
      }
      for (const l of ['«satisfies»', '«traces»', '«contains»', '«copies»']) {
        const t = textOf(s.shapes, l);
        expect(rects.some(r => t.x > r.x && t.x < r.x + r.w && t.y > r.y && t.y < r.y + r.h)).toBe(false);
      }
    }
    expect(JSON.stringify(scene(src))).toBe(JSON.stringify(scene(src)));
  });
});

describe('requirement diagrams: export', () => {
  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nrequirementDiagram\n' + FULL + '\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });

  it('gives the picture its kind as alt text', () => {
    const r = renderMermaid('requirementDiagram\n' + FULL);
    expect(r.ok && r.diagram.kind).toBe('requirement diagram');
  });
});
