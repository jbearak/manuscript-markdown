import * as esbuild from 'esbuild';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const shared = {
  bundle: true,
  platform: 'node',
  // VS Code 1.103.2, our minimum supported version, ships Node.js 22.
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  minify: true,
  outdir: 'out',
  // Keep __dirname/__filename as runtime values (esbuild default for
  // platform:'node'), which csl-loader.ts relies on to find bundled
  // CSL styles relative to the output directory.
};

// The Mermaid renderer is a bundle of its own, out/mermaid.js, loaded the
// first time a diagram is drawn (see src/mermaid/load.ts): this keeps it
// out of the extension and language server bundles, turning load.ts's
// require of ./renderer into a require of ./mermaid.js beside them.
const loader = path.join('src', 'mermaid', 'load.ts');
/** @type {import('esbuild').Plugin} */
const lazyMermaid = {
  name: 'lazy-mermaid',
  setup(build) {
    build.onResolve({ filter: /^\.\/renderer$/ }, args =>
      args.importer.endsWith(loader) ? { path: './mermaid.js', external: true } : undefined);
  },
};

// fontkit, which PDF export and the Mermaid renderer's PNGs both read
// fonts with, is one file of its own, out/fontkit.js, that each bundle
// requires where it would have its own copy.
/** @type {import('esbuild').Plugin} */
const sharedFontkit = {
  name: 'shared-fontkit',
  setup(build) {
    build.onResolve({ filter: /^@pdf-lib\/fontkit$/ }, () => ({ path: './fontkit.js', external: true }));
  },
};

/** @type {import('esbuild').BuildOptions[]} */
export const configs = [
  {
    ...shared,
    entryPoints: ['src/extension.ts'],
    external: ['vscode'],
    outbase: 'src',
    plugins: [lazyMermaid, sharedFontkit],
  },
  {
    ...shared,
    entryPoints: ['src/lsp/server.ts'],
    // Flatten into out/server.js (not out/lsp/server.js) so the
    // extension can find it at context.asAbsolutePath('out/server.js').
    outbase: 'src/lsp',
    external: [],
    plugins: [lazyMermaid, sharedFontkit],
  },
  {
    ...shared,
    entryPoints: { mermaid: 'src/mermaid/renderer.ts' },
    plugins: [sharedFontkit],
  },
  {
    ...shared,
    entryPoints: { fontkit: '@pdf-lib/fontkit' },
  },
];

// Built when run (node esbuild.mjs), not when a test imports the configs;
// run by a symlink too, as Node gives import.meta.url its real path
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (watch) {
    const contexts = await Promise.all(configs.map(c => esbuild.context(c)));
    await Promise.all(contexts.map(ctx => ctx.watch()));
    console.log('[esbuild] watching for changes…');
  } else {
    await Promise.all(configs.map(c => esbuild.build(c)));
  }
}
