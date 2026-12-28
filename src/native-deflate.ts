/**
 * Has JSZip and pdf-lib compress with zlib, as Node and Bun have it, not with
 * pako's JavaScript, which takes over ten times as long, and twice that again
 * where it's compiled ahead of time, as in the CLI's binaries: 0.2 to 0.5 s
 * for an image of 4 MB. What's written is DEFLATE either way. And has JSZip
 * inflate with zlib, which import does twice to each part (see zip-budget.ts).
 */

import * as zlib from 'zlib';

/** What JSZip's lib/flate.js calls of pako's Deflate: `push` with each piece,
 *  and with none, as the last, and `onData`, which it sets */
class NativeDeflate {
  onData: (data: Uint8Array) => void = () => {};
  private readonly pieces: Uint8Array[] = [];

  constructor(private readonly options: { raw: true; level: number }) {}

  push(piece: Uint8Array | never[], last: boolean): void {
    if (piece.length) this.pieces.push(piece as Uint8Array);
    if (last) this.onData(new Uint8Array(zlib.deflateRawSync(Buffer.concat(this.pieces), { level: this.options.level })));
  }
}

/** What JSZip calls of pako's Inflate */
interface Inflate {
  onData: (data: Uint8Array) => void;
  push(piece: Uint8Array | never[], last: boolean): unknown;
}

/** The most bytes NativeInflate inflates a file to: as many as the text of
 *  a .docx may hold in all (see DEFAULT_ZIP_BUDGET) */
const MOST_INFLATED = 64 * 1024 * 1024;
/** And from: zlib is given a file whole, so what it takes and what it gives
 *  are in memory at once, which is much for a large picture. The largest
 *  .bib file a document can hold compresses to some 14 MB. */
const MOST_DEFLATED = 16 * 1024 * 1024;

let stopped = false;
/** Inflates no more of the file whose bytes the caller, JSZip's listener to
 *  them, is being given, as JSZip's own pause only stops it before the next
 *  piece of the archive, and NativeInflate may be past them all */
export function stopInflating(): void {
  stopped = true;
}

/** Pako's Inflate for JSZip, but that a file is inflated at once by zlib,
 *  where it's whole, of at most MOST_DEFLATED bytes, and inflates to at most
 *  MOST_INFLATED. Any other is left to pako: it gives a larger one in small
 *  pieces, so its reader can stop at a limit (see stopInflating), however much
 *  more the file inflates to, and a broken one as far as it goes, for JSZip to
 *  say what's wrong. */
function nativeInflate(PakoInflate: new (options: object) => Inflate) {
  return class NativeInflate implements Inflate {
    onData: (data: Uint8Array) => void = () => {};
    private pieces: Uint8Array[] = [];
    private size = 0;
    private pako: Inflate | undefined;

    constructor(private readonly options: object) {}

    push(piece: Uint8Array | never[], last: boolean): void {
      if (this.pako) {
        this.pako.push(piece, last);
        return;
      }
      if (piece.length) this.pieces.push(piece as Uint8Array);
      this.size += piece.length;
      if (this.size <= MOST_DEFLATED) {
        if (!last) return;
        const inflated = this.inflated();
        if (inflated) {
          if (inflated.length) this.onData(inflated);
          return;
        }
      }
      const pako = this.pako = new PakoInflate(this.options);
      pako.onData = data => this.onData(data);
      stopped = false;
      for (const earlier of this.pieces.splice(0)) {
        pako.push(earlier, false);
        if (stopped) return;
      }
      if (last) pako.push([], true);
    }

    private inflated(): Uint8Array | undefined {
      try {
        // Into one array, as zlib joins more in another: XML inflates to
        // about ten times its size
        const chunkSize = Math.min(Math.max(16384, this.size * 10), MOST_INFLATED);
        const { buffer, byteOffset, length } = zlib.inflateRawSync(Buffer.concat(this.pieces), { chunkSize, maxOutputLength: MOST_INFLATED });
        return new Uint8Array(buffer, byteOffset, length);
      } catch {
        return undefined;
      }
    }
  };
}

/** JSZip looks Deflate and Inflate up in pako for each file, and pdf-lib
 *  looks up deflate for each stream, so this may run before or after they
 *  load. pdf-lib gives deflate no options, for a zlib stream at pako's
 *  default level, which is zlib's; pako still does one with options */
export function useNativeDeflate(): void {
  const pako = require('pako');
  if (pako.Deflate === NativeDeflate) return;
  pako.Deflate = NativeDeflate;
  pako.Inflate = nativeInflate(pako.Inflate);
  const { deflate } = pako;
  pako.deflate = function nativeDeflate(data: Uint8Array, options?: object): Uint8Array {
    return options ? deflate(data, options) : new Uint8Array(zlib.deflateSync(data));
  };
}
