import { describe, expect, it } from "vitest";
import {
  calendarDateInTz,
  formatActivityDayHeading,
  localCalendarDayRange,
} from "./activity-time";

describe("repository activity timezone helpers", () => {
  it("maps instants to the viewer calendar day", () => {
    expect(calendarDateInTz("2026-01-01T16:00:00Z", "Asia/Shanghai")).toBe(
      "2026-01-02",
    );
    expect(calendarDateInTz("2026-01-01T16:00:00Z", "UTC")).toBe("2026-01-01");
  });

  it("builds local-midnight instants for inclusive calendar days", () => {
    const range = localCalendarDayRange("2026-03-01", "2026-03-02");
    expect(range.since).toBe(new Date(2026, 2, 1).toISOString());
    expect(range.until).toBe(
      new Date(2026, 2, 2, 23, 59, 59, 999).toISOString(),
    );
  });

  it("labels day headings with a short offset instead of UTC", () => {
    const label = formatActivityDayHeading(
      "2026-01-01T16:00:00Z",
      "en-US",
      "Asia/Shanghai",
    );
    expect(label).toContain("GMT+8");
    expect(label).not.toContain("UTC");
  });
});