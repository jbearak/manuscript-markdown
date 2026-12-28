import { describe, expect, it } from "bun:test";
import * as fc from 'fast-check';
import { parseBibtex, parseBibtexWithRaw, rereadBibtex, serializeBibtex, readBibtexFields, quotedValueEnds, readEntryEnds, scanBibtexEntryBody, extractRawField, mergeBibtex, BibtexEntry } from './bibtex-parser';

describe('BibTeX Parser Property Tests', () => {
  // A field's whitespace as BibTeX reads it: a run of it one space, and
  // none at either end
  const asBibtexReadsIt = (s: string) => s.replace(/[ \t\r\n\f]+/g, ' ').replace(/^ | $/g, '');
  // A ligature TeX makes of a pair, as -- or ``, which reads as a dash or a
  // quotation mark
  const TEX_LIGATURE = /--|``|''/;

  /**
   * Property 1 (Fault Condition): For any string s containing no braces,
   * parsing @article{k, title = {{s}}} yields s as the stored title.
   * Validates: Requirements 2.1, 2.2, 2.3
   */
  it('Property 1: double-braced field value is stripped to plain content', () => {
    // Exclude braces (would break the double-brace structure), quotes and backslashes
    // (would confuse the fieldRegex quote-delimiter and escape branches), ties,
    // which read as no-break spaces, and the pairs of hyphens, backticks and
    // apostrophes TeX joins, which read as dashes and quotation marks.
    const noBraceString = fc.string({ minLength: 0, maxLength: 40 })
      .filter(s => !s.includes('{') && !s.includes('}') && !s.includes('"') && !s.includes('\\') && !s.includes('~') && !TEX_LIGATURE.test(s));

    fc.assert(
      fc.property(noBraceString, (s) => {
        const bibtex = '@article{k, title = {{' + s + '}}}';
        const result = parseBibtex(bibtex);
        const stored = result.get('k')?.fields.get('title');
        const expected = asBibtexReadsIt(s).normalize('NFC');
        if (stored !== expected) {
          throw new Error('Expected "' + expected + '" but got "' + stored + '"');
        }
        return true;
      }),
      { numRuns: 200 }
    );
  });

  /**
   * Property 3 (Preservation): For any string s that contains no braces, quotes, backslashes, ties
   * or pairs of hyphens, backticks or apostrophes, which TeX joins,
   * parsing @article{k, title = {s}} yields s unchanged (single-brace path unaffected).
   * Validates: Requirements 3.1, 3.4
   */
  it('Property 3 (Preservation): single-braced field value is unchanged', () => {
    const safeSingleBraceString = fc.string({ minLength: 1, maxLength: 40 })
      .filter(s =>
        !s.includes('}') && !s.includes('"') && !s.includes('{') && !s.includes('\\') && !s.includes('~') && !TEX_LIGATURE.test(s)
      );

    fc.assert(
      fc.property(safeSingleBraceString, (s) => {
        const bibtex = '@article{k, title = {' + s + '}}';
        const result = parseBibtex(bibtex);
        const stored = result.get('k')?.fields.get('title');
        const expected = asBibtexReadsIt(s).normalize('NFC');
        if (stored !== expected) {
          throw new Error('Expected "' + expected + '" but got "' + stored + '"');
        }
        return true;
      }),
      { numRuns: 200 }
    );
  });

  it('Property 2: BibTeX parser round-trip', () => {
    const bibtexEntryArb = fc.record({
      type: fc.constantFrom('article', 'book', 'misc', 'inproceedings'),
      key: fc.string({ minLength: 1, maxLength: 20 }).filter(s => /^[a-zA-Z0-9_-]+$/.test(s)),
      fields: fc.dictionary(
        fc.constantFrom('title', 'author', 'journal', 'year', 'volume', 'pages', 'doi'),
        fc.string({ minLength: 1, maxLength: 30 }).filter(s =>
          !s.includes('}') && !s.includes('"') && !s.includes('{') && !s.includes('\\')
        ),
        { minKeys: 1, maxKeys: 5 }
      ).map(obj => new Map(Object.entries(obj).map(([fieldName, value]) => [
        fieldName,
        fieldName === 'doi' ? value : asBibtexReadsIt(value).normalize('NFC'),
      ]))),
      zoteroKey: fc.option(fc.string({ minLength: 1, maxLength: 10 }).filter(s => 
        !s.includes('}') && !s.includes('"') && !s.includes('{') && !s.includes('\\')
      )),
      zoteroUri: fc.option(fc.string({ minLength: 1, maxLength: 30 }).filter(s => 
        !s.includes('}') && !s.includes('"') && !s.includes('{') && !s.includes('\\')
      ))
    }).map(entry => {
      // Ensure zotero fields are consistent between properties and fields map
      if (entry.zoteroKey) {
        entry.fields.set('zotero-key', entry.zoteroKey);
      }
      if (entry.zoteroUri) {
        entry.fields.set('zotero-uri', entry.zoteroUri);
      }
      
      // Update the properties to match what's actually in the fields
      const actualZoteroKey = entry.fields.get('zotero-key');
      const actualZoteroUri = entry.fields.get('zotero-uri');
      
      return {
        ...entry,
        zoteroKey: actualZoteroKey,
        zoteroUri: actualZoteroUri
      };
    });

    const entriesMapArb = fc.array(bibtexEntryArb, { minLength: 1, maxLength: 3 })
      .map(entries => {
        const map = new Map<string, BibtexEntry>();
        entries.forEach(entry => map.set(entry.key, entry));
        return map;
      });

    fc.assert(
      fc.property(entriesMapArb, (originalEntries) => {
        // Serialize the entries to BibTeX
        const serialized = serializeBibtex(originalEntries);
        
        // Parse the serialized BibTeX back
        const reparsed = parseBibtex(serialized);
        
        // Check that all original entries are preserved
        for (const [key, originalEntry] of originalEntries) {
          const reparsedEntry = reparsed.get(key);
          
          if (!reparsedEntry) {
            throw new Error('Entry missing after round-trip: ' + key);
          }
          
          // Check basic properties
          if (reparsedEntry.type !== originalEntry.type) {
            throw new Error('Type mismatch for ' + key + ': ' + reparsedEntry.type + ' vs ' + originalEntry.type);
          }
          
          if (reparsedEntry.key !== originalEntry.key) {
            throw new Error('Key mismatch: ' + reparsedEntry.key + ' vs ' + originalEntry.key);
          }
          
          // Check all fields are preserved
          for (const [fieldName, fieldValue] of originalEntry.fields) {
            const reparsedValue = reparsedEntry.fields.get(fieldName);
            
            if (reparsedValue !== fieldValue) {
              throw new Error('Field value mismatch for ' + key + '.' + fieldName + ': "' + reparsedValue + '" vs "' + fieldValue + '"');
            }
          }
          
          // Check zotero fields
          if (originalEntry.zoteroKey !== reparsedEntry.zoteroKey) {
            throw new Error('Zotero key mismatch for ' + key + ': "' + reparsedEntry.zoteroKey + '" vs "' + originalEntry.zoteroKey + '"');
          }
          
          if (originalEntry.zoteroUri !== reparsedEntry.zoteroUri) {
            throw new Error('Zotero URI mismatch for ' + key + ': "' + reparsedEntry.zoteroUri + '" vs "' + originalEntry.zoteroUri + '"');
          }
        }
        
        return true;
      }),
      { 
        numRuns: 100,
        verbose: true
      }
    );
  }, { timeout: 10000 });
});
describe('BibTeX field reader parity', () => {
  // The regex the field reader replaced, which read braces only so deep,
  // with names and bare values as BibTeX reads them: each run of an
  // identifier's characters whole, and none that starts with a digit for a
  // name, though its value is read past, and a number's digits; with a
  // space other than ASCII's a space, as \s is
  const identifier = '[^\\s\\x00-\\x1f"#%\'(),={}]';
  const fieldRegex = new RegExp('((?<!' + identifier + ')' + identifier + '+)\\s*=\\s*(?:\\{((?:[^{}]|\\{(?:[^{}]|\\{[^}]*\\})*\\})*)\\}|"((?:\\\\.|[^"\\\\])*)"|([0-9]+|' + identifier + '+))', 'g');
  const byRegex = (body: string) => [...body.matchAll(fieldRegex)].filter(([, name]) => !/^[0-9]/.test(name)).map(([, name, braced, quoted, bare]) =>
    ({ name, value: braced ?? quoted ?? bare, braced: braced !== undefined }));
  // Its deepest braces, every one counted, as the regex counts them
  const depth = (body: string) => {
    let at = 0;
    let most = 0;
    for (const c of body) {
      if (c === '{') most = Math.max(most, ++at);
      else if (c === '}') at = Math.max(0, at - 1);
    }
    return most;
  };

  // Where it ended a quoted value otherwise than BibTeX: at a " in a group,
  // which a " at any depth of braces may be, and at none after a backslash
  // before a line end
  const quotesAsBibtex = (body: string) => {
    let at = 0;
    for (const c of body) {
      if (c === '{') at++;
      else if (c === '}') at = Math.max(0, at - 1);
      else if (c === '"' && at > 0) return false;
    }
    return !/\\[\n\r\u2028\u2029]/.test(body);
  };

  /**
   * A body of fields, and anything else, reads as the regex read it, where
   * its braces nest no deeper than the regex read them: three levels, with
   * a field's own; and where the regex ended a quoted value where BibTeX
   * does (quotesAsBibtex).
   */
  it('reads an entry body as the regex did, where its braces nest as deep as the regex read them', () => {
    const atom = fc.constantFrom('title', 'year', 'a-b', 'x1', '-', ' = ', '=', ' ', '\n', ',', '{', '}', '{a}', '{a {b}}', '"', '\\"', '\\', '\\\\',
      '\\\n', '\\{', '\\}', 'a b', '2020', '@', '%', '\u00A0', '\u2028', ':', '\u00E9');
    fc.assert(
      fc.property(fc.array(atom, { maxLength: 30 }).map(atoms => atoms.join('')), body => {
        fc.pre(depth(body) <= 3 && quotesAsBibtex(body));
        const read = readBibtexFields(body);
        const expected = byRegex(body);
        if (JSON.stringify(read) !== JSON.stringify(expected)) throw new Error(JSON.stringify(body) + ' read as ' + JSON.stringify(read) + ', not ' + JSON.stringify(expected));
        return true;
      }),
      { numRuns: 5000 }
    );
  });

  /**
   * Where each " ends the quoted value it opens, read at once for the text,
   * is where a scan from it ends it: at the next " outside the value's
   * groups that no odd run of backslashes escapes, with a } at depth 0
   * taking none off.
   */
  it('ends the value each " opens where a scan from it ends it', () => {
    const scanFrom = (text: string, open: number) => {
      let depth = 0;
      let backslashes = 0;
      for (let i = open + 1; i < text.length; i++) {
        const c = text[i];
        if (c === '"' && depth === 0 && backslashes % 2 === 0) return i;
        if (c === '{') depth++;
        else if (c === '}' && depth > 0) depth--;
        backslashes = c === '\\' ? backslashes + 1 : 0;
      }
      return -1;
    };
    const atom = fc.constantFrom('"', '"', '{', '}', '\\', 'a', ' ', '{"}', '\\"', '}}', '{{');
    fc.assert(
      fc.property(fc.array(atom, { maxLength: 40 }).map(atoms => atoms.join('')), text => {
        const ends = quotedValueEnds(text);
        for (let i = 0; i < text.length; i++) {
          const expected = text[i] === '"' ? scanFrom(text, i) : -1;
          if (ends[i] !== expected) throw new Error(JSON.stringify(text) + ' ends the " at ' + i + ' at ' + ends[i] + ', not ' + expected);
        }
        return true;
      }),
      { numRuns: 5000 }
    );
  });

  /**
   * Where an entry ends, as the tables read for all entries at once find it,
   * after one doesn't end, is where a scan from its start ends it, as the
   * parser reads each until then: for a body, at the }, or the ) of a paren
   * entry, at its level, past groups and quoted values there, and in a paren
   * entry, pairs of parens, where " is text; and for a comment, at the
   * delimiter that pairs with its opening one.
   */
  it('ends each entry in the tables where a scan from its start ends it', () => {
    const atom = fc.constantFrom('{', '}', '(', ')', '"', '"', '\\', '\\"', '\\{', 'a', ' ', '\n', '{"}', '(a)', '{a}', '"a"', '@a{k,');
    fc.assert(
      fc.property(fc.array(atom, { maxLength: 40, size: 'max' }).map(atoms => atoms.join('')), input => {
        const tables = readEntryEnds(input, false);
        for (let at = 0; at <= input.length; at++) {
          for (const closer of ['}', ')'] as const) {
            const scanned = readEntryEnds(input).body(at, closer);
            if (tables.body(at, closer) !== scanned) throw new Error(JSON.stringify(input) + ' ends the body at ' + at + ' to ' + closer + ' at ' + tables.body(at, closer) + ', not ' + scanned);
            if (input[at] !== (closer === ')' ? '(' : '{')) continue;
            const comment = readEntryEnds(input).comment(at, closer);
            if (tables.comment(at, closer) !== comment) throw new Error(JSON.stringify(input) + ' ends the comment at ' + at + ' at ' + tables.comment(at, closer) + ', not ' + comment);
          }
        }
        return true;
      }),
      { numRuns: 5000 }
    );
  });

  /**
   * All readers agree, or the editor refuses: an entry's fields, as
   * scanBibtexEntryBody reads them for Zotero link's edits, are the
   * parser's, unless it finds the entry unbalanced, which Zotero link
   * refuses to edit, or finds a comment or a concatenation in it, which it
   * refuses too; and an entry it edits is one BibTeX reads with no error,
   * with the same fields; and each field extractRawField copies for
   * mergeBibtex reads as the parser read it in the entry, with its escaped
   * braces and quotes, a backslash before a line end, and a field repeated.
   * Names and bare values are at the edges of BibTeX's identifiers, with
   * characters other than letters, at their start too, as :doi, or a digit,
   * which none starts with, or a no-break space, which BibTeX reads in one
   * and the parser as a space, with a comma between fields or not, and a
   * word between them that is no field's.
   */
  it('reads an entry\'s fields as the parser does in each reader, or the editor refuses the entry', () => {
    const content = fc.array(fc.constantFrom('a', ' ', '{', '}', '\\{', '\\}', '"', '\\"', '\\\\', '\\', '{"}', '\n', ',', '=', 'doi = ', '{x}', '%', '#'), { maxLength: 6, size: 'max' })
      .map(atoms => atoms.join(''));
    const value = fc.oneof(content.map(c => '{' + c + '}'), content.map(c => '"' + c + '"'), fc.constantFrom('2020', 'jan', 'x-y', '10.1/a', 'a:b'));
    const name = fc.constantFrom('title', 'doi', 'note', 'x-y', ':doi', 'x:doi', '1doi', 'doi:', '+', '\u00E9t\u00E9', 'a\\b', 'a@b', '\u00A0doi', 'doi\u00A0');
    const field = fc.tuple(name, value).map(([n, v]) => n + ' = ' + v);
    const separator = fc.constantFrom(',\n  ', ',\n  ', ',', '\n  ', ', x ', ',\r\n\t', ',\u00A0');
    const body = fc.array(fc.tuple(field, separator), { minLength: 1, maxLength: 4, size: 'max' })
      .map(fields => fields.map(([f, sep], k) => (k === 0 ? '' : sep) + f).join(''));
    fc.assert(
      fc.property(body, fields => {
        const result = parseBibtexWithRaw('@article{k,\n  ' + fields + '\n}');
        const entry = result.parsed.get('k');
        const raw = result.raw.get('k');
        if (!entry || !raw) return true;
        const header = /^@\w+\s*[{(]\s*[^,\s]+\s*,/.exec(raw)!;
        const parsed = readBibtexFields(raw.slice(header[0].length, -1)).map(read => [read.name.toLowerCase(), read.value]);
        const scan = scanBibtexEntryBody(raw);
        if (!scan.unbalanced && !scan.hasTopLevelComment && !scan.hasConcatenation) {
          const scanned = scan.fields.map(read => [read.name, read.value]);
          if (JSON.stringify(scanned) !== JSON.stringify(parsed)) throw new Error(JSON.stringify(raw) + ' scanned as ' + JSON.stringify(scanned) + ', parsed as ' + JSON.stringify(parsed));
          let read: Array<[string, string[]]>;
          try {
            read = readAsBibtex(raw);
          } catch (error) {
            throw new Error(JSON.stringify(raw) + ' edited, which BibTeX reads with an error: ' + (error as Error).message);
          }
          const asBibtex = read.map(([n, [part]]) => [n.toLowerCase(), /^[{"]/.test(part) ? part.slice(1, -1) : part]);
          if (JSON.stringify(asBibtex) !== JSON.stringify(parsed)) throw new Error(JSON.stringify(raw) + ' read by BibTeX as ' + JSON.stringify(asBibtex) + ', parsed as ' + JSON.stringify(parsed));
        }
        for (const [name] of parsed) {
          const rawField = extractRawField(raw, name);
          if (rawField === null) continue;
          const again = parseBibtex('@article{k,\n' + rawField.replace(/,$/, '') + '\n}').get('k')?.fields.get(name);
          if (again !== entry.fields.get(name)) throw new Error(JSON.stringify(raw) + "'s " + name + ' extracted as ' + JSON.stringify(rawField) + ' reads as ' + JSON.stringify(again) + ', not ' + JSON.stringify(entry.fields.get(name)));
        }
        return true;
      }),
      { numRuns: 5000 }
    );
  });

  /** An entry's fields as BibTeX reads them (bibtex.web's get_bib_command_or_entry_and_process):
   *  its name, and each part of its value, as written, in braces, each
   *  brace counted, an escaped one too, in quotes, to the first " in no
   *  group that no odd run of backslashes escapes, a number or a macro,
   *  with a # between each two; a comma after each but the last, which may
   *  have one too, and nothing else. Throws where BibTeX would report an
   *  error. BibTeX, and btparse, end a quoted value at the first " in no
   *  group, escaped or not; the parser reads \" as a quote in the value
   *  (quotedValueEnds), and so does this. */
  const readAsBibtex = (entry: string): Array<[string, string[]]> => {
    const header = /^@\w+\{[^,\s{}]+,/.exec(entry);
    if (!header) throw new Error('no header');
    let i = header[0].length;
    const white = () => { while (/[ \t\n\r]/.test(entry[i] ?? '')) i++; };
    const part = (): string => {
      const start = i;
      if (entry[i] === '{' || entry[i] === '"') {
        let depth = 0;
        let backslashes = 0;
        for (i++; i < entry.length; i++) {
          const escaped = backslashes % 2 === 1;
          backslashes = entry[i] === '\\' ? backslashes + 1 : 0;
          if (entry[i] === '{') depth++;
          else if (entry[i] === '}' && depth > 0) depth--;
          else if (depth === 0 && entry[start] === '{' && entry[i] === '}') return entry.slice(start, ++i);
          else if (depth === 0 && entry[start] === '"' && entry[i] === '"' && !escaped) return entry.slice(start, ++i);
        }
        throw new Error('unclosed value at ' + start);
      }
      const bare = /^(?:\d+|[^\d\x00-\x20"#%'(),={}][^\x00-\x20"#%'(),={}]*)/.exec(entry.slice(i));
      if (!bare) throw new Error('no value at ' + i);
      i += bare[0].length;
      return bare[0];
    };
    const fields: Array<[string, string[]]> = [];
    for (;;) {
      white();
      if (entry[i] === '}' && i === entry.length - 1) return fields;
      const name = /^[^\d\x00-\x20"#%'(),={}][^\x00-\x20"#%'(),={}]*/.exec(entry.slice(i));
      if (!name) throw new Error('no field name at ' + i);
      i += name[0].length;
      white();
      if (entry[i++] !== '=') throw new Error('no = at ' + (i - 1));
      white();
      const parts = [part()];
      for (white(); entry[i] === '#'; white()) {
        i++;
        white();
        parts.push(part());
      }
      fields.push([name[0], parts]);
      if (entry[i] === ',') i++;
      else if (!(entry[i] === '}' && i === entry.length - 1)) throw new Error('no comma at ' + i);
    }
  };

  /**
   * mergeBibtex copies each field the produced entry lacks from the
   * existing entry, wherever it is there, on a line of its own or after
   * another field, repeated or not, with a comma after it or not, braced,
   * quoted, a number, a macro or a concatenation of them: the entry it
   * writes is one BibTeX reads with no error, and each field copied reads
   * as BibTeX read it in the existing entry, the last of a repeated name,
   * as the parser keeps the last, each of the produced entry's as it was.
   * The existing file's @string declarations stay, as written, those
   * before the entry before it and those after it after it, with the line
   * ends between as the file has them, so BibTeX reads each macro the entry
   * uses as the existing file declared it.
   */
  it('copies each field the produced entry lacks into an entry BibTeX reads, as BibTeX read it', () => {
    const content = fc.array(fc.constantFrom('a', ' ', ',', '=', '#', '%', '{x}', '{"}', '\n', '\\&', 'doi = ', '{a {b} c}'), { maxLength: 4 })
      .map(atoms => atoms.join(''));
    const part = fc.oneof(content.map(c => '{' + c + '}'), content.map(c => '"' + c + '"'), fc.constantFrom('2020', 'jan', 'feb', 'x-y', 'a:b', 'extra', 'Other', 'none'));
    // Declarations before the entry, each after those it uses: other uses
    // extra, and jan is declared again, which the entry then reads; and
    // after it
    const declarations = fc.subarray(['@string{extra = {Custom text}}', '@string(other = "x" # Extra)', '@string{unused = {u}}', '@STRING{jan = {January}}']);
    const declarationsAfter = fc.subarray(['@string{none = {N}}', '@string(late = "l")']);
    const value = fc.array(part, { minLength: 1, maxLength: 3 }).chain(parts => fc.array(fc.constantFrom(' # ', '#', ' #\n    '), { minLength: parts.length - 1, maxLength: parts.length - 1 })
      .map(hashes => parts.map((p, k) => (k === 0 ? '' : hashes[k - 1]) + p).join('')));
    const name = fc.constantFrom('note', 'url', 'month', 'title', 'Note', 'x-y', 'year', ':note', 'x:url', 'doi:', '\u00E9t\u00E9', 'a\\b');
    const existingFields = fc.array(fc.tuple(name, value, fc.constantFrom(',\n  ', ', ', ',', ' ,\n\t')), { minLength: 1, maxLength: 5 });
    const producedNames = fc.subarray(['note', 'url', 'month', 'title', 'year']);
    fc.assert(
      fc.property(existingFields, fc.boolean(), producedNames, fc.boolean(), declarations, declarationsAfter, (fields, lastComma, produced, oneLine, declared, declaredAfter) => {
        const body = fields.map(([n, v, sep], k) => n + ' = ' + v + (k < fields.length - 1 ? sep : lastComma ? ',' : '')).join('');
        const entry = '@article{k,\n  ' + body + '\n}';
        const existing = declared.map(d => d + '\n').join('') + entry + declaredAfter.map(d => '\n' + d).join('');
        const producedEntry = oneLine
          ? '@article{k, ' + produced.map(n => n + ' = {P}').join(', ') + '}'
          : '@article{k,\n' + produced.map(n => '  ' + n + ' = {P}').join(',\n') + '\n}';
        const before = readAsBibtex(entry);
        const merged = mergeBibtex(existing, producedEntry);
        // The document changes no field of it
        if (produced.length === 0) return merged === existing;
        const at = merged.indexOf('@article{k,');
        const tail = declaredAfter.map(d => '\n' + d).join('');
        let after: Array<[string, string[]]>;
        try {
          after = readAsBibtex(merged.slice(at, merged.length - tail.length));
        } catch (error) {
          throw new Error(JSON.stringify(existing) + ' merged into ' + JSON.stringify(producedEntry) + ' as ' + JSON.stringify(merged) + ', which BibTeX reads with an error: ' + (error as Error).message);
        }
        const failure = JSON.stringify(existing) + ' merged into ' + JSON.stringify(producedEntry) + ' as ' + JSON.stringify(merged);
        const lower = (fieldName: string) => fieldName.toLowerCase();
        const kept = after.slice(0, produced.length);
        if (JSON.stringify(kept) !== JSON.stringify(produced.map(n => [n, ['{P}']]))) throw new Error(failure);
        const copied = after.slice(produced.length);
        const expected = new Map<string, [string, string[]]>();
        for (const field of before) {
          if (produced.includes(lower(field[0]))) continue;
          // The parser's order, of each name's first, and its value, the last's
          const first = expected.get(lower(field[0]));
          expected.set(lower(field[0]), first ? [field[0], field[1]] : field);
        }
        if (JSON.stringify(copied) !== JSON.stringify([...expected.values()])) throw new Error(failure + ', copied ' + JSON.stringify(copied) + ', not ' + JSON.stringify([...expected.values()]));
        // The existing file's declarations, where they were
        const declaring = declared.map(d => d + '\n').join('');
        if (merged.slice(0, at) !== declaring || !merged.endsWith(tail)) throw new Error(failure + ', not with ' + JSON.stringify(declaring) + ' before and ' + JSON.stringify(tail) + ' after');
        return true;
      }),
      { numRuns: 2000 }
    );
  });
});

describe('BibTeX read again after an edit', () => {
  const pieces = [
    '@article{k1,\n  title = {A {B} c},\n  year = 2020\n}\n', '@book(k2, title = "x {y} z", note = {a (b})\n', '% @article{no, title={x}}\n',
    '@string{jj = {Journal}}\n', '@comment{ any "thing {x} }\n', '@comment( a (b) )\n', '@preamble{"\\newcommand{\\x}{y}"}\n',
    '@article{k3,\r\n  title = {{T} -- U},\r\n  Title = {again},\r\n  author = {M{\\"u}ller, A and {Org}},\r\n  zotero-uri = {http://zotero.org/users/1/items/AAAA1111}\r\n}\r\n',
    'text a@b.org between\n', '@misc{k4}\n', '@misc{k5, note = "say \\"x\\" {"} y" # jj, url = {a_b}, crossref = {k1}}\n', '\n\n', '@article{,\n  title={nokey}}\n',
    '@inbook{k1, editor = "A and others", abstract = {Line one\n\n  two ~ $x_{1}$ \\foo{} ``q\'\' \\url{a%b}}}\n', '@misc{\u00E9\u{1F600}, title = {\u{1F600} \uD83D}}\r', '\uFEFF',
  ];
  const unended = [
    '@book{open,\n  title = {\n', '@book{open, title = "x\n', '@string{s = {\n', '@comment{\n', '@article(k6, note = {a}\n',
  ];
  const bits = ['{', '}', '"', '@', '%', '\n', ',', 'a', '=', ' ', '@book{z,', '}}', '\\', '(', ')', '#', 'title = {q},', '\r\n', '\r', '-', '~', '$', ''];
  const inserted = fc.oneof({ weight: 8, arbitrary: fc.constantFrom(...bits) }, { weight: 2, arbitrary: fc.constantFrom(...pieces) }, { weight: 1, arbitrary: fc.constantFrom(...unended) });
  const written = fc.oneof({ weight: 30, arbitrary: fc.constantFrom(...pieces) }, { weight: 1, arbitrary: fc.constantFrom(...unended) });
  // Where, as a share of the text, anywhere in it, not its ends for the most
  // part, how much is taken out there, and what goes in
  const edit = fc.record({ at: fc.noBias(fc.nat(9999)).map(n => n / 10000), out: fc.oneof(fc.constant(0), fc.nat(3), fc.nat(80)), text: inserted });
  // Several before each reading, as in one didChange, and some undone
  const steps = fc.array(fc.record({ edits: fc.array(edit, { minLength: 1, maxLength: 3 }), undo: fc.boolean() }), { minLength: 1, maxLength: 8, size: 'max' });

  /** Every field, range and flag of what was read, in order */
  const shown = ({ parsed, ranges }: Pick<ReturnType<typeof parseBibtexWithRaw>, 'parsed' | 'ranges'>) =>
    JSON.stringify([[...parsed].map(([key, entry]) => [key, entry.type, entry.key, [...entry.fields], [...entry.texFields!], [...entry.writtenFields!], entry.zoteroKey, entry.zoteroUri]), ranges]);

  /**
   * After any edits, one after another, to text of entries, declarations,
   * comments and text that doesn't end, the entries and where they are, read
   * on from the last reading, are those a reading of the whole text finds.
   */
  it('reads what a reading of the whole text does, after any edits', () => {
    let kept = 0;
    fc.assert(
      fc.property(fc.array(written, { maxLength: 14, size: 'max' }), steps, (start, changes) => {
        let text = start.join('');
        let last = rereadBibtex(text);
        for (const { edits, undo } of changes) {
          const before = text;
          for (const { at, out, text: put } of edits) {
            const from = Math.floor(at * text.length);
            text = text.slice(0, from) + put + text.slice(from + out);
          }
          for (const next of undo ? [text, before] : [text]) {
            const read = rereadBibtex(next, last);
            const whole = parseBibtexWithRaw(next);
            if (shown(read) !== shown(whole)) throw new Error(JSON.stringify([last.text, next]) + ' read as ' + shown(read) + ', not ' + shown(whole));
            const had = new Set(last.parsed.values());
            for (const entry of read.parsed.values()) if (had.has(entry)) kept++;
            last = read;
          }
          text = last.text;
        }
        return true;
      }),
      { numRuns: 1500 }
    );
    // Not by reading it all each time
    expect(kept).toBeGreaterThan(1000);
  }, 60000);
});

describe('BibTeX merge into entries with no fields', () => {
  /**
   * An existing entry's field merges into a produced entry of the same key
   * with no fields, whatever its key, as one ending in a ( or a {, which
   * isn't the entry's opener, with a comma after its key or not, and reads
   * back, with no comma after another, and a second merge changes nothing.
   */
  it('merges a field into an entry with no fields, whatever its key', () => {
    const keyChar = fc.constantFrom('a', 'Z', '0', '_', ':', '.', '-', "'", 'é', '\\', ';', ']', '[', '}', ')', '(', '{', '"', '#', '%', '=', '`');
    const key = fc.array(keyChar, { minLength: 1, maxLength: 6 }).map(chars => chars.join(''));
    fc.assert(
      fc.property(key, fc.boolean(), fc.constantFrom('', ' ', ',', ' , '), (written, paren, space) => {
        const [open, close] = paren ? ['(', ')'] : ['{', '}'];
        const produced = '@article' + open + written + space + close;
        for (const { key: read } of parseBibtexWithRaw(produced).ranges) {
          const existing = '@article' + open + read + ', doi = {10.1/a}' + close;
          if (!parseBibtex(existing).has(read)) continue;
          const merged = mergeBibtex(existing, produced);
          if (parseBibtex(merged).get(read)?.fields.get('doi') !== '10.1/a' || /,\s*,/.test(merged)) throw new Error(JSON.stringify(produced) + ' merged as ' + JSON.stringify(merged));
          if (mergeBibtex(existing, merged) !== merged) throw new Error(JSON.stringify(merged) + ' merged again otherwise');
        }
        return true;
      }),
      { numRuns: 3000 }
    );
  });
});

describe('BibTeX entry types and repeated fields', () => {
  /**
   * An entry's header is read where bibtex.web reads one: from each @, white
   * space, the type, which scan_identifier reads, a run of characters none of
   * which id_class makes illegal (the controls, the space and "#%'(),={})
   * that doesn't start with a digit, white space, and a { or (. Where that
   * fails, BibTeX reads on for the next @ from where it failed: where the type
   * should start, or the character after it that is none of these. The
   * parser reads a space other than ASCII's, as a no-break space, as white
   * space, which BibTeX doesn't (see BIBTEX_IDENTIFIER_CHAR), so this does
   * too. With no { or ( in the type, as the entry's { is the only one, and no
   * %, which the parser reads a comment after.
   */
  it('reads an entry where bibtex.web reads its header, and not where it does not', () => {
    const illegal = new Set(['"', '#', '%', "'", '(', ')', ',', '=', '{', '}']);
    const isWhite = (c: string | undefined) => c !== undefined && /\s/.test(c);
    const isIdentifierChar = (c: string) => c.charCodeAt(0) > 31 && !isWhite(c) && !illegal.has(c);
    const bibtexReadsHeader = (text: string) => {
      let p = 0;
      for (;;) {
        const at = text.indexOf('@', p);
        if (at === -1) return false;
        p = at + 1;
        while (isWhite(text[p])) p++;
        const typeStart = p;
        if (p < text.length && !/[0-9]/.test(text[p])) {
          while (p < text.length && isIdentifierChar(text[p])) p++;
        }
        if (p === typeStart) continue;
        while (isWhite(text[p])) p++;
        if (text[p] === '{' || text[p] === '(') return true;
      }
    };
    const char = fc.constantFrom('a', 'Z', '1', '-', ':', '.', '_', '+', '@', '!', '\u00E9', '\u00A0', ' ', '\t', '\n', '"', '#', "'", ')', ',', '=', '}', '\u0001');
    fc.assert(
      fc.property(fc.array(char, { maxLength: 8 }).map(chars => chars.join('')), type => {
        const text = '@' + type + '{k, title = {A}}';
        const header = bibtexReadsHeader(text);
        if (parseBibtex(text).has('k') !== header) throw new Error(JSON.stringify(type) + (header ? ' read no entry' : ' read an entry'));
        return true;
      }),
      { numRuns: 5000 }
    );
  });

  /**
   * An entry that gives a field more than once, in any case, reads the last
   * of each, as biber does, and reports the names given more than once, in
   * lower case, in the order of each one's second.
   */
  it('reads the last of a repeated field and reports the names given more than once', () => {
    const field = fc.record({
      name: fc.constantFrom('title', 'Title', 'TITLE', 'year', 'Year', 'note', 'a-b'),
      value: fc.constantFrom('A', 'B', '1', 'x y'),
    });
    fc.assert(
      fc.property(fc.array(field, { minLength: 1, maxLength: 8 }), fields => {
        const text = '@misc{k, ' + fields.map(f => f.name + ' = {' + f.value + '}').join(', ') + '}';
        const { parsed, ranges } = parseBibtexWithRaw(text);
        const last = new Map<string, string>();
        const seen = new Set<string>();
        const repeated: string[] = [];
        for (const f of fields) {
          const name = f.name.toLowerCase();
          if (seen.has(name) && !repeated.includes(name)) repeated.push(name);
          seen.add(name);
          last.set(name, f.value);
        }
        const entry = parsed.get('k');
        if (!entry) throw new Error(text + ' read no entry');
        for (const [name, value] of last) {
          if (entry.fields.get(name) !== value) throw new Error(text + ' read ' + name + ' as ' + entry.fields.get(name) + ', not ' + value);
        }
        const reported = ranges[0].repeatedFields;
        if (JSON.stringify(reported) !== JSON.stringify(repeated.length > 0 ? repeated : undefined)) {
          throw new Error(text + ' reported ' + JSON.stringify(reported) + ', not ' + JSON.stringify(repeated));
        }
        return true;
      }),
      { numRuns: 2000 }
    );
  });
});

describe('BibTeX merge into a file someone edits', () => {
  /** What the app reads of an entry */
  const shown = (entry: BibtexEntry) => ({ type: entry.type, fields: Object.fromEntries([...entry.fields].sort()), tex: Object.fromEntries([...entry.texFields!].sort()) });

  /** What an entry says: each value as written, but for its delimiters and
   *  runs of white space, or a macro's name or a concatenation as such */
  const said = (raw: string) => new Map(readAsFields(raw).map(({ name, value, written }) => [name.toLowerCase(),
    !/^[{"0-9]/.test(written) || written.includes('jan # ') ? 'as is ' + written
      : (name.toLowerCase() === 'doi' ? value.replace(/\r\n?/g, '\n') : name.toLowerCase() === 'note' ? value.replace(/\r\n?/g, '\n').replace(/ +/g, ' ') : value.replace(/\s+/g, ' ')).trim()]));
  const readAsFields = (raw: string) => {
    const body = raw.slice(raw.indexOf(',') + 1, -1);
    return readBibtexFields(body).map(field => ({ ...field, written: extractRawField(raw, field.name)!.trim().replace(/^[^=]*= /, '').slice(0, -1) }));
  };

  /**
   * A file of entries, repeated keys among them, declarations, comments and
   * notes, written any way, merged with what a document has: each entry the
   * parser reads has the document's fields, and its own that the document
   * lacks; one the document says nothing new of, and all the text outside
   * the others, is as it was, byte for byte, but for a line at its end where
   * the last entry changed; the entries the file lacked
   * follow its text, whole; and merging again changes nothing. A file with
   * an entry that has no end keeps all of its text.
   */
  it('changes only the entries the document does, and adds those it lacks', () => {
    const key = fc.constantFrom('a', 'b', 'B', 'c:1', 'd');
    const name = fc.constantFrom('title', 'Title', 'author', 'note', 'YEAR', 'doi', 'pubstate');
    const text = fc.constantFrom('A Title', 'Caf\\\'e \\& {B}', 'Café \\& {B}', 'x@y.org', '2020', 'a  b', '{A Title}', 'a (b', '% c', 'two\nlines');
    const value = fc.oneof({ weight: 5, arbitrary: text.map(t => '{' + t + '}') }, { weight: 2, arbitrary: text.map(t => '"' + t + '"') }, { weight: 1, arbitrary: fc.constantFrom('jan', '2020', 'jan # "x"') });
    const space = fc.constantFrom('', ' ', '\n', '\n\t', '  ');
    const entry = fc.record({ type: fc.constantFrom('article', 'ARTICLE', 'book'), key, fields: fc.array(fc.tuple(name, value, space), { maxLength: 4 }), paren: fc.boolean(), last: fc.constantFrom('', ',', ',\n', '\n') })
      .map(e => '@' + e.type + (e.paren ? '(' : '{') + e.key + ',' + e.fields.map(([n, v, sp]) => sp + n + sp + '=' + sp + v).join(',') + e.last + (e.paren ? ')' : '}'));
    const between = fc.constantFrom('\n', '\n\n', ' ', '', '% note\n', '\n% mail me@home.org\n', '\n% @book{a, title = {Old}}\n', '\n@comment{mine @book{d, note = {x}} "}\n', '\n@string{jan = "J"}\n', '\n@preamble{"@"}\n',
      '\nnotes, 50 {%} of them\n', '\n@comment\n', '\n{"x"}\n', '\n% @book{\n', '\n% @misc(k, n = "a)\n', '\n% me @\n', '\t \n', '\n@book{open, note = {\n', '\n@misc(open, note = "\n');
    const file = fc.tuple(fc.constantFrom('', '\uFEFF'), fc.array(fc.tuple(between, entry), { maxLength: 6 }), between, fc.constantFrom('\n', '\r\n', '\r'))
      .map(([mark, parts, end, eol]) => (mark + parts.flat().join('') + end).replace(/\n/g, eol));
    let changed = 0, addedTo = 0, kept = 0, open = 0;
    fc.assert(
      fc.property(file, fc.array(entry, { maxLength: 4 }), (existing, entries) => {
        const produced = entries.join('\n\n');
        const before = parseBibtexWithRaw(existing), given = parseBibtexWithRaw(produced);
        if (!existing.trim()) return true;
        const merged = mergeBibtex(existing, produced);
        const after = parseBibtexWithRaw(merged);
        const fail = (why: string) => { throw new Error(JSON.stringify(existing) + ' with ' + JSON.stringify(produced) + ' is ' + JSON.stringify(merged) + ': ' + why); };
        if (!before.rangesTrusted) {
          open++;
          let k = 0;
          while (k < existing.length && merged[k] === existing[k]) k++;
          if (!merged.endsWith(existing.slice(k))) fail('text of a file with an open entry changed');
          if ([...given.raw.keys()].some(readKey => !after.raw.has(readKey))) fail('an entry it lacked is not added');
          return true;
        }

        /** Whether the file's entry says all the document's does */
        const says = (readKey: string) => {
          if (!before.raw.has(readKey) || !given.raw.has(readKey)) return false;
          const own = said(before.raw.get(readKey)!);
          return before.parsed.get(readKey)!.type === given.parsed.get(readKey)!.type && [...said(given.raw.get(readKey)!)].every(([field, value]) => own.get(field) === value);
        };

        for (const readKey of new Set([...before.parsed.keys(), ...given.parsed.keys()])) {
          const own = before.parsed.get(readKey), theirs = says(readKey) ? undefined : given.parsed.get(readKey);
          const expected = own && theirs ? { ...theirs, fields: new Map([...own.fields, ...theirs.fields]), texFields: new Map([...own.texFields!, ...theirs.texFields!]) } : (theirs ?? own)!;
          const read = after.parsed.get(readKey);
          if (!read || JSON.stringify(shown(read)) !== JSON.stringify(shown(expected))) fail(readKey + ' reads otherwise');
        }
        if (after.parsed.size !== new Set([...before.parsed.keys(), ...given.parsed.keys()]).size) fail('another entry');

        // The text from the file's start: each entry as it was, or the last of its key as it reads now
        const lasts = new Map(before.ranges.map(range => [range.key, range]));
        let expected = '', at = 0;
        for (const range of before.ranges) {
          expected += existing.slice(at, range.start);
          at = range.end;
          const written = existing.slice(range.start, range.end);
          const theirs = lasts.get(range.key) === range ? given.raw.get(range.key) : undefined;
          const same = theirs === undefined || says(range.key);
          if (!same) changed++;
          else if (theirs !== undefined) kept++;
          expected += same ? written : after.raw.get(range.key)!;
        }
        const rest = existing.slice(at);
        const added = [...given.raw].filter(([readKey]) => !before.raw.has(readKey)).map(([, raw]) => raw);
        if (added.length === 0 ? !merged.startsWith(expected + rest) || !/^(?:\r\n?|\n){0,2}$/.test(merged.slice((expected + rest).length)) : !merged.startsWith(expected)) fail('text outside its entries changed');
        if (added.length > 0) {
          addedTo++;
          // What was put into the text after the last entry, at one place
          const tail = merged.slice(expected.length);
          const from = tail.indexOf(added[0]), to = tail.indexOf(added[added.length - 1], from) + added[added.length - 1].length;
          const [head, foot] = [tail.slice(0, from), tail.slice(to)];
          const white = /^\s*$/;
          const fits = Array.from({ length: rest.length + 1 }, (_, k) => k).some(k => head.startsWith(rest.slice(0, k)) && white.test(head.slice(k))
            && (foot.endsWith(rest.slice(k)) && white.test(foot.slice(0, foot.length - (rest.length - k))) || foot.startsWith(rest.slice(k)) && white.test(foot.slice(rest.length - k))));
          if (!fits) fail('text after its last entry changed');
        }
        if (mergeBibtex(merged, produced) !== merged) fail('merged again otherwise');
        return true;
      }),
      { numRuns: 5000 }
    );
    // Of each kind, many
    expect(Math.min(changed, addedTo, kept, open)).toBeGreaterThan(100);
  }, 60000);

  /**
   * With @string declarations in both files, which declare the same names,
   * again and by each other, and use some neither declares: each entry's
   * value, as BibTeX reads it, is the document's where it's new or written
   * otherwise there, and as it was where it isn't, as each preamble's is.
   */
  it('changes the value of no macro in any entry', () => {
    const name = fc.constantFrom('p', 'q', 'r', 'Q', 'jan');
    const value = fc.array(fc.oneof(name, fc.constantFrom('"x"', '{y}', '"x "', '2020')), { minLength: 1, maxLength: 3 }).map(parts => parts.join(' # '));
    const file = fc.array(fc.oneof(
      fc.tuple(name, value).map(([n, v]) => '@string{' + n + ' = ' + v + '}\n'),
      fc.tuple(fc.constantFrom('a', 'b', 'c', 'd'), value).map(([k, v]) => '@misc{' + k + ', note = ' + v + '}\n'),
      value.map(v => '@preamble{' + v + '}\n'),
    ), { maxLength: 7 }).map(lines => lines.join(''));
    /** Each entry's value, the last of its key, with a name none declared as <name>, and as it's written, and the preambles' */
    const read = (text: string) => {
      const macros = new Map<string, string>(), entries = new Map<string, { value: string; written: string }>(), preambles: string[] = [];
      for (const [, macro, declared, key, note, preamble] of text.matchAll(/@string\{(\w+) = ([^@]*)\}\s*|@misc\{(\w+), note = ([^@]*)\}\s*|@preamble\{([^@]*)\}\s*/g)) {
        const value = (declared ?? note ?? preamble).split(' # ').map(part => /^["{]/.test(part) ? part.slice(1, -1) : /^\d/.test(part) ? part : macros.get(part.toLowerCase()) ?? '<' + part.toLowerCase() + '>').join('');
        if (macro) macros.set(macro.toLowerCase(), value);
        else if (key) entries.set(key, { value: value.trim(), written: note });
        else preambles.push(value);
      }
      return { entries, macros, preambles };
    };
    let brought = 0, writtenOut = 0;
    fc.assert(
      fc.property(file, file, (existing, produced) => {
        if (!existing || !produced) return true;
        const merged = mergeBibtex(existing, produced);
        const [before, given, after] = [existing, produced, merged].map(read);
        let left = false;
        for (const key of new Set([...before.entries.keys(), ...given.entries.keys()])) {
          const own = before.entries.get(key), theirs = given.entries.get(key);
          const expected = !theirs || own?.written === theirs.written ? own! : theirs;
          // A name the document leaves to the style, and the file declares
          if (expected === theirs && [...before.macros.keys()].some(macro => theirs.value.includes('<' + macro + '>'))) {
            left = true;
            continue;
          }
          if (after.entries.get(key)?.value !== expected.value) throw new Error(JSON.stringify([existing, produced, merged]) + ': ' + key + ' is ' + after.entries.get(key)?.value + ', not ' + expected.value);
          if (expected === theirs && after.entries.get(key)!.written !== theirs.written) writtenOut++;
        }
        if (after.preambles.join('\n') !== before.preambles.join('\n')) throw new Error(JSON.stringify([existing, produced, merged]) + ' changed a preamble');
        if (merged.split('@string').length > existing.split('@string').length) brought++;
        if (!left && mergeBibtex(merged, produced) !== merged) throw new Error(JSON.stringify([existing, produced, merged]) + ' merged again otherwise');
        return true;
      }),
      { numRuns: 5000 }
    );
    expect(Math.min(brought, writtenOut)).toBeGreaterThan(50);
  });
});
