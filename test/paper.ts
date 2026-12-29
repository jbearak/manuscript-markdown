import { convertMdToDocx as exportPaper } from '../src/md-to-docx';

/** Word export of a paper without the marks of how the paper is laid out, for
 *  what import makes of a Word file that has none, as one from Word itself,
 *  or that export wrote before it had them. With them, import gives the
 *  paper back as it was, which src/round-trip.test.ts checks. */
export const convertMdToDocx: typeof exportPaper = (source, options) => exportPaper(source, { ...options, keepLayout: false });
