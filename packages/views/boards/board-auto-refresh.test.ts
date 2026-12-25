// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  BOARD_AUTO_REFRESH_MS,
  autoRefreshDue,
  autoRefreshProgress,
  autoRefreshSecondsLeft,
} from "./board-auto-refresh";

describe("board auto refresh", () => {
  const t0 = 1_700_000_000_000;

  it("progress climbs to 1 across the interval", () => {
    expect(autoRefreshProgress(t0, t0)).toBe(0);
    expect(autoRefreshProgress(t0, t0 + BOARD_AUTO_REFRESH_MS / 2)).toBe(0.5);
    expect(autoRefreshProgress(t0, t0 + BOARD_AUTO_REFRESH_MS)).toBe(1);
    expect(autoRefreshProgress(t0, t0 + BOARD_AUTO_REFRESH_MS * 2)).toBe(1);
  });

  it("countdown rounds up to whole seconds", () => {
    expect(autoRefreshSecondsLeft(t0, t0 + 1000)).toBe(59);
    expect(autoRefreshSecondsLeft(t0, t0 + BOARD_AUTO_REFRESH_MS - 1)).toBe(1);
    expect(autoRefreshSecondsLeft(t0, t0 + BOARD_AUTO_REFRESH_MS)).toBe(0);
  });

  it("due at or past interval", () => {
    expect(autoRefreshDue(t0, t0 + BOARD_AUTO_REFRESH_MS - 1)).toBe(false);
    expect(autoRefreshDue(t0, t0 + BOARD_AUTO_REFRESH_MS)).toBe(true);
  });
});