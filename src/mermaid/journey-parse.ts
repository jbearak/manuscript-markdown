// Mermaid user journey source (`journey`) read into its tasks, as Mermaid
// 12's journey lexer reads it, keywords in any case: `title text`;
// `section name`; tasks `Task name: score: Actor, Actor`, where a second
// colon's text and empty actor names are dropped (Mermaid keeps the
// empty ones, as unnamed actors); accTitle and accDescr (one line, or
// several in braces), read and dropped. A statement may follow `journey`
// on its line. `#` starts a comment, but for an entity code such as
// #amp;, which Mermaid reads before its lexer does; `%%` starts one too,
// anywhere on a line (Mermaid drops only whole lines of them, and reads a
// later `%%` as part of a name). `;` is an error, as in Mermaid, and so
// is a line Mermaid's lexer reads as `journey`, `:` or a name with no
// colon after it. As there, a line starting with `title ` is the title,
// whatever follows. A score is any number JavaScript's Number reads, as
// Mermaid's is; one that isn't a number, or is blank, is an error.

import { decodeLabel, MermaidError } from './common';

export interface JourneyTask {
  name: string;
  score: number;
  /** As written, one dot each, a name written twice twice */
  actors: string[];
  /** Where it's in none, it's before the first */
  section?: string;
}

export interface JourneyChart {
  title?: string;
  tasks: JourneyTask[];
  /** Every task's actors, each once, sorted as Mermaid sorts them */
  actors: string[];
}

/** The most tasks a journey may have: they stand in one row */
export const MAX_TASKS = 200;
/** The most actors a journey may have, each a row of its legend */
export const MAX_ACTORS = 100;

// A run of text, which an entity code doesn't end, without or with colons
const NAME = /(?:#\w+;|%(?!%)|[^#:\n;%])+/y;
const TEXT = '(?:#\\w+;|%(?!%)|[^#\\n;%])*';
// What Mermaid's lexer reads where a statement starts, each from where
// it's tried (sticky)
const TITLE = new RegExp('title[^\\S\\n]' + TEXT, 'iy');
const SECTION = /section[^\S\n](?:#\w+;|%(?!%)|[^#:\n;%])+/iy;
const ACC_TITLE = /accTitle[\t ]*:[^\n]*/iy;
const ACC_DESCR = /accDescr(?:[\t ]*:[^\n]*|\s*\{[^}]*\}?)/iy;
const DATA = new RegExp(':' + TEXT, 'y');
// Blanks, and a comment to its line's end
const HIDDEN = /(?:[^\S\n]+|%%[^\n]*|#(?!\w+;)[^\n]*)+/y;

/** The user journey `source` holds, its header on line `firstLine` */
export function parseJourney(source: string, firstLine = 1): JourneyChart {
  const src = source.replace(/\r\n?/g, '\n');
  const chart: JourneyChart = { tasks: [], actors: [] };
  const actors = new Set<string>();
  let section: string | undefined;
  let pos = 0, line = firstLine;

  /** What `re` reads at the cursor, which moves past it */
  const take = (re: RegExp): string | undefined => {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) return undefined;
    for (let i = pos; i < re.lastIndex; i++) if (src.charCodeAt(i) === 10) line++;
    pos = re.lastIndex;
    return m[0];
  };
  const unexpected = (): never => {
    const end = src.indexOf('\n', pos);
    throw new MermaidError('Unexpected "' + src.slice(pos, end < 0 ? undefined : end).trim() + '"', line);
  };
  const oneLine = (raw: string) => decodeLabel(raw.trim()).replace(/\s*\n\s*/g, ' ');

  take(/\s*/y);
  if (take(/journey/iy) === undefined) unexpected();
  for (;;) {
    take(HIDDEN);
    if (pos >= src.length) break;
    if (src[pos] === '\n') { take(/\n/y); continue; }
    let m: string | undefined;
    // The keyword only as a whole word, as Mermaid's lexer reads it
    if (/^journey\b/i.test(src.slice(pos, pos + 8))) unexpected();
    if ((m = take(TITLE)) !== undefined) {
      chart.title = oneLine(m.slice(6)) || undefined;
    } else if ((m = take(SECTION)) !== undefined) {
      section = decodeLabel(m.slice(8).trim());
    } else if (take(ACC_TITLE) !== undefined) {
      // Dropped
    } else if ((m = take(ACC_DESCR)) !== undefined) {
      // Dropped; after braces, a statement may follow on the line
      if (m.endsWith('}')) continue;
    } else if ((m = take(NAME)) !== undefined) {
      const at = line;
      const name = decodeLabel(m.trim());
      const data = take(DATA);
      if (data === undefined) throw new MermaidError('Expected a colon and a score after "' + name.replace(/\n/g, ' ') + '"', at);
      const [scoreText, people] = data.slice(1).split(':');
      const score = Number(scoreText);
      if (scoreText.trim() === '' || !Number.isFinite(score)) {
        throw new MermaidError('"' + name.replace(/\n/g, ' ') + '" has the score "' + scoreText.trim() + '"; a score is a number from 1 to 5', at);
      }
      if (chart.tasks.length >= MAX_TASKS) throw new MermaidError('Too many tasks to draw (at most ' + MAX_TASKS + ')', at);
      const names = people === undefined ? [] : people.split(',').map(oneLine).filter(a => a !== '');
      for (const a of names) {
        actors.add(a);
        if (actors.size > MAX_ACTORS) throw new MermaidError('Too many actors to draw (at most ' + MAX_ACTORS + ')', at);
      }
      chart.tasks.push({ name, score, actors: names, section });
    } else {
      unexpected();
    }
    take(HIDDEN);
    if (pos < src.length && src[pos] !== '\n') unexpected();
  }
  chart.actors = [...actors].sort();
  return chart;
}
