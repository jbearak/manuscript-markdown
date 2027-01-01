import { expect, test } from 'bun:test';
import { formattingCommands } from './formatting-commands';
import { TextDocument } from 'vscode-languageserver-textdocument';
import JSZip from 'jszip';
import { additionAndComment, deletionAndComment, substituteAndComment, compactTable, formatLink, highlightAndComment, highlightAndCommentWithId, reflowTable, wrapCodeBlock, wrapLinesNumbered, wrapInlineCode } from './formatting';
import { parseMd } from './md-to-docx';
import { convertMdToOlderDocx as convertMdToDocx } from '../test/paper';
import { convertDocx, extractComments } from './converter';
import { renderWithPlugin } from './test-helpers';

class Position {
  constructor(readonly line: number, readonly character: number) {}
}
class Range {
  constructor(readonly start: Position, readonly end: Position) {}
  get active() { return this.end; }
  get isEmpty() { return this.start.line === this.end.line && this.start.character === this.end.character; }
}

const window: { activeTextEditor?: unknown } = {};
const { applyComment, applyCodeBlockFormatting, applyFormatting, applyLineBasedFormatting, applyTableFormatting } =
  formattingCommands({ window, Range, Selection: Range, EndOfLine: { LF: 1, CRLF: 2 } } as never);

// Use the language server's UTF-16 positions and simultaneous edits. As in
// VS Code, a replacement takes the document's line endings.
function open(text: string, selections: number[][]) {
  const doc = TextDocument.create('test.md', 'markdown', 1, text);
  const positionAt = (offset: number) => {
    const p = doc.positionAt(offset);
    return new Position(p.line, p.character);
  };
  const lines = text.split(/\r?\n/);
  const crlf = text.includes('\r');
  const editor = {
    reads: 0,
    selections: selections.map(([a, b = a]) => new Range(positionAt(a), positionAt(b))),
    document: {
      lineCount: lines.length, eol: crlf ? 2 : 1, positionAt, offsetAt: doc.offsetAt.bind(doc),
      getText: doc.getText.bind(doc), getWordRangeAtPosition: () => undefined,
      lineAt(line: number) {
        editor.reads++;
        return { text: lines[line], range: new Range(new Position(line, 0), new Position(line, lines[line].length)) };
      },
    },
    async edit(apply: (builder: { replace(range: Range, value: string): void }) => void) {
      const edits: { range: Range; newText: string }[] = [];
      apply({ replace(range, value) { edits.push({ range, newText: value.replace(/\r?\n/g, crlf ? '\r\n' : '\n') }); } });
      TextDocument.update(doc, [{ text: TextDocument.applyEdits(doc, edits) }], 2);
      return true;
    },
    selected: () => editor.selections.map(r => doc.getText(r)),
    cursors: () => editor.selections.map(r => doc.offsetAt(r.start)),
  };
  window.activeTextEditor = editor;
  return editor;
}

test('places comment cursors in selection order after earlier replacements and line breaks', async () => {
  const editor = open('One\r\ntwo three', [[9, 14], [0, 8]]);
  await applyFormatting(text => highlightAndComment(text));
  const text = editor.document.getText();
  expect(editor.cursors()).toEqual([text.lastIndexOf('<<}'), text.indexOf('<<}')]);
});

test('selects each inserted code block with the line endings the editor writes', async () => {
  const editor = open('One\r\ntwo', [[0, 3], [5, 8]]);
  await applyCodeBlockFormatting();
  expect(editor.selected()).toEqual(['```\r\nOne\r\n```', '```\r\ntwo\r\n```']);
});

test('comments made in the same millisecond keep separate bodies on Word export', async () => {
  const now = Date.now;
  let markdown: string;
  try {
    Date.now = () => 1800000000000;
    markdown = ['one', 'two'].map((word, i) =>
      highlightAndCommentWithId(word, 'A').newText.replace('<<}', 'comment ' + i + '<<}')).join(' and ');
  } finally {
    Date.now = now;
  }
  const comments = await extractComments((await convertMdToDocx(markdown)).docx);
  expect(Array.from(comments.values(), c => c.text)).toEqual(['comment 0', 'comment 1']);
});

test('a selection ending at column zero leaves the following line alone', async () => {
  const editor = open('One\ntwo\nthree', [[0, 4]]);
  await applyLineBasedFormatting(wrapLinesNumbered);
  expect(editor.document.getText()).toBe('1. One\ntwo\nthree');
});

test('keeps blank lines around a selected table', async () => {
  const text = 'Before\n\n| x |\n|---|\n| 1 |\n\nAfter';
  const editor = open(text, [[7, text.indexOf('After')]]);
  await applyTableFormatting(compactTable);
  expect(editor.document.getText()).toBe(text.replace('|---|', '| --- |'));
});

for (const format of [compactTable, reflowTable]) {
  test(format.name + ' keeps a table when a data row is wider than its header', async () => {
    const text = '| X | Y |\r\n|:---|---:|\r\n| 1 | 2 | 3 |\r\n| 4 | 5 |';
    const editor = open(text, [[2]]);
    await applyTableFormatting(format);
    const result = editor.document.getText();
    expect(parseMd(result)[0].type).toBe('table');
    expect(renderWithPlugin(result)).toContain('<td>3</td>');
    expect(result).toContain('\r\n');
  });

  test(format.name + ' keeps a separator as wide as the unselected header', async () => {
    const header = '| X | Y |\n';
    const text = header + '|:---|---:|\n| 1 | 2 | 3 |\n| 4 | 5 |';
    const editor = open(text, [[header.length, text.length]]);
    await applyTableFormatting(format);
    const result = editor.document.getText();
    expect(result).toStartWith(header);
    expect(result).toContain('3');
    expect(parseMd(result)[0].type).toBe('table');
    expect(renderWithPlugin(result)).toEqual(renderWithPlugin(text));
  });

  test.each([
    ['pipe', '| X |\n|---|\n| 12 |'],
    ['grid', '+---+\n| X |\n+===+\n| 1 |\n+---+'],
    ['HTML', '<table><tr><th>X</th></tr><tr><td>1</td></tr></table>'],
  ])(format.name + ' keeps a %s table inside its footnote', async (_, table) => {
    const indent = (value: string) => value.replace(/^/gm, '    ');
    const head = 'Body[^1].\n\n[^1]: First.\n\n';
    const editor = open(head + indent(table) + '\n\nAfter.', [[head.length + 4]]);
    await applyTableFormatting(format);
    expect(editor.document.getText()).toBe(head + indent(format(table).newText) + '\n\nAfter.');
  });

  test(format.name + ' formats one table once for many cursors, including a selection in it', async () => {
    const text = '| x |\n|---|\n' + '| 1 |\n'.repeat(512);
    const selections = Array.from({ length: 512 }, (_, i) => [14 + i * 6]);
    selections[2].push(selections[2][0] + 1);
    const editor = open(text, selections.reverse());
    let calls = 0;
    await applyTableFormatting((s, separator) => {
      calls++;
      return format(s, separator);
    });
    expect(calls).toBe(1);
    expect(editor.reads).toBeLessThan(2 * editor.document.lineCount);
    expect(editor.document.getText()).toBe(format(text).newText + '\n');
  });
}

test('a code fence in the selection stays inside the new code block', () => {
  const code = 'a\n```\nb';
  expect(renderWithPlugin(wrapCodeBlock(code).newText + '\n\nAfter')).toContain('<code>' + code + '\n</code>');
});

test('a block inserted in prose leaves the surrounding text outside both fences', async () => {
  const editor = open('Before code after', [[7, 11]]);
  await applyCodeBlockFormatting();
  expect(editor.document.getText()).toBe('Before \n```\ncode\n```\n after');
});

test('a block selection through a line ending keeps the following paragraph outside the fence', async () => {
  const editor = open('code\r\nAfter', [[0, 6]]);
  await applyCodeBlockFormatting();
  expect(editor.document.getText()).toBe('```\r\ncode\r\n```\r\nAfter');
});

test.each(['a ` b', '`start', 'end`', ' a ', 'a `` b'])('keeps %s intact inside inline code', async code => {
  const editor = open(code, [[0, code.length]]);
  await applyFormatting(wrapInlineCode);
  expect(renderWithPlugin(editor.document.getText())).toContain('<code>' + code + '</code>');
});

test('line selections that expand to the same line cause just one edit', async () => {
  const editor = open('One two', [[0, 3], [4, 7]]);
  await applyLineBasedFormatting(wrapLinesNumbered);
  expect(editor.document.getText()).toBe('1. One two');
});

test.each([
  ['https://example.org/a)b?a=1&copy;=2', 'https://example.org/a)b?a=1&amp;copy;=2'],
  ['https://example.org/my report.pdf', 'https://example.org/my%20report.pdf'],
])('keeps the whole destination when making a link to %s', async (url, href) => {
  const selection = ' ' + url + '\r\n';
  const editor = open('See' + selection + 'After', [[3, 3 + selection.length]]);
  await applyFormatting(formatLink);
  const link = editor.document.getText();
  expect(editor.cursors()).toEqual([5]);
  expect(link).toEndWith(')\r\nAfter');
  expect(renderWithPlugin(link.replace('[]', '[report]'))).toContain('<a href="' + href + '">report</a>');
});

test('Link keeps a handle in the link text and puts the cursor inside the destination', async () => {
  const editor = open('@person', [[0, 7]]);
  await applyFormatting(formatLink);
  const link = editor.document.getText();
  expect(editor.cursors()).toEqual([link.length - 1]);
  expect(renderWithPlugin(link.replace('()', '(site)'))).toContain('<a href="site">@person</a>');
});

test('Link preserves a selected paragraph break', () => {
  expect(formatLink('\r\n\r\n').newText).toBe('[]()\r\n\r\n');
});

test('Link leaves a URL and a following paragraph out of a single destination', () => {
  const selection = 'https://e.org/x\n\nNext paragraph.';
  expect(formatLink(selection).newText).toBe(selection);
});

test.each([
  ['Dose [mg', 'Dose [mg'],
  ['P] < 5', 'P] &lt; 5'],
  ['C:\\', 'C:\\'],
  ['[balanced] and `a]b` [x', '[balanced] and <code>a]b</code> [x'],
  ['\\[escaped] and **bold**', '[escaped] and <strong>bold</strong>'],
])('Link includes the whole selection %s', async (selection, label) => {
  const editor = open(selection, [[0, selection.length]]);
  await applyFormatting(formatLink);
  const link = editor.document.getText();
  expect(editor.cursors()).toEqual([link.length - 1]);
  const markdown = link.replace('()', '(site)');
  expect(renderWithPlugin(markdown)).toContain('<a href="site">' + label + '</a>');
  expect(parseMd(markdown)[0].runs?.every(run => run.href === 'site')).toBe(true);
});

test.each(['a [link](url)', 'a citation [@ref]'])('Link leaves %s intact where the outer link would fail', text => {
  expect(formatLink(text).newText).toBe(text);
});

for (const command of [highlightAndComment, highlightAndCommentWithId, additionAndComment, deletionAndComment, substituteAndComment]) {
  test(command.name + ' keeps the adjacent table cell and the reviewer in Word and preview', async () => {
    const source = 'Fruit | Count\r\n--- | ---\r\napple | 75\r\n\r\nProse';
    const apple = source.indexOf('apple');
    const editor = open(source, [[apple, apple + 5], [source.indexOf('Prose'), source.length]]);
    await applyComment(command, 'Sam (2024-01-15 14:30)');
    const result = editor.document.getText();
    const [cell, prose] = editor.cursors();
    expect(result.slice(0, cell)).toEndWith(' \\| ');
    expect(result.slice(0, prose)).toEndWith(' | ');
    expect(result.slice(prose)).toBe('<<}');
    expect(result.slice(cell, cell + 3)).toBe('<<}');
    const written = result.slice(0, cell) + 'Verify' + result.slice(cell);
    const html = renderWithPlugin(written);
    expect(html).toContain('<td>75</td>');
    expect(html).toContain('data-comment="@Sam (2024-01-15 14:30) | Verify"');
    const { docx } = await convertMdToDocx(written);
    expect(Array.from((await extractComments(docx)).values()).some(c => c.author === 'Sam' && c.text === 'Verify')).toBe(true);
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('>75</w:t>');
    zip.file('word/document.xml', xml.replace('>75</w:t>', '>80</w:t>'));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(renderWithPlugin(back.markdown)).toContain('<td>80</td>');
    expect(back.markdown).toContain('Verify');
  });
}

test('commenting on a header and a note table keeps both tables intact', async () => {
  const text = '| Fruit | Count |\n|---|---|\n| apple | 75 |\n\nSee[^n].\n\n[^n]: Extra\n\n    | Fruit | Count |\n    |---|---|\n    | pear | 90 |';
  const editor = open(text, [[2, 7], [text.indexOf('pear'), text.indexOf('pear') + 4]]);
  await applyComment(highlightAndComment, 'Sam');
  const html = renderWithPlugin(editor.document.getText().replaceAll('<<}', 'Verify<<}'));
  expect(html).toContain('<td>75</td>');
  expect(html).toContain('<td>90</td>');
  expect(html.match(/data-comment="@Sam \| Verify"/g)).toHaveLength(2);
});

for (const format of [compactTable, reflowTable]) {
  test(format.name + ' keeps a row of dashes selected in a note table', async () => {
    const text = 'Body[^a]\n\n[^a]: Note\n\n    | Heading |\n    |---|\n    | :-: |\n    | hello |';
    const editor = open(text, [[text.indexOf(':-:'), text.length]]);
    await applyTableFormatting(format);
    expect(renderWithPlugin(editor.document.getText())).toContain('<td>:-:</td>');
  });
}

test('an attribution in a grid cell stays with its comment after the line grows', async () => {
  const source = '+-------+-------+\n| Fruit | Count |\n+=======+=======+\n| 🍎    | 75    |\n+-------+-------+';
  const at = source.indexOf('🍎');
  const editor = open(source, [[at, at + 2]]);
  await applyComment(highlightAndCommentWithId, 'Sam');
  const written = editor.document.getText().replace('<<}', 'Verify<<}');
  expect(renderWithPlugin(written)).toContain('<td>75</td>');
  const { docx } = await convertMdToDocx(written);
  expect(Array.from((await extractComments(docx)).values(), c => [c.author, c.text])).toEqual([['Sam', 'Verify']]);
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file('word/document.xml')!.async('string');
  expect(xml).toContain('>75</w:t>');
  zip.file('word/document.xml', xml.replace('>75</w:t>', '>80</w:t>'));
  const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
  expect(renderWithPlugin(back.markdown)).toContain('<td>80</td>');
  expect(back.markdown).toContain('Verify');
});
