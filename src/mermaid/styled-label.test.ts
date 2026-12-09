import { describe, expect, it } from 'bun:test';
import { parseFontSize, parseStyle } from './common';
import { parseFlowchart } from './flowchart-parse';
import { renderFlowchart } from './flowchart-render';
import { sceneToPng } from './raster';
import { sceneToSvg, textLines, type Scene, type Shape } from './scene';
import { decodeStyledLabel, layoutSpans } from './styled-label';
import { runsWidth, textWidth } from './text-metrics';
import { THEME } from './theme';

const T = THEME.flowchart;
type Text = Extract<Shape, { kind: 'text' }>;

const draw = (source: string): Scene => renderFlowchart(parseFlowchart(source));
/** The text shape whose lines read `text` */
const textOf = (scene: Scene, text: string): Text =>
  scene.shapes.find((s): s is Text => s.kind === 'text' && s.lines.join('\n') === text)!;
/** The box drawn just before the text that reads `text`: its node's */
const boxOf = (scene: Scene, text: string) => {
  const i = scene.shapes.indexOf(textOf(scene, text));
  return scene.shapes[i - 1] as Extract<Shape, { kind: 'rect' }>;
};

describe('decodeStyledLabel', () => {
  it('reads a markdown string\'s emphasis', () => {
    expect(decodeStyledLabel('`**Bold words** and *italic words* plain`')).toEqual({
      text: 'Bold words and italic words plain',
      spans: [{ text: 'Bold words', bold: true }, { text: ' and ' }, { text: 'italic words', italic: true }, { text: ' plain' }],
    });
    expect(decodeStyledLabel('`__bold__ _italic_`').spans).toEqual([{ text: 'bold', bold: true }, { text: ' ' }, { text: 'italic', italic: true }]);
    expect(decodeStyledLabel('`***both*** **bold *and italic***`').spans).toEqual([
      { text: 'both', bold: true, italic: true }, { text: ' ' }, { text: 'bold ', bold: true }, { text: 'and italic', bold: true, italic: true },
    ]);
  });

  it('keeps a markdown string\'s line breaks, in and around emphasis', () => {
    expect(decodeStyledLabel('`**one\ntwo** three`')).toEqual({ text: 'one\ntwo three', spans: [{ text: 'one\ntwo', bold: true }, { text: ' three' }] });
    expect(decodeStyledLabel('`*a*\\nb`')).toEqual({ text: 'a\nb', spans: [{ text: 'a', italic: true }, { text: '\nb' }] });
    expect(decodeStyledLabel('`**a**<br>b`').text).toBe('a\nb');
  });

  it('leaves what isn\'t emphasis as text', () => {
    expect(decodeStyledLabel('`snake_case_name and 2 * 3 * 4`')).toEqual({ text: 'snake_case_name and 2 * 3 * 4' });
    expect(decodeStyledLabel('`**unclosed`')).toEqual({ text: '**unclosed' });
    expect(decodeStyledLabel('`\\*not italic\\*`')).toEqual({ text: '*not italic*' });
    // An emoji beside a run is one character, punctuation as CommonMark has it
    expect(decodeStyledLabel('`😀_word_😀`').spans).toEqual([{ text: '😀' }, { text: 'word', italic: true }, { text: '😀' }]);
    expect(decodeStyledLabel('`a*😀b*`')).toEqual({ text: 'a*😀b*' });
    // CommonMark's rule of three, which marked follows
    expect(decodeStyledLabel('`*foo**bar`')).toEqual({ text: '*foo**bar' });
    expect(decodeStyledLabel('`*foo**bar**baz*`').spans).toEqual([{ text: 'foo', italic: true }, { text: 'bar', bold: true, italic: true }, { text: 'baz', italic: true }]);
    // Not in a label that isn't a markdown string
    expect(decodeStyledLabel('**plain**')).toEqual({ text: '**plain**' });
  });

  it('reads <b>, <strong>, <i> and <em> as Mermaid\'s HTML labels draw them', () => {
    expect(decodeStyledLabel('<b>HTML bold</b> and <i>HTML italic</i>')).toEqual({
      text: 'HTML bold and HTML italic',
      spans: [{ text: 'HTML bold', bold: true }, { text: ' and ' }, { text: 'HTML italic', italic: true }],
    });
    expect(decodeStyledLabel('<STRONG>a <em>b</em></STRONG>').spans).toEqual([{ text: 'a ', bold: true }, { text: 'b', bold: true, italic: true }]);
    // In a markdown string too, inside its emphasis
    expect(decodeStyledLabel('`**a <i>b</i>**`').spans).toEqual([{ text: 'a ', bold: true }, { text: 'b', bold: true, italic: true }]);
  });

  it('reads sizes: <small>, <big> and a span\'s font-size, nested', () => {
    expect(decodeStyledLabel('a <small>b</small> <big>c</big>').spans).toEqual([
      { text: 'a ' }, { text: 'b', size: { scale: 1 / 1.2 } }, { text: ' ' }, { text: 'c', size: { scale: 1.2 } },
    ]);
    expect(decodeStyledLabel('<span style="font-size:20px; font-weight: bold">a <small>b</small></span>').spans).toEqual([
      { text: 'a ', bold: true, size: { px: 20 } }, { text: 'b', bold: true, size: { px: 20 / 1.2 } },
    ]);
    expect(decodeStyledLabel("<b>a <span style='font-weight:normal;font-style:italic'>b</span></b>").spans).toEqual([
      { text: 'a ', bold: true }, { text: 'b', bold: false, italic: true },
    ]);
    // Its quotes as Mermaid's #quot;, which a double-quoted label needs
    expect(decodeStyledLabel('<span style=#quot;font-size:20px#quot;>a</span>').spans).toEqual([{ text: 'a', size: { px: 20 } }]);
    // Shares of shares, however huge and tiny, stay a size in range
    const nested = decodeStyledLabel("<span style='font-size:1e300em'><span style='font-size:1e300em'><span style='font-size:1e-323%'>x</span></span></span>");
    const size = layoutSpans(nested.spans!, { size: 14, lineHeight: 18, bold: false, italic: false }, 200).runs[0][0].size;
    expect(size).toBeGreaterThanOrEqual(1);
    expect(size).toBeLessThanOrEqual(100);
    // A span with no style styles nothing
    expect(decodeStyledLabel('<span class="x">plain</span>')).toEqual({ text: 'plain' });
  });

  it('keeps other tags, escaped tags and stray closers as they were', () => {
    expect(decodeStyledLabel('<u>under</u> a<b')).toEqual({ text: '<u>under</u> a<b' });
    expect(decodeStyledLabel('&lt;b&gt;x&lt;/b&gt;')).toEqual({ text: '<b>x</b>' });
    expect(decodeStyledLabel('a</b> b')).toEqual({ text: 'a b' });
    expect(decodeStyledLabel('#quot;<b>x</b>#quot;')).toEqual({ text: '"x"', spans: [{ text: '"' }, { text: 'x', bold: true }, { text: '"' }] });
  });
  it('reads a label of many delimiters or tags in time near its length', () => {
    for (const raw of ['`' + '*'.repeat(20000) + ' a*'.repeat(20000) + '`', '`' + 'a* '.repeat(40000) + '`', '<b>'.repeat(20000) + 'x' + '</i>'.repeat(20000)]) {
      const start = performance.now();
      decodeStyledLabel(raw);
      // Each takes some milliseconds; looking back over every delimiter or
      // tag for each would take seconds
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });
});

describe('parseFontSize', () => {
  it('reads CSS sizes, and not a unitless number', () => {
    expect(parseFontSize('22px')).toEqual({ px: 22 });
    expect(parseFontSize('12pt')).toEqual({ px: 16 });
    expect(parseFontSize('1.5em')).toEqual({ scale: 1.5 });
    expect(parseFontSize('80%')).toEqual({ scale: 0.8 });
    expect(parseFontSize('smaller')).toEqual({ scale: 1 / 1.2 });
    expect(parseFontSize('large')).toEqual({ px: 18 });
    expect(parseFontSize('22')).toBeUndefined();
    expect(parseFontSize('-3px')).toBeUndefined();
    expect(parseFontSize('9999px')).toEqual({ px: 100 });
    expect(parseStyle('font-size:22px,font-weight:bold').fontSize).toEqual({ px: 22 });
  });
});

describe('layoutSpans', () => {
  const base = { size: 14, lineHeight: 18, bold: false, italic: false };

  it('measures each piece in its face and size', () => {
    const l = layoutSpans([{ text: 'Bold', bold: true }, { text: ' and ' }, { text: 'italic', italic: true }, { text: ' big', size: { px: 28 } }], base, 1000);
    expect(l.lines).toEqual(['Bold and italic big']);
    const expected = textWidth('Bold', 14, true) + textWidth(' and ', 14) + textWidth('italic', 14, false, true) + textWidth(' big', 28);
    expect(l.width).toBeCloseTo(expected, 6);
    expect(l.width).toBeCloseTo(runsWidth(l.runs[0]), 6);
    // Taller in proportion to its largest text
    expect(l.height).toBeCloseTo(18 * 2, 6);
  });

  it('wraps between words, a word kept whole across its pieces', () => {
    const spans = [{ text: 'alpha beta gam' }, { text: 'ma', bold: true }, { text: ' delta epsilon zeta' }];
    const l = layoutSpans(spans, base, textWidth('alpha beta gamma', 14, true) + 1);
    expect(l.lines[0]).toBe('alpha beta gamma');
    expect(l.runs[0]).toEqual([{ text: 'alpha beta gam', bold: false, italic: false, size: 14 }, { text: 'ma', bold: true, italic: false, size: 14 }]);
    expect(l.lines.slice(1).join(' ')).toBe('delta epsilon zeta');
  });

  it('keeps a label\'s own lines, as wrapLabel does', () => {
    // Wider than the width to wrap at, but not half again as wide
    const l = layoutSpans([{ text: 'one two three four five six\nseven', bold: true }], base, textWidth('one two three four five six', 14, true) / 1.2);
    expect(l.lines).toEqual(['one two three four five six', 'seven']);
  });
});

describe('styled flowchart labels', () => {
  const repro = [
    'flowchart TB',
    '  A["`**Bold words** and *italic words* plain`"] --> B["<b>HTML bold</b> and <i>HTML italic</i>"]',
    '  B --> C[Class styled]',
    '  C --> D[Style statement]',
    '  classDef big font-size:22px,font-weight:bold,font-style:italic',
    '  class C big',
    '  style D font-size:9px,font-weight:bold,fill:#eee',
  ].join('\n');

  it('draws a node at the font-size its classDef, class or style gives it, its box sized to it', () => {
    const scene = draw(repro);
    const c = textOf(scene, 'Class styled'), d = textOf(scene, 'Style statement');
    expect([c.size, c.bold, c.italic, c.lineHeight]).toEqual([22, true, true, T.lineHeight * 22 / T.fontSize]);
    expect([d.size, d.bold, d.lineHeight]).toEqual([9, true, T.lineHeight * 9 / T.fontSize]);
    expect(boxOf(scene, 'Class styled').w).toBeCloseTo(textWidth('Class styled', 22, true, true) + 2 * T.padX, 6);
    expect(boxOf(scene, 'Class styled').h).toBeCloseTo(T.lineHeight * 22 / T.fontSize + 2 * T.padY, 6);
    expect(boxOf(scene, 'Style statement').h).toBeCloseTo(T.lineHeight * 9 / T.fontSize + 2 * T.padY, 6);
    expect(boxOf(scene, 'Style statement').paint.fill).toBe('#eeeeee');
    const svg = sceneToSvg(scene);
    expect(svg).toContain('font-size="22" font-weight="bold" font-style="italic" text-anchor="middle" fill="#1b2430">Class styled</text>');
    expect(svg).toContain('font-size="9" font-weight="bold" text-anchor="middle" fill="#1b2430">Style statement</text>');
  });

  it('draws some words bold or italic, the box measured with their faces', () => {
    const scene = draw(repro);
    const a = textOf(scene, 'Bold words and italic words plain');
    expect(a.runs).toEqual([[
      { text: 'Bold words', bold: true, italic: false, size: 14 }, { text: ' and ', bold: false, italic: false, size: 14 },
      { text: 'italic words', bold: false, italic: true, size: 14 }, { text: ' plain', bold: false, italic: false, size: 14 },
    ]]);
    expect(boxOf(scene, a.lines[0]).w).toBeCloseTo(runsWidth(a.runs![0]) + 2 * T.padX, 6);
    // Wider than the same words drawn plain
    expect(runsWidth(a.runs![0])).toBeGreaterThan(textWidth(a.lines[0], 14));
    const svg = sceneToSvg(scene);
    expect(svg).toContain('<tspan font-weight="bold">Bold words</tspan> and <tspan font-style="italic">italic words</tspan> plain');
    expect(svg).toContain('<tspan font-weight="bold">HTML bold</tspan> and <tspan font-style="italic">HTML italic</tspan>');
    expect(svg).not.toContain('&lt;b&gt;');
  });

  it('draws some words at a size of their own, each line as tall as its largest', () => {
    const scene = draw('flowchart TB\n  A["`one <span style=\'font-size:28px\'>big</span>\ntwo <small>small</small>`"]');
    const t = textOf(scene, 'one big\ntwo small');
    const lines = textLines(t);
    expect(lines.map(l => l.height)).toEqual([T.lineHeight * 2, T.lineHeight]);
    expect(lines[1].runs[1]).toEqual({ text: 'small', bold: false, italic: false, size: 14 / 1.2 });
    expect(boxOf(scene, t.lines.join('\n')).h).toBeCloseTo(T.lineHeight * 3 + 2 * T.padY, 6);
    const svg = sceneToSvg(scene);
    expect(svg).toContain('one <tspan font-size="28">big</tspan></tspan>');
    expect(svg).toContain('two <tspan font-size="11.67">small</tspan></tspan>');
  });

  it('styles edge labels by linkStyle and their own markup', () => {
    const scene = draw('flowchart LR\n  A -- "<b>yes</b> <small>maybe</small>" --> B\n  B -->|no| C\n  linkStyle 1 font-size:20px,font-style:italic');
    const yes = textOf(scene, 'yes maybe');
    expect(yes.runs![0].map(r => [r.text, r.bold, r.size])).toEqual([['yes', true, T.labelFontSize], [' ', false, T.labelFontSize], ['maybe', false, T.labelFontSize / 1.2]]);
    const no = textOf(scene, 'no');
    expect([no.size, no.italic, no.lineHeight]).toEqual([20, true, T.labelLineHeight * 20 / T.labelFontSize]);
  });

  it('styles a subgraph\'s title by its markup and style', () => {
    const scene = draw('flowchart TB\n  subgraph S ["<i>Italic</i> title"]\n    A\n  end\n  style S font-size:20px');
    const t = textOf(scene, 'Italic title');
    expect([t.size, t.bold]).toEqual([20, true]);
    expect(t.runs![0].map(r => [r.text, r.bold, r.italic])).toEqual([['Italic', true, true], [' title', true, false]]);
  });

  it('reads a span\'s style in single quotes or #quot; in a quoted label, and in an unquoted one', () => {
    for (const label of ['["a <span style=\'font-size:20px\'>b</span>"]', '["a <span style=#quot;font-size:20px#quot;>b</span>"]', '[a <span style="font-size:20px">b</span>]']) {
      expect(textOf(draw('flowchart TB\n  A' + label), 'a b').runs![0][1]).toEqual({ text: 'b', bold: false, italic: false, size: 20 });
    }
  });

  it('reads a subgraph title whose markdown string runs over lines', () => {
    const scene = draw('flowchart TB\n  subgraph S ["`**bold\ntitle**`"]\n    A\n  end');
    expect(textOf(scene, 'bold\ntitle').runs!.map(l => l.map(r => [r.text, r.bold]))).toEqual([[['bold', true]], [['title', true]]]);
  });

  it('leaves labels without styling as they were drawn', () => {
    const scene = draw('flowchart LR\n  A[Plain] --> B["`Plain too`"]');
    expect(textOf(scene, 'Plain').runs).toBeUndefined();
    expect(textOf(scene, 'Plain too').runs).toBeUndefined();
    expect(sceneToSvg(scene)).not.toContain('<tspan');
  });

  it('draws styled runs in the PNG, each in its face', () => {
    const plain = sceneToPng(draw('flowchart LR\n  A["Bold words"]'), 1);
    const bold = sceneToPng(draw('flowchart LR\n  A["<b>Bold</b> words"]'), 1);
    expect(Buffer.from(bold).equals(Buffer.from(plain))).toBe(false);
  });
});
