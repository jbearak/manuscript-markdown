import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { MermaidError } from './common';
import { renderMermaid } from './index';
import { MAX_CAUSES, parseIshikawa, type IshikawaNode } from './ishikawa-parse';
import { renderIshikawa } from './ishikawa-render';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const I = THEME.ishikawa;
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
const scene = (source: string) => renderIshikawa(parseIshikawa(source));
/** A node and its causes as nested arrays: [text, ...causes] */
type Tree = [string, ...Tree[]];
const tree = (n: IshikawaNode): Tree => [n.text, ...n.children.map(tree)];
const root = (source: string) => tree(parseIshikawa(source).root!);

type Text = Extract<Shape, { kind: 'text' }>;
type Line = Extract<Shape, { kind: 'line' }>;
type Rect = Extract<Shape, { kind: 'rect' }>;
type Box = { x0: number; y0: number; x1: number; y1: number };
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const lines = (s: Scene) => s.shapes.filter((x): x is Line => x.kind === 'line');
const rects = (s: Scene) => s.shapes.filter((x): x is Rect => x.kind === 'rect');
const arrowheads = (s: Scene) => s.shapes.filter((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon');
const head = (s: Scene) => s.shapes.find((x): x is Extract<Shape, { kind: 'path' }> => x.kind === 'path')!;
const numbers = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);
const textBox = (t: Text): Box => {
  const w = Math.max(...t.lines.map(l => textWidth(l, t.size, t.bold)));
  const x0 = t.anchor === 'start' ? t.x : t.anchor === 'middle' ? t.x - w / 2 : t.x - w;
  const h = t.lines.length * t.lineHeight;
  return { x0, y0: t.y - h / 2, x1: x0 + w, y1: t.y + h / 2 };
};
const rectBox = (r: Rect): Box => ({ x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h });
const textOf = (s: Scene, label: string) => {
  const t = texts(s).find(x => x.lines.join(' ') === label);
  if (!t) throw new Error('no text ' + label + ' in ' + texts(s).map(x => x.lines.join(' ')).join(' | '));
  return t;
};
const overlap = (a: Box, b: Box, slack = 0.5) => a.x0 < b.x1 - slack && b.x0 < a.x1 - slack && a.y0 < b.y1 - slack && b.y0 < a.y1 - slack;
const inside = (a: Box, b: Box) => a.x0 >= b.x0 - 0.01 && a.x1 <= b.x1 + 0.01 && a.y0 >= b.y0 - 0.01 && a.y1 <= b.y1 + 0.01;
/** Whether segment (x1,y1)-(x2,y2) passes through the inside of `b` */
const crosses = (l: Line, b: Box, slack = 1) => {
  const x0 = b.x0 + slack, x1 = b.x1 - slack, y0 = b.y0 + slack, y1 = b.y1 - slack;
  if (x0 >= x1 || y0 >= y1) return false;
  // Liang–Barsky clipping of the segment to the box
  let t0 = 0, t1 = 1;
  const dx = l.x2 - l.x1, dy = l.y2 - l.y1;
  for (const [p, q] of [[-dx, l.x1 - x0], [dx, x1 - l.x1], [-dy, l.y1 - y0], [dy, y1 - l.y1]] as const) {
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
    if (t0 > t1) return false;
  }
  return true;
};

const BLURRY = 'ishikawa-beta\n    Blurry Photo\n    Process\n        Out of focus\n        Shutter speed too slow\n        Protective film not removed\n        Beautification filter applied\n    User\n        Shaky hands\n    Equipment\n        LENS\n            Inappropriate lens\n            Damaged lens\n            Dirty lens\n        SENSOR\n            Damaged sensor\n            Dirty sensor\n    Environment\n        Subject moved too quickly\n        Too dark';
const DEEP = 'ishikawa\n  Late delivery\n  People\n    Training\n      New hires\n        Onboarding\n          Too short\n    Turnover\n  Process\n    Approvals\n      Two sign-offs\n  Tools\n  Suppliers\n    Lead time\n  Methods\n    Batch size';

/** Every label apart from every other, no bone through a label, and
 *  everything inside the picture */
function expectClean(s: Scene) {
  const boxes = rects(s).filter(r => r.w < s.width - 1).map(rectBox);
  const free = texts(s).map(textBox).filter(t => !boxes.some(b => inside(t, b)));
  const labels = [...boxes, ...free];
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) expect(overlap(labels[i], labels[j]), JSON.stringify([labels[i], labels[j]])).toBe(false);
  }
  for (const l of lines(s)) for (const b of free) expect(crosses(l, b), JSON.stringify([l, b])).toBe(false);
  const all: Box[] = [...labels, ...texts(s).map(textBox), ...lines(s).map(l => ({ x0: Math.min(l.x1, l.x2), y0: Math.min(l.y1, l.y2), x1: Math.max(l.x1, l.x2), y1: Math.max(l.y1, l.y2) }))];
  const n = numbers(head(s).d);
  all.push({ x0: Math.min(...n.filter((_, i) => i % 2 === 0)), y0: Math.min(...n.filter((_, i) => i % 2 === 1)), x1: Math.max(...n.filter((_, i) => i % 2 === 0)), y1: Math.max(...n.filter((_, i) => i % 2 === 1)) });
  for (const b of all) {
    expect(b.x0).toBeGreaterThanOrEqual(-0.01);
    expect(b.y0).toBeGreaterThanOrEqual(-0.01);
    expect(b.x1).toBeLessThanOrEqual(s.width + 0.01);
    expect(b.y1).toBeLessThanOrEqual(s.height + 0.01);
  }
}

describe('Ishikawa diagrams: reading', () => {
  it('reads the effect and its causes by indentation, as in Mermaid\'s docs', () => {
    expect(root(BLURRY)).toEqual(['Blurry Photo',
      ['Process', ['Out of focus'], ['Shutter speed too slow'], ['Protective film not removed'], ['Beautification filter applied']],
      ['User', ['Shaky hands']],
      ['Equipment', ['LENS', ['Inappropriate lens'], ['Damaged lens'], ['Dirty lens']], ['SENSOR', ['Damaged sensor'], ['Dirty sensor']]],
      ['Environment', ['Subject moved too quickly'], ['Too dark']],
    ]);
  });

  it('takes causes\' indentation from the first cause, whatever the effect\'s, as Mermaid does', () => {
    // Causes indented under the effect
    expect(root('ishikawa-beta\n    Blurry Photo\n        Process\n            Out of focus\n        User\n            Shaky hands'))
      .toEqual(['Blurry Photo', ['Process', ['Out of focus']], ['User', ['Shaky hands']]]);
    // Nothing indented
    expect(root('ishikawa-beta\nProblem\nCause A\n  Subcause A1\nCause B')).toEqual(['Problem', ['Cause A', ['Subcause A1']], ['Cause B']]);
    // The effect indented more than its causes
    expect(root('ishikawa-beta\n    Problem\nCause A\n  Subcause A1\nCause B')).toEqual(['Problem', ['Cause A', ['Subcause A1']], ['Cause B']]);
    // A cause less indented than the first is still a cause of the effect
    expect(root('ishikawa\n  E\n    A\n      a1\n  B\n      b1\n    b2')).toEqual(['E', ['A', ['a1']], ['B', ['b1']], ['b2']]);
    // A tab counts as one space, as Mermaid counts it
    expect(root('ishikawa\nE\n\tA\n\t\ta\n  b')).toEqual(['E', ['A', ['a'], ['b']]]);
  });

  it('reads the effect on the header line, the header in any case, comments, blank lines and directives', () => {
    expect(root('ISHIKAWA Effect\n  Cause')).toEqual(['Effect', ['Cause']]);
    expect(root('Ishikawa-Beta\n\n  %% a comment\n  Effect   \n%%{init: {"theme": "dark"}}%%\n\n  Cause %% not a comment\n  %%{init:\n  {}}%%\n  Other')).toEqual(['Effect', ['Cause %% not a comment'], ['Other']]);
    expect(root('ishikawa %% header comment\n  Effect')).toEqual(['Effect']);
    expect(error('ishikawa ishikawa')).toBe('Unexpected "ishikawa" (line 1)');
  });

  it('drops directives as Mermaid does: an unclosed one runs to the end, one with no name stays', () => {
    // Unclosed: the rest of the source is its arguments
    expect(root('ishikawa\nEffect\nCause %%{init: {"theme":"dark"}\nOther')).toEqual(['Effect', ['Cause']]);
    // A word for arguments ends it, with the blanks and close after it
    expect(root('ishikawa\nEffect\nA %%{wrap}%% B\nC')).toEqual(['Effect', ['A  B'], ['C']]);
    // Unclosed, it ends after its word and the blanks after it, line breaks too
    expect(root('ishikawa\nEffect\n%%{wrap foo\nOther\nMore')).toEqual(['Effect', ['Other'], ['More']]);
    expect(root('ishikawa\nEffect\nA %%{wrap foo\nOther')).toEqual(['Effect', ['A Other']]);
    expect(error('ishikawa\nEffect\n%%{wrap foo\nishikawa')).toBe('Unexpected "ishikawa" (line 4)');
    // A directive over lines joins the text either side of it into one line
    expect(root('ishikawa\nEffect\nA %%{init:\n{}}%%B\nC')).toEqual(['Effect', ['A B'], ['C']]);
    // With no name it isn't one, and a line starting %% is a comment
    expect(root('ishikawa\nEffect\nA %%{ {} }%%\n%%{ {} }%%\nC')).toEqual(['Effect', ['A %%{ {} }%%'], ['C']]);
    // Lines still counted from the source's own
    expect(error('ishikawa\nE\n%%{init:\n{}}%%\nishikawa')).toBe('Unexpected "ishikawa" (line 5)');
    // A line whose text starts past a directive, on the line where the text is
    expect(error('ishikawa\nE\n%%{init:\n{}}%%ishikawa')).toBe('Unexpected "ishikawa" (line 4)');
    expect(error('ishikawa\nE\n  %%{init:\n{}}%%ishikawa')).toBe('Unexpected "ishikawa" (line 4)');
    expect(error('ishikawa\nE\nx %%{init:\n{}}%%ishikawa')).toBe('');
  });

  it('drops many unclosed directives in linear time', () => {
    const time = (n: number) => {
      const src = 'ishikawa\nEffect\nCause ' + '%%{'.repeat(n);
      let best = Infinity;
      for (let k = 0; k < 5; k++) {
        const t = performance.now();
        // The parser, not renderMermaid, which keeps what it drew
        parseIshikawa(src);
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    time(1000);
    // Within the 50,000 characters a diagram may have
    const small = time(4000), large = time(16_000);
    expect(large).toBeLessThan(8 * small + 5);
  }, 30000);

  it('drops many named directives on one line in linear time', () => {
    const time = (n: number) => {
      const src = 'ishikawa\nEffect\nCause ' + '%%{a b '.repeat(n);
      let best = Infinity;
      for (let k = 0; k < 5; k++) {
        const t = performance.now();
        parseIshikawa(src);
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    time(500);
    // Within the 50,000 characters a diagram may have
    const small = time(1500), large = time(6000);
    expect(large).toBeLessThan(8 * small + 5);
  }, 30000);

  it('reads entity codes and <br> in a label', () => {
    expect(root('ishikawa\n  Fish #amp; chips<br>gone cold\n  Too #quot;slow#quot;')).toEqual(['Fish & chips\ngone cold', ['Too "slow"']]);
    expect(root('ishikawa\n  A<BR/>B<br />C #9829; #nosuch;')).toEqual(['A\nB\nC \u2665 #nosuch;']);
    // A number read as HTML reads one: 128 is Windows-1252's euro, 0 none
    expect(root('ishikawa\n  Cost #128; #0;')).toEqual(['Cost \u20ac \ufffd']);
  });

  it('shows backticks, markdown marks, a written \\n and HTML references as written, as Mermaid doesn\'t read them', () => {
    const cause = '`printf "%s\\n" "' + '$' + 'record"`';
    expect(root('ishikawa\n  Effect\n  ' + cause + '\n  **bold** _under_ *star*\n  a &amp; b')).toEqual(['Effect', [cause], ['**bold** _under_ *star*'], ['a &amp; b']]);
  });

  it('reads accTitle, accDescr and title as causes, as Mermaid\'s grammar has no place for them', () => {
    expect(root('ishikawa\n  Effect\n  accTitle: A\n  title B')).toEqual(['Effect', ['accTitle: A'], ['title B']]);
  });

  it('refuses a cause starting with the header word, as Mermaid\'s lexer does, on its line', () => {
    expect(error('ishikawa\n  Effect\n  Ishikawa method')).toBe('Unexpected "Ishikawa method" (line 3)');
    // Counted from the source's own first line
    expect(error('---\nconfig:\n  ishikawa:\n    diagramPadding: 4\n---\n%% note\nishikawa\n  E\n  ishikawa')).toMatch(/\(line 9\)$/);
    // The header word as Mermaid's lexer reads it: followed by a word break
    expect(error('ishikawa\n  E\n  ishikawa-review')).toBe('Unexpected "ishikawa-review" (line 3)');
  });

  it('reads the header word inside a longer word as text, as Mermaid\'s lexer does', () => {
    expect(root('ishikawa\n  Late delivery\n  ishikawa_analysis.R failed\n  IshikawaChart\n    ishikawa2 notes'))
      .toEqual(['Late delivery', ['ishikawa_analysis.R failed'], ['IshikawaChart', ['ishikawa2 notes']]]);
    // The header itself ends at a word break too: the rest of its line is the effect
    expect(root('ishikawa-betaX\n  c')).toEqual(['-betaX', ['c']]);
  });

  it('draws no picture of a diagram with no effect, and refuses too many causes', () => {
    expect(renderMermaid('ishikawa')).toEqual({ ok: false, error: 'Empty diagram' });
    expect(renderMermaid('ishikawa-beta\n\n  %% nothing yet\n')).toEqual({ ok: false, error: 'Empty diagram' });
    const many = Array.from({ length: MAX_CAUSES + 1 }, (_, i) => '  c' + i).join('\n');
    expect(error('ishikawa\n  E\n' + many)).toBe('Too many causes to draw (at most ' + MAX_CAUSES + ') (line ' + (MAX_CAUSES + 3) + ')');
  });

  it('reads diagramPadding under config: ishikawa: in the front matter', () => {
    expect(parseIshikawa('ishikawa\n  E', 1, 'config:\n  ishikawa:\n    diagramPadding: 32\n  theme: dark').padding).toBe(32);
    expect(parseIshikawa('ishikawa\n  E', 1, 'title: x\ndiagramPadding: 32').padding).toBeUndefined();
    // A comment after the value
    expect(parseIshikawa('ishikawa\n  E', 1, 'config:\n  ishikawa:\n    diagramPadding: 40 # px').padding).toBe(40);
    expect(parseIshikawa('ishikawa\n  E', 1, 'config:\n  ishikawa:\n    diagramPadding: "24"   # quoted').padding).toBe(24);
    // Quoted keys
    expect(parseIshikawa('ishikawa\n  E', 1, '"config":\n  \'ishikawa\':\n    "diagramPadding": 40 # px').padding).toBe(40);
    const plain = scene('ishikawa\n  E'), padded = renderMermaid('---\nconfig:\n  ishikawa:\n    diagramPadding: 40\n---\nishikawa\n  E');
    expect(padded.ok && padded.diagram.width).toBeCloseTo(plain.width + 2 * (40 - I.margin), 5);
  });

  it('reads diagramPadding from an init directive or flow-style front matter too, as Mermaid does', () => {
    const width = (src: string) => { const r = renderMermaid(src); if (!r.ok) throw new Error(r.error); return r.diagram.width; };
    const padded = width('---\nconfig:\n  ishikawa:\n    diagramPadding: 40\n---\nishikawa\n  E');
    expect(width('%%{init: {"ishikawa": {"diagramPadding": 40}}}%%\nishikawa\n  E')).toBe(padded);
    expect(width('---\nconfig: {ishikawa: {diagramPadding: 40}}\n---\nishikawa\n  E')).toBe(padded);
    // A directive's setting wins over the front matter's
    expect(width('---\nconfig:\n  ishikawa:\n    diagramPadding: 4\n---\n%%{init: {"ishikawa": {"diagramPadding": 40}}}%%\nishikawa\n  E')).toBe(padded);
  });

  it('holds diagramPadding to at most 1000, so a huge one still draws', () => {
    expect(parseIshikawa('ishikawa\n  E', 1, 'config: {ishikawa: {diagramPadding: 1e308}}').padding).toBe(1000);
    const r = renderMermaid('%%{init: {"ishikawa": {"diagramPadding": 1e308}}}%%\nishikawa\n  E');
    expect(r.ok && Number.isFinite(r.diagram.width) && Number.isFinite(r.diagram.height)).toBe(true);
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('ishikawa', 'ishikawa-beta', 'Effect', 'Cause', '  ', '\t', '    ', '\n', '%%', '%%{init: {}}%%', 'a b', '#amp;', '<br>', ' ', '\r\n');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(''), noise]) {
        try {
          parseIshikawa('ishikawa' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        const r = renderMermaid('ishikawa' + body);
        if (!r.ok) expect(r.error).not.toMatch(/could not be drawn/);
      }
    }), { numRuns: 400 });
  });
});

describe('Ishikawa diagrams: drawing', () => {
  it('keeps a slanted bone clear of its parent\'s label, however many lines it has', () => {
    const tall = Array.from({ length: 30 }, () => 'P').join('<br>');
    const s = scene('ishikawa\nE\nA\n  ' + tall + '\n    C');
    const parent = textBox(texts(s).find(t => t.lines.length === 30)!);
    const c = textOf(s, 'C');
    // C's bone: the slanted line ending at its label
    const bone = lines(s).find(l => l.y1 !== l.y2 && Math.abs(l.x2 - c.x) < 1e-6)!;
    for (let k = 0; k <= 200; k++) {
      const x = bone.x1 + (bone.x2 - bone.x1) * k / 200, y = bone.y1 + (bone.y2 - bone.y1) * k / 200;
      expect(x > parent.x0 && x < parent.x1 && y > parent.y0 && y < parent.y1).toBe(false);
    }
  });

  it('draws the effect as the head at the spine\'s right end, the spine level', () => {
    const s = scene(BLURRY);
    const spine = lines(s).find(l => l.paint.strokeWidth === I.spineWidth && l.y1 === l.y2 && Math.abs(l.x2 - l.x1) > 100)!;
    expect(spine).toBeDefined();
    const n = numbers(head(s).d);
    // The head's flat side on the spine's end, its bulge to the right
    expect(n[0]).toBeCloseTo(Math.max(spine.x1, spine.x2), 1);
    expect(Math.max(...n.filter((_, i) => i % 2 === 0))).toBeGreaterThan(n[0]);
    const effect = textOf(s, 'Blurry Photo');
    expect(effect.bold).toBe(true);
    expect(effect.y).toBeCloseTo(spine.y1, 5);
    expect(effect.x).toBeGreaterThan(n[0]);
  });

  it('puts causes above and below the spine in turn, right to left, each on a slanted bone with its arrowhead on the spine', () => {
    const s = scene(BLURRY);
    const spineY = textOf(s, 'Blurry Photo').y;
    const cat = ['Process', 'User', 'Equipment', 'Environment'].map(c => textOf(s, c));
    expect(cat[0].y).toBeLessThan(spineY);
    expect(cat[1].y).toBeGreaterThan(spineY);
    expect(cat[2].y).toBeLessThan(spineY);
    expect(cat[3].y).toBeGreaterThan(spineY);
    // The second pair left of the first
    expect(cat[2].x).toBeLessThan(cat[0].x);
    expect(cat[3].x).toBeLessThan(cat[1].x);
    // Each category boxed, the box clear of the spine
    for (const t of cat) {
      const box = rects(s).map(rectBox).find(b => inside(textBox(t), b))!;
      expect(box).toBeDefined();
      expect(box.y1 < spineY || box.y0 > spineY).toBe(true);
    }
    // Four bones from the spine, each with an arrowhead whose tip is on it
    const bones = lines(s).filter(l => l.paint.strokeWidth === I.boneWidth && l.y1 !== l.y2);
    expect(bones).toHaveLength(4);
    for (const b of bones) {
      expect(b.y1).toBeCloseTo(spineY, 5);
      expect(b.x2).toBeLessThan(b.x1);
      expect(arrowheads(s).some(a => a.points.some(([x, y]) => Math.abs(x - b.x1) < 0.01 && Math.abs(y - b.y1) < 0.01))).toBe(true);
    }
  });

  it('draws a cause\'s causes on level bones off its bone, and theirs slanted off those', () => {
    const s = scene(BLURRY);
    const lens = textOf(s, 'LENS'), dirty = textOf(s, 'Dirty lens');
    const level = lines(s).find(l => l.y1 === l.y2 && Math.abs(l.y1 - lens.y) < 0.01 && l.paint.strokeWidth === I.causeWidth)!;
    expect(level).toBeDefined();
    // The label left of its bone's end
    expect(lens.anchor).toBe('end');
    expect(lens.x).toBeLessThanOrEqual(Math.min(level.x1, level.x2));
    // A slanted bone from the level one out to its label
    const slant = lines(s).find(l => l.y1 === level.y1 && l.y2 !== l.y1 && Math.min(level.x1, level.x2) <= l.x1 && l.x1 <= Math.max(level.x1, level.x2) && Math.abs(l.x2 - dirty.x) < 0.01)!;
    expect(slant).toBeDefined();
    expect(arrowheads(s).some(a => a.points.some(([x, y]) => Math.abs(x - slant.x1) < 0.01 && Math.abs(y - slant.y1) < 0.01))).toBe(true);
  });

  it('fits each line of the effect inside the head\'s outline at its own height', () => {
    const long = 'Production outage after planned warehouse management system upgrade and emergency database migration interrupted ordering across multiple distribution centers for three business days';
    for (const effect of [long, 'Blurry Photo', 'A rather long effect that wraps over several lines in its head', 'Supercalifragilisticexpialidocious', 'x']) {
      const s = scene('ishikawa\n  ' + effect + '\n  People\n  Process');
      // The outline: a flat side, and a curve whose x at height y is
      // x0 + (xr - x0) * (1 - (2 (y - cy) / h)^2), as its two halves are
      // exactly Mermaid's quadratic curve
      const n = numbers(head(s).d);
      const x0 = n[0], top = n[1], bottom = n[3], xr = n[8];
      const cy = (top + bottom) / 2, h = bottom - top;
      const right = (y: number) => x0 + (xr - x0) * (1 - (2 * (y - cy) / h) ** 2);
      const t = texts(s).find(x => x.bold)!;
      expect(t.lines.join(' ')).toBe(effect);
      t.lines.forEach((l, i) => {
        const w = textWidth(l, t.size, true);
        const mid = t.y - t.lines.length * t.lineHeight / 2 + (i + 0.5) * t.lineHeight;
        for (const y of [mid - t.lineHeight / 2, mid + t.lineHeight / 2]) {
          expect(t.x - w / 2, effect + ': ' + l).toBeGreaterThanOrEqual(x0 + I.spineWidth / 2);
          expect(t.x + w / 2, effect + ': ' + l).toBeLessThanOrEqual(right(y) - I.spineWidth / 2);
        }
      });
      expectClean(s);
    }
  });

  it('keeps labels apart, bones off labels, and everything inside the picture', () => {
    expectClean(scene(BLURRY));
    expectClean(scene(DEEP));
    expectClean(scene('ishikawa\n  Effect'));
    expectClean(scene('ishikawa\n  A rather long effect that wraps over several lines in its head\n  A long category name for a cause\n  Another long category, below\n  A third\n    with a cause\n  Leaf'));
    // Causes with no causes of their own, many pairs
    expectClean(scene('ishikawa\n  E\n' + Array.from({ length: 12 }, (_, i) => '  Category number ' + i).join('\n')));
    // Many causes on one bone
    expectClean(scene('ishikawa\n  E\n  A\n' + Array.from({ length: 20 }, (_, i) => '    cause ' + i + ' that wraps onto a second line').join('\n') + '\n  B\n    b'));
  });

  it('draws alike each time, and draws its PNG', () => {
    const a = renderMermaid(BLURRY), b = renderMermaid(BLURRY + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('Ishikawa diagram');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\n' + BLURRY + '\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});
