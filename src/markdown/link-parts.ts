// The parts of a link or an image, and of a link's definition (CommonMark §6.3).
import { unescapeAll } from './text';
import type { StateInline } from './state-inline';

export interface LinkPart {
  ok: boolean;
  /** Past the part's end */
  pos: number;
  /** Its text, with its escapes and character references read */
  str: string;
}

/** A title, or the part of one that `max` cut off, which goes on with the
 *  next line of a link's definition where `can_continue` */
export interface LinkTitle extends LinkPart {
  can_continue: boolean;
  /** The character that ends it */
  marker: number;
}

/** The address at `start` in `text`, in < and > or up to a space or a
 *  control character, with its parentheses balanced */
export function parseLinkDestination(text: string, start: number, max: number): LinkPart {
  const none = { ok: false, pos: 0, str: '' };
  let pos = start;
  if (text.charCodeAt(start) === 0x3C /* < */) {
    for (pos++; pos < max; pos++) {
      const code = text.charCodeAt(pos);
      if (code === 0x0A || code === 0x3C /* < */) return none;
      if (code === 0x3E /* > */) return { ok: true, pos: pos + 1, str: unescapeAll(text.slice(start + 1, pos)) };
      if (code === 0x5C /* \ */ && pos + 1 < max) pos++;
    }
    return none;
  }
  let depth = 0;
  for (; pos < max; pos++) {
    const code = text.charCodeAt(pos);
    if (code <= 0x20 || code === 0x7F) break;
    if (code === 0x5C /* \ */ && pos + 1 < max) {
      if (text.charCodeAt(pos + 1) === 0x20) break;
      pos++;
    } else if (code === 0x28 /* ( */) {
      if (++depth > 32) return none;
    } else if (code === 0x29 /* ) */) {
      if (depth === 0) break;
      depth--;
    }
  }
  return pos === start || depth > 0 ? none : { ok: true, pos, str: unescapeAll(text.slice(start, pos)) };
}

/** The title at `start` in `text`, in quotes or parentheses, or, after
 *  `before`, what goes on it */
export function parseLinkTitle(text: string, start: number, max: number, before?: LinkTitle): LinkTitle {
  const title = { ok: false, can_continue: false, pos: 0, str: before?.str ?? '', marker: before?.marker ?? 0 };
  let from = start;
  if (!before) {
    const open = start < max ? text.charCodeAt(start) : 0;
    if (open !== 0x22 /* " */ && open !== 0x27 /* ' */ && open !== 0x28 /* ( */) return title;
    title.marker = open === 0x28 ? 0x29 /* ) */ : open;
    from++;
  }
  for (let pos = from; pos < max; pos++) {
    const code = text.charCodeAt(pos);
    if (code === title.marker) {
      title.str += unescapeAll(text.slice(from, pos));
      title.pos = pos + 1;
      title.ok = true;
      return title;
    }
    if (code === 0x28 /* ( */ && title.marker === 0x29 /* ) */) return title;
    if (code === 0x5C /* \ */ && pos + 1 < max) pos++;
  }
  title.can_continue = true;
  title.str += unescapeAll(text.slice(from, max));
  return title;
}

/** Whether a definition's label or a reference's is longer than one may be,
 *  999 characters */
export function isPastLabelLength(label: string): boolean {
  return label.length > 999 && (label.length > 1998 || Array.from(label).length > 999);
}

/** Where the label whose [ is at `start` has its ], past the brackets and
 *  the code, HTML and other tokens in it, or -1. With `disableNested`, -1 too
 *  where a link is in it, as a link's text holds none. */
export function parseLinkLabel(state: StateInline, start: number, disableNested = false): number {
  const { src, posMax: max, pos: before } = state;
  let depth = 1;
  let end = -1;
  state.pos = start + 1;
  while (state.pos < max) {
    const at = state.pos;
    const code = src.charCodeAt(at);
    if (code === 0x5D /* ] */ && --depth === 0) {
      end = at;
      break;
    }
    state.md.inline.skipToken(state);
    if (code === 0x5B /* [ */) {
      // A [ of its own, or one that starts a token, as a link
      if (state.pos === at + 1) depth++;
      else if (disableNested) break;
    }
  }
  state.pos = before;
  return end;
}
