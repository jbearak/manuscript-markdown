/**
 * Runs one share of the tests, as CI splits them over several runners:
 *
 *   bun scripts/test-shard.ts 3/10
 *
 * Each file runs in a process of its own, one after another, as many tests
 * time their work. Files that take minutes are split by their describe blocks.
 * Every test runs in some share: a file not listed here is dealt out all the
 * same, and a split file's last part is every test its other parts don't name.
 *
 * The seconds only balance the shares, so they needn't be exact. Each share
 * prints its own at the end: when one runs well past the others, copy those.
 */

import { spawnSync } from 'node:child_process';

export interface Unit {
  file: string;
  seconds: number;
  /** The tests it runs, by their full names, or all of the file's */
  pattern?: string;
}

/** Files that take over 5 s on CI's runners */
const SECONDS: Record<string, number> = {
  'src/caption-comments.test.ts': 11,
  'src/citation-locator.test.ts': 12,
  'src/critic-paragraphs.test.ts': 7,
  'src/cross-references.test.ts': 7,
  'src/csl-citations.test.ts': 10,
  'src/custom-style-lists.property.test.ts': 8,
  'src/custom-styles.test.ts': 18,
  'src/docs-roundtrip.test.ts': 15,
  'src/docx-import-limits.test.ts': 28,
  'src/embed-preprocess.test.ts': 8,
  'src/excel-number-format.test.ts': 10,
  'src/font-customization.test.ts': 15,
  'src/hidden-comment-edits.test.ts': 26,
  'src/latex-omml-fidelity.test.ts': 24,
  'src/lsp/server-debounce.property.test.ts': 5,
  'src/lsp/values-shared-server.test.ts': 8,
  'src/markdown/markdown.test.ts': 6,
  'src/math-display-roundtrip.test.ts': 5,
  'src/md-to-docx-citations.test.ts': 11,
  'src/md-to-docx-roundtrip.property.test.ts': 20,
  'src/md-to-docx.test.ts': 53,
  'src/overlapping-comments.test.ts': 9,
  'src/pdf-export.test.ts': 17,
  'src/preview/manuscript-markdown-plugin.test.ts': 26,
  'src/preview/preview-citations.test.ts': 15,
  'src/rds-read.test.ts': 7,
  'src/respelling.property.test.ts': 14,
  'src/round-trip.test.ts': 191,
  'src/slow-text.test.ts': 9,
  'src/spread-limit.test.ts': 68,
  'src/table-captions.test.ts': 5,
  'src/template-sections.test.ts': 20,
  'src/word-fields.test.ts': 38,
  'src/word-saved-fields.test.ts': 13,
  'src/word-table-header.test.ts': 14,
  'src/wordcount.property.test.ts': 10,
  'src/wordcount.test.ts': 6,
  'src/xlsx-parser.test.ts': 5,
  'src/xlsx-workbook.test.ts': 19,
  'src/yaml-fast.test.ts': 20,
  'src/zip-budget.test.ts': 6,
};

const OTHER_SECONDS = 1;

/** The parts of the files that take longest, by their outermost describe blocks. The one that names none runs the rest */
export const SPLIT: Record<string, { seconds: number; describes?: string[] }[]> = {
  'src/converter.test.ts': [
    {
      seconds: 92,
      describes: [
        'A citation whose key comes after a prefix, right before a bracket',
        'a line of display math that would start a Markdown block',
        'HTML comments between Word runs',
        'Highlights across runs',
      ],
    },
    {
      seconds: 53,
      describes: [
        'a citation right after a hidden HTML comment',
        'Word text that reads as Markdown',
        'A page or column break Word puts in a paragraph',
        'An empty paragraph whose mark is tracked',
      ],
    },
    { seconds: 146 },
  ],
  'src/latex-env-preprocess.test.ts': [
    { seconds: 224, describes: ['every shape of the probes, many times in each layout, in time linear in the text'] },
    { seconds: 175 },
  ],
  'src/values-lazy.test.ts': [
    {
      seconds: 179,
      describes: [
        "a document's values from files of different kinds, whose ids have dots",
        'a workbook two of whose sheets give one key, however each does',
        "a workbook's values, cut at every place",
      ],
    },
    {
      seconds: 127,
      describes: [
        'the lazy reader of JSON that gives a key twice',
        "a document's values from files that give a key twice, each on its own",
        "a document's values from several modules of one study, some of whose columns are shared",
        "a document's values from files of one study, JSON, YAML and CSV, their keys found beside each other's",
        'the lazy reader of YAML',
      ],
    },
    { seconds: 262 },
  ],
};

/** What bun test runs: files it finds by name anywhere but in node_modules */
export function testFiles(): string[] {
  const glob = new Bun.Glob('**/*{.test,.spec,_test,_spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}');
  return [...glob.scanSync('.')].map(file => file.replaceAll('\\', '/')).filter(file => !/(^|\/)node_modules\//.test(file)).sort();
}

const named = (describes: string[]) => '(?:' + describes.map(name => name.replace(/[.*+?^{}()|[\]\\]|\x24/g, '\\$&')).join('|') + ') ';

/** The files, or their parts, each of which bun test runs on its own */
export function units(files: string[]): Unit[] {
  return files.flatMap((file): Unit[] => {
    const parts = SPLIT[file];
    if (!parts) return [{ file, seconds: SECONDS[file] ?? OTHER_SECONDS }];
    const all = parts.flatMap(part => part.describes ?? []);
    return parts.map(({ seconds, describes }) => ({
      file,
      seconds,
      pattern: '^ ?' + (describes ? named(describes) : '(?!' + named(all) + ')'),
    }));
  });
}

/** Deals the units out, the longest first, each to the share with the least so far */
export function shares(all: Unit[], count: number): Unit[][] {
  const dealt = Array.from({ length: count }, () => ({ seconds: 0, units: [] as Unit[] }));
  for (const unit of [...all].sort((a, b) => b.seconds - a.seconds)) {
    const least = dealt.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.seconds += unit.seconds;
    least.units.push(unit);
  }
  return dealt.map(share => share.units);
}

function main(arg: string | undefined): number {
  const [, index, count] = /^(\d+)\/(\d+)$/.exec(arg ?? '')?.map(Number) ?? [];
  if (!index || !count || index > count) {
    console.error('Usage: bun scripts/test-shard.ts <share>/<shares>, as 3/10');
    return 2;
  }
  const share = shares(units(testFiles()), count)[index - 1];
  if (!share.length) {
    console.error('No tests in share ' + index + ' of ' + count);
    return 1;
  }
  const took: string[] = [];
  const failed: string[] = [];
  for (const { file, pattern } of share) {
    const start = performance.now();
    // A test's default 5 s is about what several dozen take on CI's runners, up
    // to seven times a laptop's time, so one or another ran out now and then
    const args = ['test', '--timeout', '60000', './' + file, ...(pattern ? ['-t', pattern] : [])];
    const { status } = spawnSync(process.execPath, args, { stdio: 'inherit' });
    const name = file + (pattern ? ' -t ' + JSON.stringify(pattern) : '');
    took.push(((performance.now() - start) / 1000).toFixed(1).padStart(7) + ' s  ' + name);
    if (status !== 0) failed.push(name);
  }
  console.log('\nShare ' + index + ' of ' + count + ':\n' + took.join('\n'));
  if (failed.length) console.error('\nFailed:\n' + failed.join('\n'));
  return failed.length ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv[2]));
