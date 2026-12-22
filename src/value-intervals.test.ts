import { describe, expect, spyOn, test } from 'bun:test';
import { fastestRun, growthOverSixteenfold, GROWTH_LIMIT } from './test-timing';
import * as names from './value-names';
import * as XLSX from '@e965/xlsx';
import JSZip from 'jszip';
import { readTablesEagerly, readValues, resolveValue, shownValue, type ValueSet } from './values';
import { parseCsv } from './csv-parser';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { createMarkdownItWithPlugin } from './test-helpers';
import { scanValues } from './lsp/crossref-language';
import { findValueProblems, getValueCompletionContext, valueCompletions, valueHoverMarkdown } from './lsp/value-language';

const documentPath = '/paper/paper.md';
function resolver(files: Record<string, string | Uint8Array>) {
  return {
    resolveRelative: (_: string, relative: string) => relative,
    readFile(path: string) {
      const data = files[path];
      return typeof data === 'string' ? new TextEncoder().encode(data) : data ?? null;
    },
  };
}

function read(file: string, data: string | Uint8Array, extra = '') {
  return readValues('---\nvalues: ' + file + extra + '\n---\n', documentPath, resolver({ [file]: data }));
}
const json = (age: unknown, extra = '') => read('r.json', JSON.stringify({ age }), extra);
const csv = (body: string, extra = '') => read('r.csv', body, extra);
const show = (set: ValueSet, key = 'age', format = 'est-ci', options: Record<string, string> = {}) =>
  shownValue(set, key, { format, ...options });

describe('reading one cell', () => {
  for (const [expected, inputs] of [
    ['0.9 to 1.5', ['0.9 to 1.5', '0.9 TO 1.5', '0.9-1.5', '0.9 - 1.5', '0.9–1.5', '(0.9 to 1.5)', '(0.9-1.5)',
      '(0.9 - 1.5)', '[0.9–1.5]', '(0.9, 1.5)', '[0.9, 1.5]', '(0.9; 1.5)', '(0.9,1.5)', '95% CI 0.9 to 1.5',
      '95% CI: 0.9–1.5', '95%CI:0.9-1.5', '95 % CI 0.9-1.5', '0.9 1.5', '0.9, 1.5']],
    ['0.90 to 1.50', ['95% CI [0.90, 1.50]']],
    ['-344.7 to -133.0', ['[-344.7,-133.0]']],
    ['-0.52 to -0.08', ['-0.52 -0.08']],
    ['−0.52 to −0.08', ['–0.52 –0.08']],
    ['-344.68 to -133.03', ['[-344.68  -133.03]']],
    ['0 to 100', ['0 100', '[0 100]']],
    ['5 to 250', ['[5  250]']],
    ['−0.5 to −0.1', ['–0.5 – –0.1', '−0.5–−0.1']],
    ['-0.5 to -0.1', ['-0.5--0.1']],
    ['-0.5 to 0.1', ['-0.5-0.1']],
    ['1,234 to 2,345', ['(1,234, 2,345)']],
  ] as const) {
    for (const input of inputs) test(input, () => {
      expect(show(json(input), 'age', 'ci')).toEqual({ text: expected });
      expect(show(json(input), 'age', 'est').text).toBeUndefined();
    });
  }

  for (const [expected, inputs] of [
    ['1.2 (0.9 to 1.5)', ['1.2 [0.9  1.5]', '1.2 (0.9 to 1.5)', '1.2 (0.9–1.5)', '1.2 [0.9, 1.5]', '1.2 [0.9,1.5]',
      '1.2 (95% CI 0.9 to 1.5)', '1.2 (95% CI: 0.9-1.5)', '1.2 (CI 0.9 to 1.5)', '1.2 (95% CI, 0.9 to 1.5)',
      '1.2, 95% CI 0.9 to 1.5', '1.2 95% CI (0.9–1.5)', '1.2\u00a0(0.9–1.5)', '1.2 CI 0.9 to 1.5']],
    ['1.20 (0.90 to 1.50)', ['1.20 (95% CI, 0.90-1.50)', '1.20, 95% CI [0.90, 1.50]', '1.20\n(0.90–1.50)']],
    ['-0.3 (-0.5 to -0.1)', ['-0.3 (-0.5 to -0.1)']],
    ['−0.30 (−0.52 to −0.08)', ['–0.30 (–0.52 to –0.08)']],
    ['−.3 (−.5 to −.1)', ['−.3 (−.5 to −.1)']],
    ['41.2% (39.8% to 42.6%)', ['41.2% (39.8% to 42.6%)']],
    ['41.2% (39.8 to 42.6)', ['41.2% (39.8–42.6)']],
    ['41.2 (39.8% to 42.6%)', ['41.2 (39.8% to 42.6%)']],
    ['0.21*** (0.10 to 0.32)', ['0.21*** (0.10, 0.32)', '0.21 (0.10, 0.32)***']],
    ['1.2e-3 (1.0e-4 to 2.0e-3)', ['1.2e-3 (1.0e-4 to 2.0e-3)']],
    ['1.2e−3 (1e−4 to 2e−3)', ['1.2e−3 (1e−4–2e−3)']],
    ['41 (35 to 50)', ['41 (35–50)']],
  ] as const) {
    for (const input of inputs) test(input, () => expect(show(json(input))).toEqual({ text: expected }));
  }
  test.each(['12 345', '1 234.5', '-1 234.5', '0.21***', '1,234', '1\u202f234', '9\u2009345'])('one number %s', input => {
    expect(show(json(input), 'age', 'est')).toEqual({ text: input });
    expect(show(json(input), 'age', 'ci').text).toBeUndefined();
  });
  test.each(['0.9 -1.5', '0.9 –1.5', '(12 345)', '[5 250]', '1.2, 0.9 to 1.5', '0.21 (0.03)', '(0.03)',
    '(1,234,567)', '(1,234.50)', '0,95', '(1,50)', '(35,50)', '(1,2; 1,5)', '1,2–1,5', '1.5-0.9', '1.2 (0.9 to 1.5%)',
    '(39.8–42.6%)', '(12 0.9 to 1.5)', '1.2, 95 0.9 to 1.5', '0.21*** (0.10, 0.32)***', '(0.9 to 1.5]', 'n/a', 'NA', '',
    '0.9\n1.5', '0.9\u00a01.5', '0.9- 1.5', '0.9to1.5'])('rejects %p', input => {
    for (const format of ['est', 'ci']) {
      const result = show(json(input), 'age', format);
      expect(result.text).toBeUndefined();
      expect(result.warning).toBeTruthy();
    }
  });
  test('explains ambiguous separators, units and an estimate outside its bounds', () => {
    expect(show(json('95% (0.9–1.5)')).warning).toContain('outside');
    expect(show(json({ ci: '100 200' })).warning).toContain('grouped number');
    expect(show(json('[5 250]')).warning).toContain('two spaces');
    expect(show(json('0,95')).warning).toContain('decimal comma');
    expect(show(json('(39.8–42.6%)')).warning).toContain('one bound');
  });
});

describe('pairs and scales', () => {
  test('ambiguous equivalent headers name each lower/upper choice together', () => {
    const header = 'term,b,lower 95%,upper 95%,lower 95.0%,upper 95.0%\n';
    expect(show(csv(header + 'age,2,1,3,1,4'))).toEqual({
      warning: 'age: Several bound pairs fit (lower_95_/upper_95_ or lower_95.0_/upper_95.0_). Choose with est= or lo= and hi=.',
    });
    expect(show(csv(header + 'age,2,1,3,1,3'))).toEqual({ text: '2 (1 to 3)' });
  });

  test.each([
    'conf.low/conf.high', 'CI_low/CI_high', 'lower.CL/upper.CL', 'asymp.LCL/asymp.UCL', 'LowerCL/UpperCL',
    'ci.lb/ci.ub', 'mean_ci_lower/mean_ci_upper', 'lower_.95/upper_.95', 'Lower_95_/Upper_95_', 'l-95__CI/u-95__CI',
    'min95/max95', 'eti89_lb/eti89_ub', 'coef_lower_95_/coef_upper_95_', 'CrI_low/CrI_high', 'HRLowerCL/HRUpperCL',
    'LLCI/ULCI', 'BootLLCI/BootULCI', '2.5__/97.5__', '2.5_/97.5_', 'Q2.5/Q97.5', 'q5/q95', '10_/90_', '_0.025/0.975_',
    '5__/95__', '0/1', 'lower/upper', 'lo/hi', 'low/high', 'll/ul', 'lb/ub', 'lwr/upr', 'Lower_Bound/Upper_Bound',
    '.lower/.upper', 'or_lo/or_hi',
  ])('%s', pair => {
    const [lo, hi] = pair.split('/');
    expect(show(json({ OR: 2, [hi]: 3, [lo]: 1 }), 'age', 'ci').text).toBe('1 to 3');
  });
  test.each(['min/max', '25/75', 'mean0/mean1', 'other_lo/other_hi', 'predicted_lo/predicted_hi'])('rejects %s', pair => {
    const [lo, hi] = pair.split('/');
    const row = json({ predicted: 2, [lo]: 1, [hi]: 3 });
    expect(show(row).text).toBeUndefined();
    expect(show(row, 'age', 'est-ci', { lo, hi }).text).toBe('2 (1 to 3)');
  });
  test.each([
    ['broom', { effect: 'fixed', estimate: 2, 'conf.low': 1, 'conf.high': 3, q5: 0, q95: 4 }],
    ['confint', { Estimate: .1, OR: 2, '2.5 %': 1, '97.5 %': 3, lo: 0, hi: 4 }],
    ['gtsummary', { OR: 2, '**95% CI**': '1, 3' }],
    ['parameters', { Coefficient: 2, CI: .95, CI_low: 1, CI_high: 3 }],
    ['effectsize', { Glass_delta_adjusted: 2, CI_low: 1, CI_high: 3 }],
    ['emmeans', { emmean: 2, 'asymp.LCL': 1, 'asymp.UCL': 3 }],
    ['emtrends', { 'x.trend': 2, 'lower.CL': 1, 'upper.CL': 3 }],
    ['marginaleffects', { estimate: 2, contrast: '+1', predicted: 1.5, predicted_lo: 4, predicted_hi: 6, 'conf.low': 1, 'conf.high': 3 }],
    ['brms', { Estimate: 2, 'Q2.5': 1, 'Q97.5': 3 }],
    ['posterior', { mean: 2, median: 1.8, q5: 1, q95: 3 }],
    ['IQR', { mean: 1.8, median: 2, IQR: '1–3' }],
    ['SPSS', { B: 2, Beta: 1.8, '95.0% Confidence Interval for B Lower Bound': 1, '95.0% Confidence Interval for B Upper Bound': 3 }],
    ['SPSS logistic', { B: 1.8, 'Exp(B)': 2, '95% C.I.for EXP(B) Lower': 1, '95% C.I.for EXP(B) Upper': 3 }],
    ['SAS', { HazardRatio: 2, HRLowerCL: 1, HRUpperCL: 3 }],
    ['SAS Wald', { Estimate: 2, LowerWaldCL: 1, UpperWaldCL: 3 }],
    ['coxph', { 'exp(coef)': 2, 'exp(-coef)': 1.5, 'lower .95': 1, 'upper .95': 3 }],
    ['packed prefers separate bounds', { estimate: '2 (0.9 to 3.1)', low: 1, high: 3 }],
    ['packed scale', { estimate: 1.4, 'OR (95% CI)': '2 (1 to 3)' }],
    ['adjusted', { OR: 1.5, aOR: 2, 'Adjusted OR (95% CI)': '1 to 3' }],
    ['statsmodels', { mean: 2, mean_ci_lower: 1, mean_ci_upper: 3, obs_ci_lower: 0, obs_ci_upper: 4 }],
    ['list', { est: 2, ci: [1, 3] }],
    ['Excel duplicate bounds', { Coefficients: 2, 'Lower 95%': 1, 'Upper 95%': 3, 'Lower 95.0%': 1, 'Upper 95.0%': 3 }],
  ] as const)('%s', (_, row) => {
    expect(show(json(row))).toEqual({ text: '2 (1 to 3)' });
    expect(show(json(row), 'age', 'est')).toEqual({ text: '2' });
  });
});

describe('choosing only the parts requested', () => {
  test('ambiguity names the alternatives, with explicit choices', () => {
    const scales = json({ Estimate: 1, OR: 2.7, '2.5 %': .84, '97.5 %': 8.81 });
    expect(show(scales, 'age', 'est').warning).toContain('Estimate, OR');
    expect(show(scales, 'age', 'ci').text).toBe('0.84 to 8.81');
    expect(show(scales, 'age', 'est-ci', { est: 'OR' }).text).toBe('2.7 (0.84 to 8.81)');
    const ambiguous = json({ estimate: 2, CI: '[1, 3]', HDI: '[0, 4]' });
    expect(show(ambiguous).warning).toContain('ci=');
    expect(show(ambiguous, 'age', 'est').text).toBe('2');
    const pairs = json({ estimate: 2, lower90: 1, upper90: 3, lower95: 0, upper95: 4 });
    expect(show(pairs).warning).toContain('est=');
    expect(show(pairs, 'age', 'est').text).toBe('2');
    const lifelines = json({ coef: 1, 'exp(coef)': 2.7, 'coef lower 95%': 0, 'coef upper 95%': 2, 'exp(coef) lower 95%': 1, 'exp(coef) upper 95%': 7 });
    expect(show(lifelines).text).toBeUndefined();
    expect(show(lifelines, 'age', 'est-ci', { est: 'exp_coef_' }).text).toBe('2.7 (1 to 7)');
  });
  test('does not mix scales on the row or an estimate key', () => {
    const adjusted = json({ OR: 2, 'aOR (95% CI)': '1 to 3' });
    expect(show(adjusted).warning).toContain('est=');
    expect(show(adjusted, 'age.OR').warning).toContain('est=');
    expect(show(adjusted, 'age', 'ci').text).toBe('1 to 3');
    expect(show(adjusted, 'age', 'est-ci', { est: 'OR' }).text).toBe('2 (1 to 3)');
    expect(show(json({ estimate: 'Ref.', CI: '1 to 3' })).warning).toContain('Ref.');
    expect(show(json({ estimate: 5, CI: '1 to 3' })).warning).toContain('outside');
  });
  test('uses siblings, arrays, YAML and row-relative fields', () => {
    const set = read('r.yml', 'age:\n  estimate: 2\n  ci: [1, 3]\n  p.value: 0.003\n', '\nvalue-format-p: "{{{est}}} ({lo}, {hi}) p={p.value}"');
    expect(show(set, 'age.estimate', 'p', { digits: '2' }).text).toBe('{2.00} (1.00, 3.00) p=0.003');
    expect(show(set, 'age.ci', 'ci').text).toBe('1 to 3');
    expect(show(set, 'age', 'lo').text).toBe('1');
    expect(show(set, 'age', 'hi').text).toBe('3');
    expect(shownValue(set, 'age', {}).warning).toContain('format=est-ci');
    expect(show(set, 'age', 'P').warning).toContain('Unknown');
    expect(show(json({ estimate: 2, xx: 1, yy: 3 }), 'age.estimate', 'est-ci', { lo: 'xx', hi: 'yy' }).text).toBe('2 (1 to 3)');
  });
  test('defaults are per row and bounds replace one another as a unit', () => {
    const set = read('r.json', '{"age":{"x":2,"l":1,"u":3,"ci":"0 to 4"},"other":{"estimate":10,"lo":9,"hi":11}}', ' est=x lo=l hi=u');
    expect(show(set).text).toBe('2 (1 to 3)');
    expect(show(set, 'age', 'est-ci', { ci: 'ci' }).text).toBe('2 (0 to 4)');
    expect(show(set, 'other').text).toBe('10 (9 to 11)');
    expect(show(set, 'age', 'est-ci', { lo: 'l' }).warning).toContain('together');
    expect(show(set, 'age', 'est-ci', { est: 'z' }).text).toBeUndefined();
    expect(show(set, 'age', 'est-ci', { lo: 'missing', hi: 'gone', digits: 'bad' }).warning).toMatch(/missing.*gone.*digits/);
    expect(show(json({ estimate: 2, low: 3, high: 1 })).text).toBeUndefined();
  });
  test('a dotted key, repeated column or later file cannot complete a row', () => {
    expect(show(csv('term,estimate,lo,hi\nage,2,,\nage.group,,1,3')).text).toBeUndefined();
    expect(show(csv('term,0,0,1\nage,2,1,3'), 'age', 'ci').warning).toContain('rename');
    const set = readValues('---\nvalues: [a.json, b.json]\n---\n', documentPath, resolver({ 'a.json': '{"age":{"estimate":2}}', 'b.json': '{"age":{"lo":1,"hi":3}}' }));
    expect(show(set).text).toBeUndefined();
    expect(show(set, 'age.estimate').text).toBeUndefined();
  });
  test('reports mismatches in kind and known level', () => {
    const front = '\nvalue-format-ci: "95% CI {lo}–{hi}"';
    for (const row of ['90% CI 1–3', { q5: 1, q95: 3 }, { 'l-90% CI': 1, 'u-90% CI': 3 }, { CI: .9, CI_low: 1, CI_high: 3 }, { '.width': .9, '.lower': 1, '.upper': 3 }]) {
      expect(show(json(row, front), 'age', 'ci').warning).toContain('90%');
    }
    expect(show(json({ 'Median (IQR)': '41 (35–50)' }, front), 'age', 'ci').warning).toContain('IQR');
  });
});

describe('number display', () => {
  test.each([
    ['9,999.6', '10,000'], ['9 999.6', '10 000'], ['9\u00a0999.6', '10\u00a0000'], ['+9\u202f999.6†', '+10\u202f000†'],
  ])('regroups %s', (input, expected) => expect(show(json(input), 'age', 'est', { digits: '0' }).text).toBe(expected));
  test('inherits grouping, changes decimal marks, retains decorations and rounds negative zero', () => {
    expect(show(json('999.6 (950.2 to 1 040.8)'), 'age', 'est-ci', { digits: '0' }).text).toBe('1 000 (950 to 1 041)');
    expect(show(json('1,234.50 (1,100.20 to 1,400.80)', '\nvalue-decimal-mark: comma')).text).toBe('1.234,50 (1.100,20 to 1.400,80)');
    expect(show(json('−0.004 (−.05 to +.003)'), 'age', 'est-ci', { digits: '2' }).text).toBe('0.00 (−.05 to +.00)');
    expect(show(json('41.21% (39.83% to 42.62%)***', '\nvalue-digits: 1')).text).toBe('41.2%*** (39.8% to 42.6%)');
    expect(show(json('1.20 (0.9 to 1.5)', '\nvalue-digits: 1'), 'age', 'est-ci', { digits: 'source' }).text).toBe('1.20 (0.9 to 1.5)');
  });
});

describe('statistical tables', () => {
  test('esttab with Excel text, standard errors, intervals and a following model', () => {
    const set = csv('="",="(1)",="(2)"\n="age",="0.21***",="-224.0"\n,="(0.03)",="(2)"\n,="[0.10,0.32]",="[-344.7,-133.0]"\n');
    expect(show(set, 'age._1_').text).toBe('0.21*** (0.10 to 0.32)');
    expect(show(set, 'age._2_').text).toBe('-224.0 (-344.7 to -133.0)');
    expect(shownValue(set, 'B2', { format: 'est-ci' }, 'cell').text).toBe('0.21*** (0.10 to 0.32)');
    expect(shownValue(set, 'C4', {}, 'cell').text).toBe('[-344.7,-133.0]');
    expect(parseCsv('a,="b,c"', ',')).toEqual([['a', '="b', 'c"']]);
    expect(read('r.tsv', 'k\tv\nage\t="a""b"').values.get('age')).toEqual({ kind: 'string', text: 'a"b' });
  });
  test('etable, spanned headers and two possible continuation intervals', () => {
    expect(show(csv('term,model\nage,-225\n,[-344.68  -133.03]')).text).toBe('-225 (-344.68 to -133.03)');
    expect(show(csv('term,model\nage,2\n,[1  3]\n,[0  4]')).warning).toContain('Several');
    for (const header of ['[95% Conf.,Interval]', '[95% Conf.,', '95% CI']) expect(show(csv('term,Coef.,' + header + '\nage,2,1,3')).text).toBe('2 (1 to 3)');
  });
  test.each([
    ['regress', ',age,2.rep78,1.foreign#c.mpg', ['age', '2.rep78', '1.foreign_c.mpg']],
    ['logit', ',foreign:mpg,foreign:weight', ['mpg', 'foreign.mpg']],
    ['logistic', ',foreign,foreign\n,mpg,weight', ['mpg', 'foreign.mpg']],
    ['mlogit', ',one:mpg,two:mpg', ['one.mpg', 'two.mpg']],
    ['ologit', ',rep78:mpg,/:cut1', ['cut1', '_.cut1']],
    ['nbreg', ',rep78,rep78,/\n,mpg,weight,lnalpha', ['lnalpha', '_.lnalpha', 'rep78.mpg']],
  ] as const)('r(table) after %s', (model, header, keys) => {
    const set = csv(header + '\nb,2,2,2\nse,.1,.1,.1\nll,1,1,1\nul,3,3,3');
    for (const key of keys) expect(show(set, key).text).toBe('2 (1 to 3)');
    if (model === 'mlogit') expect(show(set, 'mpg').text).toBeUndefined();
  });
  test('modelsummary 2.6.0 output, single and named models, optional row names and gof', () => {
    for (const prefix of ['', ',']) {
      const body = ['part,term,statistic,(1)', 'estimates,wt,estimate,-3.878', 'estimates,wt,conf.int,"[-5.172, -2.584]"', 'gof,Num.Obs.,,32'];
      const set = csv(body.map((line, i) => (prefix && i ? i : '') + prefix + line).join('\n'));
      expect(show(set, 'wt').text).toBe('-3.878 (-5.172 to -2.584)');
      expect(show(set, 'wt._1_').text).toBe('-3.878 (-5.172 to -2.584)');
      expect(shownValue(set, 'Num.Obs_', {}).text).toBe('32');
      expect(show(set, 'Num.Obs_', 'est')).toEqual({ text: '32' });
    }
    const models = csv('part,term,statistic,A,B\nestimates,age,estimate,1,2\nestimates,age,conf.low,(0),(1)\nestimates,age,conf.high,(2),(3)\nestimates,age,std.error,(0.010),(0.030)', '\nvalue-format-se: "{est} ({lo} to {hi}) (SE {std.error})"');
    expect(shownValue(models, 'age.A', {})).toEqual({ text: '1' });
    expect(shownValue(models, 'age.B', {})).toEqual({ text: '2' });
    expect(models.values.has('age')).toBe(false);
    expect(show(models, 'age.B', 'se').text).toBe('2 (1 to 3) (SE 0.030)');
  });

  test('ToolPak header row, Excel dates, relative addresses and another sheet of column keys', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([['SUMMARY OUTPUT'], ['Regression Statistics', 2], [null, 'Coefficients', 'Lower 95%', 'Upper 95%'], ['age', 2.123, 1, 3, 45658]]);
    ws.B4.z = '0.00';
    ws.E4.z = 'yyyy';
    XLSX.utils.book_append_sheet(wb, ws, 'Table 2');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[], [], [null, 'age'], ['b', 2], ['ll', 1], ['ul', 3]]), 'Model2');
    const set = read('r.xlsx', new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), ' prefix=m header-row=3');
    expect(show(set, 'm.age').text).toBe('2.12 (1 to 3)');
    expect(show(set, 'm.Model2.age').text).toBe('2 (1 to 3)');
    expect(resolveValue(set, 'm.Model2.age', { format: 'ci' }).source?.cell).toBe('Model2!B3');
    expect(shownValue(set, 'm.table_2.b4', { format: 'est-ci', lo: 'C4', hi: 'model2.B6', digits: '3' }, 'cell').text).toBe('2.123 (1.000 to 3.000)');
    expect(shownValue(set, 'm.E4', { format: 'est' }, 'cell').text).toBeUndefined();
    expect(shownValue(set, 'm.E4', {}, 'cell').text).toBe('2025');
  });
});

describe('an interval beside its estimate', () => {
  test('a single address or named value finds the interval on either side in its own sheet', () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['term', 'Visit', 'limits'], ['age', 2, '0 to 4']]), 'Other');
    const sheet = XLSX.utils.aoa_to_sheet([
      ['term', 'Spring', 'limits', 'Autumn'],
      ['visits', .35, '30.9% to 39.4%', null],
      ['reading', null, '90% CI [3.5, 14.6]', 9.1],
    ]);
    sheet.B2.z = '0.0%';
    XLSX.utils.book_append_sheet(book, sheet, 'Table 1');
    const bytes = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
    const set = read('r.xlsx', bytes, ' prefix=m\nvalue-format-result: "{est} ({level}% CI {lo} to {hi})"');
    for (const [kind, spring, autumn] of [
      ['cell', 'm.table_1.b2', 'm.Table_1.D3'], ['var', 'm.Table_1.visits.Spring', 'm.Table_1.reading.Autumn'],
    ] as const) {
      expect(shownValue(set, spring, { format: 'est-ci' }, kind)).toEqual({ text: '35.0% (30.9% to 39.4%)' });
      expect(shownValue(set, autumn, { format: 'result' }, kind)).toEqual({ text: '9.1 (90% CI 3.5 to 14.6)' });
      expect(shownValue(set, autumn, { format: 'ci', ci: 'left', digits: '2' }, kind)).toEqual({ text: '3.50 to 14.60' });
      const result = resolveValue(set, spring, { format: 'est-ci', ci: 'right' }, kind);
      expect(result.warnings).toEqual([]);
      expect(result.parts.get('est')?.source.cell).toBe("'Table 1'!B2");
      for (const bound of ['lo', 'hi']) expect(result.parts.get(bound)?.source.cell).toBe("'Table 1'!C2");
    }
  });

  test('two neighbours need a choice unless only one contains the estimate', () => {
    const set = csv('term,first,score,second\nage,1 to 3,2,0 to 4\nsex,1 to 3,8,7 to 9');
    for (const [kind, age, sex] of [['cell', 'C2', 'C3'], ['var', 'age.score', 'sex.score']] as const) {
      const value = (key: string, options = {}) => shownValue(set, key, { format: 'est-ci', ...options }, kind);
      expect(value(age)).toEqual({ warning: expect.stringMatching(/ci=left.*ci=right/) });
      expect(value(age, { ci: 'left' })).toEqual({ text: '2 (1 to 3)' });
      expect(value(age, { ci: 'right' })).toEqual({ text: '2 (0 to 4)' });
      expect(value(sex)).toEqual({ text: '8 (7 to 9)' });
      expect(value(sex, { ci: 'left' }).warning).toContain('outside');
      expect(value(age, { format: 'est', ci: 'right' })).toEqual({ text: '2' });
      expect(shownValue(set, age, {}, kind)).toEqual({ text: '2' });
    }
  });

  test('uses physical columns and records, including a gap in a sheet and a multiline CSV record', () => {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([]);
    XLSX.utils.sheet_add_aoa(sheet, [['term', 'limits', 'score']], { origin: 'Y4' });
    XLSX.utils.sheet_add_aoa(sheet, [['age', '1–3', 2]], { origin: 'Y90' });
    XLSX.utils.book_append_sheet(book, sheet, 'Model 2.1');
    const extra = ' level=89\nvalue-format-test: "{est} ({level}% CI {lo} to {hi})"';
    try {
      for (const eager of [false, true]) {
        readTablesEagerly(eager);
        const set = read('r.xlsx', new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })), extra);
        for (const [kind, key] of [['cell', 'AA90'], ['var', 'Model_2.1.age.score']] as const) {
          expect(shownValue(set, key, { format: 'test' }, kind)).toEqual({ text: '2 (89% CI 1 to 3)' });
          expect(resolveValue(set, key, { format: 'est-ci' }, kind).parts.get('hi')?.source.cell).toBe("'Model 2.1'!Z90");
        }
        const table = csv('term,score,90% CI\n"first\nrow",3,2 to 4\nage,2,1 to 3', '\nvalue-format-test: "{est} ({level}% CI {lo} to {hi})"');
        for (const [kind, key] of [['cell', 'B3'], ['var', 'age.score']] as const) {
          expect(shownValue(table, key, { format: 'test' }, kind)).toEqual({ text: '2 (90% CI 1 to 3)' });
          expect(resolveValue(table, key, { format: 'ci', ci: 'right' }, kind).parts.get('lo')?.source.line).toBe(3);
        }
      }
    } finally {
      readTablesEagerly(false);
    }
  });

  test('row estimates, explicit mappings and existing intervals keep their sources', () => {
    const set = csv('term,estimate,limits,lo,hi\nage,2,1 to 3,0,4\nsex,2,1 to 3,,');
    expect(show(set)).toEqual({ text: '2 (0 to 4)' });
    expect(show(set, 'age.estimate', 'est-ci', { ci: 'right' })).toEqual({ text: '2 (1 to 3)' });
    expect(show(set, 'sex')).toEqual({ text: '2 (1 to 3)' });
    expect(show(set, 'sex', 'est-ci', { ci: 'left' }).text).toBeUndefined();
    expect(show(set, 'sex', 'est-ci', { ci: 'typo' }).warning).toContain('typo');
    expect(shownValue(set, 'B2', { format: 'est-ci', lo: 'D2', hi: 'E2' }, 'cell')).toEqual({ text: '2 (0 to 4)' });
    expect(show(csv('term,estimate,extra\nage,2 (0 to 4),1 to 3'), 'age.estimate')).toEqual({ text: '2 (0 to 4)' });
    expect(show(csv('term,estimate,extra\nage,2,1 to 3\n,0 to 4,'), 'age.estimate')).toEqual({ text: '2 (0 to 4)' });
    expect(show(csv('term,estimate,extra,right\nage,2,1 to 3,0 to 4'), 'age', 'est-ci', { ci: 'right' })).toEqual({ text: '2 (0 to 4)' });
  });

  test('uses the interval heading of the requested table when the same file is listed twice', () => {
    const files = resolver({ 'r.csv': 'term,score,95% CI\nterm,score,90% CI\nage,2,1 to 3' });
    const set = readValues('---\nvalues:\n  - r.csv prefix=a header-row=1\n  - r.csv prefix=b header-row=2\n---\n', documentPath, files);
    for (const [kind, key] of [['cell', 'B3'], ['var', 'age.score']] as const) {
      expect(shownValue(set, 'a.' + key, { format: 'apa-ci' }, kind).text).toContain('95% CI');
      expect(shownValue(set, 'b.' + key, { format: 'apa-ci' }, kind).text).toContain('90% CI');
    }
  });

  test('directions in completions and text are relative to an explicit estimate', () => {
    const set = csv('term,estimate,limits,adjusted,band\nage,2,1 to 3,8,6 to 9');
    for (const [kind, key, est] of [['cell', 'B2', 'D2'], ['var', 'age', 'adjusted']] as const) {
      const right = (options: string) => {
        const text = '{{< ' + kind + ' ' + key + ' format=est-ci ' + options;
        const ctx = getValueCompletionContext(text.replace('|', ''), text.indexOf('|'))!;
        return valueCompletions(set, ctx.prefix, kind, ctx).items.find(item => item.key === 'right')?.shown;
      };
      expect(right('est=' + est + ' ci=r|')).toBe('6 to 9');
      expect(right('ci=| est=' + est + ' >}}')).toBe('6 to 9');
      expect(right('ci=r|ight digits=1\test=' + est + ' >}}')).toBe('6 to 9');
      expect(right('ci=| >}} {{< ' + kind + ' ' + key + ' est=' + est + ' >}}')).toBe('1 to 3');
      expect(right('ci=|\n est=' + est)).toBe('1 to 3');
      expect(shownValue(set, key, { format: 'est-ci', est, ci: 'right' }, kind)).toEqual({ text: '8 (6 to 9)' });
    }
  });

  test('does not borrow another estimate’s interval or look through blanks or across files', () => {
    const set = csv('term,score,extra,more\nage,2,9 (8 to 10),\nsex,2,,1 to 3\nbmi,2,3 to 1,');
    for (const [i, term] of ['age', 'sex', 'bmi'].entries()) {
      expect(show(set, term + '.score').text).toBeUndefined();
      expect(shownValue(set, 'B' + (i + 2), { format: 'est-ci' }, 'cell').text).toBeUndefined();
    }
    const files = resolver({ 'one.csv': 'term,score\nage,2', 'two.csv': 'term,score,limits\nsex,2,1 to 3' });
    const both = readValues('---\nvalues: [one.csv, two.csv]\n---\n', documentPath, files);
    expect(shownValue(both, 'B2', { format: 'est-ci' }, 'cell').text).toBeUndefined();
    expect(show(both, 'age.score').text).toBeUndefined();
    expect(show(both, 'sex.score')).toEqual({ text: '2 (1 to 3)' });
    expect(show(json({ estimate: 2, extra: '1 to 3' })).text).toBeUndefined();
  });

  test('an age group is a label even under a blank heading, while a first column of limits can supply the interval', () => {
    for (const heading of ['Age group', '']) {
      const groups = csv(heading + ',score,limits\n18-24,20,19 to 21\n25-29,27,');
      expect(show(groups, '18-24.score')).toEqual({ text: '20 (19 to 21)' });
      expect(show(groups, '25-29.score').text).toBeUndefined();
      expect(shownValue(groups, 'B3', { format: 'est-ci' }, 'cell').text).toBeUndefined();
      expect(shownValue(groups, 'B3', { format: 'est-ci', ci: 'left' }, 'cell')).toEqual({ text: '27 (25 to 29)' });
    }
    for (const heading of ['Limits', '95% CI']) {
      expect(shownValue(csv(heading + ',score\n1 to 3,2'), 'B2', { format: 'est-ci' }, 'cell')).toEqual({ text: '2 (1 to 3)' });
    }
  });

  test('a missing or malformed interval cannot silently borrow the next model’s limits', () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      [null, 'M1', 'L1', 'M2', 'L2'],
      ['age', 2, '1 to 3', 2.5, null],
      ['sex', 2, '1 to 3', 2.5, '3 to 1'],
      ['wt', null, 2, '1 to 3', 2.5],
      ['18-24', 20, '19 to 21', null, null],
      ['25-29', 27, null, null, null],
    ]), 'Model');
    try {
      for (const eager of [false, true]) {
        readTablesEagerly(eager);
        const set = read('r.xlsx', new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })));
        for (const [address, key] of [['D2', 'age.M2'], ['D3', 'sex.M2'], ['C4', 'wt.L1']]) {
          expect(show(set, key).warning).toContain('ci=');
          expect(shownValue(set, address, { format: 'est-ci' }, 'cell').warning).toContain('ci=');
        }
        expect(show(set, 'age.M2', 'est-ci', { ci: 'left' })).toEqual({ text: '2.5 (1 to 3)' });
        expect(show(set, '18-24.M1')).toEqual({ text: '20 (19 to 21)' });
        expect(shownValue(set, 'B6', { format: 'est-ci' }, 'cell').text).toBeUndefined();
      }
    } finally {
      readTablesEagerly(false);
    }
    for (const heading of ['p.value', 'Std. Err.', 'Sig.', 't', 'z']) {
      const p = csv('term,score,limits,' + heading + '\nage,0.03,0.01 to 0.05,0.02');
      expect(show(p, 'age.score')).toEqual({ text: '0.03 (0.01 to 0.05)' });
      expect(shownValue(p, 'B2', { format: 'est-ci' }, 'cell')).toEqual({ text: '0.03 (0.01 to 0.05)' });
    }
  });

  test('the first column can be the competing estimate when there is no label column', () => {
    const set = csv('M1,L1,M2,L2\n2,1 to 3,2.5,');
    expect(shownValue(set, 'C2', { format: 'est-ci' }, 'cell').warning).toContain('also fits A2');
    expect(show(set, '2.M2').warning).toContain('also fits A2');
    expect(show(set, '2.M2', 'est-ci', { ci: 'left' })).toEqual({ text: '2.5 (1 to 3)' });
  });

  test('an explicit row ID is not a competing estimate, but an unlabelled number could be', () => {
    for (const key of ['id', 'Subject ID', 'key', 'Identifier']) {
      const set = csv(key + ',limits,score\n2,1 to 3,2.5');
      expect(shownValue(set, 'C2', { format: 'est-ci' }, 'cell')).toEqual({ text: '2.5 (1 to 3)' });
      expect(show(set, '2.score')).toEqual({ text: '2.5 (1 to 3)' });
    }
    expect(show(csv(',limits,score\n2,1 to 3,2.5'), '2.score').warning).toContain('also fits A2');
  });

  test('preview, editor and Word use the same source and keep the shortcode on import', async () => {
    const files = resolver({ 'r.tsv': 'term\tfirst\tscore\tsecond\nage\t1 to 3\t2\t0 to 4' });
    const src = '---\nvalues: r.tsv\n---\n\nAge {{< var age.score format=est-ci ci=left >}}.\n';
    const set = readValues(src, documentPath, files);
    for (const origin of ['var age.score', 'cell C2']) {
      const before = '{{< ' + origin + ' format=est-ci ci=';
      const context = getValueCompletionContext(before, before.length)!;
      expect(valueCompletions(set, '', context.shortcode, context).items.slice(0, 2)).toEqual([
        { key: 'left', shown: '1 to 3', where: 'r.tsv:2' }, { key: 'right', shown: '0 to 4', where: 'r.tsv:2' },
      ]);
    }
    expect(valueHoverMarkdown(set, scanValues(src)[0])).toContain('`lo` from `B2`');
    const preview = createMarkdownItWithPlugin('github');
    preview.manuscriptEmbedResolver = files;
    expect(preview.render(src, { currentDocument: documentPath })).toContain('2 (1 to 3)');
    const { docx } = await convertMdToDocx(src, { documentPath, embedResolver: files, strictValues: true });
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml.match(/ADDIN MANUSCRIPT_VALUE/g)).toHaveLength(1);
    expect(xml).toContain('<w:t>2 (1 to 3)</w:t>');
    expect((await convertDocx(docx)).markdown).toBe(src);
  });
});

describe('Word, preview and the editor', () => {
  const embedResolver = resolver({ 'r.csv': 'term,estimate,conf.low,conf.high,p.value\nage,2,1,3,0.003' });
  const front = '---\nvalues: r.csv\nvalue-format-or: "{est} (95% CI {lo}–{hi})"\n---\n\n';
  const src = '{{< var age format=or digits=1 >}}';
  const text = front + 'Odds ' + src + '.\n';
  const set = readValues(text, documentPath, embedResolver);

  test('one field, an unchanged round trip and a coauthor edit', async () => {
    const { docx, warnings } = await convertMdToDocx(text, { documentPath, embedResolver });
    expect(warnings.filter(w => w.includes('age'))).toEqual([]);
    expect((await convertDocx(docx)).markdown).toBe(text);
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml.match(/ADDIN MANUSCRIPT_VALUE/g)).toHaveLength(1);
    expect(xml).toContain('<w:t>2.0 (95% CI 1.0–3.0)</w:t>');
    zip.file('word/document.xml', xml.replace('<w:t>2.0 (95% CI 1.0–3.0)</w:t>', '<w:t>2.1 (95% CI 1.0–3.0)</w:t>'));
    const edited = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(edited.markdown).toBe(front + 'Odds {~~' + src + '~>2.1 (95% CI 1.0–3.0)~~}.\n');
  });

  test('a missing part leaves the shortcode and the same warning in preview, diagnostics and Word', async () => {
    const bad = text.replace('digits=1', 'est=absent');
    const problems = findValueProblems(bad, set, scanValues(bad), true);
    expect(problems).toHaveLength(1);
    const md = createMarkdownItWithPlugin('github');
    md.manuscriptEmbedResolver = embedResolver;
    expect(md.render(text, { currentDocument: documentPath })).toContain('2.0 (95% CI 1.0–3.0)');
    const html = md.render(bad, { currentDocument: documentPath });
    expect(html).toContain(problems[0].message);
    expect(html).toContain('mm-missing-value');
    const { docx, warnings } = await convertMdToDocx(bad, { documentPath, embedResolver });
    expect(warnings).toContain(problems[0].message);
    expect((await convertDocx(docx)).markdown).toBe(bad);
  });

  test('completion and hover use the row, its template and each part’s actual source', () => {
    const complete = (before: string) => {
      const ctx = getValueCompletionContext(before, before.length)!;
      return valueCompletions(set, ctx.prefix, ctx.shortcode, ctx).items;
    };
    expect(complete('{{< var ag')).toContainEqual({ key: 'age', shown: 'format=est-ci → 2 (1 to 3)', where: 'r.csv:2' });
    expect(complete('{{< var age format=').map(i => i.key)).toEqual(['est', 'lo', 'hi', 'ci', 'est-ci', 'apa', 'apa-ci', 'nejm', 'nejm-ci', 'p', 'or']);
    expect(complete('{{< var age.estimate format=ci lo=conf.').map(i => i.key)).toEqual(['conf.low', 'conf.high']);
    const hover = valueHoverMarkdown(set, scanValues(text)[0]);
    expect(hover).toContain('95% CI');
    expect(hover).toContain('conf.low');
    expect(hover).toContain('r\\.csv:2');
    expect(resolveValue(set, 'age', { format: 'ci' }).source?.line).toBe(1);
  });

  test('invalid formats, a quote quick fix and bad mappings point to their own lines', () => {
    const source = ['---', 'values:', '  - r.csv est=typo', 'value-format-a: {est} # keep', 'value-format-b: ""',
      'value-format-c: "{est"', 'value-format-d: "}"', 'value-format-e: "{}"', 'value-format-f: "{est:bold}"',
      "value-format-ok: '{est}'", 'value-format-ok: "{hi}"', '---', ''].join('\n');
    const values = readValues(source, documentPath, embedResolver);
    const problems = findValueProblems(source, values, [], true);
    expect(problems.map(p => source.slice(p.start, p.end)).sort()).toEqual(source.split('\n').filter((_, i) => [2,3,4,5,6,7,8,10].includes(i)).sort());
    expect(problems.find(p => p.fix)?.fix).toBe('value-format-a: "{est}" # keep');
    expect(show(values, 'age', 'ok').text).toBe('2');
    expect(show(values, 'age', 'f').text).toBeUndefined();
  });
});

describe('source and ambiguity safeguards', () => {
  test('a forced text cell stays text and keeps embedded quotes', () => {
    const set = csv('k,v\nage,="1.20"\nx,="a""b"', '\nvalue-digits: 3');
    expect(shownValue(set, 'age', {}).text).toBe('1.20');
    expect(show(set, 'age', 'est').text).toBe('1.200');
    expect(shownValue(set, 'x', {}).text).toBe('a"b');
  });
  test('a cell with a blank key can still have a row below', () => {
    const set = csv('term,model\n,2\n,(.1)\n,[1  3]');
    expect(shownValue(set, 'b2', { format: 'est-ci' }, 'cell').text).toBe('2 (1 to 3)');
  });
  test('row hints and completion suggest only formats that resolve', () => {
    const estimates = csv('term,estimate,n\nage,2,32');
    expect(shownValue(estimates, 'age', {})).toEqual({ warning: 'age is a row. Try format=est.' });
    expect(valueCompletions(estimates, 'age').items).toContainEqual({ key: 'age', shown: 'format=est → 2', where: 'r.csv:2' });
    expect(shownValue(json({ lo: 1, hi: 3 }), 'age', {}).warning).toBe('age is a row. Try format=ci.');
    expect(shownValue(json({ label: 'Age' }), 'age', {}).warning).toBe('age is a row.');
    expect(show(csv(',age\nb,2'), 'b.age').warning).toContain('Try age with format=est.');
  });

  test('the column key has the header source and a hint from the coefficient', () => {
    const set = csv(',age\nb,2\nll,1\nul,3');
    expect(show(set, 'b.age').warning).toContain('age with format=est-ci');
    expect(resolveValue(set, 'age', { format: 'ci' }).source?.line).toBe(0);
    expect(valueCompletions(set, 'ag').items[0].where).toBe('r.csv:1');
  });
  test('a long malformed grouped number cannot retry each space as a separator', () => {
    expect(show(json('1' + ' 234'.repeat(100_000) + '!'), 'age', 'ci').text).toBeUndefined();
    expect(show(json('1 2000'), 'age', 'ci').text).toBe('1 to 2000');
  });
  test('a nearly complementary decimal percentile is not a match', () => {
    expect(show(json({ estimate: 2, '0.025': 1, '0.97500000000001': 3 })).text).toBeUndefined();
    expect(show(json({ estimate: 2, '0.0250': 1, '0.975': 3 })).text).toBe('2 (1 to 3)');
  });
  test('a repeated high field cannot select an estimate or supply just the low bound', () => {
    const set = csv('term,Estimate,OR,lo,hi,hi\nage,1,2,0,1.5,3');
    expect(show(set, 'age', 'lo').warning).toContain('rename');
    expect(show(set, 'age', 'est').text).toBeUndefined();
  });
  test('a bad override cannot display the built-in format, and a field-only template needs no parts', () => {
    const set = json({ estimate: 'Ref.', ci: '1–3', note: 'uncertain' }, '\nvalue-format-ci: {lo} to {hi}\nvalue-format-note: "{note}"');
    expect(show(set, 'age', 'ci').text).toBeUndefined();
    expect(show(set, 'age', 'note')).toEqual({ text: 'uncertain' });
  });
  test('no quote fix from a parent can land in a section', () => {
    const set = json(1, '\nvalue-format-test: {est}');
    expect(findValueProblems('---\ntitle: Other\nauthor: Me\n---\n', set, [], true)).toEqual([]);
  });
});

describe('formatted value provenance', () => {
  test('a plain dotted value wins over a list in the same file in either order', () => {
    for (const body of ['{"age":{"ci":[1,3]},"age.ci":"8 to 10"}', '{"age.ci":"8 to 10","age":{"ci":[1,3]}}']) {
      const set = read('r.json', body);
      expect(shownValue(set, 'age.ci', {})).toEqual({ text: '8 to 10' });
      expect(show(set, 'age.ci', 'ci')).toEqual({ text: '8 to 10' });
      expect(show(set, 'age', 'ci')).toEqual({ text: '1 to 3' });
      expect(set.warnings).toEqual([]);
    }
  });

  test('a same-file row cannot supply parts or fields for an unrelated scalar', () => {
    const set = read('r.json', '{"age":{"x":5},"age.x":{"estimate":2,"lo":1,"hi":3}}', '\nvalue-format-note: "{estimate}"');
    expect(show(set, 'age.x', 'est')).toEqual({ text: '5' });
    expect(show(set, 'age.x', 'ci').warning).toContain('No bounds');
    expect(show(set, 'age.x', 'note').warning).toContain('Missing field');
  });

  test('a failed scalar format points to the later row and suggests a prefix', () => {
    const set = readValues('---\nvalues: [a.json, b.csv]\n---\n', documentPath,
      resolver({ 'a.json': '{"age":5}', 'b.csv': 'term,estimate,lo,hi\nage,2,1,3' }));
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'age', {})).toEqual({ text: '5' });
    expect(show(set, 'age', 'est')).toEqual({ text: '5' });
    expect(show(set)).toEqual({ warning: expect.stringMatching(/No bounds.*b\.csv.*age.*prefix=/) });
  });

  test('an estimate takes siblings only from its own parent', () => {
    const set = read('r.json', '{"age":{"estimate":2,"lo":1,"hi":3},"age.estimate":{"lo":0,"hi":4}}');
    expect(show(set, 'age.estimate')).toEqual({ text: '2 (1 to 3)' });
    const unrelated = read('r.json', '{"age":{"x":2},"age.x":{"lo":0,"hi":4}}');
    expect(show(unrelated, 'age.x').text).toBeUndefined();
  });

  test('only a formatted use warns when its row would change the plain value’s file', () => {
    const files = resolver({ 'a.json': '{"age":"5 (3 to 6)"}', 'b.json': '{"age":{"estimate":100,"lo":90,"hi":110}}' });
    for (const order of ['a.json, b.json', 'b.json, a.json']) {
      const set = readValues('---\nvalues: [' + order + ']\n---\n', documentPath, files);
      expect(shownValue(set, 'age', {})).toEqual({ text: '5 (3 to 6)' });
      expect(set.warnings).toEqual([]);
      if (order.startsWith('a')) expect(show(set)).toEqual({ text: '5 (3 to 6)' });
      else {
        expect(show(set).text).toBeUndefined();
        expect(show(set).warning).toMatch(/age.*a.json.*b.json/);
      }
    }
  });

  test.each([
    'term,estimate,conf.low,conf.high\nage,0.21,0.15,0.27',
    'stat,age,bmi\nmean,42,25\nsd,9,4',
  ])('row and column indexes leave plain values and warnings unchanged for %s', table => {
    const set = readValues('---\nvalues: [model.csv, desc.json]\n---\n', documentPath,
      resolver({ 'model.csv': table, 'desc.json': '{"age":42.3,"n":500}' }));
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'age', {})).toEqual({ text: '42.3' });
    expect(set.sources.get('age')).toEqual({ file: 'desc.json', line: 0 });
    expect(show(set, 'age', 'est').warning).toMatch(/age.*desc.json.*model.csv/);
  });

  test('shared terms in tables with different fields warn only about cell addresses', () => {
    const set = readValues('---\nvalues: [a.csv, b.csv]\n---\n', documentPath,
      resolver({ 'a.csv': 'term,estimate,lo,hi\nage,2,1,3', 'b.csv': 'term,mean,sd\nage,42,9' }));
    expect(set.warnings).toEqual(['Cells of b.csv have the addresses of cells of a.csv, which are used; give one of them a prefix=.']);
    expect(show(set)).toEqual({ text: '2 (1 to 3)' });
  });

  test('a column and a row in different files keep the first when neither has a plain value', () => {
    const files = resolver({ 'rt.csv': ',age,_cons\nb,0.21,1.5\nll,0.15,1.1\nul,0.27,1.9', 'r.json': '{"age":{"estimate":9,"lo":8,"hi":10}}' });
    const set = readValues('---\nvalues: [rt.csv, r.json]\n---\n', documentPath, files);
    expect(show(set)).toEqual({ text: '0.21 (0.15 to 0.27)' });
    expect(set.warnings).toEqual([]);
  });

  test.each([
    ['a.json', '{"age":{"ci":[1,3]}}', 'age.ci', '8 to 10', 'ci'],
    ['a.csv', 'term,95% CI,\nage,1,3', 'age._C', '9', 'est'],
  ])('a list or alias cannot switch the source of %s %s %s', (file, data, key, plain, format) => {
    const set = readValues('---\nvalues: [' + file + ', b.json]\n---\n', documentPath,
      resolver({ [file]: data, 'b.json': JSON.stringify({ [key]: format === 'est' ? 9 : plain }) }));
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, key, {})).toEqual({ text: plain });
    const result = resolveValue(set, key, { format });
    expect(result.text).toBeUndefined();
    expect(result.source?.file).toBe('b.json');
    expect(result.warnings.join(' ')).toContain(file);
    expect(result.warnings.join(' ')).toContain('b.json');
  });

  test('missing explicit mappings fail even for unused parts', () => {
    const set = csv('term,estimate,OR (95% CI)\nage,0.2,1.2 (1.1 to 1.4)', '\nvalue-format-note: "{estimate}"');
    for (const format of ['est', 'ci', 'note']) {
      const result = show(set, 'age', format, format === 'ci' ? { est: 'typo' } : { ci: 'typo' });
      expect(result.text).toBeUndefined();
      expect(result.warning).toContain('typo');
    }
  });

  test('positive scale qualifiers cannot select exp(-coef)', () => {
    const set = csv('term,exp(-coef),exp(coef) lower 95%,exp(coef) upper 95%\nage,0.8,0.5,1.5');
    expect(show(set).text).toBeUndefined();
    expect(show(set).warning).toContain('est=');
    expect(show(set, 'age', 'est-ci', { est: 'exp_-coef_' }).text).toBe('0.8 (0.5 to 1.5)');
  });

  test('repeated placeholders cannot expand past the text budget', () => {
    const set = json({ note: 'x'.repeat(1_048_576) }, '\nvalue-format-big: "' + '{note}'.repeat(512) + '"');
    const result = show(set, 'age', 'big');
    expect(result.text === undefined).toBe(true);
    expect(result.warning).toContain('MB');
  });
});

describe('additive table layouts', () => {
  test('a blank neighbour preserves the packed OR over a competing estimate', () => {
    const set = csv('term,estimate,OR (95% CI),,n\nage,0.2,1.22 (1.03 to 1.45),,100');
    expect(show(set, 'age', 'est')).toEqual({ text: '1.22' });
    expect(show(set, 'age', 'ci')).toEqual({ text: '1.03 to 1.45' });
    expect(show(set, 'age', 'est-ci', { ci: 'OR__95__CI_' })).toEqual({ text: '1.22 (1.03 to 1.45)' });
  });

  test.each([
    ['term,est,95% CI\nage,2,1 to 3,', 'est-ci', '2 (1 to 3)'],
    ['term,95% CI\nage,"1.2 (0.9 to 1.5)",', 'est-ci', '1.2 (0.9 to 1.5)'],
    ['term,95% CI,\nage,1 to 3', 'ci', '1 to 3'],
  ])('an empty trailing column preserves the interval in %s', (table, format, text) => {
    expect(show(csv(table), 'age', format)).toEqual({ text });
  });

  test('split and packed intervals can share a column', () => {
    const set = csv('term,est,95% CI\nage,2,1,3\nbmi,2,1 to 3,');
    expect(show(set, 'age')).toEqual({ text: '2 (1 to 3)' });
    expect(show(set, 'bmi')).toEqual({ text: '2 (1 to 3)' });
  });

  test('a packed estimate survives a split interval on another row', () => {
    const set = csv('term,estimate,OR (95% CI),,n\nbmi,0.4,1,2,200\nage,0.2,1.22 (1.03 to 1.45),,100');
    expect(show(set)).toEqual({ text: '1.22 (1.03 to 1.45)' });
    expect(shownValue(set, 'C3', { format: 'est' }, 'cell')).toEqual({ text: '1.22' });
  });

  test('normalised Stata confidence interval headers still span two columns', () => {
    expect(show(csv('term,b,_95__Conf_,Interval_\nage,2,1,3'))).toEqual({ text: '2 (1 to 3)' });
  });

  test('the row below the chosen estimate field gives its bounds on a multi-column row', () => {
    expect(show(csv('term,estimate,p\nage,0.21***,0.01\n,"[0.10,0.32]",'))).toEqual({ text: '0.21*** (0.10 to 0.32)' });
  });

  test('a repeated estimate column\'s row below is never read', () => {
    const set = csv('term,estimate,estimate\nage,2,8\n,1 to 3,7 to 9');
    expect(show(set, 'age', 'ci', { est: 'estimate' }).text).toBeUndefined();
    expect(show(set, 'age', 'ci').text).toBeUndefined();
  });

  test('an alias to a mapping in a YAML list is a row at the alias\'s line', () => {
    const set = read('r.yaml', 'base: &b\n  estimate: 2\n  lo: 1.5\n  hi: 2.5\nrows:\n  - estimate: 1\n    lo: 0.5\n    hi: 1.5\n  - *b\n');
    expect(show(set, 'rows.1')).toEqual({ text: '2 (1.5 to 2.5)' });
    expect(resolveValue(set, 'rows.1', { format: 'est-ci' }).source?.line).toBe(8);
  });

  test('each mapping in a YAML list is a row at its own line', () => {
    const set = read('r.yaml', 'rows:\n  - estimate: 1\n    lo: 0.5\n    hi: 1.5\n  - estimate: 2\n    lo: 1.5\n    hi: 2.5\n');
    expect(show(set, 'rows.1')).toEqual({ text: '2 (1.5 to 2.5)' });
    expect(resolveValue(set, 'rows.1', { format: 'est-ci' }).source?.line).toBe(4);
  });

  test('a column whose name only starts with interval is not a spanned header\'s partner', () => {
    expect(show(csv('term,estimate,CI,interval_width,lower,upper\nage,2,0.95,2,1,3'))).toEqual({ text: '2 (1 to 3)' });
  });

  test.each(['NA', '', 'Inf'])('a spanned header reserves both bounds even when the upper cell is "%s"', upper => {
    const set = csv('term,95% CI\nbmi,3,4\nage,1,' + upper);
    expect(shownValue(set, 'age', {})).toEqual({ text: '1' });
    expect(show(set, 'bmi', 'ci')).toEqual({ text: '3 to 4' });
    expect(show(set, 'age', 'est')).toEqual({ warning: expect.stringContaining('No estimate') });
  });

  test('spanned bounds stay bounds through field names, aliases, addresses and mappings', () => {
    for (const [header, low, high] of [['95% CI,', '95__CI', '_C'], ['[95% Conf.,Interval]', '_95__Conf_', 'Interval_']]) {
      const set = csv('term,' + header + '\nage,1,3');
      for (const name of [low, high]) {
        expect(show(set, 'age.' + name, 'est').warning).toContain('No estimate');
        expect(show(set, 'age', 'est', { est: name }).warning).toContain('No estimate');
      }
      for (const address of ['B2', 'C2']) {
        expect(shownValue(set, address, { format: 'est' }, 'cell').warning).toContain('No estimate');
      }
    }
  });

  test.each(['CSV', 'XLSX'])('%s keeps a spanned bound as a plain shorthand only', kind => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['term', '95% CI'], ['age', 1, 3]]), 'Results');
    const set = kind === 'CSV' ? csv('term,95% CI\nage,1,3')
      : read('r.xlsx', new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
    expect(shownValue(set, 'age', {})).toEqual({ text: '1' });
    expect(show(set, 'age', 'ci')).toEqual({ text: '1 to 3' });
    for (const format of ['est-ci', 'est']) {
      const result = show(set, 'age', format);
      expect(result.text).toBeUndefined();
      expect(result.warning).toContain('No estimate');
    }
  });

  test('rejecting reversed bounds does not turn the first bound into an estimate', () => {
    const set = csv('term,95% CI\nage,3,1');
    expect(show(set, 'age', 'est').warning).toContain('No estimate');
    expect(show(set, 'age', 'ci').warning).toContain('exceeds');
  });

  test('a sparse spanned header adds no key for an absent cell', () => {
    const set = csv('term,95% CI\nage,1,3\nage._C,9');
    expect(shownValue(set, 'age._C', {})).toEqual({ text: '9' });
    expect(set.values.has('age._C._C')).toBe(false);
    expect(show(set, 'age', 'ci')).toEqual({ text: '1 to 3' });
  });

  test('spanned headers keep numbered blanks and the single-column value', () => {
    const blank = csv('term,95% CI,\nage,1,3');
    expect(shownValue(blank, 'age.2', {}).text).toBe('3');
    expect([...blank.values.keys()]).toEqual(['age.95__CI', 'age.2']);
    expect(show(blank, 'age', 'ci', { lo: '95__CI', hi: '_C' })).toEqual({ text: '1 to 3' });
    const sparse = csv('term,95% CI\nage,1,3');
    expect(shownValue(sparse, 'age', {}).text).toBe('1');
    expect(show(sparse, 'age', 'ci').text).toBe('1 to 3');
    const collision = csv('term,95% CI,,_C\nage,1,3,4');
    expect(shownValue(collision, 'age._C', {}).text).toBe('4');
    expect(show(collision, 'age', 'ci').text).toBe('1 to 3');
  });

  test('modelsummary terms and goodness of fit have plain values, sources, hover and completion', () => {
    const set = csv('part,term,statistic,(1)\nestimates,age,estimate,2\nestimates,age,conf.low,1\nestimates,age,conf.high,3\ngof,Num.Obs.,,32');
    for (const key of ['Num.Obs_', 'Num.Obs_._1_']) {
      expect(shownValue(set, key, {})).toEqual({ text: '32' });
      expect(resolveValue(set, key, {}).source).toEqual({ file: 'r.csv', line: 4 });
      const hover = valueHoverMarkdown(set, scanValues('{{< var ' + key + ' >}}')[0]);
      expect(hover).toContain('**32**');
      expect(hover).toContain('r\\.csv:5');
      expect(valueCompletions(set, 'Num').items).toContainEqual({ key, shown: '32', where: 'r.csv:5' });
    }
    for (const key of ['age', 'age._1_']) {
      expect(shownValue(set, key, {})).toEqual({ text: '2' });
      expect(resolveValue(set, key, {}).source).toEqual({ file: 'r.csv', line: 1 });
      expect(show(set, key)).toEqual({ text: '2 (1 to 3)' });
    }
    expect([...set.values.keys()].filter(k => k.startsWith('age'))).toEqual(['age', 'age._1_']);
  });

  test('modelsummary keys yield to ordinary keys in either file order', () => {
    const files = resolver({
      'model.csv': 'part,term,statistic,A\nestimates,age,estimate,2\ngof,Num.Obs.,,32',
      'data.json': '{"age":9,"Num.Obs_.A":100}',
    });
    for (const order of ['model.csv, data.json', 'data.json, model.csv']) {
      const set = readValues('---\nvalues: [' + order + ']\n---\n', documentPath, files);
      expect(set.warnings).toEqual([]);
      expect(shownValue(set, 'age', {})).toEqual({ text: '9' });
      expect(shownValue(set, 'Num.Obs_.A', {})).toEqual({ text: '100' });
      expect(set.sources.get('age')).toEqual({ file: 'data.json', line: 0 });
      expect(set.sources.get('Num.Obs_.A')).toEqual({ file: 'data.json', line: 0 });
      expect(shownValue(set, 'age.A', {})).toEqual({ text: '2' });
      expect(shownValue(set, 'Num.Obs_', {})).toEqual({ text: '32' });
    }
  });

  test('a modelsummary term wins over another term\'s statistic alias of the same name', () => {
    const set = csv('part,term,statistic,(1)\nestimates,age,estimate,2\nestimates,age,std.error,(0.3)\nestimates,age.std.error,estimate,5');
    expect(shownValue(set, 'age.std.error', {})).toEqual({ text: '5' });
    expect(shownValue(set, 'age.std.error._1_', {})).toEqual({ text: '5' });
    expect(show(set, 'age', 'est')).toEqual({ text: '2' });
  });

  test('a modelsummary term cannot replace a part key in the same file', () => {
    const set = csv('part,term,statistic,A\nestimates,gof,estimate,2\ngof,Num.Obs.,,32');
    expect(shownValue(set, 'gof.A', {})).toEqual({ text: '32' });
    expect(set.sources.get('gof.A')).toEqual({ file: 'r.csv', line: 2 });
    expect(set.warnings).toEqual([]);
    expect(shownValue(set, 'gof', {})).toEqual({ text: '2' });
  });

  test('modelsummary keeps the original part keys and raw cells', () => {
    const set = csv('part,term,statistic,A\ngof,Num.Obs.,,32\nestimates,age,estimate,(2)');
    expect(shownValue(set, 'gof.A', {}).text).toBe('32');
    expect(shownValue(set, 'estimates.A', {}).text).toBe('(2)');
    expect([...set.values.keys()]).toEqual([
      'gof.term', 'gof.statistic', 'gof.A', 'estimates.term', 'estimates.statistic', 'estimates.A',
      'Num.Obs_', 'Num.Obs_.A', 'age', 'age.A',
    ]);
    expect(shownValue(set, 'age.A', {}).text).toBe('2');
    expect(show(set, 'age.A', 'est')).toEqual({ text: '2' });
  });

  test('only Stata statistics add second-level headers alongside the first', () => {
    const sheet = csv('term,Model 1,Model 1\n,OR,CI\nage,2,1-3');
    expect(shownValue(sheet, 'age.Model_1', {}).text).toBe('2');
    expect(sheet.values.has('age.OR')).toBe(false);
    const stata = csv(',foreign,foreign\n,mpg,weight\nb,2,9\nll,1,8\nul,3,10');
    expect(shownValue(stata, 'b.foreign', {}).text).toBe('2');
    expect(stata.values.has('b.weight')).toBe(false);
    expect(show(stata, 'b.weight', 'est')).toEqual({ text: '9' });
    expect(show(stata, 'foreign.weight').text).toBe('9 (8 to 10)');
  });

  test('numeric row ids do not create percentile column rows', () => {
    const set = csv('id,amount\n' + Array.from({ length: 150 }, (_, i) => (i + 1) + ',3').join('\n'));
    expect(set.rows.has('amount')).toBe(false);
    expect(valueCompletions(set, 'amount').items).toEqual([]);
    expect(show(csv(',age\nestimate,2\n1,1\n99,3')).text).toBe('2 (1 to 3)');
  });
});

describe('interval analysis cost', () => {
  test('equivalent bound names stay grouped across scales on a wide row', () => {
    const headers = Array.from({ length: 1024 }, (_, i) => {
      const prefix = 'x' + i.toString(2).padStart(10, '0').replaceAll('0', '.').replaceAll('1', '_');
      return prefix + '_lo,' + prefix + '_hi';
    });
    const set = csv('term,estimate,x,' + headers.join(',') + '\nage,2,2' + ',1,3'.repeat(headers.length));
    expect(show(set, 'age', 'est')).toEqual({ text: '2' });
    expect([...names.pairs(headers.flatMap(h => h.split(',').map(names.fieldName)))].length).toBeLessThanOrEqual(headers.length);
    expect(show(set, 'age', 'est-ci', { est: 'x' })).toEqual({ text: '2 (1 to 3)' });
    const different = csv('term,x,' + headers.join(',') + '\nage,2' + ',1,3'.repeat(headers.length - 1) + ',1,4');
    expect(show(different, 'age', 'ci', { est: 'x' }).warning).toContain('Several bound pairs');
  });

  test('a long numeric header takes linear time to pair', () => {
    const growth = growthOverSixteenfold(size => {
      const prefix = '1_'.repeat(size);
      const fields = ['5', '95'].map(n => names.fieldName(prefix + n));
      return fastestRun(() => [...names.pairs(fields)]);
    }, 50);
    expect(growth).toBeLessThan(GROWTH_LIMIT);
  });

  test('only a formatted row runs pair analysis, once across scales', () => {
    const analysis = spyOn(names, 'pairs');
    try {
      const set = csv('term,OR,or_lo,or_hi,HR,hr_lo,hr_hi\nage,2,1,3,5,4,6\nother,1,0,2,4,3,5');
      expect(shownValue(set, 'age.OR', {}).text).toBe('2');
      expect(analysis).not.toHaveBeenCalled();
      expect(show(set, 'age', 'est-ci', { est: 'OR' }).text).toBe('2 (1 to 3)');
      expect(show(set, 'age', 'est-ci', { est: 'HR' }).text).toBe('5 (4 to 6)');
      expect(analysis).toHaveBeenCalledTimes(1);
    } finally {
      analysis.mockRestore();
    }
  });
});

describe('cell diagnostics and suggestions', () => {
  test('mapped addresses complete relative to the origin sheet and prefix', () => {
    const wb = XLSX.utils.book_new();
    for (const [sheet, lo] of [['First', 100], ['Second', 1]] as const) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['term', 'est', 'lo'], ['age', 2, lo]]), sheet);
    }
    const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
    for (const prefix of ['', 'm.']) {
      const set = read('r.xlsx', bytes, prefix && ' prefix=m');
      const complete = (name: string) => {
        const before = '{{< cell ' + prefix + 'second.B2 format=est-ci lo=' + name;
        const ctx = getValueCompletionContext(before, before.length)!;
        return valueCompletions(set, ctx.prefix, ctx.shortcode, ctx).items;
      };
      expect(complete('c')).toEqual([
        { key: 'C1', shown: 'lo', where: 'r.xlsx, Second!C1' },
        { key: 'C2', shown: '1', where: 'r.xlsx, Second!C2' },
      ]);
      expect(complete('First.C2')).toEqual([{ key: 'First.C2', shown: '100', where: 'r.xlsx, First!C2' }]);
    }
  });

  test('comma grouping has its own advice', () => {
    for (const text of ['(1,234,567)', '(1,234.50)']) {
      const warning = show(json(text), 'age', 'ci').warning;
      expect(warning).toContain('comma');
      expect(warning).not.toContain('two spaces');
    }
  });

  test('unreadable cell quotes stop at 80 characters', () => {
    const warning = show(json('x'.repeat(200))).warning;
    expect(warning).toContain('“' + 'x'.repeat(80) + '…”');
    expect(warning!.length).toBeLessThan(150);
  });
});
