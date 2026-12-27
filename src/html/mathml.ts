// Equations in HTML export, as MathML, which browsers draw with no script
// or font of ours. What an equation shows is decided in latex-to-omml.ts, as
// for Word: this only writes that Office Math as MathML, its tracked changes
// as elements with a class (see styles.ts). MathML Core, which browsers
// implement, has no menclose, mathvariant (but normal) or column alignment
// attributes, so boxes, letters' styles and columns are written otherwise.

import { nameOf, type XmlNode } from '../scoped-xml';
import { xmlParser } from '../xml-parser';
import { escapeHtmlText } from '../gfm';

const parser = xmlParser({ ignoreAttributes: false, attributeNamePrefix: '@_', preserveOrder: true, parseTagValue: false, parseAttributeValue: false, trimValues: false });

const local = (name: string) => name.slice(name.indexOf(':') + 1);
const nodesIn = (node: XmlNode | undefined): XmlNode[] => (node && node[nameOf(node)] as XmlNode[] | undefined) ?? [];
const elements = (node: XmlNode | undefined) => nodesIn(node).filter(n => nameOf(n) !== '#text');
const child = (node: XmlNode | undefined, name: string) => elements(node).find(n => local(nameOf(n)) === name);
const valueOf = (node: XmlNode | undefined): string | undefined => {
  for (const [key, value] of Object.entries(node?.[':@'] ?? {})) if (local(key.replace(/^@_/, '')) === 'val') return String(value);
  return undefined;
};
const property = (node: XmlNode | undefined, properties: string, name: string) => valueOf(child(child(node, properties), name));
/** Whether an on/off property is on: there with no value, or a true one */
const isOn = (node: XmlNode | undefined) => !!node && !/^(?:0|false|off)$/.test(valueOf(node) ?? '1');

/** Spaces' widths, in ems */
const SPACES: Record<string, number> = {
  '\u00A0': 0.25, '\u2002': 0.5, '\u2003': 1, '\u2004': 0.333, '\u2005': 0.25, '\u2006': 0.167,
  '\u2009': 0.167, '\u200A': 0.083, '\u202F': 0.167, '\u205F': 0.222, '\u3000': 1,
};
/** Symbols that are quantities, not operators */
const IDENTIFIERS = new Set([...'∞∅∂∇°%…⋯⋮⋱ℏ$€£¥′″‴?@#&_']);
/** Brackets, which stretch only as delimiters (m:d) do */
const FENCES = new Set([...'()[]{}|‖⟨⟩⌈⌉⌊⌋/\\']);
const RELATION_RE = /^<mo[^>]*>[=<>≈≤≥≠≡∼≃≅∝→←↔⇒⇐⇔∈∉⊂⊃⊆⊇≪≫:]|^<mo[^>]*>&[lg]t;/;
/** A sign right after a relation, an opening bracket or a comma, which is a
 *  number's own, set close to it, not one between two */
const SIGN_RE = /(<mo[^>]*>(?:[=<>≈≤≥≠≡∼∝→∈([{,]|&[lg]t;)<\/mo>)<mo>([+−±∓])/g;
const ACCENTS: Record<string, string> = {
  '~': '˜', '¯': '‾', '\u0302': 'ˆ', '\u0303': '˜', '\u0304': '‾', '\u0305': '‾', '\u0307': '˙', '\u0308': '¨', '\u20D7': '→',
  '\u0301': '´', '\u0300': '`', '\u030C': 'ˇ', '\u0306': '˘',
};

/** Where each style's letters start in Unicode's Mathematical Alphanumeric
 *  Symbols: A, a, 0, Α and α, or 0 for none */
const ALPHABETS: Record<string, [number, number, number, number, number]> = {
  bold: [0x1D400, 0x1D41A, 0x1D7CE, 0x1D6A8, 0x1D6C2],
  'bold-italic': [0x1D468, 0x1D482, 0x1D7CE, 0x1D71C, 0x1D736],
  script: [0x1D49C, 0x1D4B6, 0, 0, 0],
  fraktur: [0x1D504, 0x1D51E, 0, 0, 0],
  'double-struck': [0x1D538, 0x1D552, 0x1D7D8, 0, 0],
  'sans-serif': [0x1D5A0, 0x1D5BA, 0x1D7E2, 0, 0],
  monospace: [0x1D670, 0x1D68A, 0x1D7F6, 0, 0],
};
/** Those Unicode had before, elsewhere */
const LETTERLIKE: Record<string, string> = {
  scriptB: 'ℬ', scriptE: 'ℰ', scriptF: 'ℱ', scriptH: 'ℋ', scriptI: 'ℐ', scriptL: 'ℒ', scriptM: 'ℳ', scriptR: 'ℛ', scripte: 'ℯ', scriptg: 'ℊ', scripto: 'ℴ',
  frakturC: 'ℭ', frakturH: 'ℌ', frakturI: 'ℑ', frakturR: 'ℜ', frakturZ: 'ℨ',
  'double-struckC': 'ℂ', 'double-struckH': 'ℍ', 'double-struckN': 'ℕ', 'double-struckP': 'ℙ', 'double-struckQ': 'ℚ', 'double-struckR': 'ℝ', 'double-struckZ': 'ℤ',
};

/** Greek's variant letters, which end each bold alphabet in this order */
const VARIANTS = [...'ϵϑϰϕϱϖ'];
const VARIANTS_START: Record<string, number> = { bold: 0x1D6DC, 'bold-italic': 0x1D750 };

function styled(text: string, alphabet: string | undefined): string {
  const starts = alphabet === undefined ? undefined : ALPHABETS[alphabet];
  if (!starts) return text;
  return [...text].map(ch => {
    const at = ch.codePointAt(0)!;
    const from = (start: number, first: number) => start ? String.fromCodePoint(start + at - first) : ch;
    if (LETTERLIKE[alphabet + ch]) return LETTERLIKE[alphabet + ch];
    if (ch >= 'A' && ch <= 'Z') return from(starts[0], 0x41);
    if (ch >= 'a' && ch <= 'z') return from(starts[1], 0x61);
    if (ch >= '0' && ch <= '9') return from(starts[2], 0x30);
    if (ch >= 'Α' && ch <= 'Ω') return from(starts[3], 0x391);
    if (ch >= 'α' && ch <= 'ω') return from(starts[4], 0x3B1);
    if (VARIANTS.includes(ch) && VARIANTS_START[alphabet!]) return String.fromCodePoint(VARIANTS_START[alphabet!] + VARIANTS.indexOf(ch));
    return ch;
  }).join('');
}

const mrow = (content: string, attrs = '') => '<mrow' + attrs + '>' + content + '</mrow>';
const operator = (ch: string, attrs = '') => '<mo' + attrs + '>' + escapeHtmlText(ch === '-' ? '−' : ch) + '</mo>';

function runMathml(run: XmlNode): string {
  const properties = child(run, 'rPr');
  // Word's own run properties, the w:rPr of a hidden comment or a highlight
  const word = elements(run).filter(n => nameOf(n) === 'w:rPr');
  if (word.some(p => isOn(child(p, 'vanish')))) return '';
  const text = elements(run).filter(n => local(nameOf(n)) === 't').flatMap(nodesIn).map(n => String(n['#text'] ?? '')).join('');
  const style = valueOf(child(properties, 'sty'));
  const isText = isOn(child(properties, 'nor'));
  const alphabet = valueOf(child(properties, 'scr')) ?? (style === 'b' ? 'bold' : style === 'bi' ? 'bold-italic' : undefined);
  const plain = isText || style === 'p' || style === 'b';
  const mathml = textMathml(text, isText, plain, alphabet);
  return word.some(p => child(p, 'highlight')) && mathml ? mrow(mathml, ' class="math-highlight"') : mathml;
}

function textMathml(text: string, isText: boolean, plain: boolean, alphabet: string | undefined): string {
  if (plain && !/^\s*$/.test(text)) {
    // A name, as sin or kg, is one identifier, upright where it has more
    // than one letter, and words, as \text{if } writes, are text
    if (!isText && /^[\p{L}\p{M}]+$/u.test(text)) {
      const shown = styled(text, alphabet);
      return '<mi' + ([...shown].length === 1 && shown === text ? ' mathvariant="normal"' : '') + '>' + escapeHtmlText(shown) + '</mi>';
    }
    if (isText || /\s|[\p{L}\p{N}]{2}/u.test(text)) return '<mtext>' + escapeHtmlText(styled(text, alphabet)).replace(/\s/g, '\u00A0') + '</mtext>';
  }
  let out = '';
  for (const ch of text) {
    if (SPACES[ch] !== undefined) out += '<mspace width="' + SPACES[ch] + 'em"></mspace>';
    // The source's own spaces, which TeX and Word leave out of math
    else if (/[\s\u200B-\u200D\u2060-\u2064]/.test(ch)) continue;
    else if (/\p{N}/u.test(ch)) out += '<mn>' + styled(ch, alphabet) + '</mn>';
    else if (/[\p{L}\p{M}]/u.test(ch)) out += '<mi' + (plain && !alphabet ? ' mathvariant="normal"' : '') + '>' + styled(ch, alphabet) + '</mi>';
    else if (IDENTIFIERS.has(ch)) out += '<mi mathvariant="normal">' + escapeHtmlText(ch) + '</mi>';
    else out += operator(ch, FENCES.has(ch) ? ' stretchy="false"' : '');
  }
  return out;
}

/** The text of a run with no style, as export writes a row's & and # */
function mark(node: XmlNode): string | undefined {
  if (nameOf(node) !== 'm:r' || child(node, 'rPr')) return undefined;
  const text = elements(node).filter(n => local(nameOf(n)) === 't').flatMap(nodesIn).map(n => String(n['#text'] ?? '')).join('');
  return text === '&' || text === '#' ? text : undefined;
}

/** What `nodes` show in a row. Export writes a number a digit a run, so
 *  the digits, and a point between two, go in one element here. */
function rowMathml(nodes: XmlNode[]): string {
  return nodes.map(elementMathml).join('')
    .replace(/<mn>[^<]*<\/mn>(?:(?:<mo>\.<\/mo>)?<mn>[^<]*<\/mn>)+/g, number => '<mn>' + number.replace(/<[^>]*>/g, '') + '</mn>')
    .replace(SIGN_RE, '$1<mo form="prefix">$2');
}

const part = (node: XmlNode, name: string) => mrow(rowMathml(elements(child(node, name))));

function elementMathml(node: XmlNode): string {
  switch (local(nameOf(node))) {
    case 'r': return runMathml(node);
    case 'ins': return mrow(rowMathml(elements(node)), ' class="math-addition"');
    case 'del': return mrow(rowMathml(elements(node)), ' class="math-deletion"');
    case 'sSup': return '<msup>' + part(node, 'e') + part(node, 'sup') + '</msup>';
    case 'sSub': return '<msub>' + part(node, 'e') + part(node, 'sub') + '</msub>';
    case 'sSubSup': return '<msubsup>' + part(node, 'e') + part(node, 'sub') + part(node, 'sup') + '</msubsup>';
    case 'f': {
      const type = property(node, 'fPr', 'type');
      if (type === 'lin' || type === 'skw') return mrow(part(node, 'num') + operator('/', ' stretchy="false"') + part(node, 'den'));
      return '<mfrac' + (type === 'noBar' ? ' linethickness="0"' : '') + '>' + part(node, 'num') + part(node, 'den') + '</mfrac>';
    }
    case 'rad':
      return child(node, 'deg') && !isOn(child(child(node, 'radPr'), 'degHide'))
        ? '<mroot>' + part(node, 'e') + part(node, 'deg') + '</mroot>'
        : '<msqrt>' + part(node, 'e') + '</msqrt>';
    case 'd': {
      const delimiter = (name: string, absent: string, form: string) => {
        const ch = property(node, 'dPr', name) ?? absent;
        return ch && operator(ch, ' fence="true" stretchy="true" symmetric="true" form="' + form + '"');
      };
      return mrow(delimiter('begChr', '(', 'prefix')
        + elements(node).filter(n => local(nameOf(n)) === 'e').map(e => mrow(rowMathml(elements(e)))).join(delimiter('sepChr', '|', 'infix'))
        + delimiter('endChr', ')', 'postfix'));
    }
    case 'nary': {
      const chr = property(node, 'naryPr', 'chr') ?? '∫';
      const beside = (property(node, 'naryPr', 'limLoc') ?? (/[∫-∳]/.test(chr) ? 'subSup' : 'undOvr')) === 'subSup';
      const limit = (name: string) => child(node, name) && !isOn(child(child(node, 'naryPr'), name + 'Hide')) ? part(node, name) : '';
      const sub = limit('sub'), sup = limit('sup');
      const base = operator(chr, beside ? ' movablelimits="false"' : '');
      const tag = beside ? (sub && sup ? 'msubsup' : sub ? 'msub' : 'msup') : (sub && sup ? 'munderover' : sub ? 'munder' : 'mover');
      return (sub || sup ? '<' + tag + '>' + base + sub + sup + '</' + tag + '>' : base) + part(node, 'e');
    }
    case 'func': return part(node, 'fName') + '<mo>\u2061</mo>' + '<mspace width="0.167em"></mspace>' + part(node, 'e');
    case 'acc': {
      const chr = property(node, 'accPr', 'chr') ?? '\u0302';
      return '<mover accent="true">' + part(node, 'e') + operator(ACCENTS[chr] ?? chr, ' stretchy="false"') + '</mover>';
    }
    case 'bar': {
      const below = property(node, 'barPr', 'pos') !== 'top';
      return below ? '<munder>' + part(node, 'e') + operator('_', ' stretchy="true"') + '</munder>'
        : '<mover>' + part(node, 'e') + operator('‾', ' stretchy="true"') + '</mover>';
    }
    case 'groupChr': {
      const chr = property(node, 'groupChrPr', 'chr') ?? '\u23DF';
      const tag = property(node, 'groupChrPr', 'pos') === 'top' ? 'mover' : 'munder';
      return '<' + tag + '>' + part(node, 'e') + operator(chr, ' stretchy="true"') + '</' + tag + '>';
    }
    case 'limLow': return '<munder>' + part(node, 'e') + part(node, 'lim') + '</munder>';
    case 'limUpp': return '<mover>' + part(node, 'e') + part(node, 'lim') + '</mover>';
    case 'borderBox': {
      const properties = child(node, 'borderBoxPr');
      const on = (name: string) => isOn(child(properties, name));
      const classes = [
        ...(['hideTop', 'hideBot', 'hideLeft', 'hideRight'].every(on) ? [] : ['math-box']),
        ...(on('strikeBLTR') && on('strikeTLBR') ? ['math-strike-both'] : on('strikeBLTR') ? ['math-strike-up'] : on('strikeTLBR') ? ['math-strike-down'] : []),
        ...(on('strikeH') ? ['math-strike-across'] : []),
      ];
      return mrow(rowMathml(elements(child(node, 'e'))), ' class="' + classes.join(' ') + '"');
    }
    case 'phant': {
      const properties = child(node, 'phantPr');
      const shown = !child(properties, 'show') || isOn(child(properties, 'show'));
      const content = shown ? part(node, 'e') : '<mphantom>' + part(node, 'e') + '</mphantom>';
      const zero = (isOn(child(properties, 'zeroWid')) ? ' width="0"' : '') + (isOn(child(properties, 'zeroAsc')) ? ' height="0"' : '') + (isOn(child(properties, 'zeroDesc')) ? ' depth="0"' : '');
      return zero ? '<mpadded' + zero + '>' + content + '</mpadded>' : content;
    }
    case 'm':
      return '<mtable>' + elements(node).filter(n => local(nameOf(n)) === 'mr').map(row =>
        '<mtr>' + elements(row).filter(n => local(nameOf(n)) === 'e').map(cell => '<mtd>' + rowMathml(elements(cell)) + '</mtd>').join('') + '</mtr>').join('') + '</mtable>';
    case 'eqArr': return equationArray(node);
    default: return /Pr$/.test(local(nameOf(node))) ? '' : rowMathml(elements(node));
  }
}

/** An equation array: each row split at its alignment marks, right- and
 *  left-aligned in turn, as TeX's align sets them, or, where no part starts
 *  with a relation, as in cases, each left-aligned; and a row's number,
 *  after its #, in a column at the end */
function equationArray(node: XmlNode): string {
  const rows = elements(node).filter(n => local(nameOf(n)) === 'e').map(row => {
    const cells: XmlNode[][] = [[]];
    let number: XmlNode[] | undefined;
    for (const el of elements(row)) {
      const at = number ? undefined : mark(el);
      if (at === '&') cells.push([]);
      else if (at === '#') number = [];
      else (number ?? cells[cells.length - 1]).push(el);
    }
    return { cells: cells.map(rowMathml), number: number && rowMathml(number) };
  });
  const columns = rows.reduce((most, row) => Math.max(most, row.cells.length), 1);
  const aligned = rows.some(row => row.cells.slice(1).some(cell => RELATION_RE.test(cell)));
  const numbered = rows.some(row => row.number !== undefined);
  const cell = (content: string, name: string) => '<mtd class="' + name + '">' + content + '</mtd>';
  return '<mtable class="math-rows" displaystyle="true">' + rows.map(row => '<mtr>'
    + row.cells.map((content, k) => cell(
      // A sign that starts a part goes on from the one before it
      k ? content.replace(/^<mo>([+−±∓])/, '<mo form="infix">$1') : content,
      columns === 1 ? 'math-center' : !aligned ? (k ? 'math-left math-apart' : 'math-left') : k % 2 ? 'math-left' : k ? 'math-right math-apart' : 'math-right')).join('')
    // Rows shorter than the widest, only where a number has to come after
    + (numbered ? '<mtd></mtd>'.repeat(columns - row.cells.length) + cell(row.number ?? '', 'math-number') : '')
    + '</mtr>').join('') + '</mtable>';
}

/** The MathML of `omml`, an equation as export writes it (m:oMath, or in
 *  display math m:oMathPara) */
export function ommlToMathml(omml: string, display: boolean): string {
  return '<math' + (display ? ' display="block"' : '') + '>' + mrow(rowMathml(parser.parse(omml) as XmlNode[])) + '</math>';
}
