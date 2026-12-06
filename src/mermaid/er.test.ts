import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MAX_EDGES } from './common';
import { MAX_ENTITIES, parseErDiagram, type ErDiagram } from './er-parse';
import { renderErDiagram } from './er-render';
import { renderMermaid } from './index';
import type { Shape } from './scene';
import { THEME } from './theme';

const E = THEME.er;
const parse = (body: string): ErDiagram => parseErDiagram('erDiagram\n' + body);
const scene = (body: string) => renderErDiagram(parse(body));
const texts = (shapes: Shape[]) => shapes.flatMap(s => s.kind === 'text' ? s.lines : []);
const error = (body: string) => { const r = renderMermaid('erDiagram\n' + body); return r.ok ? '' : r.error; };
type Rect = Extract<Shape, { kind: 'rect' }>;
type Text = Extract<Shape, { kind: 'text' }>;
/** Entities' outlines: the rects drawn in the box's stroke with no fill of their own */
const outlines = (shapes: Shape[]) => shapes.filter((s): s is Rect => s.kind === 'rect' && s.paint.stroke === E.boxStroke && s.paint.fill === 'none');
const textOf = (shapes: Shape[], line: string) => shapes.find((s): s is Text => s.kind === 'text' && s.lines.includes(line))!;
/** The outline of the entity whose text has `name` */
const boxOf = (shapes: Shape[], name: string): Rect => {
  const t = textOf(shapes, name);
  return outlines(shapes).find(b => t.x >= b.x && t.x <= b.x + b.w && t.y > b.y && t.y < b.y + b.h)!;
};
const card = (body: string) => { const r = parse(body).relationships[0]; return [r.fromCardinality, r.toCardinality, r.identifying]; };

describe('entity relationship diagrams: reading', () => {
  it('reads entities alone, with attribute blocks and from relationships, in the order first named', () => {
    const d = parse('  ISLAND\n  CUSTOMER ||--o{ ORDER : places\n  ORDER {\n    int orderNumber\n    string deliveryAddress\n  }\n  MAINLAND');
    expect([...d.entities.keys()]).toEqual(['ISLAND', 'CUSTOMER', 'ORDER', 'MAINLAND']);
    expect(d.entities.get('ORDER')!.attributes.map(a => a.type + ' ' + a.name)).toEqual(['int orderNumber', 'string deliveryAddress']);
    expect(d.relationships).toEqual([{ from: 'CUSTOMER', to: 'ORDER', fromCardinality: 'only-one', toCardinality: 'zero-or-more', identifying: true, label: 'places' }]);
  });

  it('reads attributes\' keys, several to one, and comments', () => {
    const d = parse('  PERSON {\n    string driversLicense PK "The license #"\n    string(99) firstName "Only 99 characters are allowed"\n    string phone UK\n    string carReg PK, FK\n    int id PK,FK,UK "all three"\n  }');
    expect(d.entities.get('PERSON')!.attributes).toEqual([
      { type: 'string', name: 'driversLicense', keys: ['PK'], comment: 'The license #' },
      { type: 'string(99)', name: 'firstName', keys: [], comment: 'Only 99 characters are allowed' },
      { type: 'string', name: 'phone', keys: ['UK'], comment: '' },
      { type: 'string', name: 'carReg', keys: ['PK', 'FK'], comment: '' },
      { type: 'int', name: 'id', keys: ['PK', 'FK', 'UK'], comment: 'all three' },
    ]);
  });

  it('reads the attribute types and names the grammar allows', () => {
    const d = parse('  BOOK {\n    string[] parts\n    string? middleName\n    public.geometry(point,4326) location\n    string author-ref[name](1)\n    string *title\n    List~int~ ids\n    Map~K, V~ lookup\n    string `geo.accuracy` PK "the comment"\n    `my.type` address\n    string pk_id\n  }');
    expect(d.entities.get('BOOK')!.attributes.map(a => [a.type, a.name])).toEqual([
      ['string[]', 'parts'], ['string?', 'middleName'], ['public.geometry(point,4326)', 'location'], ['string', 'author-ref[name](1)'],
      ['string', '*title'], ['List<int>', 'ids'], ['Map<K, V>', 'lookup'], ['string', 'geo.accuracy'], ['my.type', 'address'], ['string', 'pk_id'],
    ]);
  });

  it('reads blocks on one line, empty, split over several, and right after the name', () => {
    const d = parse('  A{string x string y}\n  B {}\n  C{\n}\n  A {\n  int z\n  }\n  D         {}');
    expect(d.entities.get('A')!.attributes.map(a => a.name)).toEqual(['x', 'y', 'z']);
    expect(d.entities.get('B')!.attributes).toEqual([]);
    expect([...d.entities.keys()]).toEqual(['A', 'B', 'C', 'D']);
  });

  it('reads aliases, quoted or not, before or after the entity\'s relationships', () => {
    const d = parse('  p[Person] {\n    string firstName\n  }\n  a["Customer Account"]\n  p ||--o| a : has\n  x ||--|| y : r\n  y["Why"]\n  y["Not this one"]');
    expect(d.entities.get('p')!.label).toBe('Person');
    expect(d.entities.get('a')!.label).toBe('Customer Account');
    expect(d.entities.get('y')!.label).toBe('Why');
    expect(d.entities.get('x')!.label).toBe('x');
  });

  it('reads every cardinality written as symbols, at either end', () => {
    expect(card('A |o--o| B : r')).toEqual(['zero-or-one', 'zero-or-one', true]);
    expect(card('A ||--|| B : r')).toEqual(['only-one', 'only-one', true]);
    expect(card('A }o..o{ B : r')).toEqual(['zero-or-more', 'zero-or-more', false]);
    expect(card('A }|..|{ B : r')).toEqual(['one-or-more', 'one-or-more', false]);
    expect(card('PERSON o{--|| HOUSE : has')).toEqual(['zero-or-more', 'only-one', true]);
    expect(card('A |{--o| B : r')).toEqual(['one-or-more', 'zero-or-one', true]);
    expect(card('PROJECT u--o{ TEAM_MEMBER : "parent"')).toEqual(['md-parent', 'zero-or-more', true]);
    expect(card('id1||--||id2 : label')).toEqual(['only-one', 'only-one', true]);
  });

  it('reads every cardinality and identification written as words', () => {
    expect(card('A one or zero to many B : has')).toEqual(['zero-or-one', 'zero-or-more', true]);
    expect(card('A one or many optionally to zero or one B : has')).toEqual(['one-or-more', 'zero-or-one', false]);
    expect(card('A zero or more to zero or many B : has')).toEqual(['zero-or-more', 'zero-or-more', true]);
    expect(card('A many(0) to many(1) B : has')).toEqual(['zero-or-more', 'one-or-more', true]);
    expect(card('A many optionally to one B : has')).toEqual(['zero-or-more', 'only-one', false]);
    expect(card('A only one optionally to 1+ B : has')).toEqual(['only-one', 'one-or-more', false]);
    expect(card('A 0+ optionally to 1 B : has')).toEqual(['zero-or-more', 'only-one', false]);
    expect(card('A one or more to only one B : has')).toEqual(['one-or-more', 'only-one', true]);
    expect(card('CAR 1 to zero or more NAMED-DRIVER : allows')).toEqual(['only-one', 'zero-or-more', true]);
    expect(card('A ONE OR MORE TO ONLY ONE B : has')).toEqual(['one-or-more', 'only-one', true]);
  });

  it('reads the two other non-identifying strokes and a 1 next to the stroke', () => {
    expect(card('CUSTOMER 1--one or more DELIVERY-ADDRESS : has')).toEqual(['only-one', 'one-or-more', true]);
    expect(card('CUSTOMER 1..one or more DELIVERY-ADDRESS : has')).toEqual(['only-one', 'one-or-more', false]);
    expect(card('CUSTOMER 1.-one or more DELIVERY-ADDRESS : has')).toEqual(['only-one', 'one-or-more', false]);
    expect(card('CUSTOMER 1-.one or more DELIVERY-ADDRESS : has')).toEqual(['only-one', 'one-or-more', false]);
  });

  it('reads numbers, decimals and u as entity names', () => {
    expect(parse('  a many to 1 1: label').relationships[0]).toMatchObject({ from: 'a', to: '1', toCardinality: 'only-one' });
    expect(parse('  a many to 1 12: label').relationships[0]).toMatchObject({ to: '12' });
    expect([...parse('  CUSTOMER }|..|{ DELIVERY-ADDRESS : has\n  1\n  u\n  2.5\n  u ||--|| v : connects\n  1.5 ||--|| 2 : x').entities.keys()])
      .toEqual(['CUSTOMER', 'DELIVERY-ADDRESS', '1', 'u', '2.5', 'v', '1.5', '2']);
    expect(parse('  u {\n  string name\n  }').entities.get('u')!.attributes).toHaveLength(1);
  });

  it('reads quoted names with spaces and unicode, and markdown in them as plain text', () => {
    const d = parse('  "This ❤ Unicode"\n  "This **is** _Markdown_"\n  "name with space" ||--|{ "Blo&rf" : "insured for"\n  DUCK-BILLED_PLATYPUS\n  _under');
    expect([...d.entities.values()].map(e => e.label)).toEqual(['This ❤ Unicode', 'This is Markdown', 'name with space', 'Blo&rf', 'DUCK-BILLED_PLATYPUS', '_under']);
    expect(d.relationships[0].label).toBe('insured for');
  });

  it('reads labels quoted, empty, bare, and of several words', () => {
    expect(parse('  A ||--|{ B : ""').relationships[0].label).toBe('');
    expect(parse('  A ||--|{ B : "places"').relationships[0].label).toBe('places');
    expect(parse('  A ||--|{ B : places').relationships[0].label).toBe('places');
    expect(parse('  A ||--|{ B : places many orders').relationships[0].label).toBe('places many orders');
    expect(parse('  A ||--|{ B : "a <br> b"').relationships[0].label).toBe('a \n b');
  });

  it('reads names that start with a keyword as names', () => {
    const d = parse('  TOKEN ||--o{ TOY : has\n  CLASSROOM\n  ONE_TIME_CODE\n  MANYTHING\n  ENDPOINT\n  STYLESHEET');
    expect([...d.entities.keys()]).toEqual(['TOKEN', 'TOY', 'CLASSROOM', 'ONE_TIME_CODE', 'MANYTHING', 'ENDPOINT', 'STYLESHEET']);
  });

  it('reads several statements on a line, and one on the header\'s line', () => {
    expect([...parse('  ISLAND MAINLAND').entities.keys()]).toEqual(['ISLAND', 'MAINLAND']);
    expect(parseErDiagram('erDiagram CUSTOMER ||--o{ ORDER : places').relationships).toHaveLength(1);
  });

  it('reads the direction, and the style, classDef, class and ::: statements', () => {
    const d = parse([
      '  direction LR',
      '  CAR:::someclass {\n    string make\n  }',
      '  HOUSE:::a,b',
      '  p[Person]:::c',
      '  PERSON:::foo ||--|| CAR : owns',
      '  PERSON o{--|| SHED:::bar : has',
      '  X:::foo ||--|| Y:::bar : r',
      '  GARAGE:::foo {}',
      '  class GARAGE,SHED x,y',
      '  classDef someclass fill:#f96',
      '  classDef foo,bar stroke:#f00;',
      '  style CAR fill:#f9f,stroke:#333,stroke-width:4px',
      '  style X,Y color:#fff,stroke-dasharray: 5 5',
    ].join('\n'));
    expect(d.direction).toBe('LR');
    const cls = (id: string) => d.entities.get(id)!.classes;
    expect(cls('CAR')).toEqual(['someclass']);
    expect(cls('HOUSE')).toEqual(['a', 'b']);
    expect(cls('p')).toEqual(['c']);
    expect(d.entities.get('p')!.label).toBe('Person');
    expect(cls('PERSON')).toEqual(['foo']);
    expect(cls('SHED')).toEqual(['bar', 'x', 'y']);
    expect(cls('X')).toEqual(['foo']);
    expect(cls('Y')).toEqual(['bar']);
    expect(cls('GARAGE')).toEqual(['foo', 'x', 'y']);
    expect(d.classDefs.get('someclass')).toEqual({ fill: '#ff9966' });
    expect(d.classDefs.get('bar')).toEqual({ stroke: '#ff0000' });
    expect(d.entities.get('CAR')!.style).toEqual({ fill: '#ff99ff', stroke: '#333333', strokeWidth: 4 });
    expect(d.entities.get('Y')!.style).toEqual({ color: '#ffffff', dash: [5, 5] });
    expect(parse('  direction bt\n  A').direction).toBe('BT');
  });

  it('reads subgraphs: their ids and titles, nesting, members and relationships to them', () => {
    const d = parse([
      '  subgraph title1',
      '    CUSTOMER',
      '  end',
      '  subgraph "Customer Domain"',
      '    CAR ||--o{ NAMED-DRIVER : allows',
      '    subgraph id1 [title 1]',
      '      direction RL',
      '      PERSON',
      '    end',
      '  end',
      '  subgraph empty',
      '  end',
      '  CUSTOMER ||--|| ORDER : places',
      '  title1 ||--|| id1 : links',
    ].join('\n'));
    expect([...d.subgraphs.values()]).toMatchObject([
      { id: 'title1', title: 'title1' },
      { id: 'Customer Domain', title: 'Customer Domain' },
      { id: 'id1', title: 'title 1', parent: 'Customer Domain' },
      { id: 'empty', title: 'empty' },
    ]);
    expect(d.direction).toBe('TB');
    const sub = (id: string) => d.entities.get(id)!.subgraph;
    expect([sub('CUSTOMER'), sub('CAR'), sub('NAMED-DRIVER'), sub('PERSON'), sub('ORDER')]).toEqual(['title1', 'Customer Domain', 'Customer Domain', 'id1', undefined]);
    expect(d.entities.has('title1')).toBe(false);
    expect(d.relationships[2]).toMatchObject({ from: 'title1', to: 'id1' });
  });

  it('puts an entity named in two subgraphs in the first to close', () => {
    const d = parse('  subgraph outer\n    A\n    subgraph inner\n      A\n      B\n    end\n  end\n  subgraph other\n    B\n  end');
    expect(d.entities.get('A')!.subgraph).toBe('inner');
    expect(d.entities.get('B')!.subgraph).toBe('inner');
  });

  it('ignores accessibility lines and comments', () => {
    const d = parse('  accTitle: My title\n  accDescr: My description\n  accDescr {\n    over\n    lines\n  }\n  %% a comment\n  A ||--o{ B : has %% after\n  %%{init: {"theme": "dark"}}%%');
    expect([...d.entities.keys()]).toEqual(['A', 'B']);
    expect(d.relationships[0].label).toBe('has');
  });

  it('says what it can\'t read, and on which line', () => {
    expect(error('  A ||--o{ B')).toMatch(/line 2/);
    expect(error('  A\n  B ||--o{')).toMatch(/line 3/);
    expect(error('  A {\n    string\n  }')).toMatch(/line 3/);
    expect(error('  A {\n    string x')).toMatch(/no }.*line 2/);
    expect(error('  subgraph s\n  A')).toMatch(/no end.*line 2/);
    expect(error('  A\n  end')).toMatch(/line 3/);
    expect(error('  ""')).toMatch(/line 2/);
    expect(error('  Blo@rf')).toMatch(/line 2/);
    expect(error('  A ||--o{ B : x\n  A ==> B')).toMatch(/line 3/);
    expect(error('  A {\n    0bad name\n  }')).toMatch(/line 3/);
  });

  it('reads a ] inside a quoted alias or subgraph title as text', () => {
    const d = parse('  A["Customer [North]"]\n  subgraph s ["Region [EU]"]\n    B\n  end');
    expect(d.entities.get('A')!.label).toBe('Customer [North]');
    expect(d.subgraphs.get('s')!.title).toBe('Region [EU]');
    expect(renderMermaid('erDiagram\n  A["Customer [North]"]').ok).toBe(true);
  });

  it('reads style and classDef names with spaces around their commas', () => {
    const d = parse('  A\n  B\n  style A, B fill:red\n  classDef hot , cold stroke:#00f');
    expect(d.entities.get('A')!.style).toEqual({ fill: '#ff0000' });
    expect(d.entities.get('B')!.style).toEqual({ fill: '#ff0000' });
    expect(d.classDefs.get('hot')).toEqual({ stroke: '#0000ff' });
    expect(d.classDefs.get('cold')).toEqual({ stroke: '#0000ff' });
  });

  it('merges a classDef defined twice, the later properties winning', () => {
    const d = parse('  A:::hot\n  classDef hot fill:#f00,stroke:#00f\n  classDef hot fill:#0f0,color:#fff');
    expect(d.classDefs.get('hot')).toEqual({ fill: '#00ff00', stroke: '#0000ff', color: '#ffffff' });
  });

  it('ends a quoted label at its closing quote, and reads on after it', () => {
    const d = parse('  subgraph g\n    A ||--|| B : "has" end\n  C');
    expect(d.relationships[0].label).toBe('has');
    expect(d.entities.get('C')!.subgraph).toBeUndefined();
    expect(d.entities.get('B')!.subgraph).toBe('g');
    expect([...parse('  A ||--|| B : "has" C').entities.keys()]).toEqual(['A', 'B', 'C']);
  });

  it('counts a subgraph named in a relationship once toward the limit, before or after it is defined', () => {
    const many = Array.from({ length: MAX_ENTITIES - 1 }, (_, i) => '  E' + i).join('\n');
    expect(error(many + '\n  subgraph s\n  end\n  E0 ||--|| s : r')).toBe('');
    expect(error(many + '\n  E0 ||--|| s : r\n  subgraph s\n  end')).toBe('');
    expect(error(many + '\n  E' + (MAX_ENTITIES - 1) + '\n  subgraph s\n  end')).toMatch(/Too many entities/);
  });

  it('styles a subgraph by a ::: class written on its name', () => {
    const d = parse('  subgraph g\n    A\n  end\n  g:::hot\n  subgraph h\n    B\n  end\n  class h hot\n  classDef hot fill:#f00');
    expect(d.subgraphs.get('g')!.classes).toEqual(['hot']);
    expect(d.subgraphs.get('h')!.classes).toEqual(['hot']);
    const s = renderErDiagram(d);
    expect(s.shapes.filter(x => x.kind === 'rect' && x.paint.fill === '#ff0000' && x.paint.stroke === E.clusterStroke)).toHaveLength(2);
  });

  it('refuses a subgraph\'s relationship to itself, naming the subgraph', () => {
    expect(error('  subgraph g\n    A\n  end\n  g ||--|| g : repeats')).toMatch(/subgraph g.*line 5/i);
  });

  it('never throws but a MermaidError, on any text', () => {
    const parts = ['A', ' B', '"q x"', ' ||', '--', '..', 'o{', '|o', '}|', ' :', ' r', '{', '}', '[', ']', ':::', 'c', ',', '\n', ' 1', ' u', 'subgraph ', 'end', ' to ', 'one or more', 'string x PK', 'style ', 'class ', '%%', '"', '`'];
    fc.assert(fc.property(fc.array(fc.constantFrom(...parts), { maxLength: 30 }), arr => {
      const r = renderMermaid('erDiagram\n' + arr.join(''));
      if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
    }), { numRuns: 400 });
    fc.assert(fc.property(fc.string({ maxLength: 120 }), s => {
      const r = renderMermaid('erDiagram\n' + s);
      if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
    }), { numRuns: 300 });
  });

  it('refuses more entities or relationships than it lays out on each keystroke', () => {
    const many = Array.from({ length: MAX_ENTITIES + 1 }, (_, i) => '  E' + i).join('\n');
    expect(error(many)).toMatch(/Too many entities/);
    const rels = Array.from({ length: MAX_EDGES + 1 }, (_, i) => '  A' + (i % 20) + ' ||--o{ B' + (i % 7) + ' : r' + i).join('\n');
    expect(error(rels)).toMatch(/Too many relationships/);
  });
});

describe('entity relationship diagrams: drawing', () => {
  it('draws an entity with no attributes as a box with its name in the middle', () => {
    const s = scene('  CUSTOMER');
    const b = boxOf(s.shapes, 'CUSTOMER');
    const t = textOf(s.shapes, 'CUSTOMER');
    expect(b.w).toBeGreaterThanOrEqual(E.minWidth);
    expect(t.anchor).toBe('middle');
    expect(Math.abs(t.x - (b.x + b.w / 2))).toBeLessThan(0.5);
    expect(Math.abs(t.y - (b.y + b.h / 2))).toBeLessThan(0.5);
  });

  it('draws attributes as a table under the name: type, name, keys and comment columns, aligned', () => {
    const s = scene('  PERSON {\n    string driversLicense PK "The license #"\n    string(99) firstName "Only 99 characters are allowed"\n    string lastName\n    int age UK\n  }');
    const b = boxOf(s.shapes, 'PERSON');
    const x = (l: string) => textOf(s.shapes, l).x;
    expect(new Set([x('string'), x('string(99)'), x('int')]).size).toBe(1);
    expect(new Set([x('driversLicense'), x('firstName'), x('lastName'), x('age')]).size).toBe(1);
    expect(x('PK')).toBe(x('UK'));
    expect(x('string')).toBeLessThan(x('driversLicense'));
    expect(x('driversLicense')).toBeLessThan(x('PK'));
    expect(x('PK')).toBeLessThan(x('The license #'));
    expect(x('The license #')).toBe(x('Only 99 characters are allowed'));
    const name = textOf(s.shapes, 'PERSON');
    expect(name.bold).toBe(true);
    expect(name.y).toBeLessThan(textOf(s.shapes, 'driversLicense').y);
    // Rows in order, each inside the box
    const ys = ['driversLicense', 'firstName', 'lastName', 'age'].map(l => textOf(s.shapes, l).y);
    expect([...ys].sort((p, q) => p - q)).toEqual(ys);
    for (const l of ['string', 'driversLicense', 'PK', 'Only 99 characters are allowed']) {
      const t = textOf(s.shapes, l);
      expect(t.x).toBeGreaterThan(b.x);
      expect(t.x).toBeLessThan(b.x + b.w);
      expect(t.y).toBeLessThan(b.y + b.h);
    }
    // Rows filled in turn
    const rows = s.shapes.filter((r): r is Rect => r.kind === 'rect' && (r.paint.fill === E.rowOdd || r.paint.fill === E.rowEven) && r.w === b.w);
    expect(rows.map(r => r.paint.fill)).toEqual([E.rowOdd, E.rowEven, E.rowOdd, E.rowEven]);
  });

  it('leaves out the keys and comment columns where no attribute has one', () => {
    const plain = scene('  A {\n    string name\n    int id\n  }');
    const dividers = (sh: Shape[]) => sh.filter(l => l.kind === 'line' && l.paint.stroke === E.boxStroke && Math.abs(l.x1 - l.x2) < 0.01).length;
    expect(dividers(plain.shapes)).toBe(1);
    expect(dividers(scene('  A {\n    string name PK\n    int id\n  }').shapes)).toBe(2);
    expect(dividers(scene('  A {\n    string name PK "c"\n  }').shapes)).toBe(3);
  });

  it('shows an entity\'s alias, and widens its box for a long name', () => {
    const s = scene('  a["A rather long customer account name"] {\n    int x\n  }');
    const b = boxOf(s.shapes, 'A rather long customer account name');
    const name = textOf(s.shapes, 'A rather long customer account name');
    expect(b.w).toBeGreaterThan(200);
    expect(Math.abs(name.x - (b.x + b.w / 2))).toBeLessThan(0.5);
    expect(texts(s.shapes)).not.toContain('a');
  });

  /** The marks near the end of the single relationship at entity `at`'s side */
  const marks = (src: string, at: string) => {
    const s = scene(src);
    const b = boxOf(s.shapes, at);
    const near = (x: number, y: number) => x > b.x - 40 && x < b.x + b.w + 40 && y > b.y - 40 && y < b.y + b.h + 40;
    return {
      bars: s.shapes.filter(l => l.kind === 'line' && l.paint.stroke === E.edgeColor && near((l.x1 + l.x2) / 2, (l.y1 + l.y2) / 2)).length,
      circles: s.shapes.filter(l => l.kind === 'ellipse' && near(l.cx, l.cy)).length,
      crows: s.shapes.filter(l => l.kind === 'path' && !l.paint.dash && l.paint.fill === 'none' && l.paint.strokeWidth === E.markWidth && near(...(l.d.match(/-?[\d.]+/g)!.slice(0, 2).map(Number) as [number, number]))).length,
    };
  };

  it('draws each cardinality as crow\'s-foot marks at its own end', () => {
    expect(marks('  A ||--|| B : r', 'A')).toEqual({ bars: 2, circles: 0, crows: 0 });
    expect(marks('  A |o--|| B : r', 'A')).toEqual({ bars: 1, circles: 1, crows: 0 });
    expect(marks('  A }|--|| B : r', 'A')).toEqual({ bars: 1, circles: 0, crows: 1 });
    expect(marks('  A }o--|| B : r', 'A')).toEqual({ bars: 0, circles: 1, crows: 1 });
    expect(marks('  B ||--o{ A : r', 'A')).toEqual({ bars: 0, circles: 1, crows: 1 });
    expect(marks('  B ||--|{ A : r', 'A')).toEqual({ bars: 1, circles: 0, crows: 1 });
    expect(marks('  B ||--o| A : r', 'A')).toEqual({ bars: 1, circles: 1, crows: 0 });
    expect(marks('  A u--|| B : r', 'A')).toEqual({ bars: 0, circles: 0, crows: 0 });
  });

  it('puts the marks on the box\'s edge, the crow\'s foot spread across it', () => {
    const s = scene('  A ||--o{ B : r');
    const b = boxOf(s.shapes, 'B');
    const crow = s.shapes.find(l => l.kind === 'path' && l.paint.strokeWidth === E.markWidth)!;
    if (crow.kind !== 'path') throw new Error();
    const nums = crow.d.match(/-?[\d.]+/g)!.map(Number);
    const [x0, y0] = nums.slice(0, 2), [x1, y1] = nums.slice(-2);
    // Both toes end on B's top, either side of the line
    expect(Math.abs(y0 - b.y)).toBeLessThan(0.5);
    expect(Math.abs(y1 - b.y)).toBeLessThan(0.5);
    expect(Math.abs(Math.abs(x1 - x0) - 2 * E.crowSpread)).toBeLessThan(0.5);
  });

  it('draws an identifying relationship solid and a non-identifying one dashed, labelled on the line', () => {
    const solid = scene('  A ||--o{ B : places');
    const dashed = scene('  A ||..o{ B : places');
    const line = (sh: Shape[]) => sh.find(l => l.kind === 'path' && l.paint.strokeWidth === E.edgeWidth && l.paint.stroke === E.edgeColor)!;
    expect(line(solid.shapes).kind === 'path' && line(solid.shapes).paint.dash).toBeFalsy();
    expect(line(dashed.shapes).paint.dash).toEqual(E.dashed);
    const a = boxOf(solid.shapes, 'A'), b = boxOf(solid.shapes, 'B'), t = textOf(solid.shapes, 'places');
    expect(t.y).toBeGreaterThan(a.y + a.h);
    expect(t.y).toBeLessThan(b.y);
  });

  it('lays out a relationship down the ranks, or across them for LR, and reversed for BT and RL', () => {
    const at = (dir: string) => {
      const s = scene('  direction ' + dir + '\n  CUSTOMER ||--o{ ORDER : places');
      const a = boxOf(s.shapes, 'CUSTOMER'), b = boxOf(s.shapes, 'ORDER');
      return { dx: b.x - a.x, dy: b.y - a.y };
    };
    expect(at('TB').dy).toBeGreaterThan(0);
    expect(at('BT').dy).toBeLessThan(0);
    expect(at('LR').dx).toBeGreaterThan(0);
    expect(at('RL').dx).toBeLessThan(0);
  });

  it('draws a subgraph as a titled box around its entities, and a relationship to it ending on the box', () => {
    const s = scene('  subgraph g [Billing]\n    INVOICE ||--|{ LINE : has\n  end\n  CUSTOMER ||--o{ g : pays');
    const box = s.shapes.find((r): r is Rect => r.kind === 'rect' && r.paint.fill === E.clusterFill && !!r.paint.stroke)!;
    expect(texts(s.shapes)).toContain('Billing');
    for (const n of ['INVOICE', 'LINE']) {
      const b = boxOf(s.shapes, n);
      expect(b.x).toBeGreaterThan(box.x);
      expect(b.y).toBeGreaterThan(box.y);
      expect(b.x + b.w).toBeLessThan(box.x + box.w);
      expect(b.y + b.h).toBeLessThan(box.y + box.h);
    }
    const c = boxOf(s.shapes, 'CUSTOMER');
    expect(c.y + c.h).toBeLessThan(box.y);
    // A crow's foot's toes end on the subgraph's top
    const crows = s.shapes.filter(l => l.kind === 'path' && l.paint.strokeWidth === E.markWidth);
    expect(crows.some(l => l.kind === 'path' && Math.abs(Number(l.d.match(/-?[\d.]+/g)![1]) - box.y) < 0.5)).toBe(true);
  });

  it('colors an entity by the default class, then its own, then its style', () => {
    const s = scene('  CAR:::pink {\n    string make\n  }\n  HOUSE\n  ROCK\n  classDef default fill:#ff9966,color:red\n  classDef pink fill:#ff99ff,stroke:#00f\n  style ROCK fill:#bbf,stroke-dasharray: 5 5,stroke-width:3px');
    const header = (n: string) => {
      const t = textOf(s.shapes, n);
      return s.shapes.find((r): r is Rect => r.kind === 'rect' && r.paint.fill !== 'none' && t.x > r.x && t.x < r.x + r.w && t.y > r.y && t.y < r.y + r.h && r.w < s.width - 1)!;
    };
    expect(header('CAR').paint.fill).toBe('#ff99ff');
    expect(header('HOUSE').paint.fill).toBe('#ff9966');
    const rock = s.shapes.find((r): r is Rect => r.kind === 'rect' && r.paint.stroke !== undefined && r.paint.fill === 'none' && r.paint.strokeWidth === 3)!;
    expect(rock.paint.dash).toEqual([5, 5]);
    expect(textOf(s.shapes, 'HOUSE').color).toBe('#ff0000');
    expect(textOf(s.shapes, 'make').color).toBe('#ff0000');
  });

  it('draws a relationship from an entity to itself as a loop with both ends marked', () => {
    const s = scene('  NODE ||--o{ NODE : "leads to"');
    expect(s.shapes.some(x => x.kind === 'path' && x.paint.strokeWidth === E.edgeWidth && / C/.test(x.d))).toBe(true);
    expect(texts(s.shapes)).toContain('leads to');
    expect(s.shapes.filter(x => x.kind === 'ellipse')).toHaveLength(1);
  });

  it('draws several relationships of an entity to itself as loops of their own, labels apart', () => {
    for (const dir of ['TB', 'LR']) {
      const s = scene('  direction ' + dir + '\n  N ||--o{ N : first\n  N |o--|| N : second\n  N }|--|{ N : third');
      const loops = s.shapes.filter((x): x is Extract<Shape, { kind: 'path' }> => x.kind === 'path' && x.paint.strokeWidth === E.edgeWidth);
      expect(loops).toHaveLength(3);
      // Each loop's two ends, on the box, far enough from every other end for its marks
      const ends = loops.flatMap(l => { const n = l.d.match(/-?[\d.]+/g)!.map(Number); return [[n[0], n[1]], n.slice(-2)]; });
      for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
        expect(Math.hypot(ends[i][0] - ends[j][0], ends[i][1] - ends[j][1]), dir).toBeGreaterThanOrEqual(2 * E.barSpread + 2);
      }
      const rects = ['first', 'second', 'third'].map(l => {
        const t = textOf(s.shapes, l);
        return s.shapes.find((r): r is Rect => r.kind === 'rect' && r.paint.fill === E.labelFill && Math.abs(r.x + r.w / 2 - t.x) < 0.5 && Math.abs(r.y + r.h / 2 - t.y) < 0.5)!;
      });
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
        const a = rects[i], b = rects[j];
        expect(Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0, dir).toBe(false);
      }
    }
  });

  it('spaces the ends on a side of a box far enough apart for their marks', () => {
    for (const dir of ['LR', 'TB']) {
      const s = scene('  direction ' + dir + '\n  A1 ||--|| B : r\n  A2 ||--|| B : r\n  A3 ||--|| B : r\n  A4 ||--|| B : r\n  A5 ||--|| B : r');
      const b = boxOf(s.shapes, 'B');
      // The bars by B's face its relationships come in through, and the ports they mark
      const bars = s.shapes.filter((l): l is Extract<Shape, { kind: 'line' }> => l.kind === 'line' && l.paint.stroke === E.edgeColor
        && (dir === 'LR' ? l.x1 < b.x && l.x1 > b.x - 20 : l.y1 < b.y && l.y1 > b.y - 20));
      const ports = [...new Set(bars.map(l => Math.round(dir === 'LR' ? (l.y1 + l.y2) / 2 : (l.x1 + l.x2) / 2)))].sort((p, q) => p - q);
      expect(ports).toHaveLength(5);
      for (let i = 1; i < ports.length; i++) expect(ports[i] - ports[i - 1], dir).toBeGreaterThanOrEqual(2 * E.barSpread + 2);
    }
  });

  it('keeps self-relationships\' labels of different lengths off the entities beside them', () => {
    for (const dir of ['LR', 'TB']) {
      const s = scene('  direction ' + dir + '\n  A ||--|| A : z0\n  A ||--|| A : z1\n  A ||--|| A : "LONG label for one of these loops here"\n  A ||--|| A : z3\n  A ||--|| D : r\n  B ||--|| D : r');
      const boxes = outlines(s.shapes);
      for (const l of ['z0', 'z1', 'LONG label for one of these loops here', 'z3']) {
        const t = textOf(s.shapes, l);
        const r = s.shapes.find((x): x is Rect => x.kind === 'rect' && x.paint.fill === E.labelFill && Math.abs(x.x + x.w / 2 - t.x) < 0.5 && Math.abs(x.y + x.h / 2 - t.y) < 0.5)!;
        for (const b of boxes) {
          expect(Math.min(r.x + r.w, b.x + b.w) - Math.max(r.x, b.x) > 0 && Math.min(r.y + r.h, b.y + b.h) - Math.max(r.y, b.y) > 0, dir + ' ' + l).toBe(false);
        }
      }
    }
  });

  it('spaces the ends on a face apart for relationships both ways between two entities', () => {
    const s = scene('  direction LR\n  A ||--|| B : r1\n  A ||--|| B : r2\n  A ||--|| B : r3\n  B ||--|| A : s1\n  B ||--|| A : s2\n  B ||--|| A : s3');
    for (const n of ['A', 'B']) {
      const b = boxOf(s.shapes, n);
      for (const face of [b.x, b.x + b.w]) {
        const bars = s.shapes.filter((l): l is Extract<Shape, { kind: 'line' }> => l.kind === 'line' && l.paint.stroke === E.edgeColor && Math.abs(l.x1 - face) < 20 && l.y1 > b.y - 10 && l.y2 < b.y + b.h + 10);
        const ports = [...new Set(bars.map(l => Math.round((l.y1 + l.y2) / 2)))].sort((p, q) => p - q);
        for (let i = 1; i < ports.length; i++) expect(ports[i] - ports[i - 1], n).toBeGreaterThanOrEqual(2 * E.barSpread + 2);
      }
    }
  });

  it('runs a loop on a tall entity straight through its marks, within its room', () => {
    const attrs = Array.from({ length: 10 }, (_, i) => '    int field' + i).join('\n');
    const s = scene('  A {\n' + attrs + '\n  }\n  A }o--o{ A : self');
    const loop = s.shapes.find((x): x is Extract<Shape, { kind: 'path' }> => x.kind === 'path' && x.paint.strokeWidth === E.edgeWidth)!;
    // The loop's points, the curves sampled
    const pts: number[][] = [];
    let cur: number[] = [0, 0];
    for (const m of loop.d.matchAll(/([MLC])([^MLC]*)/g)) {
      const n = m[2].trim().split(/\s+/).map(Number);
      if (m[1] === 'C') {
        for (let t = 0; t <= 1; t += 0.01) {
          const u = 1 - t;
          pts.push([0, 1].map(j => u * u * u * cur[j] + 3 * u * u * t * n[j] + 3 * u * t * t * n[2 + j] + t * t * t * n[4 + j]));
        }
        cur = n.slice(4);
      } else { cur = n.slice(0, 2); pts.push(cur); }
    }
    // Through each mark's circle center, on straight runs between the points
    const near = (cx: number, cy: number) => {
      let best = Infinity;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const l2 = (bx - ax) ** 2 + (by - ay) ** 2, t = l2 ? Math.max(0, Math.min(1, ((cx - ax) * (bx - ax) + (cy - ay) * (by - ay)) / l2)) : 0;
        best = Math.min(best, Math.hypot(ax + t * (bx - ax) - cx, ay + t * (by - ay) - cy));
      }
      return best;
    };
    const circles = s.shapes.filter((x): x is Extract<Shape, { kind: 'ellipse' }> => x.kind === 'ellipse');
    expect(circles).toHaveLength(2);
    for (const c of circles) expect(near(c.cx, c.cy)).toBeLessThan(0.5);
    // Not out past where its label starts
    const t = textOf(s.shapes, 'self');
    const label = s.shapes.find((x): x is Rect => x.kind === 'rect' && x.paint.fill === E.labelFill && Math.abs(x.y + x.h / 2 - t.y) < 0.5)!;
    expect(pts.reduce((m, p) => Math.max(m, p[0]), -Infinity)).toBeLessThanOrEqual(label.x + 0.5);
  });

  it('keeps entities and labels apart and inside the picture, and draws alike each time', () => {
    const src = '  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE-ITEM : contains\n  CUSTOMER }|..|{ DELIVERY-ADDRESS : uses\n  PRODUCT ||--o{ LINE-ITEM : "appears in"\n  CUSTOMER {\n    string name\n    string email PK\n  }\n  ORDER {\n    int id PK\n    date placedAt "when"\n  }';
    for (const dir of ['TB', 'LR']) {
      const s = scene('  direction ' + dir + '\n' + src);
      const rects = outlines(s.shapes);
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
      // No label over an entity
      for (const l of ['places', 'contains', 'uses', 'appears in']) {
        const t = textOf(s.shapes, l);
        expect(rects.some(r => t.x > r.x && t.x < r.x + r.w && t.y > r.y && t.y < r.y + r.h)).toBe(false);
      }
    }
    expect(JSON.stringify(scene(src))).toBe(JSON.stringify(scene(src)));
  });
});

describe('entity relationship diagrams: export', () => {
  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nerDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER {\n    int id PK\n  }\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });

  it('gives the picture its kind as alt text', () => {
    const r = renderMermaid('erDiagram\n  A ||--o{ B : r');
    expect(r.ok && r.diagram.kind).toBe('entity relationship diagram');
  });
});
