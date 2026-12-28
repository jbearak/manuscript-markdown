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

import { concatTransformationMatrix, drawObject, PDFDocument, popGraphicsState, pushGraphicsState, rgb, type PDFFont, type PDFName, type PDFPage, type PDFPageDrawTextOptions, type PDFRef } from 'pdf-lib';
import { maxOf, pushAll } from '../arrays';
import { formatNumber, type TabStop, type Block, type DocModel, type Inline, type Paragraph, type ParaProps, type RGB, type RunProps, type Section, type Table, type Border } from './docx-model';
import { FontSet, isCjk, type Face, type FaceStyle } from './fonts';
import { MathSetter, type MathBox } from './math';
import { noteNumberText } from '../note-number-text';
import { checkPngSize, gifPixels, gifToPng, MAX_DOCUMENT_IMAGE_PIXELS, type ImageFormat } from './images';
import { embedPngData } from './png';
import { compileSvg, documentSvgAllowance, type CompiledSvg } from './svg';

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

/** A paragraph's line set at one width, and the paragraph from that line
 *  on set at another: for a column of another width than the one it was set for */
interface Rewrap { line: number; width: number; again: (width: number) => Item[] | undefined }

type Item =
  /** `closing`: a paragraph's bottom border, which stays with its last line and may run into the margin */
  | { type: 'line'; height: number; draw: Draw; keep: boolean; notes: NoteRef[]; closing?: boolean; of?: Paragraph; rewrap?: Rewrap }
  /** Space between blocks: `height` where it falls between two on a page,
   *  `atTop` where it starts a page (a paragraph's own space before; the
   *  space after of the one before it is dropped with the page break) */
  | { type: 'gap'; height: number; atTop: number; draw?: Draw; keep: boolean; of?: Paragraph }
  /** `endNotes`: the references on the row's last line, in its cells whose text reaches lowest */
  | { type: 'row'; height: number; draw: Draw; keep: boolean; notes: NoteRef[]; endNotes: NoteRef[]; header: boolean; headers: Item[]; split?: (available: number) => [Item, Item] | undefined }
  /** A page break, or a column break (`column`), which in the last column
   *  is a page break; `flowed` where the text runs on past it */
  | { type: 'break'; column?: boolean; flowed?: boolean; of?: Paragraph }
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
  lineBreak?: 'line' | 'page' | 'column';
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
/** Most characters a split of a word wider than its line puts on a line */
const MAX_SPLIT = 2000;
/** The largest header or footer the PDF draws, in characters, with one
 *  more for each paragraph, table cell, other inline and equation element:
 *  each is laid out and drawn on every page. A template's header of 2,000
 *  words on 200 pages took 14 s and 2.3 GB; a running title, a page number
 *  or a letterhead is far below it. */
const MAX_HEADER_FOOTER_SIZE = 2000;

/** Whether `blocks` are larger than MAX_HEADER_FOOTER_SIZE */
function tooLargeForEachPage(blocks: Block[]): boolean {
  let size = 0;
  const pending: Block[] = [...blocks];
  // An equation's elements, attributes and text
  const nodes: unknown[] = [];
  while ((pending.length || nodes.length) && size <= MAX_HEADER_FOOTER_SIZE) {
    const node = nodes.pop();
    if (node !== undefined) {
      if (typeof node === 'string') size += node.length;
      else if (node && typeof node === 'object') { size++; pushAll(nodes, Object.values(node)); }
      continue;
    }
    const b = pending.pop()!;
    size++;
    if (b.kind === 'p') {
      // Its list marker, as lvlText gives it, which each page shapes too
      size += b.props.numbering?.text.length ?? 0;
      for (const i of b.inlines) {
        if (i.kind === 'text') size += i.text.length;
        else if (i.kind === 'math') nodes.push(i.node);
        else size++;
      }
    } else {
      // Its columns and rows, each laid out though it has no cells
      size += b.grid.length + b.rows.length;
      for (const r of b.rows) for (const c of r.cells) { size++; pushAll(pending, c.blocks); }
    }
  }
  return size > MAX_HEADER_FOOTER_SIZE;
}
/** The combining marks in a row a PDF draws (see textBoxes) */
const MAX_MARKS_IN_A_ROW = 30;
const TOO_MANY_MARKS = new RegExp('\\p{M}{' + (MAX_MARKS_IN_A_ROW + 1) + ',}', 'gu');

export interface LayoutOptions { pageNumber?: string; decimalPageNumber?: string; totalPages?: number }

export class Layout {
  private faces = new Map<string, Face>();
  // Each image embedded, or undefined for one that couldn't be, which is
  // charged and decoded once however often the document shows it
  private images = new Map<Uint8Array, PDFRef | undefined>();
  private imagePixelsLeft = MAX_DOCUMENT_IMAGE_PIXELS;
  private svgs = new Map<Uint8Array, CompiledSvg | undefined>();
  /** What the document's SVGs may draw in all (see SvgAllowance) */
  private svgAllowance = documentSvgAllowance();
  /** How each image is drawn: an embedded raster, or an SVG's form at the image's size */
  private drawn = new Map<ImageInline, { image: PDFRef } | { form: PDFRef }>();
  private math!: MathSetter;
  private noteNumbers = new Map<string, string>();
  /** Footnotes reached only from notes, by the body reference they go with */
  private nestedFootnotes = new Map<string, NoteRef[]>();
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
    // A section can inherit the same header or footer as every other
    // section. Prepare its fonts and images once, even if it is too large
    // to draw on each page.
    const prepared = new Set<Block[]>();
    for (const s of this.model.sections) {
      visitBlocks(s.blocks);
      for (const part of [...Object.values(s.headers), ...Object.values(s.footers)]) {
        if (!part || prepared.has(part)) continue;
        prepared.add(part);
        visitBlocks(part);
      }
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

  private async embed(data: Uint8Array, format: ImageFormat): Promise<PDFRef | undefined> {
    if (!this.images.has(data)) {
      try {
        // Within the pixels left of the document's (see MAX_DOCUMENT_IMAGE_PIXELS)
        const pixels = format === 'png' ? checkPngSize(data) : format === 'gif' ? gifPixels(data) : 0;
        if (pixels > this.imagePixelsLeft) throw new Error('Images too large');
        this.imagePixelsLeft -= pixels;
        const png = format === 'png' ? data : format === 'gif' ? gifToPng(data) : undefined;
        let ref = png && embedPngData(this.doc.context, png);
        if (!ref) {
          const image = png ? await this.doc.embedPng(png) : format === 'jpg' ? await this.doc.embedJpg(data) : undefined;
          // Written into the PDF now, which frees its decoded pixels, as
          // pdf-lib holds them until it saves: ten 7000 × 7000 PNGs, within
          // the pixels allowed, held 3.7 GB
          await image?.embed();
          ref = image?.ref;
        }
        this.images.set(data, ref);
      } catch {
        // drawn as a placeholder box, each time it's shown
        this.images.set(data, undefined);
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
          this.svgs.set(data, await compileSvg(this.doc, data, this.fonts, this.svgAllowance));
        } catch {
          this.svgs.set(data, undefined);
        }
      }
      const svg = this.svgs.get(data);
      if (fallback && (!svg || svg.unsupported.size)) {
        let image: PDFRef | undefined;
        try {
          image = await this.embed(fallback.data(), fallback.format);
        } catch { /* one that can't be drawn: the SVG, as far as it can be */ }
        if (image) { this.drawn.set(inline, { image }); return; }
      }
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
    this.nestedFootnotes.clear();
    this.noteItems.clear();
    // A counter starts at the first reference (undefined before it)
    const counters: Record<'footnote' | 'endnote', { base: number; count: number } | undefined> = { footnote: undefined, endnote: undefined };
    const onPage = new Map<number, number>();
    const numbering = (s: Section, note: 'footnote' | 'endnote') => note === 'footnote' ? s.footnoteNumbering : s.endnoteNumbering;
    const queue: { ref: NoteRef; section: Section; root: string }[] = [];
    const visit = (blocks: Block[], section: Section, root?: string) => {
      for (const b of blocks) {
        if (b.kind === 'p') {
          for (const i of b.inlines) {
            if (i.kind !== 'noteRef' || i.mark) continue;
            const key = i.note + ':' + i.id;
            if (this.noteNumbers.has(key)) continue;
            const how = numbering(section, i.note);
            queue.push({ ref: i, section, root: root ?? key });
            if (root !== undefined) {
              // Export numbers a note with no owner in the body by its ID
              // (withNoteNumbers), including cached cross-references to it.
              this.noteNumbers.set(key, noteNumberText(how.start + Number(i.id) - 1, how.format));
              if (i.note === 'footnote') {
                const group = this.nestedFootnotes.get(root);
                if (group) group.push(i);
                else this.nestedFootnotes.set(root, [i]);
              }
              continue;
            }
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
          for (const r of b.rows) for (const c of r.cells) visit(c.blocks, section, root);
        }
      }
    };
    for (const s of this.model.sections) {
      for (const note of ['footnote', 'endnote'] as const) if (numbering(s, note).restart === 'eachSect') counters[note] = undefined;
      visit(s.blocks, s);
    }
    // Body references take precedence. Follow those in the notes in
    // turn, once each even for a cycle, without recursing down a chain.
    for (const { ref, section, root } of queue) {
      const blocks = (ref.note === 'footnote' ? this.model.footnotes : this.model.endnotes).get(ref.id);
      if (blocks) visit(blocks, section, root);
    }
    return [...this.noteNumbers].join('\n') !== before;
  }

  // --- Text into boxes ---

  private textBoxes(text: string, props: RunProps, change: 'ins' | 'del' | undefined, out: Box[]) {
    // At most 30 combining marks in a row, as Unicode's stream-safe text
    // format has (UAX #15), as fontkit places each mark in time that grows
    // with the run: 40,000 after one letter took 1.7 s, and 300,000 minutes
    let shown = text.replace(/[\u00AD\u200B]/g, '').replace(TOO_MANY_MARKS, marks => [...marks].slice(0, MAX_MARKS_IN_A_ROW).join(''));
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
      const makeBox = (text: string, face: Face | undefined, breakAfter: boolean, knownWidth?: number): Box => {
        const width = knownWidth ?? (face ? this.fonts.width(face, text, size) : size * 0.8 * [...text].length);
        // Text in an installed CJK face makes its line as tall as that face's
        const tall = face && this.systemFaces.get(props.eastAsiaFont ?? '')?.includes(face) ? face : base;
        return {
          width,
          // A raised or lowered character, at its smaller size, past the line's own ascent or descent
          ascent: Math.max(Math.max(base.ascent, tall.ascent) * props.size, base.ascent * size + rise),
          descent: Math.max(Math.max(base.descent, tall.descent) * props.size, base.descent * size - rise),
          breakAfter,
          space: isSpace,
          // A word wider than its line breaks between characters
          // The most characters that fit, at least one, found by galloping
          // then bisecting over at most MAX_SPLIT of them, as prefixes grow
          // no narrower; and a long rest takes its width from the whole's,
          // less its kerning at the cut, as it splits again. Measuring each
          // line's rest, or each prefix of a run of characters with no
          // width, took quadratic time.
          split: isSpace ? undefined : room => {
            const widthOf = (prefix: string, n: number) => face ? this.fonts.width(face, prefix, size) : size * 0.8 * n;
            // ends[k]: where the first k + 1 characters end
            const ends: number[] = [];
            for (let at = 0; at < text.length && ends.length < MAX_SPLIT;) ends.push(at += text.codePointAt(at)! > 0xffff ? 2 : 1);
            const fits = (k: number) => widthOf(text.slice(0, ends[k]), k + 1) <= room;
            let lo = 0, hi = 1;
            while (hi < ends.length && fits(hi)) { lo = hi; hi = 2 * hi + 1; }
            hi = Math.min(hi, ends.length);
            while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (fits(mid)) lo = mid; else hi = mid; }
            const end = ends[lo], n = lo + 1;
            if (end >= text.length) return undefined;
            const rest = text.slice(end);
            const restWidth = !face || rest.length > 1000 ? width - widthOf(text.slice(0, end), n) : undefined;
            return [makeBox(text.slice(0, end), face, false), makeBox(rest, face, breakAfter, restWidth)];
          },
          draw: (ctx, x, baseline) => {
            const y = baseline - rise;
            if (bg) rect(ctx, x, baseline - base.ascent * props.size, width, (base.ascent + base.descent) * props.size, bg);
            if (face) {
              if (!isSpace) drawText(ctx.page, text, face.pdf, { x, y: ctx.pageHeight - y, size, color: color(fg) });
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
        out.push({ width: 0, ascent: face.ascent * inline.props.size, descent: face.descent * inline.props.size, breakAfter: true, space: true, lineBreak: inline.type, draw() {} });
        break;
      }
      case 'image': {
        const drawn = this.drawn.get(inline);
        const { width, height } = inline;
        out.push({
          width, ascent: height, descent: 0, breakAfter: true, space: false, object: true,
          draw(ctx, x, baseline) {
            const y = ctx.pageHeight - baseline;
            if (drawn) {
              // An image is one unit wide and tall, a form its own size
              const [name, w, h] = 'image' in drawn ? [ctx.page.node.newXObject('Image', drawn.image), width, height] as const
                : [ctx.page.node.newXObject('SVG', drawn.form), 1, 1] as const;
              ctx.page.pushOperators(pushGraphicsState(), concatTransformationMatrix(w, 0, 0, h, x, y), drawObject(name), popGraphicsState());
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
        const value = inline.field === 'PAGE' ? (inline.decimal ? opts.decimalPageNumber : opts.pageNumber) ?? '1' : opts.totalPages ?? 1;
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
    const tabs = props.tabs;
    let lo = 0, hi = tabs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (tabs[mid].pos > pos + 0.01) hi = mid;
      else lo = mid + 1;
    }
    if (lo < tabs.length) return tabs[lo];
    if (props.firstLine < 0 && pos < props.left - 0.01) return { pos: props.left, align: 'left' };
    const step = this.model.defaultTab || 36;
    return { pos: (Math.floor(pos / step + 0.0001) + 1) * step, align: 'left' };
  }

  /** The lines of `p`, line i set `widthAt(i)` wide, each a list of boxes with its x offsets */
  private lines(p: Paragraph, widthAt: (line: number) => number, opts: LayoutOptions) {
    const props = p.props;
    const boxes = this.inlineBoxes(p, opts);
    const first = props.left + props.firstLine;
    type Placed = { box: Box; x: number };
    const lines: Array<{ placed: Placed[]; start: number; end: number; forced?: 'line' | 'page' | 'column' }> = [];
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
    // A line of spaces or zero-width boxes still takes the first word.
    // Check the marker once, then update as boxes are placed or carried.
    let lineEmpty = !placed.some(pl => !pl.box.space && pl.box.width > 0);
    let right = widthAt(0) - props.right;
    const finish = (forced?: 'line' | 'page' | 'column') => {
      lines.push({ placed, start, end: right, forced });
      right = widthAt(lines.length) - props.right;
      placed = [];
      lineEmpty = true;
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
      // A word wider than an empty line: as much as fits, then the rest
      if (!box.space && lineEmpty && x + box.width > right + 0.01 && box.split) {
        const parts = box.split(right - x);
        if (parts) {
          // A note's mark split between lines: the note goes with its end
          if (box.note) parts[1].note = box.note;
          placed.push({ box: parts[0], x });
          finish();
          // Retry the rest in the consumed slot. Inserting it would
          // move every following word at each split in a narrow column.
          boxes[i] = parts[1];
          i--;
          continue;
        }
      }
      // A box that doesn't fit starts a new line, unless the line has no other
      if (box.space || x + box.width <= right + 0.01 || lineEmpty) {
        placed.push({ box, x });
        if (!box.space && box.width > 0) lineEmpty = false;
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
        if (!pl.box.space && pl.box.width > 0) lineEmpty = false;
        x += pl.box.width;
      }
      i--;
      // re-try this box on the new line
      continue;
    }
    // A column break at the paragraph's end leaves its mark, an empty line, at the next column's top
    if (placed.length || !lines.length || lines[lines.length - 1].forced === 'column') finish();
    return lines;
  }

  // --- Blocks into items ---

  /** Items for `blocks` set `width` wide */
  items(blocks: Block[], width: number, opts: LayoutOptions = {}): Item[] {
    const out: Item[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const prev = blocks[i - 1], next = blocks[i + 1];
      if (block.kind === 'p') this.paragraphItems(block, prev, next, () => width, opts, out);
      else this.tableItems(block, width, opts, out);
    }
    return out;
  }

  /** Items for `p`, its line i set `widthAt(i)` wide */
  private paragraphItems(p: Paragraph, prev: Block | undefined, next: Block | undefined, widthAt: (line: number) => number, opts: LayoutOptions, out: Item[]) {
    const props = p.props;
    const width = widthAt(0);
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

    const lines = this.lines(p, widthAt, opts);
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
      const lastLine = index === lines.length - 1 || ln.forced === 'page' || ln.forced === 'column';
      const jc = p.displayMath ? p.displayMath.jc : props.jc;
      if (jc === 'center') shift = (ln.end - contentEnd) / 2;
      else if (jc === 'right') shift = ln.end - contentEnd;
      else if (jc === 'both' && !lastLine && !ln.forced) {
        const trailing = trailingSpaces(ln.placed);
        const spaces = ln.placed.filter((pl, i) => pl.box.space && i < ln.placed.length - trailing && pl.x > ln.start).length;
        if (spaces) extraPerSpace = Math.max(0, (ln.end - contentEnd) / spaces);
      }
      const lineWidth = widthAt(index);
      const lineStrip = this.strip(props, lineWidth);
      // Line `index` on, set at another width; the lines before it are as they are
      const rewrap: Rewrap = {
        line: index,
        width: lineWidth,
        again: w => {
          const fresh: Item[] = [];
          this.paragraphItems(p, prev, next, i => i < index ? widthAt(i) : w, opts, fresh);
          const at = fresh.findIndex(it => it.type === 'line' && it.rewrap?.line === index);
          return at < 0 ? undefined : fresh.slice(at);
        },
      };
      const keep = (props.keepLines && index < lines.length - 1)
        || (props.widowControl && lines.length > 1 && (index === 0 || index === lines.length - 2))
        || (props.keepNext && index === lines.length - 1 && !props.borders.bottom)
        || false;
      const item: Item = {
        type: 'line', height, keep, notes, of: p, rewrap,
        draw: (ctx, x, y) => {
          lineStrip(ctx, x, y, height);
          let added = 0;
          const baseline = y + baselineOffset;
          for (const pl of ln.placed) {
            pl.box.draw(ctx, x + pl.x + shift + added, baseline);
            if (extraPerSpace && pl.box.space && pl.x > ln.start) added += extraPerSpace;
          }
        },
      };
      out.push(item);
      if (ln.forced === 'page' || ln.forced === 'column') out.push({ type: 'break', column: ln.forced === 'column', of: p });
    });

    const bottom = props.borders.bottom;
    if (bottom && !groupedNext) {
      const h = bottom.width + bottom.space;
      const lastWidth = widthAt(lines.length - 1);
      const lastStrip = this.strip(props, lastWidth);
      out.push({
        type: 'line', height: h, keep: props.keepNext, notes: [], closing: true, of: p,
        draw: (ctx, x, y) => {
          lastStrip(ctx, x, y, bottom.space);
          const { l, r } = borderExtent(props, lastWidth);
          line(ctx, x + l, y + bottom.space + bottom.width / 2, x + r, y + bottom.space + bottom.width / 2, bottom.width, bottom.color);
        },
      });
    }

    // Space after, where no paragraph follows to take it into its own gap
    const after = spaceAfter(p, nextP?.props.styleId);
    if (!nextP && after > 0) out.push({ type: 'gap', height: after, atTop: 0, keep: lastKeep(out), of: p });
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
    // With table-col-widths: auto, export writes no grid, or a grid
    // without widths where there are spans. Give the columns equal shares
    // of the available width. Inferring a width per cell alone left cells
    // at the same x, or past the right margin.
    let cols = t.grid;
    let count = cols.length;
    if (!count) {
      // Count only, without allocating an array the size of a gridSpan.
      for (const row of t.rows) {
        let end = row.gridBefore ?? 0;
        for (const cell of row.cells) end += cell.span;
        count = Math.max(count, end + (row.gridAfter ?? 0));
      }
      count ||= 1;
    } else if (cols.some(w => w <= 0)) {
      let fixed = 0, missing = 0;
      for (const w of cols) {
        if (w > 0) fixed += w;
        else missing++;
      }
      const share = fixed < width ? (width - fixed) / missing : width / count;
      const scale = fixed < width ? 1 : (width - share * missing) / fixed;
      cols = cols.map(w => w > 0 ? w * scale : share);
    }
    const total = cols.length ? cols.reduce((a, b) => a + b, 0) : width;
    const offset = t.jc === 'center' ? (width - total) / 2 : t.jc === 'right' ? width - total : t.indent;
    const headers: Item[] = [];
    // Where each grid column starts (and, last, where the grid ends), so a
    // cell's place takes no sum over the columns before it: a row of 64,000
    // cells took 8 s
    const starts = [0];
    for (const c of cols) starts.push(starts[starts.length - 1] + c);
    const rows = t.rows.map(row => {
      let col = row.gridBefore ?? 0;
      return row.cells.map(cell => {
        const x = cols.length ? starts[Math.min(col, count)] : col / count * width;
        // (up to Word's 63 columns added up, as before, rather than the
        // difference of two starts, which can differ in its last bit)
        const end = Math.min(col + cell.span, cols.length);
        let w = 0;
        if (!cols.length) w = cell.span / count * width;
        else if (end - col > 63) w = starts[end] - x;
        else for (let i = col; i < end; i++) w += cols[i];
        w ||= width / Math.max(row.cells.length, 1);
        const startCol = col;
        col += cell.span;
        const inner = Math.max(w - cell.margins.left - cell.margins.right, 1);
        const items = cell.vMerge === 'continue' ? [] : this.items(cell.blocks, inner, opts);
        return { cell, x, w, items, from: 0, height: heightOf(items), startCol };
      });
    });
    // The border above each row, which it's that much taller for: the wider
    // of its own top and the bottom of the row above, as LibreOffice does
    const last = rows.length - 1;
    const widest = (cells: RowCell[], s: 'top' | 'bottom', ri: number) =>
      maxOf(cells.map(c => cellSide(t, c, s, ri === 0, ri === last, count)?.width ?? 0), 0);
    const above = rows.map((cells, ri) => Math.max(
      widest(cells.filter(c => c.cell.vMerge !== 'continue'), 'top', ri), ri > 0 ? widest(rows[ri - 1], 'bottom', ri - 1) : 0));
    t.rows.forEach((row, ri) => {
      // (the table's last row is taller by its bottom border, too)
      const bands = { top: above[ri], bottom: ri === last ? widest(rows[ri], 'bottom', ri) : 0, next: ri < last ? above[ri + 1] : 0 };
      // Word repeats only the leading header rows. A later heading would
      // otherwise show up even above rows that precede it.
      const repeat = row.header && headers.length === ri;
      const item = rowItem(t, rows[ri], count, offset, ri === 0, ri === last, repeat, row.cantSplit, row.height, headers, bands);
      if (repeat) headers.push(item);
      out.push(item);
    });
  }

  // --- Notes ---

  noteBlock(ref: NoteRef, width: number): { items: Item[]; height: number } {
    const key = ref.note + ':' + ref.id + ':' + width;
    let entry = this.noteItems.get(key);
    if (!entry) {
      // Keep a footnote and those it alone reaches in the same flow,
      // which can continue on the next page. Endnotes each have their
      // own place in endnoteItems.
      const items: Item[] = [];
      const nested = this.nestedFootnotes.get(ref.note + ':' + ref.id);
      for (const note of nested ? [ref, ...nested] : [ref]) {
        const blocks = (note.note === 'footnote' ? this.model.footnotes : this.model.endnotes).get(note.id) ?? [];
        const number = this.noteNumbers.get(note.note + ':' + note.id) ?? '';
        // The note's own mark (footnoteRef) shows its number
        const numbered = blocks.map(b => b.kind === 'p' ? { ...b, inlines: b.inlines.map(i => i.kind === 'noteRef' && i.mark ? { ...i, mark: false, kind: 'text' as const, text: number, change: undefined } : i) } : b) as Block[];
        pushAll(items, this.items(numbered, width));
      }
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

  /** The footnote separator: the space above its line, the line, and the
   *  space below it. Word sizes it as the separator footnote's paragraph;
   *  LibreOffice, which page counts are held to, gives a .docx its own
   *  0.0398 in line spacing (about 2.9 pt) and a 0.0071 in line, and in
   *  parity runs stops a column's text one such spacing more above the line.
   *  PDF export sets it so */
  footnoteSeparator(): { above: number; line: number; below: number; height: number } {
    const spacing = 0.0398 * 72, line = 0.0071 * 72;
    return { above: 2 * spacing, line, below: spacing, height: 3 * spacing + line };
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

// pdf-lib's drawText({ font }) adds the font to the page's resources under
// a new key on every call, and makes that key by copying all the keys there,
// so a page of n draws costs n²: an equation, which draws each glyph and
// never breaks across pages, of 100k glyphs took minutes. Each font gets
// one key per page instead, set as pdf-lib's setFont would set it.
const fontKeys = new WeakMap<PDFPage, Map<PDFFont, PDFName>>();
function drawText(page: PDFPage, text: string, font: PDFFont, options: Omit<PDFPageDrawTextOptions, 'font'>): void {
  let keys = fontKeys.get(page);
  if (!keys) fontKeys.set(page, keys = new Map());
  let key = keys.get(font);
  if (!key) keys.set(font, key = page.node.newFontDictionary(font.name, font.ref));
  Object.assign(page, { font, fontKey: key });
  page.drawText(text, options);
}

function mathDraw(ctx: DrawCtx) {
  return {
    // Math draws with y up, as the PDF's own coordinates are
    text(text: string, face: Face, size: number, x: number, baseline: number) {
      drawText(ctx.page, text, face.pdf, { x, y: baseline, size, color: rgb(0, 0, 0) });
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

interface RowCell {
  cell: Table['rows'][number]['cells'][number]; x: number; w: number; startCol: number;
  // A continuation shares the lines of the original cell, from the
  // first line still to place. Its height excludes the lines already set.
  items: Item[]; from: number; height: number;
}

const heightOf = (items: Item[]) => items.reduce((h, it) => h + ('height' in it ? it.height : 0), 0);

/** A cell's border on side `s`: its own, or the table's there */
function cellSide(t: Table, c: RowCell, s: 'top' | 'bottom' | 'left' | 'right', firstRow: boolean, lastRow: boolean, cols: number): Border | null | undefined {
  if (c.cell.borders[s] !== undefined) return c.cell.borders[s];
  if (s === 'top') return firstRow ? t.borders.top : t.borders.insideH;
  if (s === 'bottom') return lastRow ? t.borders.bottom : t.borders.insideH;
  if (s === 'left') return c.startCol === 0 ? t.borders.left : t.borders.insideV;
  return c.startCol + c.cell.span >= cols ? t.borders.right : t.borders.insideV;
}

/** The borders a row is taller by: `top`, above its text, and `bottom`, the
 *  table's below its last row; `next`, the border above the row after */
interface RowBands { top: number; bottom: number; next: number }

/** A row's notes and those on its lowest line, needed only for a row
 *  that could fit. Reading the whole continuation at each page break
 *  would visit the same lines once for every page before them. */
function rowNotes(cells: RowCell[]) {
  const notes: NoteRef[] = [];
  const ends: { y: number; notes: NoteRef[] }[] = [];
  let lowest = 0;
  for (const c of cells) {
    let y = 0;
    let lastY: number | undefined;
    let lastNotes: NoteRef[] | undefined;
    for (let i = c.from; i < c.items.length; i++) {
      const it = c.items[i];
      if ('height' in it) y += it.height;
      if (it.type === 'line' || it.type === 'row') {
        pushAll(notes, it.notes);
        // A nested table's references may be anywhere in its last row.
        lastY = y;
        lastNotes = it.type === 'line' ? it.notes : undefined;
      }
    }
    if (lastY !== undefined) {
      lastY += c.cell.margins.top;
      lowest = Math.max(lowest, lastY);
      if (lastNotes?.length) ends.push({ y: lastY, notes: lastNotes });
    }
  }
  const endNotes: NoteRef[] = [];
  for (const end of ends) if (end.y >= lowest - 0.01) pushAll(endNotes, end.notes);
  return { notes, endNotes };
}

/** A table row's item, which a page break can split between two of its lines */
function rowItem(t: Table, cells: RowCell[], cols: number, offset: number, firstRow: boolean, lastRow: boolean, header: boolean,
  cantSplit: boolean, fixed: Table['rows'][number]['height'], headers: Item[], bands: RowBands): Item & { type: 'row' } {
  const borders = bands.top + bands.bottom;
  let height = maxOf(cells.map(c => c.height + c.cell.margins.top + c.cell.margins.bottom), 0) + borders;
  if (fixed) height = fixed.rule === 'exact' ? fixed.value : Math.max(height, fixed.value);
  let refs: ReturnType<typeof rowNotes> | undefined;
  const draw: Draw = (ctx, x0, y0) => {
    for (const c of cells) {
      const cx = x0 + offset + c.x;
      if (c.cell.shading) rect(ctx, cx, y0, c.w, height, c.cell.shading);
      let y = y0 + bands.top + c.cell.margins.top;
      if (c.cell.vAlign !== 'top') {
        const free = height - borders - c.cell.margins.top - c.cell.margins.bottom - c.height;
        y += c.cell.vAlign === 'center' ? free / 2 : free;
      }
      for (let i = c.from; i < c.items.length; i++) {
        const it = c.items[i];
        if ((it.type === 'line' || it.type === 'row' || it.type === 'gap') && it.draw) it.draw(ctx, cx + c.cell.margins.left, y);
        if ('height' in it) y += it.height;
      }
      const side = (s: 'top' | 'bottom' | 'left' | 'right') => cellSide(t, c, s, firstRow, lastRow, cols);
      const tb = side('top'), bb = side('bottom'), lb = side('left'), rb = side('right');
      // Each from the top of its band, as wide as the band or less: the top in
      // the band above the row's text, the bottom in the band below it, or else
      // in the next row's, which is at least as wide, so the two sides of a
      // border between rows meet, and the bottom stays by the row at a break before the next
      const yt = y0 + (tb?.width ?? 0) / 2, yb = bands.bottom ? y0 + height - bands.bottom + (bb?.width ?? 0) / 2 : y0 + height + (bb?.width ?? 0) / 2;
      if (tb && c.cell.vMerge !== 'continue') line(ctx, cx, yt, cx + c.w, yt, tb.width, tb.color);
      if (bb) line(ctx, cx, yb, cx + c.w, yb, bb.width, bb.color);
      if (lb) line(ctx, cx, y0, cx, y0 + height, lb.width, lb.color);
      if (rb) line(ctx, cx + c.w, y0, cx + c.w, y0 + height, rb.width, rb.color);
    }
  };
  // A page break in the row: each part has room for the border at the break, which it draws there
  const below = maxOf(cells.map(c => cellSide(t, c, 'bottom', firstRow, false, cols)?.width ?? 0), 0);
  const restTop = maxOf(cells.filter(c => c.cell.vMerge !== 'continue').map(c => cellSide(t, c, 'top', false, lastRow, cols)?.width ?? 0), 0);
  const split = cantSplit || fixed?.rule === 'exact' ? undefined : (available: number): [Item, Item] | undefined => {
    const firstCells: RowCell[] = [], restCells: RowCell[] = [];
    let moved = false, kept = false;
    for (const c of cells) {
      const room = available - bands.top - below - c.cell.margins.top - c.cell.margins.bottom;
      let used = 0, n = c.from;
      while (n < c.items.length) {
        const it = c.items[n];
        const h = 'height' in it ? it.height : 0;
        if (used + h > room + 0.01) break;
        if (it.type === 'line' || it.type === 'row') kept = true;
        used += h;
        n++;
      }
      if (n < c.items.length) moved = true;
      firstCells.push({ ...c, items: c.items.slice(c.from, n), from: 0, height: used });
      for (let gap = c.items[n]; gap?.type === 'gap'; gap = c.items[++n]) used += gap.height;
      restCells.push({ ...c, from: n, height: n === c.items.length ? 0 : c.height - used });
    }
    if (!moved || !kept) return undefined;
    return [
      rowItem(t, firstCells, cols, offset, firstRow, false, header, false, undefined, headers, { top: bands.top, bottom: below, next: 0 }),
      rowItem(t, restCells, cols, offset, false, lastRow, header, false, fixed?.rule === 'atLeast' ? undefined : fixed, headers, { ...bands, top: Math.max(bands.top, below, restTop) }),
    ];
  };
  return {
    type: 'row', height, draw, keep: header, header, headers, split,
    get notes() { return (refs ??= rowNotes(cells)).notes; },
    get endNotes() { return (refs ??= rowNotes(cells)).endNotes; },
  };
}

// --- Pagination ---
//
// Text flows down a page's columns, left to right, then on to the next
// page, as in Word. A page's footnotes sit at its foot, below every column,
// across the text's full width; the foot never rises over text an earlier
// column holds, so a note a later column refers to that would goes on with
// the text, or continues on the next page. A continuous section break
// balances the columns above it on its page, and the next section starts
// below them; the document's last section, and one a new page follows,
// isn't balanced, as Word leaves them.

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

/** An item on a page, its left `x` points from the page's; `col` the
 *  column it's in, numbered on the page in the order text enters them;
 *  `repeated` for a table's header rows shown again in a later column or on a later page */
interface Placed { item: Item; top: number; x: number; width: number; col: number; repeated?: boolean }

interface NoteEntry { ref?: NoteRef; items: Item[] }

/** Where a page's footnotes go: below a column, or below all of them, its
 *  left `x` from the page's, and its notes' bottom, `base` */
interface Foot {
  x: number; width: number; base: number; notes: NoteEntry[];
  /** The columns its notes are set in, where it has more than one (w15:footnoteColumns), and the space between them */
  cols?: { n: number; gap: number };
}

/** The width a foot's notes are set at: its own, or its columns' */
const noteWidth = (f: Foot) => f.cols ? (f.width - (f.cols.n - 1) * f.cols.gap) / f.cols.n : f.width;

/**
 * A foot's notes in its `n` columns of `height`: in order, each column filled
 * before the next, lines kept together (widow control) moving on together,
 * and the space between notes dropped at a column's top. Returns each
 * column's items, or none where they don't fit.
 */
function footColumns(notes: NoteEntry[], n: number, height: number): Item[][] | undefined {
  const items = notes.flatMap(e => e.items);
  // The foot ends without the last note's space after
  let end = items.length;
  while (end > 0 && items[end - 1].type === 'gap') end--;
  const cols: Item[][] = [[]];
  let used = 0;
  for (const it of items.slice(0, end)) {
    const h = 'height' in it ? it.height : 0;
    const col = cols[cols.length - 1];
    if (used + h > height + 0.01 && col.length) {
      if (cols.length === n) return undefined;
      // The lines kept with this one go on with it; a column of them alone doesn't fit
      let k = col.length;
      while (k > 0 && keeps(col[k - 1])) k--;
      if (k === 0) return undefined;
      const moved = col.splice(k);
      while (moved.length && moved[0].type === 'gap') moved.shift();
      cols.push(moved);
      used = heightOf(moved);
    }
    if (it.type === 'gap' && !cols[cols.length - 1].length) continue;
    cols[cols.length - 1].push(it);
    used += h;
    if (used > height + 0.01) return undefined;
  }
  return cols;
}

/** The height of the shortest columns that hold a foot's notes, as Word balances them */
function footColumnsHeight(notes: NoteEntry[], n: number): number {
  const items = notes.flatMap(e => e.items);
  const total = heightOf(items) - trailingSpace(notes);
  // No shorter than its tallest line; the space between notes may fall at a column's top
  let lo = maxOf(items.map(it => it.type !== 'gap' && 'height' in it ? it.height : 0), 0), hi = total;
  if (footColumns(notes, n, lo)) return lo;
  // Shortest to a hundredth of a point
  while (hi - lo > 0.01) {
    const mid = (lo + hi) / 2;
    if (footColumns(notes, n, mid)) hi = mid; else lo = mid;
  }
  return hi;
}

const overlaps = (f: Foot, x: number, width: number) => f.x < x + width - 0.01 && x < f.x + f.width - 0.01;

interface PageState {
  section: Section;
  placed: Placed[];
  /** Where the next item goes in the column */
  y: number;
  /** The page's feet and their footnotes, each as the items that show there */
  feet: Foot[];
  /** Footnote items that didn't fit, continued at the next foot */
  carry: Item[];
  /** Tables whose header rows this column has shown again, or chose not to */
  repeatedHeaders: Set<Item[]>;
  sectionPage: number;
  /** Which of the section's columns text goes in */
  column: number;
  /** That column's number on the page (see Placed) */
  col: number;
  /** The number of the section's first column on the page */
  firstCol: number;
  /** Where the section's columns start on the page */
  top: number;
  /** A column break has ended a column of the section's on the page */
  columnBreak: boolean;
  /** The column began where the last ran out of room */
  flowed: boolean;
}

const bottomOf = (p: Placed) => p.top + ('height' in p.item ? p.item.height : 0);
const isContent = (p: Placed) => !p.repeated && (p.item.type === 'line' || p.item.type === 'row');
const keeps = (item: Item) => 'keep' in item && item.keep;
/** `items` with each paragraph set at another width than `width` set again at it, from its first line here */
function rewrapTo(items: Item[], width: number): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const fresh = it.type === 'line' && it.rewrap && Math.abs(it.rewrap.width - width) > 0.01 ? it.rewrap.again(width) : undefined;
    if (!fresh) { out.push(it); continue; }
    pushAll(out, fresh);
    while (i + 1 < items.length && (items[i + 1] as { of?: Paragraph }).of === (it as { of?: Paragraph }).of) i++;
  }
  return out;
}

/** The space after the last of a foot's notes, which the page's foot ends
 *  without, as LibreOffice sets a .docx */
function trailingSpace(notes: NoteEntry[]): number {
  const items = notes[notes.length - 1]?.items ?? [];
  let h = 0;
  for (let i = items.length - 1; i >= 0 && items[i].type === 'gap'; i--) h += (items[i] as { height: number }).height;
  return h;
}

/**
 * Moves the items of a section's part of a page, `entries`, into the
 * shortest columns they fill in order, as Word balances the columns before
 * a continuous section break: each column as tall as the first needs, its
 * text held together as on a page (keep with next, widow control), and the
 * space between paragraphs dropped at a column's top. `left` is the
 * section's left margin and `top` where its columns start. Returns the
 * entries it drops, or none where they don't fit the columns.
 */
function balanceColumns(entries: Placed[], columns: Section['columns'], left: number, top: number, firstCol: number): Set<Placed> | undefined {
  const height = (p: Placed) => 'height' in p.item ? p.item.height : 0;
  // Each entry's column and top, in columns `limit` tall; none where they need more
  const flow = (limit: number) => {
    const at: Array<{ column: number; y: number } | undefined> = [];
    let column = 0, y = 0, first = -1;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.item.type === 'gap') {
        // Space at a later column's top, or that doesn't fit, is dropped
        if (y === 0 && column > 0 || y + height(e) > limit + 0.01) { at[i] = undefined; if (first >= 0) y = Infinity; continue; }
      } else if (first >= 0 && y + height(e) > limit + 0.01) {
        // On to the next column, with the run of items kept with this one
        let start = i;
        while (start > first && keeps(entries[start - 1].item)) start--;
        if (start > first) i = start;
        for (let j = i; j < entries.length; j++) at[j] = undefined;
        if (++column >= columns.length) return undefined;
        y = 0;
        first = -1;
        i--;
        continue;
      }
      at[i] = { column, y };
      y += height(e);
      if (first < 0 && isContent(e)) first = i;
    }
    return at;
  };
  let hi = maxOf(entries.map(bottomOf), top) - top;
  if (!flow(hi)) return undefined;
  let lo = maxOf(entries.map(height), 0);
  // The least height that holds them, to a twentieth of a point
  while (hi - lo > 0.05) {
    const mid = (lo + hi) / 2;
    if (flow(mid)) hi = mid; else lo = mid;
  }
  const at = flow(hi)!;
  const dropped = new Set<Placed>();
  entries.forEach((e, i) => {
    const a = at[i];
    if (!a) { dropped.add(e); return; }
    e.x = left + columns[a.column].x;
    e.width = columns[a.column].width;
    e.top = top + a.y;
    e.col = firstCol + a.column;
  });
  return dropped;
}

export async function renderPdf(model: DocModel, fonts?: (doc: PDFDocument) => FontSet): Promise<{ pdf: Uint8Array; warnings: string[] }> {
  const doc = await PDFDocument.create();
  const fontSet = fonts ? fonts(doc) : new FontSet(doc);
  const layout = new Layout(doc, fontSet, model);
  await layout.prepare();

  // Pages, laid out again where footnotes restart on each page and their
  // numbers, which change the lines they're on, come out otherwise
  const contentWidth = (s: Section) => s.width - s.margins.left - s.margins.right;
  /** The height of a foot with `notes`: in its columns where `f` has them */
  const noteArea = (notes: NoteEntry[], f?: Foot) => !notes.length ? 0 : layout.footnoteSeparator().height
    + (f?.cols ? footColumnsHeight(notes, f.cols.n) : notes.reduce((h, n) => h + heightOf(n.items), 0) - trailingSpace(notes));
  const paginate = (): PageState[] => {
    const pages: PageState[] = [];
    let page!: PageState;
    const newPage = (section: Section, sectionStart = false, flowed = false) => {
      const carried = page?.carry ?? [];
      page = {
        section, placed: [], y: section.margins.top, feet: [], carry: [], repeatedHeaders: new Set(),
        sectionPage: sectionStart ? 1 : (page?.sectionPage ?? 0) + 1, column: 0, col: 0, firstCol: 0, top: section.margins.top, columnBreak: false, flowed,
      };
      pages.push(page);
      // A footnote continued from the last page: as much as fits
      if (carried.length) addNote({ items: carried });
    };
    const column = () => page.section.columns[page.column];
    /** On to the section's next column, or after its last, the next page */
    const nextColumn = (flowed: boolean) => {
      if (page.column + 1 >= page.section.columns.length) { newPage(page.section, false, flowed); return; }
      const before = foot();
      page.column++;
      page.col++;
      page.y = page.top;
      page.flowed = flowed;
      page.repeatedHeaders = new Set();
      // A footnote continued from the last column's foot: as much as fits at this one's
      if (page.carry.length && foot() !== before) {
        const carried = page.carry;
        page.carry = [];
        addNote({ items: carried });
      }
    };
    const bodyBottom = () => page.section.height - page.section.margins.bottom;
    /** The foot the column's footnotes go in: the column's own, or where the
     *  section has one column or sets its footnotes in columns of their own
     *  (w15:footnoteColumns), the page's, across the text's width, in those
     *  columns. One a page's earlier foot would overlap sits above it. */
    const foot = (): Foot => {
      const own = page.section.footnoteColumns;
      const single = page.section.columns.length === 1 || !!own;
      const cols = own && own.length > 1 ? { n: own.length, gap: own[1].x - own[0].x - own[0].width } : undefined;
      const x = page.section.margins.left + (single ? 0 : column().x);
      const width = single ? contentWidth(page.section) : column().width;
      // The latest foot with notes under the column, where it is this one; an
      // earlier one has notes above it. Else one that starts above all of them,
      // which an empty foot of this one's bounds becomes
      const same = (o: Foot) => Math.abs(o.x - x) < 0.01 && Math.abs(o.width - width) < 0.01 && o.cols?.n === cols?.n && o.cols?.gap === cols?.gap;
      let latest: Foot | undefined;
      for (const o of page.feet) if (overlaps(o, x, width) && o.notes.length) latest = o;
      if (latest && same(latest)) return latest;
      let base = bodyBottom();
      for (const o of page.feet) if (overlaps(o, x, width) && o.notes.length) base = Math.min(base, o.base - noteArea(o.notes, o));
      let f = page.feet.find(o => same(o) && !o.notes.length);
      if (f) {
        page.feet.splice(page.feet.indexOf(f), 1);
        f.base = base;
      } else {
        f = { x, width, base, notes: [], cols };
      }
      page.feet.push(f);
      return f;
    };
    const entries = (refs: NoteRef[], width: number): NoteEntry[] => refs.filter(r => r.note === 'footnote')
      .map(ref => ({ ref, items: layout.noteBlock(ref, width).items }));
    /** Where the column's text ends, above its foot, with the footnotes `extra` added to it */
    const limit = (extra: NoteRef[] = []) => {
      const f = foot();
      return f.base - noteArea([...f.notes, ...entries(extra, noteWidth(f))], f);
    };
    /** The lowest text in the page's other columns above the column's foot,
     *  which the foot stays below */
    const otherBottom = () => {
      const f = foot();
      return maxOf(page.placed.filter(p => p.col !== page.col && overlaps(f, p.x, p.width)).map(bottomOf), page.section.margins.top);
    };
    /** Whether `height` more fits in the column, with the footnotes `refs` at its foot */
    const fits = (height: number, refs: NoteRef[]) => {
      const end = limit(refs);
      return page.y + height <= end + 0.01 && (!refs.some(r => r.note === 'footnote') || end >= otherBottom() - 0.01);
    };
    /** Whether a line citing footnotes fits with the start of each, as
     *  LibreOffice sets one: the line stays, and the rest of its notes
     *  continue at the next foot. At a foot with notes the start is a note's
     *  first line or table row (the note may then go to the next foot whole, its lines
     *  kept together); at an empty foot, the lines kept with it */
    const fitsNoteStarts = (item: Item & { type: 'line' }) => {
      if (page.carry.length || !item.notes.some(r => r.note === 'footnote')) return false;
      const f = foot();
      const firsts = entries(item.notes, noteWidth(f)).map(e => {
        let k = e.items.findIndex(it => it.type === 'line' || it.type === 'row');
        if (!f.notes.length) while (k >= 0 && k < e.items.length - 1 && keeps(e.items[k])) k++;
        return { ref: e.ref, items: e.items.slice(0, k + 1) };
      });
      const end = f.base - noteArea([...f.notes, ...firsts], f);
      return page.y + item.height <= end + 0.01 && end >= otherBottom() - 0.01;
    };
    /** Whether a row citing footnotes fits with what of them its foot must
     *  hold beside it: all but the last whole, as one continuing holds the
     *  next back, and the last's first line with the lines kept with it,
     *  which addNote doesn't part */
    const rowFitsNoteStarts = (row: Item & { type: 'row' }) => {
      if (page.carry.length || !row.notes.some(r => r.note === 'footnote')) return false;
      const f = foot();
      const added = entries(row.notes, noteWidth(f));
      const last = added[added.length - 1];
      let k = last.items.findIndex(it => it.type === 'line' || it.type === 'row');
      while (k >= 0 && k < last.items.length - 1 && keeps(last.items[k])) k++;
      added[added.length - 1] = { ref: last.ref, items: last.items.slice(0, k + 1) };
      const end = f.base - noteArea([...f.notes, ...added], f);
      return page.y + row.height <= end + 0.01 && end >= otherBottom() - 0.01;
    };
    /** The reference each note paragraph (or item) continued at a later foot belongs to, even set again there at another width */
    const continuing = new Map<Paragraph | Item, NoteRef>();
    /** Adds a footnote to the column's foot: the items that fit; the rest continue at the next foot */
    const addNote = (entry: NoteEntry) => {
      const f = foot();
      // A note continued from a foot of another width: set again at this one's
      if (!entry.ref) entry = { items: rewrapTo(entry.items, noteWidth(f)) };
      const space = f.base - Math.max(page.y, otherBottom());
      // The last note's space after, which the foot ends without, comes between it and this one
      let room = space - noteArea(f.notes) - (f.notes.length ? trailingSpace(f.notes) : layout.footnoteSeparator().height);
      let n = 0;
      while (n < entry.items.length) {
        const it = entry.items[n];
        const h = 'height' in it ? it.height : 0;
        // In columns, where the foot's columns, balanced again, still fit
        const over = f.cols ? noteArea([...f.notes, { ref: entry.ref, items: entry.items.slice(0, n + 1) }], f) > space + 0.01 : h > room + 0.01;
        // At least one item at a foot of notes alone, so a note taller than a
        // page still progresses; never over body text, where it continues at the next foot
        if (page.carry.length || (over && (n > 0 || f.notes.length > 0 || page.placed.some(p => isContent(p) && overlaps(f, p.x, p.width))))) break;
        room -= h;
        n++;
      }
      // Not between lines kept together (widow control), unless the foot has nothing else
      if (n < entry.items.length) {
        let k = n;
        while (k > 0 && keeps(entry.items[k - 1])) k--;
        if (k > 0 || f.notes.length || page.placed.some(p => isContent(p) && overlaps(f, p.x, p.width))) n = k;
      }
      if (n) f.notes.push({ ref: entry.ref, items: entry.items.slice(0, n) });
      // Space after the note, which the foot leaves out, isn't carried alone
      const rest = entry.items.slice(n);
      if (rest.some(it => it.type !== 'gap')) {
        pushAll(page.carry, rest);
        if (entry.ref) for (const it of rest) continuing.set('of' in it && it.of ? it.of : it, entry.ref);
      }
    };
    const put = (item: Item, height: number, repeated?: boolean) => {
      page.placed.push({ item, top: page.y, x: page.section.margins.left + column().x, width: column().width, col: page.col, repeated });
      page.y += height;
    };
    const placeContent = (item: Item & { notes: NoteRef[]; height: number }) => {
      put(item, item.height);
      for (const entry of entries(item.notes, noteWidth(foot()))) addNote(entry);
    };
    // Whether the column has text. Repeated header rows don't count: a row
    // after them goes on the page even if it overflows, rather than starting
    // yet another page
    const hasContent = () => page.placed.some(p => p.col === page.col && isContent(p));
    /** The items of `moved`, taken off the page, without their footnotes */
    const unplace = (moved: Placed[]): Item[] => {
      for (const m of moved) if (m.item.type === 'line' || m.item.type === 'row') {
        const refs = new Set(m.item.notes);
        for (const f of page.feet) f.notes = f.notes.filter(n => !n.ref || !refs.has(n.ref));
        // and what of them continues at a later foot, or is to
        const kept = (it: Item) => !refs.has(continuing.get('of' in it && it.of ? it.of : it)!);
        page.carry = page.carry.filter(kept);
        for (const f of page.feet) f.notes = f.notes.map(n => n.ref ? n : { items: n.items.filter(kept) }).filter(n => n.items.length);
      }
      return moved.map(m => m.item);
    };

    // Next item last, so putting a line back at each page break or
    // replacing a paragraph in a new column never moves the rest of the section.
    let queue: Item[] = [];
    const putBack = (items: Item[]) => {
      for (let i = items.length - 1; i >= 0; i--) queue.push(items[i]);
    };

    /** Where each table starts: its page and column */
    const tableStart = new Map<Item[], { page: number; col: number }>();
    const place = (item: Item): void => {
      switch (item.type) {
        case 'break':
          if (item.column) {
            if (!item.flowed) page.columnBreak = true;
            nextColumn(!!item.flowed);
          }
          else newPage(page.section, false, !!item.flowed);
          return;
        case 'section':
          if (item.section.type === 'continuous' && item.section.width === page.section.width) {
            // The next section's columns start below all the page has
            let bottom = page.y;
            // Not where the columns have footnotes of their own, which would move with their text
            // Nor where they hold their own footnotes, which would have to move with
            // their text, a column break, or columns of other widths, whose lines
            // would have to be set again
            const ownNotes = page.feet.some(f => f.notes.length && f.width < contentWidth(page.section) - 0.01);
            const equal = page.section.columns.every(c => Math.abs(c.width - page.section.columns[0].width) < 0.01);
            // (nor a table with header rows, which would show again at a column's top)
            const repeated = page.placed.some(p => p.col >= page.firstCol && p.item.type === 'row' && p.item.headers.length);
            if (page.section.columns.length > 1 && !ownNotes && !page.columnBreak && equal && !repeated) {
              const first = page.placed.findIndex(p => p.col >= page.firstCol);
              const dropped = first < 0 ? undefined : balanceColumns(page.placed.slice(first), page.section.columns, page.section.margins.left, page.top, page.firstCol);
              if (dropped) {
                page.placed = page.placed.filter(p => !dropped.has(p));
                bottom = page.top;
              }
            }
            page.top = page.y = maxOf(page.placed.map(bottomOf), bottom);
            page.col = maxOf(page.placed.map(p => p.col), page.col) + 1;
            page.firstCol = page.col;
            page.columnBreak = false;
            page.column = 0;
            page.flowed = false;
            page.section = { ...item.section };
            return;
          }
          newPage(item.section, true);
          return;
        case 'gap': {
          // At the top of a column the flow broke to, no space; at the top of
          // the document, a section or a page break, the paragraph's own space before
          let height = hasContent() ? item.height : page.flowed ? 0 : item.atTop;
          // Right after the last section's space after, on the same page, the
          // larger of the two, as between two paragraphs
          const last = page.placed[page.placed.length - 1];
          if (!hasContent() && last?.item.type === 'gap' && Math.abs(bottomOf(last) - page.y) < 0.01) height = Math.max(0, height - last.item.height);
          // Space that doesn't fit ends the column; the next line starts a new one,
          // and none is started for space after the document's last line
          if (page.y + height > limit() + 0.01) {
            page.y = Math.max(page.y, limit() + 0.02);
            return;
          }
          if (height > 0) put({ ...item, height }, height);
          return;
        }
        case 'line': case 'row': {
          // A line set for a column of another width: its paragraph from this line on, set again
          if (item.type === 'line' && item.rewrap && Math.abs(item.rewrap.width - column().width) > 0.01) {
            const fresh = item.rewrap.again(column().width);
            if (fresh) {
              while (queue.length) {
                const next = queue[queue.length - 1];
                if (!('of' in next) || next.of !== item.of) break;
                queue.pop();
              }
              putBack(fresh);
              // At a column's top, where the paragraph set again ends in one
              // line, widow control brings the line before it from the last
              // column, with the lines kept with that one
              const last = page.placed[page.placed.length - 1];
              if (item.of?.props.widowControl && page.flowed && !hasContent() && fresh.filter(it => it.type === 'line' && it.rewrap).length === 1
                && last && last.col !== page.col && last.item.type === 'line' && last.item.of === item.of) {
                let start = page.placed.length - 1;
                while (start > 0 && page.placed[start - 1].col === last.col && keeps(page.placed[start - 1].item)) start--;
                const firstContent = page.placed.findIndex(p => p.col === last.col && isContent(p));
                if (start > firstContent && firstContent >= 0) putBack(unplace(page.placed.splice(start)));
              }
              return;
            }
          }
          // A table row at the top of a column after its table's first: its header rows first
          if (item.type === 'row' && item.headers.length) {
            const start = tableStart.get(item.headers);
            if (!start) tableStart.set(item.headers, { page: pages.length, col: page.col });
            else if (!item.header && !hasContent() && (start.page < pages.length || start.col < page.col)) {
              // Once a column, and only where the row, or a part of it, fits below
              // them. Notes aside: on a page with nothing else, a row or part
              // that fits goes on even when its notes don't, continuing them on the next page.
              const fitsIn = (room: number) => {
                if (item.height <= room + 0.01) return true;
                const parts = item.split?.(room);
                return !!parts && heightOf([parts[0]]) <= room + 0.01;
              };
              const headersHeight = heightOf(item.headers);
              if (!page.repeatedHeaders.has(item.headers) && fitsIn(limit() - page.y - headersHeight)) {
                for (const h of item.headers) put(h, heightOf([h]), true);
              } else if (!page.repeatedHeaders.has(item.headers) && foot().notes.length
                && fitsIn(bodyBottom() - page.section.margins.top - headersHeight)) {
                // A footnote continued to this foot leaves no room for them and
                // the row: the row goes on in the next column, below them
                nextColumn(true);
                putBack([item]);
                return;
              }
              page.repeatedHeaders.add(item.headers);
            }
          }
          // A row (or part) fits with its notes' starts only where it ends at
          // their references, as LibreOffice gives a note the room below its
          // reference rather than more of the row
          const rowFits = (row: Item & { type: 'row' }) => page.y + row.height <= bodyBottom() + 0.01
            && (fits(row.height, row.notes)
              || row.notes.every(r => r.note !== 'footnote' || row.endNotes.includes(r)) && rowFitsNoteStarts(row));
          if (item.type === 'row' ? rowFits(item) && !page.carry.length : fits(item.height, item.notes) && !page.carry.length
            || item.closing && hasContent()
            || fitsNoteStarts(item)) {
            placeContent(item);
            return;
          }
          // A row that can break across columns: as much as fits here, the rest in the next
          if (item.type === 'row' && item.split) {
            // Split where the first part fits with its own notes: split in the
            // room without notes (or, where the whole row fits there, just short
            // of the whole row), then step back a boundary at a time until the
            // first part fits beside its notes. In a column with nothing else, the split without notes
            // stands, its notes continuing on the next page.
            const partFits = (p: [Item, Item] | undefined) => !!p && p[0].type === 'row' && rowFits(p[0]);
            const room = limit() - page.y;
            const bare = item.split(room);
            // Try just short of the whole row only if that much could fit.
            // With no room for even one line, stepping back from the end
            // tried every line of a tall row before moving to a fresh page.
            let parts = bare ?? (item.height - 0.5 <= room ? item.split(item.height - 0.5) : undefined);
            while (parts && !partFits(parts)) {
              // One boundary earlier: a first part a little shorter than this one
              const smaller = item.split(heightOf([parts[0]]) - 0.5);
              if (!smaller || heightOf([smaller[0]]) >= heightOf([parts[0]])) { parts = undefined; break; }
              parts = smaller;
            }
            if (!parts && !hasContent()) parts = bare;
            if (parts) {
              putBack([parts[0], { type: 'break', column: true, flowed: true }, parts[1]]);
              return;
            }
          }
          if (!hasContent()) {
            // A column with nothing in it takes the item even if it overflows;
            // one whose foot a footnote fills, or that starts below a section
            // above it on the page, passes it on
            if (foot().notes.length || page.carry.length || page.top > page.section.margins.top + 0.01) {
              // Header rows shown again for this item go on with it
              while (page.placed.length && page.placed[page.placed.length - 1].repeated) page.y = page.placed.pop()!.top;
              nextColumn(true);
              putBack([item]);
            } else {
              placeContent(item);
            }
            return;
          }
          // Move the run of items kept with this one to the next column
          let start = page.placed.length;
          while (start > 0 && page.placed[start - 1].col === page.col && keeps(page.placed[start - 1].item)) start--;
          const firstContent = page.placed.findIndex(p => p.col === page.col && isContent(p));
          const moved = unplace(start > firstContent && firstContent >= 0 ? page.placed.splice(start) : []);
          nextColumn(true);
          putBack([...moved, item]);
          return;
        }
      }
    };

    model.sections.forEach((section, index) => {
      // The body is set at its first column's width; a line in a column of
      // another width is set again there
      const width = section.columns[0].width;
      const items = layout.items(section.blocks, width);
      if (index === model.sections.length - 1) pushAll(items, layout.endnoteItems(width));
      if (index === 0) newPage(section, true);
      queue = items.reverse();
      if (index > 0) queue.push({ type: 'section', section });
      while (queue.length) place(queue.pop()!);
    });
    // Footnotes still to show continue at the next columns' feet, and pages of their own
    while (page.carry.length) nextColumn(true);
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
  // Each header and footer, but one too large to lay out and draw on every
  // page (see MAX_HEADER_FOOTER_SIZE)
  const tooLarge = new Map<Block[], boolean>();
  const drawable = (blocks: Block[] | undefined) => {
    if (!blocks) return undefined;
    let large = tooLarge.get(blocks);
    if (large === undefined) {
      tooLarge.set(blocks, large = tooLargeForEachPage(blocks));
      if (large) layout.warnings.add('A header or footer is too large to draw on every page; the PDF leaves it out');
    }
    return large ? undefined : blocks;
  };
  pages.forEach(p => {
    const s = p.section;
    const pdfPage = doc.addPage([s.width, s.height]);
    const ctx: DrawCtx = { page: pdfPage, pageHeight: s.height };
    for (const { item, top, x } of p.placed) {
      if ((item.type === 'line' || item.type === 'row' || item.type === 'gap') && item.draw) item.draw(ctx, x, top);
    }
    for (const f of p.feet) {
      if (!f.notes.length) continue;
      const top = f.base - noteArea(f.notes, f);
      const sep = layout.footnoteSeparator();
      const ly = top + sep.above + sep.line / 2;
      line(ctx, f.x, ly, f.x + Math.min(144, f.width), ly, sep.line, undefined);
      const columns = f.cols ? footColumns(f.notes, f.cols.n, footColumnsHeight(f.notes, f.cols.n))! : [f.notes.flatMap(n => n.items)];
      columns.forEach((items, c) => {
        const x = f.x + c * (noteWidth(f) + (f.cols?.gap ?? 0));
        let y = top + sep.height;
        for (const it of items) {
          if ((it.type === 'line' || it.type === 'row' || it.type === 'gap') && it.draw) it.draw(ctx, x, y);
          if ('height' in it) y += it.height;
        }
      });
    }
    // A section that restarts numbering (w:pgNumType w:start) starts it again
    number = p.sectionPage === 1 && s.pageNumberStart !== undefined ? s.pageNumberStart : number + 1;
    const first = p.sectionPage === 1 && s.titlePage;
    const even = model.evenAndOddHeaders && number % 2 === 0;
    const header = drawable(first ? s.headers.first : even ? s.headers.even : s.headers.default);
    const footer = drawable(first ? s.footers.first : even ? s.footers.even : s.footers.default);
    const opts = { pageNumber: formatNumber(number, s.pageNumberFormat), decimalPageNumber: String(number), totalPages: total };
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

  // pdf-lib otherwise waits for a timer after every 50 objects it writes
  const pdf = await doc.save({ objectsPerTick: Infinity });
  return { pdf, warnings: [...fontSet.warnings, ...layout.warnings, ...layout.missingWarning()] };
}
