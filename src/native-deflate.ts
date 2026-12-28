/**
 * Has pdf-lib compress with zlib, as Node and Bun have it, not with pako's
 * JavaScript, which takes over ten times as long, and twice that again where
 * it's compiled ahead of time, as in the CLI's binaries: 0.2 to 0.5 s for an
 * image of 4 MB. What's written is DEFLATE either way. A .docx is written
 * without pako (see zip-write.ts).
 */

import { deflateSync } from 'zlib';

let used = false;

/** pdf-lib looks deflate up in pako for each stream, so this may run before
 *  or after it loads. It gives deflate no options, for a zlib stream at
 *  pako's default level, which is zlib's; pako still does one with options */
export function useNativeDeflate(): void {
  if (used) return;
  used = true;
  const pako = require('pako');
  const { deflate } = pako;
  pako.deflate = function nativeDeflate(data: Uint8Array, options?: object): Uint8Array {
    return options ? deflate(data, options) : new Uint8Array(deflateSync(data));
  };
}
