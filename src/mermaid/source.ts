// A diagram's source carried in the SVG Word export writes for it, so
// import can write the fence back where the picture is: in the SVG's
// <metadata>, as an element of this extension's namespace holding the
// fence's info string and the code as written. The picture, not a
// relationship ID or a property beside it, carries it, so it survives Word
// renumbering relationships, and a picture replaced in Word (a new SVG, or
// none) imports as the picture it is.

import { decodeHtmlCharacterReferences } from '../html-entities';
import { escapeAttr, escapeText, NON_XML } from './xml';

const NAMESPACE = 'https://github.com/jbearak/manuscript-markdown/mermaid';

/** The <metadata> content holding a fence's info string and code */
export function diagramMetadata(info: string, code: string): string {
  // Without the characters XML can't hold, which no diagram needs
  return '<mm:diagram xmlns:mm="' + NAMESPACE + '" info="' + escapeAttr(info.replace(NON_XML, '')) + '">' + escapeText(code.replace(NON_XML, '')) + '</mm:diagram>';
}

/** The fence's info string and code an SVG export wrote holds, if it is one */
export function diagramSource(svg: string): { info: string; code: string } | undefined {
  if (!svg.includes(NAMESPACE)) return undefined;
  const m = /<([\w.-]+):diagram\s+xmlns:\1="([^"]*)"\s+info="([^"]*)"\s*>([^<]*)<\/\1:diagram>/.exec(svg);
  if (!m || m[2] !== NAMESPACE) return undefined;
  // XML's own references, as Word may write the text with others than ours
  const decode = (s: string) => decodeHtmlCharacterReferences(s.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/gi, '&amp;'));
  const info = decode(m[3]);
  // An info string is one line, as export writes it: one with a line end,
  // as a reference writes, would end the fence import writes it in
  if (/[\r\n]/.test(info)) return undefined;
  return { info, code: decode(m[4]).replace(/\r\n?/g, '\n') };
}

/** The fenced block of `code`, its info string `info`: backticks, or
 *  tildes where the info string has a backtick, which a backtick fence's
 *  can't hold, longer than any run of them that starts a line of the code
 *  (after up to three spaces), which alone could close it */
export function fenceMarkdown(info: string, code: string): string {
  const ch = info.includes('`') ? '~' : '`';
  const body = code.replace(/\n$/, '');
  let longest = 0;
  for (const line of body.split('\n')) {
    const m = (ch === '`' ? /^ {0,3}(`+)/ : /^ {0,3}(~+)/).exec(line);
    if (m) longest = Math.max(longest, m[1].length);
  }
  const fence = ch.repeat(Math.max(3, longest + 1));
  return fence + (info.startsWith(ch) ? ' ' : '') + info + '\n' + (body === '' ? '' : body + '\n') + fence;
}
