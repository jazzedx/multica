// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import {
  boardSearchToDrop,
  readUsageLocation,
  usageDaysSearch,
  usageLevelSearch,
  useSearchState,
} from "./search-state";

function adapter(search: string): NavigationAdapter {
  return {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    pathname: "/acme/overview",
    searchParams: new URLSearchParams(search),
    hash: "",
    getShareableUrl: (path) => path,
  };
}

describe("usage drill-down in the URL", () => {
  it("restores the drill-down level, range and breakdown from the URL", () => {
    expect(readUsageLocation(new URLSearchParams(
      "board=usage&usage_project=p1&usage_issue=i1&usage_roles=1&usage_days=90&usage_by=project",
    ))).toEqual({ projectId: "p1", issueId: "i1", showRoles: true, days: 90, breakdown: "project" });
    // A level without its parent, or an unknown range, falls back.
    expect(readUsageLocation(new URLSearchParams("usage_issue=i1&usage_roles=1&usage_days=12")))
      .toEqual({ projectId: null, issueId: null, showRoles: false, days: 30, breakdown: "agent" });
  });

  it("pushes a drill-down step so Back goes up one level, and replaces toggles", () => {
    const nav = adapter("board=usage&usage_project=p1");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NavigationProvider value={nav}>{children}</NavigationProvider>
    );
    const { result } = renderHook(() => useSearchState(), { wrapper });
    act(() => result.current.update(usageLevelSearch({ projectId: "p1", issueId: "i1", showRoles: false }), "push"));
    expect(nav.push).toHaveBeenCalledWith("/acme/overview?board=usage&usage_project=p1&usage_issue=i1");
    act(() => result.current.update(usageDaysSearch(7), "replace"));
    expect(nav.replace).toHaveBeenCalledWith("/acme/overview?board=usage&usage_project=p1&usage_days=7");
    act(() => result.current.update(usageLevelSearch({ projectId: null, issueId: "i1", showRoles: true }), "push"));
    expect(nav.push).toHaveBeenLastCalledWith("/acme/overview?board=usage");
  });

  it("keeps the state locally without navigation", () => {
    const { result } = renderHook(() => useSearchState());
    act(() => result.current.update({ mission: "m1" }, "replace"));
    expect(result.current.params.get("mission")).toBe("m1");
  });

  it("drops another board's parameters when switching boards", () => {
    expect(boardSearchToDrop("usage")).toEqual(["mission"]);
    expect(boardSearchToDrop("missions")).toContain("usage_project");
  });
});
