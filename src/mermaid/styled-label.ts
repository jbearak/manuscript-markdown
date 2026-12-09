// A flowchart label's emphasis and sizes, as Mermaid's own renderer draws
// them, and its lines laid out with each piece measured in its face and
// size.
//
// What Mermaid draws in a label (its HTML labels, the default): a markdown
// string's (`…`) **bold**, __bold__, *italic*, _italic_ and the two
// together, which it reads with marked; and in any label the HTML its
// sanitizer (DOMPurify) keeps, of which these are read: <b> and <strong>,
// <i> and <em>, <small> and <big>, <span style="…"> with font-weight,
// font-style, font-size and color, and <hr>, a rule across the label on a
// line of its own, in the color its style's border-color (or border's or
// border-top's color) gives it. A tag of another name stays text, as it was
// before these were read. A label with none of these has no spans, and is
// laid out as any other diagram's label is (text-metrics.ts's wrapLabel).

import { maxOf } from '../arrays';
import { decodeBreaksAndEntities, fontPx, parseColor, parseStyle, type FontSize } from './common';
import type { TextRun } from './scene';
import { textWidth } from './text-metrics';

/** A piece of a label's text in a style of its own; its text may hold
 *  line breaks */
export interface LabelSpan {
  text: string;
  /** Set where the label says so, else as the label's own style has it */
  bold?: boolean;
  italic?: boolean;
  size?: FontSize;
  /** Its text's color, where a span's style gives one */
  color?: string;
  /** A rule (<hr>) on a line of its own, its text empty, and its color
   *  where its style gives one */
  rule?: { color?: string };
}

/** A label as drawn: its text, and its spans where some of it is styled */
export interface StyledLabel { text: string; spans?: LabelSpan[] }

/** The tags read, by name, and the style each gives what's inside it */
const TAGS: Record<string, Omit<LabelSpan, 'text'>> = {
  b: { bold: true }, strong: { bold: true }, i: { italic: true }, em: { italic: true },
  small: { size: { scale: 1 / 1.2 } }, big: { size: { scale: 1.2 } }, span: {},
};

const TAG = /<(\/?)(b|strong|i|em|small|big|span)(\s[^<>]*)?>|<br\s*\/?>|<hr(\s[^<>]*)?\/?>/gi;

type Token =
  | { kind: 'text'; text: string }
  | { kind: 'rule'; color?: string }
  | { kind: 'open'; name: string; style: Omit<LabelSpan, 'text'> }
  | { kind: 'close'; name: string };

/** A label as written to what it shows, with its styled spans: as
 *  common.ts's decodeLabel reads it, its emphasis and tags read rather than
 *  dropped or kept as text */
export function decodeStyledLabel(raw: string): StyledLabel {
  const md = /^`([\s\S]*)`$/.exec(raw);
  const body = md ? md[1] : raw;
  const tokens: Token[] = [];
  let at = 0;
  for (const m of body.matchAll(TAG)) {
    if (m.index > at) tokens.push({ kind: 'text', text: body.slice(at, m.index) });
    at = m.index + m[0].length;
    if (/^<hr/i.test(m[0])) { tokens.push({ kind: 'rule', ...ruleColor(m[4] ?? '') }); continue; }
    if (!m[2]) { tokens.push({ kind: 'text', text: '\n' }); continue; }
    const name = m[2].toLowerCase();
    if (m[1]) { tokens.push({ kind: 'close', name }); continue; }
    const style = { ...TAGS[name] };
    // Its quotes may be Mermaid's #quot;, as a quoted label can't hold a "
    const css = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(decodeBreaksAndEntities(m[3] ?? ''));
    if (name === 'span' && css) {
      const props = parseStyle(css[1] ?? css[2]);
      if (props.bold !== undefined) style.bold = props.bold;
      if (props.italic !== undefined) style.italic = props.italic;
      if (props.fontSize) style.size = props.fontSize;
      if (props.color) style.color = props.color;
    }
    tokens.push({ kind: 'open', name, style });
  }
  if (at < body.length) tokens.push({ kind: 'text', text: body.slice(at) });
  const all = md ? emphasis(tokens) : tokens;
  // Text decoded, styles applied: an open tag's over those it's in, a
  // close tag's ending the innermost one of its name (one with none is
  // dropped, as a browser drops it)
  const spans: LabelSpan[] = [];
  const stack: Array<{ name: string; style: Omit<LabelSpan, 'text'> }> = [{ name: '', style: {} }];
  // How many of each name are open, so a close tag with none open is
  // passed over without looking through the stack
  const open = new Map<string, number>();
  for (const t of all) {
    if (t.kind === 'rule') {
      spans.push({ text: '', rule: t.color ? { color: t.color } : {} });
    } else if (t.kind === 'open') {
      const outer = stack[stack.length - 1].style;
      stack.push({ name: t.name, style: { ...outer, ...t.style, size: nestSize(outer.size, t.style.size) } });
      open.set(t.name, (open.get(t.name) ?? 0) + 1);
    } else if (t.kind === 'close') {
      if (!open.get(t.name)) continue;
      while (stack.length > 1) {
        const top = stack.pop()!;
        open.set(top.name, open.get(top.name)! - 1);
        if (top.name === t.name) break;
      }
    } else {
      let text = decodeBreaksAndEntities(t.text);
      if (md) text = text.replace(/\\n/g, '\n');
      if (!text) continue;
      const style = stack[stack.length - 1].style;
      const last = spans[spans.length - 1];
      if (last && sameStyle(last, style)) last.text += text;
      else spans.push({ text, ...clean(style) });
    }
  }
  // A rule's line is an empty one in the text, between line breaks but
  // at the label's start or end
  const text = spans.map((s, i) => s.rule ? (i ? '\n' : '') + (i < spans.length - 1 ? '\n' : '') : s.text).join('');
  return spans.some(s => s.bold !== undefined || s.italic !== undefined || s.size || s.color || s.rule) ? { text, spans } : { text };
}

/** The color an <hr>'s attributes give it: its style's border-color,
 *  border-top-color, or the color in its border or border-top */
function ruleColor(attrs: string): { color?: string } {
  const css = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(' ' + decodeBreaksAndEntities(attrs));
  let color: string | undefined;
  for (const part of (css?.[1] ?? css?.[2] ?? '').split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const key = part.slice(0, i).trim().toLowerCase(), value = part.slice(i + 1).trim();
    if (key === 'border-color' || key === 'border-top-color') color = parseColor(value) ?? color;
    else if (key === 'border' || key === 'border-top') {
      // Its color is a word of it, or rgb() and the like
      const word = value.match(/(?:rgba?|hsla?)\([^)]*\)|\S+/g)?.map(w => parseColor(w)).find(c => c && c !== 'none');
      if (word) color = word;
    }
  }
  return color && color !== 'none' ? { color } : {};
}

/** A size inside another: a share of a size in px is a size in px */
function nestSize(outer: FontSize | undefined, inner: FontSize | undefined): FontSize | undefined {
  if (!inner) return outer;
  if ('px' in inner || !outer) return inner;
  // A share of a share kept finite and above 0, so no nesting of huge and
  // tiny ones makes it NaN, which no clamp would catch
  return 'px' in outer ? { px: fontPx(inner, outer.px) } : { scale: Math.min(1e6, Math.max(1e-6, outer.scale * inner.scale)) };
}

function clean(style: Omit<LabelSpan, 'text'>): Omit<LabelSpan, 'text'> {
  const out: Omit<LabelSpan, 'text'> = {};
  if (style.bold !== undefined) out.bold = style.bold;
  if (style.italic !== undefined) out.italic = style.italic;
  if (style.size) out.size = style.size;
  if (style.color) out.color = style.color;
  return out;
}

function sameStyle(a: Omit<LabelSpan, 'text'>, b: Omit<LabelSpan, 'text'>): boolean {
  return !a.rule && a.bold === b.bold && a.italic === b.italic && a.color === b.color && JSON.stringify(a.size) === JSON.stringify(b.size);
}

/** A delimiter run of * or _ in a markdown string's text */
interface Delim { kind: 'delim'; ch: string; count: number; length: number; canOpen: boolean; canClose: boolean; opens: string[]; closes: string[] }

const PUNCT = /[\p{P}\p{S}]/u;

/** A markdown string's tokens with its emphasis read, as marked reads it
 *  (CommonMark's delimiter runs): each * or _ run that opens or closes
 *  matched with the nearest before it of its kind, two of each a strong
 *  (bold) and one an em (italic); a backslash before punctuation keeps it
 *  as text. Tags are passed over, the text either side of one read as one */
function emphasis(tokens: Token[]): Token[] {
  type Item = Token | Delim;
  const items: Item[] = [];
  // The text around each delimiter run, tags passed over
  const flat = tokens.map(t => t.kind === 'text' ? t.text : '').join('');
  let offset = 0;
  for (const t of tokens) {
    if (t.kind !== 'text') { items.push(t); continue; }
    const s = t.text;
    let i = 0, text = '';
    const flush = () => { if (text) items.push({ kind: 'text', text }); text = ''; };
    while (i < s.length) {
      const c = s[i];
      // \n is a line break (decodeStyledLabel reads it); \* is a *
      if (c === '\\' && i + 1 < s.length && s[i + 1] !== 'n' && /[!-/:-@[-`{-~]/.test(s[i + 1])) { text += s[i + 1]; i += 2; continue; }
      if (c !== '*' && c !== '_') { text += c; i++; continue; }
      let j = i;
      while (j < s.length && s[j] === c) j++;
      // Its neighbours as whole characters, an emoji not half of one
      const at = offset + i, low = flat.charCodeAt(at - 1);
      const before = at === 0 ? ' ' : low >= 0xdc00 && low <= 0xdfff && at >= 2 ? flat.slice(at - 2, at) : flat[at - 1];
      const after = offset + j >= flat.length ? ' ' : String.fromCodePoint(flat.codePointAt(offset + j)!);
      const spaceBefore = /\s/.test(before), spaceAfter = /\s/.test(after);
      const left = !spaceAfter && (!PUNCT.test(after) || spaceBefore || PUNCT.test(before));
      const right = !spaceBefore && (!PUNCT.test(before) || spaceAfter || PUNCT.test(after));
      flush();
      items.push({
        kind: 'delim', ch: c, count: j - i, length: j - i, opens: [], closes: [],
        canOpen: c === '*' ? left : left && (!right || PUNCT.test(before)),
        canClose: c === '*' ? right : right && (!left || PUNCT.test(after)),
      });
      i = j;
    }
    flush();
    offset += s.length;
  }
  // Runs that may open, in order, as CommonMark keeps them: a closer
  // matches the nearest of its kind, and those between it and its opener
  // are text after. Below each kind's floor none of that kind is left, so
  // a label of many runs is read in time near its length
  const openers: Delim[] = [];
  // CommonMark's rule of three: where either run may both open and
  // close, their lengths may not sum to a multiple of 3 unless both are
  // multiples of 3 (so *foo**bar stays as written). The floor is kept by what a
  // closer may match: its kind, whether it may open, its length mod 3
  const floor = new Map<string, number>();
  const matches = (o: Delim, c: Delim) => o.ch === c.ch
    && !((o.canClose || c.canOpen) && (o.length + c.length) % 3 === 0 && !(o.length % 3 === 0 && c.length % 3 === 0));
  for (const it of items) {
    if (it.kind !== 'delim') continue;
    if (it.canClose) {
      const key = it.ch + Number(it.canOpen) + it.length % 3;
      while (it.count > 0) {
        const bottom = floor.get(key) ?? 0;
        let j = openers.length - 1;
        while (j >= bottom && !matches(openers[j], it)) j--;
        if (j < bottom) { floor.set(key, openers.length); break; }
        const opener = openers[j];
        const n = opener.count >= 2 && it.count >= 2 ? 2 : 1;
        const name = n === 2 ? '\0strong' : '\0em';
        opener.count -= n; it.count -= n;
        opener.opens.push(name); it.closes.push(name);
        openers.length = opener.count ? j + 1 : j;
        for (const [k, v] of floor) floor.set(k, Math.min(v, openers.length));
      }
    }
    if (it.canOpen && it.count > 0) openers.push(it);
  }
  const out: Token[] = [];
  for (const it of items) {
    if (it.kind !== 'delim') { out.push(it); continue; }
    for (const name of it.closes) out.push({ kind: 'close', name });
    // What's left of a run: outside its opens, inside its closes
    if (it.count) out.push({ kind: 'text', text: it.ch.repeat(it.count) });
    for (const name of [...it.opens].reverse()) out.push({ kind: 'open', name, style: name === '\0strong' ? { bold: true } : { italic: true } });
  }
  return out;
}

/** A label's own style: its size in px and line height, bold, italic */
export interface BaseStyle { size: number; lineHeight: number; bold: boolean; italic: boolean }

/** A label's lines laid out: each one's runs, and its size; the lines
 *  that are rules (<hr>), empty, by index, and their colors where given */
export interface StyledLines { lines: string[]; runs: TextRun[][]; width: number; height: number; rules?: Map<number, string | undefined> }

/** A word of a line: its runs, its width, and the width of the space
 *  before it (in the style of that space) */
interface Word { runs: TextRun[]; width: number; space: number; spaceRun?: TextRun }

/** `spans` broken into lines as wrapLabel breaks a label (its own lines
 *  kept up to half again `maxWidth` where it has line breaks, a longer one
 *  wrapped as evenly as it can be; with `ownLines` false, each wrapped at
 *  `maxWidth` as wrapText wraps it), each piece measured in its face and
 *  size. A line is as tall as `base`'s line height, or taller in
 *  proportion where it has larger text */
export function layoutSpans(spans: readonly LabelSpan[], base: BaseStyle, maxWidth: number, ownLines = true): StyledLines {
  const hasBreaks = spans.some(s => s.text.includes('\n') || s.rule);
  // Source lines, each its runs; a rule on a line of its own, ending the
  // line it follows where that has text
  const source: TextRun[][] = [[]];
  const ruleLines = new Map<TextRun[], string | undefined>();
  for (const s of spans) {
    if (s.rule) {
      if (source[source.length - 1].length) source.push([]);
      ruleLines.set(source[source.length - 1], s.rule.color);
      source.push([]);
      continue;
    }
    const r: TextRun = { text: s.text, bold: s.bold ?? base.bold, italic: s.italic ?? base.italic, size: fontPx(s.size, base.size), ...(s.color ? { color: s.color } : {}) };
    r.text.split('\n').forEach((piece, i) => {
      if (i > 0) source.push([]);
      if (piece) source[source.length - 1].push({ ...r, text: piece });
    });
  }
  // No empty line after a rule that ends the label
  if (source.length > 1 && !source[source.length - 1].length && ruleLines.has(source[source.length - 2])) source.pop();
  const out: TextRun[][] = [];
  const rules = new Map<number, string | undefined>();
  for (const line of source) {
    if (ruleLines.has(line)) rules.set(out.length, ruleLines.get(line));
    const words = wordsOf(line);
    if (!words.length) { out.push([]); continue; }
    const width = lineWidth(words, 0, words.length);
    let breaks: number[];
    if (hasBreaks && ownLines) {
      if (width <= maxWidth * 1.5) breaks = [];
      else {
        breaks = greedy(words, maxWidth);
        if (breaks.length) {
          // The narrowest width that breaks it into no more lines, found by
          // halves, then the lines as even as they can be at it
          let lo = maxOf(words.map(w => w.width)), hi = Math.max(lo, maxWidth);
          for (let i = 0; i < 16 && hi - lo > 0.5; i++) {
            const mid = (lo + hi) / 2;
            if (greedy(words, mid).length <= breaks.length) hi = mid; else lo = mid;
          }
          breaks = even(words, breaks.length + 1, hi) ?? breaks;
        }
      }
    } else breaks = greedy(words, maxWidth);
    const starts = [0, ...breaks, words.length];
    for (let k = 0; k + 1 < starts.length; k++) out.push(joinWords(words.slice(starts[k], starts[k + 1])));
  }
  const heights = out.map(l => base.lineHeight * maxOf(l.map(r => r.size), base.size) / base.size);
  return {
    lines: out.map(l => l.map(r => r.text).join('')),
    runs: out,
    width: maxOf(out.map(l => l.reduce((t, r) => t + textWidth(r.text, r.size, r.bold, r.italic), 0)), 0),
    height: heights.reduce((t, h) => t + h, 0),
    ...(rules.size ? { rules } : {}),
  };
}

/** A line's words, split at plain spaces as wrapText splits them; a word
 *  may run over several runs */
function wordsOf(line: readonly TextRun[]): Word[] {
  const words: Word[] = [];
  let current: Word | undefined, space: TextRun | undefined;
  for (const r of line) {
    for (const part of r.text.split(/( +)/)) {
      if (!part) continue;
      if (part[0] === ' ') { current = undefined; space ??= { ...r, text: ' ' }; continue; }
      if (!current) {
        current = { runs: [], width: 0, space: space && words.length ? textWidth(' ', space.size, space.bold, space.italic) : 0, spaceRun: words.length ? space : undefined };
        words.push(current);
        space = undefined;
      }
      current.runs.push({ ...r, text: part });
      current.width += textWidth(part, r.size, r.bold, r.italic);
    }
  }
  return words;
}

function lineWidth(words: readonly Word[], from: number, to: number): number {
  let w = 0;
  for (let i = from; i < to; i++) w += words[i].width + (i > from ? words[i].space : 0);
  return w;
}

/** Where lines start (but the first), each filled with words to `maxWidth` */
function greedy(words: readonly Word[], maxWidth: number): number[] {
  const breaks: number[] = [];
  let w = words[0].width;
  for (let i = 1; i < words.length; i++) {
    const next = w + words[i].space + words[i].width;
    if (next <= maxWidth) w = next;
    else { breaks.push(i); w = words[i].width; }
  }
  return breaks;
}

/** Where lines start (but the first), `count` lines no wider than `width`
 *  as even as they can be (see text-metrics.ts's evenLines) */
function even(words: readonly Word[], count: number, width: number): number[] | undefined {
  const n = words.length;
  if (n > 64) return undefined;
  const best: Array<Array<{ cost: number; from: number }>> = [[{ cost: 0, from: 0 }]];
  for (let k = 1; k <= count; k++) {
    const row: Array<{ cost: number; from: number }> = [];
    for (let j = 0; j <= n; j++) {
      row.push({ cost: Infinity, from: 0 });
      for (let i = k - 1; i < j; i++) {
        const before = best[k - 1][i]?.cost ?? Infinity;
        if (before === Infinity) continue;
        const w = lineWidth(words, i, j);
        if (w > width) continue;
        const cost = before + (width - w) ** 2;
        if (cost < row[j].cost) row[j] = { cost, from: i };
      }
    }
    best.push(row);
  }
  if (best[count][n].cost === Infinity) return undefined;
  const starts: number[] = [];
  for (let k = count, j = n; k > 1; k--) { j = best[k][j].from; starts.unshift(j); }
  return starts;
}

/** Words as one line's runs, a space between each two, runs of one style
 *  joined */
function joinWords(words: readonly Word[]): TextRun[] {
  const out: TextRun[] = [];
  const push = (r: TextRun) => {
    const last = out[out.length - 1];
    if (last && last.bold === r.bold && last.italic === r.italic && last.size === r.size && last.color === r.color) last.text += r.text;
    else out.push({ ...r });
  };
  words.forEach((w, i) => {
    if (i > 0) push(w.spaceRun ?? { ...w.runs[0], text: ' ' });
    w.runs.forEach(push);
  });
  return out;
}
