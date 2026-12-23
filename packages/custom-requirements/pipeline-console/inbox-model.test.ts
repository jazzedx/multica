// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  blockedRouteTargets,
  evidenceCommandKind,
  evidenceCommandKindLabel,
  evidenceCommands,
  evidenceContractRefs,
  evidenceFiles,
  evidenceFindings,
  evidenceGateChecks,
  evidenceRelatedFiles,
  evidenceReproCommand,
  evidenceReviewInfo,
  evidenceVerificationSummary,
  followupActionAvailable,
  formatAssignee,
  gateConditionState,
  inboxChangedFiles,
  inboxEvidenceOverview,
  isDesignGate,
  isFollowupTakeover,
  isQueuedTaskStatus,
  nodeAcceptanceRefs,
  nodeEvidenceFiles,
  queuedTooLong,
  recommendFollowupAction,
  recommendStuckAction,
  signoffReviewState,
  stuckEvidenceReadiness,
  stuckStateSignature,
} from "./inbox-model";
import type {
  ConsoleStation,
  EvidenceDetail,
  GateReport,
  InboxSignoff,
  InboxStuck,
  InboxStuckFollowup,
} from "./model";
import { gateCheckDetailText } from "./model";

function evidence(overrides: Partial<EvidenceDetail>): EvidenceDetail {
  return {
    id: "evidence/run-1/node-1/1.json",
    seq: 1,
    type: "implementation",
    type_label: "实现证据",
    node_id: "node-1",
    node_identifier: "MULT-1",
    run_id: "run-1",
    verdict: "pass",
    status_label: "通过",
    tone: "green",
    hash: "a".repeat(64),
    prev_hash: "0".repeat(64),
    chain_ok: true,
    chain_error: null,
    created_at: "2026-12-20T10:00:00.000Z",
    path: "evidence/run-1/node-1/1.json",
    summary: "",
    facts: [],
    payload: {},
    ...overrides,
  };
}

function signoff(overrides: Partial<InboxSignoff> = {}): InboxSignoff {
  return {
    id: "signoff:node-1:flow_review",
    run_id: "run-1",
    node_id: "node-1",
    node_identifier: "MULT-1",
    node_title: "节点一",
    issue_id: "issue-1",
    issue_identifier: "MULT-1",
    gate_name: "G5 人工审核",
    station_key: "flow_review",
    status_key: "flow_review",
    status_name: "人工审核",
    next_status_key: "flow_merge",
    back_status_key: "stage_4",
    waiting_since: "2026-12-20T11:40:00.000Z",
    conditions: [],
    changed_files: [],
    evidence_path: null,
    gate_hash: null,
    ...overrides,
  };
}

describe("gateConditionState", () => {
  it("separates system pass, skipped rules and failures", () => {
    expect(
      gateConditionState({ id: "schema", label: "证据 Schema", detail: "all records match", checked: true }),
    ).toBe("pass");
    expect(
      gateConditionState({ id: "independent_review", label: "独立评审", detail: "rule disabled", checked: true }),
    ).toBe("skip");
    expect(
      gateConditionState({
        id: "ci",
        label: "CI 状态",
        detail: "CI conclusion unavailable; rule skipped",
        checked: true,
      }),
    ).toBe("skip");
    expect(
      gateConditionState({ id: "independent_review", label: "独立评审", detail: "review.verdict = reject", checked: false }),
    ).toBe("fail");
    expect(
      gateConditionState({ id: "ci", label: "CI 状态", detail: "rule disabled", checked: false }),
    ).toBe("fail");
    expect(
      gateConditionState({ id: "ci", label: "CI 状态", detail: "未获取到 CI 结论，规则跳过", checked: true }),
    ).toBe("skip");
  });

  it("localizes raw gate diagnostics into readable Chinese results", () => {
    expect(gateCheckDetailText("schema", true, "all records match the evidence schema")).toBe(
      "提交的记录格式都正确",
    );
    expect(
      gateCheckDetailText("commands", true, "2 command(s) exited 0 with verified stdout_hash"),
    ).toBe("2 条命令全部成功执行，输出已核对");
    expect(gateCheckDetailText("changed_files", true, "1 changed file(s) within allowlist")).toBe(
      "1 个改动文件都在允许范围内",
    );
    expect(gateCheckDetailText("ci", true, "CI conclusion unavailable; rule skipped")).toBe(
      "暂时拿不到 CI 结果，已跳过",
    );
    expect(gateCheckDetailText("independent_review", true, "rule disabled")).toBe("本环节不要求");
    expect(
      gateCheckDetailText("independent_review", false, "reviewer reviewer-qa is independent; verdict=reject"),
    ).toBe("独立评审未通过：reviewer reviewer-qa is independent; verdict=reject");
  });
});

describe("inbox changed files", () => {
  it("merges sign-off changed files with implementation evidence", () => {
    const older = evidence({
      id: "evidence/run-1/node-1/1.json",
      seq: 1,
      created_at: "2026-12-20T09:00:00.000Z",
      payload: {
        type: "implementation",
        node_id: "node-1",
        commit: "1111111",
        changed_files: ["docs/design.md", "src/app.ts"],
      },
    });
    const newer = evidence({
      id: "evidence/run-1/node-1/3.json",
      seq: 3,
      created_at: "2026-12-20T11:00:00.000Z",
      payload: {
        type: "implementation",
        node_id: "node-1",
        commit: "2222222",
        changed_files: ["docs/design.md", "assets/logo.png"],
      },
    });
    const review = evidence({
      id: "evidence/run-1/node-1/4.json",
      seq: 4,
      type: "review",
      payload: { type: "review", findings: [] },
    });
    const item = signoff({ changed_files: [{ path: "docs/design.md", note: "变更文件" }] });

    expect(inboxChangedFiles(item, [older, newer, review])).toEqual([
      { path: "docs/design.md", note: "变更文件" },
      { path: "assets/logo.png", note: "变更文件" },
      { path: "src/app.ts", note: "变更文件" },
    ]);
  });
});

describe("evidence payload extracts", () => {
  it("reads commands, findings and files defensively", () => {
    const implementation = evidence({
      payload: {
        changed_files: ["src/a.ts", 42, ""],
        commands: [
          { cmd: "pnpm test", exit_code: 0, stdout_hash: "c".repeat(64), tail: "ok" },
          { cmd: "  ", exit_code: 0 },
          { exit_code: 1 },
        ],
      },
    });
    expect(evidenceFiles(implementation)).toEqual(["src/a.ts"]);
    const commands = evidenceCommands(implementation);
    expect(commands).toEqual([
      { cmd: "pnpm test", exit_code: 0, stdout_hash: "c".repeat(64), tail: "ok" },
    ]);
    expect(evidenceReproCommand(commands)).toBe("pnpm test");

    const review = evidence({
      payload: {
        findings: [
          { severity: "blocking", message: "缺少回滚方案", file: "docs/design.md", line: 12 },
          { severity: "minor", message: "命名不一致" },
          { message: "" },
          "skip",
        ],
      },
    });
    expect(evidenceFindings(review)).toEqual([
      { severity: "blocking", message: "缺少回滚方案", file: "docs/design.md", line: 12 },
      { severity: "minor", message: "命名不一致", file: null, line: null },
    ]);
    expect(evidenceCommands(review)).toEqual([]);
  });
});

describe("evidence decision basis", () => {
  it("classifies commands and flags doc-only verification", () => {
    expect(evidenceCommandKind("git diff --cached --check")).toBe("git");
    expect(evidenceCommandKind("pnpm --filter @multica/web test")).toBe("test");
    expect(evidenceCommandKind("pnpm --filter @multica/web typecheck")).toBe("typecheck");
    expect(evidenceCommandKind("node scripts/check-ui-radius-tokens.mjs")).toBe("check");

    const docOnly = [
      { cmd: "git diff --cached --check", exit_code: 0, stdout_hash: "", tail: "" },
      { cmd: "git show HEAD:docs/design.md | tail -8", exit_code: 0, stdout_hash: "", tail: "" },
    ];
    expect(evidenceVerificationSummary(docOnly)).toEqual({
      total: 2,
      failed: 0,
      automated: 0,
      automatedPassed: 0,
      docOnly: true,
    });

    const mixed = [
      { cmd: "pnpm --filter @multica/web typecheck", exit_code: 0, stdout_hash: "", tail: "" },
      { cmd: "pnpm --filter @multica/web test", exit_code: 1, stdout_hash: "", tail: "" },
    ];
    expect(evidenceVerificationSummary(mixed)).toEqual({
      total: 2,
      failed: 1,
      automated: 2,
      automatedPassed: 1,
      docOnly: false,
    });
    expect(evidenceVerificationSummary([]).docOnly).toBe(false);
  });

  it("splits contract refs into acceptance anchors and files, deduplicated per node", () => {
    const first = evidence({
      payload: {
        type: "implementation",
        contract_refs: [
          "MULT-225#验收标准",
          "MULT-225#工位要求",
          "docs/design.md",
          "packages/custom-requirements/model.ts",
        ],
      },
    });
    expect(evidenceContractRefs(first)).toEqual({
      acceptance: ["MULT-225#验收标准", "MULT-225#工位要求"],
      files: ["docs/design.md", "packages/custom-requirements/model.ts"],
    });
    const second = evidence({
      id: "evidence/run-1/node-1/2.json",
      seq: 2,
      payload: { type: "implementation", contract_refs: ["MULT-225#验收标准"] },
    });
    expect(nodeAcceptanceRefs([first, second])).toEqual(["MULT-225#验收标准", "MULT-225#工位要求"]);
  });

  it("reads review independence and localizes gate checks for sign-off", () => {
    const review = evidence({
      type: "review",
      payload: { type: "review", reviewer: "Reviewer-A", author: "FlowDesigner", verdict: "approve" },
    });
    expect(evidenceReviewInfo(review)).toEqual({
      reviewer: "Reviewer-A",
      author: "FlowDesigner",
      approve: true,
      independent: true,
    });
    const sameAuthor = evidence({
      type: "review",
      payload: { type: "review", reviewer: "FlowDesigner", author: "FlowDesigner", verdict: "reject" },
    });
    expect(evidenceReviewInfo(sameAuthor).independent).toBe(false);
    expect(evidenceReviewInfo(sameAuthor).approve).toBe(false);

    const gate = evidence({
      type: "gate",
      payload: {
        type: "gate",
        checks: [
          { id: "commands", passed: true, detail: "2 command(s) exited 0 with verified stdout_hash" },
          { id: "ci", passed: true, detail: "CI conclusion unavailable; rule skipped" },
          { id: "changed_files", passed: false, detail: "files outside allowlist: scripts/x.sh" },
        ],
      },
    });
    expect(evidenceGateChecks(gate)).toEqual([
      {
        id: "commands",
        label: "提交的命令",
        passed: true,
        detail: "2 条命令全部成功执行，输出已核对",
        skipped: false,
      },
      { id: "ci", label: "持续集成（CI）", passed: true, detail: "暂时拿不到 CI 结果，已跳过", skipped: true },
      {
        id: "changed_files",
        label: "改动文件范围",
        passed: false,
        detail: "有改动文件不在允许范围内：scripts/x.sh",
        skipped: false,
      },
    ]);
  });

  it("formats raw UUID assignees for display while keeping the full id", () => {
    expect(formatAssignee("30dc0192-201a-4ca2-8435-622c1fd8ae24")).toEqual({
      label: "30dc0192…",
      full: "30dc0192-201a-4ca2-8435-622c1fd8ae24",
      isId: true,
    });
    expect(formatAssignee("FlowDesigner")).toEqual({
      label: "FlowDesigner",
      full: "FlowDesigner",
      isId: false,
    });
    expect(formatAssignee(null)).toEqual({ label: "", full: "", isId: false });
  });

  it("labels each command with what it actually checks", () => {
    expect(evidenceCommandKindLabel("git diff --cached --check")).toBe("检查格式");
    expect(evidenceCommandKindLabel("git show HEAD:docs/design.md | tail -8")).toBe("确认文件已提交");
    expect(evidenceCommandKindLabel("pnpm --filter @multica/web test")).toBe("自动化测试");
    expect(evidenceCommandKindLabel("pnpm --filter @multica/web typecheck")).toBe("类型检查");
  });

  it("splits cited files into changed files and references", () => {
    const record = evidence({
      payload: {
        type: "implementation",
        changed_files: ["docs/design.md"],
        contract_refs: ["MULT-225#验收标准", "docs\\design.md", "packages/a.ts", "packages/a.ts"],
      },
    });
    expect(evidenceRelatedFiles(record, ["docs/design.md"])).toEqual({
      changed: ["docs/design.md"],
      reference: ["packages/a.ts"],
    });
  });

  it("summarizes independent review from evidence, conditions, then gate checks", () => {
    const approved = evidence({
      seq: 2,
      type: "review",
      payload: { type: "review", verdict: "approve" },
    });
    expect(signoffReviewState(signoff(), [approved])).toEqual({ state: "approved", label: "已通过" });

    const rejected = evidence({ type: "review", payload: { type: "review", verdict: "reject" } });
    expect(signoffReviewState(signoff(), [rejected])).toEqual({ state: "rejected", label: "要求修改" });

    const skipped = signoff({
      conditions: [{ id: "independent_review", label: "独立评审", detail: "rule disabled", checked: true }],
    });
    expect(signoffReviewState(skipped, [])).toEqual({ state: "not_required", label: "本环节不需要" });

    const failed = signoff({
      conditions: [{ id: "independent_review", label: "独立评审", detail: "review.verdict = reject", checked: false }],
    });
    expect(signoffReviewState(failed, [])).toEqual({ state: "failed", label: "未通过" });

    const gate = evidence({
      type: "gate",
      payload: {
        type: "gate",
        checks: [{ id: "independent_review", passed: true, detail: "rule disabled" }],
      },
    });
    expect(signoffReviewState(signoff(), [gate])).toEqual({ state: "not_required", label: "本环节不需要" });
    expect(signoffReviewState(signoff(), [])).toEqual({ state: "unspecified", label: "未要求" });
  });

  it("treats design-review gates by name as design gates and other gates as code gates", () => {
    expect(isDesignGate({ gate_name: "G3 方案设计确认", status_name: "方案设计确认" })).toBe(true);
    expect(isDesignGate({ gate_name: "G4 UED 设计确认", status_name: "人工审核" })).toBe(true);
    expect(isDesignGate({ gate_name: "G5 人工审核", status_name: "人工审核" })).toBe(false);
    expect(isDesignGate({ gate_name: "G6", status_name: "方案确认" })).toBe(false);
  });

  it("merges identical implementation re-submissions and keeps only the newest record per type current", () => {
    const design = evidence({
      id: "evidence/run-1/node-1/1.json",
      seq: 1,
      created_at: "2026-12-20T10:00:00.000Z",
      payload: {
        type: "implementation",
        author: "FlowDesigner",
        commit: "a".repeat(40),
        changed_files: ["docs/design.md"],
        commands: [{ cmd: "git diff --check", exit_code: 0, stdout_hash: "a".repeat(64), tail: "" }],
      },
    });
    const implementation = (seq: number, id: string, createdAt: string) =>
      evidence({
        id,
        seq,
        created_at: createdAt,
        payload: {
          type: "implementation",
          author: "FlowDeveloper",
          commit: "b".repeat(40),
          changed_files: ["packages/b.ts", "packages/a.ts"],
          commands: [{ cmd: "pnpm test", exit_code: 0, stdout_hash: "b".repeat(64), tail: "ok" }],
        },
      });
    const submitted = implementation(3, "evidence/run-1/node-1/3.json", "2026-12-20T11:00:00.000Z");
    const resubmitted = implementation(4, "evidence/run-1/node-1/4.json", "2026-12-20T11:30:00.000Z");
    const gate = evidence({
      id: "evidence/run-1/node-1/5.json",
      seq: 5,
      type: "gate",
      type_label: "门禁报告",
      created_at: "2026-12-20T11:40:00.000Z",
      payload: { type: "gate", checks: [], verdict: "pass" },
    });
    const review = evidence({
      id: "evidence/run-1/node-1/6.json",
      seq: 6,
      type: "review",
      type_label: "独立评审",
      created_at: "2026-12-20T11:50:00.000Z",
      payload: { type: "review", reviewer: "Reviewer-A", author: "FlowDeveloper", verdict: "approve" },
    });

    const overview = inboxEvidenceOverview([design, submitted, resubmitted, gate, review]);
    expect(overview.total).toBe(5);
    expect(overview.duplicates).toBe(1);
    expect(overview.entries.map((entry) => entry.evidence.seq)).toEqual([6, 5, 4, 1]);
    expect(overview.entries.map((entry) => entry.current)).toEqual([true, true, true, false]);
    expect(overview.entries[2]!.evidence.id).toBe(resubmitted.id);
    expect(overview.entries[2]!.duplicates.map((item) => item.id)).toEqual([submitted.id]);
    expect(overview.typeCounts).toEqual([
      { type: "implementation", label: "实现证据", count: 3 },
      { type: "review", label: "独立评审", count: 1 },
      { type: "gate", label: "门禁报告", count: 1 },
    ]);
  });

  it("collects node-level changed files and cited references once", () => {
    const item = signoff({ changed_files: [{ path: "docs/design.md", note: "变更文件" }] });
    const implementation = evidence({
      id: "evidence/run-1/node-1/3.json",
      seq: 3,
      payload: {
        type: "implementation",
        author: "FlowDeveloper",
        commit: "c".repeat(40),
        changed_files: ["packages/a.ts", "docs/design.md"],
        contract_refs: ["MULT-1#验收标准", "scripts/ref.ts", "packages/a.ts", "scripts/ref.ts"],
      },
    });
    expect(nodeEvidenceFiles(item, [implementation])).toEqual({
      changed: ["docs/design.md", "packages/a.ts"],
      reference: ["scripts/ref.ts"],
    });
  });
});

describe("stuckEvidenceReadiness", () => {
  const required = [
    { type: "implementation", label: "实现证据" },
    { type: "review", label: "评审证据" },
  ];

  it("marks complete evidence and summarizes implementation and review facts", () => {
    const implementation = evidence({
      seq: 1,
      created_at: "2026-12-23T01:32:00.000Z",
      payload: {
        type: "implementation",
        changed_files: ["a.ts", "b.ts"],
        commands: [
          { cmd: "pnpm test", exit_code: 0, stdout_hash: "b".repeat(64), tail: "ok" },
          { cmd: "git diff --check", exit_code: 0, stdout_hash: "c".repeat(64), tail: "" },
        ],
      },
    });
    const review = evidence({
      seq: 2,
      type: "review",
      type_label: "评审证据",
      created_at: "2026-12-23T01:33:00.000Z",
      payload: { type: "review", reviewer: "Reviewer", author: "FlowDeveloper", verdict: "approve" },
    });

    const readiness = stuckEvidenceReadiness({ required, evidence: [review, implementation], gate: null });
    expect(readiness.complete).toBe(true);
    expect(readiness.presentCount).toBe(2);
    expect(readiness.requiredCount).toBe(2);
    expect(readiness.received).toBe(2);
    expect(readiness.reviewRejected).toBe(false);
    expect(readiness.gate).toBeNull();
    expect(readiness.rows.map((row) => [row.type, row.label, row.present, row.count])).toEqual([
      ["implementation", "实现证据", true, 1],
      ["review", "评审证据", true, 1],
    ]);
    expect(readiness.rows[0]!.implementation).toEqual({
      files: 2,
      commands: 2,
      failedCommands: 0,
      automatedCommands: 1,
      docOnly: false,
    });
    expect(readiness.rows[1]!.review).toEqual({ verdict: "approve", approve: true, independent: true });
  });

  it("reports missing required evidence and rejected reviews", () => {
    const implementation = evidence({
      payload: { type: "implementation", changed_files: ["a.ts"], commands: [] },
    });
    const incomplete = stuckEvidenceReadiness({ required, evidence: [implementation], gate: null });
    expect(incomplete.complete).toBe(false);
    expect(incomplete.presentCount).toBe(1);
    expect(incomplete.rows.map((row) => row.present)).toEqual([true, false]);

    const review = evidence({
      seq: 2,
      type: "review",
      payload: { type: "review", reviewer: "FlowDeveloper", author: "FlowDeveloper", verdict: "reject" },
    });
    const rejected = stuckEvidenceReadiness({ required, evidence: [implementation, review], gate: null });
    expect(rejected.complete).toBe(true);
    expect(rejected.reviewRejected).toBe(true);
    expect(rejected.rows[1]!.review).toEqual({ verdict: "reject", approve: false, independent: false });
  });

  it("surfaces the gate outcome and derives requirements from received evidence", () => {
    const implementation = evidence({ payload: { type: "implementation", changed_files: ["a.ts"] } });
    const gate: GateReport = {
      id: "evidence/run-1/node-1/3.json",
      node_id: "node-1",
      verdict: "fail",
      checks: [
        { id: "schema", passed: true, detail: "ok" },
        { id: "changed_files", passed: false, detail: "files outside allowlist: x.ts" },
      ],
      evidence_hashes: [],
      timestamp: "2026-12-23T02:00:00.000Z",
      hash: "d".repeat(64),
      reason: "",
      findings: [],
    };

    const readiness = stuckEvidenceReadiness({ required: [], evidence: [implementation], gate });
    expect(readiness.rows.map((row) => row.type)).toEqual(["implementation"]);
    expect(readiness.complete).toBe(true);
    expect(readiness.gate).toEqual({ verdict: "fail", reason: "files outside allowlist: x.ts" });
  });
});

function stuck(overrides: Partial<InboxStuck> = {}): InboxStuck {
  return {
    id: "stuck:node-1",
    run_id: "run-1",
    kind: "dispatched_no_evidence",
    node_id: "node-1",
    node_identifier: "MULT-1",
    node_title: "节点一",
    issue_id: "issue-1",
    issue_identifier: "MULT-1",
    gate_name: "G2 方案设计 · 卡住",
    station_key: "flow_design",
    station_name: "方案设计",
    status_key: "flow_design",
    issue_status: "flow_design",
    reason: "节点已派发但长时间没有证据",
    waiting_since: "2026-12-20T10:00:00.000Z",
    waited_seconds: 1200,
    evidence_count: 0,
    chain_error: null,
    can_redispatch: true,
    can_takeover: true,
    can_terminate: true,
    ...overrides,
  };
}

describe("recommendStuckAction", () => {
  it("redispatches when evidence is waiting or the agent finished without evidence", () => {
    expect(recommendStuckAction(stuck({ kind: "evidence_pending", evidence_count: 1 }))).toEqual({
      choice: "redispatch",
      code: "evidence_pending",
    });
    expect(
      recommendStuckAction(stuck({ latest_task_run: { status: "completed", attempt: 1, max_attempts: 2, error: null, at: null } })),
    ).toEqual({ choice: "redispatch", code: "agent_completed_no_evidence" });
    expect(recommendStuckAction(stuck())).toEqual({ choice: "redispatch", code: "dispatch_no_evidence" });
  });

  it("redispatches failed agent runs while retries remain and takes over once exhausted", () => {
    expect(
      recommendStuckAction(stuck({ latest_task_run: { status: "failed", attempt: 1, max_attempts: 2, error: "HTTP 429", at: null } })),
    ).toEqual({ choice: "redispatch", code: "agent_failed_retry" });
    expect(
      recommendStuckAction(stuck({ latest_task_run: { status: "failed", attempt: 2, max_attempts: 2, error: "HTTP 429", at: null } })),
    ).toEqual({ choice: "manual_takeover", code: "agent_failed_exhausted" });
  });

  it("takes over for invalid evidence, delivered runs and still-running agents", () => {
    expect(recommendStuckAction(stuck({ kind: "evidence_chain_invalid", chain_error: "hash mismatch" }))).toEqual({
      choice: "manual_takeover",
      code: "evidence_chain_invalid",
    });
    expect(recommendStuckAction(stuck({ run_status: "delivered" }))).toEqual({
      choice: "manual_takeover",
      code: "run_delivered",
    });
    expect(
      recommendStuckAction(stuck({ latest_task_run: { status: "running", attempt: 1, max_attempts: 2, error: null, at: null } })),
    ).toEqual({ choice: "manual_takeover", code: "agent_running" });
  });

  it("recommends terminating leftover nodes on cancelled runs", () => {
    expect(recommendStuckAction(stuck({ run_status: "cancelled" }))).toEqual({
      choice: "terminate",
      code: "run_cancelled",
    });
  });

  it("only recommends enabled choices and returns null when none are available", () => {
    expect(recommendStuckAction(stuck({ can_redispatch: false }))).toEqual({
      choice: "manual_takeover",
      code: "fallback",
    });
    expect(recommendStuckAction(stuck({ can_redispatch: false, can_takeover: false }))).toEqual({
      choice: "terminate",
      code: "only_option",
    });
    expect(recommendStuckAction(stuck({ can_redispatch: false, can_takeover: false, can_terminate: false }))).toBeNull();
  });

  it("does not recommend a generic intervention for blocked status items", () => {
    expect(recommendStuckAction(stuck({ kind: "blocked", can_redispatch: true, can_takeover: true }))).toBeNull();
  });
});

describe("blockedRouteTargets", () => {
  function station(overrides: Partial<ConsoleStation> = {}): ConsoleStation {
    return {
      status_key: "flow_blocked",
      name: "阻塞/需介入",
      handler_type: "member",
      manual_gate: true,
      next_status_key: "flow_dev",
      back_status_key: "flow_design",
      evidence_required: [],
      ...overrides,
    };
  }

  it("offers the configured next and back stations in order", () => {
    expect(blockedRouteTargets(station(), "flow_blocked")).toEqual([
      { key: "flow_dev", role: "next" },
      { key: "flow_design", role: "back" },
    ]);
  });

  it("deduplicates targets and skips the current status", () => {
    expect(blockedRouteTargets(station({ back_status_key: "flow_dev" }), "flow_blocked")).toEqual([
      { key: "flow_dev", role: "next" },
    ]);
    expect(
      blockedRouteTargets(station({ next_status_key: "flow_blocked", back_status_key: "" }), "flow_blocked"),
    ).toEqual([]);
  });

  it("returns no targets when the station is missing", () => {
    expect(blockedRouteTargets(null, "flow_blocked")).toEqual([]);
    expect(blockedRouteTargets(undefined, "flow_blocked")).toEqual([]);
  });
});

function takeoverFollowup(overrides: Partial<InboxStuckFollowup> = {}): InboxStuckFollowup {
  return {
    active: true,
    blocked_at: "2026-12-22T09:20:00.000Z",
    actor: "xhb",
    station_key: "flow_design",
    resume_status_key: "flow_design",
    active_task: {
      task_id: "task-1",
      status: "queued",
      attempt: 1,
      max_attempts: 2,
      at: "2026-12-22T09:00:00.000Z",
      waited_seconds: 1200,
    },
    actions: {
      cancel_task: true,
      resume: true,
      redispatch: true,
      terminate: true,
      trigger_loop: false,
    },
    ...overrides,
  };
}

describe("stuck follow-up helpers", () => {
  it("only treats takeover items with an active follow-up as follow-up items", () => {
    expect(isFollowupTakeover(stuck())).toBe(false);
    expect(isFollowupTakeover(stuck({ followup: takeoverFollowup({ active: false }) }))).toBe(false);
    expect(isFollowupTakeover(stuck({ followup: takeoverFollowup() }))).toBe(true);
  });

  it("gates every follow-up action on active takeover, demo mode and active task facts", () => {
    const item = stuck({ followup: takeoverFollowup() });
    expect(followupActionAvailable(item, "cancel_task")).toBe(true);
    expect(followupActionAvailable(item, "resume")).toBe(true);
    expect(followupActionAvailable(item, "redispatch")).toBe(true);
    expect(followupActionAvailable(item, "terminate")).toBe(true);
    expect(followupActionAvailable(item, "trigger_loop")).toBe(false);
    expect(followupActionAvailable(item, "resume", { demo: true })).toBe(false);

    const noTask = stuck({ followup: takeoverFollowup({ active_task: null }) });
    expect(followupActionAvailable(noTask, "cancel_task")).toBe(false);
    expect(followupActionAvailable(noTask, "resume")).toBe(true);

    const noResume = stuck({
      followup: takeoverFollowup({
        resume_status_key: null,
        actions: {
          cancel_task: true,
          resume: false,
          redispatch: false,
          terminate: true,
          trigger_loop: false,
        },
      }),
    });
    expect(followupActionAvailable(noResume, "resume")).toBe(false);
    expect(followupActionAvailable(noResume, "redispatch")).toBe(false);
    expect(followupActionAvailable(noResume, "terminate")).toBe(true);

    expect(followupActionAvailable(stuck(), "resume")).toBe(false);
  });

  it("recommends cancelling an active task first, then unblocking, then terminating", () => {
    expect(recommendFollowupAction(stuck({ followup: takeoverFollowup() }))).toBe("cancel_task");
    expect(
      recommendFollowupAction(stuck({ followup: takeoverFollowup({ active_task: null }) })),
    ).toBe("resume");
    expect(
      recommendFollowupAction(
        stuck({
          followup: takeoverFollowup({
            active_task: null,
            actions: {
              cancel_task: false,
              resume: false,
              redispatch: true,
              terminate: true,
              trigger_loop: false,
            },
          }),
        }),
      ),
    ).toBe("redispatch");
    expect(
      recommendFollowupAction(
        stuck({
          followup: takeoverFollowup({
            active_task: null,
            actions: {
              cancel_task: false,
              resume: false,
              redispatch: false,
              terminate: true,
              trigger_loop: false,
            },
          }),
        }),
      ),
    ).toBe("terminate");
    expect(recommendFollowupAction(stuck())).toBeNull();
  });

  it("flags long-queued tasks only past the diagnostic threshold", () => {
    expect(isQueuedTaskStatus("queued")).toBe(true);
    expect(isQueuedTaskStatus("PENDING")).toBe(true);
    expect(isQueuedTaskStatus("running")).toBe(false);
    expect(isQueuedTaskStatus(null)).toBe(false);

    expect(queuedTooLong(600)).toBe(false);
    expect(queuedTooLong(601)).toBe(true);
    expect(queuedTooLong(null)).toBe(false);
  });

  it("changes the snapshot signature only when the stuck or task facts change", () => {
    const item = stuck({ followup: takeoverFollowup() });
    expect(stuckStateSignature(item)).toBe(stuckStateSignature(stuck({ followup: takeoverFollowup() })));

    const running = stuck({
      followup: takeoverFollowup({
        active_task: { ...takeoverFollowup().active_task!, status: "running" },
      }),
    });
    expect(stuckStateSignature(running)).not.toBe(stuckStateSignature(item));

    const noTask = stuck({ followup: takeoverFollowup({ active_task: null }) });
    expect(stuckStateSignature(noTask)).not.toBe(stuckStateSignature(item));

    const taskRun = stuck({
      followup: takeoverFollowup(),
      latest_task_run: { task_id: "task-1", status: "completed", attempt: 1, max_attempts: 2, error: null, at: null },
    });
    expect(stuckStateSignature(taskRun)).not.toBe(stuckStateSignature(item));
  });
});
