// Text from a .docx that once became syntax in the Markdown import wrote, a
// template whose text took export time in the square of its size, and the
// CLI's writes through a dangling symlink.

import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import JSZip from 'jszip';
import { convertDocx } from './converter';
import { convertMdToDocx } from './md-to-docx';
import { parseFrontmatter, serializeFrontmatter } from './frontmatter';
import { assertNoDocxToMdConflicts, assertNoMdToDocxConflict } from './cli';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const xmlText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;');

/** Export's .docx of `md`, with `edit` applied to each part's XML */
async function edited(md: string, edit: (name: string, xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync((await convertMdToDocx(md)).docx);
  for (const name of Object.keys(zip.files)) {
    if (!name.endsWith('.xml')) continue;
    const xml = await zip.file(name)!.async('string');
    zip.file(name, edit(name, xml));
  }
  return zip.generateAsync({ type: 'uint8array' });
}

describe('frontmatter from a .docx', () => {
  test('keeps a value with a line end on its key\'s line, adding no key and ending no frontmatter', async () => {
    // A line end in the author, or in the font a style names, ended the
    // value's line: what followed was a key of its own, as bibliography,
    // or, after a ---, the body's Markdown
    const injected = '\n---\nbibliography: /etc/passwd\n# Heading';
    const docx = await edited('---\nfont: Georgia\nauthor: Ann\n---\n\nBody.\n', (name, xml) => name === 'docProps/core.xml'
      ? xml.replace(/<dc:creator>Ann<\/dc:creator>/, '<dc:creator>Ann' + xmlText(injected) + '</dc:creator>')
      : name === 'word/styles.xml' ? xml.replace(/Georgia/g, 'Georgia' + xmlText(injected)) : xml);
    const { markdown } = await convertDocx(docx);
    const { metadata, body } = parseFrontmatter(markdown);
    expect(metadata.bibliography).toBeUndefined();
    expect(metadata.author).toContain('Ann');
    expect(metadata.font).toContain('Georgia');
    expect(body).not.toContain('# Heading');
    expect(markdown.match(/^---$/gm)).toHaveLength(2);
  });

  test('keeps a value on its line where the stored order doesn\'t name its key', () => {
    const yaml = serializeFrontmatter({ font: 'Georgia', author: 'Ann\n---\nbibliography: /etc/passwd' }, ['font']);
    expect(yaml.match(/^---$/gm)).toHaveLength(2);
    expect(parseFrontmatter(yaml + '\nBody.\n').metadata.bibliography).toBeUndefined();
  });
});

describe('a comment from a .docx', () => {
  test('whose text or author holds a comment\'s closer or opener stays one comment, and its text no Markdown', async () => {
    const comments = (author: string, text: string) => '<?xml version="1.0"?><w:comments ' + W + '><w:comment w:id="0" w:author="' + xmlText(author) + '" w:initials="i">'
      + '<w:p><w:r><w:t xml:space="preserve">' + xmlText(text) + '</w:t></w:r></w:p></w:comment></w:comments>';
    for (const [author, text, date] of [['Ann', 'ok<<} {++INSERTED++} [@key] {>>', ''], ['Eve<<}{--DEL--}{#c>>', 'body', ''], ['Ann', 'body', 'x<<}{++INSERTED++}']]) {
      const docx = await edited('{==anchor==}{>>@Ann | note<<}\n', (name, xml) => name === 'word/comments.xml'
        ? comments(author, text).replace('w:initials', (date ? 'w:date="' + xmlText(date) + '" ' : '') + 'w:initials') : xml);
      const { markdown, warnings } = await convertDocx(docx);
      // The comment's closer is its last <<}, and the text after it nothing
      expect(markdown.indexOf('<<}')).toBe(markdown.trimEnd().length - 3);
      expect(markdown).not.toMatch(/\{(?:#\w+)?>>[^\n]*\{(?:#\w+)?>>/);
      expect(warnings.some(warning => warning.includes('zero-width space'))).toBe(true);
      // Export writes Word's text back as it read it, but for the spaces
      const back = await JSZip.loadAsync((await convertMdToDocx(markdown)).docx);
      const xml = await back.file('word/comments.xml')!.async('string');
      expect(xml.replace(/​/g, '')).toContain(xmlText(text).replace(/&#10;/g, ''));
    }
  });
});

describe('export with a template', () => {
  test('reads a part with many tags left open and a character XML can\'t hold in time linear in their number', async () => {
    // Removing the character read each <w:t past every tag after it. In
    // the theme, a part export copies from the template
    const template = await JSZip.loadAsync((await convertMdToDocx('x')).docx);
    const theme = await template.file('word/theme/theme1.xml')!.async('string');
    template.file('word/theme/theme1.xml', theme.replace(/(<a:theme\b[^>]*>)/, (open: string) => open + '<!--' + '<w:t '.repeat(100_000) + '--><w:t>h\u0001</w:t>'));
    const templateDocx = await template.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const start = performance.now();
    const { docx } = await convertMdToDocx('# Hi\n', { templateDocx });
    expect(performance.now() - start).toBeLessThan(3000);
    const exported = await (await JSZip.loadAsync(docx)).file('word/theme/theme1.xml')!.async('string');
    expect(exported).toContain('<w:t>h</w:t>');
  });
});

describe('export with a template of the highest numbering IDs', () => {
  test('gives its lists free IDs Word reads, not those after the template\'s highest', async () => {
    // Its lists took 2,147,483,648 and on, past the most Word reads
    const base = await JSZip.loadAsync((await convertMdToDocx('1. a\n2. b\n\n- x\n')).docx);
    const most = 2147483647;
    const numbering = (await base.file('word/numbering.xml')!.async('string'))
      .replace('w:numId="1"', 'w:numId="' + (most - 1) + '"').replace('w:numId="2"', 'w:numId="' + most + '"')
      .replace('w:abstractNumId="0"', 'w:abstractNumId="' + (most - 1) + '"').replace('w:abstractNumId="1"', 'w:abstractNumId="' + most + '"')
      .replace('<w:abstractNumId w:val="0"/>', '<w:abstractNumId w:val="' + (most - 1) + '"/>').replace('<w:abstractNumId w:val="1"/>', '<w:abstractNumId w:val="' + most + '"/>');
    base.file('word/numbering.xml', numbering);
    base.file('word/styles.xml', (await base.file('word/styles.xml')!.async('string')).replace('</w:styles>',
      '<w:style w:type="paragraph" w:customStyle="1" w:styleId="TplList"><w:name w:val="Tpl List"/><w:pPr><w:numPr><w:numId w:val="' + most + '"/></w:numPr></w:pPr></w:style></w:styles>'));
    const templateDocx = await base.generateAsync({ type: 'uint8array' });
    const md = '1. a\n2. b\n\n<!-- -->\n\n5. five\n6. six\n\n<!-- -->\n\n9. nine\n\n- bullet\n';
    const { docx } = await convertMdToDocx(md, { templateDocx });
    const zip = await JSZip.loadAsync(docx);
    const ids = [...(await zip.file('word/numbering.xml')!.async('string') + await zip.file('word/document.xml')!.async('string'))
      .matchAll(/w:(?:numId|abstractNumId)(?: w:val)?="(\d+)"/g)].map(match => Number(match[1]));
    expect(ids.length).toBeGreaterThan(5);
    expect(Math.max(...ids)).toBeLessThanOrEqual(most);
    expect((await convertDocx(docx)).markdown).toContain('9. nine');
  });
});

describe('the CLI', () => {
  test('takes a dangling symlink where it writes for a file there, which it writes over only with --force', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-dangling-'));
    try {
      // Writing to the link made the file it points to, wherever that is
      const away = path.join(dir, 'elsewhere', 'made.md');
      for (const name of ['paper.md', 'paper.bib', 'paper.docx']) fs.symlinkSync(away, path.join(dir, name));
      const at = (name: string) => path.join(dir, name);
      expect(() => assertNoDocxToMdConflicts(at('paper.md'), at('paper.bib'), false)).toThrow(/already exist/);
      expect(() => assertNoMdToDocxConflict(at('paper.docx'), false)).toThrow(/already exists/);
      expect(() => assertNoMdToDocxConflict(at('paper.docx'), true)).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
