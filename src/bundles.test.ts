import { describe, expect, it } from 'bun:test';
import { build, type BuildOptions, type BuildResult } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
// @ts-expect-error esbuild.mjs is plain JavaScript, outside the project
import { configs } from '../esbuild.mjs';

// What each bundle esbuild.mjs builds holds: the Mermaid renderer, PDF
// export, the .xlsx and .dta embed readers, the YAML values reader, the .rds one and what runs R, citeproc and fontkit load only
// when they're needed (see `lazy` in esbuild.mjs), so the extension, which
// loads when a Markdown file opens, and the language server carry none of
// them.
const root = join(import.meta.dir, '..');
const all = configs as BuildOptions[];
const built = new Map<BuildOptions, Promise<BuildResult>>();
const result = (config: BuildOptions): Promise<BuildResult> => {
  if (!built.has(config)) built.set(config, build({ ...config, absWorkingDir: root, write: false, metafile: true, sourcemap: false, logLevel: 'error' }));
  return built.get(config)!;
};
/** Each output file, as out/<name>.js, and the inputs it holds */
const bundles = async (): Promise<Map<string, string[]>> => {
  const map = new Map<string, string[]>();
  for (const r of await Promise.all(all.map(result))) {
    for (const [out, { inputs }] of Object.entries(r.metafile!.outputs)) {
      if (out.endsWith('.js')) map.set(out, Object.keys(inputs));
    }
  }
  return map;
};
const inputs = async (out: string): Promise<string[]> => {
  const files = (await bundles()).get(out);
  if (!files) throw new Error('no bundle ' + out);
  return files;
};

// The modules of src/mermaid that may load with the extension or the
// language server: what import, export and the preview read before a
// diagram is drawn, and the loader
const EAGER = ['src/mermaid/info.ts', 'src/mermaid/cell-options.ts', 'src/mermaid/source.ts', 'src/mermaid/xml.ts', 'src/mermaid/load.ts'];
const RENDERER = ['src/mermaid/index.ts', 'src/mermaid/theme.ts', 'src/mermaid/font-widths.ts', 'src/mermaid/raster.ts', 'src/mermaid/flowchart-render.ts'];

// A package's files, wherever its node_modules is: esbuild names a
// symlinked install's by the path it resolves to
const pkg = (name: string, f: string) => f.includes('node_modules/' + name + '/');
// Each file loaded when it's needed, and the inputs only it may hold
const LAZY: Record<string, (f: string) => boolean> = {
  'out/mermaid.js': f => f.startsWith('src/mermaid/') && !EAGER.includes(f),
  'out/pdf.js': f => f === 'src/pdf-export.ts' || f.startsWith('src/pdf/') || pkg('pdf-lib', f),
  'out/xlsx.js': f => /^src\/xlsx-\w+\.ts$/.test(f),
  'out/dta.js': f => f === 'src/dta-parser.ts' || pkg('@jbearak/dta-parser', f),
  'out/yaml.js': f => f === 'src/yaml-values.ts' || pkg('yaml', f),
  'out/rds-read.js': f => f === 'src/rds-read.ts' || pkg('@jbearak/r-data-parser', f),
  'out/rds.js': f => f === 'src/rds-convert.ts' || f === 'src/rds-script.ts',
  'out/citeproc.js': f => pkg('citeproc', f),
  'out/fontkit.js': f => pkg('@pdf-lib/fontkit', f),
};
// What the renderer's PNGs share with PDF export: font files and PNG writing
const SHARED_WITH_RENDERER = ['src/pdf/font-files.ts', 'src/pdf/embedded-fonts.ts', 'src/pdf/images.ts'];

describe('bundles', () => {
  it('keeps what loads when needed out of the extension and the language server', async () => {
    for (const out of ['out/extension.js', 'out/server.js']) {
      const files = await inputs(out);
      for (const [lazy, holds] of Object.entries(LAZY)) {
        expect(files.filter(holds), out + ' holds what ' + lazy + ' does').toEqual([]);
      }
    }
    expect(await inputs('out/extension.js')).toEqual(expect.arrayContaining(EAGER));
  }, 60000);

  it('builds each on its own, holding what no other bundle does', async () => {
    const all = await bundles();
    for (const [lazy, holds] of Object.entries(LAZY)) {
      expect(all.get(lazy)?.some(holds), lazy).toBe(true);
      for (const [out, files] of all) {
        if (out === lazy) continue;
        const stray = files.filter(holds).filter(f => !(out === 'out/mermaid.js' && SHARED_WITH_RENDERER.includes(f)));
        expect(stray, out + ' holds what ' + lazy + ' does').toEqual([]);
      }
    }
    // SheetJS, which tests write workbooks with, is in none
    for (const [out, files] of all) expect(files.filter(f => /@e965\/|\bxlsx\.m?js$/.test(f)), out).toEqual([]);
    // Nor is markdown-it, nor what it reads links with, which tests check our
    // own parser against (see src/markdown)
    for (const [out, files] of all) expect(files.filter(f => ['markdown-it', 'linkify-it', 'mdurl', 'uc.micro', 'punycode.js'].some(name => pkg(name, f))), out).toEqual([]);
    expect((await inputs('out/mermaid.js')).filter(f => f.startsWith('src/markdown/'))).toEqual([]);
    for (const f of RENDERER) expect(await inputs('out/mermaid.js')).toContain(f);
  }, 60000);

  it('keeps the copyright notice of citeproc, which its license asks for', async () => {
    const files = (await Promise.all(all.map(result))).flatMap(r => r.outputFiles!);
    expect(files.find(f => basename(f.path) === 'citeproc.js')!.text).toStartWith('/*\n\tCopyright (c) 2009-2019 Frank Bennett\n');
  }, 60000);

  it('requires, beside each bundle, only files the build writes there', async () => {
    const written = new Map<string, Set<string>>();
    const metas = (await Promise.all(all.map(result))).map(r => r.metafile!);
    for (const meta of metas) {
      for (const out of Object.keys(meta.outputs)) {
        if (!written.has(dirname(out))) written.set(dirname(out), new Set());
        written.get(dirname(out))!.add(basename(out));
      }
    }
    const required = new Set<string>();
    for (const meta of metas) {
      for (const [out, { imports }] of Object.entries(meta.outputs)) {
        for (const { path, external } of imports) {
          if (!external || !path.startsWith('.')) continue;
          required.add(basename(path));
          expect(written.get(dirname(join(dirname(out), path)))?.has(basename(path)), out + ' requires ' + path).toBe(true);
        }
      }
    }
    expect([...required].sort()).toEqual(Object.keys(LAZY).map(f => basename(f)).sort());
  }, 60000);

  it('loads none of them when the extension starts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bundles-'));
    try {
      for (const r of await Promise.all(all.map(result))) {
        for (const file of r.outputFiles!) {
          if (file.path.endsWith('.js')) writeFileSync(join(dir, relative(join(root, 'out'), file.path)), file.contents);
        }
      }
      // Each request the extension makes as it loads, with vscode stubbed
      const child = [
        "const Module = require('module');",
        'const load = Module._load;',
        "const stub = new Proxy(function () {}, { get: (t, k) => k === '__esModule' ? false : stub, apply: () => stub, construct: () => stub });",
        'const requests = [];',
        "Module._load = function (request, ...rest) { requests.push(request); return request === 'vscode' ? stub : load.call(this, request, ...rest); };",
        'require(' + JSON.stringify(join(dir, 'extension.js')) + ');',
        'process.stdout.write(JSON.stringify(requests));',
      ].join('\n');
      const run = spawnSync('node', ['-e', child], { encoding: 'utf8' });
      expect(run.stderr).toBe('');
      const requests: string[] = JSON.parse(run.stdout);
      expect(requests).toContain('vscode');
      expect(requests.filter(r => Object.keys(LAZY).some(f => r === './' + basename(f)))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
