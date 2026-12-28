import { describe, it, expect } from 'bun:test';
import {
  createZoteroLinkPlan,
  normalizeDoi,
  normalizeIsbns,
  normalizePmid,
  normalizeUrl,
  extractZoteroKey,
  type ZoteroLinkDecision,
} from './zotero-link';
import { parseBibtex } from './bibtex-parser';
import { GROUP_URI_BASE as GROUP, zoteroItem as item } from './zotero-link.fixtures';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';


/** The single decision for an entry, by citation key. */
function decisionFor(decisions: readonly ZoteroLinkDecision[], key: string): ZoteroLinkDecision {
  const found = decisions.filter(d => d.entry.key === key);
  expect(found.length).toBe(1);
  return found[0];
}

/** The single decision for an entry, asserted to have `outcome` and narrowed to
 *  it, so a test can read the fields that outcome carries. */
function decisionWithOutcome<O extends ZoteroLinkDecision['outcome']>(
  decisions: readonly ZoteroLinkDecision[],
  key: string,
  outcome: O,
): Extract<ZoteroLinkDecision, { outcome: O }> {
  const decision = decisionFor(decisions, key);
  expect(decision.outcome).toBe(outcome);
  return decision as Extract<ZoteroLinkDecision, { outcome: O }>;
}

describe('normalizeDoi', () => {
  it('lowercases and strips prefixes', () => {
    expect(normalizeDoi('10.1000/ABC')).toBe('10.1000/abc');
    expect(normalizeDoi('doi:10.1000/abc')).toBe('10.1000/abc');
    expect(normalizeDoi('DOI: 10.1000/abc')).toBe('10.1000/abc');
    expect(normalizeDoi('https://doi.org/10.1000/abc')).toBe('10.1000/abc');
    expect(normalizeDoi('http://dx.doi.org/10.1000/abc')).toBe('10.1000/abc');
    expect(normalizeDoi('  10.1000/abc  ')).toBe('10.1000/abc');
  });

  it('rejects values that are not DOI-shaped', () => {
    expect(normalizeDoi(undefined)).toBeUndefined();
    expect(normalizeDoi('')).toBeUndefined();
    expect(normalizeDoi('not a doi')).toBeUndefined();
    expect(normalizeDoi('11.1000/abc')).toBeUndefined();
    expect(normalizeDoi('10.1000')).toBeUndefined();
    expect(normalizeDoi('10.1000/a b')).toBeUndefined();
  });

  it("drops a link's query and fragment, but not the # that ends a SICI", () => {
    for (const end of ['?x=1', '#p', '?x=1#p', '#']) expect(normalizeDoi('https://doi.org/10.1000/abc' + end)).toBe('10.1000/abc');
    for (const end of ['', '?x=1', '#p']) expect(normalizeDoi('https://doi.org/10.1000/3.0.CO;2-#' + end)).toBe('10.1000/3.0.co;2-#');
    expect(normalizeDoi('10.1000/abc#p?x')).toBe('10.1000/abc#p?x');
  });

  it('keeps trailing punctuation, which is legal in a DOI', () => {
    expect(normalizeDoi('10.1000/abc.')).toBe('10.1000/abc.');
  });

  it('undoes BibTeX escaping and outer braces', () => {
    expect(normalizeDoi('{10.1000/a\\_b}')).toBe('10.1000/a_b');
  });
});

describe('normalizeIsbns', () => {
  // Grouped by the policy each case exercises: a part taken as written on
  // shape alone, the unique full partition into check-valid ISBNs, the unique
  // best salvage emission, refusal of any ambiguity, and the complexity
  // guards.

  describe('taken as written', () => {
    it('accepts ISBN-10 and ISBN-13 with separators', () => {
      expect(normalizeIsbns('978-0-306-40615-7')).toEqual(['9780306406157']);
      expect(normalizeIsbns('0-306-40615-2')).toEqual(['0306406152']);
      expect(normalizeIsbns('080442957x')).toEqual(['080442957X']);
    });

    it('accepts space-grouped ISBNs', () => {
      // The registration-group separator is written as a space as often as a
      // hyphen, so a space is not an ISBN boundary.
      expect(normalizeIsbns('978 0 306 40615 7')).toEqual(['9780306406157']);
      expect(normalizeIsbns('0 306 40615 2')).toEqual(['0306406152']);
    });

    it('accepts an unambiguous value whose check digit disagrees', () => {
      // A mistyped ISBN recorded the same way in Zotero and in the .bib still
      // identifies the same work.  There is no split to resolve here, so the
      // checksum is not needed and enforcing it would only lose the match.
      expect(normalizeIsbns('9780306406158')).toEqual(['9780306406158']);
    });

    it('reads several ISBNs from one field', () => {
      expect(normalizeIsbns('9780306406157, 0306406152')).toEqual(['9780306406157', '0306406152']);
      expect(normalizeIsbns('9780306406157; 0306406152')).toEqual(['9780306406157', '0306406152']);
      expect(normalizeIsbns('9780306406157\n0306406152')).toEqual(['9780306406157', '0306406152']);
    });

    it('drops values of the wrong length', () => {
      expect(normalizeIsbns('12345')).toEqual([]);
      expect(normalizeIsbns(undefined)).toEqual([]);
    });
  });

  describe('unique full partition', () => {
    it('uses the check digit to choose between possible splits', () => {
      // These tokens divide into correctly-shaped runs several ways; only one
      // division gives ISBNs whose check digits agree, and it is the intended
      // 13/10/10 reading.
      expect(normalizeIsbns('9780 306406 157 0306406 152 0306 406152')).toEqual([
        '9780306406157',
        '0306406152',
        '0306406152',
      ]);
    });

    it('reads a whitespace-separated pair as two ISBNs', () => {
      // Only the digits distinguish this from a single space-grouped ISBN:
      // read whole first, then fall back to the individual tokens.
      expect(normalizeIsbns('9780306406157 0306406152')).toEqual(['9780306406157', '0306406152']);
      expect(normalizeIsbns('978-0-306-40615-7 0-306-40615-2')).toEqual([
        '9780306406157',
        '0306406152',
      ]);
    });

    it('splits two grouped ISBNs written side by side', () => {
      // Taking the longest ISBN-shaped prefix runs the first ISBN's tail into
      // the second's `978`, producing a pair that is in neither.  Only a
      // split that consumes the whole run is right.
      expect(normalizeIsbns('0 306 40615 2 978 0 306 40615 7')).toEqual([
        '0306406152',
        '9780306406157',
      ]);
      expect(normalizeIsbns('978 0 306 40615 7 0 306 40615 2')).toEqual([
        '9780306406157',
        '0306406152',
      ]);
    });

    it('reads a space-grouped ISBN alongside a plain one', () => {
      // One field, both conventions at once: the grouped ISBN's leading
      // tokens are not ISBNs on their own, so the longest run has to win.
      expect(normalizeIsbns('978 0 306 40615 7 0306406152')).toEqual([
        '9780306406157',
        '0306406152',
      ]);
      expect(normalizeIsbns('0306406152 978 0 306 40615 7')).toEqual([
        '0306406152',
        '9780306406157',
      ]);
    });

    it('reads a pair separated by a lone hyphen as unambiguous', () => {
      // A separator hyphen compacts to nothing, so the token boundary can sit
      // on either side of it — two "splits" that normalize identically.  That
      // is one reading, not an ambiguity to refuse.
      expect(normalizeIsbns('9780306406157 - 0306406152')).toEqual([
        '9780306406157',
        '0306406152',
      ]);
      expect(normalizeIsbns('978-0-306-40615-7 - 0-306-40615-2')).toEqual([
        '9780306406157',
        '0306406152',
      ]);
    });
  });

  describe('unique salvage emission', () => {
    it('keeps a check-invalid ISBN that shares a field with a valid one', () => {
      // A mistyped ISBN must not lose its match because something valid sits
      // beside it, and the separator between them must not change the answer.
      const typo = '9780306406158';
      expect(normalizeIsbns(typo + ' 0306406152')).toEqual([typo, '0306406152']);
      expect(normalizeIsbns(typo + ', 0306406152')).toEqual([typo, '0306406152']);
      expect(normalizeIsbns('0306406152 ' + typo)).toEqual(['0306406152', typo]);
    });

    it('reads an ISBN out of a run that does not divide evenly', () => {
      expect(normalizeIsbns('print 9780306406157')).toEqual(['9780306406157']);
      expect(normalizeIsbns('9780306406157 (hardcover)')).toEqual(['9780306406157']);
    });

    it('assembles a grouped ISBN in the fallback', () => {
      // `print` blocks a whole-run split, so the fallback selects among the
      // tokens (the lone `-` compacts to nothing and is dropped before either
      // pass).  The joined check-valid ISBN-13 must win over its
      // ten-character prefix, which is shaped but check-invalid.
      expect(normalizeIsbns('print - 9780306406 157')).toEqual(['9780306406157']);
    });

    it('treats selections that read identically as one reading', () => {
      // Twelve `1`s: the check-valid ten-digit window can start at three
      // offsets, but every choice emits the same lone ISBN — the leftover
      // `1`s are not ISBN-shaped and emit nothing.  Counting selections
      // instead of emissions once refused this.
      expect(normalizeIsbns('1 1 1 1 1 1 1 1 1 1 1 1')).toEqual(['1111111111']);
    });
  });

  describe('ambiguity refusal', () => {
    it('refuses a run that splits validly in more than one way', () => {
      // Both of these divisions validate every check digit:
      //   9791803811 | 9798694135221    and    9791803811979 | 8694135221
      // Nothing in the text says which was meant, and a wrong pick becomes a
      // wrong zotero-key — Word would cite the wrong source with no visible
      // error.  Refuse the run, as every other ambiguity here is refused.
      expect(normalizeIsbns('979 180 3811 97 9 869 413 522 1')).toEqual([]);
    });

    it('refuses a fallback run whose best readings disagree', () => {
      // `06152` joins leftward into the check-valid `0306406152` or rightward
      // into the check-valid `0615200001`.  Both readings recover one valid
      // identifier; nothing in the text says which was meant, so the run is
      // refused rather than linked to either.
      expect(normalizeIsbns('03064 06152 00001')).toEqual([]);
    });

    it('refuses when a join across a value boundary reads check-valid', () => {
      // Two check-valid readings exist: `0306406152` (leaving `1000000000` as
      // a mistyped standalone), or `1000000000030` — the standalone's digits
      // joined to the next token.  A greedy scan silently took the second; a
      // count-of-identifiers score silently took the first, and was in turn
      // gamed elsewhere by check-invalid tokens.  The readings disagree about
      // which check-valid ISBN the field holds, so the run is refused.
      expect(normalizeIsbns('print - 1000000000 030 640 615 2')).toEqual([]);
    });

    it('does not let a check-invalid token outvote a real ISBN', () => {
      // `9780306406157` is check-valid; `157 0000018` rereads its tail as the
      // check-valid `1570000018`, leaving the check-invalid prefix
      // `9780306406` behind as a "standalone".  Scoring shaped-but-invalid
      // leftovers once let that two-identifier reading win.  The check-valid
      // anchors disagree, so the run is refused.
      expect(normalizeIsbns('9780306406 157 0000018')).toEqual([]);
    });
  });

  describe('complexity guards', () => {
    it('does not hang on a long run of digit tokens', () => {
      // Segmentation explored suffix by suffix without a table is
      // exponential; this took minutes.
      const input = Array.from({ length: 300 }, () => '1').join(' ') + ' bad';
      expect(fastestRun(() => normalizeIsbns(input))).toBeLessThan(1000);
    }, 30000);

    it('does not go quadratic on a long run of non-numeric tokens', () => {
      // The length cutoff must count every character: measured on digits
      // alone, junk tokens never trip it and the fallback scan took seconds.
      const input = Array.from({ length: 2000 }, (_, i) => 'junk' + i).join(' ');
      expect(fastestRun(() => expect(normalizeIsbns(input)).toEqual([]))).toBeLessThan(1000);
    }, 30000);

    it('survives a very long token run without overflowing the stack', () => {
      // The fallback selection once recursed per token; fifty thousand tokens
      // is a stack frame per token and overflowed.
      const input = Array.from({ length: 50000 }, (_, i) => 'junk' + i).join(' ');
      expect(normalizeIsbns(input)).toEqual([]);
    });

    it('handles a long run of check-valid ISBNs in linear memory', () => {
      // Selections are kept as shared-tail lists; materialized arrays copied
      // the whole suffix per accepted run — quadratic retention that
      // exhausted the heap on a field like this.
      const input = 'print ' + Array(50000).fill('0306406152').join(' ');
      expect(fastestRun(() => expect(normalizeIsbns(input)).toEqual(Array(50000).fill('0306406152')))).toBeLessThan(2000);
    }, 30000);
  });
});

describe('normalizePmid', () => {
  it('accepts bare digits and a PMID: prefix', () => {
    expect(normalizePmid('12345678')).toBe('12345678');
    expect(normalizePmid('PMID: 12345678')).toBe('12345678');
  });

  it('rejects non-numeric values', () => {
    expect(normalizePmid('PMC12345')).toBeUndefined();
    expect(normalizePmid(undefined)).toBeUndefined();
  });

  it('sees through repeated and escaped brace wrapping', () => {
    // The lexical walk strips a value's delimiters and nothing else, so any
    // number of pairs can remain, and unescaping can expose another.
    expect(normalizePmid('{12345678}')).toBe('12345678');
    expect(normalizePmid('{{12345678}}')).toBe('12345678');
    expect(normalizePmid('{\\{12345678\\}}')).toBe('12345678');
  });
});

describe('normalizeUrl', () => {
  it('normalizes web URLs after undoing BibTeX wrapping and escapes', () => {
    expect(normalizeUrl('{HTTPS://Example.COM/report\\_1}')).toBe(
      'https://example.com/report_1',
    );
  });

  it('rejects non-web and malformed values', () => {
    expect(normalizeUrl('not a url')).toBeUndefined();
    expect(normalizeUrl('mailto:test@example.com')).toBeUndefined();
  });
});

describe('field value normalization', () => {
  it('strips only wrapping braces, never inner ones', () => {
    // Inner braces protect capitalization and are part of the value.
    expect(normalizeDoi('{10.1000/{ABC}}')).toBe('10.1000/{abc}');
  });

  it('undoes BibTeX punctuation escapes', () => {
    expect(normalizeDoi('10.1000/a\\_b')).toBe('10.1000/a_b');
    // As Mendeley writes it, in a group of its own
    expect(normalizeDoi('10.1000/a{\\_}b')).toBe('10.1000/a_b');
    // A group that an escaped brace opens is none
    expect(normalizeDoi('10.1000/a\\{\\_}b')).toBe('10.1000/a{_}b');
  });

  it('unescapes once, not to a fixed point', () => {
    // `\\\_` is a literal backslash followed by an escaped underscore.  One
    // pass gives `\_`; a second would eat the backslash the value owns.
    expect(normalizeDoi('10.1000/a\\\\\\_b')).toBe('10.1000/a\\_b');
  });

  it('strips only pairs that actually wrap the value', () => {
    // `{12345678}}` looks wrapped from both ends, but the leading brace is
    // closed by the first `}` — nothing encloses the whole value, so nothing
    // may be stripped.  A count of leading openers against trailing closers
    // gets this wrong; only pairing them does.
    expect(normalizePmid('{12345678}}')).toBeUndefined();
    expect(normalizePmid('{{12345678}')).toBeUndefined();
    expect(normalizePmid('{{12345678}}')).toBe('12345678');
    expect(normalizePmid('{{{12345678}}}')).toBe('12345678');
  });

  it('credits each leading brace with its own closer, not another\'s', () => {
    // In `{10.1/a}{b}` the value's last `}` belongs to the second group; a
    // last-closer-per-depth shortcut once credited it to the first brace and
    // manufactured `10.1/a}{b` — an identifier present nowhere in the file.
    expect(normalizeDoi('{10.1/a}{b}')).toBeUndefined();
    expect(normalizeDoi('{10.1000/x}{10.2000/y}')).toBeUndefined();
  });

  it('strips wrapping layers separated by whitespace', () => {
    // Exhaustive brace-stripping coverage — the differential against
    // stripOuterBraces and the complexity guard — lives with
    // stripWrappingBraces in bibtex-parser.test.ts.
    expect(normalizePmid('{ { {12345678} } }')).toBe('12345678');
    expect(normalizeDoi('{ {10.1000/abc} }')).toBe('10.1000/abc');
  });
});

describe('extractZoteroKey', () => {
  it('reads the key from the URI forms Zotero writes', () => {
    expect(extractZoteroKey('http://zotero.org/users/2417153/items/ABCD1234')).toBe('ABCD1234');
    expect(extractZoteroKey('http://zotero.org/groups/2295646/items/ABCD1234')).toBe('ABCD1234');
    expect(extractZoteroKey('zotero://select/items/ABCD1234')).toBe('ABCD1234');
    expect(extractZoteroKey('http://zotero.org/groups/1/items/lowercase')).toBeUndefined();
  });
});

describe('matching tiers', () => {
  it('links on an exact citation key', () => {
    const bib = '@article{Smith2020,\n  title = {A Study}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { citationKey: 'Smith2020' })]);
    const d = decisionWithOutcome(plan.decisions, 'Smith2020', 'update');
    expect(d.tier).toBe('citation-key');
    expect(d.target.key).toBe('ABCD1234');
    expect(plan.updatedText).toContain('zotero-key = {ABCD1234}');
    expect(plan.updatedText).toContain('zotero-uri = {' + GROUP + 'ABCD1234}');
  });

  it('compares citation keys case-sensitively', () => {
    const bib = '@article{smith2020,\n  title = {A Study}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { citationKey: 'Smith2020' })]);
    expect(decisionFor(plan.decisions, 'smith2020').outcome).toBe('unmatched');
  });

  it('reads a citation key from Zotero Extra when the field is absent', () => {
    const bib = '@article{Smith2020,\n  title = {A Study}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('ABCD1234', { extra: 'Citation Key: Smith2020' }),
    ]);
    expect(decisionFor(plan.decisions, 'Smith2020').outcome).toBe('update');
  });

  it('links on DOI regardless of case', () => {
    const bib = '@article{k1,\n  doi = {10.1000/ABC}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: 'https://doi.org/10.1000/abc' })]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'update');
    expect(d.tier).toBe('doi');
  });

  it('reads a DOI from Zotero Extra for item types with no DOI field', () => {
    const bib = '@book{k1,\n  doi = {10.1000/abc}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { extra: 'DOI: 10.1000/abc' })]);
    expect(decisionFor(plan.decisions, 'k1').outcome).toBe('update');
  });

  it('links on ISBN', () => {
    const bib = '@book{k1,\n  isbn = {978-0-306-40615-7}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { isbn: '9780306406157' })]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'update');
    expect(d.tier).toBe('isbn-pmid');
    expect(d.evidence).toEqual(['isbn']);
  });

  it('links on a PMID read from a whole Extra line', () => {
    const bib = '@article{k1,\n  pmid = {12345678}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { extra: 'PMID: 12345678' })]);
    expect(decisionFor(plan.decisions, 'k1').outcome).toBe('update');
  });

  it('does not read a bare number in Extra as a PMID', () => {
    const bib = '@article{k1,\n  pmid = {12345678}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('ABCD1234', { extra: 'Reviewed 12345678 times' }),
    ]);
    expect(decisionFor(plan.decisions, 'k1').outcome).toBe('unmatched');
  });

  it('records both identifiers when ISBN and PMID agree on one item', () => {
    const bib = '@book{k1,\n  isbn = {9780306406157},\n  pmid = {12345678}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('ABCD1234', { isbn: '9780306406157', extra: 'PMID: 12345678' }),
    ]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'update');
    expect([...d.evidence].sort()).toEqual(['isbn', 'pmid']);
  });

  it('applies tiers in order — citation key beats a contradicting DOI', () => {
    const bib = '@article{Smith2020,\n  doi = {10.1000/other}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { citationKey: 'Smith2020' }),
      item('BBBBBBBB', { doi: '10.1000/other' }),
    ]);
    const d = decisionWithOutcome(plan.decisions, 'Smith2020', 'update');
    expect(d.target.key).toBe('AAAAAAAA');
  });

  it.each(['https://example.com/a{\\_}b', '\\url{https://example.com/a_b}'])('links on the URL of %s', written => {
    const plan = createZoteroLinkPlan('@online{k1,\n  url = {' + written + '}\n}\n', [item('ABCD1234', { url: 'https://example.com/a_b' })]);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'update')).toMatchObject({ tier: 'url', target: { key: 'ABCD1234' } });
  });

  it('links on one unique normalized URL', () => {
    const bib =
      '@online{k1,\n  url = {HTTPS://Example.COM/reports/a\\_b}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('ABCD1234', { url: 'https://example.com/reports/a_b' }),
    ]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'update');
    expect(d.tier).toBe('url');
    expect(d.target.key).toBe('ABCD1234');
  });

  it('rejects contradictory and symbolic URL fields before matching', () => {
    const repeated =
      '@online{k1,\n  url = {https://a.example/report},\n' +
      '  url = {https://b.example/report}\n}\n';
    const repeatedDecision = decisionWithOutcome(
      createZoteroLinkPlan(repeated, [
        item('ABCD1234', { url: 'https://b.example/report' }),
      ]).decisions,
      'k1',
      'conflict',
    );
    expect(repeatedDecision.reason).toBe('duplicate-field');
    expect(repeatedDecision.detail).toBe('url');

    const symbolic = '@online{k2,\n  url = homepage\n}\n';
    expect(
      decisionWithOutcome(
        createZoteroLinkPlan(symbolic, []).decisions,
        'k2',
        'conflict',
      ).reason,
    ).toBe('symbolic-field');
  });

  it('allows repeated URLs that normalize to the same address', () => {
    const bib =
      '@online{k1,\n  url = {HTTPS://Example.COM/report},\n' +
      '  url = {https://example.com/report}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('ABCD1234', { url: 'https://example.com/report' }),
    ]);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'update').tier).toBe('url');
  });

  it('reports a URL shared by two Zotero items as ambiguous', () => {
    const bib = '@online{k1,\n  url = {https://example.com/report}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { url: 'https://example.com/report' }),
      item('BBBBBBBB', { url: 'https://example.com/report' }),
    ]);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'ambiguous').tier).toBe('url');
  });

  it('matches the reported entries on three normalized metadata fields', () => {
    const bib =
      '@online{snsinsider2024Smart,\n' +
      '  author = {{SNS Insider}},\n' +
      '  title = {{\\textit{Smart}} Fertility Tracker Market},\n' +
      '  year = {2024}\n' +
      '}\n\n' +
      '@techreport{fda2018De,\n' +
      '  author = {{U.S. Food and Drug Administration}},\n' +
      '  title = {De Novo Classification Request for {Natural Cycles}},\n' +
      '  year = {2018}\n' +
      '}\n\n' +
      '@techreport{fda2021K193330,\n' +
      '  author = {{U.S. Food and Drug Administration}},\n' +
      '  title = {{K193330} 510(k) Summary},\n' +
      '  year = {2021}\n' +
      '}\n\n' +
      '@article{vandenberg2016Osteopathic,\n' +
      '  author = {Vandenberg, Rachel and Schneider, Robert},\n' +
      '  title = {Osteopathic family medicine residents},\n' +
      '  journal = {Osteopathic Family Physician},\n' +
      '  year = {2016}\n' +
      '}\n\n' +
      '@incollection{brooke1996SUS,\n' +
      '  author = {Brooke, John},\n' +
      '  title = {{SUS}: A `quick and dirty\' usability scale},\n' +
      '  booktitle = {Usability Evaluation in Industry},\n' +
      '  year = {1996}\n' +
      '}\n';
    const catalog = [
      item('AAAAAAAA', { title: '<i>Smart</i> Fertility Tracker Market', author: 'SNS Insider', year: '2024' }),
      item('BBBBBBBB', { title: 'De Novo Classification Request', author: 'U.S. Food and Drug Administration', year: '2018' }),
      item('CCCCCCCC', { title: 'K193330 510(k) Summary', author: 'U.S. Food and Drug Administration', year: '2021' }),
      item('DDDDDDDD', { title: 'Osteopathic family medicine residents', author: 'Vandenberg', containerTitle: 'Osteopathic Family Physician', year: 'March 2016' }),
      item('EEEEEEEE', { title: 'SUS: A quick and dirty usability scale', author: 'Brooke', containerTitle: 'Usability Evaluation in Industry', year: '1996' }),
    ];

    const plan = createZoteroLinkPlan(bib, catalog);

    expect(plan.summary.updatesByTier.metadata).toBe(5);
    expect(plan.decisions.map(d => d.outcome)).toEqual([
      'update', 'update', 'update', 'update', 'update',
    ]);
    expect(
      plan.decisions.map(d => d.outcome === 'update' ? d.target.key : ''),
    ).toEqual(['AAAAAAAA', 'BBBBBBBB', 'CCCCCCCC', 'DDDDDDDD', 'EEEEEEEE']);
  });

  it('requires three metadata fields and allows one mismatch', () => {
    const twoFields =
      '@article{k1,\n  title = {Same title},\n  author = {Doe, Jane}\n}\n';
    const candidate = item('ABCD1234', {
      title: 'Same title',
      author: 'Doe',
      containerTitle: 'Different Journal',
      year: '2020',
    });
    expect(decisionWithOutcome(
      createZoteroLinkPlan(twoFields, [candidate]).decisions,
      'k1',
      'unmatched',
    ).reason).toBe('no-match');

    const oneMismatch =
      '@article{k1,\n  title = {Same title},\n  author = {Doe, Jane},\n' +
      '  journal = {Other Journal},\n  year = {2020}\n}\n';
    expect(decisionWithOutcome(
      createZoteroLinkPlan(oneMismatch, [candidate]).decisions,
      'k1',
      'update',
    ).tier).toBe('metadata');
  });

  it('matches a given-name-first BibTeX author to Zotero family name', () => {
    const bib =
      '@techreport{k1,\n  title = {Same report},\n  author = {Jane Doe},\n' +
      '  year = {2020}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('ABCD1234', { title: 'Same report', author: 'Doe', year: '2020' }),
    ]);
    const decision = decisionWithOutcome(plan.decisions, 'k1', 'update');
    expect(decision.tier).toBe('metadata');
    expect(decision.evidence).toEqual(['title', 'author', 'year']);
  });

  it('keeps the first author across whitespace and includes family-name particles', () => {
    const bib =
      '@article{multiline,\n  title = {Shared study},\n' +
      '  author = {Jane Doe and\n    John Smith},\n  year = {2020}\n}\n\n' +
      '@article{particle,\n  title = {Particle study},\n' +
      '  author = {Jane van der Berg},\n  year = {2021}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { title: 'Shared study', author: 'Doe', year: '2020' }),
      item('BBBBBBBB', { title: 'Shared study', author: 'Smith', year: '2020' }),
      item('CCCCCCCC', { title: 'Particle study', author: 'van der Berg', year: '2021' }),
    ]);

    expect(decisionWithOutcome(plan.decisions, 'multiline', 'update').target.key).toBe('AAAAAAAA');
    expect(decisionWithOutcome(plan.decisions, 'particle', 'update').target.key).toBe('CCCCCCCC');
  });

  it('preserves text-producing TeX commands and folds special letters', () => {
    const bib =
      '@book{latex,\n  title = {{\\LaTeX} Companion},\n' +
      '  author = {Doe, Jane},\n  year = {2020}\n}\n\n' +
      '@article{special,\n  title = {Shared study},\n' +
      '  author = {S{\\o}rensen, Jane},\n  year = {2021}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { title: 'LaTeX Companion', author: 'Doe', year: '2020' }),
      item('BBBBBBBB', { title: 'Companion volume', author: 'Doe', year: '2020' }),
      item('CCCCCCCC', { title: 'Shared study', author: 'Sørensen', year: '2021' }),
    ]);

    expect(decisionWithOutcome(plan.decisions, 'latex', 'update').target.key).toBe('AAAAAAAA');
    expect(decisionWithOutcome(plan.decisions, 'special', 'update').target.key).toBe('CCCCCCCC');
  });

  it('decodes Greek TeX commands instead of matching a later word', () => {
    const bib =
      '@article{greek,\n  title = {{$\\alpha$-synuclein aggregation}},\n' +
      '  author = {Doe, Jane},\n  year = {2020}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', {
        title: 'α-synuclein aggregation',
        author: 'Doe',
        year: '2020',
      }),
      item('BBBBBBBB', {
        title: 'Synuclein aggregation',
        author: 'Doe',
        year: '2020',
      }),
    ]);

    expect(
      decisionWithOutcome(plan.decisions, 'greek', 'update').target.key,
    ).toBe('AAAAAAAA');
  });

  it('withholds metadata fields containing unknown TeX commands', () => {
    const unknownTitle =
      '@article{title,\n  title = {{\\customword} Study},\n' +
      '  author = {Doe, Jane},\n  year = {2020}\n}\n';
    const titlePlan = createZoteroLinkPlan(unknownTitle, [
      item('AAAAAAAA', { title: 'Study', author: 'Doe', year: '2020' }),
    ]);
    expect(
      decisionWithOutcome(titlePlan.decisions, 'title', 'unmatched').reason,
    ).toBe('no-match');

    const unknownAuthor =
      '@article{author,\n  title = {Shared study},\n' +
      '  author = {Jane {\\customword} Doe},\n  year = {2020}\n}\n';
    const authorPlan = createZoteroLinkPlan(unknownAuthor, [
      item('BBBBBBBB', {
        title: 'Shared study',
        author: 'Doe',
        year: '2020',
      }),
    ]);
    expect(
      decisionWithOutcome(authorPlan.decisions, 'author', 'unmatched').reason,
    ).toBe('no-match');
  });

  it('treats prototype-named TeX commands as unknown', () => {
    const unknownTitle =
      '@article{title-prototype,\n  title = {{\\toString} Study},\n' +
      '  author = {Doe, Jane},\n  year = {2020}\n}\n';
    const titlePlan = createZoteroLinkPlan(unknownTitle, [
      item('AAAAAAAA', {
        title: 'function declaration',
        author: 'Doe',
        year: '2020',
      }),
    ]);
    expect(
      decisionWithOutcome(
        titlePlan.decisions,
        'title-prototype',
        'unmatched',
      ).reason,
    ).toBe('no-match');

    const unknownAuthor =
      '@article{author-prototype,\n  title = {Shared study},\n' +
      '  author = {Jane {\\constructor} Doe},\n  year = {2020}\n}\n';
    const authorPlan = createZoteroLinkPlan(unknownAuthor, [
      item('BBBBBBBB', {
        title: 'Shared study',
        author: 'function',
        year: '2020',
      }),
    ]);
    expect(
      decisionWithOutcome(
        authorPlan.decisions,
        'author-prototype',
        'unmatched',
      ).reason,
    ).toBe('no-match');
  });

  it('does not reinterpret escaped backslashes as TeX command introducers', () => {
    const bib =
      '@article{escaped-title,\n  title = {{\\\\alpha} Study},\n' +
      '  author = {Doe, Jane},\n  year = {2020}\n}\n\n' +
      '@article{escaped-author,\n  title = {Shared study},\n' +
      '  author = {\\\\alpha, Jane},\n  year = {2021}\n}\n\n' +
      '@article{escaped-unknown,\n  title = {{\\\\customword} Study},\n' +
      '  author = {Roe, Jane},\n  year = {2022}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { title: 'alpha Study', author: 'Doe', year: '2020' }),
      item('BBBBBBBB', { title: 'α Study', author: 'Doe', year: '2020' }),
      item('CCCCCCCC', { title: 'Shared study', author: 'alpha', year: '2021' }),
      item('DDDDDDDD', { title: 'Shared study', author: 'α', year: '2021' }),
      item('EEEEEEEE', {
        title: 'customword Study',
        author: 'Roe',
        year: '2022',
      }),
    ]);

    expect(
      decisionWithOutcome(plan.decisions, 'escaped-title', 'update').target.key,
    ).toBe('AAAAAAAA');
    expect(
      decisionWithOutcome(plan.decisions, 'escaped-author', 'update').target.key,
    ).toBe('CCCCCCCC');
    expect(
      decisionWithOutcome(plan.decisions, 'escaped-unknown', 'update').target.key,
    ).toBe('EEEEEEEE');
  });

  it('preserves standard accent and literal-text commands', () => {
    const bib =
      '@article{ogonek,\n  title = {{\\k{A}}dam Study},\n' +
      '  author = {Doe, Jane},\n  year = {2020}\n}\n\n' +
      '@article{tilde,\n  title = {{\\textasciitilde{}} Study},\n' +
      '  author = {Roe, Jane},\n  year = {2021}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { title: 'Adam Study', author: 'Doe', year: '2020' }),
      item('BBBBBBBB', { title: 'Study', author: 'Roe', year: '2021' }),
    ]);

    expect(
      decisionWithOutcome(plan.decisions, 'ogonek', 'update').target.key,
    ).toBe('AAAAAAAA');
    expect(
      decisionWithOutcome(plan.decisions, 'tilde', 'update').target.key,
    ).toBe('BBBBBBBB');
  });

  it('uses explicit family and organization words before later unknown commands', () => {
    const bib =
      '@article{family,\n  title = {Family study},\n' +
      '  author = {Doe, Jane \\orcidlink{0000}},\n  year = {2020}\n}\n\n' +
      '@article{organization,\n  title = {Organization study},\n' +
      '  author = {{Agency \\orcidlink{0000}}},\n  year = {2021}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { title: 'Family study', author: 'Doe', year: '2020' }),
      item('BBBBBBBB', {
        title: 'Organization study',
        author: 'Agency',
        year: '2021',
      }),
    ]);

    expect(
      decisionWithOutcome(plan.decisions, 'family', 'update').target.key,
    ).toBe('AAAAAAAA');
    expect(
      decisionWithOutcome(plan.decisions, 'organization', 'update').target.key,
    ).toBe('BBBBBBBB');
  });

  it('withholds structurally ambiguous uncommaed authors', () => {
    const bib =
      '@article{separate-groups,\n  title = {Grouped study},\n' +
      '  author = {{Jane} Doe \\orcidlink{0000}},\n  year = {2020}\n}\n\n' +
      '@article{nested-comma,\n  title = {Nested study},\n' +
      '  author = {Jane Doe \\thanks{Dept, University}},\n' +
      '  year = {2021}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { title: 'Grouped study', author: 'Jane', year: '2020' }),
      item('BBBBBBBB', { title: 'Nested study', author: 'Jane', year: '2021' }),
    ]);

    expect(
      decisionWithOutcome(
        plan.decisions,
        'separate-groups',
        'unmatched',
      ).reason,
    ).toBe('no-match');
    expect(
      decisionWithOutcome(plan.decisions, 'nested-comma', 'unmatched').reason,
    ).toBe('no-match');
  });

  it('does not count symbolic or repeated metadata fields as evidence', () => {
    const symbolic =
      '@article{k1,\n  title = same,\n  author = {Jane Doe},\n  year = {2020}\n}\n';
    const candidate = item('ABCD1234', {
      title: 'Same study',
      author: 'Doe',
      year: '2020',
    });
    expect(
      decisionWithOutcome(
        createZoteroLinkPlan(symbolic, [candidate]).decisions,
        'k1',
        'unmatched',
      ).reason,
    ).toBe('no-match');

    const repeated =
      '@article{k2,\n  title = {Different},\n  title = {Same study},\n' +
      '  author = {Jane Doe},\n  year = {2020}\n}\n';
    expect(
      decisionWithOutcome(
        createZoteroLinkPlan(repeated, [candidate]).decisions,
        'k2',
        'unmatched',
      ).reason,
    ).toBe('no-match');
  });

  it('keeps metadata matches in catalog order, counting a four-field match only once', () => {
    const bib = '@article{k1,title={Study},author={Doe},journal={Science},year=2024}';
    const exact = { title: 'Study', author: 'Doe', containerTitle: 'Science', year: '2024' };
    const catalog = [
      item('AAAAAAAA', { ...exact, year: '2023' }),
      item('BBBBBBBB', { ...exact, author: undefined }),
      item('CCCCCCCC', exact),
      item('DDDDDDDD', { ...exact, title: 'Other' }),
      item('EEEEEEEE', { ...exact, containerTitle: undefined }),
    ];
    const plan = createZoteroLinkPlan(bib, catalog);
    const decision = decisionWithOutcome(plan.decisions, 'k1', 'ambiguous');
    expect(decision.candidates.map(c => c.key)).toEqual(catalog.map(c => c.key));
    const single = createZoteroLinkPlan(bib, [catalog[2]]);
    expect(decisionWithOutcome(single.decisions, 'k1', 'update').evidence)
      .toEqual(['title', 'author', 'container-title', 'year']);
  });

  it('avoids comparing every entry without identifiers to the entire library', () => {
    const growth = growthOverSixteenfold(n => {
      const catalog = Array.from({ length: n * 5 }, (_, i) => item(String(i).padStart(8, 'A'), {
        title: 'Study' + i, author: 'Smith' + i, containerTitle: 'Journal', year: '2024',
      }));
      const bib = Array.from({ length: n }, (_, i) =>
        '@article{key' + i + ',title={Study' + i + '},author={Smith' + i + ', Jane},journal={Journal},year=2024}\n').join('');
      return fastestRun(() => expect(createZoteroLinkPlan(bib, catalog).summary.updatesByTier.metadata).toBe(n));
    }, 160);
    expect(growth).toBeLessThan(GROWTH_LIMIT);
  });

  it('reports multiple three-field metadata matches as ambiguous', () => {
    const bib =
      '@article{k1,\n  title = {Shared title},\n  author = {Doe, Jane},\n  year = {2020}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { title: 'Shared title', author: 'Doe', year: '2020' }),
      item('BBBBBBBB', { title: 'Shared title', author: 'Doe', year: '2020' }),
    ]);
    const decision = decisionWithOutcome(plan.decisions, 'k1', 'ambiguous');
    expect(decision.tier).toBe('metadata');
    expect(decision.evidence).toEqual(['metadata']);
  });
});

describe('ambiguity', () => {
  it('reports two items sharing a DOI and writes nothing', () => {
    const bib = '@article{k1,\n  doi = {10.1000/abc}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { doi: '10.1000/abc' }),
      item('BBBBBBBB', { doi: '10.1000/ABC' }),
    ]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'ambiguous');
    expect(d.candidates.map(c => c.key)).toEqual(['AAAAAAAA', 'BBBBBBBB']);
    expect(plan.updatedText).toBe(bib);
  });

  it('does not fall through to a lower tier after an ambiguous one', () => {
    const bib = '@article{k1,\n  doi = {10.1000/abc},\n  isbn = {9780306406157}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { doi: '10.1000/abc' }),
      item('BBBBBBBB', { doi: '10.1000/abc' }),
      item('CCCCCCCC', { isbn: '9780306406157' }),
    ]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'ambiguous');
    expect(d.tier).toBe('doi');
  });

  it('reports ISBN and PMID pointing at different items', () => {
    const bib = '@book{k1,\n  isbn = {9780306406157},\n  pmid = {12345678}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { isbn: '9780306406157' }),
      item('BBBBBBBB', { extra: 'PMID: 12345678' }),
    ]);
    expect(decisionFor(plan.decisions, 'k1').outcome).toBe('ambiguous');
  });
});

describe('existing Zotero identity', () => {
  it('preserves a consistent key/URI pair without consulting the library', () => {
    const bib =
      '@article{k1,\n  zotero-key = {ABCD1234},\n  zotero-uri = {' + GROUP + 'ABCD1234}\n}\n';
    const plan = createZoteroLinkPlan(bib, []);
    expect(decisionFor(plan.decisions, 'k1').outcome).toBe('preserve');
    expect(plan.changed).toBe(false);
  });

  it('preserves a link into a library other than the selected one', () => {
    const other = 'http://zotero.org/groups/999/items/ZZZZZZZZ';
    const bib = '@article{k1,\n  zotero-key = {ZZZZZZZZ},\n  zotero-uri = {' + other + '}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { citationKey: 'k1' })]);
    expect(decisionFor(plan.decisions, 'k1').outcome).toBe('preserve');
  });

  it('adds the key a URI already contains, leaving the URI untouched', () => {
    const uri = 'http://zotero.org/users/2417153/items/ABCD1234';
    const bib = '@article{k1,\n  zotero-uri = {' + uri + '}\n}\n';
    const plan = createZoteroLinkPlan(bib, []);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'update');
    expect(d.additions).toEqual([{ name: 'zotero-key', value: 'ABCD1234' }]);
    expect(plan.updatedText).toContain('zotero-uri = {' + uri + '}');
    expect(plan.updatedText).toContain('zotero-key = {ABCD1234}');
  });

  it('accepts a local (never-synced) personal URI', () => {
    const uri = 'http://zotero.org/users/local/aBcD1234/items/ABCD1234';
    const bib = '@article{k1,\n  zotero-uri = {' + uri + '}\n}\n';
    expect(decisionFor(createZoteroLinkPlan(bib, []).decisions, 'k1').outcome).toBe('update');
  });

  it('rejects the embedded-metadata placeholder this extension writes', () => {
    // md-to-docx-citations emits `users/local/embedded/items/<key>` for entries
    // with no Zotero identity, so Word's uris array is well-formed.  Reading it
    // back as identity would launder our own filler into a Zotero link.
    const uri = 'http://zotero.org/users/local/embedded/items/ABCD1234';
    const bib = '@article{k1,\n  zotero-uri = {' + uri + '}\n}\n';
    const plan = createZoteroLinkPlan(bib, []);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('invalid-zotero-uri');
    expect(plan.updatedText).toBe(bib);
  });

  it('rejects the /users/0/ placeholder, which names no library', () => {
    // `users/0` is the Local API's "whoever is logged in" stand-in, not an id.
    const uri = 'http://zotero.org/users/0/items/ABCD1234';
    const bib = '@article{k1,\n  zotero-uri = {' + uri + '}\n}\n';
    const plan = createZoteroLinkPlan(bib, []);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('invalid-zotero-uri');
  });

  it('fills in the URI for a key found in the selected library', () => {
    const bib = '@article{k1,\n  zotero-key = {ABCD1234}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234')]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'update');
    expect(d.additions).toEqual([{ name: 'zotero-uri', value: GROUP + 'ABCD1234' }]);
  });

  it('reports a key absent from the selected library instead of matching lower', () => {
    const bib = '@article{k1,\n  zotero-key = {ZZZZZZZZ},\n  doi = {10.1000/abc}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'conflict');
    expect(d.reason).toBe('unknown-zotero-key');
    expect(plan.changed).toBe(false);
  });

  it('reports a key that disagrees with its URI', () => {
    const bib =
      '@article{k1,\n  zotero-key = {ZZZZZZZZ},\n  zotero-uri = {' + GROUP + 'ABCD1234}\n}\n';
    const plan = createZoteroLinkPlan(bib, []);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'conflict');
    expect(d.reason).toBe('zotero-key-uri-mismatch');
  });

  it('reports a malformed URI rather than replacing it', () => {
    const bib = '@article{k1,\n  zotero-uri = {not a uri},\n  doi = {10.1000/abc}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'conflict');
    expect(d.reason).toBe('invalid-zotero-uri');
    expect(plan.updatedText).toBe(bib);
  });

  it('treats an empty Zotero field as broken, not absent', () => {
    const bib = '@article{k1,\n  zotero-key = {},\n  doi = {10.1000/abc}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'conflict');
    expect(d.reason).toBe('invalid-zotero-key');
  });

  it('reports a lowercase item key as malformed', () => {
    const bib = '@article{k1,\n  zotero-key = {abcd1234}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234')]);
    const d = decisionWithOutcome(plan.decisions, 'k1', 'conflict');
    expect(d.reason).toBe('invalid-zotero-key');
  });

  it('reports an item key that is ambiguous within the library', () => {
    const bib = '@article{k1,\n  zotero-key = {ABCD1234}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      { key: 'ABCD1234', uri: GROUP + 'ABCD1234' },
      { key: 'ABCD1234', uri: 'http://zotero.org/groups/999/items/ABCD1234' },
    ]);
    expect(decisionFor(plan.decisions, 'k1').outcome).toBe('ambiguous');
  });
});

describe('entries whose own text is ambiguous', () => {
  const matching = [item('ABCD1234', { doi: '10.1000/abc' })];

  it('refuses an entry with a % outside every field value', () => {
    // Classic bibtex ignores `%` inside an entry; biber and JabRef end the
    // line at it.  The bytes after it are live text to one tool and a comment
    // to another, and this command writes into them.
    const bib = '@article{k1,\n  doi = {10.1000/abc} % trailing note\n}\n';
    const d = decisionWithOutcome(createZoteroLinkPlan(bib, matching).decisions, 'k1', 'conflict');
    expect(d.reason).toBe('ambiguous-comment');
    expect(createZoteroLinkPlan(bib, matching).updatedText).toBe(bib);
  });

  it('does not link on an identifier that is commented out', () => {
    const bib = '@article{k1,\n  title = {T},\n%  doi = {10.1000/abc}\n}\n';
    const plan = createZoteroLinkPlan(bib, matching);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('ambiguous-comment');
    expect(plan.updatedText).toBe(bib);
  });

  it('treats a percent inside a field value as data, not a comment', () => {
    for (const note of ['{50% off}', '"50% off"', '{50\\% off}']) {
      const bib = '@article{k1,\n  note = ' + note + ',\n  doi = {10.1000/abc}\n}\n';
      expect(createZoteroLinkPlan(bib, matching).summary.updates).toBe(1);
    }
  });

  it('refuses a concatenated field value', () => {
    // `parseBibtex` reads only the first atom, so `"10.1000/abc" # "def"` looks
    // like a match for 10.1000/abc when the real DOI is 10.1000/abcdef.
    const bib = '@article{k1,\n  doi = "10.1000/abc" # "def"\n}\n';
    const plan = createZoteroLinkPlan(bib, matching);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('concatenated-field');
    expect(plan.updatedText).toBe(bib);
  });

  it('treats a hash inside a field value as data', () => {
    const bib = '@article{k1,\n  note = {issue #3},\n  doi = {10.1000/abc}\n}\n';
    expect(createZoteroLinkPlan(bib, matching).summary.updates).toBe(1);
  });

  it('refuses an identifier field written twice with different values', () => {
    // The parser keeps the last occurrence, so without this the entry would
    // link on whichever value came last.
    const bib = '@article{k1,\n  doi = {10.1000/first},\n  doi = {10.1000/second}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { doi: '10.1000/first' }),
      item('BBBBBBBB', { doi: '10.1000/second' }),
    ]);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('duplicate-field');
    expect(plan.updatedText).toBe(bib);
  });

  it('allows a repeated identifier field whose values agree', () => {
    const bib = '@article{k1,\n  doi = {10.1000/abc},\n  doi = {10.1000/abc}\n}\n';
    expect(createZoteroLinkPlan(bib, matching).summary.updates).toBe(1);
  });

  it('allows a repeated field that decides nothing', () => {
    const bib = '@article{k1,\n  note = {a},\n  note = {b},\n  doi = {10.1000/abc}\n}\n';
    expect(createZoteroLinkPlan(bib, matching).summary.updates).toBe(1);
  });

  it('refuses identifier fields repeated on one line with different values', () => {
    // Nothing about the disagreement depends on the fields being on separate
    // lines; a line-anchored check would miss this one.
    const bib = '@article{k1, doi = {10.1000/first}, doi = {10.1000/second}}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { doi: '10.1000/first' }),
      item('BBBBBBBB', { doi: '10.1000/second' }),
    ]);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('duplicate-field');
    expect(plan.updatedText).toBe(bib);
  });

  it('does not count field-shaped text inside a value as a repeat', () => {
    // The `doi = {...}` here is prose inside a note, not a second field.
    const bib =
      '@article{k1,\n  note = {see doi = {10.1000/other} elsewhere},\n  doi = {10.1000/abc}\n}\n';
    expect(createZoteroLinkPlan(bib, matching).summary.updates).toBe(1);
  });

  it('refuses an identifier written as a string macro reference', () => {
    // `zotero-key = ABCD1234` names a macro defined elsewhere in the file.  Its
    // spelling is not its value, so matching the token as written would link
    // the entry to whatever item happens to share that name.
    const bib = '@string{ABCD1234 = "ZZZZZZZZ"}\n@article{k1,\n  zotero-key = ABCD1234\n}\n';
    const plan = createZoteroLinkPlan(bib, matching);
    const decision = decisionWithOutcome(plan.decisions, 'k1', 'conflict');
    expect(decision.reason).toBe('symbolic-field');
    expect(decision.detail).toBe('zotero-key');
    expect(plan.updatedText).toBe(bib);
  });

  it('does not read a field name out of the middle of a longer one', () => {
    // `_doi` is a field name BibTeX reads whole; starting a name at the
    // embedded `d` would report a `doi` the entry does not have.  The
    // exhaustive sweep of name-leading characters lives with
    // scanBibtexEntryBody in bibtex-parser.test.ts; this holds the decision
    // layer to the walk's reading.
    const bib = '@article{k1, _doi = {10.1000/abc}}\n';
    const plan = createZoteroLinkPlan(bib, matching);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'unmatched').reason).toBe('no-match');
    expect(plan.updatedText).toBe(bib);
  });

  it('does not match on an identifier that is inside another value', () => {
    // `{"}` protects a literal quote, so the whole run is one note.  The field
    // regex, which does not track that, recovers a `doi` the entry does not
    // have at its own level; matching must follow the walk, not the regex.
    const bib = '@article{k1,\n  note = "a {"} doi = {10.1000/abc} b"\n}\n';
    const plan = createZoteroLinkPlan(bib, matching);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'unmatched').reason).toBe('no-match');
    expect(plan.updatedText).toBe(bib);
  });

  it('refuses an entry whose escaped braces cross', () => {
    // `\}` … `\{` closes in one place for biber and another for classic
    // bibtex: one note to the first, a note plus a DOI field to the second.
    const bib = '@article{k1,\n  note = {x \\} doi = {10.1000/abc}, \\{ y}\n}\n';
    const plan = createZoteroLinkPlan(bib, [...matching, item('EEEEEEEE', { citationKey: 'k1' })]);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('entry-not-editable');
    expect(plan.updatedText).toBe(bib);
  });

  it('refuses an entry whose quoted value holds an escaped brace', () => {
    // BibTeX counts `\{` as a brace, so the note's `"` after b is in a group
    // and the note reads on to y's last `"`: the parser has no DOI field,
    // where a reader that skips `\{` has the note, a DOI and y.
    const bib = '@article{k1,\n  note = "a \\{ b",\n  doi = {10.1000/abc},\n  y = "c \\} d"\n}\n';
    const plan = createZoteroLinkPlan(bib, matching);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('entry-not-editable');
    expect(plan.updatedText).toBe(bib);
  });

  it('refuses a quoted value holding an unmatched closing brace', () => {
    // BibTeX itself reports unbalanced braces here, so the value has no end
    // every reader agrees on.
    const bib = '@article{k1, note = "a } b"}\n';
    const plan = createZoteroLinkPlan(bib, [item('EEEEEEEE', { citationKey: 'k1' })]);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('entry-not-editable');
    expect(plan.updatedText).toBe(bib);
  });

  it('reports ambiguity when one ISBN field names two different items', () => {
    const bib = '@article{k1,\n  isbn = {978 0 306 40615 7 0306406152}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { isbn: '9780306406157' }),
      item('BBBBBBBB', { isbn: '0306406152' }),
    ]);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'ambiguous').candidates.length).toBe(2);
    expect(plan.updatedText).toBe(bib);
  });

  it('treats a bare number as a literal, not a macro', () => {
    const bib = '@article{k1,\n  year = 2020,\n  pmid = 12345678,\n  doi = {10.1000/abc}\n}\n';
    expect(createZoteroLinkPlan(bib, matching).summary.updates).toBe(1);
  });
});

describe('entries that cannot be edited by offset', () => {
  it('refuses a duplicated citation key', () => {
    const bib =
      '@article{dup,\n  doi = {10.1000/a}\n}\n\n@article{dup,\n  doi = {10.1000/b}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { doi: '10.1000/a' }),
      item('BBBBBBBB', { doi: '10.1000/b' }),
    ]);
    expect(plan.decisions.length).toBe(2);
    for (const d of plan.decisions) {
      expect(d.outcome).toBe('conflict');
      if (d.outcome !== 'conflict') throw new Error('unreachable');
      expect(d.reason).toBe('duplicate-bibtex-key');
    }
    expect(plan.updatedText).toBe(bib);
  });

  it('refuses an entry whose value holds an escaped closing brace', () => {
    // BibTeX implementations disagree about whether `\}` is structural, so the
    // entry's range ends in a different place depending on who is reading.
    // Splicing into it put the new fields inside the note value.  The
    // following entry is unaffected: only the ambiguous one is declined.
    const bib =
      '@article{k1,\n  doi = {10.1000/a},\n  note = {literal \\} brace},\n  title = {T}\n}\n' +
      '@article{k2,\n  doi = {10.1000/b}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { doi: '10.1000/a' }),
      item('BBBBBBBB', { doi: '10.1000/b' }),
    ]);
    expect(decisionWithOutcome(plan.decisions, 'k1', 'conflict').reason).toBe('entry-not-editable');
    expect(plan.updatedText).toContain('note = {literal \\} brace},\n  title = {T}\n}');
    expect(decisionWithOutcome(plan.decisions, 'k2', 'update').target.key).toBe('BBBBBBBB');
  });

  it('links an entry whose escaped braces balance', () => {
    const bib = '@article{k1,\n  doi = {10.1000/a},\n  title = {A \\{b\\} c}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('AAAAAAAA', { doi: '10.1000/a' })]);
    expect(plan.summary.updates).toBe(1);
    expect(plan.updatedText).toContain('title = {A \\{b\\} c},');
  });

  it('refuses the whole file when the scanner lost its place', () => {
    const bib = '@article{broken,\n  title = {Unclosed\n\n@article{k1,\n  doi = {10.1000/abc}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    expect(plan.blocked).toBe('unparsable-bibliography');
    expect(plan.decisions).toEqual([]);
    expect(plan.updatedText).toBe(bib);
    expect(plan.changed).toBe(false);
  });
});

describe('rewriting', () => {
  it('leaves every other byte of the file alone', () => {
    const bib =
      '% a comment\n' +
      '@string{jrn = "Journal"}\n\n' +
      '@article{first,\n  title = {Untouched},\n  note = {no identifiers}\n}\n\n' +
      '@article{second,\n  doi = {10.1000/abc}\n}\n\n' +
      '@book{third,\n  title = {Also untouched}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    expect(plan.summary.updates).toBe(1);
    // Everything before and after the edited entry survives verbatim.
    const [before, after] = bib.split('@article{second,');
    expect(plan.updatedText.startsWith(before)).toBe(true);
    expect(plan.updatedText.endsWith(after.slice(after.indexOf('\n\n@book')))).toBe(true);
  });

  it('is idempotent — a second run over its own output changes nothing', () => {
    const bib = '@article{k1,\n  doi = {10.1000/abc}\n}\n';
    const items = [item('ABCD1234', { doi: '10.1000/abc' })];
    const first = createZoteroLinkPlan(bib, items);
    expect(first.changed).toBe(true);
    const second = createZoteroLinkPlan(first.updatedText, items);
    expect(second.changed).toBe(false);
    expect(second.updatedText).toBe(first.updatedText);
    expect(second.summary.preserved).toBe(1);
  });

  it('matches the indentation the entry already uses', () => {
    const bib = '@article{k1,\n    doi = {10.1000/abc}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    expect(plan.updatedText).toContain('\n    zotero-key = {ABCD1234},');
  });

  it('keeps CRLF entries on CRLF', () => {
    const bib = '@article{k1,\r\n  doi = {10.1000/abc}\r\n}\r\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    expect(plan.updatedText).toContain('\r\n  zotero-key = {ABCD1234},\r\n');
    // No bare LF was introduced anywhere.
    expect(/[^\r]\n/.test(plan.updatedText)).toBe(false);
  });

  it('takes the document EOL for a single-line entry', () => {
    const bib = '@article{a,\r\n  title = {Multi}\r\n}\r\n\r\n@book{k1, doi = {10.1000/abc}}\r\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    expect(/[^\r]\n/.test(plan.updatedText)).toBe(false);
  });

  it('edits several entries without disturbing each other\'s offsets', () => {
    const bib =
      '@article{a,\n  doi = {10.1000/a}\n}\n\n' +
      '@article{b,\n  title = {No identifiers}\n}\n\n' +
      '@article{c,\n  doi = {10.1000/c}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { doi: '10.1000/a' }),
      item('CCCCCCCC', { doi: '10.1000/c' }),
    ]);
    expect(plan.summary.updates).toBe(2);
    const reparsed = parseBibtex(plan.updatedText);
    expect(reparsed.get('a')?.zoteroKey).toBe('AAAAAAAA');
    expect(reparsed.get('b')?.zoteroKey).toBeUndefined();
    expect(reparsed.get('c')?.zoteroKey).toBe('CCCCCCCC');
  });

  it('produces entries the parser reads back with both Zotero fields agreeing', () => {
    const bib = '@article{k1,\n  doi = {10.1000/abc}\n}\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    const entry = parseBibtex(plan.updatedText).get('k1')!;
    expect(entry.zoteroKey).toBe('ABCD1234');
    expect(entry.zoteroUri).toBe(GROUP + 'ABCD1234');
    expect(entry.fields.get('zotero-key')).toBe('ABCD1234');
    expect(entry.fields.get('zotero-uri')).toBe(GROUP + 'ABCD1234');
  });

  it('handles a paren-delimited entry', () => {
    const bib = '@article(k1,\n  doi = {10.1000/abc}\n)\n';
    const plan = createZoteroLinkPlan(bib, [item('ABCD1234', { doi: '10.1000/abc' })]);
    expect(plan.updatedText).toContain('zotero-key = {ABCD1234}');
    expect(plan.updatedText.trimEnd().endsWith(')')).toBe(true);
    expect(parseBibtex(plan.updatedText).get('k1')?.zoteroKey).toBe('ABCD1234');
  });

});

describe('summary', () => {
  it('counts one decision per entry, by outcome and tier', () => {
    const bib =
      '@article{ck,\n  title = {By citation key}\n}\n\n' +
      '@article{doi1,\n  doi = {10.1000/abc}\n}\n\n' +
      '@article{linked,\n  zotero-key = {LLLLLLLL},\n  zotero-uri = {' + GROUP + 'LLLLLLLL}\n}\n\n' +
      '@article{amb,\n  doi = {10.1000/dup}\n}\n\n' +
      '@article{bad,\n  zotero-uri = {nope}\n}\n\n' +
      '@article{none,\n  title = {Nothing}\n}\n';
    const plan = createZoteroLinkPlan(bib, [
      item('AAAAAAAA', { citationKey: 'ck' }),
      item('BBBBBBBB', { doi: '10.1000/abc' }),
      item('CCCCCCCC', { doi: '10.1000/dup' }),
      item('DDDDDDDD', { doi: '10.1000/dup' }),
    ]);
    expect(plan.summary).toEqual({
      totalEntries: 6,
      updates: 2,
      preserved: 1,
      ambiguous: 1,
      conflicts: 1,
      unmatched: 1,
      updatesByTier: {
        'existing': 0,
        'citation-key': 1,
        'doi': 1,
        'isbn-pmid': 0,
        'url': 0,
        'metadata': 0,
      },
    });
  });

  it('reports an empty bibliography without blocking it', () => {
    const plan = createZoteroLinkPlan('', [item('ABCD1234')]);
    expect(plan.blocked).toBeUndefined();
    expect(plan.summary.totalEntries).toBe(0);
    expect(plan.changed).toBe(false);
  });
});

describe('family names in metadata matches', () => {
  for (const [written, family, other] of [
    ['Gabriel {García Márquez}', 'García Márquez', 'Márquez'],
    ['Jane~Doe', 'Doe', 'Janedoe'],
    ['van~der Berg, Jane', 'van der Berg', 'Vander'],
    ['{World~Health Organization}', 'World Health Organization', 'Worldhealth'],
  ]) {
    it('matches ' + written + ' to ' + family + ' when the year and title agree with both records', () => {
      const bib = '@book{study, author={' + written + '}, title={Studies}, year={2020}}';
      const plan = createZoteroLinkPlan(bib, [other, family].map((author, k) =>
        item(k ? 'BBBBBBBB' : 'AAAAAAAA', { author, title: 'Studies', year: '2020' })));
      expect(decisionWithOutcome(plan.decisions, 'study', 'update').target.key).toBe('BBBBBBBB');
    });
  }
});
