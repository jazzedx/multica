"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import { shiftCalendarDay } from "../resources/activity-time";
import { boardCalendar } from "./board-calendar";

export function useBoardDay() {
  const timeZone = useViewingTimezone();
  const calendar = useMemo(() => boardCalendar(timeZone), [timeZone]);
  const [instant, setInstant] = useState(() => Date.now());
  const today = calendar.date(instant);
  const refresh = useCallback(() => setInstant(Date.now()), []);

  useEffect(() => {
    const next = calendar.start(shiftCalendarDay(today, 1));
    const timer = window.setTimeout(refresh, Math.max(0, next - Date.now()));
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [calendar, refresh, today]);

  return { calendar, today, refresh };
}
