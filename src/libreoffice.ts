// What LibreOffice writes otherwise than Word when it saves a .docx, though
// no one edited it, undone before import reads the part. Import reads all
// else of LibreOffice's as Word's. scripts/round-trip.ts can take papers
// through it, which is how each of these was found.
import { pushAll, spliceAll } from './arrays';
import { asXmlNodes, type XmlNode } from './omml';

/** Whether docProps/app.xml, `text`, says LibreOffice saved the file, or an
 *  office made from it */
export const isLibreOffice = (text: string | undefined): boolean => /<(?:\w+:)?Application>\s*(?:LibreOffice|Collabora)/.test(text ?? '');

/** The name of the mark before the space at a line's end in a link, whose
 *  style, which says it's one elsewhere, a link's takes the place of, or
 *  right after another line's end */
export const lineEndMarkName = (mark: number): string => '_MdLineEnd_' + mark;
/** The name of the bookmark around a link's text whose end LibreOffice loses
 *  where it saves its own file again (see withLinkTexts in md-to-docx.ts) */
export const linkTextName = (mark: number, href: string): string => (/^[^#]+#/.test(href) ? PLACE_TEXT : '_MdLinkText') + mark;
// That of one to a place in a page or a file, which it writes as a field
const PLACE_TEXT = '_MdLinkTextPlace';
const isLineEndMark = (name: string): boolean => /^_MdLineEnd_\d+$/.test(name);

/** A hash of `text`, of five small letters and digits */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let k = 0; k < text.length; k++) hash = Math.imul(hash ^ text.charCodeAt(k), 0x01000193);
  return (hash >>> 0).toString(36).padStart(7, '0').slice(-5);
}

/** What the style of inline code shows */
interface CodeLook { font: string; fill: string }

const attributeOf = (node: XmlNode | undefined, name: string): string => String(node?.[':@']?.['@_w:' + name] ?? '');
const propertiesOf = (run: XmlNode): XmlNode[] => asXmlNodes(asXmlNodes(run['w:r']).find(child => child['w:rPr'] !== undefined)?.['w:rPr']);
const propertyOf = (properties: XmlNode[], name: string): XmlNode | undefined => properties.find(child => child[name] !== undefined);
const styleOf = (run: XmlNode): string => attributeOf(propertyOf(propertiesOf(run), 'w:rStyle'), 'val');

/** How inline code looks in the styles part of `styles` */
export function codeLookOf(styles: XmlNode[] | null): CodeLook | undefined {
  const all = asXmlNodes(styles?.find(node => node['w:styles'] !== undefined)?.['w:styles']);
  const style = all.find(node => node['w:style'] !== undefined && attributeOf(node, 'styleId').toLowerCase() === 'codechar');
  const properties = asXmlNodes(asXmlNodes(style?.['w:style']).find(child => child['w:rPr'] !== undefined)?.['w:rPr']);
  const font = attributeOf(propertyOf(properties, 'w:rFonts'), 'ascii');
  return font ? { font, fill: attributeOf(propertyOf(properties, 'w:shd'), 'fill') } : undefined;
}

/** Gives a run in a link the style of code or of a line's end that the
 *  link's took the place of, where it still looks as code, or has the mark
 *  of a line's end before it */
function restoreRunStyle(run: XmlNode, code: CodeLook | undefined, endsLine: boolean): void {
  const properties = propertiesOf(run), style = propertyOf(properties, 'w:rStyle');
  const isCode = !!code && attributeOf(propertyOf(properties, 'w:rFonts'), 'ascii') === code.font && attributeOf(propertyOf(properties, 'w:shd'), 'fill') === code.fill;
  if (!style || !endsLine && !isCode) return;
  style[':@'] = { ...style[':@'], '@_w:val': endsLine ? 'ManuscriptLineEnd' : 'CodeChar' };
  if (isCode) for (const name of ['w:rFonts', 'w:shd']) delete propertyOf(properties, name)?.[name];
}

const childOf = (nodes: XmlNode[], name: string): XmlNode[] => asXmlNodes(nodes.find(node => node[name] !== undefined)?.[name]);
const textOf = (run: XmlNode): string => asXmlNodes(run['w:r']).flatMap(child => asXmlNodes(child['w:t'] ?? child['w:delText'])).map(text => String(text['#text'] ?? '')).join('');

/** The styles of the runs in `nodes`, a link's: of code, and of the line end
 *  after each mark of one. That's its space, past what someone typed right
 *  before it, or the one the next run starts with, where LibreOffice has
 *  saved the file again. */
function restoreRunStyles(nodes: XmlNode[], code: CodeLook | undefined): void {
  const spaces = new Map<XmlNode, XmlNode>();
  let isAwaited = false, isNext = false, merged: XmlNode | undefined;
  // The run that starts with the space gets one before it with that alone
  const split = () => {
    if (!merged) return;
    const parts = asXmlNodes(merged['w:r']), name = parts.some(child => child['w:delText'] !== undefined) ? 'w:delText' : 'w:t';
    const text = parts.flatMap(child => asXmlNodes(child[name])).find(text => String(text['#text'] ?? '') !== '')!;
    text['#text'] = String(text['#text']).slice(1);
    const space: XmlNode = { 'w:r': [...structuredClone(parts.filter(child => child['w:rPr'] !== undefined)), { [name]: [{ '#text': ' ' }] }] };
    restoreRunStyle(space, code, true);
    spaces.set(merged, space);
    [merged, isAwaited] = [undefined, false];
  };
  const restore = (siblings: XmlNode[]) => {
    for (const node of siblings) {
      if (changedIn(node).length > 0) restore(changedIn(node));
      else if (node['w:bookmarkStart'] !== undefined && isLineEndMark(attributeOf(node, 'name'))) {
        split();
        isAwaited = isNext = true;
      } else if (node['w:r'] !== undefined) {
        restoreRunStyle(node, code, false);
        if (!isAwaited) continue;
        const text = textOf(node);
        if (text === ' ') {
          restoreRunStyle(node, code, true);
          [merged, isAwaited] = [undefined, false];
        } else if (isNext && text.startsWith(' ')) merged = node;
        else split();
        isNext = false;
      }
    }
  };
  restore(nodes);
  split();
  if (spaces.size === 0) return;
  const insert = (siblings: XmlNode[]) => {
    for (const node of siblings) if (changedIn(node).length > 0) insert(changedIn(node));
    if (siblings.some(node => spaces.has(node))) spliceAll(siblings, 0, siblings.length, siblings.flatMap(node => spaces.has(node) ? [spaces.get(node)!, node] : [node]));
  };
  insert(nodes);
}

const characterOf = (node: XmlNode): string => {
  const character = asXmlNodes(node['w:r']).find(child => child['w:fldChar'] !== undefined);
  return character ? attributeOf(character, 'fldCharType') : '';
};
const INSTRUCTIONS = ['w:instrText', 'w:delInstrText'];
const instructionIn = (run: XmlNode): string => asXmlNodes(run['w:r']).flatMap(child => INSTRUCTIONS.flatMap(name => asXmlNodes(child[name]).map(text => String(text['#text'] ?? '')))).join('');
/** Whether `node` is a run that only starts, ends or parts a field, or says what it does */
const isOfField = (node: XmlNode): boolean => node['w:r'] !== undefined && asXmlNodes(node['w:r']).every(child => child['w:rPr'] !== undefined || child['w:fldChar'] !== undefined || INSTRUCTIONS.some(name => child[name] !== undefined));
const changedIn = (node: XmlNode): XmlNode[] => asXmlNodes(node['w:ins'] ?? node['w:del']);
/** `nodes` with what's in each tracked change in place of it, a deletion in
 *  another's insertion too */
const withoutChanges = (nodes: XmlNode[]): XmlNode[] => nodes.flatMap(node => changedIn(node).length > 0 ? withoutChanges(changedIn(node)) : [node]);
const isEmptyRun = (node: XmlNode): boolean => node['w:r'] !== undefined ? asXmlNodes(node['w:r']).every(child => child['w:rPr'] !== undefined) : changedIn(node).length > 0 && changedIn(node).every(isEmptyRun);
const isBookmark = (node: XmlNode): boolean => node['w:bookmarkStart'] !== undefined || node['w:bookmarkEnd'] !== undefined;
/** Whether `node` is a bookmark's or an empty run, in a tracked change or not */
const holdsNothing = (node: XmlNode): boolean => isBookmark(node) || isEmptyRun(node);

/** Whether `node` is a comment's end or its reference, in a tracked change or not */
const isCommentEnd = (node: XmlNode): boolean => node['w:commentRangeEnd'] !== undefined || node['w:r'] !== undefined && asXmlNodes(node['w:r']).some(child => child['w:commentReference'] !== undefined)
  || changedIn(node).length > 0 && changedIn(node).every(isCommentEnd);
/** Whether `node` is a run in the style of the link before it, or holds
 *  nothing but such runs. One with nothing in it is before an equation in
 *  the link. */
function isLinkText(node: XmlNode, style: string): boolean {
  if (!style) return false;
  if (node['w:r'] !== undefined) return styleOf(node) === style && !characterOf(node);
  const held = changedIn(node);
  return held.length > 0 && held.every(child => isLinkText(child, style));
}
/** The style of a link, that of the first run of its `nodes` that has one */
const linkStyleOf = (nodes: XmlNode[]): string => withoutChanges(nodes).map(styleOf).find(Boolean) ?? '';

/** Whether `name` is a mark of a paragraph or a cell, not of a piece of its text */
const isOwnMark = (name: string): boolean => /^_Md(?:Layout|Row|Cell)\d/.test(name);

/** A paragraph's nodes, with the end of a comment right before a field
 *  before its result, which LibreOffice puts it at the start of where it
 *  saves its own file again */
function withCommentsBeforeResults(nodes: XmlNode[]): XmlNode[] {
  if (!nodes.some(isCommentEnd)) return nodes;
  const out: XmlNode[] = [];
  for (let k = 0; k < nodes.length; k++) {
    let end = k + 1;
    if (characterOf(nodes[k]) === 'separate') while (end < nodes.length && (isCommentEnd(nodes[end]) || isEmptyRun(nodes[end]))) end++;
    const between = nodes.slice(k + 1, end);
    pushAll(out, [...between.filter(isCommentEnd), nodes[k], ...between.filter(node => !isCommentEnd(node))]);
    k = end - 1;
  }
  return out;
}

/** Takes what a link's text, which starts at `from` of `nodes`, starts with
 *  out of it: its paragraph's marks and the start and end of each comment
 *  that isn't in it, which are `before` it, and the other marks */
function leadOf(nodes: XmlNode[], from: number): { before: XmlNode[]; marks: XmlNode[] } {
  let text = from;
  // With any empty run but one before an equation, which has the link's style
  while (text < nodes.length && (isBookmark(nodes[text]) || isCommentEdge(nodes[text]) || isEmptyRun(nodes[text]) && nodes[text + 1]?.['m:oMath'] === undefined)) text++;
  const starts = new Set(nodes.slice(from, text).flatMap(node => node['w:commentRangeStart'] === undefined ? [] : [attributeOf(node, 'id')])), within = new Set<string>();
  for (let k = text; starts.size > within.size && k < nodes.length; k++) if (nodes[k]['w:commentRangeEnd'] !== undefined && starts.has(attributeOf(nodes[k], 'id'))) within.add(attributeOf(nodes[k], 'id'));
  const isWithin = (node: XmlNode) => node['w:commentRangeStart'] !== undefined && within.has(attributeOf(node, 'id'));
  const lead = nodes.splice(from, text - from).filter(node => !isEmptyRun(node)), comments = lead.filter(node => !isBookmark(node));
  spliceAll(nodes, from, 0, comments.filter(isWithin));
  const own = new Set(lead.filter(node => isOwnMark(attributeOf(node, 'name'))).map(node => attributeOf(node, 'id')));
  const isOwn = (node: XmlNode) => isBookmark(node) && own.has(attributeOf(node, 'id'));
  return { before: [...lead.filter(isOwn), ...comments.filter(node => !isWithin(node))], marks: lead.filter(node => isBookmark(node) && !isOwn(node)) };
}

/** Whether `node` is where a comment starts or ends, or its reference */
const isCommentEdge = (node: XmlNode): boolean => node['w:commentRangeStart'] !== undefined || isCommentEnd(node);

/** Whether `node` is a run of text alone, tracked or not */
const isText = (node: XmlNode): boolean => node['w:r'] !== undefined ? asXmlNodes(node['w:r']).every(child => ['w:rPr', 'w:t', 'w:delText'].some(name => child[name] !== undefined))
  : changedIn(node).length > 0 && changedIn(node).every(isText);

/** Whether `node` can be between a mark and its equation: nothing, a comment's
 *  start or end, or text someone typed right before the equation */
const isBesideMark = (node: XmlNode): boolean => holdsNothing(node) || isCommentEdge(node) || isText(node);

/** Whether `node` is an equation, or a run of a note's reference or a picture */
const isOwnPiece = (node: XmlNode): boolean => node['m:oMath'] !== undefined || changedIn(node).some(isOwnPiece)
  || asXmlNodes(node['w:r']).some(child => ['w:footnoteReference', 'w:endnoteReference', 'w:drawing'].some(name => child[name] !== undefined));

/** Where the text of a link in `style` whose first run ends at `from` ends:
 *  after its last, past what's between its runs, as a bookmark or a
 *  comment's end, and after an equation, which has no style but for the empty run before it */
function linkEnd(nodes: XmlNode[], from: number, style: string): number {
  let end = from, isAfterText = false;
  for (let next = from; style && next < nodes.length; next++) {
    const isText = isLinkText(nodes[next], style);
    if (isText || isAfterText && nodes[next]['m:oMath'] !== undefined) end = next + 1;
    else if (!isCommentEnd(nodes[next]) && ['w:r', 'w:ins', 'w:del', 'w:hyperlink', 'm:oMath'].some(name => nodes[next][name] !== undefined)) break;
    if (!isBookmark(nodes[next])) isAfterText = isText;
  }
  return end;
}

// Styles that say nothing of a link in one's text: a note's, and code's and a
// line end's, which a link's takes the place of
const isPlain = (run: XmlNode): boolean => ['', 'codechar', 'manuscriptlineend', 'footnotereference', 'endnotereference'].includes(styleOf(run).toLowerCase());
/** Whether `run` holds text, with any tabs, line ends and hyphens, and nothing else */
const isWriting = (run: XmlNode): boolean => { const held = asXmlNodes(run['w:r']).filter(child => child['w:rPr'] === undefined); return held.length > 0 && held.every(child => ['w:t', 'w:delText', 'w:tab', 'w:br', 'w:noBreakHyphen', 'w:softHyphen'].some(name => child[name] !== undefined)); };
/** Whether `held`, what a link holds, isn't in one: LibreOffice has a style on
 *  all of a link's text, but where someone deletes that, it still writes the
 *  link, around the text after it, or what they typed, with any equation, note
 *  or picture beside that. One with none of that text beside it can be all of
 *  a link, but not where the bookmark around the link's text ends before it. */
const isAfterDeletedLink = (held: XmlNode[]): boolean => {
  const runs = withoutChanges(held), pieces = runs.filter(node => !holdsNothing(node) && !isCommentEdge(node) && !isOfField(node)), bookmarks = linkBookmarks(held);
  return pieces.length > 0 && pieces.every(node => isWriting(node) ? isPlain(node) : isOwnPiece(node))
    && (pieces.some(isWriting) || bookmarks.length > 0 && bookmarks.every(({ isEnded }) => isEnded) && runs.every(isPlain));
};

/** The bookmarks around links' text (see linkTextName) that start before any
 *  text in `held`: whether each ends there too, as that of a link someone
 *  deleted does, and whether its link is to a place */
function linkBookmarks(held: XmlNode[]): { isEnded: boolean; toPlace: boolean }[] {
  const text = held.findIndex(node => !holdsNothing(node) && !isCommentEdge(node)), lead = text === -1 ? held : held.slice(0, text);
  const ended = new Set(lead.filter(node => node['w:bookmarkEnd'] !== undefined).map(node => attributeOf(node, 'id')));
  return lead.filter(node => attributeOf(node, 'name').startsWith('_MdLinkText')).map(node => ({ isEnded: ended.has(attributeOf(node, 'id')), toPlace: attributeOf(node, 'name').startsWith(PLACE_TEXT) }));
}

/** Whether the text of a link in a link to a place, whose nodes are `held`,
 *  is of the outer one. LibreOffice writes two so, the one to a place around
 *  the other, where someone deleted the text of either, and in a deletion.
 *  The bookmark around the text that's left (see linkTextName) says which it
 *  is, or the one of the text that's gone, which ends before any. */
function isOfPlace(held: XmlNode[]): boolean {
  const bookmarks = linkBookmarks(held), own = bookmarks.find(({ isEnded }) => !isEnded);
  if (own) return own.toPlace;
  if (held.some(node => node['w:del'] !== undefined) && held.every(node => node['w:del'] !== undefined || holdsNothing(node) || isCommentEdge(node))) return true;
  return bookmarks.length > 0 && !bookmarks[bookmarks.length - 1].toPlace;
}

/** The bookmark (see linkTextName) around the text of a link: its ID, where
 *  one starts in its `lead`, or right before it, which is at `start` of
 *  `before`, and doesn't end there, as that of a link someone deleted does */
function linkTextOf(lead: XmlNode[], before: XmlNode[], start = before.length): string | undefined {
  const isNothing = (node: XmlNode) => holdsNothing(node) || isCommentEdge(node) || isOfField(node);
  const text = lead.findIndex(node => !isNothing(node)), ended = new Set<string>();
  const open = (nodes: XmlNode[], from: number): string | undefined => {
    for (let k = from; k >= 0 && isNothing(nodes[k]); k--) {
      if (nodes[k]['w:bookmarkEnd'] !== undefined) ended.add(attributeOf(nodes[k], 'id'));
      else if (attributeOf(nodes[k], 'name').startsWith('_MdLinkText') && !ended.has(attributeOf(nodes[k], 'id'))) return attributeOf(nodes[k], 'id');
    }
    return undefined;
  };
  return open(lead, (text === -1 ? lead.length : text) - 1) ?? open(before, start - 1);
}
/** Where the text of a link ends in `nodes` by that bookmark, past what
 *  someone typed at its end, which `isTyped` says a node is, from `from` on,
 *  or -1 where it has none, and undefined where that doesn't end there, as
 *  in a paragraph someone split. The bookmark can end in a link or a field
 *  right after it, before the text of that. */
function linkTextEnd(nodes: XmlNode[], from: number, bookmark: string | undefined, isTyped: (node: XmlNode) => boolean): number | undefined {
  if (bookmark === undefined) return -1;
  const isEnd = (node: XmlNode) => node['w:bookmarkEnd'] !== undefined && attributeOf(node, 'id') === bookmark;
  let end = from;
  while (end < nodes.length && !isEnd(nodes[end])) {
    // The end of a field the link is in
    if (characterOf(nodes[end]) === 'end') return -1;
    if (nodes[end]['w:hyperlink'] !== undefined || characterOf(nodes[end]) === 'begin') {
      const isLink = nodes[end]['w:hyperlink'] !== undefined, next = isLink ? asXmlNodes(nodes[end]['w:hyperlink']) : nodes;
      for (let k = isLink ? 0 : end; k < next.length && (holdsNothing(next[k]) || isCommentEdge(next[k]) || isOfField(next[k])); k++) if (isEnd(next[k])) return end;
      return -1;
    }
    end++;
  }
  if (end === nodes.length) return undefined;
  // Which goes before the marks there, of the piece after it
  const text = ++end;
  while (end < nodes.length && isBookmark(nodes[end])) end++;
  const typed = end;
  while (end < nodes.length && isTyped(nodes[end]) && !isEmptyRun(nodes[end]) && !isOwnPiece(nodes[end])) end++;
  if (end > typed) spliceAll(nodes, text, 0, nodes.splice(typed, end - typed));
  return text + end - typed;
}

/** Puts the marks of how the paper writes a piece that end the first `end`
 *  of a link's `held` last there. Returns how many nodes they are. */
function marksOfNext(held: XmlNode[], end: number): number {
  let from = end;
  while (from > 0 && isBookmark(held[from - 1])) from--;
  const last = held.slice(from, end), ids = new Set(last.filter(node => attributeOf(node, 'name').startsWith('_MdWritten')).map(node => attributeOf(node, 'id')));
  const marks = last.filter(node => ids.has(attributeOf(node, 'id')));
  spliceAll(held, from, last.length, [...last.filter(node => !marks.includes(node)), ...marks]);
  return marks.length;
}

/** A paragraph's nodes, with a note, a picture or an equation right after a
 *  link out of it, which LibreOffice puts at its end, a comment's start or
 *  end right before one out of it, which it puts at its start, and with all
 *  the text of a link right after another in it, which it ends after its
 *  first run. The empty run it writes before an equation has the link's
 *  style where that's in the link. */
function withLinksApart(nodes: XmlNode[]): XmlNode[] {
  const out: XmlNode[] = [];
  for (let k = 0; k < nodes.length; k++) {
    if (nodes[k]['w:hyperlink'] === undefined) {
      out.push(nodes[k]);
      continue;
    }
    // One in another, as it saves a link after another a second time, is after it
    const inner = asXmlNodes(nodes[k]['w:hyperlink']).findIndex(node => node['w:hyperlink'] !== undefined);
    if (inner !== -1) spliceAll(nodes, k + 1, 0, asXmlNodes(nodes[k]['w:hyperlink']).splice(inner));
    const held = asXmlNodes(nodes[k]['w:hyperlink']);
    if (isAfterDeletedLink(held)) {
      pushAll(out, held);
      continue;
    }
    let last = out.length - 1;
    while (last >= 0 && isBookmark(out[last])) last--;
    const isAfterLink = last >= 0 && (out[last]['w:hyperlink'] !== undefined || characterOf(out[last]) === 'end');
    const style = linkStyleOf(held), bookmark = linkTextOf(held, out), { before, marks } = leadOf(held, 0);
    spliceAll(held, 0, 0, marks);
    pushAll(out, before);
    out.push(nodes[k]);
    const isTyped = (node: XmlNode) => isLinkText(node, style);
    let own = linkTextEnd(held, 0, bookmark, isText) ?? -1;
    // And its text after the end of a comment in it, which LibreOffice ends the
    // bookmark before, once it has joined the two
    if (own !== -1) {
      const isBeside = (node: XmlNode) => isEmptyRun(node) || isCommentEdge(node) || isBookmark(node) && !attributeOf(node, 'name').startsWith('_MdLinkText');
      const rest = held.slice(own), text = rest.findIndex(node => !isBeside(node));
      if (text !== -1 && rest.slice(0, text).some(isCommentEnd) && rest.slice(text).every(node => isTyped(node) || isBeside(node))) own = held.length;
    }
    const from = k + 1, after = own === -1 ? linkTextEnd(nodes, from, bookmark, isTyped) ?? nodes.length : -1;
    // All it holds is its text where that goes on after it
    let end = own === -1 ? held.length : own;
    if (own === -1 && after === -1) while (end > 0 && !isTyped(held[end - 1])) end--;
    // All the text of one it saves again can be after it, as where a comment
    // ends right before it, but not where its bookmark ends in it
    const isAllAfter = isAfterLink || held.every(node => holdsNothing(node) || isCommentEdge(node)) && !linkBookmarks(held).some(({ isEnded }) => isEnded);
    if (!style || end === 0 && !isAllAfter && after === -1) continue;
    if (end > 0 && isEmptyRun(held[end - 1])) {
      const next = held.findIndex((node, at) => at >= end && !isBookmark(node));
      if (held[next]?.['m:oMath'] !== undefined) end = next + 1;
    }
    // With a comment's end after its own text, and any comment on what's out
    while (end < held.length && isCommentEnd(held[end])) end++;
    // And with no mark after its text, which is of the piece after it
    if (own !== -1) end -= marksOfNext(held, end);
    if (own !== -1 || end > 0 && held.slice(end).every(node => holdsNothing(node) || isOwnPiece(node) || isCommentEdge(node))) pushAll(out, held.splice(end));
    if (after !== -1 || own === -1 && isAllAfter) {
      const to = after !== -1 ? after : linkEnd(nodes, from, style);
      pushAll(held, nodes.slice(from, to));
      // And a comment's end before that text goes before the link
      const lead = leadOf(held, 0);
      spliceAll(held, 0, 0, lead.marks);
      spliceAll(out, out.lastIndexOf(nodes[k]), 0, lead.before);
      spliceAll(held, 0, held.length, withMarksInOrder(held));
      k = to - 1;
    }
  }
  // Those that came out of a link are beside what's after it
  return out.some(node => node['w:hyperlink'] !== undefined) ? withMarksInOrder(out) : out;
}

/** Takes three references to a comment in one run out of a paragraph's
 *  `nodes`, as LibreOffice writes after a link to a place whose text someone
 *  deleted, or at the start of the next paragraph, where the comment is the
 *  same as one there or in the paragraph `before`, by what each of `comments`
 *  says, with the three after them that it wrote as it last saved the file */
function withoutRepeatedComments(nodes: XmlNode[], before: XmlNode[], comments: ReadonlyMap<string, string>): void {
  const runs = (held: XmlNode[]): XmlNode[] => held.flatMap(node => node['w:r'] !== undefined ? [node] : runs(asXmlNodes(node['w:hyperlink'] ?? node['w:ins'] ?? node['w:del'])));
  const referencesIn = (run: XmlNode) => asXmlNodes(run['w:r']).filter(child => child['w:commentReference'] !== undefined).map(child => comments.get(attributeOf(child, 'id')));
  const all = runs(nodes), repeated = all.filter(run => { const said = referencesIn(run); return said.length > 2 && said.length % 3 === 0 && said[0] !== undefined; });
  if (repeated.length === 0) return;
  const others = new Set([...runs(before), ...all.filter(run => !repeated.includes(run))].flatMap(referencesIn));
  const without = (run: XmlNode) => { run['w:r'] = asXmlNodes(run['w:r']).filter(child => child['w:commentReference'] === undefined); };
  for (const run of repeated) {
    if (!referencesIn(run).every(said => others.has(said))) continue;
    // And the three or more it wrote the last times, once it saved those, but not someone's own after them
    const at = all.indexOf(run), earlier = new Set([...runs(before), ...all.slice(0, at + 1)].flatMap(referencesIn));
    let end = at + 1;
    while (end < all.length && referencesIn(all[end]).length === 1 && earlier.has(referencesIn(all[end])[0]) && asXmlNodes(all[end]['w:r']).every(child => child['w:t'] === undefined)) end++;
    for (const copy of all.slice(at + 1, end - (end - at - 1) % 3)) without(copy);
    without(run);
  }
}

/** Takes out of a paragraph's `nodes`, and those of the one `after` it, what
 *  LibreOffice wrote four times: what a link to a place starts with where
 *  that's no text, as once someone deletes the text before it. It writes
 *  - an equation three times there, or six once it saves that, and once after
 *    what's next, as a run of text, another equation or the start of a field
 *  - a note's reference there, and one whose ID is three more in the next run
 *    of text, which holds nothing else otherwise
 *  - a comment's reference there, and three in one run (see
 *    withoutRepeatedComments)
 *  - a picture there, and in the formatting of the runs after it, where none
 *    can be (see undoLibreOffice) */
function withoutRepeats(nodes: XmlNode[], after: XmlNode[]): void {
  // Each node with those it's among, what's in links and changes too
  const flat = (held: XmlNode[], isInLink = false): { node: XmlNode; among: XmlNode[]; isInLink: boolean }[] => held.flatMap(node => {
    const within = node['w:hyperlink'] ?? node['w:ins'] ?? node['w:del'];
    return within !== undefined ? flat(asXmlNodes(within), isInLink || node['w:hyperlink'] !== undefined) : node['w:pPr'] !== undefined ? [] : [{ node, among: held, isInLink }];
  });
  const all = flat(nodes), isEquation = (node: XmlNode) => node['m:oMath'] !== undefined || node['m:oMathPara'] !== undefined;
  const starts: number[] = [];
  const count = all.length;
  let instruction = '';
  all.forEach(({ node, isInLink }, k) => {
    const type = characterOf(node);
    if (type === 'begin') instruction = '';
    if (type !== 'separate') instruction += instructionIn(node);
    // Or in the link before it, which LibreOffice can join it to
    if (type === 'separate' ? /^\s*HYPERLINK\s/.test(instruction) : isInLink && isEquation(node)) starts.push(type === 'separate' ? k + 1 : k);
  });
  if (starts.length === 0) return;
  pushAll(all, flat(after));
  const referencesIn = (run: XmlNode, name: string) => asXmlNodes(run['w:r']).filter(child => child[name] !== undefined).map(child => attributeOf(child, 'id'));
  const without = (run: XmlNode, name: string) => { run['w:r'] = asXmlNodes(run['w:r']).filter(child => child[name] === undefined); };
  const holdsText = ({ node }: { node: XmlNode }) => asXmlNodes(node['w:r']).some(child => child['w:t'] !== undefined || child['w:delText'] !== undefined);
  // The first run of text from each on
  const nextText = Array<number>(all.length + 1).fill(all.length);
  for (let k = all.length - 1; k >= 0; k--) nextText[k] = holdsText(all[k]) ? k : nextText[k + 1];
  // The copies taken out so far, which are still in `all`
  const gone = new Set<XmlNode>();
  for (let first of starts) {
    while (first < count && (holdsNothing(all[first].node) || isCommentEdge(all[first].node) && !holdsText(all[first]))) first++;
    if (first >= count) continue;
    const start = all[first].node;
    if (gone.has(start)) continue;
    if (isEquation(start)) {
      // One that ends its paragraph is in an m:oMathPara
      const inner = (node: XmlNode) => JSON.stringify((asXmlNodes(node['m:oMathPara']).find(child => child['m:oMath'] !== undefined) ?? node)['m:oMath']);
      const same = inner(start), isSame = (node: XmlNode) => isEquation(node) && inner(node) === same, copies: { node: XmlNode; among: XmlNode[] }[] = [];
      const isBeside = (k: number) => gone.has(all[k].node) || holdsNothing(all[k].node) || isCommentEdge(all[k].node) && !holdsText(all[k]), isMark = (node: XmlNode) => attributeOf(node, 'name').startsWith('_MdWritten');
      // Up to the last, after what's next. The paper's own has a mark right
      // before it, but not one someone pasted, or in a file of an earlier
      // version. After the link, past no run in its style, or at the start of
      // the next, that's the first of two, and never in a field's code, whose
      // copy is gone once LibreOffice opens the file again.
      let passed = 0, isMarked = false, isAfter = false, isInCode = false, isInNext = false, code = '';
      for (let k = first + 1; k < all.length; k++) {
        const { node, among } = all[k], type = characterOf(node);
        if (gone.has(node)) continue;
        if (type) isInCode = type === 'begin';
        code = type === 'begin' ? '' : code + instructionIn(node);
        if (type === 'separate' && passed === 0 && !/^\s*HYPERLINK\s/.test(code)) break;
        let next = k + 1;
        while (isAfter && next < all.length && isBeside(next) && !isMark(all[next].node)) next++;
        const isCopy = isSame(node) && !isMarked && (isInCode || !isAfter || next === all.length || !isSame(all[next].node));
        if (isCopy) copies.push(all[k]);
        else if (isEquation(node) || node['w:r'] !== undefined && !isEmptyRun(node) && !isOfField(node)) passed++;
        if (isCopy ? passed > 0 || isAfter || isInCode : passed > 1 || passed > 0 && copies.length < 2) break;
        isMarked = isMark(node) || isMarked && isBeside(k);
        isInNext ||= type === 'separate';
        if (type === 'separate' || type === 'end' && passed === 0) isAfter = true;
        else if (isEmptyRun(node) && passed === 0 && !isInNext) isAfter = !styleOf(node) || among !== all[first].among;
        else isAfter &&= holdsNothing(node);
      }
      if (copies.length > 1) for (const { node, among } of copies) {
        among.splice(among.indexOf(node), 1);
        gone.add(node);
      }
      continue;
    }
    const run = all[nextText[first + 1]]?.node;
    if (holdsText(all[first]) || run === undefined) continue;
    for (const name of ['w:footnoteReference', 'w:endnoteReference']) if (referencesIn(start, name).some(id => referencesIn(run, name).includes(String(Number(id) + 3)))) without(run, name);
  }
}

/** What each paragraph in `nodes` holds, in the document's order, those in
 *  tables and boxes too */
function paragraphsIn(nodes: XmlNode[]): XmlNode[][] {
  const found: XmlNode[][] = [], pending = [...nodes].reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node['w:p'] !== undefined) found.push(asXmlNodes(node['w:p']));
    for (const value of Object.values(node).reverse()) if (Array.isArray(value)) for (let k = value.length - 1; k >= 0; k--) pending.push(value[k] as XmlNode);
  }
  return found;
}

/** Whether the field that starts at `at` of `nodes` is a link */
function startsLink(nodes: XmlNode[], at: number): boolean {
  let instruction = '';
  for (let k = at; k < nodes.length && (k === at || !characterOf(nodes[k])); k++) instruction += instructionIn(nodes[k]);
  return /^\s*HYPERLINK\s/.test(instruction);
}

/** A paragraph's nodes, with each link to a place in a page or a file, which
 *  LibreOffice writes as a field that ends after the link's first run, over
 *  all its text, which is still in the field's style, and with the mark of
 *  how the paper writes it before it and not in it. In a tracked change, the
 *  field's start is in the change, and comes out of it. */
function withWholeLinks(paragraph: XmlNode[], code: CodeLook | undefined): XmlNode[] {
  const nodes = paragraph.flatMap(node => {
    // The start of the next, where the one before it has a comment
    const link = asXmlNodes(node['w:hyperlink']), next = link.findIndex((run, k) => characterOf(run) === 'begin' && startsLink(link, k));
    return next === -1 ? [node] : [node, ...link.splice(next)];
  }).flatMap(node => {
    // And the end of one, where a link is in it
    const link = asXmlNodes(node['w:hyperlink']);
    let depth = 0;
    const last = link.findIndex(run => {
      for (const type of withoutChanges([run]).map(characterOf)) depth += type === 'begin' ? 1 : type === 'end' ? -1 : 0;
      return depth < 0;
    });
    return last === -1 ? [node] : [node, ...link.splice(last)];
  }).flatMap(node => {
    const held = changedIn(node).length > 0 ? withoutChanges([node]) : [];
    if (!held.length || !held.every(isOfField) || !/^\s*HYPERLINK\s/.test(held.map(instructionIn).join(''))) return [node];
    for (const child of held.flatMap(run => asXmlNodes(run['w:r']))) if (child['w:delInstrText'] !== undefined) [child['w:instrText'], child['w:delInstrText']] = [child['w:delInstrText'], undefined];
    return held;
  });
  const out: XmlNode[] = [];
  let instruction = '', begin = 0, from = -1, depth = 0;
  for (let k = 0; k < nodes.length; k++) {
    const type = nodes[k]['w:r'] === undefined ? '' : characterOf(nodes[k]);
    if (type === 'begin' && depth++ === 0) [instruction, begin, from] = ['', out.length, -1];
    else if (type === 'separate' && depth === 1) from = out.length + 1;
    else if (depth === 1 && from === -1 && nodes[k]['w:r'] !== undefined) instruction += instructionIn(nodes[k]);
    if (type === 'end' && depth > 0 && --depth === 0 && from !== -1 && /^\s*HYPERLINK\s/.test(instruction)) {
      let first = from;
      while (first < out.length && (holdsNothing(out[first]) || isCommentEdge(out[first]))) first++;
      const inner = asXmlNodes(out[first]?.['w:hyperlink']);
      const isOwn = isOfPlace(inner);
      if (inner.length > 0 && isOwn) spliceAll(out, first, 1, inner);
      if (inner.length > 0 && !isOwn || isAfterDeletedLink(out.slice(from))) {
        spliceAll(out, begin, from - begin, out.slice(begin, from).filter(node => isBookmark(node) || isCommentEdge(node)));
        continue;
      }
      // All its text can be after it, where a comment ends right before it
      const style = linkStyleOf(out.slice(from)) || styleOf(nodes[k]), bookmark = linkTextOf(out.slice(from), out, from);
      const end = Math.max(linkEnd(nodes, k + 1, style), linkTextEnd(nodes, k + 1, bookmark, node => isLinkText(node, style)) ?? nodes.length);
      const held = [...out.splice(from), ...nodes.slice(k + 1, end)];
      restoreRunStyles(held, code);
      pushAll(out, held);
      out.push(nodes[k]);
      const { before, marks } = leadOf(out, from);
      spliceAll(out, begin, 0, [...before, ...marks]);
      k = end - 1;
    } else out.push(nodes[k]);
  }
  return out;
}

// A copy's name: "%1 Copy 1" of the mark's, or as the language of LibreOffice
// has it, "%1 Kopie 1" or "Copia de %1 1", with each space a _, and cut where
// it's longer than 40 characters
const COPY = /^([^_].*_)?(_Md(?:Note\d+|LinkText(?:Place)?\d+|(?:Added|Deleted)_[a-z\d]+_\d+|[A-Za-z]+\d*_\d+))(?:_(.*))?$/;
/** The mark's own name in such a name, and what's before and after it. One
 *  with words before it and no number after it is cut, maybe in its own. */
function partsOfCopy(name: string): { before: string; mark: string; after?: string } | undefined {
  const [, before = '', mark, after] = COPY.exec(name) ?? [];
  return mark === undefined || before && after === undefined ? undefined : { before, mark, after };
}
/** The name of a mark of ours as export wrote it, which LibreOffice adds
 *  _Copy_1 to in every note but the first, and in a copy someone pastes */
export const asExported = (name: string): string => partsOfCopy(name)?.mark ?? name;
/** How many times it added that, by the words around the name, as people whose
 *  LibreOffice is in different languages can save one file, and once more
 *  where it's cut before the last */
export function copiesOf(name: string): number {
  const { before = '', after } = partsOfCopy(name) ?? {};
  const words = (text: string) => text.split('_').filter(word => word !== '' && word !== 'de' && !/^\d+$/.test(word)).length;
  return after === undefined ? 0 : words(before) + words(after) + (!before && /(?:^|_)$/.test(after) ? 1 : 0);
}

// How it writes an accent export writes otherwise
const ACCENTS: Record<string, string> = { '\u0302': '^', 'ˆ': '^', '\u0303': '~', '\u0305': '¯', '\u0307': '˙', '\u0308': '¨', '\u030C': 'ˇ' };
// The letters of a double-struck run it writes as such, in either case
const DOUBLE_STRUCK: Record<string, string> = { C: 'ℂ', N: 'ℕ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' };
// What stands for a tracked change in an equation, which it drops, and for
// the start and end of a part, and between two, none of which XML can hold
const TRACKED = '\0', START = '\x01', END = '\x02', NEXT = '\x03';
const part = (kind: string, ...held: string[]): string => START + kind + held.join(NEXT) + END;

/** What an equation's nodes hold, and how it goes together, without what
 *  LibreOffice, which has equations in a form of its own, doesn't keep: its
 *  spaces, how its text is styled, and where the text an operator or a
 *  function applies to ends. What's left differs for any edit Word shows
 *  but one of those, so an equation as export wrote it is put back only
 *  where no other edit is lost. Nor does it have hidden text and the sign
 *  of a big union or intersection, which LibreOffice leaves out. */
function mathShape(nodes: XmlNode[]): string {
  return nodes.map(node => {
    const name = Object.keys(node).find(key => key !== ':@') ?? '', held = asXmlNodes(node[name]), properties = childOf(held, name + 'Pr');
    const value = (property: string, usual: string) => String(properties.find(child => child[property] !== undefined)?.[':@']?.['@_m:val'] ?? usual);
    const parts = (of: string) => held.filter(child => child[of] !== undefined).map(child => mathShape(asXmlNodes(child[of])));
    const one = (of: string) => parts(of).join('');
    switch (name) {
      case 'm:r': {
        // The spaces of words, as of \text{a rate}, are theirs
        const style = childOf(held, 'm:rPr'), isWords = style.some(child => child['m:nor'] !== undefined || child['m:sty'] !== undefined && child[':@']?.['@_m:val'] === 'p');
        const text = held.filter(child => child['m:rPr'] === undefined).map(child => mathShape([child]).replace(/\s/g, isWords ? ' ' : '')).join('');
        return style.some(child => child['m:scr'] !== undefined && child[':@']?.['@_m:val'] === 'double-struck') ? text.replace(/[cnqrz]/gi, letter => DOUBLE_STRUCK[letter.toUpperCase()]) : text;
      }
      case 'm:t': return held.map(text => String(text['#text'] ?? '')).join('').replace(/[\u200b\u2061]+/g, '').replace(/\u2212/g, '-').replace(/\u2223/g, '|');
      case 'w:ins': case 'w:del': return TRACKED;
      case 'm:sSub': case 'm:sSup': case 'm:sSubSup': case 'm:sPre': return part(name, one('m:e'), one('m:sub'), one('m:sup'));
      // One of nothing is what it writes for \lim alone
      case 'm:limLow': case 'm:limUpp': {
        const limit = one('m:lim');
        return limit ? part(name, one('m:e'), limit) : one('m:e');
      }
      case 'm:m': return part(name, ...held.filter(row => row['m:mr'] !== undefined).map(row => part('row', ...asXmlNodes(row['m:mr']).filter(cell => cell['m:e'] !== undefined).map(cell => mathShape([cell])))));
      case 'm:rad': return part(name, one('m:deg'), one('m:e'));
      case 'm:acc': return part(name + (ACCENTS[value('m:chr', '\u0302')] ?? value('m:chr', '')), one('m:e'));
      case 'm:bar': case 'm:groupChr': return part(name + value('m:chr', '') + value('m:pos', ''), one('m:e'));
      case 'm:nary': {
        const sign = value('m:chr', '∫'), held = [one('m:sub'), one('m:sup')];
        return (/[⋂⋃]/.test(sign) ? held.join('') : part(sign, ...held)) + one('m:e');
      }
      case 'm:d': return value('m:begChr', '(') + parts('m:e').join(value('m:sepChr', '|')) + value('m:endChr', ')');
      case 'm:eqArr': return part('lines', ...parts('m:e'));
      case 'm:f': {
        // One with no bar has its lines, as an array has, and one on the line is text
        const [above] = parts('m:num'), [below] = parts('m:den'), kind = value('m:type', 'bar');
        return kind === 'noBar' ? part('lines', above, below) : kind === 'lin' ? above + '/' + below : part(name + kind, above, below);
      }
      case 'm:phant': return value('m:show', '1') === '0' ? '' : one('m:e');
      default: return name.endsWith('Pr') ? '' : mathShape(held);
    }
  }).join('');
}

const MARK = /^_Md([A-Za-z]+)\d*(?:_[a-z\d]+)?_(\d+)$/;
/** `siblings` with the marks at one place in the order export wrote them,
 *  which each has the number of, and after a comment's start or end there,
 *  which LibreOffice puts them before, but for a paragraph's own, and before
 *  its start those that are a piece themselves */
function withMarksInOrder(siblings: XmlNode[]): XmlNode[] {
  const out: XmlNode[] = [];
  type Mark = { number: number; start: XmlNode; end: XmlNode };
  let own: Mark[] = [], others: Mark[] = [];
  const write = (marks: Mark[]) => { for (const { start, end } of marks.sort((a, b) => a.number - b.number)) out.push(start, end); };
  const ends = new Map<string, XmlNode>();
  for (const node of siblings) if (node['w:bookmarkEnd'] !== undefined) ends.set(attributeOf(node, 'id'), node);
  const written = new Set<XmlNode>();
  for (const node of siblings) {
    const mark = node['w:bookmarkStart'] === undefined ? null : MARK.exec(attributeOf(node, 'name')), end = mark ? ends.get(attributeOf(node, 'id')) : undefined;
    if (end) {
      written.add(end);
      (/^(?:Layout|Row|Cell)$/.test(mark![1]) ? own : others).push({ number: Number(mark![2]), start: node, end });
    } else if (!written.has(node)) {
      if (node['w:commentRangeStart'] !== undefined) {
        const isStray = (mark: Mark) => attributeOf(mark.start, 'name').startsWith('_MdStray');
        write([...own, ...others.filter(isStray)]);
        [own, others] = [[], others.filter(mark => !isStray(mark))];
      } else if (isCommentEnd(node)) [own] = [[], write(own)];
      else if (!holdsNothing(node)) [own, others] = [[], [], write([...own, ...others])];
      out.push(node);
    }
  }
  write([...own, ...others]);
  return out;
}

/** The paragraphs of `node`: a rule's, which is an empty one's border, or a
 *  bibliography's last, and the section break after it, in a paragraph of
 *  its own, which LibreOffice puts in that one. The end of a bibliography's
 *  field goes with the break, out of the text after it, `next`. */
function withBreakApart(node: XmlNode, next: XmlNode | undefined): XmlNode[] {
  const held = asXmlNodes(node['w:p']), properties = asXmlNodes(held.find(child => child['w:pPr'] !== undefined)?.['w:pPr']);
  const section = propertyOf(properties, 'w:sectPr');
  if (!section) return [node];
  const isRule = !!propertyOf(properties, 'w:pBdr') && held.every(child => child['w:pPr'] !== undefined || holdsNothing(child));
  const after = asXmlNodes(next?.['w:p']), pieces = after.filter(child => child['w:pPr'] === undefined && !isEmptyRun(child));
  const isBibliography = attributeOf(propertyOf(properties, 'w:pStyle'), 'val') === 'Bibliography' && pieces.length > 1 && characterOf(pieces[0]) === 'end';
  if (!isRule && !isBibliography) return [node];
  const fieldEnd = isBibliography ? after.splice(after.indexOf(pieces[0]), 1) : [];
  return [{ ...node, 'w:p': [{ 'w:pPr': properties.filter(child => child !== section) }, ...held.filter(child => child['w:pPr'] === undefined)] }, { 'w:p': [{ 'w:pPr': [section] }, ...fieldEnd] }];
}

/** A paragraph's nodes with its own marks before what it starts with, where
 *  LibreOffice puts them after the code of a field it starts with */
function withOwnMarksFirst(nodes: XmlNode[]): XmlNode[] {
  const isCode = (node: XmlNode): boolean => withoutChanges([node]).every(isOfField);
  const text = nodes.findIndex(node => node['w:pPr'] === undefined && !holdsNothing(node) && !isCommentEdge(node) && !isCode(node));
  const lead = nodes.slice(0, text === -1 ? nodes.length : text);
  const own = new Set(lead.filter(node => isOwnMark(attributeOf(node, 'name'))).map(node => attributeOf(node, 'id')));
  if (own.size === 0 || !lead.some(isCode)) return nodes;
  const isOwn = (node: XmlNode) => isBookmark(node) && own.has(attributeOf(node, 'id')), start = lead[0]['w:pPr'] === undefined ? 0 : 1;
  return [...lead.slice(0, start), ...lead.filter(isOwn), ...lead.slice(start).filter(node => !isOwn(node)), ...nodes.slice(lead.length)];
}

/** Puts each equation of `siblings` with a mark of how the paper writes it
 *  back as `exported` says export wrote it, where it's still of its shape,
 *  so no one edited it */
function restoreEquations(siblings: XmlNode[], exported: ExportedEquation): void {
  let mark: string | undefined;
  for (const node of siblings) {
    if (node['w:bookmarkStart'] !== undefined) {
      const name = attributeOf(node, 'name');
      if (name.startsWith('_MdWritten')) mark = name;
      continue;
    }
    if (isBesideMark(node)) continue;
    const kind = node['m:oMathPara'] !== undefined ? 'm:oMathPara' : 'm:oMath';
    if (node[kind] !== undefined && mark !== undefined) {
      const own = exported(mark), shape = mathShape([node]);
      if (own && !shape.includes(TRACKED) && shape === mathShape([own])) {
        delete node[kind];
        Object.assign(node, structuredClone(own));
      }
    }
    mark = undefined;
  }
}

/** The equation export wrote after the mark of this name */
export type ExportedEquation = (mark: string) => XmlNode | undefined;

/** The name of the mark before an equation in a tracked change by `author`
 *  at `date`, right before the one of its LaTeX, whose number is `mark` */
export const trackedMarkName = (change: 'w:ins' | 'w:del', author: string, date: string, mark: string): string => (change === 'w:del' ? '_MdDeleted_' : '_MdAdded_') + shortHash(author + '\n' + date) + '_' + mark;

/** Puts each equation of `paragraph` that export wrote in a tracked change
 *  back in it, as LibreOffice has none on an equation, where more of the
 *  change is still right before its mark, which any text typed before the
 *  equation is after, or right beside it. One alone in its change says
 *  nothing of whether someone accepted that. */
function trackEquations(paragraph: XmlNode[]): void {
  const inLinks = (nodes: XmlNode[]): XmlNode[] => nodes.flatMap(node => node['w:hyperlink'] ?? node['w:fldSimple'] ? inLinks(asXmlNodes(node['w:hyperlink'] ?? node['w:fldSimple'])) : isOfField(node) ? [] : [node]);
  const siblings = inLinks(paragraph), numberOf = (mark: string) => MARK.exec(mark)?.[2];
  const isChange = (node: XmlNode | undefined): node is XmlNode => node?.['w:ins'] !== undefined || node?.['w:del'] !== undefined;
  /** Whether `node` is of the change that `mark` says its equation is in */
  const isOf = (mark: string, node: XmlNode | undefined): node is XmlNode => isChange(node)
    && mark === trackedMarkName(node['w:ins'] !== undefined ? 'w:ins' : 'w:del', attributeOf(node, 'author'), attributeOf(node, 'date'), numberOf(mark) ?? '');
  const track = (node: XmlNode, change: XmlNode) => {
    const held = { ...node };
    for (const key of Object.keys(node)) delete node[key];
    Object.assign(node, { [change['w:ins'] !== undefined ? 'w:ins' : 'w:del']: [held], ':@': { ...change[':@'] } });
  };
  // What's left beside a node: a change, up to what isn't of one, or where
  // the paper has the change end there and another start
  const besideAfter = (node: XmlNode, beside: XmlNode | undefined) => isChange(node) ? node
    : !holdsNothing(node) && !isCommentEdge(node) || attributeOf(node, 'name').startsWith('_MdChange') ? undefined : beside;
  const left = new Map<XmlNode, string>();
  let tracked = '', written = '', before: XmlNode | undefined, beside: XmlNode | undefined;
  for (const node of siblings) {
    const name = node['w:bookmarkStart'] === undefined ? '' : attributeOf(node, 'name');
    if (/^_Md(?:Added|Deleted)_/.test(name)) [tracked, before] = [name, beside];
    else if (name.startsWith('_MdWritten')) written = name;
    // Text of the change itself is after its equation, which someone deleted
    else if (!isBesideMark(node) || !isEmptyRun(node) && isOf(tracked, node)) {
      // Nor is the next one, with a mark of its own, that one
      if (tracked && (node['m:oMath'] !== undefined || node['m:oMathPara'] !== undefined) && numberOf(tracked) === numberOf(written)) {
        const change = [before, beside].find(change => isOf(tracked, change));
        if (change) track(node, change);
        else left.set(node, tracked);
      }
      tracked = written = '';
    }
    beside = besideAfter(node, beside);
  }
  if (left.size === 0) return;
  beside = undefined;
  for (const node of siblings.reverse()) {
    const mark = left.get(node);
    if (mark && isOf(mark, beside)) track(node, beside);
    beside = besideAfter(node, beside);
  }
}

const descendantsOf = (node: XmlNode, name: string): XmlNode[] => Object.values(node).flatMap(value => Array.isArray(value) ? asXmlNodes(value).flatMap(child => [...child[name] !== undefined ? [child] : [], ...descendantsOf(child, name)]) : []);

/** Names each of `drawings` LibreOffice named Image2 or the like, as it does
 *  one of a name another has, as another of its picture. Its name is its file
 *  in the paper. `pictures` has each picture's part by its relationship. */
function restorePictureNames(drawings: XmlNode[], pictures: ReadonlyMap<string, string>): void {
  const all = drawings.flatMap(drawing => {
    const [properties] = descendantsOf(drawing, 'wp:docPr'), [blip] = descendantsOf(drawing, 'a:blip');
    const picture = pictures.get(String(blip?.[':@']?.['@_r:embed'] ?? ''));
    return properties?.[':@'] && picture !== undefined ? [{ attributes: properties[':@'], picture }] : [];
  });
  const isGiven = (name: unknown) => /^Image\d+$/.test(String(name));
  const names = new Map(all.flatMap(({ attributes, picture }) => isGiven(attributes['@_name']) ? [] : [[picture, attributes['@_name']]]));
  for (const { attributes, picture } of all) if (isGiven(attributes['@_name']) && names.has(picture)) attributes['@_name'] = names.get(picture)!;
}

/** Aligns an equation alone in its cell of `table` as the others of its
 *  column are, where they share one, as LibreOffice aligns it left where it
 *  saves its own file again */
function restoreAlignments(table: XmlNode[]): void {
  const columns: Array<Array<{ align: XmlNode | undefined; isEquation: boolean }>> = [];
  for (const row of table) asXmlNodes(row['w:tr']).filter(cell => cell['w:tc'] !== undefined).forEach((cell, k) => {
    for (const { 'w:p': paragraph } of asXmlNodes(cell['w:tc'])) if (paragraph !== undefined) {
      const held = asXmlNodes(paragraph), align = propertyOf(asXmlNodes(held.find(node => node['w:pPr'] !== undefined)?.['w:pPr']), 'w:jc');
      const pieces = held.filter(node => node['w:pPr'] === undefined && !holdsNothing(node));
      (columns[k] ??= []).push({ align, isEquation: pieces.length === 1 && (pieces[0]['m:oMath'] ?? pieces[0]['m:oMathPara']) !== undefined });
    }
  });
  // Some hold no paragraph of their own, as one with a content control
  for (const column of columns) if (column) {
    const others = new Set(column.filter(({ isEquation }) => !isEquation).map(({ align }) => align ? attributeOf(align, 'val') : '')), [own] = others;
    if (others.size === 1 && own) for (const { align, isEquation } of column) if (isEquation && align && attributeOf(align, 'val') === 'left') align[':@'] = { ...align[':@'], '@_w:val': own };
  }
}

/** `nodes`, a part's, with what LibreOffice wrote otherwise as export wrote
 *  it, given the names of the other parts' `bookmarks`:
 *  - a link to a heading of the paper, as [text](#heading), which it takes
 *    for one to a bookmark, where the document has no such bookmark
 *  - where a link's text ends (see withLinksApart and withWholeLinks), and a
 *    comment right before a field (see withCommentsBeforeResults)
 *  - code and line ends in a link (see restoreRunStyles)
 *  - the names of pictures (see restorePictureNames), and of bookmarks (see
 *    asExported)
 *  - equations (see restoreEquations)
 *  - a section break after a rule or a bibliography (see withBreakApart)
 *  - how an equation's cell is aligned (see restoreAlignments)
 *  - what it wrote again after a link (see withoutRepeats), a comment by what
 *    each of `comments` says (see withoutRepeatedComments)
 *  - marks at one place (see withMarksInOrder), and a paragraph's own (see
 *    withOwnMarksFirst) */
export function undoLibreOffice(nodes: XmlNode[], bookmarks: Set<string>, code: CodeLook | undefined, pictures: ReadonlyMap<string, string>, comments: ReadonlyMap<string, string>, exported: ExportedEquation): XmlNode[] {
  const paragraphs: XmlNode[] = [], links: XmlNode[] = [], drawings: XmlNode[] = [], tables: XmlNode[] = [];
  // In the document's order, as the last copy can be in a table's next cell
  const inOrder = paragraphsIn(nodes);
  inOrder.forEach((paragraph, k) => {
    withoutRepeats(paragraph, inOrder[k + 1] ?? []);
    withoutRepeatedComments(paragraph, inOrder[k - 1] ?? [], comments);
  });
  const pending = [nodes];
  while (pending.length > 0) {
    const siblings = pending.pop()!;
    for (const node of siblings) if (node['w:bookmarkStart'] !== undefined && node[':@']?.['@_w:name'] !== undefined) node[':@']['@_w:name'] = asExported(attributeOf(node, 'name'));
    if (siblings.some(node => node['w:p'] !== undefined)) {
      spliceAll(siblings, 0, siblings.length, siblings.flatMap((node, k) => node['w:p'] === undefined ? [node] : withBreakApart(node, siblings[k + 1])));
    }
    if (siblings.some(node => node['w:bookmarkStart'] !== undefined)) withMarksInOrder(siblings).forEach((node, k) => { siblings[k] = node; });
    if (siblings.some(node => node['m:oMath'] !== undefined || node['m:oMathPara'] !== undefined)) {
      restoreEquations(siblings, exported);
    }
    for (const node of siblings) {
      if (asXmlNodes(node['w:rPr']).some(child => child['w:drawing'] !== undefined)) node['w:rPr'] = asXmlNodes(node['w:rPr']).filter(child => child['w:drawing'] === undefined);
      if (node['w:bookmarkStart'] !== undefined) bookmarks.add(attributeOf(node, 'name'));
      if (node['w:p'] !== undefined) paragraphs.push(node);
      if (node['w:hyperlink'] !== undefined) links.push(node);
      if (node['w:drawing'] !== undefined) drawings.push(node);
      if (node['w:tbl'] !== undefined) tables.push(node);
      for (const value of Object.values(node)) if (Array.isArray(value)) pending.push(value as XmlNode[]);
    }
  }
  for (const table of tables) restoreAlignments(asXmlNodes(table['w:tbl']));
  for (const paragraph of paragraphs) paragraph['w:p'] = withOwnMarksFirst(withLinksApart(withWholeLinks(withCommentsBeforeResults(asXmlNodes(paragraph['w:p'])), code)));
  // An equation whose mark was in the link before it
  if (links.length > 0) for (const paragraph of paragraphs) {
    const held = asXmlNodes(paragraph['w:p']);
    if (held.some(node => node['m:oMath'] !== undefined) && held.some(node => node['w:hyperlink'] !== undefined)) restoreEquations(held, exported);
  }
  for (const link of links) {
    const held = asXmlNodes(link['w:hyperlink']), anchor = attributeOf(link, 'anchor');
    restoreRunStyles(held, code);
    if (!anchor || link[':@']?.['@_r:id'] || bookmarks.has(anchor)) continue;
    delete link['w:hyperlink'];
    link['w:fldSimple'] = held;
    link[':@'] = { '@_w:instr': ' HYPERLINK "#' + anchor.replace(/["\\]/g, '\\$&') + '" ' };
  }
  for (const paragraph of paragraphs) trackEquations(asXmlNodes(paragraph['w:p']));
  if (drawings.length > 1) restorePictureNames(drawings, pictures);
  return nodes;
}

const escapesOf = (text: string): string => Array.from(new TextEncoder().encode(text), byte => '%' + byte.toString(16).toUpperCase().padStart(2, '0')).join('');
/** `text` of an address with what an address can't hold escaped, and its
 *  escapes in capitals */
const escaped = (text: string): string => text.replace(/[\s"<>[\\\]^`{|}]/g, escapesOf).replace(/%(?![\dA-Fa-f]{2})/g, '%25').replace(/%[\dA-Fa-f]{2}/g, own => own.toUpperCase());
/** The same, but a letter other than English's as itself */
const withLetters = (text: string): string => escaped(text).replace(/%[C-F][\dA-F](?:%[89AB][\dA-F])+/g, escapes => { try { return decodeURIComponent(escapes); } catch { return escapes; } });

/** A path without the . and .. in it that others before them take in */
function withoutDots(path: string): string {
  const out: string[] = [], parts = path.split('/');
  parts.forEach((part, k) => {
    const isAway = part === '..' && out.length > 0 && out[out.length - 1] !== '..', isRoot = isAway && out.length === 1 && out[0] === '';
    if (part !== '.' && !isAway) out.push(part);
    else {
      if (isAway && !isRoot) out.pop();
      if (k === parts.length - 1) out.push('');
    }
  });
  return out.join('/');
}

// The most characters of the name of a bookmark, which it takes a #heading for
const LONGEST_NAME = 40;
// Those it leaves escaped in one, which other addresses use as signs
const KEPT_IN_NAME = /[#%&+,/:;=?[\]\x7f]/;

const unescaped = (part: string): string => { try { return decodeURIComponent(part); } catch { return part; } };
/** `path`, from the disk's root, as one from `folder` */
function pathFrom(folder: string, path: string): string {
  const own = folder.split('/').filter(Boolean), parts = path.split('/').slice(1);
  let shared = 0;
  while (shared < own.length && shared < parts.length - 1 && own[shared] === unescaped(parts[shared])) shared++;
  return '../'.repeat(own.length - shared) + parts.slice(shared).join('/');
}

/** A link's address as LibreOffice writes it in a Word file in `folder`, by
 *  which import tells the paper's from another someone changed it to. It
 *  writes one from the disk's root, as /docs/a.md, from the folder, but one
 *  to the folder itself, as ./, from the root. */
export function savedAddress(address: string, folder: string | undefined): string {
  const at = address.indexOf('#'), whole = at === -1 ? address : address.slice(0, at), place = at === -1 ? '' : address.slice(at + 1);
  if (at === 0) {
    const name = place.replace(/%20|\s/g, '_').replace(/%[\dA-Fa-f]{2}/g, own => /^%[2-7]/.test(own) && !KEPT_IN_NAME.test(decodeURIComponent(own)) ? decodeURIComponent(own) : own.toUpperCase());
    return '#' + name.replace(/%/g, '%25').replace(/[:/?]/g, escapesOf).slice(0, LONGEST_NAME);
  }
  const end = place && '#' + escaped(place);
  const web = /^(https?|ftp):\/\/([^/?]*)([^?]*)(\?[^]*)?$/i.exec(whole);
  if (web) {
    const [, scheme, site, path, query = ''] = web;
    let host = site;
    if (/[^\x21-\x7e]/.test(site)) try { host = new URL('https://' + site).host; } catch { /* as it is */ }
    return scheme.toLowerCase() + '://' + host + withLetters(withoutDots(path || '/')) + withLetters(query) + end;
  }
  if (/^[A-Za-z][A-Za-z\d+.-]*:/.test(whole)) return whole + end;
  const plain = withoutDots(whole), path = folder?.startsWith('/') && /^\/(?!\/)/.test(plain) ? pathFrom(folder, plain) : plain, first = /^[^/]*/.exec(path)![0];
  if (whole && !path && folder) return 'file://' + withLetters(folder) + '/' + end;
  return (/[?;%]/.test(escaped(first)) ? './' : '') + withLetters(path).replace(/[?;]/g, escapesOf) + (/(?:^|\/)\.\.$/.test(path) ? '/' : '') + end;
}

/** Whether `address`, in a file it saved in `folder`, is how LibreOffice
 *  writes the paper's, `written` */
export const isSavedAddress = (address: string, written: string, folder?: string): boolean => address === written || address === savedAddress(written, folder);

/** Whether LibreOffice writes `address` as it is. A mark says how the paper
 *  writes one it doesn't. */
export const keepsAddress = (address: string): boolean => !address.startsWith('/') && savedAddress(address, undefined) === address;
