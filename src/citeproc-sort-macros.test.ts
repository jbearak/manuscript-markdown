import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { indexedMacros } from './citation-engine';
import { shareSortMacros } from './citeproc-sort-macros';
import { loadLocale } from './csl-loader';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';

/* eslint-disable @typescript-eslint/no-explicit-any -- citeproc has no types */

/** citeproc as it comes, a copy no other test's or export's changes reach */
function freshCiteproc(): any {
  const path = require.resolve('citeproc');
  const cached = require.cache[path];
  delete require.cache[path];
  try {
    return require('citeproc');
  } finally {
    if (cached) require.cache[path] = cached;
    else delete require.cache[path];
  }
}

const original = freshCiteproc();
const shared = freshCiteproc();
shareSortMacros(shared);

const names = (...families: string[]) => families.map(family => ({ family, given: 'A. B.' }));
const year = (...years: number[]) => ({ 'date-parts': years.map(y => [y]) });
const ITEMS: any[] = [
  { id: 'range', type: 'article-journal', title: 'Zeta', author: names('Smith', 'Jones'), issued: year(2001, 2004), 'container-title': 'J', page: '1-9' },
  { id: 'same-year-1', type: 'article-journal', title: 'Beta', author: names('Smith'), issued: year(2001), volume: '3' },
  { id: 'same-year-2', type: 'article-journal', title: 'Alpha', author: names('Smith'), issued: year(2001), volume: '4' },
  { id: 'edited', type: 'book', title: 'Gamma', editor: names('Adams', 'Brown'), issued: year(1999), publisher: 'P' },
  { id: 'chapter', type: 'chapter', title: 'Delta', author: names('Clark'), editor: names('Adams'), translator: names('Evans'), 'container-title': 'B', issued: year(1998) },
  { id: 'translated', type: 'book', title: 'Eta', translator: names('Evans', 'Frank'), issued: year(1997, 1998) },
  { id: 'undated', type: 'webpage', title: 'Theta', author: [{ literal: 'World Health Organization' }], URL: 'https://example.com' },
  { id: 'nameless', type: 'report', title: 'Iota', issued: year(2010), number: '7' },
];

/** What `citeproc` makes of ITEMS in a style: its sort keys, citations and
 *  bibliography, and how it updates citations */
function rendered(citeproc: any, styleXml: string) {
  const byId = new Map(ITEMS.map(item => [item.id, item]));
  const engine = new citeproc.Engine({ retrieveLocale: loadLocale, retrieveItem: (id: string) => structuredClone(byId.get(id)) }, styleXml, 'en-US');
  const ids = ITEMS.map(item => item.id);
  engine.updateItems(ids);
  const keys = ids.map(id => ['citation_sort', 'bibliography_sort'].map(area => {
    engine[area].keys = [];
    return [...citeproc.getSortKeys.call(engine, engine.registry.refhash[id], area)];
  }));
  const citations = [...ids.map(id => [{ id }]), [{ id: ids[3] }, { id: ids[2], locator: '5' }, { id: ids[0] }]].map(cluster => engine.makeCitationCluster(cluster));
  return { keys, citations, bibliography: engine.makeBibliography(), updateMode: engine.opt.update_mode };
}

const style = (macros: string, citation: string, bibliography: string) => '<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><info><title>T</title><id>t</id></info>'
  + macros + '<citation>' + citation + '</citation><bibliography>' + bibliography + '</bibliography></style>';
const LAYOUT = '<layout delimiter="; "><names variable="author"/><text variable="title" prefix=" "/></layout>';
const sort = (...macros: string[]) => '<sort>' + macros.map(name => '<key macro="' + name + '"/>').join('') + '</sort>';

/** Styles whose sort keys call a macro again where building it depends on
 *  the call, or leaves something for what comes after */
const STYLES: Record<string, string> = {
  'names that take the <name-part> of the <names> they stand in for': style(
    '<macro name="editor"><names variable="editor"><name name-as-sort-order="all"/></names></macro>'
    + ['uppercase', 'lowercase'].map(textCase => '<macro name="' + textCase + '"><names variable="author"><name name-as-sort-order="all"><name-part name="family" text-case="' + textCase + '"/></name>'
      + '<substitute><text macro="editor"/></substitute></names></macro>').join(''),
    LAYOUT, sort('uppercase', 'lowercase', 'editor') + LAYOUT),
  'a date range with the formatting of the last date built': style(
    [['x', 'font-style="italic"'], ['y', 'font-weight="bold"']].map(([name, format]) => '<macro name="' + name + '"><date variable="issued" ' + format + '><date-part name="year"/></date></macro>').join(''),
    '<layout><text macro="x"/><text macro="y"/></layout>', sort('x', 'y', 'x') + '<layout><text macro="x"/><text macro="y"/></layout>'),
  'citations updated by number or by position, as the last of them says': style(
    '<macro name="number"><text variable="citation-number"/></macro><macro name="position"><choose><if position="first"><text variable="title"/></if></choose></macro>',
    sort('number', 'position', 'number') + LAYOUT, LAYOUT),
};

describe('macros in sort keys', () => {
  it.each(Object.keys(STYLES))('shares %s', name => {
    expect(rendered(shared, STYLES[name])).toEqual(rendered(original, STYLES[name]));
  });

  const folder = join(__dirname, 'csl-styles');
  it.each(readdirSync(folder).filter(file => file.endsWith('.csl')))('renders %s as citeproc does', file => {
    const xml = readFileSync(join(folder, file), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    expect(rendered(shared, xml)).toEqual(rendered(original, xml));
  });

  it('builds each macro a few times, not once for each way to reach it', () => {
    const built = (citeproc: any, xml: string) => {
      const { XmlToToken } = citeproc;
      let nodes = 0;
      citeproc.XmlToToken = function (...args: unknown[]) {
        nodes++;
        return XmlToToken.apply(this, args);
      };
      try {
        new citeproc.Engine({ retrieveLocale: loadLocale, retrieveItem: () => undefined }, xml, 'en-US');
      } finally {
        citeproc.XmlToToken = XmlToToken;
      }
      return nodes;
    };
    for (const name of ['apa', 'chicago-author-date', 'chicago-notes-bibliography']) {
      expect(built(shared, readFileSync(join(folder, name + '.csl'), 'utf8'))).toBeLessThan(15_000);
    }
  });

  it('finds each in time linear in the <names> that call it', () => {
    const citeproc = freshCiteproc(), reader = citeproc.XmlJSON.prototype;
    reader.getNodesByName = indexedMacros(reader.getNodesByName);
    shareSortMacros(citeproc);
    const time = (calls: number) => {
      const xml = style('<macro name="title"><text variable="title"/></macro><macro name="key">'
        + '<names variable="author"><substitute><text macro="title"/></substitute></names>'.repeat(calls) + '</macro>', LAYOUT, sort('key') + LAYOUT);
      return fastestRun(() => new citeproc.Engine({ retrieveLocale: loadLocale, retrieveItem: () => undefined }, xml, 'en-US'));
    };
    expect(growthOverSixteenfold(time, 1000)).toBeLessThan(GROWTH_LIMIT);
  });
});
