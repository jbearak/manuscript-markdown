/** The switches of a HYPERLINK field that take the argument after them:
 *  its own \l, a location, \o, a tip, and \t, a frame, and the general
 *  switches every field may have, \* for a format, \# for a number's and \@
 *  for a date's. Its \m, \n and \h, and the general \!, take none. */
const SWITCHES_WITH_ARGUMENT = new Set(['l', 'o', 't', '*', '#', '@']);

/** The address and the location, a place in what the address is of, or in the
 *  document, of a HYPERLINK field, from its instruction, or undefined for any
 *  other field. Its address is its first argument that no switch takes. A
 *  switch is a \ and the character after it, outside quotes, but for a \\,
 *  which is a backslash, as Word writes one in an argument, quoted or not, as
 *  `C:\\Docs` or `\\\\server`. In quotes, a \ escapes the character after it,
 *  and out of them, a \ or a ". */
export function hyperlinkField(instruction: string): { address?: string; location: string } | undefined {
  // Each argument, and whether it's quoted, and each switch
  const tokens: Array<{ switchName: string } | { text: string; quoted: boolean }> = [...instruction.matchAll(/"((?:[^"\\]|\\.)*)"?|\\([^\s\\])|((?:[^\s"\\]|\\\\)(?:[^\s"\\]|\\[^\s])*\\?)/g)].map(match =>
    match[2] !== undefined ? { switchName: match[2].toLowerCase() }
      : match[1] !== undefined ? { text: match[1].replace(/\\(.)/g, '$1'), quoted: true }
        : { text: (match[3] ?? '').replace(/\\([\\"])/g, '$1'), quoted: false });
  const [name] = tokens;
  if (!name || !('text' in name) || name.quoted || name.text.toUpperCase() !== 'HYPERLINK') return undefined;
  let address: string | undefined, location = '';
  for (let k = 1; k < tokens.length; k++) {
    const token = tokens[k], argument = tokens[k + 1];
    if ('text' in token) address ??= token.text;
    else if (SWITCHES_WITH_ARGUMENT.has(token.switchName) && argument && 'text' in argument) {
      if (token.switchName === 'l') location = argument.text;
      k++;
    }
  }
  return { address, location };
}
