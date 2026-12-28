import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readRegularFileSync } from './regular-file';
import { MAX_DOCX_BYTES } from './zip-budget';
import { MAX_BIBLIOGRAPHY_BYTES, bibliographyTextToMerge } from './bibliography-paths';
import { parseFrontmatter, normalizeBibPath, normalizeBlockquoteStyle, normalizeColorScheme, type ColorScheme, type BlockquoteStyle } from './frontmatter';
import { normalizeNewlines } from './newlines';
import { isForeignNetworkPath } from './network-path';
import { projectFiles, workingFolder } from './project-files';
import { cslDownloadName, downloadStyle, isCslAvailable, resolveCslCachePath } from './csl-loader';
import { committedLater } from './git-times';
import type { KeepsPicture } from './imported-pictures';

/** The text of the .bib at `p`, if it's a regular file: a path the
 *  frontmatter names, or a sidecar .bib, can be /dev/zero or a FIFO.
 *  Missing is none; a file there that can't be read, or is larger than
 *  MAX_BIBLIOGRAPHY_BYTES, is an error, as
 *  before, so a forced import doesn't write over entries it never read */
export function readBibIfRegular(p: string, textOf = (bytes: Buffer): string => bytes.toString('utf8')): string | undefined {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') return undefined;
    throw err;
  }
  return stat.isFile() ? textOf(readRegularFileSync(p, MAX_BIBLIOGRAPHY_BYTES)) : undefined;
}

/** A paper's text, each line end as markdown-it reads it, as \n, and without
 *  a byte order mark, as VS Code opens it, which would hide frontmatter or a
 *  heading at the start */
function readPaperText(file: string): string {
  return normalizeNewlines(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function isSymlinkSync(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Write an output file. --force replaces a symlink at `target` with the
 *  file, as one a folder holds can point anywhere, and writing through it
 *  would write over that file instead; O_NOFOLLOW refuses a link that
 *  appears in between, where the platform has it. Not over a FIFO or a
 *  device, whose open waits for a reader, or writes to the device */
/** Throws where writeOutputFile would refuse `target`: something there
 *  that is neither a regular file nor a symlink. Returns what's there */
export function assertWritableOutput(target: string): fs.Stats | undefined {
  let stat: fs.Stats | undefined;
  try {
    stat = fs.lstatSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (stat && !stat.isSymbolicLink() && !stat.isFile()) throw new Error('Output is not a regular file: ' + target);
  return stat;
}

export function writeOutputFile(target: string, data: string | Uint8Array): void {
  const stat = assertWritableOutput(target);
  if (stat?.isSymbolicLink()) fs.unlinkSync(target);
  // With O_NOFOLLOW, but on Windows, where Bun's open refuses numeric
  // flags (EINVAL) and the lstat above is what keeps a symlink from being
  // written through
  const { O_WRONLY, O_CREAT, O_TRUNC, O_NOFOLLOW } = fs.constants;
  const fd = process.platform === 'win32' ? fs.openSync(target, 'w', 0o666)
    : fs.openSync(target, O_WRONLY | O_CREAT | O_TRUNC | (O_NOFOLLOW ?? 0), 0o666);
  try {
    fs.writeFileSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
}

// Copy from the validated descriptor. Positional reads leave the export
// offset at zero, and a failed backup must stop the export before truncation.
function saveOriginal(fd: number, size: number, backup: string) {
  const copy = fs.openSync(backup, 'wx', 0o600);
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (let pos = 0; pos < size;) {
      const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, size - pos), pos);
      if (!count) throw new Error('File changed while saving recovery copy');
      fs.writeFileSync(copy, buffer.subarray(0, count));
      pos += count;
    }
    fs.fsyncSync(copy);
  } finally {
    fs.closeSync(copy);
  }
}

// Capture the intended file before conversion. A sync client can replace it
// while we render, so check the opened file before truncating anything.
export function targetWriter(link: string, input: string, format: 'docx' | 'pdf' | 'html') {
  const error = '--replace-target requires a symlink to an existing regular .' + format + ' file: ' + link;
  if (!fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(error);
  const before = fs.statSync(link, { bigint: true, throwIfNoEntry: false });
  if (!before?.isFile() || path.extname(fs.realpathSync(link)).toLowerCase() !== '.' + format) throw new Error(error);
  const source = fs.statSync(input, { bigint: true });
  if (source.dev === before.dev && source.ino === before.ino) {
    throw new Error('--replace-target would overwrite the input: ' + input);
  }

  const changed = 'Symlink target changed during export: ' + link;
  const checkLink = () => {
    const target = fs.statSync(link, { bigint: true, throwIfNoEntry: false });
    if (!fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() ||
        target?.dev !== before.dev || target.ino !== before.ino) throw new Error(changed);
  };

  return (data: Uint8Array) => {
    checkLink();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscript-recovery-'));
    const backup = path.join(dir, 'original.' + format);
    let writing = false;
    try {
      const { O_RDWR, O_NONBLOCK } = fs.constants;
      const fd = fs.openSync(link, process.platform === 'win32' ? 'r+' : O_RDWR | (O_NONBLOCK ?? 0));
      try {
        const checkOriginal = () => {
          const current = fs.fstatSync(fd, { bigint: true });
          if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino ||
              current.size !== before.size || current.mtimeNs !== before.mtimeNs) throw new Error(changed);
        };
        checkOriginal();
        saveOriginal(fd, Number(before.size), backup);
        checkOriginal();
        checkLink();
        writing = true;
        fs.ftruncateSync(fd, 0);
        fs.writeFileSync(fd, data);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      // A sync client could have moved the open file aside. This confirms
      // the destination at this instant only, without locking out later sync.
      checkLink();
      writing = false;
    } catch (err) {
      if (writing) throw new Error(String(err) + '\nRecovery copy: ' + backup, { cause: err });
      throw err;
    } finally {
      if (!writing) fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

// --- Implementation notes ---
// - Flag parsing: validate missing-next-arg and next-token-is-flag before consuming args[++i]
// - Output path: strip path.extname(inputPath) (actual-case) rather than hard-coded lowercase suffix
// - DOCX→MD conflicts: preserve combined .md + .bib conflict check for single error report

export interface CliOptions {
  help: boolean;
  version: boolean;
  inputPath: string;
  outputPath?: string;
  force: boolean;
  replaceTarget: boolean;
  citationKeyFormat: 'authorYearTitle' | 'authorYear' | 'numeric';
  bibPath?: string;
  templatePath?: string;
  noTemplate: boolean;
  authorName?: string;
  installCsl?: string;
  cslCacheDir: string;
  tableIndent: string;
  alwaysUseCommentIds: boolean;
  trackedChangeAttribution: boolean;
  pipeTableMaxLineWidth: number;
  pipeTableMaxLineWidthExplicit: boolean;
  gridTableMaxLineWidth: number;
  gridTableMaxLineWidthExplicit: boolean;
  blockquoteStyle: BlockquoteStyle;
  colors: ColorScheme;
  /** What a Markdown input exports to: --to, else --output's extension, else
   *  docx; md, the Markdown with its values filled in (see resolvedMarkdown) */
  to?: 'docx' | 'pdf' | 'html' | 'md';
  /** Print the licenses of the fonts PDF export bundles */
  licenses?: boolean;
  /** Stop, writing nothing, at any value's warning (see strictValues) */
  strict?: boolean;
  /** Run R to read the .rds files that need it (see rds-values.ts) */
  readRds?: boolean;
  /** Folders whose files a paper may show beside its project's (see
   *  project-files.ts) */
  roots: string[];
  /** A .docx whose values to check against the Markdown's files (--check) */
  checkPath?: string;
  /** Print the paper's words, overall and by section, and write nothing */
  wordCount?: boolean;
}

const DEFAULT_CSL_CACHE_DIR = path.join(os.homedir(), '.manuscript-markdown', 'csl-cache');

export function parseArgs(argv: string[]): CliOptions {
  const args = argv.slice(2);
  const options: CliOptions = {
    help: false,
    version: false,
    inputPath: '',
    force: false,
    replaceTarget: false,
    citationKeyFormat: 'authorYearTitle',
    cslCacheDir: DEFAULT_CSL_CACHE_DIR,
    tableIndent: '  ',
    noTemplate: false,
    alwaysUseCommentIds: false,
    trackedChangeAttribution: false,
    pipeTableMaxLineWidth: 120,
    pipeTableMaxLineWidthExplicit: false,
    gridTableMaxLineWidth: 120,
    gridTableMaxLineWidthExplicit: false,
    blockquoteStyle: 'GitHub',
    colors: 'guttmacher',
    roots: [],
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const requireValue = (flag: string): string => {
      if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
        throw new Error(`${flag} requires a value`);
      }
      i++;
      return args[i];
    };
    
    if (arg === '--help') {
      options.help = true;
    } else if (arg === '--version') {
      options.version = true;
    } else if (arg === '--licenses') {
      options.licenses = true;
    } else if (arg === '--strict') {
      options.strict = true;
    } else if (arg === '--word-count') {
      options.wordCount = true;
    } else if (arg === '--read-rds') {
      options.readRds = true;
    } else if (arg === '--check') {
      options.checkPath = requireValue('--check');
      // Not an empty name, as an unset shell variable gives, which would export
      if (!options.checkPath) throw new Error('--check requires a .docx file');
    } else if (arg === '--force') {
      options.force = true;
    } else if (arg === '--replace-target') {
      options.replaceTarget = true;
    } else if (arg === '--output') {
      options.outputPath = requireValue('--output');
    } else if (arg === '--citation-key-format') {
      const format = requireValue('--citation-key-format');
      if (!['authorYearTitle', 'authorYear', 'numeric'].includes(format)) {
        throw new Error(`Invalid citation key format "${format}". Use authorYearTitle, authorYear, or numeric`);
      }
      options.citationKeyFormat = format as CliOptions['citationKeyFormat'];
    } else if (arg === '--to') {
      const format = requireValue('--to').toLowerCase();
      if (format !== 'docx' && format !== 'pdf' && format !== 'html' && format !== 'md') {
        throw new Error('Invalid output format "' + format + '". Use docx, pdf, html or md');
      }
      options.to = format;
    } else if (arg === '--bib') {
      options.bibPath = requireValue('--bib');
    } else if (arg === '--root') {
      const root = requireValue('--root');
      if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error('--root is not a folder: ' + root);
      options.roots.push(root);
    } else if (arg === '--template') {
      options.templatePath = requireValue('--template');
    } else if (arg === '--no-template') {
      options.noTemplate = true;
    } else if (arg === '--author') {
      options.authorName = requireValue('--author');
    } else if (arg === '--install-csl') {
      options.installCsl = requireValue('--install-csl');
    } else if (arg === '--csl-cache-dir') {
      options.cslCacheDir = requireValue('--csl-cache-dir');
      if (!options.cslCacheDir) throw new Error('--csl-cache-dir requires a value');
    } else if (arg === '--always-use-comment-ids') {
      options.alwaysUseCommentIds = true;
    } else if (arg === '--tracked-change-attribution') {
      options.trackedChangeAttribution = true;
    } else if (arg === '--table-indent') {
      const val = requireValue('--table-indent');
      if (!/^\d+$/.test(val)) {
        throw new Error(`Invalid table indent "${val}". Use a non-negative integer`);
      }
      const n = parseInt(val, 10);
      options.tableIndent = ' '.repeat(n);
    } else if (arg === '--pipe-table-max-line-width') {
      const val = requireValue('--pipe-table-max-line-width');
      if (!/^\d+$/.test(val)) {
        throw new Error('Invalid pipe table max line width "' + val + '". Use a non-negative integer');
      }
      const n = parseInt(val, 10);
      options.pipeTableMaxLineWidth = n;
      options.pipeTableMaxLineWidthExplicit = true;
    } else if (arg === '--grid-table-max-line-width') {
      const val = requireValue('--grid-table-max-line-width');
      if (!/^\d+$/.test(val)) {
        throw new Error('Invalid grid table max line width "' + val + '". Use a non-negative integer');
      }
      const n = parseInt(val, 10);
      options.gridTableMaxLineWidth = n;
      options.gridTableMaxLineWidthExplicit = true;
    } else if (arg === '--blockquote-style') {
      const raw = requireValue('--blockquote-style');
      const style = normalizeBlockquoteStyle(raw);
      if (!style) {
        throw new Error(`Invalid blockquote style "${raw}". Use Quote, IntenseQuote, or GitHub`);
      }
      options.blockquoteStyle = style;
    } else if (arg === '--colors') {
      const raw = requireValue('--colors');
      const scheme = normalizeColorScheme(raw);
      if (!scheme) {
        throw new Error(`Invalid color scheme "${raw}". Use GitHub or Guttmacher`);
      }
      options.colors = scheme;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option "${arg}"`);
    } else if (!options.inputPath) {
      options.inputPath = arg;
    }
  }

  if (options.installCsl !== undefined && options.inputPath) {
    throw new Error('--install-csl takes no input file. Markdown export downloads missing styles automatically.');
  }
  if (!options.help && !options.version && !options.licenses && options.installCsl === undefined && !options.inputPath) {
    throw new Error('No input file specified');
  }

  if (options.wordCount) {
    const other = options.checkPath !== undefined ? '--check' : options.to ? '--to' : options.outputPath !== undefined ? '--output' : undefined;
    if (other) throw new Error('--word-count only prints counts. Run it without ' + other);
  }
  if (options.force && options.replaceTarget) throw new Error('Choose either --force or --replace-target');
  return options;
}

/** What Markdown exports to: --to, else a .pdf or .html --output, else docx */
export function mdExportFormat(options: Pick<CliOptions, 'to' | 'outputPath'>): 'docx' | 'pdf' | 'html' {
  if (options.to && options.to !== 'md') return options.to;
  const ext = options.outputPath && path.extname(options.outputPath).toLowerCase();
  return ext === '.pdf' ? 'pdf' : ext === '.html' ? 'html' : 'docx';
}

export function detectDirection(inputPath: string): 'docx-to-md' | 'md-to-docx' {
  const ext = path.extname(inputPath).toLowerCase();
  if (ext === '.docx') return 'docx-to-md';
  if (ext === '.md') return 'md-to-docx';
  throw new Error(`Unsupported file type "${ext}". Use .docx or .md`);
}

function showHelp() {
  console.log(`Usage: manuscript-markdown <input> [options]
       manuscript-markdown --install-csl <name> [--csl-cache-dir <path>]
       manuscript-markdown zotero <push|collections|authorize> [options]

Convert between Manuscript Markdown and DOCX, or export Markdown to PDF or HTML.
Conversion direction is determined by input file extension.
A PDF is the DOCX export laid out as pages, with about as many as Word gives it.
An HTML page has its images in it and leaves out comments.
Markdown export downloads missing CSL styles automatically and caches them for reuse.
"manuscript-markdown zotero --help" describes pushing a bibliography to Zotero.

Options:
  --help                          Show this help message
  --version                       Show the version, and a build's commit where it isn't a release
  --licenses                      Show the licenses of the fonts PDF export bundles
  --output <path>                 Output file path
  --force                         Overwrite outputs, replacing symlinks with files
  --strict                        Stop, writing nothing, when any value has a warning (MD→DOCX/PDF/HTML/MD)
  --check <docx>                  List a .docx's values that differ from what the values files give now, each with its sentence (MD)
  --word-count                    Print the number of words, overall and by section, with tracked changes accepted, and convert nothing
  --read-rds                      Read models, and what else only R can, from .rds files by running your own Rscript, only for files you trust
  --replace-target                Update a linked .docx, .pdf or .html in place instead of --force
  --to <format>                   What Markdown exports to: docx, pdf, html, or md with values and includes filled in (default: docx, or pdf or html for an --output so named)
  --citation-key-format <fmt>     Citation key format: authorYearTitle, authorYear, numeric (default: authorYearTitle)
  --bib <path>                    BibTeX file path (MD→DOCX)
  --root <folder>                 Also let the paper use files in this folder, outside its project (repeatable)
  --template <path>               Template DOCX file (MD→DOCX)
  --no-template                   Disable auto-reuse of existing DOCX styles (MD→DOCX)
  --author <name>                 Author name (MD→DOCX, default: OS username)
  --install-csl <name>            Download a CSL style by short name without converting a document
  --csl-cache-dir <path>          CSL style cache directory
  --table-indent <n>              Spaces per indent level in HTML tables (DOCX→MD, default: 2)
  --pipe-table-max-line-width <n> Max line width for pipe tables; 0 = always HTML (DOCX→MD, default: 120)
  --grid-table-max-line-width <n> Max line width for grid tables; 0 = always skip grid (DOCX→MD, default: 120)
  --always-use-comment-ids        Always use ID-based comment syntax (DOCX→MD)
  --tracked-change-attribution    Keep tracked changes' authors and times as {@Name (date)} (DOCX→MD)
  --blockquote-style <style>      Blockquote style: Quote, IntenseQuote, GitHub (MD→DOCX, default: GitHub)
  --colors <scheme>               Alert color scheme: GitHub, Guttmacher (MD→DOCX, default: Guttmacher)`);
}

/** The commit the binary was built from, where that's no release's (see
 *  scripts/build-binary.ts) */
let buildCommit: string | undefined;
export function registerBuildCommit(commit: string | undefined): void { buildCommit = commit; }

/** `2.1.0`, or `2.1.0 (92d7249a)` in a build between releases, which has
 *  the last one's version */
export function versionText(): string {
  const { version } = require('../package.json');
  return buildCommit ? version + ' (' + buildCommit + ')' : version;
}

export function deriveDocxToMdPaths(inputPath: string, outputPath?: string): { mdPath: string; bibPath: string } {
  const inputDir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const inputBase = path.basename(inputPath, ext);
  const basePath = outputPath
    ? outputPath.replace(/\.md$/i, '')
    : path.join(inputDir, inputBase);
  return { mdPath: basePath + '.md', bibPath: basePath + '.bib' };
}
/** Whether a path names a file or a symlink, a dangling one too, which
 *  fs.existsSync reads as nothing, as it follows it, so that writing there
 *  would make the file it points to, wherever that is */
export function outputExists(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

export function findDocxToMdConflicts(
  mdPath: string,
  bibPath: string,
  checks: { checkMd?: boolean; checkBib?: boolean } = {}
): string[] {
  const { checkMd = true, checkBib = true } = checks;
  const conflicts: string[] = [];
  if (checkMd && outputExists(mdPath)) conflicts.push(mdPath);
  if (checkBib && outputExists(bibPath)) conflicts.push(bibPath);
  return conflicts;
}

export function assertNoDocxToMdConflicts(
  mdPath: string,
  bibPath: string,
  force: boolean,
  checks: { checkMd?: boolean; checkBib?: boolean } = {}
) {
  if (force) return;
  const conflicts = findDocxToMdConflicts(mdPath, bibPath, checks);
  if (conflicts.length > 0) {
    throw new Error(`Output file(s) already exist: ${conflicts.join(', ')}\nUse --force to overwrite`);
  }
}

function cliProject(roots: readonly string[]) {
  const folders = [...workingFolder(), ...roots];
  return projectFiles(() => folders, 'To use it, pass --root with a folder it is in.');
}

/** The .rds files read, each version once, as rds-values.ts keeps what it
 *  reads of one by its bytes */
const rdsFiles = new Map<string, { stamp: string; bytes: Uint8Array }>();

/** Files read from disk, relative to the document, for embeds and values */
function fileResolver(roots: readonly string[]): import('./embed-preprocess').EmbedResolver {
  return {
    project: cliProject(roots),
    readFile(absolutePath: string, maxBytes?: number): Uint8Array | null {
      try {
        const isRds = /\.rds$/i.test(absolutePath);
        const stat = isRds ? fs.statSync(absolutePath) : undefined;
        const stamp = stat ? stat.size + ':' + stat.mtimeMs : '';
        const kept = rdsFiles.get(absolutePath);
        if (stat && kept?.stamp === stamp && stat.size <= (maxBytes ?? Infinity)) return kept.bytes;
        // The bytes read, not a copy of them, as a large file's are held twice
        const read = readRegularFileSync(absolutePath, maxBytes);
        const bytes = new Uint8Array(read.buffer, read.byteOffset, read.byteLength);
        if (stat) rdsFiles.set(absolutePath, { stamp, bytes });
        return bytes;
      }
      catch (err) { if ((err as NodeJS.ErrnoException).code === 'EFBIG') throw err; return null; }
    },
    resolveRelative(basePath: string, relativePath: string): string {
      return path.resolve(path.dirname(basePath), relativePath);
    },
    modifiedTime(absolutePath: string): number | undefined {
      try { return fs.statSync(absolutePath).mtimeMs; } catch { return undefined; }
    },
    committedLater,
  };
}

/** fileResolver, for the values of `markdown`, at `mdPath`, and with
 *  `embeds` its tables, with the .rds files it lists or embeds that need R read by it, where --read-rds lets it, before it returns */
async function valuesResolver(options: CliOptions, markdown: string, mdPath: string, embeds = false): Promise<import('./embed-preprocess').EmbedResolver> {
  const resolver = fileResolver(options.roots);
  if (!options.readRds) return resolver;
  const { MAX_VALUES_FILE_BYTES } = await import('./values');
  const { paperRdsFiles } = await import('./value-sections');
  const { rdsEmbedsOf } = await import('./embed-preprocess');
  const files: import('./rds-values').RdsFile[] = [
    ...paperRdsFiles({ path: path.resolve(mdPath), text: markdown }, resolver).map(path => ({ path, part: 'values' as const })),
    ...(embeds ? rdsEmbedsOf(markdown, mdPath, resolver) : []).map(path => ({ path, part: 'tables' as const })),
  ];
  if (!files.length) return resolver;
  const { createRdsReader, readingRds } = await import('./rds-values');
  const { createRdsConverter } = await import('./rds-convert');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscript-rds-'));
  process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  const converter = createRdsConverter({ dir, maxBytes: MAX_VALUES_FILE_BYTES, maxCells: (await import('./html-table-parser')).MAX_EMBED_CELLS });
  const reader = createRdsReader(() => 'on', () => converter);
  for (const file of files) {
    if (fs.existsSync(file.path)) console.error(readingRds(file.path).message);
    await reader.ready([file]);
  }
  // What each gave, as one saved while export runs would be read again,
  // which nothing here waits for
  await reader.ready(files);
  const read = new Map(files.map(({ path, part }) => [part + ' ' + path, reader.json(path, part)]));
  return { ...resolver, rdsJson: (file, part = 'values') => {
    const kept = read.get(part + ' ' + file);
    return kept && !('pending' in kept) ? kept : reader.json(file, part);
  } };
}

/** The warning, if any, that `docx`'s values differ from what the files
 *  `markdown`, at `mdPath`, lists give now (see staleValues) */
async function staleWarning(options: CliOptions, docx: Uint8Array, markdown: string, mdPath: string, name: string): Promise<{ warning?: string; checked: number; stale?: import('./value-staleness').StaleValue[] }> {
  const { checkDocxValues } = await import('./value-staleness');
  return checkDocxValues(docx, markdown, mdPath, await valuesResolver(options, markdown, mdPath), name);
}

/** The absolute path `file`, named as `inputPath` is, from where the command
 *  runs, or as it is where it's on another drive */
export function nameBeside(inputPath: string, file: string, { dirname, isAbsolute, join, relative, resolve }: path.PlatformPath = path): string {
  const dir = dirname(inputPath);
  const from = relative(resolve(dir), file);
  return isAbsolute(from) ? from : join(dir, from);
}

/** The values of `markdown`, at `inputPath`, and the Markdown files it
 *  includes, each named by its path from where the command runs, as
 *  `inputPath` is, and the paper with them in place (see paperSections) */
async function paperValues(markdown: string, inputPath: string, resolver: import('./embed-preprocess').EmbedResolver): Promise<{ set: import('./values').ValueSet; within: import('./value-resolve').NamedSections }> {
  const { markdownSectionsOf } = await import('./embed-preprocess');
  const { readValues, usesVar } = await import('./values');
  const { paperSections } = await import('./value-sections');
  const paper = { path: path.resolve(inputPath), text: markdown };
  const within = markdownSectionsOf(markdown, paper.path, resolver);
  // Its sections' var shortcodes too, which may be its only ones, as export
  // reads them
  const set = readValues(markdown, inputPath, resolver, usesVar(within.assembled));
  const sections = paperSections(paper, set, resolver, within).map(section => ({ ...section, file: nameBeside(inputPath, section.path) }));
  return { set, within: { ...within, sections } };
}

/** The warnings of `markdown`'s values, and its sections', each where it is
 *  (see locatedValueWarnings), and whether its frontmatter sets value-strict */
async function locatedWarnings(markdown: string, inputPath: string, resolver: import('./embed-preprocess').EmbedResolver) {
  const { locatedValueWarnings } = await import('./value-resolve');
  const { set, within } = await paperValues(markdown, inputPath, resolver);
  return { warnings: locatedValueWarnings(markdown, set, inputPath, within), strict: !!set.strict };
}

/** --check: whether a .docx's values match what the Markdown's files give
 *  now, listing those that don't, which fails the command */
async function runCheckValues(options: CliOptions) {
  const docxPath = options.checkPath!;
  if (!fs.existsSync(docxPath)) throw new Error('File not found: ' + docxPath);
  const markdown = readPaperText(options.inputPath);
  const docx = new Uint8Array(readRegularFileSync(docxPath, MAX_DOCX_BYTES));
  const name = path.basename(docxPath);
  const { checkDocxValues } = await import('./value-staleness');
  const resolver = await valuesResolver(options, markdown, options.inputPath);
  const { warning, checked, stale } = await checkDocxValues(docx, markdown, options.inputPath, resolver, name);
  if (stale?.length) {
    // Each value that differs where its shortcode is, in the paper or a
    // section, as other warnings are, then the sentence it's in with the new
    // number, or under the .docx's name where neither has it now
    const { placeOf } = await import('./value-resolve');
    const { changedSentences } = await import('./value-context');
    const { set, within } = await paperValues(markdown, options.inputPath, resolver);
    const { sentences, elsewhere } = changedSentences({ file: options.inputPath, text: markdown }, stale, set, within);
    const line = (place: string, { src, shown, now }: import('./value-staleness').StaleValue) =>
      console.error(place + ': ' + src + ' shows ' + shown + ' in ' + name + (now === undefined ? ', and no file gives it now' : ', and the files give ' + now + ' now'));
    for (const { values, sentence } of sentences) {
      for (const { source, offset, value } of values) line(placeOf(source, offset), value);
      console.error('    ' + sentence);
    }
    for (const value of elsewhere) line(name, value);
  }
  // The list printed above, so the error only counts them
  if (stale?.length) throw new Error((stale.length === 1 ? '1 value in ' + name + ' differs' : stale.length + ' values in ' + name + ' differ') + ' from what the values files give now, so it was exported before the analysis changed.');
  if (warning) throw new Error(warning);
  console.log(checked === 0 ? name + ' has no values.' : checked === 1 ? 'The value in ' + name + ' matches what the values files give now.' : 'The ' + checked + ' values in ' + name + ' match what the values files give now.');
}

/** --to md: the Markdown with each value as its text, and each file it
 *  includes in its place (see resolvedPaper),
 *  beside it as name.resolved.md unless --output says */
async function runResolvedMarkdown(options: CliOptions) {
  const markdown = readPaperText(options.inputPath);
  const outPath = options.outputPath ?? path.join(path.dirname(options.inputPath), path.basename(options.inputPath, path.extname(options.inputPath)) + '.resolved.md');
  // The input's real path, as a link to it or through it would write it
  const real = (file: string) => { try { return fs.realpathSync(file); } catch { return path.resolve(file); } };
  // Or a hard link to it, another name of the same file
  const same = (() => { try { const a = fs.statSync(outPath); const b = fs.statSync(options.inputPath); return a.dev === b.dev && a.ino === b.ino; } catch { return false; } })();
  if (same || real(outPath) === real(options.inputPath) || path.resolve(outPath) === path.resolve(options.inputPath)) throw new Error('--to md would overwrite the input: ' + options.inputPath);
  assertNoMdToDocxConflict(outPath, options.force);
  const { resolvedPaper } = await import('./resolved-paper');
  const { locatedValueWarnings } = await import('./value-resolve');
  const resolver = await valuesResolver(options, markdown, options.inputPath, true);
  const { set, within } = await paperValues(markdown, options.inputPath, resolver);
  const result = resolvedPaper(markdown, path.resolve(options.inputPath), path.dirname(path.resolve(outPath)), set, resolver);
  const problems = locatedValueWarnings(markdown, set, options.inputPath, within).map(warning => warning.located);
  // A grid cell's own warning, which no value has, and an include's
  const others: string[] = [];
  for (const { file, message, ofValue } of result.warnings) {
    if (!problems.some(problem => problem.endsWith(': ' + message))) (ofValue ? problems : others).push(nameBeside(options.inputPath, file) + ': ' + message);
  }
  if ((options.strict || set.strict) && problems.length) {
    const { ValueStrictError } = await import('./md-to-docx');
    throw new ValueStrictError(problems);
  }
  writeOutputFile(outPath, new TextEncoder().encode(result.markdown));
  console.log(outPath);
  for (const warning of [...problems, ...others]) console.error(`Warning: ${warning}`);
}

/** --word-count: a paper's words, overall and by section, with its changes
 *  accepted. A .docx is counted as the Markdown import would write. */
async function runWordCount(options: CliOptions, isDocx: boolean) {
  const { sectionWordCounts, wordCountLines } = await import('./section-word-counts');
  let markdown: string;
  let resolver = fileResolver(options.roots);
  if (isDocx) {
    const { convertDocx } = await import('./converter');
    const result = await convertDocx(new Uint8Array(readRegularFileSync(options.inputPath, MAX_DOCX_BYTES)));
    markdown = result.markdown;
    // Its sections are those in the .docx, not files of their names here
    const folder = path.dirname(path.resolve(options.inputPath));
    const files = new Map([...result.markdownFiles ?? []].map(([name, text]) => [path.resolve(folder, name), text]));
    resolver = {
      resolveRelative: resolver.resolveRelative,
      readFile: file => { const text = files.get(file); return text === undefined ? null : new TextEncoder().encode(text); },
    };
  } else {
    markdown = readPaperText(options.inputPath);
  }
  const counts = sectionWordCounts(markdown, path.resolve(options.inputPath), resolver);
  for (const line of wordCountLines(counts)) console.log(line);
  for (const warning of counts.warnings) console.error(`Warning: ${warning}`);
}

async function runDocxToMd(options: CliOptions) {
  const { convertDocx } = await import('./converter');
  const { markdownFileOutput } = await import('./markdown-embed-import');
  // Not a FIFO or device, whose read never ends (see regular-file.ts)
  const data = new Uint8Array(readRegularFileSync(options.inputPath, MAX_DOCX_BYTES));

  const { mdPath, bibPath } = deriveDocxToMdPaths(options.inputPath, options.outputPath);
  // Check output conflicts up-front so dual conflicts are reported together.
  assertNoDocxToMdConflicts(mdPath, bibPath, options.force);

  // When --force is set and a .bib already exists, read it so Layer 3
  // can preserve uncited entries and original ordering during overwrite.
  // (Without --force, assertNoDocxToMdConflicts above would have thrown.)
  // Not through a symlink, which writeOutputFile replaces with a regular
  // file: merged into it, the text of whatever the link leads to would be
  // copied, verbatim, into the folder the .docx came in
  const existingBibtex = isSymlinkSync(bibPath) ? undefined : readBibIfRegular(bibPath, bytes => bibliographyTextToMerge(bytes, bibPath));
  const sections = markdownFileOutput(mdPath);
  const convert = (docx: Uint8Array, intoPaper?: { credits: boolean; keepsPicture: KeepsPicture; bibtex?: string }) => convertDocx(docx, options.citationKeyFormat, {
    markdownFileAvailable: sections.available,
    keepSectionNames: !!intoPaper,
    pictures: keeps => sections.pictures(cliProject(options.roots), keeps),
    keepsPicture: intoPaper?.keepsPicture,
    tableIndent: options.tableIndent,
    alwaysUseCommentIds: options.alwaysUseCommentIds,
    trackedChangeAttribution: options.trackedChangeAttribution || intoPaper?.credits,
    existingBibtex: intoPaper ? intoPaper.bibtex : existingBibtex,
    ...(options.pipeTableMaxLineWidthExplicit
      ? { pipeTableMaxLineWidth: options.pipeTableMaxLineWidth }
      : { pipeTableMaxLineWidthDefault: options.pipeTableMaxLineWidth }),
    ...(options.gridTableMaxLineWidthExplicit
      ? { gridTableMaxLineWidth: options.gridTableMaxLineWidth }
      : { gridTableMaxLineWidthDefault: options.gridTableMaxLineWidth }),
  });
  const { importIntoPaper, readPaperFile, writePaperFile } = await import('./import-into-paper');
  const { committedText } = await import('./git-times');
  const paperPath = path.resolve(mdPath), folder = path.dirname(paperPath), paperText = readPaperFile(paperPath);
  // The one the paper cites from, which may not be the one beside it
  const { bibtex: paperBibtex, path: paperBib = path.resolve(bibPath) } = paperText === undefined ? {} : paperBibliography(options, paperText, paperPath);
  const into = paperText === undefined ? undefined : await importIntoPaper(data, {
    path: paperPath,
    read: readPaperFile,
    committed: id => committedText(folder, id),
    toWord: async (paper, texts, bibtex, pictures) => {
      const { convertMdToDocx } = await import('./md-to-docx');
      const files = await valuesResolver(options, paper, paperPath, true);
      const { docx } = await convertMdToDocx(paper, {
        ...paperBibliography(options, paper, paperPath), bibtex, pictures, strictValues: 'never',
        cslCacheDir: options.cslCacheDir, sourceDir: folder, documentPath: paperPath,
        embedResolver: { ...files, readFile: (file, ...limits) => { const text = texts.get(file); return text === undefined ? files.readFile(file, ...limits) : new TextEncoder().encode(text); } },
      });
      return docx;
    },
    fromWord: (docx, credits, keepsPicture) => convert(docx, { credits, keepsPicture, bibtex: paperBibtex }),
    sections: async paper => {
      const { markdownSectionsOf } = await import('./embed-preprocess');
      return markdownSectionsOf(paper, paperPath, await valuesResolver(options, paper, paperPath, true)).sections.map(section => section.text);
    },
    bibtex: paperBibtex,
    available: sections.available,
  }).catch(error => {
    throw new Error((error instanceof Error ? error.message : error) + '\nNothing was written. Fix that and import again, or import to another name with --output.', { cause: error });
  });
  if (into) {
    const { result, changed, created, works } = into;
    let bibtex: string | undefined;
    if (works !== undefined) {
      if (assertWritableOutput(paperBib)?.isSymbolicLink()) into.warnings.push(paperBib + ' is a link, which import doesn\'t change. Add the new works cited in ' + path.basename(options.inputPath) + ' to it:\n\n' + works + '\n');
      else {
        const { mergeBibtex } = await import('./bibtex-parser');
        const now = readBibIfRegular(paperBib, bytes => bibliographyTextToMerge(bytes, paperBib));
        bibtex = mergeBibtex(now ?? '', works);
      }
    }
    const written = await sections.write(created, result.images, () => {
      for (const [file, texts] of changed) writePaperFile(path.resolve(folder, file), texts);
    });
    for (const file of [...[...changed.keys()].map(file => path.resolve(folder, file)), ...written]) console.log(file);
    if (bibtex !== undefined) {
      writeOutputFile(paperBib, bibtex);
      console.log(paperBib);
    }
    if (!changed.size && !written.length && works === undefined && !into.warnings.length) console.error('Import found nothing in ' + path.basename(options.inputPath) + ' to change in the paper.');
    for (const warning of [...into.warnings, ...result.warnings]) console.error(`Warning: ${warning}`);
    const { warning } = await staleWarning(options, data, readPaperFile(paperPath) ?? result.markdown, mdPath, path.basename(options.inputPath));
    if (warning) console.error(`Warning: ${warning}`);
    return;
  }
  const result = await convert(data);
  // Both checked before either is written, so a .bib refused after the
  // .md is written leaves no .md without it
  assertWritableOutput(mdPath);
  if (result.bibtex) assertWritableOutput(bibPath);
  const written = await sections.write(result.markdownFiles, result.images, () => writeOutputFile(mdPath, result.markdown));
  console.log(mdPath);
  for (const file of written) console.log(file);

  if (result.bibtex) {
    writeOutputFile(bibPath, result.bibtex);
    console.log(bibPath);
  }

  for (const warning of result.warnings) {
    console.error(`Warning: ${warning}`);
  }
  // Values the coauthor's copy shows that the analysis has since changed
  const { warning } = await staleWarning(options, data, result.markdown, mdPath, path.basename(options.inputPath));
  if (warning) console.error(`Warning: ${warning}`);
}

export function deriveMdToDocxPath(inputPath: string, outputPath?: string, format: 'docx' | 'pdf' | 'html' = 'docx'): string {
  if (outputPath) return outputPath;
  const inputDir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const inputBase = path.basename(inputPath, ext);
  return path.join(inputDir, inputBase + '.' + format);
}

export function resolveAuthor(authorFlag?: string): string {
  return authorFlag || os.userInfo().username;
}

export function assertNoMdToDocxConflict(docxPath: string, force: boolean) {
  if (!force && outputExists(docxPath)) {
    throw new Error(`Output file already exists: ${docxPath}\nUse --force to overwrite`);
  }
}

async function installCsl(style: string, cacheDir: string) {
  const name = cslDownloadName(style);
  if (!name) throw new Error(`Invalid CSL style name "${style}". Use a short name such as the-lancet.`);
  if (isCslAvailable(name)) {
    console.log(`CSL style "${name}" is already bundled.`);
    return;
  }
  const target = resolveCslCachePath(cacheDir, name);
  if (!outputExists(target)) {
    try {
      await downloadStyle(name, cacheDir, { overwrite: false });
    } catch (error) {
      throw new Error(`Could not install CSL style "${name}" (${error instanceof Error ? error.message : error}).`, { cause: error });
    }
  }
  // Check the file export will read, even if it was already in the cache.
  const { createCiteprocEngine } = await import('./citation-engine');
  if (!createCiteprocEngine(new Map(), target)) {
    throw new Error(`Cannot use the CSL style at "${target}". To download a fresh copy, move the file out of the cache and try again.`);
  }
  console.log(target);
}

function styleDownloadHint(style: string, error: unknown, cacheDir: string): string {
  const name = cslDownloadName(style);
  if (!name) return 'Set csl to a local .csl file or a short style name such as the-lancet.';
  // Quote a custom directory for the shell (PowerShell on Windows).
  const cache = cacheDir === DEFAULT_CSL_CACHE_DIR ? ''
    : " --csl-cache-dir '" + cacheDir.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''") + "'";
  const reason = error instanceof Error ? error.message + '\n' : '';
  return reason + 'Check the style name in "csl" or use a local .csl file. To retry the download, run\n'
    + '  manuscript-markdown --install-csl ' + name + cache;
}

/** The bibliography export reads for `markdown`, the paper at `inputPath`,
 *  and the path of its file */
function paperBibliography(options: CliOptions, markdown: string, inputPath: string): { bibtex?: string; bibliographyFallback?: string | null; path?: string } {
  // Resolve bib file: --bib flag > frontmatter bibliography > auto-detect {base}.bib
  let bibtex: string | undefined;
  let bibliographyFallback: string | null | undefined;
  let found: string | undefined;
  const mdDir = path.dirname(inputPath);
  const inputExt = path.extname(inputPath);
  const inputBase = path.basename(inputPath, inputExt);
  const defaultBibPath = path.join(mdDir, inputBase + '.bib');

  if (options.bibPath) {
    // Explicit --bib flag: hard error if missing
    // Read as any other bibliography, so a device or a file past the limit
    // is an error and not a read that never ends
    const explicit = readBibIfRegular(options.bibPath);
    if (explicit === undefined) {
      throw new Error(`BibTeX file not found: ${options.bibPath}`);
    }
    bibtex = explicit;
    found = options.bibPath;
  } else {
    const { metadata } = parseFrontmatter(markdown);
    if (metadata.bibliography) {
      const bibFile = normalizeBibPath(metadata.bibliography);
      const candidates: string[] = [];
      if (path.isAbsolute(bibFile)) {
        // Not one on another machine, which reading would connect to (see
        // isForeignNetworkPath)
        if (!isForeignNetworkPath(bibFile, mdDir)) candidates.push(bibFile);
      } else {
        candidates.push(path.join(mdDir, bibFile));
      }
      for (const c of candidates) {
        bibtex = readBibIfRegular(c);
        if (bibtex !== undefined) {
          found = c;
          break;
        }
      }
      if (!found) {
        // Fallback to default
        bibtex = readBibIfRegular(defaultBibPath);
        bibliographyFallback = bibtex === undefined ? null : path.basename(defaultBibPath);
      }
    } else {
      bibtex = readBibIfRegular(defaultBibPath);
    }
  }
  return { bibtex, bibliographyFallback, path: bibtex === undefined ? undefined : found ?? defaultBibPath };
}

async function runMdToDocx(options: CliOptions) {
  const { convertMdToDocx } = await import('./md-to-docx');
  // As export reads it, so its frontmatter names the bibliography here too
  const markdown = readPaperText(options.inputPath);

  const { bibtex, bibliographyFallback } = paperBibliography(options, markdown, options.inputPath);

  // Read template: explicit --template, or auto-reuse the existing .docx
  // export would write. A PDF lays out the .docx Export to Word writes, so
  // it reuses the .docx beside the source, as export to .docx does.
  const format = mdExportFormat(options);
  if (format !== 'docx' && options.outputPath && path.extname(options.outputPath).toLowerCase() !== '.' + format) {
    throw new Error((format === 'pdf' ? 'A PDF' : 'An HTML') + ' export needs a .' + format + ' --output path: ' + options.outputPath);
  }
  let templateDocx: Uint8Array | undefined;
  const outPath = deriveMdToDocxPath(options.inputPath, options.outputPath, format);
  const writeExport = options.replaceTarget
    ? targetWriter(outPath, options.inputPath, format)
    : (data: Uint8Array) => writeOutputFile(outPath, data);
  const templateCandidate = format === 'pdf' ? deriveMdToDocxPath(options.inputPath) : outPath;
  if (options.templatePath) {
    if (!fs.existsSync(options.templatePath)) {
      throw new Error(`Template file not found: ${options.templatePath}`);
    }
    templateDocx = new Uint8Array(readRegularFileSync(options.templatePath, MAX_DOCX_BYTES));
  } else if (format !== 'html' && !options.noTemplate && fs.existsSync(templateCandidate)) {
    // Only a regular file: the .docx beside the source can be a FIFO,
    // whose read never ends, and its conflict check comes after
    try { templateDocx = new Uint8Array(readRegularFileSync(templateCandidate, MAX_DOCX_BYTES)); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOTFILE') throw err; }
  }
  // Check output conflict
  if (!options.replaceTarget) assertNoMdToDocxConflict(outPath, options.force);

  const authorName = resolveAuthor(options.authorName);

  const embedResolver = await valuesResolver(options, markdown, options.inputPath, true);
  // Its values' warnings, each where it is, which --strict stops at before
  // export writes anything
  const located = await locatedWarnings(markdown, options.inputPath, embedResolver);
  if ((options.strict || located.strict) && located.warnings.length) {
    const { ValueStrictError } = await import('./md-to-docx');
    throw new ValueStrictError(located.warnings.map(warning => warning.located));
  }

  const result = await convertMdToDocx(markdown, {
    bibtex,
    bibliographyFallback,
    authorName,
    templateDocx,
    cslCacheDir: options.cslCacheDir,
    sourceDir: path.dirname(options.inputPath),
    onStyleNotFound: async () => true,
    styleDownloadHint: (name, error) => styleDownloadHint(name, error, options.cslCacheDir),
    blockquoteStyle: options.blockquoteStyle,
    colors: options.colors,
    documentPath: options.inputPath,
    embedResolver,
    strictValues: options.strict,
    format,
  });

  // A value's warning with where it is, in place of export's own
  // Those the located ones don't give, as the size of what values write, stay
  // In time linear in their number, as a document may have thousands: a
  // message the same, one that ends with the warning after its own `: `,
  // or one the warning ends with, by the messages' lengths
  const messages = located.warnings.map(warning => warning.message);
  const tails = new Set<string>();
  const byLength = new Map<number, Set<string>>();
  for (const message of messages) {
    for (let at = message.indexOf(': '); at >= 0; at = message.indexOf(': ', at + 1)) tails.add(message.slice(at + 2));
    let same = byLength.get(message.length);
    if (!same) byLength.set(message.length, same = new Set());
    same.add(message);
  }
  // Counted from the document, where the located one counts the Markdown's
  const unreadCount = /^\d+ values? may be in /;
  const countsUnread = messages.some(message => unreadCount.test(message));
  const covered = (written: string) => {
    if (countsUnread && unreadCount.test(written)) return true;
    // As the located one says it of a key no file gives (see valueFieldXml)
    const warning = written.replace('Word gets its shortcode as text.', 'it shows its shortcode.');
    return tails.has(warning) || [...byLength].some(([length, same]) => length <= warning.length && same.has(warning.slice(warning.length - length)));
  };
  const valueWarnings = new Set((result.valueWarnings ?? []).filter(covered));
  // Nor, of a web page, what Word's file can't hold
  const wordWarnings = new Set(format === 'html' ? result.wordWarnings : []);
  const warnings = [...result.warnings.filter(warning => !valueWarnings.has(warning) && !wordWarnings.has(warning)), ...located.warnings.map(warning => warning.located)];
  if (format === 'pdf') {
    const { convertDocxToPdf } = await import('./pdf-export');
    const pdf = await convertDocxToPdf(result.docx, result.latePictures);
    writeExport(pdf.pdf);
    for (const warning of pdf.warnings) warnings.push(warning);
  } else if (format === 'html') {
    const { convertMdToHtml } = await import('./html-export');
    const page = convertMdToHtml(markdown, {
      documentPath: path.resolve(options.inputPath), bibtex, entries: result.entries, cslCacheDir: options.cslCacheDir, colors: options.colors, embedResolver,
    });
    writeExport(new TextEncoder().encode(page.html));
    for (const warning of page.warnings) warnings.push(warning);
  } else {
    writeExport(result.docx);
  }
  console.log(outPath);

  for (const warning of warnings) {
    console.error(`Warning: ${warning}`);
  }
}

export async function main() {
  // `zotero …` commands have their own arguments, so they're dispatched
  // before the conversion's flags are read.
  if (process.argv[2] === 'zotero') {
    const { runZoteroCli } = await import('./zotero-cli');
    process.exitCode = await runZoteroCli(process.argv.slice(3), {
      out: line => console.log(line),
      err: line => console.error(line),
      env: process.env,
    });
    return;
  }

  const options = parseArgs(process.argv);

  if (options.help) {
    showHelp();
    return;
  }

  if (options.licenses) {
    const { bundledFontNotices } = await import('./pdf/fonts');
    console.log(bundledFontNotices().join('\n\n'));
    return;
  }

  if (options.version) {
    console.log(versionText());
    return;
  }

  if (options.installCsl !== undefined) {
    await installCsl(options.installCsl, options.cslCacheDir);
    return;
  }

  if (!fs.existsSync(options.inputPath)) {
    throw new Error(`File not found: ${options.inputPath}`);
  }

  const direction = detectDirection(options.inputPath);

  if (options.wordCount) {
    await runWordCount(options, direction === 'docx-to-md');
  } else if (direction === 'docx-to-md') {
    if (options.replaceTarget) throw new Error('--replace-target is only available for Markdown export');
    if (options.checkPath !== undefined) throw new Error('--check takes the Markdown file, then the .docx: manuscript-markdown paper.md --check paper.docx');
    await runDocxToMd(options);
  } else if (options.checkPath !== undefined) {
    await runCheckValues(options);
  } else if (options.to === 'md') {
    await runResolvedMarkdown(options);
  } else {
    await runMdToDocx(options);
  }
}

if (require.main === module) {
  main().catch(e => {
    console.error(e.message);
    process.exit(1);
  });
}
