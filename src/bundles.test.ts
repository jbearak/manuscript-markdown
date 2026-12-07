import { describe, expect, it } from 'bun:test';
import { build, type BuildOptions } from 'esbuild';
import { join } from 'node:path';
// @ts-expect-error esbuild.mjs is plain JavaScript, outside the project
import { configs } from '../esbuild.mjs';

// What each bundle esbuild.mjs builds holds: the Mermaid renderer and
// fontkit load only when they're needed (see src/mermaid/load.ts), so the
// extension, which loads when a Markdown file opens, and the language
// server carry neither.
const root = join(import.meta.dir, '..');
const inputs = async (entry: string): Promise<string[]> => {
  const config = (configs as BuildOptions[]).find(c => JSON.stringify(c.entryPoints).includes(entry))!;
  const result = await build({ ...config, absWorkingDir: root, write: false, metafile: true, sourcemap: false, logLevel: 'error' });
  return Object.keys(result.metafile!.inputs);
};
const RENDERER = ['src/mermaid/index.ts', 'src/mermaid/theme.ts', 'src/mermaid/font-widths.ts', 'src/mermaid/raster.ts', 'src/mermaid/flowchart-render.ts'];

describe('bundles', () => {
  it('keeps the Mermaid renderer and fontkit out of the extension and the language server', async () => {
    for (const entry of ['src/extension.ts', 'src/lsp/server.ts']) {
      const files = await inputs(entry);
      for (const f of RENDERER) expect(files, entry).not.toContain(f);
      expect(files.some(f => f.includes('@pdf-lib/fontkit')), entry).toBe(false);
    }
    // What import, export and the preview read before a diagram is drawn
    const extension = await inputs('src/extension.ts');
    for (const f of ['src/mermaid/info.ts', 'src/mermaid/cell-options.ts', 'src/mermaid/source.ts', 'src/mermaid/load.ts']) expect(extension).toContain(f);
  }, 60000);

  it('builds the renderer on its own, without fontkit or markdown-it', async () => {
    const files = await inputs('src/mermaid/renderer.ts');
    for (const f of RENDERER) expect(files).toContain(f);
    expect(files.some(f => f.includes('@pdf-lib/fontkit'))).toBe(false);
    expect(files.some(f => f.includes('markdown-it'))).toBe(false);
  }, 60000);
});
