import JSZip from 'jszip';
import * as zlib from 'zlib';

/** How many bytes an archive's parts may inflate to: `total` for all of
 *  them, `part` for each one outside word/media/ (XML, which is decoded and
 *  parsed whole after) */
export interface ZipBudget {
  total: number;
  part: number;
}

export const DEFAULT_ZIP_BUDGET: ZipBudget = { total: 1024 * 1024 * 1024, part: 256 * 1024 * 1024 };

interface InternalStream {
  on(event: 'data', listener: (chunk: Uint8Array) => void): InternalStream;
  on(event: 'error', listener: (e: Error) => void): InternalStream;
  on(event: 'end', listener: () => void): InternalStream;
  resume(): InternalStream;
  pause(): InternalStream;
}

/** Inflates `file` and drops what it gets, rejecting as soon as it passes
 *  `limit` bytes; resolves with how many it got */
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
          reject(new Error('"' + file.name + '" is too large once decompressed'));
        }
      })
      .on('error', e => { if (!done) { done = true; reject(e); } })
      .on('end', () => { if (!done) { done = true; resolve(size); } })
      .resume();
  });
}

/**
 * Loads a .docx the user opens (to convert it, or as an export template),
 * first inflating each part and dropping the bytes, to reject one that a
 * few kilobytes would inflate to gigabytes and exhaust the extension host's
 * memory once read whole. The sizes an archive declares can lie, so this
 * counts the bytes inflation gives. Reads after this inflate the same bytes
 * again, so they stay within the budget.
 */
export async function loadZipWithinBudget(data: Uint8Array, budget: ZipBudget = DEFAULT_ZIP_BUDGET): Promise<JSZip> {
  const zip = await JSZip.loadAsync(data);
  let left = budget.total;
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue;
    const limit = file.name.startsWith('word/media/') ? left : Math.min(left, budget.part);
    const size = await inflatedSize(file, limit);
    left -= size;
  }
  return zip;
}

/**
 * Throws unless the parts of the zip archive `data` inflate to at most
 * `limit` bytes in all, synchronously, for a reader that inflates a whole
 * archive itself with no limit: SheetJS's XLSX.read, which the preview runs
 * on an embedded workbook with no command. This walks the archive as
 * SheetJS's parse_zip does: the last end-of-central-directory record, each
 * of its central directory entries (several of which can name the same
 * data), and the local header each one points to, whose uncompressed size,
 * or ZIP64 size, SheetJS allocates before it inflates. Each part counts the
 * larger of that size and the bytes inflation gives. An archive this can't
 * walk is rejected, so a part this skips is never one SheetJS reads.
 */
export function checkZipWithinBudgetSync(data: Uint8Array, limit: number): void {
  const fail = (why: string): never => { throw new Error('The workbook is ' + why); };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (at: number) => { if (at < 0 || at + 2 > data.length) fail('not a readable archive'); return view.getUint16(at, true); };
  const u32 = (at: number) => { if (at < 0 || at + 4 > data.length) fail('not a readable archive'); return view.getUint32(at, true); };
  // The ZIP64 sizes in the extra field at [start, end), as parse_extra_field reads them
  const zip64 = (start: number, end: number): { usz: number; csz: number } | undefined => {
    let found: { usz: number; csz: number } | undefined;
    for (let at = start; at <= end - 4;) {
      const type = u16(at), size = u16(at + 2);
      if (type === 0x0001) {
        // A size the field is too short for reads as NaN, as SheetJS reads
        // past the field's slice, so the header's size stands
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
  let left = limit;
  for (let k = 0; k < count; k++) {
    const nameLength = u16(entry + 28), extraLength = u16(entry + 30), commentLength = u16(entry + 32);
    const local = u32(entry + 42);
    const centralZip64 = zip64(entry + 46 + nameLength, entry + 46 + nameLength + extraLength);
    entry += 46 + nameLength + extraLength + commentLength;

    const method = u16(local + 8);
    let usz = u32(local + 22);
    const localNameLength = u16(local + 26), localExtraLength = u16(local + 28);
    const dataStart = local + 30 + localNameLength + localExtraLength;
    if (localExtraLength) {
      const localZip64 = zip64(local + 30 + localNameLength, dataStart);
      if (localZip64?.usz) usz = localZip64.usz;
      if (centralZip64?.usz) usz = centralZip64.usz;
    }
    if (method !== 8) continue; // stored data is no larger than the file; SheetJS rejects other methods
    if (usz > left) fail('too large once decompressed');
    let inflated = 0;
    try {
      inflated = zlib.inflateRawSync(data.subarray(Math.min(dataStart, data.length)), { maxOutputLength: left + 1 }).length;
    } catch (e) {
      fail(e instanceof RangeError ? 'too large once decompressed' : 'not a readable archive');
    }
    if (inflated > left) fail('too large once decompressed');
    left -= Math.max(usz, inflated);
  }
}
