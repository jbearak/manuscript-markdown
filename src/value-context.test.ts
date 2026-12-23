import { describe, expect, test } from 'bun:test';
import { changedSentences } from './value-context';
import { readValues, resolveValue } from './values';
import { valueSpanAt } from './inline-syntax';

const resolver = {
  resolveRelative: (_: string, relative: string) => '/paper/' + relative,
  readFile: (path: string) => path === '/paper/v.json' ? new TextEncoder().encode('{"a": 0.5, "b": 1.45, "same": 7, "end": "x. Y", "p": ">0.9"}') : null,
};
const set = readValues('---\nvalues: v.json\n---\n', '/paper/p.md', resolver);
const A = '{{< var a >}}', B = '{{< var b >}}', SAME = '{{< var same >}}', P = '{{< var p >}}';
const stale = [A, B, P, '{{< var gone >}}'].map(src => ({ src, shown: '9', now: resolveValue(set, valueSpanAt(src, 0)!.key, {}).text }));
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

  test('goes past the period of an abbreviation of capitals, in emphasis or in brackets', () => {
    for (const text of ['In Washington, D.C. the rate that the U.N. Population Division gives is ' + A + '.', 'Calls after 5 p.m. CET rose to ' + A + '.', 'What Smith *et al.* 2020 report is ' + A + '.', 'The rate (in the U.S.) 2020 is ' + A + '.', 'As **Fig. 2** and *Sec.* 4 show, it is ' + A + '.', 'The "Dr. Smith" rate of J.S. Mill, Ph.D. Student, is ' + A + '.', 'It fell to an avg. ' + A + '.', 'Per Supp. Table 2 and Sect. 3, incl. 60 at Mt. Sinai, it is ' + A + '.', 'To "Do you want more?" ' + A + ' said yes.', 'As Sec. 4 shows, it is ' + A + '.', 'Run `x. Y` for ' + A + '.', 'It {--fell. Then it--} rose to ' + A + '.']) {
      expect(sentences('Before. ' + text + ' After.\n')).toEqual([[A, text.replace(A, '0.5')]]);
    }
  });

  test('leaves out comments, and isn\'t cut by one', () => {
    for (const text of ['The rate rose {>>Jane Doe (2026-12-01 10:00): Right? Check this.<<} to ' + A + ', either way.', 'The rate rose to ' + A + ' {>>Is this right? Check with JB.<<}, either way.', 'The rate rose to {#1}' + A + '{/1}{#1>>one\n\ntwo<<}, either way.', '{>>Right?<<} The rate rose to ' + A + ', either way.']) {
      expect(sentences('Before. ' + text + ' After.\n')).toEqual([[A, 'The rate rose to 0.5, either way.']]);
    }
    expect(sentences('{>>Right?<<} It is ' + A + '. {>>B<<}\n\n`{>>` is code. It is ' + B + '.\n')).toEqual([[A, 'It is 0.5.'], [B, 'It is 1.45.']]);
  });

  test('is told apart from HTML comments, headings, frontmatter and a comment\'s own shortcode', () => {
    expect(sentences('---\ntitle: Methods. Section\n---\nIt rose <!-- Check. Now --> to ' + A + '.[^1] Next.\n\n[^1]: Of ' + B + '.\n')).toEqual([[A, 'It rose to 0.5.[^1]'], [B, 'Of 1.45.']]);
    expect(sentences('Results of ' + B + '\n---\nIt fell to ' + A + '.\n***\nMore.\n')).toEqual([[B, 'Results of 1.45'], [A, 'It fell to 0.5.']]);
    expect(changedSentences({ file: 'p.md', text: 'Text {>>of ' + A + '<<}.\n\n| a |\n|---|\n| ' + A + ' |\n' }, stale, set).sentences.map(({ values, sentence }) => [values[0].offset, sentence])).toEqual([[44, '0.5']]);
    expect(sentences('![Rates to ' + A + '. End.](a(1).png){#fig-b}\n')).toEqual([[A, 'Rates to 0.5.']]);
  });

  test('keeps the > a value starts with, not a quote\'s', () => {
    expect(sentences('It was not (p\n' + P + ') so.\n\n> It was not (p\n> ' + P + ') so.\n')).toEqual([[P, 'It was not (p >0.9) so.'], [P, 'It was not (p >0.9) so.']]);
    expect(sentences('p | N\n--|--\n' + P + ' | 3\n\n> p | N\n> --|--\n> ' + P + ' | 3\n\n' + P + ' is p.\n')).toEqual([[P, '>0.9 | 3'], [P, '>0.9 | 3'], [P, '>0.9 is p.']]);
  });

  test('goes on past a wrapped line that starts as a list item or a caption does', () => {
    expect(sentences('The rate rose sharply (see table\n2) to ' + A + ', either way.\n')).toEqual([[A, 'The rate rose sharply (see table 2) to 0.5, either way.']]);
    expect(sentences('The rate rose from ' + A + ' in\n2019. Then more.\n')).toEqual([[A, 'The rate rose from 0.5 in 2019.']]);
    expect(sentences('The ratio was ' + A + '\n: 1 in favor.\n')).toEqual([[A, 'The ratio was 0.5 : 1 in favor.']]);
    expect(sentences('> [!NOTE]\n> It rose to ' + A + '. Good.\n')).toEqual([[A, 'It rose to 0.5.']]);
  });

  test('starts and ends with its block', () => {
    expect(sentences('# Of ' + A + '\nText ' + B + '\n\n- one ' + A + '\n- two\n  more ' + B + '\n1. three\n\n> quoted\n> text ' + A + '\n>\n> other\n\n[^1]: Note ' + B + ' kg\n')).toEqual([
      [A, 'Of 0.5'], [B, 'Text 1.45'], [A, 'one 0.5'], [B, 'two more 1.45'], [A, 'quoted text 0.5'], [B, 'Note 1.45 kg'],
    ]);
  });

  test('is found in a file that starts with an empty line', () => {
    expect(sentences('\nIt was ' + A + '\nof ' + B + ' | x.\n')).toEqual([[A, B, 'It was 0.5 of 1.45 | x.']]);
    expect(sentences('\n| Age | N |\n|---|---|\n| Old | ' + A + ' |\n')).toEqual([[A, 'Old | 0.5']]);
  });

  test('is a table\'s row, or a caption\'s sentence', () => {
    expect(sentences('| Age | N |\n|---|---|\n| Old | ' + A + ' |\n| New | ' + SAME + ' |\n\n: Rates. Old is ' + A + '. {#tbl-a}\n')).toEqual([[A, 'Old | 0.5'], [A, 'Old is 0.5.']]);
    expect(sentences('Age | N\n---|---\nOld | ' + A + '\nNew | ' + B + '\n')).toEqual([[A, 'Old | 0.5'], [B, 'New | 1.45']]);
    expect(sentences('+-----+---------------+\n| Old | ' + A + ' |\n+-----+---------------+\n')).toEqual([[A, 'Old | 0.5']]);
    expect(sentences('+------+------------------+\n| Old  | The rate rose to |\n|      | ' + A + ',   |\n|      | either way.      |\n+------+------------------+\n| New  | ' + B + '    |\n+------+------------------+\n: Old is ' + A + '. {#tbl-b}\n'))
      .toEqual([[A, 'Old | The rate rose to 0.5, either way.'], [B, 'New | 1.45'], [A, 'Old is 0.5.']]);
    expect(sentences('> | Age | N |\n> |---|---|\n> | Old | ' + A + ' |\n')).toEqual([[A, 'Old | 0.5']]);
    expect(sentences('![Rates. It fell to ' + A + '. End.](a.png){#fig-a width=20%}\n')).toEqual([[A, 'It fell to 0.5.']]);
  });

  test('keeps a shortcode no file gives now, and leaves out code and values in no text', () => {
    expect(sentences('It is {{< var gone >}} here, `' + A + '`.\n')).toEqual([['{{< var gone >}}', 'It is {{< var gone >}} here, `{{< var a >}}`.']]);
    expect(changedSentences({ file: 'p.md', text: 'It is ' + A + '.\n' }, stale, set).elsewhere.map(({ src }) => src)).toEqual([B, P, '{{< var gone >}}']);
  });
});
