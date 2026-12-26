// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { loadDemoEnvelope } from "../server/pipeline-console";
import { PipelineConsolePage } from "./console-page";
import { CONSOLE_COPY } from "./copy";
import { stuckNextStep } from "./inbox-summary";
import type {
  ConsoleSnapshot,
  DecisionRecord,
  InboxSignoff,
  InboxStuck,
  SnapshotEnvelope,
} from "./model";

const demoEnvelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));

const apiMock = vi.hoisted(() => ({
  request: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("@multica/core/api", () => ({
  api: { request: apiMock.request },
}));

let envelope: SnapshotEnvelope = demoEnvelope;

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

function demoSnapshot(): ConsoleSnapshot {
  if (!demoEnvelope.available) throw new Error("demo unavailable");
  return demoEnvelope.snapshot;
}

function signoffItem(): InboxSignoff {
  return {
    id: "signoff:node-sign:flow_review",
    node_id: "node-sign",
    node_identifier: "MULT-220",
    node_title: "契约确认节点",
    issue_id: "issue-sign",
    issue_identifier: "MULT-220",
    gate_name: "G5 人工审核",
    station_key: "flow_review",
    status_key: "flow_review",
    status_name: "人工审核",
    next_status_key: "flow_merge",
    back_status_key: "stage_4",
    waiting_since: "2026-12-20T11:40:00.000Z",
    conditions: [],
    changed_files: [{ path: "contracts/billing.openapi.yaml", note: "变更文件" }],
    evidence_path: "evidence/run-m1-196/node-sign/3.json",
    gate_hash: "a".repeat(64),
  };
}

function withSignoffEnvelope(): SnapshotEnvelope {
  const base = demoSnapshot();
  const snapshot: ConsoleSnapshot = {
    ...base,
    inbox: { ...base.inbox, waiting_signoffs: [signoffItem()] },
  };
  return { available: true, snapshot };
}

function stuckItem(overrides: Partial<InboxStuck> = {}): InboxStuck {
  return {
    id: "stuck:node-stuck",
    run_id: "run-m1-196",
    kind: "dispatched_no_evidence",
    node_id: "node-stuck",
    node_identifier: "MULT-230",
    node_title: "卡在设计工位",
    issue_id: "issue-stuck",
    issue_identifier: "MULT-230",
    gate_name: "G2 方案设计 · 卡住",
    station_key: "flow_design",
    station_name: "方案设计",
    status_key: "flow_design",
    issue_status: "flow_design",
    reason: "节点已派发到「方案设计」超过 120 分钟仍未收到证据，控制循环不会自动重派。",
    waiting_since: "2026-12-20T10:00:00.000Z",
    waited_seconds: 7200,
    evidence_count: 0,
    chain_error: null,
    can_redispatch: true,
    can_takeover: true,
    can_terminate: true,
    node_kind: "fix",
    node_station_key: "flow_design",
    node_station_name: "方案设计",
    dispatched_at: "2026-12-20T10:00:00.000Z",
    run_status: "delivered",
    run_status_reason: "根 Issue 已完成",
    origin_node_identifier: "MULT-222",
    origin_node_status_label: "已完成",
    origin_reason: "commands[0]: stdout_hash mismatch",
    latest_task_run: {
      status: "failed",
      attempt: 1,
      max_attempts: 2,
      error: "HTTP 429 使用量已超出频率限制",
      at: "2026-12-20T10:14:32.000Z",
      agent_name: "方案设计 Agent",
      duration_seconds: 231,
    },
    latest_comment: {
      author_type: "agent",
      author_name: "方案设计 Agent",
      excerpt: "本节点为过期返工节点，未追加证据",
      at: "2026-12-20T10:14:32.000Z",
    },
    requirements: {
      description: "把方案设计整理为可交付文档。",
      clauses: [{ title: "验收标准", content: "- 输出方案文档与接口说明" }],
    },
    ...overrides,
  };
}

function handledDecision(): DecisionRecord {
  return {
    id: "dec-20261222054924-1oo4j6wj",
    run_id: "run-mult-233",
    kind: "signoff",
    node_id: "node-mult-233",
    node_identifier: "MULT-233",
    issue_id: "issue-mult-233",
    issue_identifier: "MULT-233",
    gate_name: "G6 人工审核",
    choice: "approve",
    choice_label: "确认（通过并签认）",
    actor: "xhb",
    comment: "",
    auto_advance: true,
    status_from: "flow_review",
    status_to: "flow_merge",
    conditions: [],
    at: "2026-12-22T05:49:24.400Z",
    path: "decisions/dec-20261222054924-1oo4j6wj.json",
  };
}

function followupItem(overrides: Partial<InboxStuck> = {}): InboxStuck {
  return {
    ...stuckItem(),
    id: "stuck:takeover-node-stuck",
    kind: "dispatched_no_evidence",
    issue_status: "blocked",
    gate_name: "G2 方案设计 · 人工接管",
    reason: "已转人工接管（xhb）：节点与 Issue 已置为 blocked，控制循环已暂停该运行的自动推进。",
    can_redispatch: false,
    can_takeover: false,
    can_terminate: true,
    run_status: "in_progress",
    run_status_reason: "等待人工处理",
    latest_task_run: {
      task_id: "task-1",
      status: "queued",
      attempt: 1,
      max_attempts: 2,
      error: null,
      at: "2026-12-20T10:00:00.000Z",
      agent_name: "方案设计 Agent",
    },
    latest_comment: null,
    followup: {
      active: true,
      blocked_at: "2026-12-20T11:50:00.000Z",
      actor: "xhb",
      station_key: "flow_design",
      resume_status_key: "flow_design",
      active_task: {
        task_id: "task-1",
        status: "queued",
        attempt: 1,
        max_attempts: 2,
        at: "2026-12-20T10:00:00.000Z",
        waited_seconds: 7200,
      },
      actions: {
        cancel_task: true,
        resume: true,
        redispatch: true,
        terminate: true,
        trigger_loop: false,
      },
    },
    ...overrides,
  };
}

function blockedItem(): InboxStuck {
  return {
    ...stuckItem(),
    id: "stuck-issue-blocked",
    run_id: "run-m1-196",
    kind: "blocked",
    node_id: "issue-blocked",
    node_identifier: "MULT-245",
    node_title: "需求管理列表缺少状态列与版本列",
    issue_id: "issue-blocked",
    issue_identifier: "MULT-245",
    gate_name: "阻塞/需介入",
    station_key: "flow_blocked",
    station_name: "阻塞/需介入",
    status_key: "flow_blocked",
    issue_status: "flow_blocked",
    reason: "集成冲突排查：需先决定 fea_wfd 与 main 的集成顺序",
    can_redispatch: false,
    can_takeover: false,
    can_terminate: true,
    node_station_key: "flow_blocked",
    node_station_name: "阻塞/需介入",
    run_status: "in_progress",
    run_status_reason: "阻塞/需介入需要人工处理后恢复到流程工位",
    latest_task_run: null,
    latest_comment: {
      author_type: "agent",
      author_name: "FlowDeveloper",
      excerpt: "MULT-245 集成冲突排查：需先决定 fea_wfd 与 main 的集成顺序",
      at: "2026-12-20T11:30:00.000Z",
    },
  };
}

function blockedEnvelope(item: InboxStuck): SnapshotEnvelope {
  const env = liveEnvelope(item);
  if (!env.available) return env;
  const base = env.snapshot;
  const others = base.workflow.stations.filter(
    (station) => !["flow_blocked", "flow_dev", "flow_design"].includes(station.status_key),
  );
  const stations = [
    ...others,
    {
      status_key: "flow_design",
      name: "方案设计",
      handler_type: "agent",
      manual_gate: false,
      evidence_required: [],
    },
    {
      status_key: "flow_dev",
      name: "开发中",
      handler_type: "agent",
      manual_gate: false,
      evidence_required: [],
    },
    {
      status_key: "flow_blocked",
      name: "阻塞/需介入",
      handler_type: "member",
      manual_gate: true,
      next_status_key: "flow_dev",
      back_status_key: "flow_design",
      evidence_required: [],
    },
  ];
  return {
    available: true,
    snapshot: { ...base, workflow: { ...base.workflow, stations } },
  };
}

function liveEnvelope(item: InboxStuck): SnapshotEnvelope {
  const base = demoSnapshot();
  return {
    available: true,
    snapshot: {
      ...base,
      source: { ...base.source, mode: "live" },
      metrics: { ...base.metrics, waiting_confirmation: 0 },
      inbox: { ...base.inbox, waiting_signoffs: [], escalations: [], stuck: [item] },
    },
  };
}

function liveSnapshotRequests(): number {
  return apiMock.request.mock.calls.filter((call) => String(call[0]).includes("mode=live")).length;
}

beforeEach(() => {
  envelope = demoEnvelope;
  apiMock.request.mockReset();
  apiMock.request.mockImplementation(async (url: unknown, init?: unknown) => {
    const raw = String(url);
    if (raw.includes("/pipeline-console/decision")) {
      return { ok: true, status_updated: null };
    }
    if (raw.includes("/pipeline-console/followup")) {
      return { ok: true };
    }
    if (raw.includes("mode=demo") || raw.includes("mode=live")) return envelope;
    if (init) return { ok: false, error: "unexpected" };
    return { available: false, code: "unexpected", message: "unexpected url" };
  });
  window.history.replaceState(null, "", "/acme/cockpit/pipeline");
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

async function openView(name: RegExp) {
  renderPage({ initialDemo: true });
  await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
  fireEvent.click(screen.getByRole("button", { name }));
}

async function openLiveView(name: RegExp) {
  renderPage();
  await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("Stage 2 inbox view", () => {
  it("shows a stuck run card and submits a redispatch intervention", async () => {
    const base = demoSnapshot();
    envelope = {
      available: true,
      snapshot: {
        ...base,
        metrics: { ...base.metrics, waiting_confirmation: 0 },
        inbox: { ...base.inbox, waiting_signoffs: [], escalations: [], stuck: [stuckItem()] },
      },
    };
    await openView(/^待我确认/);
    expect(screen.getByRole("button", { name: /^待我确认/ }).textContent).toContain("1");
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();
    expect(screen.getByText(stuckItem().reason)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckContextTitle)).toBeTruthy();
    expect(screen.getByText(/已交付 · 根 Issue 已完成/)).toBeTruthy();
    expect(screen.getByText("MULT-222（已完成）")).toBeTruthy();
    expect(screen.getByText(/commands\[0\]: stdout_hash mismatch/)).toBeTruthy();
    expect(screen.getByText(/HTTP 429 使用量已超出频率限制/)).toBeTruthy();
    expect(screen.getByText("本节点为过期返工节点，未追加证据")).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckTaskTitle)).toBeTruthy();
    expect(screen.getByText(/把方案设计整理为可交付文档/)).toBeTruthy();
    expect(screen.getByText(/输出方案文档与接口说明/)).toBeTruthy();
    expect(screen.getByText(/执行 Agent：方案设计 Agent/)).toBeTruthy();
    expect(screen.getByText(/耗时 3m/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckDeliveredHint)).toBeTruthy();
    expect(
      screen.getByText(`${CONSOLE_COPY.inboxStuckRecommendTitle}：${CONSOLE_COPY.inboxStuckTakeoverLabel}`),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: new RegExp(`^${CONSOLE_COPY.inboxFilterStuck}`) })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckRecommendUse }));
    expect(
      (screen.getByRole("radio", { name: new RegExp(CONSOLE_COPY.inboxStuckTakeoverLabel) }) as HTMLInputElement)
        .checked,
    ).toBe(true);

    fireEvent.click(
      screen.getByRole("radio", { name: new RegExp(CONSOLE_COPY.inboxStuckRedispatchLabel) }),
    );
    fireEvent.change(screen.getByLabelText("处理说明"), { target: { value: "重新派发给设计 Agent" } });
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckSubmit }));

    await waitFor(() => {
      expect(screen.getByText(new RegExp(CONSOLE_COPY.inboxSubmitted))).toBeTruthy();
    });
    const decisionCall = apiMock.request.mock.calls.find((call) =>
      String(call[0]).includes("/pipeline-console/decision"),
    );
    const body = JSON.parse(String((decisionCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      kind: "intervention",
      choice: "redispatch",
      run_id: "run-m1-196",
      node_id: "node-stuck",
      issue_id: "issue-stuck",
      actor: "XHB",
      comment: "重新派发给设计 Agent",
      reason: stuckItem().reason,
    });
  });

  it("shows the last agent output and missing-evidence explanation for a stuck node", async () => {
    const base = demoSnapshot();
    const item: InboxStuck = {
      ...stuckItem(),
      id: "stuck:node-output",
      node_id: "node-output",
      run_status: "in_progress",
      run_status_reason: "控制循环推进中",
      latest_task_run: {
        status: "completed",
        attempt: 1,
        max_attempts: 2,
        error: null,
        at: "2026-12-21T14:42:42.000Z",
        duration_seconds: 231,
        output: "已完成方案梳理，输出文档在会话附件中，未写入状态分支。",
        agent_name: "方案设计 Agent",
      },
      latest_comment: {
        author_type: "member",
        author_name: "xhb",
        excerpt: "已创建分析会话",
        at: "2026-12-22T03:35:00.000Z",
      },
      requirements: {
        description: "整理方案设计文档并提交实现证据。",
        clauses: [{ title: "验收标准", content: "- 方案文档包含接口与回滚步骤" }],
      },
    };
    envelope = {
      available: true,
      snapshot: {
        ...base,
        metrics: { ...base.metrics, waiting_confirmation: 0 },
        inbox: { ...base.inbox, waiting_signoffs: [], escalations: [], stuck: [item] },
      },
    };
    await openView(/^待我确认/);
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();
    expect(screen.getByText(/整理方案设计文档并提交实现证据/)).toBeTruthy();
    expect(screen.getByText(/方案文档包含接口与回滚步骤/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckRunHint)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckTaskRunOutput)).toBeTruthy();
    expect(screen.getByText(/已完成方案梳理，输出文档在会话附件中，未写入状态分支/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckTaskRunNoEvidenceNote)).toBeTruthy();
    expect(screen.getByText(/xhb · /)).toBeTruthy();
    expect(screen.getByText("已创建分析会话")).toBeTruthy();
  });

  it("shows derived escalation card, confirms and submits a decision", async () => {
    await openView(/^待我确认/);
    expect(await screen.findByRole("heading", { name: CONSOLE_COPY.inboxTitle })).toBeTruthy();
    expect(screen.getByText(/MULT-201「M1 演练节点：重试超限退出码 20 升级（不改真实代码）」3 次尝试未通过/)).toBeTruthy();
    expect(screen.getAllByText(/independent_review: reviewer reviewer-qa is independent; verdict=reject/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("历史尝试").length).toBe(1);
    expect(screen.getByText(/追加一次重试/)).toBeTruthy();

    const radio = screen.getByRole("radio", { name: new RegExp(CONSOLE_COPY.inboxEscOptionCManualLabel) });
    fireEvent.click(radio);
    fireEvent.change(screen.getByLabelText("决策说明"), { target: { value: "人工接管处理" } });

    apiMock.request.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/pipeline-console/decision")) {
        return { ok: false, error: "状态分支只读，无法写入决策" };
      }
      return envelope;
    });
    const submit = screen.getByRole("button", { name: CONSOLE_COPY.inboxSubmitDecision });
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getAllByText(/人工接管/).length).toBeGreaterThan(0);
    fireEvent.click(submit);
    expect(await screen.findByText("状态分支只读，无法写入决策")).toBeTruthy();

    apiMock.request.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/pipeline-console/decision")) return { ok: true };
      return envelope;
    });
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxSubmitDecision }));
    await waitFor(() => {
      expect(screen.getByText(new RegExp(CONSOLE_COPY.inboxSubmitted))).toBeTruthy();
    });
    const decisionCall = apiMock.request.mock.calls.find((call) => String(call[0]).includes("/pipeline-console/decision"));
    expect(decisionCall?.[1]).toMatchObject({ method: "POST" });
    const body = JSON.parse(String((decisionCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body.kind).toBe("escalation");
    expect(body.choice).toBe("manual_takeover");
    expect(body.actor).toBe("XHB");
    expect(body.issue_id).toBe("01a29313-cb4a-7168-97f8-1e65d7c1269a");
    expect(body.attempts).toHaveLength(3);
    expect(body.comment).toBe("人工接管处理");
  });

  it("keeps recently handled decisions visible when no inbox item is pending", async () => {
    const base = demoSnapshot();
    envelope = {
      available: true,
      snapshot: {
        ...base,
        inbox: { ...base.inbox, waiting_signoffs: [], escalations: [] },
        decisions: [handledDecision()],
      },
    };
    await openView(/^待我确认/);
    expect(await screen.findByText(CONSOLE_COPY.inboxSignoffEmptyTitle)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxRailRecentTitle)).toBeTruthy();
    expect(screen.getByText("run-mult-233")).toBeTruthy();
    expect(screen.getByText("确认（通过并签认）")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${CONSOLE_COPY.inboxFilterSignoff}`) }));
    expect(screen.getByText(CONSOLE_COPY.inboxRailRecentTitle)).toBeTruthy();
    expect(screen.getByText("run-mult-233")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /run-mult-233/ }));
    expect(window.location.hash).toContain("view=run");
    expect(window.location.hash).toContain("run=run-mult-233");
  });

  it("shows a decision's run root identifier instead of a raw run UUID", async () => {
    const base = demoSnapshot();
    const run = base.runs[0];
    if (!run) throw new Error("demo run missing");
    const runUuid = "01a2a1bb-035f-7abc-9def-1234567890ab";
    envelope = {
      available: true,
      snapshot: {
        ...base,
        runs: [{ ...run, id: runUuid, root_issue: { ...run.root_issue, id: runUuid } }],
        inbox: { ...base.inbox, waiting_signoffs: [], escalations: [] },
        decisions: [{ ...handledDecision(), run_id: runUuid }],
      },
    };
    await openView(/^待我确认/);
    expect(await screen.findByText(CONSOLE_COPY.inboxRailRecentTitle)).toBeTruthy();
    expect(screen.queryByText(runUuid)).toBeNull();
    expect(screen.getAllByText(run.root_issue.identifier).length).toBeGreaterThan(0);
  });

  it("renders a sign-off card and writes back approve", async () => {
    envelope = withSignoffEnvelope();
    await openView(/^待我确认/);
    expect(await screen.findByText(/MULT-220 契约确认节点/)).toBeTruthy();
    expect(screen.getAllByText("G5 人工审核").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("签认意见")).toBeTruthy();

    const approve = screen.getByRole("button", { name: CONSOLE_COPY.inboxApprove }) as HTMLButtonElement;
    expect(approve.disabled).toBe(false);

    fireEvent.change(screen.getByLabelText("签认意见"), { target: { value: "同意冻结契约" } });
    fireEvent.click(approve);

    await waitFor(() => {
      expect(screen.getByText(new RegExp(CONSOLE_COPY.inboxSubmitted))).toBeTruthy();
    });
    const decisionCall = apiMock.request.mock.calls.find((call) => String(call[0]).includes("/pipeline-console/decision"));
    const body = JSON.parse(String((decisionCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      kind: "signoff",
      node_id: "node-sign",
      issue_id: "issue-sign",
      choice: "approve",
      auto_advance: true,
      next_status_key: "flow_merge",
      back_status_key: "stage_4",
      actor: "XHB",
      comment: "同意冻结契约",
    });
    expect(body.conditions).toEqual([]);
  });

  it("shows task context and requirements in the detail panel", async () => {
    const base = demoSnapshot();
    const signoff: InboxSignoff = {
      ...signoffItem(),
      changed_files: [
        { path: "docs/MULT-220-design.md", note: "变更文件" },
        { path: "assets/preview.png", note: "变更文件" },
      ],
    };
    envelope = {
      available: true,
      snapshot: { ...base, inbox: { ...base.inbox, waiting_signoffs: [signoff] } },
    };
    await openView(/^待我确认/);
    expect(await screen.findByText(CONSOLE_COPY.inboxTaskTitle)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxTaskIssueStatus)).toBeTruthy();
    expect(screen.getAllByText("MULT-220").length).toBeGreaterThan(0);
  });

  it("selects an item from the list and switches the detail panel", async () => {
    const base = demoSnapshot();
    const first = signoffItem();
    const second: InboxSignoff = {
      ...signoffItem(),
      id: "signoff:node-other:flow_review",
      node_id: "node-other",
      node_identifier: "MULT-221",
      node_title: "第二个待确认节点",
      issue_id: "issue-other",
      issue_identifier: "MULT-221",
      gate_name: "G4 UED 设计确认",
      changed_files: [],
    };
    envelope = {
      available: true,
      snapshot: { ...base, inbox: { ...base.inbox, waiting_signoffs: [first, second] } },
    };
    await openView(/^待我确认/);
    expect(await screen.findByRole("heading", { level: 2, name: "MULT-220 契约确认节点" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /MULT-221[\s\S]*第二个待确认节点/ }));
    expect(await screen.findByRole("heading", { level: 2, name: "MULT-221 第二个待确认节点" })).toBeTruthy();
  });

  it("unifies overview, sidebar badge and inbox tab counts from the same inbox summary", async () => {
    const base = demoSnapshot();
    const first = stuckItem({
      id: "stuck:one",
      node_id: "node-one",
      node_identifier: "MULT-230",
      issue_id: "issue-one",
      issue_identifier: "MULT-230",
    });
    const second = stuckItem({
      id: "stuck:two",
      node_id: "node-two",
      node_identifier: "MULT-231",
      issue_id: "issue-two",
      issue_identifier: "MULT-231",
      node_title: "第二个卡住项",
    });
    envelope = {
      available: true,
      snapshot: {
        ...base,
        source: { ...base.source, mode: "live" },
        metrics: { ...base.metrics, waiting_confirmation: 0, avg_wait_seconds: 99999 },
        inbox: { ...base.inbox, waiting_signoffs: [], escalations: [], stuck: [first, second] },
      },
    };
    renderPage();
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    const card = screen.getByText(CONSOLE_COPY.metricTodo).parentElement?.parentElement;
    expect(card?.textContent).toContain(
      CONSOLE_COPY.metricTodoHint({ signoff: 0, stuck: 2, escalation: 0 }),
    );
    const sidebar = screen.getByRole("button", {
      name: "待我确认，待你处理：2（0 人工签认 / 2 卡住待处理 / 0 升级）",
    });
    expect(sidebar.textContent).toContain("2");
    fireEvent.click(sidebar);
    await screen.findByRole("heading", { name: CONSOLE_COPY.inboxTitle });
    expect(document.querySelector("[data-inbox-summary='true']")?.textContent).toBe(
      CONSOLE_COPY.inboxTodoSummary(2, 0, 2, 0),
    );
    expect(screen.getByRole("button", { name: /^全部\s*2$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^人工签认\s*0$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^卡住 \/ 待处理\s*2$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^升级决策\s*0$/ })).toBeTruthy();
  });

  it("highlights stuck items overdue past 24h in the list and detail only", async () => {
    const now = Date.now();
    const overdue = stuckItem({
      id: "stuck:overdue",
      node_id: "node-overdue",
      node_identifier: "MULT-240",
      issue_id: "issue-overdue",
      issue_identifier: "MULT-240",
      node_title: "超时卡住项",
      waiting_since: new Date(now - 25 * 3600 * 1000).toISOString(),
      waited_seconds: 25 * 3600,
    });
    const fresh = stuckItem({
      id: "stuck:fresh",
      node_id: "node-fresh",
      node_identifier: "MULT-241",
      issue_id: "issue-fresh",
      issue_identifier: "MULT-241",
      node_title: "未超时卡住项",
      waiting_since: new Date(now - 3600 * 1000).toISOString(),
      waited_seconds: 3600,
    });
    const live = liveEnvelope(overdue);
    if (!live.available) throw new Error("live envelope unavailable");
    envelope = {
      available: true,
      snapshot: {
        ...live.snapshot,
        inbox: { ...live.snapshot.inbox, stuck: [overdue, fresh] },
      },
    };
    await openLiveView(/^待我确认/);
    expect(await screen.findByText(/MULT-240 超时卡住项/)).toBeTruthy();
    const overdueListButtons = document.querySelectorAll('button[data-inbox-sla="overdue"]');
    expect(overdueListButtons).toHaveLength(1);
    expect(overdueListButtons[0]!.textContent).toContain(CONSOLE_COPY.inboxSlaChip);
    expect(document.querySelector('div[data-inbox-sla="overdue"]')).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxSlaBannerTitle)).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.inboxSlaChip).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(CONSOLE_COPY.inboxStuckMetaWaited).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /MULT-241[\s\S]*未超时卡住项/ }));
    await screen.findByRole("heading", { level: 2, name: /MULT-241 未超时卡住项/ });
    expect(document.querySelector('div[data-inbox-sla="overdue"]')).toBeNull();
    expect(screen.queryByText(CONSOLE_COPY.inboxSlaBannerTitle)).toBeNull();
    expect(screen.getAllByText(CONSOLE_COPY.inboxSlaChip)).toHaveLength(1);
  });

  it("shows stuck guidance and submits a nudge comment", async () => {
    envelope = liveEnvelope(stuckItem());
    await openLiveView(/^待我确认/);
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();
    const guidance = document.querySelector('[data-stuck-guidance="true"]');
    expect(guidance).toBeTruthy();
    expect(guidance?.textContent).toContain(CONSOLE_COPY.inboxGuidanceTitle);
    expect(guidance?.textContent).toContain(
      `${CONSOLE_COPY.inboxGuidanceWhyLabel}：${CONSOLE_COPY.inboxStuckKindDispatched}：${stuckItem().reason}`,
    );
    expect(guidance?.textContent).toContain(
      `${CONSOLE_COPY.inboxGuidanceNextOwner}：执行 Agent 方案设计 Agent`,
    );
    expect(guidance?.textContent).toContain(
      `${CONSOLE_COPY.inboxGuidanceNextStep}：${stuckNextStep(stuckItem())}`,
    );
    const nudgeButton = document.querySelector<HTMLButtonElement>('[data-stuck-nudge-button="true"]');
    expect(nudgeButton).toBeTruthy();
    expect(nudgeButton?.disabled).toBe(false);
    fireEvent.click(nudgeButton!);
    expect(document.querySelector('[data-stuck-nudge-form="true"]')).toBeTruthy();
    const textarea = screen.getByPlaceholderText(CONSOLE_COPY.inboxNudgePlaceholder);
    fireEvent.change(textarea, { target: { value: "请尽快处理" } });
    expect(screen.getByText(CONSOLE_COPY.inboxNudgeNoteLimit(5, 500))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxNudgeSubmit }));
    expect(await screen.findByText(CONSOLE_COPY.inboxNudgeSuccess)).toBeTruthy();
    expect(document.querySelector('[data-stuck-nudge-form="true"]')).toBeNull();
    const call = apiMock.request.mock.calls.find((item) =>
      String(item[0]).includes("/pipeline-console/followup"),
    );
    const body = JSON.parse(String((call?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      action: "nudge",
      run_id: "run-m1-196",
      node_id: "node-stuck",
      node_identifier: "MULT-230",
      issue_id: "issue-stuck",
      issue_identifier: "MULT-230",
      gate_name: "G2 方案设计 · 卡住",
      actor: "XHB",
      comment: "请尽快处理",
      reason: stuckItem().reason,
      next_owner: "执行 Agent 方案设计 Agent",
    });
    expect(typeof body.waited_seconds).toBe("number");
    expect(body.expected).toBeUndefined();
  });

  it("disables the nudge entry for demo snapshots", async () => {
    const base = demoSnapshot();
    envelope = {
      available: true,
      snapshot: {
        ...base,
        inbox: { ...base.inbox, waiting_signoffs: [], escalations: [], stuck: [stuckItem()] },
      },
    };
    await openView(/^待我确认/);
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();
    const button = document.querySelector<HTMLButtonElement>('[data-stuck-nudge-button="true"]');
    expect(button?.disabled).toBe(true);
    expect(screen.getByText(CONSOLE_COPY.inboxNudgeDemoReadonly)).toBeTruthy();
  });
});

describe("Stage 2 inbox follow-up actions", () => {
  it("cancels the queued task after confirmation and polls for the snapshot change", async () => {
    envelope = liveEnvelope(followupItem());
    await openLiveView(/^待我确认/);
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.inboxStuckFollowupBadge).length).toBeGreaterThan(0);
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupTakeoverDesc)).toBeTruthy();
    expect(screen.getByText(/接管时间 .* · 操作人 xhb/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupActiveTask)).toBeTruthy();
    expect(screen.getAllByText("task-1").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/排队中 · 第 1\/2 次/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/执行 Agent：方案设计 Agent/).length).toBeGreaterThan(0);
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupQueuedLong)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupRedispatchWarning)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupResumeDescWithTask)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupTriggerDisabled)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupTrigger }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.change(screen.getByLabelText("后续操作说明"), { target: { value: "先取消排队任务" } });
    fireEvent.click(
      screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupCancelQueued }),
    );
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain(CONSOLE_COPY.inboxStuckFollowupConfirmTitle("取消排队任务"));
    expect(dialog.textContent).toContain(CONSOLE_COPY.inboxStuckFollowupCancelDesc);
    const before = liveSnapshotRequests();
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupConfirmOk }));

    await waitFor(() => {
      expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupSubmitted("取消排队任务"))).toBeTruthy();
    });
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupWaiting)).toBeTruthy();
    expect(screen.getByText(/已等待 .* · 每 5 秒自动刷新（最长 60 秒）/)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => {
      expect(liveSnapshotRequests()).toBeGreaterThan(before);
    });

    const followupCall = apiMock.request.mock.calls.find((call) =>
      String(call[0]).includes("/pipeline-console/followup"),
    );
    expect(followupCall?.[1]).toMatchObject({ method: "POST" });
    const body = JSON.parse(String((followupCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      action: "cancel_task",
      run_id: "run-m1-196",
      node_id: "node-stuck",
      issue_id: "issue-stuck",
      gate_name: "G2 方案设计 · 人工接管",
      task_id: "task-1",
      actor: "xhb",
      comment: "先取消排队任务",
      expected: { node_status: "blocked", issue_status: "blocked", active_task_id: "task-1" },
    });
    expect(body.resume_status_key).toBeUndefined();
  });

  it("resumes automatic advance with the stored status key and allows a manual snapshot refresh", async () => {
    const baseItem = followupItem();
    const item = followupItem({
      latest_task_run: {
        task_id: "task-1",
        status: "completed",
        attempt: 1,
        max_attempts: 2,
        error: null,
        at: "2026-12-20T10:00:00.000Z",
        agent_name: "方案设计 Agent",
      },
      followup: {
        ...baseItem.followup!,
        active_task: null,
        actions: {
          cancel_task: false,
          resume: true,
          redispatch: true,
          terminate: true,
          trigger_loop: false,
        },
      },
    });
    envelope = liveEnvelope(item);
    await openLiveView(/^待我确认/);
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupNoActiveTask)).toBeTruthy();
    expect(screen.queryByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupCancelQueued })).toBeNull();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupResumeDescNoTask)).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.inboxStuckRecommendBadge)).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("后续操作说明"), { target: { value: "人工恢复" } });
    fireEvent.click(
      screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupResumeLabel }),
    );
    expect(screen.getByRole("alertdialog").textContent).toContain(
      CONSOLE_COPY.inboxStuckFollowupConfirmTitle("恢复自动推进"),
    );
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupConfirmOk }));

    await waitFor(() => {
      expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupSubmitted("恢复自动推进"))).toBeTruthy();
    });
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupWaiting)).toBeTruthy();
    const before = liveSnapshotRequests();
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupRefresh }));
    await waitFor(() => {
      expect(liveSnapshotRequests()).toBeGreaterThan(before);
    });

    const followupCall = apiMock.request.mock.calls.find((call) =>
      String(call[0]).includes("/pipeline-console/followup"),
    );
    const body = JSON.parse(String((followupCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      action: "resume",
      resume_status_key: "flow_design",
      actor: "xhb",
      comment: "人工恢复",
      expected: { node_status: "blocked", issue_status: "blocked", active_task_id: null },
    });
    expect(body.task_id).toBeUndefined();
  });

  it("shows a conflict banner with a refresh action when the server reports a state conflict", async () => {
    envelope = liveEnvelope(followupItem());
    await openLiveView(/^待我确认/);
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();

    const conflictMessage = "节点状态已变化，请刷新后重试";
    apiMock.request.mockImplementation(async (url: unknown) => {
      const raw = String(url);
      if (raw.includes("/pipeline-console/followup")) {
        throw Object.assign(new Error(conflictMessage), { status: 409 });
      }
      if (raw.includes("mode=demo") || raw.includes("mode=live")) return envelope;
      return { ok: false, error: "unexpected" };
    });

    fireEvent.click(
      screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupCancelQueued }),
    );
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupConfirmOk }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(conflictMessage)).toBeTruthy();
    expect(screen.queryByText(CONSOLE_COPY.inboxStuckFollowupWaiting)).toBeNull();
    const before = liveSnapshotRequests();
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupRefresh }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
      expect(liveSnapshotRequests()).toBeGreaterThan(before);
    });
  });

  it("keeps the follow-up panel read-only for demo snapshots", async () => {
    const base = demoSnapshot();
    envelope = {
      available: true,
      snapshot: {
        ...base,
        metrics: { ...base.metrics, waiting_confirmation: 0 },
        inbox: { ...base.inbox, waiting_signoffs: [], escalations: [], stuck: [followupItem()] },
      },
    };
    await openView(/^待我确认/);
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupDemoReadonly)).toBeTruthy();
    for (const label of [
      CONSOLE_COPY.inboxStuckFollowupCancelQueued,
      CONSOLE_COPY.inboxStuckFollowupResumeLabel,
      CONSOLE_COPY.inboxStuckFollowupRedispatchLabel,
      CONSOLE_COPY.inboxStuckFollowupTerminateLabel,
      CONSOLE_COPY.inboxStuckFollowupTrigger,
    ]) {
      const button = screen.getByRole("button", { name: label }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
    }
  });

  it("hides task cancellation and disables unblocking when no resume target exists", async () => {
    const baseItem = followupItem();
    envelope = liveEnvelope(
      followupItem({
        followup: {
          ...baseItem.followup!,
          resume_status_key: null,
          active_task: null,
          actions: {
            cancel_task: false,
            resume: false,
            redispatch: false,
            terminate: true,
            trigger_loop: false,
          },
        },
      }),
    );
    await openLiveView(/^待我确认/);
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupNoActiveTask)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupNoResumeTarget)).toBeTruthy();
    expect(screen.queryByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupCancelQueued })).toBeNull();
    expect(screen.queryByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupCancelRunning })).toBeNull();
    expect(
      (screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupResumeLabel }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupRedispatchLabel }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupTerminateLabel }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(screen.getAllByText(CONSOLE_COPY.inboxStuckRecommendBadge)).toHaveLength(1);
    expect(screen.getByText(CONSOLE_COPY.inboxStuckFollowupTriggerDisabled)).toBeTruthy();
  });

  it("unblocks a blocked status item by routing it into a workflow station", async () => {
    envelope = blockedEnvelope(blockedItem());
    await openLiveView(/^待我确认/);
    expect(await screen.findByText(/MULT-245 需求管理列表缺少状态列与版本列/)).toBeTruthy();
    expect(screen.queryByText(CONSOLE_COPY.inboxStuckRecommendBadge)).toBeNull();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckBlockedActionTitle)).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.inboxStuckKindBlocked).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("阻塞处理说明"), {
      target: { value: "决定先集成分支后再继续" },
    });
    fireEvent.change(screen.getByLabelText(CONSOLE_COPY.inboxSigner), { target: { value: "xhb" } });
    fireEvent.click(
      screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckBlockedTargetNext }),
    );
    expect(screen.getByRole("alertdialog").textContent).toContain(
      CONSOLE_COPY.inboxStuckBlockedConfirmTitle(
        `${CONSOLE_COPY.inboxStuckBlockedTargetNext}「开发中」`,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupConfirmOk }));

    const submitted = CONSOLE_COPY.inboxStuckBlockedSubmitted("开发中", "flow_dev");
    await waitFor(() => {
      expect(screen.getAllByText(submitted).length).toBeGreaterThan(0);
    });
    expect(screen.getByText(/已等待 .* · 每 5 秒自动刷新（最长 60 秒）/)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    const before = liveSnapshotRequests();
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupRefresh }));
    await waitFor(() => {
      expect(liveSnapshotRequests()).toBeGreaterThan(before);
    });

    const followupCall = apiMock.request.mock.calls.find((call) =>
      String(call[0]).includes("/pipeline-console/followup"),
    );
    const body = JSON.parse(String((followupCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      action: "resume",
      run_id: "run-m1-196",
      node_id: "issue-blocked",
      node_identifier: "MULT-245",
      issue_id: "issue-blocked",
      issue_identifier: "MULT-245",
      gate_name: "阻塞/需介入",
      resume_status_key: "flow_dev",
      actor: "xhb",
      comment: "决定先集成分支后再继续",
      expected: { node_status: "blocked", issue_status: "flow_blocked", active_task_id: null },
    });
    expect(body.task_id).toBeUndefined();
  });

  it("terminates a blocked status item without a resume target", async () => {
    envelope = blockedEnvelope(blockedItem());
    await openLiveView(/^待我确认/);
    expect(await screen.findByText(/MULT-245 需求管理列表缺少状态列与版本列/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckTerminateLabel }));
    expect(screen.getByRole("alertdialog").textContent).toContain(
      CONSOLE_COPY.inboxStuckBlockedConfirmTitle(CONSOLE_COPY.inboxStuckTerminateLabel),
    );
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupConfirmOk }));

    await waitFor(() => {
      expect(
        screen.getAllByText(CONSOLE_COPY.inboxStuckFollowupSubmitted(CONSOLE_COPY.inboxStuckTerminateLabel))
          .length,
      ).toBeGreaterThan(0);
    });
    const followupCall = apiMock.request.mock.calls.find((call) =>
      String(call[0]).includes("/pipeline-console/followup"),
    );
    const body = JSON.parse(String((followupCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      action: "terminate",
      node_id: "issue-blocked",
      expected: { node_status: "blocked", issue_status: "flow_blocked", active_task_id: null },
    });
    expect(body.resume_status_key).toBeUndefined();
  });

  it("shows a conflict banner on a blocked item when the follow-up write conflicts", async () => {
    envelope = blockedEnvelope(blockedItem());
    await openLiveView(/^待我确认/);
    expect(await screen.findByText(/MULT-245 需求管理列表缺少状态列与版本列/)).toBeTruthy();
    const conflictMessage = "节点状态已变化，请刷新后重试";
    apiMock.request.mockImplementation(async (url: unknown) => {
      const raw = String(url);
      if (raw.includes("/pipeline-console/followup")) {
        throw Object.assign(new Error(conflictMessage), { status: 409 });
      }
      if (raw.includes("mode=demo") || raw.includes("mode=live")) return envelope;
      return { ok: false, error: "unexpected" };
    });

    fireEvent.click(
      screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckBlockedTargetNext }),
    );
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxStuckFollowupConfirmOk }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(conflictMessage)).toBeTruthy();
    expect(screen.queryByText(/每 5 秒自动刷新（最长 60 秒）/)).toBeNull();
  });

  it("lists follow-up decisions in the recent decision rail", async () => {
    const base = demoSnapshot();
    const followupDecision: DecisionRecord = {
      ...handledDecision(),
      id: "dec-followup",
      kind: "followup",
      node_identifier: "MULT-230",
      gate_name: "G2 方案设计 · 人工接管",
      choice: "cancel_task",
      choice_label: "取消任务",
      status_from: "flow_design",
      status_to: null,
      path: "decisions/dec-followup.json",
    };
    envelope = {
      available: true,
      snapshot: {
        ...base,
        inbox: { ...base.inbox, waiting_signoffs: [], escalations: [], stuck: [] },
        decisions: [followupDecision],
      },
    };
    await openView(/^待我确认/);
    expect(await screen.findByText("取消任务")).toBeTruthy();
    expect(screen.getByText("G2 方案设计 · 人工接管 · MULT-230")).toBeTruthy();
    expect(screen.getByText("run-mult-233")).toBeTruthy();
  });
});

describe("run detail manual gate actions", () => {
  it("renders pending sign-off inline on the run detail with a single locate action", async () => {
    const base = demoSnapshot();
    const signoff = {
      ...signoffItem(),
      run_id: "run-m1-196",
      node_id: "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      node_identifier: "MULT-201",
    };
    envelope = {
      available: true,
      snapshot: { ...base, inbox: { ...base.inbox, waiting_signoffs: [signoff] } },
    };
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });

    expect(screen.getByText(CONSOLE_COPY.manualReviewBanner(1, signoff.gate_name))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.manualReviewCurrentTodo)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.manualReviewEntryLocation)).toBeTruthy();
    expect(document.getElementById("run-signoff-panel")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: /MULT-201 契约确认节点/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /人工门禁/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.manualReviewLocate }));
    expect(window.location.hash).toContain("view=run");
    expect(window.location.hash).not.toContain("view=inbox");
  });

  it("writes the sign-off back when the approve action is used", async () => {
    const base = demoSnapshot();
    const signoff = {
      ...signoffItem(),
      run_id: "run-m1-196",
      node_id: "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      node_identifier: "MULT-201",
    };
    envelope = {
      available: true,
      snapshot: { ...base, inbox: { ...base.inbox, waiting_signoffs: [signoff] } },
    };
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });

    const approve = screen.getByRole("button", { name: CONSOLE_COPY.inboxApprove }) as HTMLButtonElement;
    expect(approve.disabled).toBe(false);

    fireEvent.click(approve);

    await waitFor(() => {
      expect(screen.getByText(CONSOLE_COPY.signoffOutcomeApproveTitle(signoff.gate_name))).toBeTruthy();
    });
    expect(screen.queryByText(CONSOLE_COPY.inboxGateTitle)).toBeNull();
    expect(screen.getByText(CONSOLE_COPY.signoffNextApproveTitle)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.signoffRecordTitle)).toBeTruthy();

    const decisionCall = apiMock.request.mock.calls.find((call) => String(call[0]).includes("/pipeline-console/decision"));
    const body = JSON.parse(String((decisionCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      kind: "signoff",
      run_id: "run-m1-196",
      node_id: "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      choice: "approve",
      actor: "XHB",
    });
    expect(body.conditions).toEqual([]);
  });

  it("keeps manual gates informational and points upcoming manual gates to the inline panel", async () => {
    const base = demoSnapshot();
    const nodeId = "01a29313-cb4a-7168-97f8-1e65d7c1269a";
    envelope = {
      available: true,
      snapshot: {
        ...base,
        nodes: base.nodes.map((node) =>
          node.id === nodeId ? { ...node, station_key: "stage_4", station_name: "业务测试" } : node,
        ),
      },
    };
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });

    expect(screen.getByText(CONSOLE_COPY.manualReviewNextHint("人工审核"))).toBeTruthy();
    expect(document.querySelector("[data-manual-gate]")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /人工门禁/ })).toBeNull();
    expect(window.location.hash).toContain("view=run");
  });

  it("renders the escalation decision panel inline on the escalated run detail and submits a decision", async () => {
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });

    expect(screen.getByText(CONSOLE_COPY.escalationBanner(1, "MULT-201"))).toBeTruthy();
    expect(document.getElementById("run-escalation-panel")).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.escalationReasonLabel)).toBeTruthy();

    const radio = screen.getByRole("radio", { name: /追加一次重试/ });
    fireEvent.click(radio);
    fireEvent.change(screen.getByLabelText("决策说明"), { target: { value: "追加一次重试" } });
    const submit = screen.getByRole("button", { name: CONSOLE_COPY.inboxSubmitDecision }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);

    await waitFor(() => {
      expect(screen.getByText(CONSOLE_COPY.escalationOutcomeTitle("MULT-201"))).toBeTruthy();
    });
    expect(document.getElementById("run-escalation-panel")).toBeNull();
    const decisionCall = apiMock.request.mock.calls.find((call) => String(call[0]).includes("/pipeline-console/decision"));
    const body = JSON.parse(String((decisionCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      kind: "escalation",
      choice: "retry_extra",
      actor: "XHB",
      node_id: "01a29313-cb4a-7168-97f8-1e65d7c1269a",
    });
  });
});
