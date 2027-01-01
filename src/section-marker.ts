// The comments a section's text goes between on its way to Word and back (see
// markdown-embed-import.ts), each with an ID of the section's own. Word gets
// none of their text, as Word for the web shows hidden text: each is a hidden
// bookmark there, in a paragraph of its own, and import puts the comment back
// before it reads anything. Exports before that wrote its text, hidden.
import { pushAll, spliceAll } from './arrays';
import { HIDDEN_START } from './inline-html-comments';
import { asExported } from './libreoffice';
import { asXmlNodes, type XmlNode } from './omml';

export const UUID = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
/** The comment before a section's text, and the one after it */
export const SECTION_MARKER = new RegExp('^<!-- /?mm-section-' + UUID + ' -->$');
/** The one before the text of the section with an ID, or after it. Two are
 *  around it, so adding and removing paragraphs in Word never shifts an index
 *  into the next file. */
export function sectionMarker(id: string, end = false): string {
  return '<!-- ' + (end ? '/' : '') + 'mm-section-' + id + ' -->';
}

/** The number a section's marks have, the end of its ID, which no section of
 *  another paper has, as text pasted from one can bring its marks */
const numberOf = (id: string): number => parseInt(id.slice(-12), 16);
/** The name of the bookmark for `marker`, one of those comments: how many
 *  zero-width spaces start it as import reads it (see hiddenCommentSpaces in
 *  md-to-docx.ts), then that number, in the form of export's other marks,
 *  which LibreOffice renames in notes (see asExported) */
export const sectionMarkName = (marker: string, spaces: number): string =>
  (marker.startsWith('<!-- /') ? '_MdEnd' : '_MdSec') + spaces + numberOf(marker.slice(0, -' -->'.length)) + '_0';
const MARK_NAME = /^_Md(Sec|End)(\d)(\d+)_\d+$/;
export const HAS_SECTION_MARK = /_Md(?:Sec|End)\d/;

/** Puts the comments back in `nodes`, a part's, as hidden text in place of
 *  their bookmarks, after the others there, as a paragraph's own mark. The
 *  document can have lost its `sections`, which import says then. One of a
 *  section they lack came with text from another paper, and goes. */
export function putBackSectionMarkers(nodes: XmlNode[], sections: ReadonlyArray<{ id: string }> | undefined): void {
  const ids = sections && new Map(sections.map(({ id }) => [numberOf(id), id]));
  const pending = [nodes];
  while (pending.length > 0) {
    const siblings = pending.pop()!, out: XmlNode[] = [], held: XmlNode[] = [];
    let isMarked = false;
    for (const node of siblings) {
      const [, kind, spaces, number] = node['w:bookmarkStart'] === undefined ? [] : MARK_NAME.exec(asExported(String(node[':@']?.['@_w:name'] ?? ''))) ?? [];
      if (kind) {
        isMarked = true;
        const id = ids ? ids.get(Number(number)) : '00000000-0000-4000-8000-000000000000';
        if (id) held.push({ 'w:r': [{ 'w:rPr': [{ 'w:vanish': [] }] }, { 'w:t': [{ '#text': HIDDEN_START + '\u200B'.repeat(Number(spaces)) + sectionMarker(id, kind === 'End') }] }] });
        continue;
      }
      if (node['w:bookmarkStart'] === undefined && node['w:bookmarkEnd'] === undefined) pushAll(out, held.splice(0));
      out.push(node);
      for (const value of Object.values(node)) if (Array.isArray(value)) pending.push(asXmlNodes(value));
    }
    if (isMarked) spliceAll(siblings, 0, siblings.length, [...out, ...held]);
  }
}
