// Office Math (OMML) set as boxes for PDF export.
//
// Each construct export writes (latex-to-omml.ts) becomes a box with a
// width, an ascent and a descent, which the line it's on measures, and a
// draw function. Letters are italic, digits and operators upright, as
// Word sets math; Cambria Math's place is taken by Liberation Serif.
// Constructs outside the list below are set as their content in a row.

import { nameOf, type XmlNode } from '../scoped-xml';
import { maxOf } from '../arrays';
import type { Face } from './fonts';

export interface MathDraw {
  text(text: string, face: Face, size: number, x: number, baseline: number): void;
  line(x1: number, y1: number, x2: number, y2: number, thickness: number): void;
}

export interface MathFonts {
  regular: Face;
  italic: Face;
  bold: Face;
  width(face: Face, text: string, size: number): number;
}

export interface MathBox {
  width: number;
  ascent: number;
  descent: number;
  /** Where an equation array's row aligns (an & in the row), from the box's left */
  align?: number;
  draw(out: MathDraw, x: number, baseline: number): void;
}

const local = (name: string) => name.slice(name.indexOf(':') + 1);
const kids = (node: XmlNode): XmlNode[] => (node[nameOf(node)] as XmlNode[] | undefined) ?? [];
const elements = (node: XmlNode | undefined) => node ? kids(node).filter(n => nameOf(n) !== '#text') : [];
const child = (node: XmlNode | undefined, name: string) => elements(node).find(n => local(nameOf(n)) === name);
const attr = (node: XmlNode | undefined, name: string): string | undefined => {
  for (const [key, value] of Object.entries(node?.[':@'] ?? {})) if (local(key.replace(/^@_/, '')) === name) return value;
  return undefined;
};
const textOf = (node: XmlNode): string => kids(node).map(n => nameOf(n) === '#text' ? String(n['#text']) : textOf(n)).join('');

const RELATIONS = new Set([...'=<>≈≤≥≠≡∼≃∝→←↔⇒⇐⇔∈∉⊂⊃⊆⊇:']);
const BINARY = new Set([...'+−-±∓×÷·∗∘∪∩∧∨']);

function hbox(boxes: MathBox[]): MathBox {
  let width = 0, ascent = 0, descent = 0;
  let align: number | undefined;
  for (const b of boxes) {
    if (b.align !== undefined && align === undefined) align = width + b.align;
    width += b.width;
    ascent = Math.max(ascent, b.ascent);
    descent = Math.max(descent, b.descent);
  }
  return {
    width, ascent, descent, align,
    draw(out, x, baseline) {
      let cx = x;
      for (const b of boxes) { b.draw(out, cx, baseline); cx += b.width; }
    },
  };
}

const space = (width: number): MathBox => ({ width, ascent: 0, descent: 0, draw() {} });

export class MathSetter {
  private eqArrDepth = 0;
  constructor(private fonts: MathFonts) {}

  /** The box of an m:oMath at `size` points */
  set(node: XmlNode, size: number): MathBox {
    return this.row(node, size, false);
  }

  private row(node: XmlNode | undefined, size: number, script: boolean): MathBox {
    const boxes: MathBox[] = [];
    for (const el of elements(node)) {
      const box = this.element(el, size, script, boxes.length === 0);
      if (box) boxes.push(box);
    }
    if (!boxes.length) return { width: 0, ascent: size * 0.7, descent: size * 0.2, draw() {} };
    return hbox(boxes);
  }

  private text(text: string, size: number, plain: boolean, bold: boolean, first: boolean, script: boolean, literal = false): MathBox {
    const parts: MathBox[] = [];
    for (const ch of [...text]) {
      // An & marks where an equation array's row aligns; elsewhere it's an &
      if (ch === '&' && this.eqArrDepth > 0 && !literal) {
        parts.push({ width: 0, ascent: 0, descent: 0, align: 0, draw() {} });
        continue;
      }
      const italic = !plain && /[A-Za-zα-ωϑϕϵ]/.test(ch);
      const face = bold ? this.fonts.bold : italic ? this.fonts.italic : this.fonts.regular;
      const shown = ch === '-' ? '−' : ch;
      const w = this.fonts.width(face, shown, size);
      const gap = script ? 0 : RELATIONS.has(shown) ? size * 0.28 : BINARY.has(shown) && !(first && parts.length === 0) ? size * 0.22 : 0;
      if (gap) parts.push(space(gap));
      parts.push({
        width: w,
        ascent: face.ascent * size * 0.82,
        descent: face.descent * size * 0.82,
        draw: (out, x, baseline) => out.text(shown, face, size, x, baseline),
      });
      if (gap) parts.push(space(gap));
    }
    return hbox(parts);
  }

  private element(el: XmlNode, size: number, script: boolean, first: boolean): MathBox | undefined {
    const small = size * 0.7;
    switch (local(nameOf(el))) {
      case 'r': {
        // A hidden run (w:vanish), as a LaTeX comment export keeps, isn't shown
        if (elements(el).some(n => local(nameOf(n)) === 'rPr' && elements(n).some(v => local(nameOf(v)) === 'vanish' && !/^(0|false|off)$/.test(attr(v, 'val') ?? '')))) return undefined;
        const rPr = child(el, 'rPr');
        const sty = attr(child(rPr, 'sty'), 'val');
        const plain = sty === 'p' || sty === 'b' || !!child(rPr, 'nor');
        const t = elements(el).filter(n => local(nameOf(n)) === 't').map(textOf).join('');
        // Export writes an alignment mark as a run with no math style; a
        // styled run (m:sty, m:nor), as \text{R\&D} writes, is text, its & an &
        return this.text(t, size, plain, sty === 'b' || sty === 'bi', first, script, sty !== undefined || !!child(rPr, 'nor'));
      }
      case 'e': case 'num': case 'den': case 'sub': case 'sup': case 'deg': case 'fName': case 'lim': case 'oMath':
        return this.row(el, size, script);
      case 'sSup': case 'sSub': case 'sSubSup': case 'sPre': {
        const base = this.row(child(el, 'e'), size, script);
        const sup = child(el, 'sup') ? this.row(child(el, 'sup'), small, true) : undefined;
        const sub = child(el, 'sub') ? this.row(child(el, 'sub'), small, true) : undefined;
        const supShift = Math.max(size * 0.38, base.ascent - small * 0.4);
        const subShift = Math.max(size * 0.15, base.descent);
        const scriptWidth = Math.max(sup?.width ?? 0, sub?.width ?? 0);
        const pre = local(nameOf(el)) === 'sPre';
        return {
          width: base.width + scriptWidth + size * 0.05,
          ascent: Math.max(base.ascent, sup ? supShift + sup.ascent : 0),
          descent: Math.max(base.descent, sub ? subShift + sub.descent : 0),
          draw(out, x, baseline) {
            const baseX = pre ? x + scriptWidth : x;
            const scriptX = pre ? x : x + base.width + size * 0.03;
            base.draw(out, baseX, baseline);
            sup?.draw(out, scriptX, baseline + supShift);
            sub?.draw(out, scriptX, baseline - subShift);
          },
        };
      }
      case 'f': {
        const type = attr(child(child(el, 'fPr'), 'type'), 'val');
        const s = script ? small : size;
        const numBox = this.row(child(el, 'num'), s, script);
        const denBox = this.row(child(el, 'den'), s, script);
        if (type === 'lin' || type === 'skw') {
          return hbox([numBox, this.text('/', s, true, false, false, true), denBox]);
        }
        const axis = size * 0.27, gap = size * 0.12, rule = type === 'noBar' ? 0 : Math.max(size * 0.05, 0.5);
        const width = Math.max(numBox.width, denBox.width) + size * 0.2;
        return {
          width,
          ascent: axis + gap + numBox.descent + numBox.ascent,
          descent: Math.max(0, gap + denBox.ascent + denBox.descent - axis),
          draw(out, x, baseline) {
            numBox.draw(out, x + (width - numBox.width) / 2, baseline + axis + gap + numBox.descent);
            denBox.draw(out, x + (width - denBox.width) / 2, baseline + axis - gap - denBox.ascent);
            if (rule) out.line(x + size * 0.05, baseline + axis, x + width - size * 0.05, baseline + axis, rule);
          },
        };
      }
      case 'rad': {
        const body = this.row(child(el, 'e'), size, script);
        const hideDeg = attr(child(child(el, 'radPr'), 'degHide'), 'val');
        const deg = child(el, 'deg') && !/^(1|on|true)$/.test(hideDeg ?? '') ? this.row(child(el, 'deg'), size * 0.5, true) : undefined;
        const sign = size * 0.55, gap = size * 0.1, rule = Math.max(size * 0.05, 0.5);
        const lead = deg ? Math.max(deg.width - sign * 0.4, 0) : 0;
        return {
          width: lead + sign + body.width + size * 0.1,
          ascent: body.ascent + gap + rule + (deg ? deg.ascent * 0.5 : 0),
          descent: body.descent,
          draw(out, x, baseline) {
            const top = baseline + body.ascent + gap;
            const x0 = x + lead;
            out.line(x0, baseline + size * 0.25, x0 + sign * 0.25, baseline + size * 0.32, rule);
            out.line(x0 + sign * 0.25, baseline + size * 0.32, x0 + sign * 0.55, baseline - body.descent, rule);
            out.line(x0 + sign * 0.55, baseline - body.descent, x0 + sign, top, rule);
            out.line(x0 + sign, top, x0 + sign + body.width + size * 0.1, top, rule);
            deg?.draw(out, x, baseline + size * 0.45);
            body.draw(out, x0 + sign + size * 0.05, baseline);
          },
        };
      }
      case 'd': {
        const dPr = child(el, 'dPr');
        const beg = attr(child(dPr, 'begChr'), 'val') ?? '(';
        const end = attr(child(dPr, 'endChr'), 'val') ?? ')';
        const sep = attr(child(dPr, 'sepChr'), 'val') ?? '|';
        const parts = elements(el).filter(n => local(nameOf(n)) === 'e').map(e => this.row(e, size, script));
        const inner: MathBox[] = [];
        parts.forEach((p, i) => { if (i) inner.push(this.text(sep, size, true, false, false, true)); inner.push(p); });
        const body = hbox(inner);
        const height = Math.max(body.ascent + body.descent, size);
        const dsize = Math.max(size, height * 0.95);
        const delim = (c: string) => c ? this.text(c, dsize, true, false, false, true) : space(0);
        const open = delim(beg), close = delim(end);
        const shift = (body.ascent - body.descent) / 2 - (dsize * 0.25);
        const lift = (b: MathBox): MathBox => ({ ...b, ascent: b.ascent + shift, descent: b.descent - shift, draw: (out, x, bl) => b.draw(out, x, bl + shift) });
        return hbox([lift(open), body, lift(close)]);
      }
      case 'nary': {
        const naryPr = child(el, 'naryPr');
        const chr = attr(child(naryPr, 'chr'), 'val') ?? '∫';
        const limLoc = attr(child(naryPr, 'limLoc'), 'val') ?? (chr === '∫' || chr === '∮' ? 'subSup' : 'undOvr');
        const hide = (name: string) => /^(1|on|true)$/.test(attr(child(naryPr, name), 'val') ?? '');
        const opSize = script ? size : size * 1.4;
        const op = this.text(chr, opSize, true, false, false, true);
        const sub = !hide('subHide') && child(el, 'sub') ? this.row(child(el, 'sub'), small, true) : undefined;
        const sup = !hide('supHide') && child(el, 'sup') ? this.row(child(el, 'sup'), small, true) : undefined;
        const body = this.row(child(el, 'e'), size, script);
        const opShift = -(opSize - size) * 0.3;
        if (limLoc === 'undOvr' && !script) {
          const width = Math.max(op.width, sub?.width ?? 0, sup?.width ?? 0);
          const opBox: MathBox = {
            width: width + size * 0.15,
            ascent: op.ascent + opShift + (sup ? sup.ascent + sup.descent + size * 0.1 : 0),
            descent: op.descent - opShift + (sub ? sub.ascent + sub.descent + size * 0.1 : 0),
            draw(out, x, baseline) {
              op.draw(out, x + (width - op.width) / 2, baseline + opShift);
              sup?.draw(out, x + (width - sup.width) / 2, baseline + opShift + op.ascent + size * 0.1 + sup.descent);
              sub?.draw(out, x + (width - sub.width) / 2, baseline + opShift - op.descent - size * 0.1 - sub.ascent);
            },
          };
          return hbox([opBox, body]);
        }
        const scriptWidth = Math.max(sup?.width ?? 0, sub?.width ?? 0);
        const opBox: MathBox = {
          width: op.width + scriptWidth + size * 0.15,
          ascent: Math.max(op.ascent + opShift, sup ? size * 0.6 + sup.ascent : 0),
          descent: Math.max(op.descent - opShift, sub ? size * 0.3 + sub.descent : 0),
          draw(out, x, baseline) {
            op.draw(out, x, baseline + opShift);
            sup?.draw(out, x + op.width, baseline + size * 0.6);
            sub?.draw(out, x + op.width * 0.7, baseline - size * 0.3);
          },
        };
        return hbox([opBox, body]);
      }
      case 'func':
        return hbox([this.row(child(el, 'fName'), size, script), space(size * 0.17), this.row(child(el, 'e'), size, script)]);
      case 'acc': {
        const chr = attr(child(child(el, 'accPr'), 'chr'), 'val') ?? '̂';
        const body = this.row(child(el, 'e'), size, script);
        const shown = chr.replace(/[̀-ͯ]/, c => ({ '̂': '^', '̃': '~', '̄': '¯', '̇': '˙', '̈': '¨', '⃗': '→', '́': '´', '̀': '`', '̌': 'ˇ', '̆': '˘' } as Record<string, string>)[c] ?? '^');
        const acc = this.text(shown, size * 0.8, true, false, false, true);
        return {
          width: Math.max(body.width, acc.width), ascent: body.ascent + size * 0.35, descent: body.descent,
          draw(out, x, baseline) {
            body.draw(out, x, baseline);
            acc.draw(out, x + (Math.max(body.width, acc.width) - acc.width) / 2, baseline + body.ascent - size * 0.35);
          },
        };
      }
      case 'bar': {
        const body = this.row(child(el, 'e'), size, script);
        const top = attr(child(child(el, 'barPr'), 'pos'), 'val') !== 'bot';
        const rule = Math.max(size * 0.05, 0.5);
        return {
          width: body.width, ascent: body.ascent + (top ? size * 0.15 : 0), descent: body.descent + (top ? 0 : size * 0.15),
          draw(out, x, baseline) {
            body.draw(out, x, baseline);
            const y = top ? baseline + body.ascent + size * 0.08 : baseline - body.descent - size * 0.08;
            out.line(x, y, x + body.width, y, rule);
          },
        };
      }
      case 'groupChr': {
        // A brace over or under its expression
        const body = this.row(child(el, 'e'), size, script);
        const pr = child(el, 'groupChrPr');
        const top = (attr(child(pr, 'pos'), 'val') ?? (attr(child(pr, 'chr'), 'val') === '\u23DE' ? 'top' : 'bot')) === 'top';
        const h = size * 0.3, rule = Math.max(size * 0.05, 0.5);
        return {
          width: body.width, ascent: body.ascent + (top ? h + size * 0.1 : 0), descent: body.descent + (top ? 0 : h + size * 0.1),
          draw(out, x, baseline) {
            body.draw(out, x, baseline);
            const edge = top ? baseline + body.ascent + size * 0.08 : baseline - body.descent - size * 0.08;
            const tip = top ? edge + h : edge - h, mid = (edge + tip) / 2, w = body.width;
            out.line(x, edge, x + w * 0.05, mid, rule);
            out.line(x + w * 0.05, mid, x + w * 0.45, mid, rule);
            out.line(x + w * 0.45, mid, x + w * 0.5, tip, rule);
            out.line(x + w * 0.5, tip, x + w * 0.55, mid, rule);
            out.line(x + w * 0.55, mid, x + w * 0.95, mid, rule);
            out.line(x + w * 0.95, mid, x + w, edge, rule);
          },
        };
      }
      case 'borderBox': {
        // A box around its expression, unless hidden, and the strikes \cancel writes
        const body = this.row(child(el, 'e'), size, script);
        const pr = child(el, 'borderBoxPr');
        const flag = (name: string) => /^(1|on|true)$/.test(attr(child(pr, name), 'val') ?? '');
        const pad = size * 0.1, rule = Math.max(size * 0.05, 0.5);
        const box = !(flag('hideTop') && flag('hideBot') && flag('hideLeft') && flag('hideRight'));
        return {
          width: body.width + (box ? pad * 2 : 0), ascent: body.ascent + (box ? pad : 0), descent: body.descent + (box ? pad : 0),
          draw(out, x, baseline) {
            const x0 = x + (box ? pad : 0);
            body.draw(out, x0, baseline);
            const l = x, r = x + body.width + (box ? pad * 2 : 0), t = baseline + body.ascent + (box ? pad : 0), b = baseline - body.descent - (box ? pad : 0);
            if (!flag('hideTop') && box) out.line(l, t, r, t, rule);
            if (!flag('hideBot') && box) out.line(l, b, r, b, rule);
            if (!flag('hideLeft') && box) out.line(l, b, l, t, rule);
            if (!flag('hideRight') && box) out.line(r, b, r, t, rule);
            if (flag('strikeBLTR')) out.line(l, b, r, t, rule);
            if (flag('strikeTLBR')) out.line(l, t, r, b, rule);
            if (flag('strikeH')) out.line(l, (t + b) / 2, r, (t + b) / 2, rule);
            if (flag('strikeV')) out.line((l + r) / 2, b, (l + r) / 2, t, rule);
          },
        };
      }
      case 'limLow': case 'limUpp': {
        const body = this.row(child(el, 'e'), size, script);
        const limNode = child(el, 'lim');
        const lim = limNode ? this.row(limNode, small, true) : undefined;
        if (!lim) return body;
        const below = local(nameOf(el)) === 'limLow';
        const width = Math.max(body.width, lim.width);
        return {
          width,
          ascent: body.ascent + (below ? 0 : lim.ascent + lim.descent),
          descent: body.descent + (below ? lim.ascent + lim.descent : 0),
          draw(out, x, baseline) {
            body.draw(out, x + (width - body.width) / 2, baseline);
            lim.draw(out, x + (width - lim.width) / 2, below ? baseline - body.descent - lim.ascent : baseline + body.ascent + lim.descent);
          },
        };
      }
      case 'eqArr': case 'm': {
        // An & aligns an equation array's rows; in a matrix's cells, even
        // one inside an equation array, it's an &
        const outer = this.eqArrDepth;
        this.eqArrDepth = local(nameOf(el)) === 'eqArr' ? outer + 1 : 0;
        try {
          return this.array(el, size, script);
        } finally {
          this.eqArrDepth = outer;
        }
      }
      case 'rPr': case 'ctrlPr': case 'oMathParaPr':
        return undefined;
      default:
        if (/Pr$/.test(local(nameOf(el)))) return undefined;
        return this.row(el, size, script);
    }
  }

  /** An equation array (rows aligned at their &) or a matrix */
  private array(el: XmlNode, size: number, script: boolean): MathBox | undefined {
    const isMatrix = local(nameOf(el)) === 'm';
    const rows: MathBox[][] = isMatrix
      ? elements(el).filter(n => local(nameOf(n)) === 'mr').map(mr => elements(mr).filter(n => local(nameOf(n)) === 'e').map(e => this.row(e, size, script)))
      : elements(el).filter(n => local(nameOf(n)) === 'e').map(e => {
        // Split the row at its first alignment mark into two cells
        const box = this.row(e, size, script);
        return [box];
      });
    if (!rows.length) return undefined;
    const gap = size * 0.25;
    if (!isMatrix) {
      const left = maxOf(rows.map(r => r[0].align ?? 0), 0);
      const right = maxOf(rows.map(r => r[0].width - (r[0].align ?? 0)));
      const heights = rows.map(r => r[0].ascent + r[0].descent);
      const total = heights.reduce((a, b) => a + b, 0) + gap * (rows.length - 1);
      const axis = size * 0.27;
      return {
        width: left + right, ascent: total / 2 + axis, descent: total / 2 - axis,
        draw(out, x, baseline) {
          let y = baseline + total / 2 + axis;
          for (const [box] of rows) {
            y -= box.ascent;
            box.draw(out, x + left - (box.align ?? 0), y);
            y -= box.descent + gap;
          }
        },
      };
    }
    // One pass over the cells: rows times the widest row would be k² for a
    // matrix of one row of k cells and k rows of one
    const colWidths: number[] = [];
    for (const r of rows) r.forEach((b, c) => { colWidths[c] = Math.max(colWidths[c] ?? 0, b.width); });
    const cols = colWidths.length;
    const colGap = size * 0.8;
    const rowAsc = rows.map(r => maxOf(r.map(b => b.ascent), 0)), rowDesc = rows.map(r => maxOf(r.map(b => b.descent), 0));
    const total = rows.reduce((sum, _, i) => sum + rowAsc[i] + rowDesc[i], 0) + gap * (rows.length - 1);
    const width = colWidths.reduce((a, b) => a + b, 0) + colGap * (cols - 1);
    const axis = size * 0.27;
    return {
      width, ascent: total / 2 + axis, descent: total / 2 - axis,
      draw(out, x, baseline) {
        let y = baseline + total / 2 + axis;
        rows.forEach((r, i) => {
          y -= rowAsc[i];
          let cx = x;
          r.forEach((b, c) => { b.draw(out, cx + (colWidths[c] - b.width) / 2, y); cx += colWidths[c] + colGap; });
          y -= rowDesc[i] + gap;
        });
      },
    };
  }
}
