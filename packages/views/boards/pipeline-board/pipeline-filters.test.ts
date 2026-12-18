// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { usePipelineFilters } from "./pipeline-filters";

const nav = {
  pathname: "/boards/pipeline",
  searchParams: new URLSearchParams("page=2&per_page=10&commit_page=3&commit_per_page=50"),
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
  it("reads merge and commit paging from the URL", () => {
    const { result } = renderHook(() => usePipelineFilters());
    expect(result.current.page).toBe(2);
    expect(result.current.perPage).toBe(10);
    expect(result.current.commitPage).toBe(3);
    expect(result.current.commitPerPage).toBe(50);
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

  it("resets the commit page when the commit page size changes but keeps the merge page", () => {
    const { result } = renderHook(() => usePipelineFilters());
    nav.replaceSearch.mockClear();
    result.current.update({ commit_per_page: "20", commit_page: null });
    const params = nav.replaceSearch.mock.calls[0]?.[0] as URLSearchParams;
    expect(params.get("commit_per_page")).toBe("20");
    expect(params.has("commit_page")).toBe(false);
    expect(params.get("page")).toBe("2");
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
