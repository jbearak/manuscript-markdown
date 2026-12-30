// src/latex-to-omml.test.ts

import { describe, test, expect } from 'bun:test';
import JSZip from 'jszip';
import { latexToOmml } from './latex-to-omml';
import { convertMdToDocx } from './md-to-docx';
import { convertDocx } from './converter';
import { convertDocxToPdf } from './pdf-export';
import { GREEK_LETTERS, roundTrip } from './test-omml-helpers';

describe('latexToOmml', () => {
  test('empty input', () => {
    expect(latexToOmml('')).toBe('');
    expect(latexToOmml('   ')).toBe('');
  });

  test('simple text', () => {
    const result = latexToOmml('x');
    expect(result).toBe('<m:r><m:t>x</m:t></m:r>');
  });

  test('Greek letters', () => {
    const result = latexToOmml('\\alpha');
    expect(result).toBe('<m:r><m:t>α</m:t></m:r>');
    
    const result2 = latexToOmml('\\beta');
    expect(result2).toBe('<m:r><m:t>β</m:t></m:r>');
    
    const result3 = latexToOmml('\\Gamma');
    expect(result3).toBe('<m:r><m:t>Γ</m:t></m:r>');
  });

  test('\\mid renders as divides bar and round-trips', () => {
    const result = latexToOmml('p_{w \\mid m,y}');
    expect(result).toContain('∣');
    expect(result).not.toContain('\\mid');
    expect(roundTrip('a \\mid b')).toBe('a \\mid b');
  });

  test('fractions', () => {
    const result = latexToOmml('\\frac{a}{b}');
    expect(result).toBe('<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>');
  });

  test('superscripts', () => {
    const result = latexToOmml('x^{2}');
    expect(result).toBe('<m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>');
    
    const result2 = latexToOmml('x^2');
    expect(result2).toBe('<m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>');
  });

  test('scripts bind to the nearest preceding atom', () => {
    const result = latexToOmml('a+b^2');
    expect(result).toContain('<m:r><m:t>a</m:t></m:r><m:r><m:t>+</m:t></m:r><m:sSup><m:e><m:r><m:t>b</m:t></m:r></m:e>');
    expect(result).not.toContain('<m:sSup><m:e><m:r><m:t>a+b</m:t></m:r></m:e>');
  });

  test('scripts skip comment atoms and bind to the preceding real atom', () => {
    // % comment followed by a superscript — ^ should bind to x, not the comment
    const result = latexToOmml('x % note\n^2');
    expect(result).toContain('<m:sSup><m:e><m:r><m:t>x</m:t></m:r>');
    expect(result).toContain('<m:sup><m:r><m:t>2</m:t></m:r></m:sup>');
  });

  test('subscripts', () => {
    const result = latexToOmml('x_{i}');
    expect(result).toBe('<m:sSub><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub></m:sSub>');
    
    const result2 = latexToOmml('x_i');
    expect(result2).toBe('<m:sSub><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub></m:sSub>');
  });

  test('combined sub/superscripts', () => {
    const result = latexToOmml('x_{i}^{n}');
    expect(result).toBe('<m:sSubSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub><m:sup><m:r><m:t>n</m:t></m:r></m:sup></m:sSubSup>');
    
    const result2 = latexToOmml('x^{n}_{i}');
    expect(result2).toBe('<m:sSubSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub><m:sup><m:r><m:t>n</m:t></m:r></m:sup></m:sSubSup>');
  });

  test('square roots', () => {
    const result = latexToOmml('\\sqrt{x}');
    expect(result).toBe('<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad>');
    
    const result2 = latexToOmml('\\sqrt[3]{x}');
    expect(result2).toBe('<m:rad><m:deg><m:r><m:t>3</m:t></m:r></m:deg><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad>');
  });

  test('n-ary operators', () => {
    const result = latexToOmml('\\sum_{i=0}^{n}x_i');
    expect(result).toContain('<m:nary>');
    expect(result).toContain('<m:chr m:val="∑"/>');
    expect(result).toContain('<m:sub>');
    expect(result).toContain('<m:sup>');
    expect(result).toContain('<m:naryPr>');
    expect(result).toContain('<m:e><m:sSub><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub></m:sSub></m:e>');
    expect(result).not.toContain('<m:sSub><m:e><m:nary>');
  });

  test('delimiters', () => {
    const result = latexToOmml('\\left(x\\right)');
    expect(result).toBe('<m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/></m:dPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:d>');
  });

  test('delimiter parsing does not corrupt output when \\right is missing', () => {
    const result = latexToOmml('\\left(x');
    expect(result).toBe('<m:r><m:t>(</m:t></m:r><m:r><m:t>x</m:t></m:r>');
    expect(result).not.toContain('<m:d>');
  });

  test('delimiter parsing preserves trailing text after \\right delimiter', () => {
    const result = latexToOmml('\\left(a\\right)+c');
    expect(result).toContain('<m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/></m:dPr>');
    expect(result).toContain('</m:d><m:r><m:t>+</m:t></m:r><m:r><m:t>c</m:t></m:r>');
  });

  test('delimiter parsing handles scripts inside delimiters as math scripts', () => {
    const result = latexToOmml('\\left(x^2\\right)');
    expect(result).toContain('<m:d>');
    expect(result).toContain('<m:sSup>');
    expect(result).not.toContain('<m:t>^</m:t>');
  });

  test('accents', () => {
    const result = latexToOmml('\\hat{x}');
    expect(result).toBe('<m:acc><m:accPr><m:chr m:val="\u0302"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc>');
  });

  test('matrices', () => {
    const result = latexToOmml('\\begin{matrix}a & b\\\\c & d\\end{matrix}');
    expect(result).toContain('<m:m>');
    expect(result).toContain('<m:mr>');
    expect(result).toContain('<m:e>');
  });

  test('matrix cells support scripts', () => {
    const result = latexToOmml('\\begin{matrix}x^2 & y_i\\end{matrix}');
    expect(result).toContain('<m:sSup>');
    expect(result).toContain('<m:sSub>');
    expect(result).not.toContain('<m:t>^</m:t>');
    expect(result).not.toContain('<m:t>_</m:t>');
  });

  test('functions', () => {
    const result = latexToOmml('\\sin{x}');
    expect(result).toBe('<m:func><m:fName><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>x</m:t></m:r></m:e></m:func>');
    
    const result2 = latexToOmml('\\operatorname{custom}{x}');
    expect(result2).toBe('<m:func><m:fName><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>custom</m:t></m:r></m:fName><m:e><m:r><m:t>x</m:t></m:r></m:e></m:func>');
  });

  test('mathrm', () => {
    const result = latexToOmml('\\mathrm{text}');
    expect(result).toBe('<m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>text</m:t></m:r>');
  });

  test('mathcal produces calligraphic run', () => {
    const result = latexToOmml('\\mathcal{A}');
    expect(result).toBe('<m:r><m:rPr><m:scr m:val="script"/><m:sty m:val="p"/></m:rPr><m:t>A</m:t></m:r>');
  });

  test('mathcal with multiple characters', () => {
    const result = latexToOmml('\\mathcal{OL}');
    expect(result).toContain('<m:scr m:val="script"/>');
    expect(result).toContain('OL');
  });

  test('mathrm does not double-escape XML entities', () => {
    const result = latexToOmml('\\mathrm{A&B}');
    expect(result).toBe('<m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>A&amp;B</m:t></m:r>');
  });

  test('operatorname does not double-escape XML entities', () => {
    const result = latexToOmml('\\operatorname{A&B}{x}');
    expect(result).toBe('<m:func><m:fName><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>A&amp;B</m:t></m:r></m:fName><m:e><m:r><m:t>x</m:t></m:r></m:e></m:func>');
  });

  // LibreOffice takes these for signs and functions of its own without the mark
  test.each(['\\text{Sum}', '\\mathrm{int}', '\\mathbf{SUM}', '\\operatorname{int}(A)', '\\text{births in 2010}', '\\mathrm{Log}'])('%s is marked as text', latex => {
    expect(latexToOmml(latex)).toContain('<m:rPr><m:lit/><m:sty');
  });
  test.each(['\\text{if}', '\\mathrm{log}', '\\log x', '\\lim_x', '\\operatorname{logit}(p)', '\\text{ }', '\\int x', '\\sum x'])('%s is not', latex => {
    expect(latexToOmml(latex)).not.toContain('<m:lit/>');
  });

  test('fallback for unsupported', () => {
    const result = latexToOmml('\\unsupported{x}');
    expect(result).toBe('<m:r><m:rPr><m:lit/></m:rPr><m:t>\\unsupported</m:t></m:r><m:r><m:t>x</m:t></m:r>');
  });

  test('nested constructs', () => {
    const result = latexToOmml('\\frac{\\sqrt{x}}{y^{2}}');
    expect(result).toContain('<m:f>');
    expect(result).toContain('<m:rad>');
    expect(result).toContain('<m:sSup>');
  });

  // --- amsmath environments ---

  test('pmatrix', () => {
    const result = latexToOmml('\\begin{pmatrix}a & b\\\\c & d\\end{pmatrix}');
    expect(result).toContain('<m:d>');
    expect(result).toContain('<m:begChr m:val="("/>');
    expect(result).toContain('<m:endChr m:val=")"/>');
    expect(result).toContain('<m:m>');
    expect(result).toContain('<m:mr>');
  });

  test('bmatrix', () => {
    const result = latexToOmml('\\begin{bmatrix}a & b\\\\c & d\\end{bmatrix}');
    expect(result).toContain('<m:begChr m:val="["/>');
    expect(result).toContain('<m:endChr m:val="]"/>');
    expect(result).toContain('<m:m>');
  });

  test('Bmatrix', () => {
    const result = latexToOmml('\\begin{Bmatrix}a & b\\\\c & d\\end{Bmatrix}');
    expect(result).toContain('<m:begChr m:val="{"/>');
    expect(result).toContain('<m:endChr m:val="}"/>');
    expect(result).toContain('<m:m>');
  });

  test('vmatrix', () => {
    const result = latexToOmml('\\begin{vmatrix}a & b\\\\c & d\\end{vmatrix}');
    expect(result).toContain('<m:begChr m:val="|"/>');
    expect(result).toContain('<m:endChr m:val="|"/>');
    expect(result).toContain('<m:m>');
  });

  test('Vmatrix', () => {
    const result = latexToOmml('\\begin{Vmatrix}a & b\\\\c & d\\end{Vmatrix}');
    expect(result).toContain('<m:begChr m:val="\u2016"/>');
    expect(result).toContain('<m:endChr m:val="\u2016"/>');
    expect(result).toContain('<m:m>');
  });

  test('cases', () => {
    const result = latexToOmml('\\begin{cases}x+1 & x > 0\\\\0 & x \\leq 0\\end{cases}');
    expect(result).toContain('<m:d>');
    expect(result).toContain('<m:begChr m:val="{"/>');
    expect(result).toContain('<m:endChr m:val=""/>');
    expect(result).toContain('<m:eqArr>');
    expect(result).toContain('<m:e>');
  });

  test('aligned', () => {
    const result = latexToOmml('\\begin{aligned}a &= b\\\\c &= d\\end{aligned}');
    expect(result).toContain('<m:eqArr>');
    expect(result).toContain('<m:e>');
    // Should have two rows (two <m:e> elements)
    const eCount = (result.match(/<m:e>/g) || []).length;
    expect(eCount).toBe(2);
  });

  test('gathered', () => {
    const result = latexToOmml('\\begin{gathered}a + b\\\\c + d\\end{gathered}');
    expect(result).toContain('<m:eqArr>');
  });

  test('align maps to eqArr', () => {
    const result = latexToOmml('\\begin{align}a &= b\\end{align}');
    expect(result).toContain('<m:eqArr>');
  });

  test('equation strips wrapper', () => {
    const result = latexToOmml('\\begin{equation}E=mc^2\\end{equation}');
    expect(result).not.toContain('equation');
    expect(result).toContain('<m:r>');
  });

  test('alignat consumes column count', () => {
    const result = latexToOmml('\\begin{alignat}{2}a &= b & c &= d\\end{alignat}');
    expect(result).toContain('<m:eqArr>');
    // Column count {2} should be consumed, not in output
    expect(result).not.toContain('{2}');
  });

  test('equation array with \\tag and \\label', () => {
    const result = latexToOmml('\\begin{align}a &= b \\tag{1} \\label{eq1}\\end{align}');
    expect(result).toContain('<m:eqArr>');
    // Tags and labels should be silently consumed
    expect(result).not.toContain('tag');
    expect(result).not.toContain('label');
    expect(result).not.toContain('eq1');
  });

  // --- amsmath commands ---

  test('\\text{} produces styled run', () => {
    const result = latexToOmml('\\text{hello}');
    expect(result).toContain('<m:sty m:val="p"/>');
    expect(result).toContain('hello');
  });

  test('\\boxed{}', () => {
    const result = latexToOmml('\\boxed{x}');
    expect(result).toContain('<m:borderBox>');
    expect(result).toContain('<m:e>');
    expect(result).toContain('x');
  });

  test('\\dfrac is same as \\frac', () => {
    const frac = latexToOmml('\\frac{a}{b}');
    const dfrac = latexToOmml('\\dfrac{a}{b}');
    expect(dfrac).toBe(frac);
  });

  test('\\binom produces noBar fraction in parens', () => {
    const result = latexToOmml('\\binom{n}{k}');
    expect(result).toContain('<m:d>');
    expect(result).toContain('<m:f>');
    expect(result).toContain('<m:type m:val="noBar"/>');
    expect(result).toContain('<m:num>');
    expect(result).toContain('<m:den>');
  });

  test('\\overset{top}{base}', () => {
    const result = latexToOmml('\\overset{\\sim}{=}');
    expect(result).toContain('<m:limUpp>');
    expect(result).toContain('<m:lim>');
    expect(result).toContain('<m:e>');
  });

  test('\\underset{bot}{base}', () => {
    const result = latexToOmml('\\underset{n}{\\max}');
    expect(result).toContain('<m:limLow>');
    expect(result).toContain('<m:lim>');
    expect(result).toContain('<m:e><m:func>');
  });

  test('\\tag is silently consumed', () => {
    const result = latexToOmml('x \\tag{1}');
    expect(result).not.toContain('tag');
    expect(result).not.toContain('1');
    expect(result).toContain('x');
  });

  test('\\label is silently consumed', () => {
    const result = latexToOmml('x \\label{eq1}');
    expect(result).not.toContain('label');
    expect(result).toContain('x');
  });

  test('\\displaystyle is silently consumed', () => {
    const result = latexToOmml('\\displaystyle x');
    expect(result).not.toContain('displaystyle');
    expect(result).toContain('x');
  });

  test('spacing commands', () => {
    expect(latexToOmml('a\\,b')).toContain('\u2009');
    expect(latexToOmml('a\\:b')).toContain('\u205F');
    expect(latexToOmml('a\\;b')).toContain('\u2004');
    expect(latexToOmml('a\\quad b')).toContain('\u2003');
    expect(latexToOmml('a\\qquad b')).toContain('\u2003\u2003');
  });

  test('\\dots and variants map to ellipsis', () => {
    expect(latexToOmml('\\dots')).toContain('…');
    expect(latexToOmml('\\dotsc')).toContain('…');
    expect(latexToOmml('\\dotsb')).toContain('…');
    expect(latexToOmml('\\ddots')).toContain('⋱');
    expect(latexToOmml('\\vdots')).toContain('⋮');
  });

  test('\\overline and \\underline', () => {
    const ol = latexToOmml('\\overline{x}');
    expect(ol).toContain('<m:bar>');
    expect(ol).toContain('<m:pos m:val="top"/>');

    const ul = latexToOmml('\\underline{x}');
    expect(ul).toContain('<m:bar>');
    expect(ul).toContain('<m:pos m:val="bot"/>');
  });

  test('\\overbrace and \\underbrace', () => {
    const ob = latexToOmml('\\overbrace{x+y}');
    expect(ob).toContain('<m:groupChr>');
    expect(ob).toContain('\u23DE');

    const ub = latexToOmml('\\underbrace{x+y}');
    expect(ub).toContain('<m:groupChr>');
    expect(ub).toContain('\u23DF');
  });

  test('\\pmod', () => {
    const result = latexToOmml('\\pmod{p}');
    expect(result).toContain('<m:d>');
    expect(result).toContain('mod');
    expect(result).toContain('p');
  });

  test('\\bmod', () => {
    const result = latexToOmml('a \\bmod b');
    expect(result).toContain('mod');
    expect(result).toContain('<m:sty m:val="p"/>');
  });

  test('\\shoveleft emits inner content', () => {
    const result = latexToOmml('\\shoveleft{x}');
    expect(result).toContain('x');
    expect(result).not.toContain('shoveleft');
  });

  test('smallmatrix treated as matrix', () => {
    const result = latexToOmml('\\begin{smallmatrix}a & b\\\\c & d\\end{smallmatrix}');
    expect(result).toContain('<m:m>');
    expect(result).toContain('<m:mr>');
  });

  test('\\left\\| produces double-bar delimiter', () => {
    const result = latexToOmml('\\left\\|x\\right\\|');
    expect(result).toContain('<m:begChr m:val="\u2016"/>');
    expect(result).toContain('<m:endChr m:val="\u2016"/>');
  });

  // --- null delimiter tests ---

  test('\\left. produces empty begChr', () => {
    const result = latexToOmml('\\left.\\frac{df}{dx}\\right|_{x=0}');
    expect(result).toContain('<m:begChr m:val=""/>');
    expect(result).toContain('<m:endChr m:val="|"/>');
    expect(result).toContain('<m:d>');
  });

  test('\\right. produces empty endChr', () => {
    const result = latexToOmml('\\left(\\frac{1}{x}\\right.');
    expect(result).toContain('<m:begChr m:val="("/>');
    expect(result).toContain('<m:endChr m:val=""/>');
    expect(result).toContain('<m:d>');
  });

  // --- operatorname edge cases ---

  test('\\operatorname{foo}x works like \\sin x', () => {
    const opResult = latexToOmml('\\operatorname{foo}{x}');
    const sinResult = latexToOmml('\\sin{x}');
    // Both should produce m:func with m:fName and m:e
    expect(opResult).toContain('<m:func>');
    expect(opResult).toContain('<m:fName>');
    expect(opResult).toContain('foo');
    expect(sinResult).toContain('<m:func>');
    expect(sinResult).toContain('<m:fName>');
  });

  test('\\operatorname{foo} at end of input produces empty m:e', () => {
    const result = latexToOmml('\\operatorname{foo}');
    expect(result).toContain('<m:func>');
    expect(result).toContain('foo');
    expect(result).toContain('<m:e></m:e>');
  });

  // --- Equation alignment round-trip tests ---

  describe('alignment round-trip', () => {
    test('aligned with & markers round-trips to aligned (not gathered)', () => {
      const result = roundTrip('\\begin{aligned}a + b &= c\\\\x &= y + z\\end{aligned}');
      expect(result).toContain('\\begin{aligned}');
      expect(result).toContain('\\end{aligned}');
      expect(result).toContain('&');
    });

    test('& alignment markers survive round-trip in each row', () => {
      const result = roundTrip('\\begin{aligned}a &= b\\\\c &= d\\end{aligned}');
      const rows = result.replace(/.*\\begin\{aligned\}\s*/, '').replace(/\s*\\end\{aligned\}.*/, '').split('\\\\');
      expect(rows.length).toBe(2);
      for (const row of rows) {
        expect(row).toContain('&');
      }
    });

    test('multi-column alignment preserves all & markers', () => {
      const result = roundTrip('\\begin{aligned}a &= b & c &= d\\\\e &= f & g &= h\\end{aligned}');
      expect(result).toContain('\\begin{aligned}');
      // Each row should have multiple & markers
      const rows = result.replace(/.*\\begin\{aligned\}\s*/, '').replace(/\s*\\end\{aligned\}.*/, '').split('\\\\');
      expect(rows.length).toBe(2);
      for (const row of rows) {
        const ampCount = (row.match(/&/g) || []).length;
        expect(ampCount).toBe(3);
      }
    });

    test('cases environment round-trips with & markers', () => {
      const result = roundTrip('\\begin{cases}x+1 & x > 0\\\\0 & x \\leq 0\\end{cases}');
      expect(result).toContain('\\begin{cases}');
      expect(result).toContain('\\end{cases}');
      expect(result).toContain('&');
    });

    test('gathered (no &) stays as gathered', () => {
      const result = roundTrip('\\begin{gathered}a + b = c\\\\x = y + z\\end{gathered}');
      expect(result).toContain('\\begin{gathered}');
      expect(result).toContain('\\end{gathered}');
      expect(result).not.toContain('&');
    });

    test('align environment round-trips as aligned', () => {
      const result = roundTrip('\\begin{align}a &= b\\\\c &= d\\end{align}');
      expect(result).toContain('\\begin{aligned}');
      expect(result).toContain('\\end{aligned}');
      expect(result).toContain('&');
    });
  });
});
describe('Word export of commands that used to be spelled out', () => {
  test.each([
    ['\\le', '≤'], ['\\ge', '≥'], ['\\ne', '≠'],
    ['\\sim', '∼'], ['\\simeq', '≃'], ['\\equiv', '≡'], ['\\cong', '≅'],
    ['\\propto', '∝'], ['\\ll', '≪'], ['\\gg', '≫'],
    ['\\subseteq', '⊆'], ['\\supseteq', '⊇'], ['\\setminus', '∖'],
    ['\\perp', '⊥'], ['\\circ', '∘'], ['\\ast', '∗'], ['\\prime', '′'],
    ['\\emptyset', '∅'], ['\\ell', 'ℓ'],
    ['\\Leftrightarrow', '⇔'], ['\\mapsto', '↦'], ['\\rightarrow', '→'], ['\\gets', '←'],
    ['\\lnot', '¬'], ['\\wedge', '∧'], ['\\vee', '∨'],
  ])('%s becomes %s', (cmd, ch) => {
    expect(latexToOmml(cmd)).toBe('<m:r><m:t>' + ch + '</m:t></m:r>');
  });

  test('Pareto \\hat{k}\\le0.7 has no literal command text', () => {
    const result = latexToOmml('\\hat{k}\\le0.7');
    expect(result).not.toContain('\\');
    expect(result).toContain('<m:t>≤</m:t>');
  });

  test.each([
    ['\\sim', '\\sim'], ['\\equiv', '\\equiv'], ['\\propto', '\\propto'],
    ['\\le', '\\leq'], ['\\ge', '\\geq'], ['\\ne', '\\neq'],
  ])('%s round-trips as %s', (cmd, expected) => {
    expect(roundTrip('a' + cmd + ' b')).toBe('a' + expected + ' b');
  });

  test('\\prime in a superscript round-trips as \\prime', () => {
    expect(roundTrip('f^\\prime')).toBe('f^\\prime');
    expect(roundTrip('f^{\\prime\\prime}(x)')).toBe('f^{\\prime\\prime}(x)');
    expect(roundTrip('f_i^\\prime')).toBe('f_i^\\prime');
    expect(roundTrip('f^{\\prime2}')).toBe('f^{\\prime2}');
    expect(roundTrip('\\sum^\\prime x')).toBe('\\sum^\\prime x');
  });

  test('a prime over a brace or base round-trips as \\prime', () => {
    expect(roundTrip('\\overbrace{x}^{\\prime}')).toBe('\\overbrace{x}^{\\prime}');
    expect(roundTrip('\\overset{\\prime}{x}')).toBe('\\overset{\\prime}{x}');
  });

  test('a prime in any script or limit round-trips as \\prime', () => {
    expect(roundTrip('x_\\prime')).toBe('x_\\prime');
    expect(roundTrip('x_\\prime^2')).toBe('x_\\prime^2');
    expect(roundTrip('\\sum_\\prime x')).toBe('\\sum_\\prime x');
    expect(roundTrip('\\underset{\\prime}{x}')).toBe('\\underset{\\prime}{x}');
  });

  test('a prime inside a preserved comment in a superscript is left alone', () => {
    expect(roundTrip('f^{\\prime % note ′\n}')).toContain('% note ′');
  });

  test('a prime in a text-mode run in a superscript stays a character', () => {
    expect(roundTrip('f^{\\text{a ′}}')).toBe('f^{\\text{a ′}}');
  });

  test('a command followed by a structure keeps its separator on import', () => {
    expect(roundTrip('a\\propto x_i')).toBe('a\\propto x_i');
    expect(roundTrip('\\sum^\\alpha x')).toBe('\\sum^\\alpha x');
    expect(roundTrip('a\\sim\\frac{b}{c}')).toBe('a\\sim\\frac{b}{c}');
  });

  test('\\widehat and \\widetilde are accents', () => {
    expect(latexToOmml('\\widehat{R}')).toBe(latexToOmml('\\hat{R}'));
    expect(latexToOmml('\\widetilde{x}')).toBe(latexToOmml('\\tilde{x}'));
    expect(roundTrip('\\widehat{R}')).toBe('\\hat{R}');
  });
});

describe('n-ary limits in Word export', () => {
  test('missing limits are emitted as hidden empty slots', () => {
    const result = latexToOmml('\\prod(1-\\omega_t)');
    expect(result).toStartWith(
      '<m:nary><m:naryPr><m:chr m:val="∏"/><m:subHide m:val="1"/><m:supHide m:val="1"/></m:naryPr>' +
      '<m:sub></m:sub><m:sup></m:sup><m:e>',
    );
  });

  test('a lower limit alone hides only the upper slot', () => {
    const result = latexToOmml('\\sum\\limits_wn_w');
    expect(result).toStartWith(
      '<m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="undOvr"/><m:supHide m:val="1"/></m:naryPr>' +
      '<m:sub><m:r><m:t>w</m:t></m:r></m:sub><m:sup></m:sup><m:e>',
    );
  });

  test('whitespace before \\limits or a limit is ignored', () => {
    expect(latexToOmml('\\sum_{i=1} ^{n} x')).toBe(latexToOmml('\\sum_{i=1}^{n} x'));
    expect(latexToOmml('\\sum _i x')).toBe(latexToOmml('\\sum_i x'));
    expect(latexToOmml('\\sum \\limits _i x')).toBe(latexToOmml('\\sum\\limits_i x'));
  });

  test('\\nolimits puts the limits beside the operator', () => {
    const result = latexToOmml('\\sum\\nolimits_i x');
    expect(result).toStartWith(
      '<m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="subSup"/><m:supHide m:val="1"/></m:naryPr>' +
      '<m:sub><m:r><m:t>i</m:t></m:r></m:sub>',
    );
    expect(result).not.toContain('nolimits');
  });

  test('both limits present hide nothing', () => {
    expect(latexToOmml('\\sum_{i=0}^{n}x_i')).not.toContain('Hide');
  });

  test('hidden slots round-trip without stray scripts', () => {
    expect(roundTrip('\\prod(1-x)')).toBe('\\prod(1-x)');
    expect(roundTrip('\\sum\\limits_wn_w')).toBe('\\sum\\limits_wn_w');
  });
});

describe('bracketed operands of n-ary operators and functions', () => {
  const run = (t: string) => '<m:r><m:t>' + t + '</m:t></m:r>';
  const sub = (base: string, s: string) => '<m:sSub><m:e>' + run(base) + '</m:e><m:sub>' + s + '</m:sub></m:sSub>';

  test('the product body is the whole parenthesized factor', () => {
    const result = latexToOmml('\\prod_{t=1}^{12}(1-\\omega_{wct})');
    expect(result).toEndWith(
      '<m:e>' + run('(') + run('1') + run('-') + sub('ω', run('w') + run('c') + run('t')) + run(')') + '</m:e></m:nary>',
    );
  });

  test('an unbraced subscript inside the factor does not end the body early', () => {
    const result = latexToOmml('\\prod_t(1-\\omega_t)x');
    expect(result).toEndWith(
      '<m:e>' + run('(') + run('1') + run('-') + sub('ω', run('t')) + run(')') + '</m:e></m:nary>' + run('x'),
    );
  });

  test('nested and \\left/\\right parentheses are balanced correctly', () => {
    const result = latexToOmml('\\sum_i((a)\\left(b\\right)c)d');
    expect(result).toEndWith('</m:d>' + run('c') + run(')') + '</m:e></m:nary>' + run('d'));
  });

  test('square brackets work too', () => {
    const result = latexToOmml('\\sum_i[a]b');
    expect(result).toEndWith('<m:e>' + run('[') + run('a') + run(']') + '</m:e></m:nary>' + run('b'));
  });

  test('environments inside the group do not end the scan', () => {
    const result = latexToOmml('\\sum_i(\\begin{smallmatrix}a&b\\\\c&d\\end{smallmatrix})x');
    expect(result).toEndWith('</m:m>' + run(')') + '</m:e></m:nary>' + run('x'));
  });

  test('the \\right of an enclosing \\left stops the scan', () => {
    const result = latexToOmml('\\left(\\sum_i(a\\right))');
    expect(result).toStartWith('<m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/></m:dPr>');
    expect(result).not.toContain('\\right');
  });

  test('brackets inside a \\left…\\right pair cannot close the operand', () => {
    const result = latexToOmml('\\int(\\left[0,1)\\right])');
    expect(result).toEndWith('</m:d>' + run(')') + '</m:e></m:nary>');
    expect(result).toContain('<m:begChr m:val="["/><m:endChr m:val="]"/>');
    expect(result).not.toContain('\\right');
    expect(latexToOmml('\\sum_i(\\left(a)\\right)')).not.toContain('\\right');
  });

  test('a row or cell boundary of the enclosing environment stops the scan', () => {
    const result = latexToOmml('\\begin{matrix}\\sum_i(a&b)\\end{matrix}');
    expect(result).toContain('<m:e>' + run('(') + '</m:e></m:nary>');
  });

  test('an unbalanced parenthesis falls back to the single-token body', () => {
    const result = latexToOmml('\\sum_i(a');
    expect(result).toEndWith('<m:e>' + run('(') + '</m:e></m:nary>' + run('a'));
  });

  test('a group closed by the enclosing brace is not taken', () => {
    const result = latexToOmml('{\\sum_i(a}b)');
    expect(result).toContain('<m:e>' + run('(') + '</m:e></m:nary>');
  });

  test('\\operatorname{margin}(j) takes (j) as its argument', () => {
    const result = latexToOmml('\\tau_{\\operatorname{margin}(j)}');
    expect(result).toContain(
      '<m:func><m:fName><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>margin</m:t></m:r></m:fName>' +
      '<m:e>' + run('(') + run('j') + run(')') + '</m:e></m:func>',
    );
    expect(roundTrip('\\operatorname{margin}(j)')).toBe('\\operatorname{margin}(j)');
  });

  test('known functions take a parenthesized argument', () => {
    expect(latexToOmml('\\log(x+1)')).toEndWith(
      '<m:e>' + run('(') + run('x') + run('+') + run('1') + run(')') + '</m:e></m:func>',
    );
  });

  test('whitespace before a script is ignored', () => {
    expect(latexToOmml('\\sum_i(a) ^2')).toBe(latexToOmml('\\sum_i(a)^2'));
    expect(latexToOmml('\\sin(x) _j')).toBe(latexToOmml('\\sin(x)_j'));
    expect(latexToOmml('x ^2')).toBe(latexToOmml('x^2'));
    expect(latexToOmml('x_i ^2')).toBe(latexToOmml('x_i^2'));
  });

  test('explicit spacing commands before a script are kept', () => {
    for (const [cmd, ch] of [['\\quad', '\u2003'], ['\\,', '\u2009'], ['\\;', '\u2004'], ['\\ ', ' ']]) {
      expect(latexToOmml('x' + cmd + '^2')).toBe(run('x') + '<m:sSup><m:e>' + run(ch) + '</m:e><m:sup>' + run('2') + '</m:sup></m:sSup>');
    }
  });

  test('scripts after the group still bind to the operand', () => {
    expect(latexToOmml('\\sum_i(a)^2')).toEndWith(
      '<m:e><m:sSup><m:e>' + run('(') + run('a') + run(')') + '</m:e><m:sup>' + run('2') + '</m:sup></m:sSup></m:e></m:nary>',
    );
  });
});

// v1.6.0 wrote \varepsilon, \vartheta, \varphi, \varpi, \varrho, \varsigma
// and \Upsilon into Word as their text, as <m:t>\varepsilon</m:t>, and
// \epsilon and \phi as ε and φ, the characters LaTeX draws for \varepsilon
// and \varphi (#716)
describe('Greek letters', () => {
  test.each(GREEK_LETTERS)('%s exports as %s', (cmd, ch) => {
    expect(latexToOmml(cmd)).toBe('<m:r><m:t>' + ch + '</m:t></m:r>');
  });

  test.each(GREEK_LETTERS)('%s round-trips', (cmd) => {
    expect(roundTrip(cmd)).toBe(cmd);
    expect(roundTrip(cmd + ' x')).toBe(cmd + ' x');
  });

  // Those of #716 by the code point each is, as their glyphs look alike
  test.each([
    ['\\epsilon', 'U+03F5'], ['\\varepsilon', 'U+03B5'], ['\\phi', 'U+03D5'], ['\\varphi', 'U+03C6'],
    ['\\vartheta', 'U+03D1'], ['\\varpi', 'U+03D6'], ['\\varrho', 'U+03F1'], ['\\varsigma', 'U+03C2'],
    ['\\Upsilon', 'U+03A5'],
  ])('%s exports as %s', (cmd, codePoint) => {
    expect(latexToOmml(cmd)).toBe('<m:r><m:t>' + String.fromCodePoint(parseInt(codePoint.slice(2), 16)) + '</m:t></m:r>');
  });

  const D = '$';
  const commands = GREEK_LETTERS.map(([cmd]) => cmd).join(' ');
  const exportDocument = async (md: string) =>
    (await JSZip.loadAsync((await convertMdToDocx(md)).docx)).file('word/document.xml')!.async('string');
  /** The text of each of a document's equations, from Word */
  const equationTexts = (xml: string) => [...xml.matchAll(/<m:oMath>([\s\S]*?)<\/m:oMath>/g)]
    .map(([, omml]) => [...omml.matchAll(/<m:t(?: [^>]*)?>([^<]*)<\/m:t>/g)].map(m => m[1]).join(''));
  const markdownBack = async (md: string) => (await convertDocx((await convertMdToDocx(md)).docx)).markdown;

  test.each([
    ['inline', 'A ' + D + commands + D + ' B.\n'],
    ['display', D + D + '\n' + commands + '\n' + D + D + '\n'],
  ])('each comes back from Word as written, %s', async (_name, md) => {
    expect(equationTexts(await exportDocument(md))).toEqual([GREEK_LETTERS.map(([, ch]) => ch).join(' ')]);
    const back = await markdownBack(md);
    expect(back).toBe(md);
    expect(await markdownBack(back)).toBe(md);
  });

  test('\\varepsilon in the equation of #716 exports as ε', async () => {
    const md = 'Model: ' + D + 'y = \\tau(x) \\cdot z + \\varepsilon' + D + '\n';
    const xml = await exportDocument(md);
    expect(equationTexts(xml)).toEqual(['y = τ(x) · z + ε']);
    expect(xml).not.toContain('varepsilon');
    expect(await markdownBack(md)).toBe(md);
  });
});

describe('equations nested past the limit', () => {
  test('write their LaTeX as text, quickly, and the rest of the export as before', async () => {
    // 10,000 unclosed braces overflowed the parser's stack, which failed
    // the whole export, and unclosed brackets were each looked for to the end
    const start = performance.now();
    for (const latex of ['{a'.repeat(12000), '\\sqrt[a'.repeat(8000) + ']'.repeat(8000) + 'x', '\\sin('.repeat(8000) + 'x', '\\left('.repeat(20000) + 'x']) {
      const commands: string[] = [];
      const omml = latexToOmml(latex, command => commands.push(command));
      expect(omml).toStartWith('<m:r><m:rPr><m:lit/><m:sty m:val="p"/></m:rPr><m:t>' + latex.slice(0, 20).replace(/</g, '&lt;'));
      expect(commands).toEqual(['nesting deeper than 256 levels']);
    }
    const { docx, warnings } = await convertMdToDocx('Before.\n\n$$' + '{a'.repeat(12000) + '$$\n\nAfter.\n');
    expect(performance.now() - start).toBeLessThan(2000);
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('After.');
    expect(warnings).toContain('Equation uses unsupported LaTeX "nesting deeper than 256 levels"; Word shows it as literal text.');
  });

  test('count no bracket of a group that has closed', () => {
    // Each \text{(}'s bracket counted toward the next's depth
    const omml = latexToOmml('\\text{(}'.repeat(300) + '\\alpha');
    expect(omml).toContain('α');
    expect(omml).not.toContain('\\text{(}');
  });

  test('look for a function\'s bracket a bounded way on, not to the end each time', () => {
    // [0,1) nests nothing, but each \sin[ read to the end for its ]
    const start = performance.now();
    latexToOmml('\\sin[0,1)'.repeat(50000) + 'x');
    expect(performance.now() - start).toBeLessThan(5000);
  });

  test('keep a highlight in an equation of the most nesting', async () => {
    // Its tracking group made one more level, which wrote it untracked
    const { docx, warnings } = await convertMdToDocx('A $' + '{'.repeat(256) + '{==x==}' + '}'.repeat(256) + '$ b.\n');
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    expect(xml).toContain('w:highlight');
    expect(warnings.join('\n')).not.toContain('nesting deeper');
  });

  test('nest as before up to it, brackets of either kind closing each other', () => {
    const deep = '{'.repeat(250) + 'x' + '}'.repeat(250);
    expect(latexToOmml(deep)).toBe(latexToOmml('x'));
    expect(latexToOmml('[0,1)'.repeat(400))).not.toContain('m:sty m:val="p"/></m:rPr><m:t>[0,1)[0,1)');
    // \left( is one level, not two; past 256 the parser doesn't read it
    const pairs = (n: number) => '\\left('.repeat(n) + 'x' + '\\right)'.repeat(n);
    const commands: string[] = [];
    expect(latexToOmml(pairs(257), command => commands.push(command))).toStartWith('<m:r><m:rPr><m:lit/><m:sty m:val="p"/>');
    expect(commands).toEqual(['nesting deeper than 256 levels']);
  });

  test('write as LaTeX one whose OMML nests deeper than a .docx reader takes', async () => {
    // Two elements a level: 50 levels wrote a .docx that import and PDF export refused
    const pairs = (n: number) => '\\left('.repeat(n) + 'x' + '\\right)'.repeat(n);
    expect(latexToOmml(pairs(31))).toContain('<m:d>');
    const commands: string[] = [];
    expect(latexToOmml(pairs(32), command => commands.push(command))).toStartWith('<m:r><m:rPr><m:lit/><m:sty m:val="p"/>');
    expect(commands).toEqual(['nesting deeper than 32 levels']);
    const fraction = (n: number) => Array.from({ length: n }).reduce<string>(inner => '\\frac{1}{' + inner + '}', 'x');
    for (const latex of [fraction(31), fraction(50), '\\sum_{i=0}^{n}'.repeat(50) + 'x']) {
      const { docx } = await convertMdToDocx('| A |\n| - |\n| $' + latex + '$ |\n\nAfter.[^1]\n\n[^1]: $$' + latex + '$$\n');
      expect((await convertDocx(docx)).markdown).toContain('After.');
      expect((await convertDocxToPdf(docx)).pdf.length).toBeGreaterThan(0);
    }
  }, 60000);
});
