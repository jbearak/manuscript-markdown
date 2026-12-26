import { BibtexEntry } from './bibtex-parser';
import { bibliographyShown, buildItemData, citationShown, citationShownWithin, mapBibtexTypeToCSL, MAX_DOCUMENT_CITATION_TEXT, missingKeyNote, withAffixes, withNamesAsRead, type CitationCluster, type CitationShown, type CitationTextBudget, type CiteprocCitationItem, type CiteprocEngine } from './citation-engine';
import { latexToOmml, trackedLatexToOmml, CRITIC_DELETION_COMMAND, CRITIC_HIGHLIGHT_COMMAND, CRITIC_INSERTION_COMMAND, MATH_HIGHLIGHT_RPR, withEquationEscapes, withWordBackslashes } from './latex-to-omml';
import type { CriticMathPart } from './critic-math';
import { decodeHtmlCharacterReferences } from './html-entities';

// The engine's names, where export and the tests have always found them
export {
  bibliographyEntryAsShown, bibtexNameParts, buildItemData, citeprocFieldText, createCiteprocEngine, createCiteprocEngineAsync,
  createCiteprocEngineLocal, generateFallbackText, parseAuthorName, parseAuthors, renderBibliography, renderCitationText, splitAuthorString,
  type CiteprocEngine, type CiteprocItemData, type CiteprocName, type CreateEngineResult,
} from './citation-engine';


export interface CitationResult {
  xml: string;
  warning?: string;
  missingKeys?: string[];
}

export function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Escape for XML element text content — only &, <, > need escaping.
 *  Quotes do NOT need escaping in element text; using &quot; causes Word to
 *  decode them on open and set the dirty flag. */
export function escapeXmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Text as `w:t` (or `w:delText`) elements. A tab becomes the `<w:tab/>`
 *  element Word writes for it, since Word shows a tab inside `w:t` as a space. */
const RUN_CHARACTER_ELEMENTS: Array<[string, string]> = [
  ['\t', '<w:tab/>'], ['\u2011', '<w:noBreakHyphen/>'], ['\u00AD', '<w:softHyphen/>'],
];

export function textElements(text: string, tag: 'w:t' | 'w:delText' = 'w:t'): string {
  // A tab, non-breaking hyphen or optional hyphen as Word's element for it
  for (const [character, element] of RUN_CHARACTER_ELEMENTS) {
    if (text.includes(character)) return text.split(character).map(part => part ? textElements(part, tag) : '').join(element);
  }
  const escaped = escapeXmlText(text);
  const preserve = escaped.length > 0 && (escaped[0] === ' ' || escaped[escaped.length - 1] === ' ');
  return '<' + tag + (preserve ? ' xml:space="preserve"' : '') + '>' + escaped + '</' + tag + '>';
}

/** citeproc's HTML's text, as htmlToOoxmlRuns writes it, without its tags */
function stripHtmlTags(html: string): string {
  return decodeHtmlCharacterReferences(html.replace(/<[^>]+>/g, ''));
}

/** CT_RPr's children in schema order, the record of a tracked change to
 *  them last */
const RPR_ORDER = [
  'rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow',
  'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern',
  'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs',
  'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath', 'rPrChange',
];

/** CT_PPrBase's children in schema order, then those CT_PPr adds after
 *  them, the record of a tracked change to them last */
const PPR_ORDER = [
  'pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers',
  'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct',
  'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing',
  'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl',
  'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange',
];

// A comment, a CDATA section or a processing instruction, whose text may
// look like tags, or else a start, end or empty tag, its attributes in
// either quotes
const XML_TAG_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)(?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*(\/?)>/g;

/** The elements `xml` holds at its top level, whatever they hold, each
 *  with where it ends, and a comment, CDATA section or processing
 *  instruction there as one of them; or undefined where there's other text,
 *  or a tag left open, among them */
function topLevelElements(xml: string): Array<{ end: number; element: string }> | undefined {
  const elements: Array<{ end: number; element: string }> = [];
  const open: string[] = [];
  let start = 0;
  let at = 0;
  for (const match of xml.matchAll(XML_TAG_RE)) {
    const between = xml.slice(at, match.index);
    if (between.includes('<') || (open.length === 0 && !/^[ \t\r\n]*$/.test(between))) return undefined;
    const [tag, close, name, empty] = match;
    if (open.length === 0) start = match.index;
    if (name === undefined) {
      // Not markup, which goes with what holds it
    } else if (close) {
      if (empty || open.pop() !== name) return undefined;
    } else if (!empty) {
      open.push(name);
    }
    at = match.index + tag.length;
    if (open.length === 0) elements.push({ end: at, element: xml.slice(start, at) });
  }
  return open.length === 0 && /^[ \t\r\n]*$/.test(xml.slice(at)) ? elements : undefined;
}

/**
 * Properties' elements, `children`, in the schema order `order` gives them,
 * so ones composed from several sources don't make Word reorder them on open
 * and mark the document modified. An element may hold others, as a tracked
 * change's record does, and goes with the whitespace before it, so each
 * keeps its line where Word wrote them on lines of their own. One the order
 * doesn't know, as one of another namespace, stays in its place, and the
 * others go in order around it, as does a comment, a CDATA section or a
 * processing instruction among them, which Word doesn't write there. Text
 * among them leaves them as they were, and so do elements in order already.
 */
function inSchemaOrder(children: string, order: readonly string[]): string {
  const elements = topLevelElements(children);
  if (elements === undefined) return children;
  const rank = (element: string) => order.indexOf(/^<w:([A-Za-z]+)[\s/>]/.exec(element)?.[1] ?? '');
  // Each element with the whitespace before it
  const units = elements.map(({ end, element }, index) => ({ xml: children.slice(index === 0 ? 0 : elements[index - 1].end, end), rank: rank(element) }));
  const ordered = units.filter(unit => unit.rank >= 0).sort((a, b) => a.rank - b.rank);
  let next = 0;
  return units.map(unit => unit.rank >= 0 ? ordered[next++].xml : unit.xml).join('') + children.slice(elements.length > 0 ? elements[elements.length - 1].end : 0);
}

/** Run properties in schema order (see inSchemaOrder), as ones composed of a
 *  citation's style, a highlight, a table's font or what a template's style
 *  has */
export function orderRPr(children: string): string {
  return inSchemaOrder(children, RPR_ORDER);
}

/** Paragraph properties in schema order (see inSchemaOrder), as a template
 *  style's with what export adds to them */
export function orderPPr(children: string): string {
  return inSchemaOrder(children, PPR_ORDER);
}

/** The formatting citeproc's HTML sets, as htmlToOoxmlRuns writes it */
interface HtmlRunFormat {
  italic?: boolean;
  bold?: boolean;
  underline?: boolean;
  smallCaps?: boolean;
  vertAlign?: 'superscript' | 'subscript' | 'baseline';
}

// The elements citeproc writes for formatting (CSL.Output.Formats.html):
// <em> is oblique, and the rest it writes as a span's style
const HTML_ELEMENT_FORMATS: Readonly<Record<string, HtmlRunFormat>> = {
  i: { italic: true }, em: { italic: true }, b: { bold: true },
  sup: { vertAlign: 'superscript' }, sub: { vertAlign: 'subscript' },
};

/** What a span's style sets: a declaration citeproc writes, as
 *  `font-style:normal;`, which turns off the italic of an element around
 *  it, or `baseline` alone, which it writes for vertical-align="baseline" */
function spanFormat(attrs: string): HtmlRunFormat {
  const format: HtmlRunFormat = {};
  const style = /\bstyle\s*=\s*"([^"]*)"/i.exec(attrs);
  for (const declaration of (style?.[1] ?? '').split(';')) {
    const [property, value = ''] = declaration.split(':').map(part => part.trim().toLowerCase());
    if (property === 'baseline' && !value) format.vertAlign = 'baseline';
    else if (property === 'font-style') format.italic = value === 'italic' || value === 'oblique';
    else if (property === 'font-weight') format.bold = value === 'bold';
    else if (property === 'font-variant') format.smallCaps = value === 'small-caps';
    else if (property === 'text-decoration') format.underline = value === 'underline';
  }
  return format;
}

/**
 * Convert citeproc HTML output (e.g. `<i>1</i>`) to OOXML runs with
 * proper formatting: that of `<i>`, `<em>`, `<b>`, `<sup>`, `<sub>`, and a
 * `<span>`'s style, small caps, underline, and the `:normal`, `none` and
 * `baseline` ones, each of which turns off for what it holds what an
 * element around it turned on, as in an italic title within an italic one,
 * and `<br>`, as Word's line break.
 */
export function htmlToOoxmlRuns(html: string, extraRPr?: string): string {
  const runs: { text: string; format: HtmlRunFormat; lineBreak?: true }[] = [];
  // The elements open, each with what it sets, the inner over the outer
  const open: { name: string; format: HtmlRunFormat }[] = [];
  const format = (): HtmlRunFormat => {
    const merged: HtmlRunFormat = {};
    for (const element of open) Object.assign(merged, element.format);
    return merged;
  };

  let pos = 0;
  let currentText = '';

  while (pos < html.length) {
    if (html[pos] === '<') {
      if (currentText) {
        runs.push({ text: currentText, format: format() });
        currentText = '';
      }

      const tagEnd = html.indexOf('>', pos);
      if (tagEnd === -1) {
        currentText += html.slice(pos);
        break;
      }

      const tag = /^(\/?)([A-Za-z][\w-]*)([\s\S]*)$/.exec(html.slice(pos + 1, tagEnd).trim());
      if (tag) {
        const name = tag[2].toLowerCase();
        // A line break, an element with no end, which sets nothing
        if (name === 'br' && !tag[1] && /^\s*\/?$/.test(tag[3])) {
          runs.push({ text: '', format: {}, lineBreak: true });
        } else if (tag[1]) {
          // The end of the last element of that name, and of any left open in it
          const at = open.map(element => element.name).lastIndexOf(name);
          if (at >= 0) open.length = at;
        } else if (!tag[3].endsWith('/')) {
          open.push({ name, format: name === 'span' ? spanFormat(tag[3]) : HTML_ELEMENT_FORMATS[name] ?? {} });
        }
      }

      pos = tagEnd + 1;
    } else {
      currentText += html[pos];
      pos++;
    }
  }

  if (currentText) {
    runs.push({ text: currentText, format: format() });
  }

  return runs.map(({ text, format: run, lineBreak }) => {
    if (lineBreak) return '<w:r><w:br/></w:r>';
    const rPr: string[] = [];
    if (run.italic) rPr.push('<w:i/>');
    if (run.bold) rPr.push('<w:b/>');
    if (run.underline) rPr.push('<w:u w:val="single"/>');
    if (run.vertAlign === 'superscript' || run.vertAlign === 'subscript') rPr.push('<w:vertAlign w:val="' + run.vertAlign + '"/>');
    if (run.smallCaps) rPr.push('<w:smallCaps/>');
    if (extraRPr) rPr.push(extraRPr);

    const rPrXml = rPr.length > 0 ? '<w:rPr>' + orderRPr(rPr.join('')) + '</w:rPr>' : '';
    // Each character reference read once, as the browser reads citeproc's
    // HTML, so the &#38;lt; it writes for a title's &lt; is that text, not <
    return '<w:r>' + rPrXml + textElements(decodeHtmlCharacterReferences(text)) + '</w:r>';
  }).join('');
}

/**
 * Generate OOXML paragraphs for missing citation keys, to appear after the bibliography.
 * A key's line ends are spaces, as Word shows them, so each paragraph is one
 * line, which export finds to strip (see MISSING_KEY_LINE).
 */
export function generateMissingKeysXml(missingKeys: string[]): string {
  // With no xml:space, which the text, starting and ending with no space,
  // needs none of, and Word strips (dirty-flag invariant #1)
  return missingKeys.map(key => '<w:p><w:r><w:t>' + escapeXml(missingKeyNote(key)) + '</w:t></w:r></w:p>').join('');
}

/**
 * Generate a random 8-character alphanumeric citation ID.
 * Zotero requires each citation in the document to carry a unique random ID
 * so it can track and update individual citations during "Add/Edit Citation"
 * round-trips.  A deterministic ID (e.g. hash of keys) would collide when the
 * same source is cited more than once.
 */
export function generateCitationId(usedIds?: Set<string>): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (;;) {
    let id = '';
    for (let i = 0; i < 8; i++) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
    if (!usedIds || !usedIds.has(id)) {
      usedIds?.add(id);
      return id;
    }
  }
}

/** The most characters of item data all of an export's citation fields
 *  write past each entry's first. Each field holds its entries' whole item
 *  data, for Zotero, so one long entry (a .bib may be 64 MB) cited thousands
 *  of times would write gigabytes. Past it a field holds an entry it has
 *  written before as its key and type alone, which import reads back from
 *  the fields with all of it (see citedItems in converter.ts) */
export const MAX_CITATION_ITEM_DATA = 32_000_000;

/** What an export's citation fields have written of item data: each key's
 *  size, which is written in full once, and the characters left for
 *  repeats. `trimmed` once a field held an entry as its key alone */
export interface CitationItemDataBudget {
  sizes: Map<string, number>;
  left: number;
  trimmed?: boolean;
  warned?: boolean;
}

/** The warning of an export whose citation fields hold some entries by key */
export const CITATION_ITEM_DATA_WARNING = 'The document cites its entries so often that later citations hold only their keys for Zotero, as the full data would take more than ' + (MAX_CITATION_ITEM_DATA / 1_000_000) + ' million characters';

export function citationItemDataBudget(): CitationItemDataBudget {
  return { sizes: new Map(), left: MAX_CITATION_ITEM_DATA };
}

function buildCitationFieldCode(
  { fieldKeys: keys, fieldModifiers }: CitationShown,
  entries: Map<string, BibtexEntry>,
  visibleText: string,
  usedCitationIds?: Set<string>,
  itemIdMap?: Map<string, string | number>,
  extraRPr?: string,
  itemDataBudget?: CitationItemDataBudget
): string {
  const citationItems: CiteprocCitationItem[] = [];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const entry = entries.get(key);
    if (!entry) continue;
    // An entry written in full before, past what's left of the budget, as
    // its key and type alone, not built again (see MAX_CITATION_ITEM_DATA)
    const size = itemDataBudget?.sizes.get(key);
    const trim = size !== undefined && size > itemDataBudget!.left;
    // As citeproc gets it here, for Zotero's, where it refreshes the field
    const itemData = trim ? { type: mapBibtexTypeToCSL(entry.type) } : withNamesAsRead(buildItemData(entry));
    itemData['citation-key'] = key;        // preserve citekey for round-trip

    // Defect 4: assign stable id via itemIdMap
    // Non-Zotero entries use the citation key string as the ID so it
    // cannot collide with any Zotero library item (Zotero uses numeric
    // IDs internally). Zotero-linked entries keep sequential numeric IDs
    // since Zotero resolves them by URI, not numeric ID.
    if (itemIdMap) {
      let itemId = itemIdMap.get(key);
      if (itemId === undefined) {
        if (entry.zoteroUri) {
          itemId = itemIdMap.size + 1;
        } else {
          itemId = key;
        }
        itemIdMap.set(key, itemId);
      }
      itemData.id = itemId;
    }

    if (itemDataBudget) {
      if (size === undefined) itemDataBudget.sizes.set(key, JSON.stringify(itemData).length);
      else if (trim) itemDataBudget.trimmed = true;
      else itemDataBudget.left -= size;
    }

    const citationItem: CiteprocCitationItem = { id: itemData.id, itemData };
    if (entry.zoteroUri) {
      citationItem.uris = [entry.zoteroUri];
    } else {
      // Invariant: non-Zotero entries still need a synthetic uris array
      // so Zotero's loadItemData() path doesn't crash on uris.length. Use the
      // embedded/local URI shape to force graceful fallback to embedded itemData.
      citationItem.uris = ['http://zotero.org/users/local/embedded/items/' + key];
    }
    citationItems.push(withAffixes(citationItem, fieldModifiers?.[i]));
  }

  // Defect 3: key ordering — citationID, properties, citationItems, schema
  const cslCitation = {
    citationID: generateCitationId(usedCitationIds),                    // Defect 1
    properties: {
      formattedCitation: visibleText,                                   // Defect 2
      plainCitation: stripHtmlTags(visibleText),                        // Defect 2
      noteIndex: 0,
      // Zotero's "Keep Sources Sorted" off, matching renderCitationText
      ...(citationItems.some(item => item.prefix) ? { unsorted: true } : {}),
    },
    citationItems,
    schema: 'https://github.com/citation-style-language/schema/raw/master/csl-citation.json',
  };
  const json = JSON.stringify(cslCitation);

  return '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve"> ADDIN ZOTERO_ITEM CSL_CITATION ' + escapeXml(json) + ' </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    htmlToOoxmlRuns(visibleText, extraRPr) +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
}

/** A citation's XML: a field for the keys the bibliography has, with
 *  `extraRPr`, and its text for those it hasn't, with `textRPr`, the whole
 *  rPr of the formatting around it, which Word shows on text as on any
 *  other, and import reads back. What it shows is the engine's (see
 *  citationShown), as the preview shows it. */
export function generateCitation(
  run: CitationCluster,
  entries: Map<string, BibtexEntry>,
  citeprocEngine?: CiteprocEngine,
  usedCitationIds?: Set<string>,
  itemIdMap?: Map<string, string | number>,
  extraRPr?: string,
  textRPr?: string,
  itemDataBudget?: CitationItemDataBudget,
  textBudget?: CitationTextBudget
): CitationResult {
  const rPrOpen = textRPr ?? (extraRPr ? '<w:rPr>' + extraRPr + '</w:rPr>' : '');
  const engineShown = citationShown(run, entries, citeprocEngine, textBudget?.left === 0);
  const shown = textBudget ? citationShownWithin(engineShown, textBudget) : engineShown;
  // A field for the keys the bibliography has (works for both Zotero and non-Zotero entries)
  let xml = shown.fieldHtml === undefined ? ''
    : buildCitationFieldCode(shown, entries, shown.fieldHtml, usedCitationIds, itemIdMap, extraRPr, itemDataBudget);
  // The items it hasn't as text, as written, after a space where a field is before them
  if (shown.missingText !== undefined) {
    if (xml) xml += '<w:r>' + rPrOpen + '<w:t xml:space="preserve"> </w:t></w:r>';
    xml += '<w:r>' + rPrOpen + textElements(shown.missingText) + '</w:r>';
  }
  if (shown.missingKeys.length === 0) return { xml };
  return { xml, warning: shown.warning, missingKeys: shown.missingKeys };
}

/** The properties of a paragraph Word shows nothing of: no space, and a
 *  hidden mark, as of a paragraph of HTML comments alone (see generateParagraph) */
export const HIDDEN_PARAGRAPH_PPR = '<w:pPr><w:spacing w:after="0" w:line="1" w:lineRule="exact"/><w:rPr><w:vanish/><w:color w:val="FFFFFF"/></w:rPr></w:pPr>';

/**
 * Generate OOXML for a ZOTERO_BIBL field code with rendered bibliography.
 * Without an engine, the field is empty, and marks the bibliography's place.
 * `styleSpaceBefore` is false only where the style of a paragraph with no
 * pStyle is known to give it no space before, as the Normal of the styles
 * export writes.
 */
export function generateBibliographyXml(
  citeprocEngine: CiteprocEngine | undefined,
  biblData?: { uncited?: unknown[]; omitted?: unknown[]; custom?: unknown[] },
  hangingIndent?: boolean,
  styleSpaceBefore = true,
  warnings?: string[],
): string {
  const biblPayload = JSON.stringify({
    uncited: biblData?.uncited || [],
    omitted: biblData?.omitted || [],
    custom: biblData?.custom || [],
  });

  // Its entries as the engine shows them, as the preview shows them
  let bibParagraphs = '';
  const bibPPr = hangingIndent !== false ? '<w:pPr><w:pStyle w:val="Bibliography"/></w:pPr>' : '';
  const omitted = (entries: number) => warnings?.push('The bibliography would show more than ' + (MAX_DOCUMENT_CITATION_TEXT / 1_000_000) + ' million characters, so its last ' + entries + ' entries are left out');
  for (const entry of bibliographyShown(citeprocEngine, omitted) ?? []) {
    bibParagraphs += '<w:p>' + bibPPr + htmlToOoxmlRuns(entry.html) + '</w:p>';
  }

  // Wrap in field code.
  // Field-begin and field-end wrapper paragraphs use single spacing with zero
  // before/after to prevent them from rendering as visible blank lines when the
  // document uses non-single line spacing (the instrText is hidden in normal
  // view but the paragraph break still occupies vertical space). The zero
  // before is w:before="0" only where their style may give them space
  // before, as a template's may. Where it gives none, the zero only repeats
  // it, and Word strips it (dirty-flag invariant #5).
  const fieldPPr = '<w:pPr><w:spacing' + (styleSpaceBefore ? ' w:before="0"' : '') + ' w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>';
  const fieldStart = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve"> ADDIN ZOTERO_BIBL ' + escapeXml(biblPayload) + ' CSL_BIBLIOGRAPHY </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const fieldEnd = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  // With no entries, the field is one hidden paragraph, which Word shows
  // nothing of, and Zotero's Refresh ignores, as it does any empty bibliography
  if (!bibParagraphs) return '<w:p>' + HIDDEN_PARAGRAPH_PPR + fieldStart + fieldEnd + '</w:p>';
  return '<w:p>' + fieldPPr + fieldStart + '</w:p>' +
    bibParagraphs +
    '<w:p>' + fieldPPr + fieldEnd + '</w:p>';
}

/**
 * The OMML for an equation. Each LaTeX command or environment with no OMML
 * form adds a warning to `warnings`; the converter drops duplicate warnings.
 * In `display` math a \tag is Word's equation number.
 */
function equationOmml(latex: string, warnings?: string[], display = false, numberBlank = false): string {
  return latexToOmml(latex, unknownCommandWarning(warnings), display, numberBlank);
}

function unknownCommandWarning(warnings?: string[]): ((command: string) => void) | undefined {
  return warnings && (command => warnings.push(
    'Equation uses unsupported LaTeX "' + command + '"; Word shows it as literal text.',
  ));
}

const LATEX_OPENER: Record<string, string> = { '}': '{', '\\right': '\\left', '\\end': '\\begin' };
// What can open or close a structure, plus escapes and % comments, which can't
const LATEX_STRUCTURE_RE = /\\(?:left|right|begin|end)(?![a-zA-Z])|\\.|%[^\n]*|[{}]/g;

/** The private commands of trackedEquationLatex, as a user might also write them */
const PRIVATE_COMMAND_RE = /\\mmCritic(?:Ins|Del|Hl)(?![A-Za-z])/;

/** Whether `latex` closes every unescaped brace, \left and \begin it opens, in order, and opens every one it closes. */
function latexSelfContained(latex: string): boolean {
  const open: string[] = [];
  for (const [token] of latex.matchAll(LATEX_STRUCTURE_RE)) {
    if (token.startsWith('%')) continue;
    if (token === '{' || token === '\\left' || token === '\\begin') open.push(token);
    else if (LATEX_OPENER[token] !== undefined && open.pop() !== LATEX_OPENER[token]) return false;
  }
  return open.length === 0;
}

/** Whether `latex` holds a % comment, which export writes as a hidden run */
export function holdsLatexComment(latex: string): boolean {
  for (const [token] of latex.matchAll(LATEX_STRUCTURE_RE)) if (token.startsWith('%')) return true;
  return false;
}

/** Whether `latex` ends in a % comment, which would take in what follows it. */
function endsInComment(latex: string): boolean {
  let last: RegExpMatchArray | undefined;
  for (const match of latex.matchAll(LATEX_STRUCTURE_RE)) last = match;
  return !!last && last[0].startsWith('%') && last.index! + last[0].length === latex.length;
}

/**
 * An equation with CriticMarkup inside as LaTeX in which each tracked or
 * highlighted span is a private command (CRITIC_INSERTION_COMMAND,
 * CRITIC_DELETION_COMMAND, CRITIC_HIGHLIGHT_COMMAND), so it parses as one
 * expression and a change or highlight inside a fraction or script stays in
 * it. With `untracked`, each span is a plain group instead, which shows every
 * part where it belongs. Undefined when a span opens a brace, \left or \begin
 * it doesn't close or closes one it doesn't open, as in {++a}{b++} or
 * {++\left(++}x\right), which no single expression can hold, or when the
 * LaTeX already uses the private commands' names.
 */
export function trackedEquationLatex(parts: CriticMathPart[], untracked = false, changes?: Map<number, CriticMathPart>): string | undefined {
  const contents = parts.flatMap(part => part.type === 'substitution' ? [part.oldContent, part.newContent] : [part.content]);
  if (contents.some(content => PRIVATE_COMMAND_RE.test(content))) return undefined;
  // A newline ends a comment that would otherwise take the closing brace
  const tracked = (command: string, latex: string) => latexSelfContained(latex)
    ? (untracked ? '' : command) + '{' + latex + (endsInComment(latex) ? '\n' : '') + '}'
    : undefined;
  let latex = '';
  // Whether it ends in a comment, which only its last piece can, as a line end
  // goes after one that does, so none is read again
  let inComment = false;
  for (const part of parts) {
    let piece: string | undefined;
    if (part.type === 'math') piece = part.content;
    else if (part.type === 'addition') piece = tracked(CRITIC_INSERTION_COMMAND, part.content);
    else if (part.type === 'deletion') piece = tracked(CRITIC_DELETION_COMMAND, part.content);
    else if (part.type === 'highlight') piece = tracked(CRITIC_HIGHLIGHT_COMMAND, part.content);
    else if (part.type === 'substitution') {
      const oldLatex = tracked(CRITIC_DELETION_COMMAND, part.oldContent);
      const newLatex = tracked(CRITIC_INSERTION_COMMAND, part.newContent);
      piece = oldLatex !== undefined && newLatex !== undefined ? oldLatex + newLatex : undefined;
    }
    if (piece === undefined) return undefined;
    if (inComment) latex += '\n';
    // Match the private command by source position. A change with no
    // visible math generates no run, so counting output runs loses sync.
    if (changes && part.metadata) {
      changes.set(latex.length, part);
      if (part.type === 'substitution') changes.set(latex.length + piece.indexOf(CRITIC_INSERTION_COMMAND), part);
    }
    latex += piece;
    inComment = endsInComment(piece);
  }
  return latex;
}

/** The LaTeX of an equation with CriticMarkup inside once every change is
 *  accepted, or rejected. */
function equationViewLatex(parts: CriticMathPart[], accepted: boolean): string {
  let latex = '';
  // The end of it, for a command that goes on from one piece to the next,
  // whether a backslash there escapes what comes next, and whether it ends in a
  // comment, which only its last piece can, as a line end goes after one that
  // does. So none of it is read again
  let tail = '', escapes = false, inComment = false;
  for (const part of parts) {
    const piece = part.type === 'math' || part.type === 'highlight' ? part.content
      : part.type === 'substitution' ? (accepted ? part.newContent : part.oldContent)
        : part.type === (accepted ? 'addition' : 'deletion') ? part.content : '';
    // A newline ends a comment that would otherwise take what follows, and {}
    // a command that would otherwise run into a letter, as in {++\alpha++}x
    if (!piece) continue;
    const apart = inComment ? '\n' : /\\[A-Za-z]+$/.test(tail) && /^[A-Za-z]/.test(piece) ? '{}' : '';
    latex += apart + piece;
    if (apart) escapes = false;
    inComment = endsInComment((escapes ? '\\' : '') + piece);
    let end = piece.length;
    while (end > 0 && piece[end - 1] === '\\') end--;
    escapes = (piece.length - end) % 2 === 1 ? end > 0 || !escapes : end === 0 && escapes;
    tail = (tail + apart + piece).slice(-99);
  }
  return latex;
}

/** The OMML of one view of an equation (see equationViewLatex). LaTeX that's
 *  only whitespace, as {++ ++} accepted is, is a run of it, where equationOmml
 *  gives nothing, as for an empty equation. Word keeps it with
 *  xml:space="preserve", which a space such as an em space doesn't need. */
function equationViewOmml(latex: string, warnings?: string[], numbered = false, numberBlank = false): string {
  if (!latex || latex.trim()) return equationOmml(latex, warnings, numbered, numberBlank);
  return '<m:r>' + (/^[ \t\r\n]+$/.test(latex) ? '<m:t xml:space="preserve">' : '<m:t>') + latex + '</m:t></m:r>';
}

/** `omml` with adjacent runs of the same properties joined, which Word shows
 *  the same way as one run, and without empty runs, which Word shows as
 *  nothing, as \text{} writes one where a change fills it. */
function joinedRuns(omml: string): string {
  const pair = /<m:r>((?:<m:rPr>(?:(?!<\/m:rPr>)[\s\S])*<\/m:rPr>)?)<m:t>([^<]*)<\/m:t><\/m:r><m:r>\1<m:t>/g;
  let joined = omml.replace(/ xml:space="preserve"/g, '').replace(/<m:r>(?:<m:rPr>(?:(?!<\/m:rPr>)[\s\S])*<\/m:rPr>)?<m:t><\/m:t><\/m:r>/g, '');
  for (let previous = ''; joined !== previous;) {
    previous = joined;
    joined = joined.replace(pair, (_match, props: string, text: string) => '<m:r>' + props + '<m:t>' + text);
  }
  return joined;
}

/**
 * Whether tracking the changes in `latex` (see trackedEquationLatex) in place
 * gives what Accept All and Reject All should: the equation with every change
 * accepted, and rejected. Word tracks runs, so a span that holds syntax
 * rather than math doesn't, as in a{++&++}b in a matrix, x{++^2++},
 * \sum{++\limits++} or {++\frac++}{1}{2}.
 *
 * A change that is all of a row before its \tag, as in {--E--} \tag{1},
 * leaves the row of that view showing nothing, whose number export drops,
 * as of an equation of a \tag alone. In place, Word holds the number out of
 * the change, in the row, which import reads back as the \tag after the
 * change, and the view keeps it, as LaTeX shows the tag of an empty row. So
 * the view may have the number there too (see numberBlank in latexToOmml).
 * Without that, the equation was recorded as replaced, its number in the
 * deleted one, and import wrote the \tag in the deletion, which export then
 * dropped.
 */
function tracksInPlace(latex: string, parts: CriticMathPart[], numbered: boolean): boolean {
  // Each \backslash as Word's \ in the equation and its views alike. A view
  // could write one as text where the equation writes Word's \, as before
  // an insertion's content, which follows it in the accepted view, where the
  // insertion follows it in the equation (see literalBackslashes in
  // latex-to-omml.ts)
  return withWordBackslashes(() => {
    const omml = trackedLatexToOmml(latex, (element, content) => '<' + element + '>' + content + '</' + element + '>', undefined, numbered)
      .split(MATH_HIGHLIGHT_RPR).join('');
    const view = (accepted: boolean) => {
      const [keep, drop] = accepted ? ['w:ins', 'w:del'] : ['w:del', 'w:ins'];
      return omml.replace(new RegExp('<' + drop + '>[\\s\\S]*?</' + drop + '>', 'g'), '').replace(new RegExp('</?' + keep + '>', 'g'), '');
    };
    return [true, false].every(accepted => {
      const tracked = joinedRuns(view(accepted));
      const viewLatex = equationViewLatex(parts, accepted);
      return tracked === joinedRuns(equationViewOmml(viewLatex, undefined, numbered))
        || numbered && tracked === joinedRuns(equationViewOmml(viewLatex, undefined, true, true));
    });
  });
}

type TrackMathPart = (element: 'w:ins' | 'w:del', omml: string, part?: CriticMathPart) => string;

/**
 * An equation with CriticMarkup inside, as Word records an edit to an
 * equation: one m:oMath with each changed part in w:ins or w:del. `track`
 * wraps a part's OMML in the revision element. When the changes can't be
 * tracked in place (see tracksInPlace), the equation is recorded as
 * replaced, as Word records an edit that changes a structure: the deleted
 * equation is what Reject All leaves, and the inserted one what Accept All
 * leaves.
 */
export function generateTrackedMathXml(parts: CriticMathPart[], track: TrackMathPart, warnings?: string[], display = false): string {
  // Its \{, \}, \_, \# and \& export as written, or not, alike in each view
  // and in the equation Word holds (see escapesAsText in latex-to-omml.ts)
  const views = [true, false].map(accepted => equationViewLatex(parts, accepted));
  const numbered = display && tagsNumbered(parts);
  return withEquationEscapes(views, () => trackedMathXml(parts, track, warnings, display, numbered), numbered);
}

/**
 * Whether display math with CriticMarkup inside numbers its rows by their
 * \tag. A \tag in CriticMarkup, or with CriticMarkup in it, is dropped, as
 * before: Word's number is the end of a row, which an edit in it can't add
 * or remove.
 */
function tagsNumbered(parts: CriticMathPart[]): boolean {
  const tags = (accepted: boolean) => (equationViewLatex(parts, accepted).match(/\\tag(?![A-Za-z])\*?\s*\{[^{}]*\}/g) ?? []).join();
  return tags(true) === tags(false) &&
    !parts.some(part => part.type !== 'math' && /\\tag(?![A-Za-z])/.test(part.type === 'substitution' ? part.oldContent + part.newContent : part.content));
}

function trackedMathXml(parts: CriticMathPart[], track: TrackMathPart, warnings: string[] | undefined, display: boolean, numbered: boolean): string {
  if (display) {
    parts = parts.map((part, k) => part.type === 'math' ? { ...part, content: withinFences(part.content, k === 0, k === parts.length - 1) } : part);
  }
  const equation = (omml: string) => display ? '<m:oMathPara><m:oMath>' + omml + '</m:oMath></m:oMathPara>' : '<m:oMath>' + omml + '</m:oMath>';
  const changes = new Map<number, CriticMathPart>();
  const latex = trackedEquationLatex(parts, false, changes);
  if (latex !== undefined && tracksInPlace(latex, parts, numbered)) {
    const wrap = (element: 'w:ins' | 'w:del', content: string, pos: number) => track(element, content, changes.get(pos));
    return equation(trackedLatexToOmml(latex, wrap, unknownCommandWarning(warnings), numbered, !display));
  }
  // An equation with highlights and no change in it is the equation, without
  // a highlight that holds syntax rather than math, as x{==^2==}
  if (parts.every(part => part.type === 'math' || part.type === 'highlight')) {
    return equation(equationViewOmml(equationViewLatex(parts, true), warnings, numbered));
  }
  // A whole-equation replacement has only one revision per side. Never
  // assign a contributor's details to another change or a plain span.
  let mixed = false;
  const view = (accepted: boolean) => {
    const omml = equationViewOmml(equationViewLatex(parts, accepted), warnings, numbered);
    if (!omml) return '';
    const side = parts.filter(p => p.type === 'substitution' || p.type === (accepted ? 'addition' : 'deletion'));
    const first = side[0];
    const same = side.every(p => p.metadata?.author === first.metadata?.author && p.metadata?.date === first.metadata?.date);
    if (!same) mixed = true;
    return track(accepted ? 'w:ins' : 'w:del', omml, same ? first : undefined);
  };
  const result = equation(view(false) + view(true));
  if (mixed) warnings?.push('Word needs a whole-equation replacement for this edit. Changes with different revision details on the same side use the export author and no date.');
  return result;
}

/**
 * A display equation's LaTeX without the line ends its fences give it on
 * lines of their own: the one after the opening fence and the one before
 * the closing fence. Export would write each as a run of a line feed alone
 * at the equation's edge, which Word never writes, and import writes the
 * fences on lines of their own again. A comment on the last line keeps its
 * line end, which its hidden run holds wherever it is. Line ends between
 * rows are the source's and stay. `first` and `last` say which fences a
 * part of a tracked equation (see generateTrackedMathXml) is next to.
 */
function withinFences(latex: string, first = true, last = true): string {
  const inner = first ? latex.replace(/^[ \t]*\n/, '') : latex;
  if (!last) return inner;
  const trimmed = inner.replace(/\n[ \t]*$/, '');
  return endsInComment(trimmed) ? trimmed + '\n' : trimmed;
}

/** Generate an equation, warning as equationOmml does. */
export function generateMathXml(latex: string, display: boolean, warnings?: string[]): string {
  const omml = equationOmml(display ? withinFences(latex) : latex, warnings, display);

  if (display) {
    return '<m:oMathPara><m:oMath>' + omml + '</m:oMath></m:oMathPara>';
  } else {
    return '<m:oMath>' + omml + '</m:oMath>';
  }
}
