// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { usePipelineFilters } from "./pipeline-filters";

const nav = {
  pathname: "/boards/pipeline",
  searchParams: new URLSearchParams("page=2&per_page=10&commit_page=3&origin=multica&author=ann&group=author"),
  replace: vi.fn(),
  replaceSearch: vi.fn(),
};

vi.mock("../../navigation", () => ({
  useNavigation: () => nav,
}));
vi.mock("../use-board-day", () => ({
  useBoardDay: () => ({
    today: "2026-12-18",
    calendar: {
      timeZone: "Asia/Shanghai",
      range: (since: string, until: string) => ({ since, until }),
    },
  }),
}));

describe("usePipelineFilters", () => {
  it("reads paging, origin, member and grouping filters from the URL", () => {
    const { result } = renderHook(() => usePipelineFilters());
    expect(result.current.page).toBe(2);
    // Both lists share one page size.
    expect(result.current.perPage).toBe(10);
    expect(result.current.commitPage).toBe(3);
    expect(result.current.originFilter).toBe("multica");
    expect(result.current.author).toBe("ann");
    expect(result.current.groupByAuthor).toBe(true);
  });

  it("ignores an origin value the board does not know", () => {
    nav.searchParams = new URLSearchParams("origin=made_up");
    const { result } = renderHook(() => usePipelineFilters());
    expect(result.current.originFilter).toBe("all");
    nav.searchParams = new URLSearchParams("page=2&per_page=10&commit_page=3");
  });

  it("publishes filter changes through replaceSearch so page numbers apply in the same event", () => {
    const { result } = renderHook(() => usePipelineFilters());
    nav.replaceSearch.mockClear();
    nav.replace.mockClear();
    result.current.update({ page: "4" });
    expect(nav.replaceSearch).toHaveBeenCalledTimes(1);
    const params = nav.replaceSearch.mock.calls[0]?.[0] as URLSearchParams;
    expect(params.get("page")).toBe("4");
    expect(params.get("per_page")).toBe("10");
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("restarts both lists when the shared page size or the origin filter changes", () => {
    const { result } = renderHook(() => usePipelineFilters());
    nav.replaceSearch.mockClear();
    result.current.update({ per_page: "20" });
    let params = nav.replaceSearch.mock.calls[0]?.[0] as URLSearchParams;
    expect(params.get("per_page")).toBe("20");
    expect(params.has("page")).toBe(false);
    expect(params.has("commit_page")).toBe(false);

    nav.replaceSearch.mockClear();
    result.current.update({ origin: "multica" });
    params = nav.replaceSearch.mock.calls[0]?.[0] as URLSearchParams;
    expect(params.get("origin")).toBe("multica");
    expect(params.has("page")).toBe(false);
    expect(params.has("commit_page")).toBe(false);
  });

  it("removes the origin filter when it goes back to all", () => {
    const { result } = renderHook(() => usePipelineFilters());
    nav.replaceSearch.mockClear();
    result.current.update({ origin: null });
    const params = nav.replaceSearch.mock.calls[0]?.[0] as URLSearchParams;
    expect(params.has("origin")).toBe(false);
  });

  it("resets both pages when the date range changes", () => {
    const { result } = renderHook(() => usePipelineFilters());
    nav.replaceSearch.mockClear();
    result.current.update({ days: "30" });
    const params = nav.replaceSearch.mock.calls[0]?.[0] as URLSearchParams;
    expect(params.has("page")).toBe(false);
    expect(params.has("commit_page")).toBe(false);
    expect(params.get("days")).toBe("30");
  });
});
