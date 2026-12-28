/**
 * Has JSZip and pdf-lib compress with zlib, as Node and Bun have it, not with
 * pako's JavaScript, which takes over ten times as long, and twice that again
 * where it's compiled ahead of time, as in the CLI's binaries: 0.2 to 0.5 s
 * for an image of 4 MB. What's written is DEFLATE either way.
 */

import { deflateRawSync, deflateSync } from 'zlib';

/** What JSZip's lib/flate.js calls of pako's Deflate: `push` with each piece,
 *  and with none, as the last, and `onData`, which it sets */
class NativeDeflate {
  onData: (data: Uint8Array) => void = () => {};
  private readonly pieces: Uint8Array[] = [];

  constructor(private readonly options: { raw: true; level: number }) {}

  push(piece: Uint8Array | never[], last: boolean): void {
    if (piece.length) this.pieces.push(piece as Uint8Array);
    if (last) this.onData(new Uint8Array(deflateRawSync(Buffer.concat(this.pieces), { level: this.options.level })));
  }
}

/** JSZip looks Deflate up in pako for each file it compresses, and pdf-lib
 *  looks up deflate for each stream, so this may run before or after they
 *  load. pdf-lib gives deflate no options: a zlib stream, at pako's default
 *  level, which is zlib's */
export function useNativeDeflate(): void {
  const pako = require('pako');
  pako.Deflate = NativeDeflate;
  pako.deflate = (data: Uint8Array) => new Uint8Array(deflateSync(data));
}
