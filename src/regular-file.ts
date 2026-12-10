import { closeSync, constants, fstatSync, openSync, readFileSync } from 'fs';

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
    if (fstatSync(fd).size > maxBytes) {
      throw Object.assign(new Error('Larger than ' + maxBytes + ' bytes: ' + path), { code: 'EFBIG' });
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
