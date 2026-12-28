// Which changes to files in the workspace render the previews again: the
// extension as it's activated, with a stand-in for VS Code whose file
// watchers the tests feed, and which renders each preview once after any
// refreshes asked for, as VS Code does 300 ms after the first.
import { afterAll, beforeEach, describe, expect, mock, setSystemTime, test } from 'bun:test';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'fs';
import MarkdownIt from 'markdown-it';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import type { ManuscriptMarkdownIt } from './preview/manuscript-markdown-plugin';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'preview-reloads-')));
let folder = temp;
const at = (path: string) => join(folder, path);

type Uri = { scheme: string; fsPath: string; path: string; toString(): string };
const file = (fsPath: string): Uri => ({ scheme: 'file', fsPath, path: fsPath, toString: () => 'file://' + fsPath });
type Document = { uri: Uri; languageId: string; version: number; isDirty: boolean; lineCount: number; getText(): string };
const open = (path: string): Document => {
  const text = readFileSync(path, 'utf8');
  return { uri: file(path), languageId: 'markdown', version: 1, isDirty: false, lineCount: text.split('\n').length, getText: () => text };
};

const documents: Document[] = [];
const watchers: { shows: RegExp; on: Record<Change, ((uri: Uri) => void)[]> }[] = [];
type Change = 'changed' | 'created' | 'deleted';
let refreshes = 0;
/** Whether the glob's braces list a file's extension */
const shows = (glob: string): RegExp => new RegExp('\\.(?:' + /^\*\*\/\*\.\{(.*)\}$/.exec(glob)![1].split(',').join('|') + ')$');

mock.module('vscode', () => {
  const nothing = { dispose() {} };
  const watch = (glob: unknown) => {
    const on: Record<Change, ((uri: Uri) => void)[]> = { changed: [], created: [], deleted: [] };
    // Not the folder of downloaded styles
    if (typeof glob === 'string') watchers.push({ shows: shows(glob), on });
    return { ...nothing, onDidChange: (f: (uri: Uri) => void) => on.changed.push(f), onDidCreate: (f: (uri: Uri) => void) => on.created.push(f), onDidDelete: (f: (uri: Uri) => void) => on.deleted.push(f) };
  };
  const known: Record<string, Record<string, unknown>> = {
    workspace: {
      get workspaceFolders() { return [{ uri: file(folder), name: 'paper', index: 0 }]; },
      getWorkspaceFolder: () => ({ uri: file(folder) }),
      textDocuments: documents, isTrusted: true, createFileSystemWatcher: watch, findFiles: async () => [], fs: {},
      getConfiguration: () => ({ get: (key: string, fallback: unknown) => key === 'enableCitekeyLanguageServer' ? false : fallback, inspect: () => ({}) }),
    },
    window: { activeTextEditor: undefined, visibleTextEditors: [], tabGroups: { all: [], onDidChangeTabs: () => nothing }, createStatusBarItem: () => ({ ...nothing, show() {}, hide() {} }) },
    commands: { registerCommand: () => nothing, executeCommand: async (name: string) => { if (name === 'markdown.preview.refresh') refreshes++; } },
    Uri: { file }, env: { uriScheme: 'vscode', uiKind: 1 }, extensions: { getExtension: () => undefined },
  };
  // All else that activation asks for: events, which never come, and classes
  const stub: Record<string, unknown> = {};
  for (const [, kind, name] of readFileSync(require.resolve('@types/vscode/index.d.ts'), 'utf8').matchAll(/^\texport (?:abstract )?(class|namespace|enum|const) (\w+)/gm)) {
    stub[name] = kind === 'class' && !known[name] ? class { constructor(readonly value: unknown) {} }
      : new Proxy(known[name] ?? {}, { get: (o, key) => key in o ? o[key as string] : () => nothing });
  }
  return stub;
});

let md: ManuscriptMarkdownIt;
let previews: string[] = [];
const html: Record<string, string> = {};
const render = (path: string): string => {
  let document = documents.find(open => open.uri.fsPath === path);
  if (!document) {
    try { document = open(path); } catch { return html[path] = 'no such file'; }
    documents.push(document);
  }
  return html[path] = md.render(document.getText());
};
/** Previews of papers, whose documents are open, in editors or not */
const preview = (...papers: string[]): string => {
  previews = papers.map(at);
  previews.forEach(render);
  refreshes = 0;
  return html[previews[0]];
};
/** Each path told of, which the extension forgets once it's changed */
const fired = new Set<string>();
/** VS Code closes a document some time after no editor shows it, though a preview does */
const closeDocuments = () => { documents.length = 0; };
const fire = (change: Change, path: string): void => {
  fired.add(path);
  for (const watcher of watchers) if (watcher.shows.test(path)) for (const told of watcher.on[change]) told(file(at(path)));
};
/** The refreshes asked for since the last, and each preview rendered again if any was */
const settle = (): number => {
  const asked = refreshes;
  refreshes = 0;
  if (asked) previews.forEach(render);
  return asked;
};
const write = (path: string, text: string): void => {
  fired.add(path);
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};
/** Writes the file, and what the first preview shows once told of it, or undefined where it isn't rendered again */
const change = (path: string, text: string, how: Change = 'changed'): string | undefined => {
  write(path, text);
  fire(how, path);
  return settle() ? html[previews[0]] : undefined;
};

beforeEach(async () => {
  if (!md) {
    const { activate } = await import('./extension');
    const context = { subscriptions: [], globalStorageUri: file(join(temp, 'storage')), workspaceState: { get() {} }, extension: { id: 'x.y' }, asAbsolutePath: (path: string) => path };
    md = activate(context as never)!.extendMarkdownIt(new MarkdownIt({ html: true }) as never) as ManuscriptMarkdownIt;
  }
  // Names stand for files, so none may be left from another test
  previews = [];
  for (const path of fired) fire('changed', path);
  settle();
  fired.clear();
  folder = realpathSync(mkdtempSync(join(temp, 'w-')));
  closeDocuments();
});
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe('renders again for a change to', () => {
  test('a table: written, deleted and made again, each time', () => {
    write('r/a.csv', 'h\nfirst\n');
    write('paper.md', '<!-- embed: r/a.csv -->\n\n<!-- embed: r/later.tsv -->\n');
    expect(preview('paper.md')).toContain('first');
    expect(change('r/a.csv', 'h\nsecond\n')).toContain('second');
    expect(change('r/a.csv', 'h\nthird\n')).toContain('third');
    unlinkSync(at('r/a.csv'));
    fire('deleted', 'r/a.csv');
    expect(settle()).toBe(1);
    expect(html[at('paper.md')]).toContain('could not embed r/a.csv');
    expect(change('r/a.csv', 'h\nfourth\n', 'created')).toContain('fourth');
    // One that wasn't there yet
    expect(change('r/later.tsv', 'h\nlater\n', 'created')).toContain('later');
  });

  test('a section, a section or a table in it, and one just made', () => {
    write('s/one.md', 'One.\n\n<!-- include: deep/two.qmd -->\n\n<!-- include: new.md -->\n');
    write('s/deep/two.qmd', 'Two.\n\n<!-- embed: t.csv -->\n');
    write('s/deep/t.csv', 'h\nfirst\n');
    write('paper.md', '<!-- include: s/one.md -->\n');
    expect(preview('paper.md')).toContain('first');
    expect(change('s/deep/t.csv', 'h\nsecond\n')).toContain('second');
    expect(change('s/deep/two.qmd', 'Edited two.\n\n<!-- embed: t.csv -->\n')).toContain('Edited two');
    expect(change('s/new.md', 'Made since.\n', 'created')).toContain('Made since');
    expect(change('s/one.md', 'Edited one.\n')).toContain('Edited one');
    // Saved from an editor of its own
    documents.push(open(at('s/one.md')));
    expect(change('s/one.md', 'Saved one.\n')).toContain('Saved one');
    // Named no more, so another change to it is seen at most once
    fire('changed', 's/deep/t.csv');
    settle();
    fire('changed', 's/deep/t.csv');
    expect(settle()).toBe(0);
  });

  test('a values file, and a script or data its from= names', () => {
    write('v.json', '{"n": 11}');
    write('w.csv', 'key,value\nm,21\n');
    write('a.R', '1');
    write('raw.csv', 'x\n1\n');
    write('paper.md', '---\nvalues:\n  - v.json from=a.R\n  - w.csv from=raw.csv\n---\n\nN is {{< var n >}} and M {{< var m >}}.\n');
    expect(preview('paper.md')).toContain('11');
    expect(change('v.json', '{"n": 12}')).toContain('12');
    expect(change('w.csv', 'key,value\nm,22\n')).toContain('22');
    for (const from of ['a.R', 'raw.csv']) {
      fire('changed', from);
      expect(settle(), from).toBeGreaterThan(0);
    }
  });

  test('the paper: made again and deleted, whether or not its document is open', () => {
    write('paper.md', 'First.\n');
    expect(preview('paper.md')).toContain('First');
    fire('created', 'paper.md');
    expect(settle()).toBe(1);
    closeDocuments();
    unlinkSync(at('paper.md'));
    fire('deleted', 'paper.md');
    expect(settle()).toBe(1);
    expect(html[at('paper.md')]).toBe('no such file');
    expect(change('paper.md', 'Second.\n', 'created')).toContain('Second');
    // VS Code itself sees a change to an open one
    fire('changed', 'paper.md');
    expect(settle()).toBe(0);
  });

  test('its .bib file, by the frontmatter or its name, and its style, there or not yet', () => {
    const bib = (title: string) => '@article{a, title = {' + title + '}, author = {Doe, Jane}, year = 2020, journal = {J}}\n';
    const style = (prefix: string) => readFileSync(join(import.meta.dir, 'csl-styles/apa.csl'), 'utf8').replace('<layout delimiter="; " prefix="("', '<layout delimiter="; " prefix="' + prefix + '("');
    write('refs/library.bib', bib('First'));
    write('paper.md', '---\nbibliography: refs/library.bib\ncsl: mine.csl\n---\n\nAs [@a] says.\n');
    write('other.md', 'As [@a] says.\n');
    expect(preview('paper.md', 'other.md')).toContain('library.bib');
    // Not styled yet, as neither has its style or its .bib file
    expect(html[at('other.md')]).not.toContain('Doe');
    const styled = change('mine.csl', style('see '), 'created');
    expect(styled).toContain('see (Doe');
    expect(change('mine.csl', style('cf. '))).toContain('cf. (Doe');
    expect(change('refs/library.bib', bib('Second'))).toContain('Second');
    change('other.bib', bib('Its own'), 'created');
    expect(html[at('other.md')]).toContain('Its own');
    unlinkSync(at('refs/library.bib'));
    fire('deleted', 'refs/library.bib');
    expect(settle()).toBe(1);
    expect(html[at('paper.md')]).not.toContain('Doe');
  });

  test('a file of any of several previews', () => {
    for (const name of ['a', 'b', 'c']) {
      write(name + '/t-' + name + '.csv', 'h\nfirst\n');
      // The same text in each folder, which only the path tells apart
      write(name + '/paper.md', '<!-- embed: t-' + name + '.csv -->\n');
    }
    preview('a/paper.md', 'b/paper.md', 'c/paper.md');
    for (const name of ['c', 'a', 'b', 'a']) {
      change(name + '/t-' + name + '.csv', 'h\nof ' + name + '\n');
      expect(html[at(name + '/paper.md')]).toContain('of ' + name);
    }
  });

  test('a file in another case, or its letters composed otherwise, as a disk may take them for the same', () => {
    write('paper.md', '<!-- embed: Results/Table.CSV -->\n\n<!-- embed: r/caf\u00e9.csv -->\n\n<!-- embed: r/\u039f\u0394\u039f\u03a3.csv -->\n');
    preview('paper.md');
    for (const path of ['results/table.csv', 'r/cafe\u0301.csv', 'r/\u03bf\u03b4\u03bf\u03c2.csv']) {
      fire('changed', path);
      expect(settle(), path).toBe(1);
    }
  });
});

describe.skipIf(process.platform === 'win32')('renders again for a change through a link', () => {
  test('to where a linked table or section leads, by however many links', () => {
    write('out/real.csv', 'h\nfirst\n');
    write('out/text.md', 'First text.\n');
    symlinkSync('real.csv', at('out/newest.csv'));
    mkdirSync(at('r'));
    symlinkSync('../out/newest.csv', at('r/a.csv'));
    symlinkSync(at('out/text.md'), at('r/s.md'));
    write('paper.md', '<!-- embed: r/a.csv -->\n\n<!-- include: r/s.md -->\n');
    expect(preview('paper.md')).toContain('first');
    // Though it was read a moment ago
    expect(change('out/real.csv', 'h\nsecond\n')).toContain('second');
    expect(change('out/text.md', 'Second text.\n')).toContain('Second text');
    // A link along the way now leads elsewhere
    write('out/other.csv', 'h\nother\n');
    unlinkSync(at('out/newest.csv'));
    symlinkSync('other.csv', at('out/newest.csv'));
    fire('changed', 'out/newest.csv');
    expect(settle()).toBe(1);
    expect(html[at('paper.md')]).toContain('other');
    // To the last file, once it's made
    unlinkSync(at('out/other.csv'));
    fire('deleted', 'out/other.csv');
    expect(settle()).toBe(1);
    expect(change('out/other.csv', 'h\nback\n', 'created')).toContain('back');
  });

  test('to a file in a linked folder, though its link has moved on', () => {
    write('runs/17/t.csv', 'h\nrun 17\n');
    write('runs/18/t.csv', 'h\nrun 18\n');
    symlinkSync('runs/17', at('latest'));
    write('paper.md', '<!-- embed: latest/t.csv -->\n');
    expect(preview('paper.md')).toContain('run 17');
    expect(change('runs/17/t.csv', 'h\nrun 17 again\n')).toContain('run 17 again');
    // No watcher here sees the link of a folder
    unlinkSync(at('latest'));
    symlinkSync('runs/18', at('latest'));
    fire('created', 'runs/18/t.csv');
    expect(settle()).toBe(1);
    expect(html[at('paper.md')]).toContain('run 18');
    // Nor a folder put in another's place
    renameSync(at('runs/18'), at('runs/old'));
    write('runs/18/t.csv', 'h\nmoved in\n');
    fire('created', 'runs/old/t.csv');
    expect(settle()).toBe(1);
    expect(html[at('paper.md')]).toContain('moved in');
    // Nor sees that the file there is now a link, which the next render reads
    expect(change('unrelated.csv', '')).toBeUndefined();
    write('runs/19/of-19.csv', 'h\nrun 19\n');
    symlinkSync('of-19.csv', at('runs/19/t.csv'));
    unlinkSync(at('latest'));
    symlinkSync('runs/19', at('latest'));
    utimesSync(at('runs/19/of-19.csv'), 1, 1);
    // Once the last look at the disk is old
    setSystemTime(Date.now() + 5000);
    expect(render(previews[0])).toContain('run 19');
    setSystemTime();
    expect(change('runs/19/of-19.csv', 'h\nrun 19 again\n')).toContain('run 19 again');
  });

  test('to a section saved in an editor, named by a linked folder or in another case', () => {
    write('real/part.md', 'First part.\n');
    write('real/cased.md', 'First cased.\n');
    symlinkSync('real', at('linked'));
    write('paper.md', '<!-- include: linked/part.md -->\n\n<!-- include: real/Cased.md -->\n');
    expect(preview('paper.md')).toContain('First part');
    for (const path of ['real/part.md', 'real/cased.md']) {
      documents.push(open(at(path)));
      write(path, 'Saved.\n');
      fire('changed', path);
      expect(settle(), path).toBe(1);
    }
    expect(html[at('paper.md')]).toContain('Saved.');
  });

  test('to a values file or a script in a linked folder', () => {
    write('runs/18/linked.json', '{"n": 11}');
    write('runs/18/linked.R', '1');
    symlinkSync('runs/18', at('latest'));
    write('runs/18/linked.tab', 'key\tvalue\nm\t21\n');
    write('paper.md', '---\nvalues:\n  - latest/linked.json from=latest/linked.R\n  - latest/linked.tab\n---\n\nN is {{< var n >}} and M {{< var m >}}.\n');
    expect(preview('paper.md')).toContain('11');
    expect(change('runs/18/linked.json', '{"n": 12}')).toContain('12');
    expect(change('runs/18/linked.tab', 'key\tvalue\nm\t22\n')).toContain('22');
    fire('changed', 'runs/18/linked.R');
    expect(settle()).toBe(1);
  });

  test('to a file by another of its hard links', () => {
    write('out/final.csv', 'h\nfirst\n');
    linkSync(at('out/final.csv'), at('a.csv'));
    write('paper.md', '<!-- embed: a.csv -->\n');
    expect(preview('paper.md')).toContain('first');
    expect(change('out/final.csv', 'h\nsecond\n')).toContain('second');
  });

  test('refused for where it leads, once it leads to a table', () => {
    write('notes.txt', 'text');
    symlinkSync('notes.txt', at('a.csv'));
    write('paper.md', '<!-- embed: a.csv -->\n');
    expect(preview('paper.md')).toContain('it links to a file');
    unlinkSync(at('a.csv'));
    expect(change('a.csv', 'h\na table\n', 'created')).toContain('a table');
  });

  test('to a paper in a linked folder, and to a linked .bib file', () => {
    write('shared/linked.md', 'As [@a] says.\n');
    write('shared/all.bib', '@misc{a, title = {First}, author = {Doe, Jane}}');
    symlinkSync('all.bib', at('shared/linked.bib'));
    symlinkSync('shared', at('mine'));
    expect(preview('mine/linked.md')).toContain('First');
    expect(change('shared/all.bib', '@misc{a, title = {Second}, author = {Doe, Jane}}')).toContain('Second');
    closeDocuments();
    expect(change('shared/linked.md', 'Now [@a] says.\n')).toContain('Now');
  });
});

describe('renders none again for', () => {
  const paper = () => {
    for (const name of ['a', 'b', 'c']) write('r/' + name + '.csv', 'h\nfirst\n');
    write('refs.bib', '@misc{a, title = {First}, author = {Doe, Jane}}');
    write('s.md', 'A section.\n');
    write('README.md', 'Read me.\n');
    write('v.json', '{"n": 11}');
    write('paper.md', '---\nbibliography: refs.bib\nvalues: v.json\n---\n\nAs [@a] says {{< var n >}}.\n\n<!-- include: s.md -->\n\n' + ['a', 'b', 'c'].map(name => '<!-- embed: r/' + name + '.csv -->\n').join('\n'));
    // Open in an editor, so its package's own may be written
    documents.push(open(at('README.md')));
    preview('paper.md');
  };

  test('1,000 other files, whatever their kind', () => {
    paper();
    const kinds = ['csv', 'tsv', 'xlsx', 'dta', 'md', 'qmd', 'bib', 'csl', 'json', 'R'];
    for (let n = 0; n < 1000; n++) fire((['changed', 'created', 'deleted'] as const)[n % 3], 'out/run-' + n + '.' + kinds[n % kinds.length]);
    for (let n = 0; n < 100; n++) fire('created', 'node_modules/p' + n + '/README.md');
    for (let n = 0; n < 100; n++) fire('created', 'runs/' + n + '/v.json');
    expect(settle()).toBe(0);
  });

  test('a checkout of 1,000 files, but once for the three it shows', () => {
    paper();
    for (let n = 0; n < 1000; n++) fire('changed', n % 400 === 7 ? 'r/' + 'abc'[(n - 7) / 400] + '.csv' : 'src/file-' + n + '.md');
    // Each asks once, and VS Code renders once for them
    expect(settle()).toBe(3);
  });

  test('each write of a table before the last is shown', () => {
    paper();
    for (let n = 0; n < 1000; n++) fire('changed', 'r/' + 'abc'[n % 3] + '.csv');
    expect(settle()).toBe(3);
    expect(change('r/b.csv', 'h\nlast\n')).toContain('last');
  });

  test('another .bib or .csl file, whose papers\' citations it keeps', async () => {
    const { previewCitationCacheSizes } = await import('./preview/preview-citations');
    const { loadStyleAsync } = await import('./csl-loader');
    paper();
    const kept = previewCitationCacheSizes();
    expect(kept.engines).toBeGreaterThan(0);
    expect(change('other/more.bib', '@misc{b, title = {Other}}', 'created')).toBeUndefined();
    expect(change('other/style.csl', '<style/>', 'created')).toBeUndefined();
    expect(previewCitationCacheSizes()).toEqual(kept);
    // But not a style only export read
    write('styles/downloaded.csl', '<style>first</style>');
    expect(await loadStyleAsync('downloaded', at('styles'))).toContain('first');
    expect(change('styles/downloaded.csl', '<style>second</style>')).toBeUndefined();
    expect(await loadStyleAsync('downloaded', at('styles'))).toContain('second');
    expect(change('refs.bib', '@misc{a, title = {Second}, author = {Doe, Jane}}')).toContain('Second');
  });

  test('a paper\'s save, which VS Code shows, though it includes one of the same name', () => {
    write('parts/index.md', 'A part.\n');
    write('index.md', '<!-- include: parts/index.md -->\n');
    preview('index.md');
    fire('changed', 'index.md');
    expect(settle()).toBe(0);
    expect(change('parts/index.md', 'Edited part.\n')).toContain('Edited part');
  });
});

