import { describe, expect, test } from 'bun:test';
import { valueNearMissAt } from './inline-syntax';
import { readValues, shownValue } from './values';
import { convertMdToDocx, ValueStrictError } from './md-to-docx';

const DOC = '/paper/paper.md';
function resolver(files: Record<string, string>) {
  return {
    resolveRelative: (_: string, relative: string) => '/paper/' + relative,
    readFile: (file: string) => (file in files ? new TextEncoder().encode(files[file]) : null),
  };
}
const read = (name: string, text: string, frontmatter = '') => readValues('---\nvalues: ' + name + '\n' + frontmatter + '---\n', DOC, resolver({ ['/paper/' + name]: text }));

describe('an unfinished shortcode', () => {
  test.each([
    ['{{< var wt.estimate >}', '{{< var wt.estimate >}}'],
    ['{{< var wt.estimate >', '{{< var wt.estimate >}}'],
    ['{{< var n digits=2', '{{< var n digits=2 >}}'],
    ['{{< cell B2 }}', '{{< cell B2 >}}'],
  ])('%s says it isn\'t closed, with the fix', (src: string, fix: string) => {
    expect(valueNearMissAt(src + '\nNext.', 0)).toEqual({ end: src.length, message: 'It isn\'t read as a value: it isn\'t closed with `>}}`.', fix });
  });

  test('is not other text with {{< in it, nor a tracked change inside one', () => {
    expect(valueNearMissAt('{{< note this', 0)).toBeUndefined();
    expect(valueNearMissAt('{{< var', 0)).toBeUndefined();
    expect(valueNearMissAt('{{< var a {++x++} >}}', 0)).toBeUndefined();
  });

  test('stops a strict export', async () => {
    const markdown = '---\nvalues: n.json\n---\n\nN {{< var n >} people.\n';
    await expect(convertMdToDocx(markdown, { documentPath: DOC, embedResolver: resolver({ '/paper/n.json': '{"n": 12}' }), strictValues: true })).rejects.toThrow(ValueStrictError);
  });
});

describe('digits= on a journal format', () => {
  const TIDY = JSON.stringify([
    { term: 'hp', estimate: -0.03177, 'conf.low': -0.05024, 'conf.high': -0.01331, 'p.value': 0.00145 },
    { term: 'tiny', estimate: 0.0012, 'conf.low': 0.0004, 'conf.high': 0.0020, 'p.value': 0.04 },
  ]);
  test('sets the estimate\'s and bounds\' digits, as sig= does, and leaves the p-value\'s style', () => {
    const set = read('m.json', TIDY);
    expect(shownValue(set, 'hp', { format: 'nejm', digits: '3' })).toEqual({ text: '-0.032 (95% CI, -0.050 to -0.013); P=0.001' });
    expect(shownValue(set, 'tiny', { format: 'apa', digits: '4' })).toEqual({ text: '0.0012, 95% CI [0.0004, 0.0020], p = .040' });
    expect(shownValue(set, 'tiny', { format: 'apa-ci', sig: '2' })).toEqual({ text: '0.0012, 95% CI [0.00040, 0.0020]' });
    expect(shownValue(set, 'hp', { format: 'apa' })).toEqual({ text: '-0.03, 95% CI [-0.05, -0.01], p = .001' });
  });

  test('doesn\'t set a template\'s own digits, which win', () => {
    const set = read('m.json', TIDY, 'value-format-mine: "{est:2} [{lo:2}, {hi:2}]"\n');
    expect(shownValue(set, 'hp', { format: 'mine', digits: '4' })).toEqual({ text: '-0.03 [-0.05, -0.01]' });
  });
});
