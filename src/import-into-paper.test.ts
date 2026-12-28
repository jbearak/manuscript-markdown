import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import JSZip from 'jszip';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { convertDocx } from './converter';
import { sourceId, type EmbedResolver } from './embed-preprocess';
import { committedText } from './git-times';
import { importIntoPaper, readPaperFile, writePaperFile, type IntoPaper } from './import-into-paper';
import { markdownFileOutput } from './markdown-embed-import';
import { convertMdToDocx } from './md-to-docx';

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
  const toWord = async (paper: string, texts: ReadonlyMap<string, string> = new Map()) => {
    const embedResolver: EmbedResolver = {
      resolveRelative: (base, file) => resolve(dirname(base), file),
      readFile: file => { const text = texts.get(file); return text !== undefined ? new TextEncoder().encode(text) : existsSync(file) ? readFileSync(file) : null; },
    };
    return (await convertMdToDocx(paper, { documentPath: at('paper.md'), embedResolver })).docx;
  };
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
        path: at('paper.md'), read: readPaperFile, committed: id => committedText(dir, id), toWord, available: output.available,
        fromWord: (data, credits) => convertDocx(data, undefined, { markdownFileAvailable: output.available, keepSectionNames: true, trackedChangeAttribution: credits }),
      });
      if (into) await output.write(into.created, undefined, () => { for (const [file, texts] of into.changed) writePaperFile(at(file), texts); });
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
    expect(into).toMatchObject({ hasNewWorks: false, warnings: [] });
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
    expect(into!.warnings.join()).toContain('intro.imported.md');
    expect(paper.texts()).toEqual({ ...FILES, 'intro.md': newer });
    expect(paper.read('intro.imported.md')).toContain('We counted them three times.');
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

  test('says it can\'t tell for a file from an older version', async () => {
    const paper = paperOf(FILES);
    const zip = await JSZip.loadAsync(await paper.word());
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    zip.file('docProps/custom.xml', custom.replace('MANUSCRIPT_SOURCE_1', 'OTHER'));
    expect(await paper.import(await zip.generateAsync({ type: 'uint8array' }))).toBeUndefined();
  });

  test('refuses to write over a file that changed as it was imported', () => {
    const paper = paperOf({ 'paper.md': 'One.\n' });
    expect(() => writePaperFile(paper.at('paper.md'), { from: 'Other.\n', to: 'Two.\n' })).toThrow('changed while');
    expect(paper.read('paper.md')).toBe('One.\n');
  });
});
