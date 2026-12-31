// The comments in a paper's footnotes and endnotes, which Word drops as it
// opens a file, as it can't have any there, and with which LibreOffice can't
// open one. So export takes them out of the file once it's written, and leaves
// a mark, a hidden bookmark, for each end of a comment's range and a copy of
// the comment in a property of the document. Import puts them back before it
// reads anything, so that they come back as comments Word could have do. A
// note's reference to a note only notes refer to, which neither can have, is
// text there, as `[^2]`, after a mark that says it's one.
import { spliceAll } from './arrays';
import { asXmlNodes, type XmlNode } from './omml';

/** What a comments' part holds of a comment */
export interface CommentEntry {
  id: number;
  author: string;
  date: string;
  text: string;
  paraId: string;            // generated 8-hex-char ID
  parentParaId?: string;     // set for replies
  resolved?: true;           // its thread is marked resolved
}
/** A comment in the property, with whether it's of one in the text as well,
 *  which Word has */
type HeldComment = [id: number, paraId: string, author: string, date: string, text: string, parentParaId: string, resolved: number, isInText: number];

export const NOTE_COMMENTS_PROPERTY = 'MANUSCRIPT_NOTE_COMMENTS_';
export const NOTE_COMMENTS_WARNING = 'Word can\'t hold a comment in a footnote or an endnote, so your coauthors won\'t see those in this paper\'s notes. Put a comment on the text that has the note to show it.';

// Where a comment starts, and where it ends
const NAME = /^_MdComment([SE])(\d+)_\d+$/;
const bookmark = (name: string, id: number): string => `<w:bookmarkStart w:id="${id}" w:name="${name}"/><w:bookmarkEnd w:id="${id}"/>`;
const TAGS = /<w:commentRangeStart w:id="(\d+)"\/>|<w:commentRangeEnd w:id="(\d+)"\/>(?:<w:r><w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr><w:commentReference w:id="\2"\/><\/w:r>)?/gs;
// The names of the marks beside them, whose numbers say the order of those at
// one place (see withMarksInOrder)
const NUMBERED = /(?<= w:name="_Md[A-Za-z]+\d*(?:_[a-z\d]+)?_)\d+(?=[^\d"]?")/g;
// LibreOffice drops any bookmark at the end of a note, so the last paragraph of
// a note that ends with some starts with others that stand for them, each by
// its name
const LATE = '_MdLate', lateName = (name: string): string => name.replace('_Md', LATE);

/** The document's `xml` with each reply beside the comment it's to, given the
 *  replies to each, as export knows of one whose text is in a note only once
 *  it has written the text */
export function withRepliesPlaced(xml: string, repliesTo: ReadonlyMap<number, readonly number[]>): string {
  if (repliesTo.size === 0) return xml;
  const placed = new Set(Array.from(xml.matchAll(/<w:commentReference w:id="(\d+)"/g), ([, id]) => Number(id)));
  return xml.replace(TAGS, (tags, start: string | undefined, end: string) => tags + (repliesTo.get(Number(start ?? end)) ?? []).filter(id => !placed.has(id))
    .map(id => start === undefined ? tags.replaceAll(`w:id="${end}"`, `w:id="${id}"`) : tags.replace(start, String(id))).join(''));
}

/** A note's `xml` with marks in place of the ends of comments, each
 *  bookmark's ID and name with the next of `ids` and `numbers` */
export function withCommentsHeld(xml: string, ids: () => number, numbers: () => number): string {
  const held = xml.includes('<w:commentRange') ? xml.replace(TAGS, (_tags, start: string | undefined, end: string) => bookmark(`_MdComment${start === undefined ? 'E' + end : 'S' + start}_0`, ids())).replace(NUMBERED, () => String(numbers())) : xml;
  // With none where there are too many to match
  const [closing] = /(?:<w:bookmarkStart [^>]*><w:bookmarkEnd [^>]*>|<\/w:(?:ins|del|hyperlink|tc|tr|tbl)>|<w:p\/>|<w:p>(?:<w:pPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>)?<\/w:p>|<\/w:p>|<\/w:r>|<\/m:oMath>)*$/s.exec(held.slice(lastText(held))) ?? [''];
  const late = Array.from(closing.matchAll(/ w:name="(_Md(?:Stray|Comment)[^"]*)"/g), ([, name]) => bookmark(lateName(name), ids())).join('');
  if (!late) return held;
  const at = startOfParagraph(held, held.length - closing.length);
  return held.slice(0, at) + late + held.slice(at);
}
/** Where the last thing in `xml` that shows ends */
const lastText = (xml: string): number => Math.max(0, xml.lastIndexOf('</w:r>'), xml.lastIndexOf('</m:oMath>'));
/** Where the text of the paragraph of `xml` around `at` starts, after a note's
 *  number and its own mark, as LibreOffice drops a bookmark before those in
 *  each note but the first */
function startOfParagraph(xml: string, at: number): number {
  const start = xml.lastIndexOf('<w:p>', at), paragraph = xml.slice(start, at);
  const before = /w:name="_MdNote\d+"\/><w:bookmarkEnd [^>]*>/.exec(paragraph) ?? /^<w:p>(?:<w:pPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>)?/s.exec(paragraph);
  return start + (before ? before.index + before[0].length : 0);
}

/** The property's text for the comments in notes, `held`, and those of them in
 *  the text as well, `both` */
export const heldCommentsText = (held: readonly CommentEntry[], both: readonly CommentEntry[]): string => JSON.stringify([held, both].flatMap((some, isInText) =>
  some.map(({ id, paraId, author, date, text, parentParaId = '', resolved }): HeldComment => [id, paraId, author, date, text, parentParaId, resolved ? 1 : 0, isInText])));

const KINDS = ['number', 'string', 'string', 'string', 'string', 'string', 'number', 'number'];
function readHeld(text: string): HeldComment[] {
  try {
    const read = JSON.parse(text) as unknown;
    if (Array.isArray(read) && read.every(held => Array.isArray(held) && held.length === KINDS.length && held.every((part, k) => typeof part === KINDS[k]))) return read as HeldComment[];
  } catch { /* none, as of a file someone else wrote */ }
  return [];
}

/** The comments that the property's text, `stored`, holds, of those with a
 *  mark in the parts whose text is `marked`, and the ID each has now by the
 *  one export gave it, which it keeps, or, where one of Word's comments,
 *  `inWord`, has it, one past all of those and `taken`, in the same order. One
 *  in the text as well is that one there, which `matched` finds by the ID its
 *  paragraph had, given those of the comments Word doesn't have. */
export function heldComments(stored: string, inWord: Iterable<string>, marked: string, taken: Iterable<string>, matched: (isHeld: (paraId: string) => boolean) => ReadonlyMap<string, string>): { entries: CommentEntry[]; ids: Map<string, string> } {
  // Whose names LibreOffice puts words around, before them in some languages
  const left = new Set(Array.from(marked.matchAll(/\bname="[^"]*_Md(?:Late)?Comment[SE](\d+)_/g), ([, id]) => Number(id)));
  const held = readHeld(stored), parents = new Set(held.filter(([id]) => left.has(id)).map(([, paraId]) => paraId));
  // Those with a mark, and the replies to them that never had one
  const all = held.filter(([id, , , , , parentParaId]) => left.has(id) || parents.has(parentParaId)), used = new Set(inWord);
  let past = 0;
  if (all.some(([id, , , , , , , isInText]) => !isInText && used.has(String(id)))) for (const id of [...used, ...taken, ...all.map(([id]) => id)]) past = Math.max(past, Number(id) + 1 || 0);
  const outside = new Set(held.filter(([, , , , , , , isInText]) => !isInText).map(([, paraId]) => paraId));
  const now = new Map(all.some(([, , , , , , , isInText]) => isInText) ? Array.from(matched(paraId => outside.has(paraId)), ([id, paraId]) => [paraId, id]) : []);
  const entries: CommentEntry[] = [], ids = new Map<string, string>();
  for (const [id, paraId, author, date, text, parentParaId, resolved, isInText] of all) {
    if (ids.has(String(id))) continue;
    const own = isInText ? now.get(paraId) : String(id + past);
    if (own !== undefined) ids.set(String(id), own);
    if (!isInText) entries.push({ id: id + past, author, date, text, paraId, ...parentParaId ? { parentParaId } : {}, ...resolved ? { resolved: true } : {} });
  }
  return { entries, ids };
}

/** A comments' part, `part`, with the elements of another, `more`, or that one
 *  where it has none */
export function withElementsOf(part: string, more: string): string {
  const end = part.lastIndexOf('</');
  return end === -1 ? more : part.slice(0, end) + more.slice(more.indexOf('>', more.indexOf('<w')) + 1, more.lastIndexOf('</')) + part.slice(end);
}

const attribute = (node: XmlNode, name: string): string => String(node[':@']?.['@_w:' + name] ?? '');
/** Each node in `nodes`, a part's, in the document's order, with the list it's
 *  in, its paragraph and which note it's in */
function* nodesIn(nodes: XmlNode[]): Generator<{ node: XmlNode; siblings: XmlNode[]; paragraph?: XmlNode[]; note: number }> {
  const open: Array<{ siblings: XmlNode[]; at: number; paragraph?: XmlNode[]; note: number }> = [{ siblings: nodes, at: 0, note: 0 }];
  let notes = 0;
  while (open.length > 0) {
    const inside = open[open.length - 1], { siblings, paragraph } = inside, node = siblings[inside.at++];
    if (!node) {
      open.pop();
      continue;
    }
    yield { node, siblings, paragraph, note: inside.note };
    const note = node['w:footnote'] ?? node['w:endnote'] ? ++notes : inside.note;
    for (const [name, held] of Object.entries(node)) if (Array.isArray(held)) open.push({ siblings: held as XmlNode[], at: 0, paragraph: name === 'w:p' ? held as XmlNode[] : paragraph, note });
  }
}
const isBookmark = (node: XmlNode): boolean => node['w:bookmarkStart'] !== undefined || node['w:bookmarkEnd'] !== undefined;
/** Puts the nodes `instead` has in place of each of some, in the lists they're
 *  in, `lists`, and takes the bookmarks with the IDs `gone` out of those */
function replaceNodes(lists: Iterable<XmlNode[]>, instead: ReadonlyMap<XmlNode, XmlNode[]>, gone: ReadonlySet<string>): void {
  for (const siblings of lists) spliceAll(siblings, 0, siblings.length, siblings.flatMap(node => instead.get(node) ?? (isBookmark(node) && gone.has(attribute(node, 'id')) ? [] : [node])));
}

/** Takes the marks that stand for those at a note's end out of `nodes`, a
 *  part's, and, where LibreOffice saved the file, puts back each that it
 *  dropped, but for the end of a comment whose start is gone too, as someone
 *  deleted it with its text */
export function putBackLateMarks(nodes: XmlNode[], wasInLibreOffice: boolean): void {
  const names = new Set<string>(), starts = new Set<string>(), late: Array<{ node: XmlNode; note: number }> = [], lists = new Set<XmlNode[]>(), gone = new Set<string>();
  // The last paragraph of each note that has something that shows
  const ends = new Map<number, XmlNode[]>();
  for (const { node, siblings, paragraph, note } of nodesIn(nodes)) {
    if (paragraph && (node['w:r'] ?? node['m:oMath'])) ends.set(note, paragraph);
    const name = node['w:bookmarkStart'] === undefined ? '' : attribute(node, 'name');
    if (name) names.add(note + name);
    const [, end, comment] = NAME.exec(name.replace(LATE, '_Md')) ?? [];
    if (end === 'S') starts.add(note + ':' + comment);
    if (!name.startsWith(LATE)) continue;
    late.push({ node, note });
    lists.add(siblings);
    gone.add(attribute(node, 'id'));
  }
  replaceNodes(lists, new Map(), gone);
  if (wasInLibreOffice) for (const { node, note } of late) {
    const name = attribute(node, 'name').replace(LATE, '_Md'), id = { '@_w:id': attribute(node, 'id') }, [, end, comment] = NAME.exec(name) ?? [];
    if (!names.has(note + name) && (end !== 'E' || starts.has(note + ':' + comment))) ends.get(note)?.push({ 'w:bookmarkStart': [], ':@': { ...id, '@_w:name': name } }, { 'w:bookmarkEnd': [], ':@': id });
  }
}

/** Puts the comments of notes back in `nodes`, a part's, in place of their
 *  marks, each with the ID that `ids` gives it. One with only one end left, as
 *  someone deleted its text to there, is on nothing there, and one with
 *  neither is gone with its text. */
export function putBackComments(nodes: XmlNode[], ids: ReadonlyMap<string, string>): void {
  const places = new Map<string, { id: string; S?: XmlNode; E?: XmlNode }>(), lists = new Set<XmlNode[]>(), gone = new Set<string>();
  for (const { node, siblings, note } of nodesIn(nodes)) {
    const [, end, comment] = node['w:bookmarkStart'] === undefined ? [] : NAME.exec(attribute(node, 'name')) ?? [];
    if (!end) continue;
    lists.add(siblings);
    gone.add(attribute(node, 'id'));
    const id = ids.get(comment), key = note + ':' + comment;
    if (id !== undefined) (places.get(key) ?? places.set(key, { id }).get(key)!)[end as 'S' | 'E'] ??= node;
  }
  const instead = new Map<XmlNode, XmlNode[]>();
  for (const { id, S, E } of places.values()) {
    const own = { ':@': { '@_w:id': id } }, start: XmlNode = { 'w:commentRangeStart': [], ...own };
    const end: XmlNode[] = [{ 'w:commentRangeEnd': [], ...own }, { 'w:r': [{ 'w:rPr': [{ 'w:rStyle': [], ':@': { '@_w:val': 'CommentReference' } }] }, { 'w:commentReference': [], ...own }] }];
    if (S) instead.set(S, E ? [start] : [start, ...end]);
    if (E) instead.set(E, S ? end : [start, ...end]);
  }
  replaceNodes(lists, instead, gone);
}

/** The name of the mark before the text that shows a reference to a note Word
 *  can't have */
export const noteReferenceMarkName = (mark: number): string => '_MdNoteRef_' + mark;
const HELD = 'held:';
/** The label of the note that a reference to one with the ID `noteId`, as
 *  putBackReferences gives one, refers to */
export const heldNoteOf = (noteId: string): string | undefined => noteId.startsWith(HELD) ? noteId.slice(HELD.length) : undefined;

/** Puts such references back in `nodes`, a part's, in place of their text,
 *  with the text someone typed right after one, and leaves one someone
 *  changed as text. `reference` is the element of one. */
export function putBackReferences(nodes: XmlNode[], reference: 'w:footnoteReference' | 'w:endnoteReference'): void {
  const textOf = (node: XmlNode | undefined): string | undefined => {
    const held = asXmlNodes(node?.['w:r']).filter(child => child['w:rPr'] === undefined);
    return held.some(child => child['w:t'] === undefined && child['w:delText'] === undefined) ? undefined : held.map(child => asXmlNodes(child['w:t'] ?? child['w:delText']).map(text => String(text['#text'] ?? '')).join('')).join('');
  };
  // The run after a mark, and those after it that go on with its text
  const lists = new Set<XmlNode[]>(), instead = new Map<XmlNode, XmlNode[]>();
  let isNext = false, runs: XmlNode[] = [], from: XmlNode[] | undefined, list: XmlNode[] | undefined, start = '', pieces: string[] = [];
  for (const { node, siblings, paragraph } of nodesIn(nodes)) {
    if (attribute(node, 'name').startsWith('_MdNoteRef_')) [isNext, runs, from, list, start, pieces] = [true, [], paragraph, undefined, '', []];
    // One with an equation someone put in it is text
    if (runs.length > 0 && node['m:oMath'] !== undefined) isNext = false;
    if (!isNext || node['w:r'] === undefined) continue;
    const typed = textOf(node);
    if (typed === '') continue;
    if (start.length < 2) start = (start + (typed ?? '')).slice(0, 2);
    isNext = typed !== undefined && paragraph === from && (list ?? siblings) === siblings && '[^'.startsWith(start);
    if (!isNext) continue;
    runs.push(node);
    lists.add(list = siblings);
    const end = typed!.search(/[\]\s]/);
    pieces.push(typed!.slice(0, end === -1 ? undefined : end));
    if (end === -1) continue;
    isNext = false;
    const label = typed![end] === ']' ? pieces.join('').slice(2) : '';
    if (!label) continue;
    const [first] = runs, highlight = asXmlNodes(asXmlNodes(first['w:r']).find(child => child['w:rPr'] !== undefined)?.['w:rPr']).filter(child => child['w:highlight'] !== undefined || child['w:shd'] !== undefined);
    const style = { 'w:rStyle': [], ':@': { '@_w:val': reference === 'w:footnoteReference' ? 'FootnoteReference' : 'EndnoteReference' } }, rest = typed!.slice(end + 1);
    for (const run of runs) instead.set(run, []);
    const shown: XmlNode = { 'w:r': [{ 'w:rPr': [style, ...highlight] }, { [reference]: [], ':@': { '@_w:id': HELD + label } }] };
    const after: XmlNode[] = rest ? [{ 'w:r': [...asXmlNodes(node['w:r']).filter(child => child['w:rPr'] !== undefined), { [asXmlNodes(node['w:r']).some(child => child['w:delText'] !== undefined) ? 'w:delText' : 'w:t']: [{ '#text': rest }] }] }] : [];
    if (first === node) instead.set(node, [shown, ...after]);
    else {
      instead.set(first, [shown]);
      instead.set(node, after);
    }
  }
  replaceNodes(lists, instead, new Set());
}
