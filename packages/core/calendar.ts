export function shiftCalendarDay(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

// One formatter per calculation. A calendar day may be 23 or 25 hours long,
// and some regions move their clocks at midnight itself.
export function calendarInZone(timeZone: string) {
  let day: Intl.DateTimeFormat;
  try {
    day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    day = new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }
  const date = (instant: number) => day.format(instant);
  const start = (iso: string) => {
    const utc = Date.parse(iso + "T00:00:00Z");
    if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== iso) {
      throw new Error("Invalid calendar day");
    }
    let left = utc - 86_400_000;
    let right = utc + 86_400_000;
    while (left < right) {
      const mid = left + Math.floor((right - left) / 2);
      if (date(mid) < iso) left = mid + 1;
      else right = mid;
    }
    return left;
  };
  const range = (from: string, through: string) => ({
    since: new Date(start(from)).toISOString(),
    until: new Date(start(shiftCalendarDay(through, 1))).toISOString(),
  });
  return { date, start, range, timeZone: day.resolvedOptions().timeZone };
}
