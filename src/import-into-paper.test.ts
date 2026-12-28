import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import JSZip from 'jszip';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { convertDocx } from './converter';
import { mergeBibtex } from './bibtex-parser';
import { markdownSectionsOf, sourceId, type EmbedResolver } from './embed-preprocess';
import { committedText } from './git-times';
import { importIntoPaper, readPaperFile, writePaperFiles, type IntoPaper } from './import-into-paper';
import { markdownFileOutput } from './markdown-embed-import';
import { convertMdToDocx, type MdToDocxOptions } from './md-to-docx';
import { rgbaToPng } from './pdf/images';
import { projectFiles } from './project-files';

const made: string[] = [];
afterAll(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });

/** A paper's folder, with `files`, whose paper is paper.md */
function paperOf(files: Record<string, string>) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'into-paper-')));
  made.push(dir);
  const at = (file: string) => join(dir, file);
  const read = (file: string) => readFileSync(at(file), 'utf8');
  const write = (file: string, text: string) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
  for (const [file, text] of Object.entries(files)) write(file, text);
  const resolver = (texts: ReadonlyMap<string, string>): EmbedResolver => ({
    resolveRelative: (base, file) => resolve(dirname(base), file),
    readFile: file => { const text = texts.get(file); return text !== undefined ? new TextEncoder().encode(text) : existsSync(file) ? readFileSync(file) : null; },
  });
  const bibtex = () => existsSync(at('refs.bib')) ? read('refs.bib') : undefined;
  const toWord = async (paper: string, texts: ReadonlyMap<string, string> = new Map(), bib = bibtex(), other: Partial<MdToDocxOptions> = {}) =>
    (await convertMdToDocx(paper, { documentPath: at('paper.md'), sourceDir: dir, embedResolver: resolver(texts), bibtex: bib, ...other })).docx;
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=A', '-c', 'user.email=a@example.org', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  return {
    at, read, write, toWord,
    texts: () => Object.fromEntries(Object.keys(files).map(file => [file, read(file)])),
    word: () => toWord(readPaperFile(at('paper.md'))!),
    commit: () => { git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'As sent'); },
    /** Imports `docx` into the paper and writes what that gives */
    async import(docx: Uint8Array): Promise<IntoPaper | undefined> {
      const output = markdownFileOutput(at('paper.md'));
      const into = await importIntoPaper(docx, {
        path: at('paper.md'), read: readPaperFile, committed: id => committedText(dir, id), available: output.available,
        toWord: (text, texts, bib, pictures) => toWord(text, texts, bib, { pictures, strictValues: 'never' }),
        fromWord: (data, credits, keepsPicture) => convertDocx(data, undefined, {
          markdownFileAvailable: output.available, keepSectionNames: true, trackedChangeAttribution: credits, existingBibtex: bibtex(),
          pictures: keeps => output.pictures(projectFiles(() => [dir], ''), keeps), keepsPicture,
        }),
        sections: async text => markdownSectionsOf(text, at('paper.md'), resolver(new Map())).sections, bibtex: bibtex(),
      });
      if (into?.works !== undefined) write('refs.bib', mergeBibtex(bibtex() ?? '', into.works));
      if (into) await output.write(into.created, into.result.images, () => writePaperFiles(dir, into.changed));
      return into;
    },
  };
}

/** `docx` with its document.xml as `edit` makes it, as a coauthor would in Word */
async function edited(docx: Uint8Array, edit: (xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(docx);
  const before = await zip.file('word/document.xml')!.async('string'), after = edit(before);
  expect(after).not.toBe(before);
  zip.file('word/document.xml', after);
  return zip.generateAsync({ type: 'uint8array' });
}
const word = (from: string, to: string) => (xml: string) => xml.replace(from, to);

/** `text` exported as if it were `as`, for what a coauthor adds in Word that `edited` can't */
async function exportedAs(paper: ReturnType<typeof paperOf>, text: string, as: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await paper.toWord(text));
  const custom = await zip.file('docProps/custom.xml')!.async('string');
  zip.file('docProps/custom.xml', custom.replace(sourceId(text), sourceId(as)));
  return zip.generateAsync({ type: 'uint8array' });
}

// What import writes another way than the author did, in each file
const FILES = {
  'paper.md': '---\ntitle: "Bees: A Reassessment"\nfont-size: 12pt\nheader-font-size: 14pt 12pt\n---\n\n<!-- include: intro.md -->\n\n<!-- include: parts/results.md -->\n\nThe end.\n',
  'intro.md': '---\ntitle: "Intro, alone"\nvalues: paper.md\n---\n\n# Introduction\n\nBees matter {~~much~>a lot~~}{@Ann Lee (2026-12-24 16:05)} to us. {==Why==}{>>@Bo (2026-12-22 14:05) | Say why. {>>@Ann Lee (2026-12-24 16:29) | Done.<<}<<} So we counted.\n\nWe counted them twice.\n',
  'parts/results.md': '# Results\n\n|  | North | South |\n| --- | --: | --: |\n| **Spring** |  |  |\n| Visits | 18 | 24 |\n\nMore came south.\n',
};

describe('importing a Word file into the paper it was exported from', () => {
  test('changes nothing where the coauthor changed nothing', async () => {
    const paper = paperOf(FILES);
    const into = await paper.import(await paper.word());
    expect(into).toMatchObject({ works: undefined, warnings: [] });
    expect([into!.changed.size, into!.created.size]).toEqual([0, 0]);
    expect(paper.texts()).toEqual(FILES);
  });

  test('changes only the words the coauthor changed, in the files they\'re from', async () => {
    const paper = paperOf(FILES);
    const docx = await edited(await paper.word(), xml => word('Visits', 'Landings')(word('So we counted', 'So we watched')(xml)));
    const into = await paper.import(docx);
    expect([...into!.changed.keys()].sort()).toEqual(['intro.md', 'parts/results.md']);
    expect(into!.warnings).toEqual([]);
    expect(paper.texts()).toEqual({
      ...FILES,
      'intro.md': FILES['intro.md'].replace('So we counted', 'So we watched'),
      'parts/results.md': FILES['parts/results.md'].replace('Visits', 'Landings'),
    });
    // Once they're in, there's nothing more to change
    expect((await paper.import(docx))!.changed.size).toBe(0);
  });

  test('leaves lines as they are whose dates alone differ, as they do where it was exported in another timezone', async () => {
    const dated = 'One {==bee==}{>>@Bo (2026-12-22 14:05) | Which?<<}.\n\nTwo {++small ++}{@Ann (2026-12-24 16:05)}bees.\n';
    const paper = paperOf({ 'paper.md': dated });
    const moved = (text: string) => text.replace('14:05', '19:05').replace('16:05', '21:05');
    const docx = await paper.toWord(moved(dated).replace('One', 'A'));
    const zip = await JSZip.loadAsync(docx);
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    zip.file('docProps/custom.xml', custom.replace(/(MANUSCRIPT_SOURCE_1"><vt:lpwstr>)\w+/, '$1' + sourceId(dated)));
    await paper.import(await zip.generateAsync({ type: 'uint8array' }));
    // The line that did change has its dates as read here
    expect(paper.read('paper.md')).toBe(dated.replace('One', 'A').replace('14:05', '19:05'));
  });

  test('changes the paper itself as it does a section', async () => {
    const paper = paperOf({ 'paper.md': '---\ntitle: "One file: all of it"\nfont-size: 12pt\n---\n\n* One.\n* Two.\n\nThe last words.\n' });
    await paper.import(await edited(await paper.word(), word('last words', 'final words')));
    expect(paper.read('paper.md')).toBe('---\ntitle: "One file: all of it"\nfont-size: 12pt\n---\n\n* One.\n* Two.\n\nThe final words.\n');
  });

  test('keeps how a file ends its lines, and its byte order mark', async () => {
    const paper = paperOf({ 'paper.md': '<!-- include: a.md -->\n', 'a.md': '\uFEFFOne bee.\r\n\r\nTwo bees.\r\n' });
    await paper.import(await edited(await paper.word(), word('Two bees', 'Six bees')));
    expect(paper.read('a.md')).toBe('\uFEFFOne bee.\r\n\r\nSix bees.\r\n');
  });

  test('puts the edits beside those the author made since, by the text that was committed', async () => {
    const paper = paperOf(FILES);
    paper.commit();
    const docx = await edited(await paper.word(), word('We counted them twice', 'We counted them three times'));
    const newer = FILES['intro.md'].replace('# Introduction', '# Background').replace('title: "Intro, alone"', 'title: "Background, alone"');
    paper.write('intro.md', newer);
    const into = await paper.import(docx);
    expect(into!.warnings).toEqual([]);
    expect(paper.read('intro.md')).toBe(newer.replace('We counted them twice', 'We counted them three times'));
    expect(paper.read('paper.md')).toBe(FILES['paper.md']);
  });

  test.each([
    ['the same words changed', true, 'We counted them once.'],
    ['its text at export isn\'t in the repository', false, 'We never counted.'],
  ])('keeps a file edited since, with the coauthor\'s beside it, where %s', async (_why, isCommitted, mine) => {
    const paper = paperOf(FILES);
    if (isCommitted) paper.commit();
    const docx = await edited(await paper.word(), word('We counted them twice', 'We counted them three times'));
    const newer = FILES['intro.md'].replace('We counted them twice.', mine);
    paper.write('intro.md', newer);
    const into = await paper.import(docx);
    expect([...into!.changed.keys()]).toEqual([]);
    const why = 'intro.md has changed since it was exported' + (isCommitted ? ', in the same places' : '');
    expect(into!.warnings).toEqual([why + ', so it was kept as it is. The coauthor\'s version is in intro.imported.md.']);
    expect(paper.texts()).toEqual({ ...FILES, 'intro.md': newer });
    expect(paper.read('intro.imported.md')).toContain('We counted them three times.');
    // The same copy, not another
    const again = await paper.import(docx);
    expect([again!.warnings, again!.created.size]).toEqual([into!.warnings, 0]);
  });

  test.each([
    ['the file', { 'paper.md': 'One bee.\n\nTwo bees.[^1]\n\n[^1]: How many?\n\nMany bees.\n' }],
    ['another', { 'paper.md': 'One bee.\n\nTwo bees.\n\nMany bees.\n\n<!-- include: b.md -->\n', 'b.md': 'More.[^1]\n\n[^1]: How many?\n' }],
  ])('keeps a file apart where the author has since given a note in %s the name of the coauthor\'s', async (_which, newer) => {
    const was = 'One bee.\n\nTwo bees.\n\nMany bees.\n' + ('b.md' in newer ? '\n<!-- include: b.md -->\n' : '');
    const paper = paperOf({ 'paper.md': was, ...('b.md' in newer ? { 'b.md': 'More.\n' } : {}) });
    paper.commit();
    const text = was.replace('One bee.', 'One bee.[^1]') + '\n[^1]: Which?\n';
    const docx = await paper.toWord(text);
    // As exported from the text without the note, which the coauthor then made
    const zip = await JSZip.loadAsync(docx);
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    zip.file('docProps/custom.xml', custom.replace(sourceId(text), sourceId(paper.read('paper.md'))));
    for (const [file, now] of Object.entries(newer)) paper.write(file, now);
    const into = await paper.import(await zip.generateAsync({ type: 'uint8array' }));
    expect(paper.texts()).toEqual(newer);
    expect([...into!.created.keys()]).toEqual(['paper.imported.md']);
    expect(into!.warnings.join()).toContain('same name');
  });

  test('keeps the paper itself, edited since, where its text at export is nowhere, and still changes its sections', async () => {
    const paper = paperOf(FILES);
    const docx = await edited(await paper.word(), word('So we counted', 'So we watched'));
    const newer = FILES['paper.md'] + '\nMore.\n';
    paper.write('paper.md', newer);
    const into = await paper.import(docx);
    expect(paper.texts()).toEqual({ ...FILES, 'paper.md': newer, 'intro.md': FILES['intro.md'].replace('So we counted', 'So we watched') });
    expect([...into!.created.keys()]).toEqual(['paper.imported.md']);
  });

  // Which import puts elsewhere, or doesn't have at all
  const KEPT = 'Bees came.[^n]\n\n[^n]: By *air*.\n\n* One\n* Two\n\nThey left again,\nsays [Lee][l].\n\n[l]: https://example.org/lee\n[spare]: https://example.org/keep-me\n\nLast.\n\n[^later]: A note I have yet to cite.\n';
  test.each([
    ['a word after it', ['They left', 'All left']], ['a word of the note', ['>air<', '>sea<']],
    ['a paragraph beside a note that isn\'t cited', ['>Last.<', '><']],
  ])('keeps the author\'s notes and links where they are: %s', async (_what, [from, to]) => {
    const paper = paperOf({ 'paper.md': 'Start.[^p]\n\n[^p]: Mine.\n\n<!-- include: a.md -->\n', 'a.md': KEPT });
    const docx = await paper.word(), zip = await JSZip.loadAsync(docx);
    for (const part of ['word/document.xml', 'word/footnotes.xml']) zip.file(part, (await zip.file(part)!.async('string')).replace(from, to));
    const into = await paper.import(await zip.generateAsync({ type: 'uint8array' }));
    expect(into!.warnings).toEqual([]);
    const words = (text: string) => text.replace(/<\/?[^>]*>|[<>]/g, '');
    expect(paper.read('a.md').replace(/\n+/g, '\n')).toBe(KEPT.replace(words(from), words(to)).replace(/\n+/g, '\n'));
  });

  test('adds a coauthor\'s paragraph once where they went on with a file that\'s in already', async () => {
    const was = 'Alpha one.\n\nBeta two.\n\n```r\nx <- 1\n```\n\nGamma three.\n';
    const paper = paperOf({ 'paper.md': was });
    paper.commit();
    paper.write('paper.md', was.replace('Beta two', 'Mine.\n\nBeta two').replace('Alpha one', 'Alpha'));
    const first = was.replace('two.\n', 'two.\n\nA new paragraph.\n');
    await paper.import(await exportedAs(paper, first, was));
    paper.commit();
    await paper.import(await exportedAs(paper, first.replace('Gamma', 'Delta'), was));
    expect(paper.read('paper.md')).toBe('Alpha.\n\nMine.\n\nBeta two.\n\nA new paragraph.\n\n```r\nx <- 1\n```\n\nDelta three.\n');
  });

  test('takes a coauthor\'s later copy whose note is in already', async () => {
    const was = 'One.\n\nTwo.\n\nThree.\n', first = 'One.[^1]\n\nTwo.\n\nThree.\n\n[^1]: Which one?\n';
    const paper = paperOf({ 'paper.md': was });
    paper.commit();
    await paper.import(await exportedAs(paper, first, was));
    expect(paper.read('paper.md')).toBe(first);
    const into = await paper.import(await exportedAs(paper, first.replace('Three', 'Four'), was));
    expect(into!.warnings).toEqual([]);
    expect(paper.read('paper.md')).toBe(first.replace('Three', 'Four'));
  });

  test('says why it keeps a file with names in it whose text at export is nowhere', async () => {
    const paper = paperOf({ 'paper.md': 'One.[^n]\n\nTwo.\n\n[^n]: See.\n' });
    const docx = await edited(await paper.word(), word('Two', 'Six'));
    paper.write('paper.md', 'Mine.[^n]\n\nTwo.\n\n[^n]: See.\n');
    expect((await paper.import(docx))!.warnings).toEqual(['paper.md has changed since it was exported, so it was kept as it is. The coauthor\'s version is in paper.imported.md.']);
  });

  test('changes a paper whose values stop its export', async () => {
    const text = '---\nvalues: v.json\nvalue-strict: true\n---\n\nBees count {{< var est >}}. Two.\n';
    const paper = paperOf({ 'paper.md': text, 'v.json': '{"est": 3}' });
    const docx = await edited(await paper.word(), word('Two', 'Six'));
    paper.write('v.json', '{"other": 3}');
    await paper.import(docx);
    expect(paper.read('paper.md')).toBe(text.replace('Two', 'Six'));
  });

  // Each picture is a square of its own shade
  const png = (color: number, side = 2) => rgbaToPng(side, side, new Uint8Array(4 * side * side).fill(color));
  test.each([
    ['of another size', png(2, 9)], ['of the same size', png(2)],
  ])('keeps a picture the author has made anew since, %s', async (_size, newer) => {
    const text = 'One bee.\n\n![Fig](fig.png){#fig-a}\n';
    const paper = paperOf({ 'paper.md': text });
    writeFileSync(paper.at('fig.png'), png(1));
    const word1 = await paper.word(), word2 = await edited(word1, word('One bee', 'A bee'));
    writeFileSync(paper.at('fig.png'), newer);
    for (const [docx, now] of [[word1, text], [word2, text.replace('One bee', 'A bee')]] as const) {
      const into = await paper.import(docx);
      expect(paper.read('paper.md')).toBe(now);
      expect([readFileSync(paper.at('fig.png')).equals(newer), existsSync(paper.at('paper')), into!.result.warnings, into!.warnings]).toEqual([true, false, [], []]);
    }
  });

  test.each([['deleted', undefined], ['made anew', png(5)]])('puts edits in where the author has renamed a figure, and %s its old file', async (_what, left) => {
    const was = 'We count.\n\n![Fig](b.png){#fig-b}\n';
    const paper = paperOf({ 'paper.md': was });
    paper.commit();
    writeFileSync(paper.at('b.png'), png(1));
    const docx = await edited(await paper.word(), word('We count', 'They count'));
    if (left) writeFileSync(paper.at('b.png'), left); else rmSync(paper.at('b.png'));
    writeFileSync(paper.at('c.png'), png(1));
    paper.write('paper.md', was.replace('b.png', 'c.png'));
    const into = await paper.import(docx);
    expect(paper.read('paper.md')).toBe('They count.\n\n![Fig](c.png){#fig-b}\n');
    expect([into!.warnings, into!.result.warnings, into!.created.size]).toEqual([[], [], 0]);
    expect([existsSync(paper.at('b.png')), existsSync(paper.at('paper'))]).toEqual([!!left, false]);
  });

  test('takes the pictures the coauthor replaced, or put in each other\'s place', async () => {
    const text = '![One](a.png){#fig-a}\n\n![Two](b.png){#fig-b}\n';
    for (const swapped of [false, true]) {
      const paper = paperOf({ 'paper.md': text });
      writeFileSync(paper.at('a.png'), png(1));
      writeFileSync(paper.at('b.png'), png(2));
      const zip = await JSZip.loadAsync(await paper.word());
      const media = Object.keys(zip.files).filter(name => /^word\/media\/./.test(name)).sort();
      zip.file(media[0], swapped ? png(2) : png(3));
      if (swapped) zip.file(media[1], png(1));
      const into = await paper.import(await zip.generateAsync({ type: 'uint8array' }));
      expect(paper.read('paper.md')).toContain('![One](paper/a.png)');
      expect(paper.read('paper.md').includes('![Two](paper/b.png)')).toBe(swapped);
      expect(into!.result.warnings.length).toBe(swapped ? 2 : 1);
      expect(readFileSync(paper.at('paper/a.png')).equals(swapped ? png(2) : png(3))).toBe(true);
    }
  });

  const NOTED = 'First.[^n]\n\nSecond.\n\nThird: so many.\n\n[^n]: Counts are estimates.\n';
  const TABLED = 'First.\n\nThird: so many.\n\n| A |\n| --- |\n| 1 |\n\n: Counts {#tbl-x}\n';
  test.each([
    ['the author has deleted a note', NOTED, NOTED.replace('[^n]', '').replace(/\n\[\^n\].*\n/, ''), NOTED.replace('[^n]', '').replace('Third:', 'Third[^n]:')],
    ['the coauthor has deleted a note', NOTED, NOTED.replace('[^n]', '').replace('Third:', 'Third[^n]:'), NOTED.replace('[^n]', '').replace(/\n\[\^n\].*\n/, '')],
    ['the author has deleted a table', TABLED, TABLED.replace(/\n\|[^]*/, ''), TABLED.replace('so many', '@Tbl-x shows so many')],
  ])('keeps a file apart where %s the other refers to anew', async (_who, was, now, theirs) => {
    const paper = paperOf({ 'paper.md': was });
    paper.commit();
    const docx = await exportedAs(paper, theirs, was);
    paper.write('paper.md', now);
    const into = await paper.import(docx);
    expect(paper.read('paper.md')).toBe(now);
    expect([...into!.created.keys()]).toEqual(['paper.imported.md']);
    expect(into!.warnings.join()).toContain('that one of you has deleted');
  });

  test('answers a comment whose text the author has apart, once, and leaves the others', async () => {
    const was = '{#1}One{/1} bee.\n\nTwo {#2}bees{/2}.\n\n{#1>>@Bo (2026-01-02 10:00) | Why?<<}\n\n{#2>>@Bo (2026-01-02 10:00) | Which?<<}\n';
    const paper = paperOf({ 'paper.md': was });
    const theirs = was.replace('Why?', 'Why?\n  {>>@Cy (2026-01-03 10:00) | Yes.<<}\n');
    const into = await paper.import(await exportedAs(paper, theirs, was));
    expect(into!.warnings).toEqual([]);
    expect(paper.read('paper.md')).toBe('{==One==}{>>@Bo (2026-01-02 10:00) | Why?\n  {>>@Cy (2026-01-03 10:00) | Yes.<<}\n<<} bee.\n\nTwo {#2}bees{/2}.\n\n{#2>>@Bo (2026-01-02 10:00) | Which?<<}\n');
  });

  test('has a comment\'s text once where the coauthor\'s overlaps it, and takes their next copy', async () => {
    const was = '{#1}One bee{/1} flew off.\n\nNext para here.\n\n{#1>>@Bo (2026-01-02 10:00) | Why?<<}\n';
    const paper = paperOf({ 'paper.md': was });
    paper.commit();
    const first = '{#1}One {#2}bee{/1} flew{/2} off.\n\nNext para here.\n\n{#1>>@Bo (2026-01-02 10:00) | Why?<<}\n\n{#2>>@Cy (2026-01-03 10:00) | Where?<<}\n';
    for (const theirs of [first, first.replace('Why?', 'Why?\n  {>>@Cy (2026-01-04 10:00) | Asked.<<}\n')]) {
      const into = await paper.import(await exportedAs(paper, theirs, was));
      expect(into!.warnings).toEqual([]);
      const text = paper.read('paper.md');
      expect([text.match(/\{#1>>/g)?.length, text.match(/Why\?/g)?.length, text.match(/\{#2>>/g)?.length]).toEqual([1, 1, 1]);
      expect(text.includes('Asked.')).toBe(theirs !== first);
    }
  });

  test('finds nothing the second time where the coauthor replaced a picture', async () => {
    const paper = paperOf({ 'paper.md': 'One.\n\n![Fig](fig.png){#fig-a}\n' });
    writeFileSync(paper.at('fig.png'), png(1));
    const zip = await JSZip.loadAsync(await paper.word());
    zip.file(Object.keys(zip.files).find(name => /^word\/media\/./.test(name))!, png(3));
    const docx = await zip.generateAsync({ type: 'uint8array' });
    await paper.import(docx);
    const text = paper.read('paper.md');
    const again = await paper.import(docx);
    expect([paper.read('paper.md'), again!.changed.size, again!.created.size, again!.warnings]).toEqual([text, 0, 0, []]);
  });

  test('takes out a note, a table and a comment the coauthor deleted, with what refers to them', async () => {
    const was = 'One.[^n] {#1}Two{/1}. See @tbl-x.\n\n| A |\n| --- |\n| 1 |\n\n: Counts {#tbl-x}\n\nEnd.\n\n[^n]: See.\n\n{#1>>@Bo (2026-01-02 10:00) | Why?<<}\n';
    const paper = paperOf({ 'paper.md': was });
    const theirs = 'One. Two.\n\nEnd.\n';
    const into = await paper.import(await exportedAs(paper, theirs, was));
    expect(into!.warnings).toEqual([]);
    expect(paper.read('paper.md')).toBe(theirs);
  });

  test('writes a section again that the author has deleted, and says so', async () => {
    const paper = paperOf(FILES);
    paper.commit();
    const docx = await edited(await paper.word(), word('So we counted', 'So we watched'));
    rmSync(paper.at('intro.md'));
    const into = await paper.import(docx);
    expect(paper.read('intro.md')).toBe(FILES['intro.md'].replace('So we counted', 'So we watched'));
    expect(into!.warnings).toEqual(['intro.md is no longer there, so import wrote it again, with what the coauthor changed.']);
  });

  test('says so where the paper can\'t be exported to compare', async () => {
    const paper = paperOf({ 'paper.md': 'One.\n' });
    const docx = await edited(await paper.word(), word('One', 'Two'));
    await expect(importIntoPaper(docx, {
      path: paper.at('paper.md'), read: readPaperFile, committed: () => undefined, sections: async () => [], available: () => true,
      toWord: async () => { throw new Error('No such style.'); }, fromWord: data => convertDocx(data),
    })).rejects.toThrow('paper.md can\'t be exported now. No such style.');
  });

  test('keeps each line\'s own end in a file that has more than one', async () => {
    const paper = paperOf({ 'paper.md': 'One bee.\r\n\r\nTwo bees.\r\n' });
    paper.commit();
    const docx = await edited(await paper.word(), word('One bee', 'A bee'));
    // As an editor or a script that writes \n adds to it
    paper.write('paper.md', 'One bee.\r\n\r\nTwo bees.\r\n\nThree.\n');
    const docxNow = await edited(await paper.word(), word('One bee', 'A bee'));
    for (const file of [docx, docxNow]) {
      paper.write('paper.md', 'One bee.\r\n\r\nTwo bees.\r\n\nThree.\n');
      const into = await paper.import(file);
      // The committed text has \r\n, so another ID than the one export gives
      if (file === docxNow) expect(paper.read('paper.md')).toBe('A bee.\r\n\r\nTwo bees.\r\n\nThree.\n');
      else expect([paper.read('paper.md'), [...into!.created.keys()]]).toEqual(['One bee.\r\n\r\nTwo bees.\r\n\nThree.\n', ['paper.imported.md']]);
    }
  });

  test('keeps a file that isn\'t UTF-8', async () => {
    const paper = paperOf({ 'paper.md': '<!-- include: a.md -->\n', 'a.md': '' });
    const latin = Buffer.from('Caf\xe9 bees. Two.\n', 'latin1');
    writeFileSync(paper.at('a.md'), latin);
    const into = await paper.import(await edited(await paper.word(), word('Two', 'Six')));
    expect(readFileSync(paper.at('a.md'))).toEqual(latin);
    expect(into!.warnings.join()).toContain('a.md');
  });

  test('gives both copies of a section the paper has twice names of their own', async () => {
    const paper = paperOf({ 'paper.md': '<!-- include: a.md -->\n\n<!-- include: a.md -->\n', 'a.md': 'Old.\n' });
    paper.commit();
    const docx = await edited(await paper.word(), word('Old', 'New'));
    paper.write('a.md', 'Mine.\n');
    const into = await paper.import(docx);
    expect(paper.read('a.md')).toBe('Mine.\n');
    expect(Object.fromEntries(into!.created)).toEqual({ 'a.imported.md': 'Old.\n', 'a.imported-2.md': 'New.\n' });
    expect(into!.warnings.join()).toContain('is in a.imported-2.md');
  });

  test('leaves a section alone that the paper no longer includes', async () => {
    const section = 'One bee.\n\n[unused]: https://example.org\n';
    const paper = paperOf({ 'paper.md': 'First.\n\n<!-- include: a.md -->\n', 'a.md': section });
    const docx = await edited(await paper.word(), word('First', 'At first'));
    paper.write('paper.md', 'First.\n');
    const into = await paper.import(docx);
    expect(paper.texts()).toEqual({ 'paper.md': 'First.\n', 'a.md': section });
    expect(Object.fromEntries(into!.created)).toEqual({ 'paper.imported.md': 'At first.\n\n<!-- include: a.md -->\n' });
  });

  test('keeps a file apart where a section the author has since included has a note of the same name', async () => {
    const was = 'One bee.\n\nTwo bees.\n', now = was + '\n<!-- include: new.md -->\n';
    const paper = paperOf({ 'paper.md': was });
    paper.commit();
    const docx = await exportedAs(paper, 'One bee.[^1]\n\nTwo bees.\n\n[^1]: Which?\n', was);
    paper.write('new.md', 'More.[^1]\n\n[^1]: How many?\n');
    paper.write('paper.md', now);
    const into = await paper.import(docx);
    expect(paper.read('paper.md')).toBe(now);
    expect([...into!.created.keys()]).toEqual(['paper.imported.md']);
    expect(into!.warnings.join()).toContain('same name');
  });

  test.each([
    ['Visit (2026-05-02 11:00) us.', 'Visit (2026-05-02 12:00) us.'],
    ['| Who | When |\n| --- | --- |\n| @bo (2026-05-02 11:00) | x |', '| Who | When |\n| --- | --- |\n| @bo (2026-05-02 12:00) | x |'],
  ])('changes a date the text has: %#', async (was, now) => {
    const paper = paperOf({ 'paper.md': was + '\n' });
    await paper.import(await edited(await paper.word(), word('05-02 11:00', '05-02 12:00')));
    expect(paper.read('paper.md')).toBe(now + '\n');
  });

  const REFS = '% mine\n@book{a2020, title = {A}, year = {2020}}\n\n@book{b2020, title = {B}, year = {2020}}\n';
  test.each([
    ['none', 'One bee [@a2020]. Six.', ''],
    ['one', 'One bee [@a2020]. Six [@c2020].', '\n@string{pub = "Press"}\n@book{c2020, title = {C}, publisher = pub}\n'],
  ])('adds to the .bib file only the works the coauthor cited: %s', async (_count, text, added) => {
    const was = 'One bee [@a2020]. Two.\n';
    const paper = paperOf({ 'paper.md': was, 'refs.bib': REFS + '\n@string{pub = "Press"}\n@book{c2020, title = {C}, publisher = pub}\n' });
    const docx = await exportedAs(paper, text + '\n', was);
    // The author has deleted one no one cites, and edited another
    const mine = REFS.replace(/\n@book\{b2020.*\n/, '').replace('{A}', '{A, corrected}');
    paper.write('refs.bib', mine);
    const into = await paper.import(docx);
    expect(paper.texts()).toEqual({ 'paper.md': text + '\n', 'refs.bib': mine + added });
    expect(into!.works === undefined).toBe(!added);
  });

  test('adds a work cited in a note that another file refers to', async () => {
    const was = 'One.[^n]\n\n<!-- include: a.md -->\n', note = 'Two.\n\n[^n]: See this.\n', added = '@book{b2020, title = {B}, year = {2020}}\n';
    const paper = paperOf({ 'paper.md': was, 'a.md': note.replace('this', 'this [@b2020]'), 'refs.bib': added });
    const zip = await JSZip.loadAsync(await paper.word());
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    zip.file('docProps/custom.xml', custom.replace(sourceId(paper.read('a.md')), sourceId(note)));
    paper.write('a.md', note);
    paper.write('refs.bib', '% mine\n');
    await paper.import(await zip.generateAsync({ type: 'uint8array' }));
    expect(paper.texts()).toEqual({ 'paper.md': was, 'a.md': note.replace('this', 'this [@b2020]'), 'refs.bib': '% mine\n\n' + added });
  });

  test('says it can\'t tell for a file from an older version', async () => {
    const paper = paperOf(FILES);
    const zip = await JSZip.loadAsync(await paper.word());
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    zip.file('docProps/custom.xml', custom.replace('MANUSCRIPT_SOURCE_1', 'OTHER'));
    expect(await paper.import(await zip.generateAsync({ type: 'uint8array' }))).toBeUndefined();
  });

  test('writes none of a paper\'s files if one changed as it was imported', () => {
    const paper = paperOf({ 'paper.md': 'One.\n', 'a.md': 'Two.\n' });
    expect(() => writePaperFiles(dirname(paper.at('paper.md')), new Map([['paper.md', { from: 'One.\n', to: '1.\n' }], ['a.md', { from: 'Other.\n', to: '2.\n' }]]))).toThrow('a.md changed while');
    expect(paper.texts()).toEqual({ 'paper.md': 'One.\n', 'a.md': 'Two.\n' });
  });

  test.each([
    ['the picture the author names, however it\'s written', 'figs/../out/./fig%201.png', 'out/fig 1.png', true],
    ['another of the same name', 'out/fig%201.png', 'private/fig 1.png', false],
  ])('keeps the author\'s newer file for %s', async (_which, written, named, isKept) => {
    const text = 'One bee.\n\n![Fig](' + written + ')\n';
    const paper = paperOf({ 'paper.md': text, 'parts/keep.txt': '', 'out/keep.txt': '', 'private/keep.txt': '', 'figs/keep.txt': '' });
    writeFileSync(paper.at(named), png(1));
    // Exported as one that names `named`, which the author's text may not
    const docx = await exportedAs(paper, text.replace(written, encodeURI(named)), text);
    writeFileSync(paper.at(named), png(2));
    await paper.import(docx);
    expect(existsSync(paper.at('paper/fig 1.png'))).toBe(!isKept);
  });

  test.each([['plot%281%29.png', 'plot(1).png'], ['plot(1).png', 'plot(1).png'], ['gr\u00E1fica%201.png', 'gr\u00E1fica 1.png'], ['<a (b)/c d.png>', 'a (b)/c d.png']])('puts back a missing picture the author names: %s', async (written, named) => {
    const text = 'One.\n\n![Fig](' + written + '){#fig-a}\n';
    const paper = paperOf({ 'paper.md': text, 'a (b)/keep.txt': '' });
    writeFileSync(paper.at(named), png(1));
    const docx = await paper.word();
    rmSync(paper.at(named));
    const into = await paper.import(docx);
    expect([paper.read('paper.md'), into!.changed.size, into!.created.size]).toEqual([text, 0, 0]);
    expect(readFileSync(paper.at(named)).equals(png(1))).toBe(true);
  });

  test.each(['figures/plot.png', 'new-plot.png'])('doesn\'t put back a picture the author has moved to %s', async moved => {
    const was = 'One.\n\n![Fig](plot.png){#fig-a}\n', now = was.replace('plot.png', moved);
    const paper = paperOf({ 'paper.md': was, 'figures/keep.txt': '' });
    paper.commit();
    writeFileSync(paper.at('plot.png'), png(1));
    const docx = await edited(await paper.word(), word('One', 'Six'));
    rmSync(paper.at('plot.png'));
    writeFileSync(paper.at(moved), png(1));
    paper.write('paper.md', now);
    const into = await paper.import(docx);
    expect([paper.read('paper.md'), existsSync(paper.at('plot.png')), into!.warnings, into!.result.warnings]).toEqual([now.replace('One', 'Six'), false, [], []]);
  });

  test('changes a date in code that looks like a comment\'s', async () => {
    const was = 'One.\n\n```text\n{@Bo (2026-05-02 11:00)}\n```\n';
    const paper = paperOf({ 'paper.md': was });
    await paper.import(await edited(await paper.word(), word('05-02 11:00', '05-02 12:00')));
    expect(paper.read('paper.md')).toBe(was.replace('11:00', '12:00'));
  });
});
