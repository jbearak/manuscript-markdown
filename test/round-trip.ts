import { readFileSync, statSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { convertDocx } from '../src/converter';
import { convertMdToDocx } from '../src/md-to-docx';
import { type EmbedResolver, markdownSectionsOf } from '../src/embed-preprocess';
import { parseFrontmatter } from '../src/frontmatter';
import { markdownFileOutput } from '../src/markdown-embed-import';
import { normalizeNewlines } from '../src/newlines';
import { projectFiles } from '../src/project-files';

const read = (file: string): Uint8Array | null => {
  try { return statSync(file).isFile() ? new Uint8Array(readFileSync(file)) : null; } catch { return null; }
};
const embedResolver: EmbedResolver = { resolveRelative: (from, path) => resolve(dirname(from), path), readFile: read };

/** The short papers of test/fixtures/round-trip-cases.txt, by topic */
export const casesByTopic = (): Array<readonly [topic: string, papers: string[]]> => readFileSync(join(__dirname, 'fixtures/round-trip-cases.txt'), 'utf-8').split(/^#: /m).slice(1).map(text => {
  const [topic, ...lines] = text.split('\n');
  return [topic, lines.filter(line => line).map(line => line.replace(/\\n/g, '\n').replace(/⇥/g, '\t'))] as const;
});

/** What came back of a file that didn't */
export const NOT_BACK = '\0';

/** The files of the paper at `file`, whose text is `paper`, that a trip to
 *  Word and back changes, each with what it was and what came back: the
 *  paper, each section it includes, and its .bib file. It writes nothing.
 *  `save` is what's done to the Word file in between, in `saved`. */
export async function changedFiles(file: string, paper: string, save = async (docx: Uint8Array): Promise<Uint8Array> => docx, saved = dirname(file)): Promise<Array<[name: string, was: string, came: string]>> {
  const folder = dirname(file), named = parseFrontmatter(paper.replace(/^\uFEFF/, '')).metadata.bibliography;
  const bib = [named, named && named + '.bib', basename(file, '.md') + '.bib'].flatMap(name => name ? read(resolve(folder, name)) ?? [] : [])[0];
  const bibtex = bib && new TextDecoder('utf-8', { ignoreBOM: true }).decode(bib);
  const markdown = paper.replace(/^\uFEFF/, ''), { docx } = await convertMdToDocx(markdown, { bibtex, documentPath: file, sourceDir: folder, embedResolver, authorName: 'Author', file: paper });
  const output = markdownFileOutput(file, () => true);
  const back = await convertDocx(await save(docx), undefined, { folder: saved, markdownFileAvailable: output.available, pictures: () => output.pictures(projectFiles(() => [folder], '')) });
  // One that didn't come back differs, an empty one too
  const came = new Map([...back.markdownFiles ?? []].map(([name, text]) => [resolve(folder, name), text]));
  const sections = new Set([...markdownSectionsOf(normalizeNewlines(markdown), file, embedResolver).sections.map(section => section.path), ...came.keys()]);
  const files: Array<[string, string, string]> = [[file, paper, back.markdown], ...[...sections].map((path): [string, string, string] => [path, readFileSync(path, 'utf8'), came.get(path) ?? NOT_BACK])];
  if (bibtex) files.push([named ?? basename(file, '.md') + '.bib', bibtex, back.bibtex || NOT_BACK]);
  return files.filter(([, was, came]) => was !== came);
}
