import { describe, test, expect, spyOn } from 'bun:test';
import JSZip from 'jszip';
import { parseFrontmatter, serializeFrontmatter } from './frontmatter';
import {
  createCiteprocEngine,
  renderCitationText,
  renderBibliography,
  generateCitation,
  generateBibliographyXml,
  buildItemData,
} from './md-to-docx-citations';
import {
  loadStyle,
  loadLocale,
  isCslAvailable,
  registerBundledCslAssets,
  BUNDLED_STYLES,
} from './csl-loader';
import {
  zoteroStyleShortName,
  zoteroStyleFullId,
} from './converter';
import { parseBibtex } from './bibtex-parser';
import { convertMdToDocx } from '../test/paper';
import { convertDocx } from './converter';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'fs';
import { styleMacroExpansion } from './citation-engine';
import * as cslLoader from './csl-loader';
import { join } from 'path';
import { tmpdir } from 'os';

function decodeXmlEntities(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// Sample BibTeX for testing
const SAMPLE_BIBTEX = `
@article{smith2020effects,
  author = {Smith, Alice},
  title = {{Effects of climate on agriculture}},
  journal = {Journal of Testing},
  volume = {10},
  pages = {1-15},
  year = {2020},
  doi = {10.1234/test.2020.001},
  zotero-key = {AAAA1111},
  zotero-uri = {http://zotero.org/users/0/items/AAAA1111},
}

@article{jones2019urban,
  author = {Jones, Bob and Lee, Carol},
  title = {{Urban planning and public health}},
  journal = {Review of Studies},
  volume = {5},
  pages = {100-120},
  year = {2019},
  doi = {10.1234/test.2019.002},
  zotero-key = {BBBB2222},
  zotero-uri = {http://zotero.org/users/0/items/BBBB2222},
}

@article{davis2021advances,
  author = {Davis, Eve},
  title = {{Advances in renewable energy systems}},
  journal = {Energy Research Letters},
  volume = {3},
  pages = {45-60},
  year = {2021},
  doi = {10.1234/test.2021.003},
  zotero-key = {CCCC3333},
  zotero-uri = {http://zotero.org/users/0/items/CCCC3333},
}
`;

// ============================================================================
// Frontmatter tests
// ============================================================================

describe('parseFrontmatter', () => {
  test('parses CSL, locale, and zotero-notes fields', () => {
    const input = '---\ncsl: apa\nlocale: en-US\nzotero-notes: footnotes\n---\nBody text here.';
    const { metadata, body } = parseFrontmatter(input);
    expect(metadata.csl).toBe('apa');
    expect(metadata.locale).toBe('en-US');
    expect(metadata.zoteroNotes).toBe('footnotes');
    expect(body).toBe('Body text here.');
  });

  test('parses legacy numeric zotero-notes values', () => {
    expect(parseFrontmatter('---\nzotero-notes: 0\n---\n').metadata.zoteroNotes).toBe('in-text');
    expect(parseFrontmatter('---\nzotero-notes: 1\n---\n').metadata.zoteroNotes).toBe('footnotes');
    expect(parseFrontmatter('---\nzotero-notes: 2\n---\n').metadata.zoteroNotes).toBe('endnotes');
  });

  test('handles missing frontmatter', () => {
    const input = 'Just some plain markdown.';
    const { metadata, body } = parseFrontmatter(input);
    expect(metadata.csl).toBeUndefined();
    expect(body).toBe('Just some plain markdown.');
  });

  test('handles frontmatter with only CSL', () => {
    const input = '---\ncsl: chicago-author-date\n---\nParagraph.';
    const { metadata, body } = parseFrontmatter(input);
    expect(metadata.csl).toBe('chicago-author-date');
    expect(metadata.locale).toBeUndefined();
    expect(metadata.zoteroNotes).toBeUndefined();
    expect(body).toBe('Paragraph.');
  });

  test('handles quoted values', () => {
    const input = '---\ncsl: "apa"\nlocale: \'en-GB\'\n---\nText.';
    const { metadata } = parseFrontmatter(input);
    expect(metadata.csl).toBe('apa');
    expect(metadata.locale).toBe('en-GB');
  });

  test('handles unclosed frontmatter (no end delimiter)', () => {
    const input = '---\ncsl: apa\nSome text without closing delimiter';
    const { metadata, body } = parseFrontmatter(input);
    expect(metadata.csl).toBeUndefined();
    expect(body).toBe(input);
  });
});

describe('serializeFrontmatter', () => {
  test('serializes all fields', () => {
    const result = serializeFrontmatter({ csl: 'apa', locale: 'en-US', zoteroNotes: 'footnotes' });
    expect(result).toBe('---\ncsl: apa\nlocale: en-US\nzotero-notes: footnotes\n---\n');
  });

  test('returns empty string for empty metadata', () => {
    expect(serializeFrontmatter({})).toBe('');
  });

  test('omits undefined fields', () => {
    const result = serializeFrontmatter({ csl: 'ieee' });
    expect(result).toBe('---\ncsl: ieee\n---\n');
    expect(result).not.toContain('locale');
    expect(result).not.toContain('zotero-notes');
  });

  test('does not emit duplicate when fieldOrder has canonical before alias', () => {
    const result = serializeFrontmatter(
      { zoteroNotes: 'endnotes' },
      ['zotero-notes', 'note-type'],
    );
    expect(result).toBe('---\nzotero-notes: endnotes\n---\n');
    // Should appear exactly once
    expect(result.match(/zotero-notes/g)?.length).toBe(1);
  });
});

// ============================================================================
// CSL Loader tests
// ============================================================================

describe('CSL Loader', () => {
  test('loads all bundled styles', () => {
    for (const name of BUNDLED_STYLES) {
      const xml = loadStyle(name);
      expect(xml).toContain('<style');
      expect(xml).toContain('</style>');
    }
  });

  test('loads both NLM variants through public aliases with upstream metadata intact', () => {
    expect(BUNDLED_STYLES).toContain('nlm');
    expect(BUNDLED_STYLES).toContain('nlm-brackets');

    const standardXml = loadStyle('nlm');
    expect(standardXml).toContain('<title>NLM/Vancouver: Citing Medicine 2nd edition (citation-sequence)</title>');
    expect(standardXml).toContain('<id>http://www.zotero.org/styles/nlm-citation-sequence</id>');
    expect(standardXml).toContain('http://creativecommons.org/licenses/by-sa/3.0/');
    expect(standardXml).toContain('<layout delimiter="," prefix="(" suffix=")">');

    const bracketsXml = loadStyle('nlm-brackets');
    expect(bracketsXml).toContain('<title>NLM/Vancouver: Citing Medicine 2nd edition (citation-sequence, brackets)</title>');
    expect(bracketsXml).toContain('<id>http://www.zotero.org/styles/nlm-citation-sequence-brackets</id>');
    expect(bracketsXml).toContain('http://creativecommons.org/licenses/by-sa/3.0/');
    expect(bracketsXml).toContain('<layout delimiter="," prefix="[" suffix="]">');
  });

  test('loads styles and locales from registered native assets', () => {
    const styleXml = '<?xml version="1.0"?><style xmlns="http://purl.org/net/xbiblio/csl"></style>';
    const localeXml = '<?xml version="1.0"?><locale xmlns="http://purl.org/net/xbiblio/csl"></locale>';
    registerBundledCslAssets({
      styles: new Map([['embedded-test', styleXml]]),
      locales: new Map([['zz-ZZ', localeXml]]),
    });
    try {
      expect(isCslAvailable('embedded-test')).toBe(true);
      expect(loadStyle('embedded-test')).toBe(styleXml);
      expect(loadLocale('zz-ZZ')).toBe(localeXml);
    } finally {
      registerBundledCslAssets(undefined);
    }
  });

  test('loads en-US locale', () => {
    const xml = loadLocale('en-US');
    expect(xml).toContain('<locale');
  });

  test('falls back to en-US for unknown locales', () => {
    const xml = loadLocale('xx-XX');
    expect(xml).toContain('<locale');
  });

  test('throws for unknown style names', () => {
    expect(() => loadStyle('nonexistent-style-xyz')).toThrow();
  });
});

// ============================================================================
// Zotero style name helpers
// ============================================================================

describe('Zotero style name helpers', () => {
  test('zoteroStyleShortName strips prefix', () => {
    expect(zoteroStyleShortName('http://www.zotero.org/styles/apa')).toBe('apa');
    expect(zoteroStyleShortName('http://www.zotero.org/styles/chicago-author-date')).toBe('chicago-author-date');
  });

  test('zoteroStyleShortName passes through non-Zotero IDs', () => {
    expect(zoteroStyleShortName('custom-style')).toBe('custom-style');
  });

  test('zoteroStyleFullId adds prefix', () => {
    expect(zoteroStyleFullId('apa')).toBe('http://www.zotero.org/styles/apa');
  });

  test('zoteroStyleFullId passes through full URLs', () => {
    expect(zoteroStyleFullId('http://www.zotero.org/styles/apa')).toBe('http://www.zotero.org/styles/apa');
  });

  test('maps both NLM public aliases to and from canonical Zotero IDs', () => {
    const standard = 'http://www.zotero.org/styles/nlm-citation-sequence';
    const brackets = 'http://www.zotero.org/styles/nlm-citation-sequence-brackets';
    expect(zoteroStyleFullId('nlm')).toBe(standard);
    expect(zoteroStyleShortName(standard)).toBe('nlm');
    expect(zoteroStyleFullId('nlm-brackets')).toBe(brackets);
    expect(zoteroStyleShortName(brackets)).toBe('nlm-brackets');
  });

  test('keeps Vancouver separate from the NLM alias', () => {
    expect(zoteroStyleFullId('vancouver')).toBe('http://www.zotero.org/styles/vancouver');
    expect(zoteroStyleShortName('http://www.zotero.org/styles/vancouver')).toBe('vancouver');
  });
});

// ============================================================================
// Citeproc engine tests
// ============================================================================

describe('createCiteprocEngine', () => {
  test('creates engine with APA style', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');
    expect(engine).toBeDefined();
  });

  test('creates engine with Chicago author-date style', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'chicago-author-date');
    expect(engine).toBeDefined();
  });

  test('returns undefined for nonexistent style', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'nonexistent-xyz');
    expect(engine).toBeUndefined();
  });
});

describe('renderCitationText', () => {
  test('renders APA-style citation', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');
    expect(engine).toBeDefined();

    const text = renderCitationText(engine, ['smith2020effects']);
    expect(text).toBeDefined();
    expect(text).toContain('Smith');
    expect(text).toContain('2020');
  });

  test('renders grouped citation', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');

    const text = renderCitationText(engine, ['smith2020effects', 'jones2019urban']);
    expect(text).toBeDefined();
    expect(text).toContain('Smith');
    expect(text).toContain('Jones');
  });

  test('renders citation with locator', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');

    const modifiers = [{ locator: 'p. 15' }];
    const text = renderCitationText(engine, ['smith2020effects'], modifiers);
    expect(text).toBeDefined();
    expect(text).toContain('15');
  });

  test('keeps a prefixed cluster in written order even when the style sorts', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');
    const keys = ['smith2020effects', 'jones2019urban'];

    const prefixed = renderCitationText(engine, keys, [{ prefix: 'e.g.,' }, {}]);
    expect(prefixed).toBe('(e.g., Smith, 2020; Jones &#38; Lee, 2019)');
    // The engine's own sort is restored for later clusters.
    expect(renderCitationText(engine, keys)).toBe('(Jones &#38; Lee, 2019; Smith, 2020)');
  });

  test('renders IEEE-style numeric citation', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'ieee');
    engine.updateItems([...entries.keys()]);

    const text = renderCitationText(engine, ['smith2020effects']);
    expect(text).toBeDefined();
    // IEEE uses [1] style numeric citations
    expect(text).toMatch(/\[?\d+\]?/);
  });

  test('renders the standard and bracketed NLM citation-sequence variants', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const standard = createCiteprocEngine(entries, 'nlm');
    const brackets = createCiteprocEngine(entries, 'nlm-brackets');
    standard.updateItems(['jones2019urban', 'smith2020effects']);
    brackets.updateItems(['jones2019urban', 'smith2020effects']);

    expect(renderCitationText(standard, ['jones2019urban'])).toBe('(1)');
    expect(renderCitationText(standard, ['smith2020effects'])).toBe('(2)');
    expect(renderCitationText(brackets, ['jones2019urban'])).toBe('[1]');
    expect(renderCitationText(brackets, ['smith2020effects'])).toBe('[2]');
    expect(renderCitationText(brackets, ['jones2019urban', 'smith2020effects'])).toBe('[1,2]');
  });

  test('keeps Vancouver parenthesized numeric citations', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'vancouver');
    engine.updateItems(['smith2020effects']);

    expect(renderCitationText(engine, ['smith2020effects'])).toBe('(1)');
  });
});

describe('renderBibliography', () => {
  test('renders bibliography for APA', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');
    expect(engine).toBeDefined();

    // Register items and process citations before bibliography works
    engine.updateItems(['smith2020effects', 'jones2019urban', 'davis2021advances']);
    renderCitationText(engine, ['smith2020effects', 'jones2019urban', 'davis2021advances']);

    const bib = renderBibliography(engine);
    expect(bib).toBeDefined();
    expect(bib!.entries.length).toBeGreaterThan(0);
    // Should contain author names
    expect(bib!.entries.join('')).toContain('Smith');
  });
});

// ============================================================================
// generateCitation with citeproc engine
// ============================================================================

describe('what citeproc 2.5.0 would get wrong', () => {
  const text = (html: string | undefined) => html?.replace(/<[^>]+>/g, '').trim();
  const book = (key: string, fields: string) => '@book{' + key + ', author = {Smith, Ann}, title = {Births}, publisher = {Springer}, year = {2001}, ' + fields + '}\n';

  test('a volume is written as one, but before a page', () => {
    const engine = createCiteprocEngine(parseBibtex(book('a', 'volume = {4}')), 'chicago-notes-bibliography')!;
    engine.updateItems(['a']);
    expect(text(renderCitationText(engine, ['a']))).toBe('Ann Smith, Births, vol. 4 (Springer, 2001).');
    expect(text(renderCitationText(engine, ['a'], [{ locator: 'p. 5' }]))).toBe('Ann Smith, Births (Springer, 2001), 4:5.');
    expect(renderBibliography(engine)!.entries.map(text)).toEqual(['Smith, Ann. Births. Vol. 4. Springer, 2001.']);
  });

  test.each([
    ['10.1002/a:3<1::B>2', '10.1002/a:3%3C1::B%3E2'],
    ['10.1002/a:3%3C1::B%3E2', '10.1002/a:3%3C1::B%3E2'],
    ['10.1002/a%3c1>50%', '10.1002/a%3c1%3E50%25'],
  ])('the DOI %s is encoded once in a link, and as written elsewhere', (doi, encoded) => {
    const entries = parseBibtex(book('a', 'doi = {' + doi + '}'));
    const shown = (style: string) => {
      const engine = createCiteprocEngine(entries, style)!;
      engine.updateItems(['a']);
      return text(renderBibliography(engine)!.entries[0]);
    };
    expect(shown('apa')).toEndWith('https://doi.org/' + encoded);
    expect(shown('american-medical-association')).toEndWith('doi:' + doi.replace('<', '&#60;').replace('>', '&#62;'));
    expect(buildItemData(entries.get('a')!).DOI).toBe(doi);
  });
});

describe('a DOI, however the .bib file writes it', () => {
  const bibliography = (doi: string) => '@book{a, author = {Smith, Ann}, title = {Births}, publisher = {Springer}, year = {2001}, doi = {' + doi + '}}\n';

  test.each([
    ['https://doi.org/10.1000/Abc_d', '10.1000/Abc_d'],
    ['http://dx.doi.org/10.1000/Abc_d', '10.1000/Abc_d'],
    ['doi:10.1000/Abc_d', '10.1000/Abc_d'],
    ['DOI: https://doi.org/10.1000/Abc_d', '10.1000/Abc_d'],
    ['{10.1000/Abc_d}', '10.1000/Abc_d'],
    // A link's query and fragment aren't the DOI's
    ['https://doi.org/10.1000/Abc_d?utm_source=x#page=2', '10.1000/Abc_d'],
    ['https://doi.org/10.1000/Abc_d#page=2', '10.1000/Abc_d'],
    // But a # that ends an old Wiley DOI is, as Crossref writes its link
    ['http://dx.doi.org/10.1002/(SICI)1521-3951(199911)216:1%3C135::AID-PSSB135%3E3.0.CO;2-#', '10.1002/(SICI)1521-3951(199911)216:1%3C135::AID-PSSB135%3E3.0.CO;2-#'],
    ['10.1002/(SICI)1521-3951(199911)216:1%3C135::AID-PSSB135%3E3.0.CO;2-\\#', '10.1002/(SICI)1521-3951(199911)216:1%3C135::AID-PSSB135%3E3.0.CO;2-#'],
    // DBLP's and Mendeley's exports
    ['10.1007/978-3\\_4', '10.1007/978-3_4'],
    ['10.1007/978-3{\\_}4', '10.1007/978-3_4'],
    ['https://doi.org/10.1007/978-3\\_4', '10.1007/978-3_4'],
    // No DOI, so as written
    ['n/a', 'n/a'],
    ['https://example.org/10.1000/a', 'https://example.org/10.1000/a'],
  ])('%s is shown, and kept in Word, as %s', async (written, doi) => {
    const entries = parseBibtex(bibliography(written));
    for (const [style, before] of [['apa', 'https://doi.org/'], ['american-medical-association', 'doi:']]) {
      const engine = createCiteprocEngine(entries, style)!;
      engine.updateItems(['a']);
      expect(renderBibliography(engine)!.entries[0].replace(/<[^>]+>/g, '').trim()).toEndWith(' ' + before + (style === 'apa' ? doi.replace('#', '%23') : doi));
    }
    expect(buildItemData(entries.get('a')!).DOI).toBe(doi);
  });

  test('import writes the DOI alone where the Word document has no .bib file stored', async () => {
    const { docx } = await convertMdToDocx('---\ncsl: apa\n---\n\nText [@a].\n', { bibtex: bibliography('https://doi.org/10.1007/978-3\\_4') });
    expect((await convertDocx(docx)).bibtex).toContain('doi = {https://doi.org/10.1007/978-3\\_4}');
    const zip = await JSZip.loadAsync(docx);
    zip.remove('docProps/custom.xml');
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).bibtex).toContain('doi = {10.1007/978-3_4}');
  });
});

describe('a URL, however the .bib file writes it', () => {
  const bibliography = (url: string) => '@book{a, author = {Smith, Ann}, title = {Births}, publisher = {Springer}, year = {2001}, url = {' + url + '}}\n';

  test.each([
    ['https://e.org/a\\_b?c=1\\&d=50\\%25\\#e', 'https://e.org/a_b?c=1&d=50%25#e'],
    ['https://e.org/a{\\_}b', 'https://e.org/a_b'],
    ['\\url{https://e.org/a_b}', 'https://e.org/a_b'],
    ['{\\url{https://e.org/a\\_b}}', 'https://e.org/a_b'],
    ['https://e.org/\\~{}a/\\~b/{~}c/{\\~{}}d', 'https://e.org/~a/~b/~c/~d'],
    ['\\url{https://e.org/\\^GSPC/\\^{}a/{\\^}b}', 'https://e.org/^GSPC/^a/^b'],
    // As written: a URL's own braces and percent signs, and two \url commands
    ['https://e.org/a_b?id={23}&c=%7B', 'https://e.org/a_b?id={23}&c=%7B'],
    ['\\url{https://e.org/a} \\url{https://e.org/b}', '\\url{https://e.org/a} \\url{https://e.org/b}'],
  ])('%s is shown, and kept in Word, as %s', async (written, url) => {
    const entries = parseBibtex(bibliography(written));
    const engine = createCiteprocEngine(entries, 'apa')!;
    engine.updateItems(['a']);
    expect(renderBibliography(engine)!.entries[0].replace(/<[^>]+>/g, '').trim()).toEndWith(' ' + url.replace(/&/g, '&#38;'));
    expect(buildItemData(entries.get('a')!).URL).toBe(url);
  });

  test('import writes the URL alone where the Word document has no .bib file stored', async () => {
    const { docx } = await convertMdToDocx('---\ncsl: apa\n---\n\nText [@a].\n', { bibtex: bibliography('\\url{https://e.org/a\\_b}') });
    expect((await convertDocx(docx)).bibtex).toContain('url = {\\url{https://e.org/a\\_b}}');
    const zip = await JSZip.loadAsync(docx);
    zip.remove('docProps/custom.xml');
    expect((await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).bibtex).toContain('url = {https://e.org/a_b}');
  });
});

describe('generateCitation with citeproc', () => {
  test('uses citeproc-rendered text in field code', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');

    const run = {
      keys: ['smith2020effects'],
      text: 'smith2020effects',
    };

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const result = generateCitation(run, entries, engine, usedIds, itemIdMap);
    expect(result.xml).toContain('ZOTERO_ITEM');
    expect(result.xml).toContain('Smith');
    expect(result.xml).toContain('2020');
  });

  test('falls back to plain text when no engine', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);

    const run = {
      keys: ['smith2020effects'],
      text: 'smith2020effects',
    };

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);
    expect(result.xml).toContain('ZOTERO_ITEM');
    expect(result.xml).toContain('Smith');
  });
});

// ============================================================================
// Bibliography XML generation
// ============================================================================

describe('generateBibliographyXml', () => {
  test('generates ZOTERO_BIBL field code', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');
    renderCitationText(engine, ['smith2020effects']);

    const xml = generateBibliographyXml(engine);
    expect(xml).toContain('ZOTERO_BIBL');
    expect(xml).toContain('CSL_BIBLIOGRAPHY');
    expect(xml).toContain('fldCharType="begin"');
    expect(xml).toContain('fldCharType="end"');
  });

  test('includes bibliography entries', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');
    engine.updateItems(['smith2020effects', 'jones2019urban']);
    renderCitationText(engine, ['smith2020effects', 'jones2019urban']);

    const xml = generateBibliographyXml(engine);
    expect(xml).toContain('Smith');
  });

  test('preserves uncited/omitted/custom arrays', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const engine = createCiteprocEngine(entries, 'apa');
    renderCitationText(engine, ['smith2020effects']);

    const biblData = { uncited: [['http://example.com']], omitted: [], custom: [] };
    const xml = generateBibliographyXml(engine, biblData);
    expect(xml).toContain('http://example.com');
  });
});

// ============================================================================
// MD→DOCX roundtrip with CSL style
// ============================================================================

describe('MD→DOCX with CSL frontmatter', () => {
  test('generates DOCX with Zotero field codes using APA style', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text [@smith2020effects].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });
    expect(result.docx).toBeDefined();
    expect(result.warnings.length).toBe(0);
  });

  test('generated DOCX contains custom.xml with ZOTERO_PREF', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text [@smith2020effects].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const customXml = await zip.file('docProps/custom.xml')?.async('string');
    expect(customXml).toBeDefined();
    expect(customXml).toContain('ZOTERO_PREF_1');
    expect(customXml).toContain('http://www.zotero.org/styles/apa');
  });

  test('generated DOCX contains ZOTERO_BIBL field', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text [@smith2020effects].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string');
    expect(docXml).toContain('ZOTERO_BIBL');
  });

  test('content types includes custom properties', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text [@smith2020effects].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const ctXml = await zip.file('[Content_Types].xml')?.async('string');
    expect(ctXml).toContain('custom-properties');
  });

  test('rels includes custom properties relationship', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text [@smith2020effects].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const relsXml = await zip.file('_rels/.rels')?.async('string');
    expect(relsXml).toContain('custom-properties');
    expect(relsXml).toContain('docProps/custom.xml');
  });
});

describe('MD→DOCX without CSL frontmatter', () => {
  test('preserves explicit Zotero bibliography metadata without live citations', async () => {
    const result = await convertMdToDocx('Plain text', {
      bibtex: SAMPLE_BIBTEX,
      zoteroBiblData: { uncited: [['http://example.com/uncited-item']] },
    });
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')!.async('string');
    expect(docXml).toContain('ZOTERO_BIBL');
    expect(docXml).toContain('http://example.com/uncited-item');
  });

  test.each(['', '---\ncsl: apa\n---\n\n'])('does not append an empty bibliography without live citations: %j', async (frontmatter) => {
    for (const body of ['Plain text', '{--[@smith2020effects]--}']) {
      const result = await convertMdToDocx(frontmatter + body, { bibtex: SAMPLE_BIBTEX });
      const JSZip = (await import('jszip')).default;
      const zip = await JSZip.loadAsync(result.docx);
      const docXml = await zip.file('word/document.xml')!.async('string');
      expect(docXml).not.toContain('ZOTERO_BIBL');
      expect(docXml.match(/<w:p(?:\s|>)/g)).toHaveLength(1);
    }
  });

  test('generates custom.xml with bib key order even without CSL', async () => {
    const md = 'Some text [@smith2020effects].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const customXml = await zip.file('docProps/custom.xml')?.async('string');
    expect(customXml).toContain('MANUSCRIPT_BIB_KEY_ORDER');
  });

  test('generates ZOTERO_BIBL with the default style when no CSL specified', async () => {
    const md = 'Some text [@smith2020effects].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string');
    expect(docXml).toContain('ZOTERO_BIBL');
  });
});

// ============================================================================
// DOCX→MD roundtrip: prefs extraction and bibliography skip
// ============================================================================

describe('DOCX→MD→DOCX roundtrip', () => {
  test('roundtrip preserves CSL style in frontmatter', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text [@smith2020effects].\n';
    const docxResult = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const mdResult = await convertDocx(docxResult.docx);
    expect(mdResult.markdown).toContain('csl: apa');
    expect(mdResult.zoteroPrefs).toBeDefined();
    expect(mdResult.zoteroPrefs?.styleId).toContain('apa');
  });

  describe('keeps the frontmatter as written, with a .bib file or without', () => {
    const roundTrip = async (md: string, bibtex?: string) => (await convertDocx((await convertMdToDocx(md, { bibtex })).docx)).markdown;

    test.each([
      ['no frontmatter and no citations', 'Some text.\n'],
      ['citations but no csl', 'Some text [@smith2020effects].\n'],
      ['a csl but no citations', '---\ncsl: chicago-author-date\n---\n\nSome text.\n'],
      ['a csl and citations', '---\ncsl: chicago-author-date\n---\n\nSome text [@smith2020effects].\n'],
      ['a locale alone', '---\nlocale: fr-FR\n---\n\nSome text.\n'],
      ['a locale and citations', '---\nlocale: fr-FR\n---\n\nSome text [@smith2020effects].\n'],
      ['zotero-notes alone', '---\nzotero-notes: footnotes\n---\n\nSome text.\n'],
      ['zotero-notes and citations', '---\nzotero-notes: footnotes\n---\n\nSome text [@smith2020effects].\n'],
      ['Zotero\'s default locale and note type', '---\nlocale: en-US\nzotero-notes: in-text\n---\n\nSome text [@smith2020effects].\n'],
      ['a csl with Zotero\'s default locale and note type', '---\ncsl: apa\nlocale: en-US\nzotero-notes: in-text\n---\n\nSome text [@smith2020effects].\n'],
      ['a title and citations', '---\ntitle: A\n---\n\nSome text [@smith2020effects].\n'],
    ])('with %s', async (_name, md) => {
      for (const bibtex of [SAMPLE_BIBTEX, undefined]) {
        // Without a .bib, a citation comes back with the note of its missing data
        if (!bibtex && md.includes('[@')) continue;
        const once = await roundTrip(md, bibtex);
        expect(once).toBe(md);
        expect(await roundTrip(once, bibtex)).toBe(md);
      }
    });

    test('but takes the style, locale and note type Zotero\'s preferences in Word have', async () => {
      const JSZip = (await import('jszip')).default;
      for (const md of ['Some text [@smith2020effects].\n', '---\nlocale: fr-FR\nzotero-notes: footnotes\n---\n\nSome text [@smith2020effects].\n']) {
        const zip = await JSZip.loadAsync((await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX })).docx);
        const custom = await zip.file('docProps/custom.xml')!.async('string');
        // As Zotero's Document Preferences write them
        const changed = custom.replace('styles/apa', 'styles/chicago-author-date').replace(/"locale":"[^"]*"/, '"locale":"de-DE"').replace(/"noteType":\d/, '"noteType":2');
        expect(changed).not.toBe(custom);
        zip.file('docProps/custom.xml', changed);
        const result = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
        expect(parseFrontmatter(result.markdown).metadata).toMatchObject({ csl: 'chicago-author-date', locale: 'de-DE', zoteroNotes: 'endnotes' });
      }
    });
  });

  test('roundtrip preserves citation prefixes', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text [e.g., @smith2020effects; see also @jones2019urban, p. 4].\n';
    const docxResult = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docxResult.docx);
    const docXml = await zip.file('word/document.xml')!.async('string');
    expect(docXml).toContain('e.g., Smith, 2020; see also Jones &amp; Lee, 2019, p. 4');

    const mdResult = await convertDocx(docxResult.docx);
    expect(mdResult.markdown).toContain('[e.g., @smith2020effects; see also @jones2019urban, p. 4]');
  });

  test('roundtrip keeps a prefix with Markdown-like characters as the same Zotero prefix', async () => {
    const extractPrefix = async (docx: Uint8Array) => {
      const JSZip = (await import('jszip')).default;
      const docXml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
      const json = docXml.match(/CSL_CITATION (.+?) <\/w:instrText>/)![1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      return JSON.parse(json).citationItems[0].prefix;
    };
    const md = '---\ncsl: apa\n---\n\nSome text [for n = 10, see \\*also\\* https://example.com/a\\_b%20c @smith2020effects].\n';
    const prefix = 'for n = 10, see *also* https://example.com/a_b%20c';
    const first = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });
    expect(await extractPrefix(first.docx)).toBe(prefix);

    const mdResult = await convertDocx(first.docx);
    expect(mdResult.markdown).toContain('[for n = 10, see \\*also\\* https://example.com/a\\_b%20c @smith2020effects]');
    const second = await convertMdToDocx(mdResult.markdown, { bibtex: SAMPLE_BIBTEX });
    expect(await extractPrefix(second.docx)).toBe(prefix);
  });

  test('ZOTERO_BIBL content is not in markdown output', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text [@smith2020effects].\n';
    const docxResult = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const mdResult = await convertDocx(docxResult.docx);
    // The bibliography rendered text should not appear in the markdown
    // (it's inside a ZOTERO_BIBL field that we skip)
    // The markdown should contain the citation but not the bibliography text
    expect(mdResult.markdown).toMatch(/@smith2020effects/);
    // Should not contain "Sources" heading either
    expect(mdResult.markdown).not.toMatch(/^#+\s*Sources/m);
  });

  test('bibliography does not add trailing blank lines on round-trip', async () => {
    const md = '---\ncsl: apa\n---\n\nHello [@smith2020effects].\n\n<!-- end -->';
    const docxResult = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const mdResult = await convertDocx(docxResult.docx);
    // Should end with exactly one trailing newline (POSIX), not two
    expect(mdResult.markdown).toMatch(/<!-- end -->\n$/);
    expect(mdResult.markdown).not.toMatch(/<!-- end -->\n\n$/);
  });
});

// ============================================================================
// buildItemData
// ============================================================================

describe('buildItemData', () => {
  test('builds CSL-JSON from BibTeX entry', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
    const entry = entries.get('smith2020effects')!;
    const itemData = buildItemData(entry);

    expect(itemData.type).toBe('article-journal');
    expect(itemData.title).toContain('Effects of climate on agriculture');
    expect(itemData.author).toEqual([{ family: 'Smith', given: 'Alice' }]);
    expect(itemData.issued).toEqual({ 'date-parts': [[2020]] });
    expect(itemData['container-title']).toBe('Journal of Testing');
    expect(itemData.volume).toBe('10');
    expect(itemData.page).toBe('1-15');
    expect(itemData.DOI).toBe('10.1234/test.2020.001');
  });
});

// ============================================================================
// CSL file path resolution (relative, absolute, bundled)
// ============================================================================

describe('CSL file path resolution', () => {
  const apaCslPath = join(__dirname, 'csl-styles', 'apa.csl');
  const apaCslContent = readFileSync(apaCslPath, 'utf-8');

  test('resolves a relative .csl path via sourceDir', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'csl-test-'));
    try {
      writeFileSync(join(tmpDir, 'my-style.csl'), apaCslContent);
      const md = '---\ncsl: my-style.csl\n---\n\nText [@smith2020effects].\n';
      const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX, sourceDir: tmpDir });
      expect(result.warnings.length).toBe(0);
      expect(result.docx).toBeDefined();
    } finally {
      rmSync(tmpDir, { recursive: true });
    }
  });

  test('resolves an absolute .csl path', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'csl-test-'));
    try {
      const absPath = join(tmpDir, 'abs-style.csl');
      writeFileSync(absPath, apaCslContent);
      const md = `---\ncsl: ${absPath}\n---\n\nText [@smith2020effects].\n`;
      const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });
      expect(result.warnings.length).toBe(0);
      expect(result.docx).toBeDefined();
    } finally {
      rmSync(tmpDir, { recursive: true });
    }
  });

  test('a missing .csl file suggests the short name for a repository style', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'csl-test-'));
    try {
      const md = '---\ncsl: nonexistent.csl\n---\n\nText [@smith2020effects].\n';
      const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX, sourceDir: tmpDir });
      expect(result.warnings[0]).toContain('CSL file "nonexistent.csl" not found');
      expect(result.warnings[0]).toContain('"csl: nonexistent"');
    } finally {
      rmSync(tmpDir, { recursive: true });
    }
  });

  test('warns when relative .csl path has no sourceDir', async () => {
    const md = '---\ncsl: some-style.csl\n---\n\nText [@smith2020effects].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });
    expect(result.warnings.some(w => w.includes('cannot be resolved'))).toBe(true);
  });

  test('bundled style names are unaffected by sourceDir', async () => {
    const md = '---\ncsl: apa\n---\n\nText [@smith2020effects].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX, sourceDir: '/nonexistent' });
    expect(result.warnings.length).toBe(0);
    expect(result.docx).toBeDefined();
  });

  test('AMA works offline on first use and a .csl filename still prefers local and cached styles', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'csl-ama-'));
    const cache = mkdtempSync(join(tmpdir(), 'csl-cache-'));
    const name = 'american-medical-association';
    const file = name + '.csl';
    const asked: string[] = [];
    const exportWith = async (style: string) => {
      const { docx, warnings } = await convertMdToDocx('---\ncsl: ' + style + '\n---\n\nResult.[@smith2020effects]\n', {
        bibtex: SAMPLE_BIBTEX, sourceDir: dir, cslCacheDir: cache,
        onStyleNotFound: async style => { asked.push(style); return false; },
      });
      const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
      expect(asked).toEqual([]);
      expect(xml).toContain('ZOTERO_BIBL');
      return { xml, warnings };
    };
    try {
      const first = await exportWith(name);
      expect(first.warnings).toEqual([]);
      expect(first.xml).toContain('<w:vertAlign w:val="superscript"/>');
      const missing = await exportWith(file);
      expect(missing.warnings).toHaveLength(1);
      expect(missing.warnings[0]).toContain('"csl: american-medical-association"');
      expect(missing.xml).toContain('<w:vertAlign w:val="superscript"/>');
      expect(readdirSync(cache)).toEqual([]);

      writeFileSync(join(cache, file), loadStyle('nlm-brackets'));
      expect((await exportWith(file)).xml).toContain('[1]');
      writeFileSync(join(dir, file), loadStyle('nlm'));
      const local = await exportWith(file);
      expect(local.warnings).toEqual([]);
      expect(local.xml).toContain('(1)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(cache, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// Mixed citation groups in full pipeline
// ============================================================================

const MIXED_BIBTEX = `
@article{zotEntry,
  author = {Zotero, Alice},
  title = {{A Zotero Article}},
  journal = {Journal of Testing},
  year = {2020},
  zotero-key = {ZOT11111},
  zotero-uri = {http://zotero.org/users/0/items/ZOT11111},
}

@article{plainEntry,
  author = {Plain, Bob},
  title = {{A Plain Article}},
  journal = {Other Journal},
  year = {2021},
}
`;

describe('Mixed citation groups in pipeline', () => {
  test('mixed group produces single field code for all resolved entries', async () => {
    const md = '---\ncsl: apa\n---\n\nText [@zotEntry; @plainEntry].\n';
    const result = await convertMdToDocx(md, { bibtex: MIXED_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string');

    // Both entries should be in a single field code
    expect(docXml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(docXml).toContain('ZOT11111');
    // Non-Zotero entry should also be in the field code (via itemData)
    expect(docXml).toContain('Plain');
    expect(docXml).toContain('Zotero');
  });

  test('missing keys appear after bibliography in DOCX', async () => {
    const md = '---\ncsl: apa\n---\n\nText [@zotEntry; @noSuchKey].\n';
    const result = await convertMdToDocx(md, { bibtex: MIXED_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string');

    // Should have the missing key note after bibliography
    expect(docXml).toContain('Citation data for @noSuchKey was not found in the bibliography file.');
    // Should still have the Zotero field code
    expect(docXml).toContain('ZOTERO_ITEM CSL_CITATION');
    // Warning should mention the missing key
    expect(result.warnings.some(w => w.includes('noSuchKey'))).toBe(true);
  });

});

// ============================================================================
// Footnote/endnote citations in bibliography
// ============================================================================

describe('Footnote/endnote citations in bibliography', () => {
  test('footnote-only citation appears in bibliography', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text.[^fn1]\n\n[^fn1]: See [@davis2021advances].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string');

    // The bibliography should include the footnote-only entry
    expect(docXml).toContain('Davis');
    expect(docXml).toContain('Advances in renewable energy systems');
  });

  test('both main-body and footnote-only citations appear in bibliography', async () => {
    const md = '---\ncsl: apa\n---\n\nMain body text [@smith2020effects].[^fn1]\n\n[^fn1]: Footnote cites [@jones2019urban].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string');

    // Both entries should appear in the bibliography
    expect(docXml).toContain('Smith');
    expect(docXml).toContain('Effects of climate on agriculture');
    expect(docXml).toContain('Jones');
    expect(docXml).toContain('Urban planning and public health');
  });

  test('endnote-only citation appears in bibliography', async () => {
    const md = '---\ncsl: apa\nnotes: endnotes\n---\n\nSome text.[^en1]\n\n[^en1]: See [@davis2021advances].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string');

    // The bibliography should include the endnote-only entry
    expect(docXml).toContain('Davis');
    expect(docXml).toContain('Advances in renewable energy systems');
  });
});

// ============================================================================
// Bibliography marker placement (<!-- references -->)
// ============================================================================

describe('Bibliography marker placement', () => {
  test('marker places bibliography at marker position in OOXML', async () => {
    const md = '---\ncsl: apa\n---\n\nMain text [@smith2020effects].\n\n<!-- references -->\n\nSupplementary text.\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string') || '';

    // Bibliography should appear before supplementary text
    const biblIdx = docXml.indexOf('ZOTERO_BIBL');
    const suppIdx = docXml.indexOf('Supplementary text');
    expect(biblIdx).toBeGreaterThan(-1);
    expect(suppIdx).toBeGreaterThan(-1);
    expect(biblIdx).toBeLessThan(suppIdx);
  });

  test('without marker, bibliography goes at end (default)', async () => {
    const md = '---\ncsl: apa\n---\n\nMain text [@smith2020effects].\n\nMore text.\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string') || '';

    const biblIdx = docXml.indexOf('ZOTERO_BIBL');
    const moreIdx = docXml.indexOf('More text');
    expect(biblIdx).toBeGreaterThan(moreIdx);
  });

  test('citations after marker are included in bibliography', async () => {
    const md = '---\ncsl: apa\n---\n\nMain text [@smith2020effects].\n\n<!-- references -->\n\nSupplementary [@jones2019urban].\n';
    const result = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(result.docx);
    const docXml = await zip.file('word/document.xml')?.async('string') || '';

    // Both cited works should appear in the bibliography
    expect(docXml).toContain('Smith');
    expect(docXml).toContain('Jones');
    // Bibliography should be between main and supplementary text
    const biblIdx = docXml.indexOf('ZOTERO_BIBL');
    const suppIdx = docXml.indexOf('Supplementary');
    expect(biblIdx).toBeLessThan(suppIdx);
  });

  test('round-trip preserves marker when bibliography is mid-document', async () => {
    const md = '---\ncsl: apa\n---\n\nMain text [@smith2020effects].\n\n<!-- references -->\n\nSupplementary material.\n';
    const docxResult = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });
    const mdResult = await convertDocx(docxResult.docx);

    expect(mdResult.markdown).toContain('<!-- references -->');
    // Marker should appear between main text and supplementary material
    const markerIdx = mdResult.markdown.indexOf('<!-- references -->');
    const mainIdx = mdResult.markdown.indexOf('Main text');
    const suppIdx = mdResult.markdown.indexOf('Supplementary material');
    expect(markerIdx).toBeGreaterThan(mainIdx);
    expect(markerIdx).toBeLessThan(suppIdx);
  });

  test('round-trip without marker does not inject one', async () => {
    const md = '---\ncsl: apa\n---\n\nSome text [@smith2020effects].\n';
    const docxResult = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });
    const mdResult = await convertDocx(docxResult.docx);

    expect(mdResult.markdown).not.toContain('<!-- references -->');
    expect(mdResult.markdown).not.toContain('<!-- bibliography -->');
  });

  describe('with notes, whose definitions Markdown writes after the body', () => {
    const roundTrip = async (md: string) => (await convertDocx((await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX })).docx)).markdown;
    const fm = '---\ncsl: apa\n---\n\n';

    test.each([
      ['a footnote', fm + 'Text [@smith2020effects].[^1]\n\n[^1]: Note.\n'],
      ['an endnote', '---\ncsl: apa\nnotes: endnotes\n---\n\nText [@smith2020effects].[^1]\n\n[^1]: Note.\n'],
      ['notes that cite', fm + 'Text [@smith2020effects].[^1] More.[^2]\n\n[^1]: Note [@jones2019urban].\n\n[^2]: Another.\n'],
      ['a table last', fm + 'Text [@smith2020effects].[^1]\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n[^1]: Note.\n'],
      ['a list last', fm + 'Text [@smith2020effects].[^1]\n\n- a\n- b\n\n[^1]: Note.\n'],
      ['a code block last', fm + 'Text [@smith2020effects].[^1]\n\n```\ncode\n```\n\n[^1]: Note.\n'],
      ['a quote last', fm + 'Text [@smith2020effects].[^1]\n\n> Quote.\n\n[^1]: Note.\n'],
      ['an HTML comment last', fm + 'Text [@smith2020effects].[^1]\n\n<!-- trailing -->\n\n[^1]: Note.\n'],
      ['a comment on the last paragraph', fm + 'Text [@smith2020effects].[^1] {==Last==}{>>@A (2024-01-15 10:30) | c<<}\n\n[^1]: Note.\n'],
    ])('adds no marker where export put the bibliography by itself, at the end of a document with %s', async (_name, md) => {
      const once = await roundTrip(md);
      expect(once).toBe(md);
      expect(await roundTrip(once)).toBe(md);
    });

    test.each([
      ['before the last paragraph', fm + 'Text [@smith2020effects].[^1]\n\n<!-- references -->\n\nAfter.\n\n[^1]: Note.\n'],
      ['before an HTML comment that ends the body', fm + 'Text [@smith2020effects].[^1]\n\n<!-- references -->\n\n<!-- trailing -->\n\n[^1]: Note.\n'],
    ])('keeps a marker %s', async (_name, md) => {
      const once = await roundTrip(md);
      expect(once).toBe(md);
      expect(await roundTrip(once)).toBe(md);
    });

    test('a marker right before the notes, where export puts the bibliography anyway, comes back without it', async () => {
      // Word has the bibliography at the end of the body either way, so
      // import can't tell the marker from export's own placement
      const md = fm + 'Text [@smith2020effects].[^1]\n\n[^1]: Note.\n';
      const marked = fm + 'Text [@smith2020effects].[^1]\n\n<!-- references -->\n\n[^1]: Note.\n';
      expect(await roundTrip(marked)).toBe(md);
      expect(await roundTrip(md)).toBe(md);
    });

    test('a note style without a bibliography, whose empty field export puts at the end, comes back without a marker', async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), 'csl-test-'));
      try {
        const style = join(tmpDir, 'notes-only.csl');
        writeFileSync(style, '<?xml version="1.0" encoding="utf-8"?>\n'
          + '<style xmlns="http://purl.org/net/xbiblio/csl" class="note" version="1.0" default-locale="en-US">'
          + '<info><title>Notes only</title><id>http://www.zotero.org/styles/notes-only</id><updated>2024-01-01T00:00:00+00:00</updated></info>'
          + '<citation><layout suffix="."><names variable="author"><name/></names><text variable="title" prefix=", "/></layout></citation>'
          + '</style>');
        const md = '---\ncsl: ' + style + '\n---\n\nText.[^1]\n\n[^1]: See [@smith2020effects].\n';
        const { docx } = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });
        const JSZip = (await import('jszip')).default;
        expect(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).toContain('ZOTERO_BIBL');
        const once = (await convertDocx(docx)).markdown;
        expect(once).toBe(md);
        expect(await roundTrip(once)).toBe(md);
      } finally {
        rmSync(tmpDir, { recursive: true });
      }
    });

    test('a Word document with footnotes and endnotes, its bibliography at the end, comes in without a marker', async () => {
      const JSZip = (await import('jszip')).default;
      const md = fm + 'Text [@smith2020effects].[^1] More.[^2]\n\n[^1]: One.\n\n[^2]: Two.\n';
      const zip = await JSZip.loadAsync((await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX })).docx);
      // The second note made an endnote, as Word can have both
      const documentXml = await zip.file('word/document.xml')!.async('string');
      const footnotesXml = await zip.file('word/footnotes.xml')!.async('string');
      const second = /<w:footnote w:id="2">[\s\S]*?<\/w:footnote>/.exec(footnotesXml)![0];
      const root = /<w:footnotes [^>]*>/.exec(footnotesXml)![0];
      zip.file('word/document.xml', documentXml.replace('<w:footnoteReference w:id="2"/>', '<w:endnoteReference w:id="2"/>'));
      zip.file('word/footnotes.xml', footnotesXml.replace(second, ''));
      zip.file('word/endnotes.xml', root.replace('<w:footnotes', '<w:endnotes')
        + second.replace(/w:footnote\b/g, 'w:endnote').replace(/w:footnoteRef\b/g, 'w:endnoteRef') + '</w:endnotes>');
      expect(documentXml.lastIndexOf('ZOTERO_BIBL')).toBeGreaterThan(documentXml.lastIndexOf('More.'));

      const imported = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
      expect(imported.markdown).toBe(md);
      expect(await roundTrip(imported.markdown)).toBe(md);
    });
  });

  test('<!-- bibliography --> alias round-trips as <!-- references -->', async () => {
    const md = '---\ncsl: apa\n---\n\nMain text [@smith2020effects].\n\n<!-- bibliography -->\n\nAfter bib.\n';
    const docxResult = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });
    const mdResult = await convertDocx(docxResult.docx);

    expect(mdResult.markdown).toContain('<!-- references -->');
  });

  test('standard NLM round-trips through its canonical Zotero ID', async () => {
    const md = '---\ncsl: nlm\n---\n\nCitation [@smith2020effects].\n';
    const docxResult = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docxResult.docx);
    const docXml = await zip.file('word/document.xml')?.async('string') ?? '';
    const customXml = await zip.file('docProps/custom.xml')?.async('string') ?? '';
    const field = docXml.match(/CSL_CITATION\s+(.*?)\s*<\/w:instrText>/);

    expect(field).not.toBeNull();
    expect(JSON.parse(decodeXmlEntities(field![1])).properties.plainCitation).toBe('(1)');
    expect(customXml).toContain('http://www.zotero.org/styles/nlm-citation-sequence');
    expect(customXml).not.toContain('nlm-citation-sequence-brackets');

    const roundTrip = await convertDocx(docxResult.docx);
    expect(roundTrip.markdown).toContain('csl: nlm');
  });

  test('TeX accents become Unicode in Zotero metadata and the rendered bibliography', async () => {
    const bibtex = String.raw`@article{muller2024,
  author = {M{\"u}ller, Jane},
  title = {{\"U}ber Caf\'{e} research},
  journal = {Journal of Testing},
  year = {2024},
  doi = {10.1000/test_245}
}`;
    const md = '---\ncsl: nlm\n---\n\nCitation [@muller2024].\n';
    const docxResult = await convertMdToDocx(md, { bibtex });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docxResult.docx);
    const docXml = await zip.file('word/document.xml')?.async('string') ?? '';
    const field = docXml.match(/CSL_CITATION\s+(.*?)\s*<\/w:instrText>/);

    expect(field).not.toBeNull();
    const citation = JSON.parse(decodeXmlEntities(field![1]));
    expect(citation.citationItems[0].itemData.author).toEqual([
      { family: 'Müller', given: 'Jane' },
    ]);
    expect(citation.citationItems[0].itemData.title).toBe('Über Café research');

    const bibliographyStart = docXml.indexOf('ZOTERO_BIBL');
    expect(bibliographyStart).toBeGreaterThanOrEqual(0);
    const bibliographyXml = docXml.slice(bibliographyStart);
    expect(bibliographyXml).toContain('Müller');
    expect(bibliographyXml).toContain('Über Café research');
    expect(bibliographyXml).not.toContain(String.raw`M{\"u}ller`);
    expect(bibliographyXml).not.toContain(String.raw`{\"U}`);
    expect(bibliographyXml).not.toContain('{Ü}');
    expect(bibliographyXml).not.toContain(String.raw`Caf\'{e}`);
  });

  test('NLM brackets works offline through Markdown-to-DOCX with cited-only bibliography', async () => {
    const md = '---\ncsl: nlm-brackets\n---\n\nFirst [@davis2021advances], then [@smith2020effects].\n';
    const docxResult = await convertMdToDocx(md, { bibtex: SAMPLE_BIBTEX });
    expect(docxResult.warnings).toEqual([]);

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docxResult.docx);
    const docXml = await zip.file('word/document.xml')?.async('string') ?? '';
    const customXml = await zip.file('docProps/custom.xml')?.async('string') ?? '';
    const fieldCodes = [...docXml.matchAll(/CSL_CITATION\s+(.*?)\s*<\/w:instrText>/g)];

    expect(fieldCodes.length).toBe(2);
    expect(JSON.parse(decodeXmlEntities(fieldCodes[0][1])).properties.plainCitation).toBe('[1]');
    expect(JSON.parse(decodeXmlEntities(fieldCodes[1][1])).properties.plainCitation).toBe('[2]');
    expect(customXml).toContain('http://www.zotero.org/styles/nlm-citation-sequence-brackets');
    expect(docXml).toContain('ZOTERO_BIBL');
    expect(docXml).toContain('Advances in renewable energy systems');
    expect(docXml).toContain('Effects of climate on agriculture');
    expect(docXml).not.toContain('Urban planning and public health');

    const roundTrip = await convertDocx(docxResult.docx);
    expect(roundTrip.markdown).toContain('csl: nlm-brackets');
  });

  test('numeric CSL style assigns citation numbers by document order, not bib-file order', async () => {
    // Bib file has entries in alphabetical order: alpha, beta, gamma
    const bibtex = `
@article{alpha2020,
  author = {Alpha, A.},
  title = {Alpha paper},
  journal = {J},
  year = {2020},
}
@article{beta2020,
  author = {Beta, B.},
  title = {Beta paper},
  journal = {J},
  year = {2020},
}
@article{gamma2020,
  author = {Gamma, G.},
  title = {Gamma paper},
  journal = {J},
  year = {2020},
}
`;
    // Document cites gamma first, then alpha — should be numbered 1, 2 (not 3, 1)
    const md = '---\ncsl: science\n---\n\nFirst [@gamma2020], then [@alpha2020].\n';
    const docxResult = await convertMdToDocx(md, { bibtex });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docxResult.docx);
    const docXml = await zip.file('word/document.xml')?.async('string') ?? '';

    // The visible citation text for @gamma2020 (cited first) should be "1"
    // and @alpha2020 (cited second) should be "2", not their bib-file positions (3, 1)
    // Science style wraps numbers in <i> tags, so the visible text is "(1)" and "(2)"
    // In the OOXML, these appear as <w:t> runs within the field codes.
    // Extract the plainCitation values from the two ZOTERO_ITEM field codes
    const fieldCodes = [...docXml.matchAll(/CSL_CITATION\s+(.*?)\s*<\/w:instrText>/g)];
    expect(fieldCodes.length).toBe(2);

    const first = JSON.parse(decodeXmlEntities(fieldCodes[0][1]));
    const second = JSON.parse(decodeXmlEntities(fieldCodes[1][1]));

    expect(first.properties.plainCitation).toBe('(1)');
    expect(second.properties.plainCitation).toBe('(2)');
  });

  test('footnote citations are numbered at the point of the footnote reference, not after body', async () => {
    const bibtex = `
@article{alpha2020,
  author = {Alpha, A.},
  title = {Alpha paper},
  journal = {J},
  year = {2020},
}
@article{beta2020,
  author = {Beta, B.},
  title = {Beta paper},
  journal = {J},
  year = {2020},
}
`;
    // Footnote [^1] references @alpha2020; the body later cites @beta2020.
    // @alpha2020 should be (1) because the footnote ref appears first in the body.
    const md = '---\ncsl: science\n---\n\nSee note[^1], then [@beta2020].\n\n[^1]: Footnote text [@alpha2020].\n';
    const docxResult = await convertMdToDocx(md, { bibtex });

    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docxResult.docx);

    // Citations in footnotes go into footnotes.xml, not document.xml
    const footnotesXml = await zip.file('word/footnotes.xml')?.async('string') ?? '';
    const docXml = await zip.file('word/document.xml')?.async('string') ?? '';

    const fnFields = [...footnotesXml.matchAll(/CSL_CITATION\s+(.*?)\s*<\/w:instrText>/g)];
    const bodyFields = [...docXml.matchAll(/CSL_CITATION\s+(.*?)\s*<\/w:instrText>/g)];

    expect(fnFields.length).toBe(1);
    expect(bodyFields.length).toBe(1);

    const fnCitation = JSON.parse(decodeXmlEntities(fnFields[0][1]));
    const bodyCitation = JSON.parse(decodeXmlEntities(bodyFields[0][1]));

    // @alpha2020 in footnote should be (1) since footnote ref comes first in body
    expect(fnCitation.properties.plainCitation).toBe('(1)');
    // @beta2020 in body should be (2)
    expect(bodyCitation.properties.plainCitation).toBe('(2)');
  });
});

describe('Character references in a source\'s fields', () => {
  /** XML's text with its references read once, as XML reads them */
  const xmlText = (text: string) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_reference, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name]!);
  /** Word's text of each paragraph of export's document for `bibtex`, the
   *  citations' and the bibliography's, with the plain text each citation's
   *  field records for Zotero */
  const wordText = async (bibtex: string, keys: string[]) => {
    const JSZip = (await import('jszip')).default;
    const md = '---\ncsl: apa\n---\n\n' + keys.map(key => '[@' + key + ']').join(' ') + '\n';
    const xml = await (await JSZip.loadAsync((await convertMdToDocx(md, { bibtex })).docx)).file('word/document.xml')!.async('string');
    const paragraphs = [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
      .map(paragraph => [...paragraph[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(text => xmlText(text[1])).join(''))
      .filter(text => text.trim() !== '');
    const plain = [...xml.matchAll(/CSL_CITATION\s+(.*?)\s*<\/w:instrText>/g)].map(field => JSON.parse(xmlText(field[1])).properties.plainCitation);
    return { paragraphs, plain };
  };

  test.each([
    ['&amp;', '@article{k, author={Smith, J.}, title={Cats &amp; dogs}, journal={J}, year={2020}}',
      ['(Smith, 2020)', 'Smith, J. (2020). Cats &amp; dogs. J.']],
    ['&lt;', '@article{k, author={Smith, J.}, title={Love &lt;3}, journal={J}, year={2020}}',
      ['(Smith, 2020)', 'Smith, J. (2020). Love &lt;3. J.']],
    ['a numeric &#38;', '@article{k, author={Smith, J.}, title={A &#38; B}, journal={J}, year={2020}}',
      ['(Smith, 2020)', 'Smith, J. (2020). A &#38; B. J.']],
    // Which a citation with no author shows too
    ['&amp; and &lt;, in a citation', '@misc{k, title={Only &amp; title &lt;x&gt;}, year={2018}}',
      ['(Only &amp; Title &lt;X&gt;, 2018)', 'Only &amp; title &lt;x&gt; (2018).']],
  ])('shows a title with %s as it is written', async (_name, bibtex, expected) => {
    // citeproc writes the title's & as &#38;, which was read again with
    // the rest after it, so &#38;lt; was <, not &lt;
    const { paragraphs, plain } = await wordText(bibtex, ['k']);
    expect(paragraphs).toEqual(expected);
    expect(plain).toEqual([expected[0]]);
  });

  test('shows a citation\'s text with no style to write it as the source has it', async () => {
    // Export writes it of the source's fields, not of citeproc's HTML, but
    // read it as HTML, so &amp; there was &, and a name without its ;, as
    // &copy, would be ©
    const JSZip = (await import('jszip')).default;
    const bibtex = '@article{k, author={{AT&copy Co &amp; Sons}}, title={T}, journal={J}, year={2020}}';
    const md = '---\ncsl: no-such-style\n---\n\nA [@k].\n';
    const xml = await (await JSZip.loadAsync((await convertMdToDocx(md, { bibtex })).docx)).file('word/document.xml')!.async('string');
    const text = [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(match => xmlText(match[1])).join('');
    expect(text).toBe('A (AT&copy Co &amp; Sons 2020).');
    const field = /CSL_CITATION\s+(.*?)\s*<\/w:instrText>/.exec(xml);
    expect(JSON.parse(xmlText(field![1])).properties.plainCitation).toBe('(AT&copy Co &amp; Sons 2020)');
  });

  test('shows a plain & and accented names as before', async () => {
    const bibtex = '@article{k, author={M{\\"u}ller, Ann and Øster, Bo}, title={Cats \\& dogs}, journal={J}, year={2019}}';
    const { paragraphs, plain } = await wordText(bibtex, ['k']);
    expect(paragraphs).toEqual(['(Müller & Øster, 2019)', 'Müller, A., & Øster, B. (2019). Cats & dogs. J.']);
    expect(plain).toEqual(['(Müller & Øster, 2019)']);
  });
});

describe('A source\'s publication state', () => {
  // BibLaTeX's pubstate, which citeproc didn't get, so chicago-author-date
  // showed a forthcoming article as "ahead of print"
  const bibtex = `@article{k,
  author = {Kleven, Henrik},
  title = {The Geography of Child Penalties and Gender Norms: A Pseudo-Event Study Approach},
  journal = {American Economic Journal: Applied Economics},
  year = {2026},
  pubstate = {forthcoming},
  doi = {10.1257/app.20240026}
}`;
  const md = '---\ncsl: chicago-author-date\nbibliography: t.bib\n---\n\n[@k]\n\n## References\n';

  test('shows in chicago-author-date\'s bibliography as pandoc shows it', async () => {
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync((await convertMdToDocx(md, { bibtex })).docx)).file('word/document.xml')!.async('string');
    const paragraphs = [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
      .map(paragraph => [...paragraph[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(text => decodeXmlEntities(text[1])).join(''))
      .filter(text => text.trim() !== '');
    expect(paragraphs).toEqual([
      '(Kleven 2026)',
      'References',
      'Kleven, Henrik. 2026. “The Geography of Child Penalties and Gender Norms: A Pseudo-Event Study Approach.” American Economic Journal: Applied Economics, Forthcoming. https://doi.org/10.1257/app.20240026.',
    ]);
    // And the citation's data for Zotero has it
    const field = /CSL_CITATION\s+(.*?)\s*<\/w:instrText>/.exec(xml);
    expect(JSON.parse(decodeXmlEntities(field![1])).citationItems[0].itemData.status).toBe('forthcoming');
  });

  // A status that holds a key as written, as inpress, in a group around
  // the whole value, as export would read the key as in press
  test.each([
    ['{forthcoming}', 'forthcoming', '{forthcoming}'],
    ['{inpress}', 'in press', '{in press}'],
    ['{{inpress}}', 'inpress', '{{inpress}}'],
    ['{{to appear inpress}}', 'to appear inpress', '{{to appear inpress}}'],
  ])('comes back as the status it was from a document with no .bib file in it: pubstate = %s', async (pubstate, status, written) => {
    // Where import writes the .bib file from the citations' data, as for a
    // document from Word
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(md, { bibtex: bibtex.replace('{forthcoming}', pubstate) })).docx);
    const customXml = await zip.file('docProps/custom.xml')!.async('string');
    zip.file('docProps/custom.xml', customXml.replace(/<property[^>]*name="MANUSCRIPT_BIB_DATA_[^"]*"[^>]*>[\s\S]*?<\/property>/g, ''));
    const result = await convertDocx(new Uint8Array(await zip.generateAsync({ type: 'uint8array' })));
    expect(result.bibtex).toContain('pubstate = ' + written + ',');
    const [entry] = parseBibtex(result.bibtex).values();
    expect(buildItemData(entry).status).toBe(status);
  });
});

describe('forgetStyleFiles', () => {
  test('drops old local styles before the cache grows past the largest file it reads', async () => {
    const files = await import('./regular-file');
    const { forgetStyleFiles } = await import('./csl-loader');
    const dir = mkdtempSync(join(tmpdir(), 'csl-cache-'));
    const paths = Array.from({ length: 9 }, (_, i) => join(dir, i + '.csl'));
    const read = spyOn(files, 'readRegularFileSync');
    try {
      forgetStyleFiles();
      const xml = '<style><!--' + 's'.repeat(1_000_000) + '--></style>';
      for (const path of paths) {
        writeFileSync(path, xml);
        loadStyle(path);
      }
      loadStyle(paths[8]);
      expect(read).toHaveBeenCalledTimes(9);
      loadStyle(paths[0]);
      expect(read).toHaveBeenCalledTimes(10);
    } finally {
      read.mockRestore();
      forgetStyleFiles();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a style saved in the cache directory is read from it, not downloaded again', async () => {
    const { loadStyleAsync, forgetStyleFiles } = await import('./csl-loader');
    const dir = mkdtempSync(join(tmpdir(), 'csl-saved-'));
    const fetched = spyOn(globalThis, 'fetch').mockImplementation((() => Promise.reject(new Error('offline'))) as unknown as typeof fetch);
    try {
      forgetStyleFiles();
      const xml = '<style xmlns="http://purl.org/net/xbiblio/csl"><!-- saved --></style>';
      writeFileSync(join(dir, 'saved-style.csl'), xml);
      expect(await loadStyleAsync('saved-style', dir)).toBe(xml);
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      fetched.mockRestore();
      forgetStyleFiles();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a downloaded style, cached by its name, is read again from the cache directory once forgotten', async () => {
    const { downloadStyle, forgetStyleFiles, loadStyle } = await import('./csl-loader');
    const dir = mkdtempSync(join(tmpdir(), 'csl-forget-'));
    const realFetch = globalThis.fetch;
    const xml = (title: string) => '<style xmlns="http://purl.org/net/xbiblio/csl"><info><title>' + title + '</title></info></style>';
    try {
      globalThis.fetch = (async () => new Response(xml('Downloaded'))) as unknown as typeof fetch;
      await downloadStyle('forget-test-style', dir);
      expect(loadStyle('forget-test-style')).toContain('Downloaded');
      writeFileSync(join(dir, 'forget-test-style.csl'), xml('Edited'));
      forgetStyleFiles();
      expect(() => loadStyle('forget-test-style')).toThrow();
      expect(loadStyle(join(dir, 'forget-test-style.csl'))).toContain('Edited');
      expect(loadStyle('apa')).toContain('<style');
    } finally {
      globalThis.fetch = realFetch;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// citeproc's XML reader took time quadratic in a style's open comments, in
// a tag's length and in its empty terms: seconds to minutes for tens of
// kilobytes, and hours for the most a .csl file may be read
describe('a style citeproc would read in quadratic time', () => {
  const head = '<?xml version="1.0" encoding="utf-8"?><style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><info><title>E</title></info><citation><layout><text variable="title"/></layout></citation>';
  const terms = (body: string) => head + '<locale><terms>' + body + '</terms></locale></style>';

  test('is refused at once, as one that can\'t be read', () => {
    const cases = [
      head + '<!--'.repeat(20_000) + '</style>',
      // A comment its removal makes
      head + '<!<!---->--'.repeat(2) + '</style>',
      terms('<term ' + 'x'.repeat(80_000) + '/>'),
      terms('<term name="a" ' + 'a="b" '.repeat(40_000) + '/>'),
      terms('<term name="a"></term>'.repeat(80_000)),
      terms('<term name="a"><single></single><multiple></multiple></term>'.repeat(30_000)),
      // Text it reads with a regular expression quadratic in its >s
      terms('<term name="a">a<' + '>'.repeat(80_000) + '</term>'),
      // Or that an empty term joins
      terms('<term name="a"></term>a' + '>'.repeat(80_000) + '<term name="b"/>'),
      // Single forms, each of which joins the next and all it joined
      terms('<term name="a">' + '<single>'.repeat(2_000) + '<term name="b"/></term>'),
      // A tag of many attributes padded with spaces before its />, which
      // each attribute's read scans from the end
      terms('<term name="a" ' + 'a="b" '.repeat(100) + ' '.repeat(6_500) + '/>'),
      // An attribute name it makes a regular expression of
      head.replace('<text variable="title"/>', '<text variable="title" (x+x+)+y="1" ' + 'x'.repeat(40) + '/>') + '</style>',
    ];
    for (const style of cases) {
      const start = performance.now();
      expect(styleMacroExpansion(style)).toBe(Infinity);
      expect(performance.now() - start).toBeLessThan(500);
    }
  });

  test('reads a style with comments, long tags and empty terms short of that', () => {
    // The comments taken out, as citeproc takes them out
    expect(styleMacroExpansion(head + '<!-- a --><!-- <text/> --></style>')).toBe(styleMacroExpansion(head + '</style>'));
    expect(styleMacroExpansion(terms('<term ' + 'x'.repeat(7_900) + '/>'))).toBe(8);
    expect(styleMacroExpansion(terms('<term name="a"></term>'.repeat(1_000)))).toBe(1_007);
    // Names with -, : and letters past ASCII, and values with any characters
    expect(styleMacroExpansion(head.replace('<text variable="title"/>', '<text variable="title" xmlns:é="urn:x" é:a·b="c" \u200Cx\u200D="d" \u{10000}="e"/>') + '</style>')).toBe(5);
    expect(styleMacroExpansion(head.replace('<text variable="title"/>', '<text variable="title" et-al-min="3" xml:lang="en" prefix=" (x+x+)+y=" suffix=\'")\'/>') + '</style>')).toBe(5);
  });
});

describe('a style whose macros expand without end', () => {
  // citeproc writes each macro call out in place, so macros that each call
  // the one before twice took time doubling at each level
  const doubling = (depth: number) => {
    let macros = '<macro name="m0"><text variable="title"/></macro>';
    for (let i = 1; i <= depth; i++) macros += '<macro name="m' + i + '"><text macro="m' + (i - 1) + '"/><text macro=\'m' + (i - 1) + '\'/></macro>';
    return '<?xml version="1.0" encoding="utf-8"?><style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><info><title>E</title><id>e</id><updated>2020-01-01T00:00:00+00:00</updated></info>'
      + macros + '<citation><layout><text macro="m' + depth + '"/></layout></citation><bibliography><layout><text macro="m' + depth + '"/></layout></bibliography></style>';
  };

  test('counts a style\'s expanded macro calls as citeproc reads them, a cycle as without end', () => {
    // m3 expands to 37 elements, once in the citation and once in the
    // bibliography, with the 10 of the style's own
    expect(styleMacroExpansion(doubling(3))).toBe(84);
    expect(styleMacroExpansion('<style><macro name="a"><text macro="b"/></macro><macro name="b"><text macro="a"/></macro></style>')).toBe(Infinity);
    // A name in character references, and a comment that holds </macro>
    expect(styleMacroExpansion('<style><macro name="m&#49;"><!-- </macro> --><text macro="m0"/><text macro="m0"/></macro><macro name="m0"/></style>')).toBe(5);
    // Each call in a layout writes its macro out again
    const calls = '<text macro="m3"/>'.repeat(10);
    expect(styleMacroExpansion(doubling(3).replace('<citation><layout>', '<citation><layout>' + calls))).toBe(84 + 10 * 38);
    // Each element of a macro counts each time it's called: a thousand
    // calls of a thousand-element macro took 10 s
    const wide = '<style><macro name="b">' + '<text variable="title"/>'.repeat(1000) + '</macro><citation><layout>' + '<text macro="b"/>'.repeat(1000) + '</layout></citation></style>';
    expect(styleMacroExpansion(wide)).toBeGreaterThan(100_000);
    // Of a choose, only its largest branch, which is all it writes
    const branches = '<choose>' + '<if variable="title"><text macro="b"/></if>'.repeat(1000) + '</choose>';
    expect(styleMacroExpansion(wide.replace('<citation><layout>' + '<text macro="b"/>'.repeat(1000), '<citation><layout>' + branches))).toBe(3 + 1003); // citation, layout, choose, and one branch: if, text, b's 1,001
    // A name defined twice, whichever citeproc writes out
    expect(styleMacroExpansion('<style><macro name="a"/><macro name="a"><text macro="b"/></macro><macro name="b"/></style>')).toBe(Infinity);
    // Not a style as JSON, which citeproc reads too, with names of any type
    expect(styleMacroExpansion(JSON.stringify({ name: 'style', attrs: {}, children: [
      { name: 'macro', attrs: { name: 1 }, children: [] },
      { name: 'citation', attrs: {}, children: [{ name: 'text', attrs: { macro: 1 }, children: [] }] },
    ] }))).toBe(Infinity);
    for (const file of readdirSync(join(__dirname, 'csl-styles')).filter(f => f.endsWith('.csl'))) {
      expect(styleMacroExpansion(readFileSync(join(__dirname, 'csl-styles', file), 'utf8'))).toBeLessThan(20_000);
    }
  });

  test('refuses expanded literals, suffixes, terms and delimiters below the element limit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'csl-text-'));
    try {
      const path = join(dir, 's.csl');
      const literal = 'x'.repeat(5000);
      const entries = parseBibtex('@article{a, title={' + literal + '}}');
      const repeated = '<text macro="m2"/>'.repeat(100);
      for (const [element, section] of [
        ['<text value="' + literal + '"/>', 'bibliography'],
        ['<text value="X" suffix="' + literal.slice(0, 3000) + '"/>', 'citation'],
        ['<text term="and"/>', 'bibliography'],
        ['<group delimiter="' + literal + '"><text value="a"/><text value="b"/></group>', 'citation'],
      ]) {
        const style = '<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><info><title>S</title><id>s</id></info>'
          + (element.includes('term=') ? '<locale><terms><term name="and">' + literal + '</term></terms></locale>' : '')
          + '<macro name="m">' + element + '</macro><macro name="m2">' + '<text macro="m"/>'.repeat(element.startsWith('<group') ? 100 : 300) + '</macro>'
          + '<citation><layout>' + (section === 'citation' ? repeated : '<text variable="title"/>') + '</layout></citation>'
          + '<bibliography><layout>' + (section === 'bibliography' ? repeated : '<text variable="title"/>') + '</layout></bibliography></style>';
        writeFileSync(path, style);
        expect(styleMacroExpansion(style), element.slice(0, 28)).toBeLessThan(100_000);
        expect(createCiteprocEngine(entries, path)).toBeUndefined();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('charges the titles of registered items and of repeated keys in a cluster before rendering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'csl-fields-'));
    try {
      const path = join(dir, 'fields.csl');
      writeFileSync(path, doubling(8));
      const title = 't'.repeat(40_000);
      const entries = parseBibtex('@misc{a, title={' + title + '}}\n@misc{b, title={' + title + '}}\n@misc{c, title={Short}}');
      const engine = createCiteprocEngine(entries, path)!;
      engine.updateItems(['a', 'b']);
      expect(engine.registrationRefused).toBe(true);
      expect(renderBibliography(engine)).toBeUndefined();
      engine.updateItems(['c']);
      expect(renderBibliography(engine)!.entries[0]).toContain('Short');
      expect(renderCitationText(engine, ['a', 'a'])).toBeFalsy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('charges both a given and a family name\'s affixes for each author', () => {
    const dir = mkdtempSync(join(tmpdir(), 'csl-name-parts-'));
    try {
      const path = join(dir, 'parts.csl');
      const affix = 'p'.repeat(3000);
      writeFileSync(path, '<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><info><title>S</title><id>s</id></info>'
        + '<macro name="n"><names variable="author"><name><name-part name="given" prefix="' + affix + '"/><name-part name="family" prefix="' + affix + '"/></name></names></macro>'
        + '<citation><layout><text variable="title"/></layout></citation>'
        + '<bibliography><layout>' + '<text macro="n"/>'.repeat(100) + '</layout></bibliography></style>');
      const authors = Array.from({ length: 30 }, (_, i) => 'F' + i + ', G').join(' and ');
      const engine = createCiteprocEngine(parseBibtex('@misc{a, title={T}, author={' + authors + '}}'), path)!;
      engine.updateItems(['a']);
      expect(engine.registrationRefused).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('charges a journal abbreviation when the style asks for the short form', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'csl-short-'));
    try {
      writeFileSync(join(dir, 'short.csl'), doubling(8).replace('<text variable="title"/>', '<text variable="container-title" form="short"/>'));
      const bibtex = '@article{a, title={T}, journal={Full}, container-title-short={' + 'X'.repeat(70_000) + '}}';
      const { warnings } = await convertMdToDocx('---\ncsl: short.csl\n---\n\nSee [@a].\n', { bibtex, sourceDir: dir });
      expect(warnings.join(' ')).toContain('past the citation text limit');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('export refuses at once a style whose layout calls a large macro many times', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'csl-macros-'));
    try {
      writeFileSync(join(dir, 'evil.csl'), doubling(14).replace('<citation><layout>', '<citation><layout>' + '<text macro="m14"/>'.repeat(200)));
      const start = performance.now();
      const { warnings } = await convertMdToDocx('---\ncsl: evil.csl\n---\n\nSee [@a].\n', { bibtex: '@article{a, author={Doe, Jane}, title={T}, year={2020}}\n', sourceDir: dir });
      expect(performance.now() - start).toBeLessThan(5000);
      // Said, not dropped without a word
      expect(warnings.some(warning => warning.includes('couldn\'t be read'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('export refuses such a style at once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'csl-macros-'));
    try {
      writeFileSync(join(dir, 'evil.csl'), doubling(30));
      const start = performance.now();
      await convertMdToDocx('---\ncsl: evil.csl\n---\n\nSee [@a].\n', { bibtex: '@article{a, author={Doe, Jane}, title={T}, year={2020}}\n', sourceDir: dir });
      expect(performance.now() - start).toBeLessThan(5000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a style on another machine', () => {
  // On Windows a read of \\host\share\... connects to that host. Export
  // looked again, by the download path, for one it hadn't found
  test('export neither reads it nor asks to download it', async () => {
    const asked: string[] = [];
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const { warnings } = await convertMdToDocx('---\ncsl: //evil/share/x.csl\n---\n\nSee [@a].\n', {
        bibtex: '@article{a, author={Doe, Jane}, title={T}, year={2020}}\n',
        sourceDir: tmpdir(),
        onStyleNotFound: async (name) => { asked.push(name); return true; },
      });
      expect(asked).toEqual([]);
      expect(warnings.join('\n')).toContain('is on another machine');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});

describe('the item data an export\'s citations hold', () => {
  // Each field held its entry's whole item data: an entry of 5 MB cited a
  // thousand times ran out of memory
  test('holds an entry cited past 32 million characters by its key, and import reads all of it back', async () => {
    const title = 'Word '.repeat(20_000).trim();
    const bibtex = '@article{long2020,\n  author = {Smith, Alice},\n  title = {' + title + '},\n  journal = {J},\n  year = {2020}\n}\n'
      + '@article{short2021,\n  author = {Lee, Kim},\n  title = {Short},\n  journal = {J},\n  year = {2021}\n}\n';
    const md = '---\ncsl: apa\n---\n\n' + 'See [@long2020]. '.repeat(400) + 'And [@short2021].\n';
    const { docx, warnings } = await convertMdToDocx(md, { bibtex });
    expect(warnings.filter(w => w.includes('hold only their keys for Zotero'))).toHaveLength(1);
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.length).toBeLessThan(40_000_000);
    const fields = xml.match(/ADDIN ZOTERO_ITEM CSL_CITATION/g)?.length;
    expect(fields).toBe(401);
    const full = xml.split(title).length - 1;
    expect(full).toBeGreaterThan(200);
    expect(full).toBeLessThan(400);
    // Not built again past the budget, only to be dropped
    const engine = await import('./citation-engine');
    const build = spyOn(engine, 'buildItemData');
    try {
      await convertMdToDocx(md, { bibtex });
      expect(build.mock.calls.filter(([entry]) => entry.key === 'long2020').length).toBeLessThan(400);
    } finally {
      build.mockRestore();
    }
    const { markdown, bibtex: read } = await convertDocx(docx);
    expect(markdown.match(/\[@long2020\]/g)?.length).toBe(400);
    expect(read).toContain(title);
    expect(read).toContain('Short');
  }, 60000);
});

describe('a .bib file with entries the paper doesn\'t cite', () => {
  test('has only those it cites read', () => {
    const entries = parseBibtex(['a', 'b', 'c'].map(key => '@book{' + key + ',\n author = {Smith, Ann},\n title = {Title ' + key + '},\n year = {2001}\n}').join('\n'));
    const read = new Set<string>();
    for (const [key, entry] of entries) {
      entries.set(key, new Proxy(entry, { get: (target, name) => { read.add(key); return Reflect.get(target, name); } }));
    }
    const engine = createCiteprocEngine(entries, 'apa')!;
    expect([...read]).toEqual([]);
    engine.updateItems(['b']);
    expect(renderCitationText(engine, ['b'])).toBe('(Smith, 2001)');
    expect(renderBibliography(engine)!.entries).toHaveLength(1);
    expect([...read]).toEqual(['b']);
  });
});

describe('what an engine shows', () => {
  const entries = parseBibtex(['a', 'b', 'c'].map(key => '@book{' + key + ',\n author = {Smith, Ann},\n title = {Title ' + key + '},\n year = {2001}\n}').join('\n') + `
@incollection{lee, author = {Lee, Carol}, title = {Births}, booktitle = {A handbook}, editor = {Smith, Robert}, publisher = {P}, year = {2004}}
@book{bob, author = {Smith, Bob}, title = {Deaths}, publisher = {P}, year = {2005}}
`);
  const engineOf = (style: string, keys: string[]) => {
    const engine = createCiteprocEngine(entries, style)!;
    engine.updateItems(keys);
    return engine;
  };

  test('is the same before and after its bibliography, whose editors no citation names', () => {
    const engine = engineOf('apa', ['a', 'lee']);
    const bibliography = renderBibliography(engine)!.entries;
    expect(bibliography.join('')).toContain('R. Smith');
    expect(renderCitationText(engine, ['a'])).toBe('(Smith, 2001)');
    expect(renderBibliography(engine)!.entries).toEqual(bibliography);
  });

  test('is the same after a citation of an entry it has not registered', () => {
    const engine = engineOf('apa', ['a']);
    expect(renderCitationText(engine, ['bob'])).toContain('Smith, 2005');
    expect(renderCitationText(engine, ['a'])).toBe('(Smith, 2001)');
    expect(renderCitationText(engineOf('apa', ['a', 'bob']), ['a'])).toBe('(A. Smith, 2001)');
  });

  test('is the same in a style that numbers works after one it has not registered, which has no number', () => {
    const engine = engineOf('ieee', ['a', 'b']);
    const shown = () => [renderCitationText(engine, ['b']), renderCitationText(engine, ['b'], [{ prefix: 'see' }]), ...renderBibliography(engine)!.entries];
    const before = shown();
    expect(before.slice(0, 2)).toEqual(['[2]', 'see [2]']);
    expect(renderCitationText(engine, ['a', 'c'])).toBe('');
    expect(shown()).toEqual(before);
  });

  test('is a new engine\'s where other keys are registered', () => {
    const engine = engineOf('chicago-author-date', ['b', 'a']);
    const shown = () => [['a'], ['b'], ['c']].map(keys => renderCitationText(engine, keys));
    expect(shown()).toEqual(['(Smith 2001a)', '(Smith 2001b)', '(Smith 2001)']);
    engine.updateItems(['c', 'b', 'a']);
    expect(shown()).toEqual(['(Smith 2001a)', '(Smith 2001b)', '(Smith 2001c)']);
    engine.updateItems(['c', 'b']);
    expect(shown()).toEqual(['(Smith 2001)', '(Smith 2001a)', '(Smith 2001b)']);
    expect(renderBibliography(engine)!.entries).toEqual(renderBibliography(engineOf('chicago-author-date', ['c', 'b']))!.entries);
  });

  // citeproc throws at a given name that's also a property of every object
  test('is the same after one it could not make', () => {
    const entries = parseBibtex(`@book{a, author = {Smith, Ann}, title = {Cities}, year = {2001}}
@incollection{editor, author = {Jones, Joe}, editor = {Jones, constructor}, title = {Births}, booktitle = {A handbook}, year = {2000}}
@book{author, author = {Jones, constructor}, title = {Deaths}, year = {2003}}`);
    const engine = createCiteprocEngine(entries, 'apa')!;
    for (const keys of [undefined, ['a', 'editor'], ['a']]) {
      if (keys) engine.updateItems(keys);
      expect(renderBibliography(engine)?.entries.length).toBe(!keys ? 0 : keys.length === 1 ? 1 : undefined);
      expect(renderCitationText(engine, ['a'])).toBe('(Smith, 2001)');
      expect(() => engine.updateItems(['author'])).toThrow();
      for (let i = 0; i < 2; i++) expect(renderCitationText(engine, ['a'])).toBe('(Smith, 2001)');
    }
  });

  test('is the same after works too long to show, then one it could not register', () => {
    const entries = parseBibtex('@book{a, author = {Smith, Ann}, title = {Cities}, year = {2001}}\n@book{long, author = {Smith, Ann}, title = {' + 'Z'.repeat(3_000_000) + '}, year = {2001}}\n@book{author, author = {Jones, constructor}, title = {Deaths}, year = {2003}}');
    const engine = createCiteprocEngine(entries, 'apa')!;
    engine.updateItems(['a', 'long']);
    expect(renderCitationText(engine, ['a'])).toBe('');
    expect(() => engine.updateItems(['author'])).toThrow();
    expect(renderCitationText(engine, ['a'])).toBe('');
    engine.updateItems(['a']);
    expect(renderCitationText(engine, ['a'])).toBe('(Smith, 2001)');
  });

  test('is the same for a work not registered after a citation of it with one it could not make', () => {
    const entries = parseBibtex('@book{a, author = {Smith, Ann}, title = {Cities}, year = {2001}}\n@book{lee, author = {Lee, Carol}, title = {Births}, year = {2002}}\n@book{author, author = {Jones, constructor}, title = {Deaths}, year = {2003}}');
    const engine = createCiteprocEngine(entries, 'apa')!;
    engine.updateItems(['a']);
    expect(renderCitationText(engine, ['lee', 'author'])).toBeUndefined();
    expect(renderCitationText(engine, ['lee'])).toBe('(Lee, 2002)');
  });

  test('takes no new engine for each citation it could not make of one work', () => {
    const entries = parseBibtex('@book{a, author = {Smith, Ann}, title = {Cities}, year = {2001}}\n@book{author, author = {Jones, constructor}, title = {Deaths}, year = {2003}}');
    const engine = createCiteprocEngine(entries, 'apa')!;
    engine.updateItems(['a']);
    // Which an engine reads as it's made
    const made = spyOn(cslLoader, 'loadLocale');
    try {
      for (let page = 1; page < 9; page++) expect(renderCitationText(engine, ['author'], [{ locator: 'p. ' + page }]) || undefined).toBeUndefined();
      expect(renderCitationText(engine, ['a'])).toBe('(Smith, 2001)');
      const once = made.mock.calls.length;
      expect(once).toBeGreaterThan(0);
      createCiteprocEngine(entries, 'apa');
      expect(made.mock.calls.length).toBe(2 * once);
    } finally {
      made.mockRestore();
    }
  });

  const engineOfXml = (attributes: string, body: string, entries: ReturnType<typeof parseBibtex>) => {
    const dir = mkdtempSync(join(tmpdir(), 'csl-'));
    try {
      writeFileSync(join(dir, 'style.csl'), '<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0" ' + attributes + '><info><title>T</title><id>t</id><updated>2020-01-01T00:00:00+00:00</updated></info>' + body + '</style>');
      const engine = createCiteprocEngine(entries, join(dir, 'style.csl'))!;
      engine.updateItems([...entries.keys()]);
      return engine;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test('has its brackets as the style writes them after a citation or an entry that leaves one open', () => {
    // Closed by the text in the group, which citeproc doesn't count
    const title = '<group prefix="("><text variable="title" suffix=")"/></group>';
    const engine = engineOfXml('class="note"', '<citation><layout><group prefix="("><text variable="title"/></group></layout></citation>'
      + '<bibliography><layout>' + title + '<group prefix=" (" suffix=")"><text variable="publisher"/></group></layout></bibliography>', parseBibtex('@book{d, title = {Deaths}, publisher = {P}}\n@book{b, title = {Births}, publisher = {P}}'));
    const shown = () => renderBibliography(engine)!.entries.map(entry => entry.replace(/<[^>]*>/g, '').trim());
    expect(shown()).toEqual(['(Deaths) (P)', '(Births) (P)']);
    expect(renderCitationText(engine, ['d'])).toBe('(Deaths');
    expect(shown()).toEqual(['(Deaths) (P)', '(Births) (P)']);
  });

  test('is the same after a citation of two works by one author', () => {
    const engine = engineOfXml('class="in-text"', '<citation collapse="year" cite-group-delimiter=", "><layout delimiter="; "><group delimiter=" "><names variable="author"><name form="short"/><substitute><text variable="title"/></substitute></names>'
      + '<date variable="issued"><date-part name="year"/></date></group></layout></citation>', parseBibtex('@book{a, author = {Smith, Ann}, title = {T}, year = {2001}}\n@book{b, author = {Smith, Ann}, title = {U}, year = {2002}}\n'
      + '@misc{map, title = {Map}, year = {2003}}\n@misc{census, title = {Census}, year = {2004}}'));
    expect(renderCitationText(engine, ['map', 'census'])).toBe('Map 2003; Census 2004');
    expect(renderCitationText(engine, ['a', 'b'])).toBe('Smith 2001, 2002');
    expect(renderCitationText(engine, ['map', 'census'])).toBe('Map 2003; Census 2004');
  });

  // It copied the names of every Smith for each, and kept the copies
  test('copies no names for a citation of a work registered', () => {
    const engine = engineOf('apa', ['a', 'b', 'c', 'bob']);
    const copies = spyOn(globalThis, 'structuredClone');
    try {
      for (const key of ['a', 'b', 'c', 'bob']) renderCitationText(engine, [key], [{ locator: 'p. 4' }]);
      expect(copies).not.toHaveBeenCalled();
      // As the bibliography's editor does, whose name the author has
      renderBibliography(engineOf('apa', ['a', 'lee']));
      expect(copies).toHaveBeenCalledTimes(1);
    } finally {
      copies.mockRestore();
    }
  });

  test('is the same in a note as in the text, in Word', async () => {
    const { docx } = await convertMdToDocx('---\ncsl: apa\n---\n\nBirths fell [@a], as elsewhere [@lee].[^1]\n\n[^1]: Again [@a].\n', {
      bibtex: '@book{a, author = {Smith, Ann}, title = {Cities}, year = {2001}}\n@incollection{lee, author = {Lee, Carol}, title = {Births}, booktitle = {A handbook}, editor = {Smith, Robert}, publisher = {P}, year = {2004}}\n',
    });
    const zip = await JSZip.loadAsync(docx);
    for (const part of ['document', 'footnotes']) {
      const xml = await zip.file('word/' + part + '.xml')!.async('string');
      expect(xml).toContain('(Smith, 2001)');
      expect(xml).not.toContain('(A. Smith, 2001)');
    }
  });
});
