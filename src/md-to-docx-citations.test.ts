import { describe, it, expect } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { generateCitation, orderPPr, orderRPr, generateCitationId, generateMathXml, escapeXml, generateMissingKeysXml, htmlToOoxmlRuns, generateFallbackText, bibliographyEntryAsShown, buildItemData, createCiteprocEngine, renderBibliography, renderCitationText, textElements } from './md-to-docx-citations';
import { BibtexEntry, parseBibtex, serializeBibtex } from './bibtex-parser';
import { parseMd, type MdRun } from './md-to-docx';
import { convertMdToDocx } from '../test/paper';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';

/** Extract and parse the CSL_CITATION JSON from a Zotero field code XML string. */
function extractCsl(xml: string) {
  const m = xml.match(/CSL_CITATION (.+?) <\/w:instrText>/);
  if (!m) return undefined;
  return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
}

describe('generateCitation', () => {
  it('produces field code with Zotero metadata', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([
        ['title', 'Test Article'],
        ['author', 'Smith, John'],
        ['year', '2020'],
        ['journal', 'Test Journal']
      ]),
      zoteroKey: 'ABCD1234',
      zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020'], text: 'smith2020' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).toContain('http://zotero.org/users/123/items/ABCD1234');
    expect(result.xml).toContain('(Smith 2020)');
    expect(result.warning).toBeUndefined();

    // Extract JSON from the field code to verify structure
    const csl = extractCsl(result.xml);
    expect(csl).toBeDefined();

    // Defect 1: citationID is a random alphanumeric string
    expect(csl.citationID).toMatch(/^[a-z0-9]{8}$/);

    // Defect 2: formattedCitation and plainCitation in properties
    expect(csl.properties.formattedCitation).toBe('(Smith 2020)');
    expect(csl.properties.plainCitation).toBe('(Smith 2020)');

    // Defect 3: key order — citationID, properties, citationItems, schema
    const keys = Object.keys(csl);
    expect(keys).toEqual(['citationID', 'properties', 'citationItems', 'schema']);

    // Defect 3: schema URL present
    expect(csl.schema).toBe('https://github.com/citation-style-language/schema/raw/master/csl-citation.json');

    // Defect 4: outer id on citationItem matches itemData.id
    expect(csl.citationItems[0].id).toBe(csl.citationItems[0].itemData.id);
    expect(typeof csl.citationItems[0].id).toBe('number');
  });

  it('embeds decoded TeX accents while preserving opaque citation metadata', () => {
    const entries = parseBibtex(String.raw`@article{muller2024,
  author = {M{\"u}ller, Jane},
  title = {{\"U}ber Caf\'{e} research},
  year = {2024},
  doi = {10.1000/M{\"u}ller\_id},
  zotero-key = {AB\_CD},
  zotero-uri = {http://zotero.org/groups/1/items/AB\_CD#frag}
}`);
    const result = generateCitation(
      { keys: ['muller2024'], text: 'muller2024' },
      entries,
      undefined,
      new Set<string>(),
      new Map<string, string | number>(),
    );

    const csl = extractCsl(result.xml);
    expect(csl.citationItems[0].itemData.author).toEqual([
      { family: 'Müller', given: 'Jane' },
    ]);
    expect(csl.citationItems[0].itemData.title).toBe('Über Café research');
    expect(csl.citationItems[0].itemData.DOI).toBe(String.raw`10.1000/M{\"u}ller_id`);
    expect(csl.citationItems[0].uris[0]).toBe(String.raw`http://zotero.org/groups/1/items/AB\_CD#frag`);
    expect(csl.properties.plainCitation).toBe('(Müller 2024)');
  });

  it('produces field code without Zotero metadata', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([
        ['title', 'Test Article'],
        ['author', 'Smith, John'],
        ['year', '2020']
      ])
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020'], text: 'smith2020' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).toContain('(Smith 2020)');
    // Non-Zotero entries get synthetic uris so Zotero falls back to embedded itemData
    expect(result.xml).toContain('http://zotero.org/users/local/embedded/items/smith2020');
    expect(result.warning).toBeUndefined();
  });

  it('includes locator in field code', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([
        ['author', 'Smith, John'],
        ['year', '2020']
      ]),
      zoteroKey: 'ABCD1234',
      zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020'], modifiers: [{ locator: 'p. 20' }], text: 'smith2020, p. 20' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    expect(result.xml).toContain('&quot;locator&quot;:&quot;20&quot;');
    expect(result.xml).toContain('&quot;label&quot;:&quot;page&quot;');
    expect(result.xml).toContain('(Smith 2020, p. 20)');
  });

  it.each([
    ['p.', 'p. 2\n0'],
    ['pp.', 'pp. 2\n0'],
  ])('reads the page of a locator after %s over a line break without its label', (_label, locator) => {
    // The label stayed in it, where import wrote another before it, as p. p.
    const entries = new Map<string, BibtexEntry>([['smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']]),
    }]]);
    const run = { keys: ['smith2020'], modifiers: [{ locator }], text: 'smith2020, ' + locator };
    const result = generateCitation(run, entries, undefined, new Set<string>(), new Map<string, string | number>());
    expect(result.xml).toContain('&quot;locator&quot;:&quot;2\\n0&quot;');
    expect(result.xml).toContain('&quot;label&quot;:&quot;page&quot;');
  });

  it('keeps the label of a page locator over a line break once', async () => {
    const { convertMdToDocx } = await import('./md-to-docx');
    const bibtex = '@article{smith2020,\n  author = {Smith, Jane},\n  title = {T},\n  journal = {J},\n  year = {2020},\n}';
    const md = 'A [@smith2020, p. 1\n2] b.';
    const markdown = (await convertDocx((await convertMdToDocx(md, { bibtex })).docx)).markdown;
    expect(markdown.replace(/^---\n[\s\S]*?\n---\n\n?/, '')).toBe(md);
  });

  it('produces single field code with multiple keys', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']]),
      zoteroKey: 'ABCD1234',
      zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
    });
    entries.set('doe2021', {
      type: 'book',
      key: 'doe2021',
      fields: new Map([['author', 'Doe, Jane'], ['year', '2021']]),
      zoteroKey: 'EFGH5678',
      zoteroUri: 'http://zotero.org/users/123/items/EFGH5678'
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020', 'doe2021'], text: 'smith2020; doe2021' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).toContain('ABCD1234');
    expect(result.xml).toContain('EFGH5678');
    expect(result.xml).toContain('(Smith 2020; Doe 2021)');

    // Verify both citationItems have distinct numeric IDs
    const csl = extractCsl(result.xml);
    expect(csl.citationItems.length).toBe(2);
    expect(csl.citationItems[0].id).toBe(csl.citationItems[0].itemData.id);
    expect(csl.citationItems[1].id).toBe(csl.citationItems[1].itemData.id);
    expect(csl.citationItems[0].id).not.toBe(csl.citationItems[1].id);
  });

  it('emits single field code for mixed Zotero/non-Zotero grouped citations', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']]),
      zoteroKey: 'ABCD1234',
      zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
    });
    entries.set('doe2021', {
      type: 'book',
      key: 'doe2021',
      fields: new Map([['author', 'Doe, Jane'], ['year', '2021']])
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020', 'doe2021'], text: 'smith2020; doe2021' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    // Both entries should be in a single field code
    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).toContain('ABCD1234');
    expect(result.xml).toContain('(Smith 2020; Doe 2021)');
    expect(result.warning).toBeUndefined();
  });

  it('splits mixed group with missing key', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']]),
      zoteroKey: 'ABCD1234',
      zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020', 'missingKey'], text: 'smith2020; missingKey' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).toContain('[@missingKey]');
    expect(result.missingKeys).toEqual(['missingKey']);
    expect(result.warning).toContain('Citation key not found: missingKey');
  });

  it('splits group with resolved and missing keys', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']]),
      zoteroKey: 'ABCD1234',
      zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
    });
    entries.set('doe2021', {
      type: 'book',
      key: 'doe2021',
      fields: new Map([['author', 'Doe, Jane'], ['year', '2021']])
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020', 'doe2021', 'noSuchKey'], text: 'smith2020; doe2021; noSuchKey' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    // Both resolved entries share a field code
    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).toContain('ABCD1234');
    // Missing key is plain text
    expect(result.xml).toContain('[@noSuchKey]');
    expect(result.missingKeys).toEqual(['noSuchKey']);
  });

  it('pure Zotero group unchanged', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']]),
      zoteroKey: 'ABCD1234',
      zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
    });
    entries.set('doe2021', {
      type: 'book',
      key: 'doe2021',
      fields: new Map([['author', 'Doe, Jane'], ['year', '2021']]),
      zoteroKey: 'EFGH5678',
      zoteroUri: 'http://zotero.org/users/123/items/EFGH5678'
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020', 'doe2021'], text: 'smith2020; doe2021' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).toContain('ABCD1234');
    expect(result.xml).toContain('EFGH5678');
    expect(result.missingKeys).toBeUndefined();
  });

  it('pure non-Zotero group emits field code', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']])
    });
    entries.set('doe2021', {
      type: 'book',
      key: 'doe2021',
      fields: new Map([['author', 'Doe, Jane'], ['year', '2021']])
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020', 'doe2021'], text: 'smith2020; doe2021' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).toContain('(Smith 2020; Doe 2021)');
    // Non-Zotero entries get synthetic uris for Zotero compatibility
    expect(result.xml).toContain('http://zotero.org/users/local/embedded/items/smith2020');
    expect(result.xml).toContain('http://zotero.org/users/local/embedded/items/doe2021');
    expect(result.missingKeys).toBeUndefined();
  });

  it('mixed Zotero/non-Zotero group produces single field code regardless of mode', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']]),
      zoteroKey: 'ABCD1234',
      zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
    });
    entries.set('doe2021', {
      type: 'book',
      key: 'doe2021',
      fields: new Map([['author', 'Doe, Jane'], ['year', '2021']])
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smith2020', 'doe2021'], text: 'smith2020; doe2021' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    // All resolved entries share a single field code
    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).toContain('(Smith 2020; Doe 2021)');
  });

  it('omits issued date-parts for non-numeric years', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smithInPress', {
      type: 'article',
      key: 'smithInPress',
      fields: new Map([
        ['author', 'Smith, John'],
        ['year', 'in press']
      ]),
      zoteroKey: 'ABCD1234',
      zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = { keys: ['smithInPress'], text: 'smithInPress' };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);

    expect(result.xml).toContain('ZOTERO_ITEM CSL_CITATION');
    expect(result.xml).not.toContain('date-parts');
    expect(result.xml).toContain('(Smith in press)');
  });

  it('maps additional BibTeX entry types to CSL types', () => {
    const typePairs: Array<[string, string]> = [
      ['incollection', 'chapter'],
      ['inbook', 'chapter'],
      ['phdthesis', 'thesis'],
      ['mastersthesis', 'thesis'],
      ['techreport', 'report'],
      ['misc', 'article'],
    ];

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    for (const [bibtexType, cslType] of typePairs) {
      const key = `k_${bibtexType}`;
      const entries = new Map<string, BibtexEntry>();
      entries.set(key, {
        type: bibtexType,
        key,
        fields: new Map([
          ['author', 'Smith, John'],
          ['year', '2020'],
          ['title', 'Sample']
        ]),
        zoteroKey: 'ABCD1234',
        zoteroUri: 'http://zotero.org/users/123/items/ABCD1234'
      });

      const run = { keys: [key], text: key };
      const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);
      expect(result.xml).toContain('&quot;type&quot;:&quot;' + cslType + '&quot;');
    }
  });

  it('returns warning and missingKeys with unknown key', () => {
    const entries = new Map<string, BibtexEntry>();
    const run = { keys: ['unknown'], text: 'unknown' };
    const result = generateCitation(run, entries);

    expect(result.xml).toBe('<w:r><w:t>[@unknown]</w:t></w:r>');
    expect(result.warning).toBe('Citation key not found: unknown');
    expect(result.missingKeys).toEqual(['unknown']);
  });

  it('generates unique citationIDs across multiple calls with shared set', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']])
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const ids: string[] = [];

    for (let i = 0; i < 10; i++) {
      const run = { keys: ['smith2020'], text: 'smith2020' };
      const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);
      ids.push(extractCsl(result.xml).citationID);
    }

    // All IDs should be unique
    expect(new Set(ids).size).toBe(10);
    // All IDs should be 8-char alphanumeric
    for (const id of ids) {
      expect(id).toMatch(/^[a-z0-9]{8}$/);
    }
  });

  it('reuses stable numeric item IDs for the same citation key', () => {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', {
      type: 'article',
      key: 'smith2020',
      fields: new Map([['author', 'Smith, John'], ['year', '2020']])
    });

    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();

    // Call twice with same key
    const run1 = { keys: ['smith2020'], text: 'smith2020' };
    const result1 = generateCitation(run1, entries, undefined, usedIds, itemIdMap);
    const run2 = { keys: ['smith2020'], text: 'smith2020' };
    const result2 = generateCitation(run2, entries, undefined, usedIds, itemIdMap);

    const csl1 = extractCsl(result1.xml);
    const csl2 = extractCsl(result2.xml);

    // Same key should get the same numeric ID
    expect(csl1.citationItems[0].id).toBe(csl2.citationItems[0].id);
    // But citationIDs should differ
    expect(csl1.citationID).not.toBe(csl2.citationID);
  });
});

describe('generateCitationId', () => {
  it('generates 8-character alphanumeric strings', () => {
    for (let i = 0; i < 20; i++) {
      const id = generateCitationId();
      expect(id).toMatch(/^[a-z0-9]{8}$/);
    }
  });

  it('avoids collisions with used IDs set', () => {
    const used = new Set<string>();
    for (let i = 0; i < 50; i++) {
      generateCitationId(used);
    }
    expect(used.size).toBe(50);
  });
});

describe('generateMissingKeysXml', () => {
  it('produces paragraphs for missing keys', () => {
    const xml = generateMissingKeysXml(['foo', 'bar']);
    expect(xml).toContain('Citation data for @foo was not found in the bibliography file.');
    expect(xml).toContain('Citation data for @bar was not found in the bibliography file.');
    // Should be proper OOXML paragraphs
    expect(xml).toContain('<w:p>');
    expect(xml).toContain('</w:p>');
  });

  it('writes a key\'s line ends as spaces, in linear time', () => {
    // Its whitespace was read again from each space in it
    expect(fastestRun(() => {
      const xml = generateMissingKeysXml(['a  \n  b', 'c' + ' '.repeat(200000) + 'd']);
      expect(xml).toContain('Citation data for @a b was not found');
    })).toBeLessThan(500);
  }, 30000);

  it('returns empty string for no missing keys', () => {
    expect(generateMissingKeysXml([])).toBe('');
  });
});

describe('generateMathXml', () => {
  it('produces m:oMath for inline', () => {
    const result = generateMathXml('x^2', false);
    expect(result).toMatch(/^<m:oMath>.*<\/m:oMath>$/);
    expect(result).not.toContain('m:oMathPara');
  });

  it('produces m:oMathPara for display', () => {
    const result = generateMathXml('x^2', true);
    expect(result).toMatch(/^<m:oMathPara><m:oMath>.*<\/m:oMath><\/m:oMathPara>$/);
  });

  it('handles complex LaTeX', () => {
    const result = generateMathXml('\\frac{a}{b} + \\sqrt{c}', false);
    expect(result).toContain('<m:oMath>');
    expect(result).toContain('</m:oMath>');
  });
});

describe('escapeXml', () => {
  it('escapes XML special characters', () => {
    expect(escapeXml('&<>"')).toBe('&amp;&lt;&gt;&quot;');
    expect(escapeXml('normal text')).toBe('normal text');
  });
});

describe('htmlToOoxmlRuns', () => {
  it('passes through plain text', () => {
    const result = htmlToOoxmlRuns('hello world');
    // No leading/trailing space → no xml:space="preserve"
    expect(result).toBe('<w:r><w:t>hello world</w:t></w:r>');
  });

  it('applies italic and bold formatting', () => {
    const result = htmlToOoxmlRuns('<i>italic</i> and <b>bold</b>');
    expect(result).toContain('<w:rPr><w:i/></w:rPr>');
    expect(result).toContain('<w:t>italic</w:t>');
    expect(result).toContain('<w:rPr><w:b/></w:rPr>');
    expect(result).toContain('<w:t>bold</w:t>');
  });

  it('decodes HTML entities without double-encoding', () => {
    // citeproc outputs &amp; for &, &#x2013; for en-dash
    const result = htmlToOoxmlRuns('Smith &amp; Jones, 2020&#x2013;2021');
    expect(result).toContain('Smith &amp; Jones, 2020\u20132021');
    // Must NOT contain double-encoded &amp;amp;
    expect(result).not.toContain('&amp;amp;');
  });

  it('decodes &nbsp; as non-breaking space', () => {
    const result = htmlToOoxmlRuns('a&nbsp;b');
    expect(result).toContain('a\u00A0b');
  });

  it('decodes numeric character references', () => {
    // &#8211; is en-dash, &#39; is apostrophe
    const result = htmlToOoxmlRuns('2020&#8211;2021 it&#39;s');
    expect(result).toContain('2020\u20132021');
    expect(result).toContain("it's");
  });

  it('handles nested nocase span inside small-caps span', () => {
    // small-caps wraps nocase: closing nocase should not clear small-caps
    const html = '<span style="font-variant:small-caps;">BEFORE<span class="nocase">inner</span>AFTER</span>';
    const result = htmlToOoxmlRuns(html);
    // All three text segments should have smallCaps
    expect(result).toContain('<w:smallCaps/>');
    // "AFTER" must still have smallCaps
    const afterMatch = result.match(/<w:r>(<w:rPr>.*?<\/w:rPr>)?<w:t>AFTER<\/w:t><\/w:r>/);
    expect(afterMatch).not.toBeNull();
    expect(afterMatch![0]).toContain('<w:smallCaps/>');
  });

  it('clears small-caps when its own span closes', () => {
    const html = '<span style="font-variant:small-caps;">caps</span>normal';
    const result = htmlToOoxmlRuns(html);
    // "normal" should NOT have smallCaps
    const normalMatch = result.match(/<w:r>(<w:rPr>.*?<\/w:rPr>)?<w:t>normal<\/w:t><\/w:r>/);
    expect(normalMatch).not.toBeNull();
    expect(normalMatch![0]).not.toContain('<w:smallCaps/>');
  });

  it('handles mixed superscript and italic', () => {
    const result = htmlToOoxmlRuns('<sup><i>text</i></sup>');
    expect(result).toContain('<w:i/>');
    expect(result).toContain('<w:vertAlign w:val="superscript"/>');
    expect(result).toContain('<w:t>text</w:t>');
  });
});

describe('bibliographyEntryAsShown', () => {
  // As citeproc writes an entry, and HTML lays it out
  const runs = (html: string) => htmlToOoxmlRuns(bibliographyEntryAsShown(html));

  it('writes a number in the margin, and the text beside it after a tab', () => {
    expect(runs('  <div class="csl-entry">\n    <div class="csl-left-margin">1. </div><div class="csl-right-inline">Doe J. <i>Title</i>.</div>\n  </div>\n'))
      .toBe('<w:r><w:t>1.</w:t><w:tab/></w:r><w:r><w:t xml:space="preserve">Doe J. </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>Title</w:t></w:r><w:r><w:t>.</w:t></w:r>');
  });

  it.each([
    ['a block', '  <div class="csl-entry">Doe J. Title.\n\n    <div class="csl-block">A note.</div>\n</div>\n'],
    ['an indented line', '  <div class="csl-entry">Doe J. Title.<div class="csl-indent">A note.</div>\n  </div>\n'],
  ])('writes %s on a line of its own', (_name, html) => {
    expect(runs(html)).toBe('<w:r><w:t>Doe J. Title.</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>A note.</w:t></w:r>');
  });

  it('runs whitespace together into one space, across formatting', () => {
    expect(runs('<div class="csl-entry">A <i> B\t</i>\n C </div>'))
      .toBe('<w:r><w:t xml:space="preserve">A </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">B </w:t></w:r><w:r><w:t>C</w:t></w:r>');
  });

  it('keeps a non-breaking space, which HTML shows', () => {
    expect(runs('<div class="csl-entry">A\u00A0 \u00A0 B</div>')).toBe('<w:r><w:t>A\u00A0 \u00A0 B</w:t></w:r>');
  });
});

describe('htmlToOoxmlRuns formatting citeproc writes', () => {
  // citeproc turns off an outer element's formatting with a span inside it
  const t = (rPr: string, text: string) => '<w:r>' + (rPr ? '<w:rPr>' + rPr + '</w:rPr>' : '') + textElements(text) + '</w:r>';

  it.each([
    ['normal text in italic', '<i>a <span style="font-style:normal;">b</span> c</i>', t('<w:i/>', 'a ') + t('', 'b') + t('<w:i/>', ' c')],
    ['italic in italic', '<i>a <i>b</i> c</i>', t('<w:i/>', 'a ') + t('<w:i/>', 'b') + t('<w:i/>', ' c')],
    ['oblique', '<em>a</em>', t('<w:i/>', 'a')],
    ['normal weight in bold', '<b>a <span style="font-weight:normal;">b</span></b>', t('<w:b/>', 'a ') + t('', 'b')],
    ['normal small caps in small caps', '<span style="font-variant:small-caps;">a <span style="font-variant:normal;">b</span> c</span>',
      t('<w:smallCaps/>', 'a ') + t('', 'b') + t('<w:smallCaps/>', ' c')],
    ['an underline', '<span style="text-decoration:underline;">a</span>', t('<w:u w:val="single"/>', 'a')],
    ['no underline in an underline', '<span style="text-decoration:underline;">a <span style="text-decoration:none;">b</span></span>',
      t('<w:u w:val="single"/>', 'a ') + t('', 'b')],
    ['the baseline in a superscript', '<sup>a<span style="baseline">b</span></sup>', t('<w:vertAlign w:val="superscript"/>', 'a') + t('', 'b')],
    ['the baseline in a subscript', '<sub>a<span style="baseline">b</span></sub>', t('<w:vertAlign w:val="subscript"/>', 'a') + t('', 'b')],
    ['italic in normal text in italic', '<i>a <span style="font-style:normal;">b <i>c</i></span></i>', t('<w:i/>', 'a ') + t('', 'b ') + t('<w:i/>', 'c')],
  ])('writes %s', (_name, html, expected) => {
    expect(htmlToOoxmlRuns(html)).toBe(expected);
  });

  it('writes a title in an italic title as roman, as citeproc formats it', async () => {
    const bibtex = '@book{b,\n  author = {Smith, Sam},\n  title = {The <i>Origin</i> of Species},\n  publisher = {Press},\n  year = {2019}\n}\n';
    const { docx } = await convertMdToDocx('A [@b].\n', { bibtex });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    const entry = xml.match(/<w:pStyle w:val="Bibliography"\/>.*?<\/w:p>/)![0];
    expect(entry).toContain('<w:r><w:t>Origin</w:t></w:r>');
    expect(entry).toContain('<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve"> of Species</w:t></w:r>');
  });
});

describe('per-item suppress-author', () => {
  const smithEntry: BibtexEntry = {
    type: 'article',
    key: 'smith2020',
    fields: new Map([['author', 'Smith, John'], ['year', '2020']]),
  };
  const doeEntry: BibtexEntry = {
    type: 'book',
    key: 'doe2021',
    fields: new Map([['author', 'Doe, Jane'], ['year', '2021']]),
  };

  function makeEntries() {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', smithEntry);
    entries.set('doe2021', doeEntry);
    return entries;
  }

  it('mixed suppress first: [-@smith; @jones] suppresses only smith', () => {
    const entries = makeEntries();
    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = {
      keys: ['smith2020', 'doe2021'],
      text: '-@smith2020; doe2021',
      modifiers: [{ suppressed: true }, {}],
    };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);
    const csl = extractCsl(result.xml);
    expect(csl).toBeDefined();
    expect(csl.citationItems[0]['suppress-author']).toBe(true);
    expect(csl.citationItems[1]['suppress-author']).toBeUndefined();
  });

  it('mixed suppress second: [@smith; -@jones] suppresses only jones', () => {
    const entries = makeEntries();
    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = {
      keys: ['smith2020', 'doe2021'],
      text: 'smith2020; -@doe2021',
      modifiers: [{}, { suppressed: true }],
    };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);
    const csl = extractCsl(result.xml);
    expect(csl).toBeDefined();
    expect(csl.citationItems[0]['suppress-author']).toBeUndefined();
    expect(csl.citationItems[1]['suppress-author']).toBe(true);
  });

  it('no suppress: [@smith; @jones] has no suppress-author on either', () => {
    const entries = makeEntries();
    const usedIds = new Set<string>();
    const itemIdMap = new Map<string, string | number>();
    const run = {
      keys: ['smith2020', 'doe2021'],
      text: 'smith2020; doe2021',
    };
    const result = generateCitation(run, entries, undefined, usedIds, itemIdMap);
    const csl = extractCsl(result.xml);
    expect(csl).toBeDefined();
    expect(csl.citationItems[0]['suppress-author']).toBeUndefined();
    expect(csl.citationItems[1]['suppress-author']).toBeUndefined();
  });

  it('fallback text: per-key suppress produces year-only for suppressed key', () => {
    const entries = makeEntries();
    const result = generateFallbackText(
      ['smith2020', 'doe2021'],
      entries,
      [{ suppressed: true }, {}]
    );
    // smith2020 is suppressed → year only; doe2021 is not → "Doe 2021"
    expect(result).toBe('(2020; Doe 2021)');
  });

  it('fallback text: suppress second key only', () => {
    const entries = makeEntries();
    const result = generateFallbackText(
      ['smith2020', 'doe2021'],
      entries,
      [{}, { suppressed: true }]
    );
    // smith2020 normal → "Smith 2020"; doe2021 suppressed → year only
    expect(result).toBe('(Smith 2020; 2021)');
  });
});

describe('parseMd per-item suppress-author', () => {
  function findCitationRun(tokens: ReturnType<typeof parseMd>): MdRun | undefined {
    for (const tok of tokens) {
      if (tok.runs) {
        const run = tok.runs.find(r => r.type === 'citation');
        if (run) return run;
      }
    }
    return undefined;
  }

  it('[-@smith; @jones] suppresses smith only', () => {
    const tokens = parseMd('[-@smith2020; @doe2021]');
    const run = findCitationRun(tokens);
    expect(run).toBeDefined();
    expect(run!.keys).toEqual(['smith2020', 'doe2021']);
    expect(run!.modifiers?.map(m => m.suppressed)).toEqual([true, false]);
  });

  it('[@smith; -@jones] suppresses jones only', () => {
    const tokens = parseMd('[@smith2020; -@doe2021]');
    const run = findCitationRun(tokens);
    expect(run).toBeDefined();
    expect(run!.keys).toEqual(['smith2020', 'doe2021']);
    expect(run!.modifiers?.map(m => m.suppressed)).toEqual([false, true]);
  });

  it('[@smith; @jones] suppresses neither author', () => {
    const tokens = parseMd('[@smith2020; @doe2021]');
    const run = findCitationRun(tokens);
    expect(run).toBeDefined();
    expect(run!.keys).toEqual(['smith2020', 'doe2021']);
    expect(run!.modifiers).toBeUndefined();
  });

  it('[-@smith] single suppress still works', () => {
    const tokens = parseMd('[-@smith2020]');
    const run = findCitationRun(tokens);
    expect(run).toBeDefined();
    expect(run!.keys).toEqual(['smith2020']);
    expect(run!.modifiers?.map(m => m.suppressed)).toEqual([true]);
  });

  it('[@smith] single normal keeps the author', () => {
    const tokens = parseMd('[@smith2020]');
    const run = findCitationRun(tokens);
    expect(run).toBeDefined();
    expect(run!.keys).toEqual(['smith2020']);
    expect(run!.modifiers).toBeUndefined();
  });

  it('[-@smith; -@jones] all suppressed', () => {
    const tokens = parseMd('[-@smith2020; -@doe2021]');
    const run = findCitationRun(tokens);
    expect(run).toBeDefined();
    expect(run!.keys).toEqual(['smith2020', 'doe2021']);
    expect(run!.modifiers?.map(m => m.suppressed)).toEqual([true, true]);
  });
});
describe('citation prefixes', () => {
  function findCitationRun(tokens: ReturnType<typeof parseMd>): MdRun | undefined {
    for (const tok of tokens) {
      if (tok.runs) {
        const run = tok.runs.find(r => r.type === 'citation');
        if (run) return run;
      }
    }
    return undefined;
  }

  function makeEntries() {
    const entries = new Map<string, BibtexEntry>();
    entries.set('smith2020', { type: 'article', key: 'smith2020', fields: new Map([['author', 'Smith, John'], ['year', '2020']]) });
    entries.set('doe2021', { type: 'book', key: 'doe2021', fields: new Map([['author', 'Doe, Jane'], ['year', '2021']]) });
    return entries;
  }

  it('parses a prefix before the first key', () => {
    const run = findCitationRun(parseMd('[e.g., @smith2020; @doe2021]'));
    expect(run).toBeDefined();
    expect(run!.keys).toEqual(['smith2020', 'doe2021']);
    expect(run!.modifiers?.map(m => m.prefix)).toEqual(['e.g.,', '']);
    expect(run!.text).toBe('e.g., @smith2020; @doe2021');
  });

  it('parses per-item prefixes alongside locators and suppress-author', () => {
    const run = findCitationRun(parseMd('[see @smith2020, p. 4; see also -@doe2021]'));
    expect(run!.keys).toEqual(['smith2020', 'doe2021']);
    expect(run!.modifiers?.map(m => m.prefix)).toEqual(['see', 'see also']);
    expect(run!.modifiers![0].locator).toBe('p. 4');
    expect(run!.modifiers?.map(m => m.suppressed)).toEqual([false, true]);
  });

  it('leaves unprefixed citations without prefixes', () => {
    const run = findCitationRun(parseMd('[@smith2020; @doe2021]'));
    expect(run!.modifiers?.map(m => m.prefix)).toBeUndefined();
  });

  it.each([
    ['an email address', '[write to me@example.com]'],
    ['link text mentioning someone', '[see @smith2020](https://example.com)'],
    ['reference link text', '[see @smith2020][ref]'],
    ['a key only after the first item', '[see above; @smith2020]'],
    ['an @ that does not start a key', '[5 @ 3]'],
    ['an @ inside a code span', '[see `git show @HEAD`]'],
    ['a prefix with CriticMarkup', '[see {++new++} @smith2020]'],
    ['a prefix with emphasis', '[see *also* @smith2020]'],
    ['emphasis around the key', '[*see @smith2020*]'],
    ['math around the key', '[see $x @smith2020$]'],
    ['an escaped @', '[see \\@smith2020]'],
    ['a shortcut reference link', '[see \\@smith2020]\n\n[see \\@smith2020]: https://example.com'],
  ])('does not treat %s as a citation', (_label, md) => {
    expect(findCitationRun(parseMd(md))).toBeUndefined();
  });

  it.each([
    ['[for n = 10, see @smith2020]', 'for n = 10, see'],
    ['[p < .05 in @smith2020]', 'p < .05 in'],
    ['[Smith & Jones, see @smith2020]', 'Smith & Jones, see'],
    ['[see \\*also\\* @smith2020]', 'see *also*'],
    ['[see https://example.com and @smith2020]', 'see https://example.com and'],
    ['[see https://example.com/a\\_b%20c @smith2020]', 'see https://example.com/a_b%20c'],
  ])('accepts punctuation that is not formatting: %s', (md, prefix) => {
    const run = findCitationRun(parseMd(md));
    expect(run!.keys).toEqual(['smith2020']);
    expect(run!.modifiers?.map(m => m.prefix)).toEqual([prefix]);
  });

  it.each([
    // The scan for a link's text past the equation read the ` left open,
    // which marked the code span before it as having no closer
    ['a citation whose prefix starts an equation past its ]', '[see $a @smith2020]$ and `code` with `open', true, false],
    ['a link whose text holds such an equation', '[see $a @smith2020]$](u) and `code` with `open', false, true],
    ['no citation', 'see and `code` with `open', false, false],
  ])('keeps the code span after %s, before a ` left open', (_name, md, cites, links) => {
    const runs = parseMd(md).flatMap(t => t.runs);
    expect(runs.filter(r => r.code).map(r => r.text)).toEqual(['code']);
    expect(findCitationRun(parseMd(md)) !== undefined).toBe(cites);
    expect(runs.some(r => r.href === 'u')).toBe(links);
  });

  it.each([
    ['CriticMarkup', '[see {++a @smith2020]++}](u)'],
    ['a tag', '[see <span title=" @smith2020]">a](u)'],
    ['an equation, then another in the link\'s text', '[see $a @smith2020]$ $b$](u)'],
  ])('reads a citation whose prefix starts %s past its ], as main does', (_name, md) => {
    // The scan for a link's text reads only equations, code, escapes and
    // plain text, so each citation's reads its own part of the text
    expect(findCitationRun(parseMd(md))?.keys).toEqual(['smith2020']);
  });

  it.each([
    // markdown-it reads no link after the ], so neither did export
    ['a reference no definition names', '[see $a @smith2020]$][missing]', ['smith2020'], false],
    ['a destination that ( ) doesn\'t close', '[see $a @smith2020]$](a b c) d', ['smith2020'], false],
    ['a [ in the label', '[see $a @smith2020]$][a[b]', ['smith2020'], false],
    ['code holding a ] in the label', '[see $a @smith2020]$][`a]b`]\n\n[`a]: u', ['smith2020'], false],
    ['a defined reference', '[see $a @smith2020]$][r]\n\n[r]: https://example.com', undefined, true],
    ['a destination and a title', '[see $a @smith2020]$](u "t")', undefined, true],
  ])('reads a citation whose prefix starts an equation past its ], then %s, as markdown-it reads a link there', (_name, md, keys, links) => {
    expect(findCitationRun(parseMd(md))?.keys).toEqual(keys);
    expect(parseMd(md).flatMap(t => t.runs).some(r => r.href !== undefined)).toBe(links);
  });

  it.each([
    // Each scan ran markdown-it's rule for <? on the rest of the text
    ['a <? left open', (n: number) => '[see <?a @x] '.repeat(n)],
    ['a $ left open', (n: number) => '[see $a @x] '.repeat(n)],
    ['a ` left open', (n: number) => '[see `a @x] '.repeat(n)],
    ['a {++ left open', (n: number) => '[see {++a @x] '.repeat(n)],
  ])('reads citations whose prefix has %s in time linear in their number', (_name, input) => {
    expect(findCitationRun(parseMd(input(2)))?.keys).toEqual(['x']);
    const time = (n: number) => {
      const text = input(n);
      return fastestRun(() => parseMd(text));
    };
    expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
  }, 60000);

  it('treats the key as opaque, so underscores in it are not emphasis', () => {
    const run = findCitationRun(parseMd('[see @_smith2020_]'));
    expect(run!.keys).toEqual(['_smith2020_']);
    expect(run!.modifiers?.map(m => m.prefix)).toEqual(['see']);
  });

  it('rejects an explicit autolink in the prefix', () => {
    expect(findCitationRun(parseMd('[see <https://example.com> @smith2020]'))).toBeUndefined();
  });

  it('keeps the link for a shortcut reference link', () => {
    const runs = parseMd('[see \\@smith2020]\n\n[see \\@smith2020]: https://example.com').flatMap(t => t.runs);
    expect(runs.some(r => r.href === 'https://example.com')).toBe(true);
  });

  it('reads a citation, not a shortcut link, where a definition has its label', () => {
    // As Pandoc does (see link-definitions.ts)
    const runs = parseMd('[see @smith2020]\n\n[see @smith2020]: https://example.com').flatMap(t => t.runs);
    expect(runs.filter(r => r.type === 'citation')).toHaveLength(2);
  });

  it('accepts a non-ASCII key after a prefix', () => {
    const run = findCitationRun(parseMd('[see @Öztürk2020]'));
    expect(run!.keys).toEqual(['Öztürk2020']);
    expect(run!.modifiers?.map(m => m.prefix)).toEqual(['see']);
  });

  it('keeps distinct prefixes when a cluster repeats a key', () => {
    const run = findCitationRun(parseMd('[see @smith2020; compare @smith2020]'));
    expect(run!.keys).toEqual(['smith2020', 'smith2020']);
    expect(run!.modifiers?.map(m => m.prefix)).toEqual(['see', 'compare']);

    const csl = extractCsl(generateCitation(run!, makeEntries(), undefined, new Set(), new Map()).xml);
    expect(csl.citationItems.map((item: { prefix?: string }) => item.prefix)).toEqual(['see', 'compare']);
  });

  it('keeps prefixes with their items when some keys are missing', () => {
    const run = findCitationRun(parseMd('[e.g., @absent, p. 4; see @smith2020]'))!;
    const result = generateCitation(run, makeEntries(), undefined, new Set(), new Map());
    const csl = extractCsl(result.xml);
    expect(csl.citationItems.map((item: { prefix?: string }) => item.prefix)).toEqual(['see']);
    expect(result.xml).toContain('[e.g., @absent, p. 4]');
    expect(result.missingKeys).toEqual(['absent']);
  });

  it('starts the citation at an inner bracket rather than swallowing it as prefix', () => {
    const run = findCitationRun(parseMd('[aside [@smith2020]'));
    expect(run!.keys).toEqual(['smith2020']);
    expect(run!.modifiers?.map(m => m.prefix)).toBeUndefined();
  });

  it('writes the prefix to the Zotero citation item and keeps the cluster unsorted', () => {
    const run = { keys: ['smith2020', 'doe2021'], text: 'e.g., @smith2020; @doe2021', modifiers: [{ prefix: 'e.g.,' }, {}] };
    const csl = extractCsl(generateCitation(run, makeEntries(), undefined, new Set(), new Map()).xml);
    expect(csl.citationItems[0].prefix).toBe('e.g.,');
    expect(csl.citationItems[1].prefix).toBeUndefined();
    expect(csl.properties.unsorted).toBe(true);
    expect(csl.properties.plainCitation).toBe('(e.g., Smith 2020; Doe 2021)');
  });

  it('does not mark unprefixed clusters unsorted', () => {
    const run = { keys: ['smith2020', 'doe2021'], text: '@smith2020; @doe2021' };
    const csl = extractCsl(generateCitation(run, makeEntries(), undefined, new Set(), new Map()).xml);
    expect(csl.properties.unsorted).toBeUndefined();
  });

  it('keeps the prefix in plain text for missing keys', () => {
    const run = { keys: ['john'], text: 'TODO ask @john', modifiers: [{ prefix: 'TODO ask' }] };
    const result = generateCitation(run, makeEntries());
    expect(result.xml).toContain('[TODO ask @john]');
    expect(result.missingKeys).toEqual(['john']);
  });

  it('fallback text: prefix precedes the author, or the year when suppressed', () => {
    const modifiers = [{ prefix: 'e.g.,' }, { prefix: 'cf.', suppressed: true }];
    expect(generateFallbackText(['smith2020', 'doe2021'], makeEntries(), modifiers))
      .toBe('(e.g., Smith 2020; cf. 2021)');
  });
});

describe('a BibTeX field wrapped across lines', () => {
  // Its line end and indentation went to citeproc, which wrote them as
  // no-break spaces, a gap in the bibliography and in a note's citation
  const bibtex = '@book{b,\n  author = {Smith,\n    Sam},\n  title = {A long title that\n           wraps onto a second line},\n  publisher = {Press},\n  year = {2019}\n}\n';

  it.each(['apa', 'chicago-notes-bibliography'])('shows one space in %s', style => {
    const engine = createCiteprocEngine(parseBibtex(bibtex), style)!;
    engine.updateItems(['b']);
    const entry = renderBibliography(engine)!.entries[0];
    expect(entry).toMatch(/that wraps/i);
    expect(entry).not.toContain('\u00A0');
    expect(renderCitationText(engine, ['b'])).not.toContain('\u00A0');
  });
});

describe('BibTeX text symbols in citeproc\'s data', () => {
  const names = (author: string) => buildItemData(parseBibtex('@book{b,\n  author = {' + author + '}\n}').get('b')!).author;

  // Names stay as main reads them: BibTeX splits them, and reads a word's
  // case, before TeX reads a command, and serializeBibtex would have to
  // write them back as they were read
  it.each([
    ['a letter in a group', String.raw`J{\o}rgensen, Jens`, [{ family: String.raw`J{\o}rgensen`, given: 'Jens' }]],
    ['a letter with an empty group', String.raw`\O{}stergaard, Ole`, [{ family: String.raw`\O{}stergaard`, given: 'Ole' }]],
    ['a letter before an and', String.raw`Gau\ss and Doe, Jane`, [{ family: String.raw`Gau\ss` }, { family: 'Doe', given: 'Jane' }]],
    ['a letter before a control space', String.raw`{Gau\ss\ Inc.}`, [{ literal: String.raw`Gau\ss\ Inc.` }]],
    ['an escaped backslash before letters', String.raw`\\ss`, [{ family: String.raw`\ss` }]],
    ['a special character of a letter BibTeX\'s table hasn\'t', String.raw`{\dh}orsteinn Meier, Hans`, [{ family: String.raw`{\dh}orsteinn Meier`, given: 'Hans' }]],
    ['a special character that holds more than its command', String.raw`Hans {\O x}rsted Meier`, [{ given: String.raw`Hans {\O x}rsted`, family: 'Meier' }]],
    ['a letter as a command\'s second argument', String.raw`John \textcolor{red}{\O}`, [{ family: String.raw`\textcolor{red}{\O}`, given: 'John' }]],
  ])('reads %s in a name as before', (_name, author, expected) => {
    expect(names(author)).toEqual(expected);
  });

  // Guard: a name with a text symbol's command, which a saved bibliography
  // would change if the parser read it and serializeBibtex wrote it as text
  it('reads a name with a text symbol\'s command the same once serializeBibtex writes it', () => {
    const once = parseBibtex('@book{b,\n  author = {Stra{\\ss}e, Anna and J{\\o}rgensen, Jens}\n}');
    const twice = parseBibtex(serializeBibtex(once));
    expect(buildItemData(twice.get('b')!).author).toEqual(buildItemData(once.get('b')!).author);
  });

  // T1 and T4 of the BibTeX audit
  it('shows text symbols in a bibliography as the characters LaTeX prints', () => {
    const bib = String.raw`@book{b,
  author = {Strasse, Anna},
  title = {{\AA}ngstr{\"o}m\textregistered{} and \dag{} y},
  publisher = {Stra{\ss}e},
  year = {2019}
}
`;
    const engine = createCiteprocEngine(parseBibtex(bib), 'apa')!;
    engine.updateItems(['b']);
    const html = renderBibliography(engine)!.entries[0];
    expect(html).toContain('Ångström® and † y');
    expect(html).toContain('Straße');
    expect(html).not.toContain('\\');
  });

  // Guard: a bracket's command, which, read as the bracket, would complete
  // a tag citeproc reads, so it set x in italic and dropped the tag
  it('shows a tag a bracket\'s command would complete as it was written, not as italic', () => {
    const bib = '@book{b,\n  title = {<i\\textgreater{}x</i\\textgreater{}},\n  publisher = {P},\n  year = {2019}\n}\n';
    const engine = createCiteprocEngine(parseBibtex(bib), 'apa')!;
    engine.updateItems(['b']);
    const html = renderBibliography(engine)!.entries[0];
    expect(html).toContain('textgreater');
    expect(html).not.toContain('<i>x</i>');
  });
});

describe('BibTeX ties, empty groups and \\url in names', () => {
  const names = (author: string) => buildItemData(parseBibtex('@book{b,\n  author = {' + author + '}\n}').get('b')!).author;

  // A tie is a space: BibTeX splits a name's words at one once it has
  // split the names, and TeX shows one as a space, in a group too
  it.each([
    ['ties between initials', String.raw`D.~E. Knuth`, [{ family: 'Knuth', given: 'D. E.' }]],
    ['ties around a von part', String.raw`Jean~de~La~Fontaine`, [{ family: 'La Fontaine', given: 'Jean', 'dropping-particle': 'de' }]],
    ['a tie in a group', String.raw`{Jean~Paul} Sartre`, [{ family: 'Sartre', given: 'Jean Paul' }]],
    ['a tie in a name in one group', String.raw`{Barnes~Noble}`, [{ literal: 'Barnes Noble' }]],
    ['a tie after a comma', String.raw`Knuth, Donald~E.`, [{ family: 'Knuth', given: 'Donald E.' }]],
  ])('reads %s in a name as spaces', (_name, author, expected) => {
    expect(names(author)).toEqual(expected);
  });

  it.each([
    ['a tilde\'s accent on nothing', String.raw`X \~{}Y`, [{ family: String.raw`\~{}Y`, given: 'X' }]],
    ['a tilde\'s command', String.raw`X \textasciitilde{}Y`, [{ family: '~Y', given: 'X' }]],
    ['a tilde\'s command by a tie', String.raw`A~B \textasciitilde{}C, D`, [{ family: 'A B ~C', given: 'D' }]],
    ['a tilde\'s command in a group', String.raw`{Research \textasciitilde{} Development}`, [{ literal: 'Research ~ Development' }]],
    ['a private-use character', 'Roe\uE000, Rick', [{ family: 'Roe\uE000', given: 'Rick' }]],
    ['a private-use character by a tilde\'s command', String.raw`Roe\textasciitilde{}`+'\uE000, Rick', [{ family: 'Roe~\uE000', given: 'Rick' }]],
    ['a tilde\'s accent', String.raw`Mu\~{n}oz, Ana`, [{ family: 'Muñoz', given: 'Ana' }]],
    ['a tilde\'s accent without braces', String.raw`Mu\~noz, Ana`, [{ family: 'Muñoz', given: 'Ana' }]],
    ['two names without ties', 'Doe, Jane and Smith, John', [{ family: 'Doe', given: 'Jane' }, { family: 'Smith', given: 'John' }]],
    ['a name with and in one group', '{Barnes and Noble}', [{ literal: 'Barnes and Noble' }]],
    ['an empty group between hyphens', String.raw`Smith-{}-Jones`, [{ family: 'Smith--Jones' }]],
    ['a \\url', String.raw`\url{a_b}, John`, [{ family: String.raw`\url{a_b}`, given: 'John' }]],
  ])('reads %s in a name as before', (_name, author, expected) => {
    expect(names(author)).toEqual(expected);
  });
});

describe('BibTeX dashes and quotes in citeproc\'s data', () => {
  const names = (author: string) => buildItemData(parseBibtex('@book{b,\n  author = {' + author + '}\n}').get('b')!).author;

  // Names stay as main reads them (see 'BibTeX ties, empty groups and \url
  // in names')
  it.each([
    ['dashes and quotes', "Smith--Jones, ``Ann''", [{ family: 'Smith-Jones', given: "``Ann''" }]],
    ['an em dash', 'Smith---Jones', [{ family: 'Smith-Jones' }]],
    ['two apostrophes', "O''Brien, Ann", [{ family: "O''Brien", given: 'Ann' }]],
  ])('reads %s in a name as before', (_name, author, expected) => {
    expect(names(author)).toEqual(expected);
  });

  // citeproc showed 1--10, ``A'' and 1990--2000---now as written
  it('shows dashes and quotes in a bibliography as TeX prints them', () => {
    const bib = "@article{b,\n  author = {Doe, Ann},\n  title = {``A'' and 1990--2000---now},\n  journal = {J},\n  volume = {3},\n  number = {1--2},\n  pages = {1--10},\n  year = {2019}\n}\n";
    const engine = createCiteprocEngine(parseBibtex(bib), 'apa')!;
    engine.updateItems(['b']);
    expect(renderBibliography(engine)!.entries[0]).toContain('“A” and 1990–2000—now. <i>J</i>, <i>3</i>(1–2), 1–10.');
  });

  it('shows a page range with a hyphen as before', () => {
    const bib = '@article{b,\n  author = {Doe, Ann},\n  title = {T},\n  journal = {J},\n  pages = {1-10},\n  year = {2019}\n}\n';
    const engine = createCiteprocEngine(parseBibtex(bib), 'apa')!;
    engine.updateItems(['b']);
    expect(renderBibliography(engine)!.entries[0]).toContain('<i>J</i>, 1–10.');
  });
});

describe('BibTeX values as TeX in citeproc\'s data', () => {
  // Guard: the parser keeps a value's escaped braces, backslashes and
  // dollar signs escaped as TeX, which citeproc reads as text, as before
  it('shows escaped braces, backslashes and dollar signs, and groups, in a bibliography as before', () => {
    const bib = String.raw`@book{b,
  author = {Doe, Ann},
  title = {A \{x\} {y} a\\b \$5 \textsc{z}},
  publisher = {{P} \& \{Q\}},
  year = {2019}
}
`;
    const engine = createCiteprocEngine(parseBibtex(bib), 'apa')!;
    engine.updateItems(['b']);
    expect(renderBibliography(engine)!.entries[0]).toContain(String.raw`<i>A {x} y a\b $5 \textsc{z}</i>. P &#38; {Q}.`);
  });
});

describe('BibTeX groups in citeproc\'s data', () => {
  // A group's braces, which keep its case in BibTeX, reached citeproc as
  // text, which showed them, as The {RNA} of {iPhone} users
  const entry = (fields: string) => parseBibtex('@book{b,\n' + fields + '\n}').get('b')!;
  const NOCASE = '<span class="nocase">';

  it('writes a group in a title as one that keeps its case', () => {
    const data = buildItemData(entry('  title = {The {RNA} of {iPhone} users},\n  journal = {{IEEE} Letters},\n  series = {{ACM} Series}'));
    expect(data.title).toBe('The ' + NOCASE + 'RNA</span> of ' + NOCASE + 'iPhone</span> users');
    expect(data['container-title']).toBe(NOCASE + 'IEEE</span> Letters');
    expect(data['collection-title']).toBe(NOCASE + 'ACM</span> Series');
  });

  it('writes a group in a publisher, address, institution and note as one that keeps its case', () => {
    const data = buildItemData(parseBibtex(String.raw`@techreport{r,
  institution = {Research \{West\} {RNA} Lab},
  publisher = {{ACM} Press},
  address = {{New} York},
  note = {{PMID:} 123}
}`).get('r')!);
    expect([data.publisher, data['publisher-place'], data.note]).toEqual([NOCASE + 'ACM</span> Press', NOCASE + 'New</span> York', NOCASE + 'PMID:</span> 123']);
    expect(data['x-institution']).toBe('Research {West} ' + NOCASE + 'RNA</span> Lab');
  });

  it('writes a group in a name, and in a field citeproc reads as a number, as its text', () => {
    const data = buildItemData(parseBibtex(String.raw`@techreport{r,
  institution = {Research \{West\} {RNA} Lab},
  number = {{S}2},
  pages = {{e}101}
}`).get('r')!);
    expect(data.author).toEqual([{ literal: 'Research {West} RNA Lab' }]);
    expect([data.issue, data.page]).toEqual(['S2', 'e101']);
  });

  it('keeps a note with citeproc\'s own field in braces as it is, which citeproc reads', () => {
    const entries = parseBibtex('@book{b,\n  author = {Doe, Jane},\n  title = {T},\n  note = {Reprint {:original-date: 1850} of {RNA}},\n  year = {2020}\n}');
    expect(buildItemData(entries.get('b')!).note).toBe('Reprint {:original-date: 1850} of {RNA}');
    const engine = createCiteprocEngine(entries, 'apa')!;
    engine.updateItems(['b']);
    expect(renderBibliography(engine)!.entries[0]).toContain('(Original work published 1850)');
  });

  it.each([
    ['an escaped brace', String.raw`Sets \{a,b\} of {RNA}`, 'Sets {a,b} of ' + NOCASE + 'RNA</span>'],
    ['an escaped backslash before a group', String.raw`a\\{RNA}`, 'a\\' + NOCASE + 'RNA</span>'],
    ['escaped dollars, which start no math', String.raw`Costs \$5 to {RNA} \$6`, 'Costs $5 to ' + NOCASE + 'RNA</span> $6'],
    ['groups side by side', '{RNA}{iPhone}', NOCASE + 'RNA</span>' + NOCASE + 'iPhone</span>'],
    ['a group in a group', 'a {The {RNA}} b', 'a ' + NOCASE + 'The RNA</span> b'],
    ['a brace that pairs with none', String.raw`\{x} {RNA}`, '{x} ' + NOCASE + 'RNA</span>'],
    ['brackets with no command before them', '[x] {RNA}', '[x] ' + NOCASE + 'RNA</span>'],
  ])('writes %s in a title as its text, apart from a group', (_name, title, expected) => {
    expect(buildItemData(entry('  title = {' + title + '}')).title).toBe(expected);
  });

  // Which TeX reads otherwise than as text, so they stay as main wrote them
  it.each([
    ['a command\'s argument', String.raw`A \foo{B} c of {RNA}`, String.raw`A \foo{B} c of ` + NOCASE + 'RNA</span>'],
    ['a command\'s arguments one after another', String.raw`\textcolor{red} {x} {y} and {RNA}`, String.raw`\textcolor{red} {x} {y} and ` + NOCASE + 'RNA</span>'],
    ['a group with a command in it', String.raw`{\em x} {RNA}`, String.raw`{\em x} ` + NOCASE + 'RNA</span>'],
    ['math', String.raw`$x^{2}$ and {RNA}`, '$x^{2}$ and ' + NOCASE + 'RNA</span>'],
    // Which took a group after a star or brackets for text, as
    // \textcolor[rgb]1,0,0RNA
    ['a command\'s argument after brackets', String.raw`\textcolor[rgb]{1,0,0}{RNA} and {DNA}`, String.raw`\textcolor[rgb]{1,0,0}{RNA} and ` + NOCASE + 'DNA</span>'],
    ['a command\'s argument after its star', String.raw`\enquote*{RNA} and {DNA}`, String.raw`\enquote*{RNA} and ` + NOCASE + 'DNA</span>'],
    ['a command\'s argument after brackets and a space', String.raw`\foo[x] {y} and {DNA}`, String.raw`\foo[x] {y} and ` + NOCASE + 'DNA</span>'],
  ])('keeps %s in a title as written', (_name, title, expected) => {
    expect(buildItemData(entry('  title = {' + title + '}')).title).toBe(expected);
  });

  // Whose tags a span would cross, as <span class="nocase"><i>RNA</span>
  // study</i>, which citeproc showed as text
  it.each([
    ['a tag a group cuts in two', 'A {<i>RNA} study</i> of {DNA}', 'A {<i>RNA} study</i> of ' + NOCASE + 'DNA</span>'],
    ['a tag closed in a group it opened before', '<i>A {b</i> RNA} of {DNA}', '<i>A {b</i> RNA} of ' + NOCASE + 'DNA</span>'],
    ['a closing tag alone in a group', '<i>A {</i>}b of {DNA}', '<i>A {</i>}b of ' + NOCASE + 'DNA</span>'],
    ['a group with a whole tag in it', '{<i>RNA</i>} study', NOCASE + '<i>RNA</i></span> study'],
    ['a group in a tag', '<i>A {RNA}</i>', '<i>A ' + NOCASE + 'RNA</span></i>'],
  ])('writes %s in a title as citeproc reads it', (_name, title, expected) => {
    expect(buildItemData(entry('  title = {' + title + '}')).title).toBe(expected);
  });

  it('leaves a value with no TeX as it is', () => {
    expect(buildItemData({ type: 'book', key: 'b', fields: new Map([['title', 'A } b {c}']]) }).title).toBe('A } b {c}');
  });

  it.each([
    ['apa', 'The RNA of iPhone users and {x}. <i>IEEE Letters on RNA</i>'],
    ['chicago-author-date', '“The RNA of iPhone Users and {x}.” <i>IEEE Letters on RNA</i>'],
    ['ieee', '“The RNA of iPhone users and {x},” <i>IEEE letters on RNA</i>'],
  ])('shows groups in %s without their braces, in the case they have', (style, expected) => {
    const bib = String.raw`@article{a,
  author = {Doe, Jane and {World Org}},
  title = {The {RNA} of {iPhone} users and \{x\}},
  journal = {{IEEE} letters on {RNA}},
  year = {2020}
}`;
    const engine = createCiteprocEngine(parseBibtex(bib), style)!;
    engine.updateItems(['a']);
    const html = renderBibliography(engine)!.entries[0];
    expect(html).toContain(expected);
    expect(html).toContain('World Org');
  });

  // Which showed its braces, as {the iPhone} Press, and as its text, The
  // iPhone Press in chicago-author-date, which capitalizes a publisher
  it.each(['chicago-author-date', 'apa'])('keeps a group\'s case at the start of a publisher in %s', style => {
    const engine = createCiteprocEngine(parseBibtex('@book{b,\n  author = {Doe, Jane},\n  title = {T},\n  publisher = {{the iPhone} Press},\n  year = {2020}\n}'), style)!;
    engine.updateItems(['b']);
    expect(renderBibliography(engine)!.entries[0]).toContain('<i>T</i>. the iPhone Press.');
  });

  it('writes a citation\'s plain text as Word shows it', () => {
    const entries = parseBibtex('@book{b,\n  title = {The {RNA} of {iPhone} users},\n  publisher = {P},\n  year = {2021}\n}');
    const result = generateCitation({ keys: ['b'], text: '@b' }, entries, createCiteprocEngine(entries, 'apa')!);
    const csl = extractCsl(result.xml);
    const shown = [...result.xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(match => match[1]).join('');
    expect(csl.properties.plainCitation).toBe('(The RNA of iPhone Users, 2021)');
    expect(shown).toBe(csl.properties.plainCitation);
    expect(csl.citationItems[0].itemData.title).toBe('The ' + NOCASE + 'RNA</span> of ' + NOCASE + 'iPhone</span> users');
  });
});

describe('BibLaTeX\'s pubstate as citeproc\'s status', () => {
  // Which citeproc didn't get, so chicago-author-date showed a forthcoming
  // article with no volume or pages as "ahead of print", its term for one
  // with no status
  const status = (fields: string) => buildItemData(parseBibtex('@article{a,\n' + fields + '\n}').get('a')!).status;
  const NOCASE = '<span class="nocase">';
  // Display math's delimiter, two dollar signs together
  const DISPLAY = '$' + '$';

  it.each([
    ['inpreparation', 'in preparation'],
    ['submitted', 'submitted'],
    ['forthcoming', 'forthcoming'],
    ['inpress', 'in press'],
    ['prepublished', 'pre-published'],
  ])('reads biblatex\'s key %s as the state it names, as pandoc does', (key, expected) => {
    expect(status('  pubstate = {' + key + '}')).toBe(expected);
  });

  it.each([
    ['a state that is no key as written', 'under review', 'under review'],
    ['a key in another case as written', 'InPress', 'InPress'],
    ['a key with punctuation as written', 'inpress,', 'inpress,'],
    ['a key in a group as written', '{inpress} now', NOCASE + 'inpress</span> now'],
    ['a key among other words in a group as written', '{a inpress} inpress', NOCASE + 'a inpress</span> in press'],
    ['a key in a command\'s argument as written', String.raw`\emph{a inpress}`, String.raw`\emph{a inpress}`],
    ['a key among other words as its state', 'to appear inpress', 'to appear in press'],
  ])('reads %s, as pandoc does', (_name, pubstate, expected) => {
    expect(status('  pubstate = {' + pubstate + '}')).toBe(expected);
  });

  // Whose TeX the value's text has lost, as the group around the whole of
  // {{inpress}} or the \url of \url{inpress}, which read as in press
  it.each([
    ['a key in a group around the whole value as written', '{{inpress}}', 'inpress'],
    ['a key in a group around the whole value, with spaces, as written', '{ {inpress} }', 'inpress'],
    ['a key in a group around a quoted value as written', '"{inpress}"', NOCASE + 'inpress</span>'],
    ['a key in \\url\'s argument as written', String.raw`{\url{inpress}}`, 'inpress'],
    ['a key among other words in \\url\'s argument as written', String.raw`{\url{a inpress}}`, 'a inpress'],
    ['a key after a command\'s name, which TeX joins to it, as written', String.raw`{\emph inpress}`, String.raw`\emph inpress`],
    ['a key in math as written', '{$a inpress$}', '$a inpress$'],
    // Whose delimiters, two dollar signs together, each started and ended
    // math, so the key in it read as in press
    ['a key in display math as written', '{' + DISPLAY + 'a inpress b' + DISPLAY + '}', DISPLAY + 'a inpress b' + DISPLAY],
    ['a key with a tie as written', '{inpress~now}', 'inpress\u00A0now'],
    ['a key in quotes as its state', '"inpress"', 'in press'],
    ['a key with no braces or quotes as its state', 'inpress', 'in press'],
    ['a key with spaces around it as its state', '{  inpress  }', 'in press'],
    ['a key with an empty group in it as its state', '{in{}press}', 'in press'],
    ['a key with an empty group after it as its state', '{inpress{}}', 'in press'],
    ['a key after a command\'s empty group as its state', String.raw`{\ss{} inpress}`, '\u00DF in press'],
    ['a key after a command\'s argument as its state', String.raw`{\emph{x} inpress}`, String.raw`\emph{x} in press`],
    ['a key after display math as its state', '{' + DISPLAY + 'x' + DISPLAY + ' inpress}', DISPLAY + 'x' + DISPLAY + ' in press'],
    // Which the dollar sign that ends the first ends, as the parser reads it
    ['a key after inline math right after inline math as its state', '{$a$' + '$b$ inpress}', '$a$' + '$b$ in press'],
  ])('reads %s, as pandoc does', (_name, pubstate, expected) => {
    expect(status('  pubstate = ' + pubstate)).toBe(expected);
  });

  it('reads a pubstate\'s text as it is where it has changed since it was read, or wasn\'t', () => {
    const entry = parseBibtex('@article{a,\n  pubstate = {inpress}\n}').get('a')!;
    entry.fields.set('pubstate', 'inpress now');
    entry.texFields!.set('pubstate', 'inpress now');
    expect(buildItemData(entry).status).toBe('inpress now');
    expect(buildItemData({ type: 'article', key: 'a', fields: new Map([['pubstate', 'inpress']]) }).status).toBe('inpress');
  });

  it('reads a status field as written, where there is no pubstate', () => {
    expect(status('  status = {Accepted}')).toBe('Accepted');
    expect(status('  status = {inpress}')).toBe('inpress');
    expect(status('  status = {Accepted},\n  pubstate = {inpress}')).toBe('in press');
    expect(status('  status = {Accepted},\n  pubstate = {}')).toBe('Accepted');
    expect(status('  title = {T}')).toBeUndefined();
  });

  it('reads a pubstate in linear time', () => {
    const time = (n: number) => {
      const entry = parseBibtex('@article{a,\n  pubstate = {' + String.raw`inpress {a inpress} \emph{b inpress} `.repeat(n) + '}\n}').get('a')!;
      expect(buildItemData(entry).status!.startsWith('in press ' + NOCASE + 'a inpress</span> ' + String.raw`\emph{b inpress} in press`)).toBe(true);
      return fastestRun(() => buildItemData(entry));
    };
    expect(growthOverSixteenfold(time, 4000)).toBeLessThan(GROWTH_LIMIT);
  }, 60000);

  it.each([
    ['chicago-author-date', 'pubstate = {forthcoming}', '<i>American Economic Journal: Applied Economics</i>, Forthcoming. https://doi.org/10.1257/app.20240026.'],
    ['chicago-author-date', 'pubstate = {inpress}', '<i>American Economic Journal: Applied Economics</i>, In press. https://doi.org/10.1257/app.20240026.'],
    ['chicago-author-date', 'status = {Accepted}', '<i>American Economic Journal: Applied Economics</i>, Accepted. https://doi.org/10.1257/app.20240026.'],
    // A note is no state, to pandoc either
    ['chicago-author-date', 'note = {Forthcoming}', '<i>American Economic Journal: Applied Economics</i>, ahead of print. https://doi.org/10.1257/app.20240026.'],
    ['apa', 'pubstate = {inpress}', '<i>American Economic Journal: Applied Economics</i>. In press. https://doi.org/10.1257/app.20240026'],
  ])('shows the state in %s for %s as pandoc does', (style, field, expected) => {
    const bib = '@article{k,\n  author = {Kleven, Henrik},\n  title = {The Geography},\n  journal = {American Economic Journal: Applied Economics},\n  year = {2026},\n  ' + field + ',\n  doi = {10.1257/app.20240026}\n}';
    const engine = createCiteprocEngine(parseBibtex(bib), style)!;
    engine.updateItems(['k']);
    expect(renderBibliography(engine)!.entries[0]).toContain(expected);
  });
});

describe('orderRPr', () => {
  it('puts run properties in schema order', () => {
    expect(orderRPr('<w:i/><w:b/><w:vertAlign w:val="superscript"/><w:smallCaps/><w:highlight w:val="red"/><w:sz w:val="18"/>'))
      .toBe('<w:b/><w:i/><w:smallCaps/><w:sz w:val="18"/><w:highlight w:val="red"/><w:vertAlign w:val="superscript"/>');
  });

  // Word writes a style's properties on lines of their own where it's asked
  // to indent its XML, and a tracked change's record holds others
  it('puts properties with whitespace between them, and ones that hold others, in schema order', () => {
    const record = '<w:rPrChange w:id="1" w:author="A"><w:rPr><w:i/><w:b/></w:rPr></w:rPrChange>';
    expect(orderRPr('\n  <w:b w:val="0"/>\n  ' + record + '\n  <w:rFonts w:ascii="A" w:hAnsi="A"></w:rFonts>\r\n\t<w:sz w:val="32" />\n'))
      .toBe('\n  <w:rFonts w:ascii="A" w:hAnsi="A"></w:rFonts>\n  <w:b w:val="0"/>\r\n\t<w:sz w:val="32" />\n  ' + record + '\n');
  });

  it('keeps an element it doesn\'t know in its place', () => {
    expect(orderRPr('<w:u w:val="single"/><w:foo/><w:b/>')).toBe('<w:b/><w:foo/><w:u w:val="single"/>');
    expect(orderRPr('<w:lang w:val="en-US"/><w14:ligatures w14:val="standard"/><w:b/>')).toBe('<w:b/><w14:ligatures w14:val="standard"/><w:lang w:val="en-US"/>');
  });

  it('leaves properties with text or a tag left open among them as they were', () => {
    for (const children of ['<w:u w:val="single"/>text<w:b/>', '<w:u w:val="single"/><w:rPrChange><w:b/>', '<w:u w:val="single"/></w:rPr><w:b/>']) {
      expect(orderRPr(children)).toBe(children);
    }
  });

  // As an element it doesn't know, which stays in its place, whatever looks
  // like elements in it, and the order of the others doesn't depend on it
  it.each([
    ['a comment', '<!-- <w:i/></w:rPr> -->'],
    ['a CDATA section', '<![CDATA[<w:i/></w:rPr>]]>'],
    ['a processing instruction', '<?note <w:i/></w:rPr>?>'],
  ])('puts properties in order around %s among them', (_name, other) => {
    expect(orderRPr('<w:u w:val="single"/>' + other + '<w:b/>')).toBe('<w:b/>' + other + '<w:u w:val="single"/>');
  });

  // CT_RPr's children, in the order ECMA-376 Part 1 §17.3.2.28 gives them
  const SCHEMA_ORDER = [
    'rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow',
    'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern',
    'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs',
    'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath', 'rPrChange',
  ];
  it('puts any of the properties, in any order and with any whitespace between them, in schema order, each once', () => {
    const element = (name: string) => fc.constantFrom(
      '<w:' + name + ' w:val="1"/>',
      '<w:' + name + '/>',
      '<w:' + name + '></w:' + name + '>',
      '<w:' + name + ' w:id="2"><w:rPr><w:b/><w:sz w:val="20"/></w:rPr></w:' + name + '>',
    );
    const whitespace = fc.constantFrom('', ' ', '\n', '\r\n    ', '\t\t');
    const properties = fc.shuffledSubarray(SCHEMA_ORDER).chain(names => fc.tuple(
      fc.constant(names), fc.tuple(...names.map(element)), fc.array(whitespace, { minLength: names.length + 1, maxLength: names.length + 1 })));
    fc.assert(fc.property(properties, ([names, elements, spaces]) => {
      const children = elements.map((xml, index) => spaces[index] + xml).join('') + spaces[elements.length];
      const ordered = orderRPr(children);
      // Each element once, in schema order, and the same whitespace
      const byRank = elements.map((xml, index) => ({ xml, rank: SCHEMA_ORDER.indexOf(names[index]) })).sort((a, b) => a.rank - b.rank);
      expect(ordered.replace(/>[ \t\r\n]+</g, '><').trim()).toBe(byRank.map(({ xml }) => xml).join(''));
      expect(ordered.replace(/[^ \t\r\n]/g, '').length).toBe(children.replace(/[^ \t\r\n]/g, '').length);
      expect(ordered.length).toBe(children.length);
    }), { numRuns: 200 });
  });
});


describe('orderPPr', () => {
  // CT_PPrBase's children, in the order ECMA-376 Part 1 gives them, then
  // those CT_PPr adds after them
  const SCHEMA_ORDER = [
    'pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers',
    'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct',
    'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing',
    'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl',
    'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange',
  ];

  it('puts paragraph properties in schema order', () => {
    expect(orderPPr('<w:spacing w:after="0"/><w:widowControl/><w:jc w:val="center"/><w:keepNext/><w:ind w:left="720"/>'))
      .toBe('<w:keepNext/><w:widowControl/><w:spacing w:after="0"/><w:ind w:left="720"/><w:jc w:val="center"/>');
  });

  it('leaves properties in schema order as they were, with their whitespace', () => {
    const children = '\n  <w:keepNext/>\n  <w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="auto"/></w:pBdr>\n  <w:spacing w:after="0"/>\r\n\t<w:outlineLvl w:val="0"/>\n';
    expect(orderPPr(children)).toBe(children);
  });

  it('keeps an element it doesn\'t know in its place, and leaves properties with text among them as they were', () => {
    expect(orderPPr('<w:jc w:val="left"/><w14:foo/><w:keepNext/>')).toBe('<w:keepNext/><w14:foo/><w:jc w:val="left"/>');
    expect(orderPPr('<w:jc w:val="left"/>text<w:keepNext/>')).toBe('<w:jc w:val="left"/>text<w:keepNext/>');
  });

  it('puts any of the properties, in any order and with any whitespace between them, in schema order, each once', () => {
    const element = (name: string) => fc.constantFrom('<w:' + name + '/>', '<w:' + name + ' w:val="1"></w:' + name + '>');
    const whitespace = fc.constantFrom('', ' ', '\n', '\r\n    ');
    const properties = fc.shuffledSubarray(SCHEMA_ORDER).chain(names => fc.tuple(
      fc.constant(names), fc.tuple(...names.map(element)), fc.array(whitespace, { minLength: names.length + 1, maxLength: names.length + 1 })));
    fc.assert(fc.property(properties, ([names, elements, spaces]) => {
      const children = elements.map((xml, index) => spaces[index] + xml).join('') + spaces[elements.length];
      const ordered = orderPPr(children);
      const byRank = elements.map((xml, index) => ({ xml, rank: SCHEMA_ORDER.indexOf(names[index]) })).sort((a, b) => a.rank - b.rank);
      expect(ordered.replace(/>[ \t\r\n]+</g, '><').trim()).toBe(byRank.map(({ xml }) => xml).join(''));
      expect(ordered.length).toBe(children.length);
    }), { numRuns: 200 });
  });
});
describe('BibTeX names with groups', () => {
  // A group in a name split at its spaces, as the words of a name do, and
  // at a comma in it, so its braces didn't pair, and citeproc showed them.
  // BibTeX reads a group as one word, and splits a name only outside groups
  const names = (author: string) => buildItemData(parseBibtex('@book{b,\n  author = {' + author + '}\n}').get('b')!).author;

  it.each([
    ['a group of words as the family name', 'Ludwig {van Beethoven}', [{ family: 'van Beethoven', given: 'Ludwig' }]],
    ['a group of words as the given name', '{Mary Ann} Evans', [{ family: 'Evans', given: 'Mary Ann' }]],
    ['groups as each name', '{Barnes} {Noble}', [{ family: 'Noble', given: 'Barnes' }]],
    ['a comma in a group', '{Smith, Jones} Associates', [{ family: 'Associates', given: 'Smith, Jones' }]],
    ['a group of words as the family name, before a comma', '{van Beethoven}, Ludwig', [{ family: 'van Beethoven', given: 'Ludwig' }]],
    ['a group of words as the given name, after a comma', 'Smith, {John Paul}', [{ family: 'Smith', given: 'John Paul' }]],
    ['a comma in a group, before a comma', '{Smith, Jones}, Ann', [{ family: 'Smith, Jones', given: 'Ann' }]],
    // BibTeX counts a brace a backslash escapes as a brace, as main's
    // parsed value, which reads \} as }, does too
    ['a group that an escaped brace ends', String.raw`{ACME \} Research \{ Division}`, [{ family: 'Division', given: 'ACME Research' }]],
    // A group that starts with a command keeps its braces, as a part with a
    // command does
    ['a group that starts with a command', 'Jane {\\sc Doe}', [{ family: '{\\sc Doe}', given: 'Jane' }]],
  ])('reads %s as one word', (_name, author, expected) => {
    expect(names(author)).toEqual(expected);
  });

  it.each([
    ['an organization\'s name, whole, with a comma and "and"', '{Barnes and Noble, Inc.}', [{ literal: 'Barnes and Noble, Inc.' }]],
    ['an organization\'s name among others', '{Barnes and Noble, Inc.} and Smith, Jane', [{ literal: 'Barnes and Noble, Inc.' }, { family: 'Smith', given: 'Jane' }]],
    ['a family name of two words a no-break space joins', 'Gabriel García Márquez', [{ family: 'García Márquez', given: 'Gabriel' }]],
    ['an and between no-break spaces', 'Smith and Jones', [{ family: 'Smith and Jones' }]],
    ['a command\'s argument', 'John \\textsc{Smith}', [{ family: '\\textsc{Smith}', given: 'John' }]],
    // A part of a name that holds a command keeps every brace as written
    ['a command\'s optional argument before its arguments', '\\textcolor[HTML]{000000}{Smith}, John', [{ family: '\\textcolor[HTML]{000000}{Smith}', given: 'John' }]],
    ['a command\'s empty argument before another', '\\href{}{Smith}, John', [{ family: '\\href{}{Smith}', given: 'John' }]],
    ['a command\'s optional argument and an argument', '\\cmd[a]{b}, John', [{ family: '\\cmd[a]{b}', given: 'John' }]],
    ['a command\'s two empty arguments', '\\cmd{}{}, John', [{ family: '\\cmd{}{}', given: 'John' }]],
    ['a command\'s optional argument that holds a brace', '\\cmd[{a]b}]{c}, John', [{ family: '\\cmd[{a]b}]{c}', given: 'John' }]],
    ['a command whose name ends in a star', '\\enquote*{Smith}, John', [{ family: '\\enquote*{Smith}', given: 'John' }]],
    ['a command\'s optional argument that holds an escaped ]', '\\cmd[\\]]{Smith}, John', [{ family: '\\cmd[\\]]{Smith}', given: 'John' }]],
  ])('reads %s as before', (_name, author, expected) => {
    expect(names(author)).toEqual(expected);
  });

  it.each([
    ['Ludwig {van Beethoven}', '(van Beethoven 2019)'],
    ['{Barnes and Noble, Inc.}', '(Barnes and Noble, Inc. 2019)'],
    ['{van} Beethoven, Ludwig', '(van Beethoven 2019)'],
    ['{Smith, Jones} Associates', '(Associates 2019)'],
  ])('writes the family name of %s in the text of a citation citeproc can\'t write', (author, expected) => {
    const entries = parseBibtex('@book{b,\n  author = {' + author + '},\n  year = {2019}\n}\n');
    expect(generateFallbackText(['b'], entries)).toBe(expected);
  });

  it('reads a long author list once across fallback citations with different prefixes', () => {
    const time = (n: number) => {
      const source = '@book{k, author={Jane Doe' + ' and John Smith'.repeat(n - 1) + '}, year={2000}}';
      return fastestRun(() => {
        const entries = parseBibtex(source);
        let last = '';
        for (let i = 0; i < n; i++) last = generateFallbackText(['k'], entries, [{ prefix: 'p' + i }]);
        expect(last).toBe('(p' + (n - 1) + ' Doe 2000)');
      });
    };
    expect(growthOverSixteenfold(time, 50)).toBeLessThan(GROWTH_LIMIT);
    const entries = parseBibtex('@book{k, author={{A~B}}, year={2000}}');
    const entry = entries.get('k')!;
    expect(generateFallbackText(['k'], entries)).toBe('(A B 2000)');
    entry.writtenFields!.set('author', '{{A\\textasciitilde{}B}}');
    expect(generateFallbackText(['k'], entries)).toBe('(A~B 2000)');
    entry.fields.set('author', 'John Smith');
    expect(generateFallbackText(['k'], entries)).toBe('(Smith 2000)');
  }, 30000);

  it('shows a group in a name without its braces in a bibliography', () => {
    const bib = '@book{b,\n  author = {Ludwig {van Beethoven} and {Barnes and Noble, Inc.}},\n  title = {T},\n  publisher = {P},\n  year = {2019}\n}\n';
    const engine = createCiteprocEngine(parseBibtex(bib), 'apa')!;
    engine.updateItems(['b']);
    const html = renderBibliography(engine)!.entries[0];
    expect(html).toContain('van Beethoven, L.');
    expect(html).toContain('Barnes and Noble, Inc.');
    expect(html).not.toMatch(/[{}]/);
  });
});

describe('BibTeX names with a von part or a Jr part', () => {
  // A name with no comma split at its last space, so a von part went in the
  // given name, and a last part of two words lost its first; a Jr part
  // went in the given name, which citeproc read as a given name of Jr
  const names = (author: string) => buildItemData(parseBibtex('@book{b,\n  author = {' + author + '}\n}').get('b')!).author;
  // As pandoc reads BibTeX's von part
  const VON = 'dropping-particle';

  it.each([
    ['a von part', 'Ludwig van Beethoven', { given: 'Ludwig', [VON]: 'van', family: 'Beethoven' }],
    ['a von part of two words', 'Johannes Diderik van der Waals', { given: 'Johannes Diderik', [VON]: 'van der', family: 'Waals' }],
    ['a von part before a last part of two words', 'Jean de La Fontaine', { given: 'Jean', [VON]: 'de', family: 'La Fontaine' }],
    ['von parts around a capitalized word', String.raw`Charles Louis Xavier Joseph de la Vall{\'e}e Poussin`,
      { given: 'Charles Louis Xavier Joseph', [VON]: 'de la', family: 'Vallée Poussin' }],
    ['a von part with no first part', 'van Beethoven', { [VON]: 'van', family: 'Beethoven' }],
    ['a von part before a comma', 'van der Waals, Johannes', { given: 'Johannes', [VON]: 'van der', family: 'Waals' }],
    ['a von part that starts with a capital before a comma', 'Van der Waals, Johannes', { given: 'Johannes', [VON]: 'Van der', family: 'Waals' }],
    ['a Jr part', 'Smith, Jr, John', { given: 'John', family: 'Smith', suffix: 'Jr' }],
    ['a Jr part with a von part', 'van Beethoven, Jr., Ludwig', { given: 'Ludwig', [VON]: 'van', family: 'Beethoven', suffix: 'Jr.' }],
    ['an empty Jr part', 'Smith, , John', { given: 'John', family: 'Smith' }],
    // BibTeX warns of a third comma, and pandoc drops what's after it
    ['a part after a third comma', 'Smith, Jr, John, Extra', { given: 'John', family: 'Smith', suffix: 'Jr' }],
    ['a lowercase word that starts with an accent', 'José álvarez Ruiz', { given: 'José', [VON]: 'álvarez', family: 'Ruiz' }],
    ['a lowercase word after a group', 'Ludwig {v}an Beethoven', { given: 'Ludwig', [VON]: 'van', family: 'Beethoven' }],
    // A group that starts with a command, a special character, has its
    // letter's case, from BibTeX's table or its first letter after the
    // command's name; outside a group, the command's first letter's
    ['a special character that is lowercase', String.raw`Hans {\ss}chen Meier`, { given: 'Hans', [VON]: String.raw`{\ss}chen`, family: 'Meier' }],
    ['a lowercase letter after a special character\'s command', String.raw`Hans {\relax d}e Meier`, { given: 'Hans', [VON]: String.raw`{\relax d}e`, family: 'Meier' }],
    ['a command whose name\'s first letter is lowercase', String.raw`Jan \l{}ukasz Kowalski`, { given: 'Jan', [VON]: String.raw`\l{}ukasz`, family: 'Kowalski' }],
  ])('reads %s as BibTeX does', (_name, author, expected) => {
    expect(names(author)).toEqual([expected]);
  });

  // Between two words BibTeX keeps the first of the spaces and hyphens
  // there, so a hyphen after a space was a character of the last word, and
  // one before a space of the word before it
  it.each([
    ['a space before a hyphen', 'John Smith -Jones', { given: 'John Smith', family: 'Jones' }],
    ['spaces around a hyphen', 'John Smith - Jones', { given: 'John Smith', family: 'Jones' }],
    ['a hyphen right after a word, before a space', 'John Smith- Jones', { given: 'John', family: 'Smith-Jones' }],
  ])('reads a last word after %s as BibTeX does', (_name, author, expected) => {
    expect(names(author)).toEqual([expected]);
  });

  it.each([
    ['a lowercase word as the last word', 'Ludwig beethoven', { given: 'Ludwig', family: 'beethoven' }],
    ['a lowercase word as the last of two', 'Ludwig van', { given: 'Ludwig', family: 'van' }],
    ['a group, which has no case', 'Ludwig {van} Beethoven', { given: 'Ludwig van', family: 'Beethoven' }],
    ['a last name a hyphen joins', 'John Smith-Jones', { given: 'John', family: 'Smith-Jones' }],
    ['a first name a hyphen joins', 'Jean-Paul Sartre', { given: 'Jean-Paul', family: 'Sartre' }],
    ['a name of one word', 'Plato', { family: 'Plato' }],
    ['a special character that is uppercase', String.raw`Hans {\O}rsted Meier`, { given: String.raw`Hans {\O}rsted`, family: 'Meier' }],
    ['a command whose name\'s first letter is uppercase', String.raw`\L{}ukasz Kowalski`, { given: String.raw`\L{}ukasz`, family: 'Kowalski' }],
  ])('reads %s as before', (_name, author, expected) => {
    expect(names(author)).toEqual([expected]);
  });

  // BibTeX reads al as a von part, and Hassan as the last part, which
  // lost the hyphen; pandoc reads al- as a non-dropping particle
  it.each([
    ['a first name and a last name a hyphen joins to a lowercase word', 'Ali al-Hassan', { given: 'Ali', family: 'al-Hassan' }],
    ['a last name a hyphen joins to a lowercase word, before a comma', 'al-Hassan, Ali', { given: 'Ali', family: 'al-Hassan' }],
    ['a last name a hyphen joins to a lowercase word, before a Jr part', 'al-Hassan, Jr, Ali', { given: 'Ali', family: 'al-Hassan', suffix: 'Jr' }],
    ['a von part before a last name a hyphen joins to a lowercase word', 'Ali ibn al-Hassan', { given: 'Ali', [VON]: 'ibn', family: 'al-Hassan' }],
    ['a first name a hyphen joins, before a von part', 'Jean-Paul de la Fontaine', { given: 'Jean-Paul', [VON]: 'de la', family: 'Fontaine' }],
    ['a first name a hyphen joins to a lowercase word', 'Jean-paul Sartre', { given: 'Jean-paul', family: 'Sartre' }],
    ['a name of one word a hyphen joins', 'Smith-Jones', { family: 'Smith-Jones' }],
    ['a last name a hyphen joins, before a comma', 'Smith-Jones, John', { given: 'John', family: 'Smith-Jones' }],
  ])('keeps the words a hyphen joins in one part in %s', (_name, author, expected) => {
    expect(names(author)).toEqual([expected]);
  });

  it.each([
    ['Jean de La Fontaine', '(La Fontaine 2019)'],
    ['Ali al-Hassan', '(al-Hassan 2019)'],
    // As pandoc writes them: a dropping particle doesn't show in a citation
    ['Ludwig van Beethoven', '(Beethoven 2019)'],
    ['Smith, Jr, John', '(Smith 2019)'],
  ])('writes the last part of %s in the text of a citation citeproc can\'t write', (author, expected) => {
    const entries = parseBibtex('@book{b,\n  author = {' + author + '},\n  year = {2019}\n}\n');
    expect(generateFallbackText(['b'], entries)).toBe(expected);
  });

  // What pandoc 3.12 shows for the same entry in the same styles
  it.each([
    ['apa', 'La Fontaine, J. de', 'King, M. L., Jr.'],
    ['chicago-author-date', 'La Fontaine, Jean de', 'Martin Luther King Jr.'],
  ])('shows a von part and a Jr part in %s as pandoc does', (style, von, jr) => {
    const bib = '@book{b,\n  author = {Jean de La Fontaine and King, Jr., Martin Luther},\n  title = {T},\n  publisher = {P},\n  year = {2019}\n}\n';
    const engine = createCiteprocEngine(parseBibtex(bib), style)!;
    engine.updateItems(['b']);
    const html = renderBibliography(engine)!.entries[0];
    expect(html).toContain(von);
    expect(html).toContain(jr);
  });

  const entry = (author: string) => parseBibtex('@book{b,\n  author = {' + author + '},\n  title = {T},\n  publisher = {P},\n  year = {2019}\n}\n');
  const shown = (author: string, style: string) => {
    const engine = createCiteprocEngine(entry(author), style)!;
    engine.updateItems(['b']);
    return renderBibliography(engine)!.entries[0];
  };

  // Which citeproc read again, so it took the lowercase word at the end of
  // the given name for the dropping particle, in place of the von part, and
  // apa showed Smith, J. paul
  it.each([
    ['de Smith, John paul', 'Smith, J. paul de.', 'Smith, John paul de.'],
    ['van Beethoven, Ludwig maria', 'Beethoven, L. maria van.', 'Beethoven, Ludwig maria van.'],
  ])('keeps the von part of %s, whose given name ends in a lowercase word, as pandoc does', (author, apa, chicago) => {
    expect(shown(author, 'apa')).toContain(apa);
    expect(shown(author, 'chicago-author-date')).toContain(chicago);
  });

  // Guard: a family name a group keeps whole, which citeproc still splits
  // into its particle, as import writes Zotero's non-dropping particle
  it('shows a family name a group keeps whole with its particle, as pandoc does', () => {
    expect(shown('{van Gogh}, Vincent', 'apa')).toContain('van Gogh, V.');
    expect(shown('{van Gogh}, Vincent', 'chicago-author-date')).toContain('Gogh, Vincent van.');
  });

  // Which showed as the particle al, which apa leaves out, and Hassan
  it('shows a family name a hyphen joins to a lowercase word whole in apa', () => {
    const engine = createCiteprocEngine(entry('Ali al-Hassan'), 'apa')!;
    const run = { keys: ['b'], text: '@b' };
    expect(generateCitation(run, entry('Ali al-Hassan'), engine, new Set<string>(), new Map<string, string | number>()).xml).toContain('(al-Hassan, 2019)');
    expect(shown('Ali al-Hassan', 'apa')).toContain('al-Hassan, A. (2019)');
  });

  // Which a Word processor's citeproc, as Zotero's where it refreshes the
  // field, would read again, as the export's did
  it('marks a name with a von part in a citation\'s data so citeproc doesn\'t read it again', async () => {
    const bibtex = '@book{b,\n  author = {de Smith, John paul and {van Gogh}, Vincent},\n  year = {2019}\n}\n';
    const { docx } = await convertMdToDocx('A [@b].', { bibtex });
    const xml = (await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string')).replace(/&quot;/g, '"');
    expect(xml).toContain('{"family":"Smith","given":"John paul","dropping-particle":"de","static-particles":true}');
    expect(xml).toContain('{"family":"van Gogh","given":"Vincent"}');
  });
});

// BibTeX parts a name list at an and in any case, outside every group and
// between spaces, as `bibtex` itself reads it
describe('names parted at an and in any case', () => {
  const exported = async (author: string): Promise<string> => {
    const bibtex = '@book{k,\n  author = {' + author + '},\n  title = {Study},\n  year = {2020}\n}\n';
    const { docx } = await convertMdToDocx('---\ncsl: apa\n---\n\nSee [@k].\n', { bibtex });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    return [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(m => m[1]).join('').replace(/&amp;/g, '&');
  };

  it.each([
    ['Barnes AND Noble', '(Barnes & Noble, 2020)', 'Barnes, & Noble.'],
    ['Barnes And Noble', '(Barnes & Noble, 2020)', 'Barnes, & Noble.'],
    ['Doe, Jane And Smith, John', '(Doe & Smith, 2020)', 'Doe, J., & Smith, J.'],
    ['Doe, Jane AND Smith, John', '(Doe & Smith, 2020)', 'Doe, J., & Smith, J.'],
  ])('reads %s as two names in the citation and the bibliography', async (author, citation, entry) => {
    const text = await exported(author);
    expect(text).toContain(citation);
    expect(text).toContain(entry);
  });

  it.each([
    ['{Barnes AND Noble}', '(Barnes AND Noble, 2020)', 'Barnes AND Noble.'],
    ['Barnes {AND} Noble', '(Noble, 2020)', 'Noble, B. A.'],
    ['Anderson, Sandra', '(Anderson, 2020)', 'Anderson, S.'],
  ])('reads %s as before', async (author, citation, entry) => {
    const text = await exported(author);
    expect(text).toContain(citation);
    expect(text).toContain(entry);
  });

  // Ties are spaces once the names are parted, so this is one name, which
  // BibTeX reads as First Doe, von and, Last Smith
  it('reads Doe~and~Smith as one name', async () => {
    const text = await exported('Doe~and~Smith');
    expect(text).toContain('(Smith, 2020)');
    expect(text).toContain('Smith, D. and. (2020)');
  });

  it.each([
    ['Knuth, Donald~E.', '(Knuth, 2020)', 'Knuth, D. E. (2020)'],
    ['Donald~E. Knuth', '(Knuth, 2020)', 'Knuth, D. E. (2020)'],
    ['J.~K. Rowling and Doe, Jane', '(Rowling & Doe, 2020)', 'Rowling, J. K., & Doe, J. (2020)'],
    ['{Barnes~Noble}', '(Barnes Noble, 2020)', 'Barnes Noble. (2020)'],
    ['Mu\\~{n}oz, Ana', '(Muñoz, 2020)', 'Muñoz, A. (2020)'],
  ])('reads the ties in %s as spaces', async (author, citation, entry) => {
    const text = await exported(author);
    expect(text).toContain(citation);
    expect(text).toContain(entry);
    expect(text).not.toContain('~');
  });

  it('parts an editor list the same way', () => {
    const entries = parseBibtex('@book{k,\n  editor = {Doe, Jane AND Smith, John},\n  title = {Study},\n  year = {2020}\n}\n');
    expect(buildItemData(entries.get('k')!).editor).toEqual([{ family: 'Doe', given: 'Jane' }, { family: 'Smith', given: 'John' }]);
  });
});

describe('a name list ending and others', () => {
  const exported = async (style: string, bibtex: string, md = 'See [@k].'): Promise<{ text: string; xml: string }> => {
    const { docx } = await convertMdToDocx('---\ncsl: ' + style + '\n---\n\n' + md + '\n', { bibtex });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    return { xml, text: [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(m => m[1]).join('').replace(/&amp;/g, '&') };
  };
  const book = (author: string) => '@book{k,\n  author = {' + author + '},\n  title = {Study},\n  year = {2020},\n  publisher = {P}\n}\n';

  // The style's et-al term, where citeproc-js joins the names before it so
  // (see withOthersAsEtAl)
  it.each([
    ['chicago-author-date', 'Doe, Jane and others', '(Doe et al. 2020)', 'Doe, Jane et al. 2020.'],
    ['chicago-author-date', 'Doe, Jane and Smith, John and others', '(Doe et al. 2020)', 'Doe, Jane, John Smith, et al. 2020.'],
    ['chicago-author-date', '{World Health Organization} and others', '(World Health Organization et al. 2020)', 'World Health Organization et al. 2020.'],
    ['ieee', 'Doe, Jane and others', '[1]', 'J. Doe et al., Study.'],
    ['ieee', 'Doe, Jane and Smith, John and others', '[1]', 'J. Doe, J. Smith, et al., Study.'],
    ['vancouver', 'Doe, Jane and others', '(1)', 'Doe J et al. Study.'],
    ['vancouver', 'Doe, Jane and Smith, John and others', '(1)', 'Doe J, Smith J, et al. Study.'],
  ])('in %s, reads %s with no name others', async (style, author, citation, entry) => {
    const { text } = await exported(style, book(author));
    expect(text).toContain(citation);
    expect(text).toContain(entry);
    expect(text).not.toContain('others');
  });

  // APA's bibliography sets et-al-use-last, so others is a name, as on main
  it.each([
    ['Doe, Jane and others', '(Doe & others, 2020)', 'Doe, J., & others. (2020).'],
    ['Doe, Jane and Smith, John and others', '(Doe et al., 2020)', 'Doe, J., Smith, J., & others. (2020).'],
    ['others', '(others, 2020)', 'others. (2020).'],
  ])('in apa, reads %s as before', async (author, citation, entry) => {
    const { text } = await exported('apa', book(author));
    expect(text).toContain(citation);
    expect(text).toContain(entry);
  });

  // Only the name others and nothing else ends a list so, as in BibTeX
  it.each([
    ['Doe, Jane and van others', '(Doe and others 2020)', 'Doe, Jane, and van others. 2020.'],
    ['Doe, Jane and others, Jr., Sam', '(Doe and others 2020)', 'Doe, Jane, and Sam others Jr. 2020.'],
  ])('in chicago-author-date, reads %s as names', async (author, citation, entry) => {
    const { text } = await exported('chicago-author-date', book(author));
    expect(text).toContain(citation);
    expect(text).toContain(entry);
    expect(text).not.toContain('et al.');
  });

  it('reads others alone as no author without citeproc', () => {
    const entries = parseBibtex(book('others'));
    expect(generateFallbackText(['k'], entries)).toBe('(k 2020)');
    expect(generateFallbackText(['k'], parseBibtex(book('Doe, Jane and others')))).toBe('(Doe 2020)');
  });

  it.each(['chicago-author-date', 'ieee'])('in %s, reads others alone as no author', async (style) => {
    const { text } = await exported(style, book('others'));
    expect(text).not.toContain('others');
  });

  it.each([
    ['chicago-author-date', 'In Book, edited by Jane Doe et al.'],
    ['ieee', 'in Book, J. Doe et al., Eds.'],
  ])('in %s, reads an editor list so', async (style, expected) => {
    const bibtex = '@incollection{k,\n  author = {Roe, Rick},\n  title = {Ch},\n  booktitle = {Book},\n  editor = {Doe, Jane and others},\n  year = {2020},\n  publisher = {P}\n}\n';
    const { text } = await exported(style, bibtex);
    expect(text).toContain(expected);
    expect(text).not.toContain('others');
  });

  it('sorts and tells apart works with et al. as citeproc does a list cut short', async () => {
    const bibtex = book('Doe, Jane and others').replace('{k,', '{a,').replace('Study', 'Alpha')
      + book('Doe, Jane and others').replace('{k,', '{b,').replace('Study', 'Beta')
      + book('Doe, Jane').replace('{k,', '{c,').replace('Study', 'Gamma');
    const { text } = await exported('chicago-author-date', bibtex, 'See [@c], [@b], [@a].');
    expect(text).toContain('See (Doe 2020), (Doe et al. 2020b), (Doe et al. 2020a).');
    expect(text).toContain('Doe, Jane. 2020. Gamma. P.Doe, Jane et al. 2020a. Alpha. P.Doe, Jane et al. 2020b. Beta. P.');
  });

  it.each([
    ['apa', '(Doe & others, 2020)'],
    ['chicago-author-date', '(Doe and others 2020)'],
  ])('in %s, reads {others}, in a group, as a name', async (style, citation) => {
    const { text } = await exported(style, book('Doe, Jane and {others}'));
    expect(text).toContain(citation);
  });

  it('keeps the name others in the item a Zotero field holds', async () => {
    const { xml } = await exported('chicago-author-date', book('Doe, Jane and others'));
    expect(extractCsl(xml).citationItems[0].itemData.author).toEqual([{ family: 'Doe', given: 'Jane' }, { family: 'others' }]);
  });
});

describe('one source cited twice in the same group', () => {
  const bibtex = '@book{a, author={Doe, Jane}, year={2020}, title={A Book}, zotero-uri={http://zotero.org/users/123/items/ABCDEFGH}}';
  const markdown = '[see @a, p. 1; @missing; compare -@a, chap. 2, emphasis added]';

  it('keeps each item with its own page, prefix and author setting after filtering missing keys', () => {
    const run = parseMd(markdown)[0].runs[0];
    const csl = extractCsl(generateCitation(run, parseBibtex(bibtex)).xml);
    expect(csl.properties.plainCitation).toBe('(see Doe 2020, p. 1; compare 2020, chap. 2, emphasis added)');
    expect(csl.citationItems[0]).toMatchObject({ label: 'page', locator: '1', prefix: 'see' });
    expect(csl.citationItems[0]['suppress-author']).toBeUndefined();
    expect(csl.citationItems[1]).toMatchObject({ label: 'chapter', locator: '2', prefix: 'compare', 'suppress-author': true });
  });

  it('keeps the written items when the citation text budget runs out', () => {
    const run = parseMd(markdown)[0].runs[0];
    const csl = extractCsl(generateCitation(run, parseBibtex(bibtex), undefined, undefined, undefined, undefined, undefined, undefined, { left: 0 }).xml);
    expect(csl.properties.plainCitation).toBe(markdown.replace('@missing; ', ''));
  });

  it('imports a Word edit to just the second locator under the same Zotero key', async () => {
    const text = 'See [@a, p. 1; -@a, p. 2].';
    const { docx } = await convertMdToDocx(text, { bibtex });
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const { citationItems } = extractCsl(xml);
    expect(citationItems[0].uris).toEqual(['http://zotero.org/users/123/items/ABCDEFGH']);
    expect(citationItems[1].id).toBe(citationItems[0].id);
    expect(citationItems[1].uris).toEqual(citationItems[0].uris);
    zip.file('word/document.xml', xml.replace('&quot;locator&quot;:&quot;2&quot;', '&quot;locator&quot;:&quot;7&quot;'));
    const imported = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(imported.markdown).toContain('See [@a, p. 1; -@a, p. 7].');
    expect([...parseBibtex(imported.bibtex!).keys()]).toEqual(['a']);
  });

  it('keeps different locators and author settings in the text of a missing citation', async () => {
    const text = 'See [@a; -@a, p. 2; @a, p. 3].';
    const { docx } = await convertMdToDocx(text);
    expect((await convertDocx(docx)).markdown).toContain(text);
  });
});

it('keeps the Zotero item matched by a grouped family name after a Word locator edit', async () => {
  const { createZoteroLinkPlan } = await import('./zotero-link');
  const { zoteroItem } = await import('./zotero-link.fixtures');
  const bib = '@book{study, author={Gabriel {García Márquez}}, title={Studies}, year={2020}}';
  const other = zoteroItem('AAAAAAAA', { title: 'Studies', author: 'Márquez', year: '2020' });
  const right = zoteroItem('BBBBBBBB', { title: 'Studies', author: 'García Márquez', year: '2020' });
  const { updatedText } = createZoteroLinkPlan(bib, [other, right]);
  const { docx } = await convertMdToDocx('See [@study, p. 2].', { bibtex: updatedText });
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  expect(extractCsl(xml).citationItems[0].uris).toEqual([right.uri]);
  zip.file('word/document.xml', xml.replace('&quot;locator&quot;:&quot;2&quot;', '&quot;locator&quot;:&quot;7&quot;'));
  const imported = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(imported.markdown).toContain('See [@study, p. 7].');
  const entries = parseBibtex(imported.bibtex!);
  expect([...entries.keys()]).toEqual(['study']);
  expect(entries.get('study')!.zoteroUri).toBe(right.uri);
});
