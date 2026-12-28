import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { onlyR } from '../test/fixtures/rds/only-r';
import { createEmbedFileCache } from './embed-file-cache';
import { createRdsConverter, findRscript, type RdsConverterOptions } from './rds-convert';
import { MAX_EMBED_CELLS } from './html-table-parser';
import { createRdsReader, rdsAccessOf, rdsStamp, type RdsAccess } from './rds-values';
import { MAX_VALUES_FILE_BYTES, placeInFile, rdsFilesOf, readValues, resolveValue, shownValue } from './values';
import { valueHoverMarkdown } from './lsp/value-language';

// .rds values files that need R (see onlyR), with a stand-in for Rscript, a
// shell script, so no test here runs R: rds-script.test.ts runs it, where there
// is one, and rds-read.test.ts reads files without it. It logs its
// arguments, one a line, then does what `does` says, its last two arguments
// the file to write and the most bytes.
const unix = describe.skipIf(process.platform === 'win32');
const asValues = (...paths: string[]) => paths.map(path => ({ path, part: 'values' as const }));
let dir: string;
let cache: string;
let rscript: string;
let log: string;
let paper: string;
let model: string;

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), process.platform === 'win32' ? 'rds values-' : 'rds values \'"-'));
  cache = join(dir, 'cache folder');
  rscript = join(dir, 'Rscript');
  log = join(dir, 'log');
  paper = join(dir, 'paper.md');
  model = join(dir, 'model.rds');
  fs.writeFileSync(model, 'one');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function fake(does: string): void {
  fs.writeFileSync(rscript, '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done >> "' + log.replace(/"/g, '\\"') + '"\necho -- >> "' + log.replace(/"/g, '\\"') + '"\nshift 4\nfile="$2"; out="$3"\n' + does + '\n', { mode: 0o755 });
}
const WRITES = 'printf \'{"n":"%s"}\' "$(cat "$file")" > "$out"';
const runs = (): string[][] => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('--\n').slice(0, -1).map(run => run.trimEnd().split('\n').filter(line => line !== '')) : [];
const converter = (options: Partial<RdsConverterOptions> = {}) => createRdsConverter({ dir: cache, rscript: () => rscript, maxBytes: MAX_VALUES_FILE_BYTES, maxCells: MAX_EMBED_CELLS, ...options });
/** What `{{< var key >}}` shows of `model.rds`, or its warning */
function shows(resolver: ReturnType<typeof createEmbedFileCache>['resolver'], key = 'n', listed = 'model.rds'): string {
  const { text, warnings, unread } = resolveValue(readValues('---\nvalues: ' + listed + '\n---\n', paper, resolver), key, {});
  return text ?? unread?.message ?? warnings.join(' ');
}
function reading(options: Partial<RdsConverterOptions> = {}, access: () => RdsAccess = () => 'on') {
  let made = 0;
  let one: ReturnType<typeof createRdsConverter> | undefined;
  const reader = createRdsReader(access, () => { made++; return one ??= converter(options); });
  return { reader, resolver: onlyR(createEmbedFileCache({ rdsJson: reader.json }).resolver), made: () => made, reset: () => one?.reset() };
}

unix('an .rds values file', () => {
  test('says how to turn R on, and how to do without it, where it\'s off, and runs nothing', async () => {
    fake(WRITES);
    const { reader, resolver, made } = reading({}, () => 'off');
    const set = readValues('---\nvalues: model.rds\n---\n', paper, resolver);
    expect(set.warnings).toHaveLength(1);
    expect(set.warnings[0]).toContain('run the command Choose Whether R Reads .rds Files');
    expect(set.warnings[0]).toContain('--read-rds');
    expect(set.warnings[0]).toContain('jsonlite::write_json(broom::tidy(readRDS("model.rds"), conf.int = TRUE), "model.json", digits = NA)');
    expect(shows(resolver)).toBe(set.warnings[0]);
    // As a resolver that has no reader does
    expect(readValues('---\nvalues: model.rds\n---\n', paper, onlyR(createEmbedFileCache().resolver)).warnings).toEqual(set.warnings);
    expect(await reader.ready(asValues(model))).toBe(true);
    expect(made()).toBe(0);
    expect(runs()).toEqual([]);
  });

  test('asks about a file that\'s there, running nothing until it\'s allowed', async () => {
    fake(WRITES);
    let access: RdsAccess = 'ask';
    const asked: string[] = [];
    let made = 0;
    const reader = createRdsReader(() => access, () => { made++; return converter(); }, file => asked.push(file));
    const resolver = onlyR(createEmbedFileCache({ rdsJson: reader.json }).resolver);
    expect(shows(resolver)).toContain('VS Code asks before it runs R');
    expect(asked).toEqual([model]);
    shows(resolver, 'n', 'missing.rds');
    expect(asked.filter(file => file !== model)).toEqual([]);
    expect(await reader.ready(asValues(model))).toBe(true);
    expect([made, runs()]).toEqual([0, []]);
    access = 'on';
    expect(shows(resolver)).toBe('Reading model.rds with R…');
  });

  test('runs nothing in a workspace that isn\'t trusted', async () => {
    fake(WRITES);
    const { reader, resolver, made } = reading({}, () => 'untrusted');
    expect(shows(resolver)).toContain('workspace you don\'t trust');
    await reader.ready(asValues(model));
    expect(made()).toBe(0);
  });

  test('shows that R is reading it, then its values, reading it once', async () => {
    fake(WRITES);
    const done: string[] = [];
    const { reader, resolver } = reading({ onRead: file => done.push(file) });
    expect(shows(resolver)).toBe('Reading model.rds with R…');
    expect(shows(resolver)).toBe('Reading model.rds with R…');
    // Only the keys it may give
    expect(resolveValue(readValues('---\nvalues: model.rds prefix=m\n---\n', paper, resolver), 'other', {}).warnings[0]).toContain('isn\'t in any file');
    expect(await reader.ready(asValues(model))).toBe(true);
    expect(done).toEqual([model]);
    expect(shows(resolver)).toBe('one');
    expect(shows(resolver, 'm.n', 'model.rds prefix=m')).toBe('one');
    expect(shows(resolver, 'nn')).toContain('isn\'t in any file');
    expect(runs()).toHaveLength(1);
    // Nor again in another session, from the same folder
    expect(shows(reading().resolver)).toBe('one');
    expect(runs()).toHaveLength(1);
    // Nothing left but the JSON
    expect(fs.readdirSync(cache).filter(name => !name.endsWith('.json'))).toEqual([]);
  });

  test('is named as the source, with no line, as those are R\'s JSON\'s', async () => {
    fake(WRITES);
    const { reader, resolver } = reading();
    await reader.ready(asValues(model));
    const set = readValues('---\nvalues: model.rds\n---\n', paper, resolver);
    expect(set.sources.get('n')!.file).toBe(model);
    expect(placeInFile(set.sources.get('n')!)).toBe('');
    expect(valueHoverMarkdown(set, { key: 'n', options: {}, shortcode: 'var', start: 0, end: 0 } as never)).toBe('**one**\n\n`n` from model\\.rds');
  });

  test('reads it again once it changes, and stops reading the version before', async () => {
    fake('[ "$(cat "$file")" = slow ] && sleep 20\n' + WRITES);
    const { reader, resolver } = reading();
    await reader.ready(asValues(model));
    fs.writeFileSync(model, 'slow');
    expect(shows(resolver)).toBe('Reading model.rds with R…');
    await Bun.sleep(200);
    fs.writeFileSync(model, 'three');
    const started = Date.now();
    await reader.ready(asValues(model));
    expect(shows(resolver)).toBe('three');
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(runs()).toHaveLength(3);
  });

  test('says why it failed, and doesn\'t try again until the file or a setting changes', async () => {
    fake('printf "It is of class \\"foo\\"." > "$out"; exit 3');
    const { reader, resolver, reset } = reading();
    const why = 'Values file model.rds wasn\'t read with R. It is of class "foo".';
    await reader.ready(asValues(model));
    expect(shows(resolver)).toBe(why);
    await reader.ready(asValues(model));
    expect(runs()).toHaveLength(1);
    fs.writeFileSync(model, 'again');
    await reader.ready(asValues(model));
    expect(shows(resolver)).toBe(why);
    expect(runs()).toHaveLength(2);
    fake(WRITES);
    reset();
    await reader.ready(asValues(model));
    expect(shows(resolver)).toBe('again');
    expect(fs.readdirSync(cache).filter(name => !name.endsWith('.json'))).toEqual([]);
  });

  test('says how Rscript stopped, where the script didn\'t', async () => {
    fake('echo "cannot allocate" >&2; exit 1');
    const { reader, resolver } = reading();
    await reader.ready(asValues(model));
    expect(shows(resolver)).toBe('Values file model.rds wasn\'t read with R. Rscript stopped with status 1: cannot allocate');
    fake('exit 0');
    // Of another size, as its time may be the same, to a file system's tick
    fs.writeFileSync(model, 'changed');
    await reader.ready(asValues(model));
    expect(shows(resolver)).toContain('without writing its values');
  });

  test('is read once for its values and once for its tables, each only where it\'s asked for', async () => {
    fake('printf \'{"part":"%s","cells":"%s"}\' "$5" "$6" > "$out"');
    const done: string[] = [];
    const { reader } = reading({ onRead: (_, part) => done.push(part) });
    await reader.ready([{ path: model, part: 'tables' }]);
    expect(done).toEqual(['tables']);
    await reader.ready([{ path: model, part: 'values' }, { path: model, part: 'tables' }]);
    expect(done).toEqual(['tables', 'values']);
    const json = (part: 'values' | 'tables') => JSON.parse(fs.readFileSync((reader.json(model, part) as { file: string }).file, 'utf8'));
    expect([json('values'), json('tables')]).toEqual([{ part: 'values', cells: '100000' }, { part: 'tables', cells: '100000' }]);
  });

  test('is read again in another session where a table had an error a package may mend', async () => {
    fake(WRITES + '; exit 4');
    const tables = [{ path: model, part: 'tables' as const }];
    const first = reading();
    await first.reader.ready(tables);
    expect(first.reader.json(model, 'tables')).toHaveProperty('file');
    await first.reader.ready(tables);
    expect(runs()).toHaveLength(1);
    fake(WRITES);
    const second = reading();
    await second.reader.ready(tables);
    expect(second.reader.json(model, 'tables')).toHaveProperty('file');
    expect(runs()).toHaveLength(2);
    await reading().reader.ready(tables);
    expect(runs()).toHaveLength(2);
  });

  test('stops R at the time limit', async () => {
    fake('exec sleep 20');
    const { reader, resolver } = reading({ timeLimitMs: 300 });
    await reader.ready(asValues(model));
    expect(shows(resolver)).toContain('R was stopped after 0.3 seconds');
  });

  test('refuses more JSON than a values file can hold', async () => {
    fake(WRITES);
    const { reader, resolver } = reading({ maxBytes: 5 });
    await reader.ready(asValues(model));
    expect(shows(resolver)).toContain('Its values are more than');
    expect(fs.readdirSync(cache)).toEqual([]);
  });

  test('ends a cancelled wait, R going on for the preview', async () => {
    fake('sleep 1; ' + WRITES);
    const { reader, resolver } = reading();
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const started = Date.now();
    expect(await reader.ready(asValues(model), stop.signal)).toBe(false);
    expect(Date.now() - started).toBeLessThan(900);
    expect(shows(resolver)).toBe('Reading model.rds with R…');
    expect(await reader.ready(asValues(model))).toBe(true);
    expect(shows(resolver)).toBe('one');
    expect(runs()).toHaveLength(1);
  });

  test('stops R, telling no one, when it\'s turned off', async () => {
    fake('sh -c "echo \\$PPID" > "' + join(dir, 'pid').replace(/"/g, '\\"') + '"; exec sleep 20');
    const done: string[] = [];
    const { reader, reset } = reading({ onRead: file => done.push(file) });
    reader.json(model);
    const pid = join(dir, 'pid');
    for (let i = 0; i < 100 && !(fs.existsSync(pid) && fs.readFileSync(pid, 'utf8').trim()); i++) await Bun.sleep(50);
    reset();
    await Bun.sleep(300);
    expect(() => process.kill(Number(fs.readFileSync(pid, 'utf8')), 0)).toThrow();
    expect(done).toEqual([]);
  });

  test('runs one R at a time', async () => {
    const busy = join(dir, 'busy').replace(/"/g, '\\"');
    fake('mkdir "' + busy + '" || { printf two > "$out"; exit 3; }; sleep 0.2; ' + WRITES + '; rmdir "' + busy + '"');
    const files = ['a', 'b', 'c'].map(name => join(dir, name + '.rds'));
    for (const file of files) fs.writeFileSync(file, 'x');
    const { reader } = reading();
    for (const file of files) reader.json(file);
    await reader.ready(asValues(...files));
    for (const file of files) expect(reader.json(file)).toHaveProperty('file');
  });

  test('reads the next file whatever is set in place of Rscript\'s path, or goes wrong after the last', async () => {
    fake(WRITES);
    const other = join(dir, 'other.rds');
    fs.writeFileSync(other, 'two');
    let set: unknown = 7;
    const kept = process.env.PATH;
    try {
      // Where a path that's no text is none, the first on PATH is run
      process.env.PATH = dir + ':' + kept;
      const { reader, resolver, reset } = reading({ rscript: () => set as string });
      await reader.ready(asValues(model));
      expect(shows(resolver)).not.toContain('Reading');
      set = rscript;
      reset();
      await reader.ready(asValues(model));
      expect(shows(resolver)).toBe('one');
    } finally {
      process.env.PATH = kept;
    }
    let told = 0;
    const { reader, resolver } = reading({ dir: join(dir, 'second'), onRead: () => { if (!told++) throw new Error('refresh'); } });
    // Read all the same, though the preview couldn't refresh
    expect(await reader.ready(asValues(model))).toBe(true);
    expect(shows(resolver)).toBe('one');
    await reader.ready(asValues(other));
    expect(shows(resolver, 'n', 'other.rds')).toBe('two');
  });

  test('is waited for again where it changes while R reads another', async () => {
    const other = join(dir, 'other.rds');
    fs.writeFileSync(other, 'two');
    fake('[ "$file" = "' + other.replace(/"/g, '\\"') + '" ] && sleep 0.4\n' + WRITES);
    const { reader, resolver } = reading();
    // Read before, as by the preview
    await reader.ready(asValues(model));
    const ready = reader.ready(asValues(model, other));
    while (runs().length < 2) await Bun.sleep(5);
    fs.writeFileSync(model, 'changed');
    // As a preview does, which starts its next read
    expect(shows(resolver)).toContain('Reading');
    expect(await ready).toBe(true);
    expect(shows(resolver)).toBe('changed');
  });

  test('is waited for however many are listed', async () => {
    fake(WRITES);
    const files = Array.from({ length: 105 }, (_, i) => join(dir, 'm' + i + '.rds'));
    files.forEach((file, i) => fs.writeFileSync(file, String(i)));
    const { reader } = reading();
    await reader.ready(asValues(...files));
    expect(files.filter(file => !('file' in reader.json(file)!))).toEqual([]);
  });

  test('is read only where the user said so, in a trusted workspace, and asked about where they haven\'t', () => {
    // The setting, the answer in this workspace, and whether it's trusted
    for (const setting of ['ask', undefined, null, true, false, 'true', 'Always', 1]) {
      expect([setting, ...[undefined, true, false].map(allowed => rdsAccessOf(setting, true, allowed))]).toEqual([setting, 'ask', 'on', 'off']);
      expect([undefined, true, false].map(allowed => rdsAccessOf(setting, false, allowed))).toEqual(['untrusted', 'untrusted', 'untrusted']);
    }
    for (const allowed of [undefined, true, false]) {
      expect([rdsAccessOf('always', true, allowed), rdsAccessOf('always', false, allowed), rdsAccessOf('never', true, allowed), rdsAccessOf('never', false, allowed)]).toEqual(['on', 'untrusted', 'off', 'off']);
    }
  });

  test('keeps nothing of a file replaced while R read it, though put back as it was', async () => {
    fake('sleep 0.3\n' + WRITES);
    const { atimeMs, mtimeMs } = fs.statSync(model);
    // To the millisecond, as utimes sets it
    const as = [Math.floor(atimeMs) / 1000, Math.floor(mtimeMs) / 1000] as const;
    fs.utimesSync(model, ...as);
    const one = converter();
    expect(one.json(model)).toMatchObject({ pending: true });
    fs.writeFileSync(model, 'three');
    await one.settled(model);
    fs.writeFileSync(model, 'one');
    fs.utimesSync(model, ...as);
    expect(one.json(model)).toMatchObject({ pending: true });
    await one.settled(model);
    const read = one.json(model);
    expect(read && 'file' in read && fs.readFileSync(read.file, 'utf8')).toBe('{"n":"one"}');
  });

  test('gives Rscript any path whole, and after its own options', async () => {
    fake(WRITES);
    const { reader } = reading();
    // A space, quotes, a dollar sign, a leading dash
    for (const name of ['-e q().rds', 'it\'s "a" $HOME `b`;c.rds']) {
      const file = join(dir, name);
      fs.writeFileSync(file, 'x');
      await reader.ready(asValues(file));
      expect(reader.json(file)).toHaveProperty('file');
      const args = runs().at(-1)!;
      expect(args.slice(0, 4)).toEqual(['--no-save', '--no-restore', '--no-init-file', '--no-site-file']);
      expect(args[4]).toMatch(/^[0-9a-f-]+\.R$/);
      expect(args[5]).toBe(file);
    }
  });

  test('says where it looked for the Rscript that was set, and isn\'t there', async () => {
    const { reader, resolver } = reading({ rscript: () => './Rscript' });
    await reader.ready(asValues(model));
    expect(shows(resolver)).toContain('must be the full path of Rscript, and there\'s no file at ./Rscript');
  });

  test('keeps the files last used, up to 100, and removes what a run left', async () => {
    fake(WRITES);
    fs.mkdirSync(cache);
    const old = new Date(Date.now() - 5 * 3_600_000);
    for (let i = 0; i < 110; i++) {
      fs.writeFileSync(join(cache, i + '.json'), '{}');
      // The first ten in use
      if (i >= 10) fs.utimesSync(join(cache, i + '.json'), old, new Date(old.getTime() - i * 1000));
    }
    fs.writeFileSync(join(cache, 'left.tmp'), '');
    fs.utimesSync(join(cache, 'left.tmp'), old, old);
    const { reader } = reading();
    await reader.ready(asValues(model));
    const kept = fs.readdirSync(cache);
    expect(kept).toHaveLength(100);
    expect(kept).toContain('0.json');
    expect(kept).not.toContain('109.json');
    expect(kept).not.toContain('left.tmp');
  });

  test('is out of date where its script changed after it', async () => {
    fake(WRITES);
    const { reader, resolver } = reading();
    await reader.ready(asValues(model));
    fs.writeFileSync(join(dir, 'analysis.R'), '');
    fs.utimesSync(model, new Date(1000), new Date(1000));
    await reader.ready(asValues(model));
    const set = readValues('---\nvalues: model.rds from=analysis.R\n---\n', paper, resolver);
    expect(shownValue(set, 'n', {}).warning).toContain('model.rds is older than analysis.R');
  });
});

describe('an .rds file', () => {
  test('that isn\'t there couldn\'t be read, as any other', () => {
    const { resolver } = reading();
    expect(readValues('---\nvalues: gone.rds\n---\n', paper, resolver).warnings).toEqual(['Values file gone.rds couldn\'t be read.']);
    expect(rdsStamp(dir)).toBeUndefined();
  });

  test('a preview reads refreshes it when it changes', () => {
    const files = createEmbedFileCache({ rdsJson: () => ({ message: 'no' }) });
    files.resolver.rdsJson!(model);
    expect(files.hasRead(model)).toBe(true);
    expect(files.invalidate(model)).toBe(true);
    expect(files.invalidate(model)).toBe(false);
  });

  test('is listed for export to wait for, once', () => {
    const resolver = onlyR(createEmbedFileCache().resolver);
    expect(rdsFilesOf('---\nvalues:\n  - a.rds\n  - b.json\n  - a.rds prefix=x\n  - "c d.RDS"\n---\n', paper, resolver)).toEqual([join(dir, 'a.rds'), join(dir, 'c d.RDS')]);
  });
});

describe('Rscript', () => {
  const at = (...files: string[]) => (file: string) => files.includes(file);

  test('is the first on PATH, never in a relative folder', () => {
    expect(findRscript('linux', { PATH: '.:bin::/a:/b' }, () => true)).toBe('/a/Rscript');
    expect(findRscript('linux', { PATH: '/a:/b' }, at('/b/Rscript', '/usr/local/bin/Rscript'))).toBe('/b/Rscript');
    expect(findRscript('linux', {}, () => false)).toBeUndefined();
  });

  test('is looked for where installers put it, as an app started from the Dock has a short PATH', () => {
    const framework = '/Library/Frameworks/R.framework/Resources/bin/Rscript';
    expect(findRscript('darwin', { PATH: '/usr/bin' }, at(framework))).toBe(framework);
    expect(findRscript('darwin', { PATH: '/usr/bin' }, at(framework, '/opt/homebrew/bin/Rscript'))).toBe('/opt/homebrew/bin/Rscript');
  });

  test('is the newest version in Windows\' folders', () => {
    const list = (folder: string) => ({ 'C:\\Program Files\\R': ['R-4.9.1', 'R-4.10.0', 'library'], 'C:\\Users\\a\\AppData\\Local\\Programs\\R': ['R-4.2.0'] })[folder] ?? [];
    const env = { Path: 'C:\\Windows;tools', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' };
    expect(findRscript('win32', env, file => file.includes('\\R-'), list)).toBe('C:\\Program Files\\R\\R-4.10.0\\bin\\Rscript.exe');
    expect(findRscript('win32', env, file => file.includes('R-4.2.0'), list)).toBe('C:\\Users\\a\\AppData\\Local\\Programs\\R\\R-4.2.0\\bin\\Rscript.exe');
  });
});
