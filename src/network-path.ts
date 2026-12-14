/** The host and share a Windows path is on, lowercased, as host\share, or
 *  undefined for a path on a drive: \\host\share\..., \\?\UNC\host\share\...
 *  or \\.\UNC\host\share\.... Any other device path, as \\.\pipe\x or
 *  \\?\GLOBALROOT\..., but a drive's, \\?\C:\..., is its own share */
function shareOf(p: string): string | undefined {
  const parts = p.replace(/\//g, '\\').split('\\');
  if (parts[0] !== '' || parts[1] !== '') return undefined;
  if (parts[2] === '?' || parts[2] === '.') {
    if (/^[A-Za-z]:$/.test(parts[3] ?? '')) return undefined;
    if ((parts[3] ?? '').toLowerCase() === 'unc') return (parts[4] + '\\' + parts[5]).toLowerCase();
    return parts.slice(2, 4).join('\\').toLowerCase();
  }
  return (parts[2] + '\\' + parts[3]).toLowerCase();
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
