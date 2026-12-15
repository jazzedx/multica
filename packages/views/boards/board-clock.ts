import { boardCalendar } from "./board-calendar";

// Format a whole view with one set of formatters. Clock labels and the
// boundary between today and yesterday share the same viewing timezone.
export function boardClock(locale: string, zone: string) {
  const { date, timeZone } = boardCalendar(zone);
  const hm: Intl.DateTimeFormatOptions = { timeZone, hour: "2-digit", minute: "2-digit" };
  const md: Intl.DateTimeFormatOptions = { ...hm, month: "numeric", day: "numeric" };
  const today = new Intl.DateTimeFormat(locale, hm);
  const earlier = new Intl.DateTimeFormat(locale, md);
  const anotherYear = new Intl.DateTimeFormat(locale, { ...md, year: "numeric" });
  const full = new Intl.DateTimeFormat(locale, {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const stamp = (at: string | number) => (typeof at === "number" ? at : Date.parse(at));
  const format = (at: string | number, now = Date.now()) => {
    const instant = stamp(at);
    if (!Number.isFinite(instant)) return "";
    const day = date(instant);
    const current = date(now);
    return (day === current ? today : day.slice(0, 4) === current.slice(0, 4) ? earlier : anotherYear).format(
      instant,
    );
  };
  const long = (at: string | number) => {
    const instant = stamp(at);
    return Number.isFinite(instant) ? full.format(instant) : "";
  };
  return { timeZone, format, long };
}
