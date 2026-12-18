// Dates as comments and tracked changes' credits write them: to the
// minute, in the paper's timezone. Light enough for the preview and the
// language server, which read credits, to load.

/** Format a timestamp to the minute, in the given UTC offset (such as -05:00) or else the system's timezone. */
export function formatLocalIsoMinute(ts: string, timezone?: string): string {
  const dt = new Date(ts);
  if (isNaN(dt.getTime())) {
    throw new Error(`Invalid timestamp: ${ts}`);
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const offset = timezone?.match(/^([+-])(\d{2}):(\d{2})$/);
  if (offset) {
    const minutes = (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3]));
    const at = new Date(dt.getTime() + minutes * 60000);
    return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())} ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`;
  }
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}
