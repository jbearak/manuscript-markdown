#!/usr/bin/env bun
/**
 * Builds the CLI's native binary for the platform it runs on, into bin/:
 *
 *   bun scripts/build-binary.ts
 *
 * Bun compiles it to machine code (--aot), which starts ten times as fast as
 * the JavaScript in a binary of Bun's did, in half the memory. It can't do so
 * for another platform, so the release workflow builds each one on its own.
 */

import { $ } from 'bun';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface PlatformInfo {
    platform: 'darwin' | 'linux' | 'windows';
    arch: 'arm64' | 'x64';
    binary_name: string;
}

export function detect_platform(): PlatformInfo | undefined {
    const platform = process.platform === 'darwin' ? 'darwin'
        : process.platform === 'linux' ? 'linux'
        : process.platform === 'win32' ? 'windows'
        : undefined;

    const arch = process.arch === 'arm64' ? 'arm64'
        : process.arch === 'x64' ? 'x64'
        : undefined;

    if (!platform || !arch) {
        return undefined;
    }

    const binary_name = platform === 'windows'
        ? `manuscript-markdown-${platform}-${arch}.exe`
        : `manuscript-markdown-${platform}-${arch}`;

    return { platform, arch, binary_name };
}

const PATHS = {
    styles: 'src/csl-styles',
    locales: 'src/csl-locales',
    pdfFonts: 'src/pdf-fonts',
    generated: 'out/native-generated',
    generatedAssets: 'out/native-generated/csl-assets.ts',
    generatedPdfAssets: 'out/native-generated/pdf-assets.ts',
    generatedEntry: 'out/native-generated/native-cli.ts',
    bin: 'bin',
};

function ensure_dir(dir_path: string): void {
    if (!fs.existsSync(dir_path)) {
        fs.mkdirSync(dir_path, { recursive: true });
    }
}

function generated_import_path(asset_path: string): string {
    let relative = path.relative(PATHS.generated, asset_path).split(path.sep).join('/');
    if (!relative.startsWith('.')) relative = './' + relative;
    return relative;
}

/** The commit `dir`, a checkout's top folder, is at, which `--version` shows,
 *  or undefined for a release, whose commit has the tag of its version. Also
 *  undefined without git, or where `dir` is a source archive's, not a
 *  checkout, though a repository may hold it. */
export function build_commit(dir: string, version: string): string | undefined {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    try {
        if (git('rev-parse', '--show-prefix') !== '') return undefined;
        if (git('tag', '--points-at', 'HEAD').split(/\s+/).includes('v' + version)) return undefined;
        return git('rev-parse', 'HEAD').slice(0, 8) || undefined;
    } catch {
        return undefined;
    }
}

function generate_native_entry(commit: string | undefined): void {
    fs.rmSync(PATHS.generated, { recursive: true, force: true });
    ensure_dir(PATHS.generated);

    const styles = fs.readdirSync(PATHS.styles)
        .filter(file => file.endsWith('.csl'))
        .sort();
    const locales = fs.readdirSync(PATHS.locales)
        .filter(file => file.endsWith('.xml'))
        .sort();

    const lines: string[] = [];
    styles.forEach((file, index) => {
        lines.push(`import style${index} from ${JSON.stringify(generated_import_path(path.join(PATHS.styles, file)))} with { type: 'text' };`);
    });
    locales.forEach((file, index) => {
        lines.push(`import locale${index} from ${JSON.stringify(generated_import_path(path.join(PATHS.locales, file)))} with { type: 'text' };`);
    });
    lines.push('');
    lines.push('export const bundledStyles = new Map<string, string>([');
    styles.forEach((file, index) => {
        lines.push(`  [${JSON.stringify(path.basename(file, '.csl'))}, style${index}],`);
    });
    lines.push(']);');
    lines.push('');
    lines.push('export const bundledLocales = new Map<string, string>([');
    locales.forEach((file, index) => {
        lines.push(`  [${JSON.stringify(path.basename(file, '.xml').replace(/^locales-/, ''))}, locale${index}],`);
    });
    lines.push(']);');
    lines.push('');
    fs.writeFileSync(PATHS.generatedAssets, lines.join('\n'));

    // PDF export's fonts, embedded as files the binary reads, and their licenses
    // and the project's NOTICE, which it prints for --licenses. A module of their
    // own, which the entry requires only when a PDF or the notices are wanted.
    const pdfLines: string[] = [];
    const fonts = fs.readdirSync(PATHS.pdfFonts).filter(file => file.endsWith('.ttf')).sort();
    fonts.forEach((file, index) => {
        pdfLines.push(`import font${index} from ${JSON.stringify(generated_import_path(path.join(PATHS.pdfFonts, file)))} with { type: 'file' };`);
    });
    const notices = ['NOTICE.txt', ...fs.readdirSync(PATHS.pdfFonts).filter(file => file.endsWith('.txt')).sort().map(file => path.join(PATHS.pdfFonts, file))];
    notices.forEach((file, index) => {
        pdfLines.push(`import notice${index} from ${JSON.stringify(generated_import_path(file))} with { type: 'text' };`);
    });
    pdfLines.push('');
    pdfLines.push(`export const bundledNotices = [${notices.map((_, index) => 'notice' + index).join(', ')}];`);
    pdfLines.push('export const bundledPdfFonts = new Map<string, string>([');
    fonts.forEach((file, index) => {
        pdfLines.push(`  [${JSON.stringify(file)}, font${index}],`);
    });
    pdfLines.push(']);');
    pdfLines.push('');
    fs.writeFileSync(PATHS.generatedPdfAssets, pdfLines.join('\n'));

    fs.writeFileSync(PATHS.generatedEntry, [
        "import { registerBundledCslAssets } from '../../src/csl-loader';",
        "import { main, registerBuildCommit } from '../../src/cli';",
        "import { registerBundledPdfFonts } from '../../src/pdf/embedded-fonts';",
        "import { bundledStyles, bundledLocales } from './csl-assets';",
        '',
        `registerBuildCommit(${JSON.stringify(commit)});`,
        'registerBundledCslAssets({ styles: bundledStyles, locales: bundledLocales });',
        '// Required on first use, so a run that makes no PDF never evaluates the fonts',
        "registerBundledPdfFonts(() => require('./pdf-assets'));",
        '',
        'main().catch(error => {',
        "  console.error(error instanceof Error ? error.message : String(error));",
        '  process.exit(1);',
        '});',
        '',
    ].join('\n'));
}

async function main(): Promise<void> {
    // The first with --aot
    if (!Bun.semver.satisfies(Bun.version, '>=1.5.0')) {
        throw new Error(`Bun 1.5.0 or later is needed to build the binary, and this is ${Bun.version}. Run: bun upgrade`);
    }
    const platform_info = detect_platform();
    if (!platform_info) {
        throw new Error(`Unsupported platform: ${process.platform}-${process.arch}`);
    }

    const output_path = path.join(PATHS.bin, platform_info.binary_name);
    const commit = build_commit(process.cwd(), JSON.parse(fs.readFileSync('package.json', 'utf8')).version);
    generate_native_entry(commit);
    try {
        ensure_dir(PATHS.bin);
        await $`${process.execPath} build ${PATHS.generatedEntry} --compile --aot --minify --outfile=${output_path}`;
    } finally {
        fs.rmSync(PATHS.generated, { recursive: true, force: true });
    }
    console.log(`\nBinary ready at: ${path.resolve(output_path)}${commit ? ` (commit ${commit})` : ''}`);
}

if (import.meta.main) {
    main().catch((error) => {
        console.error('Build failed:', error);
        process.exit(1);
    });
}
