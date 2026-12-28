// citeproc's sort keys, each macro in them built once.
//
// citeproc turns a style into lists of tokens, which it runs for each item.
// Where a citation or an entry calls a macro, it builds the macro's list once,
// and a token that runs it at each call. In a sort key (`<key macro="…"/>`)
// it builds the macro's tokens again, into the key's own list, at each call,
// and so those of each macro that one calls, and of each that calls. APA's and
// Chicago's macros made that 130,000 to 196,000 nodes, of styles that have
// 1,300 to 3,500, and took more than half of the time of a paper's export. So
// here a sort key runs macros as citations do.
//
// What a macro's tokens are can depend on where it's called, as in the
// <substitute> of a <names>, whose <name-part>s the names in the macro take
// and whose labels they add to; and building it leaves things behind that
// what's built, or run, next reads. So a list is shared only by calls citeproc
// would build the same for (see contextOf), and each call after the first
// leaves what building it again would have.

/** A token, as far as this reads one */
interface Token {
  tokentype: number;
  execs: Array<(state: State, item: unknown, cite: unknown) => void>;
}

/** An engine, whose `build` is where it is in the style as it builds */
interface State {
  build: Record<string, unknown> & { extension: string; root: string; names_level: number; name_label: object[] };
  opt: Record<string, unknown>;
  /** Links each token of a list to the next one to run */
  configureTokenList(tokens: Token[]): void;
}

/** The parts of citeproc's namespace that build and run macros */
export interface CiteprocMacros {
  END: number;
  SINGLETON: number;
  /** Macros of the legal styles' modules, which are built otherwise */
  MODULE_MACROS: Record<string, unknown>;
  Token: new (name: string, tokentype: number) => Token;
  Node: { date: { build(this: Token, state: State, target: Token[]): void } };
  Util: { cloneToken(token: Token): Token };
  /** Runs a token, and returns the index of the next in its list */
  tokenExec(this: State, token: Token, item: unknown, cite: unknown): number;
  /** Builds a call of a macro into `target`, with the two below */
  expandMacro(this: State, call: Token, target: Token[]): void;
  /** The list to build the macro `name` into, or false where it's built */
  getMacroTarget(this: State, name: string): Token[] | false;
  buildMacro(this: State, target: Token[], nodes: unknown): void;
}

interface SharedMacro {
  tokens: Token[];
  /** The context building it left (see contextOf) */
  after: unknown[];
  /** The last date built in it: a date range shown takes the formatting of
   *  the last one built in the style, whichever that is */
  date?: Token;
}

/** An engine's macros, by the name and then each part of the context they were
 *  built in, one step for each */
interface Contexts {
  next: Map<unknown, Contexts>;
  macro?: SharedMacro;
}

// What building a node reads of what was built before it, and writes: the
// <name-part>s of the <names> around it, which the names in it take, and how
// citations are updated, which the last of a citation number and a position
// sets. Not date_key, which a key with a date in it reads, but only to add to
// a list of citations' own, which no key in a <sort> is in.
const NAME_PARTS = ['family', 'given', 'et-al'];

function contextOf({ build, opt }: State): unknown[] {
  return [...NAME_PARTS.map(key => build[key]), opt.update_mode];
}

function setContext({ build, opt }: State, context: unknown[]): void {
  NAME_PARTS.forEach((key, i) => { build[key] = context[i]; });
  opt.update_mode = context[NAME_PARTS.length];
}

/** Has `citeproc` build each macro of a sort key once (see above) */
export function shareSortMacros(citeproc: CiteprocMacros): void {
  const { expandMacro, getMacroTarget, buildMacro } = citeproc;
  const buildDate = citeproc.Node.date.build;
  const macros = new WeakMap<State, Contexts>();
  const lastDate = new WeakMap<State, Token | undefined>();
  // The list the call at hand is built into, which getMacroTarget isn't given
  let into: Token[] = [];
  // The macro getMacroTarget gave a list of its own, which buildMacro builds next
  let started: SharedMacro | undefined;

  citeproc.Node.date.build = function (state, target) {
    buildDate.call(this, state, target);
    if (this.tokentype !== citeproc.END) lastDate.set(state, this);
  };

  citeproc.expandMacro = function (call, target) {
    const outer = into;
    into = target;
    try {
      expandMacro.call(this, call, target);
    } finally {
      into = outer;
    }
  };

  citeproc.getMacroTarget = function (name) {
    const { build } = this;
    if (!build.extension) return getMacroTarget.call(this, name);
    if (citeproc.MODULE_MACROS[name]) return into;
    // Apart for citations and the bibliography, as building writes some
    // settings to the one it's in; and in <names>, shared only within the
    // same one, whose labels it adds to
    const names = build.names_level > 0 && build.name_label[build.name_label.length - 1];
    let context = macros.get(this);
    if (!context) macros.set(this, context = { next: new Map() });
    for (const part of [name, build.root, ...contextOf(this), names]) {
      let next = context.next.get(part);
      if (!next) context.next.set(part, next = { next: new Map() });
      context = next;
    }
    const isBuilt = !!context.macro;
    const macro = context.macro ??= { tokens: [], after: [] };

    const { tokens, after, date } = macro;
    const run = new citeproc.Token('text', citeproc.SINGLETON);
    run.execs.push((state, item, cite) => {
      for (let next = 0; next < tokens.length;) next = citeproc.tokenExec.call(state, tokens[next], item, cite);
    });
    into.push(run);
    if (!isBuilt) {
      started = macro;
      return tokens;
    }
    setContext(this, after);
    if (date) {
      // As if built again, into a list of no use
      buildDate.call(citeproc.Util.cloneToken(date), this, []);
      lastDate.set(this, date);
    }
    return false;
  };

  citeproc.buildMacro = function (target, nodes) {
    const macro = started;
    started = undefined;
    if (!macro) return buildMacro.call(this, target, nodes);
    const dateBefore = lastDate.get(this);
    lastDate.delete(this);
    buildMacro.call(this, target, nodes);
    macro.after = contextOf(this);
    macro.date = lastDate.get(this);
    if (!macro.date) lastDate.set(this, dateBefore);
    this.configureTokenList(target);
  };
}
