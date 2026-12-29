/**
 * Emphasis: * and _, and GFM's ~~ (CommonMark §6.2, GFM §6.5). Each run of
 * them is text at first, with a delimiter for each that may start or end
 * emphasis, and once the text is read, those that pair turn into its tags.
 *
 * These are markdown-it 14's rules (MIT license, see NOTICE.txt).
 */
import type { Delimiter, StateInline } from './state-inline';
import type { RuleInline } from './inline-rules';

const STAR = 0x2A, UNDERSCORE = 0x5F, TILDE = 0x7E;

export const emphasis: RuleInline = (state, silent) => {
  const marker = state.src.charCodeAt(state.pos);
  if (silent || marker !== UNDERSCORE && marker !== STAR) return false;
  const run = state.scanDelims(state.pos, marker === STAR);
  for (let i = 0; i < run.length; i++) {
    const token = state.push('text', '', 0);
    token.content = String.fromCharCode(marker);
    token.at = [state.pos + i, state.pos + i + 1];
    state.delimiters.push({ marker, length: run.length, token: state.tokens.length - 1, end: -1, open: run.can_open, close: run.can_close });
  }
  state.pos += run.length;
  return true;
};

export const strikethrough: RuleInline = (state, silent) => {
  if (silent || state.src.charCodeAt(state.pos) !== TILDE) return false;
  const run = state.scanDelims(state.pos, true);
  if (run.length < 2) return false;
  // An odd one is text
  if (run.length % 2 === 1) state.push('text', '', 0).content = '~';
  for (let i = 1; i < run.length; i += 2) {
    const token = state.push('text', '', 0);
    token.content = '~~';
    token.at = [state.pos + run.length % 2 + i - 1, state.pos + run.length % 2 + i + 1];
    state.delimiters.push({ marker: TILDE, length: 0, token: state.tokens.length - 1, end: -1, open: run.can_open, close: run.can_close });
  }
  state.pos += run.length;
  return true;
};

/** What pairs the delimiters of one list, given each in turn: one that may
 *  end emphasis, with the nearest before it that may start it, whose place it
 *  returns, or -1 */
function pairing(delimiters: Delimiter[]): (closer: Delimiter, at: number) => number {
  // For each kind of closer, how far back its search needs to go, as those
  // before had none for one of its kind
  const searched = new Map<number, number>();
  // For each delimiter, how many before it a search can pass over: its run's
  // and those between a pair
  const jumps: number[] = [];
  let runStart = 0;
  let previousToken = -2;
  return (closer, at) => {
    jumps.push(0);
    if (delimiters[runStart].marker !== closer.marker || previousToken !== closer.token - 1) runStart = at;
    previousToken = closer.token;
    if (!closer.close) return -1;

    const kind = closer.marker * 6 + (closer.open ? 3 : 0) + closer.length % 3;
    const limit = searched.get(kind) ?? -1;
    const nearest = runStart - jumps[runStart] - 1;
    for (let from = nearest; from > limit; from -= jumps[from] + 1) {
      const opener = delimiters[from];
      if (opener.marker !== closer.marker || !opener.open || opener.end >= 0) continue;
      // The rule of three: a run that can both start and end emphasis pairs
      // only where the two runs' lengths don't add up to a multiple of 3,
      // but where each is one
      if ((opener.close || closer.open) && (opener.length + closer.length) % 3 === 0 && (opener.length % 3 !== 0 || closer.length % 3 !== 0)) continue;
      const past = from > 0 && !delimiters[from - 1].open ? jumps[from - 1] + 1 : 0;
      jumps[at] = at - from + past;
      jumps[from] = past;
      closer.open = false;
      opener.end = at;
      opener.close = false;
      // The run's next one starts its search anew
      previousToken = -2;
      return from;
    }
    searched.set(kind, nearest);
    return -1;
  };
}

export function pairDelimiters(state: StateInline): void {
  for (const delimiters of state.delimiterLists) delimiters.forEach(pairing(delimiters));
}

/** A mark that may start emphasis: its place in the list, and in its run,
 *  as 1 for the second _ of __ */
export interface OpenMark { at: number; marker: number; inRun: number }
// By list: a copy of the delimiters read so far, as pairing changes them, and
// those still open, the last the innermost
const readSoFar = new WeakMap<Delimiter[], { read: Delimiter[]; next: ReturnType<typeof pairing>; open: OpenMark[] }>();

/** The marks open where `state` is. One that ends emphasis closes those
 *  inside it too, as they pair with none after it. */
export function openMarks({ delimiters }: StateInline): readonly OpenMark[] {
  let so = readSoFar.get(delimiters);
  if (!so) {
    const read: Delimiter[] = [];
    readSoFar.set(delimiters, so = { read, next: pairing(read), open: [] });
  }
  const { read, next, open } = so;
  for (let at = read.length; at < delimiters.length; at++) {
    const mark = { ...delimiters[at] }, { marker, token } = mark;
    read.push(mark);
    const from = next(mark, at), last = open[open.length - 1];
    if (from >= 0) {
      while (open.length > 0 && open[open.length - 1].at >= from) open.pop();
    } else if (mark.open) open.push({ at, marker, inRun: last?.at === at - 1 && last.marker === marker && read[at - 1].token === token - 1 ? last.inRun + 1 : 0 });
  }
  return open;
}

function tag(state: StateInline, delimiter: Delimiter, type: string, name: string, nesting: -1 | 1, markup: string): void {
  const token = state.tokens[delimiter.token];
  token.type = type + (nesting === 1 ? '_open' : '_close');
  token.tag = name;
  token.nesting = nesting;
  token.markup = markup;
  token.content = '';
}

/** Turn each pair of * or _ into <em>, and two side by side into <strong> */
export function emphasisTags(state: StateInline): void {
  for (const delimiters of state.delimiterLists) {
    for (let i = delimiters.length - 1; i >= 0; i--) {
      const opener = delimiters[i];
      if (opener.marker !== UNDERSCORE && opener.marker !== STAR || opener.end === -1) continue;
      const closer = delimiters[opener.end];
      const outer = delimiters[i - 1];
      const strong = i > 0 && outer.end === opener.end + 1 && outer.marker === opener.marker
        && outer.token === opener.token - 1 && delimiters[opener.end + 1].token === closer.token + 1;
      const marker = String.fromCharCode(opener.marker);
      tag(state, opener, strong ? 'strong' : 'em', strong ? 'strong' : 'em', 1, strong ? marker + marker : marker);
      tag(state, closer, strong ? 'strong' : 'em', strong ? 'strong' : 'em', -1, strong ? marker + marker : marker);
      if (strong) {
        const [open, close, after] = [state.tokens[opener.token], state.tokens[closer.token], state.tokens[delimiters[opener.end + 1].token]];
        if (open.at && close.at && after.at) {
          open.at = [open.at[0] - 1, open.at[1]];
          close.at = [close.at[0], after.at[1]];
        }
        state.tokens[outer.token].content = '';
        state.tokens[delimiters[opener.end + 1].token].content = '';
        i--;
      }
    }
  }
}

/** Turn each pair of ~~ into <s> */
export function strikethroughTags(state: StateInline): void {
  const { tokens } = state;
  for (const delimiters of state.delimiterLists) {
    // The odd ~ of a run that ends one, which goes after the tag
    const odd: number[] = [];
    for (const opener of delimiters) {
      if (opener.marker !== TILDE || opener.end === -1) continue;
      const closer = delimiters[opener.end];
      tag(state, opener, 's', 's', 1, '~~');
      tag(state, closer, 's', 's', -1, '~~');
      const before = tokens[closer.token - 1];
      if (before.type === 'text' && before.content === '~') odd.push(closer.token - 1);
    }
    for (const at of odd.reverse()) {
      let last = at;
      while (tokens[last + 1]?.type === 's_close') last++;
      [tokens[at], tokens[last]] = [tokens[last], tokens[at]];
    }
  }
}

/** Join the text beside other text, and give each token its level, which
 *  the tags have changed */
export function joinText(state: StateInline): void {
  const { tokens } = state;
  let level = 0;
  let kept = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.nesting < 0) level--;
    token.level = level;
    if (token.nesting > 0) level++;
    const next = tokens[i + 1];
    if (token.type === 'text' && next?.type === 'text') next.content = token.content + next.content;
    else tokens[kept++] = token;
  }
  tokens.length = kept;
}
