// -----------------------------------------------------------
// Whether a Word file's values are out of date: each value's field holds
// the shortcode and the text export showed (see valueFieldXml in
// md-to-docx.ts), which this compares with what the values files give
// now, so a .docx sent before the analysis was rerun is caught, on import
// and with the CLI's --check.
// -----------------------------------------------------------

import { DEFAULT_ZIP_BUDGET, loadZipWithinBudget } from './zip-budget';
import { valueSpanAt } from './inline-syntax';
import { readValues, resolveValue, usesVar, valueFieldPayload, type ValueFieldPayload, type ValueSet } from './values';
import type { EmbedResolver } from './embed-preprocess';

/** The parts of a .docx that hold text with fields */
const STORY = /^word\/(?:document|footnotes|endnotes|header\d*|footer\d*)\.xml$/;

/** XML's five entities and character references as text */
function xmlText(xml: string): string {
  return xml.replace(/&(?:lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-fA-F]+));/g, (entity, decimal?: string, hex?: string) => {
    if (decimal) return String.fromCodePoint(Number(decimal));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return ({ '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' } as Record<string, string>)[entity];
  });
}

/** The values' fields of a .docx, in its order: each one's shortcode and
 *  the text export showed, its instruction's runs joined, as Word may split
 *  it. Deleted ones too, which still hold what was shown. */
export async function valueFieldsOfDocx(docx: Uint8Array): Promise<ValueFieldPayload[]> {
  // Within the budget import reads a .docx in, as a small file can hold a
  // very large part. Its pictures aren't read
  const zip = await loadZipWithinBudget(docx, DEFAULT_ZIP_BUDGET, { binaryWhenRead: true });
  const fields: ValueFieldPayload[] = [];
  for (const name of Object.keys(zip.files).filter(file => STORY.test(file)).sort()) {
    const xml = await zip.file(name)!.async('string');
    // Its instruction runs, up to its separator, or its end where a field
    // with no result has none, never into the next field, or the attribute
    // of a field Word saved as one element
    for (const field of xml.matchAll(/<w:fldChar\b[^>]*w:fldCharType=["']begin["'][^>]*>([\s\S]*?)<w:fldChar\b[^>]*w:fldCharType=["'](?:separate|end)["']|<w:fldSimple\b[^>]*?\sw:instr\s*=\s*(["'])([\s\S]*?)\2/g)) {
      const instruction = field[3] !== undefined ? xmlText(field[3]) : [...field[1].matchAll(/<w:(?:instrText|delInstrText)\b[^>]*>([^<]*)<\/w:(?:instrText|delInstrText)>/g)].map(m => xmlText(m[1])).join('');
      const payload = valueFieldPayload(instruction);
      if (payload) fields.push(payload);
    }
  }
  return fields;
}

/** A value whose Word text isn't what its files give now: its shortcode,
 *  what Word shows, and what it would show, or undefined where no file
 *  gives it now */
export interface StaleValue { src: string; shown: string; now?: string }

/** The values of `fields` that `set` gives other text now, each once */
export function staleValues(fields: readonly ValueFieldPayload[], set: ValueSet): StaleValue[] {
  const stale: StaleValue[] = [];
  const seen = new Set<string>();
  for (const { src, shown } of fields) {
    const span = valueSpanAt(src, 0);
    if (!span || span.end !== src.length || seen.has(src + '\0' + shown)) continue;
    seen.add(src + '\0' + shown);
    const { text } = resolveValue(set, span.key, span.options, span.shortcode);
    // Not one that showed its shortcode then and shows it now
    if (text !== shown && !(text === undefined && shown === src)) stale.push({ src, shown, now: text });
  }
  return stale;
}

/** The warning, if any, that the values of `docx`, the Word file `name`,
 *  differ from what the files `markdown`, at `mdPath`, lists give now,
 *  read with `resolver`, as import gives it */
export async function staleWarningFor(docx: Uint8Array, markdown: string, mdPath: string, resolver: EmbedResolver, name: string): Promise<string | undefined> {
  return (await checkDocxValues(docx, markdown, mdPath, resolver, name)).warning;
}

/** Whether the values of `docx` match what the files give now (see
 *  staleWarningFor): a warning if not, or where a values file can't be
 *  read from `mdPath`, as a copy imported elsewhere, which says so in
 *  place of blaming the analysis, and how many values it has */
export async function checkDocxValues(docx: Uint8Array, markdown: string, mdPath: string, resolver: EmbedResolver, name: string): Promise<{ warning?: string; checked: number; stale?: StaleValue[] }> {
  const fields = await valueFieldsOfDocx(docx);
  if (!fields.length) return { checked: 0 };
  // The .docx's own var fields too, as from a section the Markdown includes
  const set = readValues(markdown, mdPath, resolver, usesVar(markdown) || fields.some(field => usesVar(field.src)));
  if (set.unread.length) {
    return { checked: fields.length, warning: 'The values in ' + name + ' weren\'t checked against the values files, as ' + set.unread.join(', ') + ' can\'t be read from ' + mdPath + '.' + set.waits.map(wait => ' ' + wait.message).join('') };
  }
  const stale = staleValues(fields, set);
  return { checked: fields.length, warning: staleValuesWarning(stale, name), ...(stale.length ? { stale } : {}) };
}

/** A warning listing `stale`, values in the Word file `name`, up to ten */
export function staleValuesWarning(stale: readonly StaleValue[], name: string): string | undefined {
  if (!stale.length) return undefined;
  const listed = stale.slice(0, 10).map(({ src, shown, now }) => src + ' shows ' + shown + (now === undefined ? ', and no file gives it now' : ', and the files give ' + now + ' now'));
  const more = stale.length > 10 ? '; and ' + (stale.length - 10) + ' more' : '';
  return (stale.length === 1 ? '1 value in ' + name + ' differs' : stale.length + ' values in ' + name + ' differ') + ' from what the values files give now, so it was exported before the analysis changed: ' + listed.join('; ') + more + '.';
}
