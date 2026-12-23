// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { loadDemoEnvelope } from "../server/pipeline-console/git";
import { PipelineConsolePage } from "./console-page";
import { CONSOLE_COPY } from "./copy";
import { evidenceSyncGap, type ConsoleNode, type ConsoleSnapshot, type DecisionRecord, type EvidenceDetail, type InboxSignoff, type InboxStuck, type SnapshotEnvelope } from "./model";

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
    conditions: [
      { id: "independent_review", label: "独立评审", detail: "reviewer approve", checked: true },
      { id: "evidence_chain", label: "证据哈希链", detail: "3 / 3 条校验一致", checked: true },
    ],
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

function stuckItem(): InboxStuck {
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
    if (raw.includes("/pipeline-console/artifact")) {
      const artifactUrl = new URL(raw, "http://localhost");
      const artifactPath = artifactUrl.searchParams.get("path") ?? "";
      return {
        available: true,
        path: artifactPath,
        commit: "4d1344a1200c2eacc9bb7c9469ee33c51bfd2343",
        kind: artifactPath.endsWith(".md") ? "markdown" : "text",
        content: artifactPath.endsWith(".md") ? "# MULT-220 设计稿\n\n接口契约与验收说明。" : "key: value",
        truncated: false,
        size: 20,
      };
    }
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
    expect(screen.getByText(CONSOLE_COPY.inboxStuckRequiredEvidence("实现证据"))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckNextStation("方案设计确认"))).toBeTruthy();
    expect(screen.getByText(/执行 Agent：方案设计 Agent/)).toBeTruthy();
    expect(screen.getByText(/耗时 3m/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckDeliveredHint)).toBeTruthy();
    expect(
      screen.getByText(`${CONSOLE_COPY.inboxStuckRecommendTitle}：${CONSOLE_COPY.inboxStuckTakeoverLabel}`),
    ).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckRecommendReason.run_delivered)).toBeTruthy();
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

  it("shows evidence readiness and per-option consequences for a stuck node waiting on the gate", async () => {
    const base = demoSnapshot();
    const template = base.evidence[0]!;
    const implementation: EvidenceDetail = {
      ...template,
      id: "evidence/run-m1-196/node-stuck/1.json",
      seq: 1,
      type: "implementation",
      type_label: "实现证据",
      node_id: "node-stuck",
      run_id: "run-m1-196",
      created_at: "2026-12-23T01:32:00.000Z",
      summary: "修复白名单并提交实现",
      payload: {
        type: "implementation",
        author: "FlowDeveloper",
        commit: "a".repeat(40),
        changed_files: [
          "apps/web/app/pipeline-console/snapshot/route.ts",
          "packages/custom-requirements/pipeline-console/copy.ts",
        ],
        commands: [
          {
            cmd: "pnpm --filter @multica/custom-requirements exec vitest run",
            exit_code: 0,
            stdout_hash: "b".repeat(64),
            tail: "ok",
          },
          { cmd: "git diff --check", exit_code: 0, stdout_hash: "c".repeat(64), tail: "" },
        ],
      },
    };
    const review: EvidenceDetail = {
      ...template,
      id: "evidence/run-m1-196/node-stuck/2.json",
      seq: 2,
      type: "review",
      type_label: "评审证据",
      node_id: "node-stuck",
      run_id: "run-m1-196",
      created_at: "2026-12-23T01:33:00.000Z",
      summary: "独立评审通过",
      payload: {
        type: "review",
        reviewer: "independent-reviewer",
        author: "FlowDeveloper",
        verdict: "approve",
      },
    };
    const item: InboxStuck = {
      ...stuckItem(),
      id: "stuck:evidence-pending",
      kind: "evidence_pending",
      node_kind: "task",
      evidence_count: 2,
      run_status: "in_progress",
      run_status_reason: "控制循环推进中",
      latest_task_run: {
        status: "completed",
        attempt: 1,
        max_attempts: 2,
        error: null,
        at: "2026-12-23T01:32:00.000Z",
        agent_name: "FlowDeveloper",
      },
      latest_comment: null,
    };
    envelope = {
      available: true,
      snapshot: {
        ...base,
        metrics: { ...base.metrics, waiting_confirmation: 0 },
        workflow: {
          ...base.workflow,
          stations: base.workflow.stations.map((station) =>
            station.status_key === "flow_design"
              ? { ...station, evidence_required: ["implementation", "review"], next_status_key: "flow_design_review" }
              : station,
          ),
        },
        evidence: [implementation, review],
        inbox: { ...base.inbox, waiting_signoffs: [], escalations: [], stuck: [item] },
      },
    };
    await openView(/^待我确认/);
    expect(await screen.findByText(/MULT-230 卡在设计工位/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckEvidenceTitle)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckEvidenceComplete(2, 2))).toBeTruthy();
    expect(
      screen.getByText(/本次改动 2 个文件；2 条命令全部成功（含 1 条自动化检查）/),
    ).toBeTruthy();
    expect(screen.getByText(/评审结论：通过 · 独立评审（评审人与作者不同）/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckEvidenceGatePending)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckConclusionReady(2))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckRecommendReasonEvidenceReady)).toBeTruthy();
    expect(
      screen.getByText(CONSOLE_COPY.inboxStuckRedispatchDescReady(false, "方案设计确认")),
    ).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxStuckSubmitNote)).toBeTruthy();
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

  it("renders a sign-off card, summarizes passing self-checks, and writes back approve", async () => {    envelope = withSignoffEnvelope();
    await openView(/^待我确认/);
    expect(await screen.findByText(/MULT-220 契约确认节点/)).toBeTruthy();
    expect(screen.getAllByText("G5 人工审核").length).toBeGreaterThan(0);
    expect(screen.getAllByText("contracts/billing.openapi.yaml").length).toBeGreaterThan(0);

    // System self-checks are read-only and summarized; no per-condition confirmation is required.
    expect(screen.getByText(CONSOLE_COPY.inboxGateSelfCheck(2, 0))).toBeTruthy();
    const approve = screen.getByRole("button", { name: CONSOLE_COPY.inboxApprove }) as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.inboxGateDetailsShow }));
    expect(screen.getByText(CONSOLE_COPY.inboxGateDetailsHide)).toBeTruthy();
    expect(screen.getAllByText("独立评审").length).toBeGreaterThan(0);
    expect(screen.getAllByText("证据哈希链").length).toBeGreaterThan(0);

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
    expect(body.conditions).toEqual([
      { label: "独立评审", checked: true },
      { label: "证据哈希链", checked: true },
    ]);
  });

  it("shows task context, artifacts, evidence commands and skipped rules in the detail panel", async () => {
    const base = demoSnapshot();
    const signoff: InboxSignoff = {
      ...signoffItem(),
      conditions: [
        { id: "required_evidence", label: "必需证据", detail: "required evidence present: implementation", checked: true },
        { id: "independent_review", label: "独立评审", detail: "rule disabled", checked: true },
        { id: "evidence_chain", label: "证据哈希链", detail: "3 / 3 条校验一致", checked: true },
      ],
      changed_files: [
        { path: "docs/MULT-220-design.md", note: "变更文件" },
        { path: "assets/preview.png", note: "变更文件" },
      ],
    };
    const implementation: EvidenceDetail = {
      ...base.evidence[0]!,
      id: "evidence/run-m1-196/node-sign/1.json",
      seq: 1,
      type: "implementation",
      type_label: "实现证据",
      node_id: "node-sign",
      node_identifier: "MULT-220",
      run_id: "run-m1-196",
      path: "evidence/run-m1-196/node-sign/1.json",
      summary: "CodeBot · 2 个变更文件 · 2 条命令",
      facts: [
        { label: "作者", value: "CodeBot" },
        { label: "提交", value: "4d1344a" },
      ],
      payload: {
        type: "implementation",
        node_id: "node-sign",
        author: "CodeBot",
        commit: "4d1344a1200c2eacc9bb7c9469ee33c51bfd2343",
        changed_files: ["docs/MULT-220-design.md", "assets/preview.png"],
        commands: [
          { cmd: "pnpm --filter @multica/web typecheck", exit_code: 0, stdout_hash: "a".repeat(64), tail: "ok" },
          { cmd: "pnpm --filter @multica/web test", exit_code: 1, stdout_hash: "b".repeat(64), tail: "failed" },
        ],
        contract_refs: ["MULT-220"],
      },
    };
    envelope = {
      available: true,
      snapshot: {
        ...base,
        evidence: [implementation, ...base.evidence],
        inbox: { ...base.inbox, waiting_signoffs: [signoff] },
      },
    };
    await openView(/^待我确认/);
    expect((await screen.findAllByText("docs/MULT-220-design.md")).length).toBeGreaterThan(0);
    expect(screen.getByText(CONSOLE_COPY.inboxTaskTitle)).toBeTruthy();
    // Acceptance anchors come from the node's implementation evidence instead of a permanent gap.
    expect(screen.queryByText(CONSOLE_COPY.inboxTaskAcceptanceGap)).toBeNull();
    expect(screen.getAllByText("MULT-220").length).toBeGreaterThan(0);
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceContractTitle)).toBeTruthy();
    expect(screen.getAllByText("assets/preview.png").length).toBeGreaterThan(0);
    expect(screen.getByText(/pnpm --filter @multica\/web typecheck/)).toBeTruthy();
    expect(screen.getByText(/pnpm --filter @multica\/web test/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceExit(1))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceTestsFailed(1))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxGateSkippedSummary(1, "独立评审"))).toBeTruthy();

    // Raw hashes and evidence storage paths stay out of the sign-off view; the evidence library owns them.
    expect(screen.queryByText("哈希链前驱")).toBeNull();
    expect(screen.queryByText(/evidence\/run-m1-196\/node-sign\/1\.json/)).toBeNull();

    // The primary Markdown artifact opens by default, so the artifact body loads without a click.
    await waitFor(() => {
      expect(screen.getByText(/MULT-220 设计稿/)).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: CONSOLE_COPY.inboxArtifactExpand })).toBeNull();

    // Only auto-advance remains as a checkbox; passing self-checks are summarized without confirmation.
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByText(CONSOLE_COPY.inboxGateSelfCheck(2, 1))).toBeTruthy();
    const approve = screen.getByRole("button", { name: CONSOLE_COPY.inboxApprove }) as HTMLButtonElement;
    expect(approve.disabled).toBe(false);

    const artifactCall = apiMock.request.mock.calls.find((call) =>
      String(call[0]).includes("/pipeline-console/artifact"),
    );
    expect(String(artifactCall?.[0])).toContain("path=docs%2FMULT-220-design.md");
    expect(String(artifactCall?.[0])).toContain("node=node-sign");
    expect(String(artifactCall?.[0])).toContain("mode=demo");
  });

  it("presents design gates around the design document and labels evidence as design output", async () => {
    const base = demoSnapshot();
    const signoff: InboxSignoff = {
      ...signoffItem(),
      id: "signoff:node-design:flow_design_review",
      node_id: "node-design",
      node_identifier: "MULT-229",
      node_title: "方案设计评审",
      issue_id: "issue-design",
      issue_identifier: "MULT-229",
      gate_name: "G3 方案设计确认",
      station_key: "flow_design_review",
      status_key: "flow_design_review",
      status_name: "方案设计确认",
      next_status_key: "station_7",
      back_status_key: "flow_design",
      conditions: [
        { id: "required_evidence", label: "必需证据", detail: "required evidence present: implementation", checked: true },
        { id: "evidence_chain", label: "证据哈希链", detail: "2 / 2 条校验一致", checked: true },
        { id: "ci", label: "CI 状态", detail: "CI conclusion unavailable; rule skipped", checked: true },
      ],
      changed_files: [{ path: "docs/MULT-229-design.md", note: "变更文件" }],
      requirements: {
        description: "把方案设计确认页的要求正文与产出物放在最前面。",
        clauses: [
          { title: "验收标准", content: "- 方案覆盖范围边界、技术方案与实施步骤。" },
          { title: "工位要求", content: "- 纯文档交付：提交限定在 docs/ 白名单内。" },
        ],
      },
    };
    const design: EvidenceDetail = {
      ...base.evidence[0]!,
      id: "evidence/run-m1-196/node-design/1.json",
      seq: 1,
      type: "implementation",
      type_label: "实现证据",
      node_id: "node-design",
      node_identifier: "MULT-229",
      path: "evidence/run-m1-196/node-design/1.json",
      summary: "FlowDesigner · 1 个变更文件",
      payload: {
        type: "implementation",
        node_id: "node-design",
        author: "FlowDesigner",
        commit: "4d1344a1200c2eacc9bb7c9469ee33c51bfd2343",
        changed_files: ["docs/MULT-229-design.md"],
        contract_refs: ["MULT-229#验收标准"],
        commands: [{ cmd: "git diff --cached --check", exit_code: 0, stdout_hash: "c".repeat(64), tail: "" }],
      },
    };
    envelope = {
      available: true,
      snapshot: {
        ...base,
        evidence: [design, ...base.evidence],
        inbox: { ...base.inbox, waiting_signoffs: [signoff] },
      },
    };
    await openView(/^待我确认/);
    expect(await screen.findByRole("heading", { level: 2, name: "MULT-229 方案设计评审" })).toBeTruthy();
    // The task description and requirement clauses come first, and the flow consequence is stated once.
    expect(screen.getByText(CONSOLE_COPY.inboxTaskDescription)).toBeTruthy();
    expect(screen.getByText(/把方案设计确认页的要求正文与产出物放在最前面/)).toBeTruthy();
    expect(screen.getAllByText("MULT-229#验收标准").length).toBeGreaterThan(0);
    expect(screen.getByText(/方案覆盖范围边界、技术方案与实施步骤/)).toBeTruthy();
    expect(screen.getByText(/纯文档交付：提交限定在 docs\/ 白名单内/)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxTaskRequirementDeclared)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxTaskRequirementUndeclared)).toBeTruthy();
    expect(screen.getAllByText(/退回后回到「方案设计」/)).toHaveLength(1);
    expect(screen.queryByText("你的决定会怎样")).toBeNull();
    // The design document is inlined on first paint and labeled as the design body.
    expect(await screen.findByText(/MULT-220 设计稿/)).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.inboxArtifactDesignDoc).length).toBeGreaterThan(0);
    // Raw evidence records stay folded as audit material, not judgment inputs.
    expect(screen.queryByText(CONSOLE_COPY.inboxDesignEvidenceLabel)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(CONSOLE_COPY.inboxEvidenceAuditToggle(1)) }),
    );
    expect(screen.getByText(CONSOLE_COPY.inboxDesignEvidenceLabel)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxDesignEvidenceChecksTitle(1))).toBeTruthy();

    const approve = screen.getByRole("button", { name: CONSOLE_COPY.inboxApprove }) as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    expect(screen.getByText(CONSOLE_COPY.inboxGateSelfCheck(2, 1))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxGateSkippedSummary(1, "CI 状态"))).toBeTruthy();
  });

  it("presents decision basis in the sign-off panel: acceptance, doc-only tests, review and gate outcome", async () => {
    const base = demoSnapshot();
    const signoff: InboxSignoff = {
      ...signoffItem(),
      changed_files: [{ path: "docs/MULT-220-design.md", note: "变更文件" }],
      conditions: [{ id: "evidence_chain", label: "证据哈希链", detail: "3 / 3 条校验一致", checked: true }],
    };
    const baseEvidence = base.evidence[0]!;
    const implementation: EvidenceDetail = {
      ...baseEvidence,
      id: "evidence/run-m1-196/node-sign/1.json",
      seq: 1,
      type: "implementation",
      type_label: "实现证据",
      node_id: "node-sign",
      node_identifier: "MULT-220",
      path: "evidence/run-m1-196/node-sign/1.json",
      summary: "FlowDesigner 提交 1 个变更文件 · 运行 2 条自测命令",
      payload: {
        type: "implementation",
        node_id: "node-sign",
        author: "FlowDesigner",
        commit: "4d1344a1200c2eacc9bb7c9469ee33c51bfd2343",
        changed_files: ["docs/MULT-220-design.md"],
        commands: [
          { cmd: "git diff --cached --check", exit_code: 0, stdout_hash: "e3b0".padEnd(64, "0"), tail: "" },
          {
            cmd: "git show HEAD:docs/MULT-220-design.md | tail -8",
            exit_code: 0,
            stdout_hash: "a".repeat(64),
            tail: "## 六、追溯",
          },
        ],
        contract_refs: ["MULT-220#验收标准", "docs/MULT-220-design.md", "packages/custom-requirements/model.ts"],
      },
    };
    const review: EvidenceDetail = {
      ...baseEvidence,
      id: "evidence/run-m1-196/node-sign/2.json",
      seq: 2,
      type: "review",
      type_label: "独立评审",
      node_id: "node-sign",
      node_identifier: "MULT-220",
      path: "evidence/run-m1-196/node-sign/2.json",
      summary: "Reviewer-A 通过 · 1 条发现",
      payload: {
        type: "review",
        node_id: "node-sign",
        reviewer: "Reviewer-A",
        author: "FlowDesigner",
        verdict: "approve",
        findings: [{ severity: "minor", message: "补充回滚说明", file: "docs/MULT-220-design.md" }],
      },
    };
    const gate: EvidenceDetail = {
      ...baseEvidence,
      id: "evidence/run-m1-196/node-sign/3.json",
      seq: 3,
      type: "gate",
      type_label: "门禁报告",
      node_id: "node-sign",
      node_identifier: "MULT-220",
      path: "evidence/run-m1-196/node-sign/3.json",
      summary: "门禁通过：2 / 3 项检查",
      payload: {
        type: "gate",
        node_id: "node-sign",
        verdict: "pass",
        checks: [
          { id: "schema", passed: true, detail: "all records match the evidence schema" },
          { id: "commands", passed: true, detail: "2 command(s) exited 0 with verified stdout_hash" },
          { id: "ci", passed: true, detail: "rule disabled" },
        ],
        timestamp: "2026-12-21T12:17:23.776Z",
      },
    };
    envelope = {
      available: true,
      snapshot: {
        ...base,
        evidence: [implementation, review, gate, ...base.evidence],
        inbox: { ...base.inbox, waiting_signoffs: [signoff] },
      },
    };
    await openView(/^待我确认/);
    expect((await screen.findAllByText("MULT-220#验收标准")).length).toBeGreaterThan(0);
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceTestsDocOnly(2))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceReviewApprove)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceReviewIndependent)).toBeTruthy();
    expect(screen.getByText("补充回滚说明")).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceGateAllPass(2, 1))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceGateSummaryPass(2, 1))).toBeTruthy();
    // Gate report itemizes every check in plain language instead of only a pass ratio.
    expect(screen.getByText("材料格式")).toBeTruthy();
    expect(screen.getByText("提交的记录格式都正确")).toBeTruthy();
    expect(screen.getByText("提交的命令")).toBeTruthy();
    expect(screen.getByText("2 条命令全部成功执行，输出已核对")).toBeTruthy();
    expect(screen.getByText("持续集成（CI）")).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.inboxEvidenceGateCheckPass)).toHaveLength(2);
    expect(screen.getAllByText(CONSOLE_COPY.inboxEvidenceGateCheckSkip).length).toBeGreaterThan(0);
    // Summary strip, changed/reference split and command kinds make the decision basis scannable.
    expect(screen.getByText(CONSOLE_COPY.inboxSummaryRequirements)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxSummaryReqCount(1))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxSummaryChecksDocOnly(2))).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceTagChanged)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceTagReference)).toBeTruthy();
    expect(screen.getByText("packages/custom-requirements/model.ts")).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxEvidenceFilesHint)).toBeTruthy();
    expect(screen.getByText("检查格式")).toBeTruthy();
    expect(screen.getByText("确认文件已提交")).toBeTruthy();
    // Raw output hashes stay in audit details rather than the judgment surface.
    expect(screen.queryByText(/stdout/)).toBeNull();
  });

  it("merges duplicate implementation re-submissions and shows the shared basis once", async () => {
    const base = demoSnapshot();
    const baseEvidence = base.evidence[0]!;
    const signoff: InboxSignoff = {
      ...signoffItem(),
      conditions: [{ id: "evidence_chain", label: "证据哈希链", detail: "3 / 3 条校验一致", checked: true }],
      changed_files: [],
    };
    const implementation = (
      seq: number,
      commit: string,
      author: string,
      summary: string,
      changedFiles: string[],
      contractRefs: string[],
      command: string,
      createdAt: string,
    ): EvidenceDetail => ({
      ...baseEvidence,
      id: `evidence/run-m1-196/node-sign/${seq}.json`,
      seq,
      type: "implementation",
      type_label: "实现证据",
      node_id: "node-sign",
      node_identifier: "MULT-220",
      path: `evidence/run-m1-196/node-sign/${seq}.json`,
      summary,
      created_at: createdAt,
      payload: {
        type: "implementation",
        node_id: "node-sign",
        author,
        commit,
        changed_files: changedFiles,
        contract_refs: contractRefs,
        commands: [{ cmd: command, exit_code: 0, stdout_hash: "a".repeat(64), tail: "ok" }],
      },
    });
    const design = implementation(
      1,
      "1".repeat(40),
      "FlowDesigner",
      "FlowDesigner 设计稿提交",
      ["docs/MULT-220-design.md"],
      ["MULT-220#验收标准"],
      "git diff --cached --check",
      "2026-12-20T10:00:00.000Z",
    );
    const previous = implementation(
      2,
      "2".repeat(40),
      "FlowDeveloper",
      "FlowDeveloper 首版实现",
      ["packages/a.ts"],
      ["MULT-220#验收标准"],
      "pnpm --filter old check",
      "2026-12-20T10:30:00.000Z",
    );
    const latest = implementation(
      3,
      "3".repeat(40),
      "FlowDeveloper",
      "FlowDeveloper 最新实现",
      ["packages/b.ts", "packages/a.ts"],
      ["MULT-220#验收标准", "scripts/ref.ts"],
      "pnpm --filter new test",
      "2026-12-20T11:00:00.000Z",
    );
    const duplicate = implementation(
      4,
      "3".repeat(40),
      "FlowDeveloper",
      "FlowDeveloper 最新实现",
      ["packages/a.ts", "packages/b.ts"],
      ["MULT-220#验收标准", "scripts/ref.ts"],
      "pnpm --filter new test",
      "2026-12-20T11:30:00.000Z",
    );
    const gate: EvidenceDetail = {
      ...baseEvidence,
      id: "evidence/run-m1-196/node-sign/5.json",
      seq: 5,
      type: "gate",
      type_label: "门禁报告",
      node_id: "node-sign",
      node_identifier: "MULT-220",
      path: "evidence/run-m1-196/node-sign/5.json",
      created_at: "2026-12-20T11:40:00.000Z",
      payload: {
        type: "gate",
        node_id: "node-sign",
        verdict: "pass",
        checks: [{ id: "schema", passed: true, detail: "all records match the evidence schema" }],
        evidence_hashes: ["a"],
        timestamp: "2026-12-20T11:40:00.000Z",
      },
    };
    const review: EvidenceDetail = {
      ...baseEvidence,
      id: "evidence/run-m1-196/node-sign/6.json",
      seq: 6,
      type: "review",
      type_label: "独立评审",
      node_id: "node-sign",
      node_identifier: "MULT-220",
      path: "evidence/run-m1-196/node-sign/6.json",
      created_at: "2026-12-20T11:50:00.000Z",
      payload: { type: "review", node_id: "node-sign", reviewer: "Reviewer-A", author: "FlowDeveloper", verdict: "approve" },
    };
    envelope = {
      available: true,
      snapshot: {
        ...base,
        evidence: [design, previous, latest, duplicate, gate, review, ...base.evidence],
        inbox: { ...base.inbox, waiting_signoffs: [signoff] },
      },
    };
    await openView(/^待我确认/);
    expect(await screen.findByRole("heading", { level: 2, name: /MULT-220 契约确认节点/ })).toBeTruthy();

    // One overview sentence explains how many submissions arrived and that repeats were merged.
    expect(screen.getByText(/实现证据 4 份、独立评审 1 份、门禁报告 1 份/)).toBeTruthy();
    expect(screen.getByText(/其中 1 条为内容相同的重复上报，已合并展示/)).toBeTruthy();
    // Shared basis appears once at node level instead of on every evidence card.
    expect(screen.getAllByText(CONSOLE_COPY.inboxEvidenceContractTitle)).toHaveLength(1);
    expect(screen.getAllByText(CONSOLE_COPY.inboxEvidenceContractFiles)).toHaveLength(1);
    expect(screen.getAllByText(CONSOLE_COPY.inboxEvidenceTagChanged)).toHaveLength(3);
    expect(screen.getAllByText(CONSOLE_COPY.inboxEvidenceTagReference)).toHaveLength(1);
    expect(screen.getByText("scripts/ref.ts")).toBeTruthy();
    // Identical re-submissions collapse into one card with a merged note.
    expect(screen.getAllByText("FlowDeveloper 最新实现")).toHaveLength(1);
    expect(screen.getByText(/已合并 1 条内容相同的重复上报（/)).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.inboxEvidenceBadgeLatest)).toHaveLength(3);
    // Older submissions stay behind the collapsed history toggle.
    expect(screen.queryByText("FlowDeveloper 首版实现")).toBeNull();
    expect(screen.queryByText("FlowDesigner 设计稿提交")).toBeNull();
    expect(screen.queryByText("pnpm --filter old check")).toBeNull();
    const historyButton = screen.getByRole("button", {
      name: new RegExp(CONSOLE_COPY.inboxEvidenceHistoryToggle(2)),
    });
    fireEvent.click(historyButton);
    expect(screen.getByText("FlowDeveloper 首版实现")).toBeTruthy();
    expect(screen.getByText("FlowDesigner 设计稿提交")).toBeTruthy();
    expect(screen.getAllByText(CONSOLE_COPY.inboxEvidenceBadgeHistory).length).toBeGreaterThanOrEqual(2);
    // History cards start collapsed; expanding one reveals its own commands.
    expect(screen.queryByText("pnpm --filter old check")).toBeNull();
    fireEvent.click(screen.getByText("FlowDeveloper 首版实现").closest("button")!);
    expect(screen.getByText("pnpm --filter old check")).toBeTruthy();
  });

  it("blocks approval when a gate check failed and submits reject instead", async () => {
    const base = demoSnapshot();
    const signoff: InboxSignoff = {
      ...signoffItem(),
      conditions: [
        {
          id: "independent_review",
          label: "独立评审",
          detail: "review.verdict = reject（Reviewer-A 提出 2 条发现）",
          checked: false,
        },
        { id: "ci", label: "CI 状态", detail: "CI conclusion unavailable; rule skipped", checked: true },
      ],
    };
    envelope = {
      available: true,
      snapshot: { ...base, inbox: { ...base.inbox, waiting_signoffs: [signoff] } },
    };
    await openView(/^待我确认/);
    expect(await screen.findByText(CONSOLE_COPY.inboxGateFailNote)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxGateSkippedSummary(1, "CI 状态"))).toBeTruthy();
    const approve = screen.getByRole("button", { name: CONSOLE_COPY.inboxApprove }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(screen.getByText(CONSOLE_COPY.inboxHintFailed(1))).toBeTruthy();
    const reject = screen.getByRole("button", { name: CONSOLE_COPY.inboxReject }) as HTMLButtonElement;
    expect(reject.disabled).toBe(false);
    fireEvent.click(reject);
    await waitFor(() => {
      expect(screen.getByText(new RegExp(CONSOLE_COPY.inboxSubmitted))).toBeTruthy();
    });
    const decisionCall = apiMock.request.mock.calls.find((call) => String(call[0]).includes("/pipeline-console/decision"));
    const body = JSON.parse(String((decisionCall?.[1] as { body?: string }).body)) as Record<string, unknown>;
    expect(body).toMatchObject({ kind: "signoff", choice: "reject", actor: "XHB" });
    expect(body.conditions).toEqual([
      { label: "独立评审", checked: false },
      { label: "CI 状态", checked: true },
    ]);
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
    expect(screen.getByText(CONSOLE_COPY.inboxGateTitle)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.inboxGateSelfCheck(2, 0))).toBeTruthy();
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
    expect(body.conditions).toEqual([
      { label: "独立评审", checked: true },
      { label: "证据哈希链", checked: true },
    ]);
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

describe("sync health hints", () => {
  function syncGapSnapshot(withEvidence: boolean): ConsoleSnapshot {
    const base = demoSnapshot();
    const run = base.runs[0]!;
    const activeNode: ConsoleNode = {
      ...base.nodes[0]!,
      id: "node-sync-gap",
      key: "MULT-225",
      identifier: "MULT-225",
      title: "同步提示验证节点",
      status: "running",
      status_label: "执行中",
      station_key: "flow_design",
      station_name: "方案设计",
      dispatched_at: "2026-12-20T10:00:00.000Z",
      updated_at: "2026-12-20T10:00:00.000Z",
      evidence_ids: withEvidence ? ["sync-evidence-1"] : [],
    };
    const evidenceItem: EvidenceDetail = {
      ...base.evidence[0]!,
      id: "sync-evidence-1",
      node_id: activeNode.id,
      node_identifier: "MULT-225",
      run_id: run.id,
      type: "implementation",
    };
    const syncedRun = {
      ...run,
      status: "in_progress" as const,
      status_reason: "",
      node_ids: [activeNode.id],
      evidence_ids: withEvidence ? [evidenceItem.id] : [],
    };
    return {
      ...base,
      source: { ...base.source, state_branch_updated_at: "2026-12-20T10:05:00.000Z" },
      runs: [syncedRun],
      nodes: [activeNode],
      evidence: withEvidence ? [evidenceItem] : [],
      gate_reports: [],
      inbox: { waiting_signoffs: [], escalations: [] },
    };
  }

  it("flags a running station whose evidence has not reached the state branch", async () => {
    const snapshot = syncGapSnapshot(false);
    expect(evidenceSyncGap(snapshot, snapshot.runs[0]!)).toMatchObject({
      node_id: "node-sync-gap",
      station_name: "方案设计",
      missing_types: ["implementation"],
    });
    expect(
      evidenceSyncGap(snapshot, snapshot.runs[0]!, Date.parse("2026-12-20T10:01:00.000Z")),
    ).toBeNull();
    expect(evidenceSyncGap(syncGapSnapshot(true), syncGapSnapshot(true).runs[0]!)).toBeNull();

    envelope = { available: true, snapshot };
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    expect(screen.getByText(CONSOLE_COPY.healthBranchUpdated)).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.syncGapChip)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });
    expect(document.querySelector("[data-sync-gap-banner]")).toBeTruthy();
    expect(
      screen.getAllByText(CONSOLE_COPY.syncGapMissing("方案设计", "implementation", "2h 0m")).length,
    ).toBeGreaterThan(0);
    expect(document.querySelector("[data-sync-gap]")).toBeTruthy();
  });
});

describe("Stage 2 evidence view", () => {
  it("filters evidence, shows the detail drawer, and jumps to trace", async () => {
    await openView(/^证据库/);
    expect(await screen.findByRole("heading", { name: CONSOLE_COPY.evidenceTitle })).toBeTruthy();
    expect(document.querySelectorAll("[data-evidence-id]")).toHaveLength(14);
    expect(screen.getByText(CONSOLE_COPY.evidenceDetailPayload)).toBeTruthy();
    expect(screen.getAllByText(/sha256:/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "独立评审" }));
    expect(document.querySelectorAll("[data-evidence-id]")).toHaveLength(5);

    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${CONSOLE_COPY.evidenceFilterAll}$`) }));
    fireEvent.change(screen.getByLabelText(CONSOLE_COPY.evidenceSearchPlaceholder), { target: { value: "MULT-201" } });
    expect(document.querySelectorAll("[data-evidence-id]")).toHaveLength(7);

    fireEvent.change(screen.getByLabelText(CONSOLE_COPY.evidenceSearchPlaceholder), { target: { value: "no-such-evidence" } });
    expect(screen.getByText(CONSOLE_COPY.evidenceEmptyFiltered)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(CONSOLE_COPY.evidenceSearchPlaceholder), { target: { value: "MULT-202" } });
    const rows = document.querySelectorAll<HTMLElement>("[data-evidence-id]");
    expect(rows.length).toBeGreaterThan(0);
    fireEvent.click(rows[0]!);
    expect(window.location.hash).not.toContain("view=run");

    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.evidenceOpenTrace }));
    await waitFor(() => {
      expect(window.location.hash).toContain("view=trace");
    });
  });

  it("shows broken-chain warning state for tampered evidence", async () => {
    const base = demoSnapshot();
    const brokenEvidence = base.evidence.map((item, index) =>
      index === 0 ? { ...item, chain_ok: false, chain_error: "记录内容与 hash 不一致" } : item,
    );
    envelope = {
      available: true,
      snapshot: {
        ...base,
        evidence: brokenEvidence,
        health: { ...base.health, hash_chain_ok: false, hash_chain_verified: 13 },
      },
    };
    await openView(/^证据库/);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(CONSOLE_COPY.evidenceBrokenBanner)).toBeTruthy();
    expect(screen.getByText("断链")).toBeTruthy();
    expect(screen.getAllByText("未通过").length).toBeGreaterThan(0);
    fireEvent.click(document.querySelector<HTMLElement>(`[data-evidence-id="${brokenEvidence[0]?.id}"]`)!);
    expect(screen.getByText("记录内容与 hash 不一致")).toBeTruthy();
  });
});

describe("Stage 2 trace view", () => {
  it("renders the nine-step audit chain for the selected run from run detail, not a top-level menu", async () => {
    renderPage({ initialDemo: true });
    await screen.findByRole("heading", { name: CONSOLE_COPY.overviewTitle });
    expect(screen.queryByRole("button", { name: CONSOLE_COPY.navTrace })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /M1 单节点闭环试点/ }));
    await screen.findByRole("heading", { name: /M1 单节点闭环试点/ });
    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.viewTrace }));

    expect((await screen.findAllByRole("heading", { name: /追溯链/ })).length).toBeGreaterThan(0);
    expect(window.location.hash).toContain("view=trace");
    expect(window.location.hash).toContain("run=run-m1-196");
    expect(document.querySelectorAll("[data-trace-step]")).toHaveLength(9);
    expect(screen.getByText(CONSOLE_COPY.traceIntegrityOk)).toBeTruthy();
    expect(screen.getByText("14 / 14 证据哈希与状态分支一致")).toBeTruthy();
    expect(screen.getAllByText(/MULT-196/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/MULT-201/).length).toBeGreaterThan(0);
    expect(screen.getByText(/MULT-203/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.traceOpenBranch }));
    await waitFor(() => {
      expect(screen.getByText(new RegExp(CONSOLE_COPY.traceBranchCopied))).toBeTruthy();
    });
    expect(window.location.hash).toContain("view=trace");

    fireEvent.click(screen.getByRole("button", { name: CONSOLE_COPY.backRunDetail }));
    await waitFor(() => {
      expect(window.location.hash).toContain("view=run");
    });
    expect(window.location.hash).toContain("run=run-m1-196");
  });
});
