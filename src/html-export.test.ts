import { afterAll, describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseHTML } from 'linkedom';
import { main } from './cli';
import { convertMdToHtml, type HtmlExportOptions } from './html-export';
import { ommlToMathml } from './html/mathml';
import { convertMdToDocx } from './md-to-docx';
import { generateMathXml } from './md-to-docx-citations';
import { parseMd } from './md-to-docx-parse';
import { clearPreviewCitationCaches } from './preview/preview-citations';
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

  it('links back from a figure or a table to the reference followed there', () => {
    const { document } = page([
      '# Fig-a from 1', 'See @fig-a, **@Fig-a** and @tbl-b.[^n]', '![A map](<figures/a map.png>){#fig-a}', '![Another](<figures/a map.png>){#fig-a}', '| a |\n|---|\n| @fig-a |', ': B {#tbl-b}', '@fig-none', '[^n]: Or @tbl-b.',
    ].join('\n\n'));
    const references = [...document.querySelectorAll('.manuscript-markdown-cross-reference')];
    expect(references.map(reference => reference.textContent)).toEqual(['Figure 1', 'Figure 1', 'Table 1', 'Figure 1', 'Table 1']);
    const [first] = document.querySelectorAll('figure');
    for (const reference of references) {
      const place = document.getElementById(reference.getAttribute('href')!.slice(1))!;
      expect(place.parentElement).toBe(reference.textContent === 'Figure 1' ? first : document.querySelector('.manuscript-markdown-table-caption'));
      const back = place.querySelector('a')!;
      expect(back.hasAttribute('hidden')).toBe(true);
      expect(back.getAttribute('href')).toBe('#' + reference.id);
    }
    const ids = [...document.querySelectorAll('.return, .manuscript-markdown-cross-reference, h1')].map(element => element.id);
    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('links back to the one followed of a note\'s references, or of the links to a figure', () => {
    const { document } = page([
      'A[^n] {>>gone[^n]<<} b[^n] [c[^n]](https://example.com) [the map](#fig-a) [head](#head) @fig-a d[^once] e[^n-from-1]', '# Head', '![A map](<figures/a map.png>){#fig-a}', '<table><tr><td>[^n]</td></tr></table>', '[^n]: Note.', '[^once]: Once.', '[^n-from-1]: Other.',
    ].join('\n\n'));
    const ids = [...document.querySelectorAll('[id]')].map(element => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.getElementById(link.getAttribute('href')!.slice(1)), link.outerHTML).not.toBeNull();
    const follow = (link: Element) => document.getElementById(link.getAttribute('href')!.slice(1))!;
    const links = [...document.querySelectorAll('.manuscript-markdown-footnote-ref > a, a[href^="#fig-a"]:not([hidden])')];
    expect(links.map(link => link.textContent)).toEqual(['1', '1', 'the map', 'Figure 1', '2', '3', '1']);
    for (const link of links) {
      const back = follow(follow(link).querySelector('a')!);
      expect(back === link || back === link.parentElement, link.outerHTML).toBe(true);
    }
    const [note, once] = [...document.querySelectorAll('.manuscript-markdown-footnote')].map(note => [...note.querySelectorAll('.backrefs > a')]);
    expect(note.map(back => follow(back))).toEqual([...document.querySelectorAll('.manuscript-markdown-footnote-ref')].filter(reference => reference.textContent === '1'));
    expect(once).toHaveLength(1);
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
    document.querySelector('.manuscript-markdown-citation-popup')!.remove();
    expect(document.querySelector('main > p')!.textContent).toBe('It was 41.2 (Smith, 2020).');
    expect(document.querySelector('.csl-entry')!.textContent).toContain('Rates');
    expect(html).not.toContain('private');
  });

  it('holds each citation\'s entries for a hover, with their DOIs and URLs as links, and no key or file', () => {
    const bibtex = '@article{key1, author = {Smith, Ann}, title = {Rates \\& risks}, year = {2020}, journal = {J}, doi = {10.1002/(SICI)1097<1::AID>3.0}, url = {https://example.com/a?b=1&c=(2)}, file = {private.pdf}}\n'
      + '@misc{key2, author = {Web, Will}, title = {Page}, year = {2021}, url = {https://example.com/p}}\n@article{key3, file = {private.pdf}}\n@misc{key4, author = {Doe, D}, title = {T}, year = {2022}, doi = {10.1000/a}, url = {https://doi.org/10.1000/A}}\n@misc{key5, author = {Roe, R}, title = {U}, year = {2023}, doi = {10.1002/b%3C1}}';
    for (const csl of ['apa', 'bmj', 'nature']) {
      const { document } = page('---\ncsl: ' + csl + '\n---\n\nA [@key1; @key2; @none]. B [@none]. C [see [@key2]](https://example.com/c). D [@key4]. E <a href="https://example.com/e">[@key2]</a>.\n\n<a href="https://example.com/f">\n\nF [@key2]\n\n</a>\n\n<div title="<a>"></div>\n\nG [@key5].', { bibtex });
      const [all, missing, inLink, doi, inHtmlLink, inLinkAround, encoded] = [...document.querySelectorAll('.manuscript-markdown-citation')];
      const popup = all.querySelector('.manuscript-markdown-citation-popup')!;
      // Nature's writes an unpaginated article's DOI twice
      const hrefs = (element: Element) => [...new Set([...element.querySelectorAll('a')].map(link => link.getAttribute('href')))];
      expect(hrefs(popup), csl).toEqual(['https://doi.org/10.1002/(SICI)1097%3C1::AID%3E3.0', 'https://example.com/a?b=1&c=(2)', 'https://example.com/p']);
      expect(popup.textContent).toMatch(/Rates & risks.*10\.1002\/\(SICI\)1097(?:<|%3C)1::AID(?:>|%3E)3\.0.*Web.*example\.com\/p/is);
      expect(popup.textContent).not.toMatch(/key\d|none|private|Open|Finder/);
      expect(popup.hasAttribute('hidden') && all.getAttribute('tabindex') === '0').toBe(true);
      expect(missing.querySelector('.manuscript-markdown-citation-popup')).toBeNull();
      // A link's text holds no link
      for (const cited of [inLink, inHtmlLink, inLinkAround]) {
        expect(cited.querySelector('.manuscript-markdown-citation-popup')!.textContent).toContain('https://example.com/p');
        expect(hrefs(cited)).toEqual([]);
        expect(cited.hasAttribute('tabindex')).toBe(false);
      }
      expect(hrefs(encoded), csl).toEqual(['https://doi.org/10.1002/b%3C1']);
      expect(hrefs(doi), csl).toEqual(['https://doi.org/10.1000/a']);
    }
  });

  it('links an entry\'s address each time it has it, and not the DOI in its URL', () => {
    const bibtex = '@misc{x, title = {' + '10.1000/abc '.repeat(20_000) + '}, doi = {10.1000/abc}, url = {https://example.com/doi/10.1000/abc}}';
    const { document } = page('---\ncsl: vancouver\n---\n\n[@x]', { bibtex });
    const links = [...document.querySelectorAll('.manuscript-markdown-citation-popup a')];
    expect(links).toHaveLength(20_001);
    expect(links.filter(link => link.textContent === link.getAttribute('href')).map(link => link.textContent)).toEqual(['https://example.com/doi/10.1000/abc']);
    const doi = page('---\ncsl: vancouver\n---\n\n[@x]', { bibtex: '@misc{x, title = {T}, doi = {10.1000/abc}, url = {HTTPS://DOI.org/10.1000/abc}}' }).document;
    expect([...doi.querySelectorAll('.manuscript-markdown-citation-popup a')].map(link => [link.textContent, link.getAttribute('href')])).toEqual([['HTTPS://DOI.org/10.1000/abc', 'https://doi.org/10.1000/abc']]);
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

  it('has the fonts, sizes, styles and code colors the frontmatter gives', () => {
    const { html, document } = page([
      '---', 'title: One', 'title: ""', 'title: Two', 'font: Georgia', 'font-size: 12', 'header-font: [Arial, Times New Roman]', 'header-font-size: 20, 16', 'header-font-style: center',
      'title-font: A, B, C', 'title-font-size: 30, 20', 'title-font-style: bold-smallcaps, normal', 'table-font: Verdana', 'table-font-size: 9',
      'code-font: Fira', 'code-font-size: 8', 'code-font-color: 112233', 'code-background-color: AABBCC', 'code-block-inset: 16', '---', '', 'Text',
    ].join('\n'));
    const css = document.querySelector('style')!.textContent!;
    for (const rule of [
      'body { font-family: "Georgia", Charter, "Bitstream', 'h1:not(.title) { font-family: "Arial", "Helvetica Neue"', 'h6:not(.title) { font-family: "Times New Roman", Charter',
      'sans-serif; font-size: 20pt; }\nh2:', 'serif; font-size: 16pt; }\nh3:', 'table { font-family: "Verdana", "Helvetica Neue", Arial, "Liberation Sans", sans-serif; font-size: 9pt; }',
      'pre { font-size: 8pt; }', 'pre, code { font-family: "Fira", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #112233; background: #AABBCC; }', 'pre { padding: 10pt; }',
    ]) expect(css).toContain(rule);
    // By their place in the frontmatter, a blank one's too
    const [one, two] = [...document.querySelectorAll('.title > span')].map(span => span.getAttribute('style')!);
    expect(one).toMatch(/^display: block; font-family: "A", .*font-size: 30pt; font-weight: bold; .*font-variant: small-caps; text-transform: none; text-align: left$/);
    expect(two).toMatch(/^display: block; font-family: "C", .*font-size: 20pt; font-weight: normal; /);
    expect(html).not.toContain('text-transform: uppercase');
  });

  it('keeps its own look where the frontmatter sets none, and shades no code it says not to', () => {
    const plain = page('---\ntitle: One\ntitle: Two\n---\n\nText').html;
    expect(plain).toContain('<h1 class="title">One<br>\nTwo</h1>');
    expect(plain.slice(0, plain.indexOf('</style>'))).toEndWith('}\n}\n');
    expect(page('---\ncode-background: none\ncode-block-inset: 16\n---\n\nText').html).toContain('}\n}\npre, code { background: none; }\n</style>');
  });

  it('lets no font\'s name end the stylesheet or the attribute it\'s in', () => {
    const { document } = page('---\ntitle: T\nfont: \'a"</style><b>\'\ntitle-font: \'a"><b>\'\n---\n\n<!-- table-font: a"><b> -->\n| a |\n|---|\n');
    expect(document.querySelector('b')).toBeNull();
    expect(document.querySelector('.title')!.textContent).toBe('T');
  });

  it('gives a table the font and size of its own', () => {
    const { document } = page([
      '<!-- table-font-size: 7 -->\n<!-- table-font: Arial -->\n<!-- table-font-size: 8 -->\n<!-- table-font-size: 0 -->\n| a |\n|---|', '<!-- table-font: Arial -->', 'Text', '| b |\n|---|',
      '<!-- table-font-size: 7 -->\n\n<!-- table-font: Georgia -->\n\n  <table data-font-size="6.5" style="color: red"><tr><td>c</td></tr></table>',
      '<!-- table-font-size: 5 -->\n+---+\n| d |\n+---+', '<div><table data-font="Courier New"><tr><td>e</td></tr></table></div>',
    ].join('\n\n'));
    const [a, b, c, d, e] = [...document.querySelectorAll('table')].map(table => table.getAttribute('style'));
    expect(a).toBe('font-family: "Arial", "Helvetica Neue", Arial, "Liberation Sans", sans-serif; font-size: 8pt');
    expect(b).toBeNull();
    expect(c).toMatch(/^font-family: "Georgia", .*, serif; font-size: 6\.5pt; color: red$/);
    expect(d).toBe('font-size: 5pt');
    const long = page('<!-- table-font: Georgia -->\n<table data-font="' + 'x'.repeat(65) + '"><tr><td>f</td></tr></table>').document.querySelector('table')!;
    expect(long.getAttribute('style')).toStartWith('font-family: "Georgia"');
    expect(e).toMatch(/^font-family: "Courier New", ui-monospace.*monospace$/);
  });

  it('gives the first table of an HTML block the directives before it, as Word export does', () => {
    const table = (attributes = '') => '<table' + attributes + '><tr><td>A</td></tr></table>';
    for (const [after, sizes] of [
      ['<div>\n<p>Text</p>' + table() + table() + '\n</div>', ['9pt', undefined]], ['<!-- note -->' + table(), ['9pt']],
      [table(' data-font-size="0"'), ['9pt']], [table(' data-font-size=""'), ['9pt']], [table(' data-font-size="7"'), ['7pt']],
      ['<table></table>' + table(), [undefined, '9pt']], ['<table><!-- <tr><td>B</td></tr> --></table>' + table(), [undefined, '9pt']], ['<!-- note --> Text\n\n' + table(), [undefined]], ['<div>\n\n' + table() + '\n\n</div>', [undefined]],
    ] as const) {
      const markdown = '<!-- table-font-size: 9 -->\n' + after;
      const { document } = page(markdown);
      expect([...document.querySelectorAll('table')].map(t => /font-size: (\S+)/.exec(t.getAttribute('style') ?? '')?.[1]), after).toEqual([...sizes]);
      expect(parseMd(markdown).filter(t => t.type === 'table').map(t => (t.tableFontSize ? t.tableFontSize + 'pt' : undefined)), after).toEqual(sizes.slice(/^<table>(?!<tr>)/.test(after) ? 1 : 0));
    }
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

describe('a page made after Word export', () => {
  const entry = (key: string, fields: string) => '@book{' + key + ',\n title = {Title ' + key + '},\n year = {2001},\n publisher = {P},\n ' + fields + '\n}\n';
  const bibtex = entry('a', 'author = {Smith, Ann}') + entry('b', 'author = {Smith, Ann}') + entry('c', 'author = {Lee, Bo}, editor = {Smith, Robert}') + entry('d', 'author = {Smith, Carol}');
  const text = '[@b; @a, p. 3] and [see @a] and [@b; @a, p. 3], [@gone] and [@c].[^n]\n\n![Map [@d]](absent.png){#fig-x}\n\n> | a |\n> |---|\n> | [@d] |\n\n[^n]: A note [-@a].\n';

  // One that numbers citations, and two that tell works of a year, and
  // authors of a surname, apart
  it.each(['ieee', 'apa', 'chicago-author-date'])('is as one made alone in %s, from the entries it read', async csl => {
    const markdown = '---\ncsl: ' + csl + '\n---\n\n' + text;
    const { docx, entries } = await convertMdToDocx(markdown, { bibtex, documentPath, sourceDir: path.dirname(documentPath), format: 'html' });
    expect(docx).toHaveLength(0);
    expect([...entries!.keys()]).toEqual(['a', 'b', 'c', 'd']);
    clearPreviewCitationCaches();
    const after = page(markdown, { bibtex, entries });
    expect(after.document.querySelectorAll('.manuscript-markdown-bibliography-entry')).toHaveLength(4);
    clearPreviewCitationCaches();
    expect(after.html).toBe(page(markdown, { bibtex }).html);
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
