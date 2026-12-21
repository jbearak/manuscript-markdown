// Compare words, not substrings. In particular "lower" in HRLowerCL
// pairs with "upper" at the same position and leaves HR as the scale.
const estimates = ('estimate est coefficient coefficients coef expcoef expb or aor hr ahr rr arr irr ratio rate ' +
  'emmean lsmean response prob fit pred predicted surv margin dydx difference effect value b beta rrr mean median').split(' ');
for (const name of ('stdcoefficient stdmedian cohensd cohensw hedgesg glassdelta eta2 eta2partial eta2generalized ' +
  'omega2 omega2partial epsilon2 cramersv phi r rho').split(' ')) estimates.push(name, name + 'adjusted');

function canonical(name: string): string {
  return name.replace(/^(a|adjusted)?(oddsratioest|oddsratio|or|hazardratio|hazratio|hr|riskratio|rr)$/,
    (_, adjusted, ratio) => (adjusted ? 'a' : '') + ({ o: 'or', h: 'hr', r: 'rr' } as Record<string, string>)[ratio[0]]);
}

export function levelOf(n: number): number | undefined {
  if (n >= 50 && n <= 99.9) return n;
  if (n >= .5 && n <= .999) return Number((100 * n).toFixed(10));
}

const intervalWord = /^(?:conf|ci|cl|cri|hdi|eti)$/;
const discard = /^(?:confidence|interval|bound|for|of|confint|iqr|range|ui|pi)$/;
function remainder(words: string[]): string {
  return canonical(words.filter(w => !intervalWord.test(w) && !discard.test(w) && !levelOf(Number(w))).join(''));
}

export interface FieldName {
  name: string;
  words: string[];
  scale: string;
  order: number;
  level?: number;
  interval?: string;
  qualifier: string;
  span?: 'lo' | 'hi';
}

export function fieldName(name: string): FieldName {
  const raw = name.match(/\d+(?:\.\d+)?|\.\d+|[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? [];
  const words: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    let w = raw[i].toLowerCase();
    if (/^[a-z]$/.test(w)) {
      while (/^[A-Za-z]$/.test(raw[i + 1] ?? '')) w += raw[++i].toLowerCase();
    }
    // CrI and HDI, or SPSS's C.I.for (the I is a separate word).
    if (intervalWord.test(w + raw[i + 1]?.toLowerCase())) w += raw[++i].toLowerCase();
    words.push(w);
  }
  const scale = canonical(words.join(''));
  const order = /.-[a-z]/i.test(name) ? -1 : words.at(-1) === 'trend' ? estimates.length : estimates.indexOf(scale);
  const level = words.map(w => levelOf(Number(w))).find(n => n !== undefined);
  const rest = words.filter(w => !levelOf(Number(w)));
  const last = rest.at(-1) ?? '';
  const interval = /^(ci|cri|hdi|iqr|interval|range)$/.test(last) || level && /^(ui|pi)$/.test(last)
    || /^(confint|confidenceinterval)$/.test(rest.join('')) ? last : undefined;
  return { name, words, scale, order, level, interval, qualifier: remainder(words) };
}

// Checking for statistics down a table must not tokenize every row id.
/** The digits of the estimates' names, as eta2's 2, outside which a name
 *  with a digit is one only where it ends in trend (see isEstimateName) */
export const ESTIMATE_DIGITS = new Set(estimates.join('').replace(/\D/g, ''));

export function isEstimateName(name: string): boolean {
  return !/.-[a-z]/i.test(name) && isScale(canonical(name.toLowerCase().replace(/[^a-z0-9]/g, '')));
}

// values.ts reads a row's key as no statistic's name without making its
// string where it has a digit no estimate has and doesn't end in trend, by
// ESTIMATE_DIGITS and its endsInTrend, which this rule's trend must match
export function isScale(name: string): boolean {
  return estimates.includes(name) || name.endsWith('trend');
}

const opposites = new Map(Object.entries({
  lo: 'hi', low: 'high', lower: 'upper', l: 'u', ll: 'ul', lb: 'ub', lwr: 'upr',
  min: 'max', lcl: 'ucl', lci: 'uci', llci: 'ulci',
}));

// Each low points at the shared group of matching highs. Distinct keys
// can have identical words, making the product of the two groups huge.
export interface PairGroup<T> {
  low: T;
  highs: T[];
  rank: number;
  qualifier: string;
  level?: number;
}

// Percentiles are decimal names. Avoid floating-point tolerances:
// 0.025 and 0.975 pair, but 0.025 and 0.97500000000001 do not.
function decimal(word: string): string {
  if (!/^[.\d]/.test(word)) return word;
  const [whole, fraction = ''] = word.split('.');
  const tail = fraction.replace(/0+$/, '');
  return (whole.replace(/^0+/, '') || '0') + (tail ? '.' + tail : '');
}

function complement(word: string, total: number): string {
  const [whole, fraction] = decimal(word).split('.');
  if (!fraction) return String(total - Number(whole));
  // Subtract the last digit from ten and the rest from nine.
  const tail = fraction.replace(/\d/g, (digit, i) => String((i === fraction.length - 1 ? 10 : 9) - Number(digit)));
  return String(total - Number(whole) - 1) + '.' + tail;
}

// Intern prefixes and reversed suffixes one word at a time. Replacing
// one word then costs one lookup, even in a long series of percentiles.
export function* pairs<T extends FieldName>(fields: T[]): Generator<PairGroup<T>> {
  const paths = new Map<string, number>();
  const extend = (path: number, word: string) => {
    const key = path + ':' + word;
    let id = paths.get(key);
    if (id === undefined) paths.set(key, id = paths.size + 1);
    return id;
  };
  const index = new Map<string, T[]>();
  const positions = fields.map(field => {
    const words = field.words.map(decimal);
    const suffix: number[] = [];
    let tail = 0;
    for (let i = words.length - 1; i >= 0; i--) {
      suffix[i] = tail;
      tail = extend(tail, words[i]);
    }
    let prefix = 0;
    return words.map((word, i) => {
      const position = prefix + ':' + suffix[i] + ':';
      prefix = extend(prefix, word);
      const key = position + word;
      const group = index.get(key) ?? [];
      group.push(field);
      index.set(key, group);
      return position;
    });
  });
  for (const [at, low] of fields.entries()) {
    const { words } = low;
    const next = fields[at + 1];
    if (low.span === 'lo' && next?.span === 'hi') {
      yield { low, highs: [next], rank: 1, qualifier: low.qualifier, level: low.level };
    }
    for (const [i, w] of words.entries()) {
      const partner = opposites.get(w);
      const n = Number(w);
      if (!partner && !(n >= 0 && n < 25)) continue;
      const lookup = (opposite: string) => index.get(positions[at][i] + opposite) ?? [];
      if (partner) {
        if (w === 'min' && !low.level) continue;
        const matches = lookup(partner);
        if (!matches.length) continue;
        const other = words.filter((_, j) => j !== i);
        const qualifier = remainder(other);
        const rank = low.level || other.some(word => intervalWord.test(word)) || /^(lcl|lci|llci)$/.test(w) ? 1 : 3;
        yield { low, highs: matches, qualifier, rank, level: low.level };
      } else if (n === 0) {
        if (low.name !== '0') continue;
        const highs = lookup('1').filter(high => high.name === '1');
        if (highs.length) yield { low, highs, qualifier: '', rank: 2 };
      } else {
        for (const total of n < .25 ? [1, 100] : [100]) {
          const matches = lookup(complement(w, total));
          if (!matches.length) continue;
          const qualifier = remainder(words.filter((_, j) => j !== i));
          const level = Number((100 - 200 * n / total).toFixed(10));
          yield { low, highs: matches, qualifier, rank: 2, level };
        }
      }
    }
  }
}
