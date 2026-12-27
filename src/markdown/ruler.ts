interface Rule<T> {
  name: string;
  enabled: boolean;
  read: T;
  alt: string[];
  starts?: string;
}

export interface RuleOptions {
  /** The blocks a block rule's own may end, by their rules' names, as a fence
   *  ends a paragraph */
  alt?: string[];
  /** The ASCII characters an inline rule starts at, for one that isn't asked
   *  at any other. markdown-it, which has no such option, asks each at them all. */
  starts?: string;
}

/**
 * A chain of rules, tried in order, each by its name. One can take another's
 * place or go before or after it, which is how the paper's own syntax is
 * added, in Word export's parser as in VS Code's preview, whose markdown-it
 * has the same methods (see index.ts).
 */
export class Ruler<T> {
  private rules: Array<Rule<T>> = [];
  // The enabled rules of each chain: '', all of them, or those whose alt has its name
  private chains = new Map<string, T[]>();
  // Those that may start at each ASCII character, and, last, at any other
  private byStart: T[][] | undefined;

  private indexOf(name: string): number {
    const index = this.rules.findIndex(rule => rule.name === name);
    if (index === -1) throw new Error('No parser rule is named ' + name);
    return index;
  }

  private insert(index: number, name: string, read: T, options?: RuleOptions): void {
    this.rules.splice(index, 0, { name, enabled: true, read, alt: options?.alt ?? [], starts: options?.starts });
    this.changed();
  }

  private changed(): void {
    this.chains.clear();
    this.byStart = undefined;
  }

  /** Put `read` in place of the rule `name`, whose options it doesn't keep */
  at(name: string, read: T, options?: RuleOptions): void {
    const rule = this.rules[this.indexOf(name)];
    rule.read = read;
    rule.alt = options?.alt ?? [];
    rule.starts = options?.starts;
    this.changed();
  }

  before(other: string, name: string, read: T, options?: RuleOptions): void {
    this.insert(this.indexOf(other), name, read, options);
  }

  after(other: string, name: string, read: T, options?: RuleOptions): void {
    this.insert(this.indexOf(other) + 1, name, read, options);
  }

  push(name: string, read: T, options?: RuleOptions): void {
    this.insert(this.rules.length, name, read, options);
  }

  private switch(names: string | string[], enabled: boolean): void {
    for (const name of [names].flat()) this.rules[this.indexOf(name)].enabled = enabled;
    this.changed();
  }

  enable(names: string | string[]): void { this.switch(names, true); }
  disable(names: string | string[]): void { this.switch(names, false); }

  /** Enable `names` and disable the rest */
  enableOnly(names: string[]): void {
    for (const rule of this.rules) rule.enabled = false;
    this.enable(names);
  }

  has(name: string): boolean {
    return this.rules.some(rule => rule.name === name);
  }

  /** The enabled rules, or, for a rule's name, those whose block ends its own */
  getRules(chain: string): T[] {
    let rules = this.chains.get(chain);
    if (!rules) {
      rules = this.rules.filter(rule => rule.enabled && (chain === '' || rule.alt.includes(chain))).map(rule => rule.read);
      this.chains.set(chain, rules);
    }
    return rules;
  }

  /** The enabled rules that may start at the character `code` */
  startingAt(code: number): T[] {
    this.byStart ??= Array.from({ length: 129 }, (_, at) => this.rules
      .filter(({ enabled, starts }) => enabled && (starts === undefined || at < 128 && starts.includes(String.fromCharCode(at))))
      .map(rule => rule.read));
    return this.byStart[code < 128 ? code : 128];
  }
}
