import { describe, test, expect } from 'bun:test';
import { fastestRun, fastestRunAsync, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';
import {
  buildMarkdown,
  type Comment,
  type ContentItem,
  convertDocx,
  DEFAULT_FORMATTING,
  formatLocalIsoMinute,
} from './converter';
import { parseMd, type DocxGenState } from './md-to-docx';
import { convertMdToDocx } from '../test/paper';
import { generateRuns } from './md-to-docx';
import { preprocessCriticMarkup } from './critic-markup';

function makeState(): DocxGenState {
  return {
    commentId: 0,
    comments: [],
    commentIdMap: new Map(),
    relationships: new Map(),
    nextRId: 1,
    rIdOffset: 5,
    warnings: [],
    hasList: false,
    listStartOverrides: [],
    hasComments: false,
    missingKeys: new Set(),
    replyRanges: [],
    nextParaId: 1,
  };
}

describe('Overlapping comments: docx-to-md (buildMarkdown)', () => {
  test('tries pipe and grid layouts without copying earlier tables’ comment IDs', () => {
    const time = (n: number) => {
      const comments = new Map<string, Comment>();
      const tables: ContentItem[] = Array.from({ length: n }, (_, i) => {
        const ids = Array.from({ length: 4 }, (_, j) => String(i * 4 + j));
        for (const id of ids) comments.set(id, { text: 'Check total', author: 'Editor', date: '' });
        return { type: 'table', rows: [{ isHeader: true, cells: ['Item', 'Cost'].map(text => ({
          paragraphs: [[{ type: 'text', text, commentIds: new Set(ids), formatting: DEFAULT_FORMATTING }]],
        })) }] };
      });
      // The ranges make the row too wide for a pipe table. Its bodies
      // must still be written, once each, after the grid table.
      let markdown = '';
      const elapsed = fastestRun(() => { markdown = buildMarkdown(tables, comments, { pipeTableMaxLineWidth: 30 }); });
      expect(markdown).toStartWith('+');
      expect(markdown.match(/Check total/g)).toHaveLength(n * 4);
      return elapsed;
    };
    expect(growthOverSixteenfold(time, 192)).toBeLessThan(GROWTH_LIMIT);
  }, 30000);

  test('non-overlapping comments use traditional syntax', () => {
    const comments = new Map([
      ['c1', { author: 'alice', text: 'comment 1', date: '' }],
    ]);
    const content = [
      {
        type: 'text' as const,
        text: 'hello',
        commentIds: new Set(['c1']),
        formatting: DEFAULT_FORMATTING,
      },
    ];
    const result = buildMarkdown(content, comments);
    expect(result).toContain('{==hello==}');
    expect(result).toContain('{>>@alice | comment 1<<}');
    expect(result).not.toContain('{#');
    expect(result).not.toContain('{/');
  });

  test('overlapping comments use ID-based syntax', () => {
    const comments = new Map([
      ['c1', { author: 'alice', text: 'comment 1', date: '' }],
      ['c2', { author: 'bob', text: 'comment 2', date: '' }],
    ]);
    // Simulate overlapping: "AABB" where AA has c1, BB has c1+c2
    const content = [
      {
        type: 'text' as const,
        text: 'AA',
        commentIds: new Set(['c1']),
        formatting: DEFAULT_FORMATTING,
      },
      {
        type: 'text' as const,
        text: 'BB',
        commentIds: new Set(['c1', 'c2']),
        formatting: DEFAULT_FORMATTING,
      },
    ];
    const result = buildMarkdown(content, comments);
    // Should use ID-based syntax (IDs remapped to 1-indexed)
    expect(result).toContain('{#1}');
    expect(result).toContain('{#2}');
    expect(result).toContain('{/1}');
    expect(result).toContain('{/2}');
    // Comment bodies deferred after paragraph text
    expect(result).toContain('{#1>>@alice | comment 1<<}');
    expect(result).toContain('{#2>>@bob | comment 2<<}');
    // Should NOT use traditional syntax
    expect(result).not.toContain('{==');
  });

  test('overlapping comments with text before, between, and after', () => {
    const comments = new Map([
      ['1', { author: 'alice', text: 'comment 1', date: '' }],
      ['2', { author: 'bob', text: 'comment 2', date: '' }],
    ]);
    // "before {#1}A {#2}B{/2} C{/1} after"
    const content = [
      { type: 'para' as const },
      {
        type: 'text' as const,
        text: 'before ',
        commentIds: new Set<string>(),
        formatting: DEFAULT_FORMATTING,
      },
      {
        type: 'text' as const,
        text: 'A ',
        commentIds: new Set(['1']),
        formatting: DEFAULT_FORMATTING,
      },
      {
        type: 'text' as const,
        text: 'B',
        commentIds: new Set(['1', '2']),
        formatting: DEFAULT_FORMATTING,
      },
      {
        type: 'text' as const,
        text: ' C',
        commentIds: new Set(['1']),
        formatting: DEFAULT_FORMATTING,
      },
      {
        type: 'text' as const,
        text: ' after',
        commentIds: new Set<string>(),
        formatting: DEFAULT_FORMATTING,
      },
    ];
    const result = buildMarkdown(content, comments);
    expect(result).toContain('before ');
    expect(result).toContain('{#1}');
    expect(result).toContain('A ');
    expect(result).toContain('{#2}');
    expect(result).toContain('B');
    expect(result).toContain('{/2}');
    expect(result).toContain(' C');
    expect(result).toContain('{/1}');
    expect(result).toContain(' after');
  });

  test('alwaysUseCommentIds forces ID syntax for non-overlapping', () => {
    const comments = new Map([
      ['c1', { author: 'alice', text: 'note', date: '' }],
    ]);
    const content = [
      {
        type: 'text' as const,
        text: 'hello',
        commentIds: new Set(['c1']),
        formatting: DEFAULT_FORMATTING,
      },
    ];
    const result = buildMarkdown(content, comments, { alwaysUseCommentIds: true });
    // ID "c1" remapped to "1"
    expect(result).toContain('{#1}');
    expect(result).toContain('hello');
    expect(result).toContain('{/1}');
    expect(result).toContain('{#1>>@alice | note<<}');
    expect(result).not.toContain('{==');
  });

  test('comment bodies include date when present', () => {
    const comments = new Map([
      ['c1', { author: 'alice', text: 'note', date: '2024-01-15T14:30:00Z' }],
      ['c2', { author: 'bob', text: 'reply', date: '2024-01-15T14:31:00Z' }],
    ]);
    const content = [
      {
        type: 'text' as const,
        text: 'A',
        commentIds: new Set(['c1']),
        formatting: DEFAULT_FORMATTING,
      },
      {
        type: 'text' as const,
        text: 'B',
        commentIds: new Set(['c1', 'c2']),
        formatting: DEFAULT_FORMATTING,
      },
    ];
    const result = buildMarkdown(content, comments);
    const date1 = formatLocalIsoMinute('2024-01-15T14:30:00Z');
    const date2 = formatLocalIsoMinute('2024-01-15T14:31:00Z');
    // IDs remapped to 1-indexed
    expect(result).toContain(`{#1>>@alice (${date1}) | note<<}`);
    expect(result).toContain(`{#2>>@bob (${date2}) | reply<<}`);
  });

  test('highlight formatting is preserved in ID-based mode', () => {
    const comments = new Map([
      ['c1', { author: 'alice', text: 'note', date: '' }],
      ['c2', { author: 'bob', text: 'reply', date: '' }],
    ]);
    const content = [
      {
        type: 'text' as const,
        text: 'highlighted',
        commentIds: new Set(['c1']),
        formatting: { ...DEFAULT_FORMATTING, highlight: true },
      },
      {
        type: 'text' as const,
        text: ' both',
        commentIds: new Set(['c1', 'c2']),
        formatting: { ...DEFAULT_FORMATTING, highlight: true },
      },
    ];
    const result = buildMarkdown(content, comments);
    expect(result).toContain('==highlighted==');
    expect(result).toContain('== both==');
  });

  test('highlighted text inside non-overlapping comment produces {====text====}', () => {
    const comments = new Map([
      ['c1', { author: 'alice', text: 'note', date: '' }],
    ]);
    const content = [
      {
        type: 'text' as const,
        text: 'text',
        commentIds: new Set(['c1']),
        formatting: { ...DEFAULT_FORMATTING, highlight: true },
      },
    ];
    const result = buildMarkdown(content, comments);
    expect(result).toContain('{====text====}');
    expect(result).toContain('{>>@alice | note<<}');
  });

  test('table-only comments are remapped to 1-indexed IDs', () => {
    const comments = new Map([
      ['47', { author: 'alice', text: 'table note', date: '' }],
    ]);
    const content = [
      {
        type: 'table' as const,
        rows: [
          {
            isHeader: false,
            cells: [
              {
                paragraphs: [[
                  {
                    type: 'text' as const,
                    text: 'cell text',
                    commentIds: new Set(['47']),
                    formatting: DEFAULT_FORMATTING,
                  },
                ]],
              },
            ],
          },
        ],
      },
    ];

    const result = buildMarkdown(content as any, comments, { alwaysUseCommentIds: true });
    expect(result).toContain('{#1}cell text{/1}');
    expect(result).toContain('{#1>>@alice | table note<<}');
    expect(result).not.toContain('{#47}');
    expect(result).not.toContain('{/47}');
    expect(result).not.toContain('{#47>>');
  });

  test('comment spanning paragraphs keeps one ID range when it overlaps elsewhere', () => {
    const comments = new Map([
      ['a', { author: 'alice', text: 'note A', date: '' }],
      ['b', { author: 'bob', text: 'note B', date: '' }],
    ]);
    const content = [
      { type: 'para' as const },
      {
        type: 'text' as const,
        text: 'p1 ',
        commentIds: new Set(['a']),
        formatting: DEFAULT_FORMATTING,
      },
      { type: 'para' as const },
      {
        type: 'text' as const,
        text: 'p2',
        commentIds: new Set(['a', 'b']),
        formatting: DEFAULT_FORMATTING,
      },
    ];

    const result = buildMarkdown(content as any, comments);
    // Not closed at the end of the first paragraph and opened again
    expect(result).toContain('{#1}p1\n\n{#2}p2{/1}{/2}');
    expect((result.match(/\{#1\}/g) || []).length).toBe(1);
    expect(result).toContain('{#1>>@alice | note A<<}');
    expect(result).toContain('{#2>>@bob | note B<<}');
    expect(result).not.toContain('{>>@alice | note A<<}');
    expect((result.match(/@alice \| note A/g) || []).length).toBe(1);
  });

  test('mapped IDs are reused and new unmapped IDs get non-colliding numeric IDs', () => {
    const comments = new Map([
      ['0', { author: 'alice', text: 'mapped', date: '' }],
      ['5', { author: 'bob', text: 'new from word', date: '' }],
    ]);
    const content = [
      { type: 'text' as const, text: 'A', commentIds: new Set(['0']), formatting: DEFAULT_FORMATTING },
      { type: 'text' as const, text: 'B', commentIds: new Set(['5']), formatting: DEFAULT_FORMATTING },
      { type: 'text' as const, text: 'C', commentIds: new Set(['0', '5']), formatting: DEFAULT_FORMATTING },
    ];
    const result = buildMarkdown(content, comments, {
      commentIdMapping: new Map([['0', 'intro-note']]),
    });
    expect(result).toContain('{#intro-note}');
    expect(result).toContain('{/intro-note}');
    expect(result).toContain('{#1}');
    expect(result).toContain('{/1}');
    expect(result).toContain('{#intro-note>>@alice | mapped<<}');
    expect(result).toContain('{#1>>@bob | new from word<<}');
  });
});

describe('Overlapping comments: md-to-docx (parseMd)', () => {
  test('parses {#id} range start marker', () => {
    const tokens = parseMd('text {#1}marked{/1}{#1>>@alice | note<<}');
    const runs = tokens[0]?.runs;
    expect(runs).toBeDefined();
    const rangeStart = runs!.find(r => r.type === 'comment_range_start');
    expect(rangeStart).toBeDefined();
    expect(rangeStart!.commentId).toBe('1');
  });

  test('parses {/id} range end marker', () => {
    const tokens = parseMd('text {#1}marked{/1}{#1>>@alice | note<<}');
    const runs = tokens[0]?.runs;
    const rangeEnd = runs!.find(r => r.type === 'comment_range_end');
    expect(rangeEnd).toBeDefined();
    expect(rangeEnd!.commentId).toBe('1');
  });

  test('parses {#id>>...<<} comment body with ID', () => {
    const tokens = parseMd('{#myid>>@alice (2024-01-15T14:30) | This is a comment<<}');
    const runs = tokens[0]?.runs;
    const body = runs!.find(r => r.type === 'comment_body_with_id');
    expect(body).toBeDefined();
    expect(body!.commentId).toBe('myid');
    expect(body!.author).toBe('alice');
    expect(body!.date).toBe('2024-01-15T14:30');
    expect(body!.commentText).toBe('This is a comment');
  });

  test('parses alphanumeric IDs with hyphens and underscores', () => {
    const tokens = parseMd('{#my-id_123}text{/my-id_123}{#my-id_123>>note<<}');
    const runs = tokens[0]?.runs;
    const start = runs!.find(r => r.type === 'comment_range_start');
    const end = runs!.find(r => r.type === 'comment_range_end');
    const body = runs!.find(r => r.type === 'comment_body_with_id');
    expect(start!.commentId).toBe('my-id_123');
    expect(end!.commentId).toBe('my-id_123');
    expect(body!.commentId).toBe('my-id_123');
  });

  test('overlapping comment syntax parsed alongside regular text', () => {
    const md = 'This is {#1}first {#2}second{/2} third{/1}\n\n{#1>>@alice | comment 1<<}\n\n{#2>>@bob | comment 2<<}';
    const tokens = parseMd(md);
    const firstParaRuns = tokens[0]?.runs;
    expect(firstParaRuns).toBeDefined();

    const starts = firstParaRuns!.filter(r => r.type === 'comment_range_start');
    const ends = firstParaRuns!.filter(r => r.type === 'comment_range_end');
    expect(starts.length).toBe(2);
    expect(ends.length).toBe(2);
  });

  test('{====text====} parses as critic_highlight with highlight=true', () => {
    const tokens = parseMd('{====text====}{>>@alice | note<<}');
    const runs = tokens[0]?.runs;
    expect(runs).toBeDefined();
    const hl = runs!.find(r => r.type === 'critic_highlight' && r.text === 'text');
    expect(hl).toBeDefined();
    expect(hl!.highlight).toBe(true);
  });

  test('{====text=={green}==} parses as critic_highlight with highlight and color', () => {
    const tokens = parseMd('{====text=={green}==}{>>@alice | note<<}');
    const runs = tokens[0]?.runs;
    expect(runs).toBeDefined();
    const hl = runs!.find(r => r.type === 'critic_highlight' && r.text === 'text');
    expect(hl).toBeDefined();
    expect(hl!.highlight).toBe(true);
    expect(hl!.highlightColor).toBe('green');
  });

  test('=={==text==}== parses as critic_highlight with highlight=true', () => {
    const tokens = parseMd('=={==text==}==');
    const runs = tokens[0]?.runs;
    expect(runs).toBeDefined();
    const hl = runs!.find(r => r.type === 'critic_highlight' && r.text === 'text');
    expect(hl).toBeDefined();
    expect(hl!.highlight).toBe(true);
  });

  test('=={==text==}=={green} parses as critic_highlight with highlight and color', () => {
    const tokens = parseMd('=={==text==}=={green}');
    const runs = tokens[0]?.runs;
    expect(runs).toBeDefined();
    const hl = runs!.find(r => r.type === 'critic_highlight' && r.text === 'text');
    expect(hl).toBeDefined();
    expect(hl!.highlight).toBe(true);
    expect(hl!.highlightColor).toBe('green');
  });
});

describe('Overlapping comments: OOXML generation', () => {
  test('comment_range_start generates commentRangeStart XML', () => {
    const state = makeState();
    const runs = [
      { type: 'comment_range_start' as const, text: '', commentId: 'abc' },
      { type: 'text' as const, text: 'content' },
      { type: 'comment_range_end' as const, text: '', commentId: 'abc' },
      { type: 'comment_body_with_id' as const, text: '', commentId: 'abc', author: 'alice', commentText: 'note' },
    ];
    const xml = generateRuns(runs, state);
    expect(xml).toContain('<w:commentRangeStart w:id="0"/>');
    expect(xml).toContain('<w:commentRangeEnd w:id="0"/>');
    expect(xml).toContain('<w:commentReference w:id="0"/>');
    expect(state.comments.length).toBe(1);
    expect(state.comments[0].author).toBe('alice');
    expect(state.comments[0].text).toBe('note');
    expect(state.hasComments).toBe(true);
  });

  test('multiple overlapping comments get unique numeric IDs', () => {
    const state = makeState();
    const runs = [
      { type: 'comment_range_start' as const, text: '', commentId: '1' },
      { type: 'comment_range_start' as const, text: '', commentId: '2' },
      { type: 'text' as const, text: 'overlap' },
      { type: 'comment_range_end' as const, text: '', commentId: '2' },
      { type: 'comment_range_end' as const, text: '', commentId: '1' },
      { type: 'comment_body_with_id' as const, text: '', commentId: '1', author: 'a', commentText: 'c1' },
      { type: 'comment_body_with_id' as const, text: '', commentId: '2', author: 'b', commentText: 'c2' },
    ];
    const xml = generateRuns(runs, state);
    expect(xml).toContain('<w:commentRangeStart w:id="0"/>');
    expect(xml).toContain('<w:commentRangeStart w:id="1"/>');
    expect(xml).toContain('<w:commentRangeEnd w:id="1"/>');
    expect(xml).toContain('<w:commentRangeEnd w:id="0"/>');
    expect(state.comments.length).toBe(2);
  });

  test('same markdown ID maps to same numeric ID across range markers and body', () => {
    const state = makeState();
    const runs = [
      { type: 'comment_range_start' as const, text: '', commentId: 'foo' },
      { type: 'text' as const, text: 'text' },
      { type: 'comment_range_end' as const, text: '', commentId: 'foo' },
      { type: 'comment_body_with_id' as const, text: '', commentId: 'foo', author: 'alice', commentText: 'note' },
    ];
    generateRuns(runs, state);
    // All three should map to the same numeric ID
    const numericId = state.commentIdMap.get('foo');
    expect(numericId).toBe(0);
    expect(state.comments[0].id).toBe(0);
  });
});

describe('Overlapping comments: preprocessing', () => {
  test('preprocessCriticMarkup handles {#id>>...<<} with paragraph breaks', () => {
    const input = '{#1>>@alice | first\n\nsecond<<}';
    const result = preprocessCriticMarkup(input);
    expect(result).not.toContain('\n\n');
    expect(result).toContain('{#1>>');
    expect(result).toContain('<<}');
  });
});

describe('Overlapping comments: round-trip', () => {
  test('non-overlapping comments round-trip through md-to-docx', async () => {
    const md = '{==highlighted==}{>>@alice | note<<}';
    const result = await convertMdToDocx(md, { authorName: 'test' });
    expect(result.docx).toBeDefined();
    expect(result.docx.length).toBeGreaterThan(0);
  });

  test('ID-based comments produce valid DOCX', async () => {
    const md = '{#1}text{/1}{#1>>@alice | note<<}';
    const result = await convertMdToDocx(md, { authorName: 'test' });
    expect(result.docx).toBeDefined();
    expect(result.docx.length).toBeGreaterThan(0);
  });

  test('overlapping ID-based comments produce valid DOCX', async () => {
    const md = '{#1}first {#2}overlap{/2} last{/1}\n\n{#1>>@alice | comment one<<}\n\n{#2>>@bob | comment two<<}';
    const result = await convertMdToDocx(md, { authorName: 'test' });
    expect(result.docx).toBeDefined();
    expect(result.docx.length).toBeGreaterThan(0);
  });

  test('preserves non-numeric comment IDs through md→docx→md', async () => {
    const md = '{#intro-note}A {#second-note}B{/second-note} C{/intro-note}\n\n{#intro-note>>@alice | first<<}\n\n{#second-note>>@bob | second<<}';
    const { docx } = await convertMdToDocx(md, { authorName: 'test' });
    const roundtrip = await convertDocx(docx);
    expect(roundtrip.markdown).toContain('{#intro-note}');
    expect(roundtrip.markdown).toContain('{/intro-note}');
    expect(roundtrip.markdown).toContain('{#second-note}');
    expect(roundtrip.markdown).toContain('{/second-note}');
    expect(roundtrip.markdown).toContain('{#intro-note>>@alice | first<<}');
    expect(roundtrip.markdown).toContain('{#second-note>>@bob | second<<}');
  });

  test('preserves overlapping non-numeric IDs through md→docx→md', async () => {
    const md = '{#intro-note}A {#conclusion-remark}B{/conclusion-remark} C{/intro-note}\n\n{#intro-note>>@alice | first<<}\n\n{#conclusion-remark>>@bob | second<<}';
    const { docx } = await convertMdToDocx(md, { authorName: 'test' });
    const roundtrip = await convertDocx(docx);
    expect(roundtrip.markdown).toContain('{#intro-note}');
    expect(roundtrip.markdown).toContain('{#conclusion-remark}');
    expect(roundtrip.markdown).toContain('{/intro-note}');
    expect(roundtrip.markdown).toContain('{/conclusion-remark}');
    expect(roundtrip.markdown).toContain('{#intro-note>>@alice | first<<}');
    expect(roundtrip.markdown).toContain('{#conclusion-remark>>@bob | second<<}');
  });

  test('falls back to numeric IDs when mapping custom property is missing', async () => {
    const md = '{#intro-note}A {#second-note}B{/second-note} C{/intro-note}\n\n{#intro-note>>@alice | first<<}\n\n{#second-note>>@bob | second<<}';
    const { docx } = await convertMdToDocx(md, { authorName: 'test' });
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    zip.remove('docProps/custom.xml');
    const noMappingDocx = await zip.generateAsync({ type: 'uint8array' });
    const roundtrip = await convertDocx(noMappingDocx);
    expect(roundtrip.markdown).toContain('{#1}');
    expect(roundtrip.markdown).toContain('{/1}');
    expect(roundtrip.markdown).toContain('{#2}');
    expect(roundtrip.markdown).toContain('{/2}');
    expect(roundtrip.markdown).toContain('{#1>>@alice | first<<}');
    expect(roundtrip.markdown).toContain('{#2>>@bob | second<<}');
    expect(roundtrip.markdown).not.toContain('{#intro-note}');
  });

  test('stores comment ID mapping in docProps/custom.xml', async () => {
    const md = '{#intro-note}text{/intro-note}\n\n{#intro-note>>@alice | note<<}';
    const { docx } = await convertMdToDocx(md, { authorName: 'test' });
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const customXml = await zip.file('docProps/custom.xml')?.async('string');
    expect(customXml).toBeDefined();
    expect(customXml || '').toContain('MANUSCRIPT_COMMENT_IDS_1');
    const rawValue = (customXml || '').match(/name="MANUSCRIPT_COMMENT_IDS_1"[\s\S]*?<vt:lpwstr>([^<]*)<\/vt:lpwstr>/);
    expect(rawValue).not.toBeNull();
    const parsed = JSON.parse(rawValue![1]);
    expect(parsed['0']).toBe('intro-note');
  });

  test('{====text====} round-trips with highlighted text in comment', async () => {
    const md = '{====text====}{>>@alice | note<<}';
    const { docx } = await convertMdToDocx(md, { authorName: 'test' });
    const roundtrip = await convertDocx(docx);
    expect(roundtrip.markdown).toContain('{====text====}');
  });

  test.each([
    ['of two colors', '{====a=={red}==b====}'],
    ['of another color after', '{====a=={yellow}==b=={red}==}'],
    ['with text between them', '{====a== b ==c====}'],
    ['after text', '{==a ==b====}'],
  ])('keeps highlights side by side in a comment\'s text %s', async (_name, anchor) => {
    // Export took its first == and last for one highlight around all of
    // it, and the == between for another's, so ==a=={red}==b== was a
    // yellow a{red}b
    const { docx } = await convertMdToDocx(anchor + '{>>@alice | note<<}', { authorName: 'test' });
    expect((await convertDocx(docx)).markdown).toContain(anchor + '{>>@alice');
  });

  test('{==text==} without inner highlight round-trips without double-wrapping', async () => {
    const md = '{==text==}{>>@alice | note<<}';
    const { docx } = await convertMdToDocx(md, { authorName: 'test' });
    const roundtrip = await convertDocx(docx);
    // Should NOT produce {====text====} — the {==...==} is comment syntax, not a highlight
    expect(roundtrip.markdown).toContain('{==text==}');
    expect(roundtrip.markdown).not.toContain('{====text====}');
  });

  test('=={==text==}== round-trips as highlighted text', async () => {
    const md = '=={==text==}==';
    const { docx } = await convertMdToDocx(md, { authorName: 'test' });
    const roundtrip = await convertDocx(docx);
    expect(roundtrip.markdown).toContain('==text==');
  });

  test('consecutive {>>...<<} blocks are threaded as parent-reply', async () => {
    const md = '{==text==}{>>@alice (2024-01-01 00:00) | parent note<<}{>>@bob (2024-01-02 00:00) | reply note<<}';
    const { docx } = await convertMdToDocx(md, { authorName: 'test' });
    const roundtrip = await convertDocx(docx);
    expect(roundtrip.markdown).toContain('parent note');
    expect(roundtrip.markdown).toContain('reply note');
    // Reply should be nested inside the parent comment block
    expect(roundtrip.markdown).toContain('{>>@alice');
    expect(roundtrip.markdown).toMatch(/\{>>@bob.*reply note/);
  });

  test('standalone {>>comment<<} round-trips without anchor', async () => {
    const md = 'Before.\n\n{>>@alice (2024-01-01 00:00) | standalone note<<}\n\nAfter.';
    const { docx } = await convertMdToDocx(md, { authorName: 'test' });
    const roundtrip = await convertDocx(docx);
    expect(roundtrip.markdown).toContain('{>>');
    expect(roundtrip.markdown).toContain('standalone note');
    expect(roundtrip.markdown).not.toContain('{====}');
  });
});

describe('Overlapping comments: IDs over trips', () => {
  const F = '$' + '$';
  const display = F + '\nx\n' + F;
  const pair = '{#1}x {#2}y{/1} z{/2}\n{#1>>p<<}\n{#2>>q<<}';
  const equationAfterInline = '{==x==}{>>c1<<}\n\n{#1}' + display + '{/1}\n{#1>>c2<<}';

  /** The Markdown of each of three trips through Word from `md` */
  async function trips(md: string): Promise<string[]> {
    const back: string[] = [];
    for (let k = 0; k < 3; k++) {
      md = (await convertDocx((await convertMdToDocx(md)).docx)).markdown.replace(/^---\n[\s\S]*?\n---\n\n?/, '').trim();
      back.push(md);
    }
    return back;
  }

  // Import gave a comment it writes inline, whose ID doesn't show, the next
  // free number, which could be the one export had named a comment after it
  // with. That one, written with its ID, then took the number after.
  test.each([
    ['a highlighted, commented display equation after a comment written inline', '{#a}x{/a}{#a>>c1<<}\n\n{==' + display + '==}{>>c2<<}', equationAfterInline],
    ['that equation as the first trip writes it', equationAfterInline, equationAfterInline],
    ['an equation\'s comment after two written inline', '{==a==}{>>c1<<} and {==b==}{>>c2<<}\n\n{#1}' + display + '{/1}\n{#1>>c3<<}', ''],
    ['overlapping comments after one written inline', '{==a==}{>>c1<<}\n\n' + pair, ''],
    ['a comment over an HTML comment after one written inline', '{==a==}{>>c1<<}\n\n{#1}x <!-- h --> y{/1}\n{#1>>k<<}', ''],
    ['overlapping comments after one written inline in a table', '| a | b |\n| --- | --- |\n| {==c==}{>>k<<} | d |\n\n' + pair, ''],
    ['overlapping comments in a note after one written inline in the text', 'x[^1] {==a==}{>>c1<<}\n\n[^1]: {#1}n {#2}m{/1} o{/2}\n    {#1>>p<<}\n    {#2>>q<<}', ''],
    // Guards
    ['plain ID comments, which import writes inline', '{#1}x{/1}{#1>>c1<<} and {#2}y{/2}{#2>>c2<<}', '{==x==}{>>c1<<} and {==y==}{>>c2<<}'],
    ['comments written inline only', '{==a==}{>>c1<<} and {==b==}{>>c2<<}{>>reply<<}', ''],
    ['overlapping comments only', pair, ''],
    ['an equation\'s comment before one written inline', '{#1}' + display + '{/1}\n{#1>>c2<<}\n\n{==a==}{>>c1<<}', ''],
    ['an equation\'s comment with a name', '{#a}' + display + '{/a}\n{#a>>e<<}', ''],
  ])('keep their IDs from one trip to the next: %s', async (_name, md, first) => {
    const [once, twice, thrice] = await trips(md);
    expect(once).toBe(first || md);
    expect(twice).toBe(once);
    expect(thrice).toBe(once);
  });

  test('comments export named keep their names after comments added in Word', () => {
    const comments = new Map([
      ['7', { author: 'bob', text: 'added', date: '' }],
      ['8', { author: 'bob', text: 'added too', date: '' }],
      ['0', { author: 'alice', text: 'one', date: '' }],
      ['1', { author: 'alice', text: 'two', date: '' }],
    ]);
    const text = (t: string, ids: string[]) => ({ type: 'text' as const, text: t, commentIds: new Set(ids), formatting: DEFAULT_FORMATTING });
    const content = [text('A', ['7']), text('B', ['7', '8']), text(' and ', []), text('C', ['0']), text('D', ['0', '1'])];
    const result = buildMarkdown(content, comments, { commentIdMapping: new Map([['0', '1'], ['1', '2']]) });
    expect(result).toBe('{#3}A{#4}B{/3}{/4} and {#1}C{#2}D{/1}{/2}\n{#1>>@alice | one<<}\n{#2>>@alice | two<<}\n{#3>>@bob | added<<}\n{#4>>@bob | added too<<}');
  });
});

describe('Overlapping comments: ranges that end together', () => {
  const F = '$' + '$';
  const bodies = '\n{#1>>one<<}\n{#2>>two<<}';

  /** Word from `md` with its two comments' IDs the other way round, as Word
   *  numbers comments in the order they're added, so one added later can
   *  start first */
  async function renumbered(md: string): Promise<Uint8Array> {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
    const other = (id: string) => String(1 - Number(id));
    for (const part of ['word/document.xml', 'word/comments.xml', 'word/footnotes.xml']) {
      const xml = await zip.file(part)?.async('string');
      if (xml) zip.file(part, xml.replace(/(<w:comment(?:RangeStart|RangeEnd|Reference)? w:id=")([01])"/g, (_m, el, id) => el + other(id) + '"'));
    }
    // The Markdown IDs go with their comments
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    zip.file('docProps/custom.xml', custom.replace(/"([01])":/g, (_m, id) => '"' + other(id) + '":'));
    return zip.generateAsync({ type: 'uint8array' });
  }

  test.each([
    ['in a paragraph', '{#1}a {#2}b{/1}{/2}' + bodies],
    ['with one from the paragraph before', '{#1}a\n\nb {#2}c{/1}{/2}' + bodies],
    ['after an inline equation', '{#1}a {#2}$x${/1}{/2}' + bodies],
    ['after a display equation', '{#1}a\n\n{#2}' + F + '\nx\n' + F + '{/1}{/2}' + bodies],
    ['after a note\'s reference', '{#1}a {#2}b[^1]{/1}{/2}' + bodies + '\n\n[^1]: N.'],
    ['after an image', '{#1}a {#2}![i](x.png){/1}{/2}' + bodies],
    ['in a table\'s cell', '| h |\n| --- |\n| {#1}a {#2}b{/1}{/2} |\n' + bodies],
    ['in a note', 'T[^1].\n\n[^1]: {#1}a {#2}b{/1}{/2}\n    {#1>>one<<}\n    {#2>>two<<}'],
  ])('keeps two comments that end together %s in the order they start, whatever their IDs in Word', async (_name, md) => {
    // Import ended them in the order of Word's IDs, {/2}{/1} here, and
    // export numbers them in the order they start, so the next trip
    // ended them the other way round
    const once = (await convertDocx(await renumbered(md))).markdown;
    expect(once.replace(/^---\n[\s\S]*?\n---\n\n?/, '')).toBe(md + '\n');
    expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
  });
});

describe('Overlapping comments: one ID in more than one range', () => {
  /** Word's body's comment markers and text in order, each comment numbered
   *  by where it first comes */
  async function markers(docx: Uint8Array): Promise<string[]> {
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    const order: string[] = [];
    return [...xml.matchAll(/<w:comment(RangeStart|RangeEnd|Reference) w:id="(\d+)"\/>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(([, kind, id, text]) => {
      if (!kind) return text;
      if (!order.includes(id)) order.push(id);
      return kind + ' ' + order.indexOf(id);
    });
  }

  test.each([
    ['in two paragraphs', '{#1}a{/1}\n\n{#1}b{/1}\n{#1>>@A | note<<}'],
    ['in one paragraph', '{#1}a{/1} x {#1}b{/1}\n{#1>>@A | note<<}'],
    ['in a paragraph and a table\'s cell', '{#1}a{/1}\n{#1>>@A | note<<}\n\n| {#1}b{/1} | c |\n| --- | --- |\n| 1 | 2 |'],
  ])('exports a comment whose ID has a range %s as one range, from its first start to its last end', async (_name, md) => {
    // Export wrote each range with the comment's ID, which Word allows once
    const xml = (await markers((await convertMdToDocx(md)).docx)).join(' ');
    expect(xml).toMatch(/^RangeStart 0 a .*b RangeEnd 0 Reference 0/);
    expect(xml.match(/Range(?:Start|End) 0|Reference 0/g)).toEqual(['RangeStart 0', 'RangeEnd 0', 'Reference 0']);
  });

  test('keeps a comment from a paragraph into a table\'s cell one range, around another comment', async () => {
    // Import writes the comment in one range, open from the paragraph into
    // the cell, with its body after the table. It wrote a range of each
    // paragraph and cell, which export wrote with one ID, which Word takes
    // once.
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync((await convertMdToDocx('Before.\n\nZ {==z==}{>>@A (2024-01-15 10:30) | c<<}\n\n| a | b |\n| --- | --- |\n| 1 | 2 |')).docx);
    const ref = '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="90"/></w:r>';
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string'))
      .replace(/(<w:r>(?:(?!<\/w:r>).)*<w:t>Before\.<\/w:t><\/w:r>)/, '<w:commentRangeStart w:id="90"/>$1')
      .replace(/(<w:r>(?:(?!<\/w:r>).)*<w:t>a<\/w:t><\/w:r>)/, '$1<w:commentRangeEnd w:id="90"/>' + ref));
    zip.file('word/comments.xml', (await zip.file('word/comments.xml')!.async('string'))
      .replace('</w:comments>', '<w:comment w:id="90" w:author="B" w:date="2024-02-01T09:00:00Z"><w:p><w:r><w:t>new</w:t></w:r></w:p></w:comment></w:comments>'));
    const docx = await zip.generateAsync({ type: 'uint8array' });
    const once = (await convertDocx(docx)).markdown;
    expect(once).toContain('{#1}Before.\n\nZ {#2}z{/2}\n');
    expect(once).toContain('| a{/1} | b |');
    expect(once).toContain('| 1 | 2 |\n\n{#1>>@B ');
    const again = (await convertMdToDocx(once)).docx;
    expect(await markers(again)).toEqual(await markers(docx));
    expect((await convertDocx(again)).markdown).toBe(once);
  });
});

describe('Overlapping comments: where the bodies go', () => {
  const seen = 'Seen {#1}a {#2}b{/1} c{/2} on.';
  const bodies = '{#1>>one<<}\n{#2>>two<<}';
  async function imported(md: string): Promise<string> {
    const { docx } = await convertMdToDocx(md);
    return (await convertDocx(docx)).markdown.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
  }

  test.each([
    ['on the lines after the paragraph', seen + '\n' + bodies, seen + '\n' + bodies],
    ['in a paragraph of their own', seen + '\n\n{#1>>one<<}\n\n{#2>>two<<}', seen + '\n' + bodies],
    ['at the end of the line', seen + ' {#1>>one<<} {#2>>two<<}', seen + '\n' + bodies],
    ['at the start of the line', '{#1>>one<<} ' + seen + '\n{#2>>two<<}', seen + '\n' + bodies],
    ['at the end of the line in a range', '{#2}{#1}x{/1} {#1>>one<<}{/2}\n\nNext {#2>>two<<}', '{#2}{#1}x{/2}{/1}\n' + bodies + '\n\nNext'],
    ['between lines of text', seen + '\n' + bodies + '\nMore.', 'Seen {#1}a {#2}b{/1} c{/2} on. More.\n' + bodies],
    ['in a pipe table', '| A |\n|---|\n| ' + seen + ' {#1>>one<<} {#2>>two<<} |', '| A |\n| --- |\n| ' + seen + ' |\n\n' + bodies],
    // In a quote, they stay in it: a line without > would start a paragraph
    ['in a quote paragraph of their own', '> ' + seen + '\n>\n> {#1>>one<<}\n> {#2>>two<<}\n\nAfter.', '> ' + seen + '\n> {#1>>one<<}\n> {#2>>two<<}\n\nAfter.'],
    ['in quote paragraphs before the text', '> {#1>>one<<}\n>\n> {#2>>two<<}\n>\n> ' + seen + '\n\nAfter.', '> ' + seen + '\n> {#1>>one<<}\n> {#2>>two<<}\n\nAfter.'],
    ['in quote paragraphs around the text', '> {#1>>one<<}\n>\n> ' + seen + '\n>\n> {#2>>two<<}\n\nAfter.', '> ' + seen + '\n> {#1>>one<<}\n> {#2>>two<<}\n\nAfter.'],
    ['in a nested quote', '> > ' + seen + '\n> >\n> > {#1>>one<<}\n> > {#2>>two<<}', '> > ' + seen + '\n> > {#1>>one<<}\n> > {#2>>two<<}'],
    // Its marker alone in its paragraph, as the bodies are no text
    ['on an alert\'s marker line', '> [!NOTE] {#1>>one<<} {#2>>two<<}\n>\n> ' + seen, '> [!NOTE]\n>\n> ' + seen + '\n> {#1>>one<<}\n> {#2>>two<<}'],
    ['in an alert', '> [!NOTE]\n> ' + seen + '\n>\n> {#1>>one<<}\n> {#2>>two<<}', '> [!NOTE]\n> ' + seen + '\n> {#1>>one<<}\n> {#2>>two<<}'],
  ])('come back the same way %s', async (_, md, back) => {
    // Their line breaks and spaces aren't text in Word
    expect(await imported(md)).toBe(back);
    expect(await imported(back)).toBe(back);
  });

  test.each([
    ['on the lines after its marker', '> [!NOTE]\n> {#1>>one<<}\n> {#2>>two<<}\n>\n> ' + seen, '> [!NOTE]\n> ' + seen + '\n> {#1>>one<<}\n> {#2>>two<<}'],
    ['on its marker line', '> [!NOTE] {#1>>one<<} {#2>>two<<}\n>\n> ' + seen, '> [!NOTE]\n> ' + seen + '\n> {#1>>one<<}\n> {#2>>two<<}'],
  ])('leave no empty alert lead with a hidden label %s', async (_, md, back) => {
    const hidden = '---\ncallout-labels: false\n---\n\n';
    expect(await imported(hidden + md)).toBe(back);
    expect(await imported(hidden + back)).toBe(back);
  });

  const quoted = '> ' + seen + '\n> {#1>>one<<}\n> {#2>>two<<}';
  test.each([
    ['a quote right after them', '> ' + seen + '\n' + bodies + '\n> next', quoted + '\n\n> next'],
    ['a quote after a blank line', '> ' + seen + '\n\n' + bodies + '\n> next', quoted + '\n\n> next'],
    // With the blank line before the bodies, which Word gets no paragraph
    // of, as without them, or with them in the quote
    ['an alert', '> ' + seen + '\n\n' + bodies + '\n> [!NOTE]\n> next', quoted + '\n\n> [!NOTE]\n> next'],
  ])('keep %s apart from the quote they go into', async (_, md, back) => {
    expect(await imported(md)).toBe(back);
    // A blank line between two quotes keeps them two, as without bodies
    expect(await imported(back)).toBe(back);
  });

  test('keep the blocks around a paragraph of bodies apart', async () => {
    const md = seen + '\n\n```js\nx\n```\n\n' + bodies + '\n\n```py\ny\n```';
    expect(await imported(md)).toBe(seen + '\n' + bodies + '\n\n```js\nx\n```\n\n```py\ny\n```');
  });

  test.each([
    ['code', '` ` X'],
    ['a link', '[ ](http://x.org) X'],
  ])('keep whitespace that shows as %s on their line', async (_, line) => {
    expect(await imported(seen + '\n\n' + line + ' {#1>>one<<} {#2>>two<<}')).toBe(seen + '\n' + bodies + '\n\n' + line);
  });

  test('keep two lists apart in a paragraph of their own', async () => {
    // As an empty paragraph, which ends the first list; the override before
    // the second keeps them apart, so it keeps its numbering
    const back = await imported('1. ' + seen + '\n\n' + bodies + '\n\n<!-- no-indent -->\n1. Next');
    expect(back).toBe('1. ' + seen + '\n' + bodies + '\n\n<!-- no-indent -->\n1. Next');
    expect(await imported(back)).toBe(back);
  });

  test('space a list item\'s quote from a paragraph of their own before another list', async () => {
    const { docx } = await convertMdToDocx('1. ' + seen + '\n\n   > Quote.\n\n' + bodies + '\n\n1. Next');
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    // As before any paragraph after the list: the quote's spacing, then the empty paragraph
    expect(xml).toMatch(/<w:p[^>]*><w:pPr><w:spacing w:after="0"\/><\/w:pPr><\/w:p><w:p[^>]*><\/w:p><w:p[^>]*><w:pPr><w:numPr>/);
  });

  test('end a restarted list\'s numbering in a paragraph of their own', async () => {
    const { docx } = await convertMdToDocx('3. ' + seen + '\n\n' + bodies + '\n\n1. Next');
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    // The second list starts afresh rather than going on from 3
    const numIds = [...xml.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map(match => match[1]);
    expect(numIds).toHaveLength(2);
    expect(numIds[0]).not.toBe(numIds[1]);
    const numbering = await (await JSZip.loadAsync(docx)).file('word/numbering.xml')!.async('string');
    expect(numbering).toContain('<w:num w:numId="' + numIds[1] + '"');
    expect(numbering).toMatch(new RegExp('w:numId="' + numIds[1] + '"[^]*?<w:startOverride w:val="1"/>'));
  });

  test.each([
    ['', 'Note {#1}x {#2}y{/1}{/2}.\n\n    {#1>>one<<}\n\n    {#2>>two<<}'],
    [' in a quote', '> Note {#1}x {#2}y{/1}{/2}.\n    >\n    > {#1>>one<<}\n    > {#2>>two<<}'],
    [' before the text', '{#1>>one<<}\n\n    {#2>>two<<}\n\n    Note {#1}x {#2}y{/1}{/2}.'],
  ])('leave no empty paragraphs in a note%s', async (_, definition) => {
    const { docx } = await convertMdToDocx('Main[^1].\n\n[^1]: ' + definition);
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const notes = await zip.file('word/footnotes.xml')!.async('string');
    const note = notes.slice(notes.indexOf('<w:footnote w:id="1">'));
    expect(note.match(/<w:p[ >]/g)).toHaveLength(1);
    expect((await zip.file('word/comments.xml')!.async('string')).match(/<w:comment /g)).toHaveLength(2);
  });

  test('leave no spaces or empty paragraphs in Word', async () => {
    const { docx } = await convertMdToDocx(seen + '\n' + bodies + '\n\n{#1>>one<<}\n\nNext.');
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:t xml:space="preserve"> on.</w:t></w:r></w:p><w:p');
    expect(xml).not.toContain('<w:t xml:space="preserve"> </w:t>');
    expect(xml).not.toMatch(/<w:p[^>]*><\/w:p>/);
    expect(xml).toContain('>Next.</w:t>');
  });
});

describe('Overlapping comments: a range in a note, its body in the text', () => {
  const ENDNOTES = '---\nnotes: endnotes\n---\n\n';
  const strip = (markdown: string) => markdown.replace(/^---\n[\s\S]*?\n---\n\n?/, '');
  /** Each comment reference's ID in the document and its notes, and each
   *  comment's ID */
  // The IDs of the comment markers of `kinds` in the text and notes, and of
  // the comments written
  async function referencesAndComments(docx: Uint8Array, kinds = 'Reference|RangeStart|RangeEnd'): Promise<[string[], string[]]> {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const text = async (part: string) => (await zip.file(part)?.async('string')) ?? '';
    const parts = (await Promise.all(['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml'].map(text))).join('');
    const ids = (xml: string, re: RegExp) => [...xml.matchAll(re)].map(match => match[1]);
    return [ids(parts, new RegExp('<w:comment(?:' + kinds + ') w:id="(\\d+)"/>', 'g')), ids(await text('word/comments.xml'), /<w:comment w:id="(\d+)"/g)];
  }

  // Export wrote the body before the notes' ranges registered, so it found
  // no range, and wrote the ranges and reference in the note with no comment
  test.each([
    ['a footnote, the body after its reference', 'a[^1]\n\n{#c1>>@A | body<<}\n\n[^1]: Note {#c1}x{/c1}.\n', 'a[^1]\n\n[^1]: Note {==x==}{>>@A | body<<}.\n', 1],
    ['a footnote, the body before its reference', '{#c1>>@A | body<<}\n\na[^1]\n\n[^1]: Note {#c1}x{/c1}.\n', 'a[^1]\n\n[^1]: Note {==x==}{>>@A | body<<}.\n', 1],
    ['an endnote, the body after its reference', ENDNOTES + 'a[^1]\n\n{#c1>>@A | body<<}\n\n[^1]: Note {#c1}x{/c1}.\n', 'a[^1]\n\n[^1]: Note {==x==}{>>@A | body<<}.\n', 1],
    ['an endnote, the body before its reference', ENDNOTES + '{#c1>>@A | body<<}\n\na[^1]\n\n[^1]: Note {#c1}x{/c1}.\n', 'a[^1]\n\n[^1]: Note {==x==}{>>@A | body<<}.\n', 1],
    ['a table\'s cell in a note', 'a[^1]\n\n{#c1>>@A | body<<}\n\n[^1]: Note.\n\n    | A | B |\n    | --- | --- |\n    | {#c1}x{/c1} | y |\n',
      'a[^1]\n\n[^1]: Note.\n\n    | A | B |\n    | --- | --- |\n    | {==x==}{>>@A \\| body<<} | y |\n', 1],
    ['a note, with a reply', 'a[^1]\n\n{#c1>>@A | body<<}{>>@B | reply<<}\n\n[^1]: Note {#c1}x{/c1}.\n', 'a[^1]\n\n[^1]: Note {==x==}{>>@A | body<<}{>>@B | reply<<}.\n', 2],
    // Its ID in a range of each, as main writes one with its body in a note
    ['two notes', 'a[^1] b[^2]\n\n{#c1>>@A | body<<}\n\n[^1]: Note {#c1}x{/c1}.\n\n[^2]: Other {#c1}y{/c1}.\n',
      'a[^1] b[^2]\n\n[^1]: Note {==x==}{>>@A | body<<}.\n\n[^2]: Other {==y==}{>>@A | body<<}.\n', 1],
    // Which worked
    ['the text, with its body in a note', 'a {#c1}x{/c1} b[^1]\n\n[^1]: Note {#c1>>@A | body<<}\n', 'a {==x==}{>>@A | body<<} b[^1]\n\n[^1]: Note\n', 1],
    ['a body table\'s cell, the body after the table', '| A | B |\n| --- | --- |\n| {#c1}x{/c1} | y |\n\n{#c1>>@A | body<<}\n', '| A | B |\n| --- | --- |\n| {==x==}{>>@A \\| body<<} | y |\n', 1],
  ])('writes the comment of a range in %s', async (_name, md, back, comments) => {
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings.filter(warning => warning.includes('{#c1'))).toEqual([]);
    const [references, written] = await referencesAndComments(docx);
    expect(written).toHaveLength(comments);
    expect(references.filter(id => !written.includes(id))).toEqual([]);
    const once = (await convertDocx(docx)).markdown;
    expect(strip(once)).toBe(back);
    expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
  });

  // A range whose comment export writes no body of anywhere writes no
  // markers, a reference or a range's start or end, which Word would have
  // with no comment, only the warning. Import drops its markers, as before
  test.each([
    ['in the text', 'a {#c1}x{/c1} b\n', 'a x b\n', 0],
    ['in a note', 'a[^1]\n\n[^1]: Note {#c1}x{/c1}.\n', 'a[^1]\n\n[^1]: Note x.\n', 0],
    ['beside a comment with one', 'a {#c1}x{/c1} {#c2}y{/c2} b\n{#c2>>@A | two<<}\n', 'a x {==y==}{>>@A | two<<} b\n', 1],
  ])('writes no markers for a range with no body %s', async (_name, md, back, comments) => {
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toContain('Comment range markers {#c1}...{/c1} exist without corresponding body {#c1>>...<<}');
    const [references, written] = await referencesAndComments(docx);
    expect(written).toHaveLength(comments);
    expect(references.filter(id => !written.includes(id))).toEqual([]);
    const once = (await convertDocx(docx)).markdown;
    expect(strip(once)).toBe(back);
    expect((await convertDocx((await convertMdToDocx(once)).docx)).markdown).toBe(once);
  });
});

describe('Overlapping comments: the markers of no range Word gets', () => {
  const strip = (markdown: string) => markdown.replace(/^---\n[\s\S]*?\n---\n\n?/, '');
  const warning = (id: string) => 'Comment range markers {#' + id + '}...{/' + id + '} exist without corresponding body {#' + id + '>>...<<}';

  /** Word's comment markers in each of its stories, the text and each
   *  note, in order, the comments it has, and its paragraphs' text */
  async function wordOf(docx: Uint8Array): Promise<{ stories: Array<Array<[string, string]>>; comments: string[]; paragraphs: string[] }> {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const text = async (part: string) => (await zip.file(part)?.async('string')) ?? '';
    const document = await text('word/document.xml');
    const notes = (await text('word/footnotes.xml')) + (await text('word/endnotes.xml'));
    const stories = [document, ...[...notes.matchAll(/<w:(footnote|endnote)\b[^>]*>([\s\S]*?)<\/w:\1>/g)].map(match => match[2])]
      .map(xml => [...xml.matchAll(/<w:comment(RangeStart|RangeEnd|Reference) w:id="(\d+)"\/>/g)].map(match => [match[1], match[2]] as [string, string]));
    const comments = [...(await text('word/comments.xml')).matchAll(/<w:comment w:id="(\d+)"/g)].map(match => match[1]);
    const paragraphs = [...(document + notes).matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)]
      .map(match => [...match[1].matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(t => t[1]).join(''));
    return { stories, comments, paragraphs };
  }

  /** What's wrong with Word's comment markers: in each story, each range's
   *  start before an end of its ID, each end after a start, and each marker
   *  of a comment Word has */
  function markerErrors({ stories, comments }: { stories: Array<Array<[string, string]>>; comments: string[] }): string[] {
    const errors: string[] = [];
    const written = new Set(comments);
    stories.forEach((markers, story) => {
      const open = new Map<string, number>();
      for (const [kind, id] of markers) {
        if (!written.has(id)) errors.push(story + ': ' + kind + ' ' + id + ' of no comment');
        if (kind === 'RangeStart') open.set(id, (open.get(id) ?? 0) + 1);
        else if (kind === 'RangeEnd') {
          if (!open.get(id)) errors.push(story + ': end ' + id + ' of no start');
          else open.set(id, open.get(id)! - 1);
        }
      }
      for (const [id, count] of open) if (count > 0) errors.push(story + ': start ' + id + ' of no end');
    });
    return errors;
  }

  async function trips(md: string): Promise<{ once: string; twice: string }> {
    const once = (await convertDocx((await convertMdToDocx(md)).docx)).markdown;
    const twice = (await convertDocx((await convertMdToDocx(once)).docx)).markdown;
    return { once, twice };
  }

  test('writes nothing of a heading\'s {#id}, which is its ID and no range, with no warning', async () => {
    const { docx, warnings } = await convertMdToDocx('# Intro {#intro}\n');
    expect(warnings).toEqual([]);
    const word = await wordOf(docx);
    expect([word.stories.flat(), word.comments, markerErrors(word)]).toEqual([[], [], []]);
    expect(word.paragraphs).toEqual(['Intro']);
    expect(strip((await convertDocx(docx)).markdown)).toBe('# Intro\n');
  });

  // A {#id} with no body and no {/id}, as a Pandoc ID, is a
  // range's start with no comment. Export warned and dropped it, but wrote
  // Word a range's start with no end and no comment, and an empty comments
  // part, and Word showed the spaces on both sides of it
  test.each([
    ['a paragraph', 'Text {#sec} here.\n', 'sec', 'Text here.', 'Text here.\n'],
    ['a list item', '- Item {#sec} here.\n', 'sec', 'Item here.', '- Item here.\n'],
    ['a note', 'T.[^1]\n\n[^1]: Note {#sec} here.\n', 'sec', 'Note here.', 'T.[^1]\n\n[^1]: Note here.\n'],
    ['a table\'s cell', '| A {#sec} b | c |\n|---|---|\n| d | e |\n', 'sec', 'A b', '| A b | c |\n| --- | --- |\n| d | e |\n'],
    ['a paragraph\'s start', '{#sec} Text here.\n', 'sec', 'Text here.', 'Text here.\n'],
    ['a line\'s end', 'Text {#sec}\nhere.\n', 'sec', 'Text here.', 'Text here.\n'],
    ['an insertion', '{++Text {#sec} here.++}\n', 'sec', 'Text here.', '{++Text here.++}\n'],
  ])('writes nothing of a {#id} with no body or end in %s, and one space', async (_name, md, id, shown, back) => {
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toContain(warning(id));
    const word = await wordOf(docx);
    expect(word.stories.flat()).toEqual([]);
    expect(word.comments).toEqual([]);
    expect(markerErrors(word)).toEqual([]);
    expect(word.paragraphs.map(paragraph => paragraph.trim())).toContain(shown);
    expect(word.paragraphs.filter(paragraph => paragraph.includes('  '))).toEqual([]);
    const { once, twice } = await trips(md);
    expect(strip(once)).toBe(back);
    expect(twice).toBe(once);
  });

  // The other markers export wrote with no comment or no other end, which
  // it now writes as the preview shows them: an end before a start, or with
  // none, and the markers of an ID with no body write nothing, and a range
  // with no end ends with its paragraph or cell
  test.each([
    ['an end with no start', 'Text {/sec} here.\n', 'Text here.', 'Text here.\n', 0],
    ['a range with no body over a space', 'Text {#sec} {/sec} here.\n', 'Text here.', 'Text here.\n', 0],
    ['a range with no body beside one with a body', 'Text {#sec}{#1}x{/1} here.\n\n{#1>>c<<}\n', 'Text x here.', 'Text {==x==}{>>c<<} here.\n', 1],
    ['a start with a body and no end', 'Text {#a}here.\n\nMore.\n\n{#a>>c<<}\n', 'Text here.', 'Text {==here.==}{>>c<<}\n\nMore.\n', 1],
    ['a start with a body and replies and no end', 'Text {#a}here.\n\n{#a>>c<<}{>>r<<}\n', 'Text here.', 'Text {==here.==}{>>c<<}{>>r<<}\n', 2],
    ['a start with a body and no end in a table\'s cell', '| A {#a}b | c |\n|---|---|\n| d | e |\n\n{#a>>c<<}\n', 'A b',
      '| A {==b==}{>>c<<} | c |\n| --- | --- |\n| d | e |\n', 1],
    ['an end before the start', 'Text {/a} x {#a}y.\n\n{#a>>c<<}\n', 'Text x y.', 'Text x {==y.==}{>>c<<}\n', 1],
    ['an end in a note of a start in the text', 'Text {#a}here[^1].\n\n[^1]: Note{/a}.\n\n{#a>>c<<}\n', 'Text here.',
      'Text {==here[^1].==}{>>c<<}\n\n[^1]: Note.\n', 1],
  ])('writes a range\'s markers with its comment and both ends for %s', async (_name, md, shown, back, comments) => {
    const word = await wordOf((await convertMdToDocx(md)).docx);
    expect(markerErrors(word)).toEqual([]);
    expect(word.comments).toHaveLength(comments);
    expect(word.paragraphs.map(paragraph => paragraph.trim())).toContain(shown);
    const { once, twice } = await trips(md);
    expect(strip(once)).toBe(back);
    expect(twice).toBe(once);
  });

  // An ID's starts with no end after them, in more than one paragraph or
  // cell, each of which the preview shows to its paragraph's or cell's
  // end, get Word's one range from the first to the end of the last's
  // paragraph or cell. Main wrote the first start alone, with no end, which
  // import read to the end of the text
  test.each([
    ['two paragraphs', '{#a}one\n\n{#a}two\n\n{#a>>c<<}\n', 'two', '{#a}one\n\ntwo{/a}\n{#a>>c<<}\n', 1],
    ['three paragraphs', '{#a}one\n\nmid\n\n{#a}two\n\nafter\n\n{#a>>c<<}\n', 'two', '{#a}one\n\nmid\n\ntwo{/a}\n{#a>>c<<}\n\nafter\n', 1],
    ['a table\'s cell, then a paragraph', '| t {#a}u | v |\n|---|---|\n| w | x |\n\nPara {#a}y.\n\nAfter.\n\n{#a>>c<<}\n', 'Para y.',
      '| t {#a}u | v |\n| --- | --- |\n| w | x |\n\nPara y.{/a}\n{#a>>c<<}\n\nAfter.\n', 1],
    ['a list item, then a paragraph', '- {#a}one\n\nPara two {#a}x.\n\nend\n\n{#a>>c<<}\n', 'Para two x.', '- {#a}one\n\nPara two x.{/a}\n{#a>>c<<}\n\nend\n', 1],
    ['a paragraph, then one with a range of another ID', '{#a}one {#b}x\n\n{#a}two{/b} z\n\n{#a>>c<<}\n{#b>>d<<}\n', 'two z',
      '{#a}one {#b}x\n\ntwo{/b} z{/a}\n{#a>>c<<}\n{#b>>d<<}\n', 2],
    ['the text and a note, a range in each', 'Text {#a}here[^1].\n\n[^1]: Note {#a}x.\n\n    More.\n\n{#a>>c<<}\n', 'Text here.',
      'Text {==here[^1].==}{>>c<<}\n\n[^1]: Note {==x.==}{>>c<<}\n\n    More.\n', 1],
  ])('ends an ID\'s starts with no end in %s with the last one\'s', async (_name, md, shown, back, comments) => {
    const word = await wordOf((await convertMdToDocx(md)).docx);
    expect(markerErrors(word)).toEqual([]);
    expect(word.comments).toHaveLength(comments);
    expect(word.paragraphs.map(paragraph => paragraph.trim())).toContain(shown);
    const { once, twice } = await trips(md);
    expect(strip(once)).toBe(back);
    expect(twice).toBe(once);
  });

  // A start after the ID's last end, which main wrote nothing of, as Word
  // takes one range, though the preview shows its text, now ends the range
  // with its paragraph, so Word's range holds the text after it too
  test.each([
    ['in the next paragraph', '{#a}one{/a}\n\n{#a}two\n\n{#a>>c<<}\n', '{#a}one\n\ntwo{/a}\n{#a>>c<<}\n'],
    ['in its paragraph', '{#a}one{/a} and {#a}two\n\n{#a>>c<<}\n', '{==one and two==}{>>c<<}\n'],
  ])('ends the range with a start after its last end %s', async (_name, md, back) => {
    const word = await wordOf((await convertMdToDocx(md)).docx);
    expect(markerErrors(word)).toEqual([]);
    expect(word.comments).toHaveLength(1);
    const { once, twice } = await trips(md);
    expect(strip(once)).toBe(back);
    expect(twice).toBe(once);
  });

  // Which main wrote so too
  test.each([
    ['a range with its body', 'Text {#1}x{/1} here.\n\n{#1>>c<<}\n', 'Text {==x==}{>>c<<} here.\n', 1],
    ['a comment on no text, with a reply', 'Text {#1}{/1} here.\n\n{#1>>c<<}{>>r<<}\n', 'Text {#1}{/1} here.\n{#1>>c<<}{>>r<<}\n', 2],
    ['a range with a reply', 'Text {#1}x{/1} here.\n\n{#1>>c<<}{>>r<<}\n', 'Text {==x==}{>>c<<}{>>r<<} here.\n', 2],
    ['a range from a heading to the next paragraph', '# H {#a}\n\nText{/a}.\n\n{#a>>c<<}\n', '# H {#a}\n\nText{/a}.\n{#a>>c<<}\n', 1],
    ['ranges that overlap', 'A {#1}b {#2}c{/1} d{/2} e.\n\n{#1>>one<<}\n{#2>>two<<}\n', 'A {#1}b {#2}c{/1} d{/2} e.\n{#1>>one<<}\n{#2>>two<<}\n', 2],
    ['a start before another and a later end', '{#a}one\n\n{#a}two{/a} three\n\n{#a>>c<<}\n', '{#a}one\n\ntwo{/a} three\n{#a>>c<<}\n', 1],
    ['a Pandoc ID with a class', 'Text {#sec .class} here.\n', 'Text \\{#sec .class} here.\n', 0],
    ['a Pandoc ID with a colon', '# Intro {#sec:intro}\n', '# Intro \\{#sec:intro}\n', 0],
  ])('writes %s as before', async (_name, md, back, comments) => {
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings.filter(text => text.includes('Comment'))).toEqual([]);
    const word = await wordOf(docx);
    expect(markerErrors(word)).toEqual([]);
    expect(word.comments).toHaveLength(comments);
    const { once, twice } = await trips(md);
    expect(strip(once)).toBe(back);
    expect(twice).toBe(once);
  });

  // Ending each range at its paragraph's end in turn, which copied the
  // paragraph's runs for each, took some 9 seconds for these; linear
  // takes some hundred milliseconds
  test('drops the markers of many IDs with no body, and a space by each, and ends many ranges, in linear time', async () => {
    const N = 40000;
    const words = Array.from({ length: N }, (_, i) => 'w {#o' + i + '}').join(' ');
    const orphans = words + '\n';
    const unended = words + '\n\n' + Array.from({ length: N }, (_, i) => '{#o' + i + '>>c<<}').join('\n') + '\n';
    let docx: Uint8Array | undefined;
    expect(await fastestRunAsync(async () => { docx = (await convertMdToDocx(orphans)).docx; }, 2)).toBeLessThan(4000);
    let word = await wordOf(docx!);
    expect(word.stories.flat()).toEqual([]);
    expect(word.paragraphs).toContain(Array.from({ length: N }, () => 'w').join(' '));
    expect(await fastestRunAsync(async () => { docx = (await convertMdToDocx(unended)).docx; }, 2)).toBeLessThan(4000);
    word = await wordOf(docx!);
    expect(markerErrors(word)).toEqual([]);
    expect(word.comments).toHaveLength(N);
  }, 120000);
});

describe('Overlapping comments: CLI config', () => {
  test('parseArgs accepts --always-use-comment-ids flag', () => {
    const { parseArgs } = require('./cli');
    const opts = parseArgs(['node', 'cli', 'input.docx', '--always-use-comment-ids']);
    expect(opts.alwaysUseCommentIds).toBe(true);
  });

  test('parseArgs defaults alwaysUseCommentIds to false', () => {
    const { parseArgs } = require('./cli');
    const opts = parseArgs(['node', 'cli', 'input.docx']);
    expect(opts.alwaysUseCommentIds).toBe(false);
  });
});
