// Images as PDF export reads them: the format of an image's bytes, and a
// GIF as the PNG pdf-lib can embed (pdf-lib embeds only PNG and JPEG).
// A GIF is drawn as its first frame, with its transparency.

import { GifReader } from 'omggif';
import { deflateSync } from 'zlib';

export type ImageFormat = 'png' | 'jpg' | 'gif' | 'svg';

/** The format of an image, known by its first bytes, else by its file's extension */
export function imageFormat(data: Uint8Array, ext?: string): ImageFormat | undefined {
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8) return 'jpg';
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return 'gif';
  const head = new TextDecoder().decode(data.subarray(0, 4096));
  if (/<svg[\s>]/.test(head)) return 'svg';
  const e = ext?.toLowerCase();
  return e === 'png' ? 'png' : e === 'jpg' || e === 'jpeg' ? 'jpg' : e === 'gif' ? 'gif' : e === 'svg' ? 'svg' : undefined;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

/** An RGBA image as a PNG */
export function rgbaToPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, deflate, no filter method, no interlace
  // Each row starts with its filter type: 0, none
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { png.set(p, at); at += p.length; }
  return png;
}

/** Most pixels an image may have to be decoded: GIF and PNG decoding
 *  allocate them all, and a few bytes can declare billions */
const MAX_IMAGE_PIXELS = 50_000_000;

/** Most pixels all of a PDF's PNG and GIF images may have to be decoded:
 *  each is held decoded, and a few hundred KB of files can each declare
 *  MAX_IMAGE_PIXELS. JPEGs are embedded as they are */
export const MAX_DOCUMENT_IMAGE_PIXELS = 10 * MAX_IMAGE_PIXELS;

/** Throws where pdf-lib's PNG decoder (@pdf-lib/upng) would hang, or
 *  decode more than MAX_IMAGE_PIXELS, on `data`, before it runs. It walks
 *  the chunks, so this does, as it trusts them: each must lie inside the
 *  file, as it copies a chunk's declared length;
 *  a tEXt or iTXt chunk must hold the zero bytes it scans for, as its scan
 *  past the file's end never stops; the IHDR (wherever it is) and
 *  each APNG frame must be within the budget, and there must
 *  be one frame at most, as each gets a canvas of its own, decoded before
 *  pdf-lib refuses an animated PNG; and the chunks it reads at fixed
 *  offsets, or does work over for each copy, must be whole and single.
 *  Returns the pixels its decode allocates: its header's canvas, and an
 *  APNG frame's, which the decoder allocates apart, past it. */
export function checkPngSize(data: Uint8Array): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const zeroIn = (from: number, end: number) => { const at = data.indexOf(0, from); return at !== -1 && at < end ? at : -1; };
  // Chunks the decoder reads at fixed offsets or does work per copy of:
  // each has its exact length, or at most, and may appear once
  const fixed: Record<string, number> = { IHDR: 13, acTL: 8, fcTL: 26 };
  const once = new Set(['IHDR', 'acTL', 'fcTL', 'PLTE', 'hIST']);
  const seen = new Set<string>();
  let pixels = 0;
  for (let at = 8; at < data.length;) {
    if (at + 12 > data.length) throw new Error('PNG truncated');
    const length = view.getUint32(at);
    const start = at + 8, end = start + length;
    if (end + 4 > data.length) throw new Error('PNG truncated');
    const type = String.fromCharCode(data[at + 4], data[at + 5], data[at + 6], data[at + 7]);
    if (type === 'IEND') return pixels;
    if (once.has(type)) {
      if (seen.has(type)) throw new Error('PNG has more than one ' + type);
      seen.add(type);
    }
    if (type in fixed && length !== fixed[type]) throw new Error('PNG ' + type + ' malformed');
    if (type === 'PLTE' && length > 768) throw new Error('PNG palette malformed');
    if (type === 'IHDR' || type === 'fcTL') {
      const offset = type === 'IHDR' ? 0 : 4;
      const width = view.getUint32(start + offset), height = view.getUint32(start + offset + 4);
      if (width === 0 || height === 0 || width * height > MAX_IMAGE_PIXELS) throw new Error('PNG too large');
      pixels += width * height;
    }
    // Its inflate buffer takes the interlace byte as bytes per row
    if (type === 'IHDR' && (!(PNG_DEPTHS[data[start + 9]] ?? []).includes(data[start + 8]) || data[start + 12] > 1)) {
      throw new Error('PNG header malformed');
    }
    if (type === 'tEXt' && zeroIn(start, end) === -1) throw new Error('PNG text unreadable');
    if (type === 'iTXt') {
      const keyword = zeroIn(start, end);
      const tag = keyword === -1 ? -1 : zeroIn(keyword + 3, end);
      if (tag === -1 || zeroIn(tag + 1, end) === -1) throw new Error('PNG text unreadable');
    }
    at = end + 4;
  }
  return pixels;
}

/** The bit depths each PNG color type allows */
const PNG_DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

/** The pixels gifToPng's decode allocates: the GIF's screen, which it
 *  draws its first frame on, and that frame's, which the decoder allocates
 *  apart, of any size, as it checks no frame against the screen */
export function gifPixels(data: Uint8Array): number {
  const reader = new GifReader(data);
  const frame = reader.frameInfo(0);
  if (reader.width * reader.height > MAX_IMAGE_PIXELS || frame.width * frame.height > MAX_IMAGE_PIXELS) throw new Error('GIF too large');
  return reader.width * reader.height + frame.width * frame.height;
}

/** A GIF's first frame, as a PNG, on the transparent canvas its screen size gives it */
export function gifToPng(data: Uint8Array): Uint8Array {
  const reader = new GifReader(data);
  // A few bytes can declare a huge screen: refuse one past the budget rather than allocate it
  const frame = reader.frameInfo(0);
  if (reader.width * reader.height > MAX_IMAGE_PIXELS || frame.width * frame.height > MAX_IMAGE_PIXELS) throw new Error('GIF too large');
  const rgba = new Uint8Array(reader.width * reader.height * 4);
  reader.decodeAndBlitFrameRGBA(0, rgba);
  return rgbaToPng(reader.width, reader.height, rgba);
}
