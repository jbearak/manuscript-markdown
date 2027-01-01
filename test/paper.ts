import JSZip from 'jszip';
import { convertMdToDocx as exportPaper } from '../src/md-to-docx';

/** Word export of a paper without the marks of how the paper is laid out, for
 *  what import makes of a Word file that has none, as one from Word itself,
 *  or that export wrote before it had them. With them, import gives the
 *  paper back as it was, which src/round-trip.test.ts checks. */
export const convertMdToDocx: typeof exportPaper = (source, options) => exportPaper(source, { ...options, keepLayout: false });

const PARTS = ['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml'];
const MOVED = new RegExp('((?:<w:commentRangeStart [^>]*/>)*)<w:r>(<w:rPr>(?:(?!</w:rPr>)[^])*</w:rPr>)?<w:t(?: xml:space="preserve")?>([^<]+)</w:t></w:r>((?:<w:bookmarkStart w:id="(\\d+)" w:name="_Md[^"]*_0\\d+"/><w:bookmarkEnd w:id="\\5"/>)+)(?:<w:r>(\\2)<w:t(?: xml:space="preserve")?>([^<]*)</w:t>)?', 'g');
/** A part's `xml` with the bookmarks that start a paragraph first in it, as
 *  before src/text-first.ts moved them */
export const withMarksFirst = (xml: string): string => xml.replace(/<w:r><w:t>\u200B<\/w:t><\/w:r><w:bookmarkStart w:id="(\d+)" w:name="_MdStart_\1"\/><w:bookmarkEnd w:id="\1"\/>/g, '')
  .replace(MOVED, (_all, ranges: string, properties = '', first: string, marks: string, _id, _same, rest?: string) => {
    const text = first + (rest ?? '');
    return marks.replace(/_0(\d+"\/>)/g, '_$1') + ranges + '<w:r>' + properties + '<w:t' + (/^ | $/.test(text) ? ' xml:space="preserve"' : '') + '>' + text + '</w:t>' + (rest === undefined ? '</w:r>' : '');
  });

/** Word export of a paper with those first, as versions 2.3.0 and 2.3.1 wrote
 *  it, for a test that looks for its text in the file, or edits it there */
export const convertMdToOlderDocx: typeof exportPaper = async (source, options) => {
  const result = await exportPaper(source, options);
  // The one a PDF is laid out from has them first
  if (options?.format && options.format !== 'docx') return result;
  const zip = await JSZip.loadAsync(result.docx);
  for (const part of PARTS) {
    const xml = await zip.file(part)?.async('string');
    if (xml) zip.file(part, withMarksFirst(xml), { createFolders: false });
  }
  return { ...result, docx: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) };
};
