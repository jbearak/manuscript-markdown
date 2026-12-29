import { describe, it, expect } from 'bun:test';
import { readFileSync, readdirSync } from 'fs';
import { join, relative } from 'path';
import { parseMd } from './md-to-docx';
import { convertMdToDocx } from '../test/paper';
import { changedFiles } from '../test/round-trip';
import { convertDocx } from './converter';
import { extractCriticMarkupPatterns } from './test-helpers';
import { createEmbedFileCache } from './embed-file-cache';
import { readDocx } from './pdf/docx-model';

const repoRoot = join(__dirname, '..');

const sampleBib = readFileSync(join(repoRoot, 'sample.bib'), 'utf-8');

/** Every Markdown file in a folder of the repository, and in those in it */
const markdownFiles = (folder: string): string[] => readdirSync(join(repoRoot, folder), { withFileTypes: true, recursive: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.md')).map(entry => relative(repoRoot, join(entry.parentPath, entry.name)).replace(/\\/g, '/')).sort();

// The repository's own writing, as the papers people have: prose, tables,
// code, equations and citations, on lines of every length
describe('the repository\'s Markdown files come back from Word as they were', () => {
  it.each(['README.md', 'AGENTS.md', 'sample.md', ...markdownFiles('docs'), ...markdownFiles('test/fixtures'), ...markdownFiles('.kiro/specs')])('%s', async path => {
    const file = join(repoRoot, path);
    expect(await changedFiles(file, readFileSync(file, 'utf-8'))).toEqual([]);
  }, 30_000);
});

describe('the docs go to Word with no warnings but those of its limits', () => {
  it.each(['README.md', 'AGENTS.md', 'sample.md', ...markdownFiles('docs').filter(path => !path.startsWith('docs/examples/'))])('%s', async path => {
    const { warnings } = await convertMdToDocx(readFileSync(join(repoRoot, path), 'utf-8'), { bibtex: path === 'sample.md' ? sampleBib : undefined });
    expect(warnings.filter(warning => !/\(not supported\)|is a URL or data URI; only local file paths are supported/.test(warning))).toEqual([]);
  }, 30_000);
});

describe('inline number guides', () => {
  const read = (path: string) => readFileSync(join(repoRoot, path), 'utf-8').replace(/\r\n/g, '\n');

  /** What a reader of the exported Word file sees, a string for each paragraph. */
  async function exportedText(folder: string, markdown: string): Promise<string[]> {
    // Without the resolver's file times, as a checkout sets those.
    const { readFile, resolveRelative } = createEmbedFileCache().resolver;
    const { docx, warnings } = await convertMdToDocx(markdown, {
      documentPath: join(repoRoot, folder, 'paper.md'), embedResolver: { readFile, resolveRelative },
    });
    expect(warnings).toEqual([]);
    return (await readDocx(docx)).sections.flatMap(section => section.blocks).map(block =>
      block.kind === 'table' ? '' : block.inlines.map(run => run.kind === 'text' ? run.text : '').join(''));
  }

  for (const [guide, folder, script] of [
    ['values-r.md', 'docs/examples/r', 'analysis.R'],
    ['values-stata.md', 'docs/examples/stata', 'analysis.do'],
    ['values-excel.md', 'docs/examples/excel', undefined],
    ['quarto.md', 'docs/examples/quarto', 'analysis.R'],
  ] as const) {
    const text = read('docs/guides/' + guide);
    const paper = read(folder + '/paper.md');

    it(`${guide} prints its example's files and the text they give`, async () => {
      expect(text).toContain('```markdown\n' + paper + '```');
      if (script) expect(text).toContain('\n' + read(folder + '/' + script) + '```');
      expect(text).toContain('\n> ' + (await exportedText(folder, paper)).join('\n') + '\n');
    });

    // Rows as | `{{< var smoke format=p >}}` | p = 0.010 |
    const rows = [...text.matchAll(/\| `(\{\{< (?:var|cell) [^`]*>\}\})` \| (.*) \|$/gm)];
    if (rows.length === 0) continue;
    it(`${guide} shows what each shortcode in its tables gives`, async () => {
      const frontmatter = paper.slice(0, paper.indexOf('\n---\n') + 5);
      const shown = await exportedText(folder, frontmatter + '\n' + rows.map(row => row[1]).join('\n\n'));
      expect(shown).toEqual(rows.map(row => row[2]));
    });
  }
});

describe('tables.md exact fidelity: pipe and grid tables round-trip byte-for-byte', () => {
  const tablesMd = readFileSync(join(repoRoot, 'test/fixtures/tables.md'), 'utf-8');

  // Extract sections by heading
  const sections = tablesMd.split(/^(?=## )/m);
  const pipeSection = sections.find(s => s.startsWith('## Pipe Table'));
  const gridSection = sections.find(s => s.startsWith('## Grid Table'));
  expect(pipeSection).toBeDefined();
  expect(gridSection).toBeDefined();

  it('pipe table separator and column widths survive round-trip exactly', async () => {
    const docx = await convertMdToDocx(tablesMd);
    expect(docx.warnings).toEqual([]);
    const rt = await convertDocx(docx.docx);

    const rtSections = rt.markdown.split(/^(?=## )/m);
    const rtPipeSection = rtSections.find(s => s.startsWith('## Pipe Table'));
    expect(rtPipeSection).toBeDefined();
    expect(rtPipeSection).toBe(pipeSection);
  }, 30_000);

  it('grid table column widths survive round-trip exactly', async () => {
    const docx = await convertMdToDocx(tablesMd);
    expect(docx.warnings).toEqual([]);
    const rt = await convertDocx(docx.docx);

    const rtSections = rt.markdown.split(/^(?=## )/m);
    const rtGridSection = rtSections.find(s => s.startsWith('## Grid Table'));
    expect(rtGridSection).toBeDefined();
    expect(rtGridSection).toBe(gridSection);
  }, 30_000);
});

describe('CriticMarkup round-trip: md -> docx -> md', () => {
  // Only addition, deletion, and substitution faithfully round-trip as CriticMarkup.
  // Highlights lose curly braces ({==...==} → ==...==) and standalone comments
  // are transformed into Word comments with author/timestamp metadata.
  const revisionCases = [
    { name: 'addition', md: 'Before {++inserted text++} after.' },
    { name: 'deletion', md: 'Before {--removed text--} after.' },
    { name: 'substitution', md: 'Before {~~old phrase~>new phrase~~} after.' },
    { name: 'mixed revisions', md: '{++added++} and {--deleted--} and {~~was~>now~~}.' },
  ];

  for (const tc of revisionCases) {
    it('preserves ' + tc.name + ' CriticMarkup through round-trip', async () => {
      const { docx, warnings } = await convertMdToDocx(tc.md);
      expect(warnings).toEqual([]);
      const rt = await convertDocx(docx);

      const original = extractCriticMarkupPatterns(tc.md);
      const roundTripped = extractCriticMarkupPatterns(rt.markdown);

      expect(roundTripped.length).toBe(original.length);
      expect(roundTripped.map(p => p.type)).toEqual(original.map(p => p.type));
      for (let i = 0; i < original.length; i++) {
        expect(roundTripped[i].content).toBe(original[i].content);
      }
    }, 30_000);
  }

  it('keeps split display math and prose inside a restarted ordered-list item', async () => {
    const md = '5. {++before\n\n   $$x$$\n\n   after++}\n6. next';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);

    const rt = await convertDocx(docx);
    // The span's lines after its first without the list's indent, which
    // export keeps in them, and so in the equation (see linesInContainer)
    expect(rt.markdown).toBe(
      '5. {++before++}\n\n'
      + '   {++$$\n'
      + 'x\n'
      + '$' + '$++}\n\n'
      + '   {++after++}\n'
      + '6. next\n',
    );
    const secondDocx = await convertMdToDocx(rt.markdown);
    expect(secondDocx.warnings).toEqual([]);
    expect((await convertDocx(secondDocx.docx)).markdown).toBe(rt.markdown);
  }, 30_000);

  it('keeps split display math inside plain and alert blockquotes', async () => {
    const cases = [
      {
        md: '> {++before\n>\n> $$x$$\n>\n> after++}',
        expected: '> {++before++}\n>\n> {++$$\n> x\n> $$++}\n>\n> {++after++}\n',
      },
      {
        md: '> [!NOTE]\n> {++before\n>\n> $$x$$\n>\n> after++}',
        expected: '> [!NOTE]\n> {++before++}\n>\n> {++$$\n> x\n> $$++}\n>\n> {++after++}\n',
      },
    ];

    for (const { md, expected } of cases) {
      const { docx, warnings } = await convertMdToDocx(md);
      expect(warnings).toEqual([]);
      const first = await convertDocx(docx);
      expect(first.markdown).toBe(expected);
      const parsedBlockquotes = parseMd(first.markdown).filter(token => token.type === 'blockquote');
      expect(parsedBlockquotes.length).toBeGreaterThan(0);
      if (md.includes('[!NOTE]')) {
        expect(parsedBlockquotes.every(token => token.alertType === 'note')).toBe(true);
      }
      const secondDocx = await convertMdToDocx(first.markdown);
      expect(secondDocx.warnings).toEqual([]);
      expect((await convertDocx(secondDocx.docx)).markdown).toBe(first.markdown);
    }
  }, 30_000);
});

const draftBib = readFileSync(join(repoRoot, 'test/fixtures/draft.bib'), 'utf-8');

describe('double round-trip: md -> docx -> md -> docx -> md', () => {
  it('list-contained blockquotes followed by continuations reach a whitespace fixpoint', async () => {
    const cases = [
      '- a\n\n  > q\n\n  para',
      '1. a\n\n   > [!NOTE]\n   > q\n\n   para',
      '- outer\n  - inner\n\n    > q\n\n    para',
    ];

    for (const source of cases) {
      let markdown = source;
      const roundTrips: string[] = [];
      for (let pass = 0; pass < 3; pass++) {
        const converted = await convertMdToDocx(markdown);
        expect(converted.warnings).toEqual([]);
        markdown = (await convertDocx(converted.docx)).markdown;
        roundTrips.push(markdown);
      }

      expect(roundTrips[1]).toBe(roundTrips[0]);
      expect(roundTrips[2]).toBe(roundTrips[0]);
      expect(roundTrips[0]).not.toContain('\n\n\n');
    }
  }, 30_000);

  it('sample.md reaches a fixpoint after one round-trip', async () => {
    const originalMd = readFileSync(join(repoRoot, 'sample.md'), 'utf-8');

    // RT1: md -> docx -> md
    const r1 = await convertMdToDocx(originalMd, { bibtex: sampleBib });
    expect(r1.warnings).toEqual([]);
    const m1 = await convertDocx(r1.docx);

    // RT1 output .bib should be identical to original (Layer 1: stored in custom props)
    expect(m1.bibtex).toBe(sampleBib);

    // RT2: md -> docx -> md (using RT1 output)
    const r2 = await convertMdToDocx(m1.markdown, { bibtex: m1.bibtex });
    expect(r2.warnings).toEqual([]);
    const m2 = await convertDocx(r2.docx);

    // Fixpoint: RT1 and RT2 should produce identical markdown
    expect(m2.markdown.trimEnd()).toBe(m1.markdown.trimEnd());

    // And the .bib file
    expect(m2.bibtex).toBe(m1.bibtex);
  }, 60_000);

  it('draft.md reaches a fixpoint after one round-trip (with bib)', async () => {
    const draftMd = readFileSync(join(repoRoot, 'test/fixtures/draft.md'), 'utf-8');

    // RT1: md -> docx -> md
    const r1 = await convertMdToDocx(draftMd, { bibtex: draftBib });
    expect(r1.warnings).toEqual([]);
    const m1 = await convertDocx(r1.docx);

    // RT1 output .bib should be identical to original (Layer 1: stored in custom props)
    expect(m1.bibtex).toBe(draftBib);

    // RT2: md -> docx -> md (using RT1 output)
    const r2 = await convertMdToDocx(m1.markdown, { bibtex: m1.bibtex });
    expect(r2.warnings).toEqual([]);
    const m2 = await convertDocx(r2.docx);

    // Fixpoint: RT1 and RT2 should produce identical markdown
    expect(m2.markdown.trimEnd()).toBe(m1.markdown.trimEnd());

    // Bib entries preserved through both round-trips
    expect(m2.bibtex).toBe(m1.bibtex);
  }, 60_000);

  it('draft.md reaches a fixpoint after one round-trip (without bib)', async () => {
    const draftMd = readFileSync(join(repoRoot, 'test/fixtures/draft.md'), 'utf-8');

    // RT1: md -> docx -> md (no bib file)
    const r1 = await convertMdToDocx(draftMd);
    // Without a .bib file, citation-key-not-found warnings are expected
    expect(r1.warnings.length).toBeGreaterThan(0);
    expect(r1.warnings.every((w: string) => w.includes('Citation key not found'))).toBe(true);
    const m1 = await convertDocx(r1.docx);

    // RT2: md -> docx -> md (using RT1 output, still no bib)
    const r2 = await convertMdToDocx(m1.markdown);
    expect(r2.warnings.length).toBeGreaterThan(0);
    expect(r2.warnings.every((w: string) => w.includes('Citation key not found'))).toBe(true);
    const m2 = await convertDocx(r2.docx);

    // Fixpoint: RT1 and RT2 should produce identical markdown
    expect(m2.markdown.trimEnd()).toBe(m1.markdown.trimEnd());
  }, 60_000);
});

describe('alerts integration: md -> docx -> md', () => {
  it('restores explicit callout-labels frontmatter values', async () => {
    for (const calloutLabels of [true, false]) {
      const md = [
        '---',
        'callout-labels: ' + calloutLabels,
        '---',
        '',
        '> [!NOTE]',
        '> Useful information.',
      ].join('\n');
      const { docx } = await convertMdToDocx(md);
      const rt = await convertDocx(docx);
      expect(rt.markdown).toContain('callout-labels: ' + calloutLabels);
      expect(rt.markdown).toContain('> [!NOTE]\n> Useful information.');
    }
  });

  it('preserves label-like body text when generated labels are disabled', async () => {
    const cases = [
      ['NOTE', 'Note: retain this text'],
      ['TIP', 'Tip: retain this text'],
      ['IMPORTANT', 'Important: retain this text'],
      ['WARNING', 'Warning: retain this text'],
      ['CAUTION', 'Caution: retain this text'],
      ['NOTE', '※ Note: retain this text'],
      ['TIP', '**Tip:** retain this text'],
    ] as const;

    for (const [type, body] of cases) {
      const md = [
        '---',
        'callout-labels: false',
        '---',
        '',
        '> [!' + type + ']',
        '> ' + body,
      ].join('\n');
      const { docx } = await convertMdToDocx(md);
      const rt = await convertDocx(docx);
      expect(rt.markdown).toContain('> [!' + type + ']\n> ' + body);
    }
  });

  it('round-trips mixed alert blocks with canonical markers', async () => {
    const md = [
      '# Alerts',
      '',
      '> [!NOTE]',
      '> Useful information.',
      '',
      '> [!TIP]',
      '> Helpful advice.',
      '',
      '> [!IMPORTANT]',
      '> Key info.',
      '',
      '> [!WARNING]',
      '> Urgent attention needed.',
      '',
      '> [!CAUTION]',
      '> Risks ahead.',
      '',
      'After alerts.',
    ].join('\n');

    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);

    const rt = await convertDocx(docx);
    expect(rt.markdown).toContain('> [!NOTE]\n> Useful information.');
    expect(rt.markdown).toContain('> [!TIP]\n> Helpful advice.');
    expect(rt.markdown).toContain('> [!IMPORTANT]\n> Key info.');
    expect(rt.markdown).toContain('> [!WARNING]\n> Urgent attention needed.');
    expect(rt.markdown).toContain('> [!CAUTION]\n> Risks ahead.');
    expect(rt.markdown).toContain('After alerts.');
    expect(rt.markdown).not.toContain('※ Note');
    expect(rt.markdown).not.toContain('◈ Tip');
    expect(rt.markdown).not.toContain('‼ Important');
    expect(rt.markdown).not.toContain('▲ Warning');
    expect(rt.markdown).not.toContain('⛒ Caution');
  });
  it('preserves two-line authored alert marker style', async () => {
    const md = [
      '> [!WARNING]',
      '> two-line warning body',
    ].join('\n');

    const { docx } = await convertMdToDocx(md);
    const rt = await convertDocx(docx);
    expect(rt.markdown).toBe(md + '\n');
  });

  it('preserves inline alert marker form on round-trip', async () => {
    const md = '> [!NOTE] inline note body';
    const { docx } = await convertMdToDocx(md);
    const rt = await convertDocx(docx);
    expect(rt.markdown).toBe('> [!NOTE] inline note body\n');
  });

  it('preserves separate-line alert marker form on round-trip', async () => {
    const md = '> [!NOTE]\n> separate note body';
    const { docx } = await convertMdToDocx(md);
    const rt = await convertDocx(docx);
    expect(rt.markdown).toBe('> [!NOTE]\n> separate note body\n');
  });

  it('round-trips multi-paragraph alert blocks and preserves only one marker per alert block', async () => {
    const md = [
      '> [!WARNING]',
      '> First paragraph.',
      '>',
      '> Second paragraph.',
      '',
      '> [!NOTE]',
      '> Single paragraph.',
    ].join('\n');

    const { docx } = await convertMdToDocx(md);
    const rt = await convertDocx(docx);

    const warningMarkerCount = (rt.markdown.match(/> \[!WARNING\]/g) || []).length;
    const noteMarkerCount = (rt.markdown.match(/> \[!NOTE\]/g) || []).length;
    expect(warningMarkerCount).toBe(1);
    expect(noteMarkerCount).toBe(1);
    expect(rt.markdown).toContain('First paragraph.');
    expect(rt.markdown).toContain('Second paragraph.');
  });
  it('does not merge alert body with immediately following non-blockquote paragraph', async () => {
    const md = [
      '> [!NOTE]',
      '> alpha alpha',
      'alpha alpha',
    ].join('\n');

    const { docx } = await convertMdToDocx(md);
    const rt = await convertDocx(docx);

    expect(rt.markdown).toBe([
      '> [!NOTE]',
      '> alpha alpha',
      'alpha alpha',
      '',
    ].join('\n'));
  });

  it('round-trips blockquotes.md fixture', async () => {
    const md = readFileSync(join(repoRoot, 'test/fixtures/blockquotes.md'), 'utf-8');
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    const rt = await convertDocx(docx);

    // All five alert types survived
    for (const type of ['NOTE', 'WARNING', 'IMPORTANT', 'TIP', 'CAUTION']) {
      expect(rt.markdown).toContain('[!' + type + ']');
    }
    // Plain blockquote preserved
    expect(rt.markdown).toContain('This is a blockquote.');
    // Content preserved
    expect(rt.markdown).toContain('This is a note.');
    expect(rt.markdown).toContain('This is a warning.');
    // Glyphs stripped on roundtrip
    for (const glyph of ['\u203B', '\u25C8', '\u203C', '\u25B2', '\u26D2']) {
      expect(rt.markdown).not.toContain(glyph);
    }
    // Headings preserved
    expect(rt.markdown).toContain('# Examples');
  });
});
