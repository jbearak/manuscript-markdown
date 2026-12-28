// Writes the zip archive of a .docx. JSZip's generateAsync took nearly all
// of the time of an export with pictures: a PNG or a JPEG is compressed
// already, and it compressed each again, for a percent or two of its size,
// and took each part's checksum in JavaScript.

import type JSZip from 'jszip';
import * as zlib from 'zlib';

/** JSZip's checksum, for a Node older than 22.2, which has none in zlib */
export const crc32InJavaScript = (bytes: Uint8Array): number => (require('jszip/lib/crc32') as (bytes: Uint8Array, crc: number) => number)(bytes, 0) >>> 0;
const crc32 = zlib.crc32 ?? crc32InJavaScript;

/** The bytes of a part put in `zip`: the array it was given, which isn't to
 *  be changed, or its text in UTF-8. JSZip's `async` encodes text in pieces
 *  of 16,384 characters, so that an emoji half in one and half in the next
 *  became two U+FFFD */
export async function partBytes(file: JSZip.JSZipObject): Promise<Uint8Array> {
  const { _data, _dataBinary } = file as unknown as { _data: unknown; _dataBinary: boolean };
  const given = await _data;
  if (given instanceof Uint8Array) return given;
  return typeof given === 'string' && !_dataBinary ? Buffer.from(given, 'utf8') : file.async('uint8array');
}

const compressed = (bytes: Uint8Array): Uint8Array => zlib.deflateRawSync(bytes, { level: 6 });

/** How many pieces of a part `shrinks` tries, and the bytes in each */
const PIECES = 32, PIECE = 512;

/** Whether DEFLATE makes a part at least a twentieth smaller, as it does XML,
 *  an SVG, and some PNGs, up to forty times, which their extension doesn't
 *  say. Told from pieces of it, but for a small part, which compresses in a
 *  millisecond. None is from its very start or end: a plot's margins are
 *  there, which compress however little the rest does. Each is at a random
 *  place in its stretch, though the same at each export: in a picture that
 *  isn't compressed, pieces a regular step apart can all fall in the same
 *  columns, and miss its margins */
function shrinks(bytes: Uint8Array): boolean {
  if (bytes.length <= 65536) return true;
  let random = 1;
  const pieces = Array.from({ length: PIECES }, (_, i) => {
    random = random * 48271 % 2147483647;
    const from = Math.floor(bytes.length * (0.05 + 0.9 * (i + random / 2147483647) / PIECES));
    return bytes.subarray(from, from + PIECE);
  });
  return compressed(Buffer.concat(pieces)).length < PIECES * PIECE * 0.95;
}

/** `bytes` as DEFLATE data. Level 0 copies them into it as they are, with
 *  five more for each 65,535, which the array has room for: the part is
 *  DEFLATE's all the same, not STORE's (dirty-flag invariant #12 in
 *  md-to-docx.ts) */
const asDeflate = (bytes: Uint8Array): Uint8Array => shrinks(bytes)
  ? compressed(bytes)
  : zlib.deflateRawSync(bytes, { level: 0, chunkSize: bytes.length + (bytes.length >> 12) + 64 });

/** The archive of `zip`'s parts, in their order, without its folders, for
 *  which Word would mark the document as changed (dirty-flag invariant #2).
 *  Each part is DEFLATE's with `compress`, and otherwise STORE's */
export async function writeZip(zip: JSZip, compress: boolean): Promise<Uint8Array> {
  const parts: { name: Buffer; data: Uint8Array; header: Buffer }[] = [];
  let size = 22, directorySize = 0;
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue;
    const bytes = await partBytes(file);
    const data = compress ? asDeflate(bytes) : bytes;
    const name = Buffer.from(file.name, 'utf8'), date = file.date;
    // What a part's own header and its entry in the directory both hold
    const header = Buffer.alloc(26);
    header.writeUInt16LE(10, 0);
    // The name is in UTF-8
    header.writeUInt16LE(name.length === file.name.length ? 0 : 0x800, 2);
    header.writeUInt16LE(compress ? 8 : 0, 4);
    header.writeUInt16LE(date.getUTCHours() << 11 | date.getUTCMinutes() << 5 | date.getUTCSeconds() >> 1, 6);
    // A year from 1980 to 2107, or cut to one, as a computer's clock can be wrong
    header.writeUInt16LE((date.getUTCFullYear() - 1980 << 9 | date.getUTCMonth() + 1 << 5 | date.getUTCDate()) & 0xffff, 8);
    header.writeUInt32LE(crc32(bytes), 10);
    header.writeUInt32LE(data.length, 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt16LE(name.length, 22);
    parts.push({ name, data, header });
    directorySize += 46 + name.length;
    size += 30 + name.length + data.length + 46 + name.length;
  }
  const out = Buffer.allocUnsafeSlow(size);
  let at = 0;
  const put = (bytes: Uint8Array) => { out.set(bytes, at); at += bytes.length; };
  const directory = parts.map(({ name, data, header }) => {
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.set(header, 6);
    entry.writeUInt32LE(at, 42);
    at = out.writeUInt32LE(0x04034b50, at);
    put(header);
    put(name);
    put(data);
    return entry;
  });
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(at, 16);
  parts.forEach(({ name }, i) => { put(directory[i]); put(name); });
  put(end);
  return new Uint8Array(out.buffer, out.byteOffset, out.length);
}
