// A sequence diagram laid out and drawn as a scene: participants left to
// right, each with its lifeline, top and bottom; then each event in order
// down the page: a message as an arrow between lifelines (or a loop back to
// its own), a note, an activation's bar, a block's frame with its sections.
// Participants are spaced as close as their boxes allow, and wider where a
// message's text or a note between them needs the room.
//
// A participant is a box (participant, collections, queue) or a symbol over
// its name (actor, boundary, control, entity, database), each symbol as
// tall as the actor's figure. One a message creates has its top box at that
// message's row, centered on its line, and its lifeline from there; one a
// message destroys has its bottom box there, its lifeline ending at it, as
// Mermaid draws them (mirrorActors). Such a message stops short of the box.

import { maxOf, pushAll } from '../arrays';
import { num, type Paint, type Scene, type Shape } from './scene';
import type { MessageHead, ParticipantKind, SequenceChart } from './sequence-parse';
import { linesWidth, wrapText } from './text-metrics';
import { THEME } from './theme';

const S = THEME.sequence;

/** Participants drawn as a symbol over their name, not a box */
const SYMBOLS: ReadonlySet<ParticipantKind> = new Set(['actor', 'boundary', 'control', 'entity', 'database']);

/** Lines of text and their size */
interface Block { lines: string[]; w: number; h: number }

function textBlock(text: string, size: number, lineHeight: number, wrap?: number, bold = false): Block {
  const lines = text === '' ? [] : wrap ? wrapText(text, size, wrap, bold) : text.split('\n');
  return { lines, w: linesWidth(lines, size, bold), h: lines.length * lineHeight };
}

/** A frame of a block on the page as laid out: its edges, as far as its
 *  contents reach, and its sections' lines */
interface Frame {
  kind: string;
  text: string;
  fill?: string;
  top: number;
  /** The order it starts in, and its label's height */
  order: number;
  head: number;
  sections: Array<{ y: number; text: string; h: number }>;
  minX: number;
  maxX: number;
}

export function renderSequence(chart: SequenceChart): Scene {
  const ids = [...chart.participants.keys()];
  const index = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const labels = ids.map(id => textBlock(chart.participants.get(id)!.label, S.fontSize, S.lineHeight));
  const kinds = ids.map(id => chart.participants.get(id)!.kind);
  const widths = labels.map(l => Math.max(S.actorMinWidth, l.w + 2 * S.actorPadX));
  const boxHeight = maxOf(labels.map(l => l.h), S.lineHeight) + 2 * S.actorPadY;
  // Room for a collections box's copy, a queue's ends, a boundary's bar
  kinds.forEach((kind, p) => {
    if (kind === 'collections') widths[p] += S.stackOffset;
    else if (kind === 'queue') widths[p] += 2 * queueEnd(boxHeight);
    else if (kind === 'boundary') widths[p] = Math.max(widths[p], 5 * S.figureHeight / 2);
  });
  const hasSymbol = kinds.some(kind => SYMBOLS.has(kind));
  const rowHeight = Math.max(boxHeight, hasSymbol ? S.figureHeight + S.figureGap + maxOf(labels.map(l => l.h), 0) : 0);
  const half = S.activationWidth / 2;
  /** How far from its lifeline, on `side`, a message to a participant's
   *  box at its row stops: its box's or symbol's edge on the message's line,
   *  through the row's middle, and a gap */
  const boxEdge = (p: number, side: -1 | 1): number => symbolReach(kinds[p], side, widths[p], rowHeight / 2, labels[p]) + S.createGap;
  /** The top and bottom of a participant's box or symbol and name, as
   *  drawn in the row at `top`: where a lifeline made or ended partway
   *  meets it */
  /** How far from its lifeline, on `side`, a message's text of height `th`
   *  keeps from a participant's box at its row: the box's or symbol's
   *  widest reach across the text's height, as a boundary's bar reaches
   *  past its circle above the message's line, and a gap */
  const textEdge = (p: number, side: -1 | 1, th: number): number => {
    if (!th) return boxEdge(p, side);
    // The text's top and bottom below the box's top, as the message's row
    // puts them: the line through the box's middle, the text over it
    const top = Math.min(rowHeight / 2 - th - S.labelGap, 0);
    let most = 0;
    for (let dy = top; dy < top + th + 1; dy++) most = Math.max(most, symbolReach(kinds[p], side, widths[p], Math.min(dy, top + th), labels[p]));
    return Math.max(most + S.createGap, boxEdge(p, side));
  };
  const drawnTop = (p: number, top: number): number => SYMBOLS.has(kinds[p]) ? top : top + (rowHeight - boxHeight) / 2;
  const drawnBottom = (p: number, top: number): number => SYMBOLS.has(kinds[p]) ? top + S.figureHeight + S.figureGap + labels[p].h : top + (rowHeight + boxHeight) / 2;

  // Each event's text, measured once
  const texts = chart.events.map(e => e.kind === 'message' ? textBlock(e.text, S.messageFontSize, S.messageLineHeight)
    : e.kind === 'note' ? textBlock(e.text, S.noteFontSize, S.noteLineHeight, S.noteWrap)
      : e.kind === 'start' || e.kind === 'section' ? textBlock(e.text, S.blockFontSize, S.blockLineHeight) : undefined);
  const noteWidth = (b: Block) => Math.max(S.noteMinWidth, b.w + 2 * S.notePadX);

  // Each message's activation depths, as the drawing below reads them: its
  // sender's as it leaves, its receiver's as it arrives
  const depths: Array<[number, number] | undefined> = [];
  {
    const depth = ids.map(() => 0);
    chart.events.forEach((e, k) => {
      if (e.kind === 'activate') depth[index.get(e.actor)!]++;
      else if (e.kind === 'deactivate') depth[index.get(e.actor)!] = Math.max(0, depth[index.get(e.actor)!] - 1);
      else if (e.kind === 'message') {
        const a = index.get(e.from)!, b = index.get(e.to)!;
        const sender = depth[a];
        if (e.activate) depth[b]++;
        depths[k] = [sender, depth[b]];
        if (e.deactivate) depth[a] = Math.max(0, depth[a] - 1);
      }
    });
  }
  /** How far right of a lifeline's bar's edge an inner bar's is */
  const inset = (depth: number): number => Math.max(0, depth - 1) * S.activationOffset;

  // Spacing: the least distance between each two lifelines, i < j
  const need = new Map<number, Map<number, number>>();
  const require = (i: number, j: number, d: number): void => {
    if (i > j) [i, j] = [j, i];
    let row = need.get(j);
    if (!row) need.set(j, row = new Map());
    row.set(i, Math.max(row.get(i) ?? 0, d));
  };
  let extraLeft = 0, extraRight = 0;
  // A box's title as wide as it is: room past a box of one participant on
  // each side, or between the first and last of its participants
  const boxTitles = chart.boxes.map(b => textBlock(b.title, S.boxFontSize, S.boxLineHeight));
  const titleRoom: number[] = ids.map(() => 0);
  chart.boxes.forEach((box, k) => {
    const members = box.members.map(id => index.get(id)!);
    if (members.length === 1) titleRoom[members[0]] = Math.max(0, boxTitles[k].w - widths[members[0]]) / 2;
    else if (members.length > 1) require(members[0], members[members.length - 1], boxTitles[k].w - (widths[members[0]] + widths[members[members.length - 1]]) / 2);
  });
  for (let i = 0; i + 1 < n; i++) {
    const a = chart.participants.get(ids[i])!.box, b = chart.participants.get(ids[i + 1])!.box;
    require(i, i + 1, (widths[i] + widths[i + 1]) / 2 + S.actorGap + (a !== b ? (a !== undefined ? S.boxPad : 0) + (b !== undefined ? S.boxPad : 0) : 0) + titleRoom[i] + titleRoom[i + 1]);
  }
  chart.events.forEach((e, k) => {
    const t = texts[k];
    if (e.kind === 'message') {
      const a = index.get(e.from)!, b = index.get(e.to)!;
      const numbered = e.number !== undefined ? 2 * badgeRadius(e.number) + (e.both || e.reverse ? S.arrowLength : 0) : 0;
      const [from, to] = depths[k]!;
      // The left one's inner bars take room from the text between them, and
      // a box it creates or destroys from its end
      const dir = b > a ? 1 : -1;
      const boxes = (e.destroysFrom ? textEdge(a, dir, t!.h) - half : 0) + (e.creates || e.destroysTo ? textEdge(b, -dir as -1 | 1, t!.h) - half : 0);
      if (a !== b) require(a, b, t!.w + 2 * S.labelPadX + 2 * half + numbered + inset(a < b ? from : to) + boxes);
      else {
        // A two-way one's number left of its head, or of its () dot
        const badge = e.number !== undefined && (e.both || e.reverse || e.centralFrom) ? badgeRadius(e.number) + S.badgeGap + (e.centralFrom ? 2 * S.centralRadius : 0) : 0;
        const reach = half + inset(Math.max(from, to)) + badge + Math.max(S.selfLoopWidth, S.labelGap + t!.w) + S.labelPadX;
        if (a + 1 < n) require(a, a + 1, reach);
        else extraRight = Math.max(extraRight, reach);
      }
    } else if (e.kind === 'note') {
      const w = noteWidth(t!);
      const [a, b] = e.actors.map(id => index.get(id)!);
      if (e.placement === 'right') {
        if (a + 1 < n) require(a, a + 1, half + S.noteGap + w + S.noteGap + half);
        else extraRight = Math.max(extraRight, half + S.noteGap + w);
      } else if (e.placement === 'left') {
        if (a > 0) require(a - 1, a, half + S.noteGap + w + S.noteGap + half);
        else extraLeft = Math.max(extraLeft, half + S.noteGap + w);
      } else if (b !== undefined && b !== a) {
        require(a, b, w - 2 * S.noteOverhang);
      } else {
        if (a > 0) require(a - 1, a, w / 2 + S.noteGap + half);
        else extraLeft = Math.max(extraLeft, w / 2);
        if (a + 1 < n) require(a, a + 1, w / 2 + S.noteGap + half);
        else extraRight = Math.max(extraRight, w / 2);
      }
    }
  });
  // Each lifeline as far left as the ones before it allow
  const xs: number[] = [];
  for (let j = 0; j < n; j++) {
    let x = 0;
    for (const [i, d] of need.get(j) ?? []) x = Math.max(x, xs[i] + d);
    xs.push(x);
  }

  const shapes = {
    back: [] as Shape[], lifelines: [] as Shape[], frames: [] as Shape[], bars: [] as Shape[], messages: [] as Shape[], notes: [] as Shape[], actors: [] as Shape[],
  };
  const text = (out: Shape[], x: number, y: number, lines: string[], size: number, lineHeight: number, color: string, anchor: 'start' | 'middle' | 'end' = 'middle', bold = false): void => {
    if (lines.length) out.push({ kind: 'text', x, y, lines, size, lineHeight, color, anchor, bold });
  };

  // The title, then the boxes' titles, then the participants
  const titleBlock = chart.title ? textBlock(chart.title, S.titleFontSize, S.titleLineHeight, undefined, true) : undefined;
  const boxTitleHeight = maxOf(boxTitles.map(b => b.h), 0);
  let y = titleBlock ? titleBlock.h + S.titleGap : 0;
  if (chart.boxes.length) y += S.boxPad + (boxTitleHeight ? boxTitleHeight + S.boxTitleGap : 0);
  const actorTop = y;
  const lifelineTop = actorTop + rowHeight;
  y = lifelineTop + S.rowGap;

  // Activations: each participant's open ones, by the y they start at
  const open: number[][] = ids.map(() => []);
  const edge = (p: number, side: -1 | 1): number => {
    const depth = open[p].length;
    return depth === 0 ? xs[p] : xs[p] + side * half + (depth - 1) * S.activationOffset;
  };
  // Bars by their depth, so an inner one is drawn over the one it's in
  const bars: Array<{ depth: number; shape: Shape }> = [];
  const closeBar = (p: number, at: number): void => {
    const start = open[p].pop();
    if (start === undefined) return;
    const depth = open[p].length;
    const x = xs[p] - half + depth * S.activationOffset;
    bars.push({ depth, shape: { kind: 'rect', x, y: start, w: S.activationWidth, h: Math.max(at - start, 4), paint: { fill: S.activationFill, stroke: S.activationStroke, strokeWidth: S.activationStrokeWidth } } });
  };
  // Rect blocks' grounds in the order they start, so an inner one is drawn
  // over the one it's in
  const grounds: Array<{ order: number; shape: Shape }> = [];
  let started = 0;
  let lastY = y;
  // The top of a created participant's box, and of a destroyed one's
  // bottom box, where a message puts them
  const topAt: Array<number | undefined> = ids.map(() => undefined);
  const endAt: Array<number | undefined> = ids.map(() => undefined);

  const frames: Frame[] = [];
  // What's behind text at x: the innermost rect block's color, or its
  // box's, or the page
  // Each box's edges: around its participants, as wide as its title
  const boxSpans = chart.boxes.map((box, k) => {
    const members = box.members.map(id => index.get(id)!);
    if (!members.length) return undefined;
    let lo = minOf(members.map(p => xs[p] - widths[p] / 2)) - S.boxPad, hi = maxOf(members.map(p => xs[p] + widths[p] / 2)) + S.boxPad;
    const short = boxTitles[k].w + 2 * S.boxPad - (hi - lo);
    if (short > 0) {
      lo -= short / 2;
      hi += short / 2;
    }
    return { fill: box.fill, lo, hi };
  });
  const groundAt = (x: number): string => {
    for (let k = frames.length - 1; k >= 0; k--) if (frames[k].kind === 'rect' && frames[k].fill !== 'none') return frames[k].fill ?? S.rectFill;
    for (const span of boxSpans) if (span && span.fill && x >= span.lo && x <= span.hi) return span.fill;
    return THEME.background;
  };
  // Text over a patch of what's behind it, so no lifeline runs through it
  const patched = (out: Shape[], x: number, y: number, b: Block, size: number, lineHeight: number, color: string): void => {
    if (!b.lines.length) return;
    out.push({ kind: 'rect', x: x - b.w / 2 - 2, y: y - b.h / 2, w: b.w + 4, h: b.h, paint: { fill: groundAt(x) } });
    text(out, x, y, b.lines, size, lineHeight, color);
  };
  const reach = (lo: number, hi: number): void => {
    for (const f of frames) {
      f.minX = Math.min(f.minX, lo);
      f.maxX = Math.max(f.maxX, hi);
    }
  };

  chart.events.forEach((e, k) => {
    const t = texts[k];
    switch (e.kind) {
      case 'message': {
        const a = index.get(e.from)!, b = index.get(e.to)!;
        const paint: Paint = { stroke: S.messageColor, strokeWidth: S.messageWidth, dash: e.line === 'dotted' ? S.dottedDash : undefined };
        // A box it creates or destroys, centered on its line: no higher
        // than the row it's in
        const boxed = e.creates || e.destroysFrom || e.destroysTo;
        if (a === b && e.creates) {
          // A self message that creates: the box over its loop
          topAt[a] = y;
          y += rowHeight + S.rowGap;
        }
        let arrowY = y + t!.h + (t!.h ? S.labelGap : 0);
        if (boxed && a !== b) arrowY = Math.max(arrowY, y + rowHeight / 2);
        if (a === b) {
          // It leaves its bar, and comes back to the one it activates,
          // which starts there
          const x0 = edge(a, 1), y1 = arrowY + S.selfLoopHeight;
          if (e.activate) open[b].push(y1);
          // A head at its start, and a number: the number on the bar's edge,
          // the head right of it, as Mermaid has it. A () dot at its start
          // on the lifeline, or past the number, the loop leaving the dot's
          // edge; one at its end on the lifeline, the loop back to its edge
          const startHead = e.both || e.reverse;
          const dotFrom = e.number !== undefined ? x0 + badgeRadius(e.number) + S.badgeGap + S.centralRadius : xs[a];
          const xStart = e.centralFrom ? dotFrom + S.centralRadius : x0 + (startHead && e.number !== undefined ? badgeRadius(e.number) + S.badgeGap : 0);
          const xBack = e.centralTo ? xs[a] + S.centralRadius : edge(a, 1), x1 = Math.max(xStart, xBack) + S.selfLoopWidth;
          text(shapes.messages, Math.max(xStart, xs[a] + half) + S.labelGap, y + t!.h / 2, t!.lines, S.messageFontSize, S.messageLineHeight, S.textColor, 'start');
          shapes.messages.push({ kind: 'path', d: 'M' + num(xStart) + ' ' + num(arrowY) + ' C' + num(x1) + ' ' + num(arrowY) + ' ' + num(x1) + ' ' + num(y1) + ' ' + num(xBack + (e.reverse ? 0 : headRoom(e.head))) + ' ' + num(y1), paint });
          if (!e.reverse) pushHead(shapes.messages, e.head, xBack, y1, -1, 1);
          if (startHead) pushHead(shapes.messages, e.head, xStart, arrowY, -1, 1);
          if (e.number !== undefined) pushNumber(shapes.messages, e.number, x0, arrowY);
          if (e.centralFrom) pushDot(shapes.messages, dotFrom, arrowY);
          if (e.centralTo) pushDot(shapes.messages, xs[a], y1);
          reach(xs[a] - half, Math.max(x1, Math.max(xStart, xs[a] + half) + S.labelGap + t!.w));
          // Where it comes back, which a deactivate after it ends a bar at
          lastY = y1;
          y = y1 + S.rowGap;
          // Its bar ends where it comes back
          if (e.deactivate) closeBar(a, y1);
          if (e.destroysFrom || e.destroysTo) {
            // A self message that destroys: the box under its loop
            endAt[a] = y;
            while (open[a].length) closeBar(a, drawnTop(a, y));
            y += rowHeight + S.rowGap;
          }
        } else {
          const dir = b > a ? 1 : -1;
          if (e.creates) topAt[b] = arrowY - rowHeight / 2;
          if (e.activate) open[b].push(e.creates ? drawnBottom(b, topAt[b]!) : arrowY);
          // A dot at the sender past its number, where it has one, as
          // Mermaid moves it
          const fromDot = xs[a] + (e.number !== undefined ? dir * (badgeRadius(e.number) + S.centralRadius + S.badgeGap) : 0);
          // From and to the lifeline's bar, or its dot, or the edge of a box
          // made or ended here, which has no lifeline at this row for a dot
          const dotFrom = e.centralFrom && !e.destroysFrom, dotTo = e.centralTo && !e.creates && !e.destroysTo;
          const from = e.destroysFrom ? xs[a] + dir * boxEdge(a, dir) : dotFrom ? fromDot + dir * S.centralRadius : edge(a, dir as 1 | -1);
          const to = e.creates || e.destroysTo ? xs[b] - dir * boxEdge(b, -dir as -1 | 1) : dotTo ? xs[b] - dir * S.centralRadius : edge(b, (-dir) as 1 | -1);
          // Its text between them, kept from a box made or ended here
          const textFrom = e.destroysFrom ? xs[a] + dir * textEdge(a, dir, t!.h) : from;
          const textTo = e.creates || e.destroysTo ? xs[b] - dir * textEdge(b, -dir as -1 | 1, t!.h) : to;
          patched(shapes.messages, (textFrom + textTo) / 2, y + t!.h / 2, t!, S.messageFontSize, S.messageLineHeight, S.textColor);
          // The head at the receiver, or at the sender for a reverse one
          const startHead = e.both || e.reverse, endHead = !e.reverse;
          shapes.messages.push({ kind: 'line', x1: from + (startHead ? dir * headRoom(e.head) : 0), y1: arrowY, x2: to - (endHead ? dir * headRoom(e.head) : 0), y2: arrowY, paint });
          if (endHead) pushHead(shapes.messages, e.head, to, arrowY, dir, dir);
          if (startHead) pushHead(shapes.messages, e.head, from, arrowY, -dir, dir);
          if (dotFrom) pushDot(shapes.messages, fromDot, arrowY);
          if (dotTo) pushDot(shapes.messages, xs[b], arrowY);
          // Past the sender's head where it has one; on its lifeline, before
          // its dot
          if (e.number !== undefined) pushNumber(shapes.messages, e.number, dotFrom ? xs[a] : from + (startHead ? dir * (S.arrowLength + badgeRadius(e.number)) : 0), arrowY);
          reach(Math.min(from, to, (textFrom + textTo - t!.w) / 2), Math.max(from, to, (textFrom + textTo + t!.w) / 2));
          lastY = arrowY;
          y = arrowY + S.rowGap;
          if (e.deactivate) closeBar(a, arrowY);
          if (boxed) {
            for (const p of [e.creates || e.destroysTo ? b : -1, e.destroysFrom ? a : -1]) if (p >= 0) reach(xs[p] - widths[p] / 2, xs[p] + widths[p] / 2);
            for (const p of [e.destroysTo ? b : -1, e.destroysFrom ? a : -1]) {
              if (p < 0) continue;
              endAt[p] = arrowY - rowHeight / 2;
              while (open[p].length) closeBar(p, drawnTop(p, endAt[p]!));
            }
            y = arrowY + rowHeight / 2 + S.rowGap;
          }
        }
        break;
      }
      case 'note': {
        const w = noteWidth(t!), h = t!.h + 2 * S.notePadY;
        const [a, b] = e.actors.map(id => index.get(id)!);
        let left: number;
        if (e.placement === 'right') left = edge(a, 1) + (open[a].length ? 0 : half) + S.noteGap;
        else if (e.placement === 'left') left = edge(a, -1) - (open[a].length ? 0 : half) - S.noteGap - w;
        else if (b !== undefined && b !== a) {
          const lo = Math.min(xs[a], xs[b]) - S.noteOverhang, hi = Math.max(xs[a], xs[b]) + S.noteOverhang;
          left = Math.min(lo, (lo + hi - w) / 2);
          const width = Math.max(hi - lo, w);
          shapes.notes.push({ kind: 'rect', x: left, y, w: width, h, r: S.noteRadius, paint: { fill: S.noteFill, stroke: S.noteStroke, strokeWidth: S.noteStrokeWidth } });
          text(shapes.notes, left + width / 2, y + h / 2, t!.lines, S.noteFontSize, S.noteLineHeight, S.noteColor);
          reach(left, left + width);
          y += h + S.rowGap;
          lastY = y;
          break;
        } else left = xs[a] - w / 2;
        shapes.notes.push({ kind: 'rect', x: left, y, w, h, r: S.noteRadius, paint: { fill: S.noteFill, stroke: S.noteStroke, strokeWidth: S.noteStrokeWidth } });
        text(shapes.notes, left + w / 2, y + h / 2, t!.lines, S.noteFontSize, S.noteLineHeight, S.noteColor);
        reach(left, left + w);
        y += h + S.rowGap;
        lastY = y;
        break;
      }
      case 'activate':
        open[index.get(e.actor)!].push(lastY);
        break;
      case 'deactivate':
        closeBar(index.get(e.actor)!, lastY);
        break;
      case 'start': {
        frames.push({ kind: e.block, text: e.text, fill: e.fill, top: y, order: started++, head: Math.max(S.tabHeight, t!.h), sections: [], minX: Infinity, maxX: -Infinity });
        y += e.block === 'rect' ? S.rectPad : frames[frames.length - 1].head + S.blockGap;
        break;
      }
      case 'section': {
        const f = frames[frames.length - 1];
        f.sections.push({ y, text: e.text, h: Math.max(t!.h, S.blockLineHeight) });
        y += f.sections[f.sections.length - 1].h + S.blockGap;
        break;
      }
      case 'end': {
        const f = frames.pop()!;
        const bottom = y - S.rowGap + S.blockPadBottom;
        // A block with nothing in it spans the participants
        if (!Number.isFinite(f.minX)) {
          f.minX = xs[0] - half;
          f.maxX = xs[n - 1] + half;
        }
        const left = f.minX - S.blockPad;
        let right = f.maxX + S.blockPad;
        if (f.kind === 'rect') {
          // A transparent one ('none') has none
          if (f.fill !== 'none') grounds.push({ order: f.order, shape: { kind: 'rect', x: left, y: f.top, w: right - left, h: bottom - f.top, paint: { fill: f.fill ?? S.rectFill } } });
        } else {
          const tab = textBlock(f.kind, S.blockFontSize, S.blockLineHeight, undefined, true);
          const tabW = tab.w + 2 * S.tabPadX;
          const cond = f.text ? textBlock('[' + f.text + ']', S.blockFontSize, S.blockLineHeight) : undefined;
          right = Math.max(right, left + tabW + (cond ? S.tabPadX + cond.w + S.tabPadX : 0));
          for (const s of f.sections) if (s.text) right = Math.max(right, left + textBlockWidth('[' + s.text + ']') + 2 * S.tabPadX);
          const frame: Paint = { fill: 'none', stroke: S.blockStroke, strokeWidth: S.blockStrokeWidth };
          shapes.frames.push({ kind: 'rect', x: left, y: f.top, w: right - left, h: bottom - f.top, paint: frame });
          const th = Math.max(S.tabHeight, tab.h);
          shapes.frames.push({
            kind: 'polygon',
            points: [[left, f.top], [left + tabW, f.top], [left + tabW, f.top + th - S.tabCut], [left + tabW - S.tabCut, f.top + th], [left, f.top + th]],
            paint: { fill: S.tabFill, stroke: S.blockStroke, strokeWidth: S.blockStrokeWidth },
          });
          text(shapes.frames, left + S.tabPadX, f.top + th / 2, tab.lines, S.blockFontSize, S.blockLineHeight, S.blockTextColor, 'start', true);
          if (cond) text(shapes.frames, left + tabW + S.tabPadX, f.top + f.head / 2, cond.lines, S.blockFontSize, S.blockLineHeight, S.blockTextColor, 'start');
          for (const s of f.sections) {
            shapes.frames.push({ kind: 'line', x1: left, y1: s.y, x2: right, y2: s.y, paint: { ...frame, dash: S.sectionDash } });
            // Over the bars, as the messages are
            if (s.text) patched(shapes.messages, (left + right) / 2, s.y + S.blockGap / 2 + s.h / 2, textBlock('[' + s.text + ']', S.blockFontSize, S.blockLineHeight), S.blockFontSize, S.blockLineHeight, S.blockTextColor);
          }
        }
        // The frame around it reaches past it
        for (const outer of frames) {
          outer.minX = Math.min(outer.minX, left);
          outer.maxX = Math.max(outer.maxX, right);
        }
        y = bottom + S.rowGap;
        break;
      }
    }
  });

  // Bars still open end at the last event
  const lifelineBottom = y;
  for (let p = 0; p < n; p++) while (open[p].length) closeBar(p, Math.max(lastY + S.rowGap / 2, open[p][open[p].length - 1] + 4));

  // Lifelines, and the participants at their top and bottom
  for (let p = 0; p < n; p++) {
    const top = topAt[p], end = endAt[p] ?? lifelineBottom;
    // From and to its box as drawn, where a message made or ended it
    const y1 = top === undefined ? lifelineTop : drawnBottom(p, top), y2 = endAt[p] === undefined ? lifelineBottom : drawnTop(p, end);
    shapes.lifelines.push({ kind: 'line', x1: xs[p], y1, x2: xs[p], y2, paint: { stroke: S.lifelineColor, strokeWidth: S.lifelineWidth } });
    for (const at of [top ?? actorTop, end]) drawParticipant(shapes.actors, kinds[p], xs[p], at, widths[p], rowHeight, boxHeight, labels[p]);
  }
  const bottom = lifelineBottom + rowHeight;

  // Boxes around their participants
  chart.boxes.forEach((box, k) => {
    const span = boxSpans[k];
    if (!span) return;
    const left = span.lo, right = span.hi;
    const top = actorTop - S.boxPad - (boxTitleHeight ? boxTitleHeight + S.boxTitleGap : 0);
    shapes.back.unshift({ kind: 'rect', x: left, y: top, w: right - left, h: bottom + S.boxPad - top, r: S.boxRadius, paint: { fill: box.fill ?? 'none', stroke: S.boxStroke, strokeWidth: S.boxStrokeWidth } });
    text(shapes.back, (left + right) / 2, top + S.boxPad / 2 + boxTitleHeight / 2, boxTitles[k].lines, S.boxFontSize, S.boxLineHeight, S.boxTextColor);
  });

  pushAll(shapes.back, grounds.sort((a, b) => a.order - b.order).map(g => g.shape));
  pushAll(shapes.bars, bars.sort((a, b) => a.depth - b.depth).map(b => b.shape));
  const all = [...shapes.back, ...shapes.lifelines, ...shapes.frames, ...shapes.bars, ...shapes.messages, ...shapes.notes, ...shapes.actors];
  // Its bounds, from what's drawn, and the title over the middle
  let minX = xs[0] - widths[0] / 2 - extraLeft, maxX = xs[n - 1] + widths[n - 1] / 2 + extraRight;
  for (const s of all) {
    const [lo, hi] = horizontalExtent(s);
    minX = Math.min(minX, lo);
    maxX = Math.max(maxX, hi);
  }
  if (titleBlock) {
    const mid = (minX + maxX) / 2;
    minX = Math.min(minX, mid - titleBlock.w / 2);
    maxX = Math.max(maxX, mid + titleBlock.w / 2);
    all.push({ kind: 'text', x: mid, y: titleBlock.h / 2, lines: titleBlock.lines, size: S.titleFontSize, lineHeight: S.titleLineHeight, color: S.textColor, anchor: 'middle', bold: true });
  }
  const dx = S.margin - minX, dy = S.margin;
  return {
    width: Math.ceil(maxX - minX + 2 * S.margin),
    height: Math.ceil(bottom + (chart.boxes.length ? S.boxPad : 0) + 2 * S.margin),
    background: THEME.background,
    shapes: all.map(s => shifted(s, dx, dy)),
  };
}

/** The least of `values`, as Math.min(...values) */
function minOf(values: Iterable<number>): number {
  let min = Infinity;
  for (const value of values) min = Math.min(min, value);
  return min;
}

function textBlockWidth(s: string): number {
  return linesWidth([s], S.blockFontSize);
}

/** How far a line stops short of its end for the head there */
function headRoom(head: MessageHead): number {
  return head === 'arrow' || head === 'halfTop' || head === 'halfBottom' ? S.arrowLength * 0.85 : 0;
}

/** A message's end mark at (x, y), pointing along `dir` (1 right, -1 left);
 *  a half head's top on the side `line` says: the line's direction, 1 for
 *  left to right, as Mermaid's marker turns with its line */
function pushHead(out: Shape[], head: MessageHead, x: number, y: number, dir: number, line: number): void {
  const paint: Paint = { fill: 'none', stroke: S.messageColor, strokeWidth: S.messageWidth };
  if (head === 'halfTop' || head === 'halfBottom' || head === 'stickTop' || head === 'stickBottom') {
    // Above the line for a top one running left to right
    const side = (head === 'halfTop' || head === 'stickTop' ? -1 : 1) * line;
    const h = S.arrowLength * S.arrowWidthRatio;
    if (head === 'halfTop' || head === 'halfBottom') {
      out.push({ kind: 'polygon', points: [[x, y], [x - dir * S.arrowLength, y + side * h], [x - dir * S.arrowLength, y]], paint: { fill: S.messageColor, stroke: S.messageColor, strokeWidth: 1 } });
    } else out.push({ kind: 'line', x1: x, y1: y, x2: x - dir * h, y2: y + side * h, paint: { ...paint, strokeWidth: Math.max(S.messageWidth, 1.5) } });
  } else if (head === 'arrow') {
    const half = S.arrowLength * S.arrowWidthRatio / 2;
    out.push({ kind: 'polygon', points: [[x, y], [x - dir * S.arrowLength, y - half], [x - dir * S.arrowLength, y + half]], paint: { fill: S.messageColor, stroke: S.messageColor, strokeWidth: 1 } });
  } else if (head === 'open') {
    const half = S.arrowLength * S.arrowWidthRatio / 2;
    out.push({ kind: 'line', x1: x - dir * S.arrowLength, y1: y - half, x2: x, y2: y, paint });
    out.push({ kind: 'line', x1: x - dir * S.arrowLength, y1: y + half, x2: x, y2: y, paint });
  } else if (head === 'cross') {
    const s = S.crossSize / 2, cx = x - dir * s;
    const cross = { ...paint, strokeWidth: Math.max(S.messageWidth, 1.5) };
    out.push({ kind: 'line', x1: cx - s, y1: y - s, x2: cx + s, y2: y + s, paint: cross });
    out.push({ kind: 'line', x1: cx - s, y1: y + s, x2: cx + s, y2: y - s, paint: cross });
  }
}

/** A central connection's dot on a lifeline */
function pushDot(out: Shape[], x: number, y: number): void {
  out.push({ kind: 'ellipse', cx: x, cy: y, rx: S.centralRadius, ry: S.centralRadius, paint: { fill: S.messageColor, stroke: S.messageColor, strokeWidth: 1 } });
}

/** An autonumbered message's number, in a disc at its start */
function pushNumber(out: Shape[], n: number, x: number, y: number): void {
  const r = badgeRadius(n);
  out.push({ kind: 'ellipse', cx: x, cy: y, rx: r, ry: S.numberRadius, paint: { fill: S.numberFill } });
  out.push({ kind: 'text', x, y, lines: [numberText(n)], size: S.numberFontSize, lineHeight: S.numberFontSize, color: S.numberColor, anchor: 'middle', bold: true });
}

/** A message's number as shown: to two decimals at most, as 1.25 */
function numberText(n: number): string {
  // As the parser rounded it to its start's and step's places
  return String(Number(n.toPrecision(15)));
}

/** Half a number's badge's width: a disc, wider for more digits */
function badgeRadius(n: number): number {
  return Math.max(S.numberRadius, linesWidth([numberText(n)], S.numberFontSize, true) / 2 + 3);
}

/** How far a queue's round ends reach in from its sides, for its height,
 *  as Mermaid's cylinder has them */
function queueEnd(h: number): number {
  return h / 2 / (2.5 + h / 50);
}

/** A database's cylinder: its width, and how deep its ends are */
function cylinder(): { w: number; ry: number } {
  const w = S.figureHeight * S.cylinderWidthRatio;
  return { w, ry: w / 2 / (2.5 + w / 50) };
}

/** How far a participant's box or symbol reaches from its lifeline, on
 *  `side`, on a line `dy` below the top of its row: a circle's chord
 *  there, a boundary's bar where the line meets it, the name's half width
 *  under a symbol, none where the line passes it by */
function symbolReach(kind: ParticipantKind, side: -1 | 1, w: number, dy: number, label: Block): number {
  if (!SYMBOLS.has(kind)) return w / 2;
  const fh = S.figureHeight, r = fh / 2;
  if (dy > fh) return dy >= fh + S.figureGap && dy <= fh + S.figureGap + label.h ? label.w / 2 : 0;
  const chord = (cy: number, radius: number): number => Math.abs(dy - cy) < radius ? Math.sqrt(radius * radius - (dy - cy) * (dy - cy)) : 0;
  switch (kind) {
    case 'actor': {
      // The figure drawParticipant draws: head, arms, legs
      const head = fh * 0.16, hip = fh * 0.66;
      if (dy <= 2 * head) return chord(head, head);
      if (Math.abs(dy - fh * 0.42) < 1) return fh * 0.32;
      return dy >= hip ? (dy - hip) / (fh - hip) * fh * 0.26 : 0;
    }
    case 'boundary': return side < 0 && Math.abs(dy - r) <= 0.45 * r ? 2.5 * r : chord(r, r);
    case 'entity': return dy >= fh - 1 ? r : chord(r, r);
    case 'database': return cylinder().w / 2;
    default: return chord(r, r);
  }
}

const K = 0.5522847498; // a quarter ellipse as a cubic

/** Path segments (" C …") along the ellipse at (cx, cy) from angle `from`
 *  to `to`, in quarter turns (0 is right, 1 down, as y grows down) */
function arcPath(cx: number, cy: number, rx: number, ry: number, from: number, to: number): string {
  let d = '';
  const step = to > from ? 1 : -1;
  for (let q = from; q !== to; q += step) {
    const a0 = q * Math.PI / 2, a1 = (q + step) * Math.PI / 2;
    const p0 = [cx + rx * Math.cos(a0), cy + ry * Math.sin(a0)], p3 = [cx + rx * Math.cos(a1), cy + ry * Math.sin(a1)];
    const t0 = [-rx * Math.sin(a0) * step * K, ry * Math.cos(a0) * step * K], t1 = [-rx * Math.sin(a1) * step * K, ry * Math.cos(a1) * step * K];
    d += ' C' + [p0[0] + t0[0], p0[1] + t0[1], p3[0] - t1[0], p3[1] - t1[1], p3[0], p3[1]].map(num).join(' ');
  }
  return d;
}

/** A participant at `top`: a box (a stacked one for collections, a lying
 *  cylinder for a queue), or a symbol over its name */
function drawParticipant(out: Shape[], kind: ParticipantKind, x: number, top: number, w: number, rowHeight: number, boxHeight: number, label: Block): void {
  const fill: Paint = { fill: S.actorFill, stroke: S.actorStroke, strokeWidth: S.actorStrokeWidth };
  const name = (cx: number, cy: number) => out.push({ kind: 'text', x: cx, y: cy, lines: label.lines, size: S.fontSize, lineHeight: S.lineHeight, color: S.textColor, anchor: 'middle' });
  if (kind === 'participant') {
    const y = top + (rowHeight - boxHeight) / 2;
    out.push({ kind: 'rect', x: x - w / 2, y, w, h: boxHeight, r: S.actorRadius, paint: fill });
    name(x, y + boxHeight / 2);
    return;
  }
  if (kind === 'collections') {
    // A copy behind it, up and to the right
    const y = top + (rowHeight - boxHeight) / 2, o = S.stackOffset;
    out.push({ kind: 'rect', x: x - w / 2 + o, y, w: w - o, h: boxHeight - o, r: S.actorRadius, paint: fill });
    out.push({ kind: 'rect', x: x - w / 2, y: y + o, w: w - o, h: boxHeight - o, r: S.actorRadius, paint: fill });
    name(x - o / 2, y + o + (boxHeight - o) / 2);
    return;
  }
  if (kind === 'queue') {
    // A cylinder on its side, its right end facing out
    const y = top + (rowHeight - boxHeight) / 2, h = boxHeight, ry = h / 2, rx = queueEnd(h);
    const left = x - w / 2 + rx, right = x + w / 2 - rx, cy = y + ry;
    out.push({ kind: 'path', d: 'M' + num(left) + ' ' + num(y) + ' L' + num(right) + ' ' + num(y) + arcPath(right, cy, rx, ry, -1, 1) + ' L' + num(left) + ' ' + num(y + h) + arcPath(left, cy, rx, ry, 1, 3) + ' Z', paint: fill });
    out.push({ kind: 'path', d: 'M' + num(right) + ' ' + num(y) + arcPath(right, cy, rx, ry, 3, 1), paint: { ...fill, fill: 'none' } });
    name(x - rx / 2, cy);
    return;
  }
  const paint: Paint = { fill: 'none', stroke: S.actorStroke, strokeWidth: S.actorStrokeWidth };
  const fh = S.figureHeight, r = fh / 2, cy = top + r;
  name(x, top + fh + S.figureGap + label.h / 2);
  const text = out.pop()!;
  if (kind === 'actor') {
    const r = fh * 0.16;
    const headY = top + r, neck = top + 2 * r, hip = top + fh * 0.66, foot = top + fh, arm = top + fh * 0.42;
    out.push({ kind: 'ellipse', cx: x, cy: headY, rx: r, ry: r, paint: fill });
    out.push({ kind: 'line', x1: x, y1: neck, x2: x, y2: hip, paint });
    out.push({ kind: 'line', x1: x - fh * 0.32, y1: arm, x2: x + fh * 0.32, y2: arm, paint });
    out.push({ kind: 'line', x1: x, y1: hip, x2: x - fh * 0.26, y2: foot, paint });
    out.push({ kind: 'line', x1: x, y1: hip, x2: x + fh * 0.26, y2: foot, paint });
  } else if (kind === 'boundary') {
    // A bar, and a line from it to the circle
    out.push({ kind: 'line', x1: x - 2.5 * r, y1: cy - 0.45 * r, x2: x - 2.5 * r, y2: cy + 0.45 * r, paint });
    out.push({ kind: 'line', x1: x - 2.5 * r, y1: cy, x2: x - r, y2: cy, paint });
    out.push({ kind: 'ellipse', cx: x, cy, rx: r, ry: r, paint: fill });
  } else if (kind === 'control') {
    // A circle with an arrowhead on its top, pointing left
    const a = r * 0.3;
    out.push({ kind: 'ellipse', cx: x, cy, rx: r, ry: r, paint: fill });
    out.push({ kind: 'polygon', points: [[x - a, top], [x + a * 0.8, top - a * 0.8], [x + a * 0.4, top], [x + a * 0.8, top + a * 0.8]], paint: { fill: S.actorStroke, stroke: S.actorStroke, strokeWidth: 1 } });
  } else if (kind === 'entity') {
    // A circle on a line
    out.push({ kind: 'ellipse', cx: x, cy, rx: r, ry: r, paint: fill });
    out.push({ kind: 'line', x1: x - r, y1: top + fh, x2: x + r, y2: top + fh, paint: { ...paint, strokeWidth: S.actorStrokeWidth * 1.6 } });
  } else if (kind === 'database') {
    // A standing cylinder, its top facing up
    const { w: cw, ry } = cylinder(), rx = cw / 2, left = x - rx, right = x + rx, bottom = top + fh;
    out.push({ kind: 'path', d: 'M' + num(left) + ' ' + num(top + ry) + ' L' + num(left) + ' ' + num(bottom - ry) + arcPath(x, bottom - ry, rx, ry, 2, 0) + ' L' + num(right) + ' ' + num(top + ry) + arcPath(x, top + ry, rx, ry, 0, -2) + ' Z', paint: fill });
    out.push({ kind: 'path', d: 'M' + num(left) + ' ' + num(top + ry) + arcPath(x, top + ry, rx, ry, 2, 0), paint });
  }
  out.push(text);
}

/** The leftmost and rightmost x a shape reaches */
function horizontalExtent(s: Shape): [number, number] {
  switch (s.kind) {
    case 'rect': return [s.x, s.x + s.w];
    case 'line': return [Math.min(s.x1, s.x2), Math.max(s.x1, s.x2)];
    case 'ellipse': return [s.cx - s.rx, s.cx + s.rx];
    case 'polygon': return [minOf(s.points.map(p => p[0])), maxOf(s.points.map(p => p[0]))];
    case 'path': {
      const xsOf = [...s.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => Number(m[1]));
      return [minOf(xsOf), maxOf(xsOf)];
    }
    case 'text': {
      const w = linesWidth(s.lines, s.size, s.bold);
      return s.anchor === 'start' ? [s.x, s.x + w] : s.anchor === 'end' ? [s.x - w, s.x] : [s.x - w / 2, s.x + w / 2];
    }
  }
}

/** `s` moved by (dx, dy) */
function shifted(s: Shape, dx: number, dy: number): Shape {
  switch (s.kind) {
    case 'rect': return { ...s, x: s.x + dx, y: s.y + dy };
    case 'line': return { ...s, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x2 + dx, y2: s.y2 + dy };
    case 'ellipse': return { ...s, cx: s.cx + dx, cy: s.cy + dy };
    case 'polygon': return { ...s, points: s.points.map(([x, y]) => [x + dx, y + dy] as const) };
    case 'path': return { ...s, d: s.d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_m, x: string, y: string) => num(Number(x) + dx) + ' ' + num(Number(y) + dy)) };
    case 'text': return { ...s, x: s.x + dx, y: s.y + dy };
  }
}
