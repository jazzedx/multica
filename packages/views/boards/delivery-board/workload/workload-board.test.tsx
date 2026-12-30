/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardWorkload, DashboardWorkloadPerson } from "@multica/core/types";

const { workloadCalls, compareProps, downloads, blobs, workloadData } = vi.hoisted(() => ({
  workloadCalls: [] as Array<{ days: number; granularity?: string }>,
  compareProps: [] as Array<{ initialPreset: string }>,
  downloads: [] as string[],
  blobs: [] as Blob[],
  workloadData: { current: null as DashboardWorkload | null },
}));

function person(over: Partial<DashboardWorkloadPerson> = {}): DashboardWorkloadPerson {
  return {
    member_id: "m1",
    user_id: "u1",
    name: "Ada",
    avatar_url: null,
    role: "member",
    issues_created: 1,
    issues_done: 1,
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

vi.mock("./queries", () => ({
  dashboardWorkloadOptions: (_scope: unknown, days: number, _today: string, granularity?: string) => ({
    queryKey: ["dashboard", "workload", "days", days, granularity ?? "day"],
    queryFn: async (): Promise<DashboardWorkload> => {
      workloadCalls.push({ days, granularity });
      if (workloadData.current) return workloadData.current;
      return { from: "2026-12-01T00:00:00Z", to: "2026-12-18T16:00:00Z", days, people: [person()] };
    },
  }),
  dashboardWorkloadCodeOptions: (_scope: unknown, from: string, to: string) => ({
    queryKey: ["dashboard", "workload", "code", from, to],
    queryFn: async () => null,
    enabled: false,
  }),
}));

vi.mock("./workload-plot", () => ({
  WorkloadPlot: ({
    projects,
    loading,
    codeRefreshed,
  }: {
    projects?: React.ReactNode;
    loading?: boolean;
    codeRefreshed?: string;
  }) => (
    <div data-testid="plot" data-loading={loading ? "true" : undefined}>
      Workload plot
      {codeRefreshed ? <span data-testid="plot-code-refreshed">{codeRefreshed}</span> : null}
      {projects}
    </div>
  ),
}));
vi.mock("./workload-trend", () => ({ WorkloadTrendPanel: () => <div data-testid="trend">Trend panel</div> }));
vi.mock("./workload-compare-view", () => ({
  WorkloadCompareView: (props: { initialPreset: string }) => {
    compareProps.push(props);
    return <div data-testid="compare-view">Split comparison</div>;
  },
}));
vi.mock("../../../common/board-select", () => ({
  BoardSelect: () => <div data-testid="project-select" />,
}));
vi.mock("../../../common/segmented-toggle", () => ({
  SegmentedToggle: ({
    options,
    value,
    onChange,
  }: {
    options: ReadonlyArray<readonly [string, string]>;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <div data-testid="range-toggle">
      {options.map(([key, label]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}>
          {label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../use-board-day", () => ({
  useBoardDay: () => ({ calendar: { timeZone: "Asia/Shanghai" }, today: "2026-12-18", refresh: () => {} }),
}));
vi.mock("../../../navigation", () => ({ AppLink: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ issueDetail: () => "#" }),
  issueRouteRef: () => ({}),
}));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (selector: (state: { user: { id: string } }) => unknown) => selector({ user: { id: "u1" } }),
}));
vi.mock("@multica/core/appearance", () => ({ useReducedMotion: () => true }));
vi.mock("@multica/core/projects/queries", () => ({
  projectListOptions: () => ({ queryKey: ["projects"], queryFn: async () => [] }),
}));

vi.mock("../../i18n", async () => {
  const boards = (await import("../../locales/zh-Hans.json")).default;
  return { useBoardsT: () => ({ t: (selector: (dict: typeof boards) => string) => selector(boards) }) };
});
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

import { WorkloadBoard } from "./workload-board";

beforeEach(() => {
  workloadCalls.length = 0;
  compareProps.length = 0;
  downloads.length = 0;
  blobs.length = 0;
  workloadData.current = null;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return "blob:mock";
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });
});

afterEach(cleanup);

function plotLoaded() {
  return waitFor(() => expect(screen.getByTestId("plot")).not.toHaveAttribute("data-loading"));
}

function renderBoard(projectsSection?: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <WorkloadBoard wsId="ws" workspaceName="Vertex AI" projectsSection={projectsSection} />
    </QueryClientProvider>,
  );
}

describe("WorkloadBoard export and compare entry", () => {
  it("exports what the page renders as standalone HTML for the selected range", async () => {
    renderBoard();
    await plotLoaded();
    expect(screen.getByRole("button", { name: "导出数据" })).toBeInTheDocument();
    expect(screen.queryByText("趋势分析")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "导出数据" }));
    expect(blobs).toHaveLength(1);
    const html = await blobs[0]!.text();
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("Workload plot");
    expect(html).toContain("Trend panel");
    expect(html).toContain("Ada");
    // Export controls themselves are not part of the exported page.
    expect(html).not.toContain("导出数据");
    expect(downloads.at(-1)).toContain("project-delivery-7d");
  });

  it("opens on 7 days and follows the selected time range", async () => {
    renderBoard();
    await plotLoaded();
    expect(workloadCalls.at(-1)?.days).toBe(7);

    fireEvent.click(screen.getByRole("button", { name: "30 天" }));
    await waitFor(() => expect(workloadCalls.at(-1)?.days).toBe(30));
    await plotLoaded();

    // The "daily" range is today only, so it asks for hourly buckets.
    fireEvent.click(screen.getByRole("button", { name: "每日" }));
    await waitFor(() => expect(workloadCalls.at(-1)).toEqual({ days: 1, granularity: "hour" }));
    await plotLoaded();

    fireEvent.click(screen.getByRole("button", { name: "30 天" }));
    await waitFor(() => expect(workloadCalls.at(-1)).toEqual({ days: 30, granularity: undefined }));
    await plotLoaded();

    fireEvent.click(screen.getByRole("button", { name: "导出数据" }));
    expect(downloads.at(-1)).toContain("project-delivery-30d");
  });

  it("switches to the split comparison mode and exports the comparison view", async () => {
    renderBoard();
    await plotLoaded();

    fireEvent.click(screen.getByRole("button", { name: "对比分析" }));
    expect(screen.getByTestId("compare-view")).toBeInTheDocument();
    expect(screen.queryByTestId("plot")).not.toBeInTheDocument();
    expect(compareProps.at(-1)?.initialPreset).toBe("this-week-last-week");
    expect(screen.getByRole("button", { name: "退出对比" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "导出数据" }));
    const html = await blobs.at(-1)!.text();
    expect(html).toContain("Split comparison");
    expect(html).not.toContain("Workload plot");
    expect(downloads.at(-1)).toContain("project-delivery-compare");

    fireEvent.click(screen.getByRole("button", { name: "退出对比" }));
    expect(screen.getByTestId("plot")).toBeInTheDocument();
  });
});

describe("WorkloadBoard reference cost", () => {
  it("shows the estimated token cost per member in the member detail table", async () => {
    workloadData.current = {
      from: "2026-12-01T00:00:00Z", to: "2026-12-18T16:00:00Z", days: 7,
      people: [person({ user_id: "u1", tokens: 1_100_000, unpriced_records: 1 })],
      usage_by_model: [{
        user_id: "u1", project_id: null, provider: "anthropic", model: "claude-opus-5", failed: false,
        input_tokens: 1_000_000, output_tokens: 100_000, cache_read_tokens: 0, cache_write_tokens: 0,
        cost_usd_ticks: 0, uncosted_input_tokens: 1_000_000, uncosted_output_tokens: 100_000,
        uncosted_cache_read_tokens: 0, uncosted_cache_write_tokens: 0,
      }],
    };
    renderBoard();
    await plotLoaded();
    expect(screen.getByRole("button", { name: "参考费用" })).toBeInTheDocument();
    // claude-opus-5: $5 input + $25 output per million → $7.50, shown both
    // as the cost card headline and in the member's row cell.
    expect(screen.getAllByText("$7.50").length).toBeGreaterThanOrEqual(2);
  });
});

describe("WorkloadBoard roster scrolling", () => {
  it("keeps the header and the names in view on an opaque background, tint included", async () => {
    renderBoard();
    await plotLoaded();
    const headers = screen.getAllByRole("columnheader");
    for (const header of headers) expect(header).toHaveClass("sticky", "top-0", "bg-surface");
    // The corner stays above both the other headers and the names.
    expect(headers[0]).toHaveClass("left-0", "z-20");
    expect(headers[1]).not.toHaveClass("left-0");

    const expand = screen.getByRole("button", { name: /Ada/ });
    fireEvent.click(expand);
    const cell = expand.closest("td");
    expect(cell).toHaveClass("sticky", "bg-surface", "from-surface-hover/40");
  });

  it("exports the roster without its height cap", async () => {
    renderBoard();
    await plotLoaded();
    expect(screen.getByRole("table").parentElement).toHaveAttribute("data-export-full-height");
    fireEvent.click(screen.getByRole("button", { name: "导出数据" }));
    const html = await blobs[0]!.text();
    expect(html).toContain("[data-export-full-height] { max-height: none !important; }");
  });
});

describe("WorkloadBoard header and code refresh", () => {
  it("drops the range hint and moves the code refresh time into the overview", async () => {
    workloadData.current = {
      from: "2026-12-12T00:00:00Z", to: "2026-12-18T16:00:00Z", days: 7,
      people: [person()],
      code_status: "ok",
      code_refreshed_at: "2026-12-18T00:00:00Z",
    };
    renderBoard();
    await plotLoaded();
    expect(screen.queryByText(/按任务驱动人归属/)).not.toBeInTheDocument();
    expect(screen.getByTestId("plot-code-refreshed")).toHaveTextContent("代码数据刷新于");
    expect(screen.queryByText(/代码数据刷新于/, { selector: "p" })).not.toBeInTheDocument();
  });
});

describe("WorkloadBoard section order", () => {
  const follows = (first: HTMLElement, second: HTMLElement) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

  it("puts the projects beside the gauge while loading, on the board and in compare mode", async () => {
    renderBoard(<input aria-label="projects" />);
    const projects = screen.getByLabelText("projects");
    const loadingPlot = screen.getByTestId("plot");
    expect(loadingPlot).toHaveAttribute("data-loading", "true");
    expect(loadingPlot).toContainElement(projects);
    expect(screen.getByRole("status")).toHaveTextContent("正在统计工作量");
    expect(screen.getByRole("status")).not.toContainElement(projects);
    fireEvent.change(projects, { target: { value: "draft" } });

    await waitFor(() => expect(screen.getByTestId("plot")).not.toHaveAttribute("data-loading"));
    expect(screen.getByTestId("plot")).toContainElement(projects);
    expect(follows(screen.getAllByTestId("range-toggle")[0]!, screen.getByTestId("plot"))).toBe(true);

    // A range change reloads the overview without remounting the projects.
    fireEvent.click(screen.getByRole("button", { name: "30 天" }));
    await waitFor(() => expect(workloadCalls.at(-1)?.days).toBe(30));
    await waitFor(() => expect(screen.getByTestId("plot")).not.toHaveAttribute("data-loading"));
    expect(screen.getByLabelText("projects")).toBe(projects);
    expect(projects).toHaveValue("draft");

    fireEvent.click(screen.getByRole("button", { name: "对比分析" }));
    expect(follows(screen.getByLabelText("projects"), screen.getByTestId("compare-view"))).toBe(true);
  });
});

describe("WorkloadBoard output by day", () => {
  it("shows the day on which a task created earlier was finished", async () => {
    const point = { reopened: 0, blocked: 0, remaining: 1, priority_score_created: 0, priority_score_completed: 0 };
    workloadData.current = {
      from: "2026-12-12T00:00:00Z", to: "2026-12-18T16:00:00Z", days: 7, granularity: "day",
      people: [person({ issues_created: 0, issues_done: 0, issues_completed: 1, issues_carried: 1 })],
      daily: [
        { ...point, date: "2026-12-17", created: 0, completed: 0 },
        { ...point, date: "2026-12-18", created: 0, completed: 1 },
      ],
    };
    renderBoard();
    const panel = await screen.findByRole("region", { name: "每日新建与完成" });
    expect([...panel.querySelectorAll("tbody tr")].map((row) => row.textContent)).toEqual(["12-1801", "12-1700"]);
  });
});

describe("WorkloadBoard column definitions", () => {
  it("describes every roster column on an element the keyboard can reach", async () => {
    renderBoard();
    await plotLoaded();
    const roster = screen.getByRole("columnheader", { name: "新建任务" }).closest("table")!;
    const headers = [...roster.querySelectorAll("th")];
    expect(headers).toHaveLength(11);
    for (const header of headers) {
      const trigger = header.querySelector<HTMLElement>("[aria-describedby]")!;
      expect(trigger.tabIndex).toBe(0);
      expect(trigger).toHaveAccessibleDescription(/.{10,}/);
    }
    expect(screen.getByRole("button", { name: "智能体运行次数" })).toHaveAccessibleDescription(/一个任务可以运行多次/);
    expect(screen.getByRole("button", { name: "任务完成率" })).toHaveAccessibleDescription(/已取消的任务仍算在分母里/);
  });
});
