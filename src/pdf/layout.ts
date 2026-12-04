// PDF export's layout: the document read by docx-model.ts set as lines on
// pages, and drawn with pdf-lib.
//
// It sets text as Word does where that decides how many pages a document
// takes: a line is as tall as its tallest font's Windows ascent plus
// descent, times the paragraph's line spacing; paragraphs are apart by one's
// space after plus the next's space before; lines break at spaces, hyphens
// and dashes; a page holds what fits between its margins, less its
// footnotes. LibreOffice, which lays .docx out as Word does, is what the
// tests hold its page counts to.
//
// Layout runs in two steps. Blocks become items (lines, gaps, table rows,
// breaks), each with a height and a draw function; pagination then places
// items on pages, moving a run of items held together (keep with next, keep
// lines, widow control, a table's header row) to the next page together.
// Nothing is drawn until every page is known, so a page number field can
// count them.

import { concatTransformationMatrix, drawObject, PDFDocument, popGraphicsState, pushGraphicsState, rgb, type PDFImage, type PDFPage, type PDFRef } from 'pdf-lib';
import { maxOf, pushAll } from '../arrays';
import { formatNumber, type TabStop, type Block, type DocModel, type Inline, type Paragraph, type ParaProps, type RGB, type RunProps, type Section, type Table, type Border } from './docx-model';
import { FontSet, isCjk, type Face, type FaceStyle } from './fonts';
import { MathSetter, type MathBox } from './math';
import { noteNumberText } from '../note-number-text';
import { gifToPng, type ImageFormat } from './images';
import { compileSvg, type CompiledSvg } from './svg';

// --- Drawing ---

interface DrawCtx {
  page: PDFPage;
  pageHeight: number;
}

/** Draws an item with its left at `x` and its top `top` points from the page's top */
type Draw = (ctx: DrawCtx, x: number, top: number) => void;
/** Draws a paragraph's shading and side borders over `height` points */
type Strip = (ctx: DrawCtx, x: number, top: number, height: number) => void;

const color = (c: RGB | undefined) => c ? rgb(c[0], c[1], c[2]) : rgb(0, 0, 0);

function line(ctx: DrawCtx, x1: number, y1: number, x2: number, y2: number, width: number, c: RGB | undefined) {
  ctx.page.drawLine({ start: { x: x1, y: ctx.pageHeight - y1 }, end: { x: x2, y: ctx.pageHeight - y2 }, thickness: width, color: color(c) });
}

function rect(ctx: DrawCtx, x: number, top: number, w: number, h: number, c: RGB) {
  if (w <= 0 || h <= 0) return;
  ctx.page.drawRectangle({ x, y: ctx.pageHeight - top - h, width: w, height: h, color: color(c) });
}

// --- Items ---

interface NoteRef { id: string; note: 'footnote' | 'endnote' }

type Item =
  /** `closing`: a paragraph's bottom border, which stays with its last line and may run into the margin */
  | { type: 'line'; height: number; draw: Draw; keep: boolean; notes: NoteRef[]; closing?: boolean }
  /** Space between blocks: `height` where it falls between two on a page,
   *  `atTop` where it starts a page (a paragraph's own space before; the
   *  space after of the one before it is dropped with the page break) */
  | { type: 'gap'; height: number; atTop: number; draw?: Draw; keep: boolean }
  | { type: 'row'; height: number; draw: Draw; keep: boolean; notes: NoteRef[]; header: boolean; headers: Item[]; split?: (available: number) => [Item, Item] | undefined }
  | { type: 'break' }
  | { type: 'section'; section: Section };

// --- Boxes a line is made of ---

interface Box {
  width: number;
  ascent: number;
  descent: number;
  /** A line may break after this box */
  breakAfter: boolean;
  /** Space, which hangs past the line's end when the line breaks after it */
  space: boolean;
  tab?: boolean;
  lineBreak?: 'line' | 'page';
  note?: NoteRef;
  /** Not scaled by the line spacing: images and math */
  object?: boolean;
  /** The part of a word that fits in `room`, and the rest */
  split?: (room: number) => [Box, Box] | undefined;
  draw(ctx: DrawCtx, x: number, baseline: number): void;
}

const TRACKED: RGB = [0.62, 0.36, 0];

type ImageInline = Extract<Inline, { kind: 'image' }>;

/** A header's or footer's page number, as its section formats it, and the page count */
export interface LayoutOptions { pageNumber?: string; totalPages?: number }

export class Layout {
  private faces = new Map<string, Face>();
  private images = new Map<Uint8Array, PDFImage>();
  private svgs = new Map<Uint8Array, CompiledSvg | undefined>();
  /** How each image is drawn: an embedded raster, or an SVG's form at the image's size */
  private drawn = new Map<ImageInline, { image: PDFImage } | { form: PDFRef }>();
  private math!: MathSetter;
  private noteNumbers = new Map<string, string>();
  private fallbacks: Face[] = [];
  /** Installed faces for the CJK text no bundled face has, by its runs' East Asian font */
  private systemFaces = new Map<string, Face[]>();
  private noteItems = new Map<string, { items: Item[]; height: number }>();
  /** Characters no bundled face has, which the PDF shows as boxes */
  private missing = new Set<string>();
  readonly warnings = new Set<string>();

  constructor(private doc: PDFDocument, private fonts: FontSet, private model: DocModel) {}

  // --- Preparation: faces and images, loaded before layout ---

  private styleOf(p: RunProps): FaceStyle {
    return p.bold && p.italic ? 'BoldItalic' : p.bold ? 'Bold' : p.italic ? 'Italic' : 'Regular';
  }

  private faceKey(p: RunProps) { return p.font.toLowerCase() + '|' + this.styleOf(p); }

  face(p: RunProps): Face {
    return this.faces.get(this.faceKey(p))!;
  }

  async prepare(): Promise<void> {
    const runs: RunProps[] = [this.model.defaultRun];
    const texts: Array<{ text: string; props: RunProps }> = [];
    const images: ImageInline[] = [];
    const visitBlocks = (blocks: Block[]) => {
      for (const b of blocks) {
        if (b.kind === 'p') {
          runs.push(b.markProps);
          if (b.props.numbering) {
            runs.push(b.props.numbering.props);
            texts.push(b.props.numbering);
          }
          for (const i of b.inlines) {
            if ('props' in i) runs.push(i.props);
            if (i.kind === 'text') texts.push(i);
            if (i.kind === 'image') images.push(i);
          }
        } else {
          for (const r of b.rows) for (const c of r.cells) visitBlocks(c.blocks);
        }
      }
    };
    for (const s of this.model.sections) {
      visitBlocks(s.blocks);
      for (const part of [...Object.values(s.headers), ...Object.values(s.footers)]) visitBlocks(part ?? []);
    }
    for (const notes of [this.model.footnotes, this.model.endnotes]) for (const blocks of notes.values()) visitBlocks(blocks);
    for (const p of runs) {
      const key = this.faceKey(p);
      if (!this.faces.has(key)) this.faces.set(key, await this.fonts.face(p.font, this.styleOf(p)));
    }
    this.fallbacks = [
      await this.fonts.bundled('Carlito', 'Regular'),
      await this.fonts.bundled('LiberationSerif', 'Regular'),
      await this.fonts.symbols(),
    ];
    // CJK text none of those has: installed faces, the run's East Asian font first
    const lacking = new Map<string, Set<string>>();
    for (const { text, props } of texts) {
      const base = this.face(props);
      for (const ch of text) {
        const cp = ch.codePointAt(0)!;
        if (!isCjk(cp) || base.font.hasGlyphForCodePoint(cp) || this.fallbacks.some(f => f.font.hasGlyphForCodePoint(cp))) continue;
        const key = props.eastAsiaFont ?? '';
        if (!lacking.has(key)) lacking.set(key, new Set());
        lacking.get(key)!.add(ch);
      }
    }
    for (const [name, chars] of lacking) this.systemFaces.set(name, await this.fonts.systemFallbackFaces([...chars], name || undefined));
    this.math = new MathSetter({
      regular: await this.fonts.bundled('LiberationSerif', 'Regular'),
      italic: await this.fonts.bundled('LiberationSerif', 'Italic'),
      bold: await this.fonts.bundled('LiberationSerif', 'Bold'),
      width: (face, text, size) => this.fonts.width(face, text, size),
    });
    for (const image of images) await this.prepareImage(image);
    this.numberNotes();
  }

  private async embed(data: Uint8Array, format: ImageFormat): Promise<PDFImage | undefined> {
    if (!this.images.has(data)) {
      try {
        const image = format === 'png' ? await this.doc.embedPng(data)
          : format === 'jpg' ? await this.doc.embedJpg(data)
            : format === 'gif' ? await this.doc.embedPng(gifToPng(data)) : undefined;
        if (image) this.images.set(data, image);
      } catch {
        // drawn as a placeholder box
      }
    }
    return this.images.get(data);
  }

  /** An image drawn as PNG or JPEG (a GIF as a PNG of its first frame), or
   *  an SVG as vector graphics. An SVG with what svg.ts doesn't draw is
   *  drawn from the PNG Word keeps of it, where there is one, else as far
   *  as it can be, with a warning. What can't be drawn is an empty box. */
  private async prepareImage(inline: ImageInline) {
    if (this.drawn.has(inline)) return;
    const named = inline.name ? ' (' + inline.name + ')' : '';
    const { data, format, fallback } = inline;
    if (data && format === 'svg') {
      if (!this.svgs.has(data)) {
        try {
          this.svgs.set(data, await compileSvg(this.doc, data, {
            face: (family, style) => this.fonts.bundled(family, style),
            symbols: () => this.fonts.symbols(),
            width: (face, text, size) => this.fonts.width(face, text, size),
          }));
        } catch {
          this.svgs.set(data, undefined);
        }
      }
      const svg = this.svgs.get(data);
      const fallbackImage = fallback && (!svg || svg.unsupported.size) ? await this.embed(fallback.data, fallback.format) : undefined;
      if (fallbackImage) { this.drawn.set(inline, { image: fallbackImage }); return; }
      if (svg) {
        this.drawn.set(inline, { form: svg.form(inline.width, inline.height) });
        if (svg.unsupported.size) this.warnings.add('An SVG image' + named + ' has what the PDF doesn\'t draw (' + [...svg.unsupported].sort().join(', ') + '); the PDF leaves it out, or draws it approximately');
        return;
      }
    } else if (data && format) {
      const image = await this.embed(data, format);
      if (image) { this.drawn.set(inline, { image }); return; }
    }
    this.warnings.add('An image' + named + ' isn\'t drawn in the PDF, which draws PNG, JPEG, GIF and SVG images; it shows as an empty box');
  }

  /** Footnotes and endnotes are numbered in the order the text refers to
   *  them, as each section's numbering says (see noteNumbering in
   *  docx-model.ts): from its w:numStart, in its format, starting again
   *  from it in each section that says so, and, given the page each
   *  footnote's reference is on, on each page, where each page counts
   *  its own, as a table row split across pages goes back to the first.
   *  Numbering starts as the section of the first reference says. Whether
   *  the numbers changed: the notes are laid out again with them */
  numberNotes(pageOf?: ReadonlyMap<string, number>): boolean {
    const before = [...this.noteNumbers].join('\n');
    this.noteNumbers.clear();
    this.noteItems.clear();
    // A counter starts at the first reference (undefined before it)
    const counters: Record<'footnote' | 'endnote', { base: number; count: number } | undefined> = { footnote: undefined, endnote: undefined };
    const onPage = new Map<number, number>();
    const numbering = (s: Section, note: 'footnote' | 'endnote') => note === 'footnote' ? s.footnoteNumbering : s.endnoteNumbering;
    const visit = (blocks: Block[], section: Section) => {
      for (const b of blocks) {
        if (b.kind === 'p') {
          for (const i of b.inlines) {
            if (i.kind !== 'noteRef' || i.mark) continue;
            const key = i.note + ':' + i.id;
            if (this.noteNumbers.has(key)) continue;
            const how = numbering(section, i.note);
            const page = how.restart === 'eachPage' ? pageOf?.get(key) : undefined;
            let n: number;
            if (page !== undefined) {
              n = how.start + (onPage.get(page) ?? 0);
              onPage.set(page, (onPage.get(page) ?? 0) + 1);
              // A section after it that doesn't restart counts on from it
              counters[i.note] = { base: n + 1, count: 0 };
            } else {
              const counter = counters[i.note] ??= { base: how.start, count: 0 };
              n = counter.base + counter.count++;
            }
            this.noteNumbers.set(key, noteNumberText(n, how.format));
          }
        } else {
          for (const r of b.rows) for (const c of r.cells) visit(c.blocks, section);
        }
      }
    };
    for (const s of this.model.sections) {
      for (const note of ['footnote', 'endnote'] as const) if (numbering(s, note).restart === 'eachSect') counters[note] = undefined;
      visit(s.blocks, s);
    }
    return [...this.noteNumbers].join('\n') !== before;
  }

  // --- Text into boxes ---

  private textBoxes(text: string, props: RunProps, change: 'ins' | 'del' | undefined, out: Box[]) {
    let shown = text.replace(/[\u00AD\u200B]/g, '');
    if (props.caps || props.smallCaps) shown = shown.toUpperCase();
    const base = this.face(props);
    let size = props.smallCaps && text !== text.toUpperCase() ? props.size * 0.8 : props.size;
    let rise = 0;
    if (props.vertAlign) {
      rise = props.vertAlign === 'superscript' ? props.size * 0.33 : -props.size * 0.14;
      size = props.size * 2 / 3;
    }
    const underline = props.underline || change === 'ins';
    const strike = props.strike || change === 'del';
    const fg = change ? TRACKED : props.color;
    const bg = props.highlight ?? props.shading;
    // Words, spaces, and the breaks after hyphens and dashes; CJK
    // characters one at a time, as a line may break between them
    const tokens = shown.match(/[ \t\u2002-\u200A\u3000]+|[\u1100-\u11FF\u2E80-\u9FFF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u{20000}-\u{3FFFF}]|[^ \t\u2002-\u200A\u3000]+?(?:[-\u2013\u2014](?=[^\s\-\u2013\u2014])|$|(?=[ \t\u2002-\u200A\u3000\u1100-\u11FF\u2E80-\u9FFF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u{20000}-\u{3FFFF}]))/gu) ?? [];
    for (const [tokenIndex, token] of tokens.entries()) {
      const isSpace = /^[ \t\u2002-\u200A\u3000]+$/.test(token);
      // A line breaks before or after a CJK character, but not before
      // closing punctuation nor after opening (kinsoku)
      const lastCp = token.codePointAt(token.length - 1 - (token.length > 1 && /[\uDC00-\uDFFF]/.test(token[token.length - 1]) ? 1 : 0))!;
      const next = tokens[tokenIndex + 1];
      const cjkBreak = !isSpace && (isCjk(lastCp) || (next !== undefined && isCjk(next.codePointAt(0)!)))
        && !/[（「『【〔〈《｛［“‘]$/u.test(token) && !(next !== undefined && /^[、。，．：；！？）」』】〕〉》｝］・ー々”’]/u.test(next));
      // Split the token where a character needs another face
      const pieces: Array<{ text: string; face: Face | undefined }> = [];
      for (const ch of token) {
        const cp = ch.codePointAt(0)!;
        let face: Face | undefined = base;
        if (!base.font.hasGlyphForCodePoint(cp) && cp > 0x20) {
          face = this.fallbacks.find(f => f.font.hasGlyphForCodePoint(cp))
            ?? this.systemFaces.get(props.eastAsiaFont ?? '')?.find(f => f.font.hasGlyphForCodePoint(cp));
        }
        if (!face && !'☐☑☒✓✔⛒'.includes(ch)) this.missing.add(ch);
        const last = pieces[pieces.length - 1];
        if (last && last.face === face) last.text += ch; else pieces.push({ text: ch, face });
      }
      const makeBox = (text: string, face: Face | undefined, breakAfter: boolean): Box => {
        const width = face ? this.fonts.width(face, text, size) : size * 0.8 * [...text].length;
        // Text in an installed CJK face makes its line as tall as that face's
        const tall = face && this.systemFaces.get(props.eastAsiaFont ?? '')?.includes(face) ? face : base;
        return {
          width,
          ascent: Math.max(base.ascent, tall.ascent) * props.size + Math.max(rise, 0),
          descent: Math.max(base.descent, tall.descent) * props.size - Math.min(rise, 0),
          breakAfter,
          space: isSpace,
          // A word wider than its line breaks between characters
          split: isSpace ? undefined : room => {
            const chars = [...text];
            let n = 1;
            while (n < chars.length && (face ? this.fonts.width(face, chars.slice(0, n + 1).join(''), size) : size * 0.8 * (n + 1)) <= room) n++;
            if (n >= chars.length) return undefined;
            return [makeBox(chars.slice(0, n).join(''), face, false), makeBox(chars.slice(n).join(''), face, breakAfter)];
          },
          draw: (ctx, x, baseline) => {
            const y = baseline - rise;
            if (bg) rect(ctx, x, baseline - base.ascent * props.size, width, (base.ascent + base.descent) * props.size, bg);
            if (face) {
              if (!isSpace) ctx.page.drawText(text, { x, y: ctx.pageHeight - y, size, font: face.pdf, color: color(fg) });
            } else {
              drawSymbols(ctx, text, x, y, size, fg);
            }
            if (underline) line(ctx, x, y + size * 0.12, x + width, y + size * 0.12, Math.max(size * 0.05, 0.5), fg);
            if (strike) line(ctx, x, y - size * 0.28, x + width, y - size * 0.28, Math.max(size * 0.05, 0.5), fg);
          },
        };
      };
      pieces.forEach((piece, index) => {
        out.push(makeBox(piece.text, piece.face, index === pieces.length - 1 && (isSpace || cjkBreak || /[-\u2013\u2014]$/.test(token))));
      });
    }
  }

  private inlineBoxes(p: Paragraph, opts: LayoutOptions): Box[] {
    const out: Box[] = [];
    for (const inline of p.inlines) this.inlineBox(inline, out, opts);
    return out;
  }

  private inlineBox(inline: Inline, out: Box[], opts: LayoutOptions) {
    switch (inline.kind) {
      case 'text': this.textBoxes(inline.text, inline.props, inline.change, out); break;
      case 'tab': {
        const face = this.face(inline.props);
        out.push({ width: 0, ascent: face.ascent * inline.props.size, descent: face.descent * inline.props.size, breakAfter: true, space: false, tab: true, draw() {} });
        break;
      }
      case 'break': {
        const face = this.face(inline.props);
        out.push({ width: 0, ascent: face.ascent * inline.props.size, descent: face.descent * inline.props.size, breakAfter: true, space: true, lineBreak: inline.type === 'page' ? 'page' : 'line', draw() {} });
        break;
      }
      case 'image': {
        const drawn = this.drawn.get(inline);
        const { width, height } = inline;
        out.push({
          width, ascent: height, descent: 0, breakAfter: true, space: false, object: true,
          draw(ctx, x, baseline) {
            const y = ctx.pageHeight - baseline;
            if (drawn && 'image' in drawn) ctx.page.drawImage(drawn.image, { x, y, width, height });
            else if (drawn) {
              const name = ctx.page.node.newXObject('SVG', drawn.form);
              ctx.page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, x, y), drawObject(name), popGraphicsState());
            } else ctx.page.drawRectangle({ x, y, width, height, borderColor: rgb(0.7, 0.7, 0.7), borderWidth: 0.5 });
          },
        });
        break;
      }
      case 'noteRef': {
        const number = inline.mark ? undefined : this.noteNumbers.get(inline.note + ':' + inline.id);
        const before = out.length;
        this.textBoxes(number ?? (inline.mark ? '\u0000' : '?'), inline.props, undefined, out);
        if (!inline.mark) {
          out[out.length - 1].note = { id: inline.id, note: inline.note };
          for (let i = before; i < out.length; i++) out[i].breakAfter = false;
        }
        break;
      }
      case 'field': {
        const value = inline.field === 'PAGE' ? opts.pageNumber ?? '1' : opts.totalPages ?? 1;
        this.textBoxes(String(value), inline.props, undefined, out);
        break;
      }
      case 'math': {
        const box: MathBox = this.math.set(inline.node, inline.props.size);
        out.push({ width: box.width, ascent: box.ascent, descent: box.descent, breakAfter: true, space: false, object: true, draw: (ctx, x, baseline) => box.draw(mathDraw(ctx), x, ctx.pageHeight - baseline) });
        break;
      }
    }
  }

  // --- Paragraphs into lines ---

  private nextTab(pos: number, props: ParaProps): number {
    return this.nextStop(pos, props).pos;
  }

  /** The tab stop after `pos`: the paragraph's own, the hanging indent, else the default grid */
  private nextStop(pos: number, props: ParaProps): { pos: number; align: TabStop['align'] } {
    for (const tab of props.tabs) if (tab.pos > pos + 0.01) return tab;
    if (props.firstLine < 0 && pos < props.left - 0.01) return { pos: props.left, align: 'left' };
    const step = this.model.defaultTab || 36;
    return { pos: (Math.floor(pos / step + 0.0001) + 1) * step, align: 'left' };
  }

  /** The lines of `p` set `width` wide, each a list of boxes with its x offsets */
  private lines(p: Paragraph, width: number, opts: LayoutOptions) {
    const props = p.props;
    const boxes = this.inlineBoxes(p, opts);
    const first = props.left + props.firstLine;
    type Placed = { box: Box; x: number };
    const lines: Array<{ placed: Placed[]; start: number; end: number; forced?: 'line' | 'page' }> = [];
    let placed: Placed[] = [];
    let start = first;
    // The numbering marker, then its tab, space or nothing
    let x = start;
    if (props.numbering) {
      const markerBoxes: Box[] = [];
      this.textBoxes(props.numbering.text, props.numbering.props, undefined, markerBoxes);
      for (const b of markerBoxes) { b.breakAfter = false; b.space = false; placed.push({ box: b, x }); x += b.width; }
      const target = props.numbering.suffix === 'tab' ? this.nextTab(x, props)
        : props.numbering.suffix === 'space' ? x + this.fonts.width(this.face(props.numbering.props), ' ', props.numbering.props.size)
        : x;
      placed.push({ box: { width: target - x, ascent: 0, descent: 0, breakAfter: false, space: false, draw() {} }, x });
      x = target;
    }
    const right = width - props.right;
    const finish = (forced?: 'line' | 'page') => {
      lines.push({ placed, start, end: right, forced });
      placed = [];
      start = props.left;
      x = start;
    };
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.tab) {
        // A right, center or decimal stop: the text up to the next tab ends at, or centers on, it
        const stop = this.nextStop(x, props);
        let following = 0;
        if (stop.align !== 'left') {
          for (let j = i + 1; j < boxes.length && !boxes[j].tab && !boxes[j].lineBreak; j++) following += boxes[j].width;
        }
        const shift = stop.align === 'center' ? following / 2 : stop.align === 'left' ? 0 : following;
        box.width = Math.max(stop.pos - shift - x, 0);
      }
      if (box.lineBreak) {
        placed.push({ box, x });
        finish(box.lineBreak);
        continue;
      }
      const lineEmpty = !placed.some(pl => !pl.box.space && pl.box.width > 0);
      // A word wider than an empty line: as much as fits, then the rest
      if (!box.space && lineEmpty && x + box.width > right + 0.01 && box.split) {
        const parts = box.split(right - x);
        if (parts) {
          // A note's mark split between lines: the note goes with its end
          if (box.note) parts[1].note = box.note;
          placed.push({ box: parts[0], x });
          finish();
          boxes.splice(i + 1, 0, parts[1]);
          continue;
        }
      }
      // A box that doesn't fit starts a new line, unless the line has no other
      if (box.space || x + box.width <= right + 0.01 || lineEmpty) {
        placed.push({ box, x });
        x += box.width;
        continue;
      }
      // Break: at the last box a line may break after
      let at = placed.length - 1;
      while (at >= 0 && !placed[at].box.breakAfter) at--;
      if (at < 0) {
        finish();
        i--;
        continue;
      }
      const carry = placed.slice(at + 1);
      placed = placed.slice(0, at + 1);
      finish();
      for (const pl of carry) {
        if (pl.box.tab) pl.box.width = Math.max(this.nextTab(x, props) - x, 0);
        placed.push({ box: pl.box, x });
        x += pl.box.width;
      }
      i--;
      // re-try this box on the new line
      continue;
    }
    if (placed.length || !lines.length) finish();
    return lines;
  }

  // --- Blocks into items ---

  /** Items for `blocks` set `width` wide */
  items(blocks: Block[], width: number, opts: LayoutOptions = {}): Item[] {
    const out: Item[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const prev = blocks[i - 1], next = blocks[i + 1];
      if (block.kind === 'p') this.paragraphItems(block, prev, next, width, opts, out);
      else this.tableItems(block, width, opts, out);
    }
    return out;
  }

  private paragraphItems(p: Paragraph, prev: Block | undefined, next: Block | undefined, width: number, opts: LayoutOptions, out: Item[]) {
    const props = p.props;
    const prevP = prev?.kind === 'p' ? prev : undefined;
    const nextP = next?.kind === 'p' ? next : undefined;
    const sameStyle = (a?: Paragraph) => !!a && a.props.styleId === props.styleId;
    const groupedPrev = !!prevP && sameBorders(prevP.props, props);
    const groupedNext = !!nextP && sameBorders(nextP.props, props);
    const strip = this.strip(props, width);

    if (props.pageBreakBefore) out.push({ type: 'break' });
    // Between two paragraphs, the larger of the one's space after and the
    // other's space before, as LibreOffice sets a .docx
    const before = props.contextual && sameStyle(prevP) ? 0 : props.beforeAuto ? 14 : props.before;
    const gap = prevP ? Math.max(before, spaceAfter(prevP, props.styleId)) : before;
    if (gap > 0) out.push({ type: 'gap', height: gap, atTop: before, draw: groupedPrev ? (ctx, x, y) => strip(ctx, x, y, gap) : undefined, keep: lastKeep(out) });

    const top = props.borders.top;
    if (top && !groupedPrev) {
      const h = top.width + top.space;
      out.push({
        type: 'line', height: h, keep: true, notes: [],
        draw: (ctx, x, y) => {
          strip(ctx, x, y + top.width, h - top.width);
          const { l, r } = borderExtent(props, width);
          line(ctx, x + l, y + top.width / 2, x + r, y + top.width / 2, top.width, top.color);
        },
      });
    }

    const lines = this.lines(p, width, opts);
    const lineSpacing = props.line;
    lines.forEach((ln, index) => {
      let ascent = 0, descent = 0, objectAscent = 0, objectDescent = 0;
      const notes: NoteRef[] = [];
      for (const { box } of ln.placed) {
        if (box.note) notes.push(box.note);
        if (box.object) { objectAscent = Math.max(objectAscent, box.ascent); objectDescent = Math.max(objectDescent, box.descent); }
        else { ascent = Math.max(ascent, box.ascent); descent = Math.max(descent, box.descent); }
      }
      if (!ascent && !descent) {
        const face = this.face(p.markProps);
        ascent = face.ascent * p.markProps.size;
        descent = face.descent * p.markProps.size;
      }
      let height: number, baselineOffset: number;
      if (lineSpacing.rule === 'exact') {
        height = lineSpacing.value;
        baselineOffset = height - descent;
      } else {
        const textHeight = (ascent + descent) * (lineSpacing.rule === 'auto' ? lineSpacing.value : 1);
        const objectHeight = objectAscent + Math.max(objectDescent, descent);
        height = Math.max(textHeight, objectHeight);
        if (lineSpacing.rule === 'atLeast') height = Math.max(height, lineSpacing.value);
        baselineOffset = Math.max(ascent, objectAscent) + (objectHeight >= textHeight ? 0 : 0);
      }
      // Alignment
      const contentEnd = (() => {
        let end = ln.start;
        for (const pl of ln.placed) if (!pl.box.space || pl !== ln.placed[ln.placed.length - 1]) end = Math.max(end, pl.x + (pl.box.space ? 0 : pl.box.width));
        return end;
      })();
      let shift = 0;
      let extraPerSpace = 0;
      const lastLine = index === lines.length - 1 || ln.forced === 'page';
      const jc = p.displayMath ? p.displayMath.jc : props.jc;
      if (jc === 'center') shift = (ln.end - contentEnd) / 2;
      else if (jc === 'right') shift = ln.end - contentEnd;
      else if (jc === 'both' && !lastLine && !ln.forced) {
        const trailing = trailingSpaces(ln.placed);
        const spaces = ln.placed.filter((pl, i) => pl.box.space && i < ln.placed.length - trailing && pl.x > ln.start).length;
        if (spaces) extraPerSpace = Math.max(0, (ln.end - contentEnd) / spaces);
      }
      const keep = (props.keepLines && index < lines.length - 1)
        || (props.widowControl && lines.length > 1 && (index === 0 || index === lines.length - 2))
        || (props.keepNext && index === lines.length - 1 && !props.borders.bottom)
        || false;
      out.push({
        type: 'line', height, keep, notes,
        draw: (ctx, x, y) => {
          strip(ctx, x, y, height);
          let added = 0;
          const baseline = y + baselineOffset;
          for (const pl of ln.placed) {
            pl.box.draw(ctx, x + pl.x + shift + added, baseline);
            if (extraPerSpace && pl.box.space && pl.x > ln.start) added += extraPerSpace;
          }
        },
      });
      if (ln.forced === 'page') out.push({ type: 'break' });
    });

    const bottom = props.borders.bottom;
    if (bottom && !groupedNext) {
      const h = bottom.width + bottom.space;
      out.push({
        type: 'line', height: h, keep: props.keepNext, notes: [], closing: true,
        draw: (ctx, x, y) => {
          strip(ctx, x, y, bottom.space);
          const { l, r } = borderExtent(props, width);
          line(ctx, x + l, y + bottom.space + bottom.width / 2, x + r, y + bottom.space + bottom.width / 2, bottom.width, bottom.color);
        },
      });
    }

    // Space after, where no paragraph follows to take it into its own gap
    const after = spaceAfter(p, nextP?.props.styleId);
    if (!nextP && after > 0) out.push({ type: 'gap', height: after, atTop: 0, keep: lastKeep(out) });
  }

  /** Draws a paragraph's shading and side borders over a strip of its height */
  private strip(props: ParaProps, width: number): Strip {
    const { left: lb, right: rb } = props.borders;
    if (!props.shading && !lb && !rb) return () => {};
    return (ctx, x, y, height) => {
      const { l, r } = borderExtent(props, width);
      if (props.shading) rect(ctx, x + l, y, r - l, height, props.shading);
      if (lb) line(ctx, x + l + lb.width / 2, y, x + l + lb.width / 2, y + height, lb.width, lb.color);
      if (rb) line(ctx, x + r - rb.width / 2, y, x + r - rb.width / 2, y + height, rb.width, rb.color);
    };
  }

  // --- Tables ---

  private tableItems(t: Table, width: number, opts: LayoutOptions, out: Item[]) {
    const cols = t.grid.length ? t.grid : [width];
    const total = cols.reduce((a, b) => a + b, 0);
    const offset = t.jc === 'center' ? (width - total) / 2 : t.jc === 'right' ? width - total : t.indent;
    const headers: Item[] = [];
    t.rows.forEach((row, ri) => {
      let col = 0;
      const cells: RowCell[] = row.cells.map(cell => {
        const x = cols.slice(0, col).reduce((a, b) => a + b, 0);
        const w = cols.slice(col, col + cell.span).reduce((a, b) => a + b, 0) || width / Math.max(row.cells.length, 1);
        const startCol = col;
        col += cell.span;
        const inner = Math.max(w - cell.margins.left - cell.margins.right, 1);
        const items = cell.vMerge === 'continue' ? [] : this.items(cell.blocks, inner, opts);
        return { cell, x, w, items, startCol };
      });
      const item = rowItem(t, cells, cols.length, offset, ri === 0, ri === t.rows.length - 1, row.header, row.cantSplit, row.height, headers);
      if (row.header) headers.push(item);
      out.push(item);
    });
  }

  // --- Notes ---

  noteBlock(ref: NoteRef, width: number): { items: Item[]; height: number } {
    const key = ref.note + ':' + ref.id + ':' + width;
    let entry = this.noteItems.get(key);
    if (!entry) {
      const blocks = (ref.note === 'footnote' ? this.model.footnotes : this.model.endnotes).get(ref.id) ?? [];
      const number = this.noteNumbers.get(ref.note + ':' + ref.id) ?? '';
      // The note's own mark (footnoteRef) shows its number
      const numbered = blocks.map(b => b.kind === 'p' ? { ...b, inlines: b.inlines.map(i => i.kind === 'noteRef' && i.mark ? { ...i, mark: false, kind: 'text' as const, text: number, change: undefined } : i) } : b) as Block[];
      const items = this.items(numbered, width);
      entry = { items, height: items.reduce((h, it) => h + ('height' in it ? it.height : 0), 0) };
      this.noteItems.set(key, entry);
    }
    return entry;
  }

  missingWarning(): string[] {
    if (!this.missing.size) return [];
    const chars = [...this.missing];
    return ['No font in the PDF has ' + chars.slice(0, 20).join('') + (chars.length > 20 ? '…' : '') + ', which show as boxes'];
  }

  separatorHeight(): number {
    const face = this.face(this.model.defaultRun);
    return (face.ascent + face.descent) * this.model.defaultRun.size;
  }

  endnoteItems(width: number): Item[] {
    const ids = [...this.noteNumbers.keys()].filter(k => k.startsWith('endnote:')).map(k => k.slice(8));
    if (!ids.length) return [];
    const sep = this.separatorHeight();
    const out: Item[] = [{ type: 'line', height: sep, keep: true, notes: [], draw: (ctx, x, y) => line(ctx, x, y + sep / 2, x + 144, y + sep / 2, 0.5, undefined) }];
    for (const id of ids) pushAll(out, this.noteBlock({ id, note: 'endnote' }, width).items);
    return out;
  }
}

/** A paragraph's space after, given the style of the paragraph after it */
function spaceAfter(p: Paragraph, nextStyle: string | undefined): number {
  if (p.props.contextual && nextStyle === p.props.styleId) return 0;
  return p.props.afterAuto ? 14 : p.props.after;
}

function lastKeep(out: Item[]): boolean {
  const last = out[out.length - 1];
  return !!last && (last.type === 'line' || last.type === 'row' || last.type === 'gap') && last.keep;
}

function trailingSpaces(placed: Array<{ box: Box }>): number {
  let n = 0;
  for (let i = placed.length - 1; i >= 0 && placed[i].box.space; i--) n++;
  return n;
}

function sameBorder(a?: Border, b?: Border) {
  if (!a || !b) return a === b;
  return a.width === b.width && a.space === b.space && a.color.join() === b.color.join();
}

function sameBorders(a: ParaProps, b: ParaProps): boolean {
  const hasAny = (p: ParaProps) => !!(p.borders.top || p.borders.bottom || p.borders.left || p.borders.right || p.shading);
  if (!hasAny(a) || !hasAny(b)) return false;
  return (['top', 'left', 'bottom', 'right'] as const).every(s => sameBorder(a.borders[s], b.borders[s]))
    && a.left === b.left && a.right === b.right && (a.shading ?? []).join() === (b.shading ?? []).join();
}

/** Where a paragraph's borders and shading reach, from its column's left */
function borderExtent(props: ParaProps, width: number) {
  const lb = props.borders.left, rb = props.borders.right;
  return {
    l: props.left - (lb ? lb.space + lb.width : 0),
    r: width - props.right + (rb ? rb.space + rb.width : 0),
  };
}

function mathDraw(ctx: DrawCtx) {
  return {
    // Math draws with y up, as the PDF's own coordinates are
    text(text: string, face: Face, size: number, x: number, baseline: number) {
      ctx.page.drawText(text, { x, y: baseline, size, font: face.pdf, color: rgb(0, 0, 0) });
    },
    line(x1: number, y1: number, x2: number, y2: number, thickness: number) {
      ctx.page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness, color: rgb(0, 0, 0) });
    },
  };
}

/** Ballot boxes and check marks, which no bundled face has, drawn as lines */
function drawSymbols(ctx: DrawCtx, text: string, x: number, baseline: number, size: number, fg: RGB | undefined) {
  let cx = x;
  for (const ch of text) {
    const s = size * 0.62;
    const y = baseline;
    if ('☐☑☒'.includes(ch)) {
      ctx.page.drawRectangle({ x: cx + size * 0.08, y: ctx.pageHeight - y, width: s, height: s, borderColor: color(fg), borderWidth: Math.max(size * 0.06, 0.5) });
      if (ch === '☒') {
        line(ctx, cx + size * 0.08, y, cx + size * 0.08 + s, y - s, size * 0.06, fg);
        line(ctx, cx + size * 0.08, y - s, cx + size * 0.08 + s, y, size * 0.06, fg);
      }
      if (ch === '☑') {
        line(ctx, cx + size * 0.18, y - s * 0.5, cx + size * 0.32, y - s * 0.2, size * 0.07, fg);
        line(ctx, cx + size * 0.32, y - s * 0.2, cx + size * 0.62, y - s * 0.85, size * 0.07, fg);
      }
    } else if (ch === '⛒') {
      const r = size * 0.32;
      ctx.page.drawCircle({ x: cx + size * 0.4, y: ctx.pageHeight - (y - r), size: r, borderColor: color(fg), borderWidth: Math.max(size * 0.07, 0.5) });
      line(ctx, cx + size * 0.4 - r * 0.7, y - r, cx + size * 0.4 + r * 0.7, y - r, size * 0.1, fg);
    } else if ('✓✔'.includes(ch)) {
      line(ctx, cx + size * 0.1, y - s * 0.5, cx + size * 0.3, y - s * 0.15, size * 0.08, fg);
      line(ctx, cx + size * 0.3, y - s * 0.15, cx + size * 0.7, y - s, size * 0.08, fg);
    } else {
      ctx.page.drawRectangle({ x: cx + size * 0.1, y: ctx.pageHeight - y, width: size * 0.5, height: s, borderColor: rgb(0.5, 0.5, 0.5), borderWidth: 0.5 });
    }
    cx += size * 0.8;
  }
}

interface RowCell { cell: Table['rows'][number]['cells'][number]; x: number; w: number; items: Item[]; startCol: number }

const heightOf = (items: Item[]) => items.reduce((h, it) => h + ('height' in it ? it.height : 0), 0);

/** A table row's item, which a page break can split between two of its lines */
function rowItem(t: Table, cells: RowCell[], cols: number, offset: number, firstRow: boolean, lastRow: boolean, header: boolean,
  cantSplit: boolean, fixed: Table['rows'][number]['height'], headers: Item[]): Item & { type: 'row' } {
  let height = maxOf(cells.map(c => heightOf(c.items) + c.cell.margins.top + c.cell.margins.bottom), 0);
  if (fixed) height = fixed.rule === 'exact' ? fixed.value : Math.max(height, fixed.value);
  const notes: NoteRef[] = [];
  for (const c of cells) for (const it of c.items) if (it.type === 'line' || it.type === 'row') pushAll(notes, it.notes);
  const draw: Draw = (ctx, x0, y0) => {
    for (const c of cells) {
      const cx = x0 + offset + c.x;
      if (c.cell.shading) rect(ctx, cx, y0, c.w, height, c.cell.shading);
      let y = y0 + c.cell.margins.top;
      if (c.cell.vAlign !== 'top') {
        const free = height - c.cell.margins.top - c.cell.margins.bottom - heightOf(c.items);
        y += c.cell.vAlign === 'center' ? free / 2 : free;
      }
      for (const it of c.items) {
        if ((it.type === 'line' || it.type === 'row' || it.type === 'gap') && it.draw) it.draw(ctx, cx + c.cell.margins.left, y);
        if ('height' in it) y += it.height;
      }
      const side = (s: 'top' | 'bottom' | 'left' | 'right'): Border | null | undefined => {
        if (c.cell.borders[s] !== undefined) return c.cell.borders[s];
        if (s === 'top') return firstRow ? t.borders.top : t.borders.insideH;
        if (s === 'bottom') return lastRow ? t.borders.bottom : t.borders.insideH;
        if (s === 'left') return c.startCol === 0 ? t.borders.left : t.borders.insideV;
        return c.startCol + c.cell.span >= cols ? t.borders.right : t.borders.insideV;
      };
      const tb = side('top'), bb = side('bottom'), lb = side('left'), rb = side('right');
      if (tb && c.cell.vMerge !== 'continue') line(ctx, cx, y0, cx + c.w, y0, tb.width, tb.color);
      if (bb) line(ctx, cx, y0 + height, cx + c.w, y0 + height, bb.width, bb.color);
      if (lb) line(ctx, cx, y0, cx, y0 + height, lb.width, lb.color);
      if (rb) line(ctx, cx + c.w, y0, cx + c.w, y0 + height, rb.width, rb.color);
    }
  };
  const split = cantSplit || fixed?.rule === 'exact' ? undefined : (available: number): [Item, Item] | undefined => {
    const firstCells: RowCell[] = [], restCells: RowCell[] = [];
    let moved = false, kept = false;
    for (const c of cells) {
      const room = available - c.cell.margins.top - c.cell.margins.bottom;
      let used = 0, n = 0;
      while (n < c.items.length) {
        const it = c.items[n];
        const h = 'height' in it ? it.height : 0;
        if (used + h > room + 0.01) break;
        used += h;
        n++;
      }
      if (n < c.items.length) moved = true;
      if (c.items.slice(0, n).some(it => it.type === 'line' || it.type === 'row')) kept = true;
      const rest = c.items.slice(n);
      while (rest.length && rest[0].type === 'gap') rest.shift();
      firstCells.push({ ...c, items: c.items.slice(0, n) });
      restCells.push({ ...c, items: rest });
    }
    if (!moved || !kept) return undefined;
    return [
      rowItem(t, firstCells, cols, offset, firstRow, false, header, false, undefined, headers),
      rowItem(t, restCells, cols, offset, false, lastRow, header, false, fixed?.rule === 'atLeast' ? undefined : fixed, headers),
    ];
  };
  return { type: 'row', height, draw, keep: header, notes, header, headers, split };
}

// --- Pagination ---

/** The page each footnote's reference is on, by its key (note:id): the
 *  first page whose body shows it, not as a header row shown again */
function footnotePages(pages: PageState[]): Map<string, number> {
  const out = new Map<string, number>();
  pages.forEach((p, index) => {
    for (const { item, repeated } of p.placed) {
      if (repeated || (item.type !== 'line' && item.type !== 'row')) continue;
      for (const ref of item.notes) {
        const key = ref.note + ':' + ref.id;
        if (ref.note === 'footnote' && !out.has(key)) out.set(key, index);
      }
    }
  });
  return out;
}

/** An item on a page; `repeated` for a table's header rows shown again on a later page */
interface Placed { item: Item; top: number; repeated?: boolean }

interface NoteEntry { ref?: NoteRef; items: Item[] }

interface PageState {
  section: Section;
  placed: Placed[];
  y: number;
  /** The page's footnotes, each as the items that show on this page */
  notes: NoteEntry[];
  /** Footnote items that didn't fit, continued at the next page's foot */
  carry: Item[];
  /** Tables whose header rows this page has shown again, or chose not to */
  repeatedHeaders: Set<Item[]>;
  sectionPage: number;
  /** The page began where the last ran out of room */
  flowed: boolean;
}

export async function renderPdf(model: DocModel, fonts?: (doc: PDFDocument) => FontSet): Promise<{ pdf: Uint8Array; warnings: string[] }> {
  const doc = await PDFDocument.create();
  const fontSet = fonts ? fonts(doc) : new FontSet(doc);
  const layout = new Layout(doc, fontSet, model);
  await layout.prepare();

  // Pages, laid out again where footnotes restart on each page and their
  // numbers, which change the lines they're on, come out otherwise
  const contentWidth = (s: Section) => s.width - s.margins.left - s.margins.right;
  const paginate = (): PageState[] => {
    const pages: PageState[] = [];
    let page!: PageState;
    const newPage = (section: Section, sectionStart = false, flowed = false) => {
      const carried = page?.carry ?? [];
      page = { section, placed: [], y: section.margins.top, notes: [], carry: [], repeatedHeaders: new Set(), sectionPage: sectionStart ? 1 : (page?.sectionPage ?? 0) + 1, flowed };
      pages.push(page);
      // A footnote continued from the last page: as much as fits
      if (carried.length) addNote({ items: carried });
    };
    const entries = (refs: NoteRef[]): NoteEntry[] => refs.filter(r => r.note === 'footnote')
      .map(ref => ({ ref, items: layout.noteBlock(ref, contentWidth(page.section)).items }));
    const noteArea = (notes: NoteEntry[]) => notes.length ? layout.separatorHeight() + notes.reduce((h, n) => h + heightOf(n.items), 0) : 0;
    const bodyBottom = () => page.section.height - page.section.margins.bottom;
    const limit = (extra: NoteRef[] = []) => bodyBottom() - noteArea([...page.notes, ...entries(extra)]);
    /** Adds a footnote to the page: the items that fit; the rest continue on the next page */
    const addNote = (entry: NoteEntry) => {
      let room = bodyBottom() - page.y - noteArea(page.notes) - (page.notes.length ? 0 : layout.separatorHeight());
      let n = 0;
      while (n < entry.items.length) {
        const it = entry.items[n];
        const h = 'height' in it ? it.height : 0;
        // At least one item on a page of notes alone, so a note taller than a
        // page still progresses; never over body text, where it continues on the next page
        if (page.carry.length || (h > room + 0.01 && (n > 0 || page.notes.length > 0 || hasContent()))) break;
        room -= h;
        n++;
      }
      if (n) page.notes.push({ ref: entry.ref, items: entry.items.slice(0, n) });
      pushAll(page.carry, entry.items.slice(n));
    };
    const placeContent = (item: Item & { notes: NoteRef[]; height: number }) => {
      page.placed.push({ item, top: page.y });
      page.y += item.height;
      for (const entry of entries(item.notes)) addNote(entry);
    };
    // Repeated header rows don't count: a row after them goes on the page
    // even if it overflows, rather than starting yet another page
    const hasContent = () => page.placed.some(p => !p.repeated && (p.item.type === 'line' || p.item.type === 'row'));

    const tableStart = new Map<Item[], number>();
    const place = (item: Item): void => {
      switch (item.type) {
        case 'break':
          newPage(page.section);
          return;
        case 'section':
          if (item.section.type === 'continuous' && item.section.width === page.section.width) { page.section = { ...item.section }; return; }
          newPage(item.section, true);
          return;
        case 'gap': {
          // At the top of a page the flow broke to, no space; at the top of
          // the document, a section or a page break, the paragraph's own space before
          const height = hasContent() ? item.height : page.flowed ? 0 : item.atTop;
          // Space that doesn't fit ends the page; the next line starts a new one,
          // and none is started for space after the document's last line
          if (page.y + height > limit() + 0.01) {
            page.y = Math.max(page.y, limit() + 0.02);
            return;
          }
          if (height > 0) {
            page.placed.push({ item: { ...item, height }, top: page.y });
            page.y += height;
          }
          return;
        }
        case 'line': case 'row': {
          // A table row at the top of a page after its table's first: its header rows first
          if (item.type === 'row' && item.headers.length) {
            if (!tableStart.has(item.headers)) tableStart.set(item.headers, pages.length);
            else if (!item.header && !hasContent() && tableStart.get(item.headers)! < pages.length) {
              // Once a page, and only where the row, or a part of it, fits below
              // them. Notes aside: on a page with nothing else, a row or part
              // that fits goes on even when its notes don't, continuing them on the next page.
              const fitsIn = (room: number) => {
                if (item.height <= room + 0.01) return true;
                const parts = item.split?.(room);
                return !!parts && heightOf([parts[0]]) <= room + 0.01;
              };
              const headersHeight = heightOf(item.headers);
              if (!page.repeatedHeaders.has(item.headers) && fitsIn(limit() - page.y - headersHeight)) {
                for (const h of item.headers) {
                  page.placed.push({ item: h, top: page.y, repeated: true });
                  page.y += heightOf([h]);
                }
              } else if (!page.repeatedHeaders.has(item.headers) && page.notes.length
                && fitsIn(bodyBottom() - page.section.margins.top - headersHeight)) {
                // A footnote continued onto this page leaves no room for them and
                // the row: the row goes on the next page, below them
                newPage(page.section, false, true);
                place(item);
                return;
              }
              page.repeatedHeaders.add(item.headers);
            }
          }
          if (page.y + item.height <= limit(item.notes) + 0.01 && !page.carry.length
            || item.type === 'line' && item.closing && hasContent()) {
            placeContent(item);
            return;
          }
          // A row that can break across pages: as much as fits here, the rest on the next
          if (item.type === 'row' && item.split) {
            // Split where the first part fits with its own notes: split in the
            // room without notes (or, where the whole row fits there, just short
            // of the whole row), then step back a boundary at a time until the
            // first part fits beside its notes. On a page with nothing else, the split without notes
            // stands, its notes continuing on the next page.
            const fits = (p: [Item, Item] | undefined) => !!p && p[0].type === 'row' && p[0].height <= limit(p[0].notes) - page.y + 0.01;
            const bare = item.split(limit() - page.y);
            // (where the whole row fits without its notes, start just short of all of it)
            let parts = bare ?? item.split(item.height - 0.5);
            while (parts && !fits(parts)) {
              // One boundary earlier: a first part a little shorter than this one
              const smaller = item.split(heightOf([parts[0]]) - 0.5);
              if (!smaller || heightOf([smaller[0]]) >= heightOf([parts[0]])) { parts = undefined; break; }
              parts = smaller;
            }
            if (!parts && !hasContent()) parts = bare;
            if (parts) {
              place(parts[0]);
              newPage(page.section, false, true);
              place(parts[1]);
              return;
            }
          }
          if (!hasContent()) {
            // A page with nothing on it takes the item even if it overflows;
            // one whose foot a continued footnote fills passes it on
            if (page.notes.length || page.carry.length) {
              // Header rows shown again for this item go on with it
              while (page.placed.length && page.placed[page.placed.length - 1].repeated) page.y = page.placed.pop()!.top;
              newPage(page.section, false, true);
              place(item);
            } else {
              placeContent(item);
            }
            return;
          }
          // Move the run of items kept with this one to the next page
          let start = page.placed.length;
          while (start > 0 && 'keep' in page.placed[start - 1].item && (page.placed[start - 1].item as { keep: boolean }).keep) start--;
          const firstContent = page.placed.findIndex(p => !p.repeated && (p.item.type === 'line' || p.item.type === 'row'));
          const moved = start > firstContent && firstContent >= 0 ? page.placed.splice(start) : [];
          for (const m of moved) if (m.item.type === 'line' || m.item.type === 'row') {
            const refs = new Set(m.item.notes);
            page.notes = page.notes.filter(n => !n.ref || !refs.has(n.ref));
          }
          newPage(page.section, false, true);
          for (const m of moved) place(m.item);
          place(item);
          return;
        }
      }
    };

    model.sections.forEach((section, index) => {
      if (index === 0) newPage(section, true);
      else place({ type: 'section', section });
      const items = layout.items(section.blocks, contentWidth(section));
      if (index === model.sections.length - 1) pushAll(items, layout.endnoteItems(contentWidth(section)));
      for (const item of items) place(item);
    });
    // Footnotes still to show continue on pages of their own
    while (page.carry.length) newPage(page.section, false, true);
    return pages;
  };

  let pages = paginate();
  if (model.sections.some(s => s.footnoteNumbering.restart === 'eachPage')) {
    // Three passes at most: a number that changes a line's width can move its
    // reference back and forth across a page's end
    for (let pass = 0; pass < 2 && layout.numberNotes(footnotePages(pages)); pass++) pages = paginate();
  }

  // Draw: body, footnotes, headers and footers
  const total = pages.length;
  let number = 0;
  pages.forEach(p => {
    const s = p.section;
    const pdfPage = doc.addPage([s.width, s.height]);
    const ctx: DrawCtx = { page: pdfPage, pageHeight: s.height };
    for (const { item, top } of p.placed) {
      if ((item.type === 'line' || item.type === 'row' || item.type === 'gap') && item.draw) item.draw(ctx, s.margins.left, top);
    }
    if (p.notes.length) {
      const area = layout.separatorHeight() + p.notes.reduce((h, n) => h + heightOf(n.items), 0);
      let y = s.height - s.margins.bottom - area;
      const sep = layout.separatorHeight();
      line(ctx, s.margins.left, y + sep / 2, s.margins.left + 144, y + sep / 2, 0.5, undefined);
      y += sep;
      for (const n of p.notes) {
        for (const it of n.items) {
          if ((it.type === 'line' || it.type === 'row' || it.type === 'gap') && it.draw) it.draw(ctx, s.margins.left, y);
          if ('height' in it) y += it.height;
        }
      }
    }
    // A section that restarts numbering (w:pgNumType w:start) starts it again
    number = p.sectionPage === 1 && s.pageNumberStart !== undefined ? s.pageNumberStart : number + 1;
    const first = p.sectionPage === 1 && s.titlePage;
    const even = model.evenAndOddHeaders && number % 2 === 0;
    const header = first ? s.headers.first : even ? s.headers.even : s.headers.default;
    const footer = first ? s.footers.first : even ? s.footers.even : s.footers.default;
    const opts = { pageNumber: formatNumber(number, s.pageNumberFormat), totalPages: total };
    if (header) {
      let y = s.margins.header;
      for (const it of layout.items(header, contentWidth(s), opts)) {
        if ((it.type === 'line' || it.type === 'row' || it.type === 'gap') && it.draw) it.draw(ctx, s.margins.left, y);
        if ('height' in it) y += it.height;
      }
    }
    if (footer) {
      const items = layout.items(footer, contentWidth(s), opts);
      let y = s.height - s.margins.footer - items.reduce((h, it) => h + ('height' in it ? it.height : 0), 0);
      for (const it of items) {
        if ((it.type === 'line' || it.type === 'row' || it.type === 'gap') && it.draw) it.draw(ctx, s.margins.left, y);
        if ('height' in it) y += it.height;
      }
    }
  });

  const pdf = await doc.save();
  const columns = model.sections.some(s => s.columns > 1)
    ? ['The PDF sets a section of more than one column in a single column, so it can take more pages than in Word']
    : [];
  return { pdf, warnings: [...fontSet.warnings, ...layout.warnings, ...layout.missingWarning(), ...columns] };
}
