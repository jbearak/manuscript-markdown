import { describe, expect, it } from 'bun:test';
import { MAX_NAME_LENGTH, maskFrontmatter, parseFrontmatter, serializeFrontmatter } from './frontmatter';
import { scanOrientationDirectives } from './orientation-scan';

describe('callout-labels frontmatter', () => {
  it('parses explicit true and false values without applying a default', () => {
    expect(parseFrontmatter('---\ncallout-labels: true\n---\n').metadata.calloutLabels).toBe(true);
    expect(parseFrontmatter('---\ncallout-labels: false\n---\n').metadata.calloutLabels).toBe(false);
    expect(parseFrontmatter('---\ntitle: Test\n---\n').metadata.calloutLabels).toBeUndefined();
  });

  it('ignores values other than true and false', () => {
    for (const value of ['yes', '1', 'TRUE', 'maybe']) {
      const markdown = '---\ncallout-labels: ' + value + '\n---\n';
      expect(parseFrontmatter(markdown).metadata.calloutLabels).toBeUndefined();
    }
  });

  it('serializes explicit true and false values', () => {
    expect(serializeFrontmatter({ calloutLabels: true })).toContain('callout-labels: true');
    expect(serializeFrontmatter({ calloutLabels: false })).toContain('callout-labels: false');
  });

  // A .docx stores its frontmatter's field order, which import gives here,
  // and one naming __proto__ threw
  it('serializes a field order that names object properties', () => {
    expect(serializeFrontmatter({ title: 'T' }, ['__proto__', 'constructor', 'title'])).toContain('title: T');
  });
});

describe('parseFrontmatter', () => {
  it('reads quoted font settings by level and keeps commas inside a font name', () => {
    const text = [
      '---',
      'header-font: ["Times New Roman", \'Arial\']',
      'header-font-size: ["17", \'13\']',
      'header-font-style: ["italic", \'normal\']',
      'title-font: [\'Arial\', "Example, Display"]',
      'title-font-size: [\'18\', "16"]',
      'title-font-style: [\'normal\', "bold"]',
      '---',
    ].join('\n');
    const { metadata } = parseFrontmatter(text);
    expect(metadata).toEqual({
      headerFont: ['Times New Roman', 'Arial'], headerFontSize: [17, 13], headerFontStyle: ['italic', 'normal'],
      titleFont: ['Arial', 'Example, Display'], titleFontSize: [18, 16], titleFontStyle: ['normal', 'bold'],
    });
    expect(parseFrontmatter(serializeFrontmatter(metadata)).metadata).toEqual(metadata);
    const one = { headerFont: ['Example, Display'] };
    expect(parseFrontmatter(serializeFrontmatter(one)).metadata).toEqual(one);
  });

  it('reads sizes separated by spaces as their bracketed list', () => {
    const read = (lines: string[]) => parseFrontmatter(['---', ...lines, '---'].join('\n')).metadata;
    const spaced = read(['header-font-size: 14pt 12pt', 'title-font-size: 18 pt 16 pt']);
    expect(spaced).toEqual(read(['header-font-size: [14pt, 12pt]', 'title-font-size: [18, 16]']));
    expect(spaced).toEqual({ headerFontSize: [14, 12], titleFontSize: [18, 16] });
    expect(read(['header-font-size: 24, 20 16'])).toEqual({ headerFontSize: [24, 20, 16] });
    expect(read(['header-font-size: 14' + ' '.repeat(100_000) + 'pt 12pt'])).toEqual({ headerFontSize: [14, 12] });
    expect(read(['header-font-size: 14  pt 12pt # 10pt'])).toEqual({ headerFontSize: [14, 12] });
    for (const lines of [['header-font-size: [14, 12 ] # note'], ['header-font-size: 14, 12 # 10, 8'], ['header-font-size: [14, 12'],
      ['header-font-size:', '  - 14 # big', '  - 12'], ['header-font-size:', '  - "14 # x"', '  - 12'],
      ['header-font-size: [14, 12] # formerly [18, 16]'], ['header-font-size:', '  - 14 # big 20, 18', '  - 12']]) {
      expect(read(lines)).toEqual({ headerFontSize: [14, 12] });
    }
    // A font's name can have spaces in it, and a style isn't split there.
    expect(read(['header-font: Times New Roman'])).toEqual({ headerFont: ['Times New Roman'] });
    expect(read(['header-font-style: bold italic'])).toEqual({});
  });

  it('reads mixed line endings without changing the body or its offsets', () => {
    const head = '\uFEFF---\rtitle: Example\r\nbibliography: refs.bib\rauthor: Alice\n--- \r';
    const body = 'Study [@key].\r\nContinuing.\r';
    expect(parseFrontmatter(head + body)).toMatchObject({ metadata: { title: ['Example'], bibliography: 'refs.bib', author: 'Alice' }, body });
    expect(maskFrontmatter(head + body)).toBe(head.replace(/[^\r\n]/g, ' ') + body);
  });

  it.each([
    ['a rule', '---\n\nB.\n\n---\n\nC.'],
    ['a rule before spaces', '---\n  \nB.\n---\n\nC.'],
    ['a rule with CRLF line endings', '---\r\n\r\nB.\r\n---\r\n'],
    ['a rule with mixed line endings', '---\r\n \rB.\n---\n'],
  ])('reads --- before a blank line as %s, not frontmatter', (_, markdown) => {
    // As Pandoc does
    expect(parseFrontmatter(markdown)).toEqual({ metadata: {}, body: markdown, fieldOrder: [] });
  });

  it('reads a closing line with spaces after it', () => {
    expect(parseFrontmatter('---\ntitle: T\n--- \t\nB.')).toMatchObject({ metadata: { title: ['T'] }, body: 'B.' });
  });

  it('reads ---- as a rule, not frontmatter', () => {
    const markdown = '----\ntitle: T\n---\n\nC.';
    expect(parseFrontmatter(markdown)).toEqual({ metadata: {}, body: markdown, fieldOrder: [] });
  });

  it('reads frontmatter whose opening line ends in spaces', () => {
    expect(parseFrontmatter('---  \ntitle: T\n---\nB.')).toMatchObject({ metadata: { title: ['T'] }, body: 'B.' });
  });

  it('reads empty frontmatter', () => {
    expect(parseFrontmatter('---\n---\nB.').body).toBe('B.');
  });
});

describe('maskFrontmatter', () => {
  it('masks directive-like comments in YAML frontmatter while preserving body offsets', () => {
    const markdown = '---\nabstract: |\n  <!-- portrait -->\n---\n\nBody\n<!-- landscape -->';
    const masked = maskFrontmatter(markdown);

    expect(masked).toHaveLength(markdown.length);
    expect(masked.endsWith('Body\n<!-- landscape -->')).toBe(true);
    expect(scanOrientationDirectives(masked)).toEqual([
      expect.objectContaining({ kind: 'unclosed', directiveName: 'landscape' }),
    ]);
  });

  it('returns the original text when no frontmatter is present', () => {
    const markdown = 'Body\n<!-- landscape -->';
    expect(maskFrontmatter(markdown)).toBe(markdown);
  });
});

describe('styles: from an untrusted file', () => {
  it('reads a style named __proto__ without writing to Object.prototype', () => {
    const md = '---\nstyles:\n  __proto__:\n    font: Evil\n    font-size: 99\n---\n\nBody\n';
    const { metadata } = parseFrontmatter(md);
    expect(({} as Record<string, unknown>).font).toBeUndefined();
    expect(({} as Record<string, unknown>).fontSize).toBeUndefined();
    expect(Object.hasOwn(metadata.styles!, '__proto__')).toBe(true);
    expect(metadata.styles!['__proto__'].font).toBe('Evil');
  });
});

describe('names written at each use', () => {
  it('ignores a font name, a caption word or delimiter longer than MAX_NAME_LENGTH, as each is written at each use', () => {
    const ok = 'N'.repeat(MAX_NAME_LENGTH);
    const long = ok + 'N';
    const yaml = (v: string) => '---\nfont: ' + v + '\ncode-font: ' + v + '\ntable-font: ' + v + '\ndiagram-font: ' + v
      + '\nheader-font: [A, ' + v + ']\ntitle-font: [' + v + ']\ncrossref:\n  fig-title: ' + v + '\n  tbl-title: ' + v + '\n  title-delim: ' + v
      + '\nstyles:\n  Note:\n    font: ' + v + '\n---\n';
    const kept = parseFrontmatter(yaml(ok)).metadata;
    expect([kept.font, kept.codeFont, kept.tableFont, kept.diagramFont, kept.headerFont?.[1], kept.titleFont?.[0], kept.crossref?.figTitle, kept.crossref?.tblTitle, kept.crossref?.titleDelim, kept.styles?.Note?.font])
      .toEqual(Array(10).fill(ok));
    const dropped = parseFrontmatter(yaml(long)).metadata;
    expect([dropped.font, dropped.codeFont, dropped.tableFont, dropped.diagramFont, dropped.headerFont, dropped.titleFont, dropped.crossref, dropped.styles?.Note?.font])
      .toEqual(Array(8).fill(undefined));
  });
});
