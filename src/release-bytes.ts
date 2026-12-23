// Frees large arrays once they're read, adapted from Table Viewer
// (https://github.com/jbearak/table-viewer, GPL-3.0), src/release-bytes.ts.

/** Below this, the next garbage collection is soon enough */
const LEAST_RELEASED = 1024 * 1024;

/**
 * Frees the memory of an array inflated from an archive, once it's read,
 * rather than at a later garbage collection, before which another as large
 * may be inflated beside it. It must have no other user, as it, and every
 * view of its buffer, is empty after. One of part of a buffer, as a part
 * stored in an archive without compression is of the file's own bytes, is
 * left as it is; a byte more is the one inflating leaves (see `inflate` in
 * xlsx-package.ts).
 */
export function releaseBytes(bytes: Uint8Array): void {
  const buffer = bytes.buffer as ArrayBuffer & { transfer?: (length: number) => ArrayBuffer };
  if (bytes.byteLength < LEAST_RELEASED || buffer.byteLength - bytes.byteLength > 1) return;
  buffer.transfer?.(0);
}
