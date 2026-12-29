import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { configStore } from "@multica/core/config";
import { WHATS_NEW_RELEASES } from "./releases";
import { useWhatsNew } from "./use-whats-new";

vi.mock("@multica/core/auth", () => ({ useAuthStore: () => null }));

afterEach(() => configStore.setState({ passwordAuth: false }));

it("announces every upstream highlight except the withdrawn @ menu tabs", () => {
  const latest = WHATS_NEW_RELEASES[0]!;
  const removedHighlight = { ...latest.highlights[0]!, id: "mention-tabs" };
  const withWithdrawn = [{ ...latest, highlights: [...latest.highlights, removedHighlight] }, ...WHATS_NEW_RELEASES.slice(1)];
  const { result } = renderHook(() => useWhatsNew(withWithdrawn));
  const shown = result.current.visible.flatMap((release) => release.highlights.map((h) => h.id));
  const upstream = WHATS_NEW_RELEASES.flatMap((release) => release.highlights.map((h) => h.id));
  expect([...shown].sort()).toEqual(upstream.filter((id) => id !== "mention-tabs").sort());
});

it("shows two-step verification only in upstream sign-in mode", () => {
  const { result } = renderHook(() => useWhatsNew());
  const visibleIds = () => result.current.visible.flatMap((release) => release.highlights.map((h) => h.id));
  expect(visibleIds()).toContain("two-step-verification");

  act(() => configStore.setState({ passwordAuth: true }));
  expect(visibleIds()).not.toContain("two-step-verification");
});
