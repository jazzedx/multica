import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNREAD_HIGHLIGHT_MS } from "../utils/unread-landing";
import { useUnreadHighlight } from "./use-unread-highlight";

const app = vi.hoisted(() => ({ foreground: true }));
vi.mock("../../common/use-app-foreground", () => ({ useAppForeground: () => app.foreground }));

const IDS = new Set(["comment-1"]);
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  app.foreground = true;
});
afterEach(() => vi.useRealTimers());

function render() {
  return renderHook(({ issueId }) => useUnreadHighlight(issueId, true), { initialProps: { issueId: "issue-1" } });
}

describe("useUnreadHighlight", () => {
  it("ends 60 seconds after the issue opened, however late the landing was", () => {
    const { result } = render();
    advance(20_000);
    act(() => result.current.show(IDS));
    expect(result.current.highlight?.ids).toBe(IDS);
    advance(39_999);
    expect(result.current.highlight).not.toBeNull();
    advance(1);
    expect(result.current.highlight).toBeNull();
  });

  it("starts the countdown only once the app is in the foreground, and never restarts it", () => {
    app.foreground = false;
    const { result, rerender } = render();
    act(() => result.current.show(IDS));
    advance(5 * UNREAD_HIGHLIGHT_MS);
    expect(result.current.highlight).toMatchObject({ ids: IDS, expiresAt: null });

    app.foreground = true;
    rerender({ issueId: "issue-1" });
    advance(30_000);
    app.foreground = false;
    rerender({ issueId: "issue-1" });
    app.foreground = true;
    rerender({ issueId: "issue-1" });
    advance(29_999);
    expect(result.current.highlight).not.toBeNull();
    advance(1);
    expect(result.current.highlight).toBeNull();
  });

  it("does not come back on a later landing of the same visit", () => {
    const { result } = render();
    act(() => result.current.show(IDS));
    act(() => result.current.highlight!.onDismiss());
    act(() => result.current.show(IDS));
    expect(result.current.highlight).toBeNull();
  });

  it("starts over for each issue the page shows", () => {
    const { result, rerender } = render();
    act(() => result.current.show(IDS));
    advance(50_000);
    rerender({ issueId: "issue-2" });
    expect(result.current.highlight).toBeNull();
    act(() => result.current.show(IDS));
    advance(59_999);
    expect(result.current.highlight).not.toBeNull();
    advance(1);
    expect(result.current.highlight).toBeNull();
    rerender({ issueId: "issue-1" });
    act(() => result.current.show(IDS));
    expect(result.current.highlight).not.toBeNull();
  });
});
