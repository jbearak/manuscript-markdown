// Which of a paragraph's characters its Markdown has a backslash before, or
// writes as a reference, as \* and &nbsp;. Word has only the character, so
// import puts a backslash where Markdown would read the character as syntax,
// and nowhere else, and export notes where the paper differs. A character is
// told by which of its kind in the text it is, so what's noted holds no text
// of the paper's, and import writes one so only where the paragraph still
// reads as it does.
import { decodeHTML } from 'entities';
import { BREAK } from './break-forms';
import { criticSpansIn, formatTags, inlineReading, visitInline } from './inline-reading';
import { valueSpanAt } from './inline-syntax';

/** For each character the paper writes with a backslash or a reference:
 *  the character, how it's written, and which of that character in the text
 *  are written so. Any other of it is written as it is. */
export type WrittenCharacters = Array<[character: string, written: string, at: number[]]>;

/** Whether `read`, from a document, is that, and each is written as the
 *  character it says */
export function isWrittenCharacters(read: unknown): read is WrittenCharacters {
  return Array.isArray(read) && read.every(entry => {
    if (!Array.isArray(entry) || entry.length !== 3) return false;
    const [character, written, at] = entry as unknown[];
    if (typeof character !== 'string' || typeof written !== 'string' || !Array.isArray(at) || !at.every(Number.isInteger)) return false;
    const [only, ...more] = charactersOf(written, () => false);
    return !!only && more.length === 0 && only.character === character && written !== character;
  });
}

/** One of the characters of Markdown, where it is and as it's written, and
 *  the `rest` of what a reference to more than one is, as &fjlig; to f and j */
interface Character { at: number; written: string; character: string; rest: string }

const ESCAPE_OR_REFERENCE_AT = /\\([!-/:-@[-`{-~])|&(?:#[xX][a-fA-F0-9]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/y;
const CODE_OR_MATH_AT = /(`+)(?!`)[^]*?(?<!`)\1(?!`)|(\${1,2})(?!\$)(?:\\[^]|[^$\\])+\2/y;

const RANGE_MARKER_AT = /\{[#/][^\s{}>]+\}/y;
// See referenceByText in link-forms.ts
const NAMED_LABEL_AT = /\[(?:[^[\]\\\f]|\\[^])*(\f{1,2})\]/y;
const PLACEHOLDER_AT = /\{[\uE209\uE220-\uE27E]+\}/y;

/** Where the delimiters of emphasis and the line breaks are in `markdown`,
 *  by where each starts, whose characters aren't the text's, and import can
 *  write as another, as * for <i>, or a line's end for <br> */
export function delimitersIn(markdown: string): Map<number, number> {
  const found = new Map<number, number>(), isTag = formatTags();
  // And of a link that goes nowhere, which import has as marks
  let nowhere = false;
  if (/[*_~]|<\/?[a-z]|\]\(/i.test(markdown)) visitInline(markdown, (token, [start, end]) => {
    if (token.type === 'link_open') nowhere = !token.attrGet('href');
    if (nowhere && /^link_/.test(token.type)) found.set(start, end);
    if (/^(?:em|strong|s)_(?:open|close)$/.test(token.type) || token.type === 'html_inline' && (isTag(token.content) || BREAK.test(token.content))) found.set(start, end);
  });
  return found;
}

/** Each character of `markdown`, but for those of code and math, which hold
 *  a backslash as it is, and of emphasis's `delimiters`. `isVerbatim` says
 *  whether text that could be some is. */
export function* charactersOf(markdown: string, isVerbatim: (text: string) => boolean, delimiters?: ReadonlyMap<number, number>): Generator<Character> {
  const named = markdown.includes('\f');
  for (let at = 0; at < markdown.length; at++) {
    const delimiter = delimiters?.get(at);
    if (delimiter !== undefined) {
      at = delimiter - 1;
      continue;
    }
    const c = String.fromCodePoint(markdown.codePointAt(at)!);
    if (c === '`' || c === '$') {
      CODE_OR_MATH_AT.lastIndex = at;
      const text = CODE_OR_MATH_AT.exec(markdown)?.[0];
      if (text && isVerbatim(text)) {
        at += text.length - 1;
        continue;
      }
    }
    // A value's shortcode, or what stands for it while import writes
    if (c === '{' && /[{\uE209\uE220-\uE27E]/.test(markdown[at + 1] ?? '')) {
      const end = markdown[at + 1] === '{' ? valueSpanAt(markdown, at)?.end : (PLACEHOLDER_AT.lastIndex = at, PLACEHOLDER_AT.test(markdown)) ? PLACEHOLDER_AT.lastIndex : undefined;
      if (end !== undefined) {
        at = end - 1;
        continue;
      }
    }
    // A label or a comment's range's end, which can be written apart
    if (c === '{' && /[#/]/.test(markdown[at + 1] ?? '')) {
      RANGE_MARKER_AT.lastIndex = at;
      if (RANGE_MARKER_AT.test(markdown)) {
        at = RANGE_MARKER_AT.lastIndex - 1;
        continue;
      }
    }
    // The label import has after a link its text names, till all is written
    if (c === '[' && named) {
      NAMED_LABEL_AT.lastIndex = at;
      const label = NAMED_LABEL_AT.exec(markdown);
      if (label) {
        if (label[1].length > 1) yield { at, written: c, character: c, rest: '' };
        at = NAMED_LABEL_AT.lastIndex - label[1].length;
        continue;
      }
    }
    let written = c, character = c, rest = '';
    if (c === '\\' || c === '&') {
      ESCAPE_OR_REFERENCE_AT.lastIndex = at;
      const match = ESCAPE_OR_REFERENCE_AT.exec(markdown);
      const read = match && (match[1] ?? decodeHTML(match[0]));
      if (match && read !== match[0]) {
        [character, rest] = [String.fromCodePoint(read!.codePointAt(0)!), read!.replace(/^./su, '')];
        written = match[0];
      }
    }
    yield { at, written, character, rest };
    at += written.length - 1;
  }
}

/** A character to write otherwise: where it is, how long it is now, what to
 *  write, and the kind of it, which goes with the others of its kind, as one
 *  * can be syntax only with another */
interface Change { at: number; length: number; to: string; kind: string }

function withChanges(markdown: string, changes: readonly Change[]): string {
  let out = '', from = 0;
  for (const { at, length, to } of changes) {
    out += markdown.slice(from, at) + to;
    from = at + length;
  }
  return out + markdown.slice(from);
}

/** Which characters `markdown`, a paragraph's text or a table's cells', has
 *  a backslash before that it reads the same without, or as references */
export function writtenCharacters(texts: readonly string[]): WrittenCharacters | undefined {
  if (!texts.some(text => text.includes('\\') || text.includes('&'))) return undefined;
  const found = new Map<string, [string, string, number[]]>();
  const seen = new Map<string, number>();
  for (const text of texts) {
    if (!/[\\&*_~$`]|<\/?[a-z]|\]\(|\{\{</i.test(text)) {
      for (const c of text.replace(/\{[#/][^\s{}>]+\}/g, '')) seen.set(c, (seen.get(c) ?? 0) + 1);
      continue;
    }
    for (const { written, character, rest } of charactersOf(text, inlineReading(text).isVerbatim, delimitersIn(text))) {
      const nth = seen.get(character) ?? 0;
      seen.set(character, nth + 1);
      for (const c of rest) seen.set(c, (seen.get(c) ?? 0) + 1);
      if (written === character) continue;
      let entry = found.get(written);
      if (!entry) found.set(written, entry = [character, written, []]);
      entry[2].push(nth);
    }
  }
  return found.size > 0 ? [...found.values()] : undefined;
}

/** Whether one of the fences in a paragraph's text, which import may have
 *  written with backslashes, opens and closes no equation in it */
export const holdsLoneFence = (markdown: string): boolean => [...markdown.matchAll(/\\?\$\\?\$/g)].length % 2 === 1;

// The line under a table's header, which makes the line before it one where
// that has as many cells
const TABLE_RULE = /^(?=[^|]*\|)[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
export const cellsOn = (line: string): number => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).length;

/** Whether the * or _ at `at`, and any next to it, have whitespace on each
 *  side, as in 3 * 4, where they start and end no emphasis */
function standsAlone(text: string, at: number, c: string): boolean {
  const around = (from: number, step: number) => {
    let i = from;
    while (text[i] === c || text[i] === '\\' && text[i + 1] === c) i += step;
    return text[i];
  };
  const before = around(at - 1, -1), after = around(at + 2, 1);
  return before !== undefined && after !== undefined && /\s/.test(before) && /\s/.test(after);
}

/** Writes the characters of a paragraph's or table's text, in turn, as the
 *  paper does (see WrittenCharacters), and with no other backslash that
 *  changes nothing it reads as. `startsBlock` says whether a line's text
 *  would start a block, one after others if it `continues` a paragraph,
 *  `known` whether the paper's Markdown is, so that `paper` has all it
 *  writes with a backslash, and `ends` whether the text ends its block. */
export function characterWriter(paper: WrittenCharacters | undefined, startsBlock: (line: string, continues: boolean) => boolean, known = false, rulesAreText = false): (markdown: string, ends?: boolean) => string {
  const seen = new Map<string, number>();
  const papers = new Map<string, Map<number, string>>();
  for (const [character, written, at] of paper ?? []) {
    let own = papers.get(character);
    if (!own) papers.set(character, own = new Map());
    for (const nth of at) own.set(nth, written);
  }
  return (markdown, ends = false) => {
    if (papers.size === 0 && !(known ? /\\[*_`[\]\\${}=~\-+#<>.)@|:&]|&[#a-z]/i : /\\[*_`[\]\\]/).test(markdown)) return markdown;
    const { read, isVerbatim } = inlineReading(markdown);
    const changes: Change[] = [];
    let start = 0, leads = true, readTo = 0;
    // In CriticMarkup, whose lines export reads as one, none starts a block
    const isInSpan = known ? criticSpansIn(markdown) : () => false;
    // Nor does a LaTeX environment there, or that ends nowhere, or beside a
    // fence of no equation
    let hasLoneFence: boolean | undefined;
    const beginsNone = (at: number): boolean => known && markdown.startsWith('\\\\begin{', at) && (isInSpan(at) || !markdown.includes('end{', at) || (hasLoneFence ??= holdsLoneFence(markdown)));
    for (const { at, written, character, rest } of charactersOf(markdown, isVerbatim, papers.size > 0 ? delimitersIn(markdown) : undefined)) {
      const nth = seen.get(character) ?? 0;
      seen.set(character, nth + 1);
      for (const c of rest) seen.set(c, (seen.get(c) ?? 0) + 1);
      const own = papers.get(character);
      // How the paper writes it, or with no backslash
      const to = own ? own.get(nth) ?? character : written[0] === '\\' && ((known ? '*_`[]${}=~-+#<>.)@|:&' : '*_`[]').includes(character)
        || character === '\\' && (ends && at + 2 === markdown.length || beginsNone(at))) || known && written[0] === '&' && /^[^ \t\r\n]$/.test(character) ? character : written;
      if (to === written) continue;
      // One to more than one character, where they're all there
      const more = own?.has(nth) && to[0] === '&' ? decodeHTML(to).slice(character.length) : '';
      if (more && (written !== character || !markdown.startsWith(more, at + written.length))) continue;
      if (to === character) {
        // Whether only a number is before it on its line, read on from the last one
        for (; readTo < at; readTo++) {
          if (markdown[readTo] === '\n' || markdown[readTo] === '\v') [start, leads] = [readTo + 1, true];
          else if (leads && !/[\s\d]/.test(markdown[readTo])) leads = false;
        }
        const before = leads ? markdown.slice(start, at).trim() : 'x';
        let line = !leads ? '' : before + character + /^[^\n\v]*/.exec(markdown.slice(at + written.length))![0].replace(known ? /\\([*_`[\]${}=~\-+#<>.)@|:&])/g : /\\([*_`[\]])/g, (escaped, other: string) => '*_`[]'.includes(other) || !papers.has(other) ? other : escaped);
        if (known && line.includes('&')) line = line.replace(/&(?:lt|gt);/g, decodeHTML);
        // One of = alone is a heading's underline only after a line end, where
        // it goes on the line before then (see withLineEnds in converter.ts)
        if (/^\d*$/.test(before) && (TABLE_RULE.test(line) && !/^[-+*][ \t]/.test(line) ? !rulesAreText && start > 0 && cellsOn(line) === cellsOn(/[^\n\v]*$/.exec(markdown.slice(0, start - 1))![0]) : !isInSpan(at) && !beginsNone(at) && !/^=+[ \t]*$/.test(line) && startsBlock(line, start > 0))) continue;
      }
      changes.push({ at, length: written.length + more.length, to, kind: !own && '*_'.includes(character) && standsAlone(markdown, at, character) ? 'alone' : character === ']' ? '[' : character });
    }
    if (changes.length === 0) return markdown;
    // All at once, or else each kind of them that changes nothing
    const readsSame = (some: Change[]) => inlineReading(withChanges(markdown, some)).read === read;
    if (readsSame(changes)) return withChanges(markdown, changes);
    let kept: Change[] = [];
    for (const kind of new Set(changes.map(change => change.kind))) {
      const keptNow = new Set(kept);
      const more = changes.filter(change => change.kind === kind || keptNow.has(change));
      if (readsSame(more)) {
        kept = more;
        continue;
      }
      // Or each of the kind that changes nothing alone, as one of three `
      // with those right beside it, as each of two is part of one ``
      const each: Change[][] = [];
      for (const change of changes) {
        const last = each[each.length - 1], before = last?.[last.length - 1];
        if (change.kind !== kind) continue;
        if (before && before.at + before.length === change.at) last.push(change);
        else each.push([change]);
      }
      if (each.length > 1 && each.length <= MOST_TRIED) for (const some of each) {
        const with1 = new Set([...kept, ...some]);
        const together = changes.filter(change => with1.has(change));
        if (readsSame(together)) kept = together;
      }
    }
    return withChanges(markdown, kept);
  };
}

/** The most characters of a kind each tried apart */
const MOST_TRIED = 30;
