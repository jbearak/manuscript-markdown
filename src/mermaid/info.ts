// Which fenced blocks are Mermaid diagrams, in a module of its own, with
// no imports, so a parser that only needs to know (the language server's)
// doesn't take in the renderer.

/** Whether a fence's info string makes its block a Mermaid diagram:
 *  `mermaid`, or Quarto's `{mermaid}`, as its first word */
export function isMermaidInfo(info: string | undefined): boolean {
  const word = (info ?? '').trim().split(/\s+/)[0] ?? '';
  return /^(mermaid|\{mermaid\})$/i.test(word);
}

/** The most characters of SVG all of a document's diagrams may draw, in
 *  the preview and in export. Each fence is bounded, but a document can
 *  repeat one hundreds of times: 300 copies of one flowchart took 90
 *  seconds to export, and 285 MB of the preview's HTML. A diagram past it
 *  stays the code it is */
export const MAX_DOCUMENT_DIAGRAM_SVG = 32_000_000;

/** Why a diagram past MAX_DOCUMENT_DIAGRAM_SVG is code */
export const TOO_MUCH_DIAGRAM_SVG = 'the document’s diagrams would draw more than ' + (MAX_DOCUMENT_DIAGRAM_SVG / 1_000_000) + ' million characters of SVG';
