import { afterAll, describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseHTML } from 'linkedom';
import { main } from './cli';
import { convertMdToHtml, type HtmlExportOptions } from './html-export';
import { ommlToMathml } from './html/mathml';
import { generateMathXml } from './md-to-docx-citations';
import { projectFiles } from './project-files';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'html-export-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
fs.mkdirSync(path.join(dir, 'paper/figures'), { recursive: true });
fs.writeFileSync(path.join(dir, 'paper/figures/a map.png'), PNG);
fs.writeFileSync(path.join(dir, 'outside.png'), PNG);
const documentPath = path.join(dir, 'paper/paper.md');
fs.writeFileSync(documentPath, '');

const page = (markdown: string, options: Partial<HtmlExportOptions> = {}) => {
  const result = convertMdToHtml(markdown, { documentPath, ...options });
  return { ...result, document: parseHTML(result.html).document as unknown as Document };
};
const math = (latex: string, display = false) => ommlToMathml(generateMathXml(latex, display), display);

describe('HTML export', () => {
  it('writes a page with the title, and links between its parts', () => {
    const { html, document } = page('---\ntitle: Rates {--in--}{++and++} <risk>\nlocale: en-GB\n---\n\n# The *first* part\n\nSee [it](#the-first-part), @fig-a and a note.[^n]\n\n![A map](<figures/a map.png>){#fig-a}\n\n# The first part\n\n[^n]: The note.\n');
    expect(html.startsWith('<!DOCTYPE html>\n<html lang="en-GB">')).toBe(true);
    expect(document.querySelector('title')!.textContent).toBe('Rates and <risk>');
    expect(document.querySelector('.title')!.innerHTML).toBe('Rates <del class="manuscript-markdown-deletion">in</del><ins class="manuscript-markdown-addition">and</ins> &lt;risk&gt;');
    expect([...document.querySelectorAll('h1[id]')].map(h => h.id)).toEqual(['the-first-part', 'the-first-part-1']);
    for (const link of document.querySelectorAll('main a')) expect(document.getElementById(link.getAttribute('href')!.slice(1)), link.outerHTML).not.toBeNull();
    expect(document.querySelector('figure#fig-a figcaption')!.textContent).toBe('Figure 1: A map');
    expect(html).not.toContain('locale:');
  });

  it('names a page with no title for its file', () => {
    expect(page('Text').document.querySelector('title')!.textContent).toBe('paper');
  });

  it('holds no comment, wherever it is', () => {
    const { html, document } = page([
      '# Head {>>SECRET<<}', 'A {==b==}{>>SECRET<<} c{>>@Ann (2024-01-01): SECRET {>>SECRET<<}<<}', '{#1}d{/1}', '{#1>>SECRET<<}', '{>>SECRET<<}',
      '{++e{>>SECRET<<}++} **f{>>SECRET<<}**', '![g{>>SECRET<<}](figures/a%20map.png){#fig-g}', '![h{>>SECRET<<}](figures/a%20map.png)',
      '- i {>>SECRET<<}\n\n  > j {>>SECRET<<}', '| k {>>SECRET<<} |\n|---|\n| l <!-- SECRET --> |', '<!-- SECRET -->', 'm <!-- SECRET --> n', '<div>\n<!-- SECRET --> o\n</div>',
      '$p {>>SECRET<<} q$ and $r % SECRET\n$', '$' + '$\ns {>>SECRET<<} % SECRET\n$' + '$', '<?SECRET?>', '[t{>>SECRET<<}](https://example.com)', '<!-- SECRET',
      '', '[^n]: u {>>SECRET<<}',
    ].join('\n\n').replace('# Head', 'Note[^n]\n\n# Head'));
    expect(html).not.toContain('SECRET');
    expect(html).not.toContain('data-comment');
    const text = document.querySelector('main')!.textContent!;
    for (const letter of 'bcdefgijklmnopqrstu') expect(text).toContain(letter);
    // Text highlighted for its comment alone, as in Word
    expect(document.querySelector('mark')).toBeNull();
    expect([...document.querySelectorAll('p')].filter(p => !p.innerHTML.trim())).toEqual([]);
  });

  it('holds none that its HTML block leaves open, or that a browser alone reads as one', () => {
    const { html, document } = page([
      '<div>\n<!-- SECRET', '![SECRET](SECRET.png) SECRET -->\n</div>', 'a', '- b\n\n  <div>\n  <!-- SECRET\n\n  SECRET\n\nSECRET --> c', '# d',
      '<script></script><!-- SECRET -->', '<div>\n<?x SECRET ?> e <![CDATA[SECRET > SECRET]]> f\n</div>',
    ].join('\n\n'));
    expect(html).not.toContain('SECRET');
    expect(document.querySelector('main > p')!.textContent).toBe('a');
    expect([...document.querySelectorAll('main > p')].some(p => p.textContent === ' c')).toBe(true);
    expect(document.querySelector('main > h1')!.textContent).toBe('d');
    expect(document.querySelector('main')!.textContent).toMatch(/e {2}f/);
  });

  it('counts nothing in a comment its HTML block leaves open', () => {
    const { html, document } = page('<div>\n<!-- old\n\n# Methods\n\n[SECRET](https://SECRET.com)[^a] **SECRET -->x** ok\n\n</div>\n\n# Methods\n\ny[^b]\n\n[^a]: SECRET\n\n[^b]: Note');
    expect(html).not.toContain('SECRET');
    expect([...document.querySelectorAll('h1')].map(h => h.id)).toEqual(['methods']);
    expect(document.querySelector('strong')!.textContent).toBe('x');
    expect([...document.querySelectorAll('.manuscript-markdown-footnote')].map(note => note.id)).toEqual(['mm-fn-b']);
    expect(document.querySelector('.manuscript-markdown-footnote-ref')!.textContent).toBe('1');
    // Nor leaves the empty blocks of what it hides, but what's after it
    const lists = page('<div>\n<!-- SECRET\n\n1. SECRET\n\n   > SECRET\n\n| SECRET |\n|---|\n| SECRET |\n\n- SECRET\n- SECRET --> a\n- b\n\n<div>\n<!-- SECRET\n\n    SECRET\n    -->\n    c\n\n<div>\n<!-- SECRET\n\n```SECRET\n-->\nd\n```').document;
    expect(lists.documentElement.outerHTML).not.toContain('SECRET');
    expect(lists.querySelectorAll('ol, table, blockquote')).toHaveLength(0);
    expect([...lists.querySelectorAll('li')].map(item => item.textContent!.trim())).toEqual(['a', 'b']);
    expect([...lists.querySelectorAll('pre')].map(pre => pre.textContent!.trim())).toEqual(['c', 'd']);
    // Another comment's end ends it, and one with none hides its block alone
    const inner = page('<div>\n<!-- SECRET\n\nSECRET\n\n<!-- SECRET -->\n\nshown\n</div>\n\n<div>\n<!-- SECRET\n\nkept').document;
    expect(inner.querySelector('main')!.textContent).not.toContain('SECRET');
    expect([...inner.querySelectorAll('main p')].map(p => p.textContent!.trim())).toEqual(['shown', 'kept']);
  });

  it('shows no frontmatter, after a byte order mark or with nothing after it', () => {
    expect(page('\uFEFF---\ntitle: a\nauthor: b\n---\n\nc').document.querySelector('main')!.textContent).not.toContain('author');
    expect(page('---\ntitle: a\n---').document.querySelector('hr')).toBeNull();
  });

  it('gives each heading an ID of its own', () => {
    const { document } = page('# A\n\n# A\n\n# A-1\n\n# fig-a\n\n![b](figures/a%20map.png){#fig-a}');
    expect([...document.querySelectorAll('[id]')].map(element => element.id)).toEqual(['a', 'a-1', 'a-1-1', 'fig-a-1', 'fig-a']);
  });

  it('keeps a highlight that is no comment\'s', () => {
    expect(page('{==a==} ==b== {==c==}{>>x<<} {==d==}').document.querySelectorAll('mark')).toHaveLength(3);
  });

  it('holds no path of the author\'s files where a citation or a value is', () => {
    fs.writeFileSync(path.join(dir, 'paper/private.yml'), 'rate: 41.2\n');
    const bibtex = '@article{a1, author = {Smith, Ann}, title = {Rates}, year = {2020}, journal = {J}, file = {private.pdf:/home/ann/private.pdf:application/pdf}}';
    const resolver = { readFile: (file: string) => fs.existsSync(file) ? new Uint8Array(fs.readFileSync(file)) : null, resolveRelative: (from: string, to: string) => path.resolve(path.dirname(from), to) };
    const { html, document } = page('---\nvalues: private.yml\n---\n\nIt was {{< var rate >}} [@a1].', { bibtex, embedResolver: resolver });
    expect(document.querySelector('main > p')!.textContent).toBe('It was 41.2 (Smith, 2020).');
    expect(document.querySelector('.csl-entry')!.textContent).toContain('Rates');
    expect(html).not.toContain('private');
  });

  it('embeds local images, at the size given, and leaves the web\'s where they are', () => {
    const { document, warnings } = page('![a](figures/a%20map.png){width=2 in} b\n\nc <img srcset="/Users/ann/b.png 2x" src="figures/a map.png" width=9> ![d](https://example.com/d.png) ![e](none.png)');
    const images = [...document.querySelectorAll('img')];
    const data = 'data:image/png;base64,' + PNG.toString('base64');
    expect(images.map(image => image.getAttribute('src'))).toEqual([data, data, 'https://example.com/d.png', 'none.png']);
    expect(images[0].getAttribute('width')).toBe('192');
    expect(images[1].outerHTML).not.toContain('ann');
    expect(document.querySelector('main > p')!.textContent).toBe(' b');
    expect(warnings).toEqual(['Image not found: none.png']);
  });

  it('neither embeds nor names an image outside the project', () => {
    fs.mkdirSync(path.join(dir, 'paper/.git'), { recursive: true });
    const embedResolver = { readFile: () => null, resolveRelative: (_: string, to: string) => to, project: projectFiles(() => [], 'HINT') };
    const { html, warnings } = page('![a](../outside.png) <img src="../outside.png">', { embedResolver });
    expect(html).not.toContain('outside.png');
    expect(html).not.toContain(PNG.toString('base64'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('outside the project');
  });

  it('names no absolute path of an image it can\'t embed', () => {
    const { html, warnings } = page('![a](/Users/ann/private.bmp) ![b](' + dir + '/paper/private.png) ![c](C:/ann/private.bmp) ![d](figures/kept.bmp)');
    expect(html).not.toContain('private');
    expect(html).toContain('src="figures/kept.bmp"');
    expect(warnings).toHaveLength(4);
  });

  it('lets raw HTML run nothing', () => {
    const { html, document } = page('<div onclick="x()">\n<base href="https://example.com/"><meta http-equiv="refresh" content="0"><script>x()</script>\n</div>');
    const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain('script-src');
    // Before anything the Markdown gives
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<title>'));
    expect(document.querySelectorAll('script, base, meta[content="0"]')).toHaveLength(0);
  });

  it('draws diagrams', () => {
    expect(page('```mermaid\nflowchart LR\n  A --> B\n```').document.querySelector('[role=img] > svg')).not.toBeNull();
  });

  it('reads math as Word export does', () => {
    const { document } = page('Costs $5 or $6, $x$, $a {++b++}$ and $' + '$\nc {--d--} = 1\n$' + '$');
    expect(document.querySelectorAll('math')).toHaveLength(3);
    expect(document.querySelector('main > p')!.textContent).toContain('Costs $5 or $6, ');
    const highlighted = page('$\\frac{ {==x==} }{y}$').document;
    expect(highlighted.querySelectorAll('math')).toHaveLength(1);
    expect(highlighted.querySelector('mfrac .math-highlight')!.textContent).toBe('x');
    expect(document.querySelector('.math-addition')!.textContent).toBe('b');
    expect(document.querySelector('math[display=block] .math-deletion')!.textContent).toBe('d');
  });
});

describe('MathML', () => {
  it('writes numbers, letters, names and operators as what they are', () => {
    expect(math('x_1 = -12.5\\sin\\alpha')).toBe('<math><mrow><msub><mrow><mi>x</mi></mrow><mrow><mn>1</mn></mrow></msub><mo>=</mo><mo form="prefix">−</mo><mn>12.5</mn>'
      + '<mrow><mi>sin</mi></mrow><mo>\u2061</mo><mspace width="0.167em"></mspace><mrow><mi>α</mi></mrow></mrow></math>');
    expect(math('\\mathrm{d}\\mathbf{v}\\mathbb{R}\\mathcal{L}\\text{if }x<y')).toBe('<math><mrow><mi mathvariant="normal">d</mi><mi>𝐯</mi><mi>ℝ</mi><mi>ℒ</mi><mtext>if\u00A0</mtext><mi>x</mi><mo>&lt;</mo><mi>y</mi></mrow></math>');
  });

  it('has a bold letter for each Greek one', () => {
    expect(math('\\boldsymbol{\\epsilon\\phi\\beta}')).toContain('<mi>𝝐</mi><mi>𝝓</mi><mi>𝜷</mi>');
  });

  it('sets rows in columns, with their numbers', () => {
    const { document } = parseHTML(math('\\begin{align} a &= b \\tag{1}\\\\ c + d &= e \\end{align}', true));
    expect([...document.querySelectorAll('mtr')].map(row => [...row.querySelectorAll('mtd')].map(cell => cell.getAttribute('class') + ':' + cell.textContent)))
      .toEqual([['math-right:a', 'math-left:=b', 'math-number:(1)'], ['math-right:c+d', 'math-left:=e', 'math-number:']]);
    const cases = parseHTML(math('\\begin{cases} 1 & x>0 \\\\ 0 & y \\end{cases}')).document;
    expect([...cases.querySelectorAll('mtd')].map(cell => cell.getAttribute('class'))).toEqual(['math-left', 'math-left math-apart', 'math-left', 'math-left math-apart']);
  });

  it('gives each structure the children MathML asks of it', () => {
    const { document } = parseHTML(math('\\frac{a}{b} \\sqrt{c} \\sqrt[3]{d} \\sum_{i}^n \\int_0^1 \\int \\hat{e} \\overline{f} \\underbrace{g}_h \\lim_{x\\to0} \\binom{n}{k} j_k^l \\sum_i m', true));
    const counts: Record<string, number> = { mfrac: 2, msup: 2, msub: 2, munder: 2, mover: 2, mroot: 2, msqrt: 1, msubsup: 3, munderover: 3 };
    for (const [tag, count] of Object.entries(counts)) {
      for (const element of document.querySelectorAll(tag)) expect(element.children.length, element.outerHTML).toBe(count);
      if (!['msup', 'msub'].includes(tag)) expect(document.querySelector(tag), tag).not.toBeNull();
    }
  });
});

describe('the command line', () => {
  const run = async (...args: string[]) => {
    const argv = process.argv, { log, error } = console, warnings: string[] = [];
    process.argv = ['node', 'cli', ...args];
    console.log = () => {};
    console.error = (line: string) => { warnings.push(line); };
    try { await main(); } finally { process.argv = argv; console.log = log; console.error = error; }
    return warnings;
  };

  it('exports with --to html or an .html --output, with no warning of Word\'s', async () => {
    fs.writeFileSync(documentPath, '![a](https://example.com/a.png) [^x]\n');
    const warnings = await run(documentPath, '--to', 'html');
    expect(warnings).toEqual(['Warning: Footnote reference [^x] has no matching definition.']);
    const written = path.join(dir, 'paper/paper.html');
    expect(fs.readFileSync(written, 'utf8')).toContain('<img src="https://example.com/a.png" alt="a">');
    await expect(run(documentPath, '--to', 'html')).rejects.toThrow('already exists');
    await expect(run(documentPath, '--to', 'html', '--output', path.join(dir, 'a.pdf'))).rejects.toThrow('needs a .html');
    await run(documentPath, '--output', path.join(dir, 'other.html'));
    expect(fs.readFileSync(path.join(dir, 'other.html'), 'utf8')).toBe(fs.readFileSync(written, 'utf8'));
  });
});
