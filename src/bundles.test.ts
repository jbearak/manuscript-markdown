import { describe, expect, it } from 'bun:test';
import { build, type BuildOptions, type Metafile } from 'esbuild';
import { basename, dirname, join } from 'node:path';
// @ts-expect-error esbuild.mjs is plain JavaScript, outside the project
import { configs } from '../esbuild.mjs';

// What each bundle esbuild.mjs builds holds: the Mermaid renderer and
// fontkit load only when they're needed (see src/mermaid/load.ts), so the
// extension, which loads when a Markdown file opens, and the language
// server carry neither.
const root = join(import.meta.dir, '..');
const all = configs as BuildOptions[];
const built = new Map<BuildOptions, Promise<Metafile>>();
const metafile = (config: BuildOptions): Promise<Metafile> => {
  if (!built.has(config)) built.set(config, build({ ...config, absWorkingDir: root, write: false, metafile: true, sourcemap: false, logLevel: 'error' }).then(r => r.metafile!));
  return built.get(config)!;
};
const configOf = (entry: string) => all.find(c => JSON.stringify(c.entryPoints).includes(entry))!;
const inputs = async (entry: string): Promise<string[]> => Object.keys((await metafile(configOf(entry))).inputs);
// The modules of src/mermaid that may load with the extension or the
// language server: what import, export and the preview read before a
// diagram is drawn, and the loader
const EAGER = ['src/mermaid/info.ts', 'src/mermaid/cell-options.ts', 'src/mermaid/source.ts', 'src/mermaid/xml.ts', 'src/mermaid/load.ts'];
const RENDERER = ['src/mermaid/index.ts', 'src/mermaid/theme.ts', 'src/mermaid/font-widths.ts', 'src/mermaid/raster.ts', 'src/mermaid/flowchart-render.ts'];

describe('bundles', () => {
  it('keeps the Mermaid renderer and fontkit out of the extension and the language server', async () => {
    for (const entry of ['src/extension.ts', 'src/lsp/server.ts']) {
      const files = await inputs(entry);
      for (const f of files.filter(f => f.startsWith('src/mermaid/'))) expect(EAGER, entry + ' holds ' + f).toContain(f);
      expect(files.some(f => f.includes('@pdf-lib/fontkit')), entry).toBe(false);
    }
    expect(await inputs('src/extension.ts')).toEqual(expect.arrayContaining(EAGER));
  }, 60000);

  it('builds the renderer on its own, without fontkit or markdown-it', async () => {
    const files = await inputs('src/mermaid/renderer.ts');
    for (const f of RENDERER) expect(files).toContain(f);
    expect(files.some(f => f.includes('@pdf-lib/fontkit'))).toBe(false);
    expect(files.some(f => f.includes('markdown-it'))).toBe(false);
  }, 60000);

  it('requires, beside each bundle, only files the build writes there', async () => {
    const written = new Map<string, Set<string>>();
    const metas = await Promise.all(all.map(metafile));
    for (const meta of metas) {
      for (const out of Object.keys(meta.outputs)) {
        if (!written.has(dirname(out))) written.set(dirname(out), new Set());
        written.get(dirname(out))!.add(basename(out));
      }
    }
    let externals = 0;
    for (const meta of metas) {
      for (const [out, { imports }] of Object.entries(meta.outputs)) {
        for (const { path, external } of imports) {
          if (!external || !path.startsWith('.')) continue;
          externals++;
          expect(written.get(dirname(join(dirname(out), path)))?.has(basename(path)), out + ' requires ' + path).toBe(true);
        }
      }
    }
    // mermaid.js from the extension, fontkit.js from the extension and the renderer
    expect(externals).toBeGreaterThanOrEqual(3);
  }, 60000);
});
