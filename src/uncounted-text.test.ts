import { describe, expect, test } from 'bun:test';
import type { EmbedResolver } from './embed-preprocess';
import { sectionWordCounts } from './section-word-counts';
import { fastestRun, GROWTH_LIMIT, growthOverSixteenfold } from './test-timing';
import { countAcceptedWords, countWords } from './word-tally';

/** Both counts of `text`, which has no changes in it */
function words(text: string): number {
  const count = countWords(text);
  expect(countAcceptedWords(text)).toBe(count);
  return count;
}

const PIPE = '| Region | Rate |\n|---|---|\n| North west | 4 {{< var n digits=1 >}} |';
const GRID = '+-------+-------+\n| A b   | c     |\n+=======+=======+\n| d e   | f     |\n|       | g h   |\n+-------+-------+';
const HTML = '<table>\n<caption>Rates here</caption>\n<tr><th>A b</th></tr>\n<tr><td>c d</td></tr>\n</table>';

describe('shortcodes', () => {
  test('count as one word each, with the text they touch', () => {
    expect(words('Rate {{< var planned.married.1965 format=pct-ci >}} here.')).toBe(3);
    expect(words('In ({{< cell Table_2.B2 digits=1 >}}, {{<var n>}}).')).toBe(3);
    expect(words('{{< var a >}}–{{< var b >}}')).toBe(1);
    expect(words('a\n\n{{< pagebreak >}}\n\n`{{< meta title >}}` b')).toBe(4);
    expect(countWords('a {~~{{< var a digits=1 >}}~>{{< var b digits=2 >}}~~}')).toBe(2);
    expect(countAcceptedWords('a {++{{< var a digits=1 >}} b++}')).toBe(3);
  });

  test('are text where the line doesn\'t close them', () => {
    expect(words('a {{< var n\n>}} b')).toBe(6);
  });
});

describe('tables', () => {
  test('of each format count nothing, nor what holds them', () => {
    for (const table of [PIPE, GRID, HTML, '<div>\n' + HTML + '\n</div>']) {
      expect(words('One two.\n\n' + table + '\n\nThree.')).toBe(3);
      expect(words(table)).toBe(0);
    }
    expect(words('One two.\n\n> ' + PIPE.replace(/\n/g, '\n> ') + '\n\nThree.')).toBe(3);
    expect(words('a[^1]\n\n[^1]: Note.\n\n    ' + PIPE.replace(/\n/g, '\n    ') + '\n\nb')).toBe(4);
    expect(words('One two.\r\n\r\n' + PIPE.replace(/\n/g, '\r\n') + '\r\n\r\nThree.')).toBe(3);
  });

  test('leave in a note defined between two of their rows', () => {
    expect(words('See rates.[^1]\n\n| A |\n|---|\n| B |\n[^1]: Three note words\n| C |')).toBe(6);
  });

  test('that a data file holds count nothing, but a section of the paper does', () => {
    expect(words('a\n\n<!-- embed: data.csv -->\n\n{{< include "my data.xlsx" sheet=B >}}\n\n<!-- embed: t.md tables-only=true -->\n\nb')).toBe(2);
    expect(words('{{< include part.md >}}')).toBe(1);
  });

  test('shown as code count as code', () => {
    expect(words('```\n| a |\n|---|\n```')).toBe(6);
  });

  test('with changes in them count nothing', () => {
    const text = 'a\n\n| b {++c d++} |\n|---|\n| {--e--} f |\n\n: A {++new++} caption {#tbl-x}\n\ng {--h--}';
    expect(countWords(text)).toBe(3);
    expect(countAcceptedWords(text)).toBe(2);
  });
});

describe('captions', () => {
  test('of tables count nothing, but a paragraph with a colon does', () => {
    for (const table of [PIPE, GRID, HTML]) {
      expect(words('One.\n\n' + table + '\n\n: **Rates.** By region,\n2010 to 2020 {#tbl-rates}\n\nTwo.')).toBe(2);
    }
    expect(words(PIPE + '\n: Right below {#tbl-rates number="Table A#"}\n\nTwo.')).toBe(1);
    expect(words('One.\n\n<!-- embed: data.csv -->\n\n: Rates by region {#tbl-rates}')).toBe(1);
    expect(words(': Just text')).toBe(3);
  });

  test('of images count nothing, nor their paths and attributes', () => {
    expect(words('One.\n\n![**Rates** by [region](u) and `a ] b`.[@smith2020]](<my map.png>){#fig-map width=5in fig-alt="A map"}\n\nTwo.')).toBe(2);
    expect(words('See ![an icon here](i.png){width=10} and ![more alt][ref] now.\n\n[ref]: i.png')).toBe(5);
    expect(words('> Quoted ![a\n> b c](x.png) text\n\n# Head ![a b](x.png) end #')).toBe(7);
    expect(words('a[^n]\n\n[^n]: Note ![b c][ref] text.\n\n[ref]: x.png')).toBe(6);
    expect(words('a <img src="x.png" alt="b c"> d\n\n<img src="x.png" alt="b c">')).toBe(2);
    expect(countAcceptedWords('![a {--b--} c](x.png){#fig-x} {++![d e](y.png) f++}')).toBe(1);
  });

  test('of images are found past a tab, and the text around one in HTML counts', () => {
    expect(words('1. item\n\n\t![A long caption\n\tthat wraps](x.png){#fig-x width=3}\n\n\tafter')).toBe(3);
    expect(words('- see ![a b\n\tc d](x.png) now')).toBe(3);
    expect(words('<img src="x.png" alt="b c">\nThe rates rose.\n\nNext.')).toBe(4);
    expect(words('<p align="center">\n<img src="x.png"\n  alt="b c">\n</p>')).toBe(3);
    expect(words('{{< var x "![a b](c) d e" >}} end')).toBe(2);
  });

  test('no image is read in code, an equation or a comment', () => {
    expect(words('`![a b](c)` $![a b](c)$ <!-- ![a b](c) --> \\![a b](c)')).toBe(6);
  });

  test('of diagrams count nothing, nor does their code', () => {
    const code = '%%| label: fig-flow\n%%| fig-cap: "Patient flow here"\nflowchart LR\n\n  A[Two words] --> B';
    for (const info of ['mermaid', '{mermaid}']) {
      expect(words('One.\n\n```' + info + '\n' + code + '\n```\n\nTwo.')).toBe(2);
      expect(words('- One.\n\n  ~~~' + info + '\n  A --> B\n  ~~~\n\nTwo.')).toBe(3);
    }
    expect(words('A mermaid.\n\n```\nflowchart LR\n```')).toBe(6);
  });

  test('in a caption\'s style count nothing, as other styles do', () => {
    const block = (style: string) => 'One.\n\n<!-- style: ' + style + ' -->\n**Figure 1. A map.**\n\nMore of it.\n<!-- /style -->\n\nTwo.';
    for (const style of ['figure-caption', 'table-caption']) expect(words(block(style))).toBe(2);
    expect(words('---\nfig-cap-style: legend\nstyles:\n  legend:\n    font-size: 9\n---\n' + block('legend'))).toBe(2);
    expect(words(block('legend'))).toBeGreaterThan(2);
  });
});

describe('HTML comments', () => {
  test('count nothing, on lines of their own or in text', () => {
    expect(words('One.\n\n<!-- a b\n\n# c\n\n| d |\n|---|\n-->\n\nTwo <!-- e\nf --> three.<!-- g -->')).toBe(3);
    expect(words('<!-- a --> one <!-- b --> two\n\n# Head <!-- c --> #\n\n> q <!-- d\n> e --> r')).toBe(8);
    expect(words('- one\n\n\t<!-- a\n\tb -->\n\n\ttwo\n\nx[^n]\n\n[^n]: Note <!-- c d --> text\n\n    <!-- e -->')).toBe(7);
    expect(words('One <!--> two <!---> three')).toBe(3);
    expect(words('One.\n\n<!-- never ends\n\nTwo.')).toBe(1);
    expect(countAcceptedWords('a <!-- b {++c++} {--d--} --> e {++<!-- f --> g++}')).toBe(3);
  });

  test('in HTML count nothing, but the text around them does', () => {
    expect(words('<div>\none <!-- a $ b --> two <!-- c\nd -->\n</div>')).toBe(4);
    expect(words('<div title="<!-- a">one</div>')).toBe(3);
    expect(words('<div title="<!-- a -->">one <!-- a --> two</div>')).toBe(5);
    expect(words('<p title="<!--">one two three</p>\n<!--\nfoo\n-->')).toBe(4);
    expect(words('- a\n\n\tUse `<!--` to start one two <!--\n\tnote --> end')).toBe(9);
    expect(words('> <!-- a\n>\n> b --> c')).toBe(2);
    expect(words('<script>\n<img src="a"> <!-- b -->\n</script>')).toBe(4);
    expect(words('<!-- style: box -->\nOne two.\n<!-- /style -->\n\n<!-- indent -->\nThree')).toBe(3);
  });

  test('shown as code, or after a backslash, count as text', () => {
    expect(words('`<!-- a -->`\n\n```html\n<!-- b -->\n```\n\n\\<!-- c -->')).toBe(11);
  });
});

test('a section leaves out its figures and tables, and the block a file left open once', () => {
  const files: Record<string, string> = {
    '/paper/figure.md': '![A long caption](x.png){#fig-x}',
    '/paper/table.md': '## Table\n\n<table>\n<tr><td>a b</td></tr>\n</table>',
    '/paper/code.md': '```\ncode',
  };
  const resolver: EmbedResolver = {
    resolveRelative: (_base, file) => '/paper/' + file,
    readFile: file => file in files ? new TextEncoder().encode(files[file]) : null,
  };
  const { total, sections } = sectionWordCounts('# One\n\nText.\n\n<!-- include: figure.md -->\n\n<!-- include: table.md -->\n\n# Two\n\n<!-- include: code.md -->\n\nEnd.', '/paper/paper.md', resolver);
  expect(total).toBe(10);
  expect(sections.map(({ heading, words }) => [heading, words])).toEqual([['One', 5], ['Table', 2], ['Two', 5]]);
});

test('counts a last line with an equation the parser reads as longer', () => {
  expect(countWords('\\begin{align}a\\end{align} ![x](y)')).toBe(countWords('\\begin{align}a\\end{align} ![x](y)\n'));
});

test('counts text of many images and unclosed brackets in time that grows with it', () => {
  for (const part of ['![a](b){', '![a](b) ', '![', '![a](b){#fig-x {{< ', '> ![a\n', '<!-- a --> ', '<!-- a', '<p>\n<p ', '<p>\n<p "\'', '<p>\n<!-- a --> <p ', '<!-- a -->\n\n', '![a](b)\n\n', '![a](b)\n']) {
    expect(growthOverSixteenfold(size => fastestRun(() => countWords(part.repeat(size))), 500)).toBeLessThan(GROWTH_LIMIT);
  }
});
