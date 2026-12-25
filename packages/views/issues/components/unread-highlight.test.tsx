import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { UnreadDivider, UnreadHighlightChrome, UnreadHighlightProgress } from "./unread-highlight";
import { UNREAD_HIGHLIGHT_MS } from "../utils/unread-landing";

const NOW = new Date("2026-06-01T12:00:00Z").getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("UnreadDivider", () => {
  it("announces the unread update count", () => {
    const { rerender } = renderWithI18n(<UnreadDivider count={1} />);
    expect(screen.getByText("1 unread update below")).toBeInTheDocument();
    expect(document.querySelector("[data-unread-divider]")).toHaveAttribute("role", "separator");

    rerender(<UnreadDivider count={3} />);
    expect(screen.getByText("3 unread updates below")).toBeInTheDocument();
  });
});

describe("UnreadHighlightChrome", () => {
  it("counts down every second from 60s and shows the Unread badge", () => {
    renderWithI18n(<UnreadHighlightChrome expiresAt={NOW + UNREAD_HIGHLIGHT_MS} onDismiss={() => {}} />);
    const countdown = document.querySelector("[data-unread-countdown]")!;
    expect(countdown).toHaveTextContent("Unread · clears in 60s");
    expect(document.querySelector("[data-unread-badge]")).toHaveTextContent("Unread");

    act(() => { vi.advanceTimersByTime(1000); });
    expect(countdown).toHaveTextContent("Unread · clears in 59s");

    act(() => { vi.advanceTimersByTime(30_000); });
    expect(countdown).toHaveTextContent("Unread · clears in 29s");
  });

  it("turns amber in the last 10 seconds", () => {
    renderWithI18n(<UnreadHighlightChrome expiresAt={NOW + UNREAD_HIGHLIGHT_MS} onDismiss={() => {}} />);
    const countdown = document.querySelector("[data-unread-countdown]")!;
    expect(countdown.className).not.toContain("bg-warning");

    act(() => { vi.advanceTimersByTime(50_000); });
    expect(countdown).toHaveTextContent("Unread · clears in 10s");
    // The page colour stays readable on --warning in both themes; --foreground does not.
    expect(countdown).toHaveClass("bg-warning", "text-background");
  });

  it("stays at the full time while the countdown has not started", () => {
    renderWithI18n(<UnreadHighlightChrome expiresAt={null} onDismiss={() => {}} />);
    act(() => { vi.advanceTimersByTime(90_000); });
    expect(document.querySelector("[data-unread-countdown]")).toHaveTextContent("Unread · clears in 60s");
  });

  it("lets the reader mark the unread highlight read early", () => {
    const onDismiss = vi.fn();
    renderWithI18n(<UnreadHighlightChrome expiresAt={NOW + UNREAD_HIGHLIGHT_MS} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole("button", { name: "Mark as read" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

describe("UnreadHighlightProgress", () => {
  it("shrinks with the countdown and turns amber in the last 10 seconds", () => {
    renderWithI18n(<UnreadHighlightProgress expiresAt={NOW + UNREAD_HIGHLIGHT_MS} />);
    const bar = document.querySelector("[data-unread-progress] [role='progressbar'] > div") as HTMLElement;
    expect(bar.style.width).toBe("100%");
    expect(bar.className).not.toContain("bg-warning");

    act(() => { vi.advanceTimersByTime(30_000); });
    expect(bar.style.width).toBe("50%");

    act(() => { vi.advanceTimersByTime(21_000); });
    expect(bar.className).toContain("bg-warning");
  });
});
