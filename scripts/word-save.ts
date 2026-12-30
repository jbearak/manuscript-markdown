/**
 * Opens each .docx in a folder in Microsoft Word and saves it, with no edits.
 *
 *   bun scripts/word-save.ts folder [--in-place]
 *
 * Between `bun scripts/round-trip.ts --to folder` and `--from folder`, it
 * shows what a paper that went to someone with Word comes back as. It needs a
 * Mac with Word, which asks once whether the terminal may control it.
 *
 * Word leaves a file alone when it saves one no one changed, so each is saved
 * under a new name, and one Word didn't write counts as failed. With
 * --in-place each is saved as itself, as by someone who edits it, which leaves
 * its links to files as they are where a new name doesn't. Word may read only
 * its own folder without asking, so the files go there and back. One it
 * can't open or save is renamed to end in .failed, so that no one takes it for
 * one it saved.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'fs';
import { basename, join, resolve } from 'path';
import { getWordAutomationAvailability, runInWord, unpackZipEntries, wordDocsDir } from '../src/word-automation';

const args = process.argv.slice(2), inPlace = args.includes('--in-place');
const [folder, ...others] = args.filter(arg => arg !== '--in-place').map(path => resolve(path));
if (!folder || others.length > 0) {
  console.error('Usage: bun scripts/word-save.ts <folder> [--in-place]');
  process.exit(2);
}
const word = getWordAutomationAvailability();
if (!word.available) {
  console.error(word.reason);
  process.exit(2);
}

const quoted = (text: string): string => '"' + text.replace(/[\\"]/g, '\\$&') + '"';

/** Has Word open the file at `from` and save it at `to` */
function save(from: string, to: string): void {
  runInWord(from, [
    // By name, as someone can have others open. One it can't save is closed too
    'try',
    ...inPlace ? ['set saved of document ' + quoted(basename(from)) + ' to false', 'save document ' + quoted(basename(from))]
      : ['save as document ' + quoted(basename(from)) + ' file name ((POSIX file ' + quoted(to) + ') as text) file format format document'],
    'on error message number code',
    'close document ' + quoted(basename(from)) + ' saving no',
    'error message number code',
    'end try',
    'close document ' + quoted(basename(inPlace ? from : to)) + ' saving no',
  ]);
}

/** The program a Word file says wrote it, as `Microsoft Macintosh Word` */
const writerOf = async (path: string): Promise<string> =>
  /<Application>([^<]*)</.exec((await unpackZipEntries(new Uint8Array(readFileSync(path)))).get('docProps/app.xml') ?? '')?.[1] ?? '';

const names = readdirSync(folder).filter(name => name.endsWith('.docx') && !name.startsWith('~$')).sort();
const failed: string[] = [];
const own = join(wordDocsDir, `round-trip-${process.pid}`);
mkdirSync(own, { recursive: true });
try {
  for (const name of names) {
    const path = join(folder, name), from = join(own, name), to = inPlace ? from : join(own, 'saved-' + name);
    copyFileSync(path, from);
    try {
      save(from, to);
      const writer = existsSync(to) ? await writerOf(to) : '';
      if (!/Word/.test(writer)) throw new Error(`Word didn't write it${writer && ', but ' + writer}`);
      // One it saved before says so already, so its bytes must be new too
      if (readFileSync(to).equals(readFileSync(path))) throw new Error('Word left it as it was');
      copyFileSync(to, path);
    } catch (error) {
      // Word that can't save one can't save any
      if (/\(-1708\)/.test(String(error))) throw error;
      failed.push(name);
      renameSync(path, path + '.failed');
      console.error(name + ': ' + String(error));
    }
  }
} finally {
  rmSync(own, { recursive: true, force: true });
}
console.log(`Saved ${names.length - failed.length} of ${names.length} files.`);
process.exit(failed.length > 0 ? 1 : 0);
