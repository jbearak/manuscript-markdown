import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { numberFormat } from './number-format';

const f = (spec: string, n: number) => numberFormat(spec)(n);

describe('number formats, as d3-format writes them', () => {
  it('groups thousands, and writes no type as the shortest exact form', () => {
    expect(f(',', 1234567.891)).toBe('1,234,567.891');
    expect(f(',', 0.1 + 0.2)).toBe('0.3');
    expect(f('', 1234567)).toBe('1234567');
    expect(f(',', 12)).toBe('12');
    expect(f(',d', 1234567.5)).toBe('1,234,568');
  });

  it('writes fixed, exponent, general, rounded and percent types', () => {
    expect(f('.1f', 3.14159)).toBe('3.1');
    expect(f(',.2f', 700000)).toBe('700,000.00');
    expect(f('.2e', 12345)).toBe('1.23e+4');
    expect(f('.3g', 12345)).toBe('1.23e+4');
    expect(f('.3g', 0.012345)).toBe('0.0123');
    expect(f('.2r', 12345)).toBe('12000');
    expect(f('.3r', 0.012345)).toBe('0.0123');
    expect(f('.1%', 0.35)).toBe('35.0%');
    expect(f('.0%', 0.123)).toBe('12%');
    expect(f('.2p', 0.1234)).toBe('12%');
  });

  it('writes SI prefixes, trimmed with ~', () => {
    expect(f('s', 1500)).toBe('1.50000k');
    expect(f('~s', 1500)).toBe('1.5k');
    expect(f('.2s', 42e6)).toBe('42M');
    expect(f('~s', 0.0005)).toBe('500µ');
    expect(f('~s', 0)).toBe('0');
  });

  it('writes integers in other bases, with # prefixes', () => {
    expect(f('x', 255)).toBe('ff');
    expect(f('X', 255)).toBe('FF');
    expect(f('#x', 255)).toBe('0xff');
    expect(f('b', 5)).toBe('101');
    expect(f('#o', 8)).toBe('0o10');
    expect(f('c', 65)).toBe('65');
  });

  it('pads to a width, aligned, filled and signed', () => {
    expect(f('8.2f', 3.14159)).toBe('    3.14');
    expect(f('08.2f', 3.14159)).toBe('00003.14');
    expect(f('<8', 42)).toBe('42      ');
    expect(f('^8', 42)).toBe('   42   ');
    expect(f('*^7', 42)).toBe('**42***');
    expect(f('+', 42)).toBe('+42');
    expect(f(' ', 42)).toBe(' 42');
    expect(f('(', -42)).toBe('(42)');
    expect(f('-', -42)).toBe('−42');
    expect(f('010,', 1234567)).toBe('01,234,567');
    expect(f('$,.2f', 1234.5)).toBe('$1,234.50');
  });

  it('writes 0 as d3-format 3.1.3 does, with no digits to round', () => {
    expect(f('.3r', 0)).toBe('0');
    expect(f('.4p', 0)).toBe('0%');
    expect(f('s', 0)).toBe('0.00000');
    expect(f('~s', 0)).toBe('0');
    expect(f('.3r', -0)).toBe('0');
  });

  it('pads to at most 100 characters, however wide the specifier asks', () => {
    expect(f('1000000', 5)).toHaveLength(100);
    expect(f('1000000000000', 5)).toHaveLength(100);
    expect(f('<1000000', 5).startsWith('5')).toBe(true);
  });

  it('refuses a specifier d3 doesn\'t read', () => {
    for (const bad of ['$0,0', '0,0', 'abc', '.', ',,', '%%']) expect(() => numberFormat(bad), bad).toThrow();
  });

  it('never throws on a number, for a specifier it reads', () => {
    const spec = fc.tuple(
      fc.constantFrom('', '<', '>', '^', '=', '*<'), fc.constantFrom('', '+', '-', '(', ' '), fc.constantFrom('', '$', '#'),
      fc.constantFrom('', '0'), fc.constantFrom('', '5', '12'), fc.constantFrom('', ','), fc.constantFrom('', '.0', '.3', '.25'),
      fc.constantFrom('', '~'), fc.constantFrom('', 'e', 'f', 'g', 'r', 's', '%', 'p', 'b', 'o', 'd', 'x', 'X', 'c', 'n'),
    ).map(parts => parts.join(''));
    fc.assert(fc.property(spec, fc.double({ noNaN: false }), (s, n) => {
      expect(typeof numberFormat(s)(n)).toBe('string');
    }), { numRuns: 500 });
  });
});
