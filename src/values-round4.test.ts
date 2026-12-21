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
