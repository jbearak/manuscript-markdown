import * as path from 'path';

/** The \\host\share\ a Windows path is on, lowercased, or undefined for a
 *  drive path; a device path, \\.\ or \\?\ but a drive's, is its own share */
function shareOf(p: string): string | undefined {
  const parsed = path.win32.parse(path.win32.normalize(p));
  if (!/^[\\/]{2}/.test(parsed.root)) return undefined;
  if (/^[\\/]{2}\?[\\/][A-Za-z]:/.test(parsed.root + parsed.dir)) return undefined;
  return parsed.root.toLowerCase();
}

/**
 * Whether reading `target`, a path a document names, would reach a server
 * on the network the document `documentPath` isn't on: on Windows, any
 * filesystem call on \\host\share\... connects to that host, which can ask
 * for the user's credentials, so a document opened in the editor could
 * send them there before the user does anything. A path on the document's
 * own share is as local as the document (`documentPath` can be its folder).
 * Elsewhere a path is local.
 */
export function isForeignNetworkPath(target: string, documentPath: string | undefined, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return false;
  const share = shareOf(target);
  return share !== undefined && share !== (documentPath ? shareOf(documentPath) : undefined);
}
