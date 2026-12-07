// Mermaid sequence diagram source (`sequenceDiagram`) read into its
// participants and the events down the page. What Mermaid's sequence
// grammar has: participants and actors, with aliases, of each type
// (@{ "type": … }), in boxes, created and destroyed by messages; messages
// of every line and head, half heads and their reverse forms too, with
// activation shorthands (+/-) or central connections (()); activate and
// deactivate; notes left of, right of and over one or two participants;
// loop, alt/else, opt, par/and (and par_over, drawn as par),
// critical/option, break and rect blocks; autonumber; and a title.
// Accessibility, link, property and details lines are read and dropped.
// Anything else is an error, with its line.
//
// A create or destroy line names the participant the next message creates
// (its receiver) or destroys (its sender or receiver), as Mermaid's checks
// do; that message carries the mark, and the renderer draws the
// participant's box at its row.

import { yamlScalar } from '../yaml-scalar';
import { decodeLabel, MermaidError, parseColor } from './common';

/** How a participant is drawn: a box (participant, collections, queue)
 *  or a symbol over its name (the rest) */
export type ParticipantKind = 'participant' | 'actor' | 'boundary' | 'control' | 'entity' | 'database' | 'collections' | 'queue';
const KINDS: readonly ParticipantKind[] = ['participant', 'actor', 'boundary', 'control', 'entity', 'database', 'collections', 'queue'];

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
/** Half heads: a filled triangle or one stroke on one side of the line,
 *  the top as the line runs left to right */
export type MessageHead = 'none' | 'arrow' | 'cross' | 'open' | 'halfTop' | 'halfBottom' | 'stickTop' | 'stickBottom';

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
    /** Its head at the sender, pointing back at it, as /|- */
    reverse?: boolean;
    /** A dot on the sender's or receiver's lifeline, as ()->> or ->>() */
    centralFrom?: boolean; centralTo?: boolean;
    /** The receiver appears here (create); the sender's or receiver's
     *  lifeline ends here (destroy) */
    creates?: boolean; destroysFrom?: boolean; destroysTo?: boolean;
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

/** A participant or actor declared with settings: its keyword and id, then @{ */
const SETTINGS_START = /^(?:create\s+)?(?:participant|actor)\s+[^\s@<>:,;]+\s*@\{/;
const SEMICOLON = /(?<!#\w+);/;

/** The statements of `lines`: each line, split at semicolons other than
 *  those that end an entity code (#59;), without comments. A
 *  participant's settings (@{ … }) are one statement to their }, over
 *  semicolons and lines, its lines kept, at the line it starts on; what
 *  follows the } is at the } line's. An accDescr { … } starting a
 *  statement is dropped to its }, over semicolons and lines, and what
 *  follows it read. */
function statements(lines: readonly string[], firstLine: number): Statement[] {
  const out: Statement[] = [];
  let accDescr = false;
  for (let i = 0; i < lines.length; i++) {
    let rest = lines[i];
    if (!accDescr && /^\s*%%/.test(rest)) continue;
    while (rest) {
      // An accessibility description, to its }, dropped
      if (accDescr) {
        const close = rest.indexOf('}');
        if (close < 0) break;
        accDescr = false;
        rest = rest.slice(close + 1);
        continue;
      }
      const line = firstLine + i;
      const semi = SEMICOLON.exec(rest);
      let text = semi ? rest.slice(0, semi.index) : rest;
      rest = semi ? rest.slice(semi.index + 1) : '';
      const head = text.trimStart();
      const description = /^accDescr\s*\{/.exec(head);
      if (description) {
        accDescr = true;
        rest = head.slice(description[0].length) + (semi ? ';' + rest : '');
        continue;
      }
      if (SETTINGS_START.test(head) && !text.slice(text.indexOf('@{')).includes('}')) {
        // Glue on what follows to the settings' }, then to the end of that
        // statement; the rest of the } line goes on from there
        let more = semi ? ';' + rest : '';
        rest = '';
        for (;;) {
          const close = more.indexOf('}');
          if (close >= 0) {
            const after = more.slice(close + 1), next = SEMICOLON.exec(after);
            text += more.slice(0, close + 1) + (next ? after.slice(0, next.index) : after);
            rest = next ? after.slice(next.index + 1) : '';
            break;
          }
          text += more;
          if (i + 1 >= lines.length) break;
          more = '\n' + lines[++i];
        }
      }
      text = text.trim();
      if (text) out.push({ text, line });
    }
  }
  return out;
}

// Arrows, longest first, as Mermaid's lexer reads them: line, head, a head
// at both ends, the head at the sender instead
const ARROWS: ReadonlyArray<readonly [string, MessageLine, MessageHead, boolean, boolean]> = [
  ['<<-->>', 'dotted', 'arrow', true, false],
  ['<<->>', 'solid', 'arrow', true, false],
  ['-->>', 'dotted', 'arrow', false, false],
  ['->>', 'solid', 'arrow', false, false],
  ['--x', 'dotted', 'cross', false, false],
  ['-x', 'solid', 'cross', false, false],
  ['--)', 'dotted', 'open', false, false],
  ['-)', 'solid', 'open', false, false],
  ['--|\\', 'dotted', 'halfTop', false, false],
  ['--|/', 'dotted', 'halfBottom', false, false],
  ['--\\\\', 'dotted', 'stickTop', false, false],
  ['--//', 'dotted', 'stickBottom', false, false],
  ['/|--', 'dotted', 'halfTop', false, true],
  ['\\|--', 'dotted', 'halfBottom', false, true],
  ['//--', 'dotted', 'stickTop', false, true],
  ['\\\\--', 'dotted', 'stickBottom', false, true],
  ['-|\\', 'solid', 'halfTop', false, false],
  ['-|/', 'solid', 'halfBottom', false, false],
  ['-\\\\', 'solid', 'stickTop', false, false],
  ['-//', 'solid', 'stickBottom', false, false],
  ['/|-', 'solid', 'halfTop', false, true],
  ['\\|-', 'solid', 'halfBottom', false, true],
  ['//-', 'solid', 'stickTop', false, true],
  ['\\\\-', 'solid', 'stickBottom', false, true],
  ['-->', 'dotted', 'none', false, false],
  ['->', 'solid', 'none', false, false],
];

const ARROW_RE = new RegExp(ARROWS.map(([a]) => a.replace(/[|\\/()]/g, c => '\\' + c)).join('|'));

/** A participant's id as written: no colon, comma, semicolon, + or arrow */
function actorId(s: string, line: number): string {
  const id = s.trim();
  if (!id || /[:,;+]/.test(id)) throw new MermaidError('Expected a participant\'s name', line);
  return id;
}

/** A participant or actor line's id, its type and its label, if any:
 *  `A`, `A as Alice`, `A@{ "type": "database", "alias": "Store" }`, or
 *  that followed by `as Alice`, which wins over its alias */
function declaration(keyword: 'participant' | 'actor', decl: string, line: number): { id: string; kind: ParticipantKind; label?: string } {
  const at = decl.indexOf('@{');
  if (at < 0) {
    const as = /^(.+?)\s+as\s+(.+)$/.exec(decl);
    return { id: actorId(as ? as[1] : decl, line), kind: keyword, label: as ? textOf(as[2]) : undefined };
  }
  const id = actorId(decl.slice(0, at), line);
  if (/\s/.test(id)) throw new MermaidError('Expected a participant\'s name without spaces before its settings', line);
  const close = decl.indexOf('}', at);
  if (close < 0) throw new MermaidError('A participant\'s settings (@{ … }) have no closing }', line);
  const settings = settingsOf(decl.slice(at + 2, close));
  if (!settings) throw new MermaidError('Can\'t read a participant\'s settings', line);
  const rest = decl.slice(close + 1).trim();
  const as = /^as\s+(.+)$/.exec(rest);
  if (rest && !as) throw new MermaidError('Expected "as" and a label after a participant\'s settings', line);
  let kind: ParticipantKind = keyword;
  if (settings.type !== undefined) {
    if (!(KINDS as readonly string[]).includes(settings.type)) throw new MermaidError('Unknown participant type "' + settings.type + '"', line);
    kind = settings.type as ParticipantKind;
  }
  const label = as ? as[1] : settings.alias;
  return { id, kind, label: label === undefined ? undefined : textOf(label) };
}

/** A participant's settings, `"type": "database", alias: Store`, as
 *  Mermaid reads them as YAML: a flow mapping's entries, split at commas,
 *  or a block mapping's, one a line; keys and values plain or quoted.
 *  Undefined where one doesn't read. */
function settingsOf(body: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  // Entries, split at commas and line breaks outside quotes, each at its
  // first colon outside them
  const entries: Array<[string, string | undefined]> = [];
  let quote = '', key: string | undefined, start = 0;
  const end = (at: number) => {
    const piece = body.slice(start, at);
    if (key !== undefined) entries.push([key, piece]);
    else if (piece.trim()) entries.push([piece, undefined]);
    key = undefined;
    start = at + 1;
  };
  for (let at = 0; at < body.length; at++) {
    const c = body[at];
    if (quote) {
      if (c === '\\' && quote === '"') at++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === '\'') quote = c;
    else if (c === ':' && key === undefined) {
      key = body.slice(start, at);
      start = at + 1;
    } else if (c === ',' || c === '\n') end(at);
  }
  end(body.length);
  for (const [rawKey, rawValue] of entries) {
    const name = yamlScalar(rawKey), value = rawValue === undefined ? undefined : yamlScalar(rawValue);
    if (name === undefined || value === undefined) return undefined;
    out[name] = value;
  }
  return out;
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
  let m = /^hsla?\(\s*(-?[\d.]+)(?:deg)?\s*[, ]\s*([\d.]+)%\s*[, ]\s*([\d.]+)%\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/.exec(v);
  if (m) {
    rgb = hslToRgb(Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100);
    alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
  } else if ((m = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[,/]\s*([\d.]+)(%?)\s*\)$/.exec(v))) {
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

/** An HSL color's red, green and blue, 0 to 255: hue in degrees,
 *  saturation and lightness 0 to 1 */
function hslToRgb(hue: number, saturation: number, lightness: number): number[] {
  const s = Math.min(1, saturation), l = Math.min(1, lightness), h = (hue % 360 + 360) % 360;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [channel(0), channel(8), channel(4)];
}

/** The decimal places a number is written to, as 0.001 or 1e-3 has three,
 *  up to what a double holds */
function decimalPlaces(n: number): number {
  const [mantissa, exponent] = String(n).split('e');
  return Math.min(15, Math.max(0, (mantissa.split('.')[1] ?? '').length - Number(exponent ?? 0)));
}

const BLOCKS: Record<string, BlockKind> = { loop: 'loop', alt: 'alt', opt: 'opt', par: 'par', par_over: 'par', critical: 'critical', break: 'break', rect: 'rect' };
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
  // Create and destroy lines waiting for the message they're about
  const pending: Array<{ id: string; create: boolean; line: number }> = [];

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
    if ((m = /^(create\s+)?(participant|actor)\s+([\s\S]+)$/.exec(t))) {
      const { id, kind, label } = declaration(m[2] as 'participant' | 'actor', m[3], line);
      if (m[1]) {
        if (chart.participants.has(id)) throw new MermaidError(id + ' is already a participant, so it can\'t be created', line);
        pending.push({ id, create: true, line });
      }
      touch(id, line, kind, label);
      continue;
    }
    if ((m = /^destroy\s+(.+)$/.exec(t))) {
      pending.push({ id: actorId(m[1], line), create: false, line });
      continue;
    }
    if ((m = /^box(?:\s+(.*))?$/.exec(t))) {
      if (openBox !== undefined) throw new MermaidError('A box can\'t be inside another box', line);
      // Boxes group participants: at the top level, as Mermaid has them
      if (blocks.length) throw new MermaidError('A box can\'t be inside a ' + blocks[blocks.length - 1] + ' block', line);
      let rest = (m[1] ?? '').trim();
      let fill: string | undefined;
      const color = /^(rgba?\([^)]*\)|hsla?\([^)]*\)|#[0-9a-fA-F]{3,8}\b|[a-zA-Z]+)\s*(.*)$/.exec(rest);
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
    if ((m = /^(loop|alt|opt|par_over|par|critical|break|rect)(?:\s+(.*))?$/.exec(t))) {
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
      const [, lineKind, head, both, reverse] = ARROWS.find(([a]) => a === arrow[0])!;
      // A sender written with () after it: a central connection there
      const sender = /^(.*?)\s*(\(\))?$/.exec(t.slice(0, arrow.index))!;
      const from = actorId(sender[1], line);
      let after = t.slice(arrow.index + arrow[0].length);
      const colon = after.indexOf(':');
      const label = colon < 0 ? '' : after.slice(colon + 1);
      after = (colon < 0 ? after : after.slice(0, colon)).trim();
      const sign = /^(?:[+-]|\(\))/.exec(after)?.[0];
      const to = actorId(sign ? after.slice(sign.length) : after, line);
      touch(from, line);
      touch(to, line);
      const event: SequenceEvent = { kind: 'message', from, to, text: textOf(label), line: lineKind, head, both, activate: sign === '+', deactivate: sign === '-' };
      if (reverse) event.reverse = true;
      if (sender[2]) event.centralFrom = true;
      if (sign === '()') event.centralTo = true;
      // The participants the lines before it create or destroy
      for (const p of pending.splice(0)) {
        if (p.create) {
          if (p.id !== to) throw new MermaidError(p.id + ' is created, but the message after it goes to ' + to, line);
          event.creates = true;
        } else if (p.id === to) event.destroysTo = true;
        else if (p.id === from) event.destroysFrom = true;
        else throw new MermaidError(p.id + ' is destroyed, but the message after it is from ' + from + ' to ' + to, line);
      }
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
  const last = pending[pending.length - 1];
  if (last) throw new MermaidError(last.id + (last.create ? ' is created, but no message after it goes to ' : ' is destroyed, but no message after it is from or to ') + last.id, last.line);
  if (blocks.length) throw new MermaidError('A ' + blocks[blocks.length - 1] + ' block has no end', stmts[stmts.length - 1]?.line ?? header.line);
  if (openBox !== undefined) throw new MermaidError('A box has no end', stmts[stmts.length - 1]?.line ?? header.line);
  return chart;
}
