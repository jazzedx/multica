/** How long a span is, to its two largest units (matches prior boards task table). */
export function formatWaitSpan(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

export function waitMsSince(iso: string, nowIso: string): number {
  const span = new Date(nowIso).getTime() - new Date(iso).getTime();
  return Number.isFinite(span) && span > 0 ? span : 0;
}