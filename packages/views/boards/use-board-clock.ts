"use client";

import { useMemo } from "react";
import { useLocale } from "../i18n/use-locale";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import { boardClock } from "./board-clock";

export function useBoardClock() {
  const locale = useLocale();
  const timeZone = useViewingTimezone();
  return useMemo(() => boardClock(locale, timeZone), [locale, timeZone]);
}
