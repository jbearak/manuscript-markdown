import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { contrastRatio, MermaidError } from './common';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth, wrapText } from './text-metrics';
import { THEME } from './theme';
import { MAX_EVENTS, MAX_PERIODS, parseTimeline } from './timeline-parse';
import { renderTimeline } from './timeline-render';

const T = THEME.timeline;
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
const scene = (source: string) => renderTimeline(parseTimeline(source));
type Text = Extract<Shape, { kind: 'text' }>;
type Box = { x0: number; y0: number; x1: number; y1: number; fill: string };
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const numbers = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);
/** Each filled box: a period's, an event's or a section's */
const boxes = (s: Scene): Box[] => s.shapes.flatMap(x => {
  if (x.kind !== 'path' || !x.paint.fill || x.paint.fill === 'none') return [];
  const n = numbers(x.d);
  const xs = n.filter((_, i) => i % 2 === 0), ys = n.filter((_, i) => i % 2 === 1);
  return [{ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), fill: x.paint.fill }];
});
const textOf = (s: Scene, label: string) => {
  const t = texts(s).find(x => x.lines.join(' ') === label);
  if (!t) throw new Error('no text ' + label + ' in ' + texts(s).map(x => x.lines.join(' ')).join(' | '));
  return t;
};
/** The box `label` is written in */
const boxOf = (s: Scene, label: string): Box => {
  const t = textOf(s, label);
  const b = boxes(s).filter(x => t.x >= x.x0 && t.x <= x.x1 && t.y >= x.y0 && t.y <= x.y1);
  expect(b, label).toHaveLength(1);
  return b[0];
};
const lines = (s: Scene) => s.shapes.filter((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line');
const arrowheads = (s: Scene) => s.shapes.filter((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon');

const SOCIAL = 'timeline\n    title History of Social Media Platform\n    2002 : LinkedIn\n    2004 : Facebook\n         : Google\n    2005 : YouTube\n    2006 : Twitter';
const SECTIONS = 'timeline\n    title Timeline of Industrial Revolution\n    section 17th-20th century\n        Industry 1.0 : Machinery, Water power, Steam <br>power\n        Industry 2.0 : Electricity, Internal combustion engine, Mass production\n        Industry 3.0 : Electronics, Computers, Automation\n    section 21st century\n        Industry 4.0 : Internet, Robotics, Internet of Things\n        Industry 5.0 : Artificial intelligence, Big data, 3D printing';

describe('timelines: reading', () => {
  it('reads a title, time periods and their events, on one line or continued on the next', () => {
    const t = parseTimeline(SOCIAL);
    expect(t.title).toBe('History of Social Media Platform');
    expect(t.direction).toBe('LR');
    expect(t.sections).toEqual([{ periods: [
      { label: '2002', events: ['LinkedIn'] },
      { label: '2004', events: ['Facebook', 'Google'] },
      { label: '2005', events: ['YouTube'] },
      { label: '2006', events: ['Twitter'] },
    ] }]);
    expect(parseTimeline('timeline\n  2004 : Facebook : Google\n  2005').sections[0].periods)
      .toEqual([{ label: '2004', events: ['Facebook', 'Google'] }, { label: '2005', events: [] }]);
  });

  it('groups periods in sections, and keeps a colon without a space after it in an event', () => {
    const t = parseTimeline(SECTIONS);
    expect(t.sections.map(s => s.title)).toEqual(['17th-20th century', '21st century']);
    expect(t.sections[0].periods.map(p => p.label)).toEqual(['Industry 1.0', 'Industry 2.0', 'Industry 3.0']);
    expect(t.sections[0].periods[0].events).toEqual(['Machinery, Water power, Steam\npower']);
    expect(parseTimeline('timeline\n  Day 1 : Meet at 10:30 : Lunch').sections[0].periods[0].events).toEqual(['Meet at 10:30', 'Lunch']);
    // Periods before the first section, and a section with none
    const early = parseTimeline('timeline\n  1990 : a\n  section Later\n  section Last\n  2000 : b');
    expect(early.sections).toEqual([
      { periods: [{ label: '1990', events: ['a'] }] },
      { title: 'Later', periods: [] },
      { title: 'Last', periods: [{ label: '2000', events: ['b'] }] },
    ]);
  });

  it('reads the direction after the header, and keywords in any case', () => {
    expect(parseTimeline('timeline TD\n  a : b').direction).toBe('TD');
    expect(parseTimeline('timeline LR\n  a : b').direction).toBe('LR');
    const t = parseTimeline('TIMELINE td\n  TITLE Big\n  SECTION One\n  a : b');
    expect(t).toMatchObject({ direction: 'TD', title: 'Big', sections: [{ title: 'One' }] });
  });

  it('drops comments, directives and accessibility lines, keeping # and entity codes in text', () => {
    const t = parseTimeline([
      'timeline', '  %% a comment', '  %%{init: {"theme": "forest"}}%%', '  # also a comment', '  accTitle: Pets',
      '  accDescr: Two lines', '  accDescr {', '    over', '    lines', '  }', '  title #my#title#',
      '  section #a#bc-123#', '  task1: #ev#ent1# : C#amp;A', '  2002 # the rest is a comment',
    ].join('\n'));
    expect(t.title).toBe('#my#title#');
    expect(t.sections).toEqual([{ title: '#a#bc-123#', periods: [{ label: 'task1', events: ['#ev#ent1#', 'C&A'] }, { label: '2002', events: [] }] }]);
  });

  it('breaks text at <br> and runs of blanks into one', () => {
    const t = parseTimeline('timeline\n  section 2023 Q1 <br> Release\n  Bullet   1 : sub-point <br> 3a');
    expect(t.sections[0].title).toBe('2023 Q1\nRelease');
    expect(t.sections[0].periods[0]).toEqual({ label: 'Bullet 1', events: ['sub-point\n3a'] });
  });

  it('refuses what Mermaid\'s grammar refuses, on its line', () => {
    expect(error('timeline\n  : orphan')).toBe('An event needs a time period before it (line 2)');
    expect(error('timeline\n  2002 :')).toBe('Unexpected ":" (line 2)');
    expect(error('timeline\n  10:30 : coffee')).toBe('Unexpected ":30 : coffee" (line 2)');
    expect(error('timeline\n  a : b\n  timeline\n  c : d')).toBe('Unexpected "timeline" (line 3)');
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\ntimeline\n  : e')).toMatch(/\(line 6\)$/);
  });

  it('draws no picture of a timeline with no periods or sections, and refuses too many', () => {
    expect(renderMermaid('timeline\n  title Nothing yet')).toEqual({ ok: false, error: 'Empty diagram' });
    const periods = Array.from({ length: MAX_PERIODS + 1 }, (_, i) => '  p' + i).join('\n');
    expect(error('timeline\n' + periods)).toBe('Too many time periods to draw (at most ' + MAX_PERIODS + ') (line ' + (MAX_PERIODS + 2) + ')');
    const events = '  p\n' + Array.from({ length: MAX_EVENTS + 1 }, (_, i) => '  : e' + i).join('\n');
    expect(error('timeline\n' + events)).toBe('Too many events to draw (at most ' + MAX_EVENTS + ') (line ' + (MAX_EVENTS + 3) + ')');
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('2002', ' : ', ':', ': ', 'a', 'title x', 'section s', 'accTitle: t', 'accDescr {', '}', 'timeline', 'TD', '%%', '%%{init: {}}%%', '#', '#amp;', '<br>', '\n', ' ', '\t');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(''), noise]) {
        try {
          parseTimeline('timeline\n' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        expect(() => renderMermaid('timeline\n' + body)).not.toThrow();
      }
    }), { numRuns: 400 });
  });
});

describe('timelines: drawing left to right', () => {
  it('puts the periods in a row, left to right in the order written, alike in size', () => {
    const s = scene(SOCIAL);
    const row = ['2002', '2004', '2005', '2006'].map(l => boxOf(s, l));
    for (let i = 1; i < row.length; i++) {
      expect(row[i].y0).toBe(row[0].y0);
      expect(row[i].y1).toBe(row[0].y1);
      expect(row[i].x0).toBeGreaterThan(row[i - 1].x1);
      expect(row[i].x1 - row[i].x0).toBe(row[0].x1 - row[0].x0);
    }
  });

  it('stacks each period\'s events below it in order, under a line across with an arrow', () => {
    const s = scene(SOCIAL);
    const period = boxOf(s, '2004');
    const [fb, google] = [boxOf(s, 'Facebook'), boxOf(s, 'Google')];
    expect([fb.x0, fb.x1]).toEqual([period.x0, period.x1]);
    expect([google.x0, google.x1]).toEqual([period.x0, period.x1]);
    expect(fb.y0).toBeGreaterThan(period.y1);
    expect(google.y0).toBeGreaterThan(fb.y1);
    // The line across: between the periods and the events, from left of the
    // first to past the last, with an arrowhead at its end
    const axis = lines(s).find(l => l.y1 === l.y2)!;
    expect(axis.y1).toBeGreaterThan(period.y1);
    expect(axis.y1).toBeLessThan(fb.y0);
    expect(axis.x1).toBeLessThan(boxOf(s, '2002').x0);
    expect(axis.x2).toBeGreaterThan(boxOf(s, '2006').x1);
    expect(arrowheads(s).some(p => p.points.some(([x, y]) => x > axis.x2 && Math.abs(y - axis.y1) < 0.01))).toBe(true);
  });

  it('joins each period to its events by a dashed line down its middle, ending alike below the deepest', () => {
    const s = scene(SOCIAL);
    const down = lines(s).filter(l => l.x1 === l.x2);
    expect(down).toHaveLength(4);
    for (const [l, label] of down.map((l, i) => [l, ['2002', '2004', '2005', '2006'][i]] as const)) {
      const b = boxOf(s, label);
      expect(l.x1).toBeCloseTo((b.x0 + b.x1) / 2, 5);
      expect(l.y1).toBeCloseTo(b.y1, 5);
      expect(l.paint.dash?.length).toBeGreaterThan(0);
      expect(l.y2).toBe(down[0].y2);
    }
    expect(down[0].y2).toBeGreaterThan(boxOf(s, 'Google').y1);
    // Drawn before the boxes, so none crosses one's text
    const firstBox = s.shapes.findIndex(x => x.kind === 'path' && x.paint.fill !== 'none');
    expect(s.shapes.indexOf(down[3])).toBeLessThan(firstBox);
  });

  it('gives each period and its events their own color without sections, in the palette\'s order', () => {
    const s = scene(SOCIAL);
    ['2002', '2004', '2005', '2006'].forEach((l, i) => expect(boxOf(s, l).fill).toBe(THEME.categorical[i]));
    expect(boxOf(s, 'Google').fill).toBe(THEME.categorical[1]);
    const many = scene('timeline\n' + Array.from({ length: 14 }, (_, i) => '  p' + i).join('\n'));
    expect(boxOf(many, 'p13').fill).toBe(THEME.categorical[1]);
  });

  it('heads each section with a box across its periods, all of it in the section\'s color', () => {
    const s = scene(SECTIONS);
    const first = boxOf(s, '17th-20th century'), second = boxOf(s, '21st century');
    expect(first.x0).toBe(boxOf(s, 'Industry 1.0').x0);
    expect(first.x1).toBe(boxOf(s, 'Industry 3.0').x1);
    expect(second.x0).toBe(boxOf(s, 'Industry 4.0').x0);
    expect(second.x1).toBe(boxOf(s, 'Industry 5.0').x1);
    expect(first.y1).toBeLessThan(boxOf(s, 'Industry 1.0').y0);
    expect(second.y0).toBe(first.y0);
    for (const l of ['17th-20th century', 'Industry 2.0', 'Electricity, Internal combustion engine, Mass production']) {
      expect(boxOf(s, l).fill).toBe(THEME.categorical[0]);
    }
    expect(boxOf(s, 'Industry 5.0').fill).toBe(THEME.categorical[1]);
  });

  it('draws sections with no periods as their boxes, as Mermaid does, both ways', () => {
    for (const dir of ['', ' TD']) {
      const r = renderMermaid('timeline' + dir + '\n  title Plans\n  section First\n  section Second');
      expect(r.ok, dir).toBe(true);
      if (!r.ok) continue;
      const s = r.diagram.scene;
      expect(boxOf(s, 'First').fill).toBe(THEME.categorical[0]);
      expect(boxOf(s, 'Second').fill).toBe(THEME.categorical[1]);
      expect(boxes(s)).toHaveLength(2);
      expectInside(s);
    }
  });

    it('draws periods before the first section with no section box, in a plain color', () => {
    const s = scene('timeline\n  1990 : a\n  section Later\n  2000 : b');
    expect(boxOf(s, '1990').fill).toBe(T.plainFill);
    expect(boxOf(s, 'Later').x0).toBe(boxOf(s, '2000').x0);
    expect(boxOf(s, '2000').fill).toBe(THEME.categorical[0]);
  });

  it('wraps text to its box', () => {
    const s = scene(SECTIONS);
    const wrapped = texts(s).find(t => t.lines[0].startsWith('Electricity'))!;
    expect(wrapped.lines.length).toBeGreaterThan(2);
    for (const t of texts(s).filter(t => !t.bold)) {
      const b = boxOf(s, t.lines.join(' '));
      for (const l of t.lines) expect(textWidth(l, t.size)).toBeLessThanOrEqual(b.x1 - b.x0 - 2 * T.padX + 0.01);
      expect(t.y - t.lines.length * t.lineHeight / 2).toBeGreaterThanOrEqual(b.y0);
      expect(t.y + t.lines.length * t.lineHeight / 2).toBeLessThanOrEqual(b.y1);
    }
  });

  it('breaks a word too wide for its box across lines inside it, keeping boxes at their fitted width', () => {
    const url = 'https://example.org/a/very/long/path/to/the-release-notes-of-version-2.html';
    for (const dir of ['', ' TD']) {
      const s = scene('timeline' + dir + '\n  2002 : LinkedIn\n  2004 : ' + url + '\n  2005 : YouTube\n  2006 : Twitter');
      const t = texts(s).find(x => x.lines.join('') === url)!;
      expect(t.lines.length, dir).toBeGreaterThan(1);
      const b = boxes(s).find(x => t.x >= x.x0 && t.x <= x.x1 && t.y >= x.y0 && t.y <= x.y1)!;
      expect(b.x1 - b.x0, dir).toBe(dir ? T.eventWidth : T.boxWidth);
      for (const l of t.lines) expect(textWidth(l, T.fontSize)).toBeLessThanOrEqual(b.x1 - b.x0 - 2 * T.padX + 0.01);
      expect(s.width).toBeLessThanOrEqual(T.fitWidth);
      expectInside(s);
    }
  });

  it('wraps a section\'s title to its whole span, not one period\'s width', () => {
    const s = scene('timeline\n  section Industrialization-and-urbanization\n  a\n  b\n  c');
    expect(boxOf(s, 'a').x1 - boxOf(s, 'a').x0).toBe(T.boxWidth);
    expect(textOf(s, 'Industrialization-and-urbanization').lines).toHaveLength(1);
  });

  it('writes text in a color legible on its box, in each of the palette\'s colors and the plain one', () => {
    const legible = (s: Scene) => {
      const fills = new Set<string>();
      for (const t of texts(s).filter(t => !t.bold)) {
        const b = boxOf(s, t.lines.join(' '));
        fills.add(b.fill);
        expect(contrastRatio(b.fill, t.color), b.fill + ' ' + t.lines[0]).toBeGreaterThanOrEqual(4.5);
      }
      return fills;
    };
    const every = legible(scene('timeline\n' + THEME.categorical.map((_, i) => '  p' + i + ' : e' + i).join('\n')));
    expect([...every].sort()).toEqual([...THEME.categorical].sort());
    expect(legible(scene('timeline\n  p : e\n  section S\n  q : r')).has(T.plainFill)).toBe(true);
  });

  it('narrows boxes, to a least width, for the row to fit a 6.5-inch column', () => {
    const row = (n: number) => scene('timeline\n' + Array.from({ length: n }, (_, i) => '  p' + i + ' : e').join('\n'));
    expect(boxOf(row(3), 'p0').x1 - boxOf(row(3), 'p0').x0).toBe(T.boxWidth);
    expect(row(5).width).toBeCloseTo(T.fitWidth, 5);
    expect(boxOf(row(5), 'p0').x1 - boxOf(row(5), 'p0').x0).toBeLessThan(T.boxWidth);
    expect(boxOf(row(9), 'p0').x1 - boxOf(row(9), 'p0').x0).toBe(T.minBoxWidth);
  });

  it('puts the title above, and fits four periods in a 6.5-inch column at full size', () => {
    const s = scene(SOCIAL);
    const title = texts(s).find(t => t.bold)!;
    expect(title.lines).toEqual(['History of Social Media Platform']);
    expect(title.x).toBeCloseTo(s.width / 2, 5);
    for (const b of boxes(s)) expect(title.y + T.titleLineHeight / 2).toBeLessThanOrEqual(b.y0);
    expect(s.width).toBeLessThanOrEqual(6.5 * 96);
    expectInside(s);
    expectInside(scene(SECTIONS));
  });

  it('wraps a long title to the diagram\'s width, or the column\'s where that is less, both ways', () => {
    const long = 'A rather long title for a timeline, ' .repeat(5) + 'https://example.org/a-title-with-a-very-long-address-in-it';
    for (const [dir, body] of [['', '\n  2002 : LinkedIn'], [' TD', '\n  2002 : LinkedIn'], ['', SOCIAL.slice(SOCIAL.indexOf('\n    2002')) + '\n  2007 : a\n  2008 : b\n  2009 : c\n  2010 : d']] as const) {
      const bare = scene('timeline' + dir + body);
      const s = scene('timeline' + dir + '\n  title ' + long + body);
      expect(s.width, dir).toBe(bare.width);
      const title = texts(s).find(t => t.bold)!;
      expect(title.lines.length).toBeGreaterThan(1);
      for (const l of title.lines) expect(textWidth(l, T.titleFontSize, true)).toBeLessThanOrEqual(Math.min(s.width, T.fitWidth) - 2 * T.margin + 0.01);
      expect(title.x).toBeCloseTo(s.width / 2, 5);
      for (const b of boxes(s)) expect(title.y + title.lines.length * T.titleLineHeight / 2).toBeLessThanOrEqual(b.y0);
      expectInside(s);
    }
  });
});

describe('timelines: drawing top down', () => {
  const TD = SECTIONS.replace('timeline', 'timeline TD');

  it('stacks periods down the left of a line with an arrow, each event right of it on a dashed line', () => {
    const s = scene(TD);
    const axis = lines(s).find(l => l.x1 === l.x2 && !l.paint.dash)!;
    expect(axis.y2).toBeGreaterThan(axis.y1);
    expect(arrowheads(s).some(p => p.points.some(([x, y]) => y > axis.y2 && Math.abs(x - axis.x1) < 0.01))).toBe(true);
    const periods = ['Industry 1.0', 'Industry 2.0', 'Industry 3.0', 'Industry 4.0', 'Industry 5.0'].map(l => boxOf(s, l));
    for (let i = 0; i < periods.length; i++) {
      expect(periods[i].x1).toBeLessThan(axis.x1);
      if (i) expect(periods[i].y0).toBeGreaterThan(periods[i - 1].y1);
    }
    const event = boxOf(s, 'Internet, Robotics, Internet of Things');
    expect(event.x0).toBeGreaterThan(axis.x1);
    expect(event.y0).toBe(periods[3].y0);
    const across = lines(s).filter(l => l.y1 === l.y2);
    expect(across).toHaveLength(5);
    const toIt = across.find(l => Math.abs(l.y1 - (event.y0 + event.y1) / 2) < 0.01)!;
    expect(toIt.x1).toBe(axis.x1);
    expect(toIt.x2).toBeLessThanOrEqual(event.x0);
    expect(toIt.paint.dash?.length).toBeGreaterThan(0);
  });

  it('heads each section with a box across the line, above its periods, and fits a 6.5-inch column', () => {
    const s = scene(TD);
    const head = boxOf(s, '21st century');
    const event = boxOf(s, 'Internet, Robotics, Internet of Things');
    expect(head.x0).toBe(boxOf(s, 'Industry 4.0').x0);
    expect(head.x1).toBe(event.x1);
    expect(head.y1).toBeLessThan(boxOf(s, 'Industry 4.0').y0);
    expect(head.y0).toBeGreaterThan(boxOf(s, 'Electronics, Computers, Automation').y1);
    expect(s.width).toBeLessThanOrEqual(6.5 * 96);
    expectInside(s);
  });

  it('keeps boxes apart, both ways', () => {
    for (const src of [SOCIAL, SECTIONS, TD, SOCIAL.replace('timeline', 'timeline TD')]) {
      const s = scene(src);
      const all = boxes(s);
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
        const a = all[i], b = all[j];
        const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.01 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.01;
        expect(overlap, src.slice(0, 12) + ' ' + i + ' ' + j).toBe(false);
      }
    }
  });
});

describe('timelines: as a whole', () => {
  it('draws alike each time, and draws its PNG', () => {
    const a = renderMermaid(SECTIONS), b = renderMermaid(SECTIONS + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('timeline');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\n' + SOCIAL + '\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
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
    else if (x.kind === 'polygon') for (const p of x.points) inside(...p);
    else if (x.kind === 'line') { inside(x.x1, x.y1); inside(x.x2, x.y2); }
    else if (x.kind === 'rect') { inside(x.x, x.y); inside(x.x + x.w, x.y + x.h); }
    else if (x.kind === 'text') {
      const w = Math.max(...x.lines.map(l => textWidth(l, x.size, x.bold)));
      const left = x.anchor === 'start' ? x.x : x.anchor === 'middle' ? x.x - w / 2 : x.x - w;
      inside(left, x.y - x.lines.length * x.lineHeight / 2);
      inside(left + w, x.y + x.lines.length * x.lineHeight / 2);
    }
  }
}

describe('timelines: breaking a word too long for its box', () => {
  it('breaks between characters as drawn, never inside an emoji sequence or before a combining mark', () => {
    const coder = '\u{1F469}‍\u{1F4BB}';
    for (const pieces of [wrapText(coder.repeat(12), 14, 50, false, true), wrapText('é'.repeat(40), 14, 30, false, true)]) {
      expect(pieces.length).toBeGreaterThan(1);
      for (const piece of pieces) {
        // No piece starts with a joiner or a combining mark, nor ends with a joiner
        expect(piece).not.toMatch(/^[‍̀-ͯ]|‍$/u);
      }
    }
  });
});
