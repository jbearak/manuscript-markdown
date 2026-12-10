import { closeSync, constants, fstatSync, openSync, readFileSync } from 'fs';

/** The bytes of the file at `path`, which must be a regular file, as a path
 *  an untrusted document names can be /dev/zero or a FIFO, whose read never
 *  ends. Opened without blocking, as opening a FIFO waits for a writer, and
 *  checked once open, so nothing can be swapped in between. */
export function readRegularFileSync(path: string): Buffer {
  // Not on Windows, which has no FIFOs to wait on, and whose open refuses
  // the flag in Bun's build for it (EINVAL)
  const nonBlocking = process.platform === 'win32' ? 0 : constants.O_NONBLOCK ?? 0;
  const fd = openSync(path, constants.O_RDONLY | nonBlocking);
  try {
    if (!fstatSync(fd).isFile()) {
      throw Object.assign(new Error('Not a regular file: ' + path), { code: 'ENOTFILE' });
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
