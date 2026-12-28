import * as esbuild from 'esbuild';
import { readFileSync, realpathSync } from 'node:fs';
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

// Code that loads the first time it's needed, not when the extension or the
// language server starts. Each is a file of its own in out/, built below,
// and a bundle that imports it requires that file instead of holding a
// copy. Our own modules are keyed by path, packages by name.
const lazy = {
  // The Mermaid renderer, reached through src/mermaid/load.ts
  'src/mermaid/renderer.ts': './mermaid.js',
  // PDF export and pdf-lib
  'src/pdf-export.ts': './pdf.js',
  // The .xlsx reader, and the .dta one, with @jbearak/dta-parser
  'src/xlsx-parser.ts': './xlsx.js',
  'src/dta-parser.ts': './dta.js',
  // The YAML values reader, with the yaml package (see src/values.ts)
  'src/yaml-values.ts': './yaml.js',
  // The .rds reader, with @jbearak/r-data-parser, and what runs R to read the
  // .rds files that it can't, where the user turned that on
  'src/rds-read.ts': './rds-read.js',
  'src/rds-convert.ts': './rds.js',
  // citeproc, which src/citation-engine.ts requires the first time it's asked for
  citeproc: './citeproc.js',
  // fontkit, which PDF export and the Mermaid renderer's PNGs both read fonts with
  '@pdf-lib/fontkit': './fontkit.js',
};
// Each key's last part, the only imports the plugin looks at
const lazyNames = Object.keys(lazy).map(k => path.basename(k, '.ts'));
/** @type {import('esbuild').Plugin} */
const lazyFiles = {
  name: 'lazy-files',
  setup(build) {
    const root = build.initialOptions.absWorkingDir ?? process.cwd();
    build.onResolve({ filter: new RegExp('(^|/)(' + lazyNames.join('|') + ')$') }, args => {
      if (args.kind === 'entry-point') return undefined;
      const key = args.path.startsWith('.')
        ? path.relative(root, path.join(args.resolveDir, args.path + '.ts')).split(path.sep).join('/')
        : args.path;
      return Object.hasOwn(lazy, key) ? { path: lazy[key], external: true } : undefined;
    });
  },
};

/** @type {import('esbuild').BuildOptions[]} */
export const configs = [
  {
    ...shared,
    entryPoints: ['src/extension.ts'],
    external: ['vscode'],
    outbase: 'src',
    plugins: [lazyFiles],
  },
  {
    ...shared,
    entryPoints: ['src/lsp/server.ts'],
    // Flatten into out/server.js (not out/lsp/server.js) so the
    // extension can find it at context.asAbsolutePath('out/server.js').
    outbase: 'src/lsp',
    external: [],
    plugins: [lazyFiles],
  },
  // The files in `lazy`: each its own bundle, without splitting
  {
    ...shared,
    entryPoints: { mermaid: 'src/mermaid/renderer.ts', pdf: 'src/pdf-export.ts', xlsx: 'src/xlsx-parser.ts', dta: 'src/dta-parser.ts', yaml: 'src/yaml-values.ts', 'rds-read': 'src/rds-read.ts', rds: 'src/rds-convert.ts' },
    plugins: [lazyFiles],
  },
  {
    ...shared,
    entryPoints: { fontkit: '@pdf-lib/fontkit' },
  },
  {
    ...shared,
    entryPoints: { citeproc: 'citeproc' },
    // Its copyright and license notice, which minifying drops
    banner: { js: '/*\n' + readFileSync(new URL('node_modules/citeproc/LICENSE', import.meta.url), 'utf8') + '*/' },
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
