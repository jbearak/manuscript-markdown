// --- Implementation notes ---
// - Verbatim fields bypass whitespace collapsing, brace stripping, TeX decoding, NFC normalization, and serialization escaping.
// - TeX decoding reads standard text accents, the letters and symbols of text commands (\ss, \textregistered), ties, empty groups, dashes and quotes, and \url's argument, outside math, but only the accents in names (author, editor); unknown commands remain literal.
// - Escaping writes an empty group between the hyphens and quotes TeX would join, as -{}-, but not in names, so a value reads back as it was.
// - A decoded field but a name's is kept as TeX too (BibtexEntry.texFields), with \{ \} \\ \$ escaped, which the language server reads (bibtexFieldAsPlainText); `fields` holds its text (bibtexTexAsText).
// - Each field's value is kept as the .bib file writes it too (BibtexEntry.writtenFields), in its braces or quotes, for a reader that needs the TeX the parser reads away, as export's pubstate does.
// - Non-command braces remain intact; braces owned by recognized accent expressions and text symbols are consumed.
// - Entry scanning: count consecutive preceding backslashes before `"` to detect quote-state correctly.
// - Scanner literals: compare input[k] against '\\' (one char), not '\\\\' (two-char runtime string).

export interface BibtexEntry {
  type: string;
  key: string;
  /** Each field's value as text, as citeproc and the rest read it */
  fields: Map<string, string>;
  /** Each decoded field's value as the parser read it, as TeX: as its text
   *  in `fields`, but with its escaped braces, backslashes and dollar signs,
   *  as \{, kept escaped, so a group's braces, a command's backslash and
   *  math's $ are told from the characters (see bibtexTexAsText). Not a
   *  name's, which reads as text, nor a field read as written
   *  (VERBATIM_BIBTEX_FIELDS). */
  texFields?: Map<string, string>;
  /** Each field's value as the .bib file writes it, in its braces or quotes,
   *  the first part of a concatenation, which the parser reads: the TeX
   *  around its text that the parser reads away, as the group that holds
   *  the whole of {{inpress}}, or the \url of \url{inpress} */
  writtenFields?: Map<string, string>;
  zoteroKey?: string;
  zoteroUri?: string;
}

/** BibTeX fields whose payloads are opaque identifiers or paths. */
const VERBATIM_BIBTEX_FIELDS: ReadonlySet<string> = new Set([
  'doi', 'url', 'isbn', 'issn', 'file', 'zotero-key', 'zotero-uri',
]);

const AUTHOR_FIELDS: ReadonlySet<string> = new Set(['author', 'editor']);

/** Strip a single outer brace pair if it wraps the entire string.
 *  Scans left-to-right with a depth counter starting at 1 (after the opening '{').
 *  If depth first reaches 0 at the last character, the outer pair wraps the whole
 *  string and is stripped. Otherwise the string is returned unchanged.
 *  Examples:
 *    '{My Title}'        → 'My Title'   (single wrapping pair — strip)
 *    '{The {RNA} Paradox}' → 'The {RNA} Paradox' (single wrapping pair — strip, inner group preserved)
 *    '{a}{b}'            → '{a}{b}'     (two separate groups — keep)
 *    '{}'                → ''           (empty pair — strip)
 */
export function stripOuterBraces(s: string): string {
  if (s.length < 2 || s[0] !== '{' || s[s.length - 1] !== '}') {
    return s;
  }
  let depth = 1;
  for (let i = 1; i < s.length - 1; i++) {
    if (s[i] === '{') {
      depth++;
    } else if (s[i] === '}') {
      depth--;
      if (depth === 0) {
        // Outer '{' closed before the last character — not a single wrapping pair
        return s;
      }
    }
  }
  // depth === 1 here; the last '}' closes it → single wrapping pair
  return s.slice(1, -1);
}

/** Remove every brace pair that wraps the whole value, tolerating whitespace
 *  between layers (`{ {x} }`), in linear time.
 *
 *  `stripOuterBraces` rescans from the start for each pair it removes, so
 *  calling it in a loop is quadratic — a value wrapped in tens of thousands of
 *  pairs would block a command for seconds.  Instead every brace is paired
 *  with its partner once, up front, and layers are peeled by moving a window
 *  inward.
 *
 *  The pairing is explicit — each opener matched to its own closer — because
 *  every shortcut tried here has credited a leading brace with a closer that
 *  belonged to a different brace, turning `{10.1/a}{b}` into a manufactured
 *  value.  On unbalanced input nothing is stripped, since pairing is
 *  meaningless there.  A differential test in bibtex-parser.test.ts holds this
 *  function to `stripOuterBraces` looped to a fixed point. */
export function stripWrappingBraces(value: string): string {
  // closerOf[i] = index of the closer paired with the opener at index i.
  const closerOf = new Map<number, number>();
  const openers: number[] = [];
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '{') openers.push(i);
    else if (value[i] === '}') {
      const opener = openers.pop();
      if (opener === undefined) return value;
      closerOf.set(opener, i);
    }
  }
  if (openers.length > 0) return value;

  let lo = 0;
  let hi = value.length;
  for (;;) {
    while (lo < hi && /\s/.test(value[lo])) lo++;
    while (hi > lo && /\s/.test(value[hi - 1])) hi--;
    // The window is wrapped exactly when its first character is an opener
    // whose own closer is its last character.
    if (value[lo] !== '{' || closerOf.get(lo) !== hi - 1) break;
    lo++;
    hi--;
  }
  return value.slice(lo, hi);
}

interface DecodedCommand {
  value: string;
  nextIndex: number;
}

interface AccentBase {
  value: string;
  nextIndex: number;
}

const BIBTEX_ACCENT_MARKS: Readonly<Record<string, string>> = Object.freeze({
  '`': '̀',
  "'": '́',
  '^': '̂',
  '~': '̃',
  '=': '̄',
  'u': '̆',
  '.': '̇',
  '"': '̈',
  'r': '̊',
  'H': '̋',
  'v': '̌',
  'd': '̣',
  'c': '̧',
  'k': '̨',
  'b': '̱',
});

const BIBTEX_LITERAL_COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ['\\textasciitilde{}', '~'],
  ['\\textasciicircum{}', '^'],
];

// And, outside names, where they stay as on main, a tilde's and a
// circumflex's accents on nothing, which LaTeX prints as the characters,
// as pandoc reads them
const BIBTEX_TEXT_LITERAL_COMMANDS: ReadonlyArray<readonly [string, string]> = BIBTEX_LITERAL_COMMANDS.concat([
  ['\\~{}', '~'],
  ['\\^{}', '^'],
]);

// The commands of letters and symbols LaTeX prints in text, as the
// characters it prints, as citation-js reads them. \SS isn't one: pandoc
// drops it, as a command it doesn't know, and it stays as written, as such
// a command does here. Nor are the commands of a brace and a dollar sign,
// which read as escapes (see BIBTEX_TEX_SYMBOLS), nor of the other
// characters that are BibTeX's or TeX's syntax, which stay as written: a
// backslash (\textbackslash), whose escape, \\, LaTeX reads as a line
// break; a tie and a circumflex (\textasciitilde, \textasciicircum); and
// the quotes that make a ligature in pairs (\textquotesingle,
// \textasciigrave). Nor the
// commands of characters that complete markup citeproc reads in a field:
// brackets, which make a tag of formatting with text written as it is, as
// <i\textgreater{} does, which citeproc reads as italic and drops
// (\textless, \textgreater), and a straight double quote, which it reads
// as a quotation mark and curls (\textquotedbl).
export const BIBTEX_TEXT_SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
  ss: '\u00DF', o: '\u00F8', O: '\u00D8', aa: '\u00E5', AA: '\u00C5',
  ae: '\u00E6', AE: '\u00C6', oe: '\u0153', OE: '\u0152', l: '\u0142', L: '\u0141',
  i: '\u0131', j: '\u0237', dh: '\u00F0', DH: '\u00D0', th: '\u00FE', TH: '\u00DE',
  dj: '\u0111', DJ: '\u0110', ng: '\u014B', NG: '\u014A', ij: '\u0133', IJ: '\u0132',
  textregistered: '\u00AE', copyright: '\u00A9', textcopyright: '\u00A9', texttrademark: '\u2122',
  textservicemark: '\u2120', textcircledP: '\u2117', dag: '\u2020', ddag: '\u2021',
  textdagger: '\u2020', textdaggerdbl: '\u2021', S: '\u00A7', P: '\u00B6',
  textsection: '\u00A7', textparagraph: '\u00B6', pounds: '\u00A3', textsterling: '\u00A3',
  texteuro: '\u20AC', textyen: '\u00A5', textcent: '\u00A2', textcurrency: '\u00A4',
  textflorin: '\u0192', textendash: '\u2013', textemdash: '\u2014', textbullet: '\u2022',
  textperiodcentered: '\u00B7', textellipsis: '\u2026', ldots: '\u2026', dots: '\u2026',
  textquoteleft: '\u2018', textquoteright: '\u2019', textquotedblleft: '\u201C', textquotedblright: '\u201D',
  quotesinglbase: '\u201A', quotedblbase: '\u201E', guillemotleft: '\u00AB', guillemotright: '\u00BB',
  guillemetleft: '\u00AB', guillemetright: '\u00BB', guilsinglleft: '\u2039', guilsinglright: '\u203A',
  textexclamdown: '\u00A1', textquestiondown: '\u00BF', textdegree: '\u00B0', textperthousand: '\u2030',
  textpertenthousand: '\u2031', textmu: '\u00B5', textonehalf: '\u00BD', textonequarter: '\u00BC',
  textthreequarters: '\u00BE', textonesuperior: '\u00B9', texttwosuperior: '\u00B2', textthreesuperior: '\u00B3',
  texttimes: '\u00D7', textdiv: '\u00F7', textpm: '\u00B1', textminus: '\u2212',
  textlnot: '\u00AC', textordfeminine: '\u00AA', textordmasculine: '\u00BA', textbrokenbar: '\u00A6',
  textbardbl: '\u2016', textnumero: '\u2116', textcelsius: '\u2103', textohm: '\u03A9',
  textestimated: '\u212E', textreferencemark: '\u203B', textleftarrow: '\u2190', textrightarrow: '\u2192',
  textuparrow: '\u2191', textdownarrow: '\u2193', textasteriskcentered: '\u2217', textvisiblespace: '\u2423',
  textasciiacute: '\u00B4', textasciidieresis: '\u00A8', textasciimacron: '\u00AF',
  textbar: '|', textunderscore: '_',
});

// The commands of the characters that are BibTeX's or TeX's syntax a
// value as TeX keeps escaped (see BibtexEntry.texFields), as those
// escapes, whose text is the character: a brace, which the field scanner
// counts, escaped or not, so a brace alone is written back as its command
// (see escapeBibtexText), and a dollar sign, which starts math. Not in
// names, which keep them as written, as on main, as the names' split counts
// a brace.
const BIBTEX_TEX_SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
  textbraceleft: '\\{',
  textbraceright: '\\}',
  textdollar: '\\' + '$',
});

// A text symbol's command, as \ss, and what ends it: an empty group, as in
// \ss{}, or the spaces and tabs after it, which TeX reads as the command's
// end, but not a note's line end or a no-break space, which it reads as a
// character
const TEXT_SYMBOL_AT = /\\([A-Za-z]+)(?![A-Za-z])(\{\}|[ \t]*)/y;

/** Decode a text symbol's command at slashIndex, as \ss, \ss{} or \ss and
 *  the spaces after it, outside names, as TeX (see BIBTEX_TEX_SYMBOLS) */
function tryDecodeTextSymbolAt(input: string, slashIndex: number): DecodedCommand | undefined {
  TEXT_SYMBOL_AT.lastIndex = slashIndex;
  const symbol = TEXT_SYMBOL_AT.exec(input);
  if (!symbol) return undefined;
  const value = Object.prototype.hasOwnProperty.call(BIBTEX_TEXT_SYMBOLS, symbol[1])
    ? BIBTEX_TEXT_SYMBOLS[symbol[1]]
    : Object.prototype.hasOwnProperty.call(BIBTEX_TEX_SYMBOLS, symbol[1]) ? BIBTEX_TEX_SYMBOLS[symbol[1]] : undefined;
  if (value === undefined) return undefined;
  return { value, nextIndex: slashIndex + symbol[0].length };
}

const BIBTEX_SIMPLE_ESCAPES: Readonly<Record<string, string>> = Object.freeze({
  '&': '&',
  '%': '%',
  '$': '$',
  '#': '#',
  '_': '_',
  '{': '{',
  '}': '}',
  '\\': '\\',
});

// The escapes a field's value as TeX keeps (see BibtexEntry.texFields)
const BIBTEX_KEPT_ESCAPE = /^[{}\\$]$/;

/** A field's value as plain text, as the language server shows it: its
 *  groups' text without their braces, and its escaped braces, backslashes
 *  and dollar signs as the characters, so {RNA} is RNA and \{RNA\} {RNA}.
 *  A value with no TeX (see BibtexEntry.texFields), as a name's, or one
 *  whose text has changed since it was read, without its braces, as the
 *  language server showed a title. */
export function bibtexFieldAsPlainText(entry: BibtexEntry, fieldName: string): string | undefined {
  const value = entry.fields.get(fieldName);
  if (value === undefined) return undefined;
  const tex = entry.texFields?.get(fieldName);
  if (tex === undefined || bibtexTexAsText(tex) !== value) return value.replace(/[{}]/g, '');
  return tex.replace(/\\([{}\\$])|[{}]/g, (_brace, escaped: string | undefined) => escaped ?? '');
}

/** A name list, as an author or editor field holds one, split into its
 *  names as BibTeX splits it: at an `and` in any case (and, AND, And)
 *  between spaces, outside every group. So {Barnes AND Noble} and
 *  Barnes {AND} Noble are one name each, and so is Doe~and~Smith, whose
 *  ties aren't spaces. The parsed value has its whitespace run together
 *  into single spaces already. */
export function splitAuthorString(authorString: string): string[] {
  const result: string[] = [];
  let depth = 0;
  let start = 0;
  const sep = ' and ';
  for (let i = 0; i < authorString.length; i++) {
    if (authorString[i] === '{') { depth++; continue; }
    if (authorString[i] === '}') { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0 && authorString.slice(i, i + sep.length).toLowerCase() === sep) {
      result.push(authorString.slice(start, i).trim());
      i += sep.length - 1;
      start = i + 1;
    }
  }
  result.push(authorString.slice(start).trim());
  return result.filter(s => s.length > 0);
}

/** `value`, a name of a list (see splitAuthorString), with each `~`
 *  outside its groups a space, as BibTeX splits a name's words at a tie
 *  (bibtex.web, sep_char), but not an escaped one, as \~{} or an accent's
 *  \~n. With `inGroups`, a `~` in a group, as {Barnes~Noble}, is a space
 *  too, as TeX shows it, which splits no word there. */
export function tiesAsSpaces(value: string, inGroups = false): string {
  let depth = 0;
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '\\') {
      out += c + (value[i + 1] ?? '');
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    out += c === '~' && (depth === 0 || inGroups) ? ' ' : c;
  }
  return out;
}

/** A name list's value, as the entry's `fields` holds it, but with each
 *  tilde written as its command, \textasciitilde{}, which reads as ~ there
 *  as a tie does, as `tilde`, so the ties can be read apart from it (see
 *  tiesAsSpaces). Where they can't, as in a value made by concatenation,
 *  the value as `fields` holds it. */
export function bibtexNamesWithTildesAs(entry: BibtexEntry, field: string, tilde: string): string | undefined {
  const parsed = entry.fields.get(field);
  const written = entry.writtenFields?.get(field);
  if (parsed === undefined || written === undefined || !AUTHOR_FIELDS.has(field)) return parsed;
  if (!written.includes('\\textasciitilde{}') || !/^\{[\s\S]*\}$|^"[\s\S]*"$/.test(written)) return parsed;
  // The command where no backslash escapes its own
  const marked = written.slice(1, -1).replace(/(?<!\\)((?:\\\\)*)\\textasciitilde\{\}/g, (_command, before: string) => before + tilde);
  const { text } = decodeBibtexFieldValue(field, marked, written.startsWith('{'));
  return text.split(tilde).join('~') === parsed ? text : parsed;
}

/** A part of a name as plain text, as Zotero stores it: every command the
 *  parser reads in other fields read too, as \o in Flat{\o}, which it leaves
 *  in names (see decodeBibtexText), and then its groups' braces dropped and
 *  its escaped braces, backslashes and dollar signs as the characters. */
export function bibtexNamePartAsPlainText(part: string): string {
  return decodeBibtexText(part).replace(/\\([{}\\$])|[{}]/g, (_brace, escaped: string | undefined) => escaped ?? '');
}

/** A field's value as TeX (see BibtexEntry.texFields) as text, as citeproc
 *  reads it: its escaped braces, backslashes and dollar signs as the
 *  characters */
export function bibtexTexAsText(tex: string): string {
  return tex.replace(/\\([{}\\$])/g, '$1');
}

/** Whether the tags in `text`, as <i> and </i>, pair, each one opened in
 *  it closed in it */
function tagsPair(text: string): boolean {
  const open: string[] = [];
  // The name's whole run of word characters, which (?![\w-]) pins, so
  // [^<>]* doesn't take its end back a character at a time, which a long
  // name with no > after it made quadratic
  for (const [tag, closing, name] of text.matchAll(/<(\/?)([a-zA-Z][\w-]*)(?![\w-])[^<>]*>/g)) {
    if (tag.endsWith('/>')) continue;
    if (!closing) open.push(name.toLowerCase());
    else if (open.pop() !== name.toLowerCase()) return false;
  }
  return open.length === 0;
}

/** A field's value as TeX (see BibtexEntry.texFields) as text, as
 *  bibtexTexAsText reads it, but with each group's braces, which keep its
 *  case in BibTeX, as {RNA}'s, taken off, and its text between `open` and
 *  `close`, as citeproc's <span class="nocase"> and </span>. A group stays
 *  as written where TeX reads it otherwise than as text, as the parser
 *  doesn't read it yet: a command's argument, after its name, its star or
 *  another of its arguments, in brackets too, as in \foo{B},
 *  \textcolor{red}{x}, \textcolor[rgb]{1,0,0}{x} or \enquote*{x}; a group with a
 *  command in it, as {\em x}; or one in math or in a \url's argument read
 *  as written (see readUrlsAndMath). So does one whose tags, as <i>'s,
 *  don't pair, between `open` and `close`, which would cross them. A group
 *  in a group is its text. */
export function bibtexGroupsAsText(tex: string, open = '', close = ''): string {
  const { spans } = readUrlsAndMath(tex);
  // Where the group each { opens ends, of the braces no \ escapes
  const ends = new Map<number, number>();
  const opens: number[] = [];
  for (let i = 0; i < tex.length; i++) {
    if (tex[i] === '\\') i++;
    else if (tex[i] === '{') opens.push(i);
    else if (tex[i] === '}' && opens.length > 0) ends.set(opens.pop()!, i);
  }
  let out = '';
  let span = 0;
  // Whether a command could take a group next: after its name, or after a
  // group it could take, with spaces between
  let argument = false;
  let i = 0;
  while (i < tex.length) {
    while (span < spans.length && spans[span][1] <= i) span++;
    if (span < spans.length && spans[span][0] <= i) {
      out += bibtexTexAsText(tex.slice(i, spans[span][1]));
      i = spans[span][1];
      argument = false;
      continue;
    }
    const end = ends.get(i);
    if (tex[i] === '\\') {
      let next = i + 2;
      if (isAsciiLetter(tex[i + 1] ?? '')) while (next < tex.length && isAsciiLetter(tex[next])) next++;
      out += bibtexTexAsText(tex.slice(i, next));
      argument = isAsciiLetter(tex[i + 1] ?? '');
      i = next;
    } else if (end !== undefined) {
      const group = tex.slice(i, end + 1);
      // Or, between `open` and `close`, one whose tags don't pair, as in
      // {<i>RNA} study</i>, which they'd cross, as citeproc shows them as text
      const asWritten = argument || group.replace(/\\[{}\\$]/g, '').includes('\\')
        || (span < spans.length && spans[span][0] < end) || (open !== '' && !tagsPair(group));
      out += asWritten ? bibtexTexAsText(group) : open + group.slice(1, -1).replace(/\\([{}\\$])|[{}]/g, (_brace, escaped: string | undefined) => escaped ?? '') + close;
      // And after a command's argument, it could take another
      i = end + 1;
    } else if (argument && (tex[i] === '*' || tex[i] === '[')) {
      // A command's star, or an argument in brackets, after which it could
      // take a group still, as \textcolor[rgb]{1,0,0}{RNA} or \enquote*{RNA}:
      // as written, to the bracket that ends it, past its groups
      let next = i + 1;
      while (tex[i] === '[' && next < tex.length && tex[next] !== ']') next = tex[next] === '\\' ? next + 2 : (ends.get(next) ?? next) + 1;
      next = Math.min(tex[i] === '[' ? next + 1 : next, tex.length);
      out += bibtexTexAsText(tex.slice(i, next));
      i = next;
    } else {
      out += tex[i];
      if (tex[i] !== ' ' && tex[i] !== '\t') argument = false;
      i++;
    }
  }
  return out;
}

function isAsciiLetter(char: string): boolean {
  return /^[A-Za-z]$/.test(char);
}

function readUnicodeLetter(input: string, index: number): AccentBase | undefined {
  if (index >= input.length) return undefined;
  const codePoint = input.codePointAt(index);
  if (codePoint === undefined) return undefined;
  const value = String.fromCodePoint(codePoint);
  if (!/^\p{L}$/u.test(value)) return undefined;
  return { value, nextIndex: index + value.length };
}

function readAccentBase(input: string, index: number): AccentBase | undefined {
  if (input[index] === '\\' && (input[index + 1] === 'i' || input[index + 1] === 'j')) {
    const commandEnd = index + 2;
    if (!isAsciiLetter(input[commandEnd] ?? '')) {
      return { value: input[index + 1], nextIndex: commandEnd };
    }
  }
  return readUnicodeLetter(input, index);
}

function readAccentTarget(input: string, index: number): AccentBase | undefined {
  if (input[index] !== '{') return readAccentBase(input, index);

  const base = readAccentBase(input, index + 1);
  if (!base || input[base.nextIndex] !== '}') return undefined;
  return { value: base.value, nextIndex: base.nextIndex + 1 };
}

function tryDecodeLiteralCommandAt(input: string, slashIndex: number, names: boolean): DecodedCommand | undefined {
  for (const [source, value] of names ? BIBTEX_LITERAL_COMMANDS : BIBTEX_TEXT_LITERAL_COMMANDS) {
    if (input.startsWith(source, slashIndex)) {
      return { value, nextIndex: slashIndex + source.length };
    }
  }
  return undefined;
}

function tryDecodeTieAccent(input: string, targetIndex: number): DecodedCommand | undefined {
  if (input[targetIndex] !== '{') return undefined;
  const first = readUnicodeLetter(input, targetIndex + 1);
  if (!first) return undefined;
  const second = readUnicodeLetter(input, first.nextIndex);
  if (!second || input[second.nextIndex] !== '}') return undefined;
  return {
    value: (first.value + '͡' + second.value).normalize('NFC'),
    nextIndex: second.nextIndex + 1,
  };
}

/** Decode one supported accent command beginning at slashIndex.  Recognition is
 *  transactional: malformed or unsupported commands consume nothing. */
function tryDecodeAccentAt(input: string, slashIndex: number): DecodedCommand | undefined {
  if (input[slashIndex] !== '\\' || slashIndex + 1 >= input.length) return undefined;

  const commandStart = slashIndex + 1;
  let commandEnd = commandStart + 1;
  if (isAsciiLetter(input[commandStart])) {
    while (commandEnd < input.length && isAsciiLetter(input[commandEnd])) commandEnd++;
  }

  const command = input.slice(commandStart, commandEnd);
  let targetIndex = commandEnd;
  if (isAsciiLetter(input[commandStart])) {
    while (targetIndex < input.length && /\s/.test(input[targetIndex])) targetIndex++;
  }

  if (command === 't') return tryDecodeTieAccent(input, targetIndex);

  if (!Object.prototype.hasOwnProperty.call(BIBTEX_ACCENT_MARKS, command)) {
    return undefined;
  }
  const combiningMark = BIBTEX_ACCENT_MARKS[command];

  const target = readAccentTarget(input, targetIndex);
  if (!target) return undefined;
  return {
    value: (target.value + combiningMark).normalize('NFC'),
    nextIndex: target.nextIndex,
  };
}

/** Where each \url's argument in `text` ends, by the index of its \, and
 *  the spans read as written but for their accents, symbols and escapes,
 *  as main reads them: math, a pair of $, as in $x~y$, or of two, outside
 *  the \url arguments and not escaped, and a \url whose argument's braces,
 *  counting the escaped ones, don't pair, as in \url{\}x\{}, whose argument
 *  as it prints, }x{, the .bib file written back would hold escaped, which
 *  the scanner counts, so the entry would read on past its end. In inline
 *  math, a $ ends it, the first of two too, and in display math, a $ alone
 *  is math's. A $ that ends nothing starts no math. Read in one pass, with
 *  each group's end found once, so it takes linear time. */
function readUrlsAndMath(text: string): { urls: Map<number, number>; spans: Array<[number, number]> } {
  const urls = new Map<number, number>();
  const spans: Array<[number, number]> = [];
  if (!/[$\\]/.test(text)) return { urls, spans };
  // Where the group each { opens ends, counting the braces no \ escapes
  const closes = new Map<number, number>();
  if (text.includes('\\url')) {
    const open: number[] = [];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === '{') open.push(i);
      else if (text[i] === '}' && open.length > 0) closes.set(open.pop()!, i);
    }
  }
  const maths: Array<[number, number]> = [];
  // The \url arguments whose braces don't pair, whether or not a $ before
  // them starts math, which only a $ after them can tell
  const unpaired: Array<[number, number]> = [];
  let start = -1;
  let display = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\\') {
      URL_AT.lastIndex = i;
      const url = URL_AT.exec(text);
      const close = url ? closes.get(i + url[0].length - 1) : undefined;
      if (close !== undefined) {
        if (bracesPair(text, i + url![0].length, close)) urls.set(i, close + 1);
        else unpaired.push([i, close + 1]);
        i = close;
      } else {
        i++;
      }
    } else if (char === '$') {
      const two = text[i + 1] === '$';
      if (start < 0) {
        start = i;
        display = two;
        if (two) i++;
      } else if (!display || two) {
        maths.push([start, i + (display ? 2 : 1)]);
        start = -1;
        if (display) i++;
      }
    }
  }
  // In order, with each in math left to the math's span
  let math = 0;
  for (const url of unpaired) {
    while (math < maths.length && maths[math][1] <= url[0]) spans.push(maths[math++]);
    if (math === maths.length || maths[math][0] > url[0]) spans.push(url);
  }
  while (math < maths.length) spans.push(maths[math++]);
  return { urls, spans };
}

/** Whether the braces in text from `from` to `to`, escaped ones too, pair,
 *  as the scanner counts them */
function bracesPair(text: string, from: number, to: number): boolean {
  let depth = 0;
  for (let i = from; i < to; i++) {
    if (text[i] === '\\' && text[i + 1] !== '{' && text[i + 1] !== '}') i++;
    else if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

// TeX's ligatures, as LaTeX prints them, the longest first
const BIBTEX_LIGATURES: ReadonlyArray<readonly [string, string]> = [
  ['---', '\u2014'],
  ['--', '\u2013'],
  ['``', '\u201C'],
  ["''", '\u201D'],
];

// The \url command and the { of its argument, after the spaces TeX skips
const URL_AT = /\\url(?![A-Za-z])[ \t]*\{/y;

/** A \url's argument, a URL, as it prints, with the characters BibTeX's
 *  syntax has a \ escape, as \_ and \%, unescaped, as pandoc reads it, as
 *  TeX (see BibtexEntry.texFields): its braces, backslashes and dollar
 *  signs, which are characters in a URL, escaped, as \{ */
function urlAsPrinted(argument: string): string {
  return argument.replace(/\\([&%#_~^])|\\[{}\\$]|[\\{}$]/g, (match, char: string | undefined) =>
    char ?? (match.length === 2 ? match : '\\' + match));
}

/** The end of the command this doesn't know at `slash`, as \foo or \-,
 *  with the empty group that ends it, as in \foo{}, whose braces are its */
function unknownCommandEnd(input: string, slash: number): number {
  let end = slash + 1;
  if (isAsciiLetter(input[end] ?? '')) {
    while (end < input.length && isAsciiLetter(input[end])) end++;
  } else if (end < input.length) {
    end++;
  }
  return input.startsWith('{}', end) ? end + 2 : end;
}

// A run of characters decodeBibtexText reads as themselves wherever they
// are, copied whole, as nearly all of an abstract is: any but those its
// loop looks for, which a new one there must be added to
const PLAIN_RUN_AT = /[^{\\\-`'~]+/y;

/** Decode standard BibTeX/TeX text accents and text symbols while retaining
 *  every brace that is not proven to belong solely to a recognized accent
 *  expression or text symbol. A tie, ~, is a no-break space, an empty
 *  group, {}, nothing, and a ligature, as -- or ``, the dash or quotation
 *  mark LaTeX prints, but not in math or a \url's argument, which prints
 *  as written (see readUrlsAndMath), nor, for an empty group, where a
 *  command could take it as an argument (see ArgumentContext), as in
 *  \foo{} or \textcolor{red}{}. In a list of `names`, only the accents are
 *  read, as on main: BibTeX splits the names, splits a name's words at its
 *  ties, and reads each word's case, before TeX reads a command, so a name
 *  would need the rest read once it's split, and serializeBibtex to write
 *  back what was read, a later step's. */
function decodeBibtexText(input: string, names = false): string {
  let output = '';
  let index = 0;
  // Whether a command could take a group next as its argument, kept as the
  // value is read (see ArgumentContext)
  const context = new ArgumentContext();
  const emit = (text: string) => {
    output += text;
    if (!names) context.add(text);
  };
  const { urls, spans } = names ? { urls: new Map<number, number>(), spans: [] } : readUrlsAndMath(input);
  // The span read as written at or after index
  let span = 0;

  while (index < input.length) {
    PLAIN_RUN_AT.lastIndex = index;
    const plain = PLAIN_RUN_AT.exec(input);
    if (plain) {
      emit(plain[0]);
      index += plain[0].length;
      continue;
    }
    while (span < spans.length && spans[span][1] <= index) span++;
    const asWritten = span < spans.length && spans[span][0] <= index;

    if (input[index] === '{') {
      // Whether a command could take the group as its argument, as read so
      // far (see ArgumentContext), where an accent's or symbol's group keeps
      // its braces, as in \textit{\b{x}}, \textit{x̱}, not \textitx̱
      const argument = !names && context.open;
      const grouped = argument ? undefined : tryDecodeAccentAt(input, index + 1);
      if (grouped && input[grouped.nextIndex] === '}') {
        emit(grouped.value);
        index = grouped.nextIndex + 1;
        continue;
      }

      const symbol = names || argument ? undefined : tryDecodeGroupedTextSymbolAt(input, index);
      if (symbol) {
        emit(symbol.value);
        index = symbol.nextIndex;
        continue;
      }

      if (!names && !asWritten && input[index + 1] === '}' && !argument) {
        index += 2;
        continue;
      }
    }

    if (input[index] === '\\') {
      const url = asWritten ? undefined : urls.get(index);
      if (url !== undefined) {
        emit(urlAsPrinted(input.slice(input.indexOf('{', index) + 1, url - 1)));
        index = url;
        continue;
      }

      const literal = tryDecodeLiteralCommandAt(input, index, names || asWritten);
      if (literal) {
        emit(literal.value);
        index = literal.nextIndex;
        continue;
      }

      const accent = tryDecodeAccentAt(input, index);
      if (accent) {
        emit(accent.value);
        index = accent.nextIndex;
        continue;
      }

      const symbol = names ? undefined : tryDecodeTextSymbolAt(input, index);
      if (symbol) {
        emit(symbol.value);
        index = symbol.nextIndex;
        continue;
      }

      // Not a control space, \ , which stays as written, as on main: as a
      // space, it could complete a tag citeproc reads, as in
      // <span\ class="nocase">, as the brackets' commands could
      // An escaped brace, backslash or dollar sign stays escaped, as TeX
      // (see BibtexEntry.texFields), but not in names
      const escaped = BIBTEX_SIMPLE_ESCAPES[input[index + 1]];
      if (escaped !== undefined) {
        emit(names || !BIBTEX_KEPT_ESCAPE.test(escaped) ? escaped : '\\' + escaped);
        index += 2;
        continue;
      }

      if (!names) {
        const end = unknownCommandEnd(input, index);
        emit(input.slice(index, end));
        index = end;
        continue;
      }
    }

    if (!names && !asWritten && (input[index] === '-' || input[index] === '`' || input[index] === "'")) {
      const ligature = BIBTEX_LIGATURES.find(([source]) => input.startsWith(source, index));
      if (ligature) {
        emit(ligature[1]);
        index += ligature[0].length;
        continue;
      }
    }

    if (!names && !asWritten && input[index] === '~') {
      emit('\u00A0');
      index++;
      continue;
    }

    emit(input[index]);
    index++;
  }

  return output.normalize('NFC');
}

/** A text symbol alone in a group at `open`, as {\ss} or {\o }, whose
 *  braces are its, as BibTeX writes a special character; but not with its
 *  empty group, as {\ss{}}, which is a group of ß. Its caller leaves the
 *  group where a command could take it as an argument (see
 *  ArgumentContext), as in \textsc{\O}. */
function tryDecodeGroupedTextSymbolAt(input: string, open: number): DecodedCommand | undefined {
  const symbol = tryDecodeTextSymbolAt(input, open + 1);
  if (!symbol || input[symbol.nextIndex] !== '}' || input[symbol.nextIndex - 1] === '}') return undefined;
  return { value: symbol.value, nextIndex: symbol.nextIndex + 1 };
}

/** A field's whitespace as BibTeX reads it: each run of spaces, tabs and
 *  line ends one space, and none at either end, so a value wrapped across
 *  lines reads as one line, not with its indentation. A no-break space
 *  written as itself stays. A note keeps its line ends, though not the
 *  spaces around them: Zotero keeps its Extra field there, which citeproc
 *  reads a line at a time, as `original-date: 1850`. */
function collapseBibtexWhitespace(fieldName: string, value: string): string {
  if (fieldName === 'note') {
    // Without its blank lines at its edges, which go from the lines rather
    // than by a regex for the line ends there, which read the rest of a run
    // of them again from each one in it
    const lines = value.split(/\r\n?|\n/).map(line => line.replace(/[ \t\f]+/g, ' ').replace(/^ | $/g, ''));
    let start = 0;
    let end = lines.length;
    while (start < end && lines[start] === '') start++;
    while (end > start && lines[end - 1] === '') end--;
    return lines.slice(start, end).join('\n');
  }
  return value.replace(/[ \t\r\n\f]+/g, ' ').replace(/^ | $/g, '');
}

/** Whether a command could take a group next in a value read so far as
 *  its argument: where the nearest character before it but spaces and tabs
 *  ends a command's name, as in \textsc{\O} or \foo {}, or a group, any
 *  group, as in \textcolor{red} {\O} or \textcolor{red}{}. Read in the
 *  value as read so far, not as written, so a letter's command read as its
 *  letter takes none, as in \ss {}e, Straße, or {\l}{\L}, łŁ. Kept as each
 *  piece of the value is read, so the value isn't read back for each group,
 *  however long a command's name or a run of backslashes before it. */
class ArgumentContext {
  /** Whether a group next could be an argument */
  open = false;
  /** Whether the value ends in a backslash no other escapes */
  private slash = false;
  /** Whether the value ends in a command's name */
  private name = false;

  add(text: string): void {
    // Only a backslash or a } changes a value that ends in none of these
    if (!this.open && !this.slash && !this.name && !/[\\}]/.test(text)) return;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === ' ' || char === '\t') {
        // Which a command's name or a group keeps, but not a control space
        if (this.slash) this.open = false;
        this.slash = false;
        this.name = false;
      } else if (isAsciiLetter(char)) {
        this.name = this.slash || this.name;
        this.open = this.name;
        this.slash = false;
      } else if (char === '\\') {
        this.slash = !this.slash;
        this.open = false;
        this.name = false;
      } else {
        this.open = !this.slash && char === '}';
        this.slash = false;
        this.name = false;
      }
    }
  }
}

/** A field's value as text, and, where it's decoded but not a name's, as
 *  TeX (see BibtexEntry.texFields) */
function decodeBibtexFieldValue(
  fieldName: string,
  value: string,
  braceDelimited: boolean,
): { text: string; tex?: string } {
  if (VERBATIM_BIBTEX_FIELDS.has(fieldName)) return { text: value };

  // Before the braces around the value come off, and again after, as their
  // text has its own edges, as in {{ Title }}
  const collapsed = collapseBibtexWhitespace(fieldName, value);
  const semanticValue = braceDelimited && !AUTHOR_FIELDS.has(fieldName)
    ? collapseBibtexWhitespace(fieldName, stripOuterBraces(collapsed))
    : collapsed;
  if (AUTHOR_FIELDS.has(fieldName)) return { text: decodeBibtexText(semanticValue, true) };
  // And again after it's decoded, as an empty group read as nothing can
  // leave two spaces, as in a {} b, or one at an edge, which the .bib file
  // written back wouldn't hold
  const tex = collapseBibtexWhitespace(fieldName, decodeBibtexText(semanticValue));
  return { text: bibtexTexAsText(tex), tex };
}

/** Undo the punctuation escapes BibTeX requires — `\&`, `\%`, `\$`, `\#`,
 *  `\_`, `\{`, `\}`, `\\`. */
function unescapeBibtexPunctuation(s: string): string {
  return s.replace(/\\([&%$#_{}\\])/g, '$1');
}

// An escape, a tilde's or a caret's with the empty group that can end it, or
// one of these, or a tilde or caret alone, in a group of its own
const VERBATIM_ESCAPES = /\{\\?([~^])(?:\{\})?\}|\\([~^])(?:\{\})?|\\[^]|\{(\\[&%$#_])\}/g;

/** A field value as the user typed it, reduced to comparable form: wrapping
 *  braces removed and BibTeX punctuation escapes undone (`10.1/a\_b`), as is
 *  a tilde's or a caret's, `\~` or `\~{}`, and the group Mendeley puts around
 *  one, as `{\_}` or `{~}`.
 *
 *  Values reach this from the lexical walk with their delimiters stripped but
 *  nothing else done to them, so any number of brace pairs may remain:
 *  `pmid = {{{12345678}}}` arrives as `{{12345678}}`, and a single strip would
 *  leave a brace on each side of an otherwise exact identifier.
 *
 *  The order is: strip wrappers, unescape exactly once, then strip any
 *  wrapper the unescaping newly exposed (`{\{12345678\}}`).  Unescaping never
 *  runs twice: it would read the output of the first pass as more input —
 *  `\\\_` is a literal backslash followed by an escaped underscore, and a
 *  second pass over the resulting `\_` would eat the backslash that belongs
 *  to the value. */
export function plainFieldValue(value: string | undefined): string {
  if (value === undefined) return '';
  const plain = stripWrappingBraces(value.trim())
    .replace(VERBATIM_ESCAPES, (escape: string, alone?: string, char?: string, grouped?: string) => alone ?? char ?? grouped ?? escape);
  return stripWrappingBraces(unescapeBibtexPunctuation(plain).trim());
}

/** A link to a DOI, as Zotero, CrossRef and publishers all emit.  Its query
 *  and fragment aren't the DOI's, but a # that ends a SICI, the check
 *  character of old Wiley DOIs, is: CrossRef links to `…3.0.CO;2-#`. */
const DOI_LINK_RE = /^https?:\/\/(?:dx\.)?doi\.org\/([^?#]*?(?:;2-#)?)(?:[?#]\S*)?$/i;
const DOI_SCHEME_PREFIX_RE = /^doi:\s*/i;

/** The DOI a `doi` field holds, in the case it's written in, without the
 *  link or `doi:` that publishers' exports put before it, or TeX's escapes,
 *  as in DBLP's `10.1007/978-3\_4` and Mendeley's `10.1007/978-3{\_}4`.
 *  Undefined if the field holds none.  A percent-encoded character stays so,
 *  as a link to the DOI has it (see encodeDoisOnce in citation-engine.ts). */
export function bareDoi(value: string | undefined): string | undefined {
  const doi = plainFieldValue(value)
    .replace(DOI_SCHEME_PREFIX_RE, '')
    .replace(DOI_LINK_RE, '$1')
    .trim();
  // Every DOI is `10.<registrant>/<suffix>`.  Requiring that shape keeps a
  // stray note or URL in the field from being taken for one.
  return doi.startsWith('10.') && doi.includes('/') && !/\s/.test(doi) ? doi : undefined;
}

/** The URL a `url` field holds, without TeX's escapes, as in DBLP's
 *  `https://e.org/a\_b`, or the `\url{}` around it.  Braces and
 *  percent-encoded characters of its own stay. */
export function bareUrl(value: string | undefined): string {
  const written = stripWrappingBraces((value ?? '').trim());
  const argument = /^\\url\s*(\{[^]*\})$/.exec(written)?.[1];
  const url = argument && stripOuterBraces(argument);
  // As written where its braces don't go around the rest, as with two \url's
  return plainFieldValue(url === undefined || url === argument ? written : url);
}

/** Escape semantic text for BibTeX while keeping literal tilde and circumflex
 *  distinct from their accent-command spellings, and, but not in `names`,
 *  which the parser reads as main did, with an empty group after each
 *  hyphen or quote TeX would join to the next, as -{}-, which reads as --,
 *  where -- reads as an en dash, and a brace that pairs with no other as
 *  its command, as \textbraceleft{}. */
export function escapeBibtexText(s: string, names = false): string {
  if (names) return s.replace(/[&%$#_{}~^\\]/g, escapeBibtexChar);
  // A brace alone as its command, as the scanner counts an escaped brace,
  // so the entry reads back whole (see BIBTEX_TEX_SYMBOLS)
  const lone = loneBraces(s);
  return s.replace(/[&%$#_{}~^\\]|([-`'])(?=\1)/g, (char: string, joined: string | undefined, offset: number) => {
    if (joined !== undefined) return joined + '{}';
    if (lone.has(offset)) return char === '{' ? '\\textbraceleft{}' : '\\textbraceright{}';
    return escapeBibtexChar(char);
  });
}

function escapeBibtexChar(char: string): string {
  if (char === '~') return '\\textasciitilde{}';
  if (char === '^') return '\\textasciicircum{}';
  return '\\' + char;
}

/** The braces in `text` that pair with no other */
function loneBraces(text: string): Set<number> {
  const lone = new Set<number>();
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') open.push(i);
    else if (text[i] !== '}') continue;
    else if (open.length > 0) open.pop();
    else lone.add(i);
  }
  for (const i of open) lone.add(i);
  return lone;
}

function escapeBibtex(s: string, names = false): string {
  // Unescape punctuation first to avoid double-escaping on semantic round-trips.
  return escapeBibtexText(unescapeBibtexPunctuation(s), names);
}

/** Whether a backslash escapes the character at `index`: an odd run of
 *  them right before it */
function isEscapedAt(text: string, index: number): boolean {
  let k = index - 1;
  while (k >= 0 && text[k] === '\\') k--;
  return (index - 1 - k) % 2 === 1;
}

/** For each " in `text`, the index of the " that ends a quoted field value
 *  opened there, or -1 where none does, as BibTeX reads it: the next " outside
 *  the value's groups, as a group keeps a " in it, as in "a {"} b", that no
 *  odd run of backslashes escapes, as in "a \" b". Every brace counts, an
 *  escaped one too, as BibTeX counts them, but a } with no { open in the value
 *  takes none off. readEntryEnds, detectEntryEol and readBibtexFields all end a
 *  quoted value here, so they read an entry's body the same way.
 *
 *  Every " is read as one that opens a value, in one pass from the left, as
 *  readBibtexFields tries one at each it comes to where a value it tried
 *  doesn't end, and reading on from each would read the rest of the text again
 *  each time. With the brace height the count of {s less }s before a point, a
 *  value's depth is its height less the lowest height since it opened, as a }
 *  at depth 0 takes none off. So a " ends every value still open that opened
 *  after the last point lower than it, and those are the last opened. -1
 *  where no " is. */
export function quotedValueEnds(text: string): Int32Array {
  const ends = new Int32Array(text.length).fill(-1);
  // The points before this one each lower than all after it, from the left,
  // and their heights: the last is the last point lower than this one, once
  // those no lower than it are gone
  const lower: number[] = [];
  const lowerHeights: number[] = [];
  // The "s whose values haven't ended, from the left
  const open: number[] = [];
  let height = 0;
  let backslashes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') height++;
    else if (c === '}') height--;
    while (lowerHeights.length > 0 && lowerHeights[lowerHeights.length - 1] >= height) {
      lower.pop();
      lowerHeights.pop();
    }
    if (c === '"') {
      if (backslashes % 2 === 0) {
        const below = lower.length > 0 ? lower[lower.length - 1] : -1;
        while (open.length > 0 && open[open.length - 1] > below) ends[open.pop()!] = i;
      }
      open.push(i);
    }
    lower.push(i);
    lowerHeights.push(height);
    backslashes = c === '\\' ? backslashes + 1 : 0;
  }
  return ends;
}

/** The index of the " that ends the quoted value the " at `open` opens, or
 *  -1, as quotedValueEnds has it, whose table takes the whole text to read */
function quotedValueEnd(text: string, open: number): number {
  let depth = 0;
  let backslashes = 0;
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && depth === 0 && backslashes % 2 === 0) return i;
    if (c === '{') depth++;
    else if (c === '}' && depth > 0) depth--;
    backslashes = c === '\\' ? backslashes + 1 : 0;
  }
  return -1;
}

/** Find the closing `}` of a BibTeX entry body, handling nested braces and
 *  quoted strings.  `startPos` is the position just after the `@type{key,`
 *  header (i.e. the first character of the field area).
 *  Returns the index of the closing `}`, or -1 if unmatched.
 *
 *  It counts `\{`/`\}` escapes as real braces, as BibTeX does, and as
 *  the field reader (readBibtexFields) and extractRawField, which follows
 *  it, do.  scanBibtexEntryBody reads them as escapes, and finds an entry
 *  whose fields that reading reads otherwise unbalanced. */
function findEntryEnd(
  input: string,
  startPos: number,
  closer: '}' | ')',
): number {
  // Field values are always brace-delimited, whatever encloses the entry, so
  // a group is read past whole, by its braces alone.  For a paren entry the
  // two are genuinely independent: a `(` or `)` inside
  // `title = {Analysis (Part I}` is ordinary text with no obligation to
  // balance, and folding it into one counter both swallows valid entries and
  // truncates others at the wrong place.
  let parenDepth = 1;

  for (let j = startPos; j < input.length; j++) {
    const char = input[j];

    if (char === '{') {
      j = findCommentEnd(input, j + 1);
      if (j === -1) return -1;
    } else if (char === '"' && parenDepth === 1 && !isEscapedAt(input, j)) {
      // A quoted value, only at the entry's top level (field values live
      // there).  Inside {…}-delimited values, " is a literal character.  Its
      // braces do not change the entry's own nesting — `title = "a }
      // brace"` must not close the entry (see quotedValueEnds).
      j = quotedValueEnd(input, j);
      if (j === -1) return -1;
    } else if (closer === '}') {
      if (char === '}') return j;
    } else if (char === '(') {
      // Parens only count outside a braced value, where they really are the
      // entry's own delimiters.  A } there closes nothing.
      parenDepth++;
    } else if (char === ')' && --parenDepth === 0) {
      return j;
    }
  }

  return -1;
}

/** Find the closing delimiter of an `@comment` body, counting delimiters only.
 *  A comment is arbitrary prose, so an apostrophe or a lone `"` in it is
 *  ordinary text — applying field-value quote semantics here would swallow the
 *  closing delimiter and make a balanced comment look unterminated.
 *  A field value's group ends so too.
 *  Returns the index of the closing delimiter, or -1 if unmatched.
 *
 *  It looks for each delimiter with indexOf, far faster than a loop over the
 *  characters: while a brace isn't closed yet, each character typed after it
 *  has the rest of the input searched for its closer. */
function findCommentEnd(input: string, startPos: number, closer: '}' | ')' = '}'): number {
  const opener = closer === ')' ? '(' : '{';
  let depth = 1;
  let open = input.indexOf(opener, startPos);
  for (let close = input.indexOf(closer, startPos); close !== -1; close = input.indexOf(closer, close + 1)) {
    for (; open !== -1 && open < close; open = input.indexOf(opener, open + 1)) depth++;
    if (--depth === 0) return close;
  }
  return -1;
}

/** For each `open` in `text`, the index of the `close` that pairs with it,
 *  or -1, every one counted, an escaped one too, as BibTeX counts braces */
function delimiterCloses(text: string, open: '{' | '(', close: '}' | ')'): Int32Array {
  const closes = new Int32Array(text.length).fill(-1);
  const opens: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === open) opens.push(i);
    else if (text[i] === close && opens.length > 0) closes[opens.pop()!] = i;
  }
  return closes;
}

/** Where the entries of `input` end, read once for all of them: what
 *  readEntryEnds returns */
export interface BibtexEntryEnds {
  /** The closing `}` or `)` of an entry body that starts at `startPos`, just
   *  after the `@type{key,` header, or -1 if unmatched */
  body(startPos: number, closer: '}' | ')'): number;
  /** The closing delimiter of an `@comment` whose opening one is at `at`,
   *  counting delimiters only, or -1 if unmatched.  A comment is arbitrary
   *  prose, so an apostrophe or a lone `"` in it is ordinary text — applying
   *  field-value quote semantics here would swallow the closing delimiter and
   *  make a balanced comment look unterminated. */
  comment(at: number, closer: '}' | ')'): number;
}

// See readEntryEnds
const MAX_WASTED_SCANS = 16;

/** Where the entries of `input` end, as findEntryEnd and findCommentEnd
 *  find it, from wherever they start. Each is scanned from its start, which
 *  reads each entry that ends once; but one that doesn't end is read to the
 *  input's end, and recovery then tries the next at each line start, so many
 *  such entries took time in the square of the input's length. So once those
 *  have read MAX_WASTED_SCANS times the input's length, each end is looked up
 *  in tables read for every index at once (`scanFirst` false: from the
 *  start). They take the time of dozens of such scans, and many times the
 *  input's memory, too much for each character typed in an entry whose brace
 *  isn't closed yet.
 *
 *  A body's end in a table: at the body's own level, a group goes to the
 *  `}` that pairs with its `{`, every brace counted, as findEntryEnd counts
 *  them; a quoted value to the `"` that ends it (see quotedValueEnds); and in
 *  a paren entry, a `(` to the `)` that pairs with it at its level, past
 *  groups, where `"` is text, and a `}` with no `{` open is nothing. Where
 *  any of them doesn't end, the body doesn't, and otherwise it ends where the
 *  body from past it ends, so the table is read from the right. A comment's
 *  end is the delimiter that pairs with its opening one. */
export function readEntryEnds(input: string, scanFirst = true): BibtexEntryEnds {
  let tables = !scanFirst;
  // What the scans that came to no end have read
  let wasted = 0;
  const scanned = (from: number, end: number): number => {
    if (end < 0) tables = (wasted += input.length - from) > MAX_WASTED_SCANS * input.length;
    return end;
  };
  let quoteEnds: Int32Array | undefined;
  let braceCloses: Int32Array | undefined;
  let parenCloses: Int32Array | undefined;
  let braceBodyEnds: Int32Array | undefined;
  let parenBodyEnds: Int32Array | undefined;
  const bodyEnds = (parens: boolean): Int32Array => {
    const closes = (braceCloses ??= delimiterCloses(input, '{', '}'));
    const quotes = (quoteEnds ??= quotedValueEnds(input));
    const n = input.length;
    const ends = new Int32Array(n + 1).fill(-1);
    // In a paren entry, the first ) from each index at its level, where " is
    // text, as in a pair of parens in the body
    const firstClose = parens ? new Int32Array(n + 1).fill(-1) : undefined;
    for (let i = n - 1; i >= 0; i--) {
      const c = input[i];
      if (c === (parens ? ')' : '}')) {
        ends[i] = i;
        if (firstClose) firstClose[i] = i;
        continue;
      }
      // Past what starts here: a group, or a pair of parens, whole, or 0
      // where it doesn't end
      let past = i + 1;
      if (c === '{') past = closes[i] + 1;
      else if (firstClose && c === '(') past = firstClose[i + 1] + 1;
      if (firstClose) firstClose[i] = past > i ? firstClose[past] : -1;
      if (c === '"' && !isEscapedAt(input, i)) past = quotes[i] + 1;
      ends[i] = past > i ? ends[past] : -1;
    }
    return ends;
  };
  return {
    body: (startPos, closer) => {
      if (!tables) return scanned(startPos, findEntryEnd(input, startPos, closer));
      return closer === '}'
        ? (braceBodyEnds ??= bodyEnds(false))[startPos]
        : (parenBodyEnds ??= bodyEnds(true))[startPos];
    },
    comment: (at, closer) => {
      if (!tables) return scanned(at, findCommentEnd(input, at + 1, closer));
      return closer === '}'
        ? (braceCloses ??= delimiterCloses(input, '{', '}'))[at]
        : (parenCloses ??= delimiterCloses(input, '(', ')'))[at];
    },
  };
}

export type BibtexEol = '\n' | '\r\n';

/** True if `pos` sits after a `%` on its line, within the stretch of top-level
 *  ignored text starting at `gapStart`.  BibTeX ignores the rest of a line
 *  after `%`, so an entry-shaped run of characters there is prose.
 *
 *  The search stops at `gapStart` rather than at the previous newline: only the
 *  gap is known to be ignored text, and walking back past it would read a `%`
 *  out of a preceding entry's field value — `note = {50% off}` on the same line
 *  would then comment out a real entry that follows it.
 *
 *  `scanForwardForNewline` encodes this same rule from the other direction. */
function isInLineComment(input: string, gapStart: number, pos: number): boolean {
  for (let i = pos - 1; i >= gapStart; i--) {
    const ch = input[i];
    // A line ends at \n, \r\n or a \r alone, as in a classic Mac file
    if (ch === '\n' || ch === '\r') return false;
    if (ch === '%') return true;
  }
  return false;
}

/** Line ending of the first newline after `from`, or null if the next
 *  construct starts first.
 *
 *  Everything between two top-level constructs is text BibTeX ignores — blank
 *  lines, prose, `%` comment lines — and a newline anywhere in it is the
 *  document's own.  So the walk runs through all of it: a `}` or `)` out here
 *  is a character in a comment, not a delimiter, and stopping on one hides the
 *  structural newline behind it.  Only a real construct header ends the scan,
 *  and not even that inside a `%` comment, where it is just more prose. */
function scanForwardForNewline(text: string, from: number): BibtexEol | null {
  let inComment = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') return text[i - 1] === '\r' ? '\r\n' : '\n';
    // A \r alone ends the comment's line too, but isn't a BibtexEol
    if (ch === '\r') inComment = false;
    else if (ch === '%') inComment = true;
    else if (!inComment && ch === '@') {
      // A construct header complete before the line's end (see
      // readEntryHeader). A bare @ is none: it turns up in e-mail addresses
      // and prose, and treating it as a boundary cuts the walk short in text
      // BibTeX ignores. The scanner reads a header across a line end, as
      // `@book\n{k, …}` is one entry, but this walk mustn't, as it would pass
      // the very line end it's for; where they differ it stops at that line
      // end, the answer it wants anyway. What the header's reading passed
      // holds no line end or %, so the walk goes on after it.
      const header = readEntryHeader(text, i, true);
      if ('type' in header) return null;
      i = header.resume - 1;
    }
  }
  return null;
}

/** Line ending of the first newline before `from`, or null if the scan reaches
 *  non-ignored text first.
 *
 *  Only sound ahead of the *first* construct, so unlike the forward walk this
 *  one cannot know whether an `@` or a closing delimiter it meets is prose or
 *  the tail of a construct it has backed into — a `%` earlier on the line
 *  would decide it, and that is not knowable from here.  It stops at all of
 *  them and answers null. */
function scanBackwardForNewline(text: string, from: number): BibtexEol | null {
  for (let i = from; i >= 0; i--) {
    const ch = text[i];
    if (ch === '\n') return text[i - 1] === '\r' ? '\r\n' : '\n';
    if (ch === '@' || ch === '}' || ch === ')') return null;
  }
  return null;
}

/** Line ending of the first newline in `entryText` that sits at the entry's own
 *  lexical level — outside every brace-delimited and quoted field value — or
 *  null when the entry is structurally single-line.
 *
 *  A newline inside a field value is payload, not layout: `note = {a\nb}` says
 *  nothing about how the file separates its lines, and letting it speak for the
 *  entry drops LF structure into a CRLF document. */
export function detectEntryEol(entryText: string): BibtexEol | null {
  // Field-value brace depth; 0 is the entry's own level.
  let braceDepth = 0;
  let started = false;
  let quoteEnds: Int32Array | undefined;

  for (let i = 0; i < entryText.length; i++) {
    const ch = entryText[i];

    if (!started) {
      // The header is at the entry's level too: `@article\n{k, ...}` counts.
      if (ch === '\n') return entryText[i - 1] === '\r' ? '\r\n' : '\n';
      if (ch === '{' || ch === '(') started = true;
      continue;
    }

    if (ch === '"' && braceDepth === 0 && !isEscapedAt(entryText, i)) {
      // A quoted value, whose line ends are its payload (see quotedValueEnds)
      quoteEnds ??= quotedValueEnds(entryText);
      const close = quoteEnds[i];
      if (close === -1) return null;
      i = close;
    } else if (ch === '{') {
      braceDepth++;
    } else if (ch === '}') {
      // At depth 0 this is the entry's own closer, which ends the scan anyway.
      if (braceDepth > 0) braceDepth--;
    } else if (ch === '\n' && braceDepth === 0) {
      return entryText[i - 1] === '\r' ? '\r\n' : '\n';
    }
  }

  return null;
}

/** Dominant line ending of `text`, for callers that have no better source.
 *  Prefer passing the document's own convention (e.g. `TextDocument.eol`)
 *  when it is known: a single-line entry carries no newline of its own.
 *
 *  A majority vote alone cannot separate a structural newline from one inside
 *  a field value — `note = {a\r\nb}` in an LF entry and `note = {a\nb}` in a
 *  CRLF entry are mirror images that tie at one each.  So when the counts tie,
 *  a newline drawn from the whitespace gap beside a trusted entry breaks it:
 *  that one is structural by construction.  Text with no newline at all is LF,
 *  the only answer that cannot introduce a stray `\r` into a file that had
 *  none. */
export function detectBibtexEol(text: string): BibtexEol {
  // Counted in one pass rather than via `split`, which would allocate an array
  // of every line in the document just to take its length.
  let crlfCount = 0;
  let bareLfCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\n') continue;
    if (i > 0 && text[i - 1] === '\r') crlfCount++;
    else bareLfCount++;
  }
  if (crlfCount !== bareLfCount) return crlfCount > bareLfCount ? '\r\n' : '\n';
  if (crlfCount === 0) return '\n';

  // Tie: find a newline that is provably *between* top-level constructs
  // rather than inside one.  Entry boundaries have to come from the scanner,
  // not a bare regex — a regex happily matches `@book{fake,` sitting inside an
  // `@comment` body and would then read that comment's line ending as the
  // document's.  Only reached on a tie, so the extra scan is rare.
  const { ranges, constructEnds } = scanBibtex(text);
  // Every construct the scanner finished, entries and pseudo-entries alike —
  // a `@comment` never becomes a range, but the newline after it is just as
  // structural, and the forward scan stops at its header either way.
  for (const end of constructEnds) {
    // Walk only the ignored text touching the boundary.  Jumping to the next
    // newline *anywhere* after the construct would happily land inside the
    // following one and report its interior line ending as the file's.
    const after = scanForwardForNewline(text, end);
    if (after !== null) return after;
  }
  // Nothing after any construct, so try the gap before the first one.  Only
  // that gap: further in, the preceding construct's interior is in the way,
  // and every later gap was already covered by the forward pass above.
  const first = ranges.length > 0 ? ranges[0] : null;
  if (first !== null && first.trusted) {
    const before = scanBackwardForNewline(text, first.start - 1);
    if (before !== null) return before;
  }
  // No entry to anchor on — the first newline is the best signal left.
  const firstLf = text.indexOf('\n');
  return firstLf > 0 && text[firstLf - 1] === '\r' ? '\r\n' : '\n';
}

/** Half-open `[start, end)` offsets of one entry occurrence within the input.
 *  Offsets are UTF-16 code units, matching `TextDocument.positionAt`.
 *  `keyStart`/`keyEnd` bracket the citation key itself, for callers that need
 *  to point at the declaration rather than the whole entry. */
export interface BibtexSourceRange {
  key: string;
  start: number;
  end: number;
  keyStart: number;
  keyEnd: number;
  /** True if the scanner reached this entry from the top level with sync
   *  intact.  A false range was recovered after the scanner lost its place, so
   *  it may actually sit inside another entry's field value — fine to navigate
   *  to, never safe to splice into. */
  trusted: boolean;
  /** The names of the fields the entry gives more than once, in lower case,
   *  in the order of each one's second, or undefined where it gives none
   *  twice. The parser reads the last value of each, as biber reads it:
   *  Text::BibTeX stores each value under its name in turn (btxs_support.c),
   *  and biber's bibtex.pm reads the one stored. BibTeX reads the first and
   *  warns of the rest ("I'm ignoring k's extra "title" field", bibtex.web), so
   *  the two read such an entry otherwise. */
  repeatedFields?: string[];
}

export interface ParsedBibtexWithRaw {
  parsed: Map<string, BibtexEntry>;
  raw: Map<string, string>;
  /** Every entry occurrence the scanner located, in source order, including
   *  repeated citation keys.  `parsed`/`raw` are keyed by citation key and so
   *  keep only the last occurrence; this array is the complete picture.
   *
   *  Navigation (go-to-definition, document symbols) should use all of these.
   *  Mutation must use only the ones with `trusted: true`, and only when
   *  `rangesTrusted` is also true — see those fields.
   *
   *  An entry whose closing delimiter is never found is omitted entirely:
   *  there is no end offset for it at all. */
  ranges: BibtexSourceRange[];
  /** False if anything in the document defeated the scanner — an undelimited
   *  entry, an unterminated declaration, an unparseable header.  After that
   *  point `parsed`/`raw` keep recovering entries heuristically, and a
   *  recovered occurrence can silently replace the `parsed`/`raw` value behind
   *  an earlier trusted range, so its key no longer identifies one place in
   *  the file.  Byte-level editing must refuse the whole document when this is
   *  false rather than trusting the prefix. */
  rangesTrusted: boolean;
}

/** `ParsedBibtexWithRaw` plus the scanner's internal construct boundaries.
 *
 *  `constructEnds` holds the end offset of every top-level construct the
 *  scanner consumed cleanly while in sync, in source order — pseudo-entries
 *  and keyless headers included, not just the ones that became `ranges`.
 *
 *  These are boundaries, not entries: they say where the scanner was last
 *  certain it stood outside every construct.  Only `detectBibtexEol` uses
 *  them, to find a newline in the ignored text after a construct.  A
 *  `@comment` is not something a caller may edit or navigate to, so it never
 *  appears in `ranges`; but the newline after it is as structural as any
 *  other, and without a boundary here the tie-break cannot see it.  They stay
 *  off the public result so no caller can mistake them for entries.
 *
 *  Nothing found after sync is lost appears here, even when it is perfectly
 *  balanced.  Balanced is not the same as top-level: a recovered
 *  `@book{...}` may be sitting inside the unclosed field value that lost sync
 *  in the first place, and then the newline after it is that field's payload,
 *  not the document's layout. */
interface ScannedBibtex extends ParsedBibtexWithRaw {
  constructEnds: number[];
  /** Where each @string and @preamble declaration is, in source order, of
   *  those read while the scan is in sync, so none is text in another
   *  construct */
  strings: Array<{ start: number; end: number }>;
  occurrences: BibtexOccurrence[];
}

/** One of `ranges`, with its entry, which `parsed` has only the last of a
 *  repeated key's */
interface BibtexOccurrence {
  range: BibtexSourceRange;
  /** Undefined where its fields couldn't be read */
  entry: BibtexEntry | undefined;
  /** How many constructs before it don't end, so 0 where it's trusted */
  lost: number;
}

/** Citation keys that occur more than once.  Entries with a duplicated key
 *  cannot be edited by offset unambiguously, so callers should leave them
 *  alone rather than guess which occurrence was meant. */
export function findDuplicateBibtexKeys(ranges: readonly BibtexSourceRange[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const range of ranges) {
    if (seen.has(range.key)) duplicates.add(range.key);
    else seen.add(range.key);
  }
  return duplicates;
}

/** `@string`, `@comment`, and `@preamble` are declarations, not bibliography
 *  entries.  Their bodies are skipped wholesale: BibTeX allows arbitrary text
 *  inside them, so an `@article{...}` quoted in a `@string` is data, not an
 *  entry, and reporting an editable range for it would let a caller splice
 *  fields into the middle of a string definition. */
const PSEUDO_ENTRY_TYPES: ReadonlySet<string> = new Set(['string', 'comment', 'preamble']);

/** True if only spaces/tabs separate `pos` from the start of its line. */
function isAtLineStart(input: string, pos: number): boolean {
  for (let i = pos - 1; i >= 0; i--) {
    const c = input[i];
    // A lone CR ends a line too, as it ends a % comment (see isInLineComment)
    if (c === '\n' || c === '\r') return true;
    if (c !== ' ' && c !== '\t') return false;
  }
  return true;
}

const WHITE_SPACE = /\s/;
const SAME_LINE_WHITE_SPACE = /[ \t]/;

/** The header of the entry, or the command, as `@comment`, whose @ is at
 *  `at` in `text`, as bibtex.web reads one (get_bib_command_or_entry_and_process):
 *  white space after the @, its type, an identifier (see
 *  BIBTEX_IDENTIFIER_CHAR), white space, and its { or (, so `@my-type{` and
 *  `@ article (` are headers, and `@2article{` none. With `sameLine`, white
 *  space is a space or a tab. Where there's no header, `resume` is where
 *  the next could start: past the type read, as BibTeX reads on from there,
 *  so each character is read once. An @ in the type, which BibTeX reads in
 *  an identifier, would start a header only where this one does, with the
 *  same type's end, unless this one's starts with a digit, where it reads
 *  none, and the next is looked for right after the @. */
export function readEntryHeader(text: string, at: number, sameLine = false):
  { type: string; typeStart: number; opener: '{' | '('; end: number } | { resume: number } {
  const white = sameLine ? SAME_LINE_WHITE_SPACE : WHITE_SPACE;
  let i = at + 1;
  while (i < text.length && white.test(text[i])) i++;
  ENTRY_TYPE_AT.lastIndex = i;
  const type = ENTRY_TYPE_AT.exec(text)?.[0];
  if (!type) return { resume: at + 1 };
  let j = i + type.length;
  while (j < text.length && white.test(text[j])) j++;
  const opener = text[j];
  return opener === '{' || opener === '(' ? { type, typeStart: i, opener, end: j + 1 } : { resume: i + type.length };
}

/** A citation key, as BibTeX and biber both read one: after the white
 *  space after the entry's opener, a run of characters to white space, a
 *  comma or the entry's closer, with no @ in it. BibTeX reads a key to white
 *  space, a comma or, in a brace entry, the } (bibtex.web's
 *  scan2_white(comma, right_brace); in a paren entry, scan1_white(comma)),
 *  so it reads an @ in one; biber (btparse's NAME token, which a key is)
 *  reads none, so `@article{` with no key and `@book{b,` on the next line
 *  are an entry b, not an entry keyed `@book{b`. In a paren entry the )
 *  ends a key, as in btparse, where BibTeX reads it in the key. After the
 *  key and any white space, a comma starts the entry's fields, or the
 *  closer ends it with none, as BibTeX reads `@article{k}`. The parser
 *  reads keys so (see scanBibtex), and with it where an entry's body
 *  starts, which the tables of where entries end read from (see
 *  readEntryEnds), and so does the walk Zotero link edits by (see
 *  scanBibtexEntryBody). A Markdown citation can cite any such key with no
 *  ;, ] or backtick in it (see isCitableKey). */
const ENTRY_KEY_AT = { '}': /\s*([^\s,@}]+)\s*([,}])/y, ')': /\s*([^\s,@)]+)\s*([,)])/y };

/** The key of the entry whose opener is just before `at` in `text`, and
 *  where it starts, and where the entry's body does: just past the comma
 *  after the key, or at the closer, for an entry with no fields; or
 *  undefined where the entry has no key (see ENTRY_KEY_AT) */
export function readEntryKey(text: string, at: number, closer: '}' | ')'): { key: string; keyStart: number; bodyStart: number } | undefined {
  const keyAt = ENTRY_KEY_AT[closer];
  keyAt.lastIndex = at;
  const match = keyAt.exec(text);
  if (!match) return undefined;
  const keyStart = at + match[0].indexOf(match[1]);
  const end = at + match[0].length;
  return { key: match[1], keyStart, bodyStart: match[2] === ',' ? end : end - 1 };
}

/** Parse BibTeX input, returning both the structured entries and raw entry
 *  texts in a single pass over the entry boundaries.  parseBibtex delegates
 *  here; mergeBibtex uses both the parsed and raw maps directly. */
/** A character BibTeX reads in an identifier, as an entry's type, a field's
 *  name or a macro's, as bibtex.web's id_class has it: any but the ASCII
 *  control characters, the space, ", #, %, ', (, ), the comma, =, { and },
 *  so a letter of any language, a digit, and :, +, ., /, @, \ and the like
 *  too. An identifier doesn't start with a digit (scan_identifier). Every
 *  reader of a .bib file's fields reads names and bare values so: the
 *  parser, the body walk Zotero link edits by (see scanBibtexEntryBody),
 *  extractRawField and mergeBibtex, which copy what the parser reads, and
 *  the indentation an added field takes (see detectBibtexFieldIndent);
 *  and every reader of an entry's header reads its type so (see
 *  readEntryHeader). A space other than ASCII's, as a no-break space, which BibTeX reads in
 *  an identifier, is a space to the parser, as \s is to its patterns, so
 *  it ends one; the body walk refuses an entry that has one between its
 *  fields, which BibTeX reads otherwise. */
export const BIBTEX_IDENTIFIER_CHAR = '[^\\s\\x00-\\x1f"#%\'(),={}]';
// A run of them, read whole, a field's name where it doesn't start with a
// digit, and the = after it; and a bare value, a number, its digits, as
// BibTeX scans one, or a macro's name
const IDENTIFIER_RUN_AT = new RegExp(BIBTEX_IDENTIFIER_CHAR + '+', 'y');
const FIELD_EQUALS_AT = /\s*=\s*/y;
const BARE_VALUE_AT = new RegExp('[0-9]+|' + BIBTEX_IDENTIFIER_CHAR + '+', 'y');
// An entry's type, as readEntryHeader reads it: an identifier, not
// starting with a digit
const ENTRY_TYPE_AT = new RegExp('(?![0-9])' + BIBTEX_IDENTIFIER_CHAR + '+', 'y');

/**
 * An entry body's fields, as `name = {value}`, `name = "value"` or
 * `name = value`, from the left, each where the last ends, past what's
 * between them, as commas, and anything else that isn't one. A braced value
 * goes to the } that pairs with its {, however deep its groups nest, every
 * brace counted, an escaped one too, as BibTeX counts them, and as
 * readEntryEnds does, so the two read a body the same way. A quoted one goes
 * to the " that ends it as readEntryEnds reads it (see quotedValueEnds), the
 * next one outside its groups. Where a value doesn't end, there's no field at its name, and
 * the search goes on after the name, into the value, as the regex this
 * replaced searched. In one pass, with each { paired once: the regex read
 * braces only three deep, with the field's, and a value long enough it gave
 * up on, so the entry lost the rest of the field, or all its fields.
 */
export function readBibtexFields(body: string): Array<{ name: string; value: string; braced: boolean }> {
  return readBibtexFieldRanges(body).map(({ name, value, braced }) => ({ name, value, braced }));
}

/** One delimited value at its opening brace or quote, for a field hover.
 * As in readBibtexFieldRanges, count all braces in a braced value and
 * let a group protect a quote (bibtex.web, scan_balanced_braces). */
export function delimitedBibtexValue(text: string, at: number): string | undefined {
  const end = text[at] === '{' ? findCommentEnd(text, at + 1)
    : text[at] === '"' ? quotedValueEnds(text)[at] : -1;
  return end < 0 ? undefined : text.slice(at + 1, end);
}

/** A field readBibtexFields reads, with where its name starts in the body
 *  (`nameStart`) and the index of its value's last character (`end`), its }
 *  or ", or a bare value's last, and of its last part's (`last`); and its value as BibTeX reads it, each part
 *  of a concatenation, as "a" # b, as written (`parts`), its braces or
 *  quotes too, of which the parser's value is the first */
interface BibtexFieldRange {
  name: string;
  value: string;
  braced: boolean;
  nameStart: number;
  end: number;
  last: number;
  parts: string[];
}

// The # between the parts of a concatenation, with the whitespace around it
const CONCATENATION_AT = /\s*#\s*/y;

/** readBibtexFields' fields, with where each is in the body */
function readBibtexFieldRanges(body: string): BibtexFieldRange[] {
  const fields: BibtexFieldRange[] = [];
  // The } that pairs with each {, or -1
  const closes = delimiterCloses(body, '{', '}');
  let quoteEnds: Int32Array | undefined;
  // The index of the last character of the value that starts at `start`,
  // its } or ", or a bare value's last, or -1 where none does
  const valueEnd = (start: number): number => {
    if (body[start] === '{') return closes[start];
    if (body[start] === '"') {
      quoteEnds ??= quotedValueEnds(body);
      return quoteEnds[start];
    }
    BARE_VALUE_AT.lastIndex = start;
    const bare = BARE_VALUE_AT.exec(body);
    return bare ? start + bare[0].length - 1 : -1;
  };
  let i = 0;
  while (i < body.length) {
    // Each run of an identifier's characters read whole, from its start, as
    // BibTeX reads a name, so :doi is a name, not doi
    IDENTIFIER_RUN_AT.lastIndex = i;
    const name = IDENTIFIER_RUN_AT.exec(body)?.[0];
    if (!name) {
      i++;
      continue;
    }
    const nameEnd = i + name.length;
    FIELD_EQUALS_AT.lastIndex = nameEnd;
    const equals = FIELD_EQUALS_AT.exec(body);
    const start = nameEnd + (equals?.[0].length ?? 0);
    const end = equals ? valueEnd(start) : -1;
    if (end < 0) {
      i = nameEnd;
      continue;
    }
    const delimited = body[start] === '{' || body[start] === '"';
    const value = delimited ? body.slice(start + 1, end) : body.slice(start, end + 1);
    // The parts after the first, which BibTeX reads as the value's, so the
    // parser goes on after them, and takes nothing in them for a field, as
    // the doi in note = 2020 # {doi = a}
    const parts = [body.slice(start, end + 1)];
    let last = end;
    for (;;) {
      CONCATENATION_AT.lastIndex = last + 1;
      const hash = CONCATENATION_AT.exec(body);
      const next = hash ? last + 1 + hash[0].length : -1;
      const nextEnd = hash && next < body.length ? valueEnd(next) : -1;
      if (nextEnd < 0) break;
      parts.push(body.slice(next, nextEnd + 1));
      last = nextEnd;
    }
    // A run that starts with a digit is no name, as BibTeX reads none, but
    // its value is read past all the same, so nothing in it reads as a field
    if (!/[0-9]/.test(name[0])) fields.push({ name, value, braced: body[start] === '{', nameStart: i, end, last, parts });
    i = last + 1;
    // The rest of the run a number starts, as title in 2020title=x, or .1/a
    // in 10.1/a, which BibTeX reads as an error, and no name in, as no
    // reader that reads a run whole does
    IDENTIFIER_RUN_AT.lastIndex = i;
    if (/[0-9]/.test(body[last])) i += IDENTIFIER_RUN_AT.exec(body)?.[0].length ?? 0;
  }
  return fields;
}

export function parseBibtexWithRaw(input: string): ParsedBibtexWithRaw {
  return scanBibtex(input);
}

/** An entry body's fields by their lowercase names, each the last value of
 *  one given more than once, and the names of those (see
 *  BibtexSourceRange.repeatedFields) */
function fieldsByName(body: string): { fields: Map<string, BibtexFieldRange>; repeated: Set<string> } {
  const fields = new Map<string, BibtexFieldRange>();
  const repeated = new Set<string>();
  for (const field of readBibtexFieldRanges(body)) {
    const name = field.name.toLowerCase();
    if (fields.has(name)) repeated.add(name);
    fields.set(name, field);
  }
  return { fields, repeated };
}

/** The `names` an entry's body gives, or all of its fields, decoded */
function decodedFields(body: string, names?: readonly string[]): Required<Pick<BibtexEntry, 'fields' | 'texFields' | 'writtenFields'>> {
  const decoded = { fields: new Map<string, string>(), texFields: new Map<string, string>(), writtenFields: new Map<string, string>() };
  const { fields } = fieldsByName(body);
  for (const name of names ?? fields.keys()) {
    const field = fields.get(name);
    if (!field) continue;
    const { text, tex } = decodeBibtexFieldValue(name, field.value, field.braced);
    decoded.fields.set(name, text);
    if (tex !== undefined) decoded.texFields.set(name, tex);
    decoded.writtenFields.set(name, field.parts[0]);
  }
  return decoded;
}

/** The body of each entry the parser read, for bibtexEntryWith. Not a
 *  property of the entry, which a copy of it would have, or a clone refuse */
const entryBodies = new WeakMap<BibtexEntry, string>();

/** An entry of a body, whose fields are decoded when one is first read:
 *  decoding takes most of the time a .bib file does, and a paper cites a few
 *  of the thousands of entries a reference manager may write to one. */
function parsedEntry(type: string, key: string, body: string, written: Map<string, BibtexFieldRange>): BibtexEntry {
  let decoded: ReturnType<typeof decodedFields> | undefined;
  const decode = () => decoded ??= decodedFields(body);
  const entry: BibtexEntry = {
    type,
    key,
    get fields() { return decode().fields; },
    get texFields() { return decode().texFields; },
    get writtenFields() { return decode().writtenFields; },
    // Read as they're written (see VERBATIM_BIBTEX_FIELDS)
    zoteroKey: written.get('zotero-key')?.value,
    zoteroUri: written.get('zotero-uri')?.value,
  };
  entryBodies.set(entry, body);
  return entry;
}

/** `entry` with only its fields of these `names`, in lower case, read
 *  without decoding the rest, for a caller that reads a few fields of every
 *  entry, as an outline reads their authors but not their abstracts; or
 *  `entry` itself, where the parser didn't read it, as a copy of one. */
export function bibtexEntryWith(entry: BibtexEntry, names: readonly string[]): BibtexEntry {
  const body = entryBodies.get(entry);
  return body === undefined ? entry : { type: entry.type, key: entry.key, ...decodedFields(body, names), zoteroKey: entry.zoteroKey, zoteroUri: entry.zoteroUri };
}

/** The scan itself.  Separate from `parseBibtexWithRaw` so the construct
 *  boundaries stay off the public result — see `ScannedBibtex` — and for
 *  rereadBibtex, which gives `part`: where to start, at the end of an entry
 *  no construct before which fails to end, and whether to stop at the end of
 *  one it read.  What it returns is then only what it read. */
function scanBibtex(input: string, part?: { from: number; stopAt(end: number): boolean }): ScannedBibtex {
  const parsed = new Map<string, BibtexEntry>();
  const raw = new Map<string, string>();
  const ranges: BibtexSourceRange[] = [];
  const strings: ScannedBibtex['strings'] = [];
  const occurrences: BibtexOccurrence[] = [];

  // Scan sequentially rather than pre-collecting every `@type{key,` match:
  // only a scan that has consumed everything before a given `@` knows whether
  // that `@` is at the top level or buried in someone's field value.
  // BibTeX accepts either delimiter around an entry body, and skipping the
  // paren form would leave a paren `@comment`'s contents exposed as entries.
  // The next header from `from`, at an @ (see readEntryHeader)
  const nextHeader = (from: number) => {
    for (let at = input.indexOf('@', from); at !== -1;) {
      const header = readEntryHeader(input, at);
      if ('type' in header) return { at, ...header };
      at = input.indexOf('@', header.resume);
    }
    return undefined;
  };
  // Where each entry ends, read once for all of them
  const entryEnds = readEntryEnds(input);

  let pos = part?.from ?? 0;
  // After a construct we could not delimit, we no longer know whether we are
  // at the top level or inside somebody's field value, so only an `@` that
  // opens a line is trusted to be the next entry.  That recovers `parsed`,
  // but it is a heuristic: an entry-shaped value indented on its own line is
  // lexically indistinguishable from a real entry at that point.
  let requireLineStart = false;
  // Boundaries for the EOL tie-break; see `ParsedBibtexWithRaw.constructEnds`.
  const constructEnds: number[] = [];
  // Ranges found after sync is lost are still reported — navigation wants
  // them — but marked untrusted, because a recovered `@book{...}` may really
  // be sitting inside another entry's field value.  So sync is kept while no
  // construct has failed to end.
  let lost = 0;

  while (pos < input.length) {
    const header = nextHeader(pos);
    if (!header) break;

    const entryStart = header.at;
    const afterBrace = header.end;
    const type = header.type;
    const closer: '}' | ')' = header.opener === '(' ? ')' : '}';

    // `% @article{fake, …}` is prose, not an entry.  Reporting it would offer
    // a range that splicing could write into, editing the user's commented-out
    // text — and since only the first line carries the `%`, a multi-line splice
    // would push part of it back out of the comment and into the document.
    if (isInLineComment(input, pos, entryStart)) {
      // Resume past the comment line rather than at the next `@`, which may
      // well be further along in the same comment.
      // Its line ends at \n, \r\n or a \r alone (see isInLineComment).
      let lineEnd = entryStart;
      while (lineEnd < input.length && input[lineEnd] !== '\n' && input[lineEnd] !== '\r') lineEnd++;
      pos = lineEnd + 1;
      continue;
    }

    if (requireLineStart && !isAtLineStart(input, entryStart)) {
      pos = afterBrace;
      continue;
    }

    const lowerType = type.toLowerCase();
    if (PSEUDO_ENTRY_TYPES.has(lowerType)) {
      // A comment's body is prose: a stray `"` in it is ordinary text, not the
      // start of a quoted value, so count delimiters only.
      const close = lowerType === 'comment'
        ? entryEnds.comment(afterBrace - 1, closer)
        : entryEnds.body(afterBrace, closer);
      if (close === -1) {
        // Unterminated declaration — fall back to line-start recovery.
        pos = afterBrace;
        requireLineStart = true;
        lost++;
      } else {
        pos = close + 1;
        requireLineStart = false;
        if (lost === 0) constructEnds.push(pos);
        if (lost === 0 && lowerType !== 'comment') strings.push({ start: entryStart, end: close + 1 });
      }
      continue;
    }

    const keyRead = readEntryKey(input, afterBrace, closer);
    if (!keyRead) {
      // `@type{` opened but the header has no citation key.  Consume its
      // balanced body rather than scanning into it — the `@book{...}` sitting
      // in a field of a malformed entry is that entry's data, not an entry.
      const close = entryEnds.body(afterBrace, closer);
      if (close === -1) {
        pos = afterBrace;
        requireLineStart = true;
        lost++;
      } else {
        pos = close + 1;
        requireLineStart = false;
        if (lost === 0) constructEnds.push(pos);
      }
      continue;
    }

    const { keyStart, bodyStart: startPos } = keyRead;

    const endPos = entryEnds.body(startPos, closer);
    if (endPos === -1) {
      pos = startPos;
      requireLineStart = true;
      lost++;
      continue;
    }
    pos = endPos + 1;
    requireLineStart = false;
    if (lost === 0) constructEnds.push(pos);

    // Raw entry text (preserves original formatting), whose slices the
    // entry's key, type and fields are.  An entry read again after an edit
    // outlives this version of the text, which V8 would keep whole for a
    // slice of it, one version for each edit, so its text is a copy.
    const slice = input.slice(entryStart, endPos + 1);
    const text = part ? Buffer.from(slice, 'utf16le').toString('utf16le') : slice;
    const key = text.slice(keyStart - entryStart, keyStart - entryStart + keyRead.key.length);
    raw.set(key, text);
    const range: BibtexSourceRange = {
      key, start: entryStart, end: endPos + 1,
      keyStart, keyEnd: keyStart + key.length,
      trusted: lost === 0,
    };
    ranges.push(range);

    // Parsed entry
    const occurrence: BibtexOccurrence = { range, entry: undefined, lost };
    occurrences.push(occurrence);
    try {
      const body = text.slice(startPos - entryStart, endPos - entryStart);
      const { fields, repeated } = fieldsByName(body);
      if (repeated.size > 0) range.repeatedFields = Array.from(repeated);
      occurrence.entry = parsedEntry(text.slice(header.typeStart - entryStart, header.typeStart - entryStart + type.length).toLowerCase(), key, body, fields);
      parsed.set(key, occurrence.entry);
    } catch {
      // Skip malformed entries — raw text is still preserved
    }
    if (part?.stopAt(pos)) break;
  }

  return { parsed, raw, ranges, rangesTrusted: lost === 0, constructEnds, strings, occurrences };
}

/** A .bib text's entries, as parseBibtexWithRaw reads them, with what
 *  rereadBibtex goes on from once the text is edited */
export interface BibtexReading extends Pick<ParsedBibtexWithRaw, 'parsed' | 'ranges'> {
  text: string;
  occurrences: readonly BibtexOccurrence[];
}

/** How many characters `a` and `b` share at their start, or at their end, up
 *  to `most`, a long piece at a time, which the engine compares far faster
 *  than a loop does characters */
function sharedLength(a: string, b: string, most: number, atEnd: boolean): number {
  let shared = 0;
  const piece = (text: string, length: number) =>
    atEnd ? text.slice(text.length - shared - length, text.length - shared) : text.slice(shared, shared + length);
  for (let length = 1 << 16; length > 0; length >>= 4) {
    while (shared + length <= most && piece(a, length) === piece(b, length)) shared += length;
  }
  return shared;
}

/** The entries of `text`, as parseBibtexWithRaw reads them, where `last` is
 *  what was read of it before an edit, or several: only the entries from the
 *  edit to where the last scan is met again are read, and the rest are the
 *  same objects as in `last`, with what was made of them.
 *
 *  What the scan reads from the end of an entry on depends on nothing before
 *  it but whether each construct there ends (see BibtexOccurrence.lost). So it
 *  starts at the last entry that ends before the edit and has no construct
 *  before it that doesn't end, as the edit can hold the end of one, and it
 *  stops at the end of one past the edit where the last scan ended one too:
 *  the text from there on is the same. */
export function rereadBibtex(text: string, last?: BibtexReading): BibtexReading {
  let occurrences: readonly BibtexOccurrence[];
  if (last) {
    const old = last.occurrences;
    const most = Math.min(text.length, last.text.length);
    const before = sharedLength(text, last.text, most, false);
    const after = sharedLength(text, last.text, most - before, true);
    const moved = text.length - last.text.length;
    let kept = 0;
    while (kept < old.length && old[kept].lost === 0 && old[kept].range.end <= before) kept++;
    // The first of the old entries after where the scan stops, and the one looked at
    let rest = old.length;
    let at = kept;
    const { occurrences: read } = scanBibtex(text, {
      from: kept > 0 ? old[kept - 1].range.end : 0,
      stopAt(end) {
        if (end < text.length - after) return false;
        while (at < old.length && old[at].range.end + moved < end) at++;
        if (at === old.length || old[at].range.end + moved !== end) return false;
        rest = at + 1;
        return true;
      },
    });
    // As many more, or fewer, constructs don't end before each of the rest
    const lost = rest === old.length ? 0 : read[read.length - 1].lost - old[rest - 1].lost;
    occurrences = [...old.slice(0, kept), ...read, ...old.slice(rest).map(occurrence => {
      if (moved === 0 && lost === 0) return occurrence;
      const { range, entry } = occurrence;
      return {
        range: {
          ...range, start: range.start + moved, end: range.end + moved,
          keyStart: range.keyStart + moved, keyEnd: range.keyEnd + moved, trusted: occurrence.lost + lost === 0,
        },
        entry, lost: occurrence.lost + lost,
      };
    })];
  } else {
    ({ occurrences } = scanBibtex(text));
  }
  const parsed = new Map<string, BibtexEntry>();
  for (const { range, entry } of occurrences) if (entry) parsed.set(range.key, entry);
  return { text, parsed, ranges: occurrences.map(({ range }) => range), occurrences };
}

/** Reads each .bib file's text once, however often it's asked for. Import
 *  reads the .bib in the .docx and the one beside it for their keys, and
 *  merges the two, and most often both are the same text, as long as a whole
 *  reference library. It keeps every text it
 *  reads, and what it read, so each import has one of its own. */
export class BibtexReader {
  private readonly scans: Array<{ text: string; scan: ScannedBibtex }> = [];

  /** The entries, as parseBibtex reads them, for callers that only read them */
  parse(text: string): Map<string, BibtexEntry> {
    return this.scan(text).parsed;
  }

  /** For mergeBibtex alone (see ScannedBibtex) */
  scan(text: string): ScannedBibtex {
    let read = this.scans.find(earlier => earlier.text === text);
    if (!read) this.scans.push(read = { text, scan: scanBibtex(text) });
    return read.scan;
  }
}

export function parseBibtex(input: string): Map<string, BibtexEntry> {
  return parseBibtexWithRaw(input).parsed;
}

export function serializeBibtex(entries: Map<string, BibtexEntry>): string {
  const result: string[] = [];

  for (const entry of entries.values()) {
    const lines = [`@${entry.type}{${entry.key},`];

    for (const [fieldName, value] of entry.fields) {
      let escapedValue = value;

      if (!VERBATIM_BIBTEX_FIELDS.has(fieldName)) {
        escapedValue = escapeBibtex(value, AUTHOR_FIELDS.has(fieldName));
      }

      lines.push(`  ${fieldName} = {${escapedValue}},`);
    }

    // Remove trailing comma from last field
    if (lines.length > 1) {
      lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1);
    }

    lines.push('}');
    result.push(lines.join('\n'));
  }

  return result.join('\n\n');
}

// ---------------------------------------------------------------------------
// Amend-only .bib merging helpers
// ---------------------------------------------------------------------------

/** Where the fields of the entry `rawEntry` starts with start, after its
 *  key and the comma after it, or at its closer where it has none, as the
 *  parser reads its header and key (see readEntryHeader and readEntryKey);
 *  or undefined where the parser reads none */
function entryBodyStart(rawEntry: string): number | undefined {
  const header = rawEntry[0] === '@' ? readEntryHeader(rawEntry, 0) : undefined;
  return header && 'type' in header ? readEntryKey(rawEntry, header.end, header.opener === '(' ? ')' : '}')?.bodyStart : undefined;
}

/** A single field of an entry as a line of its own, in the form
 *  `spliceFieldsIntoEntry` expects, e.g. `  title = {{My Title}},`, at
 *  `indent` — or null if the field is not found.
 *
 *  The field is the one the parser reads, the last of a repeated name, as
 *  the parser keeps the last, written again from the parser's reading of
 *  it, wherever it is in the entry, on a line of its own or not: its name as
 *  written, and its value as BibTeX reads it, in braces or quotes as it was,
 *  to the } or " the parser ends it at (see readBibtexFields), every brace
 *  counted, an escaped one too, and a " in a group kept, as BibTeX reads
 *  them; or a number or a macro, as `month = jan`, as it was, not braced,
 *  which would make the macro text; and each part of a concatenation, as
 *  `"a" # b`. So mergeBibtex, which copies the field into another entry,
 *  copies the value BibTeX read, which reads the same there. `rawEntry`
 *  must be an exact parsed entry range, as `raw.get(key)`. */
export function extractRawField(rawEntry: string, fieldName: string, indent = detectBibtexFieldIndent(rawEntry)): string | null {
  const field = readEntryFields(rawEntry)?.get(fieldName.toLowerCase());
  return field ? bibtexFieldLine(field, indent) : null;
}

/** An entry's fields as the parser reads them (see extractRawField), by
 *  name, lowercased, each the last of a repeated name, read once for all of
 *  them; or undefined where the parser reads no header */
function readEntryFields(rawEntry: string): Map<string, BibtexFieldRange> | undefined {
  const bodyStart = entryBodyStart(rawEntry);
  if (bodyStart === undefined) return undefined;
  const fields = new Map<string, BibtexFieldRange>();
  for (const read of readBibtexFieldRanges(rawEntry.slice(bodyStart, -1))) fields.set(read.name.toLowerCase(), read);
  return fields;
}

/** A field, as the parser read it, written again (see extractRawField) */
function bibtexFieldLine(field: BibtexFieldRange, indent: string): string {
  return indent + field.name + ' = ' + field.parts.join(' # ') + ',';
}

/** What a walk of an entry's body found at the entry's *own* lexical level —
 *  outside every braced or quoted field value.  See `scanBibtexEntryBody`. */
export interface BibtexEntryBodyScan {
  /** A `%` outside every field value.  Whether BibTeX treats it as a comment
   *  is genuinely ambiguous — classic bibtex ignores `%` inside an entry,
   *  biber and JabRef end the line at it — so the same bytes mean different
   *  things to different tools, and the text after it may or may not be live.
   *  A caller editing bytes must decline rather than pick a reading. */
  readonly hasTopLevelComment: boolean;
  /** A `#` outside every field value: BibTeX string concatenation, as in
   *  `doi = "10.1000/" # suffix`.  The field parser reads only the first atom,
   *  so the value it reports is a prefix of the real one. */
  readonly hasConcatenation: boolean;
  /** Field names in source order, lowercased, including repeats.  The parsed
   *  `fields` map keeps only the last of a repeated name; this says whether
   *  there was more than one. */
  readonly fieldNames: readonly string[];
  /** Every field occurrence in source order, with the value the walk itself
   *  read.  Callers comparing repeated fields must use these rather than
   *  searching the raw text again: a second search has none of this walk's
   *  lexical state, so it cannot tell a real second `doi =` from one sitting
   *  inside a multi-line note. */
  readonly fields: readonly BibtexEntryFieldOccurrence[];
  /** True if the walk did not end at the entry's own level — an escaped or
   *  stray delimiter left brace depth or a quote open — or if the parser, whose
   *  fields a citation shows, reads the entry's fields otherwise: a value that
   *  ends elsewhere, a name read in part, as `doi` of `:doi`, or a field in
   *  what the walk took for a stray value.  The range's boundaries then do not
   *  mean what they appear to, or an edit by offset changes another field than
   *  the one the parser reads, and nothing may be spliced into it. */
  readonly unbalanced: boolean;
  /** The entry-type token (`article` in `@article{...`), with its half-open
   *  offsets within the scanned text, so a caller rewriting the type replaces
   *  exactly the token the walk read rather than re-deriving the header
   *  grammar.  Undefined when the text does not start with an entry header. */
  readonly entryType?: { readonly raw: string; readonly start: number; readonly end: number };
}

/** One `name = value` occurrence found by the body walk. */
export interface BibtexEntryFieldOccurrence {
  /** Lowercased field name. */
  readonly name: string;
  /** The value's text with its delimiters removed, exactly as written — no
   *  unescaping, so callers can normalize as their own comparison requires. */
  readonly value: string;
  /** How the value was written.  A `bare` value that is not all digits is a
   *  `@string` macro reference: what it stands for is defined elsewhere in the
   *  file, so its spelling is not its value — `zotero-key = ABCD1234` names a
   *  macro, not the item key `ABCD1234`.  A bare number (`year = 2020`) is a
   *  literal and means itself. */
  readonly delimiter: 'brace' | 'quote' | 'bare';
  /** Half-open offsets of the value within the scanned entry text, delimiters
   *  included for brace/quote values.  Replacing exactly this slice rewrites
   *  the value while leaving the field name's own spelling and the
   *  surrounding layout untouched. */
  readonly valueStart: number;
  readonly valueEnd: number;
}

/** What may appear in a field name.  BibTeX names are far more permissive than
 *  the identifiers they usually are: everything up to the next separator is
 *  part of the name, so `:doi`, `+doi`, `.doi` and `@doi` are all names in
 *  their own right.
 *
 *  Defined by exclusion, and deliberately so.  A caller matches on these names
 *  to decide whether an entry carries an identifier, and every character
 *  wrongly left out of a name splits it — reading `:doi` as `doi` invents a
 *  DOI field the file does not have.  The characters are BibTeX's, and the
 *  parser's (see BIBTEX_IDENTIFIER_CHAR), so the walk and the parser read
 *  the same names; what ends one includes whitespace, the `=` that follows
 *  it, the `,` between fields, the value delimiters, and the `#`/`%` the
 *  surrounding walk must still see. */
const NAME_CHAR_RE = new RegExp(BIBTEX_IDENTIFIER_CHAR);
const NAME_START_RE = NAME_CHAR_RE;
// The spaces BibTeX reads between the parts of an entry, and the line ends
// it reads as one; any other, as a no-break space, it reads in a name or a
// macro's, where the parser reads a space, so the walk refuses it
const SPACE_RE = /[\t\n\r ]/;

/** Walk one entry's body, reporting what sits at the entry's own lexical level.
 *
 *  `parseBibtex` answers "what are this entry's field values"; this answers
 *  "is this entry's text unambiguous enough to edit by offset".  They are
 *  different questions: a value can be read correctly out of an entry whose
 *  bytes still cannot be safely rewritten, because a `%` may or may not have
 *  commented out the rest of a line and the parser's field regex simply skips
 *  past whatever it does not recognize.
 *
 *  `rawEntry` must be an exact parsed entry range — `raw.get(key)`, or a slice
 *  taken from a `BibtexSourceRange`. */
export function scanBibtexEntryBody(rawEntry: string): BibtexEntryBodyScan {
  const fields: BibtexEntryFieldOccurrence[] = [];
  let hasTopLevelComment = false;
  let hasConcatenation = false;
  let unbalanced = false;

  // Its header as the parser reads it (see readEntryHeader)
  const read = rawEntry[0] === '@' ? readEntryHeader(rawEntry, 0) : undefined;
  const header = read && 'type' in read ? read : undefined;
  const entryType = header
    ? { raw: header.type, start: header.typeStart, end: header.typeStart + header.type.length }
    : undefined;

  const result = (): BibtexEntryBodyScan => ({
    hasTopLevelComment,
    hasConcatenation,
    fieldNames: fields.map(f => f.name),
    fields,
    unbalanced,
    ...(entryType !== undefined ? { entryType } : {}),
  });

  // The body starts after the key, as the parser reads it (see
  // readEntryKey): past its comma, or at the closer, for an entry with no
  // fields, as `@article{k}`.
  const key = header ? readEntryKey(rawEntry, header.end, header.opener === '(' ? ')' : '}') : undefined;
  if (!key) return result();

  // Stop before the closing delimiter, which is the last character of an exact
  // entry range.
  const end = rawEntry.length - 1;
  let i = key.bodyStart;

  const isEscaped = (pos: number): boolean => {
    let backslashes = 0;
    for (let k = pos - 1; k >= 0 && rawEntry[k] === '\\'; k--) backslashes++;
    return backslashes % 2 === 1;
  };

  /** End of the `{…}` value at `at` under one reading of escapes, or -1 if it
   *  does not close within the body.  `honourEscapes` distinguishes the two
   *  readings in the wild: biber and JabRef treat `\{` and `\}` as literal
   *  text, classic bibtex counts every brace. */
  const braceEnd = (at: number, honourEscapes: boolean): number => {
    let depth = 0;
    for (let k = at; k < end; k++) {
      if (honourEscapes && rawEntry[k] === '\\') {
        k++;
        continue;
      }
      if (rawEntry[k] === '{') depth++;
      else if (rawEntry[k] === '}' && --depth === 0) return k + 1;
    }
    return -1;
  };

  /** Consume a `{…}` value from `at`, returning the offset just past its
   *  closing brace, or -1 if the two readings of it disagree.
   *
   *  Both are computed, because a value that ends in a different place
   *  depending on the reader is a value whose text cannot be edited by offset:
   *  `note = {x \} doi = {10.1/a}, \{ y}` is one note to biber and a note plus
   *  a DOI field to classic bibtex, and linking on that DOI would assert an
   *  identifier the file does not unambiguously carry. */
  const skipBraced = (at: number): number => {
    const escaped = braceEnd(at, true);
    return escaped === braceEnd(at, false) ? escaped : -1;
  };

  /** End of the `"…"` value at `at` as a reader that lets a backslash escape
   *  any character reads it, or -1.  A `{…}` group inside protects a literal
   *  quote, so its braces belong to the value, not to the entry — but a `}`
   *  with no `{` open is unbalanced to every reader, and BibTeX itself reports
   *  it, so the value has no agreed end. */
  const quoteEnd = (at: number): number => {
    let depth = 0;
    for (let k = at + 1; k < end; k++) {
      if (rawEntry[k] === '\\') {
        k++;
        continue;
      }
      if (rawEntry[k] === '{') depth++;
      else if (rawEntry[k] === '}') {
        if (depth === 0) return -1;
        depth--;
      } else if (rawEntry[k] === '"' && depth === 0) return k + 1;
    }
    return -1;
  };

  // Where each quoted value ends as BibTeX and the parser read it
  let bibtexQuoteEnds: Int32Array | undefined;

  /** Consume a `"…"` value from `at`, returning the offset just past its
   *  closing quote, or -1 if the readings of it disagree, as for a braced
   *  value: the one above, and BibTeX's (see quotedValueEnds), which counts
   *  an escaped brace as a brace, so `"a \{ b"` doesn't end at its last `"`,
   *  which is in the group `\{` opens. */
  const skipQuoted = (at: number): number => {
    const escaped = quoteEnd(at);
    bibtexQuoteEnds ??= quotedValueEnds(rawEntry);
    return escaped === bibtexQuoteEnds[at] + 1 ? escaped : -1;
  };

  /** Consume whatever value begins at `at`, recording it under `name`.
   *  Returns the offset just past it, or -1 if it never closes. */
  const readValue = (name: string, at: number): number => {
    const ch = rawEntry[at];
    if (ch === '{') {
      const close = skipBraced(at);
      if (close === -1) return -1;
      fields.push({
        name,
        value: rawEntry.slice(at + 1, close - 1),
        delimiter: 'brace',
        valueStart: at,
        valueEnd: close,
      });
      return close;
    }
    if (ch === '"') {
      const close = skipQuoted(at);
      if (close === -1) return -1;
      fields.push({
        name,
        value: rawEntry.slice(at + 1, close - 1),
        delimiter: 'quote',
        valueStart: at,
        valueEnd: close,
      });
      return close;
    }
    let bareEnd = at;
    while (bareEnd < end && NAME_CHAR_RE.test(rawEntry[bareEnd])) bareEnd++;
    if (bareEnd === at) return at;
    fields.push({
      name,
      value: rawEntry.slice(at, bareEnd),
      delimiter: 'bare',
      valueStart: at,
      valueEnd: bareEnd,
    });
    return bareEnd;
  };

  // Whether a value, or the operand of a concatenation, ended last, which
  // BibTeX reads only a `,`, a `#` or the entry's end after, and whether a
  // `#` came last, which an operand comes after; and after a comma, a field
  // or the entry's end: anything else, a `name =` with no value too, is text
  // BibTeX reads as an error, after which it reads none of the entry, where
  // the parser reads on, so the entry isn't edited. Once a `%` is read, the
  // entry is refused for it (see hasTopLevelComment), which other readers
  // read as a comment, so the text after it isn't held to this.
  let afterValue = false;
  let afterHash = false;
  const misread = (): boolean => !hasTopLevelComment;

  // Every value is consumed whole by `readValue`, so the loop itself only ever
  // stands at the entry's own lexical level.
  while (i < end) {
    const ch = rawEntry[i];
    if (misread() && (afterValue
      ? !SPACE_RE.test(ch) && ch !== ',' && ch !== '#' && ch !== '%'
      : ch === ',' || ch === '#')) {
      unbalanced = true;
      break;
    }
    if (ch === ',') afterValue = false;

    if (ch === '%' && !isEscaped(i)) {
      hasTopLevelComment = true;
    } else if (ch === '#' && !isEscaped(i)) {
      hasConcatenation = true;
      afterValue = false;
      afterHash = true;
    } else if (ch === '{' || ch === '"') {
      // A delimited run with no `name =` before it: the second operand of a
      // concatenation, or a stray.  It still has to close.
      const close = ch === '{' ? skipBraced(i) : skipQuoted(i);
      if (close === -1 || (!afterHash && misread())) {
        unbalanced = true;
        break;
      }
      i = close;
      afterValue = true;
      afterHash = false;
      continue;
    } else if (ch === '}' || ch === ')') {
      // A closer at the entry's own level: the range ends somewhere other than
      // where it appears to.
      unbalanced = true;
      break;
    } else if (NAME_START_RE.test(ch)) {
      // A name is a field name only when an `=` follows it; a bare value such
      // as `month = jan` is a word here too.
      let nameEnd = i;
      while (nameEnd < end && NAME_CHAR_RE.test(rawEntry[nameEnd])) nameEnd++;
      let after = nameEnd;
      while (after < end && SPACE_RE.test(rawEntry[after])) after++;
      if (rawEntry[after] !== '=') {
        // A bare operand of a concatenation, or a word that is no field's
        if (!afterHash && misread()) {
          unbalanced = true;
          break;
        }
        i = nameEnd;
        afterValue = true;
        afterHash = false;
        continue;
      }
      let valueStart = after + 1;
      while (valueStart < end && SPACE_RE.test(rawEntry[valueStart])) valueStart++;
      const next = readValue(rawEntry.slice(i, nameEnd).toLowerCase(), valueStart);
      if (next === -1 || (next === valueStart && misread())) {
        unbalanced = true;
        break;
      }
      i = next;
      afterValue = true;
      afterHash = false;
      continue;
    } else if (!SPACE_RE.test(ch) && ch !== ',' && misread()) {
      // A character that starts no field, value or name, as an = or a (
      unbalanced = true;
      break;
    }
    i++;
  }

  if (!unbalanced && afterHash && misread()) unbalanced = true;
  if (!unbalanced && !readsAsParserDoes(rawEntry, fields)) unbalanced = true;
  return result();
}

/** Whether the parser reads an entry's fields as the body walk read them
 *  (`fields`): the same names, as the walk lowercases them, and values, at
 *  the same offsets (see readBibtexFields) */
function readsAsParserDoes(rawEntry: string, fields: readonly BibtexEntryFieldOccurrence[]): boolean {
  const bodyStart = entryBodyStart(rawEntry);
  if (bodyStart === undefined) return fields.length === 0;
  const parsed = readBibtexFieldRanges(rawEntry.slice(bodyStart, -1));
  return parsed.length === fields.length && parsed.every((field, k) =>
    field.name.toLowerCase() === fields[k].name
    && field.value === fields[k].value
    && bodyStart + field.end + 1 === fields[k].valueEnd);
}

/** Indentation of an entry's existing field lines, so an inserted field sits
 *  with them rather than announcing itself.  Two spaces — this codebase's
 *  generated BibTeX — is the fallback for an entry written on one line. */
const FIELD_LINE_RE = new RegExp('\\n([ \\t]+)(?![0-9])' + BIBTEX_IDENTIFIER_CHAR + '+[ \\t]*=');

export function detectBibtexFieldIndent(rawEntry: string): string {
  const m = FIELD_LINE_RE.exec(rawEntry);
  return m ? m[1] : '  ';
}

/** One `  name = {value},` line, in the form `spliceFieldsIntoEntry` expects.
 *
 *  The value is written verbatim: every caller passes an identifier that must
 *  survive byte-for-byte (a DOI, a Zotero URI, a copied field value), and
 *  escaping one would corrupt it.  A value containing an unbalanced brace
 *  would produce invalid BibTeX, so callers must not pass free text. */
export function formatBibtexFieldLine(name: string, value: string, indent = '  '): string {
  return indent + name + ' = {' + value + '},';
}

/** Splice additional raw field lines into a produced entry's raw text,
 *  inserting them before the closing `}`. Ensures a trailing comma on the
 *  last existing field, and a comma between the lines spliced, whether a
 *  line ends in one or not, so the result remains valid BibTeX.
 *
 *  Line endings: inserted lines use `eol`, which defaults to whatever
 *  `producedRaw` itself uses.  Pass the enclosing document's convention when
 *  it is known — a single-line entry carries no newline to infer from.
 *  Emitting bare LF into a CRLF entry would leave mixed endings, which
 *  surfaces as whole-file diff noise on Windows checkouts. */
export function spliceFieldsIntoEntry(
  producedRaw: string,
  fieldTexts: string[],
  eolArg?: BibtexEol,
): string {
  // Resolved after the no-op guard: detecting an EOL costs a scan of the
  // entry, and a splice with nothing to add returns the input untouched.
  if (fieldTexts.length === 0) return producedRaw;
  const eol = eolArg ?? detectEntryEol(producedRaw) ?? '\n';

  // `producedRaw` is an exact parsed entry range, so its final character is the
  // authoritative closer — a paren-delimited entry must be closed with `)`.
  // Falling back to `lastIndexOf('}')` here would rewrite `@article(k, ...)`
  // into something that no longer parses.
  const closingPos = producedRaw.length - 1;
  const closer = producedRaw[closingPos];
  if (closer !== '}' && closer !== ')') return producedRaw;

  const head = producedRaw.slice(0, closingPos);
  const trimmed = head.trimEnd();

  // Ensure a trailing comma on the last existing field so the splice stays
  // valid.  The comma is *inserted* after the last field token rather than
  // appended after a trim: whitespace the author left before the closer is
  // unrelated to the edit, and deleting it turns adding a field into a
  // reformat.
  // The text before the closer ends in the opener's character where the
  // entry has no key and no fields, as `@article{}`, which takes no comma;
  // but also where it has no fields and its key ends in that character, as
  // `k(` in `@article(k()` (see readEntryKey), which a comma must follow.
  const opener = closer === ')' ? '(' : '{';
  const header = producedRaw[0] === '@' ? readEntryHeader(producedRaw, 0) : undefined;
  const key = header && 'type' in header && header.opener === opener ? readEntryKey(producedRaw, header.end, closer) : undefined;
  const endsInKey = key !== undefined && key.keyStart + key.key.length === trimmed.length;
  const needsComma =
    trimmed.length > 0 && !trimmed.endsWith(',') && (!trimmed.endsWith(opener) || endsInKey);
  const body = needsComma ? trimmed + ',' + head.slice(trimmed.length) : head;
  const before = body + (body.endsWith('\n') ? '' : eol);

  // Each line's own comma off, and one between each two, so the last has
  // none, for consistency with serializeBibtex
  const cleaned = fieldTexts.map(ft => ft.trimEnd().replace(/,$/, ''));

  return before + cleaned.join(',' + eol) + eol + closer;
}

/** Whether two fields of a name say the same: the same text as written, but
 *  for the delimiters around it and runs of white space. Two that read the
 *  same may not, as {NASA} and {{NASA}}, or a tie and \textasciitilde{} in a
 *  name. Where import wrote `b` from a citation's data (`generated`), which
 *  has none of that to tell, as it puts every title in {{}} and an accent as
 *  its letter, whether they read the same is all there is to compare. */
function sameFieldValue(name: string, a: BibtexFieldRange, b: BibtexFieldRange, generated: boolean): boolean {
  // The copy of a .bib file in a .docx has LF for its CRLF
  const [written, other] = [a, b].map(field => field.parts.join('#').replace(/\r\n?/g, '\n'));
  if (written === other) return true;
  // A macro's name isn't its text, nor a concatenation its first part
  const isText = (field: BibtexFieldRange) => field.parts.length === 1 && !isBibtexMacro(field.parts[0]);
  if (!isText(a) || !isText(b)) return false;
  const [x, y] = [a, b].map(field => VERBATIM_BIBTEX_FIELDS.has(name) ? field.value.replace(/\r\n?/g, '\n') : collapseBibtexWhitespace(name, field.value));
  if (x === y) return true;
  // A pubstate is read as it's written (see BibtexEntry.writtenFields)
  if (!generated || name === 'pubstate' || AUTHOR_FIELDS.has(name) && b.value.includes('\\textasciitilde')) return false;
  const [read, given] = [a, b].map(field => decodeBibtexFieldValue(name, field.value, field.braced));
  return read.text === given.text && read.tex === given.tex;
}

/** Whether a part of a field's value (see BibtexFieldRange) is a macro's name */
function isBibtexMacro(part: string): boolean {
  return !/^[{"0-9]/.test(part);
}

/** A macro an @string declares */
interface BibtexMacro {
  name: string;
  start: number;
  end: number;
  parts: string[];
  /** What each macro in its value is there, which BibTeX reads as it reads
   *  the declaration */
  uses: Map<string, BibtexMacro>;
  /** Its value with no macro in it but those no @string declares; undefined
   *  for one longer than MAX_MACRO_VALUE */
  value: string[] | undefined;
}

// Far more than the 20,000 characters BibTeX reads of a field, as a few
// declarations that each use the last twice make a value of any length
const MAX_MACRO_VALUE = 100_000;

/** A value's parts with each macro's in place of its name, but for one no
 *  @string declares; undefined for a value longer than MAX_MACRO_VALUE */
function withoutMacros(parts: string[], uses: (name: string) => BibtexMacro | undefined): string[] | undefined {
  const value: string[] = [];
  let length = 0;
  for (const part of parts) {
    const macro = isBibtexMacro(part) ? uses(part.toLowerCase()) : undefined;
    for (const read of macro ? macro.value ?? [] : [part]) {
      length += read.length;
      value.push(read);
    }
    if (macro && !macro.value || length > MAX_MACRO_VALUE) return undefined;
  }
  return value;
}

/** The macros a .bib file's @string declarations give, by name, in lower
 *  case, as BibTeX compares them, and what one is at a place in the file */
function bibtexMacros(text: string, declarations: ScannedBibtex['strings']) {
  const byName = new Map<string, BibtexMacro[]>();
  const at = (name: string, place: number): BibtexMacro | undefined => {
    const all = byName.get(name) ?? [];
    let k = all.length - 1;
    while (k >= 0 && all[k].end > place) k--;
    return all[k];
  };
  for (const { start, end } of declarations) {
    const header = readEntryHeader(text, start);
    if (!('type' in header) || header.type.toLowerCase() !== 'string') continue;
    const [field] = readBibtexFieldRanges(text.slice(header.end, end - 1));
    if (!field) continue;
    const name = field.name.toLowerCase();
    const uses = new Map<string, BibtexMacro>();
    for (const part of field.parts) {
      const used = isBibtexMacro(part) ? at(part.toLowerCase(), start) : undefined;
      if (used) uses.set(part.toLowerCase(), used);
    }
    const value = withoutMacros(field.parts, used => uses.get(used));
    const macro = { name, start, end, parts: field.parts, uses, value };
    const all = byName.get(name);
    if (all) all.push(macro);
    else byName.set(name, [macro]);
  }
  return { byName, at };
}

/** A value of withoutMacros as text, however its parts are written. BibTeX
 *  drops the white space at the ends of a field, but not of a macro, which
 *  can have more after it. */
function macroText(value: string[] | undefined): string | undefined {
  return value?.map(part => isBibtexMacro(part) ? '\0' + part.toLowerCase() + '\0' : /^[{"]/.test(part) ? part.slice(1, -1) : part).join('').replace(/\s+/g, ' ');
}

/** Gives each entry the merge takes from `produced` the macros it uses, so
 *  each means there what it does in `produced`: `carry` gives the text of
 *  the entry with what goes before it. Where the existing file declares a macro the same,
 *  its declaration serves; where it has none, the produced one goes before
 *  the entry. Where neither can, as the existing file declares or uses the
 *  name otherwise, or can't be read whole, the macro's text takes its place. */
function bibtexMacroCarrier(existing: string, existingResult: ScannedBibtex, produced: string, producedResult: ScannedBibtex, eol: () => string) {
  const theirs = bibtexMacros(produced, producedResult.strings);
  let ownRead: ReturnType<typeof bibtexMacros> | undefined;
  const own = () => ownRead ??= bibtexMacros(existing, existingResult.strings);
  const brought = new Map<string, BibtexMacro>();
  // The names of those of them not written yet
  const pending = new Set<string>();
  // The names a declaration brought from `produced` could change: those the
  // existing file uses, declared or not, as a style declares jan, and those
  // `produced` uses undeclared
  let taken: Set<string> | undefined;
  const namesTaken = (): Set<string> => {
    const names = new Set<string>();
    const add = (text: string, result: ScannedBibtex, unless: (name: string, place: number) => boolean) => {
      for (const { start, end } of [...result.ranges, ...result.strings]) {
        const raw = text.slice(start, end);
        const header = readEntryHeader(raw, 0);
        if (!('type' in header)) continue;
        const type = header.type.toLowerCase();
        const body = type === 'string' || type === 'preamble' ? header.end : entryBodyStart(raw) ?? raw.length;
        // A preamble is a value with no name
        for (const { parts } of readBibtexFieldRanges((type === 'preamble' ? 'preamble=' : '') + raw.slice(body, -1))) {
          for (const part of parts) if (isBibtexMacro(part) && !unless(part.toLowerCase(), start)) names.add(part.toLowerCase());
        }
      }
    };
    add(existing, existingResult, () => false);
    add(produced, producedResult, (name, place) => theirs.at(name, place) !== undefined);
    return names;
  };

  /** `raw`, the entry at `start` in `produced`, to go at `place` in the
   *  existing file, whose entry's fields it takes the place of are `replaced` */
  const carry = (raw: string, start: number, place: number, replaced?: Map<string, BibtexFieldRange>): string => {
    const bodyStart = theirs.byName.size > 0 ? entryBodyStart(raw) : undefined;
    if (bodyStart === undefined) return raw;
    const before: string[] = [];
    /** Whether `macro`'s name can stand for it at `place` */
    const stands = (macro: BibtexMacro): boolean => {
      if (pending.has(macro.name)) return false;
      const there = own().at(macro.name, place) ?? brought.get(macro.name);
      if (there) return there === macro || macroText(there.value) !== undefined && macroText(there.value) === macroText(macro.value);
      if (!existingResult.rangesTrusted || own().byName.has(macro.name)) return false;
      taken ??= namesTaken();
      return !taken.has(macro.name);
    };
    const written = (parts: string[], uses: (name: string) => BibtexMacro | undefined): string[] => parts.flatMap(part => {
      const macro = isBibtexMacro(part) ? uses(part.toLowerCase()) : undefined;
      return macro && !stands(macro) ? macro.value ?? part : part;
    });
    const bring = (macros: BibtexMacro[]) => {
      const needed: BibtexMacro[] = [];
      // Before any is written, as one can use another a later one replaces,
      // which it then has to write out
      const need = (macro: BibtexMacro) => {
        if (own().at(macro.name, place) || brought.has(macro.name) || !stands(macro)) return;
        brought.set(macro.name, macro);
        pending.add(macro.name);
        needed.push(macro);
      };
      macros.forEach(need);
      for (const { uses } of needed) uses.forEach(need);
      for (const { name, start, end, parts, uses } of needed.sort((a, b) => a.start - b.start)) {
        const value = written(parts, used => uses.get(used));
        before.push(value.every((part, k) => part === parts[k]) ? produced.slice(start, end) : '@string{' + name + ' = ' + value.join(' # ') + '}');
        pending.delete(name);
      }
    };
    let out = '', copied = 0;
    for (const { name, parts, end, last } of readBibtexFieldRanges(raw.slice(bodyStart, -1))) {
      const macros = parts.filter(isBibtexMacro).map(part => theirs.at(part.toLowerCase(), start)).filter(macro => macro !== undefined);
      if (macros.length === 0) continue;
      // A field the existing entry writes the same is as its file declares it
      if (replaced?.get(name.toLowerCase())?.parts.join('#') === parts.join('#') && macros.every(macro => own().at(macro.name, place))) continue;
      const value = written(parts, part => theirs.at(part, start));
      bring(macros);
      out += raw.slice(copied, bodyStart + end + 1 - parts[0].length) + (value.every((part, k) => part === parts[k]) ? raw.slice(bodyStart + end + 1 - parts[0].length, bodyStart + last + 1) : value.join(' # '));
      copied = bodyStart + last + 1;
    }
    return before.map(declaration => declaration + eol()).join('') + out + raw.slice(copied);
  };
  /** Whether BibTeX reads the same in a field of the existing file, at
   *  `place`, and one of `produced`, at `start`, where a macro is in either */
  const readsSame = (field: BibtexFieldRange, place: number, given: BibtexFieldRange, start: number): boolean => {
    if (![...field.parts, ...given.parts].some(isBibtexMacro)) return false;
    const text = macroText(withoutMacros(field.parts, name => own().at(name, place)))?.trim();
    return text !== undefined && text === macroText(withoutMacros(given.parts, name => theirs.at(name, start)))?.trim();
  };
  return { carry, readsSame };
}

/** Where `text`, what follows a .bib file's last entry, opens something that
 *  BibTeX would read an entry added after it as part of, or -1. It has no %
 *  comments, so `% @book{` with no closer opens an entry there, and an @ that
 *  ends the text starts a type, to which white space is no end. */
function bibtexLeftOpenAt(text: string): number {
  // For each { and (, whether an entry it opens is still open at the text's
  // end, by its delimiters, which BibTeX counts in quotes too, read from the
  // end, so each character once. In parens, a ) in a quoted value is text;
  // but one in a quote that ends counts as a closer where no other closes
  // the entry, where the line mergeBibtex adds serves BibTeX. So the four
  // are whether an entry in parens is open read on from here: not in a
  // quote, the same after a ) in one, and both in a quote.
  const open = new Uint8Array(text.length);
  let paren = [true, false, true, true];
  const outer: boolean[][] = [];
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text[i];
    if (c === '}') {
      outer.push(paren);
      // The group's }, one too many for an entry in it, which BibTeX
      // reports, and reads on for the next @
      paren = [false, false, false, false];
    } else if (c === '{') {
      open[i] = outer.length > 0 ? 0 : 1;
      paren = outer.pop() ?? [true, true, true, true];
    } else if (c === '(') open[i] = paren[0] ? 1 : 0;
    else if (c === ')') paren = [false, false, paren[3], paren[3]];
    else if (c === '"') paren = [paren[2], paren[3], paren[0], paren[1]];
  }
  for (let at = text.indexOf('@'); at !== -1;) {
    const header = readEntryHeader(text, at);
    // BibTeX reads on past an @comment for the next @, so it opens nothing
    if ('type' in header && header.type.toLowerCase() !== 'comment' && open[header.end - 1]) return at;
    at = text.indexOf('@', 'type' in header ? header.end : header.resume);
  }
  const trimmed = text.trimEnd();
  return trimmed.endsWith('@') ? trimmed.length - 1 : -1;
}

/** Merge a produced .bib (from conversion) into an existing one (from disk),
 *  whose every byte stays but those of an entry the merge changes:
 *  - An entry in both stays as written where each field the produced one
 *    has says the same in it (see sameFieldValue). Otherwise the produced text takes its place,
 *    with the fields only the existing one has spliced in.
 *  - Of entries that share a key, the parser reads the last, so the merge
 *    changes only that one.
 *  - Produced-only entries go at the end, or where BibTeX would read them as
 *    part of the text there (see bibtexLeftOpenAt), right after the last
 *    entry or declaration before that text, whose macros they may use.
 *  - Where the scan loses its place, as in an entry with no closer, it can't
 *    tell an entry from a field's text, so none is changed, and
 *    produced-only entries go after the last one or declaration before that
 *    place.
 *  - A line may follow the last entry, where the merge wrote it, for BibTeX
 *    to find it.
 *  - A produced entry comes with the @string declarations it uses (see
 *    bibtexMacroCarrier).
 *  Citation keys are case-sensitive: `Smith2020` and `smith2020` are treated as
 *  distinct entries, consistent with the case-preserving behavior of parseBibtex.
 *  This is a post-processing step that runs after any restoration layer.
 *  `reader` is the caller's, where it has read either file already.
 *  `authored` has the keys of the produced entries someone wrote, where
 *  import wrote the rest from citations' data; without it, all are. */
export function mergeBibtex(existing: string, produced: string, reader = new BibtexReader(), authored?: ReadonlySet<string>): string {
  if (!existing || existing.trim().length === 0) return produced;
  if (!produced || produced.trim().length === 0 || produced === existing) return existing;

  // Fallback only, for entries too short to carry a newline of their own —
  // an entry that does have one is authoritative about its own layout.  Most
  // merges never need it, and on a tie `detectBibtexEol` re-scans the whole
  // document, so resolve it at most once and only on demand.
  let producedEolCache: BibtexEol | null = null;
  const producedEol = () => (producedEolCache ??= detectBibtexEol(produced));
  const existingResult = reader.scan(existing);
  const producedResult = reader.scan(produced);
  // The existing file's line end: a lone CR in a file with no line feed,
  // whose lines end so, as classic Mac OS wrote them, and which
  // detectBibtexEol, whose callers write LF or CRLF, reads as LF
  const existingEol = () => existing.includes('\r') && !existing.includes('\n') ? '\r' : detectBibtexEol(existing);
  const macros = bibtexMacroCarrier(existing, existingResult, produced, producedResult, existingEol);
  const producedStarts = new Map(producedResult.ranges.map(range => [range.key, range.start]));

  /** The text the merge writes for an entry both files have */
  const mergedEntry = (key: string, existingText: string, producedText: string, place: number): string => {
    if (producedText === existingText) return existingText;
    // Compared as written: an entry's `fields` would decode every value of
    // it, and of a whole library's entries
    const existingFields = readEntryFields(existingText);
    const producedFields = readEntryFields(producedText);
    const generated = authored !== undefined && !authored.has(key);
    if (existingResult.parsed.get(key)?.type === producedResult.parsed.get(key)?.type && existingFields && producedFields && [...producedFields].every(([name, field]) => {
      const kept = existingFields.get(name);
      return kept !== undefined && (sameFieldValue(name, kept, field, generated) || macros.readsSame(kept, place, field, producedStarts.get(key)!));
    })) return existingText;
    const missingFields = [...existingFields ?? []].filter(([name]) => !producedFields?.has(name));

    const taken = macros.carry(producedText, producedStarts.get(key)!, place, existingFields);

    // No missing fields → emit produced raw text
    if (missingFields.length === 0) return taken;

    // Splice missing fields from existing into produced, each at the
    // produced entry's indentation
    const indent = detectBibtexFieldIndent(producedText);
    const fieldTexts = missingFields.map(([, field]) => bibtexFieldLine(field, indent));

    // Keep each entry internally consistent: a mixed-ending file must not
    // have its minority-convention entries rewritten to the majority one.
    // Only a newline at the entry's own level counts — one buried in a field
    // value is payload and says nothing about the entry's layout.
    const entryEol = detectEntryEol(producedText) ?? producedEol();
    return spliceFieldsIntoEntry(taken, fieldTexts, entryEol);
  };

  let out = '';
  // The existing file is in `out` to here
  let at = 0;
  // The last entry the merge changed, where it is in the existing file
  let replaced: { start: number; text: string } | undefined;
  if (existingResult.rangesTrusted) {
    const lastStarts = new Map(existingResult.ranges.map(range => [range.key, range.start]));
    for (const { key, start, end } of existingResult.ranges) {
      const producedText = producedResult.raw.get(key);
      if (producedText === undefined || lastStarts.get(key) !== start) continue;
      const existingText = existing.slice(start, end);
      const text = mergedEntry(key, existingText, producedText, start);
      if (text === existingText) continue;
      out += existing.slice(at, start) + text;
      at = end;
      replaced = { start, text };
    }
  }

  const addedKeys = [...producedResult.raw.keys()].filter(key => !existingResult.raw.has(key));
  const addedAt = (place: number) => addedKeys.map(key => macros.carry(producedResult.raw.get(key)!, producedStarts.get(key)!, place));
  // The existing file's text between two places, with commas, which open
  // nothing, in place of its declarations, which BibTeX reads whole
  const undeclared = (from: number, to: number): string => {
    let text = '';
    for (const { start, end } of existingResult.strings) {
      if (start < from || end > to) continue;
      text += existing.slice(from + text.length, start) + ','.repeat(end - start);
    }
    return text + existing.slice(from + text.length, to);
  };
  // BibTeX reads an @ in a % comment, so text before an entry such as
  // `% alice@example.test` or `% see @foo(k)` leaves it expecting a { or a
  // ( or a key's , where the entry's @ is. It reports that, and reads on
  // from that @, but not where that @ is on the file's last line: it stops
  // at the end of the file instead, and the entry is lost. So a line follows
  // the last entry, where the merge wrote it, `text` with `rest` after it,
  // and the text `before` it has an @. BibTeX ends a line at a CR and again
  // at an LF, so in a CRLF file the empty one between them is that line.
  const lineAfter = (before: string, text: string, rest: string): string => {
    let line = '';
    if (before.includes('@')) while (!/[\r\n][^]/.test(text + rest + line)) line += existingEol();
    return line;
  };
  const ranges = existingResult.ranges;
  const rest = existing.slice(at);
  if (addedKeys.length === 0) {
    return out + rest + (replaced && replaced.start === ranges[ranges.length - 1].start
      ? lineAfter(undeclared(ranges.length > 1 ? ranges[ranges.length - 2].end : 0, replaced.start), replaced.text, rest) : '');
  }

  const blank = existingEol().repeat(2);
  const lastEntry = ranges.filter(range => range.trusted).pop()?.end ?? 0;
  const tail = undeclared(lastEntry, existing.length);
  const open = existingResult.rangesTrusted ? bibtexLeftOpenAt(tail) : existing.length;
  if (open !== -1) {
    // At the file's start, after its byte order mark, where it has neither
    const declared = existingResult.strings.filter(({ end }) => end <= lastEntry + open).pop()?.end ?? 0;
    const sound = Math.max(lastEntry, declared);
    const to = sound || (existing.startsWith('\uFEFF') ? 1 : 0);
    const after = existing.slice(to);
    return out + existing.slice(at, to) + (sound ? blank : '') + addedAt(to).join(blank) + (/^[\r\n]/.test(after) ? '' : blank) + after;
  }

  const added = addedAt(existing.length);
  // Before the file's own ending
  out += rest;
  const body = out.trimEnd();
  const ending = out.slice(body.length);
  return body + blank + added.join(blank) + ending + (added.length === 1 ? lineAfter(tail, added[0], ending) : '');
}
