#!/usr/bin/env bun
/**
 * Compares PDF export's page count with LibreOffice's for the same .docx.
 *
 * LibreOffice lays a .docx out much as Word does, so the pages it gives the
 * .docx export builds are the yardstick for the pages PDF export gives it.
 * For each Markdown file: export the .docx, have LibreOffice convert it to
 * PDF, have PDF export draw it, and compare page counts and the first line
 * of each page (pdftotext), which shows where layout drifts.
 *
 * Usage:
 *   bun scripts/pdf-page-parity.ts [--soffice <path>] [--out <dir>] [--template <file.docx>] <file.md | dir>...
 * --template exports each file with that template, as for a template's
 * layout, such as its columns.
 * Needs LibreOffice (soffice; or MANUSCRIPT_MARKDOWN_SOFFICE) and poppler's
 * pdfinfo and pdftotext. Exits 1 when a document is outside the tolerance:
 * the larger of 1 page and 5% of LibreOffice's count (not rounded).
 *
 * LibreOffice is given the faces PDF export draws in, so the two differ in
 * layout and not in fonts: Calibri is Carlito in both by default, and the
 * run's profile replaces Consolas, which neither has, with Liberation Mono.
 */

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { convertDocxToPdf } from '../src/pdf-export';

const ROOT = path.join(__dirname, '..');

export const CONSOLAS_SUBSTITUTION_XCU = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
  '<item oor:path="/org.openoffice.Office.Common/Font/Substitution"><prop oor:name="Replacement" oor:op="fuse"><value>true</value></prop></item>',
  '<item oor:path="/org.openoffice.Office.Common/Font/Substitution/FontPairs"><node oor:name="_0" oor:op="replace">'
    + '<prop oor:name="Always" oor:op="fuse"><value>true</value></prop>'
    + '<prop oor:name="OnScreenOnly" oor:op="fuse"><value>false</value></prop>'
    + '<prop oor:name="ReplaceFont" oor:op="fuse"><value>Consolas</value></prop>'
    + '<prop oor:name="SubstituteFont" oor:op="fuse"><value>Liberation Mono</value></prop>'
    + '</node></item>',
  '</oor:items>',
  '',
].join('\n');

export const tolerance = (libreOfficePages: number) => Math.max(1, libreOfficePages * 0.05);

/** LibreOffice's PDF of `docxPath`, written to `outDir` */
export function libreOfficePdf(soffice: string, docxPath: string, outDir: string): string {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'mm-lo-profile-'));
  try {
    mkdirSync(path.join(profile, 'user'), { recursive: true });
    writeFileSync(path.join(profile, 'user', 'registrymodifications.xcu'), CONSOLAS_SUBSTITUTION_XCU);
    // A PDF left from an earlier run mustn't pass for this one's
    const pdf = path.join(outDir, path.basename(docxPath, '.docx') + '.pdf');
    rmSync(pdf, { force: true });
    const result = spawnSync(soffice, ['-env:UserInstallation=' + pathToFileURL(profile).href, '--headless', '--norestore',
      '--convert-to', 'pdf', '--outdir', outDir, docxPath], { encoding: 'utf8', timeout: 180_000 });
    if (result.status !== 0 || !existsSync(pdf)) throw new Error('LibreOffice wrote no PDF for ' + docxPath + ': ' + (result.stderr || result.error?.message || 'status ' + result.status));
    return pdf;
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

export function pageCount(pdf: string): number {
  const result = spawnSync('pdfinfo', [pdf], { encoding: 'utf8' });
  const pages = Number(/Pages:\s+(\d+)/.exec(result.stdout ?? '')?.[1] ?? 0);
  if (result.status !== 0 || !(pages > 0)) throw new Error('pdfinfo read no page count from ' + pdf + ': ' + (result.stderr || result.error?.message || ''));
  return pages;
}

export function firstLines(pdf: string): string[] {
  const result = spawnSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error('pdftotext failed on ' + pdf + ': ' + (result.stderr || result.error?.message || ''));
  const text = result.stdout;
  return text.split('\f').map(page => (page.split('\n').find(l => l.trim()) ?? '').replace(/\s+/g, ' ').trim());
}

function markdownFiles(args: string[]): string[] {
  return args.flatMap(arg => statSync(arg).isDirectory()
    ? readdirSync(arg).filter(f => f.endsWith('.md')).sort().map(f => path.join(arg, f))
    : [arg]);
}

async function main() {
  const args = process.argv.slice(2);
  let soffice = process.env.MANUSCRIPT_MARKDOWN_SOFFICE ?? 'soffice';
  let outDir = mkdtempSync(path.join(os.tmpdir(), 'mm-parity-'));
  let template: string | undefined;
  const inputs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--soffice') soffice = args[++i];
    else if (args[i] === '--out') outDir = args[++i];
    else if (args[i] === '--template') {
      template = args[++i];
      if (!template || template.startsWith('--')) throw new Error('--template needs a .docx file');
    }
    else inputs.push(args[i]);
  }
  mkdirSync(outDir, { recursive: true });
  let failed = 0;
  console.log(['document', 'LibreOffice', 'export', 'diff', 'first lines matching'].join('\t'));
  for (const md of markdownFiles(inputs)) {
    const base = path.basename(md, '.md');
    const docx = path.join(outDir, base + '.docx');
    // Export writes here, so the template mustn't be here
    if (template && path.resolve(docx) === path.resolve(template)) throw new Error('The template is where ' + md + ' is exported to; put it outside ' + outDir);
    const exported = spawnSync('bun', [path.join(ROOT, 'src/cli.ts'), md, '--output', docx, '--force', ...(template ? ['--template', template] : [])], { encoding: 'utf8' });
    if (exported.status !== 0) { console.log(base + '\texport failed: ' + exported.stderr.trim()); failed++; continue; }
    const loPdf = libreOfficePdf(soffice, docx, outDir);
    const ours = path.join(outDir, base + '.export.pdf');
    writeFileSync(ours, (await convertDocxToPdf(new Uint8Array(readFileSync(docx)))).pdf);
    const lo = pageCount(loPdf), ex = pageCount(ours);
    const loLines = firstLines(loPdf), exLines = firstLines(ours);
    const matching = loLines.slice(0, Math.min(lo, ex)).filter((l, i) => l === exLines[i]).length;
    const ok = Math.abs(ex - lo) <= tolerance(lo);
    if (!ok) failed++;
    console.log([base, lo, ex, (ex - lo > 0 ? '+' : '') + (ex - lo) + (ok ? '' : ' FAIL'), matching + '/' + Math.min(lo, ex)].join('\t'));
  }
  console.log('PDFs in ' + outDir);
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) main();
