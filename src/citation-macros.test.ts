import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { indexedMacros } from './citation-engine';

describe('a style\'s macros by name', () => {
  // As citeproc finds them, which goes through the style each time
  const search = (root: any, name: string, nameAttribute?: string, found: any[] = []): any[] => {
    if (!root?.children) return found;
    if (root.name === name && (!nameAttribute || root.attrs.name === nameAttribute)) found.push(root);
    for (const child of root.children) if (typeof child === 'object') search(child, name, nameAttribute, found);
    return found;
  };
  const dir = join(__dirname, 'csl-styles');

  test.each(readdirSync(dir).filter(file => file.endsWith('.csl')))('are those citeproc finds in %s', file => {
    const root = require('citeproc').parseXml(readFileSync(join(dir, file), 'utf8'));
    let searches = 0;
    const indexed = indexedMacros((...args) => (searches++, search(...args)));
    const names = search(root, 'macro').map(macro => macro.attrs.name);
    expect(names.length).toBeGreaterThan(0);
    for (const name of [...names, ...names, 'no such macro', 'constructor']) {
      const found = indexed(root, 'macro', name), expected = search(root, 'macro', name);
      expect(found.length).toBe(expected.length);
      found.forEach((macro, i) => expect(macro).toBe(expected[i]));
    }
    expect(searches).toBe(1);
    // Anything else is searched for as it was
    expect(indexed(root, 'macro')).toEqual(search(root, 'macro'));
    expect(indexed(root, 'text')).toEqual(search(root, 'text'));
  });

  test('of one name are each found, in their order, and are each style\'s own', () => {
    const macro = (name: string, text: string) => ({ name: 'macro', attrs: { name }, children: [text] });
    const style = (...children: any[]) => ({ name: 'style', attrs: {}, children }) as any;
    const first = style(macro('a', '1'), macro('b', '2'), macro('a', '3')), second = style(macro('a', '4'));
    const indexed = indexedMacros(search);
    expect(indexed(first, 'macro', 'a').map(found => found.children[0])).toEqual(['1', '3']);
    expect(indexed(second, 'macro', 'a').map(found => found.children[0])).toEqual(['4']);
    expect(indexed(first, 'macro', 'b').map(found => found.children[0])).toEqual(['2']);
  });
});
