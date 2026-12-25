import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WHATS_NEW_RELEASES } from "./releases";
import { useWhatsNew } from "./use-whats-new";

vi.mock("@multica/core/auth", () => ({ useAuthStore: () => null }));

it("announces every upstream highlight except the withdrawn @ menu tabs", () => {
  const { result } = renderHook(() => useWhatsNew());
  const shown = result.current.visible.flatMap((release) => release.highlights.map((h) => h.id));
  const upstream = WHATS_NEW_RELEASES.flatMap((release) => release.highlights.map((h) => h.id));
  expect(upstream).toContain("mention-tabs");
  expect([...shown].sort()).toEqual(upstream.filter((id) => id !== "mention-tabs").sort());
});
