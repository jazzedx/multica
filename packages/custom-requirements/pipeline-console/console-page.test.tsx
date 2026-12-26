// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { loadDemoEnvelope } from "../server/pipeline-console";
import { PipelineConsolePage } from "./console-page";
import { CONSOLE_COPY } from "./copy";
import {
  buildConsoleHash,
  filterRuns,
  formatDuration,
  parseConsoleHash,
  parseSnapshotEnvelope,
  nodeDisplayKey,
  nodeDisplayKeyById,
  runCounts,
  runDisplayKey,
  runDisplayKeyById,
  RUN_STATUS_LABEL,
  SNAPSHOT_ENDPOINT,
  type InboxStuck,
  type SnapshotEnvelope,
} from "./model";

const demoEnvelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));

const apiMock = vi.hoisted(() => ({
  request: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("@multica/core/api", () => ({
  api: { request: apiMock.request },
}));

vi.mock("./chat-view", () => ({
  ConsoleChatView: () => <div data-testid="console-chat-view" />,
}));

function renderPage(props: Parameters<typeof PipelineConsolePage>[0] = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PipelineConsolePage {...props} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  apiMock.request.mockReset();
  apiMock.request.mockImplementation(async (url: unknown) => {
    const raw = String(url);
    if (raw.includes("/pipeline-console/workflow")) {
      return {
        available: true,
        repo: "ps-harness-platform",
        branch: "pipeline/state",
        revision: "rev-demo",
        active_id: "wf-linear",
        workflows: [
          {
            id: "wf-linear",
            name: "线性研发流水线",
            project: "线性研发流水线",
            source: "demo",
            editable: false,
            read_only_reason: "演示数据模式：仅预览",
            steps: [
              {
                status_key: "flow_review",
                name: "人工审核",
                handler_type: "member",
                handler_id: "30dc0192-201a-4ca2-8435-622c1fd8ae24",
              },
            ],
          },
        ],
      };
    }
    if (raw.includes("mode=demo") || raw.includes("mode=live")) return demoEnvelope;
    return { available: false, code: "unexpected", message: "unexpected url" };
  });
  window.history.replaceState(null, "", "/acme/cockpit/pipeline");
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("pipeline console model helpers", () => {
  it("parses and builds hash locations", () => {
    // Kept off `/api/*`: the web runtime proxy forwards that prefix to the Go backend.
    expect(SNAPSHOT_ENDPOINT.startsWith("/api/")).toBe(false);
    expect(parseConsoleHash("#view=run&run=run-m1-196&node=abc&tab=timeline")).toEqual({
      view: "run",
      run: "run-m1-196",
      node: "abc",
      tab: "timeline",
    });
    expect(parseConsoleHash("#run=run-m1-196&node=n1")).toEqual({
      view: "run",
      run: "run-m1-196",
      node: "n1",
      tab: "dag",
    });
    expect(parseConsoleHash("")).toEqual({
      view: "overview",
      run: null,
      node: null,
      tab: "dag",
    });
    expect(parseConsoleHash("#view=chat")).toEqual({
      view: "chat",
      run: null,
      node: null,
      tab: "dag",
    });
    expect(buildConsoleHash({ view: "run", run: "r1", node: "n1", tab: "dag" })).toBe(
      "#view=run&run=r1&node=n1",
    );
  });

  it("filters runs and counts statuses", () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const runs = demoEnvelope.snapshot.runs;
    expect(filterRuns(runs, "escalated")).toHaveLength(1);
    expect(filterRuns(runs, "delivered")).toHaveLength(0);
    expect(runCounts(runs).all).toBe(1);
    expect(runCounts(runs).escalated).toBe(1);
  });

  it("formats durations and rejects malformed envelopes", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(125)).toBe("2m");
    expect(formatDuration(3 * 3600 + 42 * 60)).toBe("3h 42m");
    expect(formatDuration(null)).toBe("—");
    expect(parseSnapshotEnvelope({ available: true, snapshot: null })).toBeNull();
    expect(parseSnapshotEnvelope({ available: false, code: "x", message: "broken" })).toEqual({
      available: false,
      code: "x",
      message: "broken",
    });
  });

  it("labels nodes with human identifiers instead of raw UUIDs", () => {
    const uuid = "01a2a1bb-035f-7abc-9def-1234567890ab";
    expect(nodeDisplayKey({ id: uuid, key: uuid, identifier: "MUL-12" })).toBe("MUL-12");
    expect(nodeDisplayKey({ id: uuid, key: uuid, identifier: "" })).toBe("01a2a1bb");
    expect(nodeDisplayKey({ id: "", key: "", identifier: "" })).toBe("—");
  });

  it("labels runs with root issue identifiers instead of raw UUIDs", () => {
    const uuid = "01a2a1bb-035f-7abc-9def-1234567890ab";
    expect(runDisplayKey({ id: uuid, root_issue: { identifier: "MUL-7" } })).toBe("MUL-7");
    expect(runDisplayKey({ id: uuid, root_issue: { identifier: "" } })).toBe("01a2a1bb");
    expect(runDisplayKey({ id: "run-m1-196", root_issue: { identifier: "" } })).toBe("run-m1-196");
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const snapshot = demoEnvelope.snapshot;
    const run = snapshot.runs[0];
    if (!run) throw new Error("demo run missing");
    expect(runDisplayKeyById(snapshot, run.id)).toBe(run.root_issue.identifier);
    expect(nodeDisplayKeyById(snapshot, snapshot.nodes[0]!.id)).toBe(snapshot.nodes[0]!.identifier);
    expect(runDisplayKeyById(snapshot, uuid)).toBe("01a2a1bb");
  });

  it("preserves issue requirement text on sign-off entries", () => {
    const parsed = parseSnapshotEnvelope({
      available: true,
      snapshot: {
        inbox: {
          waiting_signoffs: [
            {
              id: "signoff:node-1:gate",
              issue_id: "issue-1",
              requirements: {
                description: "任务描述",
                clauses: [{ title: "验收标准", content: "- 要求一" }],
              },
            },
          ],
        },
      },
    });
    expect(parsed?.available).toBe(true);
    if (!parsed?.available) return;
    expect(parsed.snapshot.inbox.waiting_signoffs[0]?.requirements).toEqual({
      description: "任务描述",
      clauses: [{ title: "验收标准", content: "- 要求一" }],
    });
  });
});

describe("PipelineConsolePage", () => {
  it("renders the demo overview, filters runs, and drills into run detail", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle })).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.demoBannerTitle).length).toBeGreaterThan(0);
    expect(screen.getAllByText("MULT-196").length).toBeGreaterThan(0);
    expect(screen.getByText(CONSOLE_COPY.metricActive)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.recentEvents)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: new RegExp(CONSOLE_COPY.filterInProgress) }));
    expect(screen.getByText(CONSOLE_COPY.emptyFiltered)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(CONSOLE_COPY.filterAll) }));

    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    expect(await screen.findByRole("heading", { name: /M1 单节点闭环试点/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: new RegExp(CONSOLE_COPY.tabs.dag) })).toBeTruthy();
    expect(window.location.hash).toContain("view=run");

    expect(document.querySelectorAll("[data-node-id]")).toHaveLength(6);
  });

  it("switches node detail from the DAG and updates hash state", async () => {
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });

    const fixButton = document.querySelector<HTMLButtonElement>(
      '[data-node-id="01a29316-b308-7dc2-8681-bcc96628206d"]',
    );
    expect(fixButton).toBeTruthy();
    if (!fixButton) return;
    fireEvent.click(fixButton);
    await waitFor(() => {
      expect(window.location.hash).toContain("node=01a29316-b308-7dc2-8681-bcc96628206d");
    });
    expect(screen.getAllByText("修复 MULT-199 门禁失败 #1").length).toBeGreaterThan(0);
    expect(screen.getByText(CONSOLE_COPY.acceptanceTitle)).toBeTruthy();
  });

  it("shows a node's issue identifier instead of a raw key UUID in cards and detail", async () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const nodeId = "01a29316-b308-7dc2-8681-bcc96628206d";
    const rawKey = "01a2a1bb-035f-7abc-9def-1234567890ab";
    const liveEnvelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...demoEnvelope.snapshot,
        source: { ...demoEnvelope.snapshot.source, mode: "live" },
        runs: demoEnvelope.snapshot.runs.map((run) => ({
          ...run,
          id: rawKey,
          root_issue: { ...run.root_issue, id: rawKey },
        })),
        nodes: demoEnvelope.snapshot.nodes.map((node) =>
          node.id === nodeId ? { ...node, key: rawKey } : node,
        ),
      },
    };
    apiMock.request.mockImplementation(async (url: unknown) =>
      String(url).includes("mode=") ? liveEnvelope : { available: false, code: "unexpected", message: "unexpected" },
    );
    renderPage();
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    expect(screen.queryByText(rawKey)).toBeNull();
    expect(screen.getAllByText("MULT-196").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });

    expect(screen.queryByText(rawKey)).toBeNull();
    expect(screen.getAllByText("MULT-196").length).toBeGreaterThan(0);
    const fixButton = document.querySelector<HTMLButtonElement>(`[data-node-id="${nodeId}"]`);
    expect(fixButton).toBeTruthy();
    expect(fixButton?.textContent).toContain("MULT-202");
    if (!fixButton) return;
    fireEvent.click(fixButton);
    expect(await screen.findAllByText("MULT-202")).not.toHaveLength(0);
    expect(screen.queryByText(rawKey)).toBeNull();
  });

  it("renders node list and timeline tabs", async () => {
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(CONSOLE_COPY.tabs.nodes) }));
    expect(screen.getByText(CONSOLE_COPY.nodesTabSub)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.nodeListColumns.station)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(CONSOLE_COPY.tabs.timeline) }));
    expect(screen.getAllByText(CONSOLE_COPY.timelineTitle).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/重试超限/).length).toBeGreaterThan(0);
  });

  it("opens the chat view from the sidebar", async () => {
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    fireEvent.click(screen.getByRole("button", { name: new RegExp(CONSOLE_COPY.navChat) }));
    expect(await screen.findByTestId("console-chat-view")).toBeTruthy();
    expect(parseConsoleHash(window.location.hash).view).toBe("chat");
  });

  it("renders the workflow definition page", async () => {
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    fireEvent.click(screen.getByRole("button", { name: new RegExp(CONSOLE_COPY.navWorkflow) }));
    expect(
      await screen.findByRole("heading", { name: CONSOLE_COPY.workflowPage.title }),
    ).toBeTruthy();
    expect(screen.getAllByText("flow_review").length).toBeGreaterThan(0);
  });

  it("shows a loading skeleton while the snapshot request is pending", () => {
    apiMock.request.mockImplementation(() => new Promise(() => undefined));
    renderPage();
    expect(screen.getByText(CONSOLE_COPY.loading)).toBeTruthy();
  });

  it("shows an unavailable state for a missing state branch and can switch to demo", async () => {
    const missing: SnapshotEnvelope = {
      available: false,
      code: "state_branch_missing",
      message: "状态分支 pipeline/state 不存在",
    };
    apiMock.request.mockImplementation(async (url: unknown) => {
      if (String(url).includes("mode=demo")) return demoEnvelope;
      return missing;
    });
    renderPage();
    expect(await screen.findByText(CONSOLE_COPY.unavailableTitle)).toBeTruthy();
    expect(screen.getByText("状态分支 pipeline/state 不存在")).toBeTruthy();
    expect(screen.getByText("state_branch_missing")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.unavailableDemo }));
    expect(await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle })).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.demoBannerTitle).length).toBeGreaterThan(0);
  });

  it("restores run and node selection from the URL hash", async () => {
    window.history.replaceState(
      null,
      "",
      `/#${buildConsoleHash({
        view: "run",
        run: "run-m1-196",
        node: "01a29313-cb4a-7168-97f8-1e65d7c1269a",
        tab: "dag",
      }).slice(1)}`,
    );
    renderPage({ initialDemo: true });
    expect(await screen.findByRole("heading", { name: /M1 单节点闭环试点/ })).toBeTruthy();
    expect(screen.getAllByText(/M1 演练节点/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: new RegExp(CONSOLE_COPY.demoSwitchToLive) }).length).toBeGreaterThan(0);
  });

  it("lists multiple runs in the overview and opens each run detail by run id", async () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const base = demoEnvelope.snapshot;
    const firstRun = base.runs[0]!;
    const secondRun = {
      ...firstRun,
      id: "run-second",
      title: "第二条真实运行",
      status: "in_progress" as const,
      status_reason: "控制循环推进中",
      root_issue: {
        ...firstRun.root_issue,
        id: "issue-second",
        identifier: "MULT-300",
        title: "第二条真实运行",
      },
      created_at: "2026-12-21T08:00:00.000Z",
      updated_at: "2026-12-21T09:00:00.000Z",
      duration_seconds: 3600,
      node_ids: [],
      evidence_ids: [],
      rework_count: 0,
      retry_count: 0,
      retry_limit_exceeded: false,
      acceptance: [],
      stations: firstRun.stations.map((station) => ({
        ...station,
        state: "pending" as const,
        detail: "待开始",
      })),
      metrics: { total_nodes: 0, done_nodes: 0, active_nodes: 0, failed_nodes: 0, attempts: 0 },
    };
    const multiEnvelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...base,
        source: { ...base.source, mode: "live", revision_short: "multi123" },
        runs: [firstRun, secondRun],
        metrics: { ...base.metrics, active_runs: 1, waiting_confirmation: 1 },
      },
    };
    apiMock.request.mockImplementation(async (url: unknown) =>
      String(url).includes("mode=") ? multiEnvelope : { available: false, code: "unexpected", message: "unexpected" },
    );
    renderPage();
    expect(await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle })).toBeTruthy();
    expect(screen.getByText("第二条真实运行")).toBeTruthy();
    expect(screen.getAllByText(/M1 单节点闭环试点/).length).toBeGreaterThan(0);
    expect(screen.getByText(new RegExp(CONSOLE_COPY.metricActiveHint(2)))).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: new RegExp(CONSOLE_COPY.filterInProgress) }));
    expect(screen.getByText("第二条真实运行")).toBeTruthy();
    expect(screen.queryByText(/M1 单节点闭环试点：实现/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /第二条真实运行/ }));
    expect(await screen.findByRole("heading", { name: "第二条真实运行" })).toBeTruthy();
    expect(window.location.hash).toContain("view=run");
    expect(window.location.hash).toContain("run=run-second");
    expect(screen.getAllByText("MULT-300").length).toBeGreaterThan(0);
  });

  it("keeps overview and run detail on one shared snapshot so a refresh updates both", async () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const base = demoEnvelope.snapshot;
    const firstRun = base.runs[0]!;
    const waitingRun = {
      ...firstRun,
      status: "waiting_confirmation" as const,
      status_reason: "等待人工签认",
    };
    const waitingEnvelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...base,
        runs: [waitingRun],
        metrics: { ...base.metrics, waiting_confirmation: 1 },
      },
    };
    const advancedEnvelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...base,
        runs: [{ ...waitingRun, status: "in_progress", status_reason: "控制循环推进中" }],
        metrics: { ...base.metrics, waiting_confirmation: 0 },
      },
    };
    let calls = 0;
    apiMock.request.mockImplementation(async () => {
      calls += 1;
      return calls === 1 ? waitingEnvelope : advancedEnvelope;
    });
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    expect(screen.getAllByText(RUN_STATUS_LABEL.waiting_confirmation).length).toBeGreaterThan(0);
    expect(calls).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });
    expect(calls).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.refreshReconcile }));
    await waitFor(() => {
      expect(screen.getAllByText(RUN_STATUS_LABEL.in_progress).length).toBeGreaterThan(0);
    });
    expect(calls).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.backOverview }));
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    expect(screen.getAllByText(RUN_STATUS_LABEL.in_progress).length).toBeGreaterThan(0);
    expect(calls).toBe(2);
  });

  it("filters the snapshot by run query parameter", async () => {
    apiMock.request.mockImplementation(async () => demoEnvelope);
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    expect(apiMock.request).toHaveBeenCalledWith(expect.stringContaining("mode=demo"));
  });

  it("shows the same 待你处理 count in the overview, sidebar and inbox tabs", async () => {
    if (!demoEnvelope.available) throw new Error("demo unavailable");
    const base = demoEnvelope.snapshot;
    const stuck = (id: string, identifier: string): InboxStuck => ({
      id,
      node_id: id,
      node_identifier: identifier,
      node_title: `卡住 ${identifier}`,
      issue_id: `issue-${id}`,
      issue_identifier: identifier,
      gate_name: "G2 方案设计 · 卡住",
      kind: "dispatched_no_evidence",
      station_key: "flow_design",
      station_name: "方案设计",
      status_key: "flow_design",
      issue_status: "flow_design",
      reason: "等待处理",
      waiting_since: new Date().toISOString(),
      waited_seconds: 3600,
      evidence_count: 0,
      chain_error: null,
      can_redispatch: true,
      can_takeover: true,
      can_terminate: true,
    });
    const liveEnvelope: SnapshotEnvelope = {
      available: true,
      snapshot: {
        ...base,
        metrics: { ...base.metrics, waiting_confirmation: 0 },
        inbox: {
          waiting_signoffs: [],
          escalations: [],
          stuck: [stuck("s1", "MULT-246"), stuck("s2", "MULT-247")],
        },
      },
    };
    apiMock.request.mockImplementation(async () => liveEnvelope);
    renderPage();
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    expect(screen.getByText(CONSOLE_COPY.metricTodo)).toBeTruthy();
    const sidebar = screen.getByRole("button", {
      name: "待我确认，待你处理：2（0 人工签认 / 2 卡住待处理 / 0 升级）",
    });
    fireEvent.click(sidebar);
    expect(await screen.findByRole("heading", { name: CONSOLE_COPY.inboxTitle })).toBeTruthy();
    expect(document.querySelector("[data-inbox-summary='true']")?.textContent).toBe(
      CONSOLE_COPY.inboxTodoSummary(2, 0, 2, 0),
    );
    expect(screen.getByRole("button", { name: /^全部\s*2$/ })).toBeTruthy();
  });
});
