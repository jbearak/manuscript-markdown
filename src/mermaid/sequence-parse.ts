// Mermaid sequence diagram source (`sequenceDiagram`) read into its
// participants and the events down the page. What Mermaid's sequence
// grammar has that a manuscript's diagram uses: participants and actors,
// with aliases, in boxes; messages of every line and head, with activation
// shorthands (+/-); activate and deactivate; notes left of, right of and
// over one or two participants; loop, alt/else, opt, par/and,
// critical/option, break and rect blocks; autonumber; and a title.
// Accessibility, link and property lines are read and dropped. Anything
// else is an error, with its line.

import { decodeLabel, MermaidError, parseColor } from './common';

export type ParticipantKind = 'participant' | 'actor';

export interface Participant {
  id: string;
  label: string;
  kind: ParticipantKind;
  /** The index of the box it's in, if any */
  box?: number;
}

export interface ParticipantBox {
  title: string;
  /** A color, or undefined for none */
  fill?: string;
  members: string[];
}

/** A message's line, and its end mark at the receiver */
export type MessageLine = 'solid' | 'dotted';
export type MessageHead = 'none' | 'arrow' | 'cross' | 'open';

export type BlockKind = 'loop' | 'alt' | 'opt' | 'par' | 'critical' | 'break' | 'rect';

export type SequenceEvent =
  | {
    kind: 'message'; from: string; to: string; text: string; line: MessageLine; head: MessageHead;
    /** An arrowhead at the sender too, as <<->> */
    both: boolean;
    /** + or - before the receiver: activate it, or deactivate the sender */
    activate: boolean; deactivate: boolean;
    /** Its number, where autonumber is on */
    number?: number;
  }
  | { kind: 'note'; placement: 'left' | 'right' | 'over'; actors: string[]; text: string }
  | { kind: 'activate' | 'deactivate'; actor: string }
  | { kind: 'start'; block: BlockKind; text: string; fill?: string }
  /** else, and or option: a section of the block it's in */
  | { kind: 'section'; text: string }
  | { kind: 'end' };

export interface SequenceChart {
  title?: string;
  /** In order, left to right */
  participants: Map<string, Participant>;
  boxes: ParticipantBox[];
  events: SequenceEvent[];
}

/** The most participants and events a sequence diagram may have */
export const MAX_PARTICIPANTS = 100;
export const MAX_EVENTS = 2000;

/** A statement's text, its line in the source (1-based) */
interface Statement { text: string; line: number }

/** The statements of `lines`: each line, split at semicolons other than
 *  those that end an entity code (#59;), without comments */
function statements(lines: readonly string[], firstLine: number): Statement[] {
  const out: Statement[] = [];
  lines.forEach((raw, i) => {
    if (/^\s*%%/.test(raw)) return;
    for (const part of raw.split(/(?<!#\w+);/)) {
      const text = part.trim();
      if (text) out.push({ text, line: firstLine + i });
    }
  });
  return out;
}

// Arrows, longest first, as Mermaid's lexer reads them
const ARROWS: ReadonlyArray<readonly [string, MessageLine, MessageHead, boolean]> = [
  ['<<-->>', 'dotted', 'arrow', true],
  ['<<->>', 'solid', 'arrow', true],
  ['-->>', 'dotted', 'arrow', false],
  ['->>', 'solid', 'arrow', false],
  ['--x', 'dotted', 'cross', false],
  ['-x', 'solid', 'cross', false],
  ['--)', 'dotted', 'open', false],
  ['-)', 'solid', 'open', false],
  ['-->', 'dotted', 'none', false],
  ['->', 'solid', 'none', false],
];

const ARROW_RE = /<<-->>|<<->>|-->>|->>|--x|-x|--\)|-\)|-->|->/;

/** A participant's id as written: no colon, comma, semicolon, + or arrow */
function actorId(s: string, line: number): string {
  const id = s.trim();
  if (!id || /[:,;+]/.test(id)) throw new MermaidError('Expected a participant\'s name', line);
  return id;
}

/** Text after a colon, as drawn: its entity codes and <br> read, and
 *  Mermaid's wrap: / nowrap: prefix dropped */
function textOf(raw: string): string {
  return decodeLabel(raw.trim().replace(/^(?:no)?wrap:/, '').trim());
}

/** A fill color as drawn on white: one with an alpha, as Mermaid's
 *  `rgba(0, 0, 255, .1)`, blended onto it, as the page shows it */
export function fillColor(value: string): string | undefined {
  const v = value.trim().toLowerCase();
  let rgb: number[] | undefined, alpha: number | undefined;
  let m = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[,/]\s*([\d.]+)(%?)\s*\)$/.exec(v);
  if (m) {
    rgb = [m[1], m[2], m[3]].map(Number);
    alpha = Number(m[4]) / (m[5] ? 100 : 1);
  } else if ((m = /^#([0-9a-f]{6})([0-9a-f]{2})$/.exec(v))) {
    rgb = [0, 2, 4].map(i => parseInt(m![1].slice(i, i + 2), 16));
    alpha = parseInt(m[2], 16) / 255;
  } else if ((m = /^#([0-9a-f]{3})([0-9a-f])$/.exec(v))) {
    // #RGBA, as #RRGGBBAA
    rgb = m[1].split('').map(c => parseInt(c + c, 16));
    alpha = parseInt(m[2] + m[2], 16) / 255;
  }
  if (!rgb || alpha === undefined) return parseColor(value);
  const a = Math.max(0, Math.min(1, alpha));
  return '#' + rgb.map(c => Math.round(Math.min(255, c) * a + 255 * (1 - a)).toString(16).padStart(2, '0')).join('');
}

/** The decimal places a number is written to, as 0.001 or 1e-3 has three,
 *  up to what a double holds */
function decimalPlaces(n: number): number {
  const [mantissa, exponent] = String(n).split('e');
  return Math.min(15, Math.max(0, (mantissa.split('.')[1] ?? '').length - Number(exponent ?? 0)));
}

const BLOCKS: Record<string, BlockKind> = { loop: 'loop', alt: 'alt', opt: 'opt', par: 'par', critical: 'critical', break: 'break', rect: 'rect' };
const SECTIONS: Record<string, BlockKind> = { else: 'alt', and: 'par', option: 'critical' };

export function parseSequence(source: string, firstLine = 1): SequenceChart {
  const stmts = statements(source.split('\n'), firstLine);
  const header = stmts.shift();
  if (!header || !/^sequenceDiagram\b/.test(header.text)) throw new MermaidError('Expected sequenceDiagram', header?.line ?? firstLine);
  const rest = header.text.slice('sequenceDiagram'.length).trim();
  if (rest) stmts.unshift({ text: rest, line: header.line });

  const chart: SequenceChart = { participants: new Map(), boxes: [], events: [] };
  let openBox: number | undefined;
  const blocks: BlockKind[] = [];
  let numbering: { next: number; step: number; places: number } | undefined;

  const touch = (id: string, line: number, kind?: ParticipantKind, label?: string): void => {
    let p = chart.participants.get(id);
    if (!p) {
      if (chart.participants.size >= MAX_PARTICIPANTS) throw new MermaidError('Too many participants to draw (at most ' + MAX_PARTICIPANTS + ')', line);
      p = { id, label: id, kind: kind ?? 'participant' };
      chart.participants.set(id, p);
    }
    // Declared in a box: in it, where a message named it before, too; one
    // already in a box stays in the first
    if (openBox !== undefined && kind && p.box === undefined) {
      p.box = openBox;
      chart.boxes[openBox].members.push(id);
    }
    if (kind) p.kind = kind;
    if (label !== undefined) p.label = label;
  };
  const push = (event: SequenceEvent, line: number): void => {
    if (chart.events.length >= MAX_EVENTS) throw new MermaidError('Too many messages and notes to draw (at most ' + MAX_EVENTS + ')', line);
    chart.events.push(event);
  };

  for (const { text: t, line } of stmts) {
    let m: RegExpExecArray | null;
    // Dropped: accessibility, links, properties and details
    if (/^(?:accTitle\s*:|accDescr(?=[\s:{]|$)|links?\s|properties\s|details\s)/.test(t)) continue;
    if ((m = /^title(?:\s*:\s*|\s+)(.*)$/.exec(t))) {
      chart.title = textOf(m[1]);
      continue;
    }
    if ((m = /^autonumber(?:\s+(.*))?$/.exec(t))) {
      const args = (m[1] ?? '').trim();
      if (args === 'off') numbering = undefined;
      else {
        const nums = args ? args.split(/\s+/).map(Number) : [];
        if (nums.length > 2 || nums.some(n => !Number.isFinite(n))) throw new MermaidError('Expected autonumber, autonumber off, or autonumber with a start and a step', line);
        const start = nums[0] ?? 1, step = nums[1] ?? 1;
        numbering = { next: start, step, places: Math.max(decimalPlaces(start), decimalPlaces(step)) };
      }
      continue;
    }
    if ((m = /^(participant|actor)\s+(.+)$/.exec(t))) {
      const decl = m[2];
      if (/@\{/.test(decl)) throw new MermaidError('Participant types (@{ … }) are not supported yet', line);
      const as = /^(.+?)\s+as\s+(.+)$/.exec(decl);
      touch(actorId(as ? as[1] : decl, line), line, m[1] as ParticipantKind, as ? textOf(as[2]) : undefined);
      continue;
    }
    if (/^(create|destroy)\s/.test(t)) throw new MermaidError('Creating and destroying participants is not supported yet', line);
    if ((m = /^box(?:\s+(.*))?$/.exec(t))) {
      if (openBox !== undefined) throw new MermaidError('A box can\'t be inside another box', line);
      // Boxes group participants: at the top level, as Mermaid has them
      if (blocks.length) throw new MermaidError('A box can\'t be inside a ' + blocks[blocks.length - 1] + ' block', line);
      let rest = (m[1] ?? '').trim();
      let fill: string | undefined;
      const color = /^(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}\b|[a-zA-Z]+)\s*(.*)$/.exec(rest);
      if (color) {
        const c = fillColor(color[1]);
        if (c) {
          fill = c === 'none' ? undefined : c;
          rest = color[2];
        }
      }
      chart.boxes.push({ title: textOf(rest), fill, members: [] });
      openBox = chart.boxes.length - 1;
      continue;
    }
    if (/^end$/.test(t)) {
      if (openBox !== undefined && blocks.length === 0) openBox = undefined;
      else if (blocks.pop()) push({ kind: 'end' }, line);
      else throw new MermaidError('end without a block', line);
      continue;
    }
    // A keyword alone or before a space, so loop-worker->>B is a message
    if ((m = /^(loop|alt|opt|par|critical|break|rect)(?:\s+(.*))?$/.exec(t))) {
      const block = BLOCKS[m[1]];
      if (block === 'rect') {
        const fill = fillColor(m[2] ?? '');
        if (!fill) throw new MermaidError('Expected a color after rect', line);
        // 'none' for a transparent one, drawn with no ground
        push({ kind: 'start', block, text: '', fill }, line);
      } else push({ kind: 'start', block, text: textOf(m[2] ?? '') }, line);
      blocks.push(block);
      continue;
    }
    if ((m = /^(else|and|option)(?:\s+(.*))?$/.exec(t))) {
      if (blocks[blocks.length - 1] !== SECTIONS[m[1]]) throw new MermaidError(m[1] + ' outside ' + (m[1] === 'else' ? 'alt' : m[1] === 'and' ? 'par' : 'critical'), line);
      push({ kind: 'section', text: textOf(m[2] ?? '') }, line);
      continue;
    }
    if ((m = /^(activate|deactivate)\s+(.+)$/.exec(t))) {
      const actor = actorId(m[2], line);
      touch(actor, line);
      push({ kind: m[1] as 'activate' | 'deactivate', actor }, line);
      continue;
    }
    if ((m = /^note\s+(left of|right of|over)\s+([^:]+?)\s*:(.*)$/i.exec(t))) {
      const placement = m[1].toLowerCase().split(' ')[0] as 'left' | 'right' | 'over';
      const actors = m[2].split(',').map(a => actorId(a, line));
      if (actors.length > (placement === 'over' ? 2 : 1)) throw new MermaidError('A note is over one or two participants, or left or right of one', line);
      for (const a of actors) touch(a, line);
      push({ kind: 'note', placement, actors, text: textOf(m[3]) }, line);
      continue;
    }
    const arrow = ARROW_RE.exec(t);
    if (arrow) {
      const [, lineKind, head, both] = ARROWS.find(([a]) => a === arrow[0])!;
      const from = actorId(t.slice(0, arrow.index), line);
      let after = t.slice(arrow.index + arrow[0].length);
      const colon = after.indexOf(':');
      const label = colon < 0 ? '' : after.slice(colon + 1);
      after = (colon < 0 ? after : after.slice(0, colon)).trim();
      const sign = /^[+-]/.exec(after)?.[0];
      const to = actorId(sign ? after.slice(1) : after, line);
      touch(from, line);
      touch(to, line);
      const event: SequenceEvent = { kind: 'message', from, to, text: textOf(label), line: lineKind, head, both, activate: sign === '+', deactivate: sign === '-' };
      if (numbering) {
        event.number = numbering.next;
        // To the places of the start and step, so 0.1 steps add up as written
        numbering.next = Number((numbering.next + numbering.step).toFixed(numbering.places));
      }
      push(event, line);
      continue;
    }
    throw new MermaidError('Unexpected "' + (t.length > 40 ? t.slice(0, 40) + '…' : t) + '"', line);
  }
  if (blocks.length) throw new MermaidError('A ' + blocks[blocks.length - 1] + ' block has no end', stmts[stmts.length - 1]?.line ?? header.line);
  if (openBox !== undefined) throw new MermaidError('A box has no end', stmts[stmts.length - 1]?.line ?? header.line);
  return chart;
}
