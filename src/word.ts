// What Word writes otherwise than export when it saves a .docx, though no one
// edited it, undone before import reads the part, where export's own marks say
// how it was. A file with none of them is read as it is. scripts/word-save.ts
// has Word save papers, which is how each of these was found.
import { pushAll, spliceAll } from './arrays';
import { resolveBasedOn } from './based-on';
import { hyperlinkField } from './hyperlink-field';
import { asExported, type ExportedEquation, withMarksInOrder, withoutDots } from './libreoffice';
import { asXmlNodes, type XmlNode } from './omml';

/** Whether docProps/app.xml, `text`, says Word saved the file */
export const isWord = (text: string | undefined): boolean => /<(?:\w+:)?Application>\s*Microsoft\b/.test(text ?? '');

const attributeOf = (node: XmlNode | undefined, name: string): string => String(node?.[':@']?.['@_' + name] ?? '');
const kindOf = (node: XmlNode): string => Object.keys(node).find(key => key !== ':@') ?? '';
const childOf = (nodes: XmlNode[], name: string): XmlNode | undefined => nodes.find(node => node[name] !== undefined);
const isBookmark = (node: XmlNode): boolean => node['w:bookmarkStart'] !== undefined || node['w:bookmarkEnd'] !== undefined;
const isMath = (node: XmlNode): boolean => node['m:oMath'] !== undefined || node['m:oMathPara'] !== undefined;
const isChange = (node: XmlNode): boolean => node['w:ins'] !== undefined || node['w:del'] !== undefined;

const TOGGLES = ['b', 'bCs', 'i', 'iCs'] as const;
type Toggles = Partial<Record<typeof TOGGLES[number], boolean>>;
/** Which of bold and italics, and of those of complex scripts, as Arabic, each
 *  paragraph style has, its own or its base's, in the styles part, `xml`,
 *  where it has the first of either */
export function emphasizedStyles(xml: string): Map<string, Toggles> {
  const styles = new Map(Array.from(xml.matchAll(/<w:style\s([^>]*)>([^]*?)<\/w:style>/g), ([, attributes, held]): [string, { basedOn: string; own: Toggles }] => {
    const properties = /<w:rPr>([^]*?)<\/w:rPr>/.exec(held.replace(/<w:pPr>[^]*?<\/w:pPr>/, ''))?.[1] ?? '', own: Toggles = {};
    for (const name of TOGGLES) {
      const [found, value = ''] = new RegExp('<w:' + name + '(?:\\s+w:val="([^"]*)")?\\s*/>').exec(properties) ?? [];
      if (found) own[name] = !/^(?:0|false|off)$/.test(value);
    }
    return [/w:type="paragraph"/.test(attributes) ? /w:styleId="([^"]*)"/.exec(attributes)?.[1] ?? '' : '', { basedOn: /<w:basedOn w:val="([^"]*)"/.exec(held)?.[1] ?? '', own }];
  }));
  styles.delete('');
  return new Map([...resolveBasedOn(styles, style => style.own, (base, own): Toggles => ({ ...base, ...own }), {})].filter(([, toggles]) => toggles.b || toggles.i));
}

// Text whose bold and italics are those of complex scripts
const COMPLEX = /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u0eff\ufb1d-\ufdff\ufe70-\ufefc]/;
/** A part's `xml` with the bold and italics of text whose paragraph's style
 *  has them too, which Word leaves out when it saves the file, in what it
 *  keeps as well: those of complex scripts, on where the style has them off,
 *  and off where on, which shows on no other text */
export function withEmphasisKept(xml: string, styles: ReadonlyMap<string, Toggles>): string {
  const out: string[] = [];
  let from = 0;
  for (const { 0: { length }, 1: id, index } of xml.matchAll(/<w:pStyle w:val="([^"]*)"\/>/g)) {
    const style = styles.get(id), start = index + length;
    if (!style) continue;
    const end = xml.indexOf('</w:p>', start), paragraph = xml.slice(start, end);
    if (COMPLEX.test(paragraph)) continue;
    let kept = paragraph;
    for (const name of ['b', 'i'] as const) if (style[name]) kept = kept.replaceAll(new RegExp('<w:' + name + '/>(?:<w:' + name + 'Cs/>)?', 'g'), '<w:' + name + '/><w:' + name + 'Cs' + (style[name === 'b' ? 'bCs' : 'iCs'] ? ' w:val="0"' : '') + '/>');
    out.push(xml.slice(from, start), kept);
    from = end;
  }
  return from === 0 ? xml : out.join('') + xml.slice(from);
}

/** Whether Word writes a link's `address` as it is. It writes one to a file
 *  from the disk's root where it saves the document under another name. A
 *  mark says how the paper writes one it doesn't. */
export const keepsAddressInWord = (address: string): boolean => /^(?:#|[A-Za-z][A-Za-z\d+.-]*:)/.test(address);

const unescaped = (text: string): string => { try { return decodeURIComponent(text); } catch { return text; } };
const inFile = (address: string): [file: string, place: string] => { const at = address.indexOf('#'); return at === -1 ? [address, ''] : [address.slice(0, at), address.slice(at)]; };
const plainPath = (path: string): string => unescaped(path).replace(/\\/g, '/').replace(/\/+/g, '/').replace(/(?<=.)\/$/, '');
/** The folder `address`, one Word saved, puts the paper in where the paper
 *  has `written` there, `up` folders above it, or undefined where the one
 *  can't be how Word writes the other: Word writes a file from the disk's
 *  root, and a folder with a / at its end */
function folderIn(address: string, written: string): { root: string; up: number } | undefined {
  const [file, place] = inFile(address), [own, ownPlace] = inFile(written.replace(/#$/, ''));
  if (place !== ownPlace || !/^(?:file:|[A-Za-z]:[\\/]|[\\/])/i.test(file) || keepsAddressInWord(written)) return undefined;
  const path = plainPath(file.replace(/^file:/i, '')).replace(/^\/(?=[A-Za-z]:)/, ''), wanted = plainPath(withoutDots(own)), above = /^(?:\.\.?(?:\/|$))*/.exec(wanted)![0], end = wanted.slice(above.length);
  // One from the disk's root, which can get a drive before it, is in no folder
  if (end.startsWith('/')) return path.replace(/^[A-Za-z]:/, '') === end ? { root: '', up: -1 } : undefined;
  if (end ? !path.endsWith('/' + end) : !/[\\/]$/.test(file)) return undefined;
  return { root: end ? path.slice(0, -end.length - 1) : path === '/' ? '' : path, up: above.split('/').filter(part => part === '..').length };
}
/** The folder `up` folders above `root` */
const above = (root: string, up: number): string => up === 0 ? root : root.split('/').slice(0, -up).join('/');
/** Whether an address in a file Word saved is how it writes the paper's, for a
 *  file with `links`, each an address with the paper's. Word writes each from
 *  the one folder the document was in, which import can't know, so that's the
 *  one most of them agree on, and a link that isn't in it is one someone
 *  changed. Where two folders have as many, only what's in both is Word's. */
export function wordAddresses(links: Iterable<readonly [address: string, written: string]>): (address: string, written: string) => boolean {
  type Folder = { root: string; up: number };
  // How many links are in each folder, by how far above the paper's it is
  const counts = new Map<number, Map<string, number>>();
  // Word writes none so where it saves the document under its own name, but
  // one from the disk's root it always does
  let asWritten = 0;
  for (const [address, written] of links) {
    const found = folderIn(address, written);
    if (address === written && !found && !keepsAddressInWord(written)) asWritten++;
    if (!found || found.up === -1) continue;
    const { root, up } = found;
    const roots = counts.get(up) ?? counts.set(up, new Map()).get(up)!;
    roots.set(root, (roots.get(root) ?? 0) + 1);
  }
  let folders: Folder[] = [], most = 0;
  for (const [up, roots] of counts) for (const root of roots.keys()) {
    let count = 0;
    for (const [other, others] of counts) if (other >= up) count += others.get(above(root, other - up)) ?? 0;
    if (count > most) [folders, most] = [[], count];
    if (count === most) folders.push({ root, up });
  }
  // Of so many that have as many, none is likelier
  if (folders.length > 20 || asWritten >= most) folders = [];
  const isIn = (found: Folder, folder: Folder) => found.up < folder.up ? above(found.root, folder.up - found.up) === folder.root : above(folder.root, found.up - folder.up) === found.root;
  return (address, written) => {
    if (address === written || address === written.replace(/#$/, '')) return true;
    const found = folderIn(address, written);
    return found !== undefined && (found.up === -1 || folders.length > 0 && folders.every(folder => isIn(found, folder)));
  };
}

/** `node` in as many as Word joined: a tracked change with the mark in it
 *  between two that the paper writes apart, and an equation with that of the
 *  next one in it. The marks at an equation's start go before it, and those
 *  of a comment that starts or ends in it around it. `isMark` is whether a
 *  bookmark is export's. */
function apart(node: XmlNode, isMark: (node: XmlNode) => boolean): XmlNode[] {
  if (isMath(node)) return equationsApart(node, isMark);
  if (!isChange(node)) return [node];
  const kind = kindOf(node), held = asXmlNodes(node[kind]);
  const marks = new Set(held.filter(child => attributeOf(child, 'w:name').startsWith('_MdChange_')).map(child => attributeOf(child, 'w:id')));
  if (marks.size === 0) return [node];
  const out: XmlNode[] = [], ends = new Map(held.filter(child => child['w:bookmarkEnd'] !== undefined).map(child => [attributeOf(child, 'w:id'), child]));
  let piece: XmlNode[] = [];
  const take = () => { if (piece.length > 0) out.push({ ...node, [kind]: piece }); piece = []; };
  for (const child of held) {
    if (!isBookmark(child) || !marks.has(attributeOf(child, 'w:id'))) { piece.push(child); continue; }
    if (child['w:bookmarkStart'] === undefined) continue;
    take();
    out.push(child);
    const end = ends.get(attributeOf(child, 'w:id'));
    if (end) out.push(end);
  }
  take();
  return out;
}

/** Gives each comment's reference in a run of an equation's `nodes`, at any
 *  depth, a run of its own after that, which keeps its text */
function takeReferencesOut(nodes: XmlNode[]): void {
  const referencesIn = (node: XmlNode) => asXmlNodes(node['m:r']).filter(child => child['w:commentReference'] !== undefined);
  for (const node of nodes) if (node['m:r'] === undefined) takeReferencesOut(asXmlNodes(node[kindOf(node)]));
  if (nodes.some(node => referencesIn(node).length > 0)) spliceAll(nodes, 0, nodes.length, nodes.flatMap(node => {
    const references = referencesIn(node), rest = asXmlNodes(node['m:r']).filter(child => !references.includes(child));
    const own = references.map((reference): XmlNode => ({ 'w:r': [reference] }));
    return references.length > 0 && rest.every(child => kindOf(child).endsWith('rPr')) ? own : [references.length > 0 ? { ...node, 'm:r': rest } : node, ...own];
  }));
}

function equationsApart(node: XmlNode, isMark: (node: XmlNode) => boolean): XmlNode[] {
  const isPara = node['m:oMathPara'] !== undefined, para = asXmlNodes(node['m:oMathPara']);
  // One in a tracked change, which has none of what Word joins
  if (isPara && para.some(isChange)) return [node];
  const equations = isPara ? para.filter(child => child['m:oMath'] !== undefined) : [node], others = para.filter(child => child['m:oMath'] === undefined);
  // The marks in what an equation starts with, at any depth
  const leading = (nodes: XmlNode[], out: XmlNode[]): boolean => {
    let from = 0, isDone = false;
    const kept: XmlNode[] = [];
    for (; from < nodes.length && !isDone; from++) {
      const child = nodes[from], name = kindOf(child);
      if (isMark(child)) { out.push(child); continue; }
      kept.push(child);
      isDone = name === 'm:r' || leading(asXmlNodes(child[name]), out);
    }
    if (kept.length < from) spliceAll(nodes, 0, from, kept);
    return isDone;
  };
  const out: XmlNode[] = [];
  for (const equation of equations) {
    const held = asXmlNodes(equation['m:oMath']);
    takeReferencesOut(held);
    const last = held[held.length - 1];
    leading(held, out);
    // The line break after one alone on its line, as it displays that
    const inner = asXmlNodes(last?.['m:r']), change = inner.find(isChange), broken = change ? asXmlNodes(change[kindOf(change)]) : inner;
    const isBreak = held.length > 1 && broken.some(child => child['w:br'] !== undefined) && !broken.some(child => child['m:t'] !== undefined);
    if (isBreak) held.pop();
    // Where a comment starts or ends, which Word has in it between two, or
    // where someone typed right before the start or after the end
    const isComment = (child: XmlNode): boolean => child['w:commentRangeStart'] !== undefined || child['w:commentRangeEnd'] !== undefined || isReference(child);
    // Those in a part of it, as an exponent, taken out of that
    const commentsIn = (part: XmlNode): XmlNode[] => {
      if (part['m:r'] !== undefined) return [];
      const nodes = asXmlNodes(part[kindOf(part)]), found = nodes.flatMap(child => isComment(child) ? [child] : commentsIn(child));
      if (nodes.some(isComment)) spliceAll(nodes, 0, nodes.length, nodes.filter(child => !isComment(child)));
      return found;
    };
    let piece: XmlNode[] = [], between: XmlNode[] = [], after: XmlNode[] = [], isApart = false;
    const take = () => {
      if (piece.length > 0) out.push(isPara && !isApart ? { ...node, 'm:oMathPara': [...others, { ...equation, 'm:oMath': piece }] } : { ...equation, 'm:oMath': piece });
      pushAll(out, after);
      [piece, after] = [[], []];
    };
    for (const child of held) {
      if (isMark(child) || isComment(child)) { between.push(child); continue; }
      if (piece.length === 0 || between.some(one => attributeOf(one, 'w:name').startsWith('_MdWritten'))) {
        isApart ||= piece.length > 0;
        take();
        pushAll(out, between);
        between = [];
      }
      piece.push(child);
      // Around all of it, as Markdown has no comment on a part of one
      for (const one of [...between.splice(0), ...commentsIn(child)]) (one['w:commentRangeStart'] !== undefined ? out : after).push(one);
    }
    take();
    pushAll(out, between);
    if (isBreak) {
      const run: XmlNode = { 'w:r': [{ 'w:br': [] }] };
      out.push(change ? { [kindOf(change)]: [run], ':@': change[':@'] } : run);
    }
  }
  return out;
}

const fieldPart = (node: XmlNode): string => attributeOf(childOf(asXmlNodes(node['w:r']), 'w:fldChar'), 'w:fldCharType');
/** A paragraph's nodes, with each link that Word wrote as a field as the one
 *  node of a simple field, as import reads one in a caption too. `isPlace` is
 *  whether the document has a bookmark of a name: a link to another is to a
 *  heading of the paper, as [text](#heading). */
function withFieldsAsLinks(nodes: XmlNode[], isPlace: (name: string) => boolean): XmlNode[] {
  const out: XmlNode[] = [];
  for (let k = 0; k < nodes.length; k++) {
    let separate = -1, end = -1;
    if (fieldPart(nodes[k]) === 'begin') for (let next = k + 1; next < nodes.length && end === -1; next++) {
      const part = fieldPart(nodes[next]);
      if (part === 'begin') break;
      if (part === 'separate') separate = next;
      else if (part === 'end') end = next;
    }
    // One whose ends hold more, as text typed right after it, stays a field
    const isAlone = end !== -1 && separate !== -1 && [k, separate, end].every(at => asXmlNodes(nodes[at]['w:r']).every(child => ['w:rPr', 'w:fldChar', 'w:instrText'].some(name => child[name] !== undefined)));
    const code = !isAlone ? '' : nodes.slice(k, separate + 1).flatMap(node => asXmlNodes(node['w:r'])).flatMap(child => asXmlNodes(child['w:instrText'])).map(text => String(text['#text'] ?? '')).join('');
    const link = hyperlinkField(code);
    if (!link) {
      out.push(nodes[k]);
      continue;
    }
    // As where a comment starts or ends
    pushAll(out, nodes.slice(k + 1, separate).filter(node => node['w:r'] === undefined));
    const isToPlace = !link.address && link.location && !isPlace(link.location);
    out.push({ 'w:fldSimple': nodes.slice(separate + 1, end), ':@': { '@_w:instr': isToPlace ? toPlace(link.location) : code } });
    k = end;
  }
  return out;
}
const toPlace = (name: string): string => ' HYPERLINK "#' + name.replace(/["\\]/g, '\\$&') + '" ';

/** The first paragraph in `node`, one itself, or a table, a row or a cell */
function firstParagraph(node: XmlNode): XmlNode | undefined {
  if (node['w:p'] !== undefined) return node;
  for (const child of asXmlNodes(node['w:tbl'] ?? node['w:tr'] ?? node['w:tc'])) {
    const first = firstParagraph(child);
    if (first) return first;
  }
  return undefined;
}

/** `siblings` with each of those that `isOut` says is, before a paragraph, or
 *  its table, row or cell, at that paragraph's start */
function withStartsInParagraphs(siblings: XmlNode[], isOut: (node: XmlNode) => boolean): XmlNode[] {
  const out: XmlNode[] = [];
  let starts: XmlNode[] = [];
  for (const node of siblings) {
    if (isOut(node)) {
      starts.push(node);
      continue;
    }
    const first = starts.length > 0 ? firstParagraph(node) : undefined;
    if (first) {
      const held = asXmlNodes(first['w:p']), at = held.findIndex(child => child['w:pPr'] !== undefined) + 1;
      first['w:p'] = [...held.slice(0, at), ...starts, ...held.slice(at)];
      starts = [];
    }
    out.push(node);
  }
  return [...out, ...starts];
}
/** Puts the starts of comments that Word has between a table's rows or cells,
 *  where a cell starts with a field, in that cell, in any file of Word's */
export function putCommentsInCells(nodes: XmlNode[]): void {
  const isStart = (node: XmlNode) => node['w:commentRangeStart'] !== undefined, pending = [nodes];
  while (pending.length > 0) {
    const siblings = pending.pop()!;
    if (siblings.some(isStart) && siblings.some(node => node['w:tr'] !== undefined || node['w:tc'] !== undefined)) spliceAll(siblings, 0, siblings.length, withStartsInParagraphs(siblings, isStart));
    for (const node of siblings) for (const value of Object.values(node)) if (Array.isArray(value)) pending.push(value as XmlNode[]);
  }
}
/** The IDs of export's marks in `nodes`, a part's, each given its own name
 *  again where LibreOffice saved the file before Word (see asExported) */
function marksIn(nodes: XmlNode[]): Set<string> {
  const ids = new Set<string>(), pending = [nodes];
  while (pending.length > 0) for (const node of pending.pop()!) {
    const name = node['w:bookmarkStart'] === undefined ? '' : asExported(attributeOf(node, 'w:name'));
    if (name.startsWith('_Md')) {
      ids.add(attributeOf(node, 'w:id'));
      node[':@']!['@_w:name'] = name;
    }
    for (const value of Object.values(node)) if (Array.isArray(value)) pending.push(value as XmlNode[]);
  }
  return ids;
}

/** Whether a run is a comment's reference, with no text beside it */
const isReference = (node: XmlNode): boolean => {
  const held = asXmlNodes(node['w:r']).filter(child => child['w:rPr'] === undefined && child['w:lastRenderedPageBreak'] === undefined);
  return held.length > 0 && held.every(child => child['w:commentReference'] !== undefined);
};
/** Comments on nothing, one after another, each apart, where Word has the
 *  first in the second: in the order they end */
function withPointsApart(siblings: XmlNode[]): XmlNode[] {
  const out: XmlNode[] = [];
  for (let k = 0; k < siblings.length; k++) {
    let end = k;
    while (end < siblings.length && (siblings[end]['w:commentRangeStart'] !== undefined || siblings[end]['w:commentRangeEnd'] !== undefined || isReference(siblings[end]) || isBookmark(siblings[end]))) end++;
    const beside = siblings.slice(k, end), starts = new Map(beside.filter(node => node['w:commentRangeStart'] !== undefined).map(node => [attributeOf(node, 'w:id'), node]));
    const points = new Set(beside.flatMap(node => node['w:commentRangeEnd'] !== undefined && starts.has(attributeOf(node, 'w:id')) ? [attributeOf(node, 'w:id')] : []));
    if (points.size > 1) {
      for (const node of beside) {
        if (node['w:commentRangeStart'] !== undefined && points.has(attributeOf(node, 'w:id'))) continue;
        if (node['w:commentRangeEnd'] !== undefined && points.has(attributeOf(node, 'w:id'))) out.push(starts.get(attributeOf(node, 'w:id'))!);
        out.push(node);
      }
    } else pushAll(out, beside);
    if (end < siblings.length) out.push(siblings[end]);
    k = end;
  }
  return out;
}

/** The tracked change all of an equation is in, which Word has in each of its
 *  runs, or undefined where it isn't in one, or in more */
function changeOf(node: XmlNode): XmlNode | undefined {
  let change: XmlNode | undefined, isWhole = true;
  const look = (nodes: XmlNode[], within: XmlNode | undefined) => {
    for (const child of nodes) {
      const name = kindOf(child);
      if (name === 'm:t' || name === 'w:t') {
        const same = within && (!change || kindOf(change) === kindOf(within) && ['w:author', 'w:date'].every(key => attributeOf(change, key) === attributeOf(within, key)));
        if (same) change ??= within;
        else isWhole = false;
      } else if (name && !name.endsWith('Pr')) look(asXmlNodes(child[name]), isChange(child) ? child : within);
    }
  };
  look([node], undefined);
  return isWhole ? change : undefined;
}

const holdsChange = (nodes: XmlNode[]): boolean => nodes.some(node => isChange(node) || holdsChange(asXmlNodes(node[kindOf(node)])));

// What Word leaves out of an equation, as it's what one has without it, or
// says of each part of one, in a font of its own
const USUAL: Record<string, string> = { 'm:type': 'bar', 'm:begChr': '(', 'm:endChr': ')', 'm:sepChr': '|', 'm:grow': '1', 'm:pos': 'bot', 'm:vertJc': 'top', 'm:shp': 'centered', 'm:baseJc': 'center', 'm:jc': 'centerGroup', 'm:mcJc': 'center', 'm:sty': 'i' };
const START = '\x01', END = '\x02';
/** What an equation holds, as the same text for two that differ only in how
 *  Word writes one. `isBold` is whether its paragraph's style is, which Word
 *  has an equation in it take. `isPadded` is whether spaces alone in a run
 *  that doesn't say to keep them count, which Word for the web leaves out. */
function shapeOf(nodes: XmlNode[], isBold: boolean, isPadded: boolean): string {
  const out: string[] = [];
  let style: string | undefined;
  for (const node of nodes) {
    const name = kindOf(node), held = asXmlNodes(node[name]);
    if (isChange(node) && held.length > 0) { out.push(shapeOf(held, isBold, isPadded)); continue; }
    if (name === 'm:r') {
      const inner = held.flatMap(child => isChange(child) ? asXmlNodes(child[kindOf(child)]) : [child]);
      const own = asXmlNodes(childOf(inner, 'm:rPr')?.['m:rPr']).map(child => {
        const value = attributeOf(child, 'm:val');
        return kindOf(child) + '=' + (isBold && kindOf(child) === 'm:sty' ? { bi: 'i', b: 'p' }[value] ?? value : value);
      }).filter(text => text !== 'm:sty=i').sort().join();
      const text = inner.map(child => {
        if (child['m:t'] === undefined) return ['m:rPr', 'w:rPr', 'w:lastRenderedPageBreak'].includes(kindOf(child)) ? '' : kindOf(child);
        const words = asXmlNodes(child['m:t']).map(text => String(text['#text'] ?? '')).join('').replace(/\n/g, ' ');
        return isPadded || attributeOf(child, 'xml:space') === 'preserve' || /[^ \t\r]/.test(words) ? words : '';
      }).join('');
      if (!text && !isPadded) continue;
      // Runs in one style are one, as Word joins them
      if (own !== style) out.push(START + own + '\x03');
      style = own;
      out.push(text);
      continue;
    }
    style = undefined;
    // Nor a matrix's number of columns, which it has anyway
    if (['m:ctrlPr', 'w:rPr', 'm:count'].includes(name) || isBookmark(node) || !name) continue;
    if (held.length === 0 && Object.hasOwn(node, name)) {
      const value = attributeOf(node, 'm:val').replace(/^(?:on|true)$/, '1').replace(/^(?:off|false)$/, '0');
      if (value !== USUAL[name] && name.startsWith('m:')) out.push(START + name + '=' + value + END);
      continue;
    }
    const inner = shapeOf(held, isBold, isPadded);
    if (inner || !/Pr$|^m:mcs?$/.test(name)) out.push(START + name + inner + END);
  }
  return out.join('');
}

/** What an equation is on: the highlight all its runs have, or null where
 *  they don't all have one */
function highlightOf(node: XmlNode): XmlNode | undefined | null {
  const found = new Map<string, XmlNode | undefined>();
  const look = (nodes: XmlNode[]) => {
    for (const child of nodes) {
      const name = kindOf(child);
      if (name === 'm:r') {
        const inner = asXmlNodes(child[name]).flatMap(one => isChange(one) ? asXmlNodes(one[kindOf(one)]) : [one]);
        const own = childOf(asXmlNodes(childOf(inner, 'w:rPr')?.['w:rPr']), 'w:highlight');
        found.set(attributeOf(own, 'w:val'), own);
      } else if (!name.endsWith('Pr')) look(asXmlNodes(child[name]));
    }
  };
  look([node]);
  return found.size > 1 ? null : [...found.values()][0];
}

/** `equation`, as export wrote it, on `highlight` */
function withHighlight(equation: XmlNode, highlight: XmlNode | undefined): XmlNode {
  const own = structuredClone(equation);
  if (!highlight) return own;
  const mark = (nodes: XmlNode[]) => {
    for (const child of nodes) {
      const name = kindOf(child), held = asXmlNodes(child[name]);
      if (name !== 'm:r') mark(held);
      else {
        const properties = childOf(held, 'w:rPr'), at = held.findIndex(one => one['m:rPr'] !== undefined) + 1;
        if (properties) properties['w:rPr'] = [...asXmlNodes(properties['w:rPr']), highlight];
        else held.splice(at, 0, { 'w:rPr': [highlight] });
        child[name] = held;
      }
    }
  };
  mark([own]);
  return own;
}

const isBoldStyle = (node: XmlNode): boolean => node['m:sty'] !== undefined && /^bi?$/.test(attributeOf(node, 'm:val'));
const holdsBold = (nodes: XmlNode[]): boolean => nodes.some(node => isBoldStyle(node) || holdsBold(asXmlNodes(node[kindOf(node)])));
/** Takes the bold off an equation's `nodes`, which leaves its letters italic
 *  where they were, as they are with no style */
function takeBoldOff(nodes: XmlNode[]): void {
  for (const node of nodes) if (!isBoldStyle(node)) takeBoldOff(asXmlNodes(node[kindOf(node)]));
  if (nodes.some(isBoldStyle)) spliceAll(nodes, 0, nodes.length, nodes.flatMap(node => !isBoldStyle(node) ? [node] : attributeOf(node, 'm:val') === 'b' ? [{ ...node, ':@': { '@_m:val': 'p' } }] : []));
}

/** The equations in `nodes`, a part's, in a link, wherever it starts, as one
 *  can go on over paragraphs */
function linkedIn(nodes: XmlNode[]): Set<XmlNode> {
  const linked = new Set<XmlNode>();
  // Whether each field that's open is past its code
  const fields: boolean[] = [];
  let links = 0;
  const walk = (siblings: XmlNode[]) => {
    for (const node of siblings) {
      if (isMath(node)) {
        if (links > 0) linked.add(node);
        continue;
      }
      const isLink = node['w:hyperlink'] !== undefined || node['w:fldSimple'] !== undefined;
      for (const child of asXmlNodes(node['w:r'])) {
        const part = attributeOf(child, 'w:fldCharType');
        if (part === 'begin') fields.push(false);
        else if (part === 'separate' && fields.at(-1) === false) {
          fields[fields.length - 1] = true;
          links++;
        } else if (part === 'end' && fields.pop()) links--;
      }
      if (node['w:r']) continue;
      if (isLink) links++;
      for (const held of Object.values(node)) if (Array.isArray(held)) walk(held as XmlNode[]);
      if (isLink) links--;
    }
  };
  walk(nodes);
  return linked;
}

/** Puts each equation of a paragraph that has a mark of how the paper writes
 *  it back as export wrote it, where no one edited it, with the tracked
 *  change it's in around it, which Word puts in it. One someone edited that's
 *  right after its mark is displayed, or not, as the paper has it, as Word
 *  displays one alone in its paragraph and none beside text. And it isn't
 *  bold where that's its paragraph's style alone, nor where someone made it so
 *  there, which looks the same. One in the line that someone made a link, or
 *  highlighted part of, stays there, as Markdown has neither on one that's
 *  displayed. */
function restoreEquations(paragraph: XmlNode[], exported: ExportedEquation, isBold: boolean, linked: ReadonlySet<XmlNode>): void {
  let mark: string | undefined, isNext = false;
  const walk = (siblings: XmlNode[]) => {
    for (const [k, node] of siblings.entries()) {
      const name = attributeOf(node, 'w:name');
      if (node['w:bookmarkStart'] !== undefined) {
        if (name.startsWith('_MdWritten')) [mark, isNext] = [name, true];
      } else if (isMath(node)) {
        const own = mark === undefined ? undefined : exported(mark), highlight = own && highlightOf(node);
        mark = undefined;
        if (!own) continue;
        const equationIn = (equation: XmlNode): XmlNode[] => equation['m:oMath'] !== undefined ? [equation] : asXmlNodes(equation['m:oMathPara']).filter(child => child['m:oMath'] !== undefined);
        const isInLine = node['m:oMath'] !== undefined && own['m:oMath'] === undefined && (highlight === null || linked.has(node));
        if (isInLine || highlight === null || holdsChange([own]) || ![true, false].some(isPadded => shapeOf(equationIn(node), isBold, isPadded) === shapeOf(equationIn(own), isBold, isPadded))) {
          if (isBold && !holdsBold([own])) takeBoldOff([node]);
          // With nothing else in what displays it, as another, tracked, is
          const [equation, ...more] = asXmlNodes(node['m:oMathPara']).filter(child => !kindOf(child).endsWith('Pr') && !isBookmark(child));
          if (isNext && !isInLine && own['m:oMath'] === undefined && node['m:oMath'] !== undefined) siblings[k] = { 'm:oMathPara': [node] };
          else if (isNext && own['m:oMath'] !== undefined && equation?.['m:oMath'] !== undefined && more.length === 0) siblings[k] = equation;
          continue;
        }
        const change = changeOf(node);
        if (!change && holdsChange([node])) continue;
        const restored = withHighlight(own, highlight);
        siblings[k] = change ? { [kindOf(change)]: [restored], ':@': { ...change[':@'] } } : restored;
      } else if (node['w:ins'] ?? node['w:del'] ?? node['w:hyperlink'] ?? node['w:fldSimple']) walk(asXmlNodes(node[kindOf(node)]));
      // Not text, which someone can have typed right before the equation
      else if (asXmlNodes(node['w:r']).some(child => ['w:fldChar', 'w:footnoteReference', 'w:endnoteReference', 'w:drawing'].some(name => child[name] !== undefined))) mark = undefined;
      else if (node['w:r'] !== undefined) isNext = false;
    }
  };
  walk(paragraph);
}

/** Gives the runs in a paragraph, `nodes`, of a style with `toggles`, back the
 *  bold and the italics that the style has too, which Word leaves out, but for
 *  those of complex scripts, which export writes with them (see withEmphasisKept) */
function restoreEmphasis(nodes: XmlNode[], toggles: Toggles): void {
  for (const node of nodes) {
    if (node['w:r'] === undefined) {
      if (node['w:pPr'] === undefined && !isMath(node)) restoreEmphasis(asXmlNodes(node[kindOf(node)]), toggles);
      continue;
    }
    const properties = asXmlNodes(childOf(asXmlNodes(node['w:r']), 'w:rPr')?.['w:rPr']);
    for (const [name, complex] of [['b', 'bCs'], ['i', 'iCs']] as const) {
      const kept = toggles[name] && !childOf(properties, 'w:' + name) ? childOf(properties, 'w:' + complex) : undefined;
      if (kept && /^(?:0|false|off)$/.test(attributeOf(kept, 'w:val')) === !!toggles[complex]) properties.unshift({ ['w:' + name]: [] });
    }
  }
}

/** `nodes`, a part's, with what Word wrote otherwise as export wrote it, given
 *  the names of the other parts' `bookmarks` and which styles are bold:
 *  - a link to a heading of the paper, as [text](#heading), which it takes for
 *    one to a bookmark, where the document has none of that name
 *  - a link as a field (see withFieldsAsLinks), and a mark before one (see
 *    withStartsInParagraphs)
 *  - two tracked changes, or two equations, as one (see apart)
 *  - marks at one place (see withMarksInOrder), and comments on nothing (see
 *    withPointsApart)
 *  - equations (see restoreEquations)
 *  - bold and italics as its style's (see restoreEmphasis)
 *  - a cell aligned left, which export says in its textAlignment as well */
export function undoWord(nodes: XmlNode[], bookmarks: Set<string>, styles: ReadonlyMap<string, Toggles>, exported: ExportedEquation): XmlNode[] {
  const paragraphs: XmlNode[][] = [], links: XmlNode[] = [], pending = [nodes], marks = marksIn(nodes);
  const isMark = (node: XmlNode) => isBookmark(node) && marks.has(attributeOf(node, 'w:id'));
  while (pending.length > 0) {
    const siblings = pending.pop()!;
    if (siblings.some(isMark) && siblings.some(node => ['w:p', 'w:tbl', 'w:tr', 'w:tc'].some(name => node[name] !== undefined))) spliceAll(siblings, 0, siblings.length, withStartsInParagraphs(siblings, isMark));
    if (siblings.some(node => isMath(node) || isChange(node))) spliceAll(siblings, 0, siblings.length, siblings.flatMap(node => apart(node, isMark)));
    if (siblings.filter(node => node['w:commentRangeStart'] !== undefined).length > 1) spliceAll(siblings, 0, siblings.length, withPointsApart(siblings));
    if (siblings.some(node => node['w:bookmarkStart'] !== undefined)) spliceAll(siblings, 0, siblings.length, withMarksInOrder(siblings));
    for (const node of siblings) {
      if (node['w:bookmarkStart'] !== undefined) bookmarks.add(attributeOf(node, 'w:name'));
      if (node['w:hyperlink'] !== undefined) links.push(node);
      if (node['w:p'] !== undefined) paragraphs.push(asXmlNodes(node['w:p']));
      if (node['w:pPr'] !== undefined) {
        const properties = asXmlNodes(node['w:pPr']);
        if (attributeOf(childOf(properties, 'w:textAlignment'), 'w:val') === 'baseline' && !childOf(properties, 'w:jc')) properties.push({ 'w:jc': [], ':@': { '@_w:val': 'left' } });
      }
      for (const value of Object.values(node)) if (Array.isArray(value)) pending.push(value as XmlNode[]);
    }
  }
  const isPlace = (name: string) => bookmarks.has(name), linked = linkedIn(nodes);
  for (const paragraph of paragraphs) {
    if (paragraph.some(node => fieldPart(node) === 'begin')) spliceAll(paragraph, 0, paragraph.length, withFieldsAsLinks(paragraph, isPlace));
    const style = childOf(asXmlNodes(childOf(paragraph, 'w:pPr')?.['w:pPr']), 'w:pStyle');
    const toggles = styles.get(attributeOf(style, 'w:val'));
    if (toggles) restoreEmphasis(paragraph, toggles);
    restoreEquations(paragraph, exported, !!toggles?.b, linked);
  }
  for (const link of links) {
    const anchor = attributeOf(link, 'w:anchor');
    if (!anchor || attributeOf(link, 'r:id') || isPlace(anchor)) continue;
    link['w:fldSimple'] = link['w:hyperlink'];
    delete link['w:hyperlink'];
    link[':@'] = { '@_w:instr': toPlace(anchor) };
  }
  return nodes;
}
