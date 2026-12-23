import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { flattenJson, readValues, shownValue, valueFieldPayload, valueFilesOf } from './values';
import { valueSpanAt } from './inline-syntax';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { convertMdToDocx } from './md-to-docx';
import { convertDocx } from './converter';
import type { EmbedResolver } from './embed-preprocess';
import { valueFieldsOfDocx } from './value-staleness';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';

/** A resolver over files in memory, by absolute path */
function memoryResolver(files: Record<string, string>): EmbedResolver {
  return {
    readFile: path => (path in files ? new TextEncoder().encode(files[path]) : null),
    resolveRelative: (base, relative) => base.slice(0, base.lastIndexOf('/') + 1) + relative,
  };
}

const DOC = '/paper/paper.md';

function flat(text: string): Record<string, unknown> {
  const read = flattenJson(text);
  if ('error' in read) throw new Error(read.error);
  return Object.fromEntries([...read.values].map(([key, { value }]) => [key, value.kind === 'missing' ? null : value.text]));
}

describe('valueSpanAt', () => {
  test.each([
    ['{{< var m1.age.est >}}', 'm1.age.est', {}],
    ['{{<  var\tx   >}}', 'x', {}],
    ['{{< var m1.age digits=2 >}}', 'm1.age', { digits: '2' }],
    ['{{< var x>}}', 'x', {}],
    // As Quarto reads it
    ['{{<var x >}}', 'x', {}],
    ['{{<var x>}}', 'x', {}],
  ])('reads %s', (src, key, options) => {
    expect(valueSpanAt(src, 0)).toEqual({ shortcode: 'var', key, options, end: src.length });
  });

  test.each([
    '{{<varx >}}', '{{< varx >}}', '{{< var .x >}}', '{{< var x. >}}', '{{< var x digits= >}}',
    '{{< var x\n>}}', '{{< var "" >}}', '{{< var "x|y" >}}', '{{< var "age 18-24" >}}', '{{< var "aé" >}}', '{{< var x >}', '{{< var x y >}}',
  ])('reads no shortcode in %s', src => {
    expect(valueSpanAt(src, 0)).toBeUndefined();
  });

  test.each(['{{< var "', '{{<', '{{< var x ', '{{< var x digits=2 '])('takes linear time on many of %p with no closer', piece => {
    const time = (n: number) => {
      const src = piece.repeat(n);
      return fastestRun(() => { for (let at = 0; at < src.length; at++) valueSpanAt(src, at); });
    };
    expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
  }, 120_000);
});

describe('flattenJson', () => {
  test('the JSON row and plain indexes share each field, including a single-item array', () => {
    const flat = flattenJson('{"age":{"estimate":[2],"conf.low":1,"conf.high":3}}');
    if ('error' in flat) throw new Error(flat.error);
    for (const name of ['estimate', 'conf.low', 'conf.high']) {
      expect(flat.values.get('age.' + name)).toBe(flat.rows.get('age')!.fields.get(name)!);
    }
  });

  test('joins nested names with dots and keeps a number as written', () => {
    expect(flat('{"m1": {"age": {"est": 1.50, "lo": 1e-5}}, "n": "4,512"}')).toEqual({ 'm1.age.est': '1.50', 'm1.age.lo': '1e-5', n: '4,512' });
  });

  test('reads a one-element array as its element, as jsonlite writes a number', () => {
    expect(flat('{"est": [1.2], "m": [{"a": [3]}], "xs": [1, 2]}')).toEqual({ est: '1.2', 'm.a': '3', 'xs.0': '1', 'xs.1': '2' });
  });

  test('reads true and false as text and null as missing', () => {
    expect(flat('{"a": true, "b": false, "c": null}')).toEqual({ a: 'true', b: 'false', c: null });
  });

  test('marks a dotted name and a nested path to the same key with different values, with a warning', () => {
    expect(flattenJson('{"conf.low": 1,\n"conf": {"low": 2}}')).toMatchObject({ warnings: ['Value `conf.low` is given twice, at lines 1 and 2, as `1` and `2`, so it shows its shortcode.'] });
    expect(flattenJson('{"conf.low": 1,\n"conf": {"low": 1}}')).toMatchObject({ warnings: ['Value `conf.low` is given twice, at lines 1 and 2; the first is used.'] });
  });

  test('keeps a key beside a one-element array that would have given it', () => {
    expect(flat('{"x.0": 3, "x": [2]}')).toEqual({ 'x.0': '3', x: '2' });
  });

  test('gives a name\'s characters no key can have as _', () => {
    expect(flat('{"(Intercept)": 1, "age 18-24": {"est": 2}, "x~>y": 3, ".lead": 4}')).toEqual({ _Intercept_: '1', 'age_18-24.est': '2', 'x__y': '3', _lead: '4' });
  });

  test('gives an empty name as _, and trims a long run of dots in linear time', () => {
    expect(flat('{"a": {"": 1}, "": 2}')).toEqual({ 'a._': '1', _: '2' });
    const time = (n: number) => {
      const text = JSON.stringify({ ['a' + '.'.repeat(n) + 'b']: 1, ['.'.repeat(n) + 'c']: 2 });
      return fastestRun(() => flattenJson(text));
    };
    expect(growthOverSixteenfold(time, 4000)).toBeLessThan(GROWTH_LIMIT);
  }, 120_000);

  test('reads a top-level array, as jsonlite writes a data frame, without a dot before its keys', () => {
    expect(flat('[{"a": 1}]')).toEqual({ a: '1' });
    expect(flat('[{"a": 1}, {"a": 2}]')).toEqual({ '0.a': '1', '1.a': '2' });
  });

  test('stops at a nesting too deep to read, with an error', () => {
    expect(flattenJson('['.repeat(300) + '1' + ']'.repeat(300))).toEqual({ error: 'Nested more than 256 deep at line 1' });
  });

  test('reads nested one-element arrays in linear time', () => {
    const time = (n: number) => {
      const depth = Math.min(n, 250);
      const text = '{' + Array.from({ length: Math.ceil(n / depth) }, (_, i) => '"k' + i + '": ' + '['.repeat(depth) + i + ']'.repeat(depth)).join(',') + '}';
      return fastestRun(() => flattenJson(text));
    };
    expect(growthOverSixteenfold(time, 2000)).toBeLessThan(GROWTH_LIMIT);
  }, 120_000);

  test('reports the line of an error', () => {
    expect(flattenJson('{\n"a": 1,\n"b" 2}')).toEqual({ error: 'Expected : at line 3' });
  });

  test('reads many arrays in linear time', () => {
    expect(Object.keys(flat('{"a": [1], "b": [2]}'))).toHaveLength(2);
    const time = (n: number) => {
      const text = '{' + Array.from({ length: n }, (_, i) => '"k' + i + '": [[' + i + ']]').join(',') + '}';
      return fastestRun(() => flattenJson(text));
    };
    expect(growthOverSixteenfold(time, 500)).toBeLessThan(GROWTH_LIMIT);
  }, 120_000);
});

describe('valueFilesOf', () => {
  test('reads options in linear time', () => {
    const time = (n: number) => {
      const markdown = '---\nvalues: x.json prefix=m ' + 'a'.repeat(n) + '\n---\n';
      return fastestRun(() => valueFilesOf(markdown));
    };
    expect(growthOverSixteenfold(time, 4000)).toBeLessThan(GROWTH_LIMIT);
  }, 120_000);

  test.each([
    ['values: results/v.json', [{ path: 'results/v.json', line: 1 }]],
    ['values: "my results/v.json"', [{ path: 'my results/v.json', line: 1 }]],
    ['values: "my prefix=data.json"', [{ path: 'my prefix=data.json', line: 1 }]],
    ['values:\n  - "my prefix=data.json"', [{ path: 'my prefix=data.json', line: 2 }]],
    ['values:\n  - a.json\n  - b.json prefix=m2', [{ path: 'a.json', line: 2 }, { path: 'b.json', prefix: 'm2', line: 3 }]],
    ['values: [a.json, b.json]', [{ path: 'a.json', line: 1 }, { path: 'b.json', line: 1 }]],
    ["values: 'O''Brien.json'", [{ path: "O'Brien.json", line: 1 }]],
    ['values: "C:\\\\data\\\\v.json"', [{ path: 'C:\\data\\v.json', line: 1 }]],
    ['values: "a\\"b.json"', [{ path: 'a"b.json', line: 1 }]],
    ['values:\n  - "C:\\\\d\\\\v.json" prefix=m', [{ path: 'C:\\d\\v.json', prefix: 'm', line: 2 }]],
    ['values: "v.json" # prefix=old', [{ path: 'v.json', line: 1 }]],
    ['values: v.json # prefix=old', [{ path: 'v.json', line: 1 }]],
    ['values: ["my prefix=data.json", "a, b].json" prefix=m, c.json]', [{ path: 'my prefix=data.json', line: 1 }, { path: 'a, b].json', prefix: 'm', line: 1 }, { path: 'c.json', line: 1 }]],
    ['title: x', []],
  ])('reads %s', (yaml, files) => {
    expect(valueFilesOf('---\n' + yaml + '\n---\n\nText\n')).toEqual(files);
  });
});

describe('readValues', () => {
  test('prefixes a file\'s keys and keeps the first of a duplicate, with a warning', () => {
    const resolver = memoryResolver({ '/paper/m1.json': '{"age": 1.2}', '/paper/m2.json': '{"age": 1.3}', '/paper/v.json': '{"m1": {"age": 1.2}}' });
    const set = readValues('---\nvalues:\n  - m1.json prefix=m1\n  - m2.json prefix=m2\n  - v.json\n---\n', DOC, resolver);
    expect(Object.fromEntries([...set.values].map(([k, v]) => [k, v.kind === 'missing' ? null : v.text]))).toEqual({ 'm1.age': '1.2', 'm2.age': '1.3' });
    expect(set.warnings).toEqual(['Value `m1.age` in v.json is already given by /paper/m1.json, which is used.']);
  });

  test('shows the shortcode of a key two files give different values', () => {
    const resolver = memoryResolver({ '/paper/r.json': '{"age": {"estimate": 1.2}, "n": 10}', '/paper/m.csv': 'term,estimate\nage,9\n' });
    const set = readValues('---\nvalues: [r.json, m.csv]\n---\n', DOC, resolver);
    const message = 'Value `age.estimate` is `1.2` in /paper/r.json but `9` in m.csv, so it shows its shortcode. Give one file a prefix=.';
    expect(set.warnings).toEqual([message]);
    expect(shownValue(set, 'age.estimate', {})).toEqual({ warning: message });
    expect(shownValue(set, 'n', {})).toEqual({ text: '10' });
  });

  test('shows the shortcode of a key one file gives twice with different values', () => {
    const set = readValues('---\nvalues: m.csv prefix=m\n---\n', DOC, memoryResolver({ '/paper/m.csv': 'term,estimate\nage,1.005\nage,9\n' }));
    expect(shownValue(set, 'm.age.estimate', {})).toEqual({ warning: 'Value `m.age.estimate` is given twice, at lines 2 and 3, as `1.005` and `9`, so it shows its shortcode.' });
  });

  test('warns of a file it can\'t read or parse', () => {
    const set = readValues('---\nvalues: [gone.json, bad.json, t.txt]\n---\n', DOC, memoryResolver({ '/paper/bad.json': '{', '/paper/t.txt': 'a,b' }));
    expect(set.warnings).toEqual([
      'Values file gone.json couldn\'t be read.',
      'Values file bad.json isn\'t valid JSON: Expected a string at line 1',
      'Values file t.txt isn\'t JSON, YAML, CSV, TSV, Excel (.xlsx), Stata (.dta) or R (.rds), by its extension, so it wasn\'t read.',
    ]);
  });
});

describe('shownValue', () => {
  const set = readValues('---\nvalues: v.json\n---\n', DOC, memoryResolver({ '/paper/v.json': '{"est": 1.2345, "big": 1234.5, "three": 1.234, "eighth": 0.125, "tiny": 1e-5, "negligible": -0.004, "huge": 2.5e3, "s": "1.01-1.50", "n": null}' }));
  test.each([
    ['est', {}, { text: '1.2345' }],
    ['est', { digits: '2' }, { text: '1.23' }],
    ['est', { digits: '0' }, { text: '1' }],
    ['big', { digits: '2' }, { text: '1234.50' }],
    ['three', { digits: '2' }, { text: '1.23' }],
    ['eighth', { digits: '2' }, { text: '0.13' }],
    ['tiny', { digits: '2' }, { text: '0.00', warning: '`1e-5` rounds to 0.00 with 2 digits. Add style=sci, or style=p for a p-value, to show it.' }],
    ['negligible', { digits: '2' }, { text: '0.00', warning: '`-0.004` rounds to 0.00 with 2 digits. Add style=sci, or style=p for a p-value, to show it.' }],
    ['huge', { digits: '1' }, { text: '2500.0' }],
    ['s', { digits: '2' }, { text: '1.01-1.50', warning: '`s` is text, so `digits=2` doesn\'t apply.' }],
    ['n', {}, { warning: 'Value `n` is empty in its file.' }],
    ['nope', {}, {}],
  ])('%s with %p', (key, options, shown) => {
    expect(shownValue(set, key, options as Record<string, string>)).toEqual(shown);
  });
});

describe('valueFieldPayload', () => {
  test('reads the instruction with or without spaces around it', () => {
    const payload = { src: '{{< var x >}}', shown: '1' };
    expect(valueFieldPayload(' ADDIN MANUSCRIPT_VALUE ' + JSON.stringify(payload) + ' ')).toEqual(payload);
    expect(valueFieldPayload('ADDIN MANUSCRIPT_VALUE ' + JSON.stringify(payload))).toEqual(payload);
    expect(valueFieldPayload('ADDIN ZOTERO_ITEM {}')).toBeUndefined();
  });
});

describe('Word round trip', () => {
  const resolver = memoryResolver({ '/paper/values.json': '{"x": 1.2345, "y": "two", "neg": -1.5}' });
  const FRONT = '---\nvalues: values.json\n---\n\n';

  async function exported(body: string) {
    return convertMdToDocx(FRONT + body + '\n', { documentPath: DOC, embedResolver: resolver });
  }

  async function roundTrip(body: string): Promise<string> {
    const { docx } = await exported(body);
    return (await convertDocx(docx)).markdown;
  }

  test.each([
    'Odds rose by {{< var x digits=2 >}} among {{< var y >}}.',
    'A {~~{{< var x >}}~>1.25~~} b.',
    'A {--{{< var x >}}--} and {++{{< var y >}}++}.',
    'Literal \\{{< var x >}} here.',
    '**{{< var x >}}** and [{{< var y >}}](https://e.org).',
    'A note.[^1]\n\n[^1]: In a note, {{< var x >}}.',
    'A missing {{< var nope >}} key.',
    '# Heading {{< var x >}}',
    '- item {{< var x >}}\n- two',
    '> quote {{< var x >}}',
    '| a | b |\n| --- | --- |\n| {{< var x >}} | c |',
    '==hi {{< var x >}}== there',
    '{==hi {{< var x >}}==}{>>c<<}',
    'Two {{< var x >}}{{< var y >}} side by side.',
    'Text{>>comment {{< var x >}}<<} more.',
    'Tab {{< var\tx >}} between.',
    '+---------------+-----------------+\n| {{< var x >}} | abcdefghi | end |\n+---------------+-----------------+',
    'Backslash \\\\{{< var x >}} before.',
    'abc<b>{{< var x >}}</b>def and <i>{{< var y >}}</i>ghi',
    '![My {{< var x >}} image](x.png)',
    '![a](a.png){{< var x >}} after',
    '\\<div>{{< var x >}}\\</div>',
    '\\<div> {{< var x >}} Zz',
    'A \\<span title="{{< var x >}}">ok\\</span>',
    '\\<span title="{{< var x >}}">',
    'A \\<img alt="p \\< {{< var x >}}">',
    'A &lt;b title="{{< var x >}}"&gt;ok&lt;/b&gt;',
    'A note.[^1]\n\n[^1]: A \\<span title="{{< var x >}}">ok\\</span>',
    'A note.[^1]\n\n[^1]: \\<div>{{< var x >}}\\</div>',
  ])('%s', async body => {
    expect(await roundTrip(body)).toBe(FRONT + body + '\n');
  });

  test('Word shows the value, and a missing key\'s shortcode, with a warning', async () => {
    const { docx, warnings } = await exported('{{< var x digits=2 >}} and {{< var nope >}}');
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:t>1.23</w:t>');
    expect(xml).toContain('ADDIN MANUSCRIPT_VALUE {"src":"{{&lt; var x digits=2 &gt;}}","shown":"1.23"}');
    expect(xml).toContain('<w:t>{{&lt; var nope &gt;}}</w:t>');
    expect(warnings).toContain('Value `nope` isn\'t in any file frontmatter `values:` lists, so Word gets its shortcode as text.');
  });

  test('a value whose text a coauthor changed comes back for review, with a warning', async () => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:t>1.23</w:t>', '<w:t>1.25</w:t>'));
    const edited = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const result = await convertDocx(edited);
    expect(result.markdown).toBe(FRONT + 'A {~~{{< var x digits=2 >}}~>1.25~~} b.\n');
    expect(result.warnings).toContain('Value {{< var x digits=2 >}} showed 1.23 but the Word file has 1.25, so import marked the change for review.');
  });

  describe('in captions', () => {
    const TABLE = '| a |\n| --- |\n| 1 |\n\n';
    let sourceDir = '';
    beforeAll(() => {
      sourceDir = mkdtempSync(join(tmpdir(), 'value-captions-'));
      writeFileSync(join(sourceDir, 'a.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    });
    afterAll(() => rmSync(sourceDir, { recursive: true, force: true }));
    const figure = (caption: string, attributes = '') => '![' + caption + '](a.png){#fig-1 width=1 height=1' + attributes + '}';

    async function captioned(body: string, front = FRONT) {
      return convertMdToDocx(front + body + '\n', { documentPath: DOC, embedResolver: resolver, sourceDir });
    }

    /** `docx` with its body's XML changed by `edit`, which must change it */
    async function edited(docx: Uint8Array, edit: (xml: string) => string): Promise<Uint8Array> {
      const JSZip = (await import('jszip')).default;
      const zip = await JSZip.loadAsync(docx);
      const xml = await zip.file('word/document.xml')!.async('string');
      expect(edit(xml)).not.toBe(xml);
      zip.file('word/document.xml', edit(xml));
      return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    }

    const RESULT = '<w:r><w:t>1.23</w:t></w:r>';
    const BY = ' w:id="901" w:author="Ann" w:date="2026-01-02T03:04:05Z">';
    const inserted = (text: string) => '<w:ins' + BY + '<w:r><w:t>' + text + '</w:t></w:r></w:ins>';
    const deleted = (text: string) => '<w:del' + BY + '<w:r><w:delText>' + text + '</w:delText></w:r></w:del>';

    test.each([
      '**Title.** N {{< var x digits=2 >}} of {{< var y >}}.',
      '{{< var x >}}',
      '{{< var x >}}{{< var y >}}',
      '{{< var y >}} first, last {{< var x >}}',
      '**Bold {{< var x >}} title.** *{{< var y >}}* ==hi {{< var x >}}==',
      'A [link {{< var x >}}](https://e.org) and $x^2$ {{< var y >}}',
      'A missing {{< var nope >}} key',
      'Nearly one {{< var "x" >}} and {{< var x digits= >}}',
    ])('%s', async caption => {
      for (const body of [figure(caption), TABLE + ': ' + caption + ' {#tbl-1}', '```mermaid\n%%| label: fig-1\n%%| fig-cap: \'' + caption + '\'\nflowchart LR\n  a --> b\n```']) {
        const { docx, warnings } = await captioned(body);
        expect(warnings.filter(warning => warning.includes('caption'))).toEqual([]);
        const result = await convertDocx(docx);
        expect(result.markdown).toBe(FRONT + body + '\n');
        expect(result.warnings.filter(warning => warning.startsWith('Value'))).toEqual([]);
      }
    });

    test('beside brackets and a backslash, which a figure\'s label escapes', async () => {
      const body = figure('Brackets \\[{{< var x >}}\\] and \\\\ {{< var y >}}');
      expect((await convertDocx((await captioned(body)).docx)).markdown).toBe(FRONT + body + '\n');
    });

    test('Word gets each as a field, which --check reads', async () => {
      const { docx } = await captioned(figure('A {{< var x digits=2 >}}') + '\n\n' + TABLE + ': B {{< var y >}} {#tbl-1}');
      expect(await valueFieldsOfDocx(docx)).toEqual([{ src: '{{< var x digits=2 >}}', shown: '1.23' }, { src: '{{< var y >}}', shown: 'two' }]);
    });

    test.each([
      ['untracked', '<w:r><w:t>1.25</w:t></w:r>', '{~~{{< var x digits=2 >}}~>1.25~~}', true],
      ['tracked', deleted('1.23') + inserted('1.25'), '{~~{{< var x digits=2 >}}~>1.25~~}', false],
      ['a digit tracked', '<w:r><w:t>1.2</w:t></w:r>' + deleted('3') + inserted('5'), '{~~{{< var x digits=2 >}}~>1.25~~}', false],
      ['to text with Markdown in it', '<w:r><w:t>[1]\\ *2*</w:t></w:r>', null, true],
      ['deleted, untracked', '', '{--{{< var x digits=2 >}}--}', true],
      ['deleted, tracked', deleted('1.23'), '{--{{< var x digits=2 >}}--}', false],
    ])('a changed one comes back for review: %s', async (_name, result, change, warns) => {
      for (const at of [(value: string) => 'Before ' + value + ' after', (value: string) => value + ' after', (value: string) => value]) {
        for (const written of [(caption: string) => figure(caption), (caption: string) => TABLE + ': ' + caption + ' {#tbl-1}']) {
          const { docx } = await captioned('See text.\n\n' + written(at('{{< var x digits=2 >}}')));
          const back = await convertDocx(await edited(docx, xml => xml.replace(RESULT, result)));
          if (change !== null) {
            expect(back.markdown).toBe(FRONT + 'See text.\n\n' + written(at(change)) + '\n');
          } else {
            // Escaped, in a figure's label or a table's line, so its label stays
            expect(back.markdown).toMatch(/\{~~\{\{< var x digits=2 >\}\}~>\\?\[1\\?\]\\{1,2} \\\*2\\\*~~\}.*\{#(?:fig|tbl)-1/);
          }
          expect(back.warnings.filter(warning => warning.startsWith('Value'))).toHaveLength(warns ? 1 : 0);
        }
      }
    });

    test('a changed one in a diagram\'s caption goes in its fence, quoted', async () => {
      const fence = (value: string) => '```mermaid\n%%| label: fig-1\n%%| fig-cap: \'A ' + value + ' b\'\nflowchart LR\n  a --> b\n```';
      const { docx } = await captioned(fence('{{< var x digits=2 >}}'));
      const back = await convertDocx(await edited(docx, xml => xml.replace(RESULT, '<w:r><w:t>it\'s</w:t></w:r>')));
      expect(back.markdown).toBe(FRONT + fence('{~~{{< var x digits=2 >}}~>it\'\'s~~}') + '\n');
    });

    test('a field deleted whole, tracked, comes back deleted', async () => {
      const { docx } = await captioned(figure('A {{< var x digits=2 >}} b'));
      const field = /<w:r><w:fldChar w:fldCharType="begin"\/><\/w:r><w:r><w:instrText xml:space="preserve"> ADDIN MANUSCRIPT_VALUE.*?<w:fldChar w:fldCharType="end"\/><\/w:r>/;
      const back = await convertDocx(await edited(docx, xml => xml.replace(field, run => '<w:del' + BY + run.replaceAll('w:instrText', 'w:delInstrText').replaceAll('w:t>', 'w:delText>') + '</w:del>')));
      expect(back.markdown).toBe(FRONT + figure('A {--{{< var x digits=2 >}}--} b') + '\n');
      const retyped = await convertDocx(await edited(docx, xml => xml.replace(field, run => '<w:del' + BY + run.replaceAll('w:instrText', 'w:delInstrText').replaceAll('w:t>', 'w:delText>') + '</w:del>' + inserted('1.') + inserted('25'))));
      expect(retyped.markdown).toBe(FRONT + figure('A {~~{{< var x digits=2 >}}~>1.25~~} b') + '\n');
    });

    test('a comment on a caption leaves it a paragraph, with a warning of the number in the alt text', async () => {
      const { docx } = await captioned(figure('N is {{< var x digits=2 >}}') + '\n\nText {{< var y >}}.');
      const back = await convertDocx(await edited(docx, xml => xml.replace(/(<w:r><w:t[^>]*>N is )/, '<w:commentRangeStart w:id="0"/>$1')));
      expect(back.markdown).toContain('Figure 1: N is {{< var x digits=2 >}}');
      expect(back.markdown).toContain('![N is 1.23](a.png)');
      expect(back.warnings).toContain('The alt text of a.png has its caption\'s numbers as text, which won\'t follow the values files: 1.23 for {{< var x digits=2 >}}. Import kept the caption as a paragraph.');
      // Not of a picture beside a paragraph that's no caption
      const { docx: plain } = await captioned('![two](a.png){width=1 height=1}\n\nGroup {{< var y >}}');
      expect((await convertDocx(plain)).warnings).toEqual([]);
    });

    test('a caption whose words a coauthor changed, untracked, keeps the old alt text, with a warning', async () => {
      const { docx } = await captioned(figure('Teh rate is {{< var x digits=2 >}}'));
      const back = await convertDocx(await edited(docx, xml => xml.replace('>Teh rate is </w:t>', '>The rate is </w:t>')));
      expect(back.markdown).toBe(FRONT + figure('The rate is {{< var x digits=2 >}}', ' fig-alt="Teh rate is 1.23"') + '\n');
      expect(back.warnings).toContain('The fig-alt of {#fig-1} has its caption\'s numbers as text, which won\'t follow the values files: 1.23 for {{< var x digits=2 >}}. Without a fig-alt, the alt text is the caption\'s.');
      // Not a description of its own
      const own = await captioned(figure('The rate is {{< var x digits=2 >}}', ' fig-alt="A line climbs from 0 to 1.23 over ten years"'));
      expect((await convertDocx(own.docx)).warnings).toEqual([]);
    });

    test('a field a coauthor pasted in, tracked, adds no fig-alt', async () => {
      const field = /<w:r><w:fldChar w:fldCharType="begin"\/><\/w:r><w:r><w:instrText xml:space="preserve"> ADDIN MANUSCRIPT_VALUE.*?<w:fldChar w:fldCharType="end"\/><\/w:r>/;
      const { docx } = await captioned(figure('A {{< var x digits=2 >}} b'));
      let pasted = '';
      const twice = await convertDocx(await edited(docx, xml => xml.replace(field, run => run + (pasted = '<w:ins' + BY + run + '</w:ins>'))));
      expect(twice.markdown).toBe(FRONT + figure('A {{< var x digits=2 >}}{++{{< var x digits=2 >}}++} b') + '\n');
      const { docx: plain } = await captioned(figure('Plain *b*'));
      const once = await convertDocx(await edited(plain, xml => xml.replace(/(<w:r>(?:(?!<w:r>).)*Plain <\/w:t><\/w:r>)/, run => run + pasted)));
      expect(once.markdown).toContain(figure('Plain {++{{< var x digits=2 >}}++}*b*'));
    });

    test('a tracked change to other text leaves the captions as text, with their shortcodes', async () => {
      const { docx } = await captioned(figure('A {{< var x digits=2 >}} b'));
      const back = await convertDocx(await edited(docx, xml => xml.replace('> b</w:t></w:r>', '> b</w:t></w:r>' + inserted('c'))));
      expect(back.markdown).toContain('Figure 1: A {{< var x digits=2 >}} b{++c++}');
      expect(back.markdown).not.toContain('{#fig-1');
    });

    test('alt text of its own comes back with a changed value, and the caption\'s isn\'t added', async () => {
      const body = figure('A {{< var x digits=2 >}}', ' fig-alt="Mine"');
      const { docx } = await captioned(body);
      const change = (xml: string) => xml.replace(RESULT, '<w:r><w:t>1.25</w:t></w:r>');
      expect((await convertDocx(await edited(docx, change))).markdown).toBe(FRONT + body.replace('{{< var x digits=2 >}}', '{~~{{< var x digits=2 >}}~>1.25~~}') + '\n');
    });

    test('the alt text a caption gives shows its values, and fig-alt\'s own shortcode stays', async () => {
      const descr = async (docx: Uint8Array) => {
        const JSZip = (await import('jszip')).default;
        return / descr="([^"]*)"/.exec(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'))![1];
      };
      for (const [caption, alt] of [
        ['**A** {{< var x digits=2 >}} of {{< var y >}}', 'A 1.23 of two'],
        ['N {{< var x digits=2 >}} [@nokey].', 'N 1.23.'],
        ['A {{< var nope >}}', 'A {{&lt; var nope &gt;}}'],
      ]) {
        const { docx } = await captioned(figure(caption));
        expect(await descr(docx)).toBe(alt);
        expect((await convertDocx(docx)).markdown).toStartWith(FRONT + figure(caption) + '\n');
      }
      const own = figure('A {{< var x digits=2 >}}', ' fig-alt="B &#123;&#123;< var x >&#125;&#125;"');
      const { docx } = await captioned(own);
      expect(await descr(docx)).toBe('B {{&lt; var x &gt;}}');
      expect((await convertDocx(docx)).markdown).toBe(FRONT + own + '\n');
    });

    test('one after an empty title-delim keeps its minus sign', async () => {
      const front = '---\nvalues: values.json\ncrossref:\n  title-delim: ""\n---\n\n';
      const body = TABLE + ': {{< var neg >}} a {#tbl-1}';
      const { docx } = await captioned(body, front);
      expect((await convertDocx(docx)).markdown).toBe(front + body + '\n');
    });

    test('one in a tracked change in a caption still goes to Word as Markdown, with a warning', async () => {
      const { docx, warnings } = await captioned(figure('A {~~{{< var x >}}~>1.25~~} b'));
      expect(await valueFieldsOfDocx(docx)).toEqual([]);
      expect(warnings.some(warning => warning.includes('{#fig-1} has a cross-reference, a note, a comment, a tracked change'))).toBe(true);
    });
  });

  test('the block list of files, with a prefix, comes back from Word as written', async () => {
    const front = '---\nvalues:\n  - values.json prefix=m1\n---\n\n';
    const { docx } = await convertMdToDocx(front + 'A {{< var m1.x >}}.\n', { documentPath: DOC, embedResolver: resolver });
    expect((await convertDocx(docx)).markdown).toBe(front + 'A {{< var m1.x >}}.\n');
  });

  test('a value whose text a coauthor deleted without track changes comes back deleted, with a warning', async () => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:r><w:t>1.23</w:t></w:r>', ''));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).toBe(FRONT + 'A {--{{< var x digits=2 >}}--} b.\n');
    expect(result.warnings).toContain('Value {{< var x digits=2 >}} showed 1.23 but the Word file has nothing, so import marked the change for review.');
  });

  test.each(['v =={{< var x >}}== w', 'v {{< var x >}} w'])('a value in a table import writes as HTML comes back as its number, as an HTML cell holds no value: %s', async cell => {
    const { docx } = await exported('| a | b |\n| --- | --- |\n| ' + cell + ' | c |\n| d | e |');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    let xml = await zip.file('word/document.xml')!.async('string');
    // Merge the last column's two body cells, which only an HTML table holds
    const cells = [...xml.matchAll(/<w:tcPr>/g)].map(m => m.index!);
    xml = xml.slice(0, cells[5]) + '<w:tcPr><w:vMerge/>' + xml.slice(cells[5] + 8);
    xml = xml.slice(0, cells[3]) + '<w:tcPr><w:vMerge w:val="restart"/>' + xml.slice(cells[3] + 8);
    zip.file('word/document.xml', xml);
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))).markdown;
    expect(markdown).toContain('<table>');
    const number = cell.replace('{{< var x >}}', '1.2345');
    expect(markdown).toContain(number);
    expect(markdown).not.toMatch(/[\uE200-\uE2FF]/);
    // Each value its own number, though another of the same shortcode showed another
    zip.file('word/document.xml', xml.replace('</w:body>', '').replace(/<w:sectPr[\s\S]*$/, '') + '<w:p><w:r><w:t xml:space="preserve">Later </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ADDIN MANUSCRIPT_VALUE {"src":"{{&lt; var x &gt;}}","shown":"9.9999"} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>9.9999</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' + xml.slice(xml.indexOf('<w:sectPr')));
    const both = (await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))).markdown;
    expect(both).toContain(number);
    expect(both).toContain('Later {{< var x >}}');
    // And stays so through the next trip
    const again = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver });
    expect((await convertDocx(again.docx)).markdown).toContain(number);
  });

  test('a document\'s own private-use text in braces after an image stays escaped', async () => {
    const body = 'A ![a](missing.png)\\{\uE241} after.';
    expect(await roundTrip(body)).toBe(FRONT + body + '\n');
  });

  test.each([
    'A {{< var x >}} ![{}](missing.png) after.',
    'A {{< var x >}} b{>>Own {} note<<}.',
    'A {{< var x >}} b.\n\n```mermaid\nflowchart LR\n  A["{}"] --> B\n```',
    'A {{< var x >}} b.\n\n```{}\ncode\n```',
    'Own {} text and {{< var x >}}.',
  ])('a document\'s own private-use text stays as it is, beside a value: %s', async body => {
    expect(await roundTrip(body)).toBe(FRONT + body + '\n');
  });

  test('a custom property and a link target with a shortcode\'s private-use encoding stay as they are', async () => {
    const encoded = '{}';
    const { docx } = await exported('A {{< var x >}} [link](https://e.org/hello).\n\n```r\ncode\n```');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const custom = await zip.file('docProps/custom.xml')!.async('string');
    zip.file('docProps/custom.xml', custom.replace('"r"', '"' + encoded + '"'));
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    zip.file('word/_rels/document.xml.rels', rels.replace('hello', encodeURIComponent(encoded)));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).toContain('A {{< var x >}} [link](');
    expect(result.markdown).toContain('```' + encoded);
    expect(result.markdown.match(/\{\{</g)).toHaveLength(1);
  });

  test('a citation\'s locator beside a value keeps its < as written, trip after trip', async () => {
    const first = await roundTrip('A [@a, p < 3] {{< var x >}}');
    expect(first).toContain('A [@a, p < 3] {{< var x >}}');
    const { docx } = await convertMdToDocx(first, { documentPath: DOC, embedResolver: resolver });
    expect((await convertDocx(docx)).markdown).toBe(first);
  });

  test('a value Word hides comes back as nothing, not as a deletion', async () => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    // Each of the field's runs hidden
    const start = xml.indexOf('<w:r><w:fldChar w:fldCharType="begin"/>');
    const end = xml.indexOf('<w:fldChar w:fldCharType="end"/></w:r>') + '<w:fldChar w:fldCharType="end"/></w:r>'.length;
    zip.file('word/document.xml', xml.slice(0, start) + xml.slice(start, end).replace(/<w:r>/g, '<w:r><w:rPr><w:vanish/></w:rPr>') + xml.slice(end));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).not.toContain('{--');
    expect(result.markdown).not.toContain('{{<');
    expect(result.markdown).not.toContain('1.23');
    expect(result.markdown).toContain('A ');
    expect(result.markdown).toContain(' b.');
    expect(result.warnings.some(w => w.includes('marked the change'))).toBe(false);
  });

  test('a value with a lone surrogate or a character XML can\'t hold comes back unchanged', async () => {
    const odd = memoryResolver({ '/paper/values.json': '{"s": "a\\ud800b", "c": "c\\u0007d", "t": "e\\udc00"}' });
    expect(shownValue(readValues(FRONT, DOC, odd), 's', {}).text).toBe('a�b');
    expect(shownValue(readValues(FRONT, DOC, odd), 'c', {}).text).toBe('cd');
    // Two lone surrogates a control character keeps apart stay two
    const split = memoryResolver({ '/paper/values.json': '{"j": "\\ud83d\\u0007\\ude00"}' });
    expect(shownValue(readValues(FRONT, DOC, split), 'j', {}).text).toBe('\uFFFD\uFFFD');
    const markdown = FRONT + 'A {{< var s >}}, {{< var c >}} and {{< var t >}}.\n';
    const { docx } = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: odd });
    const result = await convertDocx(docx);
    expect(result.markdown).toBe(markdown);
  });

  test.each(['{{< var s >}}', 'A\n\n{{< var s >}}\n\nB', '**{{< var s >}}**'])('a value of spaces alone in its paragraph comes back: %p', async body => {
    const spaces = memoryResolver({ '/paper/values.json': '{"s": "   "}' });
    const markdown = FRONT + body + '\n';
    const { docx } = await convertMdToDocx(markdown, { documentPath: DOC, embedResolver: spaces });
    expect((await convertDocx(docx)).markdown).toBe(markdown);
  });

  test('a value whose result alone Word hides comes back as nothing, not as a deletion', async () => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    // The result's runs hidden, the field's characters shown
    const start = xml.indexOf('<w:fldChar w:fldCharType="separate"/></w:r>') + '<w:fldChar w:fldCharType="separate"/></w:r>'.length;
    const end = xml.indexOf('<w:r><w:fldChar w:fldCharType="end"/>');
    const hidden = xml.slice(start, end).replace('<w:r><w:t>', '<w:r><w:rPr><w:vanish/></w:rPr><w:t>');
    expect(hidden).toContain('<w:vanish/>');
    zip.file('word/document.xml', xml.slice(0, start) + hidden + xml.slice(end));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).not.toContain('{--');
    expect(result.markdown).not.toContain('{{<');
    expect(result.markdown).not.toContain('1.23');
    expect(result.markdown).toContain('A ');
    expect(result.markdown).toContain(' b.');
    expect(result.warnings.some(w => w.includes('marked the change'))).toBe(false);
  });

  test('a value field in a code block comes back as its text', async () => {
    const { docx } = await exported('```\ncode\n```');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const field = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ADDIN MANUSCRIPT_VALUE {"src":"{{&lt; var x &gt;}}","shown":"1.23"} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1.23</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
    zip.file('word/document.xml', xml.replace(/<w:r>(<w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr>)?<w:t>code<\/w:t><\/w:r>/, field));
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))).markdown;
    expect(markdown).toContain('1.23');
    expect(markdown).not.toContain('{{<');
  });

  test('a value in a note with a picture comes back as its shortcode', async () => {
    const { mkdtempSync, writeFileSync } = await import('fs');
    const { tmpdir } = await import('os');
    const dir = mkdtempSync(tmpdir() + '/values-note-');
    // A 1x1 PNG
    writeFileSync(dir + '/dot.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    const files: Record<string, string> = { [dir + '/values.json']: '{"x": 1.2345}' };
    const resolver: EmbedResolver = { readFile: path => (path in files ? new TextEncoder().encode(files[path]) : null), resolveRelative: (base, relative) => base.slice(0, base.lastIndexOf('/') + 1) + relative };
    const body = 'A note.[^1]\n\n[^1]: ![dot](dot.png) {{< var x >}}';
    const { docx } = await convertMdToDocx(FRONT + body + '\n', { documentPath: dir + '/paper.md', embedResolver: resolver, sourceDir: dir });
    const result = await convertDocx(docx);
    expect(result.markdown).toContain('{{< var x >}}');
  });

  test('values past the document\'s budget go to Word as their shortcodes, with a warning', async () => {
    const big = memoryResolver({ '/paper/values.json': JSON.stringify({ s: 'v'.repeat(1_048_576), x: 1 }) });
    // A small value after the budget's spent goes as text too
    const { docx, warnings } = await convertMdToDocx(FRONT + Array(40).fill('{{< var s >}}').join(' ') + ' {{< var x >}}\n', { documentPath: DOC, embedResolver: big });
    expect(warnings).toContain('Values in this document write more than 64 MB of text, so Word gets the rest as their shortcodes.');
    const JSZip = (await import('jszip')).default;
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.split('ADDIN MANUSCRIPT_VALUE').length - 1).toBeLessThan(40);
    expect(xml).not.toContain('var x &gt;}}","shown"');
    expect(xml).toContain('{{&lt; var x &gt;}}');
  });

  test('a table with a value keeps its formatting settings where Word put a table before it', async () => {
    const body = 'Intro.\n\n<!-- table-font-size: 9 -->\n| {{< var x >}} | b |\n| --- | --- |\n| {{< var y >}} | c |';
    const { docx } = await exported(body);
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    // A plain table of Word's own before the paragraph
    const table = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>new</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    zip.file('word/document.xml', xml.replace('<w:body>', '<w:body>' + table));
    const markdown = (await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))).markdown;
    expect(markdown).toContain('<!-- table-font-size: 9 -->\n| {{< var x >}} | b |');
  });

  test('a value with a character XML can\'t hold comes back unchanged', async () => {
    const nul = memoryResolver({ '/paper/values.json': '{"s": "a\\u0000b"}' });
    const { docx } = await convertMdToDocx(FRONT + 'A {{< var s >}} b.\n', { documentPath: DOC, embedResolver: nul });
    expect((await convertDocx(docx)).markdown).toBe(FRONT + 'A {{< var s >}} b.\n');
  });

  test('a value with a line end in its text comes back unchanged', async () => {
    const lines = memoryResolver({ '/paper/values.json': '{"s": "a\\nb"}' });
    const { docx } = await convertMdToDocx(FRONT + 'A {{< var s >}} b.\n', { documentPath: DOC, embedResolver: lines });
    expect((await convertDocx(docx)).markdown).toBe(FRONT + 'A {{< var s >}} b.\n');
  });

  test.each([
    ['a digit typed in', '<w:r><w:t>1.23</w:t></w:r><w:ins w:id="902" CREDIT><w:r><w:t>4</w:t></w:r></w:ins>', '1.234'],
    ['a digit taken out', '<w:r><w:t>1.2</w:t></w:r><w:del w:id="901" CREDIT><w:r><w:delText>3</w:delText></w:r></w:del>', '1.2'],
  ])('a value with %s, tracked, comes back as one substitution', async (_name, result, newText) => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:r><w:t>1.23</w:t></w:r>', result.replace('CREDIT', 'w:author="Coauthor" w:date="2026-12-01T00:00:00Z"')));
    const edited = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    expect((await convertDocx(edited)).markdown).toBe(FRONT + 'A {~~{{< var x digits=2 >}}~>' + newText + '~~} b.\n');
  });

  test('a value whose text a coauthor changed in part, with track changes, comes back whole', async () => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const credit = 'w:author="Coauthor" w:date="2026-12-01T00:00:00Z"';
    zip.file('word/document.xml', xml.replace('<w:r><w:t>1.23</w:t></w:r>',
      '<w:r><w:t>1.2</w:t></w:r><w:del w:id="901" ' + credit + '><w:r><w:delText>3</w:delText></w:r></w:del><w:ins w:id="902" ' + credit + '><w:r><w:t>5</w:t></w:r></w:ins>'));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(result.markdown).toBe(FRONT + 'A {~~{{< var x digits=2 >}}~>1.25~~} b.\n');
  });

  test('a value two coauthors changed, with track changes, keeps its text and each one\'s change', async () => {
    const { docx } = await exported('A {{< var x digits=2 >}} b.');
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const alice = 'w:author="Alice" w:date="2026-12-01T00:00:00Z"';
    const bob = 'w:author="Bob" w:date="2026-12-02T00:00:00Z"';
    zip.file('word/document.xml', xml.replace('<w:r><w:t>1.23</w:t></w:r>',
      '<w:r><w:t>1.2</w:t></w:r><w:del w:id="901" ' + alice + '><w:r><w:delText>3</w:delText></w:r></w:del><w:ins w:id="902" ' + alice + '><w:r><w:t>5</w:t></w:r></w:ins><w:ins w:id="903" ' + bob + '><w:r><w:t>6</w:t></w:r></w:ins>'));
    const result = await convertDocx(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), 'authorYearTitle', { trackedChangeAttribution: true });
    expect(result.markdown).not.toContain('{{<');
    expect(result.markdown).toContain('Alice');
    expect(result.markdown).toContain('Bob');
    expect(result.warnings.some(w => w.includes('more than one revision'))).toBe(true);
  });
});

describe('preview', () => {
  const resolver = memoryResolver({ '/paper/values.json': '{"x": 1.2345, "y": "two", "neg": -1.5}' });
  const FRONT = '---\nvalues: values.json\n---\n\n';

  async function render(body: string, markup?: 'all' | 'simple' | 'none' | 'original'): Promise<string> {
    const { createMarkdownItWithPlugin } = await import('./test-helpers');
    const md = createMarkdownItWithPlugin('github');
    md.manuscriptEmbedResolver = resolver;
    if (markup) md.manuscriptPreviewMarkup = markup;
    return md.render(FRONT + body + '\n', { currentDocument: DOC });
  }

  test('shows the value Word shows, with its key and file on hover', async () => {
    const html = await render('Odds {{< var x digits=2 >}}.');
    expect(html).toContain('<span class="manuscript-markdown-value" title="x — values.json:1">1.23</span>');
    expect(html).not.toContain('{{&lt;');
  });

  test('marks a missing key, showing its shortcode', async () => {
    const html = await render('A {{< var nope >}}.');
    expect(html).toContain('class="mm-missing-value"');
    expect(html).toContain('{{&lt; var nope &gt;}}');
  });

  test.each(['all', 'simple', 'none', 'original'] as const)('shows a value in a change in markup %s', async markup => {
    const html = await render('A {~~{{< var y >}}~>three~~} b.', markup);
    if (markup === 'all' || markup === 'original') expect(html).toContain('>two</span>');
    else expect(html).not.toContain('>two</span>');
    expect(html).not.toContain('{{&lt;');
  });

  test('shows the value where the host parses and renders with different environments', async () => {
    const { createMarkdownItWithPlugin } = await import('./test-helpers');
    const md = createMarkdownItWithPlugin('github');
    md.manuscriptEmbedResolver = resolver;
    const tokens = md.parse(FRONT + 'Odds {{< var x digits=2 >}}.\n', { currentDocument: DOC });
    expect(md.renderer.render(tokens, md.options, {})).toContain('>1.23</span>');
  });

  test('keeps a shortcode in an image\'s alt text as written, as Word does', async () => {
    expect(await render('![My {{< var x >}} image](x.png)')).toContain('alt="My {{&lt; var x &gt;}} image"');
  });

  test('leaves an escaped shortcode as text', async () => {
    const html = await render('Literal \\{{< var x >}}.');
    expect(html).toContain('Literal {{&lt; var x &gt;}}.');
    expect(html).not.toContain('manuscript-markdown-value');
  });
});
