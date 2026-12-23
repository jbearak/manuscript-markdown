import { describe, expect, test } from 'bun:test';
import { changedSentences } from './value-context';
import { readValues, resolveValue } from './values';
import { valueSpanAt } from './inline-syntax';

const resolver = {
  resolveRelative: (_: string, relative: string) => '/paper/' + relative,
  readFile: (path: string) => path === '/paper/v.json' ? new TextEncoder().encode('{"a": 0.5, "b": 1.45, "same": 7, "end": "x. Y"}') : null,
};
const set = readValues('---\nvalues: v.json\n---\n', '/paper/p.md', resolver);
const A = '{{< var a >}}', B = '{{< var b >}}', SAME = '{{< var same >}}';
const stale = [A, B, '{{< var gone >}}'].map(src => ({ src, shown: '9', now: resolveValue(set, valueSpanAt(src, 0)!.key, {}).text }));
/** Each sentence of `text` with a changed value, after its values' offsets' lines and shortcodes */
const sentences = (text: string) => changedSentences({ file: 'p.md', text }, stale, set).sentences.map(({ values, sentence }) => [...values.map(({ value }) => value.src), sentence]);

describe('the sentence around a changed value', () => {
  test('is its own, with every new number, and no other', () => {
    expect(sentences('First. It rose from ' + A + ' to\n' + B + ', either way. Then ' + SAME + '.\nIt was ' + B + '. End.\n')).toEqual([
      [A, B, 'It rose from 0.5 to 1.45, either way.'],
      [B, 'It was 1.45.'],
    ]);
    // One used twice in it is listed once
    expect(sentences('From ' + A + ' to ' + A + ' of ' + SAME + '.\n')).toEqual([[A, 'From 0.5 to 0.5 of 7.']]);
  });

  test('doesn\'t end at an abbreviation, an initial, a citation\'s page, a decimal or a value\'s own text', () => {
    for (const text of ['See Fig. 2 and Dr. J. Smith vs. B (Lee et al. 2020), ' + A + '.', 'As in [@lee2020, p. 7. Also] it is ' + A + '.', 'Of 3.5 g, {{< var end >}} and ' + A + '.']) {
      expect(sentences('Before. ' + text + ' After.\n')).toEqual([[A, text.replace(A, '0.5').replace('{{< var end >}}', 'x. Y')]]);
    }
    expect(sentences('Was it "' + A + '?" Yes.\n')).toEqual([[A, 'Was it "0.5?"']]);
  });

  test('starts and ends with its block', () => {
    expect(sentences('# Of ' + A + '\nText ' + B + '\n\n- one ' + A + '\n- two\n  more ' + B + '\n1. three\n\n> quoted\n> text ' + A + '\n>\n> other\n\n[^1]: Note ' + B + ' kg\n')).toEqual([
      [A, 'Of 0.5'], [B, 'Text 1.45'], [A, 'one 0.5'], [B, 'two more 1.45'], [A, 'quoted text 0.5'], [B, 'Note 1.45 kg'],
    ]);
  });

  test('is found in a file that starts with an empty line', () => {
    expect(sentences('\nIt was ' + A + '\nof ' + B + ' | x.\n')).toEqual([[A, B, 'It was 0.5 of 1.45 | x.']]);
    expect(sentences('\n| Old | ' + A + ' |\n')).toEqual([[A, 'Old | 0.5']]);
  });

  test('is a table\'s row, or a caption\'s sentence', () => {
    expect(sentences('| Age | N |\n|---|---|\n| Old | ' + A + ' |\n| New | ' + SAME + ' |\n\n: Rates. Old is ' + A + '. {#tbl-a}\n')).toEqual([[A, 'Old | 0.5'], [A, 'Old is 0.5.']]);
    expect(sentences('Age | N\n---|---\nOld | ' + A + '\nNew | ' + B + '\n')).toEqual([[A, 'Old | 0.5'], [B, 'New | 1.45']]);
    expect(sentences('+-----+---------------+\n| Old | ' + A + ' |\n+-----+---------------+\n')).toEqual([[A, 'Old | 0.5']]);
    expect(sentences('![Rates. It fell to ' + A + '. End.](a.png){#fig-a width=20%}\n')).toEqual([[A, 'It fell to 0.5.']]);
  });

  test('keeps a shortcode no file gives now, and leaves out code and values in no text', () => {
    expect(sentences('It is {{< var gone >}} here, `' + A + '`.\n')).toEqual([['{{< var gone >}}', 'It is {{< var gone >}} here, `{{< var a >}}`.']]);
    expect(changedSentences({ file: 'p.md', text: 'It is ' + A + '.\n' }, stale, set).elsewhere.map(({ src }) => src)).toEqual([B, '{{< var gone >}}']);
  });
});
