import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MAX_CLASSES, parseClassDiagram, type ClassDiagram } from './class-parse';
import { renderClassDiagram } from './class-render';
import { renderMermaid } from './index';
import type { Shape } from './scene';
import { linesWidth } from './text-metrics';
import { THEME } from './theme';

const C = THEME.class;
const parse = (body: string): ClassDiagram => parseClassDiagram('classDiagram\n' + body);
const scene = (body: string) => renderClassDiagram(parse(body));
const texts = (shapes: Shape[]) => shapes.flatMap(s => s.kind === 'text' ? s.lines : []);
const error = (body: string) => { const r = renderMermaid('classDiagram\n' + body); return r.ok ? '' : r.error; };
type Rect = Extract<Shape, { kind: 'rect' }>;
type Poly = Extract<Shape, { kind: 'polygon' }>;
const boxes = (shapes: Shape[]) => shapes.filter((s): s is Rect => s.kind === 'rect' && s.paint.fill === C.boxFill);
/** The box whose text has `name` */
const boxOf = (shapes: Shape[], name: string): Rect => {
  const t = shapes.find(s => s.kind === 'text' && s.lines.includes(name)) as Extract<Shape, { kind: 'text' }>;
  return boxes(shapes).find(b => t.x > b.x && t.x < b.x + b.w && t.y > b.y && t.y < b.y + b.h)!;
};
const onOutline = (b: Rect, [x, y]: readonly [number, number]) =>
  (Math.abs(x - b.x) < 0.5 || Math.abs(x - b.x - b.w) < 0.5 || Math.abs(y - b.y) < 0.5 || Math.abs(y - b.y - b.h) < 0.5)
  && x >= b.x - 0.5 && x <= b.x + b.w + 0.5 && y >= b.y - 0.5 && y <= b.y + b.h + 0.5;

describe('class diagrams: reading', () => {
  it('reads classes declared alone, with a body, by member lines and by relations', () => {
    const d = parse('  class Animal\n  class Duck{\n    +String beakColor\n    +swim()\n  }\n  Fish : -int sizeInFeet\n  Fish: -canEat()\n  Animal <|-- Zebra');
    expect([...d.classes.keys()]).toEqual(['Animal', 'Duck', 'Fish', 'Zebra']);
    expect(d.classes.get('Duck')!.attributes.map(m => m.text)).toEqual(['+String beakColor']);
    expect(d.classes.get('Duck')!.methods.map(m => m.text)).toEqual(['+swim()']);
    expect(d.classes.get('Fish')!.attributes.map(m => m.text)).toEqual(['-int sizeInFeet']);
    expect(d.classes.get('Fish')!.methods.map(m => m.text)).toEqual(['-canEat()']);
  });

  it('reads one-line bodies, empty ones, and a } after the last member', () => {
    const d = parse('  class A {}\n  class B { +x }\n  class C {\n  +y\n  +z() }\n  class D{\n  }');
    expect(d.classes.get('A')!.attributes).toEqual([]);
    expect(d.classes.get('B')!.attributes.map(m => m.text)).toEqual(['+x']);
    expect(d.classes.get('C')!.attributes.map(m => m.text)).toEqual(['+y']);
    expect(d.classes.get('C')!.methods.map(m => m.text)).toEqual(['+z()']);
    expect(d.classes.has('D')).toBe(true);
  });

  it('reads labels, backtick names and generics, nested ones shown as <>', () => {
    const d = parse('  class Animal["Animal with a label"]\n  class `Animal Class!`\n  class Square~Shape~{\n    List~int~ position\n    +getDistanceMatrix() List~List~int~~\n  }\n  `Animal Class!` --> Square\n  class Map~K~["Lookup"]');
    expect(d.classes.get('Animal')!.label).toBe('Animal with a label');
    expect(d.classes.get('Animal Class!')!.label).toBe('Animal Class!');
    expect(d.classes.get('Square')!.label).toBe('Square<Shape>');
    expect(d.classes.get('Square')!.attributes[0].text).toBe('List<int> position');
    expect(d.classes.get('Square')!.methods[0].text).toBe('+getDistanceMatrix() : List<List<int>>');
    expect(d.classes.get('Map')!.label).toBe('Lookup<K>');
    expect(d.relations[0]).toMatchObject({ from: 'Animal Class!', to: 'Square' });
  });

  it('reads visibility, return types and the static and abstract classifiers', () => {
    const d = parse('  class A{\n    +deposit(amount) bool\n    someAbstractMethod()*\n    other() int*\n    someStaticMethod() String$\n    String someField$\n    #List~T~ items\n    ~pkg()\n  }');
    const a = d.classes.get('A')!;
    expect(a.methods.map(m => [m.text, m.classifier])).toEqual([
      ['+deposit(amount) : bool', ''], ['someAbstractMethod()', 'abstract'], ['other() : int', 'abstract'],
      ['someStaticMethod() : String', 'static'], ['~pkg()', ''],
    ]);
    expect(a.attributes.map(m => [m.text, m.classifier])).toEqual([['String someField', 'static'], ['#List<T> items', '']]);
  });

  it('reads annotations in a body, inline, on a line of their own and as a member', () => {
    const d = parse('  class Shape{\n    <<interface>>\n    draw()\n  }\n  class Color <<enumeration>>\n  class Pet\n  <<abstract>> Pet\n  Svc : <<service>>');
    expect(d.classes.get('Shape')!.annotations).toEqual(['interface']);
    expect(d.classes.get('Color')!.annotations).toEqual(['enumeration']);
    expect(d.classes.get('Pet')!.annotations).toEqual(['abstract']);
    expect(d.classes.get('Svc')!.annotations).toEqual(['service']);
  });

  it('reads every relation, both ways and two-way, with labels', () => {
    const d = parse([
      'a <|-- b', 'c *-- d', 'e o-- f', 'g <-- h', 'i -- j', 'k <.. l', 'm <|.. n', 'o .. p',
      'q --|> r : Inheritance', 's --* t', 'u --o v', 'w --> x', 'y ..> z', 'aa ..|> bb', 'cc <|--|> dd', 'ee *--o ff', 'gg <..> hh',
    ].map(l => '  ' + l).join('\n'));
    expect(d.relations.map(r => [r.from, r.tail, r.dashed ? '..' : '--', r.head, r.to, r.label])).toEqual([
      ['a', 'extension', '--', 'none', 'b', ''], ['c', 'composition', '--', 'none', 'd', ''], ['e', 'aggregation', '--', 'none', 'f', ''],
      ['g', 'dependency', '--', 'none', 'h', ''], ['i', 'none', '--', 'none', 'j', ''], ['k', 'dependency', '..', 'none', 'l', ''],
      ['m', 'extension', '..', 'none', 'n', ''], ['o', 'none', '..', 'none', 'p', ''], ['q', 'none', '--', 'extension', 'r', 'Inheritance'],
      ['s', 'none', '--', 'composition', 't', ''], ['u', 'none', '--', 'aggregation', 'v', ''], ['w', 'none', '--', 'dependency', 'x', ''],
      ['y', 'none', '..', 'dependency', 'z', ''], ['aa', 'none', '..', 'extension', 'bb', ''], ['cc', 'extension', '--', 'extension', 'dd', ''],
      ['ee', 'composition', '--', 'aggregation', 'ff', ''], ['gg', 'dependency', '..', 'dependency', 'hh', ''],
    ]);
  });

  it('reads cardinalities at either end, spaced or not', () => {
    const d = parse('  Customer "1" --> "*" Ticket\n  Galaxy --> "many" Star : Contains\n  A"0..1"--B');
    expect(d.relations.map(r => [r.fromCardinality, r.toCardinality, r.label])).toEqual([['1', '*', ''], ['', 'many', 'Contains'], ['0..1', '', '']]);
  });

  it('reads an o next to a name as part of it, and one after the line as its head', () => {
    // Mermaid's lexer reads an o mark only before a word's end (jison's \\b)
    const d = parse('  Foo -- obj\n  Ao--B\n  C --oD\n  E --o F\n  A--obj');
    expect(d.relations.map(r => [r.from, r.tail, r.head, r.to])).toEqual([['Foo', 'none', 'none', 'obj'], ['Ao', 'none', 'none', 'B'], ['C', 'none', 'none', 'oD'], ['E', 'none', 'aggregation', 'F'], ['A', 'none', 'none', 'obj']]);
  });

  it('makes each lollipop end an interface of its own', () => {
    const d = parse('  class Class01\n  Class01 --() bar\n  Class02 --() bar\n  foo ()-- Class01');
    expect([...d.classes.keys()]).toEqual(['Class01', 'Class02']);
    expect(d.interfaces.map(i => i.label)).toEqual(['bar', 'bar', 'foo']);
    expect(d.relations.map(r => [r.from, r.tail, r.head, r.to])).toEqual([
      ['Class01', 'none', 'lollipop', d.interfaces[0].id], ['Class02', 'none', 'lollipop', d.interfaces[1].id], [d.interfaces[2].id, 'lollipop', 'none', 'Class01'],
    ]);
  });

  it('reads namespaces: labelled, dotted and nested, with their classes and notes', () => {
    const d = parse([
      'namespace Auth["Authentication Service"] {', '  class UserService', '  note "Signs in"', '}',
      'namespace Company.Engineering.Backend {', '  class Developer {', '    +writeCode()', '  }', '}',
      'namespace Platform {', '  namespace Data {', '    class Repository', '  }', '  class Gateway', '}',
    ].map(l => '  ' + l).join('\n'));
    expect([...d.namespaces.values()].map(n => [n.id, n.title, n.parent])).toEqual([
      ['Auth', 'Authentication Service', undefined], ['Company', 'Company', undefined], ['Company.Engineering', 'Engineering', 'Company'],
      ['Company.Engineering.Backend', 'Backend', 'Company.Engineering'], ['Platform', 'Platform', undefined], ['Platform.Data', 'Data', 'Platform'],
    ]);
    expect(d.classes.get('UserService')!.namespace).toBe('Auth');
    expect(d.notes[0].namespace).toBe('Auth');
    expect(d.classes.get('Developer')!.namespace).toBe('Company.Engineering.Backend');
    expect(d.classes.get('Repository')!.namespace).toBe('Platform.Data');
    expect(d.classes.get('Gateway')!.namespace).toBe('Platform');
  });

  it('reads notes, for a class or not, over lines and with <br>', () => {
    const d = parse('  note "From Duck till Zebra"\n  note for Duck "can fly<br>can swim"\n  note for Nobody "x"\n  note "two\\nlines"\n  class Duck');
    expect(d.notes.map(n => [n.text, n.target])).toEqual([['From Duck till Zebra', undefined], ['can fly\ncan swim', 'Duck'], ['x', 'Nobody'], ['two\nlines', undefined]]);
    // A note names a class; it doesn't make one
    expect(d.classes.has('Nobody')).toBe(false);
  });

  it('reads the direction, and the style, classDef, cssClass and ::: lines', () => {
    const d = parse([
      'direction RL', 'class Animal:::pink', 'class Mineral', 'class Rock:::hard {', '  -int weight', '}', 'cssClass "Mineral,Rock" shiny',
      'classDef default fill:#f96,color:red', 'classDef pink,shiny color:#f9f', 'style Mineral fill:#bbf,stroke:#f66,stroke-width:2px,stroke-dasharray: 5 5',
    ].map(l => '  ' + l).join('\n'));
    expect(d.direction).toBe('RL');
    expect(d.classes.get('Animal')!.classes).toEqual(['pink']);
    expect(d.classes.get('Mineral')!.classes).toEqual(['shiny']);
    expect(d.classes.get('Rock')!.classes).toEqual(['hard', 'shiny']);
    expect(d.classDefs.get('pink')).toEqual({ color: '#ff99ff' });
    expect(d.classes.get('Mineral')!.style).toEqual({ fill: '#bbbbff', stroke: '#ff6666', strokeWidth: 2, dash: [5, 5] });
  });

  it('ignores interaction, accessibility lines and comments', () => {
    const d = parse([
      'class Shape', 'link Shape "https://www.github.com" "This is a tooltip for a link"', 'class Shape2',
      'click Shape2 href "https://www.github.com" "This is a tooltip"', 'callback Shape "callbackFunction" "Tooltip"',
      'click Shape call callbackFunction() "Callback tooltip"', 'accTitle: Shapes', 'accDescr: Two shapes', 'accDescr {', 'many', 'lines', '}',
      '%% a comment', 'Shape --> Shape2 %% trailing', 'classDef thick stroke-width:4px;',
    ].map(l => '  ' + l).join('\n'));
    expect([...d.classes.keys()]).toEqual(['Shape', 'Shape2']);
    expect(d.relations).toHaveLength(1);
  });

  it('takes the v2 header', () => {
    expect(parseClassDiagram('classDiagram-v2\n  A <|-- B').relations).toHaveLength(1);
  });

  it('says what it can\'t read, and on which line', () => {
    expect(error('  A <|-- B\n  what is this?')).toBe('Unexpected "what is this?" (line 3)');
    expect(error('  class A {\n  +x')).toBe('The body of class A has no } (line 2)');
    expect(error('  namespace N {\n  class A')).toBe('Namespace N has no } (line 2)');
    expect(error('  A --> B\n  }')).toBe('} without a namespace (line 3)');
    expect(error('  namespace N {\n  A --> B\n  }')).toBe('Only classes, notes and namespaces can be inside a namespace (line 3)');
    expect(error('  direction TD')).toBe('Unexpected "direction TD" (line 2)');
    expect(error(Array.from({ length: MAX_CLASSES + 1 }, (_, i) => '  class C' + i).join('\n'))).toContain('Too many classes');
    expect(error('')).toBe('Empty diagram');
  });

  it('never throws, on any text', () => {
    const pieces = ['class ', 'A', 'B~T~', '{', '}', '\n', ' ', '<|--', '*--', 'o--', '..>', '()--', '--()', '"1"', ':', ' : x', '<<i>>', 'namespace ', 'note ', 'note for ', '"', '`', ':::', '+', '()', '$', '*', '~', 'style ', 'classDef '];
    fc.assert(fc.property(fc.array(fc.constantFrom(...pieces), { maxLength: 40 }), fc.string({ maxLength: 60 }), (parts, junk) => {
      const r = renderMermaid('classDiagram\n' + parts.join('') + junk);
      expect(typeof r.ok).toBe('boolean');
    }), { numRuns: 400 });
  });
});

describe('class diagrams: drawing', () => {
  it('draws each class as a box of three compartments: its name, its attributes and its methods', () => {
    const s = scene('  class Duck{\n    <<bird>>\n    +String beakColor\n    +swim()\n  }\n  class Empty');
    const t = texts(s.shapes);
    expect(t).toEqual(expect.arrayContaining(['«bird»', 'Duck', '+String beakColor', '+swim()', 'Empty']));
    const duck = boxOf(s.shapes, 'Duck');
    const across = (b: Rect) => s.shapes.filter(x => x.kind === 'line' && Math.abs(x.x1 - b.x) < 0.01 && Math.abs(x.x2 - b.x - b.w) < 0.01);
    const dividers = across(duck);
    expect(dividers).toHaveLength(2);
    const ys = (name: string) => (s.shapes.find(x => x.kind === 'text' && x.lines.includes(name)) as Extract<Shape, { kind: 'text' }>).y;
    const [d1, d2] = dividers.map(d => d.kind === 'line' ? d.y1 : 0).sort((a, b) => a - b);
    expect(ys('«bird»')).toBeLessThan(ys('Duck'));
    expect(ys('Duck')).toBeLessThan(d1);
    expect(ys('+String beakColor')).toBeGreaterThan(d1);
    expect(ys('+String beakColor')).toBeLessThan(d2);
    expect(ys('+swim()')).toBeGreaterThan(d2);
    // An empty class has its three compartments too
    const empty = boxOf(s.shapes, 'Empty');
    expect(across(empty)).toHaveLength(2);
  });

  it('draws the name bold and centered, members left-aligned, abstract ones italic, static ones underlined', () => {
    const s = scene('  class A{\n    +x\n    +run()*\n    +make()$\n  }');
    const text = (l: string) => s.shapes.find(x => x.kind === 'text' && x.lines.includes(l)) as Extract<Shape, { kind: 'text' }>;
    expect(text('A')).toMatchObject({ bold: true, anchor: 'middle' });
    expect(text('+x').anchor).toBe('start');
    expect(text('+run()').italic).toBe(true);
    const make = text('+make()');
    const under = s.shapes.find(x => x.kind === 'line' && x.y1 === x.y2 && x.y1 > make.y && x.y1 < make.y + C.memberLineHeight / 2 && Math.abs(x.x1 - make.x) < 0.01);
    expect(under).toBeDefined();
  });

  it('draws each relation\'s ends as UML marks, tip on the box', () => {
    const marks = (rel: string) => {
      const s = scene('  A ' + rel + ' B');
      return { s, a: boxOf(s.shapes, 'A'), b: boxOf(s.shapes, 'B') };
    };
    // Inheritance: a hollow triangle at A
    let { s, a } = marks('<|--');
    const tri = s.shapes.find((x): x is Poly => x.kind === 'polygon' && x.points.length === 3)!;
    expect(tri.paint.fill).toBe(THEME.background);
    expect(onOutline(a, tri.points[0])).toBe(true);
    // Composition: a filled diamond; aggregation: a hollow one
    ({ s, a } = marks('*--'));
    const filled = s.shapes.find((x): x is Poly => x.kind === 'polygon' && x.points.length === 4)!;
    expect(filled.paint.fill).toBe(C.edgeColor);
    expect(onOutline(a, filled.points[0])).toBe(true);
    ({ s } = marks('o--'));
    expect((s.shapes.find(x => x.kind === 'polygon') as Poly).paint.fill).toBe(THEME.background);
    // Association: a filled arrow at B
    let b: Rect;
    ({ s, b } = marks('-->'));
    const arrow = s.shapes.find((x): x is Poly => x.kind === 'polygon')!;
    expect(arrow.paint.fill).toBe(C.edgeColor);
    expect(onOutline(b, arrow.points[0])).toBe(true);
    // A link has none, and a dashed one is dashed
    ({ s } = marks('..'));
    expect(s.shapes.some(x => x.kind === 'polygon')).toBe(false);
    expect(s.shapes.find(x => x.kind === 'path')!.paint.dash).toEqual(C.dashed);
  });

  it('draws a lollipop interface as its name, with a circle at its end of the line', () => {
    const s = scene('  foo ()-- Class01');
    expect(texts(s.shapes)).toContain('foo');
    expect(s.shapes.some(x => x.kind === 'ellipse' && x.rx === C.lollipopRadius && x.paint.fill === THEME.background)).toBe(true);
  });

  it('puts a cardinality by its own end of the line', () => {
    const s = scene('  Customer "1" --> "many" Ticket');
    const at = (l: string) => s.shapes.find(x => x.kind === 'text' && x.lines.includes(l)) as Extract<Shape, { kind: 'text' }>;
    const cust = boxOf(s.shapes, 'Customer'), ticket = boxOf(s.shapes, 'Ticket');
    const dist = (t: { x: number; y: number }, b: Rect) => Math.hypot(t.x - (b.x + b.w / 2), t.y - (b.y + b.h / 2));
    expect(dist(at('1'), cust)).toBeLessThan(dist(at('1'), ticket));
    expect(dist(at('many'), ticket)).toBeLessThan(dist(at('many'), cust));
    // Outside both boxes
    for (const l of ['1', 'many']) for (const b of [cust, ticket]) {
      const t = at(l);
      expect(t.x > b.x && t.x < b.x + b.w && t.y > b.y && t.y < b.y + b.h).toBe(false);
    }
  });

  it('lays out a relation down the ranks, or across them for LR', () => {
    const tb = scene('  Animal <|-- Duck');
    expect(boxOf(tb.shapes, 'Animal').y).toBeLessThan(boxOf(tb.shapes, 'Duck').y);
    const lr = scene('  direction LR\n  Animal <|-- Duck');
    expect(boxOf(lr.shapes, 'Animal').x + boxOf(lr.shapes, 'Animal').w).toBeLessThan(boxOf(lr.shapes, 'Duck').x);
    const bt = scene('  direction BT\n  Animal <|-- Duck');
    expect(boxOf(bt.shapes, 'Animal').y).toBeGreaterThan(boxOf(bt.shapes, 'Duck').y);
  });

  it('draws a namespace as a titled box around its classes', () => {
    const s = scene('  namespace Shapes["Base shapes"] {\n    class Triangle\n    class Rectangle\n  }\n  Outside --> Triangle');
    const ns = s.shapes.find((x): x is Rect => x.kind === 'rect' && x.paint.fill === C.clusterFill)!;
    expect(texts(s.shapes)).toContain('Base shapes');
    for (const name of ['Triangle', 'Rectangle']) {
      const b = boxOf(s.shapes, name);
      expect(b.x).toBeGreaterThan(ns.x);
      expect(b.x + b.w).toBeLessThan(ns.x + ns.w);
      expect(b.y).toBeGreaterThan(ns.y);
      expect(b.y + b.h).toBeLessThan(ns.y + ns.h);
    }
    const out = boxOf(s.shapes, 'Outside');
    expect(out.y + out.h <= ns.y || out.x + out.w <= ns.x || out.x >= ns.x + ns.w).toBe(true);
  });

  it('draws a note in a note\'s colors, linked to its class by a dashed line', () => {
    const s = scene('  note for Duck "can fly"\n  note "general"\n  class Duck');
    const notes = s.shapes.filter(x => x.kind === 'rect' && x.paint.fill === C.noteFill);
    expect(notes).toHaveLength(2);
    expect(texts(s.shapes)).toEqual(expect.arrayContaining(['can fly', 'general']));
    const links = s.shapes.filter(x => x.kind === 'path' && x.paint.dash);
    expect(links).toHaveLength(1);
  });

  it('colors a class by the default class, then its own, then its style', () => {
    const s = scene('  class Animal:::pink\n  class Mineral\n  class Rock\n  classDef default fill:#ff9966,color:red\n  classDef pink color:#ff99ff\n  style Rock fill:#bbf,stroke-dasharray: 5 5');
    const fillOf = (n: string) => s.shapes.find(x => x.kind === 'rect' && x.paint.stroke && s.shapes.some(t => t.kind === 'text' && t.lines.includes(n) && t.x > x.x && t.x < x.x + x.w && t.y > x.y && t.y < x.y + x.h)) as Rect;
    expect(fillOf('Animal').paint.fill).toBe('#ff9966');
    expect(fillOf('Rock').paint).toMatchObject({ fill: '#bbbbff', dash: [5, 5] });
    const color = (n: string) => (s.shapes.find(x => x.kind === 'text' && x.lines.includes(n)) as Extract<Shape, { kind: 'text' }>).color;
    expect(color('Animal')).toBe('#ff99ff');
    expect(color('Mineral')).toBe('#ff0000');
  });

  it('keeps loops\' labels of different lengths off the classes beside them', () => {
    for (const dir of ['LR', 'TB']) {
      const s = scene('  direction ' + dir + '\n  A --> A : z0\n  A --> A : z1\n  A --> A : LONG label for one of these loops here\n  A --> A : z3\n  A --> D\n  B --> D');
      const labels = s.shapes.filter((x): x is Rect => x.kind === 'rect' && x.paint.fill === C.labelFill && x.r === 3);
      expect(labels).toHaveLength(4);
      for (const l of labels) for (const b of boxes(s.shapes)) {
        expect(Math.min(l.x + l.w, b.x + b.w) - Math.max(l.x, b.x) > 0 && Math.min(l.y + l.h, b.y + b.h) - Math.max(l.y, b.y) > 0, dir).toBe(false);
      }
    }
  });

  it('draws a relation from a class to itself as a loop', () => {
    const s = scene('  Node --> Node : next');
    expect(s.shapes.some(x => x.kind === 'path' && / C/.test(x.d))).toBe(true);
    expect(texts(s.shapes)).toContain('next');
  });

  it('keeps classes, notes and labels apart and inside the picture, and draws alike each time', () => {
    const src = '  Animal <|-- Duck : is a\n  Animal <|-- Fish\n  Animal <|-- Zebra\n  Animal : +int age\n  note for Duck "can fly"\n  Duck "1" *-- "2" Wing\n  Fish o-- Fin';
    const s = scene(src);
    const rects = s.shapes.filter((x): x is Rect => x.kind === 'rect' && (x.paint.fill === C.boxFill || x.paint.fill === C.noteFill));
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
    expect(renderMermaid('classDiagram\n' + src).ok && renderMermaid('classDiagram\n' + src + '\n')).toMatchObject({ ok: true });
    expect(JSON.stringify(scene(src))).toBe(JSON.stringify(s));
  });
});

describe('class diagrams: export', () => {
  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\nclassDiagram\n  Animal <|-- Duck\n  Duck : +swim()\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });

  it('gives the picture its kind as alt text', () => {
    const r = renderMermaid('classDiagram\n  A <|-- B');
    expect(r.ok && r.diagram.kind).toBe('class diagram');
  });
});

describe('class diagrams: review round 1', () => {
  type Box = { x0: number; y0: number; x1: number; y1: number };
  const textBox = (t: Extract<Shape, { kind: 'text' }>): Box => {
    const w = linesWidth(t.lines, t.size, t.bold), h = t.lines.length * t.lineHeight;
    const x0 = t.anchor === 'middle' ? t.x - w / 2 : t.anchor === 'end' ? t.x - w : t.x;
    return { x0, y0: t.y - h / 2, x1: x0 + w, y1: t.y + h / 2 };
  };
  const overlap = (p: Box, q: Box) => Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > 0.5 && Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) > 0.5;

  it('reads a namespace\'s statement on its own line, and a } after its last statement', () => {
    const d = parseClassDiagram('classDiagram\nnamespace Namespace1 { class Class1 }\nnamespace Namespace2 { class Class2\n}\nnamespace Namespace3 {\nclass Class3 {\nint : test\n}\n}\nnamespace N4 {\n  class Class4 }\nnamespace N5 {\n  note "n" }\nnamespace N6 {}\nnamespace N7 {\n  class Class7 {\n  +x\n  }}');
    expect([...d.classes.values()].map(c => c.id + ':' + c.namespace)).toEqual(['Class1:Namespace1', 'Class2:Namespace2', 'Class3:Namespace3', 'Class4:N4', 'Class7:N7']);
    expect(d.notes[0].namespace).toBe('N5');
    expect(d.classes.get('Class7')!.attributes.map(m => m.text)).toEqual(['+x']);
  });

  it('runs on to the next line only inside a quoted field, not for a quote in a label or a comment', () => {
    const d = parse('  A --> B : reads 3.5" disks\n  class C\n  D --> E %% a " quote\n  class F\n  note "two\n  lines"');
    expect(d.relations[0].label).toBe('reads 3.5" disks');
    expect([...d.classes.keys()]).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    expect(d.notes[0].text).toBe('two\n  lines');
  });

  it('gives each loop on one class a route of its own, and its label room', () => {
    const s = scene('  A --> A : first\n  A ..> A : second\n  A --> A : third');
    const loops = s.shapes.filter(x => x.kind === 'path').map(x => x.kind === 'path' ? x.d : '');
    expect(new Set(loops).size).toBe(3);
    const labels = ['first', 'second', 'third'].map(l => textBox(s.shapes.find(x => x.kind === 'text' && x.lines.includes(l)) as Extract<Shape, { kind: 'text' }>));
    const a = boxOf(s.shapes, 'A');
    const box = { x0: a.x, y0: a.y, x1: a.x + a.w, y1: a.y + a.h };
    for (let i = 0; i < 3; i++) {
      expect(overlap(labels[i], box)).toBe(false);
      for (let j = i + 1; j < 3; j++) expect(overlap(labels[i], labels[j])).toBe(false);
    }
  });

  it('keeps cardinalities from overlapping one another', () => {
    for (const src of [
      '  A "1" --> "1" B : x\n  A "2" --> "2" B : y',
      '  A "1" --> "1" B\n  A "2" --> "2" B',
      '  direction LR\n  A "1" --> "1" B : x\n  A "2" --> "2" B : y\n  A "3" --> "3" B : z',
      '  A "one" --> "one" B : p\n  A "two" --> "two" B : q\n  A "three" --> "three" B : r',
    ]) {
      const s = scene(src);
      const cards = s.shapes.filter((x): x is Extract<Shape, { kind: 'text' }> => x.kind === 'text' && x.size === C.cardinalityFontSize).map(textBox);
      for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) expect(overlap(cards[i], cards[j]), src).toBe(false);
    }
  });

  it('reads every name in a classDef\'s list, and merges a class defined twice', () => {
    const d = parse('  classDef accent, warn fill:red\n  classDef accent stroke:blue');
    expect(d.classDefs.get('warn')).toEqual({ fill: '#ff0000' });
    expect(d.classDefs.get('accent')).toEqual({ fill: '#ff0000', stroke: '#0000ff' });
  });

  it('keeps an entity code\'s ; at the end of a line', () => {
    expect(parse('  A --> B : ends #9829;').relations[0].label).toBe('ends ♥');
    expect(parse('  classDef x fill:red;').classDefs.get('x')).toEqual({ fill: '#ff0000' });
  });

  it('keeps a class\'s generic type when a later line labels it', () => {
    expect(parse('  class Map~K~\n  class Map["Lookup"]').classes.get('Map')!.label).toBe('Lookup<K>');
  });

  it('reads spaces between a relation\'s line and its marks', () => {
    const d = parse('  A -- > B\n  C -- () D\n  E <| -- F\n  G -- o H\n  I o -- J\n  K -- * L\n  M .. |> N\n  P -- obj');
    expect(d.relations.map(r => [r.tail, r.head])).toEqual([
      ['none', 'dependency'], ['none', 'lollipop'], ['extension', 'none'], ['none', 'aggregation'], ['aggregation', 'none'],
      ['none', 'composition'], ['none', 'extension'], ['none', 'none'],
    ]);
    expect(d.classes.has('obj')).toBe(true);
    expect(d.interfaces.map(i => i.label)).toEqual(['D']);
  });
});

describe('class diagrams: review round 2', () => {
  it('reads braces in a quoted field as text, and closes each namespace a body\'s line ends', () => {
    const d = parse('  namespace N { note "{" }\n  namespace M { class `x{y` }\n  namespace A { namespace B { class C { +x }}}\n  namespace P {\n    namespace Q {\n      class R {\n        +y\n      }}}\n  class Outside');
    expect(d.notes.map(n => [n.text, n.namespace])).toEqual([['{', 'N']]);
    expect(d.classes.get('x{y')!.namespace).toBe('M');
    expect(d.classes.get('C')!).toMatchObject({ namespace: 'A.B', attributes: [{ text: '+x', classifier: '' }] });
    expect(d.classes.get('R')!.namespace).toBe('P.Q');
    expect(d.classes.get('Outside')!.namespace).toBeUndefined();
    expect(error('  namespace A { class C { +x }}}')).toBe('} without a namespace (line 2)');
  });

  it('reads a dependency mark spelled either way round, and a backtick name after an o', () => {
    const d = parse('  A -- < B\n  C > -- D\n  E -- <| F\n  G |> .. H\n  I -- o`other`');
    expect(d.relations.map(r => [r.from, r.tail, r.head, r.to])).toEqual([
      ['A', 'none', 'dependency', 'B'], ['C', 'dependency', 'none', 'D'], ['E', 'none', 'extension', 'F'],
      ['G', 'extension', 'none', 'H'], ['I', 'none', 'aggregation', 'other'],
    ]);
    expect(parse('  P -- obj').relations[0]).toMatchObject({ head: 'none', to: 'obj' });
  });
});

describe('class diagrams: code review', () => {
  it('reads a comment after a body\'s closing brace, as Mermaid\'s lexer does', () => {
    expect(error('  class A {\n    +x\n  } %% end of A\n  A --> B')).toBe('');
    expect(error('  namespace N {\n  class A {\n    +x\n  }} %% end of N')).toBe('');
  });

  it('sizes a box for its members in bold', () => {
    const member = '+aRatherLongMemberNameInBold : Type';
    const s = scene('  class A {\n    ' + member + '\n  }\n  style A font-weight:bold');
    expect(boxOf(s.shapes, 'A').w).toBeGreaterThanOrEqual(linesWidth([member], C.memberFontSize, true) + 2 * C.padX - 0.01);
  });

  it('keeps loops\' labels of different heights clear of the next class', () => {
    // The labels are spaced by the tallest, so room for their sum is too little
    const s = scene('  A --> A : one\n  A --> A : one\n  A --> A : one\n  A --> A : one\n  A --> A : two<br>lines<br>and<br>more<br>tall\n  A --> B');
    const b = boxOf(s.shapes, 'B');
    for (const t of s.shapes) {
      if (t.kind !== 'text' || !/two|one/.test(t.lines[0])) continue;
      const bottom = t.y + t.lines.length * t.lineHeight / 2;
      expect(bottom).toBeLessThanOrEqual(b.y);
    }
  });
});
