// A part's elements and attributes under the prefixes import reads them by.
//
// Import finds WordprocessingML and the rest by their names as Word writes
// them, w:p, m:oMath, wp:inline, so a part that binds those namespaces to
// other prefixes, as ns0:p, which Python's ElementTree writes, or as the
// default namespace, read as holding none of them: its text was dropped
// with no warning. canonicalPrefixes renames each element and attribute of
// a namespace import reads to its prefix, Transitional's and Strict's
// alike, wherever the part binds it. It reads names by the declarations in
// scope where they are (Namespaces in XML 1.0 §6), so a prefix rebound
// inside the part is read as bound there. A name in another namespace
// stays as it is, so that w: bound to the wrong namespace is read as
// WordprocessingML, as import read it before, not dropped; but where
// another prefix there has WordprocessingML's namespace, the name under w:
// is given one no XML has, ~w:val, so it can't take a WordprocessingML
// name's place. Declarations stay as they were.

import type { XmlNode } from './scoped-xml';

/** The prefix import reads each namespace by, '' for none */
const PREFIXES = new Map<string, string>([
  ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w'],
  ['http://purl.oclc.org/ooxml/wordprocessingml/main', 'w'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'r'],
  ['http://purl.oclc.org/ooxml/officeDocument/relationships', 'r'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/math', 'm'],
  ['http://purl.oclc.org/ooxml/officeDocument/math', 'm'],
  ['http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'wp'],
  ['http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing', 'wp'],
  ['http://schemas.openxmlformats.org/drawingml/2006/main', 'a'],
  ['http://purl.oclc.org/ooxml/drawingml/main', 'a'],
  ['http://schemas.openxmlformats.org/drawingml/2006/picture', 'pic'],
  ['http://purl.oclc.org/ooxml/drawingml/picture', 'pic'],
  ['http://schemas.microsoft.com/office/word/2010/wordml', 'w14'],
  ['http://schemas.microsoft.com/office/word/2012/wordml', 'w15'],
  ['http://schemas.openxmlformats.org/markup-compatibility/2006', 'mc'],
  ['http://schemas.microsoft.com/office/drawing/2016/SVG/main', 'asvg'],
  ['urn:schemas-microsoft-com:vml', 'v'],
  ['urn:schemas-microsoft-com:office:office', 'o'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes', 'vt'],
  ['http://purl.oclc.org/ooxml/officeDocument/docPropsVTypes', 'vt'],
  ['http://schemas.openxmlformats.org/package/2006/metadata/core-properties', 'cp'],
  ['http://purl.org/dc/elements/1.1/', 'dc'],
  ['http://purl.org/dc/terms/', 'dcterms'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/custom-properties', ''],
  ['http://schemas.openxmlformats.org/package/2006/relationships', ''],
  ['http://purl.oclc.org/ooxml/officeDocument/customProperties', ''],
]);

// A namespace declaration, its prefix (none for the default namespace) and
// its value in either quotes
const DECLARATION = /\sxmlns(?::([^\s=/>]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Whether a prefix bound to a namespace is read under it as import reads it */
const readsAsBound = (prefix: string, namespace: string): boolean => {
  const own = PREFIXES.get(namespace);
  return own === undefined || own === prefix;
};

/** Whether `xml` binds any namespace otherwise than import reads it (see
 *  the file's header), in one pass over its declarations, which most parts
 *  don't, so that they aren't walked */
export function needsCanonicalPrefixes(xml: string): boolean {
  if (!xml.includes('xmlns')) return false;
  for (const match of xml.matchAll(DECLARATION)) {
    if (!readsAsBound(match[1] ?? '', match[2] ?? match[3] ?? '')) return true;
  }
  return false;
}

/** `nodes`, as the parser read them with preserveOrder and attributes
 *  prefixed @_, under the prefixes import reads them by (see the file's
 *  header), as new nodes where a name changes */
export function canonicalPrefixes(nodes: XmlNode[]): XmlNode[] {
  // The prefixes of import's whose own namespace another prefix has in a
  // scope, under which another namespace's name mustn't be read
  const contestedIn = (scope: ReadonlyMap<string, string>): Set<string> => {
    const contested = new Set<string>();
    for (const [prefix, namespace] of scope) {
      const own = PREFIXES.get(namespace);
      if (own !== undefined && own !== prefix) contested.add(own);
    }
    return contested;
  };
  const walk = (node: XmlNode, outer: ReadonlyMap<string, string>, outerContested: ReadonlySet<string>): XmlNode => {
    const name = Object.keys(node).find(key => key !== ':@');
    if (name === undefined || name.startsWith('#') || name.startsWith('?')) return node;
    const attributes = node[':@'];
    let scope = outer;
    if (attributes) {
      for (const [key, value] of Object.entries(attributes)) {
        if (key !== '@_xmlns' && !key.startsWith('@_xmlns:')) continue;
        if (scope === outer) scope = new Map(outer);
        (scope as Map<string, string>).set(key === '@_xmlns' ? '' : key.slice('@_xmlns:'.length), value);
      }
    }
    const contested = scope === outer ? outerContested : contestedIn(scope);
    const rename = (qname: string, attribute: boolean): string => {
      const colon = qname.indexOf(':');
      // An attribute of no prefix is in no namespace, and xml: is xml's
      if (attribute && colon === -1) return qname;
      const prefix = colon === -1 ? '' : qname.slice(0, colon);
      if (prefix === 'xml' || prefix === 'xmlns') return qname;
      const namespace = scope.get(prefix);
      // An undeclared prefix, as in a fragment, is read as it is
      if (namespace === undefined) return qname;
      const local = qname.slice(colon + 1);
      const own = PREFIXES.get(namespace);
      if (own !== undefined) return own ? own + ':' + local : local;
      // Another namespace's name under one of import's prefixes whose own
      // namespace another prefix has here, as an extension's w:val beside
      // x:val, where x: is WordprocessingML's, would be read as that one's,
      // or take its place, so it's given a name no XML has
      return contested.has(prefix) ? '~' + qname : qname;
    };
    let renamedAttributes: Record<string, string> | undefined;
    if (attributes) {
      renamedAttributes = {};
      for (const [key, value] of Object.entries(attributes)) renamedAttributes['@_' + rename(key.slice(2), true)] = value;
    }
    const children = node[name];
    return {
      [rename(name, false)]: Array.isArray(children) ? (children as XmlNode[]).map(child => walk(child, scope, contested)) : children,
      ...(renamedAttributes ? { ':@': renamedAttributes } : {}),
    };
  };
  return nodes.map(node => walk(node, new Map(), new Set()));
}
