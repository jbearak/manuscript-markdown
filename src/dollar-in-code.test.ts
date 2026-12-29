import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';
import { convertDocx } from './converter';
import { computeDollarMathRegions, DOCX_DOLLAR_MATH_OPTIONS, findDollarMathAt } from './math-delimiters';
import { convertMdToDocx } from '../test/paper';
import { vscodeMath } from './preview-math-read';
import { manuscriptMarkdownPlugin } from './preview/manuscript-markdown-plugin';
import { fastestRun } from './test-timing';

/** How many equations Word gets, and its text beside them */
async function word(markdown: string) {
  const zip = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  const equation = /<m:oMath>[\s\S]*?<\/m:oMath>/g;
  return {
    equations: xml.match(equation)?.length ?? 0,
    text: [...xml.replace(equation, '').matchAll(/<w:t[ >][^<]*|<w:t>[^<]*/g)].map(match => match[0].replace(/^[^>]*>/, '')).join(''),
  };
}

/** The same of VS Code's preview, with its math extension's rules */
function preview(markdown: string) {
  const md = new MarkdownIt({ html: true, linkify: true });
  vscodeMath(md);
  md.use(manuscriptMarkdownPlugin);
  let equations = 0;
  let text = '';
  const visit = (tokens: ReturnType<MarkdownIt['parse']>) => {
    for (const token of tokens) {
      if (token.type.startsWith('math')) equations++;
      else if (token.type === 'text' || token.type === 'code_inline') text += token.content;
      if (token.children) visit(token.children);
    }
  };
  visit(md.parse(markdown, {}));
  return { equations, text };
}

describe('a dollar sign in code', () => {
  test.each([
    ['Cost ($) `$`', 'Cost ($) $'],
    ['Cost ($) and `df$a` here', 'Cost ($) and df$a here'],
    ['Cost ($) and `df$a` ($)', 'Cost ($) and df$a ($)'],
    ['US$ and `$` ', 'US$ and $'],
    ['Costs $5 and `$` ', 'Costs $5 and $'],
    ['Cost ($) `$(x) + $(y)` now', 'Cost ($) $(x) + $(y) now'],
    ['Cost ($) `` a`$ `` now', 'Cost ($) a`$ now'],
    ['Cost ($) `$` and ($) `$` now', 'Cost ($) $ and ($) $ now'],
    ['**Cost ($)** `$`', 'Cost ($) $'],
    ['Cost ($) {++`$`++}', 'Cost ($) $'],
    ['[Cost ($) `$`](a.md)', 'Cost ($) $'],
  ])('ends no equation from before the code: %s', async (markdown, text) => {
    expect(await word(markdown)).toEqual({ equations: 0, text });
    expect(preview(markdown)).toEqual({ equations: 0, text });
  });

  test.each([
    ['$a `x` b$ c', 1, ' c'],
    ['$x`$ c', 1, ' c'],
    ['$x`y$ c', 1, ' c'],
    ['$x$ `$` $y$', 2, ' $ '],
    ["$\\text{`a'}$ and $\\text{`b'}$", 2, ' and '],
    ["$\\text{`a'}$ uses `foo`", 1, ' uses foo'],
    ["$\\text{``a''}$ uses ``foo``", 1, ' uses foo'],
    ["$\\text{`a'} \\text{``b''}$ uses `x` not ``y``", 1, ' uses x not y'],
  ])('leaves an equation with code or a backtick in it: %s', async (markdown, equations, text) => {
    expect(await word(markdown)).toEqual({ equations, text });
    expect(preview(markdown)).toEqual({ equations, text });
  });

  test.each([
    ['It cost $6,\\\n$x$ more', 'It cost $6, more'],
    ['It cost $6\\\n$x$ more', 'It cost $6 more'],
    ['It cost $6,\\\nand $7\\\n$x$', 'It cost $6,and $7'],
  ])('is no price\'s before a line break: %s', async (markdown, text) => {
    expect(await word(markdown)).toEqual({ equations: 1, text });
    expect(preview(markdown).equations).toBe(1);
  });

  test('leaves display math that ends in code', async () => {
    const fence = '$'.repeat(2);
    expect(await word(fence + 'a `' + fence + '` b')).toEqual({ equations: 1, text: '` b' });
  });

  test('reads a backtick with none past the end of its paragraph', () => {
    const text = '$x`y$ z\n\nand `code`';
    expect(findDollarMathAt(text, 0, { paragraphEnd: 7 })).toMatchObject({ kind: 'math', end: 5 });
    expect(findDollarMathAt('Cost ($) `$`', 6)).toEqual({ kind: 'code' });
    expect(computeDollarMathRegions('`$` ($) `$` $x$')).toEqual([{ start: 12, end: 15 }]);
  });

  test.each([
    ['$x{`}y$ and `code`', '$x{`}y$ and `code`'],
    ["$\\text{`a'}x{`}y{`}z$ and `code`", "$\\text{`a'}x`y{`}z$ and `code`"],
  ])('import writes a Word equation\'s lone backtick in braces, so code after it pairs with none in it: %s', async (source, imported) => {
    const { markdown } = await convertDocx((await convertMdToDocx(source)).docx);
    expect(markdown.trim()).toBe(imported);
    expect(await word(markdown)).toEqual({ equations: 1, text: ' and code' });
  });

  test('is found in linear time', () => {
    const pieces = ['$x$ ', 'Cost ($) `$` ', '($) `a` ', "$\\text{`a'}$ ", '$`` ` ', '($) \\`` '];
    const runs = Array.from({ length: 600 }, (_, k) => '$ ' + '`'.repeat(k + 1)).join(' ');
    for (const text of [...pieces.map(piece => piece.repeat(20000)), pieces[pieces.length - 1].repeat(20000) + '`', runs]) {
      expect(fastestRun(() => { computeDollarMathRegions(text, undefined, DOCX_DOLLAR_MATH_OPTIONS); }, 1)).toBeLessThan(1000);
    }
  }, 60000);
});
