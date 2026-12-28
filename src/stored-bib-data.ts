// The .bib file export keeps whole in a .docx's custom properties, in chunks,
// MANUSCRIPT_BIB_DATA_1 and on (see bibDataProps in md-to-docx-custom-props.ts),
// cut from their XML before it's parsed. It can be a whole reference library,
// of tens of megabytes, where the rest of the part is a few kilobytes, and
// parsed with the rest, it takes most of an import's time and memory.
//
// Import reads what the parser would have read, whatever program saved the
// document last, as the cut is made only in a part that is all of one form,
// read from its start to its end: a list of properties, each of one value, as
// export writes it. In any other, as one with a comment, a section, a prefix
// of its own or a value of values, nothing is cut, and it's all parsed.
import { needsCanonicalPrefixes } from './import-prefixes';
import { xmlAttributeValue, xmlTextValue } from './xml-parser';

export const BIB_DATA_PREFIX = 'MANUSCRIPT_BIB_DATA_';

const START = /^\s*(?:<\?xml\s[^<>]*\?>\s*)?<Properties(?:\s+[\w:]+="[^"<>]*")*\s*>\s*/;
const PROPERTY = /<property((?:\s+[\w:]+="[^"<>]*")*)\s*>\s*(?:<(vt:\w+)>([^<]*)<\/\2>|<vt:\w+\/>)\s*<\/property>\s*/y;
const END = /<\/Properties>\s*$/y;
const CHUNK = new RegExp('^\\s+fmtid="[^"]*"\\s+pid="[^"]*"\\s+name="' + BIB_DATA_PREFIX + '(\\d+)"$');

/** The custom properties' XML, `xml`, without the .bib file's chunks, and the
 *  .bib file, or undefined where it has none, or isn't of the form above */
export function cutBibData(xml: string): { rest: string; bibtex: string } | undefined {
  if (!xml.includes(BIB_DATA_PREFIX)) return undefined;
  const start = START.exec(xml);
  if (!start) return undefined;
  const chunks: Array<{ index: number; value: string }> = [];
  let rest = '', copied = 0;
  let at = start[0].length;
  for (;;) {
    PROPERTY.lastIndex = at;
    const property = PROPERTY.exec(xml);
    if (!property) break;
    const [read, attributes, type, value] = property;
    // As the parser reads its name, which can have a reference in it, and
    // which drops one to a character XML has no place for
    if (xmlAttributeValue(attributes, true).includes(BIB_DATA_PREFIX)) {
      const index = CHUNK.exec(attributes)?.[1];
      if (index === undefined || type !== 'vt:lpwstr') return undefined;
      chunks.push({ index: parseInt(index, 10), value: xmlTextValue(value, true) });
      rest += xml.slice(copied, at);
      copied = at + read.length;
    }
    at += read.length;
  }
  END.lastIndex = at;
  rest += xml.slice(copied);
  if (chunks.length === 0 || !END.test(xml) || needsCanonicalPrefixes(rest)) return undefined;
  // Word can write the properties in another order
  return { rest, bibtex: chunks.sort((a, b) => a.index - b.index).map(chunk => chunk.value).join('') };
}
