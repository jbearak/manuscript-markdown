import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createEmbedFileCache } from './embed-file-cache';
import { createRdsConverter, findRscript } from './rds-convert';
import { createRdsReader } from './rds-values';
import { MAX_VALUES_FILE_BYTES, readValues, shownValue, type ValueSet } from './values';

// The script that reads an .rds file, run with this computer's own R, and
// skipped where there's none, or not the packages a test needs, as in CI.
const rscript = findRscript();
const r = (code: string, env: Record<string, string> = {}) => spawnSync(rscript!, ['-'], { input: code, encoding: 'utf8', env: { ...process.env, ...env } });
const packages = rscript ? r('for (p in c("jsonlite", "broom", "MASS", "lme4", "broom.mixed")) if (requireNamespace(p, quietly = TRUE)) cat(p, "")').stdout.split(' ') : [];
const has = (...names: string[]) => names.every(name => packages.includes(name));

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
  const converter = createRdsConverter({ dir: join(dir, 'cache'), maxBytes: MAX_VALUES_FILE_BYTES });
  const reader = createRdsReader(() => 'on', () => converter);
  await reader.ready([join(dir, name)]);
  return read(name, createEmbedFileCache({ rdsJson: reader.json }).resolver);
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
    const converter = createRdsConverter({ dir: join(dir, 'cache'), maxBytes: MAX_VALUES_FILE_BYTES });
    await createRdsReader(() => 'on', () => converter).ready([join(dir, 'text.rds')]);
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
