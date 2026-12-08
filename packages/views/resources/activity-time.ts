"use client";

import { dateOnlyToLocalDate } from "@multica/core/issues/date";

export function shiftCalendarDay(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function todayInTz(tz: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function calendarDateInTz(instant: Date | string, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}

export function localCalendarDayRange(
  from: string,
  to: string,
): { since: string; until: string } {
  const start = dateOnlyToLocalDate(from);
  const last = dateOnlyToLocalDate(to);
  if (!start || !last) {
    throw new Error("invalid calendar day");
  }
  const end = new Date(
    last.getFullYear(),
    last.getMonth(),
    last.getDate(),
    23,
    59,
    59,
    999,
  );
  return { since: start.toISOString(), until: end.toISOString() };
}

export function timezoneOffsetLabel(
  tz: string,
  locales: Intl.LocalesArgument,
  at: Date = new Date(),
): string | null {
  try {
    return (
      new Intl.DateTimeFormat(locales, {
        timeZone: tz,
        timeZoneName: "shortOffset",
      })
        .formatToParts(at)
        .find((part) => part.type === "timeZoneName")?.value ?? null
    );
  } catch {
    return null;
  }
}

export function formatActivityDayHeading(
  instant: Date | string,
  locales: Intl.LocalesArgument,
  tz: string,
): string {
  const date = new Date(instant);
  const dayLabel = date.toLocaleDateString(locales, { timeZone: tz });
  const offset = timezoneOffsetLabel(tz, locales, date);
  return offset ? `${dayLabel} (${offset})` : dayLabel;
}

export function formatActivityClock(
  instant: Date | string,
  locales: Intl.LocalesArgument,
  tz: string,
): string {
  return new Date(instant).toLocaleTimeString(locales, {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatActivityChartDay(
  iso: string,
  locales: Intl.LocalesArgument,
): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  return dt.toLocaleDateString(locales, {
    month: "2-digit",
    day: "2-digit",
    timeZone: "UTC",
  });
}

export function formatActivityChartTooltipDay(
  iso: string,
  locales: Intl.LocalesArgument,
  tz: string,
): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  const dayLabel = dt.toLocaleDateString(locales, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "UTC",
  });
  const offset = timezoneOffsetLabel(tz, locales);
  return offset ? `${dayLabel} (${offset})` : dayLabel;
}