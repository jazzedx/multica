// @vitest-environment node
import { it, expect } from "vitest";
import { boardClock } from "./board-clock";

it("compares day and year in the viewing zone and formats historical evidence", () => {
  const sh = boardClock("en-GB", "Asia/Shanghai");
  const now = Date.parse("2027-01-01T00:00:00Z");
  expect(sh.format("2026-12-31T16:00:00Z", now)).toBe("00:00");
  expect(sh.format("2026-12-31T15:59:00Z", now)).toContain("2026");
  expect(sh.long("2026-12-31T16:00:00Z")).toContain("2027");
  expect(sh.format("not an instant")).toBe("");
  expect(boardClock("en-GB", "invalid").format(now, now)).toBe("00:00");
});
