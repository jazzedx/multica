/**
 * Format an elapsed seconds value as `Ns` (under a minute) or `Nm Ms`
 * (over a minute). Drops the seconds part when the remainder is 0 to
 * keep round-minute readings short ("3m" rather than "3m 0s"). Shared
 * by the live StatusPill timer and the persistent assistant-message
 * timing line — keeping them in lockstep avoids visible drift between
 * "Working · 38s" mid-flight and a final "Replied in 39s" caption.
 */
export function formatElapsedSecs(secs: number): string {
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

/** Convenience: same formatting, but the input is milliseconds (server-stored elapsed_ms). */
export function formatElapsedMs(ms: number): string {
  return formatElapsedSecs(Math.max(0, Math.round(ms / 1000)));
}

function calendarParts(
  date: Date,
  timeZone?: string,
): { year: number; month: number; day: number } {
  if (!timeZone) {
    return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { year: part("year"), month: part("month"), day: part("day") };
}

/**
 * Wall-clock time for the reply caption: today → clock time, an earlier day
 * → numeric date + clock time, with the year added when it differs from
 * `now`. Every tier keeps the time of day — the caption answers "when did
 * this reply land", which a bare date cannot. Returns "" for a missing or
 * unparseable timestamp so captions can drop the time part silently. `now`
 * is injectable for deterministic tests.
 *
 * `timeZone` (IANA name) is the zone both the displayed clock time AND the
 * today / same-year comparisons are evaluated in — comparing dates in the
 * host zone while displaying in another would pick the wrong tier around
 * midnight. Omitted, or not a valid zone name, falls back to the host zone.
 */
export function formatMessageTime(
  dateStr: string,
  locale: string,
  now: Date = new Date(),
  timeZone?: string,
): string {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return "";
  try {
    const zone = timeZone ? { timeZone } : {};
    const day = calendarParts(date, timeZone);
    const today = calendarParts(now, timeZone);
    if (day.year === today.year && day.month === today.month && day.day === today.day) {
      return date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", ...zone });
    }
    return date.toLocaleString(locale, {
      ...(day.year !== today.year ? { year: "numeric" } : {}),
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      ...zone,
    });
  } catch {
    // Unknown zone name: fall back to the host zone rather than dropping the
    // caption entirely.
    return timeZone ? formatMessageTime(dateStr, locale, now) : "";
  }
}
