// The citation engine: what a citation and the bibliography show, as both
// the preview and Word export show them. It reads the .bib file's entries
// into citeproc's data, finds and loads the CSL style, renders each
// citation's cluster and the bibliography as HTML, and decides which keys
// are missing. Export wraps its HTML in OOXML (md-to-docx-citations.ts), the
// preview in HTML (preview/manuscript-markdown-plugin.ts); neither decides
// what a citation shows on its own. Keep it free of vscode and of OOXML.

import { bareDoi, bareUrl, BibtexEntry, bibtexGroupsAsText, bibtexNamesWithTildesAs, bibtexTexAsText, parseBibtex, splitAuthorString, tiesAsSpaces } from './bibtex-parser';
import { cslDownloadName, isCslAvailable, loadStyle, loadStyleAsync, loadLocale, resolveCslCachePath, styleFileRevision } from './csl-loader';
import { existsSync } from 'fs';
import { isAbsolute, join, resolve } from 'path';
import type { CitationModifiers } from './citation-syntax';
import { readCitationLocator } from './citation-locator';
import { isForeignNetworkPath } from './network-path';

/** Text as HTML text: &, < and > as references */
export function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface CiteprocName {
  family?: string;
  given?: string;
  literal?: string;
  // BibTeX's von part, as pandoc reads it, which a style shows with the
  // given name where it inverts a name, as apa's Beethoven, L. van
  'dropping-particle'?: string;
  // BibTeX's Jr part
  suffix?: string;
  // Set where the reader read a particle or a suffix (see withNamesAsRead)
  'static-particles'?: boolean;
}

export interface CiteprocItemData {
  id?: string | number;
  type: string;
  genre?: string;
  title?: string;
  author?: CiteprocName[];
  editor?: CiteprocName[];
  issued?: { 'date-parts': number[][] };
  accessed?: { 'date-parts': number[][] };
  'container-title'?: string;
  'container-title-short'?: string;
  volume?: string;
  page?: string;
  DOI?: string;
  publisher?: string;
  'publisher-place'?: string;
  URL?: string;
  ISBN?: string;
  ISSN?: string;
  issue?: string;
  edition?: string;
  abstract?: string;
  note?: string;
  'collection-title'?: string;
  status?: string;
  'citation-key'?: string;
  'x-institution'?: string;
}

export interface CiteprocCitationItem {
  id?: string | number;
  locator?: string;
  label?: string;
  'suppress-author'?: boolean;
  prefix?: string;
  suffix?: string;
  itemData?: CiteprocItemData;
  uris?: string[];
}

interface CiteprocBibliographyMeta {
  bibstart?: string;
  bibend?: string;
  /** Each entry's item IDs, in the entries' order */
  entry_ids?: Array<Array<string | number>>;
}

/** citeproc's engine. What one of ours shows (see buildEngine) depends only
 *  on the keys registered, in their order, not on what it showed or had
 *  registered before, so each host shows the same whatever it makes first. */
export interface CiteprocEngine {
  makeCitationCluster(items: CiteprocCitationItem[]): string;
  makeBibliography(): [CiteprocBibliographyMeta, string[]] | false | null;
  updateItems(ids: string[]): unknown;
  /** Registration itself renders citations for disambiguation. */
  registrationRefused?: boolean;
  /** citeproc-js internal: the style's in-cluster sort keys. makeCitationCluster
   *  sorts whenever these are non-empty; it has no "unsorted" option. */
  citation_sort?: { tokens: unknown[] };
}

/** citeproc's record of the people of one family name: the items that name
 *  them, by their initials, then by their given names */
interface MetName {
  count: number;
  items: string[];
  ikey: Record<string, { count: number; items: string[]; skey: Record<string, { items: string[] }> }>;
}

type MetPerson = CiteprocName & { 'non-dropping-particle'?: string };

/** The names citeproc has met (CSL.Registry.NameReg), by which it tells
 *  people of one family name apart, and each item's */
interface NameRegister {
  namereg: Record<string, MetName>;
  nameind: Record<string, unknown>;
  nameindpkeys: Record<string, unknown>;
  addname(itemId: string, name: MetPerson, position: number): void;
}

interface CiteprocEngineInternals extends CiteprocEngine {
  registry: { namereg: NameRegister };
  /** What turns a bracket in brackets square, in a style of notes */
  output: { checkNestedBrace?: { update(text: string): string } };
  /** Whether a work has the authors of the one before it in its citation,
   *  which some styles put another delimiter between */
  tmp: { use_cite_group_delimiter?: boolean };
}

interface CiteprocSystem {
  retrieveLocale(lang: string): string;
  retrieveItem(id: string): CiteprocItemData | undefined;
}

/** A style's element as citeproc reads it (CSL.parseXml) */
interface CslNode {
  name: string;
  attrs?: Record<string, unknown>;
  children?: unknown[];
}

/** An element's test of an item and of its citation, where it's in one */
type Test = (item: unknown, cite?: { locator?: string }) => boolean;

interface CiteprocNamespace {
  Engine: new (system: CiteprocSystem, style: string | CslNode, locale: string) => CiteprocEngineInternals;
  parseXml(xml: string): CslNode;
  /** What each attribute of a style's elements does. locator's, as in
   *  <if locator="page">, adds a test for each of its labels. */
  Attributes: { '@locator'(this: { tests?: Test[] }, state: unknown, labels: string): void };
  Util: { encodeDoiForUrl(doi: string): string };
}

/** Has `citeproc` find no locator's label where there's no locator. citeproc
 *  2.5.0 takes the label for page there, so Chicago's bibliography, which
 *  writes a volume as 4 before a page and as vol. 4 without one, lost its
 *  vol. */
function testOnlyLocatorsGiven(citeproc: CiteprocNamespace): void {
  const addTests = citeproc.Attributes['@locator'];
  citeproc.Attributes['@locator'] = function (state, labels) {
    const before = this.tests ?? [];
    this.tests = [];
    addTests.call(this, state, labels);
    this.tests = [...before, ...this.tests.map((test): Test => (item, cite) => !!cite?.locator && test(item, cite))];
  };
}

/** Has `citeproc` percent-encode a DOI in a link once. It would again where
 *  the .bib file has it so, as %253C for its %3C, which is another DOI. */
function encodeDoisOnce(citeproc: CiteprocNamespace): void {
  const encode = citeproc.Util.encodeDoiForUrl;
  citeproc.Util.encodeDoiForUrl = doi => doi.split(/(%[0-9A-Fa-f]{2})/).map((part, i) => i % 2 ? part : encode(part)).join('');
}

// citeproc, a CommonJS module exporting the CSL namespace, loaded the first
// time it's asked for rather than when the extension or language server
// starts: in the bundles it's out/citeproc.js (see esbuild.mjs). Undefined
// where it can't load, and fallback rendering is used.
let CSL: CiteprocNamespace | null | undefined;
function csl(): CiteprocNamespace | undefined {
  if (CSL === undefined) {
    try {
      CSL = require('citeproc') as CiteprocNamespace;
      testOnlyLocatorsGiven(CSL);
      encodeDoisOnce(CSL);
    } catch {
      CSL = null;
    }
  }
  return CSL ?? undefined;
}
export interface CreateEngineResult {
  engine?: CiteprocEngine;
  styleNotFound?: boolean;
  /** The style was found but no engine was built: one that isn't XML,
   *  whose macros expand past MAX_MACRO_EXPANSION, or that citeproc refused */
  styleRefused?: boolean;
}

/**
 * Create a citeproc CSL.Engine instance from BibTeX entries, a CSL style name,
 * and an optional locale.  Returns undefined if citeproc is not available or
 * the style cannot be loaded synchronously (bundled/local only).
 */
export function createCiteprocEngine(
  entries: Map<string, BibtexEntry>,
  styleName: string,
  locale?: string
): CiteprocEngine | undefined {
  if (!csl()) return undefined;

  let styleXml: string;
  try {
    styleXml = loadStyle(styleName);
  } catch {
    return undefined;
  }

  return buildEngine(entries, styleXml, locale);
}

/**
 * Try to create a citeproc engine using only bundled/local styles (no download).
 * Returns `{ engine }` on success, or `{ styleNotFound: true }` if the style
 * is not available locally.
 */
export function createCiteprocEngineLocal(
  entries: Map<string, BibtexEntry>,
  styleName: string,
  locale?: string
): CreateEngineResult {
  if (!csl()) return {};

  let styleXml: string;
  try {
    styleXml = loadStyle(styleName);
  } catch {
    return { styleNotFound: true };
  }

  const engine = buildEngine(entries, styleXml, locale);
  return engine ? { engine } : { styleRefused: true };
}

/**
 * Async version that tries to download the style if not bundled.
 * Returns `{ engine }` on success, or `{ styleNotFound: true }` if the
 * style could not be found or downloaded.
 */
export async function createCiteprocEngineAsync(
  entries: Map<string, BibtexEntry>,
  styleName: string,
  locale?: string
): Promise<CreateEngineResult> {
  if (!csl()) return {};

  let styleXml: string;
  try {
    styleXml = await loadStyleAsync(styleName);
  } catch {
    return { styleNotFound: true };
  }

  const engine = buildEngine(entries, styleXml, locale);
  return engine ? { engine } : { styleRefused: true };
}

/** An item's data as citeproc gets it, with each name the reader read a
 *  particle or a suffix in marked so citeproc doesn't read its particles
 *  again: it would take a lowercase word at the end of the given name for
 *  a dropping particle, as paul in de Smith, John paul, in place of de. A
 *  name with neither keeps citeproc's reading, which splits a family name a
 *  group kept whole, as {van Gogh}, into its particle and the rest. */
export function withNamesAsRead(item: CiteprocItemData): CiteprocItemData {
  const asRead = (names: CiteprocName[]) => names.map(name => name['dropping-particle'] || name.suffix ? { ...name, 'static-particles': true } : name);
  const read = { ...item };
  if (item.author) read.author = asRead(item.author);
  if (item.editor) read.editor = asRead(item.editor);
  return read;
}

/** Whether `name`, the last of a list, is BibTeX's `others`, which ends a
 *  list whose other names it doesn't give: the name `others` and nothing
 *  else, not {others}, which is a literal, nor van others or others, Jr. */
function isOthersName(name: CiteprocName): boolean {
  return name.family === 'others' && Object.keys(name).length === 1;
}

// A name whose dropping particle is this, and no other part, citeproc-js
// prints nothing of, and joins the names before it with the style's et-al
// term, as it joins a list it has cut short (CSL.NameOutput.prototype.
// _droppingParticle, which sets etal_spec, read by joinPersons). The
// processor's documentation doesn't give it; the tests of `and others`
// fail if an upgrade drops it.
const ET_AL_NAME: CiteprocName = { family: '', 'dropping-particle': 'et al.' };

/** `item` with a name list ending `and others` (see isOthersName) as
 *  citeproc-js prints one cut short: with the style's et-al term after the
 *  names before it. A list of `others` alone is no names. Only citeproc's
 *  copy reads it so: the copy a Zotero field holds keeps the name, as
 *  BibTeX wrote it. Not for a style that sets et-al-use-last, as APA's
 *  bibliography does (see buildEngine). */
function withOthersAsEtAl(item: CiteprocItemData): CiteprocItemData {
  const asEtAl = (names: CiteprocName[] | undefined) => {
    if (!names || names.length === 0 || !isOthersName(names[names.length - 1])) return names;
    const given = names.slice(0, -1);
    return given.length === 0 ? undefined : [...given, { ...ET_AL_NAME }];
  };
  const read = { ...item };
  for (const role of ['author', 'editor'] as const) {
    const names = asEtAl(item[role]);
    if (names) read[role] = names;
    else delete read[role];
  }
  return read;
}

/** The most elements a style may expand to with its macros (see
 *  macroExpansion): citeproc runs a macro again at each call, and before
 *  2.5.0 wrote it out in place in a sort key, so a macro that calls another
 *  twice, which calls another twice, and so on, took time doubling at each
 *  level, hours for a style of a few kilobytes, and a macro of a thousand
 *  elements called a thousand times took 10 s.
 *  The largest bundled style, Chicago's notes and bibliography, expands to
 *  some 5,000 */
const MAX_MACRO_EXPANSION = 100_000;

/** The most work citeproc's XML reader (CSL.parseXml) may do on a style's
 *  pieces, each one's length squared, in all (see readableStyleXml). The
 *  largest bundled style, Chicago's notes and bibliography, has some 7
 *  million; this many takes some 30 ms */
const MAX_STYLE_TAG_WORK = 64 * 1_048_576;

/** An attribute as citeproc finds it, whose name is an XML 1.0 name
 *  (NameStartChar, then NameChar) */
const XML_NAME_START = ':A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}';
// eslint-disable-next-line no-misleading-character-class -- XML's ranges, whose marks and joiners are each a name character of its own
const XML_NAME_ATTRIBUTE = new RegExp('^[' + XML_NAME_START + '][' + XML_NAME_START + '\\-.0-9\\u00B7\\u0300-\\u036F\\u203F\\u2040]*=', 'u');

/** `text` as citeproc's reader reads it, its line ends spaces and its
 *  comments taken out, where that reader can read it in time about linear
 *  in its length, else it throws. That reader splits a style at each `><`
 *  and reads each piece with regular expressions that take time quadratic
 *  in it: its comments' (`<!--.*?-->`), on each `<!--` with no `-->` after
 *  it; its attributes', on each tag; and, for each empty term, single or
 *  multiple form it joins with the piece after it, a copy of all the
 *  pieces. So a style of tens of kilobytes of `<!--`, one tag of 80,000
 *  characters, or 80,000 empty terms took seconds to minutes, and the most
 *  a .csl file may be read, hours. And it makes each attribute's name a
 *  regular expression, as written, so `(x+x+)+y=""` took time doubling
 *  with each x after it. */
function readableStyleXml(text: string): string {
  // As citeproc reads it (_listifyString): its line ends spaces, the
  // space between tags taken out, then its comments, here as XML ends
  // them, each at the first -->
  const joined = text.split(/\r\n|\n|\r/).join(' ').replace(/>[\t ]+</g, '><');
  let uncommented = '';
  let from = 0;
  for (let start = joined.indexOf('<!--'); start !== -1; start = joined.indexOf('<!--', from)) {
    const end = joined.indexOf('-->', start + 4);
    if (end === -1) throw new Error('Unterminated comment in CSL style');
    uncommented += joined.slice(from, start);
    from = end + 3;
  }
  uncommented += joined.slice(from);
  // Nor one its removal makes, as <!<!---->-- leaves
  if (uncommented.includes('<!--')) throw new Error('Unterminated comment in CSL style');
  // Its pieces, as citeproc splits it, each with the < and > the split took
  const pieces = uncommented.split('><');
  const piece = (i: number) => (i > 0 ? '<' : '') + pieces[i] + (i < pieces.length - 1 ? '>' : '');
  const tags: string[] = [];
  let work = 0;
  let joins = 0;
  // From the last, as citeproc joins them, so a single or multiple form
  // joins the piece after it with all that piece has joined: the length
  // of what the piece after this one became
  let after = 0;
  for (let i = pieces.length - 1; i >= 0; i--) {
    const p = piece(i);
    const withText = p.indexOf('<', 1) !== -1;
    // The tag whose attributes it reads: up to its first >, where text
    // follows it, else all of the piece but a closing tag
    const tag = withText ? p.slice(0, p.indexOf('>') + 1) : p.startsWith('</') ? '' : p;
    if (tag) tags.push(tag);
    // Charged all of what it becomes, as of one with text it reads the
    // text with another (/^.*>([^<]*)<.*$/), quadratic in it where >
    // repeats: where it joins the piece after it, the two, which then has
    // text, in place of that piece alone
    let length = p.length;
    if (!withText && !p.endsWith('/>') && i + 1 < pieces.length) {
      const stub = p.slice(0, 5);
      if (stub === '<term' ? pieces[i + 1].startsWith('/term') : stub === '<sing' || stub === '<mult') {
        joins++;
        work -= after * after;
        length += after;
      }
    }
    work += length * length;
    // And for each attribute of its tag another scan of the tag, as
    // citeproc reads each with a regular expression of its own, from the
    // tag's end, quadratic where spaces pad it there
    if (tag) {
      let attributes = 0;
      for (let at = tag.indexOf('='); at !== -1; at = tag.indexOf('=', at + 1)) attributes++;
      work += attributes * tag.length * tag.length;
    }
    after = length;
  }
  if (work > MAX_STYLE_TAG_WORK || joins * pieces.length > MAX_STYLE_TAG_WORK) throw new Error('CSL style too large to read');
  // Each attribute's name, as citeproc finds them (_getAttributes), only
  // an XML name, which it can make a regular expression of. Looked for
  // once each tag is known to be short enough to look in
  for (const tag of tags) {
    for (const attribute of tag.match(/([^'"=\t ]+)=(?:"[^"]*"|'[^']*')/g) ?? []) {
      if (!XML_NAME_ATTRIBUTE.test(attribute)) throw new Error('Attribute name CSL can\'t read: ' + attribute.slice(0, 40));
    }
  }
  return uncommented;
}

/** `styleXml` as citeproc reads a style it is given as XML text
 *  (CSL.setupXml), which the engine is then given, so what
 *  styleMacroExpansion counts is what the engine runs */
function parsedStyle(citeproc: CiteprocNamespace, styleXml: string): CslNode {
  const text = styleXml.replace(/^\s+/, '');
  // Only XML, which a .csl file is: citeproc takes JSON too, whose names
  // needn't be text
  if (!text.startsWith('<')) throw new Error('Not a CSL style');
  return citeproc.parseXml(readableStyleXml(text));
}

/** One expansion, before citeproc builds its output. Count literals and
 *  uses of each field separately so an abstract a style never prints costs
 *  nothing, and a long title costs only the items that have it. */
interface Expansion {
  elements: number;
  literal: number;
  uses: Map<string, number>;
}

function expansion(): Expansion {
  return { elements: 0, literal: 0, uses: new Map() };
}

function addExpansion(to: Expansion, from: Expansion, largest = false): void {
  const combine = (a: number, b: number) => largest ? Math.max(a, b) : a + b;
  to.elements = combine(to.elements, from.elements);
  to.literal = combine(to.literal, from.literal);
  for (const [key, count] of from.uses) to.uses.set(key, combine(to.uses.get(key) ?? 0, count));
  // Keep a chain of macros introducing new variable names from making
  // ever larger maps. CSL has fewer than this many different variables.
  if (to.uses.size > 256) throw new Error('Too many CSL variables');
}

/** The elements citeproc writes out for a style, including each macro
 *  body at each call, and the text they can print. Keep the maximum of
 *  each cost across a choose's branches, only one of which runs. */
function macroExpansion(style: CslNode) {
  const isNode = (n: unknown): n is CslNode => typeof n === 'object' && n !== null && typeof (n as CslNode).name === 'string';
  const bodies = new Map<string, CslNode>();
  const terms = new Map<string, number>();
  let longestTerm = 0, nameSeparator = 0, initials = 0;
  const nameParts = new Map<string, number>();
  const findMacros = (node: CslNode, term?: string) => {
    const attrs = node.attrs ?? {};
    if (node.name === 'term' && typeof attrs.name === 'string') term = attrs.name;
    // A name's decorations and separators can recur for every author,
    // and the string after an initial for each word of a given name.
    const length = (key: string) => typeof attrs[key] === 'string' ? attrs[key].length : 0;
    initials = Math.max(initials, length('initialize-with'));
    nameSeparator = Math.max(nameSeparator, length('name-delimiter'), length('names-delimiter'), length('sort-separator'));
    if (node.name === 'name' || node.name === 'names') {
      nameSeparator = Math.max(nameSeparator, length('delimiter') + length('prefix') + length('suffix'));
    }
    // Each part's affixes print for every name, a given name's and a
    // family name's both, so they add up, the longest of each part
    if (node.name === 'name-part') {
      const part = typeof attrs.name === 'string' ? attrs.name : '';
      nameParts.set(part, Math.max(nameParts.get(part) ?? 0, length('prefix') + length('suffix')));
    }
    for (const child of node.children ?? []) {
      if (!isNode(child)) {
        if (term && typeof child === 'string') {
          terms.set(term, Math.max(terms.get(term) ?? 0, child.length));
          longestTerm = Math.max(longestTerm, child.length);
        }
        continue;
      }
      if (child.name === 'macro' && typeof child.attrs?.name === 'string') {
        if (bodies.has(child.attrs.name)) throw new Error('Macro ' + child.attrs.name + ' defined twice');
        bodies.set(child.attrs.name, child);
      }
      findMacros(child, term);
    }
  };
  findMacros(style);
  for (const affixes of nameParts.values()) nameSeparator += affixes;
  const citation = expansion(), bibliography = expansion();
  const memo = new Map<string, Expansion>();
  const visiting = new Set<string>();
  const within = (node: CslNode): Expansion => {
    const cost = expansion();
    const attrs = node.attrs ?? {};
    const length = (key: string) => typeof attrs[key] === 'string' ? attrs[key].length : 0;
    cost.elements = 1;
    cost.literal = length('value') + length('prefix') + length('suffix')
      + length('delimiter') * Math.max(1, (node.children?.length ?? 0) - 1);
    if (typeof attrs.term === 'string') cost.literal += terms.get(attrs.term) ?? 1;
    if (attrs.quotes === 'true') cost.literal += (terms.get('open-quote') ?? 1) + (terms.get('close-quote') ?? 1);
    // A label or date can select a term at run time. Charge unusually
    // long terms even there, without pricing every label of a large
    // bundled style as its longest translation.
    if (['label', 'date', 'date-part', 'number', 'names', 'et-al'].includes(node.name)) cost.literal += longestTerm > 64 ? longestTerm : 1;
    if (node.name === 'citation' || node.name === 'bibliography') {
      cost.literal += length('year-suffix-delimiter') + length('after-collapse-delimiter') + length('cite-group-delimiter') + length('subsequent-author-substitute');
    }
    if (typeof attrs.variable === 'string' && ['text', 'names', 'number', 'key'].includes(node.name)) {
      for (const variable of attrs.variable.split(/\s+/)) {
        // Short forms can themselves be longer than the title. A missing
        // abbreviation falls back to the full field in itemText.
        const field = attrs.form === 'short' && (variable === 'title' || variable === 'container-title') ? variable + '-short' : variable;
        cost.uses.set(field, (cost.uses.get(field) ?? 0) + 1);
      }
    }
    if (typeof attrs.macro === 'string') addExpansion(cost, macro(attrs.macro));
    const children = node.name === 'choose' ? expansion() : cost;
    for (const child of node.children ?? []) {
      if (!isNode(child) || child.name === 'macro') continue;
      const part = within(child);
      addExpansion(children, part, node.name === 'choose');
      if (child.name === 'citation') addExpansion(citation, part);
      if (child.name === 'bibliography') addExpansion(bibliography, part);
    }
    if (children !== cost) addExpansion(cost, children);
    return cost;
  };
  const macro = (name: string): Expansion => {
    const known = memo.get(name);
    if (known) return known;
    if (visiting.has(name)) throw new Error('Recursive CSL macro');
    visiting.add(name);
    const body = bodies.get(name);
    const cost = body ? within(body) : { ...expansion(), elements: 1 };
    visiting.delete(name);
    memo.set(name, cost);
    return cost;
  };
  let elements = within(style).elements - 1;
  for (const name of bodies.keys()) elements = Math.max(elements, macro(name).elements);
  return { elements, citation, bibliography, nameSeparator, initials };
}

/** The text of one item, before formatting. Count name lists together,
 *  and short forms by the full field they fall back to. */
function itemText(cost: Expansion, item: CiteprocItemData, style: ReturnType<typeof macroExpansion>): number {
  let length = cost.literal;
  for (const [key, count] of cost.uses) {
    const field = key === 'page-first' ? 'page' : key === 'citation-key' ? 'id' : key;
    const value = item[field as keyof CiteprocItemData] ?? item[field.replace(/-short$/, '') as keyof CiteprocItemData];
    if (typeof value === 'string') length += count * value.length;
    else if (Array.isArray(value)) {
      for (const name of value) {
        length += count * style.nameSeparator;
        for (const part of Object.values(name)) if (typeof part === 'string') length += count * part.length;
        length += count * style.initials * (name.given?.length ?? 0);
      }
    } else if (key === 'citation-number' || key === 'year-suffix') length += count * 8;
  }
  return length;
}

/** The macro calls the style `styleXml` expands to (see macroExpansion),
 *  Infinity where citeproc can't read it */
export function styleMacroExpansion(styleXml: string): number {
  const citeproc = csl();
  if (!citeproc) return 0;
  try {
    return macroExpansion(parsedStyle(citeproc, styleXml)).elements;
  } catch {
    return Infinity;
  }
}

/** Runs what it's given, which shows a citation or the bibliography, and
 *  leaves `register` with the names it had. citeproc adds those it prints,
 *  and tells later ones' from them, so a citation made after the
 *  bibliography, as in a note in Word, could have an author's initials for
 *  an editor only the bibliography names. */
function keepingNames(register: NameRegister): <T>(show: () => T) => T {
  const { addname } = register;
  // The names registering adds, nearly all that's shown later, which adding
  // again changes nothing. citeproc may add only an item's first name.
  const added = new Set<string>();
  const key = (itemId: string, name: MetPerson, position: number) =>
    [itemId, position === 0, name.family, name.given, name['non-dropping-particle']].join('\0');
  register.addname = (itemId, name, position) => {
    added.add(key(itemId, name, position));
    addname.call(register, itemId, name, position);
  };
  const adding = register.addname;
  return show => {
    const { namereg } = register;
    // Any other name goes in a copy of its family name's record
    const shown: NameRegister['namereg'] = Object.create(namereg);
    const copying: NameRegister = {
      ...register, nameind: {}, nameindpkeys: {},
      namereg: new Proxy(shown, {
        get(_, family: string) {
          if (!Object.hasOwn(shown, family) && Object.hasOwn(namereg, family)) shown[family] = structuredClone(namereg[family]);
          return shown[family];
        },
      }),
    };
    register.namereg = shown;
    register.addname = (itemId, name, position) => {
      if (!added.has(key(itemId, name, position))) addname.call(copying, itemId, name, position);
    };
    try {
      return show();
    } finally {
      register.namereg = namereg;
      register.addname = adding;
    }
  };
}

function buildEngine(
  entries: Map<string, BibtexEntry>,
  styleXml: string,
  locale?: string
): CiteprocEngine | undefined {
  const citeproc = csl();
  if (!citeproc) return undefined;
  let style: CslNode;
  let costs: ReturnType<typeof macroExpansion>;
  try {
    style = parsedStyle(citeproc, styleXml);
    costs = macroExpansion(style);
  } catch {
    return undefined;
  }
  // A style citeproc would take hours to write, as one that can't be read
  if (costs.elements > MAX_MACRO_EXPANSION || costs.citation.literal > MAX_DOCUMENT_CITATION_TEXT
    || costs.bibliography.literal > MAX_DOCUMENT_CITATION_TEXT) return undefined;

  // A style that sets et-al-use-last joins a list ending ET_AL_NAME with
  // its ellipsis before the last name given, which reads as the list's last
  // author, and dropping `others` would cite fewer authors than the list
  // has, as APA's (Doe & Smith, 2020) for Doe, Smith and others, where
  // (Doe et al., 2020) is right. So such a style, as APA, still takes
  // `others` as a name, as it always has.
  const etAl = !/\bet-al-use-last\s*=\s*["']true["']/.test(styleXml);
  // Each entry's data, by its key, made when it's first asked for, as a
  // paper cites few of the entries a .bib file may have. No entry is read but
  // those of the keys registered and cited: the preview gives an engine no
  // others, and keeps it while they're the same (see KeptEngine in
  // preview/preview-citations.ts)
  const items = new Map<string, CiteprocItemData>();
  const itemOf = (key: string): CiteprocItemData | undefined => {
    const known = items.get(key);
    const entry = known ? undefined : entries.get(key);
    if (!entry) return known;
    const item = withNamesAsRead(etAl ? withOthersAsEtAl(buildItemData(entry)) : buildItemData(entry));
    item.id = key;
    items.set(key, item);
    return item;
  };

  const sys = {
    retrieveLocale: (lang: string) => {
      try { return loadLocale(lang); } catch { return ''; }
    },
    retrieveItem: itemOf,
  };

  try {
    const newEngine = (style: CslNode) => {
      const engine = new citeproc.Engine(sys, style, locale || 'en-US');
      return { engine, showing: keepingNames(engine.registry.namereg) };
    };
    // The keys registered, none before the first, and the engine they're
    // registered with. One that threw is dropped, as it would show part of
    // what it was making next, and another is made once one is needed.
    let registered: Set<string> | undefined;
    let current: ReturnType<typeof newEngine> | undefined = newEngine(style);
    const register = (ids: Iterable<string>) => {
      // One that had keys before tells works of a year apart by those it had
      // first, not by title, and now and then throws
      const made = !registered && current || newEngine(parsedStyle(citeproc, styleXml));
      if (made === current) current = undefined;
      made.engine.updateItems([...ids]);
      return current = made;
    };
    const show = <T>(make: (engine: CiteprocEngine) => T): T => {
      const { engine, showing } = current ?? register(registered ?? []);
      // citeproc would go on from the last citation in both: in the
      // delimiter for works with no author, and in the bibliography, in the
      // brackets it or an entry left open, as [2001) for (2001). So the
      // bibliography has its brackets as the style writes them. A citation
      // counts its own.
      engine.tmp.use_cite_group_delimiter = undefined;
      engine.output.checkNestedBrace = { update: text => text };
      try {
        return showing(() => make(engine));
      } catch (error) {
        current = undefined;
        throw error;
      }
    };
    // Citations of works not registered that citeproc throws at: any, in a
    // style that numbers works, as they have no number, and those it has
    // thrown at. Not each work in one, as another citation can show it.
    const numbersItems = costs.citation.uses.has('citation-number');
    const threwAt = new Set<string>();
    const kind = (cluster: CiteprocCitationItem[]) => JSON.stringify(cluster.map(item =>
      [item.id, item.label, !!item.locator, !!item.prefix, !!item.suffix, !!item['suppress-author']]));
    // updateItems builds disambiguation strings and sort keys for the
    // entire set, and makeBibliography returns every entry at once. Check
    // before either, and separately before a cluster repeats one item.
    const lengths = new Map<string, { citation: number; bibliography: number }>();
    const measure = (id: string) => {
      let known = lengths.get(id);
      if (known) return known;
      const item = itemOf(id);
      if (!item) return undefined;
      known = { citation: itemText(costs.citation, item, costs), bibliography: itemText(costs.bibliography, item, costs) };
      lengths.set(id, known);
      return known;
    };
    return {
      get citation_sort() { return (current ?? register(registered ?? [])).engine.citation_sort; },
      updateItems(ids) {
        let citations = 0, bibliography = 0;
        for (const id of ids) {
          const length = measure(id);
          if (!length) continue;
          citations += length.citation;
          bibliography += length.bibliography;
          if (citations > MAX_DOCUMENT_CITATION_TEXT || bibliography > MAX_DOCUMENT_CITATION_TEXT) {
            this.registrationRefused = true;
            return;
          }
        }
        // Word export registers the same keys again before the bibliography
        if (registered?.size !== ids.length || ![...registered].every((id, i) => id === ids[i])) {
          register(ids);
          registered = new Set(ids);
          threwAt.clear();
        }
        this.registrationRefused = false;
      },
      makeBibliography() {
        return this.registrationRefused ? false : show(engine => engine.makeBibliography());
      },
      makeCitationCluster(cluster) {
        if (this.registrationRefused) return '';
        const unregistered = cluster.some(item => !registered?.has(String(item.id)));
        if (unregistered && (numbersItems || threwAt.has(kind(cluster)))) return '';
        let length = 0;
        for (const item of cluster) {
          length += measure(String(item.id))?.citation ?? 0;
          length += (item.locator?.length ?? 0) * (costs.citation.uses.get('locator') ?? 0);
          if (length > MAX_DOCUMENT_CITATION_TEXT) return '';
        }
        try {
          return show(engine => engine.makeCitationCluster(cluster));
        } catch (error) {
          if (unregistered) threwAt.add(kind(cluster));
          throw error;
        }
      },
    };
  } catch {
    return undefined;
  }
}

/**
 * Use a citeproc engine to render a citation cluster for the given keys/locators.
 * Returns the formatted citation text, or undefined if rendering fails.
 */
export function renderCitationText(
  engine: CiteprocEngine,
  keys: string[],
  modifiers?: CitationModifiers[]
): string | undefined {
  if (!engine || !csl()) return undefined;

  // Like Pandoc, keep a cluster with prefixes in written order so a leading
  // "e.g.," stays in front; the field code sets properties.unsorted to match.
  const sort = modifiers?.some(m => m.prefix) ? engine.citation_sort : undefined;
  const sortTokens = sort?.tokens;
  try {
    const rawList = keys.map((id, i) => withAffixes({ id }, modifiers?.[i]));

    if (sort) sort.tokens = [];
    const html = engine.makeCitationCluster(rawList) as string;
    // Each suffix as written (see AFFIX_MARKUP), where one holds markup, but
    // where citeproc shows a stand-in already, as in a name, which would
    // come back as what it stands for. A prefix's markup is citeproc's, as
    // before, as <i>see</i> in italics.
    if (!rawList.some(item => item.suffix && withStandIns(item.suffix) !== item.suffix) || hasStandIn(html)) return html;
    return fromStandIns(engine.makeCitationCluster(rawList.map(item => item.suffix ? { ...item, suffix: withStandIns(item.suffix) } : item)) as string);
  } catch {
    return undefined;
  } finally {
    if (sort && sortTokens) sort.tokens = sortTokens;
  }
}

/** What citeproc reads as markup in an item's suffix (its FlipFlopper): a
 *  tag, as <i> or <sup>, which starts with < and ends with >, and quotes,
 *  straight or curly, which it pairs, curls and turns, as 'x' to a
 *  double-quoted x. It has no escape for them, and shows an entity as
 *  written, so renderCitationText gives it each as its stand-in, the
 *  private-use character at its place after STAND_IN_BASE, which citeproc
 *  shows as it is, and turns those back after: Word shows a suffix as
 *  written, as export showed one before, in the locator, where citeproc
 *  showed such markup after a word as written. The field holds it as
 *  written, which Zotero's citeproc reads its markup in when it refreshes
 *  the field. A tag around a locator's word is the locator's (see TAG_RE
 *  in citation-locator.ts), which citeproc formats, as a prefix's. */
const AFFIX_MARKUP = String.fromCharCode(0x3c, 0x3e, 0x22, 0x27, 0x201c, 0x201d, 0x2018, 0x2019, 0xab, 0xbb, 0x2039, 0x203a, 0x201e, 0x201a);
const STAND_IN_BASE = 0xe000;

/** Whether `text` holds a stand-in (see AFFIX_MARKUP) */
function hasStandIn(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= STAND_IN_BASE && code < STAND_IN_BASE + AFFIX_MARKUP.length) return true;
  }
  return false;
}

/** `text` with each character citeproc reads as markup as its stand-in */
function withStandIns(text: string): string {
  let out = '';
  for (const c of text) {
    const at = AFFIX_MARKUP.indexOf(c);
    out += at < 0 ? c : String.fromCharCode(STAND_IN_BASE + at);
  }
  return out;
}

/** citeproc's HTML with each stand-in as what it stands for: a tag's < and
 *  > as references, as citeproc writes them in text */
function fromStandIns(html: string): string {
  let out = '';
  for (const c of html) {
    const code = c.charCodeAt(0);
    const markup = code >= STAND_IN_BASE ? AFFIX_MARKUP[code - STAND_IN_BASE] : undefined;
    out += markup === undefined ? c : markup === '<' ? '&#60;' : markup === '>' ? '&#62;' : markup;
  }
  return out;
}

/**
 * Use a citeproc engine to render the bibliography.
 * Returns an array of formatted bibliography entry strings (HTML-ish),
 * or undefined if rendering fails.
 */
export function renderBibliography(engine: CiteprocEngine): { bibStart: string; bibEnd: string; entries: string[] } | undefined {
  if (!engine || !csl()) return undefined;

  try {
    const result = engine.makeBibliography();
    if (!result || !result[1]) return undefined;
    const [meta, entries] = result;
    return {
      bibStart: meta.bibstart || '',
      bibEnd: meta.bibend || '',
      entries: entries as string[],
    };
  } catch {
    return undefined;
  }
}

/** A key's or locator's text as Word shows it, where a line end in it,
 *  and the spaces around it, is a space */
export function oneLine(text: string): string {
  return text.split('\n').map(line => line.trim()).join(' ');
}

function resolveVisibleText(
  keys: string[],
  entries: Map<string, BibtexEntry>,
  citeprocEngine: CiteprocEngine | undefined,
  modifiers?: CitationModifiers[]
): string {
  if (citeprocEngine) {
    const rendered = renderCitationText(citeprocEngine, keys, modifiers);
    if (rendered) return rendered;
  }
  // As HTML, as citeproc writes its text, which htmlToOoxmlRuns reads, so
  // the source's text shows as it is written there too
  return escapeHtmlText(generateFallbackText(keys, entries, modifiers));
}

/** A citation as both readers read it. `text` is what's between its
 *  brackets, as written. */
export interface CitationCluster {
  keys?: string[];
  text: string;
  modifiers?: CitationModifiers[];
  /** Whether it starts its line, or the text before it ends in whitespace
   *  (see withoutLeadingSpace) */
  afterSpace?: boolean;
}

/** A field's HTML without the space a style starts each citation with, as
 *  APS's does with a no-break space before its bracket, for a citation
 *  written with a space before it already, which would show two */
function withoutLeadingSpace(html: string): string {
  return html.replace(/^((?:<[^>]*>)*)(?:\s|&#160;|&nbsp;)+/, '$1');
}

/** What a citation shows, in Word and in the preview: a field, as HTML, of
 *  the items whose keys the bibliography has, then, after a space, the
 *  items it hasn't, as written, as text. */
export interface CitationShown {
  /** The keys the bibliography has, in the citation's order, which the field cites */
  fieldKeys: string[];
  /** Each resolved item's prefix, locator and author setting, in field order */
  fieldModifiers?: CitationModifiers[];
  /** The field's text, as HTML, where it cites any key */
  fieldHtml?: string;
  /** Its items as written, in brackets, which it shows past the document's
   *  budget (see citationShownWithin), made only then */
  fieldAsWritten?: () => string;
  /** The text of the items the bibliography hasn't, or of a citation with
   *  no keys, in brackets */
  missingText?: string;
  /** The keys the bibliography hasn't, in the citation's order */
  missingKeys: string[];
  warning?: string;
}

/** What `cluster` shows (see CitationShown), with `engine`'s style, or the
 *  fallback text without one */
export function citationShown(cluster: CitationCluster, entries: Map<string, BibtexEntry>, engine?: CiteprocEngine, skipRendering = false): CitationShown {
  if (!cluster.keys || cluster.keys.length === 0) return { fieldKeys: [], missingText: '[' + cluster.text + ']', missingKeys: [] };
  // Classify by position so each key keeps its own modifiers.
  const keys = cluster.keys;
  const resolved: number[] = [];
  const missing: number[] = [];
  keys.forEach((key, i) => (entries.has(key) ? resolved : missing).push(i));
  const fieldKeys = resolved.map(i => keys[i]);
  const fieldModifiers = cluster.modifiers && resolved.map(i => cluster.modifiers![i]);
  const shown: CitationShown = { fieldKeys, fieldModifiers, missingKeys: missing.map(i => keys[i]) };
  // A key's and locator's line ends as spaces, as Word shows them and the
  // key's note writes it, where import, which reads a line end in Word's
  // text as one, wouldn't read [@a<line end>b] as a citation
  const asWritten = (items: number[]) => '[' + items.map(i => {
    const key = keys[i];
    const { prefix, locator, suppressed } = cluster.modifiers?.[i] ?? {};
    return (prefix ? prefix + ' ' : '') + (suppressed ? '-@' : '@') + oneLine(key) + (locator ? ', ' + oneLine(locator) : '');
  }).join('; ') + ']';
  if (fieldKeys.length > 0) {
    // Once the budget is spent, keep the keys and missing items for
    // Word and the preview, without building a field only to discard it.
    if (!skipRendering) {
      const html = resolveVisibleText(fieldKeys, entries, engine, fieldModifiers);
      shown.fieldHtml = cluster.afterSpace ? withoutLeadingSpace(html) : html;
    }
    shown.fieldAsWritten = () => asWritten(resolved);
  }
  if (missing.length > 0) {
    shown.missingText = asWritten(missing);
    shown.warning = shown.missingKeys.map(key => 'Citation key not found: ' + key).join('; ');
  }
  return shown;
}

/** The citation text one document may show, in Word and in the preview. A
 *  style can print an entry's title in each citation, or put text of any
 *  length around each, and a citation is shown at each use: a 30 KB title
 *  cited 3,000 times wrote 305 MB, and a style's 100 KB prefix 600 MB.
 *  Past this, a citation shows its text as written. */
export const MAX_DOCUMENT_CITATION_TEXT = 16_000_000;

/** What a document's citations may still show (see MAX_DOCUMENT_CITATION_TEXT) */
export interface CitationTextBudget {
  left: number;
  /** Whether a citation has been shown as written for want of it */
  trimmed?: boolean;
}

export function citationTextBudget(): CitationTextBudget {
  return { left: MAX_DOCUMENT_CITATION_TEXT };
}

export const CITATION_TEXT_WARNING = 'The document\'s citations would show more than ' + (MAX_DOCUMENT_CITATION_TEXT / 1_000_000) + ' million characters, so later ones show their text as written';

/** `shown`, its field's text charged against `budget`; past it, the field
 *  shows its items as written, which are no longer than their source */
export function citationShownWithin(shown: CitationShown, budget: CitationTextBudget): CitationShown {
  if (shown.fieldKeys.length === 0) return shown;
  if (shown.fieldHtml !== undefined && shown.fieldHtml.length <= budget.left) {
    budget.left -= shown.fieldHtml.length;
    return shown;
  }
  budget.left = 0;
  budget.trimmed = true;
  return { ...shown, fieldHtml: escapeHtmlText(shown.fieldAsWritten?.() ?? '') };
}

/** The note, after the bibliography, of a key it hasn't. A key's line ends
 *  are spaces, as Word shows them, so each note is one line, which export
 *  finds to strip (see MISSING_KEY_TEXT in md-to-docx.ts). */
export function missingKeyNote(key: string): string {
  return 'Citation data for @' + oneLine(key) + ' was not found in the bibliography file.';
}

/** The bibliography's entries, of the items `engine` has registered (see
 *  updateItems), each as HTML as a browser shows it (see
 *  bibliographyEntryAsShown), with the keys it lists. Undefined where the
 *  engine has no bibliography to show. */
export function bibliographyShown(engine: CiteprocEngine | undefined, onOmitted?: (entries: number) => void): Array<{ keys: string[]; html: string }> | undefined {
  if (!engine || !csl()) return undefined;
  let result: ReturnType<CiteprocEngine['makeBibliography']>;
  try {
    result = engine.makeBibliography();
  } catch {
    return undefined;
  }
  if (!result || !result[1]) return undefined;
  const [meta, entries] = result;
  const shown: Array<{ keys: string[]; html: string }> = [];
  // At most as much as the citations may show, as a style can put text of
  // any length around each entry (see MAX_DOCUMENT_CITATION_TEXT)
  let left = MAX_DOCUMENT_CITATION_TEXT;
  for (const [i, entry] of entries.entries()) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (trimmed.length > left) {
      // Those left out, which the caller can say
      onOmitted?.(entries.slice(i).filter(rest => rest.trim()).length);
      break;
    }
    left -= trimmed.length;
    shown.push({ keys: (meta.entry_ids?.[i] ?? []).map(String), html: bibliographyEntryAsShown(trimmed) });
  }
  return shown;
}

/** The style a document's citations take: the one its frontmatter names,
 *  or, where it names none and the bibliography has entries, APA */
export function citationStyleName(csl: string | undefined, entries: Map<string, BibtexEntry> | undefined): string | undefined {
  return csl || (entries && entries.size > 0 ? 'apa' : undefined);
}

/** Where to look for a style that isn't bundled */
export interface CitationStyleLookup {
  /** The document's directory, which a relative .csl path is relative to */
  sourceDir?: string;
  /** Where downloaded styles are kept (see downloadStyle) */
  cslCacheDir?: string;
}

/** `styleName` with a relative .csl path made the file's in the
 *  document's directory, where it's there */
function resolvedStyleName(styleName: string, lookup: CitationStyleLookup, warnings: string[]): string {
  // A file-like value, relative or absolute
  const isFileLike = styleName.endsWith('.csl') || isAbsolute(styleName);
  if (!isFileLike || isAbsolute(styleName)) return styleName;
  if (!lookup.sourceDir) {
    warnings.push(`Relative CSL path "${styleName}" cannot be resolved without a source directory.`);
    return styleName;
  }
  const resolved = join(lookup.sourceDir, styleName);
  // Not looked for on another machine, which looking would connect to; the
  // engine and its revision read it as no file
  if (isForeignNetworkPath(resolved, lookup.sourceDir)) return resolved;
  if (existsSync(resolved)) return resolved;
  const name = cslDownloadName(styleName);
  const hint = name ? ` Use "csl: ${name}" to skip the check for a file beside the manuscript.` : '';
  warnings.push(`CSL file "${styleName}" not found in source directory (${lookup.sourceDir}).` + hint);
  return styleName;
}

/** The .csl files createCitationEngineLocal may read `styleName` from,
 *  there or not */
export function citationStyleFiles(styleName: string, lookup: CitationStyleLookup): string[] {
  return [
    ...(lookup.sourceDir ? [resolve(lookup.sourceDir, styleName)] : []),
    ...(lookup.cslCacheDir ? [resolveCslCachePath(lookup.cslCacheDir, styleName)] : []),
  ];
}

/** The revision of the .csl files createCitationEngineLocal would read
 *  `styleName` from, a file path's or the cache directory's: an engine made
 *  with one is current while it is unchanged. '' for a bundled style. */
export function citationStyleRevision(styleName: string, lookup: CitationStyleLookup): string {
  const resolved = resolvedStyleName(styleName, lookup, []);
  // A file on another machine is none, as createCitationEngineLocal reads it
  const isFileLike = (resolved.endsWith('.csl') || isAbsolute(resolved)) && !isForeignNetworkPath(resolved, lookup.sourceDir);
  const cached = lookup.cslCacheDir ? resolveCslCachePath(lookup.cslCacheDir, resolved) : undefined;
  return [isFileLike ? styleFileRevision(resolved) : '', cached ? styleFileRevision(cached) : ''].join('|');
}

/** The engine for `styleName`, found without downloading: a .csl file,
 *  relative to the document's directory, a bundled style, or one in the
 *  cache directory. `styleNotFound` where none has it, with the cache path
 *  a download would write it to, where there's a cache directory. */
export function createCitationEngineLocal(
  entries: Map<string, BibtexEntry>,
  styleName: string,
  locale: string | undefined,
  lookup: CitationStyleLookup,
  warnings: string[],
): CreateEngineResult & { styleName: string; cachedStylePath?: string } {
  styleName = resolvedStyleName(styleName, lookup, warnings);
  // Not a style on another machine, whose read would connect to it: none,
  // and not one not found, which export would then look for again
  if (isForeignNetworkPath(styleName, lookup.sourceDir)) {
    warnings.push(`CSL file "${styleName}" is on another machine, so it isn't read.`);
    return { styleName };
  }
  let result = createCiteprocEngineLocal(entries, styleName, locale);
  const cachedStylePath = lookup.cslCacheDir ? resolveCslCachePath(lookup.cslCacheDir, styleName) : undefined;
  if (result.styleNotFound && cachedStylePath && existsSync(cachedStylePath)) {
    result = createCiteprocEngineLocal(entries, cachedStylePath, locale);
  }
  // For a missing bare filename, try the same short name a download
  // would use. Local and cached files still take precedence.
  if (result.styleNotFound && styleName.endsWith('.csl')) {
    const name = cslDownloadName(styleName);
    if (name && isCslAvailable(name)) result = createCiteprocEngineLocal(entries, name, locale);
  }
  return { ...result, styleName, cachedStylePath };
}

// citeproc's own field in a note, which it reads there, to the first }
const CITEPROC_NOTE_FIELD = /\{:(?:[-_a-z]+|[A-Z]+):[^}]+\}/;
// The fields citeproc reads as numbers
const NUMBER_FIELDS: ReadonlySet<string> = new Set(['volume', 'pages', 'number', 'edition']);

// BibLaTeX's publication states, the keys its pubstate field takes, as
// biblatex's English strings (english.lbx) give them, as pandoc does
const PUBSTATE_STRINGS: ReadonlyMap<string, string> = new Map([
  ['inpreparation', 'in preparation'],
  ['submitted', 'submitted'],
  ['forthcoming', 'forthcoming'],
  ['inpress', 'in press'],
  ['prepublished', 'pre-published'],
]);

// A command's name, after its backslash
const COMMAND_NAME_AT = /[A-Za-z]+/y;

/** A pubstate as the .bib file writes it, between its braces or quotes,
 *  with each word that pandoc reads as one of biblatex's keys as the state
 *  it names, so inpress is in press: a key in its case, as a word of its
 *  own, outside every group and math, in which an empty group is nothing,
 *  as in inpress{}. Not one in a group, as {inpress}, or the group around
 *  the whole value, as {{inpress}}, nor a command's argument, as
 *  \url{inpress}, nor a word after a command's name, which TeX joins to
 *  it, as in \emph inpress. A word ends at white space, so inpress, with
 *  its comma is none. */
function withPubstateStates(written: string): string {
  let depth = 0;
  // Whether a word is in math, as the parser reads it (see readUrlsAndMath):
  // display math between two dollar signs together, which a dollar sign
  // alone doesn't end, and inline math between two alone
  let math = false;
  let display = false;
  let afterCommand = false;
  return written.replace(/[^ \t\n\r\f]+/g, word => {
    const state = depth === 0 && !math && !afterCommand ? PUBSTATE_STRINGS.get(word.replace(/\{\}/g, '')) : undefined;
    afterCommand = false;
    for (let i = 0; i < word.length; i++) {
      afterCommand = false;
      if (word[i] === '\\') {
        COMMAND_NAME_AT.lastIndex = i + 1;
        const name = COMMAND_NAME_AT.exec(word);
        i += name ? name[0].length : 1;
        afterCommand = name !== null && i === word.length - 1;
      } else if (word[i] === '{') depth++;
      else if (word[i] === '}') depth = Math.max(0, depth - 1);
      else if (word[i] === '$') {
        const two = word[i + 1] === '$';
        if (!math) {
          math = true;
          display = two;
          if (two) i++;
        } else if (!display || two) {
          math = false;
          if (display) i++;
        }
      }
    }
    return state ?? word;
  });
}

/** An entry's pubstate as CSL's status, as pandoc reads it (see
 *  withPubstateStates), from the value as the .bib file writes it, since
 *  its text has lost the groups and commands around a word, as the group
 *  around the whole of {{inpress}} or the \url of \url{inpress}. Its text,
 *  `pubstate`, as it is where the entry has no value as written, or one
 *  whose text has changed since it was read. */
function pubstateAsStatus(entry: BibtexEntry, pubstate: string): string {
  const written = entry.writtenFields?.get('pubstate');
  if (written === undefined) return pubstate;
  const quoted = written.startsWith('"');
  const inside = quoted || written.startsWith('{') ? written.slice(1, -1) : written;
  const states = withPubstateStates(inside);
  if (states === inside) return pubstate;
  // As the parser reads it, a bare value as a group
  const read = (value: string) => {
    const field = parseBibtex('@misc{k,\n  pubstate = ' + (quoted ? '"' + value + '"' : '{' + value + '}') + '\n}').get('k');
    return field && citeprocFieldText(field, 'pubstate');
  };
  return read(inside) === pubstate ? read(states) ?? pubstate : pubstate;
}

/** A BibTeX field's text as citeproc's data holds it, with its groups'
 *  braces off, which keep its case in BibTeX, as citeproc's nocase, which a
 *  style that changes the case, as a title's or a publisher's first letter,
 *  keeps; citeproc showed the braces. In a field citeproc reads as a number,
 *  as volume, or where `plain`, as a name, as their text. A value with no
 *  TeX, or one whose text has changed since it was read, as it is, and so a
 *  note with citeproc's own field in braces, as {:original-date: 1850}, as a
 *  span would hide it (see bibtexGroupsAsText). */
export function citeprocFieldText(entry: BibtexEntry, field: string, plain = NUMBER_FIELDS.has(field)): string | undefined {
  const value = entry.fields.get(field);
  const tex = entry.texFields?.get(field);
  if (value === undefined || tex === undefined || bibtexTexAsText(tex) !== value) return value;
  if (field === 'note' && CITEPROC_NOTE_FIELD.test(tex)) return value;
  return plain ? bibtexGroupsAsText(tex) : bibtexGroupsAsText(tex, '<span class="nocase">', '</span>');
}

export function buildItemData(entry: BibtexEntry): CiteprocItemData {
  const itemData: CiteprocItemData = {
    type: mapBibtexTypeToCSL(entry.type)
  };
  const text = (field: string) => citeprocFieldText(entry, field);

  const lowerType = entry.type.toLowerCase();
  if (lowerType === 'mastersthesis') itemData.genre = "Master's thesis";
  else if (lowerType === 'phdthesis') itemData.genre = "PhD thesis";

  const title = text('title');
  if (title) itemData.title = title;

  const author = entry.fields.get('author');
  const institution = text('institution');
  if (author) {
    itemData.author = entryNames(entry, 'author');
  } else if (institution) {
    // Fallback for entries (commonly @techreport) that credit an organization
    // via `institution` instead of `author`; map to CSL literal name form.
    itemData.author = [{ literal: citeprocFieldText(entry, 'institution', true)! }];
  }
  // Preserve institution in a custom field for techreport roundtrip fidelity.
  if (institution && entry.type.toLowerCase() === 'techreport') {
    itemData['x-institution'] = institution;
  }

  const year = entry.fields.get('year');
  if (year && /^\d+$/.test(year)) {
    itemData.issued = { 'date-parts': [[parseInt(year, 10)]] };
  }

  const journal = text('journal');
  const containerTitle = text('container-title');
  if (journal || containerTitle) itemData['container-title'] = journal ?? containerTitle;

  const containerTitleShort = text('container-title-short');
  if (containerTitleShort) itemData['container-title-short'] = containerTitleShort;

  const volume = text('volume');
  if (volume) itemData.volume = volume;

  const pages = text('pages');
  if (pages) itemData.page = pages;

  const doi = entry.fields.get('doi');
  // A style puts https://doi.org/ or doi: before it
  if (doi) itemData.DOI = bareDoi(doi) ?? doi;

  // Editor (parsed like authors, supports institutional editors)
  const editor = entry.fields.get('editor');
  if (editor) itemData.editor = entryNames(entry, 'editor');

  const publisher = text('publisher');
  if (publisher) itemData.publisher = publisher;

  const address = text('address');
  if (address) itemData['publisher-place'] = address;

  const url = bareUrl(entry.fields.get('url'));
  if (url) itemData.URL = url;

  const accessed = entry.fields.get('accessed');
  const accessedMatch = accessed?.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (accessedMatch) {
    itemData.accessed = {
      'date-parts': [[
        parseInt(accessedMatch[1], 10),
        parseInt(accessedMatch[2], 10),
        parseInt(accessedMatch[3], 10),
      ]],
    };
  }

  const isbn = entry.fields.get('isbn');
  if (isbn) itemData.ISBN = isbn;

  const issn = entry.fields.get('issn');
  if (issn) itemData.ISSN = issn;

  const number = text('number');
  if (number) itemData.issue = number;

  const edition = text('edition');
  if (edition) itemData.edition = edition;

  // booktitle → container-title, but only if no explicit container was set
  const booktitle = text('booktitle');
  if (booktitle && !itemData['container-title']) itemData['container-title'] = booktitle;

  const abstract_ = text('abstract');
  if (abstract_) itemData.abstract = abstract_;

  const note = text('note');
  if (note) itemData.note = note;

  const series = text('series');
  if (series) itemData['collection-title'] = series;

  // BibLaTeX's pubstate as CSL's status, as pandoc reads it, or, without
  // one, a status field's text as written, which pandoc doesn't read. So
  // chicago-author-date shows a forthcoming article as Forthcoming, not as
  // "ahead of print", its term for an article with no volume, issue, pages
  // or status.
  const pubstate = text('pubstate');
  const status = pubstate ? pubstateAsStatus(entry, pubstate) : text('status');
  if (status) itemData.status = status;

  return itemData;
}

export function mapBibtexTypeToCSL(bibtexType: string): string {
  switch (bibtexType.toLowerCase()) {
    case 'article': return 'article-journal';
    case 'book': return 'book';
    case 'inproceedings': return 'paper-conference';
    case 'incollection': return 'chapter';
    case 'inbook': return 'chapter';
    case 'phdthesis': return 'thesis';
    case 'mastersthesis': return 'thesis';
    case 'techreport': return 'report';
    case 'misc': return 'article';
    case 'webpage': return 'webpage';
    default: return 'article';
  }
}

// Where BibTeX splits a name: at a comma, and into its words at whitespace
// or a hyphen, one character at a time, but not at a no-break space
const NAME_COMMA = /,/y;
const NAME_WORD_BREAK = /[ \t\n\r\f-]/y;

/** `name` split where `at` matches outside its groups, as BibTeX splits a
 *  name, so a group is one word. Like BibTeX, it counts every brace, one a
 *  backslash escapes too, which the parsed value holds as a brace. */
function splitOutsideGroups(name: string, at: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < name.length; i++) {
    if (name[i] === '{') depth++;
    else if (name[i] === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      at.lastIndex = i;
      const match = at.exec(name);
      if (!match) continue;
      parts.push(name.slice(start, i));
      start = i + match[0].length;
      i = start - 1;
    }
  }
  parts.push(name.slice(start));
  return parts;
}

/** Whether `name` is one group from end to end, as {World Health
 *  Organization}, which BibTeX reads as a last name of one word, and
 *  citeproc takes as an organization's, a literal */
function isOneGroup(name: string): boolean {
  if (!name.startsWith('{')) return false;
  let depth = 0;
  for (let i = 0; i < name.length; i++) {
    if (name[i] === '{') depth++;
    else if (name[i] === '}' && --depth === 0) return i === name.length - 1;
  }
  return false;
}

/** A part of a name, its given or family name, as BibTeX's output shows
 *  it: its groups without their braces. A part that holds a command, a \
 *  anywhere, as \textsc{Smith} or {\sc Doe}, keeps every brace as written,
 *  since reading a command's arguments is a later step's */
function namePartAsShown(part: string): string {
  let shown = part;
  if (!part.includes('\\')) {
    const dropped = new Set<number>();
    const open: number[] = [];
    for (let i = 0; i < part.length; i++) {
      if (part[i] === '{') open.push(i);
      else if (part[i] === '}') {
        const at = open.pop();
        if (at === undefined) continue;
        dropped.add(at);
        dropped.add(i);
      }
    }
    shown = '';
    for (let i = 0; i < part.length; i++) if (!dropped.has(i)) shown += part[i];
  }
  return shown.replace(/[ \t\n\r\f]+/g, ' ').trim();
}

/** A word of a name, and what came before it, a space or a hyphen */
interface NameWord { text: string; separator: string }

/** The words of a part of a name, outside its groups. Between two words
 *  BibTeX keeps the first of the characters between them (bibtex.web,
 *  "Name-process a sep_char"), so in John Smith -Jones a space comes
 *  before Jones, and in John Smith- Jones a hyphen */
function nameWords(part: string): NameWord[] {
  const words: NameWord[] = [];
  let between = '';
  let at = 0;
  for (const piece of splitOutsideGroups(part, NAME_WORD_BREAK)) {
    if (piece) {
      words.push({ text: piece, separator: between });
      between = '';
    }
    at += piece.length;
    const char = part[at++];
    if (char !== undefined && between === '') between = char === '-' ? '-' : ' ';
  }
  return words;
}

/** The words of a name as BibTeX joins them, each after what came before it */
const joinWords = (words: NameWord[]): string => words.map((word, k) => (k > 0 ? word.separator : '') + word.text).join('');

// The commands of letters whose case BibTeX's table gives: lowercase, as
// \ss, which starts a von part, or uppercase, as \O
const LOWERCASE_LETTER_COMMANDS: ReadonlySet<string> = new Set(['oe', 'ae', 'aa', 'o', 'l', 'i', 'j', 'ss']);
const UPPERCASE_LETTER_COMMANDS: ReadonlySet<string> = new Set(['OE', 'AE', 'AA', 'O', 'L']);

/** The index of the } that closes the group whose { is at `open` in
 *  `text`, counting every brace, as BibTeX does, or the text's length */
function groupEnd(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return text.length;
}

/** Whether a word of a name starts BibTeX's von part, as van and de do:
 *  its first letter outside groups is lowercase (bibtex.web,
 *  von_token_found). A group, as {van}, has no case, so the letters after
 *  it decide, unless it starts with a command, as {\ss} or {\'e}, a
 *  special character, whose letter decides. The parser has read most
 *  accents as their letters already, as é. */
function isVonWord(word: string): boolean {
  for (let i = 0; i < word.length; i++) {
    if (word[i] === '{') {
      const end = groupEnd(word, i);
      if (word[i + 1] === '\\') {
        const command = /^[A-Za-z]*/.exec(word.slice(i + 2, end))![0];
        if (LOWERCASE_LETTER_COMMANDS.has(command)) return true;
        if (UPPERCASE_LETTER_COMMANDS.has(command)) return false;
        const letter = /\p{L}/u.exec(word.slice(i + 2 + command.length, end))?.[0];
        return letter !== undefined && /\p{Ll}/u.test(letter);
      }
      i = end;
    } else if (/\p{L}/u.test(word[i])) {
      return /\p{Ll}/u.test(word[i]);
    }
  }
  return false;
}

/** Where the von part of a name's `count` runs of words, from `start`,
 *  ends and its last part starts: after its last von run before the last */
function vonEnd(count: number, start: number, isVon: (run: number) => boolean): number {
  let end = count - 1;
  while (end > start && !isVon(end - 1)) end--;
  return Math.max(start, end);
}

/**
 * A BibTeX name's parts as BibTeX reads them: First von Last, von Last,
 * First, or von Last, Jr, First. The von part is the words from the first
 * that starts with a lowercase letter, or from the start of a name with a
 * comma, to the last such word before the last word, and the last part
 * the words after, so de la Vallée Poussin's last part is Vallée Poussin.
 * Without a von part, the last part is the last word. Words a hyphen
 * joins count as one word here, where BibTeX splits them, so a von part
 * starts and ends only at whitespace: al-Hassan and Smith-Jones stay family
 * names, as they were, and Jean-Paul a given name. Parts after a third,
 * which BibTeX warns of, are dropped, as pandoc drops them.
 */
export function bibtexNameParts(name: string): { first: string; von: string; last: string; jr: string } {
  const parts = splitOutsideGroups(name, NAME_COMMA);
  const words = nameWords(parts[0]);
  // Where each run of words that hyphens join starts. A run is von where
  // its first word is
  const starts = words.flatMap((word, k) => k === 0 || word.separator !== '-' ? [k] : []);
  const count = starts.length;
  const isVon = (run: number) => isVonWord(words[starts[run]].text);
  const runs = (from: number, to: number) =>
    joinWords(words.slice(starts[from] ?? words.length, starts[to] ?? words.length));
  if (parts.length > 1) {
    const end = vonEnd(count, 0, isVon);
    const jr = parts.length > 2 ? parts[1] : '';
    return { first: parts[parts.length > 2 ? 2 : 1], von: runs(0, end), last: runs(end, count), jr };
  }
  let start = starts.slice(0, -1).findIndex((_, run) => isVon(run));
  let end: number;
  if (start < 0) {
    start = Math.max(0, count - 1);
    end = start;
  } else {
    end = vonEnd(count, start, isVon);
  }
  return { first: runs(0, start), von: runs(start, end), last: runs(end, count), jr: '' };
}

// Here too, where the push and the tests have always found it
export { splitAuthorString };

/** The names used in citations and editor lookups. Protect a literal
 *  \textasciitilde{} with a private-use character while reading ties. */
export function entryNames(entry: BibtexEntry, field: 'author' | 'editor'): CiteprocName[] {
  const held = (entry.writtenFields?.get(field) ?? '') + (entry.fields.get(field) ?? '');
  let code = 0xe000;
  while (held.includes(String.fromCharCode(code))) code++;
  const tilde = String.fromCharCode(code);
  const names = bibtexNamesWithTildesAs(entry, field, tilde);
  return names === undefined ? [] : parseAuthors(names, names.includes(tilde) ? tilde : undefined);
}

/** A name list's names as citeproc takes them: split where BibTeX splits
 *  the list, before a tie reads as a space, so Doe~and~Smith is one name,
 *  and then each name's ties, unescaped `~`, as spaces, as BibTeX splits
 *  a name's words at them and TeX shows them, in a group too. `tilde`, as
 *  entryNames gives it, stands for a tilde, which stays one. */
export function parseAuthors(authorString: string, tilde?: string): CiteprocName[] {
  return splitAuthorString(authorString).map(name => {
    const read = tiesAsSpaces(name, true);
    return parseAuthorName(tilde === undefined ? read : read.split(tilde).join('~'));
  });
}

/** One name of a list, as parseAuthors reads each. */
export function parseAuthorName(author: string): CiteprocName {
  // Institutional/corporate author: one group (after BibTeX parser
  // stripped the outer field braces, institutional names arrive as {Name})
  if (isOneGroup(author)) return { literal: author.slice(1, -1) };
  // A group is one word, so Ludwig {van Beethoven}'s last part is van
  // Beethoven. The von part is citeproc's dropping particle, as pandoc
  // reads it, and the Jr part its suffix.
  const { first, von, last, jr } = bibtexNameParts(author);
  const name: CiteprocName = { family: namePartAsShown(last) };
  const given = namePartAsShown(first);
  const particle = namePartAsShown(von);
  const suffix = namePartAsShown(jr);
  if (given) name.given = given;
  if (particle) name['dropping-particle'] = particle;
  if (suffix) name.suffix = suffix;
  return name;
}

/** `item` with the locator, its label and the suffix Pandoc reads in
 *  `text`, what follows its key's comma (see readCitationLocator), and
 *  `prefix`, in the order Zotero writes them. A locator Pandoc reads no
 *  term for, as {A to B}, a page's, as citeproc and Zotero take one
 *  without a label. */
export function withAffixes(item: CiteprocCitationItem, { locator: text, prefix, suppressed }: CitationModifiers = {}): CiteprocCitationItem {
  if (suppressed) item['suppress-author'] = true;
  const { locator, label, suffix } = text ? readCitationLocator(text) : {};
  if (locator !== undefined) {
    item.locator = locator;
    item.label = label ?? 'page';
  }
  if (prefix) item.prefix = prefix;
  if (suffix !== undefined) item.suffix = suffix;
  return item;
}

// Keep only the name fallback citations show, for the life of the entry.
// Both the decoded field and its spelling matter: a tie and a literal
// tilde have the same decoded value. Prefixes and locators vary by use.
const fallbackAuthors = new WeakMap<BibtexEntry, { author: string; written?: string; name?: string }>();

function fallbackAuthor(entry: BibtexEntry): string | undefined {
  const author = entry.fields.get('author');
  if (!author) return undefined;
  const written = entry.writtenFields?.get('author');
  const cached = fallbackAuthors.get(entry);
  if (cached?.author === author && cached.written === written) return cached.name;
  const names = entryNames(entry, 'author');
  // A list of `others` alone gives no names (see withOthersAsEtAl).
  const first = names[0];
  const name = names.length === 1 && isOthersName(first) ? undefined
    : first ? first.literal ?? first.family ?? '' : author.trim();
  fallbackAuthors.set(entry, { author, written, name });
  return name;
}

export function generateFallbackText(keys: string[], entries: Map<string, BibtexEntry>, modifiers?: CitationModifiers[]): string {
  // Built no further than the citation text a document may show, past
  // which a caller shows the citation as written (see citationShownWithin):
  // a long institution of a key cited again in one citation repeated with
  // each, past any budget, before one was checked
  let length = 0;
  const parts: string[] = [];
  for (const [i, key] of keys.entries()) {
    if (length > MAX_DOCUMENT_CITATION_TEXT) break;
    const text = fallbackItemText(key, i);
    length += text.length + 2;
    parts.push(text);
  }
  return '(' + parts.join('; ') + ')';

  function fallbackItemText(key: string, i: number): string {
    const entry = entries.get(key);
    if (!entry) return key;

    const year = entry.fields.get('year');
    const { prefix, locator, suppressed } = modifiers?.[i] ?? {};
    let text = suppressed ? '' : fallbackAuthor(entry) ?? (entry.fields.get('institution') || key);

    if (year) text += (text ? ' ' : '') + year;

    if (locator) text += ', ' + locator;

    if (prefix) text = prefix + (text ? ' ' + text : '');

    return text;
  }
}

// The whitespace HTML runs together into one space as it lays out text,
// which a non-breaking space is not
const HTML_WHITESPACE = /[ \t\n\r\f]+/g;

/**
 * A bibliography entry's HTML, from citeproc, as a browser shows it, for
 * htmlToOoxmlRuns. Its whitespace runs together into one space, and is none
 * at a line's start or end, so the line ends and indentation citeproc writes
 * around its divs show nothing. Each div is a line of its own, after a line
 * break, but for the text after a number in the left margin (csl-left-margin,
 * of a style with second-field-align), which sits beside it after a tab, as
 * Zotero writes it in Word.
 */
export function bibliographyEntryAsShown(html: string): string {
  const parts: string[] = [];
  const divs: string[] = [];  // the classes of the divs open
  let lineStart = true;       // whether the line has no text yet
  let spaceAt = -1;           // the part whose text ends in a space, which is the line's last so far
  let breakAt = -1;           // where the line ended, before the next line's text
  let beside = false;         // whether the next line's text sits beside a number in the margin
  for (const part of html.split(/(<[^>]*>)/)) {
    if (!part) continue;
    const div = /^<(\/?)div\b(?:[^>]*?\bclass\s*=\s*"([^"]*)")?/i.exec(part);
    if (div) {
      // The line ends, and so does the space at its end
      if (spaceAt >= 0) parts[spaceAt] = parts[spaceAt].slice(0, -1);
      spaceAt = -1;
      let closed: string | undefined;
      if (div[1]) closed = divs.pop();
      else divs.push(div[2] ?? '');
      if (!lineStart) {
        breakAt = parts.length;
        beside = closed === 'csl-left-margin';
      }
      lineStart = true;
      parts.push(part);
    } else if (part.startsWith('<')) {
      parts.push(part);
    } else {
      let text = part.replace(HTML_WHITESPACE, ' ');
      if (lineStart || spaceAt >= 0) text = text.replace(/^ /, '');
      if (!text) continue;
      if (breakAt >= 0) parts.splice(breakAt, 0, beside ? '\t' : '<br>');
      breakAt = -1;
      lineStart = false;
      parts.push(text);
      spaceAt = text.endsWith(' ') ? parts.length - 1 : -1;
    }
  }
  if (spaceAt >= 0) parts[spaceAt] = parts[spaceAt].slice(0, -1);
  return parts.join('');
}

