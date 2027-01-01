// No paragraph of a Word file starts with a bookmark. Word for the web writes
// the text after one twice once someone edits the paragraph, the edited before
// the old, though it shows it once: 34, edited to 345, is saved as 34534. So
// export puts a paragraph's own marks (see block-layout.ts) after its first
// character, and a character that shows nowhere before any other bookmark one
// starts with, as around a caption's label, and before one that's before no
// text, as a citation's. It does so last, and import undoes it first, so the
// rest of either has each bookmark where it says. A paper with an equation is
// safe as it is, by Word for the web's own doing.
import { pushAll, spliceAll } from './arrays';
import { asExported, isOwnMark } from './libreoffice';
import { asXmlNodes, type XmlNode } from './omml';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** Where the last character of `text` starts */
const lastCharacter = (text: string): number => {
  // None is longer than that, but for one no one reads
  const from = Math.max(0, text.length - 64);
  return from + ([...graphemes.segment(text.slice(from))].pop()?.index ?? 0);
};
/** The length of the first character of `xml`, text as XML has it */
function firstCharacter(xml: string): number {
  const reference = /^&[^;]*;/.exec(xml);
  return reference ? reference[0].length : graphemes.segment(/^[^&]{1,64}/.exec(xml)![0])[Symbol.iterator]().next().value!.segment.length;
}

const SPACE = '\u200B';
/** The name of the mark after that character, which says it's export's */
const startMarkName = (mark: number): string => '_MdStart_' + mark;
const isStartMark = (name: string): boolean => /^_MdStart_\d+$/.test(name);
/** A mark after its paragraph's first character has a 0 before its own number,
 *  the last in its name */
const isPastStart = (name: string): boolean => /^_Md.*_0\d+$/.test(name);

const RANGE_STARTS = '(?:<w:commentRangeStart [^>]*/>)*';
const PARAGRAPH_START = new RegExp('<w:p(?: [^>]*)?>(?:<w:pPr>(?:(?!</w:pPr>)[^])*</w:pPr>)?(?=' + RANGE_STARTS + '<w:bookmarkStart )', 'g');
const OWN_MARKS = /(?:<w:bookmarkStart w:id="(\d+)" w:name="_Md[^"]*_\d+"\/><w:bookmarkEnd w:id="\1"\/>)+/y;
const TEXT = new RegExp('(' + RANGE_STARTS + ')<w:r>(<w:rPr>(?:(?!</w:rPr>)[^])*</w:rPr>)?<w:t(?: xml:space="preserve")?>([^<]+)</w:t>', 'y');
const NOTE_END = /<\/w:r><\/w:p>\s*<\/w:(?:foot|end)note>/y;
// Bookmarks and the ends of comments' ranges, up to the paragraph's end or an equation
const LEFT_ALONE = /(?:<w:(?:bookmarkStart|bookmarkEnd|commentRangeStart|commentRangeEnd) [^>]*>)*(?:<\/w:p>|<m:oMath)/y;

/** A part's `xml` with no paragraph with text that starts with a bookmark.
 *  `id` gives the next for a bookmark of its own. */
export function withTextFirst(xml: string, id: () => number): string {
  const out: string[] = [];
  let done = 0;
  const at = (pattern: RegExp, from: number) => {
    pattern.lastIndex = from;
    return pattern.exec(xml);
  };
  const text = (value: string) => '<w:t' + (/^ | $/.test(value) ? ' xml:space="preserve"' : '') + '>' + value + '</w:t>';
  for (const { index, 0: head } of xml.matchAll(PARAGRAPH_START)) {
    const start = index + head.length;
    if (at(LEFT_ALONE, start)) continue;
    const marks = at(OWN_MARKS, start)?.[0], found = marks === undefined ? null : at(TEXT, start + marks.length);
    // LibreOffice drops a mark that ends a note, as one after its only character
    const run = found && firstCharacter(found[3]) === found[3].length && at(NOTE_END, start + marks!.length + found[0].length) ? null : found;
    out.push(xml.slice(done, start));
    done = start;
    if (!run) {
      const mark = id();
      out.push('<w:r><w:t>' + SPACE + '</w:t></w:r><w:bookmarkStart w:id="' + mark + '" w:name="' + startMarkName(mark) + '"/><w:bookmarkEnd w:id="' + mark + '"/>');
      continue;
    }
    const [all, ranges, properties = '', value] = run, first = firstCharacter(value), rest = value.slice(first);
    out.push(ranges, '<w:r>', properties, text(value.slice(0, first)), '</w:r>', marks!.replace(/_(\d+)(?="\/>)/g, '_0$1'));
    done += marks!.length + all.length;
    // What the run has after its first character, if anything
    if (!rest && xml.startsWith('</w:r>', done)) done += '</w:r>'.length;
    else out.push('<w:r>', properties, rest && text(rest));
  }
  out.push(xml.slice(done));
  return out.join('');
}

const nameOf = (node: XmlNode): string => node['w:bookmarkStart'] === undefined ? '' : asExported(String(node[':@']?.['@_w:name'] ?? ''));
const idOf = (node: XmlNode): unknown => node[':@']?.['@_w:id'];
const propertiesOf = (run: XmlNode[]): XmlNode[] => run.filter(child => child['w:rPr'] !== undefined);
/** Whether a run holds more than its properties, and where Word last broke a page */
const holdsMore = (run: XmlNode[]): boolean => run.some(child => child['w:rPr'] === undefined && child['w:lastRenderedPageBreak'] === undefined);
const textOf = (child: XmlNode | undefined): string => asXmlNodes(child?.['w:t'] ?? child?.['w:delText']).map(part => String(part['#text'] ?? '')).join('');

/** A run that ends with text, the list it's in, and which of its paragraph's
 *  children it is or is in */
interface Place { run: XmlNode; siblings: XmlNode[]; top: XmlNode }
/** What's read of a paragraph so far: the last run, where it ends with text,
 *  and the last run with a character as those withTextFirst adds */
interface Read { last?: Place; space?: Place }
/** Marks next to each other, and what's before them */
interface Found extends Read { marks: XmlNode[]; siblings: XmlNode[]; top: XmlNode }

/** Those marks in `siblings`, a paragraph's children, or those of one of them */
function marksIn(siblings: XmlNode[], read: Read = {}, top?: XmlNode): Found[] {
  const found: Found[] = [];
  for (const node of siblings) {
    const name = nameOf(node), held = asXmlNodes(node['w:r']);
    if (isStartMark(name) || isPastStart(name)) {
      const before = found[found.length - 1];
      if (before?.siblings === siblings && before.last === read.last && !isStartMark(name) && !isStartMark(nameOf(before.marks[0]))) before.marks.push(node);
      else found.push({ marks: [node], siblings, top: top ?? node, ...read });
    } else if (held.length > 0) {
      const place = { run: node, siblings, top: top ?? node };
      if (held.some(child => textOf(child).includes(SPACE))) read.space = place;
      if (holdsMore(held)) read.last = textOf(held[held.length - 1]) ? place : undefined;
    } else if (node['m:oMath'] !== undefined) read.last = undefined;
    // LibreOffice puts one before a link in the link
    else if (node['w:pPr'] === undefined) for (const value of Object.values(node)) if (Array.isArray(value)) pushAll(found, marksIn(value as XmlNode[], read, top ?? node));
  }
  return found;
}

export const HAS_TEXT_FIRST = /_Md(?:Start_|[^"]*_0)\d/;
/** Puts the marks withTextFirst moved in `nodes`, a part's, back: a
 *  paragraph's or cell's own at its start, before text someone typed there,
 *  and another before the character it's after. And takes out the characters
 *  it added. */
export function putBackStarts(nodes: XmlNode[]): void {
  const pending = [nodes];
  while (pending.length > 0) for (const node of pending.pop()!) {
    const paragraph = node['w:p'];
    // The last first, as each changes what's after the one before
    if (Array.isArray(paragraph)) for (const found of marksIn(paragraph as XmlNode[]).reverse()) putBack(paragraph as XmlNode[], found);
    for (const value of Object.values(node)) if (Array.isArray(value)) pending.push(value as XmlNode[]);
  }
}

/** Gives `run`, of `siblings`, other children, or takes it out where they show
 *  nothing. It stays the same node, as marks before others can be after it. */
function refill(run: XmlNode, siblings: XmlNode[], children: XmlNode[]): void {
  const at = siblings.indexOf(run);
  run['w:r'] = children;
  if (!holdsMore(children) && at !== -1) siblings.splice(at, 1);
}

function putBack(paragraph: XmlNode[], { marks, siblings, top, last, space }: Found): void {
  const isAdded = isStartMark(nameOf(marks[0])), ids = new Set(marks.map(idOf));
  let at = paragraph.indexOf(last?.top ?? top);
  const rest = siblings.filter(node => !marks.includes(node) && !(node['w:bookmarkEnd'] !== undefined && ids.has(idOf(node))));
  spliceAll(siblings, 0, siblings.length, rest);
  if (isAdded) {
    // The one right before, but for text someone typed between, unless another
    // mark took it, as where someone joined two paragraphs and deleted the other's
    const held = [...asXmlNodes(space?.run['w:r'])], k = held.map(child => textOf(child).includes(SPACE)).lastIndexOf(true);
    if (!space || k === -1) return;
    const text = textOf(held[k]), from = text.lastIndexOf(SPACE), left = text.slice(0, from) + text.slice(from + SPACE.length);
    spliceAll(held, k, 1, left ? [{ [held[k]['w:t'] === undefined ? 'w:delText' : 'w:t']: [{ '#text': left }] }] : []);
    refill(space.run, space.siblings, held);
    return;
  }
  // Not in a change, as one that deletes that character
  const held = asXmlNodes(last?.run['w:r']), value = textOf(held[held.length - 1]);
  if (last?.siblings === paragraph && value && paragraph.includes(last.run)) {
    const { run } = last, from = lastCharacter(value), character = value.slice(from);
    at = paragraph.indexOf(run);
    refill(run, paragraph, from > 0 ? [...held.slice(0, -1), { 'w:t': [{ '#text': value.slice(0, from) }] }] : held.slice(0, -1));
    if (paragraph[at] === run) at++;
    // In one run with the rest of the text, as before, where it's alike
    const next = paragraph[at], after = asXmlNodes(next?.['w:r']), properties = propertiesOf(after), text = after[properties.length];
    const isAlike = text?.['w:t'] !== undefined && JSON.stringify(properties.flatMap(child => asXmlNodes(child['w:rPr']))) === JSON.stringify(propertiesOf(held).flatMap(child => asXmlNodes(child['w:rPr'])));
    if (isAlike) next['w:r'] = [...properties, { 'w:t': [{ '#text': character + textOf(text) }] }, ...after.slice(properties.length + 1)];
    else spliceAll(paragraph, at, 0, [{ ...run, 'w:r': [...propertiesOf(held), { 'w:t': [{ '#text': character }] }] }]);
    while (at > 0 && paragraph[at - 1]['w:commentRangeStart'] !== undefined) at--;
  }
  const back = (isOwn: boolean) => marks.filter(mark => isOwnMark(nameOf(mark)) === isOwn).flatMap(mark => [
    { ...mark, ':@': { ...mark[':@'], '@_w:name': String(mark[':@']!['@_w:name']).replace(nameOf(mark), name => name.replace(/_0(\d+)$/, '_$1')) } }, { 'w:bookmarkEnd': [], ':@': { '@_w:id': mark[':@']!['@_w:id'] } }]);
  spliceAll(paragraph, at, 0, back(false));
  // None of its text is left where all there was before them is gone
  spliceAll(paragraph, paragraph[0]?.['w:pPr'] === undefined ? 0 : 1, 0, back(true));
}
