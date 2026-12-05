import JSZip from 'jszip';

/** How many bytes an archive's parts may inflate to: `total` for all of
 *  them, `part` for each one outside word/media/ (XML, which is decoded and
 *  parsed whole after) */
export interface ZipBudget {
  total: number;
  part: number;
}

export const DEFAULT_ZIP_BUDGET: ZipBudget = { total: 1024 * 1024 * 1024, part: 256 * 1024 * 1024 };

interface InternalStream {
  on(event: 'data', listener: (chunk: Uint8Array) => void): InternalStream;
  on(event: 'error', listener: (e: Error) => void): InternalStream;
  on(event: 'end', listener: () => void): InternalStream;
  resume(): InternalStream;
  pause(): InternalStream;
}

/** Inflates `file` and drops what it gets, rejecting as soon as it passes
 *  `limit` bytes; resolves with how many it got */
function inflatedSize(file: JSZip.JSZipObject, limit: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let size = 0, done = false;
    const stream = (file as unknown as { internalStream(type: 'uint8array'): InternalStream }).internalStream('uint8array');
    stream
      .on('data', chunk => {
        if (done) return;
        size += chunk.length;
        if (size > limit) {
          done = true;
          stream.pause();
          reject(new Error('"' + file.name + '" is too large once decompressed'));
        }
      })
      .on('error', e => { if (!done) { done = true; reject(e); } })
      .on('end', () => { if (!done) { done = true; resolve(size); } })
      .resume();
  });
}

/**
 * Loads a .docx the user opens (to convert it, or as an export template),
 * first inflating each part and dropping the bytes, to reject one that a
 * few kilobytes would inflate to gigabytes and exhaust the extension host's
 * memory once read whole. The sizes an archive declares can lie, so this
 * counts the bytes inflation gives. Reads after this inflate the same bytes
 * again, so they stay within the budget.
 */
export async function loadZipWithinBudget(data: Uint8Array, budget: ZipBudget = DEFAULT_ZIP_BUDGET): Promise<JSZip> {
  const zip = await JSZip.loadAsync(data);
  let left = budget.total;
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue;
    const limit = file.name.startsWith('word/media/') ? left : Math.min(left, budget.part);
    const size = await inflatedSize(file, limit);
    left -= size;
  }
  return zip;
}
