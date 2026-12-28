// PNGs as PDF images. A PNG holds its pixels as rows, each filtered in a way
// its first byte gives, compressed as one zlib stream: just what a PDF reads
// from a FlateDecode image with a PNG predictor. So a PDF can hold a PNG's
// data as it is, where pdf-lib decodes every pixel and compresses it again,
// which takes a quarter of a second for a figure at 300 dpi.

import { PDFHexString, type PDFContext, type PDFObject, type PDFRef } from 'pdf-lib';
import { deflateSync, inflateSync } from 'zlib';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Samples per pixel of each color type, its alpha among them */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** What each filter (None, Sub, Up, Average, Paeth) makes of a row of an
 *  alpha channel that's 255 throughout: its first byte, and each after it, in
 *  the image's top row, and in one below a row of 255 too */
const OPAQUE_TOP = [[255, 255], [255, 0], [255, 255], [255, 128], [255, 0]];
const OPAQUE_BELOW = [[255, 255], [255, 0], [0, 0], [128, 0], [0, 0]];

/**
 * Embeds the PNG `data`, whose chunks checkPngSize has checked, without
 * decoding it, or returns undefined for one that pdf-lib has to decode:
 * interlaced, animated, of 16 bits a sample, or with transparency a tRNS
 * chunk gives; or one whose data isn't whole, which is inflated to find out.
 * An alpha channel is a PDF image of its own (SMask). A filter takes only
 * bytes of the same channel, so the channels part with their rows filtered.
 */
export function embedPngData(context: PDFContext, data: Uint8Array): PDFRef | undefined {
  if (!SIGNATURE.every((byte, i) => data[i] === byte)) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let ihdr = -1;
  let palette: Uint8Array | undefined;
  const parts: Uint8Array[] = [];
  for (let at = 8; at < data.length;) {
    const start = at + 8, end = start + view.getUint32(at);
    const type = String.fromCharCode(data[at + 4], data[at + 5], data[at + 6], data[at + 7]);
    if (type === 'IEND') break;
    if (type === 'tRNS' || type === 'acTL') return undefined;
    if (type === 'IHDR') ihdr = start;
    else if (type === 'PLTE') palette = data.subarray(start, end);
    else if (type === 'IDAT') parts.push(data.subarray(start, end));
    at = end + 4;
  }
  if (ihdr < 0) return undefined;
  const width = view.getUint32(ihdr), height = view.getUint32(ihdr + 4);
  const depth = data[ihdr + 8], colorType = data[ihdr + 9], interlaced = data[ihdr + 12];
  const channels = CHANNELS[colorType];
  if (depth === 16 || interlaced || (colorType === 3 && (!palette?.length || palette.length % 3))) return undefined;

  const packed = Buffer.concat(parts);
  const rowLength = 1 + Math.ceil(width * channels * depth / 8);
  let rows: Buffer;
  try {
    rows = inflateSync(packed, { maxOutputLength: rowLength * height });
  } catch {
    return undefined;
  }
  if (rows.length !== rowLength * height) return undefined;
  for (let at = 0; at < rows.length; at += rowLength) if (rows[at] > 4) return undefined;

  const image = (bytes: Uint8Array, colors: number, colorSpace: string | (string | number | PDFObject)[], mask?: PDFRef) => context.register(context.stream(bytes, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: depth, ColorSpace: colorSpace, SMask: mask,
    Filter: 'FlateDecode', DecodeParms: { Predictor: 15, Colors: colors, BitsPerComponent: depth, Columns: width },
  }));
  if (colorType !== 4 && colorType !== 6) {
    // (one a program stored without compressing it is compressed)
    return image(packed.length < rows.length ? packed : deflateSync(rows), channels,
      palette && colorType === 3 ? ['Indexed', 'DeviceRGB', palette.length / 3 - 1, PDFHexString.of(Buffer.from(palette).toString('hex'))]
        : channels === 3 ? 'DeviceRGB' : 'DeviceGray');
  }

  const colors = channels - 1;
  const color = new Uint8Array(height * (1 + width * colors)), alpha = new Uint8Array(height * (1 + width));
  let from = 0, c = 0, a = 0, opaque = true;
  for (let y = 0; y < height; y++) {
    const filter = color[c++] = alpha[a++] = rows[from++];
    const [first, rest] = (y ? OPAQUE_BELOW : OPAQUE_TOP)[filter];
    for (let x = 0; x < width; x++) {
      for (let k = 0; k < colors; k++) color[c++] = rows[from++];
      if ((alpha[a++] = rows[from++]) !== (x ? rest : first)) opaque = false;
    }
  }
  return image(deflateSync(color), colors, colors === 3 ? 'DeviceRGB' : 'DeviceGray', opaque ? undefined : image(deflateSync(alpha), 1, 'DeviceGray'));
}
