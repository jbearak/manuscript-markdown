import { describe, it, expect } from 'bun:test';
import {
  stylesXml,
  convertMdToDocx,
  parseMd,
  customStyleId,
} from './md-to-docx';
import { parseFrontmatter, serializeFrontmatter, type CustomStyleDef } from './frontmatter';
import { convertDocx, extractDocumentContent } from './converter';
import { styleFence } from './style-fence';
import { customOwnStyle, templateWithFontOverrides, withStylesOnce } from './md-to-docx-styles';
import { renderWithPlugin } from './test-helpers';
import { fastestRun, fastestRunAsync, growthOverSixteenfold, growthOverSixteenfoldAsync, GROWTH_LIMIT } from './test-timing';

const twoStyles = '---\nstyles:\n  box:\n    font-style: italic\n  note:\n    font-style: bold\n---\n\n';

it('looks up stored custom styles across paragraphs without reading every name again', async () => {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  const paragraph = '<w:p><w:pPr><w:pStyle w:val="MsCustomPullQuote"/></w:pPr><w:r><w:t>Text</w:t></w:r></w:p>';
  zip.file('word/document.xml', '<w:document><w:body>' + paragraph.repeat(200) + '</w:body></w:document>');
  let reads = 0;
  // Two spellings give the same ID. The first definition wins, as in export.
  const customStyles = new Proxy({ 'Pull Quote': {}, 'pull-quote': {} }, {
    ownKeys(target) { reads++; return Reflect.ownKeys(target); },
  });
  const { content } = await extractDocumentContent(zip, [], new Map(), { customStyles });
  expect(content.filter(item => item.type === 'para' && item.customStyleName === 'Pull Quote')).toHaveLength(200);
  expect(reads).toBeLessThan(5);
});

it('replaces and adds custom styles without rescanning the template for each', () => {
  const time = (n: number) => {
    const names = Array.from({ length: n }, (_, i) => 'Book Style ' + i);
    const styles = Object.fromEntries(names.map(name => [name, { fontStyle: 'bold' }]));
    const template = '<w:styles>' + names.map((name, i) =>
      '<w:style w:styleId="' + (i % 2 ? 'other' + i : customStyleId(name)) + '"><w:name w:val="old' + i + '"/></w:style>'
    ).join('') + '</w:styles>';
    const bytes = new TextEncoder().encode(template);
    let xml = '';
    const elapsed = fastestRun(() => { xml = templateWithFontOverrides(bytes, {}, styles).xml; });
    expect(xml.match(/<w:b\/>/g)).toHaveLength(n);
    expect(xml).toContain('<w:name w:val="old1"/>');
    expect(xml).not.toContain('<w:name w:val="old0"/>');
    return elapsed;
  };
  expect(growthOverSixteenfold(time, 50)).toBeLessThan(GROWTH_LIMIT);
});

it('matches custom styles saved under other IDs without comparing every pair', () => {
  let reads = 0;
  const own = Array.from({ length: 200 }, (_, i) => new Proxy(customOwnStyle('Label ' + i), {
    get(style, key) { reads++; return Reflect.get(style, key); },
  }));
  const xml = '<w:styles>' + own.map((style, i) =>
    '<w:style w:styleId="Label' + i + '"><w:name w:val="' + style.name + '"/></w:style>'
  ).join('') + '</w:styles>';
  const result = withStylesOnce(xml, own);
  expect(result.ids.size).toBe(own.length);
  expect(result.ids.get('paragraph Label199')).toBe('MsCustomLabel199');
  expect(reads).toBeLessThan(own.length * 30);
});

/** Each paragraph's style and text in the document of `docx` */
const paragraphStyles = async (docx: Uint8Array) => {
  const JSZip = (await import('jszip')).default;
  const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
  return [...xml.matchAll(/<w:p\b[^>]*>((?:(?!<\/w:p>).)*)<\/w:p>/gs)].map(([, p]) =>
    (/<w:pStyle w:val="([^"]*)"/.exec(p)?.[1] ?? '') + ':' + [...p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(t => t[1]).join(''))
    .filter(p => !p.endsWith(':'));
};

// Helper: extract a <w:style ...styleId="X"...>...</w:style> block from styles XML
function extractStyleBlock(xml: string, styleId: string): string | null {
  const re = new RegExp(
    '<w:style\\b[^>]*\\bw:styleId="' + styleId + '"[^>]*>[\\s\\S]*?</w:style>'
  );
  const m = re.exec(xml);
  return m ? m[0] : null;
}

// ============================================================
// Group A: Frontmatter Parsing
// ============================================================
describe('Custom Styles — Frontmatter Parsing', () => {
  it('parses all custom style properties', () => {
    const md = [
      '---',
      'styles:',
      '  pullquote:',
      '    font: Georgia',
      '    font-size: 14',
      '    font-style: bold-italic-center',
      '    spacing-before: 12',
      '    spacing-after: 6',
      '    paragraph-indent: 0.3',
      '---',
      'Hello',
    ].join('\n');
    const { metadata } = parseFrontmatter(md);
    expect(metadata.styles).toBeDefined();
    const def = metadata.styles!['pullquote'];
    expect(def.font).toBe('Georgia');
    expect(def.fontSize).toBe(14);
    expect(def.fontStyle).toBe('bold-italic-center');
    expect(def.spacingBefore).toBe(12);
    expect(def.spacingAfter).toBe(6);
    expect(def.paragraphIndent).toBe(0.3);
  });

  it('parses paragraph-indent: none for a custom style', () => {
    const md = [
      '---',
      'styles:',
      '  caption:',
      '    paragraph-indent: none',
      '---',
      'Hello',
    ].join('\n');
    const { metadata } = parseFrontmatter(md);
    expect(metadata.styles).toBeDefined();
    expect(metadata.styles!['caption'].paragraphIndent).toBe('none');
  });

  it('parses multiple styles in one block', () => {
    const md = [
      '---',
      'styles:',
      '  style-a:',
      '    font: Arial',
      '  style-b:',
      '    font-size: 10',
      '---',
      'Hello',
    ].join('\n');
    const { metadata } = parseFrontmatter(md);
    expect(metadata.styles).toBeDefined();
    expect(Object.keys(metadata.styles!)).toEqual(['style-a', 'style-b']);
    expect(metadata.styles!['style-a'].font).toBe('Arial');
    expect(metadata.styles!['style-b'].fontSize).toBe(10);
  });

  it('empty styles block → undefined', () => {
    const md = '---\nstyles:\n---\nHello';
    const { metadata } = parseFrontmatter(md);
    expect(metadata.styles).toBeUndefined();
  });

  it('unknown sub-properties are ignored', () => {
    const md = [
      '---',
      'styles:',
      '  test:',
      '    font: Courier',
      '    color: red',
      '    margin: 5',
      '---',
      'Hello',
    ].join('\n');
    const { metadata } = parseFrontmatter(md);
    const def = metadata.styles!['test'];
    expect(def.font).toBe('Courier');
    // Unknown props should not appear on the object
    expect((def as any).color).toBeUndefined();
    expect((def as any).margin).toBeUndefined();
  });

  it('normalizes font-style to canonical order', () => {
    const md = [
      '---',
      'styles:',
      '  test:',
      '    font-style: center-bold-italic',
      '---',
      'Hello',
    ].join('\n');
    const { metadata } = parseFrontmatter(md);
    expect(metadata.styles!['test'].fontStyle).toBe('bold-italic-center');
  });

  it('ignores invalid font-style values', () => {
    const md = [
      '---',
      'styles:',
      '  test:',
      '    font-style: bold-bogus',
      '    font: Arial',
      '---',
      'Hello',
    ].join('\n');
    const { metadata } = parseFrontmatter(md);
    expect(metadata.styles!['test'].fontStyle).toBeUndefined();
    expect(metadata.styles!['test'].font).toBe('Arial');
  });

  it('serialize → re-parse round-trip preserves styles', () => {
    const original: import('./frontmatter').Frontmatter = {
      styles: {
        pullquote: { font: 'Georgia', fontSize: 14, fontStyle: 'bold-italic-center', spacingBefore: 12, spacingAfter: 6, paragraphIndent: 0.3 },
        sidebar: { font: 'Helvetica', fontSize: 10, paragraphIndent: 'none' },
      },
    };
    const serialized = serializeFrontmatter(original);
    const { metadata } = parseFrontmatter(serialized + '\nHello');
    expect(metadata.styles).toEqual(original.styles);
  });

  it('missing optional properties → undefined', () => {
    const md = [
      '---',
      'styles:',
      '  minimal:',
      '    font: Arial',
      '---',
      'Hello',
    ].join('\n');
    const { metadata } = parseFrontmatter(md);
    const def = metadata.styles!['minimal'];
    expect(def.font).toBe('Arial');
    expect(def.fontSize).toBeUndefined();
    expect(def.fontStyle).toBeUndefined();
    expect(def.spacingBefore).toBeUndefined();
    expect(def.spacingAfter).toBeUndefined();
    expect(def.paragraphIndent).toBeUndefined();
  });
});

// ============================================================
// Group B: customStyleId
// ============================================================
describe('Custom Styles — customStyleId', () => {
  it('hyphenated: my-heading → MsCustomMyHeading', () => {
    expect(customStyleId('my-heading')).toBe('MsCustomMyHeading');
  });

  it('underscored: my_heading → MsCustomMyHeading', () => {
    expect(customStyleId('my_heading')).toBe('MsCustomMyHeading');
  });

  it('spaces: my heading → MsCustomMyHeading', () => {
    expect(customStyleId('my heading')).toBe('MsCustomMyHeading');
  });

  it('single word: pullquote → MsCustomPullquote', () => {
    expect(customStyleId('pullquote')).toBe('MsCustomPullquote');
  });

  it('collision: my-heading and my_heading produce same ID', () => {
    expect(customStyleId('my-heading')).toBe(customStyleId('my_heading'));
  });
});

// ============================================================
// Group C: Sentinel Conversion in parseMd
// ============================================================
describe('Custom Styles — parseMd Sentinels', () => {
  it('<!-- style: X --> → customStyleOpen sentinel', () => {
    const tokens = parseMd('<!-- style: pullquote -->\n\nHello\n\n<!-- /style -->');
    const open = tokens.find(t => t.customStyleOpen);
    expect(open).toBeDefined();
    expect(open!.customStyleOpen).toBe('pullquote');
  });

  it('<!-- /style --> after open → customStyleClose sentinel', () => {
    const tokens = parseMd('<!-- style: pullquote -->\n\nHello\n\n<!-- /style -->');
    const close = tokens.find(t => t.customStyleClose);
    expect(close).toBeDefined();
    expect(close!.customStyleClose).toBe(true);
  });

  it('stray <!-- /style --> without open → left as HTML comment', () => {
    const tokens = parseMd('<!-- /style -->');
    const close = tokens.find(t => t.customStyleClose);
    expect(close).toBeUndefined();
    // Should remain as a regular HTML comment run
    const htmlComment = tokens.find(t => t.runs.some(r => r.type === 'html_comment'));
    expect(htmlComment).toBeDefined();
  });

  it('style name with spaces → captured correctly', () => {
    const tokens = parseMd('<!-- style: My Custom Style -->\n\nHello\n\n<!-- /style -->');
    const open = tokens.find(t => t.customStyleOpen);
    expect(open).toBeDefined();
    expect(open!.customStyleOpen).toBe('My Custom Style');
  });

  it('single-line inline style → open + paragraph + close sentinels', () => {
    const tokens = parseMd('<!-- style: caption -->Table 1. Content<!-- /style -->');
    const open = tokens.find(t => t.customStyleOpen);
    expect(open).toBeDefined();
    expect(open!.customStyleOpen).toBe('caption');
    const close = tokens.find(t => t.customStyleClose);
    expect(close).toBeDefined();
    expect(close!.customStyleClose).toBe(true);
    // Content paragraph should be between sentinels
    const openIdx = tokens.indexOf(open!);
    const closeIdx = tokens.indexOf(close!);
    expect(closeIdx).toBe(openIdx + 2);
    const contentToken = tokens[openIdx + 1];
    expect(contentToken.type).toBe('paragraph');
    expect(contentToken.runs.some(r => r.type === 'text' && r.text.includes('Table 1. Content'))).toBe(true);
  });

  it('single-line inline style with formatted content preserves runs', () => {
    const tokens = parseMd('<!-- style: caption -->**Bold** and *italic*<!-- /style -->');
    const open = tokens.find(t => t.customStyleOpen);
    expect(open).toBeDefined();
    const openIdx = tokens.indexOf(open!);
    const contentToken = tokens[openIdx + 1];
    expect(contentToken.runs.some(r => r.bold && r.text === 'Bold')).toBe(true);
    expect(contentToken.runs.some(r => r.italic && r.text === 'italic')).toBe(true);
  });

  it('single-line inline style resolves a reference link with the document\'s definitions', () => {
    const tokens = parseMd('<!-- style: caption -->see [link][ref]<!-- /style -->\n\n[ref]: https://example.com');
    const contentToken = tokens[tokens.findIndex(t => t.customStyleOpen) + 1];
    expect(contentToken.runs.find(r => r.text === 'link')?.href).toBe('https://example.com');
  });

  it('multiple style blocks → correct sentinel sequence', () => {
    const md = [
      '<!-- style: alpha -->',
      '',
      'Para A',
      '',
      '<!-- /style -->',
      '',
      '<!-- style: beta -->',
      '',
      'Para B',
      '',
      '<!-- /style -->',
    ].join('\n');
    const tokens = parseMd(md);
    const opens = tokens.filter(t => t.customStyleOpen);
    const closes = tokens.filter(t => t.customStyleClose);
    expect(opens.length).toBe(2);
    expect(closes.length).toBe(2);
    expect(opens[0].customStyleOpen).toBe('alpha');
    expect(opens[1].customStyleOpen).toBe('beta');
  });

  it('reads a style block\'s fences with one function, in which no style\'s name holds -->', () => {
    expect(styleFence('  <!-- style: My Style -->\n')).toEqual({ kind: 'open', style: 'My Style' });
    expect(styleFence('<!-- /style -->')).toEqual({ kind: 'close' });
    expect(styleFence('<!-- style: box -->a<!-- /style -->')).toEqual({ kind: 'inline', style: 'box', content: 'a' });
    expect(styleFence('<!-- style: box --> a -->')).toBeUndefined();
    expect(styleFence('<!-- style: box -->a')).toBeUndefined();
    expect(styleFence('<!-- note -->')).toBeUndefined();
  });
});

// ============================================================
// Group D: OOXML Generation
// ============================================================
describe('Custom Styles — OOXML Generation', () => {
  function getStylesXmlWithCustom(customStyles: Record<string, CustomStyleDef>): string {
    return stylesXml(undefined, undefined, undefined, customStyles);
  }

  it('full properties: spacing, jc, rFonts, sz, b elements present', () => {
    const customStyles: Record<string, CustomStyleDef> = {
      pullquote: {
        font: 'Georgia',
        fontSize: 14,
        fontStyle: 'bold-center',
        spacingBefore: 12,
        spacingAfter: 6,
        paragraphIndent: 0.3,
      },
    };
    const xml = getStylesXmlWithCustom(customStyles);
    const block = extractStyleBlock(xml, 'MsCustomPullquote');
    expect(block).not.toBeNull();
    expect(block).toContain('w:before="240"');   // 12 * 20
    expect(block).toContain('w:after="120"');     // 6 * 20
    expect(block).toContain('<w:jc w:val="center"/>');
    expect(block).toContain('w:firstLine="432"');
    expect(block).toContain('w:ascii="Georgia"');
    expect(block).toContain('w:val="28"');        // 14 * 2
    expect(block).toContain('<w:b/>');
  });

  it('paragraph-indent: none emits explicit zero first-line indent', () => {
    const customStyles: Record<string, CustomStyleDef> = {
      caption: { paragraphIndent: 'none' },
    };
    const xml = getStylesXmlWithCustom(customStyles);
    const block = extractStyleBlock(xml, 'MsCustomCaption');
    expect(block).not.toBeNull();
    expect(block).toContain('w:firstLine="0"');
  });

  it('fontStyle: "normal" → no style flags', () => {
    const customStyles: Record<string, CustomStyleDef> = {
      plain: { fontStyle: 'normal' },
    };
    const xml = getStylesXmlWithCustom(customStyles);
    const block = extractStyleBlock(xml, 'MsCustomPlain');
    expect(block).not.toBeNull();
    expect(block).not.toContain('<w:b/>');
    expect(block).not.toContain('<w:i/>');
    expect(block).not.toContain('<w:smallCaps/>');
    expect(block).not.toContain('<w:caps/>');
  });

  it('fontStyle: "bold-smallcaps" → <w:b/> + <w:smallCaps/>', () => {
    const customStyles: Record<string, CustomStyleDef> = {
      fancy: { fontStyle: 'bold-smallcaps' },
    };
    const xml = getStylesXmlWithCustom(customStyles);
    const block = extractStyleBlock(xml, 'MsCustomFancy');
    expect(block).not.toBeNull();
    expect(block).toContain('<w:b/>');
    expect(block).toContain('<w:smallCaps/>');
    expect(block).not.toContain('<w:caps/>');
  });

  it('spacingBefore: 0 is omitted (default) but spacingAfter: 0 emits explicit zero', () => {
    const customStyles: Record<string, CustomStyleDef> = {
      tight: { spacingBefore: 0, spacingAfter: 0 },
    };
    const xml = getStylesXmlWithCustom(customStyles);
    const block = extractStyleBlock(xml, 'MsCustomTight');
    expect(block).not.toBeNull();
    // w:before="0" is the default — emitting it triggers Word dirty-flag (invariant #5)
    expect(block).not.toContain('w:before="0"');
    // w:after="0" must be emitted to override pPrDefault w:after="160"
    expect(block).toContain('w:after="0"');
  });

  it('collision dedup: two colliding names → only one style block', () => {
    const customStyles: Record<string, CustomStyleDef> = {
      'my-heading': { font: 'Arial' },
      'my_heading': { font: 'Times' },
    };
    const xml = getStylesXmlWithCustom(customStyles);
    // Both map to MsCustomMyHeading — the stylesXml function skips if already present
    const matches = xml.match(/w:styleId="MsCustomMyHeading"/g);
    expect(matches).not.toBeNull();
    expect(matches!.length).toBe(1);
  });
});

// ============================================================
// Group E: Round-Trip MD → DOCX → MD
// ============================================================
describe('Custom Styles — Round-Trip', () => {
  it.each([
    ['indent', '720'],
    ['no-indent', '0'],
  ])('gives the paragraph of a style block on one line the %s of a directive before it', async (directive, firstLine) => {
    // Export skipped the block, a comment till its sentinels, as it does
    // comments, for the paragraph after it, so Word got the directive as a
    // hidden paragraph and the block's paragraph no indent of its own.
    // Import wrote the directive back before the block, which the next
    // export gave the paragraph, so Word's document changed, and the
    // directive came back in the block on the next trip
    const head = '---\nstyles:\n  box:\n    font-style: italic\n---\n\n';
    const JSZip = (await import('jszip')).default;
    const documentXml = async (docx: Uint8Array) => (await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'))
      .replace(/ w(?:14)?:(?:paraId|textId|rsidR|rsidRDefault)="[^"]*"/g, '');
    const { docx } = await convertMdToDocx(head + '<!-- ' + directive + ' -->\n\n<!-- style: box -->p0<!-- /style -->\n');
    const xml = await documentXml(docx);
    expect(xml).toContain('<w:pPr><w:pStyle w:val="MsCustomBox"/><w:ind w:firstLine="' + firstLine + '"/></w:pPr><w:r><w:t>p0</w:t>');
    expect(xml).not.toContain(directive + ' --&gt;');
    // In the block, as import writes a directive before a paragraph in one
    const back = head + '<!-- style: box -->\n<!-- ' + directive + ' -->\np0\n<!-- /style -->\n';
    expect((await convertDocx(docx)).markdown).toBe(back);
    const again = await convertMdToDocx(back);
    expect(await documentXml(again.docx)).toBe(xml);
    expect((await convertDocx(again.docx)).markdown).toBe(back);
  });

  it('gives an indent directive before a style block on one line of comments alone to the paragraph after it', async () => {
    // Word shows nothing of the block's paragraph, which export doesn't
    // count among the paragraphs whose indent overrides it keeps, but it
    // gave the block the directive, so the paragraph after it kept the
    // indent of double spacing, and import lost the directive
    const head = '---\nline-spacing: double\nstyles:\n  box:\n    font-style: italic\n---\n\n';
    const JSZip = (await import('jszip')).default;
    // Without how many zero-width spaces the comment starts with, which says
    // whether it was in a paragraph's text, as on the block's one line
    const documentXml = async (docx: Uint8Array) => (await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'))
      .replace(/ w(?:14)?:(?:paraId|textId|rsidR|rsidRDefault)="[^"]*"/g, '').replace(/\u200B+/g, '\u200B');
    const { docx } = await convertMdToDocx(head + 'x\n\n<!-- no-indent -->\n<!-- style: box --><!-- c --><!-- /style -->\n\np1\n');
    const xml = await documentXml(docx);
    expect(xml).toContain('<w:p><w:pPr><w:ind w:firstLine="720"/></w:pPr><w:r><w:t>x</w:t>');
    expect(xml).toContain('<w:p><w:r><w:t>p1</w:t>');
    const back = (await convertDocx(docx)).markdown;
    expect(back).toEndWith('<!-- /style -->\n\n<!-- no-indent -->\np1\n');
    const again = await convertMdToDocx(back);
    expect(await documentXml(again.docx)).toBe(xml);
    expect((await convertDocx(again.docx)).markdown).toBe(back);
  });

  it('parses many indent directives before a style block on one line in linear time', () => {
    // The scan for each directive's paragraph parsed the block's text again,
    // and read each directive after it
    const md = (n: number) => '<!-- indent -->\n'.repeat(n) + '<!-- style: box -->' + '**b** '.repeat(n) + '<!-- /style -->\n';
    const time = (n: number) => {
      const text = md(n);
      return fastestRun(() => parseMd(text));
    };
    expect(growthOverSixteenfold(time, 250)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  it('single style wrapping one paragraph', async () => {
    const md = [
      '---',
      'styles:',
      '  pullquote:',
      '    font: Georgia',
      '---',
      '',
      '<!-- style: pullquote -->',
      '',
      'Styled text here.',
      '',
      '<!-- /style -->',
    ].join('\n');
    const { docx } = await convertMdToDocx(md);
    const result = await convertDocx(docx);
    expect(result.markdown).toContain('<!-- style: pullquote -->');
    expect(result.markdown).toContain('Styled text here.');
    expect(result.markdown).toContain('<!-- /style -->');
  });

  it('one style wrapping multiple paragraphs', async () => {
    const md = [
      '---',
      'styles:',
      '  pullquote:',
      '    font: Georgia',
      '---',
      '',
      '<!-- style: pullquote -->',
      '',
      'First paragraph.',
      '',
      'Second paragraph.',
      '',
      '<!-- /style -->',
    ].join('\n');
    const { docx } = await convertMdToDocx(md);
    const result = await convertDocx(docx);
    expect(result.markdown).toContain('<!-- style: pullquote -->');
    expect(result.markdown).toContain('First paragraph.');
    expect(result.markdown).toContain('Second paragraph.');
    expect(result.markdown).toContain('<!-- /style -->');
  });

  it('multiple different styles in same document', async () => {
    const md = [
      '---',
      'styles:',
      '  style-a:',
      '    font: Arial',
      '  style-b:',
      '    font: Courier',
      '---',
      '',
      '<!-- style: style-a -->',
      '',
      'Alpha text.',
      '',
      '<!-- /style -->',
      '',
      '<!-- style: style-b -->',
      '',
      'Beta text.',
      '',
      '<!-- /style -->',
    ].join('\n');
    const { docx } = await convertMdToDocx(md);
    const result = await convertDocx(docx);
    expect(result.markdown).toContain('<!-- style: style-a -->');
    expect(result.markdown).toContain('Alpha text.');
    expect(result.markdown).toContain('<!-- style: style-b -->');
    expect(result.markdown).toContain('Beta text.');
  });

  it('style with all properties → frontmatter preserved', async () => {
    const md = [
      '---',
      'styles:',
      '  pullquote:',
      '    font: Georgia',
      '    font-size: 14',
      '    font-style: bold-italic-center',
      '    spacing-before: 12',
      '    spacing-after: 6',
      '    paragraph-indent: 0.3',
      '---',
      '',
      '<!-- style: pullquote -->',
      '',
      'Styled text.',
      '',
      '<!-- /style -->',
    ].join('\n');
    const { docx } = await convertMdToDocx(md);
    const result = await convertDocx(docx);
    const { metadata } = parseFrontmatter(result.markdown);
    expect(metadata.styles).toBeDefined();
    expect(metadata.styles!['pullquote']).toBeDefined();
    const def = metadata.styles!['pullquote'];
    expect(def.font).toBe('Georgia');
    expect(def.fontSize).toBe(14);
    expect(def.fontStyle).toContain('bold');
    expect(def.fontStyle).toContain('italic');
    expect(def.fontStyle).toContain('center');
    expect(def.spacingBefore).toBe(12);
    expect(def.spacingAfter).toBe(6);
    expect(def.paragraphIndent).toBe(0.3);
  });

  it('frontmatter styles deep-equal after round-trip', async () => {
    const originalStyles: Record<string, CustomStyleDef> = {
      sidebar: { font: 'Helvetica', fontSize: 10, spacingBefore: 8, spacingAfter: 4, paragraphIndent: 'none' },
    };
    const md = [
      serializeFrontmatter({ styles: originalStyles }),
      '',
      '<!-- style: sidebar -->',
      '',
      'Sidebar content.',
      '',
      '<!-- /style -->',
    ].join('\n');
    const { docx } = await convertMdToDocx(md);
    const result = await convertDocx(docx);
    const { metadata } = parseFrontmatter(result.markdown);
    expect(metadata.styles).toBeDefined();
    expect(metadata.styles!['sidebar']).toEqual(originalStyles['sidebar']);
  });

  it('falls back to styles.xml custom style extraction when custom properties are absent', async () => {
    const md = [
      '---',
      'styles:',
      '  pullquote:',
      '    font: Georgia',
      '    paragraph-indent: 0.3',
      '---',
      '',
      '<!-- style: pullquote -->',
      '',
      'Styled text.',
      '',
      '<!-- /style -->',
    ].join('\n');
    const { docx } = await convertMdToDocx(md);
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    zip.remove('docProps/custom.xml');
    const stripped = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });

    const result = await convertDocx(stripped);
    const { metadata } = parseFrontmatter(result.markdown);
    expect(metadata.styles).toBeDefined();
    expect(metadata.styles!['pullquote']).toBeDefined();
    expect(metadata.styles!['pullquote'].font).toBe('Georgia');
    expect(metadata.styles!['pullquote'].paragraphIndent).toBe(0.3);
  });

  it.each([
    // Which import named by the ID export gave it, as rd and pull-quote,
    // which the frontmatter didn't define, so the next export dropped them
    ['names the styles part gives them', (xml: string) => xml, ['R&D', 'Pull Quote'], ['MsCustomRd', 'MsCustomPullQuote']],
    ['a name Word gave a style', (xml: string) => xml.replace('Custom: R&amp;D', 'Custom: Findings'), ['Findings', 'Pull Quote'], ['MsCustomFindings', 'MsCustomPullQuote']],
  ])('writes the directives of custom styles without custom properties by %s, as the frontmatter does', async (_name, styles, names, ids) => {
    const md = '---\nstyles:\n  R&D:\n    font-style: bold\n  Pull Quote:\n    font-style: italic\n---\n\n<!-- style: R&D -->\nA\n<!-- /style -->\n\n<!-- style: Pull Quote -->\nB\n<!-- /style -->\n';
    const JSZip = (await import('jszip')).default;
    const withoutProperties = async (docx: Uint8Array) => {
      const zip = await JSZip.loadAsync(docx);
      zip.remove('docProps/custom.xml');
      zip.file('word/styles.xml', styles(await zip.file('word/styles.xml')!.async('string')));
      return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    };
    // Each paragraph's style and text
    const paragraphs = async (docx: Uint8Array) => [...(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'))
      .matchAll(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<w:t>([^<]*)<\/w:t>/g)].map(p => (/<w:pStyle w:val="([^"]*)"/.exec(p[0])?.[1] ?? 'none') + ':' + p[1]);
    const md1 = await withoutProperties((await convertMdToDocx(md)).docx);
    expect(Object.keys(parseFrontmatter(md1).metadata.styles ?? {})).toEqual(names);
    expect(md1).toContain('<!-- style: ' + names[0] + ' -->\nA\n');
    expect(md1).toContain('<!-- style: ' + names[1] + ' -->\nB\n');
    const docx = (await convertMdToDocx(md1)).docx;
    expect(await paragraphs(docx)).toEqual([ids[0] + ':A', ids[1] + ':B']);
    expect(await withoutProperties(docx)).toBe(md1);
  });

  it.each([
    // Which would end the directive's comment
    ['R&D', 'a-->b', 'R&amp;D', 'rd', 'a-->b', undefined],
    // Which the frontmatter reads back as caption, at its first :, as main
    // read the ID, so the next export keeps the style
    ['caption', 'caption: revised', 'caption', 'caption', 'caption', 'MsCustomCaption'],
  ])('writes the directive of a custom style %s without custom properties by its ID where Word names it one a directive or the frontmatter can\'t give back, as %s', async (style, renamed, written, directive, key, id) => {
    const md = '---\nstyles:\n  ' + style + ':\n    font-style: bold\n---\n\n<!-- style: ' + style + ' -->\nA\n<!-- /style -->\n';
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    zip.remove('docProps/custom.xml');
    zip.file('word/styles.xml', (await zip.file('word/styles.xml')!.async('string')).replace('Custom: ' + written, 'Custom: ' + renamed.replace(/>/g, '&gt;')));
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    expect(Object.keys(parseFrontmatter(markdown).metadata.styles ?? {})).toEqual([key]);
    expect(markdown).toContain('\n<!-- style: ' + directive + ' -->\nA\n');
    expect(markdown.match(/<!-- style: [^\n]*/g)).toEqual(['<!-- style: ' + directive + ' -->']);
    if (id !== undefined) {
      const xml = await (await JSZip.loadAsync((await convertMdToDocx(markdown)).docx)).file('word/document.xml')!.async('string');
      expect(xml).toContain('<w:pStyle w:val="' + id + '"/>');
    }
  });
});

describe('Custom Styles — IDs Word gives them', () => {
  // Word builds a style's ID from its name when it saves, so export's
  // MsCustomBox ("Custom: box") comes back as Custombox, and import, which
  // knew a custom style's paragraphs only by export's IDs, wrote them without
  // their directives
  const md = '---\nstyles:\n  box:\n    font-style: italic\n  Pull Quote:\n    font-style: bold\n---\n\n'
    + '<!-- style: box -->\n\nBoxed.\n\n<!-- /style -->\n\n<!-- style: Pull Quote -->\n\nQuoted.\n\n<!-- /style -->\n\nPlain.\n';
  /** The document export writes of `md`, with each custom style's ID as Word
   *  gives it where `renamed`, and with or without export's custom properties */
  const savedByWord = async (properties: boolean, renamed = true) => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    if (!properties) zip.remove('docProps/custom.xml');
    for (const part of ['word/styles.xml', 'word/document.xml']) {
      const xml = await zip.file(part)!.async('string');
      expect(xml).toContain('MsCustomBox');
      if (renamed) zip.file(part, xml.replace(/MsCustomBox/g, 'Custombox').replace(/MsCustomPullQuote/g, 'CustomPullQuote'));
    }
    return zip.generateAsync({ type: 'uint8array' });
  };

  it.each([['with', true], ['without', false]])('come back as under export\'s IDs %s custom properties, and export writes them as before', async (_name, properties) => {
    const { markdown, warnings } = await convertDocx(await savedByWord(properties));
    expect(warnings).toEqual([]);
    expect(markdown).toBe((await convertDocx(await savedByWord(properties, false))).markdown);
    expect(markdown).toMatch(/<!-- style: box -->\n+Boxed\./);
    expect(markdown).toMatch(/<!-- style: Pull Quote -->\n+Quoted\./);
    const xml = await (await (await import('jszip')).default.loadAsync((await convertMdToDocx(markdown)).docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:pStyle w:val="MsCustomBox"/>');
    expect(xml).toContain('<w:pStyle w:val="MsCustomPullQuote"/>');
  });

  const ARROW_WARNING = (name: string) => 'Custom style "' + name + '" has --> in its name, which would end a style directive\'s comment, '
    + 'so import can\'t keep it on its paragraphs; rename the style to keep it.';

  // A name Word allows, which would end the HTML comment of a directive:
  // import writes none of it, and says the paragraphs lost the style
  it.each([
    ['under export\'s ID, without custom properties', false, false],
    ['under Word\'s ID, with custom properties', true, true],
    ['under Word\'s ID, without custom properties', false, true],
  ])('warns that a custom style named with --> comes back without its paragraphs, %s', async (_name, properties, renamed) => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(await savedByWord(properties, renamed));
    zip.file('word/styles.xml', (await zip.file('word/styles.xml')!.async('string')).replace('Custom: box', 'Custom: a--&gt;b'));
    const { markdown, warnings } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(warnings).toEqual([ARROW_WARNING('a-->b')]);
    expect(markdown).not.toMatch(/<!-- style: [^\n]*-->[^\n]*-->/);
    // The other style keeps its directive
    expect(markdown).toMatch(/<!-- style: Pull Quote -->\n+Quoted\./);
    // What import wrote exports and comes back
    expect((await convertMdToDocx(markdown)).docx.length).toBeGreaterThan(0);
  });

  it('writes no directive of a name with --> the custom properties give, and warns', async () => {
    // a-->b and ab share export's ID, MsCustomAb, so the paragraph of ab
    // read back by the properties' first name for it
    const arrow = '---\nstyles:\n  a-->b:\n    font-style: italic\n  ab:\n    font-style: bold\n---\n\n<!-- style: ab -->\n\nStyled.\n\n<!-- /style -->\n';
    const { markdown, warnings } = await convertDocx((await convertMdToDocx(arrow)).docx);
    expect(markdown).not.toContain('<!-- style: a-->b');
    expect(warnings).toEqual([ARROW_WARNING('a-->b')]);
  });

  it('warns of a style with --> in its name the custom properties don\'t name', async () => {
    // The properties name box alone; the paragraph of Pull Quote, under
    // export's ID, has a name in Word no directive can hold
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(await savedByWord(true, false));
    zip.file('word/styles.xml', (await zip.file('word/styles.xml')!.async('string')).replace('Custom: Pull Quote', 'Custom: a--&gt;b'));
    const props = await zip.file('docProps/custom.xml')!.async('string');
    expect(props).toContain('Pull Quote');
    zip.file('docProps/custom.xml', props.replace(/Pull Quote/g, 'Other'));
    const { markdown, warnings } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).not.toContain('<!-- style: a-->b');
    expect(warnings).toEqual([ARROW_WARNING('a-->b')]);
  });

  it('warns of no style with --> in its name whose paragraphs keep it, or that none has', async () => {
    // Word's name changed, but the custom properties keep the paragraphs'
    // style by its own, and the style with --> in its name styles nothing
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(await savedByWord(true, false));
    const styles = (await zip.file('word/styles.xml')!.async('string')).replace('Custom: box', 'Custom: a--&gt;b');
    zip.file('word/styles.xml', styles.replace('MsCustomPullQuote', 'CustomPullQuote'));
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/MsCustomPullQuote/g, 'CustomPullQuote'));
    const { markdown, warnings } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(warnings).toEqual([]);
    expect(markdown).toMatch(/<!-- style: box -->\n+Boxed\./);
    const unused = await JSZip.loadAsync(await savedByWord(false, true));
    unused.file('word/document.xml', (await unused.file('word/document.xml')!.async('string')).replace(/<w:pStyle w:val="Custombox"\/>/g, ''));
    unused.file('word/styles.xml', (await unused.file('word/styles.xml')!.async('string')).replace('Custom: box', 'Custom: a--&gt;b'));
    expect((await convertDocx(await unused.generateAsync({ type: 'uint8array' }))).warnings).toEqual([]);
  });

  it('reads a paragraph whose reference to a style Word renamed differs from its ID in case, as Word does', async () => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(await savedByWord(false));
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/w:val="Custombox"/g, 'w:val="CUSTOMBOX"'));
    const { markdown } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toBe((await convertDocx(await savedByWord(false, false))).markdown);
  });

  it('defines a style whose name was changed in Word, which the custom properties hold under its old name, as Word does', async () => {
    // Word's Callout, once box, whose settings the custom properties keep
    // under box: its paragraphs' directive names Callout, which the
    // frontmatter defines as the styles part does, so export keeps it
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(await savedByWord(true));
    zip.file('word/styles.xml', (await zip.file('word/styles.xml')!.async('string')).replace('Custom: box', 'Custom: Callout').replace(/Custombox/g, 'CustomCallout'));
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(/Custombox/g, 'CustomCallout'));
    const { markdown, warnings } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(warnings).toEqual([]);
    expect(markdown).toMatch(/<!-- style: Callout -->\n+Boxed\./);
    expect(parseFrontmatter(markdown).metadata.styles?.['Callout']).toEqual({ fontStyle: 'italic' });
    const exported = await convertMdToDocx(markdown);
    expect(exported.warnings.filter(warning => warning.includes('Callout'))).toEqual([]);
    const xml = await (await JSZip.loadAsync(exported.docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:pStyle w:val="MsCustomCallout"/>');
  });

  it('leaves a style of the document\'s own whose name isn\'t a custom style\'s', async () => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(await savedByWord(false));
    zip.file('word/styles.xml', (await zip.file('word/styles.xml')!.async('string')).replace('Custom: box', 'Boxed text'));
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    expect(markdown).not.toContain('<!-- style: box -->');
    expect(markdown).toContain('<!-- style: Pull Quote -->');
  });
});

describe('Custom Styles — Notes and comments', () => {
  // Export gives a note's paragraph in a style block the block's style, in
  // the notes' part, but import read custom styles only in the body's, so
  // the note came back with no directive, and lost the style on the next
  // export, with no warning
  const head = '---\nstyles:\n  box:\n    font-style: italic\n  Pull Quote:\n    font-style: bold\n---\n\n';
  /** Each paragraph's style and text in `part` of `docx`, but the notes'
   *  separators' */
  const partParagraphs = async (docx: Uint8Array, part = 'word/footnotes.xml') => {
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file(part)!.async('string');
    return [...xml.matchAll(/<w:p\b[^>]*>((?:(?!<\/w:p>).)*)<\/w:p>/gs)].map(([, p]) =>
      (/<w:pStyle w:val="([^"]*)"/.exec(p)?.[1] ?? '') + ':' + [...p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(t => t[1]).join(''))
      .filter(p => p !== ':');
  };

  it.each([
    ['a note whose only paragraph is styled', 'Text.[^1]\n\n[^1]: <!-- style: box -->Boxed note.<!-- /style -->\n',
      ['MsCustomBox: Boxed note.']],
    ['one styled paragraph of several', 'Text.[^1]\n\n[^1]: Plain one.\n\n    <!-- style: box -->Boxed two.<!-- /style -->\n\n    Plain three.\n',
      ['FootnoteText: Plain one.', 'MsCustomBox:Boxed two.', 'FootnoteText:Plain three.']],
    ['several styled paragraphs in a row', 'Text.[^1]\n\n[^1]: Plain one.\n\n    <!-- style: box -->\n\n    Boxed two.\n\n    Boxed three.\n\n    <!-- /style -->\n\n    Plain four.\n',
      ['FootnoteText: Plain one.', 'MsCustomBox:Boxed two.', 'MsCustomBox:Boxed three.', 'FootnoteText:Plain four.']],
    ['styled paragraphs the note starts with', 'Text.[^1]\n\n[^1]: <!-- style: box -->\n\n    Boxed one.\n\n    Boxed two.\n\n    <!-- /style -->\n\n    Plain.\n',
      ['MsCustomBox: Boxed one.', 'MsCustomBox:Boxed two.', 'FootnoteText:Plain.']],
    ['paragraphs of two styles in a row', 'Text.[^1]\n\n[^1]: <!-- style: box -->Boxed.<!-- /style -->\n\n    <!-- style: Pull Quote -->Quoted.<!-- /style -->\n',
      ['MsCustomBox: Boxed.', 'MsCustomPullQuote:Quoted.']],
    ['a styled paragraph with a line break', 'Text.[^1]\n\n[^1]: Plain.\n\n    <!-- style: box -->\n\n    Line one\\\n    line two.\n\n    <!-- /style -->\n',
      ['FootnoteText: Plain.', 'MsCustomBox:Line oneline two.']],
    ['a styled paragraph with formatting, a change and a comment', 'Text.[^1]\n\n[^1]: <!-- style: box -->Some **bold** [link](https://example.org) $x$ {++new++} {==this==}{>>Why?<<}<!-- /style -->\n',
      ['MsCustomBox: Some bold link  new this']],
    ['notes of a body in a style block', '<!-- style: box -->\nBody.[^1]\n<!-- /style -->\n\nMore.[^2]\n\n[^1]: <!-- style: Pull Quote -->First.<!-- /style -->\n\n[^2]: Plain.\n\n    <!-- style: box -->Second.<!-- /style -->\n',
      ['MsCustomPullQuote: First.', 'FootnoteText: Plain.', 'MsCustomBox:Second.']],
    // A display equation of its own paragraph, whose text this doesn't read,
    // takes that paragraph's style:
    // the block's, which export gives it, or none after a styled paragraph
    ['a display equation in a style block', 'Text.[^1]\n\n[^1]: First.\n\n    <!-- style: box -->\n\n    Boxed.\n\n    $$\n    x = 1\n    $$\n\n    <!-- /style -->\n\n    After.\n',
      ['FootnoteText: First.', 'MsCustomBox:Boxed.', 'MsCustomBox:', 'FootnoteText:After.']],
    ['a display equation after a styled paragraph', 'Text.[^1]\n\n[^1]: <!-- style: box -->Boxed.<!-- /style -->\n\n    $$\n    x = 1\n    $$\n\n    After.\n',
      ['MsCustomBox: Boxed.', 'FootnoteText:', 'FootnoteText:After.']],
  ])('come back as they were from %s', async (_name, body, paragraphs) => {
    const { docx } = await convertMdToDocx(head + body);
    expect(await partParagraphs(docx)).toEqual(paragraphs);
    const { markdown, warnings } = await convertDocx(docx);
    expect(warnings).toEqual([]);
    expect(markdown).toBe(head + body);
  });

  it('come back as they were from endnotes', async () => {
    const md = '---\nnotes: endnotes\nstyles:\n  box:\n    font-style: italic\n---\n\nText.[^1]\n\n[^1]: Plain.\n\n    <!-- style: box -->Boxed.<!-- /style -->\n';
    const { docx } = await convertMdToDocx(md);
    expect(await partParagraphs(docx, 'word/endnotes.xml')).toEqual(['EndnoteText: Plain.', 'MsCustomBox:Boxed.']);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });

  it.each([
    // A block of one paragraph, which comes back on one line
    ['Text.[^1]\n\n[^1]: <!-- style: box -->\n\n    Boxed.\n\n    <!-- /style -->\n', 'Text.[^1]\n\n[^1]: <!-- style: box -->Boxed.<!-- /style -->\n'],
    // Code and a table in a block, which Word can't give its style, as in
    // the body where export records no edges, and which so end it
    ['Text.[^1]\n\n[^1]: Plain.\n\n    <!-- style: box -->\n\n    ```\n    code\n    ```\n\n    After.\n\n    <!-- /style -->\n',
      'Text.[^1]\n\n[^1]: Plain.\n\n    ```\n    code\n    ```\n\n    <!-- style: box -->After.<!-- /style -->\n'],
    ['Text.[^1]\n\n[^1]: <!-- style: box -->\n\n    | a |\n    |---|\n    | b |\n\n    After.\n\n    <!-- /style -->\n',
      'Text.[^1]\n\n[^1]:\n\n    | a |\n    | --- |\n    | b |\n\n    <!-- style: box -->After.<!-- /style -->\n'],
  ])('come back in the form of what export wrote of them, which comes back as it is', async (body, back) => {
    const { docx } = await convertMdToDocx(head + body);
    expect((await convertDocx(docx)).markdown).toBe(head + back);
    const again = await convertMdToDocx(head + back);
    expect(await partParagraphs(again.docx)).toEqual(await partParagraphs(docx));
    expect((await convertDocx(again.docx)).markdown).toBe(head + back);
  });

  const notes = 'Text.[^1]\n\n[^1]: <!-- style: box -->Boxed.<!-- /style -->\n\n    <!-- style: Pull Quote -->Quoted.<!-- /style -->\n\n    Plain.\n';
  /** The document export writes of `notes`, as Word saves it, with each
   *  custom style's ID one Word builds from its name where `renamed`, and
   *  with or without export's custom properties */
  const savedByWord = async (properties: boolean, renamed = true) => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(head + notes)).docx);
    if (!properties) zip.remove('docProps/custom.xml');
    for (const part of ['word/styles.xml', 'word/footnotes.xml']) {
      const xml = await zip.file(part)!.async('string');
      expect(xml).toContain('MsCustomBox');
      if (renamed) zip.file(part, xml.replace(/MsCustomBox/g, 'Custombox').replace(/MsCustomPullQuote/g, 'CustomPullQuote'));
    }
    return zip.generateAsync({ type: 'uint8array' });
  };

  it.each([['with', true], ['without', false]])('come back under the IDs Word gives them %s custom properties', async (_name, properties) => {
    const { markdown, warnings } = await convertDocx(await savedByWord(properties));
    expect(warnings).toEqual([]);
    expect(markdown).toBe((await convertDocx(await savedByWord(properties, false))).markdown);
    expect(markdown).toEndWith(notes);
  });

  // As the body's (see IDs Word gives them): under export's ID, the
  // paragraph keeps a directive by it, which names no style the frontmatter
  // has; under Word's, it has none
  it.each([
    ['export\'s', false, '[^1]: <!-- style: box -->Boxed.<!-- /style -->\n'],
    ['Word\'s', true, '[^1]: Boxed.\n'],
  ])('warn that a custom style named with --> comes back without its note\'s paragraphs, under %s ID', async (_name, renamed, first) => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(await savedByWord(false, renamed));
    zip.file('word/styles.xml', (await zip.file('word/styles.xml')!.async('string')).replace('Custom: box', 'Custom: a--&gt;b'));
    const { markdown, warnings } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(warnings).toEqual(['Custom style "a-->b" has --> in its name, which would end a style directive\'s comment, '
      + 'so import can\'t keep it on its paragraphs; rename the style to keep it.']);
    expect(markdown).not.toContain('<!-- style: a-->b');
    expect(markdown).toContain(first + '\n    <!-- style: Pull Quote -->Quoted.<!-- /style -->\n');
  });

  it('warn of a custom style a Word user gave a comment\'s paragraph, which a comment can\'t keep', async () => {
    // Export writes a directive in a comment as its text, which comes back
    // as it was; a style on its paragraph, which only Word gives, is lost
    const md = head + 'Text {>>Note: <!-- style: box -->Boxed<!-- /style --><<} more.\n';
    const { docx } = await convertMdToDocx(md);
    expect(await partParagraphs(docx, 'word/comments.xml')).toEqual([':Note: &lt;!-- style: box --&gt;Boxed&lt;!-- /style --&gt;']);
    expect(await convertDocx(docx)).toMatchObject({ markdown: md, warnings: [] });
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const comments = await zip.file('word/comments.xml')!.async('string');
    zip.file('word/comments.xml', comments.replace(/(<w:comment\b[^>]*>\s*<w:p\b[^>]*>)/, '$1<w:pPr><w:pStyle w:val="MsCustomPullQuote"/></w:pPr>'));
    const { markdown, warnings } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toBe(md);
    expect(warnings).toEqual(['Custom style "Pull Quote" is on a comment\'s paragraph, which a comment can\'t keep, as it holds no style directive; import drops it there.']);
  });

  // One no directive could hold, which read as no style under Word's ID,
  // and so went with no warning: the comment's warning names it as Word
  // does, and there's no advice to rename it, which wouldn't keep it there
  it.each([
    ['Word\'s ID, with custom properties', true, true],
    ['export\'s ID, without custom properties', false, false],
  ])('warn of a custom style named with --> a Word user gave a comment\'s paragraph, under %s', async (_name, properties, renamed) => {
    const md = head + 'Text {>>Note.<<} more.\n';
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    if (!properties) zip.remove('docProps/custom.xml');
    const id = renamed ? 'CustomPullQuote' : 'MsCustomPullQuote';
    zip.file('word/styles.xml', (await zip.file('word/styles.xml')!.async('string')).replace(/MsCustomPullQuote/g, id).replace('Custom: Pull Quote', 'Custom: a--&gt;b'));
    const comments = await zip.file('word/comments.xml')!.async('string');
    zip.file('word/comments.xml', comments.replace(/(<w:comment\b[^>]*>\s*<w:p\b[^>]*>)/, '$1<w:pPr><w:pStyle w:val="' + id + '"/></w:pPr>'));
    const { markdown, warnings } = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(markdown).toEndWith('Text {>>Note.<<} more.\n');
    expect(warnings).toEqual(['Custom style "a-->b" is on a comment\'s paragraph, which a comment can\'t keep, as it holds no style directive; import drops it there.']);
  });

  // A tracked break after the first paragraph, whose style the note kept
  // apart from the break's para items, joined the paragraph after it, of
  // none, to it, in its style block, so the next export gave that one the
  // style
  it.each(['ins', 'del'])('keep a note\'s first paragraph\'s style off the paragraph after its tracked mark (w:%s)', async kind => {
    const md = head + 'Text.[^1]\n\n[^1]: <!-- style: box -->A<!-- /style -->\n\n    B\n';
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    const xml = await zip.file('word/footnotes.xml')!.async('string');
    zip.file('word/footnotes.xml', xml.replace('<w:pStyle w:val="MsCustomBox"/>',
      '<w:pStyle w:val="MsCustomBox"/><w:rPr><w:' + kind + ' w:id="99" w:author="x" w:date="2026-01-01T00:00:00Z"/></w:rPr>'));
    const docx = await zip.generateAsync({ type: 'uint8array' });
    expect(await partParagraphs(docx)).toEqual(['MsCustomBox: A', 'FootnoteText:B']);
    // As the body's: the break ends the paragraph's text, in its block
    const credit = '{@x (2026-01-01 00:00)}';
    const mark = kind === 'ins' ? '{++\n    \n    ++}' + credit : '{--\n    \n    --}' + credit;
    const { markdown } = await convertDocx(docx, undefined, { trackedChangeAttribution: true });
    expect(markdown).toBe(head + 'Text.[^1]\n\n[^1]: <!-- style: box -->\n\n    A' + mark + '\n\n    <!-- /style -->\n\n    B\n');
    const again = await convertMdToDocx(markdown);
    expect(await partParagraphs(again.docx)).toEqual(['MsCustomBox: A', 'FootnoteText:B']);
    expect((await convertDocx(again.docx, undefined, { trackedChangeAttribution: true })).markdown).toBe(markdown);
  });
});

describe('Custom Styles — List items', () => {
  const styled = '---\nstyles:\n  box:\n    font-style: italic\n---\n\n';
  const roundTrip = async (md: string) => (await convertDocx((await convertMdToDocx(md)).docx)).markdown;

  it.each([
    ['an item after a list', '- a\n\n<!-- style: box -->\n- b\n<!-- /style -->\n'],
    ['an item and a paragraph after a list', '- a\n\n<!-- style: box -->\n- b\n\nstyled\n<!-- /style -->\n'],
    ['a list', '<!-- style: box -->\n- b\n- c\n<!-- /style -->\n'],
    ['a list after a paragraph', '<!-- style: box -->\nstyled\n\n- b\n<!-- /style -->\n'],
    ['a numbered item after a list', '1. a\n\n<!-- style: box -->\n2. b\n<!-- /style -->\n'],
    ['task items', '<!-- style: box -->\n- [ ] b\n- [x] c\n<!-- /style -->\n'],
    ['an item with a sublist, a paragraph and a quote', '<!-- style: box -->\n- b\n  - c\n\n  para\n\n  > q\n- d\n<!-- /style -->\n'],
    ['an item before more of its list', '- a\n\n<!-- style: box -->\n- b\n<!-- /style -->\n\n- c\n'],
    ['a list before a numbered list that starts over', '<!-- style: box -->\n1. b\n2. c\n<!-- /style -->\n\n1. d\n'],
    ['an item, after an item with a paragraph that isn\'t', '- a\n\n  para\n\n<!-- style: box -->\n- b\n<!-- /style -->\n'],
  ])('keeps %s in a style block', async (_name, body) => {
    // A list item took no style of the block's in Word, so import wrote it
    // out of the block, which went around the block's paragraphs alone
    const md = styled + body;
    expect(await roundTrip(md)).toBe(md);
    expect(await roundTrip(await roundTrip(md))).toBe(md);
  });

  it('gives a list item in the block its style, under its numbering', async () => {
    const { docx } = await convertMdToDocx(styled + '<!-- style: box -->\n- b\n<!-- /style -->\n');
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toMatch(/<w:pPr><w:pStyle w:val="MsCustomBox"\/><w:numPr>(?:(?!<\/w:p>).)*<w:t>b<\/w:t>/);
  });

  it.each([
    ['a paragraph', '- a\n\n  <!-- style: box -->\n  styled\n  <!-- /style -->\n'],
    ['a paragraph, before the next item', '- a\n\n  <!-- style: box -->\n  styled\n  <!-- /style -->\n- b\n'],
    ['a paragraph, in a numbered item', '1. a\n\n   <!-- style: box -->\n   styled\n   <!-- /style -->\n'],
    ['two paragraphs', '- a\n\n  <!-- style: box -->\n  styled\n\n  more\n  <!-- /style -->\n'],
    ['a paragraph, before one that isn\'t', '- a\n\n  <!-- style: box -->\n  styled\n  <!-- /style -->\n\n  plain\n'],
    ['a paragraph, after one that isn\'t', '- a\n\n  plain\n\n  <!-- style: box -->\n  styled\n  <!-- /style -->\n'],
    ['a paragraph, before one after the list', '- a\n\n  <!-- style: box -->\n  styled\n  <!-- /style -->\n\npara\n'],
    ['a paragraph, in a sublist\'s item', '- a\n  - b\n\n    <!-- style: box -->\n    styled\n    <!-- /style -->\n- c\n'],
    ['paragraphs, in two items', '- a\n\n  <!-- style: box -->\n  styled\n  <!-- /style -->\n\n- b\n\n  <!-- style: box -->\n  more\n  <!-- /style -->\n'],
    // Which export writes as paragraphs in the item too. Only a blank line
    // ends a <div>'s HTML block, so the closing fence goes after one
    ['an HTML block', '- a\n\n  <!-- style: box -->\n  <div>styled</div>\n\n  <!-- /style -->\n'],
    ['a paragraph and an HTML block', '- a\n\n  <!-- style: box -->\n  styled\n\n  <div>more</div>\n\n  <!-- /style -->\n'],
    ['a comment', '- a\n\n  <!-- style: box -->\n  <!-- c -->\n  <!-- /style -->\n'],
    ['a paragraph and a comment', '- a\n\n  <!-- style: box -->\n  styled\n\n  <!-- c -->\n  <!-- /style -->\n'],
    ['a comment, before one that isn\'t', '- a\n\n  <!-- style: box -->\n  <!-- c -->\n  <!-- /style -->\n\n  plain\n'],
    // Whose fences, which have no tokens, export found in the source for
    // those of the block at the top level, with the blank lines around them
    ['a paragraph, before a block of its style after the list', '- a\n\n  <!-- style: box -->\n  styled\n  <!-- /style -->\n\n<!-- style: box -->\n\nmore\n\n<!-- /style -->\n'],
  ])('keeps a style block of %s in a list item', async (_name, body) => {
    // Export dropped its fences, as HTML blocks in an item, and gave the
    // paragraph no style
    const md = styled + body;
    expect(await roundTrip(md)).toBe(md);
    expect(await roundTrip(await roundTrip(md))).toBe(md);
  });

  it('gives a paragraph in a style block in a list item its style, with the item\'s indent', async () => {
    const { docx, warnings } = await convertMdToDocx(styled + '- a\n\n  <!-- style: box -->\n  styled\n  <!-- /style -->\n');
    expect(warnings).toEqual([]);
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toMatch(/<w:pPr><w:pStyle w:val="MsCustomBox"\/><w:ind w:left="720"\/><\/w:pPr>(?:(?!<\/w:p>).)*<w:t>styled<\/w:t>/);
  });

  it.each([
    ['Blockquote', '  > q\n'],
    ['List', '  - b\n'],
  ])('warns of a %s in a style block in a list item, which keeps no style', async (kind, block) => {
    const { warnings } = await convertMdToDocx(styled + '- a\n\n  <!-- style: box -->\n  styled\n\n' + block + '  <!-- /style -->\n');
    expect(warnings.some(warning => warning.startsWith(kind + ' inside a style block in a list item'))).toBe(true);
  });

  it('keeps a style block in a list item in the style of a block the item is in', async () => {
    // Import wrote no fences around the paragraph, as the style was its
    // item's, but export gives a paragraph in an item in a block the
    // continuation's style, so the next export lost the paragraph's
    const md = twoStyles + '<!-- style: box -->\n- a\n\n  <!-- style: box -->\n  p\n  <!-- /style -->\n';
    const first = await convertMdToDocx(md);
    expect(await paragraphStyles(first.docx)).toEqual(['MsCustomBox:a', 'MsCustomBox:p']);
    const markdown = (await convertDocx(first.docx)).markdown;
    expect(markdown).toBe(md);
    expect(await paragraphStyles((await convertMdToDocx(markdown)).docx)).toEqual(['MsCustomBox:a', 'MsCustomBox:p']);
  });

  it('closes a style block a list item is in where a style block opens in the item, with a warning', async () => {
    // As a style block that opens in another closes it. Export left the
    // block the item is in open, so the items after it took its style
    const md = twoStyles + '<!-- style: box -->\n- a\n\n  <!-- style: note -->\n  p\n  <!-- /style -->\n- b\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual(['Nested <!-- style: --> directives are not supported; outer style "box" closed implicitly.']);
    expect(await paragraphStyles(docx)).toEqual(['MsCustomBox:a', 'MsCustomNote:p', ':b']);
    const markdown = (await convertDocx(docx)).markdown;
    expect(markdown).toBe(md);
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(md);
  });

  it('closes a style block in a list item where another opens in the item before its closing fence, with a warning', async () => {
    // As a style block that opens in another closes it, which a block at the
    // top level that a block in the item opens in warns of. In the item, the
    // second block took the place of the first with no warning
    const md = twoStyles + '- a\n\n  <!-- style: box -->\n  p\n\n  <!-- style: note -->\n  q\n  <!-- /style -->\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual(['Nested <!-- style: --> directives are not supported; outer style "box" closed implicitly.']);
    expect(await paragraphStyles(docx)).toEqual([':a', 'MsCustomBox:p', 'MsCustomNote:q']);
    // Import closes the first block before the second, which the next
    // export reads with no warning
    const markdown = (await convertDocx(docx)).markdown;
    expect(markdown).toBe(twoStyles + '- a\n\n  <!-- style: box -->\n  p\n  <!-- /style -->\n\n  <!-- style: note -->\n  q\n  <!-- /style -->\n');
    const again = await convertMdToDocx(markdown);
    expect(again.warnings).toEqual([]);
    expect((await convertDocx(again.docx)).markdown).toBe(markdown);
  });

  it('closes a style block in a list item where a block opens in an item of its sublist, with a warning', async () => {
    // As a style block that opens in another closes it. The sublist's item
    // read its blocks alone, so the block in the item above it stayed open,
    // with no warning, and the item's paragraph after the sublist took its
    // style
    const md = twoStyles + '- a\n\n  <!-- style: box -->\n  p\n\n  - x\n\n    <!-- style: note -->\n    y\n    <!-- /style -->\n\n  q\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([
      'List inside a style block in a list item exported without the style (not supported). Move the style block outside the list for round-trip fidelity.',
      'Nested <!-- style: --> directives are not supported; outer style "box" closed implicitly.',
    ]);
    expect(await paragraphStyles(docx)).toEqual([':a', 'MsCustomBox:p', ':x', 'MsCustomNote:y', 'ManuscriptListContinuation:q']);
    const markdown = (await convertDocx(docx)).markdown;
    expect(markdown).toBe(twoStyles + '- a\n\n  <!-- style: box -->\n  p\n  <!-- /style -->\n\n  - x\n\n    <!-- style: note -->\n    y\n    <!-- /style -->\n\n  q\n');
    const again = await convertMdToDocx(markdown);
    expect(again.warnings).toEqual([]);
    expect((await convertDocx(again.docx)).markdown).toBe(markdown);
  });

  it('keeps the place of a quote in a list item after a sublist and a style block in the item that closes one at the top level', async () => {
    // The block's close at the top level, which Word gets nothing for,
    // ended the items open as other blocks do, so export kept no record of
    // the quote's place, and import read it in the sublist's item, by its
    // indent
    const md = twoStyles + '<!-- style: box -->\n- a\n  - x\n\n  <!-- style: note -->\n  <!-- /style -->\n\n  > > > > q\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual(['Nested <!-- style: --> directives are not supported; outer style "box" closed implicitly.']);
    const markdown = (await convertDocx(docx)).markdown;
    expect(markdown).toBe(twoStyles + '<!-- style: box -->\n- a\n  - x\n\n  > > > > q\n\n<!-- /style -->\n');
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  it('keeps two quotes in a list item as one around a style block in the item that closes one at the top level', async () => {
    // Which Word has as one, with nothing between them. Export counted the
    // block's close at the top level, which Word gets nothing for, as the
    // end of the first, so the records of the quotes went to other groups
    // than import reads, and the second came back after the block's closing
    // fence, out of the list on the next trip
    const md = twoStyles + '<!-- style: box -->\n- a\n\n  > q1\n\n  <!-- style: note -->\n  <!-- /style -->\n\n  > q2\n';
    const markdown = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
    expect(markdown).toBe(twoStyles + '<!-- style: box -->\n- a\n\n  > q1\n\n  > q2\n\n<!-- /style -->\n');
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  it('writes nothing between a quote in a list item and the next item for a style block in the item that closes one at the top level', async () => {
    // Export took the block's close at the top level, which Word gets
    // nothing for, for the block after the quote, which isn't the list's
    // next item, and wrote an empty paragraph there, which ends the list in
    // Word
    const JSZip = (await import('jszip')).default;
    /** The paragraphs Word has between q and b, with no IDs */
    const between = async (md: string) => {
      const xml = await (await JSZip.loadAsync((await convertMdToDocx(twoStyles + md)).docx)).file('word/document.xml')!.async('string');
      const paragraphs = [...xml.matchAll(/<w:p\b[^>]*>(?:(?!<\/w:p>).)*<\/w:p>|<w:p\/>/gs)].map(([p]) => p.replace(/ w(?:14)?:(?:paraId|textId|rsidR|rsidRDefault)="[^"]*"/g, ''));
      return paragraphs.slice(paragraphs.findIndex(p => p.includes('>q<')) + 1, paragraphs.findIndex(p => p.includes('>b<')));
    };
    expect(await between('<!-- style: box -->\n- a\n\n  > q\n\n  <!-- style: note -->\n  <!-- /style -->\n- b\n'))
      .toEqual(await between('<!-- style: box -->\n- a\n\n  > q\n- b\n'));
  });

  it.each([
    ['a quote', '> p2\n'],
    ['a paragraph', 'p2\n'],
    ['an item of the list', '- i2\n'],
    ['a quote and a style block', '> p2\n\n<!-- style: note -->\n\n\np3\n\n\n<!-- /style -->\n\n\np4\n'],
  ])('writes the fence of a style block a block in a list item of only a quote closes, before %s, with a blank line on each side', async (_name, after) => {
    // Import writes the fence after the item, where the block's paragraphs
    // end in Word, which the source has no line of. Export counted no place
    // for it among the closing fences, so it took the blank lines of the
    // next one, or none, and the fences after it each those of the one
    // after, and a quote after it its own blank lines again, as if after
    // the quote in the item
    const md = twoStyles + '<!-- style: box -->\n\n- i0\n\n  <!-- style: box -->\n\n  > i1\n\n' + after;
    const markdown = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
    expect(markdown).toBe(twoStyles + '<!-- style: box -->\n\n- i0\n\n  > i1\n\n<!-- /style -->\n\n' + after);
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  const itemQuote = '<!-- style: box -->\n\n- i0\n\n  <!-- style: box -->\n\n  > i1\n\n';
  const sameBlock = 'p2\n\n\n<!-- /style -->\n\n\np3\n';
  it.each([
    ['a block of its style', itemQuote + '<!-- style: box -->\n\n' + sameBlock, itemQuote.replace('  <!-- style: box -->\n\n', '') + sameBlock],
    ['a block of its style opened twice', itemQuote + '<!-- style: box -->\n\n<!-- style: box -->\n\n' + sameBlock, itemQuote.replace('  <!-- style: box -->\n\n', '') + sameBlock],
    ['an empty block of another style and a block of its style', itemQuote + '<!-- style: note -->\n<!-- /style -->\n\n<!-- style: box -->\n\n' + sameBlock, itemQuote.replace('  <!-- style: box -->\n\n', '') + sameBlock],
    ['a quote and a block of its style, after a heading between its paragraphs', '<!-- style: box -->\n\np0\n\n## h\n\n- i0\n\n  <!-- style: box -->\n\n  > i1\n\n> q\n\n<!-- style: box -->\n\n' + sameBlock,
      '<!-- style: box -->\n\np0\n\n## h\n\n- i0\n\n  > i1\n\n> q\n\n' + sameBlock],
    ['a quote and a block of its style that starts with an item, after a heading between its paragraphs', '<!-- style: box -->\n\np0\n\n## h\n\n- i0\n\n  <!-- style: box -->\n\n  > i1\n\n> q\n\n<!-- style: box -->\n\n- i2\n<!-- /style -->\n\np3\n',
      '<!-- style: box -->\n\np0\n\n## h\n\n- i0\n\n  > i1\n\n> q\n\n- i2\n<!-- /style -->\n\np3\n'],
    ['a quote, the body of a comment on it and a block of its style that starts with an item, after a heading between its paragraphs',
      '<!-- style: box -->\n\np0\n\n## h\n\n- i0\n\n  <!-- style: box -->\n\n  > i1\n\n> {#1}q{/1}\n\n{#1>>note<<}\n\n<!-- style: box -->\n\n- i2\n<!-- /style -->\n\np3\n',
      '<!-- style: box -->\n\np0\n\n## h\n\n- i0\n\n  > i1\n\n> {==q==}{>>note<<}\n\n- i2\n<!-- /style -->\n\np3\n'],
  ])('writes no fence after a style block a block in a list item of only a quote closes, before %s, which import reads as the same', async (_name, md, expected) => {
    // Word has nothing between the blocks' paragraphs, or only blocks it
    // can't give their style, as between a block's paragraphs, so import
    // reads them as one block, and writes no fence between them. Export
    // counts no place for one, so the block's closing fence keeps its own
    // blank lines
    const markdown = (await convertDocx((await convertMdToDocx(twoStyles + md)).docx)).markdown;
    expect(markdown).toBe(twoStyles + expected);
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  const merged = (text: string) => '<!-- style: box -->\n\nB.\n\n' + text + '\n\n<!-- /style -->\n\n';
  it.each([
    ['two blocks of a style with nothing between', '<!-- style: box -->\n\nB.\n\n<!-- /style -->\n\n<!-- style: box -->\n\nC.\n\n<!-- /style -->\n\n', merged('C.')],
    ['two blocks of a style, the second\'s closing fence after two blank lines', '<!-- style: box -->\n\nB.\n\n<!-- /style -->\n\n<!-- style: box -->\n\nC.\n\n\n<!-- /style -->\n\n', merged('C.\n')],
    ['three blocks of a style with nothing between', '<!-- style: box -->\n\nB.\n\n<!-- /style -->\n\n<!-- style: box -->\n\nC.\n\n<!-- /style -->\n\n<!-- style: box -->\n\nC2.\n\n<!-- /style -->\n\n', merged('C.\n\nC2.')],
    ['two blocks of a style with an empty block of another between', '<!-- style: box -->\n\nB.\n\n<!-- /style -->\n\n<!-- style: note -->\n<!-- /style -->\n\n<!-- style: box -->\n\nC.\n\n<!-- /style -->\n\n', merged('C.')],
    ['a block of its style after an empty block of another opening closes one', '<!-- style: box -->\n\nB.\n\n<!-- style: note -->\n\n<!-- style: box -->\n\nC.\n\n<!-- /style -->\n\n', merged('C.')],
    ['a block of its style after a block in a list item of only a quote closes one', itemQuote + '<!-- style: box -->\n\nC.\n\n<!-- /style -->\n\n', itemQuote.replace('  <!-- style: box -->\n\n', '') + 'C.\n\n<!-- /style -->\n\n'],
    ['a block of its style opened twice after a block in a list item of only a quote closes one', itemQuote + '<!-- style: box -->\n\n<!-- style: box -->\n\nC.\n\n<!-- /style -->\n\n', itemQuote.replace('  <!-- style: box -->\n\n', '') + 'C.\n\n<!-- /style -->\n\n'],
    ['a block of its style after a block in a list item of only a quote closes one, and an empty block of another', itemQuote + '<!-- style: note -->\n<!-- /style -->\n\n<!-- style: box -->\n\nC.\n\n<!-- /style -->\n\n', itemQuote.replace('  <!-- style: box -->\n\n', '') + 'C.\n\n<!-- /style -->\n\n'],
  ])('keeps the blank lines of the fences after %s, which import reads as one block', async (_name, md, expected) => {
    // Import writes neither the closing fence between the blocks nor the
    // opening fence after it, but export counted a place for that opening
    // fence among the opening fences, and for the closing fence among the
    // closing ones where the source has it, so each fence after took the
    // blank lines of the one before it
    const after = 'D.\n\n<!-- style: box -->\n\n\nE.\n\n\n<!-- /style -->\n\nF.\n';
    const markdown = (await convertDocx((await convertMdToDocx(twoStyles + md + after)).docx)).markdown;
    expect(markdown).toBe(twoStyles + expected + after);
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  const fencesAfter = 'D.\n\n<!-- style: box -->\n\n\nE.\n\n\n<!-- /style -->\n\nF.\n';
  const parted = (text: string, style = 'box') => '<!-- style: ' + style + ' -->\n\n' + text + '\n\n<!-- /style -->\n\n';
  it.each([
    ['at the end of the first', parted('B.\n\n<!-- references -->') + parted('C.'), parted('B.') + '<!-- references -->\n\n' + parted('C.')],
    ['before the first paragraph of the second', parted('B.') + parted('<!-- references -->\n\nC.'), parted('B.') + '<!-- references -->\n\n' + parted('C.')],
    ['before the first paragraph of the second, after a quote between those of the first', parted('B.\n\n> q\n\nB2.') + parted('<!-- references -->\n\nC.'), parted('B.\n\n> q\n\nB2.') + '<!-- references -->\n\n' + parted('C.')],
  ])('keeps the blank lines of the fences after two blocks of a style the bibliography\'s place parts, %s', async (_name, md, expected) => {
    // Import closes the block at the bibliography's place and opens another
    // after it, so it writes both fences there, and each fence keeps its
    // own place: it reads neither block as going on from the other
    const markdown = (await convertDocx((await convertMdToDocx(twoStyles + md + fencesAfter)).docx)).markdown;
    expect(markdown).toBe(twoStyles + expected + fencesAfter);
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  it.each([
    ['between two paragraphs', parted('B.\n\n<!-- references -->\n\nC.'), parted('B.\n\n<!-- /style -->\n\n<!-- references -->\n\n<!-- style: box -->\n\nC.')],
    ['with two blank lines on each side', parted('B.\n\n\n<!-- references -->\n\n\nC.'), parted('B.\n\n<!-- /style -->\n\n\n<!-- references -->\n\n\n<!-- style: box -->\n\nC.')],
    ['before an item of a list', parted('B.\n\n<!-- references -->\n\n- C.'), parted('B.\n\n<!-- /style -->\n\n<!-- references -->\n\n<!-- style: box -->\n\n- C.')],
    ['after an item of a list', parted('- B.\n\n<!-- references -->\n\nC.'), parted('- B.\n\n<!-- /style -->\n\n<!-- references -->\n\n<!-- style: box -->\n\nC.')],
    ['and a section after it', parted('B.\n\n<!-- references -->\n\nC.\n\n<!-- landscape -->\n\nL.\n\n<!-- /landscape -->\n\nC2.'),
      parted('B.\n\n<!-- /style -->\n\n<!-- references -->\n\n<!-- style: box -->\n\nC.\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\n\nL.\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n<!-- style: box -->\n\nC2.')],
    ['before a block of another style and one of its style', parted('B.\n\n<!-- references -->\n\nC.') + parted('X.', 'note') + parted('Y.'),
      parted('B.\n\n<!-- /style -->\n\n<!-- references -->\n\n<!-- style: box -->\n\nC.') + parted('X.', 'note') + parted('Y.')],
  ])('keeps the blank lines of the fences after a style block with the bibliography\'s place in it, %s', async (_name, md, expected) => {
    // Import closes the block at the bibliography's place and opens it
    // again after it, as at a section's fence, with fences export counted
    // no place for, so each fence after took the blank lines of the one
    // before it, or none
    const markdown = (await convertDocx((await convertMdToDocx(twoStyles + md + fencesAfter)).docx)).markdown;
    expect(markdown).toBe(twoStyles + expected + fencesAfter);
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  it('writes the opening fence after the bibliography\'s place in a style block that runs to the document\'s end with a blank line after it', async () => {
    // Export counted no place for it, so it had no blank line after it
    const md = twoStyles + '<!-- style: box -->\n\nB.\n\n<!-- references -->\n\nC.\n';
    const markdown = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
    expect(markdown).toBe(twoStyles + '<!-- style: box -->\n\nB.\n\n<!-- /style -->\n\n<!-- references -->\n\n<!-- style: box -->\n\nC.\n\n<!-- /style -->\n');
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  const noteAfter = 'D.\n\n<!-- style: note -->\n\n\nN.\n\n\n<!-- /style -->\n\nF.\n';
  it.each([
    ['a section\'s fence before the bibliography\'s place in its block', 'A.\n\n<!-- style: box -->\n\n<!-- landscape -->\n\nL.\n\n<!-- /landscape -->\n\n<!-- references -->\n\nP9.\n\n<!-- /style -->\n\n' + parted('P16.'),
      'A.\n\n<!-- landscape -->\n\n<!-- style: box -->\n\nL.\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n<!-- references -->\n\n' + parted('P9.\n\nP16.'), fencesAfter],
    ['a block of only a heading before them', parted('# H') + parted('B.\n\n<!-- references -->\n\nC.') + parted('C2.'), '# H\n\n' + parted('B.') + '<!-- references -->\n\n' + parted('C.\n\nC2.'), fencesAfter],
    ['a section\'s fence in the first, before a block with the bibliography\'s place', parted('C.\n\n<!-- landscape -->\n\nL.\n\n<!-- /landscape -->\n\nP16.') + parted('P17.') + 'G.\n\n' + parted('B.\n\n<!-- references -->\n\nP9.'),
      parted('C.\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\n\nL.\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n<!-- style: box -->\n\nP16.\n\nP17.') + 'G.\n\n' + parted('B.') + '<!-- references -->\n\n' + parted('P9.'), fencesAfter],
    ['the second ending in a section after the bibliography\'s place, before another', 'Z.\n\n' + parted('A.') + parted('B.\n\n<!-- references -->\n\n<!-- landscape -->\n\nL.\n\n<!-- /landscape -->') + parted('C4.'),
      'Z.\n\n' + parted('A.\n\nB.') + '<!-- references -->\n\n<!-- landscape -->\n\n' + parted('L.') + '<!-- /landscape -->\n\n' + parted('C4.'), noteAfter],
    ['a block of only the bibliography\'s place before them, the second with a quote between its paragraphs', 'Z.\n\n' + parted('<!-- references -->') + parted('A.') + parted('B.\n\n> q\n\nC.'),
      'Z.\n\n<!-- references -->\n\n' + parted('A.\n\nB.') + '> q\n\n' + parted('C.'), noteAfter],
  ])('keeps the blank lines of the fences, as before, in a document with the bibliography\'s place in a style block and two blocks of a style import reads as one, with %s', async (_name, md, expected, after) => {
    // Import writes no fences between such blocks, and the places they
    // take as two where export can't count blocks as import does made up
    // for those of the fences import writes at the bibliography's place,
    // which export counts none for in such a document, as before
    const markdown = (await convertDocx((await convertMdToDocx(twoStyles + md + after)).docx)).markdown;
    expect(markdown).toBe(twoStyles + expected + after);
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  const listInBlockWarning = 'List inside a style block in a list item exported without the style (not supported). Move the style block outside the list for round-trip fidelity.';
  const nestedWarning = 'Nested <!-- style: --> directives are not supported; outer style "box" closed implicitly.';

  it('keeps a sublist in a list item where a style block in the item that closes one at the top level opens before it', async () => {
    // Import closed the block at the top level before the sublist, with a
    // fence there that ended the item, so the next trip read the sublist at
    // the top level, and the paragraph after it out of the item
    const md = twoStyles + '<!-- style: box -->\n- a\n\n  <!-- style: note -->\n\n  - x\n\n  p\n  <!-- /style -->\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([listInBlockWarning, nestedWarning]);
    expect(await paragraphStyles(docx)).toEqual(['MsCustomBox:a', ':x', 'MsCustomNote:p']);
    const markdown = (await convertDocx(docx)).markdown;
    expect(markdown).toBe(md);
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(md);
  });

  it('closes a style block at the top level in a list item before a sublist with nothing in a style block after it, as an empty block in the item', async () => {
    // Which closes the block at the top level as the one there did, as a
    // closing fence would end the item there
    const md = twoStyles + '<!-- style: box -->\n- a\n\n  <!-- style: note -->\n  - x\n  <!-- /style -->\n\n  q\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([listInBlockWarning, nestedWarning]);
    expect(await paragraphStyles(docx)).toEqual(['MsCustomBox:a', ':x', 'ManuscriptListContinuation:q']);
    const markdown = (await convertDocx(docx)).markdown;
    expect(markdown).toBe(twoStyles + '<!-- style: box -->\n- a\n\n  <!-- style: box -->\n  <!-- /style -->\n  - x\n\n  q\n');
    const again = await convertMdToDocx(markdown);
    expect(again.warnings).toEqual([nestedWarning]);
    expect(await paragraphStyles(again.docx)).toEqual(['MsCustomBox:a', ':x', 'ManuscriptListContinuation:q']);
    expect((await convertDocx(again.docx)).markdown).toBe(markdown);
  });

  it('closes a style block at the top level in the item of a sublist before an item of it with no style, so the sublist stays one list', async () => {
    // Not in the item the sublist is in, before the item, which ends the
    // sublist there, so the next export started its numbering again
    const md = twoStyles + '<!-- style: box -->\n1. a\n   1. b\n\n      <!-- style: note -->\n   2. c\n   3. d\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([nestedWarning]);
    expect(await paragraphStyles(docx)).toEqual(['MsCustomBox:a', 'MsCustomBox:b', ':c', ':d']);
    const markdown = (await convertDocx(docx)).markdown;
    expect(markdown).toBe(twoStyles + '<!-- style: box -->\n1. a\n   1. b\n\n      <!-- style: box -->\n      <!-- /style -->\n   2. c\n   3. d\n');
    expect((await convertDocx((await convertMdToDocx(markdown)).docx)).markdown).toBe(markdown);
  });

  it.each([
    ['in the item before it', styled + '- a\n\n  <!-- style: box -->\n  p\n  <!-- /style -->\n\n<!-- indent -->\n- b\n'],
    ['in the item before it, that closes one at the top level', twoStyles + '<!-- style: box -->\n- a\n\n  <!-- style: note -->\n  p\n  <!-- /style -->\n\n<!-- indent -->\n- b\n'],
    // Which import closes in the item
    ['with no closing fence in the item', styled + '- a\n\n  <!-- style: box -->\n  p\n\n<!-- no-indent -->\n- b\n',
      styled + '- a\n\n  <!-- style: box -->\n  p\n  <!-- /style -->\n\n<!-- no-indent -->\n- b\n'],
    ['at the top level', styled + '<!-- style: box -->\n- a\n<!-- /style -->\n\n<!-- indent -->\n- b\n'],
    // Which import writes after the fence
    ['at the top level after it', styled + '- a\n\n<!-- indent -->\n\n<!-- style: box -->\n- b\n<!-- /style -->\n',
      styled + '- a\n\n<!-- style: box -->\n<!-- indent -->\n- b\n<!-- /style -->\n'],
  ])('keeps an indent directive between list items beside a style block %s', async (_name, md, back = md) => {
    // Which reads as right after the item, as Word gets no paragraph for
    // the block's fences. Export took a fence for a block between the item
    // and the directive, so it kept no record of the directive, and the two
    // lists of bullets came back as one, with no directive
    expect(await roundTrip(md)).toBe(back);
    expect(await roundTrip(back)).toBe(back);
  });

  it('drops a style block in an item of a list in a quote, with a warning, so it closes no block around the quote', async () => {
    // The quote's items are its paragraphs, in its style, as it has no
    // lists, so the block's fences go, as they did before list items held
    // style blocks. The opening one closed the block around the quote, so
    // the paragraphs after the quote lost its style
    const md = twoStyles + '<!-- style: box -->\nx\n\n> - a\n>\n>   <!-- style: note -->\n>   p\n>   <!-- /style -->\n\ny\n<!-- /style -->\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([
      'HTML block inside list item dropped during conversion (not supported). Move the content outside the list for round-trip fidelity.',
      'List inside blockquote exported as quote paragraphs (not supported). Move it outside the quote for round-trip fidelity.',
    ]);
    expect(await paragraphStyles(docx)).toEqual(['MsCustomBox:x', 'GitHubBlockquote:a', 'GitHubBlockquote:p', 'MsCustomBox:y']);
  });

  it('parses style blocks in many list items in linear time', () => {
    // The search of the source for each fence in an item, for the comments
    // after it, started at the first line, and each fence took the list's
    // lines as its own, which the spacing of quotes compared in full for each
    const md = (n: number) => Array.from({ length: n }, (_, k) => '- i' + k + '\n\n  <!-- style: box -->\n  p' + k + '\n  <!-- /style -->\n').join('\n');
    const time = (n: number) => {
      const text = md(n);
      return fastestRun(() => parseMd(text));
    };
    expect(growthOverSixteenfold(time, 500)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  it('drops a one-line style block in a list item, with a warning', async () => {
    // As it did before style blocks in items, which read the whole line as
    // an opening fence, with the text in the style's name, and dropped the
    // text with only a warning that no style of that name was declared
    const { docx, warnings } = await convertMdToDocx(styled + '- a\n\n  <!-- style: box -->styled<!-- /style -->\n\n  plain\n');
    expect(warnings).toEqual(['HTML block inside list item dropped during conversion (not supported). Move the content outside the list for round-trip fidelity.']);
    expect(await paragraphStyles(docx)).toEqual([':a', 'ManuscriptListContinuation:plain']);
  });

  it('keeps a style block in a list item that Word has at a level the list skips, with tabs', async () => {
    // Import wrote its paragraph at the level Markdown nests the item at,
    // but its fences at Word's, as code, which export dropped, with the
    // style
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(styled + '- c\n\n\t<!-- style: box -->\n\tp\n\t<!-- /style -->\n\n- d\n\t- e\n')).docx);
    let xml = await zip.file('word/document.xml')!.async('string');
    const item = /<w:p\b[^>]*>(?:(?!<\/w:p>).)*?<w:t>c<\/w:t>/s.exec(xml)![0];
    xml = xml.replace(item, item.replace('<w:ilvl w:val="0"/>', '<w:ilvl w:val="2"/>'));
    const paragraph = /<w:p\b[^>]*>(?:(?!<\/w:p>).)*?<w:t>p<\/w:t>/s.exec(xml)![0];
    xml = xml.replace(paragraph, paragraph.replace('w:left="720"', 'w:left="2160"'));
    zip.file('word/document.xml', xml);
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    const expected = '-\tc\n\n\t<!-- style: box -->\n\tp\n\t<!-- /style -->\n\n-\td\n\t-\te\n';
    expect(markdown.endsWith('\n' + expected)).toBe(true);
    const again = await convertMdToDocx(markdown);
    expect(again.warnings).toEqual([]);
    expect(await paragraphStyles(again.docx)).toContain('MsCustomBox:p');
    expect((await convertDocx(again.docx)).markdown).toBe(markdown);
  });
});

describe('Custom Styles — Quotes beside fences', () => {
  /** Each paragraph's style and text, but a comment's, which is hidden */
  const shown = async (docx: Uint8Array) => (await paragraphStyles(docx)).filter(p => !p.includes('&lt;!--'));
  /** That `md` comes back as `expected`, after the frontmatter, with the
   *  same paragraphs in the same styles in Word, `styles`, and that the
   *  next trip gives Word the same paragraphs and import the same Markdown */
  const twoTrips = async (md: string, expected: string, styles: string[]) => {
    const first = await convertMdToDocx(twoStyles + md);
    expect(await shown(first.docx)).toEqual(styles);
    const back = (await convertDocx(first.docx)).markdown;
    expect(back).toBe(twoStyles + expected);
    const second = await convertMdToDocx(back);
    expect(await shown(second.docx)).toEqual(styles);
    expect((await convertDocx(second.docx)).markdown).toBe(back);
  };

  it.each([
    ['a style block of quotes alone, with no blank line after its fence', '> a\n\n<!-- style: box -->\n> b\n', '> a\n\n> b\n', ['GitHubBlockquote:a', 'GitHubBlockquote:b']],
    ['a style block of quotes alone, with no blank line around its fence', '> a\n<!-- style: box -->\n> b\n<!-- /style -->\n', '> a\n\n> b\n', ['GitHubBlockquote:a', 'GitHubBlockquote:b']],
    ['a block a list item drops', '- i1\n\n  > i2\n\n  <!-- landscape -->\n  > i3\n', '- i1\n\n  > i2\n\n  > i3\n', [':i1', 'GitHubBlockquote:i2', 'GitHubBlockquote:i3']],
    ['a block a quote\'s list item drops', '> - i1\n>\n>   > i2\n>\n>   <!-- landscape -->\n>   > i3\n', '> i1\n> > i2\n>\n> > i3\n', ['GitHubBlockquote:i1', 'GitHubBlockquote:i2', 'GitHubBlockquote:i3']],
  ])('keeps two quotes apart around %s', async (_name, md, expected, styles) => {
    // Import writes nothing for what was between them, and wrote the blank
    // lines before the second quote, of which there were none, so the two
    // came back on lines in a row, which the next trip read as one
    // paragraph
    await twoTrips(md, expected, styles);
  });

  it.each([
    ['a style block\'s opening fence', '> q\n<!-- style: box -->\n\np1\n\np2\n', '> q\n<!-- style: box -->\n\np1\n\np2\n\n<!-- /style -->\n', ['GitHubBlockquote:q', 'MsCustomBox:p1', 'MsCustomBox:p2']],
    ['a section\'s fence', '> q\n<!-- landscape -->\n\np1\n\np2\n\n<!-- /landscape -->\n', '> q\n<!-- landscape -->\n\np1\n\np2\n\n<!-- /landscape -->\n', ['GitHubBlockquote:q', ':p1', ':p2']],
  ])('keeps the blank line between the paragraphs after a quote and %s right after it', async (_name, md, expected, styles) => {
    // The blank lines after the quote, none, are the fence's, but went to
    // the paragraph after the one after the fence, which the fence's own
    // record spaces
    await twoTrips(md, expected, styles);
  });

  it.each([
    ['a sublist of the other type', '<!-- style: box -->\n- i0\n  - i1\n\n    > i2\n\n  1. i3\n<!-- /style -->\n', ['MsCustomBox:i0', 'MsCustomBox:i1', 'GitHubBlockquote:i2', 'MsCustomBox:i3']],
    ['a list of the other type', '<!-- style: box -->\n- i0\n\n  > q\n\n1. n\n<!-- /style -->\n', ['MsCustomBox:i0', 'GitHubBlockquote:q', 'MsCustomBox:n']],
    ['a paragraph after the list', '<!-- style: box -->\n- i0\n\n  > q\n\np1\n<!-- /style -->\n', ['MsCustomBox:i0', 'GitHubBlockquote:q', 'MsCustomBox:p1']],
  ])('keeps a style block open past a quote at the end of a list item before %s', async (_name, md, styles) => {
    // Export writes an empty paragraph there, which ends the list block,
    // and has no style, so import closed the block at it, and opened
    // another at the top level after it, which ended the list
    await twoTrips(md, md, styles);
  });

  it.each([
    ['a list of the other type, after the block\'s closing fence', '<!-- style: box -->\n\n1. i0\n\n   > p1\n\n<!-- /style -->\n\n2. i2\n', '<!-- style: box -->\n\n1. i0\n\n   > p1\n\n<!-- /style -->\n\n2. i2\n', ['MsCustomBox:i0', 'GitHubBlockquote:p1', ':i2']],
    ['a sublist of the other type, where a block in the item closes it', '<!-- style: box -->\n\n- i0\n\n  - i1\n\n    <!-- style: box -->\n\n    > p2\n\n  1. i3\n', '<!-- style: box -->\n\n- i0\n\n  - i1\n\n    > p2\n\n    <!-- style: box -->\n    <!-- /style -->\n\n  1. i3\n', ['MsCustomBox:i0', 'MsCustomBox:i1', 'GitHubBlockquote:p2', ':i3']],
  ])('closes a style block after a quote at the end of a list item before %s, so the next trip reads the lists the same', async (_name, md, expected, styles) => {
    // Import closed the block at the top level at the empty paragraph after
    // the quote, before the item, which ended the list there: the next
    // trip read the sublist at the top level, or wrote a comment to keep the
    // two lists apart, which the fence after the quote did
    await twoTrips(md, expected, styles);
  });

  it('keeps an empty style block in a list item after a quote tight against the next item', async () => {
    // The blank lines after the quote, none, went to the item after the
    // block's fences, so the next trip wrote a blank line before it
    await twoTrips('<!-- style: box -->\n\n- i0\n\n  - i1\n\n    > p2\n    <!-- /style -->\n\n    <!-- style: box -->\n\n  - i3\n',
      '<!-- style: box -->\n\n- i0\n\n  - i1\n\n    > p2\n\n    <!-- style: box -->\n    <!-- /style -->\n  - i3\n',
      ['MsCustomBox:i0', 'MsCustomBox:i1', 'GitHubBlockquote:p2', ':i3']);
  });

  it.each([
    ['a comment and a paragraph in the item', '- i0\n\n  > i1\n  <!-- c -->\n\n  p2\n\np3\n', '- i0\n\n  > i1\n\n  <!-- c -->\n\n  p2\n\np3\n', [':i0', 'GitHubBlockquote:i1', 'ManuscriptListContinuation:p2', ':p3']],
    ['a block the item drops', '- i0\n\n  - i1\n\n    > i2\n    <!-- landscape -->\n\np3\n', '- i0\n\n  - i1\n\n    > i2\n\np3\n', [':i0', ':i1', 'GitHubBlockquote:i2', ':p3']],
  ])('keeps a paragraph after a list apart from a quote in its item, with no blank line after the quote, and %s', async (_name, md, expected, styles) => {
    // The blank lines after the quote, none, went to the paragraph after
    // the list, which the next trip read as the quote's, or the one before
    await twoTrips(md, expected, styles);
  });

  it('finds each quote in the source past lines the same as one after a quote', async () => {
    // Export puts a blank line in after a quote with none, so a block after
    // it is a line later than in the source, and the same line in the next
    // block matched it there. Each block after that was looked for a line
    // later, and the quotes after it lost the blank lines around them
    await twoTrips('> q\n<!-- c -->\n<!-- c -->\n\np1\n\n> p\n\np2\n\n<!-- c -->\n', '> q\n<!-- c -->\n<!-- c -->\n\np1\n\n> p\n\np2\n\n<!-- c -->\n',
      ['GitHubBlockquote:q', ':p1', 'GitHubBlockquote:p', ':p2']);
  });

  it.each([
    ['a fenced code block', '  ```\n  > q\n  ```\n'],
    ['an HTML block', '  <pre>\n  > q\n'],
  ])('finds a quote in a list item in the source past %s the item drops, which holds its line', async (_name, block) => {
    // The item drops the block, which no token has, so the search for the
    // quote after it started before the block, and found the quote's line
    // in it, with no blank lines around it
    await twoTrips('- i1\n\n' + block + '\n  > q\n\n\n\np\n', '- i1\n\n  > q\n\n\n\np\n', [':i1', 'GitHubBlockquote:q', ':p']);
  });

  it.each([
    ['a comment the item drops', '- i1\n\n  <!-- landscape -->\n  > q\n\n  > q\n\n\n\np\n', '- i1\n\n  > q\n\n  > q\n\n\n\np\n', [':i1', 'GitHubBlockquote:q', 'GitHubBlockquote:q', ':p']],
    ['a comment the item drops, two blank lines after the item\'s text', '- i1\n\n\n  <!-- landscape -->\n  > q\n\np\n', '- i1\n\n\n  > q\n\np\n', [':i1', 'GitHubBlockquote:q', ':p']],
    ['a fenced code block the item drops', '- i1\n\n  ```\n  x\n  ```\n  > q\n\np\n', '- i1\n\n  > q\n\np\n', [':i1', 'GitHubBlockquote:q', ':p']],
    ['a comment the item drops after another quote', '- i1\n\n  > q0\n\n\n  <!-- landscape -->\n  > q\n\np\n', '- i1\n\n  > q0\n\n\n  > q\n\np\n', [':i1', 'GitHubBlockquote:q0', 'GitHubBlockquote:q', ':p']],
    ['a comment the item drops, with fewer blank lines after it', '- i1\n\n\n  <!-- landscape -->\n\n  > q\n\np\n', '- i1\n\n\n  > q\n\np\n', [':i1', 'GitHubBlockquote:q', ':p']],
  ])('keeps the blank lines before %s for the quote after it', async (_name, md, expected, styles) => {
    // Import writes the blank lines the source had right before the quote,
    // after the block, of which there were none, so the quote came back on
    // the line after the item's text. Word has nothing of the block, so the
    // blank lines on either side of it are the quote's, as many as on the
    // side with more
    await twoTrips(md, expected, styles);
  });

  it.each([
    ['a paragraph in the item', '- i1\n\n  > q\n  <!-- landscape -->\n\n\n  p2\n\np\n', '- i1\n\n  > q\n\n\n  p2\n\np\n', [':i1', 'GitHubBlockquote:q', 'ManuscriptListContinuation:p2', ':p']],
    ['the next item', '- i1\n\n  > q\n  <!-- landscape -->\n\n\n- i2\n', '- i1\n\n  > q\n\n\n- i2\n', [':i1', 'GitHubBlockquote:q', ':i2']],
    ['a paragraph after the list', '- i1\n\n  > q\n  <!-- landscape -->\n\n\np\n', '- i1\n\n  > q\n\n\np\n', [':i1', 'GitHubBlockquote:q', ':p']],
  ])('keeps the blank lines after a block a list item drops after a quote for %s', async (_name, md, expected, styles) => {
    // Import writes the blank lines the source had right after the quote,
    // before the block, of which there were none
    await twoTrips(md, expected, styles);
  });

  it.each([
    ['the next item', '- i1\n\n  <!-- landscape -->\n- i2\n', '- i1\n\n- i2\n', [':i1', ':i2']],
    ['the next item, after a fenced code block', '- i1\n\n  ```\n  x\n  ```\n- i2\n', '- i1\n\n- i2\n', [':i1', ':i2']],
    ['a sublist', '- i0\n\n  - i1\n\n    <!-- landscape -->\n    - i2\n', '- i0\n\n  - i1\n\n    - i2\n', [':i0', ':i1', ':i2']],
    ['a comment after the list', '- i1\n\n  ```\n  x\n  ```\n<!-- c -->\n\np\n', '- i1\n\n<!-- c -->\n\np\n', [':i1', ':p']],
  ])('keeps the blank line before a block a list item drops for %s after the block', async (_name, md, expected, styles) => {
    // The item or the comment after the block had no blank line right
    // before it, so export recorded none, and import wrote the list tight,
    // or the comment on the line after the item
    await twoTrips(md, expected, styles);
  });

  it.each([
    ['a quote after a rule', 'p\n\n- ***\n  > q\n', 'p\n\n- \n  > q\n', [':p', 'GitHubBlockquote:q']],
    ['a quote after a fenced code block', 'p\n\n- ```\n  x\n  ```\n  > q\n', 'p\n\n- \n  > q\n', [':p', 'GitHubBlockquote:q']],
    ['a quote after a rule in an item of numbers', 'p\n\n1. ***\n   > q\n', 'p\n\n1. \n   > q\n', [':p', 'GitHubBlockquote:q']],
    ['a comment after the list, after a rule', 'p\n\n- ***\n<!-- c -->\n\nq\n', 'p\n\n- \n<!-- c -->\n\nq\n', [':p', ':q']],
  ])('keeps %s on a list item\'s marker line, which the item drops, as it was', async (_name, md, expected, styles) => {
    // The item's marker line, which Word gets the item's paragraph for, was
    // among the lines of the block it dropped, so the blank line before the
    // item went for the quote's or the comment's, and import wrote the
    // quote after the list
    await twoTrips(md, expected, styles);
  });

  it.each([
    ['a line without a > after a quote in a list item', '- i0\n\n  > q1\n  l2\n\np\n', '- i0\n\n  > q1\n\n  l2\n\np\n', [':i0', 'GitHubBlockquote:q1', 'ManuscriptListContinuation:l2', ':p']],
    // Import writes the end where the document ends, as export closes the
    // section there
    ['a landscape directive without its end between two quotes', '> q0\n\n<!-- landscape -->\n> q\n\np\n', '> q0\n\n<!-- landscape -->\n> q\n\np\n\n<!-- /landscape -->\n', ['GitHubBlockquote:q0', 'GitHubBlockquote:q', ':p']],
  ])('keeps the blank lines around a quote beside %s', async (_name, md, expected, styles) => {
    // The line map since #533 finds these quotes' lines in the source
    await twoTrips(md, expected, styles);
  });

  it('finds a quote in the source past a LaTeX environment that holds its line, whose lines preprocessing rewrites', async () => {
    // markdown-it reads the environment wrapped as display math, whose
    // lines aren't the source's, so the search for the quote after it
    // started before it, and found the quote's line in it, with no blank
    // lines after it. Export now takes each quote's lines in the source
    // from where each preprocessing step says it wrote them from.
    const back = (await convertDocx((await convertMdToDocx('\\begin{equation}\n> q\n\\end{equation}\n\n> q\n\n\np\n')).docx)).markdown;
    expect(back.endsWith('\n\n> q\n\n\np\n')).toBe(true);
  });

  it.each([
    ['the blank lines at the end export trims', 'p\n\n\n> [!NOTE] q\n\n\n', 'p\n\n\n> [!NOTE] q\n'],
    ['the note of a missing citation export takes out before it', 'Citation data for @k was not found in the bibliography file.\n> [!NOTE] q\n', '> [!NOTE] q\n'],
  ])('keeps the blank lines before an alert, and its marker\'s line, past %s', async (_name, md, expected) => {
    // The line after the alert came from the alert's own line, where
    // export wrote its last line end, and the alert's line came from the
    // line export took out before it, so the alert had no lines, or the
    // note's
    expect((await convertDocx((await convertMdToDocx(md)).docx)).markdown).toBe(expected);
  });

  it.each([
    ['the note of a missing citation', 'Citation data for @a was not found in the bibliography file.'],
    ['a note\'s definition', '[^1]: d'],
  ])('reads the blank lines after a quote past %s right after it, which export takes out, as past a line of text', async (_name, line) => {
    // The blank line after the line export took out came from its own
    // line, so the quote's lines went on past the line taken out, and the
    // blank lines after it were the quote's
    const JSZip = (await import('jszip')).default;
    const after = async (md: string) => {
      const xml = await (await JSZip.loadAsync((await convertMdToDocx(md)).docx)).file('docProps/custom.xml')!.async('string');
      return /name="MANUSCRIPT_BLOCKQUOTE_POST_CONTENT_BLANK_LINES_[^"]*"[^>]*>(?:(?!<\/property>).)*?<vt:lpwstr>([^<]*)</s.exec(xml)?.[1];
    };
    expect(await after('> q\n' + line + '\n\n\np\n')).toBe('{"0":0}');
    expect(await after('> q\nx\n\n\np\n')).toBe('{"0":0}');
  });

  it('keeps three blank lines between two quotes before a table whose cell number formatting writes on fewer lines', async () => {
    // Codex's: export took the lines of the whole document as unknown
    // where number formatting wrote a table on fewer lines, so no quote got
    // the blank lines around it
    const md = '---\ntable-digits: 2\n---\n\n> a\n\n\n\n> b\n\n<table><tr><td data-mm-kind="number" data-mm-raw="0">\n-\n</td></tr></table>\n';
    expect((await convertDocx((await convertMdToDocx(md)).docx)).markdown)
      .toBe('---\ntable-digits: 2\n---\n\n> a\n\n\n\n> b\n\n<table>\n  <tr>\n    <td>\n      <p>0.00</p>\n    </td>\n  </tr>\n</table>\n');
  });

  it('reads an alert\'s marker\'s line as holding no text where a comment\'s body over lines is all it holds', async () => {
    // Codex's: export read the marker's line in the source, which holds the
    // body's start but not its end, so it took the body for text, and
    // import, with the label hidden, wrote the comment after it on the
    // marker's line, which the next export read as the alert's text
    const md = '---\ncallout-labels: false\n---\n\n> [!NOTE] {#1>>a\n> b<<}\n>\n> <!-- c -->\n>\n> q\n';
    const back = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
    expect(back).toBe('---\ncallout-labels: false\n---\n\n> [!NOTE]\n>     <!-- c -->\n>\n> q\n');
    expect((await convertDocx((await convertMdToDocx(back)).docx)).markdown).toBe(back);
  });
});

describe('Custom Styles — Blocks Word can\'t style', () => {
  // Word gives a style block's style to its paragraphs and list items, but
  // a heading, a quote, code, a table or a thematic break keeps its own, so
  // import, which reads a block by its paragraphs' style, wrote such a
  // block outside it, after its closing fence or before its opening one.
  // A block of only such blocks still loses its fences, as Word has no
  // paragraph to count it by (see recording in generateDocumentXml)
  /** Import's Markdown for the export of `md`, after the frontmatter */
  const trip = async (md: string) => (await convertDocx((await convertMdToDocx(twoStyles + md)).docx)).markdown.slice(twoStyles.length);
  /** What the first style block of box holds in `md` */
  const inside = (md: string) => {
    const start = md.indexOf('<!-- style: box -->\n');
    const end = md.indexOf('<!-- /style -->', start);
    return start === -1 || end === -1 ? undefined : md.slice(start, end);
  };

  it.each([
    ['fenced code', '```\nk\n```', 'k'],
    ['indented code', '    k', 'k'],
    ['a table', '| k |\n|---|\n| 1 |', '| k |'],
    ['an HTML table', '<table><tr><td>k</td></tr></table>', 'k'],
    ['a quote', '> k', '> k'],
    ['an alert', '> [!NOTE]\n> k', '> k'],
    ['a heading', '## k', '## k'],
    ['a thematic break', '---', '\n---\n'],
    ['display math', '$' + '$\nk\n$' + '$', 'k'],
    ['an HTML block', '<div>k</div>', '<div>k</div>'],
    ['a list', '- k', '- k'],
  ])('keeps %s in the block, between its paragraphs, or at its start or end', async (_name, block, shown) => {
    for (const md of [
      '<!-- style: box -->\n\np\n\n' + block + '\n\nq\n\n<!-- /style -->\n',
      'p\n\n<!-- style: box -->\n\n' + block + '\n\nq\n\n<!-- /style -->\n',
      '<!-- style: box -->\n\np\n\n' + block + '\n\n<!-- /style -->\n\nq\n',
    ]) {
      const back = await trip(md);
      expect([md, inside(back)?.includes(shown)]).toEqual([md, true]);
      // And the paragraphs where they were
      expect([md, inside(back)?.includes('\np\n')]).toEqual([md, inside(md)!.includes('\np\n')]);
      expect([md, inside(back)?.includes('\nq\n')]).toEqual([md, inside(md)!.includes('\nq\n')]);
      expect(await trip(back)).toBe(back);
    }
  });

  it.each([
    ['a heading before a block that starts with one', '# s\n\n<!-- style: box -->\n\n## t\n\np\n\n<!-- /style -->\n'],
    ['a quote after a block that ends with a heading', '<!-- style: box -->\n\np\n\n# h\n\n<!-- /style -->\n\n> o\n\nz\n'],
    ['code between two blocks of the same style that end and start with such blocks', '<!-- style: box -->\n\np\n\n```\na\n```\n\n<!-- /style -->\n\n```\nb\n```\n\n> o\n\n<!-- style: box -->\n\n> r\n\n# h\n\nq\n\n<!-- /style -->\n'],
    ['two blocks of the same style, one that ends and one that starts with such a block', '<!-- style: box -->\n\np\n\n```\na\n```\n\n<!-- /style -->\n\n<!-- style: box -->\n\n> r\n\nq\n\n<!-- /style -->\n'],
    ['quotes between blocks of either style', '<!-- style: box -->\n\np\n\n<!-- /style -->\n\n> a\n\n<!-- style: note -->\n\nn\n\n<!-- /style -->\n\n> b\n\n<!-- style: box -->\n\n# h\n\nq\n\n<!-- /style -->\n'],
    ['a block with such a block between its paragraphs and at its end, before another of its style', '<!-- style: box -->\n\np\n\n# h\n\nq\n\n```\na\n```\n\n<!-- /style -->\n\n<!-- style: note -->\n\nn\n\n<!-- /style -->\n\n<!-- style: box -->\n\nr\n\n<!-- /style -->\n'],
    ['code after a block that ends with code', '<!-- style: box -->\n\np\n\n```\na\n```\n\n<!-- /style -->\n\n```\nb\n```\n'],
    ['code before a block that starts with code', '```\na\n```\n\n<!-- style: box -->\n\n```\nb\n```\n\np\n\n<!-- /style -->\n'],
  ])('keeps the blocks in and out of style blocks as they were, with %s', async (_name, md) => {
    // Export records how many such blocks each style block starts and ends
    // with, and those between its paragraphs, so import keeps those outside
    // out
    const back = await trip(md);
    expect(back).toBe(md);
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['a heading, with no blank line by its fences', 'x\n\n<!-- style: box -->\n# h\n<!-- /style -->\n\ny\n\n<!-- style: note -->\n\np\n\n<!-- /style -->\n',
      'x\n\n# h\n\ny\n\n<!-- style: note -->\n\np\n\n<!-- /style -->\n'],
    ['a heading, before two blank lines', 'x\n\n<!-- style: box -->\n\n# h\n\n<!-- /style -->\n\ny\n\n\n<!-- style: note -->\n\np\n\n<!-- /style -->\n',
      'x\n\n# h\n\ny\n\n\n<!-- style: note -->\n\np\n\n<!-- /style -->\n'],
    ['nothing', 'x\n\n<!-- style: box -->\n<!-- /style -->\n\ny\n\n<!-- style: note -->\n\np\n\n<!-- /style -->\n',
      'x\n\ny\n\n<!-- style: note -->\n\np\n\n<!-- /style -->\n'],
    ['a comment\'s body Word gets no paragraph of', 'x {#1}a{/1}\n\n<!-- style: box -->\n{#1>>c<<}\n<!-- /style -->\n\ny\n\n<!-- style: note -->\n\np\n\n<!-- /style -->\n',
      'x {==a==}{>>c<<}\n\ny\n\n<!-- style: note -->\n\np\n\n<!-- /style -->\n'],
    ['paragraphs, which opens again in its style', '<!-- style: box -->\n\np\n<!-- style: box -->\nq\n\n<!-- /style -->\n\ny\n\n<!-- style: note -->\nr\n<!-- /style -->\n',
      '<!-- style: box -->\n\np\n\nq\n\n<!-- /style -->\n\ny\n\n<!-- style: note -->\nr\n<!-- /style -->\n'],
  ])('keeps the blank lines by the fences of a style block after one of %s', async (_name, md, expected) => {
    // Import writes no fence of a block Word has no paragraph of in its
    // style, nor the second opening fence of one, and the next block's
    // fences took the blank lines recorded for those, which export
    // numbered among the fences
    const back = await trip(md);
    expect(back).toBe(expected);
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['a paragraph', 'p2\n'],
    ['a heading and a paragraph', '## h\n\np2\n'],
    ['a paragraph, after a quote the block ends with', 'p2\n', '> q\n\n'],
    ['a comment and a heading', '<!-- c -->\n\n## h\n'],
    ['a list', '- i2\n'],
  ])('keeps the blank lines by the fences after a style block that one of another style opening in it closes, which holds %s', async (_name, inner, tail = '') => {
    // Import writes a closing fence where the block's style ends, before
    // the next one's paragraph in its own, which the source has no line
    // of. Export counted no place for it among the closing fences, so it
    // took the blank lines of the next block's closing fence, and that one
    // those of the one after it
    const md = '<!-- style: box -->\n\np1\n\n' + tail + '<!-- style: note -->\n\n' + inner + '\n<!-- /style -->\n\n\n<!-- style: box -->\n\np3\n\n\n<!-- /style -->\n\n\np4\n';
    const back = await trip(md);
    expect(back).toBe(md.replace('<!-- style: note -->', '<!-- /style -->\n\n<!-- style: note -->'));
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['ends with code, with no closing fence', '<!-- style: box -->\n\np\n\n```\na\n```\n', '<!-- style: box -->\n\np\n\n```\na\n```\n\n<!-- /style -->\n'],
    ['is opened twice, with no fence between, and starts with code', '<!-- style: box -->\n\n<!-- style: box -->\n\n```\na\n```\n\n- i\n', '<!-- style: box -->\n\n```\na\n```\n\n- i\n\n<!-- /style -->\n'],
  ])('keeps code in a block that %s', async (_name, md, expected) => {
    // Import closes the first at the end, as export does. The second's
    // first opening fence starts a block Word has nothing of, which neither
    // counts among those it opens
    const back = await trip(md);
    expect(back).toBe(expected);
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['closes after it', '<!-- style: box -->\n\n- i0\n\n  > p1\n\n> p2\n\n<!-- /style -->\n', '<!-- style: box -->\n\n- i0\n\n  > p1\n\n> p2\n\n<!-- /style -->\n'],
    ['has no closing fence', '<!-- style: box -->\n\n- x\n  > i0\n\n> i1\n', '<!-- style: box -->\n\n- x\n  > i0\n\n> i1\n\n<!-- /style -->\n'],
  ])('keeps a quote after a list whose item ends with a quote in a block that %s', async (_name, md, expected) => {
    // The quote after the list keeps its own style in Word, and import
    // closed the block before it, right after the item's quote, with two
    // blank lines after the fence. Export records it at the block's end
    const back = await trip(md);
    expect(back).toBe(expected);
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['code after a block', '<!-- style: box -->\n\nx{++\n\n++}\n\n<!-- /style -->\n\n```\ncode\n```\n'],
    ['a heading after a block', '<!-- style: box -->\n\nx{++\n\n++}\n\n<!-- /style -->\n\n# H\n'],
    ['code a block starts with', 'x{++\n\n++}\n\n<!-- style: box -->\n\n```\ncode\n```\n\ny\n\n<!-- /style -->\n'],
    ['a quote after a block, as a deleted mark', '<!-- style: box -->\n\nx{--\n\n--}\n\n<!-- /style -->\n\n> q\n'],
  ])('keeps a tracked paragraph mark before %s', async (_name, md) => {
    // Word has the mark on the paragraph after it, where import writes a
    // fence it places by the records, which it wrote before the mark, and
    // lost the mark
    const back = await trip(md);
    expect(back).toBe(md);
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['a quote, before a paragraph', '<!-- style: box -->\n\n> q\n<!-- /style -->\n\np\n', '> q\n\np\n'],
    ['an alert, before a paragraph', '<!-- style: box -->\n\n> [!NOTE]\n> q\n<!-- /style -->\n\np\n', '> [!NOTE]\n> q\n\np\n'],
    ['a quote, before code and a paragraph', '<!-- style: box -->\n\n> q\n<!-- /style -->\n\n```\nc\n```\n\np\n', '> q\n\n```\nc\n```\n\np\n'],
    ['a quote, after a paragraph', 'p\n\n<!-- style: box -->\n> q\n\n<!-- /style -->\n', 'p\n\n> q\n'],
    ['nothing, before a paragraph', '> q\n<!-- style: box -->\n<!-- /style -->\n\np\n', '> q\n\np\n'],
    ['a quote, with no blank line on either side of its fence', '<!-- style: box -->\n\n> q\n<!-- /style -->\np\n', '> q\np\n'],
    ['a comment\'s body Word gets no paragraph of and a quote, before a paragraph', 'x {#c1}a{/c1}\n\n<!-- style: box -->\n\n{#c1>>@A | body<<}\n\n> q\n<!-- /style -->\n\np\n', 'x {==a==}{>>@A | body<<}\n\n> q\n\np\n'],
    ['only a comment\'s body Word gets no paragraph of, right after a quote, before a paragraph', 'x {#c1}a{/c1}\n\n> q\n<!-- style: box -->\n{#c1>>@A | body<<}\n<!-- /style -->\n\np\n', 'x {==a==}{>>@A | body<<}\n\n> q\n\np\n'],
  ])('keeps the blank lines past the fences of a block of %s', async (_name, md, expected) => {
    // Import can't write the fences of a block Word has no paragraph of in
    // its style, and wrote the blank lines between the quote and its fence
    // in their place, as many as the side with fewer had, which a
    // paragraph or code right after a quote followed. It writes as many as
    // the side with more
    const back = await trip(md);
    expect(back).toBe(expected);
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['an opening fence', '<!-- style: box -->'],
    ['a closing fence', '<!-- /style -->'],
  ])('keeps a blank line between an HTML table in a block Word has no paragraph of and a quote right after %s', async (_name, fence) => {
    // Import wrote the quote on the line after the table's, where the fence
    // it can't write stood, so the next export read it into the table's
    // HTML block
    const back = await trip('<!-- style: box -->\n\n<table><tr><td>a</td></tr></table>\n\n' + fence + '\n> p1\n');
    expect(back).toMatch(/<\/table>\n\n> p1\n$/);
    expect(back).not.toContain('<!--');
    expect(await trip(back)).toBe(back);
  });

  /** The paragraphs Word gets of `md` */
  const paragraphs = async (md: string) => {
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync((await convertMdToDocx(twoStyles + md)).docx)).file('word/document.xml')!.async('string');
    return xml.match(/<w:p[ >/]/g)?.length ?? 0;
  };
  const code = '```js\nlet x = 1;\n```';
  it.each([
    // The empty paragraph after a code block, which export decided from the
    // block after it, where the closing fence hid it
    ['code last in a style block, before a paragraph', 'p\n\n<!-- style: box -->\n\n' + code + '\n\n<!-- /style -->\n\nq\n', 'p\n\n' + code + '\n\nq\n'],
    ['code last in a style block, before a list', 'p\n\n<!-- style: box -->\n\n' + code + '\n\n<!-- /style -->\n\n- q\n', 'p\n\n' + code + '\n\n- q\n'],
    ['code before a paragraph in a style block', 'p\n\n<!-- style: box -->\n\n' + code + '\n\nr\n\n<!-- /style -->\n\nq\n', 'p\n\n<!-- style: box -->\n\n' + code + '\n\nr\n\n<!-- /style -->\n\nq\n'],
    // An empty paragraph after a quote last in the document, from the blank
    // line before what Word gets none of after it
    ['a quote, then a comment\'s body to the end', 'x {#c1}a{/c1}\n\n> q\n\n{#c1>>@A | body<<}\n', 'x {==a==}{>>@A | body<<}\n\n> q\n'],
    ['a quote last in a style block at the end', '<!-- style: box -->\n\n> a\n\n<!-- /style -->\n', '> a\n'],
    ['a quote, then a comment\'s body and a paragraph', 'x {#c1}a{/c1}\n\n> q\n\n{#c1>>@A | body<<}\n\nr\n', 'x {==a==}{>>@A | body<<}\n\n> q\n\nr\n'],
  ])('gives Word the paragraphs of %s on the first trip as on the next', async (_name, md, expected) => {
    const back = await trip(md);
    expect(back).toBe(expected);
    expect(await paragraphs(md)).toBe(await paragraphs(back));
    expect(await trip(back)).toBe(back);
  });

  // Code last in a block with a paragraph of its style, whose fences import
  // writes, keeps the spacing it had, on each trip
  it.each([
    ['before a paragraph', 'p\n\n<!-- style: box -->\n\nr\n\n' + code + '\n\n<!-- /style -->\n\nq\n', 4],
    ['before a block of another style, which closes it', '<!-- style: box -->\n\nr\n\n' + code + '\n<!-- style: note -->\n\nq\n\n<!-- /style -->\n', 3],
    ['before a table', '<!-- style: box -->\n\nr\n\n' + code + '\n\n<!-- /style -->\n| a |\n|---|\n| b |\n', 4],
    ['before an HTML table', '<!-- style: box -->\n\nr\n\n' + code + '\n\n<!-- /style -->\n<table><tr><td>a</td></tr></table>\n', 3],
  ])('gives Word the paragraphs of code last in a style block with a paragraph of it %s, as before', async (_name, md, count) => {
    expect(await paragraphs(md)).toBe(count);
    const back = await trip(md);
    expect(await paragraphs(back)).toBe(count);
    expect(await trip(back)).toBe(back);
  });

  // Where import writes what follows otherwise than after a paragraph, or
  // writes the block's fences, the spacing is as before
  it.each([
    // Import writes the comment right after the code
    ['code alone in a style block, then a comment right after its closing fence', 'p\n\n<!-- style: box -->\n\n' + code + '\n\n<!-- /style -->\n<!-- c -->\n'],
    // Import closes the block after the quote, as it has a paragraph of its
    // style
    ['a quote in a style block no fence closes, then a comment\'s body', '<!-- style: box -->\n\n{#1}a{/1}\n\n> q\n\n{#1>>@A | body<<}\n'],
  ])('gives Word the paragraphs of %s as before', async (_name, md) => {
    const back = await trip(md);
    expect(await paragraphs(md)).toBe(await paragraphs(back));
    expect(await trip(back)).toBe(back);
  });

  // A quote last of what import writes of the body, past what Word gets
  // nothing of, as a style block's fences or a comment's body, before the
  // definitions of notes or links, which import writes after the body, has
  // no empty paragraph after it, as at the end. Export wrote one, which
  // import wrote as blank lines before the definitions, and the next export
  // dropped
  it.each([
    ['a quote alone in a style block, before a note\'s definition', 'T[^1].\n\n<!-- style: box -->\n> q\n<!-- /style -->\n\n[^1]: a\n', 'T[^1].\n\n> q\n\n[^1]: a\n', 'T.\n\n> q\n'],
    ['a quote alone in a style block with blank lines, before a note\'s definition', 'T[^1].\n\n<!-- style: box -->\n\n> q\n\n<!-- /style -->\n\n[^1]: a\n', 'T[^1].\n\n> q\n\n[^1]: a\n', 'T.\n\n> q\n'],
    ['an alert alone in a style block, before a note\'s definition', 'T[^1].\n\n<!-- style: box -->\n\n> [!NOTE]\n> q\n\n<!-- /style -->\n\n[^1]: a\n', 'T[^1].\n\n> [!NOTE]\n> q\n\n[^1]: a\n', 'T.\n\n> [!NOTE]\n> q\n'],
    ['a quote alone in a style block, before a definition no reference uses', 'T.\n\n<!-- style: box -->\n> q\n<!-- /style -->\n\n[^1]: a\n', 'T.\n\n> q\n', 'T.\n\n> q\n'],
    ['a quote alone in a style block, before a link\'s definition', 'T [l].\n\n<!-- style: box -->\n\n> q\n\n<!-- /style -->\n\n[l]: http://x.org\n', 'T [l](http://x.org).\n\n> q\n', 'T.\n\n> q\n'],
    ['a quote, then a comment\'s body and a note\'s definition', 'x {#c1}a{/c1}[^1]\n\n> q\n\n{#c1>>@A | body<<}\n\n[^1]: n\n', 'x {==a==}{>>@A | body<<}[^1]\n\n> q\n\n[^1]: n\n', 'x {#c1}a{/c1}\n\n> q\n\n{#c1>>@A | body<<}\n'],
    ['a quote, then a note\'s definition and a comment\'s body', 'x {#c1}a{/c1}[^1]\n\n> q\n\n[^1]: n\n\n{#c1>>@A | body<<}\n', 'x {==a==}{>>@A | body<<}[^1]\n\n> q\n\n[^1]: n\n', 'x {#c1}a{/c1}\n\n> q\n\n{#c1>>@A | body<<}\n'],
  ])('gives Word the paragraphs of %s on the first trip as at the end, and on the next', async (_name, md, expected, end) => {
    const back = await trip(md);
    expect(back).toBe(expected);
    // Those of the quote at the end, with its border's two
    const atEnd = await paragraphs(end);
    expect(await paragraphs(md)).toBe(atEnd);
    expect(await paragraphs(back)).toBe(atEnd);
    expect(await trip(back)).toBe(back);
    expect(await trip(await trip(back))).toBe(back);
  });

  // A quote last in a block a paragraph of its style is in, whose fences
  // import writes, keeps the empty paragraph export writes after it, as at
  // the end, before a note's definition. Import wrote that paragraph after
  // the blank lines export recorded after the closing fence, and then the
  // definition after a blank line of its own, so the blank lines grew on
  // each trip
  it.each([
    ['a quote in a list item', '<!-- style: box -->\n\n- x\n  > q\n\n<!-- /style -->'],
    ['an alert in a list item', '<!-- style: box -->\n\n- x\n  > [!NOTE]\n  > q\n\n<!-- /style -->'],
    ['a paragraph, then a quote in a list item', '<!-- style: box -->\n\np\n\n- x\n  > q\n\n<!-- /style -->'],
    ['a paragraph, then a quote', '<!-- style: box -->\n\np\n\n> q\n\n<!-- /style -->'],
  ])('keeps the Markdown and Word\'s paragraphs of a style block that ends with %s, before a note\'s definition, on each trip', async (_name, block) => {
    const md = 'T[^1].\n\n' + block + '\n\n[^1]: a\n';
    const atEnd = await paragraphs('T.\n\n' + block + '\n');
    let back = md;
    for (let k = 0; k < 3; k++) {
      expect(await paragraphs(back)).toBe(atEnd);
      back = await trip(back);
      expect(back).toBe(md);
    }
  });

  // Where Word gets a block after the quote, or it's at the end, or past
  // code or a table, the paragraphs are as before
  const table = '| a |\n|---|\n| b |';
  it.each([
    ['a quote at the end', 'T.\n\n> q\n', 4],
    ['a quote alone in a style block at the end', 'T.\n\n<!-- style: box -->\n\n> q\n\n<!-- /style -->\n', 4],
    ['a quote in a list item last in a style block at the end', 'T.\n\n<!-- style: box -->\n\n- x\n  > q\n\n<!-- /style -->\n', 6],
    ['a quote in a list item, before a note\'s definition', 'T[^1].\n\n- x\n  > q\n\n[^1]: a\n', 5],
    ['a quote, before a note\'s definition', 'T[^1].\n\n> q\n\n[^1]: a\n', 4],
    ['a quote alone in a style block, before a paragraph', 'T.\n\n<!-- style: box -->\n> q\n<!-- /style -->\n\nP\n', 6],
    ['a quote alone in a style block, before a note\'s definition and a paragraph', 'T[^1].\n\n<!-- style: box -->\n> q\n<!-- /style -->\n\n[^1]: a\n\nP\n', 6],
    ['a quote last in a style block, before a paragraph', 'T.\n\n<!-- style: box -->\n\np\n\n> q\n\n<!-- /style -->\n\nP\n', 7],
    ['a quote, then a comment\'s body, a paragraph and a note\'s definition', 'x {#c1}a{/c1}[^1]\n\n> q\n\n{#c1>>@A | body<<}\n\nr\n\n[^1]: n\n', 6],
    // The paragraph of a space, which import drops, as before
    ['a quote, then a paragraph of a space and a note\'s definition', 'T[^1].\n\n> q\n\n&#32;\n\n[^1]: a\n', 6],
    ['code last in a style block, before a note\'s definition', 'T[^1].\n\n<!-- style: box -->\n\np\n\n' + code + '\n\n<!-- /style -->\n\n[^1]: a\n', 3],
    ['code alone in a style block, before a note\'s definition', 'T[^1].\n\n<!-- style: box -->\n\n' + code + '\n\n<!-- /style -->\n\n[^1]: a\n', 2],
    ['a table last in a style block, before a note\'s definition', 'T[^1].\n\n<!-- style: box -->\n\np\n\n' + table + '\n\n<!-- /style -->\n\n[^1]: a\n', 4],
    ['a table alone in a style block, before a note\'s definition', 'T[^1].\n\n<!-- style: box -->\n\n' + table + '\n\n<!-- /style -->\n\n[^1]: a\n', 3],
  ])('gives Word the paragraphs of %s, as before', async (_name, md, count) => {
    expect(await paragraphs(md)).toBe(count);
  });

  /** Import's Markdown for the export of `md` with `count` empty paragraphs
   *  after the last of its body, as Word writes them */
  const withEmptyAtEnd = async (md: string, count: number) => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(twoStyles + md)).docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const at = xml.lastIndexOf('<w:sectPr');
    zip.file('word/document.xml', xml.slice(0, at) + '<w:p/>'.repeat(count) + xml.slice(at));
    const docx = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    return (await convertDocx(docx)).markdown.slice(twoStyles.length);
  };

  it.each([1, 2])('writes a note\'s definition a blank line after a style block\'s closing fence that %i empty paragraphs follow, as at the end', async count => {
    const md = 'T[^1].\n\n<!-- style: box -->\n\np\n\n<!-- /style -->\n\n[^1]: a\n';
    expect(await withEmptyAtEnd(md, count)).toBe(md);
    expect(await withEmptyAtEnd('T.\n\n<!-- style: box -->\n\np\n\n<!-- /style -->\n', count)).toBe('T.\n\n<!-- style: box -->\n\np\n\n<!-- /style -->\n');
  });

  it('writes the empty paragraphs after a quote at the body\'s end, before a note\'s definition, as before', async () => {
    // With no fence between, as blank lines, which the next export drops
    expect(await withEmptyAtEnd('T[^1].\n\n> q\n\n[^1]: a\n', 1)).toBe('T[^1].\n\n> q\n\n\n\n[^1]: a\n');
  });

  it('finds the quotes last of what import writes of the body in linear time', () => {
    const md = (n: number) => Array.from({ length: n }, (_, k) => 'x {#c' + k + '}a{/c' + k + '}\n\n<!-- style: box -->\n> q\n<!-- /style -->\n\n{#c' + k + '>>@A | b<<}\n').join('\n') + '\n[l]: http://x.org\n';
    const time = (n: number) => {
      const text = md(n);
      return fastestRun(() => parseMd(text));
    };
    expect(growthOverSixteenfold(time, 250)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  it.each([
    ['a paragraph', '> a\n\n<!-- style: box -->\n> b\n<!-- style: box -->\np\n<!-- /style -->\n'],
    ['a block on one line', '> a\n\n<!-- style: box -->\n> b\n<!-- style: box -->p<!-- /style -->\n'],
  ])('keeps a quote right after the opening fence of a block that opens again in its style before %s', async (_name, md) => {
    // The block goes on past its second opening fence, as Word has it, and
    // import writes its first, which the count of the blank lines before
    // the quote went past, as though import wrote neither
    const back = await trip(md);
    expect(back).toBe('> a\n\n<!-- style: box -->\n> b\np\n<!-- /style -->\n');
    expect(await trip(back)).toBe(back);
  });

  /** The style block the line of `text`, alone or after a heading's or a
   *  quote's marker, is in, in `md`, or '' for none */
  const blockOf = (md: string, text: string): string => {
    let open = '';
    for (const line of md.split('\n')) {
      const fence = /^<!-- (?:style: (\w+)|\/style) -->$/.exec(line);
      if (fence) open = fence[1] ?? '';
      else if (line === text || line.endsWith(' ' + text)) return open;
    }
    return 'missing';
  };
  const labelless = twoStyles.replace('---\n', '---\ncallout-labels: false\n');

  it.each([
    ['a block with such a block between its paragraphs, which ends where another of its style starts after only such blocks', twoStyles,
      '<!-- style: box -->\n\np1\n\n## h1\n\np2\n\n<!-- /style -->\n\n## h2\n\n<!-- style: box -->\n\np3\n\n<!-- /style -->\n', ['h1', 'h2']],
    ['a block of only such blocks', twoStyles,
      '<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- style: note -->\n\n```\nk1\n```\n\n<!-- /style -->\n\n<!-- style: box -->\n\np2\n\n<!-- /style -->\n\n'
      + '<!-- style: note -->\n\np3\n\n## h1\n\n<!-- /style -->\n\n## h2\n\n<!-- style: box -->\n\np4\n\n## h3\n\n## h4\n\n<!-- /style -->\n\n## h5\n', ['k1', 'h1', 'h2', 'h3', 'h4', 'h5']],
    ['an alert whose lead export leaves out, with its label', labelless, '<!-- style: box -->\n\np1\n\n> [!NOTE]\n>\n> b1\n\n<!-- /style -->\n\n## h1\n', ['b1', 'h1']],
    ['a section\'s fence in a block', twoStyles,
      '<!-- style: box -->\n\np1\n\n<!-- landscape -->\n\np2\n\n<!-- /landscape -->\n\np3\n\n<!-- /style -->\n\n<!-- style: note -->\n\np4\n\n## h1\n\n<!-- /style -->\n\n## h2\n\n'
      + '<!-- style: box -->\n\np5\n\n<!-- /style -->\n\np6\n\n<!-- style: note -->\n\np7\n\n## h3\n\n## h4\n\n<!-- /style -->\n\np8\n', ['h1', 'h2', 'h3', 'h4']],
    ['a block with such a block between its paragraphs, which one that opens in a list item closes, where another of its style starts after only such blocks', twoStyles,
      '<!-- style: note -->\n\np1\n\n## h1\n\n- i1\n\n  <!-- style: box -->\n\n## h2\n\n<!-- style: note -->\n\np2\n\n<!-- /style -->\n', ['h1', 'h2']],
    ['a table in a section of its own in a block', twoStyles,
      '<!-- style: box -->\n\np1\n\n<!-- table-orientation: landscape -->\n\n| a |\n|---|\n| 1 |\n\np2\n\n<!-- /style -->\n\n## h1\n\n<!-- style: note -->\n\np3\n\n## h2\n\n<!-- /style -->\n', ['h1', 'h2']],
  ])('places such blocks outside any block, as before any record, after %s', async (_name, frontmatter, md, outside) => {
    // Import counts the blocks from there apart from export, which records
    // nothing more, so import reads such blocks as ending any block, as
    // before. It read one block's records for another, and wrote a heading
    // or code outside any block in one, or closed a block at a heading
    // between its paragraphs and took the one after it in, as past a block
    // that one opening in a list item closed. Export writes a
    // section break around a table in a section of its own, as at a
    // section's fence, where import closes the block and opens another
    const back = (await convertDocx((await convertMdToDocx(frontmatter + md)).docx)).markdown;
    expect([back, outside.map(text => blockOf(back, text))]).toEqual([back, outside.map(() => '')]);
    expect((await convertDocx((await convertMdToDocx(back)).docx)).markdown).toBe(back);
  });

  it.each([
    ['a landscape section between its paragraphs',
      '<!-- style: box -->\n\np1\n\n<!-- landscape -->\n\np2\n\n<!-- /landscape -->\n\np3\n\n\n<!-- /style -->\n\n\np4\n\n\n<!-- style: note -->\n\n\np5\n\n\n<!-- /style -->\n\n\np6\n',
      '<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np2\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n<!-- style: box -->\n\np3\n\n\n<!-- /style -->\n\n\np4\n\n\n<!-- style: note -->\n\n\np5\n\n\n<!-- /style -->\n\n\np6\n'],
    ['a landscape section with two blank lines around its fences',
      '<!-- style: box -->\n\np1\n\n\n<!-- landscape -->\n\n\np2\n\n\n<!-- /landscape -->\n\n\np3\n\n<!-- /style -->\n\np4\n',
      '<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n\n<!-- landscape -->\n\n\n<!-- style: box -->\n\np2\n\n<!-- /style -->\n\n\n<!-- /landscape -->\n\n\n<!-- style: box -->\n\np3\n\n<!-- /style -->\n\np4\n'],
    ['a landscape and a portrait section',
      '<!-- style: box -->\n\np1\n\n<!-- landscape -->\n\np2\n\n<!-- /landscape -->\n\n<!-- portrait -->\n\np3\n\n<!-- /portrait -->\n\np4\n\n\n<!-- /style -->\n\n\np5\n',
      '<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np2\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n<!-- portrait -->\n\n<!-- style: box -->\n\np3\n\n<!-- /style -->\n\n<!-- /portrait -->\n\n<!-- style: box -->\n\np4\n\n\n<!-- /style -->\n\n\np5\n'],
    ['a list in a landscape section',
      '<!-- style: box -->\n\np1\n\n<!-- landscape -->\n\n- i2\n\n<!-- /landscape -->\n\np3\n\n\n<!-- /style -->\n\n\np4\n',
      '<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\n\n- i2\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n<!-- style: box -->\n\np3\n\n\n<!-- /style -->\n\n\np4\n'],
    ['a landscape section it opens in',
      'p0\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /landscape -->\n\np3\n\n\n<!-- /style -->\n\n\np4\n\n\n<!-- style: note -->\n\n\np5\n\n\n<!-- /style -->\n\n\np6\n',
      'p0\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n<!-- style: box -->\n\np3\n\n\n<!-- /style -->\n\n\np4\n\n\n<!-- style: note -->\n\n\np5\n\n\n<!-- /style -->\n\n\np6\n'],
    ['a landscape section it ends in',
      '<!-- style: box -->\n\np1\n\n<!-- landscape -->\n\np2\n\n<!-- /style -->\n\n\np3\n\n<!-- /landscape -->\n\n\np4\n\n\n<!-- style: note -->\n\n\np5\n\n\n<!-- /style -->\n\n\np6\n',
      '<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np2\n\n<!-- /style -->\n\n\np3\n\n<!-- /landscape -->\n\n\np4\n\n\n<!-- style: note -->\n\n\np5\n\n\n<!-- /style -->\n\n\np6\n'],
  ])('keeps the blank lines by the fences after a style block with %s', async (_name, md, expected) => {
    // Import closes a block before a section's fence in it, and opens it
    // again after, which the source has no lines of. Export counted no
    // places for those among the fences, so they took the blank lines of
    // the fences after them, and the last ones none
    const back = await trip(md);
    expect(back).toBe(expected);
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['opening a landscape section at the document\'s start',
      '<!-- style: box -->\n\n<!-- landscape -->\n\np1\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      '<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n'],
    ['opening a portrait section at the document\'s start',
      '<!-- style: box -->\n\n<!-- portrait -->\n\np1\n\n<!-- /portrait -->\n\n<!-- /style -->\n',
      '<!-- portrait -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- /portrait -->\n'],
    ['opening a section at the document\'s start, two blank lines before it',
      '<!-- style: box -->\n\n\n<!-- landscape -->\n\np1\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      '<!-- landscape -->\n\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n'],
    ['opening a section at the document\'s start that starts with a heading',
      '<!-- style: box -->\n\n<!-- landscape -->\n\n\n## h\n\np1\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      '<!-- landscape -->\n\n<!-- style: box -->\n\n\n## h\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n'],
    ['opening a section after a paragraph, with other blank lines around each fence',
      'p0\n\n\n<!-- style: box -->\n\n<!-- landscape -->\n\n\n\np1\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      'p0\n\n\n<!-- landscape -->\n\n<!-- style: box -->\n\n\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n'],
    ['ending where a section does, with other blank lines around each fence',
      'p0\n\n<!-- style: box -->\n\n<!-- landscape -->\n\np1\n\n\n<!-- /landscape -->\n\n<!-- /style -->\n\n\n\np2\n',
      'p0\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n\n\np2\n'],
    ['closing right after a section\'s opening fence',
      'p0\n\n<!-- style: box -->\n\np1\n\n\n<!-- landscape -->\n\n<!-- /style -->\n\n\np2\n\n<!-- /landscape -->\n',
      'p0\n\n<!-- style: box -->\n\np1\n\n\n<!-- /style -->\n\n<!-- landscape -->\n\n\np2\n\n<!-- /landscape -->\n'],
    ['opening right before a section\'s closing fence',
      'p0\n\n<!-- landscape -->\n\np1\n\n<!-- style: box -->\n\n<!-- /landscape -->\n\n\np2\n\n<!-- /style -->\n',
      'p0\n\n<!-- landscape -->\n\np1\n\n<!-- /landscape -->\n\n<!-- style: box -->\n\n\np2\n\n<!-- /style -->\n'],
    ['opening a section at the document\'s start with the bibliography\'s place first in it',
      '<!-- style: box -->\n\n<!-- landscape -->\n\n<!-- references -->\n\np1\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      '<!-- landscape -->\n\n<!-- references -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n'],
    ['opening a section at the document\'s start with the bibliography\'s place first in it, with other blank lines around each fence',
      '<!-- style: box -->\n\n\n<!-- landscape -->\n\n<!-- references -->\n\n\n\np1\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      '<!-- landscape -->\n\n\n<!-- references -->\n\n<!-- style: box -->\n\n\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n'],
    ['opening a section after a paragraph with the bibliography\'s place first in it, with other blank lines around each fence',
      'p0\n\n\n<!-- style: box -->\n\n<!-- portrait -->\n\n\n<!-- references -->\n\np1\n\n<!-- /portrait -->\n\n<!-- /style -->\n',
      'p0\n\n\n<!-- portrait -->\n\n<!-- references -->\n\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- /portrait -->\n'],
  ])('keeps the blank lines around a style block\'s fence and a section\'s right beside it, with the block %s', async (_name, md, expected) => {
    // Import writes the two fences the other way around, as Word's section
    // break comes before the block's first paragraph, or after its last.
    // Each fence took its own blank lines with it, so the lines between
    // them went before the first, and those before the first between them:
    // at the document's start, none. With the bibliography's place between
    // them, import writes the block's fence after that too, so each fence
    // takes the place of the one before it
    const back = await trip(md);
    expect(back).toBe(expected);
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['no frontmatter', ''],
    ['a title in the frontmatter', '---\ntitle: T\nstyles:\n  box:\n    font-style: italic\n---\n'],
  ])('keeps the blank line between a style block\'s opening fence and a section\'s at the document\'s start with %s', async (_name, frontmatter) => {
    // Which the block's fence's blank lines before it, none, took the place
    // of, as above
    const md = frontmatter + '<!-- style: box -->\n\n<!-- landscape -->\n\np1\n\n<!-- /landscape -->\n\n<!-- /style -->\n';
    const back = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
    expect(back).toBe(frontmatter + '<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n');
    expect((await convertDocx((await convertMdToDocx(back)).docx)).markdown).toBe(back);
  });

  it.each([
    ['at the document\'s start',
      '<!-- style: box -->\n\n<!-- landscape -->\n\np1\n\n# h\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      '<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n# h\n\n<!-- /landscape -->\n'],
    ['after a paragraph, at the document\'s end',
      'p0\n\n<!-- style: box -->\n\n<!-- landscape -->\n\np1\n\n# h\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      'p0\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n# h\n\n<!-- /landscape -->\n'],
    ['with no closing fence',
      'p0\n\n<!-- style: box -->\n\n<!-- landscape -->\n\np1\n\n# h\n\n<!-- /landscape -->\n',
      'p0\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n# h\n\n<!-- /landscape -->\n'],
    ['with two headings',
      '<!-- style: box -->\n\n<!-- landscape -->\n\np1\n\n# h\n\n## i\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      '<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n# h\n\n## i\n\n<!-- /landscape -->\n'],
    ['with a quote',
      'p0\n\n<!-- style: box -->\n\n<!-- landscape -->\n\np1\n\n> q\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      'p0\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n> q\n\n<!-- /landscape -->\n'],
    ['with two blank lines after it',
      'p0\n\n<!-- style: box -->\n\n<!-- landscape -->\n\np1\n\n# h\n\n<!-- /landscape -->\n\n<!-- /style -->\n\n\np2\n',
      'p0\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n# h\n\n<!-- /landscape -->\n\n\np2\n'],
  ])('keeps a blank line after the closing fence import writes before the heading a style block in a section ends with, %s', async (_name, md, expected) => {
    // Word has no record of such blocks after the block's last paragraph
    // past a section's fence in it, so import closes the block right after
    // that paragraph, and writes the section's fence after them. The fence
    // it closes the block with took the blank lines after the block's own
    // closing fence, before what comes after those blocks, and the section's
    // its own
    const back = await trip(md);
    expect(back).toBe(expected);
    expect(await trip(back)).toBe(back);
  });

  it.each([
    ['a section that closes right before the block\'s closing fence, in a block with a heading',
      '<!-- style: box -->\n\np1\n\n## h\n\np2\n\n<!-- landscape -->\n\np3\n\n\n<!-- /landscape -->\n\n<!-- /style -->\n',
      '<!-- style: box -->\n\np1\n\n## h\n\np2\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\np3\n\n<!-- /style -->\n\n\n<!-- /landscape -->\n'],
    ['a block that opens right before a section, after a block with a heading and a section',
      '<!-- style: box -->\n\np1\n\n## h\n\np2\n\n<!-- landscape -->\n\np3\n\n<!-- /landscape -->\n\n<!-- /style -->\n\n<!-- style: note -->\n\n\n<!-- portrait -->\n\np4\n\n<!-- /portrait -->\n\n<!-- /style -->\n',
      '<!-- style: box -->\n\np1\n\n## h\n\np2\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\n\n\np3\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n\n<!-- portrait -->\n\n<!-- style: note -->\np4\n\n<!-- /style -->\n\n<!-- /portrait -->\n'],
    ['a block that opens right before a section, after the bibliography\'s place in a block with a heading',
      '<!-- style: box -->\n\np1\n\n## h\n\n<!-- references -->\n\np2\n\n<!-- /style -->\n\n<!-- style: note -->\n\n\n<!-- portrait -->\n\np3\n\n<!-- /portrait -->\n\n<!-- /style -->\n',
      '<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n## h\n\n<!-- references -->\n\n<!-- style: box -->\n\n\np2\n\n<!-- /style -->\n\n\n<!-- portrait -->\n\n<!-- style: note -->\np3\n\n<!-- /style -->\n\n<!-- /portrait -->\n'],
    ['a block that opens right before a section, after two blocks of a style import reads as one past a section in a block',
      '<!-- style: box -->\n\np0\n\n<!-- landscape -->\n\np1\n\n<!-- /landscape -->\n\np2\n\n<!-- /style -->\n\n<!-- style: box -->\n\np3\n\n<!-- /style -->\n\n<!-- style: note -->\n\n\n<!-- portrait -->\n\np4\n\n<!-- /portrait -->\n\n<!-- /style -->\n',
      '<!-- style: box -->\n\np0\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n<!-- style: box -->\n\np2\n\np3\n\n<!-- /style -->\n\n\n<!-- portrait -->\n\n<!-- style: note -->\n\np4\n\n<!-- /style -->\n\n<!-- /portrait -->\n'],
    ['a block that opens right before a section, after a block with a heading between its paragraphs past a section in a block',
      '<!-- style: box -->\n\np0\n\n<!-- landscape -->\n\np1\n\n<!-- /landscape -->\n\n<!-- /style -->\n\n<!-- style: note -->\n\np2\n\n## h\n\np3\n\n<!-- /style -->\n\n<!-- style: box -->\n\n\n<!-- portrait -->\n\np4\n\n<!-- /portrait -->\n\n<!-- /style -->\n',
      '<!-- style: box -->\n\np0\n\n<!-- /style -->\n\n<!-- landscape -->\n\n<!-- style: box -->\n\np1\n\n<!-- /style -->\n\n<!-- /landscape -->\n\n<!-- style: note -->\n\np2\n\n<!-- /style -->\n\n## h\n\n<!-- style: note -->\n\n\np3\n\n<!-- /style -->\n\n\n<!-- portrait -->\n\n<!-- style: box -->\np4\n\n<!-- /style -->\n\n<!-- /portrait -->\n'],
  ])('keeps the blank lines around the style fences as before where import writes fences export has no place for, with %s', async (_name, md, expected) => {
    // Import closes the block at a section break where it holds a heading,
    // and opens it again, and ends a block at such blocks between its
    // paragraphs where export stops recording them, with fences export
    // places none for, and writes none between two blocks it reads as one,
    // which export places both of, so the places past them aren't the
    // fences export counts, and export swaps no blank lines there
    const back = await trip(md);
    expect(back).toBe(expected);
    expect(await trip(back)).toBe(back);
  });

  it('imports many style blocks with no blank line around their fences in linear time', async () => {
    // The check for an HTML block before each fence read the output back to its
    // start, where no blank line parts the blocks
    const md = (n: number) => '<!-- style: box -->\np\n<!-- /style -->\n<!-- style: note -->\nq\n<!-- /style -->\n'.repeat(n);
    const time = async (n: number) => {
      const { docx } = await convertMdToDocx(twoStyles + md(n));
      return fastestRunAsync(() => convertDocx(docx));
    };
    expect(await growthOverSixteenfoldAsync(time, 62)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  it.each([
    ['in a block', (n: number) => '<!-- style: box -->\n\np\n\n' + '```\na\n```\n\n> q\n\n'.repeat(n) + 'q\n\n<!-- /style -->\n'],
    ['in blocks and out', (n: number) => '<!-- style: box -->\n\np\n\n```\na\n```\n\n<!-- /style -->\n\n> q\n\n'.repeat(n)],
  ])('imports many such blocks %s in linear time', async (_name, md) => {
    const time = async (n: number) => {
      const { docx } = await convertMdToDocx(twoStyles + md(n));
      return fastestRunAsync(() => convertDocx(docx));
    };
    expect(await growthOverSixteenfoldAsync(time, 125)).toBeLessThan(GROWTH_LIMIT);
  }, 60000);
});

// ============================================================
// Group F: Preview Plugin
// ============================================================
describe('Custom Styles — Preview Plugin', () => {
  it('generates CSS from style definitions', () => {
    const md = [
      '---',
      'header-font-style: bold',
      'styles:',
      '  pullquote:',
      '    font: Georgia',
      '    font-size: 14',
      '    font-style: bold-italic',
      '    spacing-before: 12',
      '    spacing-after: 6',
      '    paragraph-indent: 0.3',
      '---',
      '',
      'Hello',
    ].join('\n');
    const html = renderWithPlugin(md, 'github');
    // CSS class and rules are generated (may be HTML-escaped in markdown-it output)
    expect(html).toContain('ms-custom-style-pullquote');
    expect(html).toContain('font-size: 14pt');
    expect(html).toContain('font-weight: bold');
    expect(html).toContain('font-style: italic');
    expect(html).toContain('margin-top: 12pt');
    expect(html).toContain('margin-bottom: 6pt');
    expect(html).toContain('text-indent: 0.3in');
  });

  it('generates custom style CSS without headerFontStyle', () => {
    const md = [
      '---',
      'styles:',
      '  pullquote:',
      '    font: Georgia',
      '    font-size: 14',
      '    spacing-before: 12',
      '---',
      '',
      'Hello',
    ].join('\n');
    const html = renderWithPlugin(md, 'github');
    expect(html).toContain('ms-custom-style-pullquote');
    expect(html).toContain('font-family: "Georgia", Charter,');
    expect(html).toContain('font-size: 14pt');
    expect(html).toContain('margin-top: 12pt');
  });

  it('writes a font name as a CSS string that ends neither the declaration nor the <style>', () => {
    const md = [
      '---',
      'styles:',
      '  pullquote:',
      // Within the 64 characters a font's name may have (see MAX_NAME_LENGTH)
      '    font: Evil"; } body { display: none } </style><a>x</a><style>',
      '---',
      '',
      'Hello',
    ].join('\n');
    const html = renderWithPlugin(md, 'github');
    const style = html.slice(html.indexOf('.ms-custom-style-pullquote'));
    expect(style.slice(0, style.indexOf('</style>'))).toMatch(/^\.ms-custom-style-pullquote p \{ font-family: "Evil[^"<;{}]*", [^<;{}]*; \}\n$/);
  });

  it('generates zero text-indent for paragraph-indent: none', () => {
    const md = [
      '---',
      'styles:',
      '  caption:',
      '    paragraph-indent: none',
      '---',
      '',
      'Hello',
    ].join('\n');
    const html = renderWithPlugin(md, 'github');
    expect(html).toContain('text-indent: 0');
  });

  it('wraps style block in div with correct class', () => {
    const md = [
      '---',
      'styles:',
      '  pullquote:',
      '    font: Georgia',
      '---',
      '',
      '<!-- style: pullquote -->',
      '',
      'Styled text.',
      '',
      '<!-- /style -->',
    ].join('\n');
    const html = renderWithPlugin(md, 'github');
    expect(html).toContain('<div class="ms-custom-style ms-custom-style-pullquote">');
  });

  it('close directive → </div>', () => {
    const md = [
      '---',
      'styles:',
      '  pullquote:',
      '    font: Georgia',
      '---',
      '',
      '<!-- style: pullquote -->',
      '',
      'Styled text.',
      '',
      '<!-- /style -->',
    ].join('\n');
    const html = renderWithPlugin(md, 'github');
    expect(html).toContain('</div>');
  });

  it('stray close without open → left as comment (no unmatched </div>)', () => {
    const md = '<!-- /style -->';
    const html = renderWithPlugin(md, 'github');
    // The only </div> should be the data-line wrapper, not an unmatched style close
    const divCloseCount = (html.match(/<\/div>/g) || []).length;
    const divOpenCount = (html.match(/<div[^>]*>/g) || []).length;
    expect(divCloseCount).toBe(divOpenCount);
    expect(html).toContain('<!-- /style -->');
  });

  it('opens no block for a style block on one line, which a stray closing fence would close', () => {
    // Its whole line read as an opening fence, of a style with the text in
    // its name
    const html = renderWithPlugin('<!-- style: box -->styled<!-- /style -->\n\npara\n\n<!-- /style -->', 'github');
    expect(html).not.toContain('ms-custom-style');
    expect(html).toContain('<div data-line="4"><!-- /style --></div>');
  });
});

// ============================================================
// Group G: Collision Warnings
// ============================================================
describe('Custom Styles — Collision Warnings', () => {
  it('two colliding names → warning in result.warnings', async () => {
    const md = [
      '---',
      'styles:',
      '  my-heading:',
      '    font: Arial',
      '  my_heading:',
      '    font: Times',
      '---',
      '',
      'Hello world.',
    ].join('\n');
    const { warnings } = await convertMdToDocx(md);
    const collision = warnings.find(w => w.includes('produce the same Word style ID'));
    expect(collision).toBeDefined();
    expect(collision).toContain('my-heading');
    expect(collision).toContain('my_heading');
    expect(collision).toContain('MsCustomMyHeading');
  });

  it('unique names → no collision warning', async () => {
    const md = [
      '---',
      'styles:',
      '  alpha:',
      '    font: Arial',
      '  beta:',
      '    font: Times',
      '---',
      '',
      'Hello world.',
    ].join('\n');
    const { warnings } = await convertMdToDocx(md);
    const collision = warnings.find(w => w.includes('produce the same Word style ID'));
    expect(collision).toBeUndefined();
  });

  it('colliding names still produce valid DOCX (no crash)', async () => {
    const md = [
      '---',
      'styles:',
      '  my-heading:',
      '    font: Arial',
      '  my_heading:',
      '    font: Times',
      '---',
      '',
      '<!-- style: my-heading -->',
      '',
      'Styled text.',
      '',
      '<!-- /style -->',
    ].join('\n');
    const { docx, warnings } = await convertMdToDocx(md);
    expect(docx).toBeInstanceOf(Uint8Array);
    expect(docx.length).toBeGreaterThan(0);
    // Should still have the collision warning
    expect(warnings.some(w => w.includes('produce the same Word style ID'))).toBe(true);
  });
});

// ============================================================
// Group: Template custom style replacement
// ============================================================
describe('Custom Styles — Template replacement', () => {
  it('replaces outdated custom style in template with updated definition', async () => {
    const JSZip = (await import('jszip')).default;

    // Step 1: generate a docx with font-size: 10 custom style
    const md1 = [
      '---',
      'font: Times New Roman',
      'font-size: 12',
      'styles:',
      '  big-text:',
      '    font-size: 10',
      '    font-style: center',
      '---',
      '',
      '<!-- style: big-text -->',
      'Hello World',
      '<!-- /style -->',
    ].join('\n');
    const result1 = await convertMdToDocx(md1);
    const zip1 = await JSZip.loadAsync(result1.docx);
    const styles1 = await zip1.file('word/styles.xml')!.async('string');
    const oldBlock = extractStyleBlock(styles1, customStyleId('big-text'))!;
    expect(oldBlock).toContain('w:sz w:val="20"'); // 10pt = 20hp

    // Step 2: use it as the template, as the CLI's --template and the
    // extension do, with a style of its own that shows the result is built
    // on it, and re-generate with font-size: 18. A template in the
    // frontmatter, as this test had it, is none: export takes one only
    // through templateDocx
    zip1.file('word/styles.xml', styles1.replace('</w:styles>', () => '<w:style w:type="paragraph" w:customStyle="1" w:styleId="TemplateOwn"><w:name w:val="Template Own"/></w:style></w:styles>'));
    const templateDocx = await zip1.generateAsync({ type: 'uint8array' });
    const md2 = [
      '---',
      'font: Times New Roman',
      'font-size: 12',
      'styles:',
      '  big-text:',
      '    font-size: 18',
      '    font-style: center',
      '---',
      '',
      '<!-- style: big-text -->',
      'Hello World',
      '<!-- /style -->',
    ].join('\n');
    const result2 = await convertMdToDocx(md2, { templateDocx });
    const zip2 = await JSZip.loadAsync(result2.docx);
    const styles2 = await zip2.file('word/styles.xml')!.async('string');
    expect(styles2).toContain('w:styleId="TemplateOwn"');
    // The template's definition gives way to the new one, not beside it
    expect(styles2.split('w:styleId="' + customStyleId('big-text') + '"')).toHaveLength(2);
    const newBlock = extractStyleBlock(styles2, customStyleId('big-text'))!;
    expect(newBlock).toContain('w:sz w:val="36"'); // 18pt = 36hp
    expect(newBlock).not.toContain('w:sz w:val="20"');
  });
});

// ============================================================
// A size Normal gives
// ============================================================
describe('Custom Styles — A size Normal gives', () => {
  const box = (size: number, bodySize?: number) => '---\n' + (bodySize === undefined ? '' : 'font-size: ' + bodySize + '\n') +
    'styles:\n  box:\n    font-size: ' + size + '\n---\n\n<!-- style: box -->\nHello.\n\n<!-- /style -->\n';
  /** A custom style of `properties`, each a line of the frontmatter */
  const boxOf = (...properties: string[]) => '---\nstyles:\n  box:\n' + properties.map(property => '    ' + property + '\n').join('') +
    '---\n\n<!-- style: box -->\nHello.\n\n<!-- /style -->\n';
  const styleOf = async (docx: Uint8Array) => {
    const JSZip = (await import('jszip')).default;
    return extractStyleBlock(await (await JSZip.loadAsync(docx)).file('word/styles.xml')!.async('string'), 'MsCustomBox');
  };
  const style = (between: string) => '<w:style w:type="paragraph" w:customStyle="1" w:styleId="MsCustomBox">\n' +
    '<w:name w:val="Custom: box"/>\n<w:basedOn w:val="Normal"/>\n' + between + '</w:style>';
  const sized = (hp: number) => '<w:rPr><w:sz w:val="' + hp + '"/><w:szCs w:val="' + hp + '"/></w:rPr>\n';

  // Which is redundant, and Word strips it (dirty-flag invariant #5)
  it.each([
    ['of 11pt, as Normal is', box(11), ''],
    ['of 12pt', box(12), sized(24)],
    ['of 12pt, as a 12pt Normal is', box(12, 12), ''],
    ['of 11pt, with a 12pt Normal', box(11, 12), sized(22)],
    ['of 11pt, as Normal is, centered', boxOf('font-size: 11', 'font-style: center'), '<w:pPr><w:jc w:val="center"/></w:pPr>\n'],
    // Whose only property is Normal's, which leaves out spacing before of 0
    ['with no spacing before', boxOf('spacing-before: 0'), ''],
  ])('a custom style %s is written without what Normal gives', async (_name, md, between) => {
    expect(await styleOf((await convertMdToDocx(md)).docx)).toBe(style(between));
  });

  // With a template, whose Normal can take its size from where import,
  // without the custom properties, doesn't read it, the size is written as
  // it's given, as on main
  it.each([
    [12, sized(24)],
    [11, sized(22)],
  ])('with a template whose Normal is 12pt, a custom style of %ipt is written with its size', async (size, between) => {
    const templateDocx = (await convertMdToDocx('---\nfont-size: 12\n---\n\nTemplate.\n')).docx;
    expect(await styleOf((await convertMdToDocx(box(size), { templateDocx })).docx)).toBe(style(between));
  });

  /** The Markdown import gives `docx`, with or without its custom properties */
  const imported = async (docx: Uint8Array, properties: boolean) => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    if (!properties) zip.remove('docProps/custom.xml');
    return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
  };
  const twice = async (md: string, properties: boolean) => {
    const once = await imported((await convertMdToDocx(md)).docx, properties);
    return [once, await imported((await convertMdToDocx(once)).docx, properties)];
  };

  // The custom properties hold the size the frontmatter gave, which import
  // gives back
  it.each([
    ['of 11pt, as Normal is', box(11)],
    ['of 12pt', box(12)],
    ['of 12pt, as a 12pt Normal is', box(12, 12)],
    ['of 11pt, with a 12pt Normal', box(11, 12)],
    ['of 11pt, as Normal is, centered', boxOf('font-size: 11', 'font-style: center')],
    ['with no spacing before', boxOf('spacing-before: 0')],
  ])('a custom style %s comes back as it was, twice', async (_name, md) => {
    expect(await twice(md, true)).toEqual([md, md]);
  });

  // Without them, the style's size is all import reads, and a size Normal
  // gives is the style's nowhere. It comes back without, which shows the
  // same, as main gave it after Word left it out
  it.each([
    ['of 12pt', box(12), box(12)],
    ['of 11pt, with a 12pt Normal', box(11, 12), box(11, 12)],
    ['of 11pt, as Normal is', box(11), boxOf()],
    // Centered by its pPr, which import reads without an rPr too
    ['of 11pt, as Normal is, centered', boxOf('font-size: 11', 'font-style: center'), boxOf('font-style: center')],
    ['of 12pt, centered', boxOf('font-size: 12', 'font-style: center'), boxOf('font-size: 12', 'font-style: center')],
    // Which has no rPr on main too
    ['centered', boxOf('font-style: center'), boxOf('font-style: center')],
    ['with no spacing before', boxOf('spacing-before: 0'), boxOf()],
  ])('without custom properties, a custom style %s comes back as it shows, twice', async (_name, md, back) => {
    expect(await twice(md, false)).toEqual([back, back]);
  });
});

describe('Custom Styles — What a style takes from a template\'s Normal', () => {
  const box = (property: string) => '---\nstyles:\n  box:\n    ' + property + '\n---\n\n<!-- style: box -->\nHello.\n\n<!-- /style -->\n';
  /** `docx` with its Normal style's rPr changed by `edit` */
  const withNormal = async (docx: Uint8Array, edit: (rPr: string) => string, properties = true) => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/styles.xml')!.async('string');
    zip.file('word/styles.xml', xml.replace(/(<w:style\b[^>]*w:styleId="Normal"[\s\S]*?<w:rPr>)([\s\S]*?)(<\/w:rPr>)/, (_, open, rPr, close) => open + edit(rPr) + close));
    if (!properties) zip.remove('docProps/custom.xml');
    return zip.generateAsync({ type: 'uint8array' });
  };

  // A template whose Normal has no size of its own, and shows the document
  // defaults' 12pt: a custom style of 12pt keeps its size, as on main, so
  // that import, without the custom properties, reads it back
  it('with a template whose Normal takes 12pt from the document defaults, a custom style of 12pt keeps its size', async () => {
    const JSZip = (await import('jszip')).default;
    const template = await JSZip.loadAsync((await convertMdToDocx('Template.\n')).docx);
    const templateStyles = (await template.file('word/styles.xml')!.async('string'))
      .replace(/(<w:style\b[^>]*w:styleId="Normal"[\s\S]*?)<w:rPr>[\s\S]*?<\/w:rPr>/, (_, before) => before);
    expect(templateStyles).toContain('<w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:eastAsiaTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:cstheme="minorBidi"/><w:kern w:val="2"/><w:sz w:val="24"/>');
    template.file('word/styles.xml', templateStyles);
    const templateDocx = await template.generateAsync({ type: 'uint8array' });
    const docx = (await convertMdToDocx(box('font-size: 12'), { templateDocx })).docx;
    const block = extractStyleBlock(await (await JSZip.loadAsync(docx)).file('word/styles.xml')!.async('string'), 'MsCustomBox');
    expect(block).toContain('<w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>');
    const zip = await JSZip.loadAsync(docx);
    zip.remove('docProps/custom.xml');
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    expect(parseFrontmatter(markdown).metadata.styles).toEqual({ box: { fontSize: 12 } });
  });

  // Export writes a font style as the whole of the style's, so import reads
  // a centered style's font style without its rPr only where it takes no
  // toggle. Under a bold or italic Normal, it reads none, as on main
  it.each([
    ['bold', '<w:b/>', {}],
    ['italic', '<w:i/>', {}],
    ['neither', '', { fontStyle: 'center' }],
  ])('without custom properties, a centered custom style without an rPr whose Normal is %s comes back as it shows', async (_name, toggle, shown) => {
    const docx = await withNormal((await convertMdToDocx(box('font-style: center'))).docx, rPr => toggle + rPr, false);
    const markdown = (await convertDocx(docx)).markdown;
    expect(parseFrontmatter(markdown).metadata.styles).toEqual({ box: shown });
  });

  // Word ignores a NoList style's properties and its base, as a paragraph
  // style too (MS-OI29500, Part 1 17.7.4.17), so a style based on one takes
  // no toggle from it, and shows its own centering
  it('without custom properties, a centered custom style without an rPr based on a bold paragraph style NoList comes back centered', async () => {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(box('font-style: center'))).docx);
    const styles = (await zip.file('word/styles.xml')!.async('string'))
      .replace(/<w:style\b[^>]*w:styleId="NoList"[^>]*>[\s\S]*?<\/w:style>/, () => '<w:style w:type="paragraph" w:styleId="NoList"><w:name w:val="No List"/><w:rPr><w:b/></w:rPr></w:style>')
      .replace(/(w:styleId="MsCustomBox">[\s\S]*?<w:basedOn w:val=")Normal"/, (_, before) => before + 'NoList"');
    expect(styles).toContain('<w:basedOn w:val="NoList"/>');
    zip.file('word/styles.xml', styles);
    zip.remove('docProps/custom.xml');
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    expect(parseFrontmatter(markdown).metadata.styles).toEqual({ box: { fontStyle: 'center' } });
  });
});

describe('Custom style line spacing', () => {
  it.each([
    ['single', 240, 1], ['1.5', 360, 1.5], ['DOUBLE', 480, 2], ['1.25', 300, 1.25],
    ['0', undefined, undefined], ['bad', undefined, undefined], ['', undefined, undefined],
  ] as const)('exports and recovers "%s" independently of body spacing', async (value, line, height) => {
    const md = '---\nline-spacing: 1.15\nstyles:\n  caption:\n    spacing-after: 12\n' +
      (value ? '    line-spacing: ' + value + '\n' : '') + '---\n\n<!-- style: caption -->\n\nTitle.\n\n<!-- /style -->\n';
    const { docx } = await convertMdToDocx(md);
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/styles.xml')!.async('string');
    expect(extractStyleBlock(xml, 'Normal')).toContain('w:line="276"');
    const caption = extractStyleBlock(xml, 'MsCustomCaption');
    expect(caption).toContain('w:after="240"');
    const html = renderWithPlugin(md, 'github');
    if (line === undefined) {
      expect(caption).not.toContain('w:line');
      expect(html).not.toMatch(/\.ms-custom-style-caption p \{[^}]*line-height/);
    } else {
      expect(caption).toContain('w:line="' + line + '" w:lineRule="auto"');
      expect(html).toContain('line-height: ' + height + ';');
    }
    const read = async (bytes: Uint8Array) => parseFrontmatter((await convertDocx(bytes)).markdown).metadata.styles!.caption.lineSpacing;
    const expected = parseFrontmatter('---\nline-spacing: ' + value + '\n---\n').metadata.lineSpacing;
    expect(await read(docx)).toBe(expected);
    zip.remove('docProps/custom.xml');
    expect(await read(await zip.generateAsync({ type: 'uint8array' }))).toBe(expected);
  });
});
