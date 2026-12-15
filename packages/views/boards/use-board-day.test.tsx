// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { boardCalendar } from "./board-calendar";
import { useBoardDay } from "./use-board-day";

vi.mock("../common/use-viewing-timezone", () => ({ useViewingTimezone: () => "Asia/Shanghai" }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("advances an open board at the viewer's midnight, including after sleep", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T15:59:59Z"));
  const { result, unmount } = renderHook(useBoardDay);
  expect(result.current.today).toBe("2026-12-15");
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(result.current.today).toBe("2026-12-16");
  vi.setSystemTime(new Date("2026-12-18T16:02:00Z"));
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(result.current.today).toBe("2026-12-19");
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("uses half-open calendar days over spring and fall clock changes", () => {
  const la = boardCalendar("America/Los_Angeles");
  expect(la.range("2026-03-08", "2026-03-08")).toEqual({
    since: "2026-03-08T08:00:00.000Z",
    until: "2026-03-09T07:00:00.000Z",
  });
  expect(la.range("2026-11-01", "2026-11-01")).toEqual({
    since: "2026-11-01T07:00:00.000Z",
    until: "2026-11-02T08:00:00.000Z",
  });
  expect(() => la.start("2026-02-31")).toThrow();
  expect(boardCalendar("not/a/zone").timeZone).toBe("UTC");
});
