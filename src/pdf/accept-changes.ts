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

/** Whether `node` shows anything, and not only spaces, or a field's parts */
function shows(node: XmlNode): boolean {
  switch (local(node)) {
    case 't': return childrenOf(node).some(n => isText(n) && /\S/.test(String(n['#text'])));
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

/** Whether a paragraph of properties `pPr` is a list's item */
const isItem = (pPr: XmlNode | undefined) => !/^0?$/.test(val(child(child(pPr, 'numPr'), 'numId')) ?? '');

/** Whether `second`'s text goes on in `first`, whose mark is deleted, as the
 *  preview joins two: paragraphs of text in the same place. Not a heading, a
 *  caption or a list's next item. */
function joins(first: XmlNode, second: XmlNode): boolean {
  const [a, b] = [first, second].map(paragraph => child(paragraph, 'pPr'));
  const [style, next] = [a, b].map(pPr => val(child(pPr, 'pStyle')) ?? '');
  if (endsSection(first) || isItem(b) || /^Heading\d$/.test(style)) return false;
  return style === next || isItem(a) && next === 'ManuscriptListContinuation';
}

/** Give `first` the text of `second`, its mark, and its section's end */
function join(first: XmlNode, second: XmlNode): void {
  const [a, b] = [first, second].map(paragraph => child(paragraph, 'pPr'));
  if (!markIsDeleted(second)) setChildren(child(a, 'rPr')!, childrenOf(child(a, 'rPr')!).filter(n => !isDeletion(n)));
  const sectPr = child(b, 'sectPr');
  if (sectPr) childrenOf(a!).push(sectPr);
  pushAll(childrenOf(first), childrenOf(second).filter(n => n !== b));
}

/** Accept the changes in `node`, and give whether any deleted some of it */
export function acceptChanges(node: XmlNode): boolean {
  const kept: XmlNode[] = [];
  // Those of `kept` that lost some of what they held
  const lost = new Set<XmlNode>();
  let loses = false;
  // The paragraph right before
  let paragraph: XmlNode | undefined;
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
      if (paragraph && markIsDeleted(paragraph) && joins(paragraph, c)) {
        join(paragraph, c);
        lost.add(paragraph);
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
  const left = kept.filter(c => !goes(c));
  // A table's cell ends in a paragraph, empty if need be
  const last = kept[kept.length - 1];
  if (local(node) === 'tc' && last && !left.includes(last)) left.push(last);
  setChildren(node, left);
  return loses;
}
