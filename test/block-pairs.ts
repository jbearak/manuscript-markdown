// Papers of every two kinds of block, one after the other, wherever a block
// can go. Each kind comes back from Word right on its own long before each
// does next to every other, and no one would write all of these by hand.

const FENCE = '$' + '$';

// Each with a label of its own where it takes one, which ID is replaced with
const BLOCKS: Record<string, string> = {
  text: 'Some *text*.', 'text on two lines': 'Some text\nthat goes on.', 'line breaks': 'One  \nTwo\\\nThree',
  heading: '## Title', 'underlined heading': 'Title\n---',
  list: '- a\n- b', 'nested list': '- a\n  - b\n- c', 'loose list': '- a\n\n- b', 'numbered list': '1. a\n2. b', 'numbered list from 3': '3. c\n4. d', tasks: '- [ ] a\n- [x] b',
  quote: '> q', 'quote of two': '> q\n>\n> r', 'quote in a quote': '> q\n>\n> > r\n>\n> s', alert: '> [!NOTE]\n> q',
  code: '```r\nx <- 1\n```', 'code after ~~~': '~~~\ny\n~~~', 'indented code': '    code\n    more',
  equation: FENCE + '\nx = 1\n' + FENCE, 'LaTeX environment': '\\begin{align}\nx &= 1\n\\end{align}',
  rule: '---', 'rule of stars': '***',
  table: '| a | b |\n|---|---|\n| c | d |', 'table without outer |': 'a|b\n-|-\nc|d', 'grid table': '+---+---+\n| a | b |\n+===+===+\n| c | d |\n+---+---+',
  'table with a caption': '| a |\n|---|\n| b |\n\n: Cap {#tbl-ID}', 'table with a directive': '<!-- table-font-size: 9 -->\n| a |\n|---|\n| b |', 'HTML table': '<table>\n<tr><td>1</td></tr>\n</table>',
  picture: '![Alt](a.png)', figure: '![Cap](a.png){#fig-ID}', HTML: '<div>\nx\n</div>', 'HTML comment': '<!-- c -->',
  'custom style': '<!-- style: note -->\nIn it\n<!-- /style -->', comment: '{==a==}{>>n<<} b', 'comment by ID': '{#ID}a{/ID} b\n{#ID>>n<<}', addition: '{++New text.++}',
  'label and quotation': '[P1]: "I felt tired."', definition: '[site]: https://e.org', 'page break': '{{< pagebreak >}}',
};

/** `text` in what starts with `start`, and whose other lines do with `line` */
const inside = (start: string, line: string, text: string): string => start + text.replace(/\n(.*)/g, (_, rest: string) => '\n' + (rest ? line + rest : line.trimEnd()));

const CONTAINERS: Record<string, (blocks: string) => string> = {
  'the text': blocks => 'Before.\n\n' + blocks + '\n\nAfter.\n',
  'a list item': blocks => inside('- ', '  ', 'Lead.\n\n' + blocks) + '\n- z\n',
  'a numbered item': blocks => inside('1. ', '   ', 'Lead.\n\n' + blocks) + '\n\n2. z\n',
  'a quote': blocks => inside('> ', '> ', 'Lead.\n\n' + blocks + '\n\nEnd.') + '\n',
  'a note': blocks => 'x[^1]\n\n' + inside('[^1]: ', '    ', 'Lead.\n\n' + blocks) + '\n',
};

/** The papers, each with its name. With `each`, every pair in every
 *  container, or else in one, in turn. */
export function blockPairs(each: boolean): Array<[name: string, paper: string]> {
  const papers: Array<[string, string]> = [], containers = Object.entries(CONTAINERS);
  for (const [first, above] of Object.entries(BLOCKS)) {
    for (const [second, below] of Object.entries(BLOCKS)) {
      const pair = above.replaceAll('ID', 'p') + '\n\n' + below.replaceAll('ID', 'q');
      for (const [place, put] of each ? containers : [containers[(papers.length + Math.floor(papers.length / containers.length)) % containers.length]]) {
        papers.push([first + ', then ' + second + ', in ' + place, put(pair)]);
      }
    }
  }
  return papers;
}
