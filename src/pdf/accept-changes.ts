// A .docx part as it reads once every tracked change in it is accepted, for
// the PDF of a paper with its changes accepted. It's Word's Accept All, but
// that a paragraph goes where all it showed was deleted, as it does where
// the preview shows no markup (resolveChangesRule in
// preview/manuscript-markdown-plugin.ts), which HTML export's page takes:
// Word keeps one empty where its mark isn't deleted, as export writes
// `{--A paragraph.--}`. So the PDF and the page show the same, which
// src/accept-changes.test.ts checks, as it does each against the paper with
// its changes accepted by hand.
//
// Notes are export's to settle, before (acceptChanges in md-to-docx.ts): one
// whose reference was deleted has another reference, or none.

import { pushAll } from '../arrays';
import { childrenOf, nameOf, type XmlNode } from '../scoped-xml';

const local = (node: XmlNode) => nameOf(node).slice(nameOf(node).indexOf(':') + 1);
const isText = (node: XmlNode) => nameOf(node) === '#text';
const child = (node: XmlNode | undefined, name: string) => node && !isText(node) ? childrenOf(node).find(n => local(n) === name) : undefined;
const val = (node: XmlNode | undefined) => Object.entries(node?.[':@'] ?? {}).find(([name]) => name.endsWith(':val'))?.[1];

function setChildren(node: XmlNode, children: XmlNode[]): void {
  node[nameOf(node)] = children;
}

const isDeletion = (node: XmlNode) => /^(?:del|moveFrom)$/.test(local(node));
const isInsertion = (node: XmlNode) => /^(?:ins|moveTo)$/.test(local(node));
/** What is between two paragraphs, or beside a cell's last, and shows nothing */
const isMark = (node: XmlNode) => isText(node) || /^(?:bookmark|commentRange)(?:Start|End)$/.test(local(node));

/** Whether a table's row, or an equation's structure, as a fraction, is
 *  deleted: a w:del in its properties, a structure's in their m:ctrlPr */
function isDeletedWhole(node: XmlNode): boolean {
  const props = child(node, local(node) + 'Pr');
  return !!child(props, 'del') || !!child(child(props, 'ctrlPr'), 'del');
}

const markIsDeleted = (paragraph: XmlNode) => !!child(child(child(paragraph, 'pPr'), 'rPr'), 'del');
const endsSection = (paragraph: XmlNode) => !!child(child(paragraph, 'pPr'), 'sectPr');

const textOf = (node: XmlNode | undefined) => node ? childrenOf(node).map(n => String(n['#text'] ?? '')).join('') : '';
/** The text of a task's box, a run of its own before the item's text */
const TASK_BOX = /^[☐☒] $/;

/** Whether `node` shows anything, and not only spaces, a field's parts or a
 *  task's box */
function shows(node: XmlNode): boolean {
  switch (local(node)) {
    case 't': return /\S/.test(textOf(node)) && !TASK_BOX.test(textOf(node));
    case 'sym': case 'noBreakHyphen': case 'drawing': case 'pict': case 'object': case 'pgNum':
    case 'footnoteReference': case 'endnoteReference': case 'footnoteRef': case 'endnoteRef': return true;
    case 'br': return /^(?:page|column)$/.test(Object.values(node[':@'] ?? {}).join());
    case 'r': {
      const vanish = child(child(node, 'rPr'), 'vanish');
      if (vanish && !/^(?:0|false|off)$/.test(val(vanish) ?? '')) return false;
    }
  }
  return !isText(node) && childrenOf(node).some(shows);
}

/** Whether a paragraph starts a list's item, by its number or its task's box */
const startsItem = (paragraph: XmlNode) => !/^0?$/.test(val(child(child(child(paragraph, 'pPr'), 'numPr'), 'numId')) ?? '')
  || TASK_BOX.test(textOf(child(child(paragraph, 'r'), 't')));

/** Whether `second`'s text goes on in `first`, whose mark is deleted, as the
 *  preview joins two: paragraphs of text in the same place. Not a heading, a
 *  caption or a list's next item. */
function joins(first: XmlNode, second: XmlNode): boolean {
  const [style, next] = [first, second].map(paragraph => val(child(child(paragraph, 'pPr'), 'pStyle')) ?? '');
  if (endsSection(first) || startsItem(second) || /^Heading\d$/.test(style)) return false;
  return next === (startsItem(first) ? 'ManuscriptListContinuation' : style);
}

/** Give `first` the text of `second`, and its section's end */
function join(first: XmlNode, second: XmlNode): void {
  const [a, b] = [first, second].map(paragraph => child(paragraph, 'pPr'));
  const sectPr = child(b, 'sectPr');
  if (sectPr) childrenOf(a!).push(sectPr);
  pushAll(childrenOf(first), childrenOf(second).filter(n => n !== b));
}

/** Whether `node` is an empty paragraph export writes for a quote: one at
 *  each end, for its border, or a blank line after it, by its properties */
const isQuoteSpace = (node: XmlNode | undefined, properties: 'pBdr,spacing,ind' | 'spacing'): boolean =>
  !!node && !isText(node) && local(node) === 'p' && !shows(node) && childrenOf(child(node, 'pPr') ?? { pPr: [] }).map(local).join() === properties;

/** Those of each quote in `blocks` whose every paragraph `goes` */
function spacesOfDeletedQuotes(blocks: XmlNode[], goes: (node: XmlNode) => boolean): Set<XmlNode> {
  const spaces = new Set<XmlNode>();
  const ends = blocks.flatMap((block, at) => isQuoteSpace(block, 'pBdr,spacing,ind') ? [at] : []);
  for (let k = 0; k + 1 < ends.length; k += 2) {
    const quote = blocks.slice(ends[k] + 1, ends[k + 1]);
    if (!quote.some(goes) || !quote.every(block => goes(block) || isMark(block))) continue;
    spaces.add(blocks[ends[k]]);
    spaces.add(blocks[ends[k + 1]]);
    for (let at = ends[k + 1] + 1; isQuoteSpace(blocks[at], 'spacing'); at++) spaces.add(blocks[at]);
  }
  return spaces;
}

/** Accept the changes in `node`, and give whether any deleted some of it */
export function acceptChanges(node: XmlNode): boolean {
  const kept: XmlNode[] = [];
  // Those of `kept` that lost some of what they held
  const lost = new Set<XmlNode>();
  let loses = false;
  // The paragraph right before, and whether the mark that ends it is deleted
  let paragraph: XmlNode | undefined;
  let goesOn = false;
  for (const c of childrenOf(node)) {
    if (isText(c)) {
      kept.push(c);
      continue;
    }
    if (isDeletion(c) || isDeletedWhole(c)) {
      loses = true;
      continue;
    }
    // Not its properties, which hold no text
    const loss = !/Pr$/.test(local(c)) && acceptChanges(c);
    if (loss) loses = true;
    if (isInsertion(c)) {
      pushAll(kept, childrenOf(c));
      continue;
    }
    if (local(c) === 'p') {
      // Or an item lost its first paragraph, and starts with its next
      const joined = paragraph && (goesOn || startsItem(paragraph) && lost.has(paragraph) && !shows(paragraph)) && joins(paragraph, c) ? paragraph : undefined;
      goesOn = markIsDeleted(c);
      if (joined) {
        join(joined, c);
        lost.add(joined);
        continue;
      }
      paragraph = c;
    } else if (!isMark(c)) paragraph = undefined;
    if (loss) lost.add(c);
    kept.push(c);
  }
  const goes = (c: XmlNode): boolean => {
    if (!lost.has(c)) return false;
    switch (local(c)) {
      case 'p': return !endsSection(c) && !shows(c);
      case 'tbl': return !child(c, 'tr');
      case 'oMath': case 'oMathPara': return !shows(c);
      default: return false;
    }
  };
  const spaces = loses ? spacesOfDeletedQuotes(kept, goes) : undefined;
  const left = kept.filter(c => !goes(c) && !spaces?.has(c));
  // A table's cell ends in a paragraph, empty if need be
  const last = kept[kept.length - 1];
  if (local(node) === 'tc' && last && !left.includes(last)) left.push(last);
  setChildren(node, left);
  return loses;
}
