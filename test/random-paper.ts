import fc from 'fast-check';

/** Random papers, each written the many ways Markdown lets a person write
 *  one: other markers, indents, blank lines, forms of emphasis and links,
 *  tables and line ends. What each says is plain, as it's how the paper is
 *  written that src/round-trip.test.ts checks comes back from Word. */

const pick = <T>(...of: T[]): fc.Arbitrary<T> => fc.constantFrom(...of);
const often = <T>(usual: T, ...others: T[]): fc.Arbitrary<T> => fc.oneof({ weight: 4, arbitrary: fc.constant(usual) }, { weight: 1, arbitrary: fc.constantFrom(...others) });
const word = pick('alpha', 'beta', 'gamma', 'rates', 'model', 'of', 'the', 'data', 'x', 'I');
const words = fc.array(word, { minLength: 1, maxLength: 4 }).map(list => list.join(' '));

const emphasis = fc.tuple(words, pick(['*', '*'], ['_', '_'], ['**', '**'], ['__', '__'], ['~~', '~~'], ['<b>', '</b>'], ['<i>', '</i>'], ['***', '***']))
  .map(([text, [open, close]]) => open + text + close);
const nested = fc.tuple(word, word, word, pick(['**', '*'], ['*', '**'], ['__', '*'], ['**', '_'], ['*', '~~']))
  .map(([a, b, c, [outer, inner]]) => outer + a + ' ' + inner + b + inner + ' ' + c + outer);
const EDGES = [['*', '*'], ['**', '**'], ['~~', '~~'], ['==', '=='], ['<u>', '</u>'], ['<sup>', '</sup>'], ['{++', '++}'], ['[', '](https://e.com/a)']];
const stacked = fc.tuple(word, fc.shuffledSubarray(EDGES, { minLength: 2, maxLength: 2 })).map(([text, edges]) => edges.reduce((inside, [open, close]) => open + inside + close, text));
const link = fc.tuple(words, pick('(https://e.com/a)', '()', '(<https://e.com/a>)', '(https://e.com/a "Title")', "(https://e.com/a 'Title')", '[ref]', '[Ref]'))
  .map(([text, tail]) => '[' + text + ']' + tail);
const code = fc.oneof(words.map(text => '`' + text + '`'), pick('`` a`b ``', '`a  b`', '`*a*`', '`$x`'));
const math = pick('$x$', '$x_1 = 2$', '$\\frac{a}{b}$', '$\\alpha$', '$y$', '$\\dfrac{a}{b}$', '$x  =  1$');
const citation = pick('[@smith2020]', '[see @smith2020, p. 2]', '[@smith2020; @doe2021]', '[-@doe2021]', '[@smith2020; @gone2020]', '[@gone2020]');
const change = fc.oneof(
  words.map(text => '{++' + text + '++}'), words.map(text => '{--' + text + '--}'),
  fc.tuple(word, word).map(([a, b]) => '{~~' + a + '~>' + b + '~~}'), pick('{~~p<.05~>p<.01~~}', '{~~p_value~>p_adj~~}'), words.map(text => '{++' + text + '++}{@Ann (2024-01-15 10:30)}'));
// One with emphasis in it, or right after another
const formattedChange = fc.oneof(fc.tuple(nested, pick(['{++', '++}'], ['{--', '--}'])).map(([text, [open, close]]) => open + text + close),
  pick('{--**a*b***--}', '{++*a*++}{++*b*++}', '{--a--}{--**b**--}', '{++a `b` *c*++}', '{++*a* $x$ **b *c***++}'));
const comment = fc.oneof(
  fc.tuple(words, words).map(([text, note]) => '{==' + text + '==}{>>' + note + '<<}'), words.map(note => '{>>' + note + '<<}'),
  fc.tuple(words, words).map(([text, note]) => '{==' + text + '==}{>>@Ann (2024-01-15 10:30) | ' + note + '<<}'));
// By ID, one no other has, as good as always, with its text by it
const commentById = (...forms: string[]) => fc.tuple(words, words, fc.noBias(fc.integer({ min: 100, max: 999_999 })), pick(...forms)).map(([text, note, id, form]) => form.replaceAll('ID', String(id)).replace('A', text).replace('N', note));
const commentByText = commentById('{#ID}A{/ID}{#ID>>N<<}', '{#ID}A{/ID} {#ID>>N<<}', '{#ID}A{/ID}{#ID>>@Ann (2024-01-15 10:30) | N<<}', '{#ID>>N<<} {#ID}A{/ID}', '{#ID}A{/ID} and {#ID>>N<<}', '{#ID}*A*{/ID}{x}{#ID>>N<<}');
// What someone annotated by selecting only the text in emphasis or a link, or
// part of it
const annotated = fc.tuple(fc.oneof(comment.filter(text => text[2] === '='), commentById('{#ID}A{/ID}{#ID>>N<<}'), change), pick(['**', '**'], ['*', '*'], ['__', '__'], ['~~', '~~'], ['<u>', '</u>'], ['[', '](https://e.com/a)']), pick('', '', 'see '), pick('', '', ' here')).map(([text, [open, close], before, after]) => open + before + text + after + close);
const highlight = fc.tuple(words, pick(['==', '=='], ['{==', '==}'], ['==', '=={green}'], ['==', '=={yellow}'], ['==', '=={orange}'])).map(([text, [open, close]]) => open + text + close);
const odd = pick('&#128512;', '\\[ref]', '[ref]', '[ref][]', '\\[ref][ref]', '&foo;', '==a [b](https://e.com/a) c==', '<u>a *b* c</u>', '<sup>a, *b*</sup>', '*<https://e.com/c>*', '**https://e.com/b**', '==https://e.com/b==', '[ref](b c)', '![ref]', '!\\[ref]', '<del>a</del>', '3 * 4', 'a_b_c', '\\*a\\*', 'a\\_b', '&nbsp;', '&amp;', '\\<i>', '&lt;b&gt;', '5 < 6', '100%', '$5 and $6', '\\$5', 'a -- b', '"quoted"', "it's", '[brackets]', 'e.g.', '<!-- hidden -->', 'H<sub>2</sub>O', 'x<sup>2</sup>', 'https://e.com/b',
  '<https://e.com/c>', 'https://e.com/d.[^9]', '*See https://e.com/e.*', '~~https://e.com/f~~', '(https://e.com/g.)', 'https://e.com/h_', '_See https://e.com/i_._', '**a $x$**$y$', '~~$2$~~$3$', '$y$**$x$ a**', 'a@b.org', 'one<br>two', '~5', '2 + 2 = 4', '#1', '(a)', 'a|b', '\\# a', 'A&B', '…', 'é', '<u>under</u>', '<kbd>K</kbd>', '@smith2020', '{#sec-b}', '[^9]', '😀', '👍🏿', 'a&nbsp;b', '\\@a', '1. a', '- a', '+ 5', 'a\u00a0b', '`a`  b');

const inline = fc.oneof({ weight: 7, arbitrary: words }, { weight: 2, arbitrary: emphasis }, nested, stacked, link, code, math, citation, change, formattedChange, comment, commentByText, annotated, highlight, odd);
// What can go over a line's end in a paragraph
const overLines = fc.oneof(commentById('{#ID}A{/ID}\n{#ID>>N<<}\nand', '{#ID}A{/ID}\n{#ID>>N<<} and', '{#ID}A{/ID} {#ID>>N<<}\nand'), pick('`x\ny`', '`😀\ny`', '[@smith2020;\n@doe2021]', '{>>One\n\nTwo<<}', '{==a\nb==}{>>One<<}', '{==a\n\nb==}{>>One<<}', '{++a\nb++}', '{~~a\nb~>c\nd~~}', '[a\nb](https://e.com/a)', '$x +\ny$', '*a\nb*', '[a](https://e.com/a\n"Title")', '![a\nb](a.png)'));
const sentence = fc.tuple(word, fc.array(inline, { maxLength: 5 }), pick('.', ',', '', ':')).map(([first, rest, end]) => [first, ...rest].join(' ') + end);
const wrapped = fc.tuple(word, fc.array(fc.oneof({ weight: 3, arbitrary: inline }, overLines), { minLength: 1, maxLength: 4 }), pick('.', '')).map(([first, rest, end]) => [first, ...rest].join(' ') + end);
const plain = fc.tuple(word, fc.array(fc.oneof({ weight: 5, arbitrary: words }, emphasis, code, math), { maxLength: 3 })).map(([first, rest]) => [first, ...rest].join(' '));

// On one line or two, without what a caption takes in another form: a comment
// goes by ID, and a line break, a note, a hidden comment or a highlight in
// braces as text, nor a ] alone, which ends an image's text
const caption = fc.tuple(sentence, fc.option(sentence, { nil: undefined, freq: 4 })).map(([first, more]) => first + (more === undefined ? '' : '\n' + more)).filter(text => !/\{==|\{>>|\{#\d|<br>|<!--|\[\^|!\\?\[|\\\[|&nbsp;.?$/m.test(text));

/** Text on some lines, each after `indent` */
const lines = (text: fc.Arbitrary<string>, indent = ''): fc.Arbitrary<string> =>
  fc.tuple(text, fc.array(fc.tuple(often('\n', '  \n', '\\\n', ' \n'), text), { maxLength: 2 }), fc.option(commentById(' {#ID}A{/ID}.↵{#ID>>N<<}', ' {#ID}A{/ID}\n{#ID>>N<<}'), { nil: '', freq: 12 }))
    .map(([first, more, comment]) => first + more.map(([end, line]) => end + indent + line).join('') + comment.replace('↵', '\n' + indent));

const environment = '\n\\begin{align}\nx &= 1\n\\end{align}\n', equation = '\n$' + '$\nx = 1\n$' + '$\n';
const paragraph = fc.oneof({ weight: 6, arbitrary: lines(sentence) }, lines(sentence, '  '), lines(wrapped), lines(wrapped, ' '),
  fc.tuple(plain, pick(environment, equation), plain).map(parts => parts.join('')), pick('&lt;div&gt;x&lt;/div&gt;', '\\<div>x</div>', '\\begin{gather} x'));
const heading = fc.oneof(
  { weight: 3, arbitrary: fc.tuple(pick('#', '##', '###'), often(' ', '  '), plain, often('', ' #', ' ##', ' {#sec-a}')).map(([marks, space, text, end]) => marks + space + text + end) },
  fc.tuple(often('', 'Two\n'), plain, pick('\n===', '\n---', '\n=========')).map(([first, text, underline]) => first + text + underline));

interface Item { text: string; task: string; over: string; children: string[]; more?: string; block?: string }
const item = (text: fc.Arbitrary<string>): fc.Arbitrary<Item> => fc.record({
  text, task: often('', '[ ] ', '[x] '), over: fc.oneof({ weight: 9, arbitrary: fc.constant('') }, pick('---', '===', '-')), children: fc.array(plain, { maxLength: 2 }), more: fc.option(plain, { nil: undefined, freq: 8 }),
  block: fc.option(pick('```r\nx <- 1\n```', '> A quote', '> One\n> two', '$$\nx = 1\n$$', '![Alt](a.png)', '## A *b* #', 'A\n===', '> A\n> ---'), { nil: undefined, freq: 12 }),
});
const list = fc.record({
  items: fc.array(item(sentence), { minLength: 1, maxLength: 4 }), marker: pick('-', '*', '+', '1.', '1)', '3.'), child: pick('-', '*', '1.'), space: often(' ', '   '), loose: fc.boolean(), indent: often('', ' '), deep: fc.option(plain, { nil: undefined, freq: 5 }),
}).map(({ items, marker, child, space, loose, indent, deep }) => {
  const number = parseInt(marker, 10);
  return items.map(({ text, task, over, children, more, block }, k) => {
    const mark = indent + (Number.isNaN(number) ? marker : number + k + marker.slice(-1)) + space, inside = ' '.repeat(mark.length);
    return mark + task + text + (over && !task ? '\n' + inside + over : '') + children.map((line, c) => '\n' + inside + (child === '1.' ? c + 1 + '.' : child) + ' ' + line).join('')
      + (deep !== undefined && k === 0 && children.length > 0 ? '\n' + inside + (child === '1.' ? '   ' : '  ') + '- ' + deep : '')
      + (more === undefined ? '' : '\n\n' + inside + more) + (block === undefined ? '' : '\n\n' + inside + block.replace(/\n/g, '\n' + inside));
  }).join(loose ? '\n\n' : '\n');
});

// Items whose text goes after something else, or on the next line
const itemsWithCode = fc.tuple(fc.array(fc.tuple(pick('```r\n  x <- 1\n  ```\n  ', '~~~\n  x\n  ~~~\n\n  ', '\n  ', '```\n  x\n  ```'), plain), { minLength: 1, maxLength: 3 }), pick('\n', '\n\n'))
  .map(([items, between]) => items.map(([lead, text]) => '- ' + lead + (lead.endsWith('`') ? '' : text)).join(between).replace(/^- \n/gm, '-\n'));
// And ones with a comment under their text
const itemsWithComments = fc.tuple(fc.array(fc.tuple(plain, pick('', '\n  <!-- a -->', '\n\n  <!-- a -->', '\n  <!-- a\n  b -->', '\n  <!-- a -->\n  More.', '\n\n  <!-- a -->\n\n  More.')), { minLength: 1, maxLength: 3 }), pick('\n', '\n\n'))
  .map(([items, between]) => items.map(([text, comment]) => '- ' + text + comment).join(between));
// Two comments by ID, with their text in each place it can be, in a block
const id = fc.noBias(fc.integer({ min: 100, max: 999_999 }));
const comments = fc.tuple(words, words, id, id, pick(' XY', '\nX Y', '\nX\nY', '\nX Y\nMore.', '\nXY\nMore.', '\n\nX\nY', '\n\nX Y', '\n\nXY', '\n\nX\n\nY', '\n\nX Y\n\nMore.', '\n\nX\n\nMore.\n\nY'), often(['', ''], ['> ', '> '], ['- ', '  '], ['1. ', '   ']), often('Two', 'Two\nThree'))
  .map(([one, two, first, second, tail, [lead, inside], body]) => lead + ('A {#I}' + one + '{/I} and {#J}' + two + '{/J}.' + tail.replace('X', '{#I>>One<<}').replace('Y', '{#J>>' + (tail[0] !== '\n' || lead && /^\nX ?Y/.test(tail) ? 'Two' : body) + '<<}')).replaceAll('I}', first + '}').replaceAll('J}', second + '}')
    .replace('#I>', '#' + first + '>').replace('#J>', '#' + second + '>').split('\n').map((line, k) => k === 0 ? line : line ? inside + line : inside.trimEnd()).join('\n'));
// The text of a comment in a list between two of its items, not in one
const commentedItems = fc.tuple(words, words, id, pick('1. 2. ', '1. 1. ', '3. 4. ', '- - ', '1) 2) '), pick('\n\n', '\n'), pick('', '\nMore'))
  .map(([one, two, id, marks, gap, more]) => marks.slice(0, 3).replace('- -', '- ') + 'A {#' + id + '}' + one + '{/' + id + '}.' + '\n\n{#' + id + '>>One' + more + '<<}' + gap + marks.slice(3).replace(/^ $/, '- ') + two);
const directives = fc.shuffledSubarray(['<!-- table-font: Arial -->\n', '<!-- table-font-size: 9 -->\n', '<!-- table-digits: 2 -->\n', '<!-- table-col-widths: 2, 1 -->\n', '<!-- table-col-widths: 0.50 0.50 -->\n', '<!--table-digits: 1-->\n'], { minLength: 1, maxLength: 2 }).filter(lines => new Set(lines.map(line => line.split(':')[0].replace(/ /g, ''))).size === lines.length).map(lines => lines.join(''));
const quote = fc.tuple(fc.array(sentence, { minLength: 1, maxLength: 3 }), often('> ', '>'), often('\n', '\n>\n', '\n>\n', '\n> ---\n', '\n> ***\n', '\n>\n> ---\n'), often('', '[!NOTE]\n', '[!TIP]\n', '[!NOTE]\\\n', '[!NOTE]  \n'), often('', '\n>', '\n>\n>', '\n> ==='), often('', '- ', '- [x] ', '1. ', '## '), often('', '>\n', '>\n>\n'))
  .map(([texts, mark, between, alert, end, item, lead]) => {
    // No underline under an alert's marker, which is a heading's text then, or right under a quote's list item, whose text it is
    const under = /\n> (?:-+|=+)/;
    return lead + (alert ? mark + alert : '') + texts.map(text => mark + item + text).join(alert && under.test(between) ? '\n' : between) + ((alert || /^[-1]/.test(item)) && under.test(end) ? '' : end);
  });
const deepQuote = fc.tuple(fc.option(plain, { nil: undefined, freq: 4 }), fc.array(plain, { minLength: 1, maxLength: 2 }), often('\n>\n', '\n'), often('', '[!NOTE]\n> ', '[!TIP]\n> '), often('', '[!TIP]\n> > '), fc.array(fc.tuple(pick('\n>\n> ', '\n>\n> ', '\n>\n>\n> ', '\n> >\n> ', '\n>\n> > '), plain), { maxLength: 3 }))
  // The quote around it goes on after it, as an answer to a quoted remark
  .map(([outer, inner, between, alert, within, more]) => '> ' + (outer === undefined ? '> ' + within : alert + outer + between + '> > ' + within) + inner.join('\n> >\n> > ') + more.map(([gap, text]) => gap + text).join(''));
const transcript = fc.array(fc.tuple(pick('P1', 'P2', 'Interviewer'), plain), { minLength: 1, maxLength: 3 }).map(lines => lines.map(([who, text]) => '[' + who + ']: "' + text + '."').join('\n\n'));
const tabbed = fc.array(fc.tuple(plain, fc.array(plain, { maxLength: 2 })), { minLength: 1, maxLength: 3 })
  .map(items => items.map(([text, children]) => '-\t' + text + children.map(line => '\n\t-\t' + line).join('')).join('\n'));
const fence = fc.tuple(pick('```', '````', '~~~'), pick('', 'r', 'python', ' r', ' {.r .number}'), fc.array(pick('x <- 1', '', '  y', '# a', '*b*', '> c'), { minLength: 1, maxLength: 4 }))
  .map(([mark, language, body]) => [mark + language, ...body, mark].join('\n'));
const indented = fc.array(pick('    x <- 1', '    y', ''), { minLength: 1, maxLength: 4 }).map(body => ['    a', ...body, '    b'].join('\n'));

const cell = fc.oneof({ weight: 5, arbitrary: words }, emphasis, code, math, citation, pick('1.25', '(0.03)', '', '3 * 4', 'a\\|b', '***', '*', '1.25**', '-', '--', '#', '> 5', '+'));
const rule = pick('---', ':---', '---:', ':-:', '-----');
const table = fc.integer({ min: 1, max: 3 }).chain(width => fc.record({
  header: fc.array(plain, { minLength: width, maxLength: width }), rules: fc.array(rule, { minLength: width, maxLength: width }), rows: fc.array(fc.array(cell, { minLength: width, maxLength: width }), { maxLength: 3 }),
  form: often('spaced', 'compact', 'aligned', 'tight'), caption: often('', '\n\n: A caption', '\n\n: Of *rates*', '\n\nTable: Of rates'), lastRow: often('', 'Note: x', '| x', 'x |', '  | x |'), uneven: fc.option(pick(0, 1, 2), { nil: undefined, freq: 8 }), bare: fc.boolean(),
})).map(({ header, rules, rows, form, caption, lastRow, uneven, bare }) => {
  const all = [header, ...rows], widths = header.map((_, c) => Math.max(3, ...all.map(row => row[c].length)));
  const row = (cells: string[]) => form === 'aligned' ? '| ' + cells.map((text, c) => text.padEnd(widths[c])).join(' | ') + ' |'
    : form === 'tight' ? '|' + cells.join('|') + '|' : cells.map(text => '|' + (text ? ' ' + text + ' ' : ' ')).join('') + '|';
  const tail = form === 'spaced' && rows.length === 2 ? '  ' : '';
  const under = form === 'aligned' ? '| ' + rules.map((_, c) => '-'.repeat(widths[c])).join(' | ') + ' |' : form === 'spaced' ? '| ' + rules.join(' | ') + ' |' : '|' + rules.join('|') + '|';
  // Without its outer |, where it still reads as a table, and a line of it indented
  const open = (line: string) => bare && header.length > 1 && form === 'tight' ? line.slice(line[1] === '|' ? 0 : 1, line.endsWith('||') || line.endsWith('\\||') ? undefined : -1) : line;
  return [row(header), under, ...rows.map(row), ...lastRow ? [lastRow] : []].map((line, k) => (k === uneven ? ' ' : '') + open(line)).join(tail + '\n') + caption;
});
const htmlTable = fc.tuple(fc.array(fc.array(fc.oneof(words, pick('<b>a</b>', '1.25', 'a &amp; b')), { minLength: 2, maxLength: 2 }), { minLength: 1, maxLength: 3 }), pick(['', '', ''], ['  ', '    ', ''], ['  ', '    ', '\n      ']), pick('', ' class="t"'))
  .map(([rows, [tr, td, inside], attributes]) => '<table' + attributes + '>\n' + rows.map(row => tr + '<tr>' + (td ? '\n' : '') + row.map(text => td + '<td>' + (inside || '') + text + (inside ? '\n' + td : '') + '</td>' + (td ? '\n' : '')).join('')
    + (td ? tr : '') + '</tr>\n').join('') + '</table>');
const gridTable = fc.array(fc.tuple(word, word), { minLength: 1, maxLength: 3 }).map(rows => {
  const line = (c: string) => '+' + c.repeat(9) + '+' + c.repeat(9) + '+';
  const row = ([a, b]: [string, string]) => '| ' + a.padEnd(7) + ' | ' + b.padEnd(7) + ' |';
  return [line('-'), row(['First', 'Second']), line('='), ...rows.flatMap(cells => [row(cells), line('-')])].join('\n');
});

const block = fc.oneof(
  { weight: 8, arbitrary: paragraph.map(text => ['text', text]) }, { weight: 3, arbitrary: heading.map(text => ['heading', text]) }, { weight: 4, arbitrary: list.map(text => ['list', text]) }, itemsWithCode.map(text => ['list', text]), itemsWithComments.map(text => ['list', text]),
  { weight: 2, arbitrary: quote.map(text => ['quote', text]) }, deepQuote.map(text => ['quote', text]), comments.map(text => ['comments', text]), commentedItems.map(text => ['list', text]), transcript.map(text => ['transcript', text]), tabbed.map(text => ['tabs', text]),
  pick('{++A new paragraph.++}', '{--An old paragraph.--}', '{++One.\n\nTwo.++}', '{++# New++}', 'Text.{++\n\nMore.++}', '{--One \n\n\nTwo\n \nThree.--}', '{--One.' + equation + 'two--}', '{++One' + equation + '\nTwo.++}', 'One {++\n\ntwo++}', '{++One.\n\n  Two.\ngoes on++} here').map(text => ['change', text]),
  fc.tuple(directives, table).map(([lines, text]) => ['table', lines + text]), fc.tuple(pick('no-indent', 'indent'), plain).map(([name, text]) => ['indent', '<!-- ' + name + ' -->\n' + text]), { weight: 2, arbitrary: fence.map(text => ['fence', text]) }, indented.map(text => ['code', text]), { weight: 3, arbitrary: table.map(text => ['table', text]) },
  htmlTable.map(text => ['html', text]), gridTable.map(text => ['grid', text]), pick('---', '***', '* * *', '-----', '---  ').map(text => ['rule', text]), pick('<!-- A comment -->', '<!-- one\ntwo -->').map(text => ['comment', text]),
  pick('$$\nx = 1\n$$', '$$x = 1$$', '\\begin{align}\nx &= 1 \\\\\ny &= 2\n\\end{align}', '$$\nx\n$$ {#eq-a}'.slice(0, 7)).map(text => ['math', text]),
  pick('![Alt](a.png)', '![A *caption*](a.png)', '![Alt](a.png){width=50}').map(text => ['image', text]),
  paragraph.map(text => ['section', '<!-- landscape -->\n\n' + text + '\n\n<!-- /landscape -->']),
  paragraph.map(text => ['section', '<!-- style: note -->\n' + text + '\n<!-- /style -->']),
) as fc.Arbitrary<[kind: string, text: string]>;

/** Whether one block can go right under another, with no blank line between */
const adjoins = (above: string, below: string): boolean => above === 'heading' && /^(?:text|list|quote|fence|heading|math)$/.test(below) || above === 'text' && /^(?:fence|quote)$/.test(below) || above === 'fence' && /^(?:text|heading|quote)$/.test(below);

export const randomPaper: fc.Arbitrary<string> = fc.record({
  frontmatter: often('', '---\n# A draft\n---\n\n', '---\ntitle: A paper\nauthor: Ann\n---\n\n', '---\ntitle:\n  - One\n  - Two\ntitle-font: [Georgia, Arial]\n---\n\n', '---\nstyles:\n  note:\n    font-style: italic\n\nkeywords: [a, b]\n---\n\n', '---\ntitle: "A: paper"\n# note\nfont: Georgia\n\n---\n'),
  blocks: fc.array(fc.tuple(block, often('\n\n', '\n\n\n', '\n')), { minLength: 1, maxLength: 7 }),
  note: fc.option(fc.tuple(fc.oneof({ weight: 6, arbitrary: plain }, pick('[loc]: https://e.com/n\n    See [loc].', '- a\n    - b', '> q\n    > r', '> q\n    >\n    > > r\n    >\n    > s', '$'+'$\n    x\n    $'+'$', '[P1]: "I felt tired."', '**a**\n    b', 'A {#n1}b{/n1}.\n\n    {#n1>>C<<}', 'A {#n1}b{/n1}.\n    {#n1>>C<<}\n    More.')), pick('end', 'below'), often('', '\n\n    More.', '\n\n    - a\n    - b', '\n\n    > A quote', '\n\n        code', '\n    ===', '\n\n    ## A ##', '\n\n    A\n    ---'), often(' ', '', '\t', '\n    ', '\n        ')), { nil: undefined, freq: 3 }),
  range: fc.option(fc.tuple(words, pick('below', 'end'), pick('1', 'ann')), { nil: undefined, freq: 5 }), figure: fc.option(fc.oneof(pick('![A *figure*](a.png){#fig-a}', '![](a.png){#fig-a}', '| a |\n|---|\n| b |\n\n: A table {#tbl-a}'),
    fc.tuple(caption, pick(['![', '](a.png){#fig-a}\n\n![Another](a.png){#fig-b}'], ['| a |\n|---|\n| b |\n\n: ', ' {#tbl-a}\n\n| c |\n|---|\n| d |\n\n: Another {#tbl-b}'])).map(([text, [open, close]]) => open + text + close)), { nil: undefined, freq: 6 }),
  end: often('\n', '', '\n\n'),
}).map(({ frontmatter, blocks, note, range, figure, end }) => {
  let paper = '';
  // One of each that has a name, as a name is one thing's
  if (range) paper += 'Text {#' + range[2] + '}' + range[0] + '{/' + range[2] + '} more' + (note ? '.[^2]' : '.') + (range[1] === 'below' ? '\n\n{#' + range[2] + '>>A comment<<}' : '') + '\n\n';
  if (figure) paper += figure + '\n\nSee @' + (figure.includes('tbl') ? 'tbl-a' : 'fig-a') + '.\n\n';
  blocks.forEach(([[kind, text], gap], k) => {
    if (k > 0) paper += gap === '\n' && !adjoins(blocks[k - 1][0][0], kind) ? '\n\n' : gap;
    paper += text;
    if (k === 0 && note && kind === 'text') paper += '[^1]' + (note[1] === 'below' ? '\n\n[^1]:' + note[3] + note[0] + (/^-|<<}$/.test(note[0]) && note[2] === '\n    ===' ? '' : note[2]) : '');
  });
  const noted = note && blocks[0][0][0] === 'text' && note[1] === 'end' ? '\n\n[^1]:' + note[3] + note[0] + (/^-|<<}$/.test(note[0]) && note[2] === '\n    ===' ? '' : note[2]) : '';
  const last = (range && note ? '\n\n[^2]: Another note.' : '') + (range?.[1] === 'end' ? '\n\n{#' + range[2] + '>>A comment<<}' : '');
  return frontmatter + paper + noted + last + (/\[[Rr]ef\]/.test(paper + noted) ? '\n\n[ref]: https://e.com/ref' : '') + end;
});
