import { afterAll, describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { convertDocx } from './converter';
import type { EmbedResolver } from './embed-preprocess';
import { convertMdToDocx } from './md-to-docx';
import { valueFieldsOfDocx } from './value-staleness';

// Export writes a field as Word writes one with formatting of its own: a run
// for each of its characters, a complex field. Word saves one without as a
// w:fldSimple, which holds its result's runs. Import reads both alike.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const dir = mkdtempSync(join(tmpdir(), 'word-saved-fields-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'p.png'), PNG);
const VALUES = new TextEncoder().encode('key,estimate\nx,45.8\ny,1200\n');
const embedResolver: EmbedResolver = { readFile: path => path.endsWith('v.csv') ? VALUES : null, resolveRelative: (_base, relative) => join(dir, relative) };
const BIB = '@article{a, title={T}, author={Doe, J}, year={2020}, zotero-key={ABCD1234}, zotero-uri={http://zotero.org/users/1/items/ABCD1234}}\n';
const FRONT = '---\nvalues: v.csv\n---\n\n';
const FIGURE = '![A caption with {{< var x.estimate >}}% [@a].](p.png){#fig-a}\n';
const PARTS = ['word/document.xml', 'word/footnotes.xml'];

const exported = async (body: string) => (await convertMdToDocx(FRONT + body, { bibtex: BIB, documentPath: join(dir, 'paper.md'), sourceDir: dir, embedResolver })).docx;

/** The .docx with `edit` made to its body and its notes */
async function edited(docx: Uint8Array, edit: (xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(docx);
  for (const part of PARTS) {
    const xml = await zip.file(part)?.async('string');
    if (xml !== undefined) zip.file(part, edit(xml));
  }
  return zip.generateAsync({ type: 'uint8array' });
}

const RPR = '(?:<w:rPr>(?:(?!</w:rPr>).)*</w:rPr>)?';
const character = (type: string) => '<w:r>' + RPR + '<w:fldChar w:fldCharType="' + type + '"/></w:r>';
const FIELD = new RegExp(character('begin') + '<w:r>' + RPR + '<w:(?:del)?[iI]nstrText xml:space="preserve">([^<]*)</w:(?:del)?[iI]nstrText></w:r>'
  + character('separate') + '((?:(?!<w:fldChar).)*)' + character('end'), 'gs');

/** `xml` with each complex field that holds no field, and whose result is
 *  whole elements of one paragraph, as the w:fldSimple Word would save */
function simple(xml: string): string {
  return xml.replace(FIELD, (field, instruction: string, result: string) => {
    let depth = 0;
    for (const [tag] of result.matchAll(/<\/?w:(?:ins|del|hyperlink)\b[^>]*>/g)) if ((depth += tag[1] === '/' ? -1 : 1) < 0) return field;
    return depth || result.includes('</w:p>') ? field : '<w:fldSimple w:instr="' + instruction.replace(/"/g, '&quot;') + '">' + result + '</w:fldSimple>';
  });
}

/** `xml` with each run of text as Word splits one, with revision IDs and a proofing mark */
const split = (xml: string) => xml.replace(new RegExp('<w:r>(' + RPR + ')<w:t(?: xml:space="preserve")?>([^<&])([^<]+)</w:t></w:r>', 'gs'),
  '<w:r w:rsidR="00A1">$1<w:t xml:space="preserve">$2</w:t></w:r><w:proofErr w:type="gramStart"/><w:r w:rsidR="00B2">$1<w:t xml:space="preserve">$3</w:t></w:r>');

const holding = (child: string, rPr = '') => '<w:r>' + (rPr && '<w:rPr>' + rPr + '</w:rPr>') + child + '</w:r>';
const run = (text: string, rPr?: string) => holding('<w:t xml:space="preserve">' + text + '</w:t>', rPr);
/** A field all in one formatting, its result in two runs */
const complex = (instruction: string, result: string, rPr: string) => holding('<w:fldChar w:fldCharType="begin"/>', rPr) + holding('<w:instrText xml:space="preserve">' + instruction + '</w:instrText>', rPr)
  + holding('<w:fldChar w:fldCharType="separate"/>', rPr) + run(result.slice(0, 1), rPr) + run(result.slice(1), rPr) + holding('<w:fldChar w:fldCharType="end"/>', rPr);

const complexOf = (instruction: string, runs: string) => holding('<w:fldChar w:fldCharType="begin"/>') + holding('<w:instrText xml:space="preserve">' + instruction + '</w:instrText>')
  + holding('<w:fldChar w:fldCharType="separate"/>') + runs + holding('<w:fldChar w:fldCharType="end"/>');

describe('fields Word saved as w:fldSimple', () => {
  test.each([
    ['in the body', 'It was {{< var x.estimate >}}% (@fig-a).\n\n' + FIGURE],
    ['side by side', '{{< var x.estimate >}}{{< var y.estimate >}}@fig-a\n\n' + FIGURE],
    ['in a note', 'Text.[^1]\n\n' + FIGURE + '\n[^1]: It was {{< var x.estimate >}} (@fig-a) [@a].\n'],
    ['in a table', '| a | b |\n| --- | --- |\n| {{< var x.estimate >}} | @fig-a [@a] |\n\n: Of {{< var y.estimate >}} {#tbl-b}\n\n' + FIGURE],
    ['in tracked changes', 'A {++{{< var x.estimate >}} @fig-a++} {--{{< var y.estimate >}} [@a]--} b.\n\n' + FIGURE],
    ['in a comment\'s range', 'A {==is {{< var x.estimate >}} in @fig-a==}{>>Check<<} b.\n\n' + FIGURE],
    ['in a link', 'A [of {{< var x.estimate >}}](https://e.com/) b.\n\n' + FIGURE],
    ['in bold', 'A **{{< var x.estimate >}}** [@a, p. 3].\n\n' + FIGURE],
  ])('come back as what export wrote them from: %s', async (_name, body) => {
    const docx = await exported(body);
    const word = await edited(docx, xml => simple(split(xml)));
    const [whole, characters] = [await convertDocx(word), await convertDocx(docx)];
    expect(whole.markdown).toBe(characters.markdown);
    expect(whole.warnings).toEqual(characters.warnings);
    // And are checked against the values files alike
    expect(await valueFieldsOfDocx(word)).toEqual(await valueFieldsOfDocx(docx));
    for (const [shortcode] of body.matchAll(/\{\{<.*?>\}\}|@fig-a/g)) expect(whole.markdown).toContain(shortcode);
  });

  test('a value a coauthor changed comes back as the change', async () => {
    const word = await edited(await exported('It was {{< var x.estimate >}}%.\n'), xml => simple(xml)
      .replace('<w:t>45.8</w:t></w:r>', '<w:t>4</w:t></w:r><w:del w:id="90" w:author="Bo"><w:r><w:delText>5.8</w:delText></w:r></w:del><w:ins w:id="91" w:author="Bo"><w:r><w:t>6.1</w:t></w:r></w:ins>'));
    expect((await convertDocx(word)).markdown).toContain('It was {~~{{< var x.estimate >}}~>46.1~~}%.');
  });

  test('a value Word hides comes back as nothing', async () => {
    const word = await edited(await exported('It was {{< var x.estimate >}}%.\n'), xml => simple(xml).replace('<w:r><w:t>45.8', '<w:r><w:rPr><w:vanish/></w:rPr><w:t>45.8'));
    expect((await convertDocx(word)).markdown).toContain('It was %.');
  });

  const whole = (instruction: string, runs: string) => '<w:fldSimple w:instr="' + instruction.replace(/"/g, '&quot;') + '">' + runs + '</w:fldSimple>';
  const importOf = async (runs: string) => {
    const docx = await edited(await exported('Text here.\n\n' + FIGURE + '\n[@a]\n'), xml => xml.replace(run('Text here.').replace(' xml:space="preserve"', ''), () => run('See ') + runs + run(' here.')));
    return (await convertDocx(docx)).markdown;
  };
  const citation = async () => /<w:instrText[^>]*>( ADDIN ZOTERO_ITEM[^<]*)</.exec(await (await JSZip.loadAsync(await exported('[@a]\n'))).file('word/document.xml')!.async('string'))![1];

  // A field in one that import reads whole is part of its result
  const LINK = whole(' HYPERLINK "https://e.com/" ', run('2020'));
  test.each<[string, (instruction: string, result: string) => string]>([
    ['its characters', (instruction, result) => complexOf(instruction, result)],
    ['one element', whole],
  ])('one in another\'s result doesn\'t end it, the outer one with %s', async (_name, outer) => {
    const value = ' ADDIN MANUSCRIPT_VALUE {"src":"{{&lt; var x.estimate &gt;}}","shown":"45.8"} ';
    expect(await importOf(outer(await citation(), run('(Doe, ') + LINK + run(')')))).toContain('See [@a] here.');
    expect(await importOf(outer(await citation(), run('(Doe, ') + whole(' PAGEREF x ', run('2020')) + run(')')))).toContain('See [@a] here.');
    expect(await importOf(outer(' ADDIN ZOTERO_BIBL {"uncited":[]} CSL_BIBLIOGRAPHY ', run('Doe, ') + LINK))).not.toContain('2020](https');
    expect(await importOf(outer(value, run('45') + whole(' QUOTE ".8" ', run('.8'))))).toContain('See {{< var x.estimate >}} here.');
    expect(await importOf(outer(value, run('4') + whole(value, run('5.8'))))).toContain('See {{< var x.estimate >}} here.');
    expect(await importOf(outer(' REF fig_a \\h ', run('Figure ') + whole(' SEQ Figure \\* ARABIC ', run('1'))))).toContain('See Figure 1 here.');
    expect(await importOf(outer(' REF fig_a \\h ', run('Figure ') + whole(' QUOTE "1" ', run('1'))))).toContain('See @fig-a here.');
    // But one in a link is read
    expect(await importOf(outer(' HYPERLINK "https://e.com/" ', run('of ') + whole(value, run('45.8'))))).toContain('See [of {{< var x.estimate >}}](https://e.com/) here.');
  });

  test('one with a field of characters in it keeps all its text', async () => {
    const link = complexOf(' HYPERLINK "https://e.com/" ', run('2020'));
    expect(await importOf(whole(await citation(), run('(Doe, ') + link + run(')')))).toContain('See (Doe, [2020](https://e.com/)) here.');
  });

  test.each([' NOTEREF _Ref1 \\f \\h ', ' PAGEREF _Ref1 \\h ', ' STYLEREF 1 \\s ', ' DATE \\@ "d" ', ' FORMTEXT ', ' REF fig_a \\p ', ' = 1 + 1 ', ' ADDIN ZOTERO_ITEM CSL_CITATION {bad ', ' ADDIN ZOTERO_BIBL {bad CSL_BIBLIOGRAPHY', ' ADDIN MANUSCRIPT_VALUE {bad ', ''])(
    'one import can\'t read, as%p, leaves its text', async instruction => {
      expect(await importOf(whole(instruction, run('one')) + run(' and two'))).toContain('See one and two here.');
    });

  // What import knows, in what a coauthor's edits put it in
  const piece = fc.constantFrom('{{< var x.estimate >}}', '{{< var y.estimate digits=1 >}}', '@fig-a', '[@fig-a]', '[@a]', '@a', 'word', '**bold**', '$x^2$');
  const inline = fc.array(fc.tuple(piece, fc.constantFrom('$', '{++$++}', '{--$--}', '{==$==}{>>Note<<}', '**$**', '{#c}$', '[$](https://e.com/)')), { minLength: 1, maxLength: 5 })
    .map(pieces => pieces.map(([text, around]) => around.replace('$', () => text)).join(' '));
  const block = fc.oneof(inline, inline.map(text => '- ' + text), inline.map(text => '| h |\n| --- |\n| ' + text + ' |'),
    inline.map(text => 'Noted.[^n]\n\n[^n]: ' + text), fc.constant(FIGURE.trim()), fc.constant('![Plain](p.png){#fig-b}'));
  const wordField = fc.record({
    instruction: fc.constantFrom(' HYPERLINK "https://e.com/x" ', ' PAGEREF fig_a \\h ', ' SEQ Figure \\* ARABIC ', ' REF fig_a \\h ', ' QUOTE "x" ',
      ' ADDIN ZOTERO_BIBL {"uncited":[]} CSL_BIBLIOGRAPHY ', ' ADDIN MANUSCRIPT_VALUE {"src":"{{&lt; var x.estimate &gt;}}","shown":"45.8"} '),
    result: fc.constantFrom('45.8', 'Figure 1', '2'),
    rPr: fc.constantFrom('', '<w:noProof/>', '<w:b/>', '<w:highlight w:val="yellow"/>', '<w:vanish/>'),
    around: fc.constantFrom('$', '<w:ins w:id="80" w:author="Bo">$</w:ins>', '<w:smartTag>$</w:smartTag>'),
  });
  test('read as the same fields with their characters, in any document', async () => {
    await fc.assert(fc.asyncProperty(fc.uniqueArray(block, { minLength: 1, maxLength: 5 }), fc.array(wordField, { maxLength: 3 }), async (blocks, fields) => {
      const added = fields.map(({ instruction, result, rPr, around }) =>
        '<w:p>' + run('See ') + around.replace('$', () => complex(instruction, result, rPr)) + run(' here.') + '</w:p>').join('');
      const docx = await edited(await exported(blocks.join('\n\n') + '\n'), xml => split(xml).replace('<w:body>', () => '<w:body>' + added));
      const [characters, whole] = await Promise.all([convertDocx(docx), edited(docx, simple).then(word => convertDocx(word))]);
      expect(whole.markdown).toBe(characters.markdown);
      expect(whole.bibtex).toBe(characters.bibtex);
      expect(whole.warnings).toEqual(characters.warnings);
    }), { numRuns: 150 });
  }, 60_000);
});

describe('values that come back as text', () => {
  test('one with an equation in its result, or in a table only HTML holds, with a warning that counts them', async () => {
    const values = 'A {{< var x.estimate >}}, {{< var y.estimate >}} and {{< var x.estimate >}}.\n\n| a | b |\n| --- | --- |\n| {{< var x.estimate >}} | c |\n| d | e |\n';
    const docx = await exported(values);
    expect((await convertDocx(docx)).warnings).toEqual([]);
    const equation = (xml: string) => xml.replace('<w:t>1200</w:t></w:r>', '<w:t>1200</w:t></w:r><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>');
    const one = await convertDocx(await edited(docx, equation));
    expect(one.markdown).toContain('A {{< var x.estimate >}}, 120&#48;$x$ and');
    expect(one.warnings).toEqual(['1 value came back from Word as text, not as a shortcode, so the next analysis won\'t change it.']);
    const merged = await convertDocx(await edited(docx, xml => {
      const cells = [...equation(xml).matchAll(/<w:tcPr>/g)].map(match => match.index!);
      const at = (text: string, k: number, merge: string) => text.slice(0, cells[k]) + '<w:tcPr>' + merge + text.slice(cells[k] + '<w:tcPr>'.length);
      return at(at(equation(xml), 5, '<w:vMerge/>'), 3, '<w:vMerge w:val="restart"/>');
    }));
    expect(merged.markdown).toContain('<table>');
    expect(merged.warnings).toEqual(['2 values came back from Word as text, not as shortcodes, so the next analysis won\'t change them.']);
  });
});
