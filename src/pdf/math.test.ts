import { describe, it, expect } from 'bun:test';
import type { XmlNode } from '../scoped-xml';
import type { Face } from './fonts';
import { MathSetter } from './math';

const face = { ascent: 0.9, descent: 0.2 } as Face;
const setter = () => new MathSetter({ regular: face, italic: face, bold: face, width: (_f, text, size) => text.length * size * 0.5 });
const run = (text: string): XmlNode => ({ 'm:r': [{ 'm:t': [{ '#text': text }] }] });
const cell = (text: string): XmlNode => ({ 'm:e': [run(text)] });
const row = (cells: XmlNode[]): XmlNode => ({ 'm:mr': cells });

describe('A matrix', () => {
  it('sets its columns as wide as their widest cells, with ragged rows', () => {
    const box = setter().set({ 'm:oMath': [{ 'm:m': [row([cell('aaaa'), cell('b')]), row([cell('c')]), row([cell('d'), cell('eeeeee')])] }] }, 10);
    // Columns of 20 and 30 points, 8 points apart
    expect(box.width).toBe(58);
  });

  it('sets one row of k cells over k rows of one in linear time', () => {
    // Each column's width was the widest of every row's cell in it: k² (8 s)
    const k = 40_000;
    const rows = [row(Array.from({ length: k }, () => cell('a'))), ...Array.from({ length: k }, () => row([cell('b')]))];
    const start = performance.now();
    const box = setter().set({ 'm:oMath': [{ 'm:m': rows }] }, 10);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(box.width).toBe(k * 5 + (k - 1) * 8);
  });
});
