import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { onlyR } from '../test/fixtures/rds/only-r';
import { createEmbedFileCache } from './embed-file-cache';
import { createRdsConverter, findRscript } from './rds-convert';
import { MAX_EMBED_CELLS } from './html-table-parser';
import { createRdsReader } from './rds-values';
import { preprocessEmbeds } from './embed-preprocess';
import { MAX_VALUES_FILE_BYTES, readValues, shownValue, type ValueSet } from './values';

// The script that reads an .rds file that needs R, or any here (see onlyR),
// run with this computer's own R, and
// skipped where there's none, or not the packages a test needs, as in CI.
const rscript = findRscript();
const r = (code: string, env: Record<string, string> = {}) => spawnSync(rscript!, ['-'], { input: code, encoding: 'utf8', env: { ...process.env, ...env } });
const packages = rscript ? r('for (p in c("jsonlite", "broom", "MASS", "lme4", "broom.mixed")) if (requireNamespace(p, quietly = TRUE)) cat(p, "")').stdout.split(' ') : [];
const has = (...names: string[]) => names.every(name => packages.includes(name));

const asValues = (...paths: string[]) => paths.map(path => ({ path, part: 'values' as const }));
let dir: string;
beforeAll(() => { dir = fs.mkdtempSync(join(tmpdir(), 'rds script ')); });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let files = 0;
/** Each R expression saved with saveRDS, by its file's name */
function save(code: string): string {
  const name = 'r' + files++ + '.rds';
  const run = r('saveRDS({' + code + '}, "' + join(dir, name).replace(/\\/g, '/') + '")');
  if (run.status !== 0) throw new Error(run.stderr);
  return name;
}
const read = (name: string, resolver = createEmbedFileCache().resolver): ValueSet => readValues('---\nvalues: ' + name + '\n---\n', join(dir, 'paper.md'), resolver);
/** The values R gives of the object `code` makes */
const values = (code: string): Promise<ValueSet> => converted(save(code));
/** The values R gives of a file that's saved already */
async function converted(name: string): Promise<ValueSet> {
  const converter = createRdsConverter({ dir: join(dir, 'cache'), maxBytes: MAX_VALUES_FILE_BYTES, maxCells: MAX_EMBED_CELLS });
  const reader = createRdsReader(() => 'on', () => converter);
  await reader.ready(asValues(join(dir, name)));
  return read(name, onlyR(createEmbedFileCache({ rdsJson: reader.json }).resolver));
}
const all = (set: ValueSet) => Object.fromEntries([...set.values.keys()].map(key => [key, shownValue(set, key, {}).text]));
/** The recipe in docs/values.md, of the same object */
function recipe(code: string): ValueSet {
  const name = 'r' + files++ + '.json';
  const run = r('jsonlite::write_json({' + code + '}, "' + join(dir, name).replace(/\\/g, '/') + '", digits = NA, auto_unbox = TRUE)');
  if (run.status !== 0) throw new Error(run.stderr);
  return read(name);
}

describe.skipIf(!has('jsonlite'))('R reads an .rds file', () => {
  test('with an infinite number in a data frame as text, and a missing one as missing', async () => {
    const set = await values('data.frame(term = c("a", "b", "c"), low = c(-Inf, 0.1, NA), high = c(1/3, Inf, 2))');
    expect(['a.low', 'a.high', 'b.low', 'b.high', 'c.high'].map(key => shownValue(set, key, {}).text)).toEqual(['-Inf', '0.333333333333333', '0.1', 'Inf', '2']);
    expect(shownValue(set, 'c.low', {}).text).toBeUndefined();
  });

  test('with an infinite number in a table() as text, of one variable or two', async () => {
    const set = await values('g <- factor(c("a", "b", "a"), levels = c("a", "b", "c")); list(one = 1 / table(g), two = 1 / table(g, h = c("x", "x", "y")))');
    expect(all(set)).toEqual({ 'one.a': '0.5', 'one.b': '1', 'one.c': 'Inf', 'two.a.x': '1', 'two.a.y': '1', 'two.b.x': '1', 'two.b.y': 'Inf', 'two.c.x': 'Inf', 'two.c.y': 'Inf' });
  });

  test('with a time difference in full, and no spaces before it', async () => {
    expect(all(await values('list(d = as.difftime(c(1.23456789, 10), units = "hours"))'))).toEqual({ 'd.0': '1.23456789 hours', 'd.1': '10.00000000 hours' });
  });

  for (const [what, code] of [
    ['a data frame', 'data.frame(term = c("age", "sex"), estimate = c(1/3, -2.5e-20), n = 1:2)'],
    ['a data frame with row names', 'mtcars[1:3, 1:4]'],
    ['a data frame with a factor and a date', 'data.frame(g = factor(c("a", "b")), d = as.Date("2024-02-29") + 0:1, ok = c(TRUE, FALSE))'],
    ['a nested list', 'list(age = list(estimate = 41.237, ci = c(39.8, 42.61)), n = 1250L, who = "é", none = NULL, list(1, 2))'],
    ['a matrix', 'matrix(c(1.5, 2, 3, 4), 2, dimnames = list(c("a", "b"), c("x", "y")))'],
    ['a time and a factor', 'list(at = as.POSIXct("2024-01-02 03:04:05", tz = "UTC"), g = factor("control"), inf = c(1, Inf))'],
    ['a matrix with an infinite number', 'list(m = matrix(c(1.5, Inf, -Inf, 4), 2), one = matrix(c(Inf, 2)), three = array(c(Inf, 2:8), c(2, 2, 2)))'],
  ]) {
    test('as the recipe writes ' + what, async () => {
      const ours = all(await values(code));
      expect(Object.keys(ours).length).toBeGreaterThan(0);
      expect(ours).toEqual(all(recipe(code)));
    }, 60_000);
  }

  test('keeps a named vector\'s names, at any depth, and a table\'s', async () => {
    const set = await values('list(b = c(wt = -5.25, hp = 2), t = table(c("x", "y", "y")), two = table(g = c("a", "b", "b"), s = c("m", "f", "f")))');
    expect(all(set)).toMatchObject({ 'b.wt': '-5.25', 'b.hp': '2', 't.x': '1', 't.y': '2', 'two.a.m': '1', 'two.b.f': '2' });
    expect(all(await values('c(a = 1.5, b = 2)'))).toEqual({ a: '1.5', b: '2' });
  }, 60_000);

  test('reads a missing value as missing, a time as text, and leaves out what isn\'t data', async () => {
    const set = await values('list(x = NA_real_, s = NA_character_, d = as.difftime(5, units = "days"), f = function(x) x, e = globalenv(), y = y ~ x, k = quote(f(x)), n = 3)');
    expect(all(set)).toEqual({ x: undefined, s: undefined, d: '5 days', n: '3' });
    expect(shownValue(set, 'x', {}).warning).toContain('is empty in its file');
  }, 60_000);

  test('says why it gives nothing of a function, or a file that isn\'t R\'s', async () => {
    expect((await values('function(x) x')).warnings[0]).toContain('It holds nothing but functions');
    fs.writeFileSync(join(dir, 'text.rds'), 'text');
    const converter = createRdsConverter({ dir: join(dir, 'cache'), maxBytes: MAX_VALUES_FILE_BYTES, maxCells: MAX_EMBED_CELLS });
    await createRdsReader(() => 'on', () => converter).ready(asValues(join(dir, 'text.rds')));
    expect(converter.json(join(dir, 'text.rds'))).toMatchObject({ message: expect.stringContaining('R can\'t open it as an .rds file') });
  }, 60_000);

  test('opens nothing with an R that runs a saved promise\'s code, and says to update it', async () => {
    const { RDS_SCRIPT } = await import('./rds-script');
    // As an R before 4.4.0, whose unserialize gives the promise back
    const script = join(dir, 'unpatched.R');
    fs.writeFileSync(script, 'unserialize <- function(x) x\nreadRDS <- function(...) stop("opened it")\n' + RDS_SCRIPT);
    const run = spawnSync(rscript!, ['--no-init-file', script, join(dir, save('1')), join(dir, 'out'), '1e6']);
    expect(run.status).toBe(3);
    expect(fs.readFileSync(join(dir, 'out'), 'utf8')).toMatch(/^Your R, [\d.]+, can run code hidden in an \.rds file just by opening it \(CVE-2024-27322\), so it wasn't used\. Update R to 4\.4\.0 or later\.$/);
  }, 60_000);

  test('runs no .Rprofile, the user\'s or the computer\'s', async () => {
    const mark = join(dir, 'profile ran');
    const profile = join(dir, 'Rprofile');
    // R doesn't run a last line with no line ending
    fs.writeFileSync(profile, 'file.create(' + JSON.stringify(mark) + ')\n');
    // Saved first, as the R that saves it runs profiles
    const name = save('list(a = 1)');
    const kept = { user: process.env.R_PROFILE_USER, site: process.env.R_PROFILE };
    try {
      process.env.R_PROFILE_USER = process.env.R_PROFILE = profile;
      expect(all(await converted(name))).toEqual({ a: '1' });
      expect(fs.existsSync(mark)).toBe(false);
      r('1');
      expect(fs.existsSync(mark)).toBe(true);
    } finally {
      for (const [name, value] of [['R_PROFILE_USER', kept.user], ['R_PROFILE', kept.site]] as const) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  }, 60_000);

  test('says that broom, or jsonlite, isn\'t installed', async () => {
    // A copy of the script that finds neither, as R would without them
    const { RDS_SCRIPT } = await import('./rds-script');
    for (const [missing, code, says] of [
      ['broom', 'lm(mpg ~ wt, mtcars)', 'It is of class "lm", which is read with the broom package, and R doesn\'t have it. Install it in R: install.packages("broom").'],
      ['jsonlite', '1', 'R doesn\'t have the jsonlite package. Install it in R: install.packages("jsonlite").'],
    ]) {
      const script = join(dir, 'without-' + missing + '.R');
      const changed = RDS_SCRIPT.replace('has <- function(package) ', 'has <- function(package) package != "' + missing + '" && ');
      expect(changed).not.toBe(RDS_SCRIPT);
      fs.writeFileSync(script, changed);
      const run = spawnSync(rscript!, ['--no-init-file', script, join(dir, save(code)), join(dir, 'out'), '1e6']);
      expect(run.status).toBe(3);
      expect(fs.readFileSync(join(dir, 'out'), 'utf8')).toStartWith(says);
    }
  }, 60_000);
});

describe.skipIf(!has('jsonlite', 'broom'))('broom::tidy() reads', () => {
  const same = async (code: string, tidy = 'broom::tidy(' + code + ', conf.int = TRUE)') => {
    const set = await values(code);
    expect(all(set)).toEqual(all(recipe(tidy)));
    return set;
  };

  test('a linear model, with its intervals', async () => {
    const set = await same('lm(mpg ~ wt + hp, mtcars)');
    expect(shownValue(set, 'wt', { format: 'apa' }).text).toBe('-3.88, 95% CI [-5.17, -2.58], p < .001');
  }, 60_000);

  test('a logistic model', async () => {
    await same('glm(am ~ wt, binomial, mtcars)');
  }, 60_000);

  test('a t test, as one row', async () => {
    const set = await same('t.test(extra ~ group, sleep)');
    expect(shownValue(set, 'p.value', { digits: '3' }).text).toBe('0.079');
  }, 60_000);

  test('a one-sided test, its open bound as an infinite one, and at the test\'s own level', async () => {
    const set = await values('list(t = t.test(1:10, alternative = "less", conf.level = 0.9))');
    expect(shownValue(set, 't.conf.low', {}).text).toBe('-Inf');
    expect(shownValue(set, 't.conf.high', { digits: '3' }).text).toBe('6.824');
  }, 60_000);

  test('models in a list, beside other values', async () => {
    const set = await values('list(m1 = lm(mpg ~ wt, mtcars), more = list(m2 = lm(mpg ~ hp, mtcars)), n = 32L)');
    expect(shownValue(set, 'm1.wt.estimate', { digits: '2' })).toEqual({ text: '-5.34' });
    expect(shownValue(set, 'more.m2.hp.estimate', { digits: '3' })).toEqual({ text: '-0.068' });
    expect(shownValue(set, 'n', {})).toEqual({ text: '32' });
  }, 60_000);

  test.skipIf(!has('MASS'))('a model of another package with that package\'s standard errors, not lm\'s', async () => {
    const model = 'MASS::glm.nb(Days ~ Sex, data = MASS::quine)';
    const set = await values(model);
    const [ours, glm] = r('m <- ' + model + '; loadNamespace("MASS"); cat(round(coef(summary(m))[2, 2], 4), round(coef(stats::summary.glm(m))[2, 2], 4))').stdout.split('\n').at(-1)!.split(' ');
    expect(ours).not.toBe(glm);
    expect(shownValue(set, 'SexM.std.error', { digits: '4' }).text).toBe(ours);
  }, 60_000);

  test('no object without a tidy() method, saying where it is', async () => {
    const set = await values('list(ok = 1, plot = structure(list(1), class = "gg"))');
    expect(set.warnings[0]).toContain('Its plot is of class "gg", which broom has no tidy() method for.');
    expect(set.warnings[0]).toContain('jsonlite::write_json(');
    expect(set.unread).toHaveLength(1);
  }, 60_000);

  test('no model of a class no package here knows, whose numbers lm\'s methods would give', async () => {
    const set = await values('m <- lm(mpg ~ wt, mtcars); class(m) <- c("svyodd", "lm"); m');
    expect(set.warnings[0]).toContain('It is of class "svyodd", which no package R has here knows');
  }, 60_000);

  test.skipIf(!has('lme4') || has('broom.mixed'))('no mixed model without broom.mixed, saying to install it', async () => {
    expect((await values('lme4::lmer(Reaction ~ Days + (1 | Subject), lme4::sleepstudy)')).warnings[0]).toContain('install.packages("broom.mixed")');
  }, 60_000);
});

/** An embed of the file R saves, once R has read it */
async function embeds(code: string, ...options: string[]): Promise<string[]> {
  const name = save(code);
  const converter = createRdsConverter({ dir: join(dir, 'cache'), maxBytes: MAX_VALUES_FILE_BYTES, maxCells: MAX_EMBED_CELLS });
  const reader = createRdsReader(() => 'on', () => converter);
  await reader.ready([{ path: join(dir, name), part: 'tables' }]);
  const resolver = onlyR(createEmbedFileCache({ rdsJson: reader.json }).resolver);
  return options.map(option => preprocessEmbeds('<!-- embed: ' + name + ' ' + option + ' -->', resolver, join(dir, 'paper.md')));
}
/** Its rows, each cell's text between bars, the header's row marked */
const grid = (html: string) => [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map(([, row]) => (row.includes('<th') ? '# ' : '') + [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map(cell => cell[1].replace(/<\/?span[^>]*>/g, '')).join('|'));

describe.skipIf(!has('jsonlite'))('R gives an .rds file\'s tables', () => {
  test('a data frame, with columns named by years in order, two of one name, and each kind of value', async () => {
    const [html, digits] = await embeds(`data.frame(\`2021\` = c(1/3, NA, 100000), \`2020\` = c("a <b>", NA, "007"), g = factor(c("x", "y", "x")),
      d = as.Date("2024-02-29") + 0:2, ok = c(TRUE, FALSE, NA), g = c(2.5e-20, Inf, NaN), n = c(12345678.9, 331002651, -2), check.names = FALSE)`, '', 'headers=1');
    expect(grid(html)).toEqual(['# 2021|2020|g|d|ok|g|n', '0.3333333|a &lt;b&gt;|x|2024-02-29|TRUE|2.5e-20|12345679', 'NA|NA|y|2024-03-01|FALSE|Inf|331002651', '100000|007|x|2024-03-02|NA|NaN|-2']);
    expect(html).toContain('data-mm-raw="0.3333333333333333"');
    expect(html).toContain('<span class="mm-missing-value">NA</span>');
    expect(grid(digits)[0]).toStartWith('# 0.3333333|');
    expect(grid(digits)).toHaveLength(3);
  }, 60_000);

  test('from a list, by name, place or case, and in a list in it', async () => {
    const code = 'list(n = 5, Main = data.frame(a = 1), more = list(b = matrix(1:4, 2, dimnames = list(c("r1", "r2"), c("x", "y"))), data.frame(c = 3)), `1` = data.frame(z = 9), p = structure(list(), class = "plot thing"))';
    const got = await embeds(code, '', 'sheet=Main', 'sheet=main', 'sheet=2', 'sheet=more.b', 'sheet=more.2', 'sheet=1', 'sheet=n', 'sheet=none', 'sheet=p');
    expect(got.slice(0, 4).map(grid)).toEqual(Array(4).fill(['# a', '1']));
    expect(got.slice(4, 7).map(grid)).toEqual([['# |x|y', 'r1|1|3', 'r2|2|4'], ['# c', '3'], ['# z', '9']]);
    expect(got[7]).toContain('table &quot;n&quot;: It isn\'t a data frame, a matrix or a model.');
    expect(got[8]).toContain('it has no table &quot;none&quot;. Its tables: Main, more.b, more.2, 1, p');
    expect(got[9]).toContain('of class &quot;plot thing&quot;');
  }, 60_000);

  test('by a name of digits before a place, where an earlier table has no name', async () => {
    const [html] = await embeds('list(data.frame(x = "unnamed"), `1` = data.frame(x = "named"))', 'sheet=1');
    expect(grid(html)).toEqual(['# x', 'named']);
    expect(grid((await embeds('list(list(o = data.frame(x = 1)), `1` = list(o = data.frame(x = 2)))', 'sheet=1.o'))[0])).toEqual(['# x', '2']);
  }, 60_000);

  test('with row names, but not those R numbers', async () => {
    expect(grid((await embeds('mtcars[1:2, 1:2]', ''))[0])).toEqual(['# |mpg|cyl', 'Mazda RX4|21|6', 'Mazda RX4 Wag|21|6']);
    expect(grid((await embeds('d <- data.frame(a = 3:1); d[order(d$a), , drop = FALSE]', ''))[0])).toEqual(['# a', '1', '2', '3']);
    expect(grid((await embeds('matrix(c("a", "b"), 1)', ''))[0])).toEqual(['a|b']);
    expect(grid((await embeds('data.frame(a = numeric(), b = character())', ''))[0])).toEqual(['# a|b']);
  }, 60_000);

  test('a table() of one variable or two, a column that is a matrix, and one that is a list', async () => {
    const [one, two, nested, listed] = await embeds('list(one = table(g = c("a", "b", "b")), two = table(g = c("a", "b"), s = c("m", "f")), nested = aggregate(mpg ~ cyl, mtcars, function(x) c(mean = mean(x), n = length(x))), listed = data.frame(a = I(list(1:2, "x", NULL)), b = I(list(1, 2.5, NA))))', 'sheet=one', 'sheet=two', 'sheet=nested', 'sheet=listed');
    expect(grid(one)).toEqual(['# g|Freq', 'a|1', 'b|2']);
    expect(grid(two)).toEqual(['# g|f|m', 'a|0|1', 'b|1|0']);
    expect(grid(nested).slice(0, 2)).toEqual(['# cyl|mpg.mean|mpg.n', '4|26.66364|11']);
    expect(grid(listed)).toEqual(['# a|b', '1, 2|1', 'x|2.5', 'NA|NA']);
  }, 60_000);

  test('and what looks like less: categories 1 and 2, 64-bit integers in a list, and factors in a matrix, but no array', async () => {
    const [freq, factor, array] = await embeds('list(freq = table(group = c(1, 2, 2)), factor = local({ m <- factor(c("yes", "no", "yes", "no")); dim(m) <- c(2, 2); m }), array = local({ d <- data.frame(id = 1:2); d$arr <- array(1:8, c(2, 2, 2)); d }))', 'sheet=freq', 'sheet=factor', 'sheet=array');
    expect(grid(freq)).toEqual(['# group|Freq', '1|1', '2|2']);
    expect(grid(factor)).toEqual(['yes|yes', 'no|no']);
    expect(array).toContain('Its column &quot;arr&quot; is an array of 3 dimensions');
    if (r('if (!requireNamespace("bit64", quietly = TRUE)) q(status = 1)').status === 0) {
      expect(grid((await embeds('data.frame(x = I(list(bit64::as.integer64("9007199254740993"))))', ''))[0])).toEqual(['# x', '9007199254740993']);
    }
  }, 60_000);

  test('a column of a class of its own as R shows it, and its numbers as numbers where it has none', async () => {
    const [own, plain, mixed] = await embeds('list(own = data.frame(r = as.roman(c(4, NA)), v = I(numeric_version(c("1.2.3", "2")))), plain = data.frame(x = structure(c(round(-0.3), 1.5), class = "unheard of")), mixed = data.frame(a = I(list(c(100000, 1/3), "a"))))', 'sheet=own', 'sheet=plain', 'sheet=mixed');
    expect(grid(own)).toEqual(['# r|v', 'IV|1.2.3', 'NA|2']);
    expect(grid(plain)).toEqual(['# x', '0', '1.5']);
    expect(plain).toContain('data-mm-raw="1.5"');
    expect(grid(mixed)).toEqual(['# a', '100000, 0.3333333', 'a']);
    if (r('for (p in c("lubridate", "zoo")) if (!requireNamespace(p, quietly = TRUE)) q(status = 1)').status === 0) {
      expect(grid((await embeds('data.frame(p = lubridate::hms("01:02:03"), m = zoo::as.yearmon("2020-02"))', ''))[0])).toEqual(['# p|m', '1H 2M 3S|Feb 2020']);
    }
  }, 60_000);

  test('numbers taken from summary() in full, and a class\'s own text in lists and for a matrix', async () => {
    const [sum, list, matrix, some] = await embeds('list(sum = local({ d <- data.frame(mean = 0); d$mean <- summary(c(1234.5678, 98765.4321, 49999.8322))["Mean"]; d }), list = data.frame(x = I(list(as.roman(4:5), NA))), matrix = local({ d <- data.frame(id = 1:3); d$s <- survival::Surv(c(5, 6, 7), c(1, 0, NA)); d }), some = data.frame(x = I(list(c(1e6, NA), NA_real_, NA_integer_, "NA"))))', 'sheet=sum', 'sheet=list', 'sheet=matrix', 'sheet=some');
    expect(grid(sum)).toEqual(['# mean', '49999.94']);
    expect(sum).toContain('data-mm-raw="49999.9440333333');
    expect(grid(list)).toEqual(['# x', 'IV, V', 'NA']);
    expect(grid(matrix)).toEqual(['# id|s', '1|5', '2|6+', '3|7?']);
    expect(grid(some)).toEqual(['# x', '1000000, NA', 'NA', 'NA', 'NA']);
    expect(some.match(/mm-missing-value/g)).toHaveLength(2);
    if (r('if (!requireNamespace("bit64", quietly = TRUE)) q(status = 1)').status === 0) {
      expect(grid((await embeds('data.frame(x = I(list(bit64::as.integer64(-1), bit64::as.integer64(12), bit64::as.integer64(NA))))', ''))[0])).toEqual(['# x', '-1', '12', 'NA']);
    }
  }, 60_000);

  test('labelled numbers by their labels', async () => {
    const [html] = await embeds('data.frame(x = structure(c(1, 2, 3, NA), labels = c(Yes = 1, No = 2), class = c("haven_labelled", "vctrs_vctr", "double")))', '');
    expect(grid(html)).toEqual(['# x', 'Yes', 'No', '3', 'NA']);
  }, 60_000);

  test('but not one too large, whose list still gives the others', async () => {
    const [big, small] = await embeds('list(big = data.frame(a = 1:60000, b = 1), small = data.frame(a = 1))', 'sheet=big', 'sheet=small');
    expect(big).toContain('table &quot;big&quot;: It has 120,000 cells, and an embedded table can have up to 100,000.');
    expect(grid(small)).toEqual(['# a', '1']);
  }, 60_000);

  test('and says where it holds none', async () => {
    expect((await embeds('list(a = 1, f = function() 1)', ''))[0]).toContain('it holds no data frame, matrix or model');
    expect((await embeds('data.frame(a = 1)', 'sheet=x'))[0]).toContain('It holds one table, with no name');
  }, 60_000);

  test.skipIf(!has('broom'))('a model as broom::tidy() gives it', async () => {
    const rows = grid((await embeds('list(m = lm(mpg ~ wt, mtcars))', 'sheet=m'))[0]);
    expect(rows[0]).toBe('# term|estimate|std.error|statistic|p.value|conf.low|conf.high');
    expect(rows[2]).toStartWith('wt|-5.344472|0.559101|');
    // An infinite number leaves the others in its column numbers
    const [test] = await embeds('t.test(mtcars$mpg, alternative = "greater")', '');
    expect(grid(test)[1]).toContain('|Inf|');
    const [fit] = await embeds('fit <- survival::survfit(survival::Surv(1:4, rep(1, 4)) ~ 1); fit', '');
    expect(fit).toContain('data-mm-raw="0.288675134594812');
  }, 60_000);
});
