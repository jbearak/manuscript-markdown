// -----------------------------------------------------------
// A paper's sections and its values. Every value in a paper shows by the
// paper's own `values:` and value-* settings, whatever its sections set to
// show themselves alone, so a section whose settings show another number is
// warned of, with the CLI, export and the language server.
// -----------------------------------------------------------

import { basename, dirname, relative, sep } from 'path';
import { markdownSectionsOf, type EmbedResolver, type MarkdownSection, type PaperInSections } from './embed-preprocess';
import { frontmatterRange } from './frontmatter';
import { inPapers } from './project-files';
import { scanValues } from './lsp/crossref-language';
import { shownIn } from './value-resolve';
import { paperOf, rdsFilesOf, readValues, resolveValue, usesVar, valueFilesOf, valueSettingsKey, type ValueSet } from './values';

/** A warning at `offset` in a section */
export interface SectionConflict { offset: number; message: string }

/** `path` from the folder of the file `from`, as Markdown writes it */
const pathFrom = (from: string, path: string) => relative(dirname(from), path).split(sep).join('/');

/** The warning that `section`, which `paper` includes, would show some of
 *  its values otherwise by its own settings than by the paper's, `set`, or
 *  undefined where it has none of its own, names the paper's, or shows the
 *  same. Only values both show are compared, those the paper shows of the
 *  section, `inPaper`, and of the files it includes. `own`, the section's values, where read. */
export function sectionConflict(section: MarkdownSection, paper: MarkdownSection, set: ValueSet, resolver: EmbedResolver, inPaper: ReturnType<typeof shownIn>, own?: ValueSet): SectionConflict | undefined {
  const { path, text } = section;
  if (!valueFilesOf(text).length) return undefined;
  resolver = inPapers(resolver, paper.path);
  const named = paperOf(text, path, resolver);
  if (named?.path === paper.path || valueSettingsKey(text, path, resolver) === valueSettingsKey(paper.text, paper.path, resolver)) return undefined;
  const itself = markdownSectionsOf(text, path, resolver);
  const inSection = shownIn(itself);
  // The section's own warnings are for whoever gives its values to tell of
  const isTold = !!own;
  own ??= readValues(text, path, resolver, usesVar(itself.assembled));
  let count = 0, isShown = false;
  let example = '';
  for (const file of [section, ...itself.sections]) {
    for (const { start, end, key, options, shortcode, problem } of scanValues(file.text)) {
      const src = file.text.slice(start, end);
      if (problem || !inPaper(file, { start, end }) || file !== section && !inSection(file, { start, end })) continue;
      isShown = true;
      const here = resolveValue(set, key, options, shortcode).text;
      const alone = here === undefined ? undefined : resolveValue(own, key, options, shortcode).text;
      if (alone === undefined || alone === here || count++) continue;
      example = src + ' (line ' + file.text.slice(0, start).split('\n').length + (file === section ? '' : ' of ' + pathFrom(path, file.path))
        + ') shows ' + here + ', and ' + alone + ' with this file\'s own.';
    }
  }
  const range = frontmatterRange(text)!;
  const offset = range.yamlStart + text.slice(range.yamlStart, range.closingStart).search(/^values:/m);
  // Not compared, for a file that may not be read
  const refused = !isTold && isShown ? own.waits.find(wait => wait.isOutside) : undefined;
  if (refused) return { offset, message: refused.message };
  if (!count) return undefined;
  // The paper to name, which is the one it names where it's a section itself
  const from = paperOf(paper.text, paper.path, resolver);
  const given = from?.text === undefined ? paper.path : from.path;
  return {
    offset,
    message: (count === 1 ? '1 value here shows' : count + ' values here show') + ' otherwise in ' + basename(paper.path) + ', whose settings are used: ' + example
      + ' Write values: ' + pathFrom(path, given) + ' to use the paper\'s.',
  };
}

/** The Markdown files `paper` includes, each with its conflict, if any,
 *  with the paper's values, `set` (see sectionConflict) */
export function paperSections(paper: MarkdownSection, set: ValueSet, resolver: EmbedResolver, within: PaperInSections = markdownSectionsOf(paper.text, paper.path, resolver)): (MarkdownSection & { conflict?: SectionConflict })[] {
  const inPaper = shownIn(within);
  return within.sections.map(section => ({ ...section, conflict: sectionConflict(section, paper, set, resolver, inPaper) }));
}

/** The .rds values files of `paper`, and of its sections, which their own
 *  settings may list, for R to read before sectionConflict compares them */
export function paperRdsFiles(paper: MarkdownSection, resolver: EmbedResolver): string[] {
  const { sections } = markdownSectionsOf(paper.text, paper.path, resolver);
  return [...new Set([paper, ...sections].flatMap(({ path, text }) => rdsFilesOf(text, path, inPapers(resolver, paper.path))))];
}

/** `section`'s path from the folder of the paper at `paper`, to name it by */
export const sectionName = (paper: string, section: string): string => pathFrom(paper, section);
