/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DashboardWorkload, DashboardWorkloadPerson } from "@multica/core/types";

const { requests } = vi.hoisted(() => ({ requests: [] as Array<{ from: string; to: string }> }));

function person(over: Partial<DashboardWorkloadPerson> = {}): DashboardWorkloadPerson {
  return {
    member_id: "m1",
    user_id: "u1",
    name: "Ada",
    avatar_url: null,
    role: "member",
    issues_created: 0,
    issues_done: 0,
    issues_active: 0,
    issues_assigned: 0,
    comments: 0,
    runs: 0,
    runs_failed: 0,
    agents: 0,
    run_seconds: 0,
    tokens: 0,
    cost_usd_ticks: 0,
    prs_merged: 0,
    additions: 0,
    deletions: 0,
    ...over,
  };
}

function issue(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    identifier: "VTX-" + id,
    title: "Task " + id,
    status: "todo",
    status_category: "unstarted",
    priority: "none",
    priority_weight: 1,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...over,
  };
}

function payload(from: string, to: string, people: DashboardWorkloadPerson[]): DashboardWorkload {
  return { from, to, days: 1, people };
}

vi.mock("./queries", () => ({
  dashboardWorkloadRangeOptions: (_scope: unknown, from: string, to: string) => ({
    queryKey: ["dashboard", "workload", "range", from, to],
    queryFn: async () => {
      requests.push({ from, to });
      // The range is resolved to UTC instants in the viewer's zone; `to` is
      // the exclusive next midnight, so its UTC date is the last included day.
      const day = to.slice(0, 10);
      if (day === "2026-12-17") {
        return payload(from, to, [
          person({
            issues_created: 2,
            issues_done: 1,
            issues_reopened: 0,
            recent_issues: [issue("1", { status: "todo", status_category: "unstarted", priority: "low" })] as never,
          }),
        ]);
      }
      if (day === "2026-12-18") {
        return payload(from, to, [
          person({
            issues_created: 5,
            issues_done: 3,
            tokens: 250,
            issues_reopened: 2,
            recent_issues: [
              issue("1", { status: "done", status_category: "done", priority: "high" }),
              issue("2", { status: "in_progress", status_category: "started" }),
            ] as never,
          }),
        ]);
      }
      return payload(from, to, [person({ issues_created: 1 })]);
    },
    enabled: !!from && !!to,
  }),
}));

vi.mock("../../../i18n", async () => {
  const zh = (await import("../../../locales/zh-Hans/overview.json")).default;
  const translate = (selector: (dict: Record<string, string>) => string, vars?: Record<string, string>) => {
    let out = selector(zh as Record<string, string>) ?? "";
    for (const [key, value] of Object.entries(vars ?? {})) out = out.replaceAll(`{{${key}}}`, value);
    return out;
  };
  return {
    useT: () => ({ t: translate }),
    useLocale: () => "zh-Hans",
  };
});

import { WorkloadCompareView } from "./workload-compare-view";

afterEach(cleanup);

function renderCompare(initialPreset: "today-yesterday" | "this-week-last-week" | "this-month-last-month" = "today-yesterday") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <WorkloadCompareView
        scope={{ wsId: "ws", viewerId: "u1", timeZone: "Asia/Shanghai", projectId: null }}
        today="2026-12-18"
        initialPreset={initialPreset}
        unknownLabel="未归属"
      />
    </QueryClientProvider>,
  );
}

describe("WorkloadCompareView", () => {
  it("renders two split panes that each load their own range and lists the differences", async () => {
    renderCompare("today-yesterday");
    expect(screen.getByRole("region", { name: "基准" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "对比" })).toBeInTheDocument();
    const dates = screen.getAllByDisplayValue("2026-12-17");
    expect(dates.length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue("2026-12-18").length).toBeGreaterThan(0);

    await waitFor(() => expect(screen.getByText("数据差异")).toBeInTheDocument());
    await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(2));
    // Both panes load independently: one request per range.
    expect(requests.some((request) => request.to.startsWith("2026-12-17"))).toBe(true);
    expect(requests.some((request) => request.to.startsWith("2026-12-18"))).toBe(true);

    // Summary metric diff: created went from 2 to 5 on the right pane.
    expect(screen.getAllByText("新建任务").length).toBeGreaterThan(0);
    // Tasks created in each range: task 1 shows up in both mocked ranges, task 2
    // only in the compared one. Nothing claims a change between the ranges.
    expect(screen.getByText("各区间新建的任务")).toBeInTheDocument();
    expect(screen.getByText("VTX-2")).toBeInTheDocument();
    expect(screen.getByText("两个区间都有")).toBeInTheDocument();
    expect(screen.getAllByText("仅对比").length).toBeGreaterThan(0);
    expect(screen.queryByText("变化")).not.toBeInTheDocument();
  });

  it("colours a rise by what it means: reopened tasks as worse, tokens as neither", async () => {
    renderCompare("today-yesterday");
    const diffCell = async (metric: string) => {
      const header = await screen.findByRole("rowheader", { name: metric });
      return header.closest("tr")!.querySelectorAll("td")[2]!;
    };
    expect(await diffCell("新建任务")).toHaveClass("text-success");
    expect(await diffCell("重新打开的任务")).toHaveClass("text-destructive");
    expect(await diffCell("Token 用量")).toHaveClass("text-muted-foreground");
  });

  it("switches both ranges when a quick preset is chosen", async () => {
    renderCompare("today-yesterday");
    fireEvent.click(screen.getByRole("button", { name: "对比本周至今与上周同期" }));
    // 2026-12-18 is a Friday: this week is Mon 12-14..today, and the baseline
    // the same Monday-to-Friday span of last week, 12-07..12-11.
    expect(screen.getAllByDisplayValue("2026-12-07").length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue("2026-12-11").length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue("2026-12-14").length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByText("数据差异")).toBeInTheDocument());
  });

  it("lets each pane pick its own time range", async () => {
    renderCompare("today-yesterday");
    await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(2));
    const inputs = screen.getAllByDisplayValue("2026-12-17");
    fireEvent.change(inputs[0]!, { target: { value: "2026-12-15" } });
    expect(screen.getAllByDisplayValue("2026-12-15").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "对比今天与昨天" })).toHaveAttribute("aria-pressed", "false");
  });
});
