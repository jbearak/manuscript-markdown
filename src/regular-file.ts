import { closeSync, constants, fstatSync, openSync, promises, readFileSync, readSync } from 'fs';

/** The bytes of the file at `path`, which must be a regular file, as a path
 *  an untrusted document names can be /dev/zero or a FIFO, whose read never
 *  ends. Opened without blocking, as opening a FIFO waits for a writer, and
 *  checked once open, so nothing can be swapped in between. */
export function readRegularFileSync(path: string, maxBytes = Infinity): Buffer {
  // Not on Windows, which has no FIFOs to wait on, and where Bun's open
  // refuses numeric flags (EINVAL)
  const fd = process.platform === 'win32' ? openSync(path, 'r') : openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(fd).isFile()) {
      throw Object.assign(new Error('Not a regular file: ' + path), { code: 'ENOTFILE' });
    }
    // Nor one larger than `maxBytes`, whose read would hold it all
    const tooLarge = () => Object.assign(new Error('Larger than ' + maxBytes + ' bytes: ' + path), { code: 'EFBIG' });
    const size = fstatSync(fd).size;
    if (size > maxBytes) throw tooLarge();
    if (maxBytes === Infinity) return readFileSync(fd);
    // Nor past it, as the file can grow while it's read: in a buffer of its
    // size and one byte more, grown up to that
    let buf = Buffer.allocUnsafe(size + 1);
    let total = 0;
    for (;;) {
      if (total === buf.length) {
        if (total > maxBytes) throw tooLarge();
        const grown = Buffer.allocUnsafe(Math.min(maxBytes + 1, buf.length * 2));
        buf.copy(grown, 0, 0, total);
        buf = grown;
      }
      const n = readSync(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
    }
    if (total > maxBytes) throw tooLarge();
    return buf.subarray(0, total);
  } finally {
    closeSync(fd);
  }
}

/** As readRegularFileSync, without blocking, with the time the file was last
 *  changed, from before it's read: one that changes meanwhile has another */
export async function readRegularFile(path: string, maxBytes: number): Promise<{ content: Uint8Array; mtimeMs: number }> {
  const file = await promises.open(path, process.platform === 'win32' ? 'r' : constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw Object.assign(new Error('Not a regular file: ' + path), { code: 'ENOTFILE' });
    const tooLarge = () => Object.assign(new Error('Larger than ' + maxBytes + ' bytes: ' + path), { code: 'EFBIG' });
    if (stat.size > maxBytes) throw tooLarge();
    let content = new Uint8Array(stat.size + 1);
    let total = 0;
    for (;;) {
      if (total === content.length) {
        if (total > maxBytes) throw tooLarge();
        const grown = new Uint8Array(Math.min(maxBytes + 1, content.length * 2));
        grown.set(content);
        content = grown;
      }
      const { bytesRead } = await file.read(content, total, content.length - total, null);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > maxBytes) throw tooLarge();
    return { content: content.subarray(0, total), mtimeMs: stat.mtimeMs };
  } finally {
    await file.close();
  }
}

/** Throws if `path` is a FIFO, device or other file that isn't regular or
 *  a folder, for a reader that can't open it itself, as VS Code's file
 *  system: a read of one never ends. A path that doesn't exist passes, for
 *  the reader to report. */
export async function assertNotSpecialFile(path: string): Promise<void> {
  const stat = await promises.stat(path).catch(() => undefined);
  if (stat && !stat.isFile() && !stat.isDirectory()) {
    throw Object.assign(new Error('Not a regular file: ' + path), { code: 'ENOTFILE' });
  }
}
