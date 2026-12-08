import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MermaidError } from './common';
import { renderMermaid } from './index';
import { MAX_COLUMNS, MAX_TASKS, parseKanban } from './kanban-parse';
import { renderKanban } from './kanban-render';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const K = THEME.kanban;
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
const scene = (source: string, frontMatter?: string) => renderKanban(parseKanban(source, 1, frontMatter));
type Text = Extract<Shape, { kind: 'text' }>;
type Rect = Extract<Shape, { kind: 'rect' }>;
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const rects = (s: Scene) => s.shapes.filter((x): x is Rect => x.kind === 'rect');
const textOf = (s: Scene, label: string) => {
  const t = texts(s).find(x => x.lines.join(' ') === label);
  if (!t) throw new Error('no text ' + label + ' in ' + texts(s).map(x => x.lines.join(' ')).join(' | '));
  return t;
};
/** The smallest rect `label` is written in: a card, or a column for its title */
const rectOf = (s: Scene, label: string): Rect => {
  const t = textOf(s, label);
  const holding = rects(s).filter(r => t.x >= r.x && t.x <= r.x + r.w && t.y >= r.y && t.y <= r.y + r.h);
  expect(holding.length, label).toBeGreaterThan(0);
  return holding.sort((a, b) => a.w * a.h - b.w * b.h)[0];
};
const columns = (s: Scene) => rects(s).filter(r => r.paint.fill !== K.cardFill);
const cards = (s: Scene) => rects(s).filter(r => r.paint.fill === K.cardFill);

// The docs' full example
const FULL = `kanban
  Todo
    [Create Documentation]
    docs[Create Blog about the new diagram]
  [In progress]
    id6[Create renderer so that it works in all cases. We also add some extra text here for testing purposes. And some more just for the extra flare.]
  id9[Ready for deploy]
    id8[Design grammar]@{ assigned: 'knsv' }
  id10[Ready for test]
    id4[Create parsing tests]@{ ticket: MC-2038, assigned: 'K.Sveidqvist', priority: 'High' }
    id66[last item]@{ priority: 'Very Low', assigned: 'knsv' }
  id11[Done]
    id5[define getData]
    id2[Title of diagram is more than 100 chars when user duplicates diagram with 100 char]@{ ticket: MC-2036, priority: 'Very High'}
    id3[Update DB function]@{ ticket: MC-2037, assigned: knsv, priority: 'High' }

  id12[Can't reproduce]
    id3[Weird flickering in Firefox]`;
const FULL_FRONT = "config:\n  kanban:\n    ticketBaseUrl: 'https://mermaidchart.atlassian.net/browse/#TICKET#'";

describe('kanban boards: reading', () => {
  it('reads columns and the tasks indented under them, with ids and labels', () => {
    const b = parseKanban(FULL);
    expect(b.columns.map(c => [c.id, c.label])).toEqual([
      ['Todo', 'Todo'], ['In progress', 'In progress'], ['id9', 'Ready for deploy'], ['id10', 'Ready for test'],
      ['id11', 'Done'], ['id12', "Can't reproduce"],
    ]);
    expect(b.columns[0].tasks.map(t => [t.id, t.label])).toEqual([
      ['Create Documentation', 'Create Documentation'], ['docs', 'Create Blog about the new diagram'],
    ]);
    expect(b.columns[3].tasks[0]).toMatchObject({ id: 'id4', label: 'Create parsing tests', ticket: 'MC-2038', assigned: 'K.Sveidqvist', priority: 'High' });
    expect(b.columns[4].tasks[2]).toMatchObject({ ticket: 'MC-2037', assigned: 'knsv', priority: 'High' });
    expect(b.columns[2].tasks[0].ticket).toBeUndefined();
    expect(b.sectionWidth).toBe(200);
  });

  it('takes the first node\'s indent as the columns\', and puts anything deeper in the last column', () => {
    const b = parseKanban('kanban\ntodo[Todo]\n  a[A]\n      b[B, deeper]\n    c[C]\ndone[Done]');
    expect(b.columns.map(c => c.label)).toEqual(['Todo', 'Done']);
    expect(b.columns[0].tasks.map(t => t.label)).toEqual(['A', 'B, deeper', 'C']);
    expect(error('kanban\n  todo[Todo]\n    a\n done[Done]')).toBe('A column must be at the indent of the first one, "Todo" (line 4)');
  });

  it('reads every node shape Mermaid lexes, quoted and markdown strings, and labels over lines', () => {
    const b = parseKanban('kanban\n  c1(Round)\n    t1((Circle))\n    t2{{Hex}}\n    t3)Cloud(\n    t4))Bang((\n    t5("Quoted (with) brackets]")\n    t6["`**Bold** and *it*`"]\n    t7[A label\n       over lines]\n    t8[Ampersand #amp; and <br> break]\n    plain words here');
    expect(b.columns[0].label).toBe('Round');
    expect(b.columns[0].tasks.map(t => t.label)).toEqual([
      'Circle', 'Hex', 'Cloud', 'Bang', 'Quoted (with) brackets]', 'Bold and it', 'A label\nover lines', 'Ampersand & and\nbreak', 'plain words here',
    ]);
  });

  it('reads metadata as YAML, on one line or several, and ignores keys it doesn\'t draw', () => {
    const b = parseKanban('kanban\n  c\n    a[A]@{ ticket: 2038, assigned: "Jo \\"J\\" Doe", priority: \'Very Low\', icon: x }\n    b[B]@{\n      assigned: \'it\'\'s me\'\n      label: "New label"\n    }\n    d[D]@{ ticket: 0, assigned: null, priority: Medium }\n    e[E]@{ priority: \'Low\' } %% a comment');
    const [a, bb, d, e] = b.columns[0].tasks;
    expect(a).toMatchObject({ ticket: '2038', assigned: 'Jo "J" Doe', priority: 'Very Low' });
    expect(bb).toMatchObject({ label: 'New label', assigned: "it's me" });
    // Falsy values are no values, as Mermaid reads them
    expect(d.ticket).toBeUndefined();
    expect(d.assigned).toBeUndefined();
    expect(d.priority).toBe('Medium');
    expect(e.priority).toBe('Low');
    expect(error('kanban\n  c\n    a@{ shape: kanbanItem }')).toBe('No such shape: kanbanItem. Shape names should be lowercase. (line 3)');
    expect(error('kanban\n  c\n    a@{ assigned: \'open }')).toMatch(/^Can't read the metadata.*\(line 3\)$/);
    expect(error('kanban\n  c\n    a@{ a: x ^ }')).toBe('Unexpected "^ }" (line 3)');
  });

  it('reads and ignores icons, classes, comments and the ticket link', () => {
    const b = parseKanban('kanban\n  %% a comment\n  c[Col]\n  ::icon(fa fa-book)\n    a[A] %% trailing\n    :::urgent\n%%{init: {"theme": "forest"}}%%\n    b');
    expect(b.columns).toHaveLength(1);
    expect(b.columns[0].tasks.map(t => t.label)).toEqual(['A', 'b']);
    // A bare id's text runs to its line's end, %% and all, as in Mermaid
    expect(parseKanban('kanban\n  c\n    a %% b').columns[0].tasks[0].label).toBe('a %% b');
    expect(renderMermaid('---\n' + FULL_FRONT + '\n---\n' + FULL).ok).toBe(true);
    expect(error('kanban\n  ::icon(x)\n  c')).toBe('An icon or class needs a node before it (line 2)');
  });

  it('drops directives as Mermaid does before reading, over lines and after a node, lines still counted from the source', () => {
    const titles = (src: string) => parseKanban(src).columns.map(c => [c.label, c.tasks.map(t => t.label)]);
    expect(titles('kanban\n  Todo\n    a[Task]\n  %%{init: {\n  "kanban": {"sectionWidth": 300}}}%%\n  Done\n    b[B]')).toEqual([['Todo', ['Task']], ['Done', ['B']]]);
    expect(titles('kanban\n  Todo %%{init: {}}%%\n    a[Task]')).toEqual([['Todo', ['Task']]]);
    expect(error('kanban\n  Todo\n  %%{init: {\n  }}%%\n    a[Task]\n  ]')).toBe('Unexpected "]" (line 6)');
    // A comment's error line too, on a directive's lines: from the source
    expect(error('kanban\n  %%{init: {\n  }}%%\n  Todo\n    a[x]@{ shape: Bad }')).toBe('No such shape: Bad. Shape names should be lowercase. (line 5)');
  });

  it('counts a line past a directive over lines in its line from the source', () => {
    expect(error('kanban\n  Todo\n    a[x]%%{init: {\n}}%%@{ shape: Bad }')).toBe('No such shape: Bad. Shape names should be lowercase. (line 4)');
    // An error the lexer meets, too
    expect(error('kanban\n  Todo\n    a[x]%%{init: {\n}}%%@{ a: x ^ }')).toBe('Unexpected "^ }" (line 4)');
  });

  it('counts the cards columns sharing an id draw against the task limit', () => {
    // 600 tasks written, each of the two columns drawing all 600
    const half = Array.from({ length: 300 }, (_, i) => '    t' + i).join('\n');
    expect(error('kanban\n  c[One]\n' + half + '\n  c[Two]\n' + half.split('t').join('u'))).toMatch(/^Too many tasks to draw \(at most 1000\)/);
    // Fewer, drawn
    expect(error('kanban\n  c[One]\n    a\n  c[Two]\n    b')).toBe('');
  });

  it('drops a label\'s markdown emphasis around a written \\n, and keeps a ticket\'s backticks', () => {
    expect(parseKanban('kanban\n  Todo\n    a[**C:\\new**]').columns[0].tasks[0].label).toBe('C:\\new');
    const t = parseKanban("kanban\n  Todo\n    a[x]@{ ticket: '`OPS-42`', assigned: '`me`' }").columns[0].tasks[0];
    expect([t.ticket, t.assigned]).toEqual(['`OPS-42`', '`me`']);
  });

  it('takes the column width from an init directive or flow-style front matter too, as Mermaid does', () => {
    const body = 'kanban\n  c';
    expect(parseKanban(body, 1, 'config: {kanban: {sectionWidth: 260}}').sectionWidth).toBe(260);
    expect(parseKanban(body, 1, undefined, '%%{init: {"kanban": {"sectionWidth": 260}}}%%\n' + body).sectionWidth).toBe(260);
    // A directive's setting wins over the front matter's
    expect(parseKanban(body, 1, 'config:\n  kanban:\n    sectionWidth: 300', '%%{init: {"kanban": {"sectionWidth": 260}}}%%\n' + body).sectionWidth).toBe(260);
    const drawn = renderMermaid('%%{init: {"kanban": {"sectionWidth": 300}}}%%\n' + body), plain = renderMermaid(body);
    expect(drawn.ok && plain.ok && drawn.diagram.width !== plain.diagram.width).toBe(true);
  });

  it('takes the column width from the front matter', () => {
    expect(parseKanban('kanban\n  c', 1, 'config:\n  kanban:\n    sectionWidth: 260\n    ticketBaseUrl: x').sectionWidth).toBe(260);
    expect(parseKanban('kanban\n  c', 1, 'kanban:\n  sectionWidth: 260').sectionWidth).toBe(200);
    expect(parseKanban('kanban\n  c', 1, 'config:\n  kanban:\n    sectionWidth: wide').sectionWidth).toBe(200);
    expect(parseKanban('kanban\n  c', 1, 'config:\n  kanban:\n    sectionWidth: 5').sectionWidth).toBe(K.minSectionWidth);
    expect(parseKanban('kanban\n  c', 1, '"config":\n  \'kanban\':\n    "sectionWidth": 300').sectionWidth).toBe(300);
  });

  it('reads metadata in time linear in its length', () => {
    const time = (n: number) => {
      const src = 'kanban\n  c\n    a@{ reviewer' + ' '.repeat(n) + 'note: proofread, ticket: ENG-42 }';
      const t = performance.now();
      expect(parseKanban(src).columns[0].tasks[0].ticket).toBe('ENG-42');
      return performance.now() - t;
    };
    time(1000);
    const small = time(12_000), large = time(48_000);
    // Four times the length: about four times the time where it's linear, sixteen where it's quadratic
    expect(large).toBeLessThan(8 * small + 20);
  });

  it('reads long runs of line breaks in a label, and of blanks in the front matter, in time linear in them', () => {
    const time = (n: number) => {
      const t = performance.now();
      expect(parseKanban('kanban\n  c\n    a[x' + '\n'.repeat(n) + 'y]').columns[0].tasks[0].label).toBe('x\n' + '\n'.repeat(n - 1) + 'y');
      expect(parseKanban('kanban\n  c', 1, 'config:\n  kanban:\n    sectionWidth: 300' + ' '.repeat(n) + 'x').sectionWidth).toBe(200);
      return performance.now() - t;
    };
    time(1000);
    const small = time(12_000), large = time(48_000);
    expect(large).toBeLessThan(8 * small + 20);
  });

  it('opens a quote in metadata only where a value starts, and reads escapes in double quotes', () => {
    const [a, b] = parseKanban('kanban\n  c\n    a@{ assigned: O\'Connor, ticket: ENG-42 }\n    b@{ assigned: "Jo \\"J, Jr.\\" Doe", ticket: \'it\'\'s\' }').columns[0].tasks;
    expect(a).toMatchObject({ assigned: "O'Connor", ticket: 'ENG-42' });
    expect(b).toMatchObject({ assigned: 'Jo "J, Jr." Doe', ticket: "it's" });
  });

  it('reads YAML\'s escapes in double-quoted metadata', () => {
    const [a, b, c] = parseKanban('kanban\n  c\n    a@{ assigned: "L\\u00E9a", ticket: "\\x41\\\\\\/\\"B\\"\\U0001F600" }\n    b@{ assigned: "\\N\\e\\0\\a" }\n    c@{ assigned: "x\\ty\\_z\\ \\nw\\L\\P\\v\\f\\r" }').columns[0].tasks;
    expect(a).toMatchObject({ assigned: 'Léa', ticket: 'A\\/"B"\u{1F600}' });
    expect(b.assigned).toBe('\u0085\u001b\u0000\u0007');
    // Blanks and line breaks, drawn as text's blanks and breaks are
    expect(c.assigned).toBe('x y z\nw');
    expect(error('kanban\n  c\n    a@{ assigned: "\\q" }')).toMatch(/^Can't read the metadata.*\(line 3\)$/);
    expect(error('kanban\n  c\n    a@{ assigned: "\\u00G9" }')).toMatch(/^Can't read the metadata.*\(line 3\)$/);
  });

  it('reads block scalars and values over lines in metadata, and skips nested values it doesn\'t draw', () => {
    const src = 'kanban\n  c\n    a[A]@{\n      label: >-\n        Sign off on\n        the proposal\n      reviewers:\n        - ana\n        - ben\n      meta:\n        due: friday\n        tags: [x, y]\n      assigned: |\n        Ana\n        # not a comment\n\n      ticket: ENG-1\n        continued # a comment\n      priority: >-\n        High\n    }\n    b@{\n      priority: >\n        High\n      label: |2\n          indented\n        text\n    }';
    const [a, b] = parseKanban(src).columns[0].tasks;
    expect(a).toMatchObject({ label: 'Sign off on the proposal', assigned: 'Ana\n# not a comment', ticket: 'ENG-1 continued', priority: 'High' });
    // > keeps one line break at the end, so it's no priority Mermaid knows
    expect(b.priority).toBe('High\n');
    expect(b.label).toBe('indented\ntext');
    expect(scene(src).shapes.filter(x => x.kind === 'line')).toHaveLength(1);
    // A line less indented than the keys, as YAML has it
    expect(error('kanban\n  c\n    a@{\n      label: |\n    x: y\n    }')).toMatch(/^Can't read the metadata[\s\S]*\(line 3\)$/);
  });

  it('resolves plain metadata values as YAML\'s JSON schema does, and keeps quoted ones as written', () => {
    const value = (v: string) => parseKanban('kanban\n  c\n    a@{ ticket: ' + v + ' }').columns[0].tasks[0].ticket;
    const cases: Array<[string, string | undefined]> = [
      ['False', undefined], ['FALSE', undefined], ['NULL', undefined], ['Null', undefined], ['~', undefined], ['TRUE', 'true'], ['True', 'true'],
      ['00123', '123'], ['0x1F', '31'], ['-0x1A', '-26'], ['0o17', '15'], ['0b101', '5'], ['1_000', '1000'], ['+12', '12'], ['1__0', '10'],
      ['1.50', '1.5'], ['1e3', '1000'], ['12e3', '12000'], ['1.', '1'], ['.5', '0.5'], ['0123.5', '123.5'], ['1_000.5_0', '1000.5'],
      ['.inf', 'Infinity'], ['-.Inf', '-Infinity'], ['.NaN', undefined], ['0.0', undefined], ['-0', undefined], ['0x0', undefined],
      ['12345678901234567890', '12345678901234567000'],
      ['yes', 'yes'], ['1_', '1_'], ['_1', '_1'], ['0x', '0x'], ['0b', '0b'], ['1e', '1e'], ['0b12', '0b12'],
      ["'False'", 'False'], ['"00123"', '00123'], ["'~'", '~'],
    ];
    for (const [v, want] of cases) expect(value(v), v).toBe(want);
  });

  it('reads a flow sequence in metadata as one value, its items joined with commas where it\'s drawn', () => {
    const tasks = parseKanban('kanban\n  c\n    a@{ reviewers: ["Alex", "Terry"], ticket: ENG-42 }\n    b@{ assigned: [Alex, Terry] }\n    d@{ assigned: [1, ~, true, 007, \'x\', [a, "b, c"], [], 0.0, .nan], ticket: [a: b, c] }\n    e@{ priority: [High], assigned: [], ticket: [a, b,] }\n    f@{\n      assigned: [Alex,\n        Terry]\n      ticket: T-1\n    }').columns[0].tasks;
    const [a, b, d, e, f] = tasks;
    expect(a.ticket).toBe('ENG-42');
    expect(b.assigned).toBe('Alex,Terry');
    // As String() writes the list js-yaml reads
    expect(d).toMatchObject({ assigned: '1,,true,7,x,a,b, c,,0,NaN', ticket: '[object Object],c' });
    // A list is no priority Mermaid knows; an empty one shows nothing
    expect(e).toMatchObject({ priority: undefined, assigned: undefined, ticket: 'a,b' });
    expect(f).toMatchObject({ assigned: 'Alex,Terry', ticket: 'T-1' });
    expect(error('kanban\n  c\n    a@{ assigned: [a, b }')).toMatch(/^Can't read the metadata.*\(line 3\)$/);
    expect(error('kanban\n  c\n    a@{ assigned: ' + '['.repeat(5000) + ' }')).toMatch(/^Can't read the metadata.*\(line 3\)$/);
  });

  it('skips a block sequence at its key\'s indent in metadata, and reads the keys after it', () => {
    const [a] = parseKanban('kanban\n  c\n    a@{\n      reviewers:\n      - Alex\n      - name: Terry\n        role: lead\n      -\n      ticket: ENG-42\n    }').columns[0].tasks;
    expect(a.ticket).toBe('ENG-42');
    // A sequence there after a value is one YAML refuses
    expect(error('kanban\n  c\n    a@{\n      ticket: x\n      - Alex\n    }')).toMatch(/^Can't read the metadata[\s\S]*\(line 3\)$/);
  });

  it('drops # comments in metadata, after a value or on a line of their own', () => {
    const [a, b] = parseKanban('kanban\n  c\n    a@{\n      # who and when\n      priority: High # escalate today\n      assigned: \'jb # not a comment\'\n    }\n    b@{ ticket: A#1, priority: Low # a comment }').columns[0].tasks;
    expect(a).toMatchObject({ priority: 'High', assigned: 'jb # not a comment' });
    expect(b).toMatchObject({ ticket: 'A#1', priority: 'Low' });
  });

  it('reads a long number in metadata, and a front matter value after long blanks, in time linear in them', () => {
    const time = (n: number) => {
      const t = performance.now();
      expect(parseKanban('kanban\n  c\n    a@{ priority: ' + '0'.repeat(n) + '1, ticket: x }').columns[0].tasks[0].ticket).toBe('x');
      expect(parseKanban('kanban\n  c', 1, 'config:\n  kanban:\n    sectionWidth:' + ' '.repeat(n) + 'x\u2028y').sectionWidth).toBe(200);
      return performance.now() - t;
    };
    time(1000);
    const small = time(12_000), large = time(48_000);
    expect(large).toBeLessThan(8 * small + 20);
  });

  it('reads a header with blanks before it', () => {
    const b = parseKanban('  kanban\n  todo[Todo]\n    t[Sign off]');
    expect(b.columns.map(c => c.label)).toEqual(['Todo']);
    expect(b.columns[0].tasks.map(t => t.label)).toEqual(['Sign off']);
    expect(renderMermaid('  kanban\n  todo[Todo]\n    t[Sign off]').ok).toBe(true);
  });

  it('decodes entity codes in tickets and assignees, as in labels', () => {
    const t = parseKanban('kanban\n  c\n    a@{ assigned: Alex #amp; Terry, ticket: A#9829; }').columns[0].tasks[0];
    expect(t).toMatchObject({ assigned: 'Alex & Terry', ticket: 'A\u2665' });
    // Only entity codes and <br>, as Mermaid's labels for them read: no \\n escapes or markdown
    const u = parseKanban("kanban\n  c\n    a@{ assigned: 'C:\\new **x**', ticket: 'A<br>B' }").columns[0].tasks[0];
    expect(u).toMatchObject({ assigned: 'C:\\new **x**', ticket: 'A\nB' });
    // Nor in labels, where Mermaid's markdown keeps a \\n as written
    expect(parseKanban('kanban\n  c\n    a[C:\\new **bold**]').columns[0].tasks[0].label).toBe('C:\\new bold');
  });

  it('refuses what Mermaid can\'t read, naming its line', () => {
    expect(error('kanban\n  c\n    a[A] b')).toBe('Unexpected "b" (line 3)');
    expect(error('kanban\n  c\n    a[]')).toBe('Unexpected "]" (line 3)');
    expect(error('kanban\n  c\n    a{b}')).toBe('Unexpected "{b}" (line 3)');
    expect(error('kanban\n  c\n    a[x}y]')).toBe('Unexpected "}y]" (line 3)');
    expect(error('kanban\n  c\n    a["x" y]')).toBe('Unexpected "y]" (line 3)');
    expect(error('kanban\n  c\n    a[open')).toBe('Unexpected end of the diagram (line 3)');
    expect(error('kanban\n  c\n  kanban')).toBe('Unexpected "kanban" (line 3)');
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\nkanban\n  c\n    a[]')).toMatch(/\(line 7\)$/);
  });

  it('draws no picture of an empty board, and refuses too many columns or tasks', () => {
    expect(renderMermaid('kanban')).toEqual({ ok: false, error: 'Empty diagram' });
    expect(renderMermaid('kanban\n  %% nothing yet')).toEqual({ ok: false, error: 'Empty diagram' });
    const cols = Array.from({ length: MAX_COLUMNS + 1 }, (_, i) => 'c' + i).join('\n');
    expect(error('kanban\n' + cols)).toBe('Too many columns to draw (at most ' + MAX_COLUMNS + ') (line ' + (MAX_COLUMNS + 2) + ')');
    const tasks = 'c\n' + Array.from({ length: MAX_TASKS + 1 }, (_, i) => '  t' + i).join('\n');
    expect(error('kanban\n' + tasks)).toBe('Too many tasks to draw (at most ' + MAX_TASKS + ') (line ' + (MAX_TASKS + 3) + ')');
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('kanban', 'todo', '[', ']', '(', ')', '((', '))', '{{', '}}', '{', '}', '"', '`', '@{', ' ticket: ', "'", ',', '^', ':::', 'c', '::icon(', '%%', '\n', '  ', '\t', 'a', '-)', '(-', '#amp;', '<br>');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(''), noise]) {
        try {
          parseKanban('kanban\n' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        expect(() => renderMermaid('kanban\n' + body)).not.toThrow();
      }
    }), { numRuns: 400 });
  });
});

describe('kanban boards: drawing', () => {
  it('marks only the priorities it knows, not a name objects have, as constructor', () => {
    for (const p of ['constructor', 'toString', '__proto__']) {
      const r = renderMermaid('kanban\n  Todo\n    a[x]@{ priority: ' + p + ' }');
      expect(r.ok ? '' : r.error, p).toBe('');
      if (r.ok) expect(r.diagram.scene.shapes.filter(x => x.kind === 'line'), p).toEqual([]);
    }
  });

  it('puts columns side by side in the order written, each as wide as the section width, and cards in them', () => {
    const s = scene(FULL);
    const cols = ['Todo', 'In progress', 'Ready for deploy', 'Ready for test', 'Done', "Can't reproduce"].map(l => rectOf(s, l));
    for (let i = 0; i < cols.length; i++) {
      expect(cols[i].w).toBe(200);
      expect(cols[i].y).toBe(cols[0].y);
      if (i) expect(cols[i].x - (cols[i - 1].x + cols[i - 1].w)).toBeCloseTo(K.columnGap, 5);
    }
    expect(columns(s)).toHaveLength(6);
    // Each column in its own color
    expect(new Set(cols.map(c => c.paint.fill)).size).toBe(6);
    const wide = scene(FULL, 'config:\n  kanban:\n    sectionWidth: 300');
    expect(rectOf(wide, 'Done').w).toBe(300);
    expect(rectOf(wide, 'define getData').w).toBe(300 - 2 * K.cardInset);
  });

  it('stacks a column\'s cards in order below its title, and ends the column below the last', () => {
    const s = scene(FULL);
    const col = rectOf(s, 'Done');
    const title = textOf(s, 'Done');
    const stack = ['define getData', 'Title of diagram is more than 100 chars when user duplicates diagram with 100 char', 'Update DB function'].map(l => rectOf(s, l));
    expect(stack[0].y).toBeGreaterThanOrEqual(title.y + title.lineHeight / 2);
    for (let i = 0; i < stack.length; i++) {
      expect(stack[i].x).toBeCloseTo(col.x + K.cardInset, 5);
      expect(stack[i].w).toBeCloseTo(col.w - 2 * K.cardInset, 5);
      if (i) expect(stack[i].y - (stack[i - 1].y + stack[i - 1].h)).toBeCloseTo(K.cardGap, 5);
    }
    expect(col.y + col.h - (stack[2].y + stack[2].h)).toBeCloseTo(K.columnPadBottom, 5);
    // Columns are as tall as their cards make them
    expect(rectOf(s, 'In progress').h).not.toBe(col.h);
    // An empty column is its title and a little room
    const empty = scene('kanban\n  a[Empty]\n  b[Full]\n    t[Task]');
    expect(rectOf(empty, 'Empty').h).toBeLessThan(rectOf(empty, 'Full').h);
    expect(rectOf(empty, 'Empty').h).toBeGreaterThan(textOf(empty, 'Empty').lineHeight);
  });

  it('wraps a long label inside its card and the card grows to hold it', () => {
    const s = scene(FULL);
    const long = textOf(s, 'Create renderer so that it works in all cases. We also add some extra text here for testing purposes. And some more just for the extra flare.');
    expect(long.lines.length).toBeGreaterThan(3);
    const card = rectOf(s, long.lines.join(' '));
    for (const l of long.lines) expect(long.x + textWidth(l, long.size)).toBeLessThanOrEqual(card.x + card.w);
    expect(card.h).toBeGreaterThan(long.lines.length * long.lineHeight);
    expect(long.anchor).toBe('start');
  });

  it('writes the ticket under the title at the left and the assignee at the right', () => {
    const s = scene(FULL);
    const card = rectOf(s, 'Create parsing tests');
    const title = textOf(s, 'Create parsing tests');
    const ticket = textOf(s, 'MC-2038');
    const who = textOf(s, 'K.Sveidqvist');
    expect(ticket.y).toBeGreaterThan(title.y);
    expect(ticket.y).toBe(who.y);
    expect(ticket.anchor).toBe('start');
    expect(ticket.x).toBe(title.x);
    expect(who.anchor).toBe('end');
    expect(who.x).toBeLessThanOrEqual(card.x + card.w);
    expect(who.x).toBeGreaterThan(card.x + card.w / 2);
    // A card with metadata is taller than one without
    expect(card.h).toBeGreaterThan(rectOf(s, 'define getData').h);
    // A ticket and an assignee too long to share a row each have their own
    const t = scene('kanban\n  c\n    a[A]@{ ticket: PROJ-123456789, assigned: Someone With A Long Name }');
    expect(textOf(t, 'Someone With A Long Name').y).toBeGreaterThan(textOf(t, 'PROJ-123456789').y);
  });

  it('marks a card\'s priority with a line down its left edge, in Mermaid\'s colors, none for Medium', () => {
    const s = scene('kanban\n  c\n    a@{ priority: \'Very High\' }\n    b@{ priority: High }\n    m@{ priority: Medium }\n    l@{ priority: Low }\n    v@{ priority: Very Low }\n    x@{ priority: urgent }');
    const marks = s.shapes.filter((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line');
    expect(marks.map(m => m.paint.stroke)).toEqual([K.priority['Very High'], K.priority.High, K.priority.Low, K.priority['Very Low']]);
    for (const [m, label] of marks.map((m, i) => [m, ['a', 'b', 'l', 'v'][i]] as const)) {
      const card = rectOf(s, label);
      expect(m.x1).toBe(m.x2);
      expect(m.x1).toBeCloseTo(card.x + K.priorityInset, 5);
      expect(m.y1).toBeGreaterThan(card.y);
      expect(m.y2).toBeLessThan(card.y + card.h);
      expect(m.paint.strokeWidth).toBe(K.priorityWidth);
    }
  });

  it('insets a card\'s text alike whatever brackets it\'s written in, as Mermaid does', () => {
    const s = scene('kanban\n  c\n    plain\n    b[boxed]\n    r(round)\n    h{{hex}}');
    for (const l of ['plain', 'boxed', 'round', 'hex']) expect(textOf(s, l).x - rectOf(s, l).x).toBe(K.padX);
  });

  it('keeps everything inside the picture, nothing overlapping that shouldn\'t', () => {
    for (const src of [FULL, 'kanban\n  a[A column title long enough that it has to wrap over lines]\n    t[x]']) {
      const s = scene(src);
      for (const r of rects(s)) {
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(s.width);
        expect(r.y + r.h).toBeLessThanOrEqual(s.height);
      }
      const all = [columns(s), cards(s)];
      for (const group of all) for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
        const a = group[i], b = group[j];
        const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.01 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.01;
        expect(overlap).toBe(false);
      }
      // Every card inside a column, below its title
      for (const c of cards(s)) expect(columns(s).some(col => c.x >= col.x && c.x + c.w <= col.x + col.w && c.y >= col.y && c.y + c.h <= col.y + col.h)).toBe(true);
      for (const t of texts(s)) {
        expect(t.y - t.lines.length * t.lineHeight / 2).toBeGreaterThanOrEqual(0);
        expect(t.y + t.lines.length * t.lineHeight / 2).toBeLessThanOrEqual(s.height);
      }
    }
  });
});

describe('kanban boards: as a whole', () => {
  it('draws alike each time, and draws its PNG', () => {
    const a = renderMermaid(FULL), b = renderMermaid(FULL + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('Kanban board');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\n' + FULL + '\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    // Its six columns side by side, shrunk to fit the page
    expect(warnings).toEqual(['A Mermaid diagram is shrunk to fit the page, and its text is 5.3 pt, too small to read: shorten its labels, draw it in another direction where it has one, as flowchart TB for LR, or put it in a landscape section.']);
    // Drawn: a PNG with its SVG beside it
    const zip = await JSZip.loadAsync(docx);
    expect(Object.keys(zip.files).filter(f => f.startsWith('word/media/')).sort()).toEqual(['word/media/image0.png', 'word/media/image1.svg']);
    expect(await zip.file('word/document.xml')!.async('string')).toContain('<w:drawing>');
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});
