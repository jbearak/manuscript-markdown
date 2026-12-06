// Mermaid timeline source (`timeline`) read into its sections, periods and
// events, token by token as Mermaid 12's timeline lexer reads it, in its
// rules' order, keywords in any case:
//
// - the header, with LR or TD after it for the direction;
// - `title` and a blank, then the title, to the line's end;
// - `section` and a blank, then its title, up to a colon or the line's end;
// - `: ` and an event, up to the next colon with a blank after it or the
//   line's end, so `10:30` in an event is text; it belongs to the period
//   before it, on its line or an earlier one;
// - anything else up to a colon, a # or the line's end is a time period.
//
// A line that is only a %% comment, and a %%{…}%% directive anywhere, are
// dropped, as Mermaid drops them before reading; # starts a comment where a
// statement could start or a period's text ends, though an entity code
// (#amp;) is text, as Mermaid reads entity codes first. A %% after text
// is text, as it is in Mermaid. accTitle and accDescr (one line, or several
// in braces) are read and dropped. Periods before the first section are in
// a group with no title. A colon Mermaid doesn't read (`2002 :` with no
// event, `10:30` in a period) and `timeline` past the header are errors,
// with their line.

import { decodeLabel, MermaidError } from './common';

export interface TimelinePeriod {
  label: string;
  events: string[];
}

export interface TimelineSection {
  /** None for periods before the first section */
  title?: string;
  periods: TimelinePeriod[];
}

export interface Timeline {
  title?: string;
  direction: 'LR' | 'TD';
  /** In the order written; a timeline with no sections is one with no title */
  sections: TimelineSection[];
}

/** The most periods, and the most events in all, a timeline may have */
export const MAX_PERIODS = 200;
export const MAX_EVENTS = 1000;

// Each rule from where it's tried (sticky), as the lexer has them
const COMMENT = /%%(?!\{)[^\n]*|[^}]%%[^\n]*/y;
const BLANKS = /\s+/y;
const HASH_COMMENT = /#(?!\w+;)[^\n]*/y;
const HEADER = /timeline(?:[ \t]+(LR|TD))?/iy;
const TITLE = /title\s[^\n]+/iy;
const ACC_TITLE = /accTitle\s*:\s*[^\n]*/iy;
const ACC_DESCR = /accDescr\s*:\s*[^\n]*/iy;
const ACC_DESCR_BLOCK = /accDescr\s*\{\s*[^}]*\}?/iy;
const SECTION = /section\s[^:\n]+/iy;
const EVENT = /:\s(?:[^:\n]|:(?!\s))+/y;
const PERIOD = /(?:[^#:\n]|#(?=\w+;))+/y;

/** Text as drawn: entity codes read, <br> a line break, and each line's
 *  runs of blanks one space, trimmed, as Mermaid wraps it */
function display(raw: string): string {
  return decodeLabel(raw).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).join('\n').replace(/^\n+|\n+$/g, '');
}

/** The timeline `source` holds, its header on line `firstLine` */
export function parseTimeline(source: string, firstLine = 1): Timeline {
  // Directives and comment lines out, their line breaks kept
  const src = source.replace(/\r\n?/g, '\n')
    .replace(/%%\{[\s\S]*?\}%%/g, m => m.replace(/[^\n]/g, ''))
    .replace(/^[ \t]*%%(?!\{)[^\n]+/gm, '');
  const timeline: Timeline = { direction: 'LR', sections: [] };
  let section: TimelineSection | undefined;
  let last: TimelinePeriod | undefined;
  let periods = 0, events = 0;
  let pos = 0, line = firstLine;

  const take = (re: RegExp): RegExpExecArray | undefined => {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) return undefined;
    for (let i = pos; i < re.lastIndex; i++) if (src.charCodeAt(i) === 10) line++;
    pos = re.lastIndex;
    return m;
  };
  const unexpected = (): never => {
    const end = src.indexOf('\n', pos);
    throw new MermaidError('Unexpected "' + src.slice(pos, end < 0 ? undefined : end).trim() + '"', line);
  };

  take(BLANKS);
  const header = take(HEADER);
  if (!header) unexpected();
  if (header![1]) timeline.direction = header![1].toUpperCase() as 'LR' | 'TD';
  let m: RegExpExecArray | undefined;
  while (pos < src.length) {
    if (take(COMMENT) || take(BLANKS) || take(HASH_COMMENT)) continue;
    // Where a statement starts, a blank before it already skipped
    const at = line;
    if (take(HEADER)) {
      throw new MermaidError('Unexpected "timeline"', at);
    } else if ((m = take(TITLE))) {
      timeline.title = display(m[0].slice(6));
    } else if (take(ACC_TITLE) || take(ACC_DESCR) || take(ACC_DESCR_BLOCK)) {
      // Read and dropped
    } else if ((m = take(SECTION))) {
      section = { title: display(m[0].slice(8)), periods: [] };
      timeline.sections.push(section);
    } else if ((m = take(EVENT))) {
      if (!last) throw new MermaidError('An event needs a time period before it', at);
      if (++events > MAX_EVENTS) throw new MermaidError('Too many events to draw (at most ' + MAX_EVENTS + ')', at);
      last.events.push(display(m[0].slice(2)));
    } else if ((m = take(PERIOD))) {
      if (++periods > MAX_PERIODS) throw new MermaidError('Too many time periods to draw (at most ' + MAX_PERIODS + ')', at);
      if (!section) {
        section = { periods: [] };
        timeline.sections.push(section);
      }
      last = { label: display(m[0]), events: [] };
      section.periods.push(last);
    } else {
      unexpected();
    }
  }
  return timeline;
}
