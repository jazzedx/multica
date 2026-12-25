// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useReducedMotion } from "@multica/core/appearance";
import { BoardLiveSync } from "./board-live-sync";

vi.mock("@multica/core/appearance", () => ({ useReducedMotion: vi.fn(() => true) }));
vi.mock("./use-board-clock", () => ({ useBoardClock: () => ({ format: () => "10:00" }) }));
vi.mock("./i18n", () => ({ useBoardsT: () => ({ t: () => "Refresh" }) }));

const start = Date.parse("2026-10-10T00:00:00Z");
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  vi.mocked(useReducedMotion).mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("stops the hourglass immediately when motion is reduced during a refresh", () => {
  vi.mocked(useReducedMotion).mockReturnValue(false);
  const props = { variant: "pipeline" as const, updatedAt: start, syncing: true, onRefresh: vi.fn() };
  const { rerender } = render(<BoardLiveSync {...props} />);
  const button = screen.getByRole("button");
  const spinning = () => button.querySelector("svg")?.getAttribute("class")?.includes("animate-spin");
  expect(spinning()).toBe(true);

  vi.mocked(useReducedMotion).mockReturnValue(true);
  rerender(<BoardLiveSync {...props} />);
  expect(spinning()).toBe(false);
  expect(button.getAttribute("aria-busy")).toBe("true");
});

it("retries on the next minute after an unchanged timestamp and avoids duplicate clicks", () => {
  const refresh = vi.fn();
  const props = { variant: "ops" as const, updatedAt: start, syncing: false, onRefresh: refresh };
  const { rerender } = render(<BoardLiveSync {...props} />);
  advance(60_000);
  expect(refresh).toHaveBeenCalledTimes(1);
  advance(59_000);
  expect(refresh).toHaveBeenCalledTimes(1);
  advance(1_000);
  expect(refresh).toHaveBeenCalledTimes(2);
  rerender(<BoardLiveSync {...props} syncing />);
  fireEvent.click(screen.getByRole("button"));
  advance(64_000);
  expect(refresh).toHaveBeenCalledTimes(2);
  rerender(<BoardLiveSync {...props} updatedAt={Date.now()} />);
  advance(59_000);
  fireEvent.click(screen.getByRole("button"));
  advance(1_000);
  expect(refresh).toHaveBeenCalledTimes(3);
});

it("pauses while hidden and catches up once when visible", () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const refresh = vi.fn();
  const { unmount } = render(<BoardLiveSync variant="delivery" updatedAt={start} syncing={false} onRefresh={refresh} />);
  advance(600_000);
  expect(refresh).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  advance(1_000);
  expect(refresh).toHaveBeenCalledTimes(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("honors a custom refresh interval", () => {
  const refresh = vi.fn();
  render(<BoardLiveSync variant="platform" updatedAt={start} syncing={false} onRefresh={refresh} intervalMs={180_000} />);
  advance(60_000);
  expect(refresh).not.toHaveBeenCalled();
  advance(119_000);
  expect(refresh).not.toHaveBeenCalled();
  advance(1_000);
  expect(refresh).toHaveBeenCalledTimes(1);
});
