import JSZip from 'jszip';
import * as zlib from 'zlib';
import { stopInflating, useNativeDeflate } from './native-deflate';
import { releaseBytes } from './release-bytes';

/** How many bytes an archive's parts may inflate to: `total` for all of
 *  them, and `text` for all of those read as text (see readAsText), which
 *  are decoded and parsed whole after, at about a hundred times their size
 *  in memory; and `ratio`, how many times their compressed size those may
 *  inflate to in all once they pass `ratioFrom` bytes */
export interface ZipBudget {
  total: number;
  text: number;
  ratio: number;
  ratioFrom: number;
}

/** A Word document's XML compresses about 10 to 1, and export's own of a
 *  table of 20,000 rows of one digit 80 to 1; a part of repeated empty
 *  elements a thousand to one. Export of a 4.9 MB manuscript writes 18 MB
 *  of document.xml */
export const DEFAULT_ZIP_BUDGET: ZipBudget = { total: 1024 * 1024 * 1024, text: 64 * 1024 * 1024, ratio: 200, ratioFrom: 8 * 1024 * 1024 };

/** The most bytes of a .docx read: one larger holds parts past the
 *  budget's total, which loadZipWithinBudget refuses, and is refused
 *  before it is read whole */
export const MAX_DOCX_BYTES = DEFAULT_ZIP_BUDGET.total;

/** Whether a part may be read as text: all but a picture, an embedded
 *  file, a font or other binary part, by its extension, wherever it is, as
 *  an SVG under word/media/ is read as text (see readDiagrams in
 *  converter.ts). A reader of XML reads no other part, though a
 *  relationship names it, as XML after any bytes parses, so that each part
 *  it reads counts toward `text` */
export const readsAsText = (name: string) => !/\.(?:png|jpe?g|gif|bmp|tiff?|webp|ico|emf|wmf|emz|wmz|wdp|jxr|heic|pdf|xlsx|xlsm|xlsb|xls|docx|docm|doc|dotx|pptx|pptm|ppt|bin|odttf|ttf|otf|fntdata|mp3|mp4|m4a|wav|avi|mov|wmv)$/i.test(name);

interface InternalStream {
  on(event: 'data', listener: (chunk: Uint8Array) => void): InternalStream;
  on(event: 'error', listener: (e: Error) => void): InternalStream;
  on(event: 'end', listener: () => void): InternalStream;
  resume(): InternalStream;
  pause(): InternalStream;
}

const tooLarge = (file: JSZip.JSZipObject) => new Error('"' + file.name + '" is too large once decompressed');

/** Inflates `file` and drops what it gets, rejecting as soon as it passes
 *  `limit` bytes; resolves with how many it got. It gets at most 64 MB at a
 *  time, whatever size the archive declares (see native-deflate.ts) */
function inflatedSize(file: JSZip.JSZipObject, limit: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let size = 0, done = false;
    const stream = (file as unknown as { internalStream(type: 'uint8array'): InternalStream }).internalStream('uint8array');
    stream
      .on('data', chunk => {
        if (done) return;
        size += chunk.length;
        if (size > limit) {
          done = true;
          stream.pause();
          stopInflating();
          reject(tooLarge(file));
        }
      })
      .on('error', e => { if (!done) { done = true; reject(e); } })
      .on('end', () => { if (!done) { done = true; resolve(size); } })
      .resume();
  });
}

/** Has `file.async` run `count` before its first read, and each read wait
 *  for it, or reject where it does */
function countWhenRead(file: JSZip.JSZipObject, count: () => Promise<void>): void {
  const read = file.async.bind(file);
  let counted: Promise<void> | undefined;
  file.async = async (type, onUpdate) => {
    await (counted ??= count());
    return read(type, onUpdate);
  };
}

/** The most parts an archive loadZipWithinBudget loads may have. JSZip
 *  keeps an object for each, empty or not, which no inflation budget
 *  counts: a 90 MB archive of a million empty parts took 3.4 GB to load.
 *  A Word document has tens of parts, or thousands with its pictures */
export const MAX_ZIP_ENTRIES = 50_000;

/** Whether `data` holds more than `max` central directory headers'
 *  signatures, PK\x01\x02, anywhere: JSZip reads each entry from one,
 *  for as long as they follow each other, whatever count the archive
 *  declares, so their number bounds the entries it reads */
function centralHeadersPast(data: Uint8Array, max: number): boolean {
  let found = 0;
  for (let at = data.indexOf(0x50); at !== -1 && at + 3 < data.length; at = data.indexOf(0x50, at + 1)) {
    if (data[at + 1] === 0x4b && data[at + 2] === 0x01 && data[at + 3] === 0x02 && ++found > max) return true;
  }
  return false;
}

/**
 * Loads a .docx the user opens (to convert it, or as an export template),
 * first inflating each part and dropping the bytes, to reject one that a
 * few kilobytes would inflate to gigabytes and exhaust the extension host's
 * memory once read whole. The sizes an archive declares can lie, so this
 * counts the bytes inflation gives. Reads after this inflate the same bytes
 * again, so they stay within the budget.
 *
 * With `binaryWhenRead`, a part not read as text (see readsAsText), as a
 * picture, is inflated and counted so when its `async` first reads it, which
 * rejects past the budget, and not at all where nothing does. For a caller
 * that reads few of them or none, by `async` alone.
 */
export async function loadZipWithinBudget(data: Uint8Array, budget: ZipBudget = DEFAULT_ZIP_BUDGET, { binaryWhenRead = false } = {}): Promise<JSZip> {
  if (centralHeadersPast(data, MAX_ZIP_ENTRIES)) {
    throw new Error('The document has more than ' + MAX_ZIP_ENTRIES + ' parts');
  }
  useNativeDeflate();
  const zip = await JSZip.loadAsync(data);
  let left = budget.total, textLeft = budget.text, text = 0, compressed = 0;
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue;
    if (!readsAsText(file.name)) {
      const count = async () => {
        const size = await inflatedSize(file, left);
        // Others may have been counted in the meantime
        left -= size;
        if (left < 0) throw tooLarge(file);
      };
      if (binaryWhenRead) countWhenRead(file, count);
      else await count();
      continue;
    }
    const size = await inflatedSize(file, Math.min(left, textLeft));
    left -= size;
    textLeft -= size;
    text += size;
    // The size JSZip read the part's data at, which is within the file's
    compressed += (file as unknown as { _data?: { compressedSize?: number } })._data?.compressedSize ?? 0;
  }
  if (text > budget.ratioFrom && text > compressed * budget.ratio) {
    throw new Error('The document\'s XML is too large once decompressed, ' + Math.round(text / Math.max(compressed, 1)) + ' times its compressed size');
  }
  return zip;
}

/**
 * Throws unless the parts of the zip archive `data` inflate to at most
 * `limit` bytes in all, synchronously, so that a document is charged what
 * a workbook it embeds holds before any of it is read (see readWorkbook in
 * xlsx-parser.ts). This walks the archive by the last
 * end-of-central-directory record, each of its central directory entries
 * (several of which can name the same data), and the local header each one
 * points to. Each part counts the larger of the size its headers declare
 * and the bytes inflation gives. An archive this can't walk is rejected.
 * Returns the bytes it counted, its stored parts' among them.
 */
export function checkZipWithinBudgetSync(data: Uint8Array, limit: number): number {
  let left = limit;
  // A failure carries the bytes counted up to it, as they were inflated
  const fail = (why: string): never => { throw Object.assign(new Error('The workbook is ' + why), { counted: limit - left }); };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (at: number) => { if (at < 0 || at + 2 > data.length) fail('not a readable archive'); return view.getUint16(at, true); };
  const u32 = (at: number) => { if (at < 0 || at + 4 > data.length) fail('not a readable archive'); return view.getUint32(at, true); };
  // The ZIP64 sizes in the extra field at [start, end)
  const zip64 = (start: number, end: number): { usz: number; csz: number } | undefined => {
    let found: { usz: number; csz: number } | undefined;
    for (let at = start; at <= end - 4;) {
      const type = u16(at), size = u16(at + 2);
      if (type === 0x0001) {
        // A size the field is too short for reads as NaN, so the header's
        // size stands
        const word = (k: number) => at + 4 + k + 4 <= end ? view.getUint32(at + 4 + k, true) : NaN;
        found = { usz: word(4) * 2 ** 32 + word(0), csz: word(12) * 2 ** 32 + word(8) };
      }
      at += 4 + size;
    }
    return found;
  };

  let eocd = data.length - 4;
  while (eocd >= 0 && !(data[eocd] === 0x50 && data[eocd + 1] === 0x4b && data[eocd + 2] === 0x05 && data[eocd + 3] === 0x06)) --eocd;
  if (eocd < 0) fail('not a readable archive');
  const count = u16(eocd + 8);
  let entry = u32(eocd + 16);
  for (let k = 0; k < count; k++) {
    const nameLength = u16(entry + 28), extraLength = u16(entry + 30), commentLength = u16(entry + 32);
    const local = u32(entry + 42);
    const centralZip64 = zip64(entry + 46 + nameLength, entry + 46 + nameLength + extraLength);
    entry += 46 + nameLength + extraLength + commentLength;

    const method = u16(local + 8);
    let usz = u32(local + 22);
    let csz = u32(local + 18);
    const localNameLength = u16(local + 26), localExtraLength = u16(local + 28);
    const dataStart = local + 30 + localNameLength + localExtraLength;
    if (localExtraLength) {
      const localZip64 = zip64(local + 30 + localNameLength, dataStart);
      if (localZip64?.usz) usz = localZip64.usz;
      if (centralZip64?.usz) usz = centralZip64.usz;
      if (localZip64?.csz) csz = localZip64.csz;
      if (centralZip64?.csz) csz = centralZip64.csz;
    }
    // Stored data is no larger than the file, but is read as the rest is,
    // so it counts toward the limit too, at the larger of its sizes; the
    // reader rejects other methods
    if (method !== 8) {
      const size = Math.min(Math.max(usz, csz || 0), data.length);
      if (size > left) fail('too large once decompressed');
      left -= size;
      continue;
    }
    if (usz > left) fail('too large once decompressed');
    let inflated = 0;
    try {
      // Into one array of the size declared and a byte, as zlib ends where one
      // isn't filled, and joins two. That size is within what's left, and is
      // charged to it below, so false ones take no more than the limit in all
      const part = zlib.inflateRawSync(data.subarray(Math.min(dataStart, data.length)), { chunkSize: Math.max(16384, usz + 1), maxOutputLength: left + 1 });
      inflated = part.length;
      releaseBytes(part);
    } catch (e) {
      // As much as was left, as how much it inflated before failing is unknown
      left = 0;
      fail(e instanceof RangeError ? 'too large once decompressed' : 'not a readable archive');
    }
    if (inflated > left) fail('too large once decompressed');
    left -= Math.max(usz, inflated);
  }
  return limit - left;
}
