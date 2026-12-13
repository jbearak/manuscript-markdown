import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { convertDocx } from '../converter';
import { convertMdToDocx } from '../md-to-docx';
import { contrastRatio, MermaidError } from './common';
import { diagramConfig } from './diagram-config';
import { MAX_BRANCHES, MAX_COMMITS, parseGitGraph, type GitGraph } from './gitgraph-parse';
import { renderGitGraph } from './gitgraph-render';
import { renderMermaid } from './index';
import { sceneToPng } from './raster';
import type { Scene, Shape } from './scene';
import { textWidth } from './text-metrics';
import { THEME } from './theme';

const G = THEME.git;
const error = (source: string) => { const r = renderMermaid(source); return r.ok ? '' : r.error; };
const draw = (source: string): Scene => {
  const r = renderMermaid(source);
  if (!r.ok) throw new Error(r.error);
  return r.diagram.scene;
};
const ids = (g: GitGraph) => g.commits.map(c => c.id);
type Text = Extract<Shape, { kind: 'text' }>;
type Circle = Extract<Shape, { kind: 'ellipse' }>;
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text');
const textOf = (s: Scene, label: string) => {
  const t = texts(s).find(x => x.lines.join(' ') === label);
  if (!t) throw new Error('no text ' + label + ' in ' + texts(s).map(x => x.lines.join(' ')).join(' | '));
  return t;
};
/** Each commit's bullet: a circle of the commit radius, or a highlight's square */
const bullets = (s: Scene) => s.shapes.filter((x): x is Circle => x.kind === 'ellipse' && x.rx === G.commitRadius);
const numbers = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);
/** The arrows between commits: the thick paths */
const arrows = (s: Scene) => s.shapes.filter((x): x is Extract<Shape, { kind: 'path' }> => x.kind === 'path' && x.paint.strokeWidth === G.arrowWidth);

/** The corners of text `t` as drawn, turned where it's turned */
function textCorners(t: Text): Array<[number, number]> {
  const w = Math.max(...t.lines.map(l => textWidth(l, t.size, t.bold)));
  const left = t.anchor === 'start' ? t.x : t.anchor === 'middle' ? t.x - w / 2 : t.x - w;
  const half = t.lines.length * t.lineHeight / 2;
  const a = (t.rotate ?? 0) * Math.PI / 180, c = Math.cos(a), n = Math.sin(a);
  return ([[left, t.y - half], [left + w, t.y - half], [left + w, t.y + half], [left, t.y + half]] as Array<[number, number]>)
    .map(([x, y]) => [t.x + (x - t.x) * c - (y - t.y) * n, t.y + (x - t.x) * n + (y - t.y) * c]);
}

/** Every shape and text of `s` within its picture */
function expectInside(s: Scene) {
  const inside = (x: number, y: number) => {
    expect(x).toBeGreaterThanOrEqual(-0.01);
    expect(y).toBeGreaterThanOrEqual(-0.01);
    expect(x).toBeLessThanOrEqual(s.width + 0.01);
    expect(y).toBeLessThanOrEqual(s.height + 0.01);
  };
  for (const x of s.shapes) {
    if (x.kind === 'path') { const n = numbers(x.d); for (let i = 0; i < n.length; i += 2) inside(n[i], n[i + 1]); }
    else if (x.kind === 'polygon') for (const p of x.points) inside(...p);
    else if (x.kind === 'line') { inside(x.x1, x.y1); inside(x.x2, x.y2); }
    else if (x.kind === 'rect') { inside(x.x, x.y); inside(x.x + x.w, x.y + x.h); }
    else if (x.kind === 'ellipse') { inside(x.cx - x.rx, x.cy - x.ry); inside(x.cx + x.rx, x.cy + x.ry); }
    else for (const p of textCorners(x)) inside(...p);
  }
}

const BASIC = 'gitGraph\n   commit\n   commit\n   branch develop\n   checkout develop\n   commit\n   commit\n   checkout main\n   merge develop\n   commit\n   commit';
const CHERRY = 'gitGraph\n  commit id: "ZERO"\n  branch develop\n  branch release\n  commit id:"A"\n  checkout main\n  commit id:"ONE"\n  checkout develop\n  commit id:"B"\n  checkout main\n  merge develop id:"MERGE"\n  commit id:"TWO"\n  checkout release\n  cherry-pick id:"MERGE" parent:"B"\n  commit id:"THREE"\n  checkout develop\n  commit id:"C"';
const NICE = 'gitGraph\n  commit id: "1"\n  commit id: "2"\n  branch nice_feature\n  checkout nice_feature\n  commit id: "3"\n  checkout main\n  commit id: "4"\n  checkout nice_feature\n  branch very_nice_feature\n  checkout very_nice_feature\n  commit id: "5"\n  checkout main\n  commit id: "6"\n  checkout nice_feature\n  commit id: "7"\n  checkout main\n  merge nice_feature id: "customID" tag: "customTag" type: REVERSE\n  checkout very_nice_feature\n  commit id: "8"\n  checkout main\n  commit id: "9"';

describe('git graphs: reading', () => {
  it('reads commits with an id, a message, tags and a type, in any order', () => {
    const g = parseGitGraph('gitGraph\n  commit\n  commit id: "Alpha" tag: "v1" type: HIGHLIGHT\n  commit type:REVERSE id:"B" tag:"x" tag:\'y\'\n  commit "a message"\n  commit msg: "another"');
    expect(g.direction).toBe('LR');
    expect(g.commits.map(c => [c.branch, c.kind, c.shape, c.tags])).toEqual([
      ['main', 'COMMIT', 'NORMAL', []],
      ['main', 'COMMIT', 'HIGHLIGHT', ['v1']],
      ['main', 'COMMIT', 'REVERSE', ['x', 'y']],
      ['main', 'COMMIT', 'NORMAL', []],
      ['main', 'COMMIT', 'NORMAL', []],
    ]);
    expect(ids(g).slice(1, 3)).toEqual(['Alpha', 'B']);
    // Commits without an id get one, as Mermaid's do: their number, a dash and seven hex digits
    expect(g.commits[0].id).toMatch(/^0-[0-9a-f]{7}$/);
    expect(g.commits.map(c => c.parents)).toEqual([[], [0], [1], [2], [3]]);
  });

  it('reads branches, checkout and switch, and quoted branch names', () => {
    const g = parseGitGraph('gitGraph\n  commit\n  branch develop\n  commit\n  branch "cherry-pick"\n  commit\n  switch main\n  commit\n  checkout "develop"\n  commit\n  branch feature/a-1.x\n  commit');
    expect(g.commits.map(c => c.branch)).toEqual(['main', 'develop', 'cherry-pick', 'main', 'develop', 'feature/a-1.x']);
    expect(g.commits.map(c => c.parents)).toEqual([[], [0], [1], [0], [1], [4]]);
    expect(g.branches.map(b => b.name)).toEqual(['main', 'develop', 'cherry-pick', 'feature/a-1.x']);
  });

  it('orders branches as Mermaid does: by order, the rest at 0 in the order written', () => {
    const order = (src: string, fm?: string) => parseGitGraph(src, 1, diagramConfig('gitGraph', fm, src)).branches.map(b => b.name);
    expect(order('gitGraph\n  commit\n  branch test1 order: 3\n  branch test2 order: 2\n  branch test3 order: 1')).toEqual(['main', 'test3', 'test2', 'test1']);
    expect(order('gitGraph\n  commit\n  branch test1 order: 3\n  branch test2\n  branch test3\n  branch test4 order: 1', 'config:\n  gitGraph:\n    mainBranchOrder: 2'))
      .toEqual(['test2', 'test3', 'test4', 'main', 'test1']);
  });

  it('reads merges with an id, tags and a type, and cherry-picks with a parent', () => {
    const g = parseGitGraph(NICE);
    const merge = g.commits.find(c => c.id === 'customID')!;
    expect(merge).toMatchObject({ kind: 'MERGE', shape: 'REVERSE', tags: ['customTag'], branch: 'main', showLabel: true });
    expect(merge.parents.map(p => g.commits[p].id)).toEqual(['6', '7']);
    const plain = parseGitGraph(BASIC).commits.find(c => c.kind === 'MERGE')!;
    expect(plain).toMatchObject({ shape: 'MERGE', showLabel: false });

    const c = parseGitGraph(CHERRY);
    const pick = c.commits.find(x => x.kind === 'CHERRY_PICK')!;
    expect(pick).toMatchObject({ branch: 'release', shape: 'CHERRY_PICK', tags: ['cherry-pick:MERGE|parent:B'], showLabel: false });
    expect(pick.parents.map(p => c.commits[p].id)).toEqual(['A', 'MERGE']);
    // Its own tags in place of the one made for it; an empty one, none
    expect(parseGitGraph('gitGraph\n  commit id: "a"\n  branch b\n  commit\n  cherry-pick id: "a" tag: "picked"').commits[2].tags).toEqual(['picked']);
    expect(parseGitGraph('gitGraph\n  commit id: "a"\n  branch b\n  commit\n  cherry-pick id: "a" tag: ""').commits[2].tags).toEqual([]);
    expect(parseGitGraph('gitGraph\n  commit id: "a"\n  branch b\n  commit\n  cherry-pick id: "a"').commits[2].tags).toEqual(['cherry-pick:a']);
  });

  it('reads the direction, a title, and drops comments, directives and accessibility lines', () => {
    for (const [header, dir] of [['gitGraph', 'LR'], ['gitGraph:', 'LR'], ['gitGraph :', 'LR'], ['gitGraph LR:', 'LR'], ['gitGraph TB:', 'TB'], ['gitGraph BT :', 'BT']]) {
      expect(parseGitGraph(header + '\n  commit').direction, header).toBe(dir as GitGraph['direction']);
    }
    const g = parseGitGraph('gitGraph\n  title Release flow\n  accTitle: a\n  accDescr: b\n  accDescr {\n  c\n  }\n  %% a comment\n  %%{init: {"theme": "base"}}%%\n  commit %% after\n  commit');
    expect(g.title).toBe('Release flow');
    expect(g.commits).toHaveLength(2);
    expect(parseGitGraph('gitGraph\n  commit', 1, { title: 'From front matter', settings: new Map() }).title).toBe('From front matter');
  });

  it('keeps commits written with the same id apart, as Mermaid draws the later one, referring to the latest', () => {
    // Mermaid's own example names two commits "Boston"
    const g = parseGitGraph('gitGraph\n  commit id: "x"\n  branch b\n  commit id: "y"\n  checkout main\n  commit id: "x"\n  checkout b\n  cherry-pick id: "x"');
    expect(ids(g)).toEqual(['x', 'y', 'x', expect.stringMatching(/^3-/)]);
    expect(g.commits[3].parents).toEqual([1, 2]);
  });

  it('refuses what Mermaid refuses, naming the line', () => {
    expect(error('gitGraph\n  commit\n  checkout develop')).toBe('There is no branch "develop" to check out: create it with "branch develop" (line 3)');
    expect(error('gitGraph\n  commit\n  branch a\n  branch a')).toBe('Branch "a" already exists: switch to it with "checkout a" (line 4)');
    expect(error('gitGraph\n  commit\n  merge main')).toBe('Can\'t merge branch "main" into itself (line 3)');
    expect(error('gitGraph\n  commit\n  branch b\n  merge main')).toBe('Branch "b" has no commits of its own to merge "main" into (line 4)');
    expect(error('gitGraph\n  branch b\n  commit\n  checkout main\n  merge b')).toBe('Branch "main" has no commits to merge into (line 5)');
    expect(error('gitGraph\n  commit\n  merge nope')).toBe('There is no branch "nope" to merge (line 3)');
    expect(error('gitGraph\n  commit\n  branch b\n  checkout main\n  branch c\n  checkout b\n  merge c')).toBe('Branches "b" and "c" are at the same commit: there is nothing to merge (line 7)');
    expect(error('gitGraph\n  commit\n  branch b\n  branch c\n  checkout b\n  commit\n  checkout c\n  merge main')).toBe('Branch "c" has no commits of its own to merge "main" into (line 8)');
    expect(error('gitGraph\n  commit id: "x"\n  branch b\n  commit\n  checkout main\n  merge b id: "x"')).toBe('A commit with id "x" already exists (line 6)');
    expect(error('gitGraph\n  commit\n  cherry-pick id: "nope"')).toBe('There is no commit "nope" to cherry-pick (line 3)');
    expect(error('gitGraph\n  commit\n  cherry-pick')).toBe('cherry-pick needs the id: of a commit (line 3)');
    expect(error('gitGraph\n  commit id: "a"\n  cherry-pick id: "a"')).toBe('Commit "a" is already on branch "main" (line 3)');
    expect(error('gitGraph\n  commit id: "a"\n  branch b\n  commit id: "x"\n  checkout a2\n  cherry-pick id: "x"')).toMatch(/line 5/);
    expect(error('gitGraph\n  commit id: "a"\n  commit id: "b"\n  branch c\n  commit\n  cherry-pick id: "b" parent: "zz"')).toBe('Commit "zz" isn\'t a parent of "b" (line 6)');
    expect(error(CHERRY.replace(' parent:"B"', ''))).toBe('Cherry-picking merge commit "MERGE" needs its parent: (line 14)');
    expect(error('gitGraph\n  branch b\n  checkout main\n  commit id: "a"\n  checkout b\n  cherry-pick id: "a"')).toBe('Branch "b" has no commits to cherry-pick onto (line 6)');
  });

  it('refuses what Mermaid\'s grammar refuses, on its line', () => {
    expect(error('gitGraph\n  commit id: unquoted')).toBe('Unexpected "unquoted" (line 2)');
    expect(error('gitGraph\n  commit type: BIG')).toBe('Unexpected "BIG" (line 2)');
    expect(error('gitGraph\n  commit\n  branch')).toBe('Expected a branch name after "branch" (line 3)');
    expect(error('gitGraph\n  branch LR')).toBe('Unexpected "LR" (line 2)');
    expect(error('gitGraph\n  commit\n  branch a order: x')).toBe('Unexpected "x" (line 3)');
    expect(error('gitGraph\n  commit commit')).toBe('Unexpected "commit" (line 2)');
    expect(error('gitGraph\n  push')).toBe('Unexpected "push" (line 2)');
    expect(error('gitGraph LR\n  commit')).toBe('Expected ":" after "LR" (line 1)');
    expect(error('gitGraph\n  commit id: "unclosed')).toBe('Unexpected """ (line 2)');
    // Counted from the source's own first line
    expect(error('---\ntitle: x\n---\n%% note\ngitGraph\n  push')).toMatch(/\(line 6\)$/);
  });

  it('draws no picture of a graph with no commits, and refuses too many', () => {
    expect(renderMermaid('gitGraph\n  branch a')).toEqual({ ok: false, error: 'Empty diagram' });
    expect(MAX_COMMITS).toBeGreaterThanOrEqual(200);
    const commits = Array.from({ length: MAX_COMMITS + 1 }, () => '  commit').join('\n');
    expect(error('gitGraph\n' + commits)).toBe('Too many commits to draw (at most ' + MAX_COMMITS + ') (line ' + (MAX_COMMITS + 2) + ')');
    const branches = Array.from({ length: MAX_BRANCHES }, (_, i) => '  branch b' + i).join('\n');
    expect(error('gitGraph\n' + branches)).toBe('Too many branches to draw (at most ' + MAX_BRANCHES + ') (line ' + (MAX_BRANCHES + 1) + ')');
    // At the limit it draws, and quickly: twenty branches, merged into main in turn
    const lines = ['gitGraph', '  commit'];
    for (let i = 0; i < 20; i++) lines.push('  checkout main', '  branch b' + i);
    for (let n = 1; n + 2 <= MAX_COMMITS; n += 2) lines.push('  checkout b' + (n % 20), '  commit', '  checkout main', '  merge b' + (n % 20));
    const start = Date.now();
    expect(error(lines.join('\n'))).toBe('');
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it('never throws but a MermaidError, on any text', () => {
    const piece = fc.constantFrom('commit', 'branch', 'merge', 'checkout', 'switch', 'cherry-pick', ' id: "a"', ' id:"b"', ' tag: "t"', ' type: HIGHLIGHT',
      ' type: REVERSE', ' parent: "a"', ' order: 2', ' main', ' a', ' b', ' "q"', ':', 'LR', 'title x', 'accDescr {', '}', '%%', '%%{init: {}}%%', '"', '\n', ' ', '\t');
    fc.assert(fc.property(fc.array(piece, { maxLength: 40 }), fc.string({ maxLength: 40 }), (parts, noise) => {
      for (const body of [parts.join(''), noise]) {
        try {
          parseGitGraph('gitGraph\n' + body);
        } catch (e) {
          expect(e).toBeInstanceOf(MermaidError);
        }
        expect(() => renderMermaid('gitGraph\n' + body)).not.toThrow();
      }
    }), { numRuns: 400 });
  });
});

describe('git graphs: configuration', () => {
  it('reads settings from front matter and from %%{init}%% directives, the directive winning', () => {
    const src = '%%{init: { \'logLevel\': \'debug\', \'gitGraph\': {\'showBranches\': false, \'mainBranchName\': \'trunk\'}} }%%\ngitGraph\n  commit';
    const fm = 'title: Hello\nconfig:\n  theme: base\n  gitGraph:\n    showCommitLabel: false\n    mainBranchName: "MetroLine1"\n    rotateCommitLabel: false';
    const c = diagramConfig('gitGraph', fm, src);
    expect(c.title).toBe('Hello');
    expect([...c.settings]).toEqual([['showCommitLabel', 'false'], ['mainBranchName', 'trunk'], ['rotateCommitLabel', 'false'], ['showBranches', 'false']]);
    // A directive's `config` is the diagram's own
    expect(diagramConfig('gitGraph', undefined, '%%{init: {"config": {"parallelCommits": true}}}%%\ngitGraph').settings.get('parallelCommits')).toBe('true');
    // One that isn't JSON is ignored
    expect(diagramConfig('gitGraph', undefined, '%%{init: {gitGraph: {x: 1}}}%%\ngitGraph').settings.size).toBe(0);
  });

  it('names the main branch and hides branches and commit labels as told', () => {
    const named = parseGitGraph('gitGraph\n  commit\n  branch x\n  commit\n  checkout MetroLine1\n  merge x', 1, { settings: new Map([['mainBranchName', 'MetroLine1']]) });
    expect(named.branches[0].name).toBe('MetroLine1');
    expect(error('---\nconfig:\n  gitGraph:\n    mainBranchName: trunk\n---\ngitGraph\n  commit\n  checkout main')).toMatch(/no branch "main"/);

    const labels = (s: Scene) => texts(s).map(t => t.lines.join(' '));
    const plain = draw('gitGraph\n  commit id: "one"\n  branch dev\n  commit id: "two"');
    expect(labels(plain)).toEqual(expect.arrayContaining(['main', 'dev', 'one', 'two']));
    const noBranches = draw('---\nconfig:\n  gitGraph:\n    showBranches: false\n---\ngitGraph\n  commit id: "one"\n  branch dev\n  commit id: "two"');
    expect(labels(noBranches).sort()).toEqual(['one', 'two']);
    expect(noBranches.shapes.some(s => s.kind === 'line')).toBe(false);
    const noLabels = draw('%%{init: {"gitGraph": {"showCommitLabel": false}}}%%\ngitGraph\n  commit id: "one" tag: "v1"\n  branch dev\n  commit id: "two"');
    // Tags still show
    expect(labels(noLabels).sort()).toEqual(['dev', 'main', 'v1']);
  });

  it('turns commit labels by 45 degrees unless told not to, as Mermaid does', () => {
    const turned = draw('gitGraph\n  commit id: "feat(api): first"');
    expect(textOf(turned, 'feat(api): first').rotate).toBe(-45);
    const flat = draw('---\nconfig:\n  gitGraph:\n    rotateCommitLabel: false\n---\ngitGraph\n  commit id: "feat(api): first"');
    expect(textOf(flat, 'feat(api): first').rotate).toBeUndefined();
    // Its upper end just below its commit, reading up to the right
    const t = textOf(turned, 'feat(api): first'), [b] = bullets(turned);
    expect(t.anchor).toBe('end');
    expect(t.y).toBeGreaterThan(b.cy + b.ry);
    expect(Math.abs(t.x - b.cx)).toBeLessThan(b.rx);
  });

  it('puts commits a parent apart at the same place with parallelCommits, one after another without', () => {
    const src = 'gitGraph:\n  commit\n  branch develop\n  commit\n  commit\n  checkout main\n  commit\n  commit';
    const xs = (s: Scene) => bullets(s).map(b => Math.round(b.cx));
    const temporal = xs(draw(src));
    expect(new Set(temporal).size).toBe(5);
    const parallel = xs(draw('---\nconfig:\n  gitGraph:\n    parallelCommits: true\n---\n' + src));
    // main: 0, 1, 2 steps; develop: 1, 2 steps
    expect(new Set(parallel).size).toBe(3);
    expect(parallel[1]).toBe(parallel[3]);
    expect(parallel[2]).toBe(parallel[4]);
  });
});

describe('git graphs: drawing', () => {
  it('runs commits left to right on their branches\' lines, branches top down in order, named at the left', () => {
    const s = draw(BASIC);
    const b = bullets(s);
    expect(b).toHaveLength(7);
    // In the order written
    for (let i = 1; i < b.length; i++) expect(b[i].cx).toBeGreaterThan(b[i - 1].cx);
    const main = b[0].cy, develop = b[2].cy;
    expect(develop).toBeGreaterThan(main);
    expect([b[1], b[4], b[5], b[6]].every(x => x.cy === main)).toBe(true);
    expect(b[3].cy).toBe(develop);
    // Each branch's dashed line and its name, left of its first commit
    const lines = s.shapes.filter((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line');
    expect(lines.map(l => l.y1)).toEqual([main, develop]);
    expect(lines.every(l => l.paint.dash && l.y1 === l.y2)).toBe(true);
    for (const [name, y] of [['main', main], ['develop', develop]] as const) {
      const t = textOf(s, name);
      expect(t.y).toBeCloseTo(y, 0);
      expect(t.x).toBeLessThan(b[0].cx - G.commitRadius);
    }
  });

  it('draws each kind of commit as Mermaid does', () => {
    const s = draw('gitGraph\n  commit id: "n"\n  commit id: "r" type: REVERSE\n  commit id: "h" type: HIGHLIGHT\n  branch b\n  commit id: "x"\n  checkout main\n  merge b\n  branch c\n  cherry-pick id: "x"');
    // Normal, reverse, merge, cherry-pick: circles; a highlight: a square in a square
    const circles = bullets(s);
    expect(circles).toHaveLength(5);
    const squares = s.shapes.filter(x => x.kind === 'rect' && (x.w === G.highlightOuter || x.w === G.highlightInner));
    expect(squares).toHaveLength(2);
    // A reverse commit's cross, a merge's inner circle and a cherry-pick's two cherries
    expect(s.shapes.filter(x => x.kind === 'path' && x.paint.stroke === G.innerFill && x.paint.strokeWidth === G.crossWidth)).toHaveLength(1);
    expect(s.shapes.filter(x => x.kind === 'ellipse' && x.rx === G.mergeInnerRadius)).toHaveLength(1);
    expect(s.shapes.filter(x => x.kind === 'ellipse' && x.rx === G.cherryRadius)).toHaveLength(2);
    // A plain merge's id and a cherry-pick's aren't shown; the cherry-pick's tag is
    expect(texts(s).map(t => t.lines[0])).toEqual(expect.arrayContaining(['n', 'r', 'h', 'x', 'cherry-pick:x']));
    expect(texts(s).some(t => /^\d-/.test(t.lines[0]))).toBe(false);
  });

  it('colors each branch in turn from the shared palette, its name legible on it', () => {
    const src = 'gitGraph\n  commit\n' + Array.from({ length: 13 }, (_, i) => '  branch b' + i + '\n  commit').join('\n');
    const s = draw(src);
    const b = bullets(s);
    for (let i = 0; i < b.length; i++) expect(b[i].paint.fill).toBe(THEME.categorical[i % THEME.categorical.length]);
    for (let i = 0; i < 13; i++) {
      const t = textOf(s, 'b' + i);
      const box = s.shapes.find(x => x.kind === 'rect' && x.x <= t.x && x.x + x.w >= t.x && x.y <= t.y && x.y + x.h >= t.y && x.r === G.branchRadius)!;
      expect(box.kind === 'rect' && box.paint.fill).toBe(THEME.categorical[(i + 1) % THEME.categorical.length]);
      expect(contrastRatio(t.color, (box as Extract<Shape, { kind: 'rect' }>).paint.fill!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('joins a commit to its parent with a thick line in the branch\'s color, curving into the new branch', () => {
    const s = draw(BASIC);
    const a = arrows(s);
    // Six edges from a parent, plus the merge's second
    expect(a).toHaveLength(7);
    const b = bullets(s);
    for (const path of a) {
      const n = numbers(path.d);
      const [x0, y0, x1, y1] = [n[0], n[1], n[n.length - 2], n[n.length - 1]];
      // From one commit's center to another's
      expect(b.some(c => Math.abs(c.cx - x0) < 0.01 && Math.abs(c.cy - y0) < 0.01)).toBe(true);
      expect(b.some(c => Math.abs(c.cx - x1) < 0.01 && Math.abs(c.cy - y1) < 0.01)).toBe(true);
      expect(path.d).toMatch(/^M[\d. -]+( L[\d. -]+| C[\d. -]+)*$/);
    }
    // The first develop commit's edge is develop's color; the merge's from develop is too
    const develop = THEME.categorical[1];
    expect(a.filter(p => p.paint.stroke === develop)).toHaveLength(3);
  });

  it('routes an edge round a branch\'s commits between its ends, away from the branches\' lines', () => {
    // main's second commit merged into dev, past dev's second commit
    const s = draw('gitGraph\n  commit\n  branch dev\n  commit\n  checkout main\n  commit\n  checkout dev\n  commit\n  merge main');
    const lines = s.shapes.filter((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line').map(l => l.y1);
    // Two turns: a path of more than one curve
    const rerouted = arrows(s).filter(p => (p.d.match(/C/g) ?? []).length === 2);
    expect(rerouted).toHaveLength(1);
    for (const p of rerouted) {
      const n = numbers(p.d);
      const ys = n.filter((_, i) => i % 2 === 1);
      // Its run across is on no branch's line
      const across = ys.filter((y, i) => i > 0 && y === ys[i - 1]);
      for (const y of across) expect(lines.every(l => Math.abs(l - y) >= 9.99)).toBe(true);
    }
  });

  it('shows tags above their commit, the last written nearest', () => {
    const s = draw('gitGraph\n  commit id: "c" tag: "first" tag: "second"');
    const [b] = bullets(s);
    const first = textOf(s, 'first'), second = textOf(s, 'second');
    expect(second.y).toBeLessThan(b.cy);
    expect(first.y).toBeLessThan(second.y);
    expect(first.x).toBeCloseTo(b.cx, 0);
    // Each in its tag shape, with a hole
    expect(s.shapes.filter(x => x.kind === 'polygon' && x.paint.fill === G.tagFill)).toHaveLength(2);
  });

  it('spaces commits so flat labels and tags beside each other don\'t overlap', () => {
    const s = draw('---\nconfig:\n  gitGraph:\n    rotateCommitLabel: false\n---\ngitGraph\n  commit id: "a fairly long commit label" tag: "release-candidate-1"\n  commit id: "another long commit label" tag: "release-candidate-2"\n  commit id: "x"');
    const boxes = (fill: string) => s.shapes.filter(x => (x.kind === 'rect' || x.kind === 'polygon') && x.paint.fill === fill).map(x => {
      if (x.kind === 'rect') return [x.x, x.x + x.w];
      const xs = x.points.map(p => p[0]);
      return [Math.min(...xs), Math.max(...xs)];
    });
    for (const fill of [G.labelFill, G.tagFill]) {
      const bs = boxes(fill).sort((p, q) => p[0] - q[0]);
      for (let i = 1; i < bs.length; i++) expect(bs[i][0]).toBeGreaterThanOrEqual(bs[i - 1][1]);
    }
    // Commits with short labels stay Mermaid's step apart
    const short = bullets(draw('gitGraph\n  commit id: "a"\n  commit id: "b"'));
    expect(short[1].cx - short[0].cx).toBe(G.commitStep);
  });

  it('runs commits top down with TB and bottom up with BT, branches left to right, named at the top or bottom', () => {
    for (const dir of ['TB', 'BT'] as const) {
      const s = draw(BASIC.replace('gitGraph', 'gitGraph ' + dir + ':'));
      const b = bullets(s);
      for (let i = 1; i < b.length; i++) {
        if (dir === 'TB') expect(b[i].cy).toBeGreaterThan(b[i - 1].cy);
        else expect(b[i].cy).toBeLessThan(b[i - 1].cy);
      }
      expect(b[2].cx).toBeGreaterThan(b[0].cx);
      expect(b[1].cx).toBe(b[0].cx);
      const main = textOf(s, 'main');
      expect(main.x).toBeCloseTo(b[0].cx, 0);
      const ys = b.map(x => x.cy);
      if (dir === 'TB') expect(main.y).toBeLessThan(Math.min(...ys));
      else expect(main.y).toBeGreaterThan(Math.max(...ys));
      const lines = s.shapes.filter((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line');
      expect(lines.every(l => l.x1 === l.x2)).toBe(true);
      expectInside(s);
    }
  });

  it('puts the title above, and keeps everything inside the picture, every way and setting', () => {
    const s = draw('---\ntitle: Example Git diagram\n---\n' + BASIC);
    const t = textOf(s, 'Example Git diagram');
    expect(t.y).toBeLessThan(Math.min(...bullets(s).map(b => b.cy - b.ry)));
    expect(t.anchor).toBe('middle');
    for (const dir of ['', ' LR:', ' TB:', ' BT:']) for (const rotate of [true, false]) for (const parallel of [true, false]) {
      const fm = '---\ntitle: A title wider than the graph itself, by some way\nconfig:\n  gitGraph:\n    rotateCommitLabel: ' + rotate + '\n    parallelCommits: ' + parallel + '\n---\n';
      expectInside(draw(fm + NICE.replace('gitGraph', 'gitGraph' + dir)));
      expectInside(draw(fm + CHERRY.replace('gitGraph', 'gitGraph' + dir)));
    }
  });

  it('keeps branch names at the top apart, however long', () => {
    const s = draw('gitGraph TB:\n  commit\n  branch "a very long branch name indeed"\n  commit\n  branch "another long branch name"\n  commit');
    const boxes = s.shapes.filter((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect' && x.r === G.branchRadius).sort((p, q) => p.x - q.x);
    expect(boxes).toHaveLength(3);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].w);
  });
});

describe('git graphs: as a whole', () => {
  it('draws alike each time, and draws its PNG', () => {
    const a = renderMermaid(CHERRY), b = renderMermaid(CHERRY + '\n');
    expect(a.ok && b.ok && a.diagram.svg === b.diagram.svg).toBe(true);
    if (!a.ok) return;
    expect(a.diagram.kind).toBe('Git graph');
    expect(a.diagram.svg).toContain('transform="rotate(-45 ');
    expect(sceneToPng(a.diagram.scene).length).toBeGreaterThan(1000);
    // The parser alone draws alike too
    expect(renderGitGraph(parseGitGraph(CHERRY))).toEqual(renderGitGraph(parseGitGraph(CHERRY)));
  });

  it('exports to Word as a picture that reads back as its fence', async () => {
    const md = 'Before.\n\n```mermaid\n' + BASIC + '\n```\n\nAfter.\n';
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    // Drawn: a PNG with the SVG beside it, not left as code
    const zip = await JSZip.loadAsync(docx);
    expect(Object.keys(zip.files).filter(f => f.startsWith('word/media/')).sort()).toEqual(['word/media/image0.png', 'word/media/image1.svg']);
    expect(await zip.file('word/document.xml')!.async('string')).toMatch(/<a:blip r:embed="rId\d+"><a:extLst><a:ext uri="\{96DAC541-7B7A-43D3-8B79-37D633B846F1\}"><asvg:svgBlip [^>]*r:embed="rId\d+"\/>/);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });
});

describe('git graphs: as Mermaid reads and places them', () => {
  it('reads a title or acc line on the header\'s line, as Mermaid\'s grammar does, but not after a statement', () => {
    for (const head of ['gitGraph', 'gitGraph:', 'gitGraph TB:']) {
      const g = parseGitGraph(head + ' title Release flow\ncommit id:"a"');
      expect([g.title, ids(g)]).toEqual(['Release flow', ['a']]);
      expect(ids(parseGitGraph(head + ' accTitle: Releases\ncommit id:"a"'))).toEqual(['a']);
      expect(ids(parseGitGraph(head + ' accDescr { How we ship }\ncommit id:"a"'))).toEqual(['a']);
    }
    expect(ids(parseGitGraph('gitGraph commit id:"a"'))).toEqual(['a']);
    expect(error('gitGraph\ncommit id:"a" title x')).toMatch(/\(line 2\)$/);
  });

  it('reads comments in flow-style front matter, a brace in one too', () => {
    const fm = 'config: {\n  # Display options {\n  gitGraph: {showBranches: false, # hide them }\n    showCommitLabel: false}, # labels too\n  theme: base\n}\ntitle: "Release # 2"';
    const c = diagramConfig('gitGraph', fm, 'gitGraph');
    expect([...c.settings]).toEqual([['showBranches', 'false'], ['showCommitLabel', 'false']]);
    expect(c.title).toBe('Release # 2');
    // An apostrophe in a plain value doesn't open a quote
    const apostrophe = diagramConfig('gitGraph', 'config: {gitGraph: {mainBranchName: O\'Brien, # comment\n  showBranches: false}}\ntitle: T', 'gitGraph');
    expect([[...apostrophe.settings], apostrophe.title]).toEqual([[['mainBranchName', "O'Brien"], ['showBranches', 'false']], 'T']);
    expect([...diagramConfig('gitGraph', 'config: {gitGraph: {tags: [O\'Brien, "x"], showBranches: false}}', 'gitGraph').settings]).toEqual([['showBranches', 'false']]);
    // Nor a colon in one, where no blank follows it
    const colon = diagramConfig('gitGraph', 'config: {gitGraph: {mainBranchName: O:\'Brien, # comment\n  showBranches: false}}\ntitle: T', 'gitGraph');
    expect([[...colon.settings], colon.title]).toEqual([[['mainBranchName', "O:'Brien"], ['showBranches', 'false']], 'T']);
    expect(diagramConfig('gitGraph', 'config: {gitGraph: {"mainBranchName":\'trunk\'}}', 'gitGraph').settings.get('mainBranchName')).toBe('trunk');
    // Nor quotes anywhere in a plain value, a colon between them or not
    for (const name of ['O\':"Brien', 'a"b\'c', 'x:y"z']) {
      const c = diagramConfig('gitGraph', 'config: {gitGraph: {mainBranchName: ' + name + ', # comment\n  showBranches: false}}\ntitle: T', 'gitGraph');
      expect([[...c.settings], c.title]).toEqual([[['mainBranchName', name], ['showBranches', 'false']], 'T']);
    }
    // A # in a plain value, or in quotes, isn't a comment
    expect(diagramConfig('gitGraph', 'config: {gitGraph: {mainBranchName: trunk#1, x: "a # b"}}', 'gitGraph').settings.get('mainBranchName')).toBe('trunk#1');
  });

  it('reads flow-style maps and quoted keys in front matter', () => {
    expect([...diagramConfig('gitGraph', 'config: {gitGraph: {showBranches: false, showCommitLabel: false}}', 'gitGraph').settings])
      .toEqual([['showBranches', 'false'], ['showCommitLabel', 'false']]);
    const nested = diagramConfig('gitGraph', 'title: {not: read}\nconfig: {\n  "gitGraph": {mainBranchName: \'a, b}\', other: [1, {x: 2}], "mainBranchOrder": 2},\n  theme: base}', '');
    expect([...nested.settings]).toEqual([['mainBranchName', 'a, b}'], ['mainBranchOrder', '2']]);
    expect(nested.title).toBeUndefined();
    expect(diagramConfig('gitGraph', 'config:\n  "gitGraph":\n    "mainBranchName": trunk', '').settings.get('mainBranchName')).toBe('trunk');
    expect(diagramConfig('gitGraph', '\'title\': "Quoted"', '').title).toBe('Quoted');
    expect(error('---\nconfig:\n  "gitGraph":\n    "mainBranchName": trunk\n---\ngitGraph\n  commit\n  checkout trunk')).toBe('');
    expect(texts(draw('---\nconfig: {gitGraph: {showBranches: false, showCommitLabel: false}}\n---\ngitGraph\n  commit id: "a"'))).toEqual([]);
  });

  it('takes a directive\'s config as the diagram\'s settings in place of its own key, as Mermaid does', () => {
    const config = (src: string) => [...diagramConfig('gitGraph', undefined, src).settings];
    expect(config('%%{init: {"config":{"showBranches":false},"gitGraph":{"showBranches":true}}}%%\ngitGraph')).toEqual([['showBranches', 'false']]);
    // Where there are several, Mermaid drops a config object, as it isn't
    // a setting of its own
    expect(config('%%{init: {"gitGraph":{"showCommitLabel":false}}}%%\n%%{init: {"config":{"showBranches":false}}}%%\ngitGraph')).toEqual([['showCommitLabel', 'false']]);
    expect(config('%%{init: {"gitGraph":{"showCommitLabel":false}}}%%\n%%{init: {"gitGraph":{"showBranches":false}}}%%\ngitGraph'))
      .toEqual([['showCommitLabel', 'false'], ['showBranches', 'false']]);
    expect(texts(draw('%%{init: {"config":{"showBranches":false},"gitGraph":{"showBranches":true}}}%%\ngitGraph\n  commit id: "a"')).map(t => t.lines[0])).toEqual(['a']);
  });

  it('finds a branch\'s head by its id, as Mermaid does, so a later commit with the same id is that head', () => {
    expect(error('gitGraph\n  commit id:"root"\n  branch feature\n  commit id:"root"\n  checkout main\n  merge feature')).toMatch(/\(line 6\)$/);
    const g = parseGitGraph('gitGraph\n  commit id:"root"\n  branch feature\n  commit id:"root"\n  checkout main\n  commit id: "next"');
    // Both commits named root are drawn; main's head is the later one
    expect(g.commits.map(c => [c.id, c.branch, c.parents])).toEqual([['root', 'main', []], ['root', 'feature', [0]], ['next', 'main', [1]]]);
  });

  it('reads front matter with long runs of blanks in linear time', () => {
    // Blanks after a key's colon, then a value a line separator breaks:
    // a pattern for blanks, the value and blanks to the end tried each
    // split of the run, in cubic time
    const time = (n: number) => {
      const t = performance.now();
      for (const fm of ['config:\n  gitGraph:\n    mainBranchName:' + ' '.repeat(n) + 'x\u2028y', 'config:' + ' '.repeat(n) + 'x\u2029y', 'title:' + ' '.repeat(n) + '\u2028y']) diagramConfig('gitGraph', fm, 'gitGraph');
      return performance.now() - t;
    };
    time(1000);
    const small = time(12_000), large = time(48_000);
    // Four times the length: about four times the time where it's linear
    expect(large).toBeLessThan(8 * small + 20);
    expect(diagramConfig('gitGraph', 'config:\n  gitGraph:\n    mainBranchName:   trunk   # main', 'gitGraph').settings.get('mainBranchName')).toBe('trunk');
  }, 30000);

  it('reads a source full of unclosed directives in linear time', () => {
    const src = 'gitGraph\n' + '%%{init:\n'.repeat(20000) + '  commit';
    let start = Date.now();
    expect(parseGitGraph(src).commits).toHaveLength(1);
    expect(diagramConfig('gitGraph', undefined, src).settings.size).toBe(0);
    expect(Date.now() - start).toBeLessThan(300);
    start = Date.now();
    expect(error('gitGraph\n' + '%%{init:\n'.repeat(5000) + '  commit')).toBe('');
    expect(Date.now() - start).toBeLessThan(300);
  });

  it('draws a branch name over lines at \\n or <br>, its box sized to fit', () => {
    for (const dir of ['LR', 'TB', 'BT']) {
      const s = draw('gitGraph ' + dir + ':\n  commit\n  branch "release\\ncandidate"\n  commit\n  branch "next<br/>one"\n  commit\n  checkout "release\\ncandidate"\n  commit');
      for (const lines of [['release', 'candidate'], ['next', 'one']]) {
        const t = texts(s).find(x => x.lines.join('|') === lines.join('|'))!;
        expect(t, dir).toBeDefined();
        const box = s.shapes.find((x): x is Extract<Shape, { kind: 'rect' }> => x.kind === 'rect' && x.r === G.branchRadius && x.x <= t.x && x.x + x.w >= t.x && x.y <= t.y && x.y + x.h >= t.y)!;
        expect(box.h).toBeGreaterThanOrEqual(2 * G.branchLineHeight);
        expect(box.w).toBeGreaterThanOrEqual(Math.max(...lines.map(l => textWidth(l, G.branchFontSize))));
      }
      expectInside(s);
    }
  });

  it('places commits bottom up with parallelCommits as Mermaid does: lanes halfway, tags from the commit', () => {
    const src = '%%{init: {"gitGraph":{"parallelCommits":true,"mainBranchName":"production"}}}%%\ngitGraph BT:\ncommit id:"base" tag:"production"\nbranch feature\ncommit id:"f1"\ncheckout production\ncommit id:"p1"\ncommit id:"p2"\ncheckout feature\ncommit id:"f2"\nmerge production tag:"release"';
    const s = draw(src);
    const lanes = s.shapes.filter((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line' && !!x.paint.dash).map(l => l.x1);
    const rerouted = arrows(s).filter(p => (p.d.match(/C/g) ?? []).length === 2);
    expect(rerouted).toHaveLength(1);
    const n = numbers(rerouted[0].d), xs = n.filter((_, i) => i % 2 === 0);
    const run = xs.find((x, i) => i > 0 && x === xs[i - 1])!;
    expect(run).toBeCloseTo((lanes[0] + lanes[1]) / 2, 1);
    // The tag turns about the commit itself, its point 12 px right of and below it
    const [base] = bullets(s);
    const tag = s.shapes.find((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon' && x.paint.fill === G.tagFill)!;
    const tip = [(tag.points[0][0] + tag.points[1][0]) / 2, (tag.points[0][1] + tag.points[1][1]) / 2];
    expect(tip[0] - base.cx).toBeCloseTo(12, 1);
    expect(tip[1] - base.cy).toBeCloseTo(12, 1);
    // The newest commit is a step above the line's start, as in Mermaid
    const top = Math.min(...bullets(s).map(b => b.cy));
    const start = Math.min(...s.shapes.filter((x): x is Extract<Shape, { kind: 'line' }> => x.kind === 'line' && !!x.paint.dash).map(l => Math.min(l.y1, l.y2)));
    expect(start - top).toBeCloseTo(10, 1);
  });

  it('spaces commits further only for tags or labels on the same branch', () => {
    const s = draw('gitGraph\n  commit id:"base"\n  branch feature\n  commit id:"start"\n  checkout main\n  commit id:"release" tag:"release-candidate-2026.12"\n  checkout feature\n  commit id:"preview" tag:"preview-candidate-2026.12"');
    const xs = bullets(s).map(b => b.cx);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeCloseTo(G.commitStep, 5);
    // On one branch, a tag two commits on still keeps clear of the first
    const t = draw('gitGraph\n  commit tag:"release-candidate-2026.12"\n  branch b\n  commit\n  checkout main\n  commit tag:"release-candidate-2026.13"');
    const tags = t.shapes.filter((x): x is Extract<Shape, { kind: 'polygon' }> => x.kind === 'polygon' && x.paint.fill === G.tagFill)
      .map(x => [Math.min(...x.points.map(p => p[0])), Math.max(...x.points.map(p => p[0]))]).sort((a, b) => a[0] - b[0]);
    expect(tags[1][0]).toBeGreaterThanOrEqual(tags[0][1]);
  });

  it('refuses a branch named by a number, an order: not as Mermaid writes numbers, and order: twice', () => {
    expect(error('gitGraph\n  commit\n  branch 123')).toBe('Unexpected "123" (line 3)');
    expect(error('gitGraph\n  commit\n  checkout 1.5')).toBe('Unexpected "1.5" (line 3)');
    expect(error('gitGraph\n  commit\n  branch a order:01')).toBe('Unexpected "01" (line 3)');
    expect(error('gitGraph\n  commit\n  branch a order: 1 order: 2')).toBe('Unexpected "order:" (line 3)');
    expect(error('gitGraph\n  commit\n  branch a order: 0\n  branch "123" order: 10\n  branch v1.0.2')).toBe('');
  });

  it('draws only finite numbers, a later commit reusing an id on a shorter branch too', () => {
    const finite = (s: Scene) => {
      const ok = (n: number) => Number.isFinite(n);
      expect(ok(s.width) && ok(s.height)).toBe(true);
      for (const x of s.shapes) {
        const nums = x.kind === 'path' ? numbers(x.d) : x.kind === 'polygon' ? x.points.flat()
          : Object.values(x).filter((v): v is number => typeof v === 'number');
        for (const n of nums) expect(ok(n), x.kind).toBe(true);
        if (x.kind === 'path') expect(x.d).not.toMatch(/NaN|Infinity/);
      }
    };
    const duplicate = '%%{init: {"gitGraph":{"parallelCommits":true}}}%%\ngitGraph\ncommit id:"base"\nbranch feature\ncheckout main\ncommit id:"prep"\ncommit id:"test"\ncommit id:"release" tag:"release-candidate-2026.12.06"\ncheckout feature\ncommit id:"release"\ncheckout main\ncommit id:"publish" tag:"production-release-2026.12.06"';
    finite(draw(duplicate));
    // publish follows the later release, as in Mermaid
    const g = parseGitGraph(duplicate.slice(duplicate.indexOf('\ngitGraph') + 1), 1, diagramConfig('gitGraph', undefined, duplicate));
    expect(g.commits[5].parents).toEqual([4]);
    expect(sceneToPng(draw(duplicate)).length).toBeGreaterThan(1000);
    const piece = fc.constantFrom('commit', 'commit id:"a"', 'commit id:"b" tag:"a long tag name"', 'commit tag:"t"', 'branch b', 'branch c',
      'checkout main', 'checkout b', 'checkout c', 'merge b', 'merge c', 'merge main', 'cherry-pick id:"a"', 'cherry-pick id:"b"');
    const header = fc.constantFrom('gitGraph', 'gitGraph TB:', 'gitGraph BT:');
    const settings = fc.record({ parallelCommits: fc.boolean(), rotateCommitLabel: fc.boolean(), showBranches: fc.boolean() });
    fc.assert(fc.property(header, settings, fc.array(piece, { maxLength: 25 }), (head, set, parts) => {
      const r = renderMermaid('%%{init: {"gitGraph": ' + JSON.stringify(set) + '}}%%\n' + head + '\n' + parts.join('\n'));
      if (r.ok) finite(r.diagram.scene);
    }), { numRuns: 300 });
  });



  it('reads a directive with a %% comment after it, before the header or in the graph', () => {
    const src = '%%{init: {"gitGraph":{"showCommitLabel":false}}}%%  %% Hide commit labels\ngitGraph\ncommit id:"base"';
    expect(texts(draw(src)).map(t => t.lines[0])).toEqual(['main']);
    const inside = 'gitGraph\n%%{init: {"gitGraph":{"showCommitLabel":false}}}%% %% hide\ncommit id:"base"';
    expect(texts(draw(inside)).map(t => t.lines[0])).toEqual(['main']);
    // Over several lines, the comment after its close
    expect(texts(draw('%%{init: {\n  "gitGraph": {"showCommitLabel": false}\n}}%% %% hide\ngitGraph\ncommit id:"base"')).map(t => t.lines[0])).toEqual(['main']);
  });

  it('spaces commits where labels or tags would cross, whichever branch they\'re on, and only there', () => {
    // Whether two convex polygons overlap, by separating axes
    const overlap = (a: ReadonlyArray<readonly [number, number]>, b: ReadonlyArray<readonly [number, number]>) => {
      for (const poly of [a, b]) for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
        const nx = y2 - y1, ny = x1 - x2;
        const pa = a.map(p => p[0] * nx + p[1] * ny), pb = b.map(p => p[0] * nx + p[1] * ny);
        if (Math.max(...pa) <= Math.min(...pb) + 0.01 || Math.max(...pb) <= Math.min(...pa) + 0.01) return false;
      }
      return true;
    };
    const boxes = (s: Scene) => s.shapes.flatMap(x => {
      if (x.kind === 'rect' && x.paint.fill === G.labelFill) return [[[x.x, x.y], [x.x + x.w, x.y], [x.x + x.w, x.y + x.h], [x.x, x.y + x.h]] as Array<[number, number]>];
      if (x.kind === 'polygon' && (x.paint.fill === G.labelFill || x.paint.fill === G.tagFill)) return [x.points];
      return [];
    });
    const sources: string[] = [
      'gitGraph\ncommit id:"base"\nbranch feature\ncheckout main\ncommit id:"release-candidate-2026.12"\ncheckout feature\ncommit id:"preview" tag:"client-desktop-preview-2026.12.06" tag:"v2.1"',
      '---\nconfig:\n  gitGraph:\n    rotateCommitLabel: false\n---\ngitGraph\ncommit id:"a fairly long commit label"\nbranch b\ncommit id:"x" tag:"a long tag on another branch"\ncheckout main\ncommit id:"another long label" tag:"and a tag"',
    ];
    // Parallel commits a step apart side by side, whose id and tag would
    // cross; and two on one branch at one step, as a reused id puts them
    const parallel = '%%{init: {"gitGraph":{"parallelCommits":true}}}%%\n';
    sources.push(
      parallel + 'gitGraph TB:\ncommit id:"root"\nbranch feature\ncommit id:"a-very-long-feature-commit-identifier"\ncheckout main\ncommit id:"m1" tag:"release-candidate-2026.12.06-final"',
      parallel + 'gitGraph\ncommit id:"base"\nbranch feature\ncheckout main\ncommit id:"prep"\ncommit id:"test"\ncommit id:"release" tag:"release-candidate-2026.12.06"\ncheckout feature\ncommit id:"release"\ncheckout main\ncommit id:"publish" tag:"production-release-2026.12.06"',
    );
    for (const src of sources) {
      const s = draw(src);
      const bs = boxes(s);
      for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(overlap(bs[i], bs[j]), src + ' ' + i + ' ' + j).toBe(false);
      const marks = bullets(s);
      for (let i = 0; i < marks.length; i++) for (let j = i + 1; j < marks.length; j++) {
        expect(Math.hypot(marks[i].cx - marks[j].cx, marks[i].cy - marks[j].cy), src).toBeGreaterThanOrEqual(2 * G.commitRadius);
      }
    }
    // Where nothing would cross, Mermaid's step, labels turned or flat
    for (const fm of ['', '---\nconfig:\n  gitGraph:\n    rotateCommitLabel: false\n---\n']) {
      const xs = bullets(draw(fm + 'gitGraph\ncommit id:"base"\nbranch feature\ncommit id:"start"\ncheckout main\ncommit id:"release" tag:"release-candidate-2026.12"\ncheckout feature\ncommit id:"preview" tag:"preview-candidate-2026.12"')).map(b => b.cx);
      for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeCloseTo(G.commitStep, 5);
    }
  });

  it('settles each of many tagged commits in a few passes', () => {
    const src = 'gitGraph TB:\n' + Array.from({ length: 100 }, (_, n) => 'commit id:"' + n + '" tag:"release-candidate-' + n + '" tag:"staging-' + n + '" tag:"production-' + n + '"').join('\n');
    // Each pass tests the gap against earlier outlines. A move by just
    // rounding made the same tests repeat up to the 100-pass limit.
    const gap = Object.getOwnPropertyDescriptor(G, 'gap')!;
    let checks = 0;
    try {
      Object.defineProperty(G, 'gap', { get() { checks++; return gap.value; } });
      expect(bullets(renderGitGraph(parseGitGraph(src)))).toHaveLength(100);
    } finally {
      Object.defineProperty(G, 'gap', gap);
    }
    expect(checks).toBeGreaterThan(0);
    expect(checks).toBeLessThan(500_000);
  });

  it('moves a commit only where its marker stays clear of earlier ids and tags, and its own of earlier markers', () => {
    // How far (x, y) is from convex outline `poly`: 0 inside it
    const distance = (poly: ReadonlyArray<readonly [number, number]>, x: number, y: number) => {
      let inside = true, best = Infinity;
      for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
        const dx = x2 - x1, dy = y2 - y1, len = dx * dx + dy * dy;
        const t = len ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / len)) : 0;
        best = Math.min(best, Math.hypot(x - x1 - t * dx, y - y1 - t * dy));
        if ((x - x1) * dy - (y - y1) * dx > 0) inside = false;
      }
      // Corners may run either way round: inside if on one side of all edges
      let other = true;
      for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
        if ((x - x1) * (y2 - y1) - (y - y1) * (x2 - x1) < 0) other = false;
      }
      return inside || other ? 0 : best;
    };
    const outlines = (s: Scene) => s.shapes.flatMap(x => {
      if (x.kind === 'rect' && x.paint.fill === G.labelFill) return [[[x.x, x.y], [x.x + x.w, x.y], [x.x + x.w, x.y + x.h], [x.x, x.y + x.h]] as Array<[number, number]>];
      if (x.kind === 'polygon' && (x.paint.fill === G.labelFill || x.paint.fill === G.tagFill)) return [x.points];
      return [];
    });
    const sources = [
      'gitGraph TB:\ncommit id:"a"\nbranch feature\ncheckout main\ncommit id:"b" tag:"second-release-candidate"\ncheckout feature\ncommit id:"c"',
      'gitGraph BT:\ncommit id:"a"\nbranch feature\ncheckout main\ncommit id:"b" tag:"second-release-candidate"\ncheckout feature\ncommit id:"c"',
      'gitGraph\ncommit id:"a"\nbranch feature\ncommit id:"f"\ncheckout main\ncommit id:"a much longer commit id that runs down a long way"',
      'gitGraph\ncommit id:"base"\nbranch feature\ncheckout main\ncommit id:"release-candidate-2026.12"\ncheckout feature\ncommit id:"preview" tag:"client-desktop-preview-2026.12.06" tag:"v2.1"',
    ];
    for (const src of sources) {
      const s = draw(src);
      for (const b of bullets(s)) for (const o of outlines(s)) expect(distance(o, b.cx, b.cy), src).toBeGreaterThanOrEqual(G.commitRadius - 0.01);
    }
  });
});
