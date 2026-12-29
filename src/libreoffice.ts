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
  if (isCode) for (const name of ['w:rFonts', 'w:shd']) delete propertyOf(properties, name)![name];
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

/** Whether `node` is text in the style of the link before it, or holds
 *  nothing but such text */
function isLinkText(node: XmlNode, style: string): boolean {
  if (node['w:r'] !== undefined) return styleOf(node) === style && !characterOf(node) && asXmlNodes(node['w:r']).some(child => ['w:t', 'w:delText', 'w:br'].some(name => child[name] !== undefined));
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
      let end = k + 1;
      // Up to its last text, past what's between its runs, as a bookmark
      for (let next = end; style && next < nodes.length; next++) {
        if (isLinkText(nodes[next], style)) end = next + 1;
        else if (['w:r', 'w:ins', 'w:del', 'w:hyperlink', 'm:oMath'].some(name => nodes[next][name] !== undefined)) break;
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
const within = (open: string, shape: string, close: string): string => shape && open + shape + close;
// How it writes an accent export writes otherwise
const ACCENTS: Record<string, string> = { '\u0302': '^', 'ˆ': '^', '\u0303': '~', '\u0305': '¯', '\u0307': '˙', '\u0308': '¨', '\u030C': 'ˇ' };
// What stands for a tracked change in an equation, which it drops
const TRACKED = '\0';

/** What an equation's nodes hold, and how it goes together, without what
 *  LibreOffice, which has equations in a form of its own, doesn't keep: its
 *  spaces, the &s that align its lines, and how its text is styled */
function mathShape(nodes: XmlNode[]): string {
  return nodes.map(node => {
    const name = Object.keys(node).find(key => key !== ':@') ?? '', held = asXmlNodes(node[name]), properties = childOf(held, name + 'Pr');
    const value = (property: string, usual: string) => String(properties.find(child => child[property] !== undefined)?.[':@']?.['@_m:val'] ?? usual);
    const parts = (of: string) => held.filter(child => child[of] !== undefined).map(child => mathShape(asXmlNodes(child[of])));
    switch (name) {
      case 'm:t': return held.map(text => String(text['#text'] ?? '')).join('').normalize('NFKC').replace(/[\s&\u200b\u2061]+/g, '').replace(/\u2212/g, '-').replace(/\u2223/g, '|');
      case 'w:ins': case 'w:del': return TRACKED;
      case 'm:sub': case 'm:lim': return within('_{', mathShape(held), '}');
      case 'm:sup': return within('^{', mathShape(held), '}');
      case 'm:rad': return '√' + within('[', parts('m:deg').join(''), ']') + '{' + parts('m:e').join('') + '}';
      case 'm:acc': return '\\' + (ACCENTS[value('m:chr', '\u0302')] ?? value('m:chr', '')) + '{' + mathShape(held) + '}';
      case 'm:bar': case 'm:groupChr': return '\\' + value('m:chr', name) + value('m:pos', '') + '{' + mathShape(held) + '}';
      case 'm:nary': return value('m:chr', '∫') + mathShape(held);
      case 'm:d': return value('m:begChr', '(') + parts('m:e').join(value('m:sepChr', '|')) + value('m:endChr', ')');
      case 'm:mr': return '(' + parts('m:e').join(',') + ')';
      case 'm:eqArr': return parts('m:e').map(row => '(' + row + ')').join('');
      case 'm:f': {
        // One with no bar has its lines, as an array has, and one on the line is text
        const [above] = parts('m:num'), [below] = parts('m:den'), kind = value('m:type', 'bar');
        return kind === 'noBar' ? '(' + above + ')(' + below + ')' : kind === 'lin' ? above + '/' + below : '{' + above + '}/{' + below + '}';
      }
      default: return name.endsWith('Pr') ? '' : mathShape(held);
    }
  }).join('');
}

/** Whether `node` is a bookmark's or an empty run */
const holdsNothing = (node: XmlNode): boolean => node['w:bookmarkStart'] !== undefined || node['w:bookmarkEnd'] !== undefined || node['w:r'] !== undefined && asXmlNodes(node['w:r']).every(child => child['w:rPr'] !== undefined);

const MARK = /^_Md[A-Za-z]+\d*_(\d+)$/;
/** `siblings` with the marks at one place in the order export wrote them,
 *  which each has the number of, and after the end of a comment there, which
 *  LibreOffice puts them before, but for a paragraph's own */
function withMarksInOrder(siblings: XmlNode[]): XmlNode[] {
  const out: XmlNode[] = [];
  let marks: Array<{ name: string; number: number; start: XmlNode; end: XmlNode }> = [];
  const isCommentEnd = (node: XmlNode) => node['w:commentRangeEnd'] !== undefined || node['w:r'] !== undefined && asXmlNodes(node['w:r']).some(child => child['w:commentReference'] !== undefined);
  const write = (isFirst = (_mark: { name: string }) => true) => {
    const [first, rest] = [marks.filter(isFirst), marks.filter(mark => !isFirst(mark))];
    for (const { start, end } of first.sort((a, b) => a.number - b.number)) out.push(start, end);
    marks = rest;
  };
  const ends = new Map<string, XmlNode>();
  for (const node of siblings) if (node['w:bookmarkEnd'] !== undefined) ends.set(attributeOf(node, 'id'), node);
  const written = new Set<XmlNode>();
  for (const node of siblings) {
    const name = node['w:bookmarkStart'] === undefined ? '' : attributeOf(node, 'name'), end = MARK.test(name) ? ends.get(attributeOf(node, 'id')) : undefined;
    if (end) {
      written.add(end);
      marks.push({ name, number: Number(MARK.exec(name)![1]), start: node, end });
    } else if (written.has(node)) continue;
    else {
      if (isCommentEnd(node)) write(mark => /^_Md(?:Layout|Row|Cell)/.test(mark.name));
      else if (!holdsNothing(node)) write();
      out.push(node);
    }
  }
  write();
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

/** Puts each equation of `siblings` between two parts of one tracked change
 *  in it, as LibreOffice has none on an equation. One at the change's start
 *  or end isn't known to have been in it. */
function trackEquations(siblings: XmlNode[]): void {
  let before: { name: string; attributes: XmlNode[':@'] } | undefined, between: XmlNode[] = [];
  for (const node of siblings) {
    const name = ['w:ins', 'w:del'].find(change => node[change] !== undefined), attributes = node[':@'];
    if (name !== undefined) {
      if (before?.name === name && ['@_w:author', '@_w:date'].every(credit => before!.attributes?.[credit] === attributes?.[credit])) {
        for (const equation of between) {
          const kind = equation['m:oMath'] === undefined ? 'm:oMathPara' : 'm:oMath', held = { ...equation };
          delete equation[kind];
          equation[name] = [held];
          equation[':@'] = { ...attributes };
        }
      }
      [before, between] = [{ name, attributes }, []];
    } else if (node['m:oMath'] !== undefined || node['m:oMathPara'] !== undefined) between.push(node);
    else if (!holdsNothing(node)) before = undefined;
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

const ANY_FOLDER = 'https://paper.invalid/1/2/3/4/5/6/7/8/';
/** An address with its forms LibreOffice doesn't tell apart as one: with a /
 *  after a site alone or not, a character or its escape, and a path through
 *  . and .. */
function plainAddress(address: string): string {
  let whole = address;
  try { whole = new URL(address, ANY_FOLDER).href; } catch { /* as it is */ }
  return withoutEscapes(whole);
}
const withoutEscapes = (address: string): string => address.replace(/(?:%[\dA-Fa-f]{2})+/g, escapes => { try { return decodeURIComponent(escapes); } catch { return escapes; } });

// The most characters of a heading's #address LibreOffice keeps
const LONGEST_PLACE = 40;

/** Whether `address` is `written`, as LibreOffice can write it, which has
 *  only the start of a long #heading, and one with other letters than
 *  English's escaped twice, and a path from the disk's root from the file's
 *  folder */
export const isSameAddress = (address: string, written: string): boolean => address === written || plainAddress(address) === plainAddress(written)
  || written[0] === '#' && (address === written.slice(0, LONGEST_PLACE + 1).replace(/%[\dA-F]{2}/gi, '_') || withoutEscapes(withoutEscapes(address)) === withoutEscapes(written))
  || /^\/[^/]/.test(written) && /^(?:\.\.\/)+/.test(address) && address.replace(/^(?:\.\.\/)+/, '/') === written;

/** Whether LibreOffice writes `address` as it is. A mark says how the paper
 *  writes one it doesn't. */
export function keepsAddress(address: string): boolean {
  const [, scheme = '', rest] = /^([A-Za-z][A-Za-z\d+.-]*:)?([^]*)$/.exec(address)!;
  if (/[\s"<>[\\\]^`{|}]|%(?![2-7][\dA-F])/.test(address) || scheme !== scheme.toLowerCase()) return false;
  if (/^(?:https?|ftp):$/.test(scheme)) return /^\/\/[^/?#A-Z\u0080-\uFFFF]+\/(?!(?:[^?#]*\/)?\.{1,2}(?:[/?#]|$))/.test(rest);
  return !!scheme || rest.startsWith('#') ? !/%/.test(rest) && (!!scheme || rest.length <= LONGEST_PLACE + 1 && !/[^\x21-\x7e]/.test(rest)) : !/^\.?\/|\?|%|[^./]\/\.\.?(?:\/|$)|^\.\.?$/.test(rest);
}
