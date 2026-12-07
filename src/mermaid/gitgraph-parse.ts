// Mermaid Git graph source (`gitGraph`) read into its branches and commits,
// as Mermaid 12's grammar and its database read it. Tokens, as its lexer
// has them: a quoted string ("…" or '…', a backslash escaping the next
// character); `id:`, `msg:`, `tag:`, `type:`, `order:` and `parent:`; a
// word of letters, digits and _ with - . / inside it, which is a keyword
// where it is one (`commit`, `NORMAL`, `LR`…), or a number (12, 1.5), and
// so must be quoted to name a branch; a colon. `order:` takes a number as
// Mermaid writes one (no leading 0), once. Blanks, %% comments and %%{…}%%
// directives are dropped. Each statement is a line:
//
// - the header: `gitGraph`, then `:` or LR, TB or BT and `:`, or nothing;
// - `commit` with `id:`, `msg:` (or a bare string), `tag:` (several) and
//   `type: NORMAL|REVERSE|HIGHLIGHT`, in any order;
// - `branch name` with `order: n`; `checkout name` or `switch name`;
// - `merge name` with `id:`, `tag:` and `type:`;
// - `cherry-pick` with `id:`, `parent:` and `tag:`;
// - `title …`, `accTitle: …` and `accDescr` (a line, or several in braces).
//
// What a statement does is Mermaid's: a commit goes on the current branch
// after its head; a branch starts at the current head and becomes current;
// a merge is a commit with the merged branch's head as a second parent; a
// cherry-pick is one with the picked commit as its second, and a tag
// naming it unless it has tags of its own. Mermaid's checks are errors
// naming the line: a branch made twice, a checkout or merge of one that
// doesn't exist, a merge into itself or of a branch at the same commit, a
// merge's id already taken, and a cherry-pick of a commit that doesn't
// exist, is on the current branch, or is a merge without its parent:.
// Two commits may have the same id, as in Mermaid's own example: each is
// drawn, and the id refers to the later one, as Mermaid's map of ids does,
// a branch's head too, since Mermaid keeps a head as its id.
// A commit without an id gets one as Mermaid's do, its number, a dash and
// seven hex digits, here the same each time.

import { MermaidError } from './common';
import type { DiagramConfig } from './diagram-config';

export type CommitShape = 'NORMAL' | 'REVERSE' | 'HIGHLIGHT' | 'MERGE' | 'CHERRY_PICK';

export interface GitCommit {
  id: string;
  /** What made it */
  kind: 'COMMIT' | 'MERGE' | 'CHERRY_PICK';
  /** How it's drawn: its type:, or a merge's or cherry-pick's own */
  shape: CommitShape;
  tags: string[];
  /** Indexes in `commits`: the head it follows, then a merged or picked one */
  parents: number[];
  branch: string;
  /** Whether its id is drawn: not a cherry-pick's, nor a merge's not given */
  showLabel: boolean;
}

export interface GitBranch {
  name: string;
  order: number;
}

export interface GitGraph {
  direction: 'LR' | 'TB' | 'BT';
  title?: string;
  /** In the order they're drawn: by order, stable */
  branches: GitBranch[];
  /** In the order written */
  commits: GitCommit[];
  showBranches: boolean;
  showCommitLabel: boolean;
  rotateCommitLabel: boolean;
  parallelCommits: boolean;
}

/** The most commits, and branches, a graph may have */
export const MAX_COMMITS = 500;
export const MAX_BRANCHES = 100;

interface Token {
  kind: 'string' | 'key' | 'word' | 'colon';
  text: string;
  /** A string's value, a key's name without its colon */
  value: string;
  line: number;
}

const KEYWORDS = new Set(['gitGraph', 'commit', 'branch', 'merge', 'checkout', 'switch', 'cherry-pick', 'NORMAL', 'REVERSE', 'HIGHLIGHT', 'LR', 'TB', 'BT']);
const TYPES = new Set(['NORMAL', 'REVERSE', 'HIGHLIGHT']);

// Each rule from where it's tried (sticky)
const BLANKS = /[\t ]+/y;
const DIRECTIVE = /%%\{[\s\S]*?\}%%/y;
const COMMENT = /%%[^\n]*/y;
const TITLE = /title(?:[\t ][^\n]*?(?=%%)|[\t ][^\n]*|(?=\n|$))/y;
const ACC_TITLE = /accTitle[\t ]*:[^\n]*/y;
const ACC_DESCR = /accDescr(?:[\t ]*:[^\n]*|\s*\{[^}]*\})/y;
const STRING = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/y;
const KEY = /(id|msg|tag|type|order|parent):/y;
const WORD = /\w(?:[-./\w]*[-\w])?/y;

/** A quoted string's text, its escapes read as Langium reads them: \n a
 *  line break and so on, any other character itself */
function unescape(text: string): string {
  const named: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', 0: '\0' };
  return text.replace(/\\([\s\S])/g, (_, c: string) => named[c] ?? c);
}

/** Seven hex digits for commit `seq`, the same each time */
function madeUpId(seq: number): string {
  let h = (seq + 1) * 0x9e3779b1;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return seq + '-' + ((h ^ (h >>> 15)) >>> 0).toString(16).padStart(8, '0').slice(0, 7);
}

/** The Git graph `source` holds, its header on line `firstLine`, with the
 *  settings and title its front matter or directives give it */
export function parseGitGraph(source: string, firstLine = 1, config?: DiagramConfig): GitGraph {
  const settings = config?.settings ?? new Map<string, string>();
  const flag = (key: string, fallback: boolean) => settings.has(key) ? settings.get(key) === 'true' : fallback;
  const mainName = settings.get('mainBranchName') || 'main';
  const mainOrder = Number(settings.get('mainBranchOrder') ?? 0) || 0;
  const graph: GitGraph = {
    direction: 'LR', title: config?.title, branches: [], commits: [],
    showBranches: flag('showBranches', true), showCommitLabel: flag('showCommitLabel', true),
    rotateCommitLabel: flag('rotateCommitLabel', true), parallelCommits: flag('parallelCommits', false),
  };

  // Lines of tokens
  const src = source.replace(/\r\n?/g, '\n');
  const lastClose = src.lastIndexOf('}%%');
  const lines: Token[][] = [];
  let tokens: Token[] = [];
  let pos = 0, line = firstLine;
  const take = (re: RegExp): RegExpExecArray | undefined => {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) return undefined;
    for (let i = pos; i < re.lastIndex; i++) if (src.charCodeAt(i) === 10) line++;
    pos = re.lastIndex;
    return m;
  };
  const endLine = () => { if (tokens.length) lines.push(tokens); tokens = []; };
  // A line's start, or just after the header on its line (gitGraph, with a
  // direction and colon or a colon), where a title or acc line may be
  const lineOpen = () => !tokens.length || (!lines.length && tokens[0].text === 'gitGraph' && (
    tokens.length === 1 || (tokens.length === 2 && tokens[1].kind === 'colon')
    || (tokens.length === 3 && /^(LR|TB|BT)$/.test(tokens[1].text) && tokens[2].kind === 'colon')));
  let m: RegExpExecArray | undefined;
  while (pos < src.length) {
    const at = line;
    // A directive only where a }%% follows, so an unclosed one is a
    // comment and isn't scanned to the end again from each line
    if (take(BLANKS) || (lastClose > pos && take(DIRECTIVE)) || take(COMMENT)) continue;
    if (src[pos] === '\n') { pos++; line++; endLine(); continue; }
    if (lineOpen() && (m = take(TITLE))) {
      graph.title = m[0].slice(5).trim().replace(/[\t ]{2,}/g, ' ') || undefined;
    } else if (lineOpen() && (take(ACC_TITLE) || take(ACC_DESCR))) {
      // Read and dropped
    } else if ((m = take(STRING))) {
      tokens.push({ kind: 'string', text: m[0], value: unescape(m[0].slice(1, -1)), line: at });
    } else if ((m = take(KEY))) {
      tokens.push({ kind: 'key', text: m[0], value: m[1], line: at });
    } else if ((m = take(WORD))) {
      tokens.push({ kind: 'word', text: m[0], value: m[0], line: at });
    } else if (src[pos] === ':') {
      pos++;
      tokens.push({ kind: 'colon', text: ':', value: ':', line: at });
    } else {
      throw new MermaidError('Unexpected "' + src[pos] + '"', at);
    }
  }
  endLine();

  const unexpected = (t: Token): never => { throw new MermaidError('Unexpected "' + t.text + '"', t.line); };

  // The header
  const head = lines.shift();
  if (!head || head[0].text !== 'gitGraph') throw new MermaidError('Expected "gitGraph"', head?.[0].line ?? firstLine);
  let i = 1;
  if (head[i] && /^(LR|TB|BT)$/.test(head[i].text) && head[i].kind === 'word') {
    graph.direction = head[i].text as GitGraph['direction'];
    i++;
    if (head[i]?.kind !== 'colon') throw new MermaidError('Expected ":" after "' + graph.direction + '"', head[0].line);
  }
  if (head[i]?.kind === 'colon') i++;
  // Statements may follow the header on its line, as the grammar has it
  if (i < head.length) lines.unshift(head.slice(i));

  // The database
  const branchOrder = new Map<string, number>([[mainName, mainOrder]]);
  // Each branch's head by its id, found when used, as Mermaid finds it, so
  // the latest commit with that id is the head
  const heads = new Map<string, string | undefined>([[mainName, undefined]]);
  const byId = new Map<string, number>();
  let current = mainName;
  const headOf = (branch: string) => {
    const id = heads.get(branch);
    return id === undefined ? undefined : byId.get(id);
  };
  const add = (c: Omit<GitCommit, 'id'> & { id?: string }, at: number): void => {
    if (graph.commits.length >= MAX_COMMITS) throw new MermaidError('Too many commits to draw (at most ' + MAX_COMMITS + ')', at);
    const seq = graph.commits.length;
    const commit = { ...c, id: c.id ?? madeUpId(seq) };
    graph.commits.push(commit);
    byId.set(commit.id, seq);
    heads.set(current, commit.id);
  };

  for (const stmt of lines) {
    const [first] = stmt;
    const at = first.line;
    if (first.kind !== 'word' || !KEYWORDS.has(first.text)) unexpected(first);
    // Its options, each a key and a value, in any order
    const options = (allowed: string[], from: number) => {
      const out: Array<{ key: string; value: string }> = [];
      let bare: string | undefined;
      for (let k = from; k < stmt.length; k++) {
        const t = stmt[k];
        if (t.kind === 'string' && allowed.includes('msg')) { bare = t.value; continue; }
        if (t.kind !== 'key' || !allowed.includes(t.value)) unexpected(t);
        // order: once, as the grammar has it; the rest any number of times
        if (t.value === 'order' && out.some(o => o.key === 'order')) unexpected(t);
        const v = stmt[k + 1];
        if (!v) throw new MermaidError('Expected a value after "' + t.text + '"', at);
        const ok = t.value === 'type' ? v.kind === 'word' && TYPES.has(v.text)
          : t.value === 'order' ? v.kind === 'word' && /^(?:0|[1-9]\d*)$/.test(v.text)
            : v.kind === 'string';
        if (!ok) unexpected(v);
        out.push({ key: t.value, value: v.value });
        k++;
      }
      return { out, bare };
    };
    const name = (): string => {
      const t = stmt[1];
      if (!t) throw new MermaidError('Expected a branch name after "' + first.text + '"', at);
      // A number (12, 1.5) is Mermaid's number token, not a name
      if (t.kind === 'string' || (t.kind === 'word' && !KEYWORDS.has(t.text) && !/^\d+(?:\.\d+)?$/.test(t.text))) return t.value;
      return unexpected(t);
    };
    const last = (opts: Array<{ key: string; value: string }>, key: string) => opts.filter(o => o.key === key).pop()?.value;

    switch (first.text) {
      case 'commit': {
        const { out } = options(['id', 'msg', 'tag', 'type'], 1);
        const prev = headOf(current);
        add({
          id: last(out, 'id') || undefined, kind: 'COMMIT', shape: (last(out, 'type') ?? 'NORMAL') as CommitShape,
          tags: out.filter(o => o.key === 'tag').map(o => o.value), parents: prev === undefined ? [] : [prev],
          branch: current, showLabel: true,
        }, at);
        break;
      }
      case 'branch': {
        const branch = name();
        const { out } = options(['order'], 2);
        if (heads.has(branch)) throw new MermaidError('Branch "' + branch + '" already exists: switch to it with "checkout ' + branch + '"', at);
        if (heads.size >= MAX_BRANCHES) throw new MermaidError('Too many branches to draw (at most ' + MAX_BRANCHES + ')', at);
        heads.set(branch, heads.get(current));
        branchOrder.set(branch, Number(last(out, 'order') ?? 0));
        current = branch;
        break;
      }
      case 'checkout': case 'switch': {
        const branch = name();
        options([], 2);
        if (!heads.has(branch)) throw new MermaidError('There is no branch "' + branch + '" to check out: create it with "branch ' + branch + '"', at);
        current = branch;
        break;
      }
      case 'merge': {
        const other = name();
        const { out } = options(['id', 'tag', 'type'], 2);
        const id = last(out, 'id');
        const mine = headOf(current), theirs = heads.has(other) ? headOf(other) : undefined;
        if (current === other) throw new MermaidError('Can\'t merge branch "' + other + '" into itself', at);
        if (mine !== undefined && theirs !== undefined && graph.commits[mine].branch === other) {
          throw new MermaidError('Branch "' + current + '" has no commits of its own to merge "' + other + '" into', at);
        }
        if (mine === undefined) throw new MermaidError('Branch "' + current + '" has no commits to merge into', at);
        if (!heads.has(other)) throw new MermaidError('There is no branch "' + other + '" to merge', at);
        if (theirs === undefined) throw new MermaidError('Branch "' + other + '" has no commits to merge', at);
        if (mine === theirs) throw new MermaidError('Branches "' + current + '" and "' + other + '" are at the same commit: there is nothing to merge', at);
        if (id && byId.has(id)) throw new MermaidError('A commit with id "' + id + '" already exists', at);
        add({
          id: id || undefined, kind: 'MERGE', shape: (last(out, 'type') ?? 'MERGE') as CommitShape,
          tags: out.filter(o => o.key === 'tag').map(o => o.value), parents: [mine, theirs], branch: current, showLabel: !!id,
        }, at);
        break;
      }
      case 'cherry-pick': {
        const { out } = options(['id', 'tag', 'parent'], 1);
        const id = last(out, 'id') ?? '', parent = last(out, 'parent');
        if (!id) throw new MermaidError('cherry-pick needs the id: of a commit', at);
        const source = byId.get(id);
        if (source === undefined) throw new MermaidError('There is no commit "' + id + '" to cherry-pick', at);
        const picked = graph.commits[source];
        if (parent && !picked.parents.some(p => graph.commits[p].id === parent)) {
          throw new MermaidError('Commit "' + parent + '" isn\'t a parent of "' + id + '"', at);
        }
        if (picked.kind === 'MERGE' && !parent) throw new MermaidError('Cherry-picking merge commit "' + id + '" needs its parent:', at);
        if (picked.branch === current) throw new MermaidError('Commit "' + id + '" is already on branch "' + current + '"', at);
        const mine = headOf(current);
        if (mine === undefined) throw new MermaidError('Branch "' + current + '" has no commits to cherry-pick onto', at);
        const tags = out.filter(o => o.key === 'tag').map(o => o.value);
        add({
          kind: 'CHERRY_PICK', shape: 'CHERRY_PICK', parents: [mine, source], branch: current, showLabel: false,
          tags: tags.length ? tags.filter(Boolean) : ['cherry-pick:' + id + (picked.kind === 'MERGE' ? '|parent:' + parent : '')],
        }, at);
        break;
      }
      default:
        unexpected(first);
    }
  }

  graph.branches = [...branchOrder].map(([name, order]) => ({ name, order })).sort((a, b) => a.order - b.order);
  return graph;
}
