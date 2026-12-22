/**
 * Has JSZip compress with zlib, as Node and Bun have it, not with pako's
 * JavaScript, which takes over ten times as long, and twice that again where
 * it's compiled ahead of time, as in the CLI's binaries: 0.2 to 0.5 s for an
 * image of 4 MB. What's written is DEFLATE either way.
 */

import { deflateRawSync } from 'zlib';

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

/** JSZip looks Deflate up in pako for each file it compresses, so this may
 *  run before or after it loads. pako's own functions, which pdf-lib calls,
 *  don't look it up there, and so are as they were */
export function useNativeDeflate(): void {
  require('pako').Deflate = NativeDeflate;
}
