// The line ends Markdown has, which our parser's normalize rule, by this, and
// markdown-it's turn into \n before they read any block: a \r\n, a \r alone
// or a \n.
const NEWLINES_RE = /\r\n?|\n/g;

/** `text` with each line end markdown-it reads as \n, as it reads it. Each
 *  step before markdown-it, on export and in the preview, reads the text
 *  after this, so it splits lines where markdown-it does. Line numbers stay
 *  the same, as each line end is one */
export function normalizeNewlines(text: string): string {
  return text.includes('\r') ? text.replace(NEWLINES_RE, '\n') : text;
}

/** Split at each line ending, keeping the CR of CRLF so a line's length
 *  plus one still advances to the next line in the original source. */
export function splitLinesKeepingOffsets(text: string): string[] {
  return text.split(/\n|\r(?!\n)/);
}

/** What a file has that its text, as it's read, lacks */
export interface FileForm { bom?: true; crlf?: true }

/** What `file`, a file's text as it is, has that it lacks as it's read, or
 *  undefined with nothing. One with line ends of both kinds has neither. */
export function fileFormOf(file: string): FileForm | undefined {
  const crlf = file.includes('\r\n') && !/(?<!\r)\n|\r(?!\n)/.test(file), bom = file.startsWith('\uFEFF');
  return crlf || bom ? { ...bom ? { bom } : {}, ...crlf ? { crlf } : {} } : undefined;
}

/** `text` as a file of that form has it */
export const asFile = (text: string, form: FileForm | undefined): string =>
  (form?.bom ? '\uFEFF' : '') + (form?.crlf ? text.replace(/\r?\n/g, '\r\n') : text);

/** Whether `read`, from a document, is a file's form */
export const isFileForm = (read: unknown): read is FileForm => typeof read === 'object' && read !== null
  && [(read as FileForm).bom, (read as FileForm).crlf].every(on => on === undefined || on === true);
