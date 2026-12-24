import { randomBytes } from 'crypto';
import { describe, expect, test } from 'bun:test';
import { cutsOf, fullLength, withoutBase64 } from './image-data';

const data = randomBytes(30_000).toString('base64');

describe('withoutBase64', () => {
  test('leaves out the middle of long data, and knows how long it was', () => {
    const text = 'a <!-- b -->\n![A](data:image/png;base64,' + data + '){width=5} ![B](data:image/png;base64,' + data + ')\nc';
    const cut = withoutBase64(text);
    expect(cut.length).toBeLessThan(11_000);
    expect(cut).toStartWith(text.slice(0, 2000));
    expect(cut).toEndWith(text.slice(-2000));
    expect(cut).toContain('){width=5} ![B](data:image/png;base64,');
    expect(cutsOf(cut)).toHaveLength(2);
    expect(fullLength(cut)).toBe(text.length);
  });

  test('leaves short data, and a long word that is none', () => {
    for (const text of ['![A](data:image/png;base64,' + data.slice(0, 4000) + ')', '![A](' + data + ')']) expect(withoutBase64(text)).toBe(text);
  });

  test('leaves out data wrapped to lines, but no line after it', () => {
    const wrapped = data.replace(/.{76}/g, '$&\n');
    const cut = withoutBase64('<img src="data:image/png;base64,' + wrapped + '">\n\n![S](a.png)\n');
    expect(cut.length).toBeLessThan(6000);
    expect(cut).toEndWith('">\n\n![S](a.png)\n');
    const list = '\n- a\n- b\n' + 'word\n'.repeat(2000);
    expect(withoutBase64('data:image/png;base64,' + data + list)).toEndWith(list);
  });

  test('keeps a grid table\'s columns where they are', () => {
    const border = '+' + '-'.repeat(50_000) + '+---+\n';
    const text = border + '| ![A](data:image/png;base64,' + data + ') | b |\n' + border;
    expect(withoutBase64(text)).toBe(text);
  });
});

test('words of a paper\'s own that read as what is left out make it no shorter', () => {
  expect(fullLength('cutBase64x1x'.repeat(50_000))).toBe(600_000);
});
