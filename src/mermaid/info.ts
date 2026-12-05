// Which fenced blocks are Mermaid diagrams, in a module of its own, with
// no imports, so a parser that only needs to know (the language server's)
// doesn't take in the renderer.

/** Whether a fence's info string makes its block a Mermaid diagram:
 *  `mermaid`, or Quarto's `{mermaid}`, as its first word */
export function isMermaidInfo(info: string | undefined): boolean {
  const word = (info ?? '').trim().split(/\s+/)[0] ?? '';
  return /^(mermaid|\{mermaid\})$/i.test(word);
}
