import { calendarInZone, shiftCalendarDay } from "../calendar";

/**
 * Turns the created-date filter's inclusive calendar days into the instants
 * the list endpoint compares: from the start of the first day up to, but not
 * including, the start of the day after the last one, both in the viewer's
 * time zone. The server reads a plain date as a UTC day. Values that are not
 * calendar days are left out, and an unknown time zone counts as UTC.
 */
export function createdRangeApiParams(
  from: string,
  to: string,
  timeZone: string,
): { created_from?: string; created_to?: string } {
  if (!from && !to) return {};
  const calendar = calendarInZone(timeZone);
  const startOf = (day: string): string | undefined => {
    try {
      return new Date(calendar.start(day)).toISOString();
    } catch {
      return undefined;
    }
  };
  const start = startOf(from);
  // Shifting would turn 31 February into a day in March; check it first.
  const end = startOf(to) && startOf(shiftCalendarDay(to, 1));
  return {
    ...(start ? { created_from: start } : {}),
    ...(end ? { created_to: end } : {}),
  };
}
