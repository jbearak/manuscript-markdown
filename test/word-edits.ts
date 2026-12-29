/**
 * The small edits someone can make in Word to a document's paragraphs and
 * tables, each made in turn, and the words Word shows of one, to check that
 * an edit loses no more than it takes out.
 */

/** The paragraphs and tables of a body's XML, in turn, with what's between them */
export function blocksOf(body: string): string[] {
  const blocks: string[] = [];
  let at = 0;
  for (const next = /<w:(tbl|p)[ >]/g; ;) {
    next.lastIndex = at;
    const match = next.exec(body);
    if (!match) break;
    const alone = /^<w:p(?: [^>]*)?\/>/.exec(body.slice(match.index, match.index + 400))?.[0], close = '</w:' + match[1] + '>';
    const end = alone ? match.index + alone.length : body.indexOf(close, match.index) + close.length;
    if (match.index > at) blocks.push(body.slice(at, match.index));
    blocks.push(body.slice(match.index, end));
    at = end;
  }
  if (at < body.length) blocks.push(body.slice(at));
  return blocks;
}

/** What starts a paragraph, before its text */
export const PARAGRAPH_START = /^<w:p(?: [^>]*)?>(?:<w:pPr>.*?<\/w:pPr>)?/s;
const RUN = /<w:r>(?:(?!<\/w:r>)[^])*?<w:(?:t|br|footnoteReference)[ \/>](?:(?!<\/w:r>)[^])*<\/w:r>/g;
const ROW = /<w:tr>(?:(?!<\/w:tr>)[^])*<\/w:tr>/g;
const run = (xml: string) => '<w:r><w:t xml:space="preserve">' + xml + '</w:t></w:r>';
const isTable = (block: string) => block.startsWith('<w:tbl>');
/** Whether Word shows a paragraph, and doesn't end a section in it */
const isShown = (block: string) => PARAGRAPH_START.test(block) && /<w:t[ >]/.test(block) && !/<w:vanish\/>|w:line="1"|sectPr/.test(block.split('</w:pPr>')[0]);
const TYPED = ['Typed ', '- ', '&gt; ', '1. ', '# ', '| ', '~~~ ', '[a] '];

/** Each such edit of `blocks`, with what it is and the blocks after it */
export function* wordEdits(blocks: readonly string[]): Generator<[string, string[]]> {
  const at = (k: number, ...now: string[]) => [...blocks.slice(0, k), ...now, ...blocks.slice(k + 1)];
  for (const [k, block] of blocks.entries()) {
    if (block.includes('sectPr')) continue;
    const without = (piece: RegExpMatchArray) => at(k, block.slice(0, piece.index) + block.slice(piece.index! + piece[0].length));
    if (isShown(block) || isTable(block)) {
      yield ['block ' + k + ' deleted', at(k)];
      yield ['a paragraph added before block ' + k, at(k, '<w:p>' + run('Brand new.') + '</w:p>', block)];
      const next = blocks.findIndex((other, n) => n > k && (isShown(other) || isTable(other)));
      if (next !== -1) {
        const swapped = at(k, blocks[next]);
        swapped[next] = block;
        yield ['blocks ' + k + ' and ' + next + ' swapped', swapped];
        if (next === k + 1 && !isTable(block) && !isTable(blocks[next])) {
          yield ['paragraphs ' + k + ' and ' + next + ' joined', [...blocks.slice(0, k), block.replace(/<\/w:p>$/, '') + blocks[next].replace(PARAGRAPH_START, ''), ...blocks.slice(next + 1)]];
        }
      }
    }
    if (isShown(block)) {
      for (const typed of TYPED) yield [typed + 'typed at the start of paragraph ' + k, at(k, block.replace(PARAGRAPH_START, start => start + run(typed)))];
      yield ['text typed at the end of paragraph ' + k, at(k, block.replace(/<\/w:p>$/, () => run(': typed') + '</w:p>'))];
      yield ['Enter and text after paragraph ' + k, at(k, block, PARAGRAPH_START.exec(block)![0] + run('Typed') + '</w:p>')];
      yield ['the style of paragraph ' + k + ' cleared', at(k, /^<w:p(?: [^>]*)?>/.exec(block)![0] + block.replace(PARAGRAPH_START, ''))];
    }
    for (const [n, piece] of [...block.matchAll(RUN)].entries()) if (!/<w:vanish\/>/.test(piece[0])) yield ['run ' + n + ' of block ' + k + ' deleted', without(piece)];
    const rows = isTable(block) ? [...block.matchAll(ROW)] : [];
    if (rows.length > 1) for (const [n, row] of rows.entries()) yield ['row ' + n + ' of block ' + k + ' deleted', without(row)];
  }
}

/** The words Word shows in a document's XML, each with how often */
export function wordsShown(xml: string): Map<string, number> {
  const text = xml.replace(/<w:r>(?:(?!<\/w:r>)[^])*<w:vanish\/>(?:(?!<\/w:r>)[^])*<\/w:r>/g, '').replace(/<w:(?:br|tab|cr)[ \/][^>]*>|<\/w:p>/g, ' ').replace(/<w:instrText[^]*?<\/w:instrText>|<[^>]+>/g, '');
  const words = new Map<string, number>();
  for (const [word] of text.replace(/&\w+;/g, ' ').matchAll(/[\p{L}\p{N}]+/gu)) words.set(word, (words.get(word) ?? 0) + 1);
  return words;
}
