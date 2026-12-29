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

/** The styles of the runs in `nodes`, a link's */
function restoreRunStyles(nodes: XmlNode[], code: CodeLook | undefined): void {
  let endsLine = false;
  for (const node of nodes) {
    if (node['w:bookmarkStart'] !== undefined) endsLine ||= isLineEndMark(attributeOf(node, 'name'));
    else if (node['w:r'] !== undefined) {
      restoreRunStyle(node, code, endsLine);
      endsLine = false;
    } else for (const name of ['w:ins', 'w:del']) if (node[name] !== undefined) restoreRunStyles(asXmlNodes(node[name]), code);
  }
}

const characterOf = (node: XmlNode): string => {
  const character = asXmlNodes(node['w:r']).find(child => child['w:fldChar'] !== undefined);
  return character ? attributeOf(character, 'fldCharType') : '';
};
const instructionIn = (run: XmlNode): string => asXmlNodes(run['w:r']).flatMap(child => child['w:instrText'] !== undefined ? asXmlNodes(child['w:instrText']).map(text => String(text['#text'] ?? '')) : []).join('');

/** Whether `node` is a run in the style of the link before it, or holds
 *  nothing but such runs. One with nothing in it is before an equation in
 *  the link. */
function isLinkText(node: XmlNode, style: string): boolean {
  if (node['w:r'] !== undefined) return styleOf(node) === style && !characterOf(node);
  const held = asXmlNodes(node['w:ins'] ?? node['w:del']);
  return held.length > 0 && held.every(child => isLinkText(child, style));
}

/** A paragraph's nodes, with each link to a place in a page or a file, which
 *  LibreOffice writes as a field that ends after the link's first run, over
 *  all its text, which is still in the field's style, and with the mark of
 *  how the paper writes it before it and not in it */
function withWholeLinks(nodes: XmlNode[], code: CodeLook | undefined): XmlNode[] {
  const out: XmlNode[] = [];
  let instruction = '', begin = 0, from = -1, depth = 0;
  for (let k = 0; k < nodes.length; k++) {
    const type = nodes[k]['w:r'] === undefined ? '' : characterOf(nodes[k]);
    if (type === 'begin' && depth++ === 0) [instruction, begin, from] = ['', out.length, -1];
    else if (type === 'separate' && depth === 1) from = out.length + 1;
    else if (depth === 1 && from === -1 && nodes[k]['w:r'] !== undefined) instruction += instructionIn(nodes[k]);
    if (type === 'end' && depth > 0 && --depth === 0 && from !== -1 && /^\s*HYPERLINK\s/.test(instruction)) {
      const style = styleOf(out.slice(from).find(node => node['w:r'] !== undefined && styleOf(node)) ?? {});
      let end = k + 1, isAfterText = false;
      // Up to its last text, past what's between its runs, as a bookmark, and
      // with an equation, which has no style but for the empty run before it
      for (let next = end; style && next < nodes.length; next++) {
        const isText = isLinkText(nodes[next], style);
        if (isText || isAfterText && nodes[next]['m:oMath'] !== undefined) end = next + 1;
        else if (['w:r', 'w:ins', 'w:del', 'w:hyperlink', 'm:oMath'].some(name => nodes[next][name] !== undefined)) break;
        if (nodes[next]['w:bookmarkStart'] === undefined && nodes[next]['w:bookmarkEnd'] === undefined) isAfterText = isText;
      }
      pushAll(out, nodes.slice(k + 1, end));
      restoreRunStyles(out.slice(from), code);
      out.push(nodes[k]);
      let marks = from;
      while (out[marks]['w:bookmarkStart'] !== undefined || out[marks]['w:bookmarkEnd'] !== undefined) marks++;
      spliceAll(out, begin, 0, out.splice(from, marks - from));
      k = end - 1;
    } else out.push(nodes[k]);
  }
  return out;
}

const childOf = (nodes: XmlNode[], name: string): XmlNode[] => asXmlNodes(nodes.find(node => node[name] !== undefined)?.[name]);
// How it writes an accent export writes otherwise
const ACCENTS: Record<string, string> = { '\u0302': '^', 'ˆ': '^', '\u0303': '~', '\u0305': '¯', '\u0307': '˙', '\u0308': '¨', '\u030C': 'ˇ' };
// What stands for a tracked change in an equation, which it drops, and for
// the start and end of a part, and between two, none of which XML can hold
const TRACKED = '\0', START = '\x01', END = '\x02', NEXT = '\x03';
const part = (kind: string, ...held: string[]): string => START + kind + held.join(NEXT) + END;

/** What an equation's nodes hold, and how it goes together, without what
 *  LibreOffice, which has equations in a form of its own, doesn't keep: its
 *  spaces, how its text is styled, and where the text an operator or a
 *  function applies to ends. What's left differs for any edit Word shows
 *  but one of those, so an equation as export wrote it is put back only
 *  where no other edit is lost. */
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
        return held.filter(child => child['m:rPr'] === undefined).map(child => mathShape([child]).replace(/\s/g, isWords ? ' ' : '')).join('');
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
      case 'm:nary': return part(value('m:chr', '∫'), one('m:sub'), one('m:sup')) + one('m:e');
      case 'm:d': return value('m:begChr', '(') + parts('m:e').join(value('m:sepChr', '|')) + value('m:endChr', ')');
      case 'm:eqArr': return part('lines', ...parts('m:e'));
      case 'm:f': {
        // One with no bar has its lines, as an array has, and one on the line is text
        const [above] = parts('m:num'), [below] = parts('m:den'), kind = value('m:type', 'bar');
        return kind === 'noBar' ? part('lines', above, below) : kind === 'lin' ? above + '/' + below : part(name + kind, above, below);
      }
      default: return name.endsWith('Pr') ? '' : mathShape(held);
    }
  }).join('');
}

/** Whether `node` is a bookmark's or an empty run */
const holdsNothing = (node: XmlNode): boolean => node['w:bookmarkStart'] !== undefined || node['w:bookmarkEnd'] !== undefined || node['w:r'] !== undefined && asXmlNodes(node['w:r']).every(child => child['w:rPr'] !== undefined);

const MARK = /^_Md([A-Za-z]+)\d*(?:_[a-z\d]+)?_(\d+)$/;
const isCommentEnd = (node: XmlNode): boolean => node['w:commentRangeEnd'] !== undefined || node['w:r'] !== undefined && asXmlNodes(node['w:r']).some(child => child['w:commentReference'] !== undefined);
/** `siblings` with the marks at one place in the order export wrote them,
 *  which each has the number of, and after the end of a comment there, which
 *  LibreOffice puts them before, but for a paragraph's own */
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
      if (isCommentEnd(node)) [own] = [[], write(own)];
      else if (!holdsNothing(node)) [own, others] = [[], [], write([...own, ...others])];
      out.push(node);
    }
  }
  write([...own, ...others]);
  return out;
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
    if (holdsNothing(node)) continue;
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

/** Puts each equation of `siblings` that export wrote in a tracked change
 *  back in it, as LibreOffice has none on an equation, where more of the
 *  change is still beside it. One alone in its change says nothing of
 *  whether someone accepted that. */
function trackEquations(siblings: XmlNode[]): void {
  const marks = new Map<XmlNode, string>();
  let tracked = '', written = '';
  for (const node of siblings) {
    const name = node['w:bookmarkStart'] === undefined ? '' : attributeOf(node, 'name');
    if (/^_Md(?:Added|Deleted)_/.test(name)) tracked = name;
    else if (name.startsWith('_MdWritten')) written = name;
    else if (!holdsNothing(node)) {
      // Not with that of one before it that someone deleted
      if (tracked && (node['m:oMath'] !== undefined || node['m:oMathPara'] !== undefined) && MARK.exec(tracked)?.[2] === MARK.exec(written)?.[2]) marks.set(node, tracked);
      tracked = written = '';
    }
  }
  if (marks.size === 0) return;
  // From the change before each, then from the one after it
  for (const nodes of [siblings, [...siblings].reverse()]) {
    let beside: XmlNode | undefined;
    for (const node of nodes) {
      const change = beside && (beside['w:ins'] !== undefined ? 'w:ins' : 'w:del'), number = MARK.exec(marks.get(node) ?? '')?.[2];
      if (change && number && marks.get(node) === trackedMarkName(change, attributeOf(beside, 'author'), attributeOf(beside, 'date'), number)) {
        const held = { ...node };
        for (const key of Object.keys(node)) delete node[key];
        Object.assign(node, { [change]: [held], ':@': { ...beside![':@'] } });
        marks.delete(node);
      }
      if (node['w:ins'] !== undefined || node['w:del'] !== undefined) beside = node;
      // Nor where the paper has the change end there and another start
      else if (!holdsNothing(node) && !isCommentEnd(node) && node['w:commentRangeStart'] === undefined || attributeOf(node, 'name').startsWith('_MdChange')) beside = undefined;
    }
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

/** `nodes`, a part's, with what LibreOffice wrote otherwise as export wrote
 *  it, given the names of the other parts' `bookmarks`:
 *  - a link to a heading of the paper, as [text](#heading), which it takes
 *    for one to a bookmark, where the document has no such bookmark
 *  - a link's text past its first run (see withWholeLinks)
 *  - code and line ends in a link (see restoreRunStyles)
 *  - the names of pictures (see restorePictureNames)
 *  - equations (see restoreEquations)
 *  - marks at one place (see withMarksInOrder) */
export function undoLibreOffice(nodes: XmlNode[], bookmarks: Set<string>, code: CodeLook | undefined, pictures: ReadonlyMap<string, string>, exported: ExportedEquation): XmlNode[] {
  const paragraphs: XmlNode[] = [], links: XmlNode[] = [], drawings: XmlNode[] = [];
  const pending = [nodes];
  while (pending.length > 0) {
    const siblings = pending.pop()!;
    if (siblings.some(node => node['w:bookmarkStart'] !== undefined)) withMarksInOrder(siblings).forEach((node, k) => { siblings[k] = node; });
    if (siblings.some(node => node['m:oMath'] !== undefined || node['m:oMathPara'] !== undefined)) {
      restoreEquations(siblings, exported);
      trackEquations(siblings);
    }
    for (const node of siblings) {
      if (node['w:bookmarkStart'] !== undefined) bookmarks.add(attributeOf(node, 'name'));
      if (node['w:p'] !== undefined) paragraphs.push(node);
      if (node['w:hyperlink'] !== undefined) links.push(node);
      if (node['w:drawing'] !== undefined) drawings.push(node);
      for (const value of Object.values(node)) if (Array.isArray(value)) pending.push(value as XmlNode[]);
    }
  }
  for (const link of links) {
    const held = asXmlNodes(link['w:hyperlink']), anchor = attributeOf(link, 'anchor');
    restoreRunStyles(held, code);
    if (!anchor || link[':@']?.['@_r:id'] || bookmarks.has(anchor)) continue;
    delete link['w:hyperlink'];
    link['w:fldSimple'] = held;
    link[':@'] = { '@_w:instr': ' HYPERLINK "#' + anchor.replace(/["\\]/g, '\\$&') + '" ' };
  }
  for (const paragraph of paragraphs) paragraph['w:p'] = withWholeLinks(asXmlNodes(paragraph['w:p']), code);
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
 *  writes one from the disk's root, as /docs/a.md, from the folder. */
function savedAddress(address: string, folder: string | undefined): string {
  const at = address.indexOf('#'), whole = at === -1 ? address : address.slice(0, at), place = at === -1 ? '' : address.slice(at + 1);
  if (at === 0) {
    const name = place.replace(/%20|\s/g, '_').replace(/%(?:22|7[BCD])/gi, decodeURIComponent).replace(/%[\dA-Fa-f]{2}/g, own => own.toUpperCase());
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
  return (/[?;%]/.test(escaped(first)) ? './' : '') + withLetters(path).replace(/[?;]/g, escapesOf) + (/(?:^|\/)\.\.$/.test(path) ? '/' : '') + end;
}

/** Whether `address`, in a file it saved in `folder`, is how LibreOffice
 *  writes the paper's, `written` */
export const isSavedAddress = (address: string, written: string, folder?: string): boolean => address === written || address === savedAddress(written, folder);

/** Whether LibreOffice writes `address` as it is. A mark says how the paper
 *  writes one it doesn't. */
export const keepsAddress = (address: string): boolean => !address.startsWith('/') && savedAddress(address, undefined) === address;
