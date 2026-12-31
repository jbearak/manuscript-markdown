/**
 * Edits papers in Microsoft Word, one edit each, and checks that only what was
 * edited comes back changed.
 *
 *   bun scripts/word-edits.ts folder [--papers 40] [--seed 1]
 *   bun scripts/word-edits.ts folder --try    each edit, both ways, in a small one
 *   bun scripts/word-edits.ts folder --again  the files it edited before, without Word
 *
 * Each random paper gets a word found nowhere else, and Word finds it and
 * makes one edit there: replaces, deletes or adds beside it, with changes
 * tracked and not, comments on it, formats it, or starts a paragraph after it.
 * What each must come back as is known, as the same edit made in the Markdown.
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { basename, join, resolve } from 'path';
import fc from 'fast-check';
import { convertDocx } from '../src/converter';
import { convertMdToDocx } from '../src/md-to-docx';
import { getWordAutomationAvailability, runInWord, unpackZipEntries, wordDocsDir } from '../src/word-automation';
import { randomPaper } from '../test/random-paper';

const args = process.argv.slice(2);
const option = (name: string): string | undefined => { const at = args.indexOf(name); return at === -1 ? undefined : args.splice(at, 2)[1]; };
const tries = args.includes('--try') && args.splice(args.indexOf('--try'), 1).length > 0;
const again = args.includes('--again') && args.splice(args.indexOf('--again'), 1).length > 0;
const count = Number(option('--papers') ?? 40), seed = Number(option('--seed') ?? 1), folder = args[0] && resolve(args[0]);
if (!folder) { console.error('Usage: bun scripts/word-edits.ts <folder> [--papers 40] [--seed 1] | --try | --again'); process.exit(2); }
const word = getWordAutomationAvailability();
if (!again && !word.available) { console.error(word.reason); process.exit(2); }
mkdirSync(folder, { recursive: true });
const own = join(wordDocsDir, `edits-${process.pid}`);
if (!again) mkdirSync(own, { recursive: true });

const ANCHOR = 'qanchor', ADDED = 'zebra';
const quoted = (text: string): string => '"' + text.replace(/[\\"]/g, '\\$&') + '"';
/** Each edit, as Word's AppleScript with the word selected and `wordRange` its
 *  range, another way to make it, and what it makes of the word in the
 *  Markdown, or once its change is accepted */
const EDITS: Record<string, { tracked?: true; script: string[]; other?: string[]; now: string }> = {
  none: { script: ['set saved of opened to false'], now: ANCHOR },
  replace: { script: [`type text selection text "${ADDED}"`], other: [`set content of wordRange to "${ADDED}"`], now: ADDED },
  'replace, tracked': { tracked: true, script: [`type text selection text "${ADDED}"`], other: [`set content of wordRange to "${ADDED}"`], now: ADDED },
  delete: { script: ['type backspace selection'], other: ['delete wordRange'], now: '' },
  'delete, tracked': { tracked: true, script: ['type backspace selection'], other: ['delete wordRange'], now: '' },
  'add before': { script: ['set selection end of selection to selection start of selection', `type text selection text "${ADDED}"`], other: [`insert text "${ADDED}" at beginning of wordRange`], now: ADDED + ANCHOR },
  'add before, tracked': { tracked: true, script: ['set selection end of selection to selection start of selection', `type text selection text "${ADDED}"`], other: [`insert text "${ADDED}" at beginning of wordRange`], now: ADDED + ANCHOR },
  bold: { script: ['set bold of font object of selection to true'], other: ['set bold of font object of wordRange to true'], now: `**${ANCHOR}**` },
  comment: { script: ['make new Word comment at selection with properties {comment text:"Why?"}'], other: ['make new Word comment at wordRange with properties {comment text:"Why?"}'], now: ANCHOR },
};
const partsOf = async (path: string) => unpackZipEntries(new Uint8Array(readFileSync(path)));
const text = (xml: string): string => [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(([, words]) => words).join('');
/** Whether the word is in bold in a document's `xml` */
const isBold = (xml = ''): boolean => [...xml.matchAll(/<w:r[ >](?:(?!<\/w:r>)[\s\S])*<\/w:r>/g)].some(([run]) => text(run).includes(ANCHOR) && /<w:b\/>/.test(run));
/** Whether the edit is in the file Word saved, before import is judged by it */
async function isMade(name: string, path: string): Promise<boolean> {
  const parts = await partsOf(path), xml = parts.get('word/document.xml') ?? '', { tracked, now } = EDITS[name];
  const inserted = [...xml.matchAll(/<w:ins [^>]*[^/]>([\s\S]*?)<\/w:ins>/g)].map(([, of]) => text(of)).join('|'), deleted = [...xml.matchAll(/<w:delText[^>]*>([^<]*)</g)].map(([, words]) => words).join('');
  if (!/Word/.test(parts.get('docProps/app.xml') ?? '')) return false;
  if (name === 'bold') return isBold(xml);
  if (name === 'comment') return (parts.get('word/comments.xml') ?? '').includes('Why?');
  if (tracked) return (!now || inserted.includes(ADDED)) && (now.includes(ANCHOR) ? text(xml).includes(now) : deleted.includes(ANCHOR));
  return now ? text(xml).includes(now) : !text(xml).includes(ANCHOR);
}
/** The text on one side of the tracked changes */
const side = (markdown: string, accepted: boolean): string => markdown
  .replace(/\{\+\+([\s\S]*?)\+\+\}(?:\{@[^}]*\})?/g, accepted ? '$1' : '').replace(/\{--([\s\S]*?)--\}(?:\{@[^}]*\})?/g, accepted ? '' : '$1')
  .replace(/\{~~([\s\S]*?)~>([\s\S]*?)~~\}(?:\{@[^}]*\})?/g, accepted ? '$2' : '$1');

function edit(path: string, { tracked, script }: typeof EDITS[string]): void {
  const name = quoted(basename(path));
  runInWord(path, [
    'set opened to document ' + name, 'try', 'activate object opened',
    `if name of active document is not ${name} then error "another document is in front"`,
    // The shortest start of the text with the word in it ends where it does. A
    // place in the text isn't one in the document, which counts fields and hidden text
    'set lowEnd to 0', 'set highEnd to end of content of text object of opened',
    `if content of (create range opened start 0 end highEnd) does not contain "${ANCHOR}" then error "the word isn't in the text"`,
    'repeat while highEnd - lowEnd > 1', 'set midEnd to (lowEnd + highEnd) div 2',
    `if content of (create range opened start 0 end midEnd) contains "${ANCHOR}" then`, 'set highEnd to midEnd', 'else', 'set lowEnd to midEnd', 'end if', 'end repeat',
    `set wordRange to create range opened start (highEnd - ${ANCHOR.length}) end highEnd`, 'select wordRange',
    `if content of wordRange is not "${ANCHOR}" or content of selection is not "${ANCHOR}" then error "the word isn't found"`,
    'set track revisions of opened to ' + !!tracked, ...script, 'set track revisions of opened to false', 'save opened',
    'on error message number code', 'close document ' + name + ' saving no', 'error message number code', 'end try',
    'close document ' + name + ' saving no',
  ]);
}

/** `paper` with the word in place of one of its own and its Word file, where
 *  the word is in the text Word shows and the paper comes back without Word */
async function withAnchor(paper: string, k: number): Promise<[paper: string, docx: Uint8Array] | undefined> {
  const places = [...paper.matchAll(/(?<![\w`$@#{/.\\-])(?:alpha|beta|gamma|rates|model|data)(?![\w`$}/.\\-])/g)];
  for (const n of places.keys()) {
    const place = places[(k + n) % places.length], text = paper.slice(0, place.index) + ANCHOR + paper.slice(place.index + place[0].length), { docx } = await convertMdToDocx(text);
    const isShown = new RegExp(`<w:r[ >](?:(?!</w:r>|<w:vanish/>)[^])*?<w:t(?: [^>]*)?>[^<]*${ANCHOR}`).test((await unpackZipEntries(docx)).get('word/document.xml') ?? '');
    if (isShown && (await convertDocx(docx)).markdown === text) return [text, docx];
  }
}

// What can be between a word and the space beside it
const MARKUP = String.raw`((?:[*_~=]+|\{[/#][^{}>]*\}|\{?\+\+\}?|\{@[^}]*\}|\{>>[^<]*<<\}|\{[a-z]+\})*)`;
/** The ways the edit of `paper` can be written. Word takes a space beside a
 *  word it deletes, and a paper can have __ for bold, but not
 *  where the word is in bold already, `wasBold` */
function edited(paper: string, name: string, wasBold: boolean): string[] {
  const { now } = EDITS[name];
  if (name === 'bold' && wasBold) return [paper];
  if (name === 'bold') return [now, `__${ANCHOR}__`].map(text => paper.replace(ANCHOR, text));
  if (now) return [paper.replace(ANCHOR, now)];
  return [paper, paper.replace(new RegExp(`([*_~]+)${ANCHOR}\\1`), ANCHOR)].flatMap(text => [text.replace(ANCHOR, ''), text.replace(new RegExp(' ' + MARKUP + ANCHOR), '$1'), text.replace(new RegExp(ANCHOR + MARKUP + ' '), '$1')]);
}
/** What came back without the comment the edit added */
const uncommented = (text: string): string => text.replace(new RegExp(`\\{==${ANCHOR}==\\}\\{>>[^<]*<<\\}`), ANCHOR).replace(new RegExp(`\\{#(\\w+)\\}${ANCHOR}\\{/\\1\\}`), ANCHOR).replace(/\s*\{#\w+>>[^<]*Why\?<<\}/, '');
/** Without the widths of a grid table's columns, which go with its text */
const flat = (text: string): string => text.replace(/^[ >]*[+|].*$/gm, line => line.replace(/([-= ])\1+/g, '$1'));
/** What came back that isn't the edit alone, and what should have */
function wrongIn(back: string, paper: string, name: string, wasBold: boolean): [came: string, want: string] | undefined {
  const texts = edited(paper, name, wasBold);
  const wants: Array<[string, string[]]> = EDITS[name].tracked ? [[side(back, true), texts.map(text => side(text, true))], [side(back, false), [side(paper, false)]]]
    : [[name === 'comment' ? uncommented(back) : back, texts]];
  if (name === 'comment' && !/>>[^<]*Why\?<<\}/.test(back)) return [back, 'the paper with the comment'];
  const wrong = wants.find(([came, texts]) => !texts.map(flat).includes(flat(came)));
  return wrong && [wrong[0], wrong[1][0]];
}

const SMALL = '# A title\n\nSome *text* <!-- hidden --> with alpha in the middle.\n\nThe end.\n';
const ways = Object.keys(EDITS).flatMap(name => tries && EDITS[name].other ? [name, name + ' (other)'] : [name]);
const fileOf = (way: string): string => way.replace(/[ ,()]+/g, '-').replace(/-$/, '') + '.docx';
const failed: Array<[file: string, error: unknown]> = [], made = new Set<string>();
/** Has Word edit each paper, and puts it in the folder as export wrote it, with
 *  its Markdown, and as Word saved it */
async function editAll(): Promise<void> {
  for (const [k, source] of (tries ? ways.map(() => SMALL) : fc.sample(randomPaper, { numRuns: count, seed })).entries()) {
    const [paper, docx] = await withAnchor(source, k * 7 + seed) ?? [], way = ways[k % ways.length], name = way.replace(' (other)', '');
    if (!paper || !docx) continue;
    const file = String(k + 1).padStart(4, '0') + '-' + fileOf(way), path = join(own, file);
    writeFileSync(path, docx);
    copyFileSync(path, join(folder, file));
    writeFileSync(join(folder, file.replace(/\.docx$/, '.md')), paper);
    try {
      edit(path, way === name ? EDITS[name] : { ...EDITS[name], script: EDITS[name].other! });
      copyFileSync(path, join(folder, 'edited-' + file));
      made.add('edited-' + file);
    } catch (error) {
      // Word that can't edit or save one can't any
      if (!tries && /\(-1708\)|\(-10006\)/.test(String(error))) throw error;
      failed.push([file, error]);
    }
  }
}
if (!again) try { await editAll(); } finally { rmSync(own, { recursive: true, force: true }); }

const right: Record<string, [number, number]> = {}, shown = failed.map(([file, error]) => file + '\n    ' + String(error).slice(0, 300));
for (const file of readdirSync(folder).filter(name => again ? /^edited-\d+-.*\.docx$/.test(name) : made.has(name)).sort()) {
  const way = [...ways, ...Object.keys(EDITS).map(name => name + ' (other)')].find(way => file.replace(/^edited-\d+-/, '') === fileOf(way))!, name = way.replace(' (other)', '');
  const tally = right[way] ??= [0, 0], paper = readFileSync(join(folder, file.slice('edited-'.length, -'.docx'.length) + '.md'), 'utf8');
  tally[1]++;
  if (!await isMade(name, join(folder, file))) { shown.push(file + "\n    Word didn't make the edit"); continue; }
  const back = (await convertDocx(new Uint8Array(readFileSync(join(folder, file))))).markdown, wrong = wrongIn(back, paper, name, isBold((await partsOf(join(folder, file.slice('edited-'.length)))).get('word/document.xml')));
  writeFileSync(join(folder, file.replace(/\.docx$/, '.md')), back);
  if (!wrong) tally[0]++;
  else {
    const [came, want] = wrong.map(text => text.split('\n')), line = want.findIndex((text, at) => text !== came[at]);
    shown.push(`${file}\n    - ${JSON.stringify(want[line])?.slice(0, 220)}\n    + ${JSON.stringify(came[line])?.slice(0, 220)}`);
  }
}
for (const [name, [good, all]] of Object.entries(right)) console.log(name.padEnd(29) + good + ' of ' + all);
console.log(shown.join('\n'));
