// @vitest-environment node
import { describe, expect, it } from "vitest";
import { formatElapsedMs, formatMessageTime } from "./format";

// Dates are built from local components and `now` is injected, so the
// expectations hold in any host timezone.
const local = (y: number, month: number, day: number, h: number, m: number) =>
  new Date(y, month, day, h, m).toISOString();

describe("formatMessageTime", () => {
  it("shows clock time for a message from today", () => {
    expect(
      formatMessageTime(local(2026, 10, 22, 14, 32), "en-GB", new Date(2026, 10, 22, 20, 0)),
    ).toBe("14:32");
  });

  it("shows date + clock time for an earlier day in the same year", () => {
    expect(
      formatMessageTime(local(2026, 10, 21, 14, 32), "en-GB", new Date(2026, 10, 22, 20, 0)),
    ).toBe("21/11, 14:32");
  });

  it("adds the year for a message from an earlier year", () => {
    expect(
      formatMessageTime(local(2025, 11, 31, 23, 59), "en-GB", new Date(2026, 10, 22, 20, 0)),
    ).toBe("31/12/2025, 23:59");
  });

  it("returns an empty label for a missing or unparseable timestamp", () => {
    expect(formatMessageTime("", "en-GB")).toBe("");
    expect(formatMessageTime("not-a-date", "en-GB")).toBe("");
  });

  describe("with an explicit viewing timezone", () => {
    it("shows the clock time in the viewing zone (Asia/Shanghai 08:25Z → 16:25)", () => {
      expect(
        formatMessageTime(
          "2026-12-17T08:25:00Z",
          "en-GB",
          new Date("2026-12-17T10:00:00Z"),
          "Asia/Shanghai",
        ),
      ).toBe("16:25");
    });

    it("keeps the elapsed duration untouched (6m 3s)", () => {
      expect(formatElapsedMs(363_000)).toBe("6m 3s");
    });

    it("handles a cross-day boundary in the viewing zone (America/Los_Angeles)", () => {
      // 07:59Z on the 17th is 23:59 on the 16th in Los Angeles.
      expect(
        formatMessageTime(
          "2026-12-17T07:59:00Z",
          "en-GB",
          new Date("2026-12-17T20:00:00Z"),
          "America/Los_Angeles",
        ),
      ).toBe("16/12, 23:59");
    });

    it("decides today vs earlier day in the viewing zone, not the host zone", () => {
      // 16:30Z on the 17th is 00:30 on the 18th in Shanghai, while the same
      // instant is still the 17th in UTC.
      expect(
        formatMessageTime(
          "2026-12-17T16:30:00Z",
          "en-GB",
          new Date("2026-12-17T15:00:00Z"),
          "Asia/Shanghai",
        ),
      ).toBe("18/12, 00:30");
    });

    it("decides the year in the viewing zone (2026-01-01 02:00Z → 2025 in Los Angeles)", () => {
      expect(
        formatMessageTime(
          "2026-01-01T02:00:00Z",
          "en-GB",
          new Date("2026-06-01T12:00:00Z"),
          "America/Los_Angeles",
        ),
      ).toBe("31/12/2025, 18:00");
    });

    it("treats an offset-bearing timestamp as that offset, never as UTC", () => {
      const now = new Date("2026-12-17T10:00:00Z");
      expect(
        formatMessageTime("2026-12-17T16:25:00+08:00", "en-GB", now, "Asia/Shanghai"),
      ).toBe(formatMessageTime("2026-12-17T08:25:00Z", "en-GB", now, "Asia/Shanghai"));
    });

    it("falls back to the host zone for an unknown zone name", () => {
      const now = new Date(2026, 10, 22, 20, 0);
      expect(
        formatMessageTime(local(2026, 10, 22, 14, 32), "en-GB", now, "Not/AZone"),
      ).toBe("14:32");
    });
  });
});
