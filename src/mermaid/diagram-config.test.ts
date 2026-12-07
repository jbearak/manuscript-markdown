import { describe, expect, it } from 'bun:test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diagramConfig } from './diagram-config';
import { renderMermaid } from './index';

/** How long `run` takes, in ms, once warmed up */
const timed = (run: () => void) => { const t = performance.now(); run(); return performance.now() - t; };

describe('diagram config', () => {
  it('reads front matter that is a flow map from its start', () => {
    const c = diagramConfig('radar', '{title: Example, config: {radar: {width: 271}}}', 'radar-beta');
    expect([c.title, c.settings.get('width')]).toEqual(['Example', '271']);
  });

  it('takes a lone init directive\'s config in place of the type\'s settings, and drops it where there are several, as Mermaid does', () => {
    const fm = 'config:\n  radar:\n    width: 250';
    expect(diagramConfig('radar', fm, '%%{init: {"config": {"width": 333}, "radar": {"width": 444}}}%%\nradar-beta').settings.get('width')).toBe('333');
    expect(diagramConfig('radar', fm, '%%{init: {"config": {"width": 333}}}%%\n%%{init: {"radar": {"width": 555}}}%%\nradar-beta').settings.get('width')).toBe('555');
    expect(diagramConfig('radar', fm, '%%{init: {"config": {"width": 333}}}%%\n%%{init: {"radar": {"height": 9}}}%%\nradar-beta').settings.get('width')).toBe('250');
    // One that isn't JSON leaves them all unread
    expect(diagramConfig('radar', fm, '%%{init: {"radar": {"width": 333}}}%%\n%%{init: {radar: }}%%\nradar-beta').settings.get('width')).toBe('250');
  });

  it('reads no directive written in the front matter', () => {
    // In single quotes, its JSON is as Mermaid would read a directive
    const src = '---\ntitle: \'%%{init: {"gitGraph": {"mainBranchName": "x"}}}%%\'\nconfig:\n  gitGraph:\n    mainBranchName: trunk\n---\ngitGraph\n  commit';
    const r = renderMermaid(src);
    expect(r.ok && r.diagram.svg).toContain('>trunk<');
  });

  it('counts a directive with no arguments, as Mermaid does, and drops no others for it', () => {
    const fm = 'config:\n  radar:\n    width: 250';
    // A second directive, though it says nothing: the first's config is dropped
    expect(diagramConfig('radar', fm, '%%{init: {"config": {"width": 333}}}%%\n%%{init}%%\nradar-beta').settings.get('width')).toBe('250');
    // One with nothing after its colon is no JSON to fail
    expect(diagramConfig('radar', fm, '%%{init: {"radar": {"width": 333}}}%%\n%%{init: }%%\nradar-beta').settings.get('width')).toBe('333');
    // An unclosed one is read to the end, as Mermaid reads it, and isn't JSON
    expect(diagramConfig('radar', fm, '%%{init: {"radar": {"width": 333}}}%%\nradar-beta\n%%{init: {"radar"').settings.get('width')).toBe('250');
  });

  it('reads deeply nested and many flow collections in time and stack linear in them', () => {
    const nested = (n: number) => 'other: ' + '{a: '.repeat(n) + '1' + '}'.repeat(n) + '\nconfig: {radar: {width: 271}}';
    expect(diagramConfig('radar', nested(20_000), 'radar-beta').settings.get('width')).toBe('271');
    expect(diagramConfig('radar', '{x: ' + '{a: '.repeat(20_000) + '1' + '}'.repeat(20_000) + ', config: {radar: {width: 271}}}', 'radar-beta').settings.get('width')).toBe('271');
    const many = (n: number) => () => {
      diagramConfig('radar', Array.from({ length: n }, (_, i) => 'k' + i + ': {a: 1}').join('\n') + '\nconfig: {radar: {width: 271}}', 'radar-beta');
      diagramConfig('radar', '{' + Array.from({ length: n }, (_, i) => 'k' + i + ': [1]').join(', ') + '}', 'radar-beta');
    };
    timed(many(200));
    const small = timed(many(1000)), large = timed(many(4000));
    expect(large).toBeLessThan(8 * small + 20);
  }, 30000);

  it('ends front matter only at a fence as indented as its opening, not one inside a block scalar', () => {
    const src = '---\ntitle: |\n  Line one\n  ---\n  %%{init: {"radar": {"width": 333}}}%%\nconfig:\n  radar:\n    width: 250\n---\nradar-beta\n  axis a, b, c\n  curve c{1, 2, 3}';
    const r = renderMermaid(src);
    expect(r.ok).toBe(true);
    const plain = renderMermaid('---\nconfig:\n  radar:\n    width: 250\n---\nradar-beta\n  axis a, b, c\n  curve c{1, 2, 3}');
    expect(r.ok && plain.ok && r.diagram.width).toBe(plain.ok ? plain.diagram.width : -1);
  });

  it('reads a block scalar as one value, and none of its lines as keys', () => {
    for (const [fm, title] of [['title: |\n  Quarterly\n  results\nconfig:\n  radar:\n    width: 250', 'Quarterly\nresults'], ['title: >-\n  Quarterly\n  results\nconfig:\n  radar:\n    width: 250', 'Quarterly results']]) {
      const c = diagramConfig('radar', fm, 'radar-beta');
      expect([c.title, c.settings.get('width')]).toEqual([title, '250']);
    }
    expect(diagramConfig('radar', 'config:\n  radar: |\n    width: 271', 'radar-beta').settings.get('width')).toBeUndefined();
  });

  it('reads a block scalar by its indentation indicator, where it has one', () => {
    expect(diagramConfig('radar', 'title: |2\n    Quarterly\n  results', 'radar-beta').title).toBe('  Quarterly\nresults');
    expect(diagramConfig('radar', 'config:\n  radar:\n    x: >1\n      wide\n     narrow\n    width: 250', 'radar-beta').settings.get('width')).toBe('250');
  });

  it('folds a block scalar as YAML does: more indented lines keep their line breaks', () => {
    const title = (fm: string) => diagramConfig('radar', fm, 'radar-beta').title;
    expect(title('title: >-\n  Quarterly\n    regional\n  results')).toBe('Quarterly\n  regional\nresults');
    // Past blank lines, one break for each between text lines; one more
    // beside a more indented line
    expect(title('title: >\n  a\n\n  b\n\n    c\n  d')).toBe('a\nb\n\n  c\nd');
    // Lines as indented as each other still joined by spaces
    expect(title('title: >\n  a\n  b\n  c')).toBe('a b c');
  });

  it('reads a plain scalar in a flow map over lines, as YAML folds it', () => {
    const c = diagramConfig('radar', '{title: Quarterly\n  results, config: {radar: {width: 271}}}', 'radar-beta');
    expect([c.title, c.settings.get('width')]).toEqual(['Quarterly results', '271']);
  });

  it('reads a flow sequence of one-pair maps, and the keys after it', () => {
    expect(diagramConfig('radar', '{other: [ignored: 1, {b: 2}, c], config: {radar: {width: 271}}}', 'radar-beta').settings.get('width')).toBe('271');
  });

  it('reads past unclosed flow collections in linear time', () => {
    const run = (n: number) => () => { diagramConfig('radar', 'k: {\n'.repeat(n) + 'config:\n  radar:\n    width: 1', 'radar-beta'); diagramConfig('radar', 'k: [\n'.repeat(n), 'radar-beta'); };
    timed(run(500));
    const small = timed(run(2000)), large = timed(run(8000));
    expect(large).toBeLessThan(8 * small + 20);
  }, 30000);

  it('reads an init directive after a bare opening, as Mermaid does', () => {
    expect(diagramConfig('radar', undefined, 'radar-beta\n%%{\n%%{init: {"radar": {"width": 333}}}%%').settings.get('width')).toBe('333');
    // Many bare openings, in linear time
    const run = (n: number) => () => diagramConfig('radar', undefined, 'radar-beta\n' + '%%{\n'.repeat(n) + '%%{init: {"radar": {"width": 333}}}%%');
    timed(run(500));
    const small = timed(run(3000)), large = timed(run(12_000));
    expect(large).toBeLessThan(8 * small + 20);
  }, 30000);

  it('reads front matter whose fences are indented, without their indent, as Mermaid does', () => {
    const src = '  ---\ntitle: Example\n  config:\n    radar:\n      width: 250\n  ---\nradar-beta\n  axis a, b, c\n  curve c{1, 2, 3}';
    const plain = '---\ntitle: Example\nconfig:\n  radar:\n    width: 250\n---\nradar-beta\n  axis a, b, c\n  curve c{1, 2, 3}';
    const r = renderMermaid(src), q = renderMermaid(plain);
    expect(r.ok && q.ok && r.diagram.svg).toBe(q.ok ? q.diagram.svg : '');
  });

  it('ends a directive before the header in linear time, however its line goes on', () => {
    const run = (n: number) => () => renderMermaid('%%{init: {}' + '}%%%%'.repeat(n) + '\u2028x\nradar-beta\n  axis a');
    timed(run(500));
    const small = timed(run(2000)), large = timed(run(8000));
    expect(large).toBeLessThan(8 * small + 20);
  }, 30000);

  // Under Node, the extension's runtime, whose stack is smaller than Bun's
  const node = Bun.which('node');
  it.skipIf(!node)('reads deeply nested flow maps within Node\'s stack', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'diagram-config-'));
    try {
      const bundle = join(dir, 'diagram-config.cjs');
      await build({ entryPoints: [join(import.meta.dir, 'diagram-config.ts')], bundle: true, platform: 'node', target: 'node22', format: 'cjs', outfile: bundle, logLevel: 'error' });
      const fm = '{x: ' + '{a: '.repeat(9500) + '1' + '}'.repeat(9500) + ', config: {radar: {width: 271}}}';
      const script = 'console.log(require(' + JSON.stringify(bundle) + ').diagramConfig("radar", ' + JSON.stringify(fm) + ', "radar-beta").settings.get("width"))';
      const result = Bun.spawnSync([node!, '-e', script]);
      expect(result.stderr.toString()).toBe('');
      expect(result.stdout.toString()).toBe('271\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('reads a flow map\'s keys in linear time, blanks after one too', () => {
    const run = (n: number) => () => {
      for (const fm of ['config: {radar: {width' + ' '.repeat(n) + '}}', 'config: {radar: {width' + ' '.repeat(n) + ': 3}}', '{config: {radar: {width' + ' '.repeat(n) + '}}}']) diagramConfig('radar', fm, 'radar-beta');
    };
    timed(run(1000));
    const small = timed(run(12_000)), large = timed(run(48_000));
    // Four times the length: about four times the time where it's linear
    expect(large).toBeLessThan(8 * small + 20);
  }, 30000);
});
