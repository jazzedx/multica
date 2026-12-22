// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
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
  formatAssignee,
  gateConditionState,
  inboxArtifacts,
  inboxChangedFiles,
  isDesignGate,
  nodeAcceptanceRefs,
  recommendStuckAction,
  signoffReviewState,
} from "./inbox-model";
import type { EvidenceDetail, InboxEscalation, InboxSignoff, InboxStuck } from "./model";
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

function escalation(overrides: Partial<InboxEscalation> = {}): InboxEscalation {
  return {
    id: "escalation:node-1",
    run_id: "run-1",
    node_id: "node-1",
    node_identifier: "MULT-1",
    node_title: "节点一",
    issue_id: "issue-1",
    issue_identifier: "MULT-1",
    gate_name: "G4 业务测试 · 重试超限",
    station_key: "stage_4",
    reason: "连续 3 次门禁未通过",
    waiting_since: "2026-12-20T11:40:00.000Z",
    max_retries: 3,
    attempts: [],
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

describe("inbox artifacts and changed files", () => {
  it("merges sign-off changed files with implementation evidence and picks the latest commit", () => {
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
    expect(inboxArtifacts(item, [older, newer, review])).toEqual([
      { path: "docs/design.md", note: "变更文件", commit: "2222222", previewable: true },
      { path: "assets/logo.png", note: "变更文件", commit: "2222222", previewable: false },
      { path: "src/app.ts", note: "变更文件", commit: "1111111", previewable: true },
    ]);
  });

  it("derives artifacts for escalations from node evidence", () => {
    const implementation = evidence({
      payload: {
        type: "implementation",
        node_id: "node-1",
        commit: "abcdef123456",
        changed_files: ["docs\\research.md"],
      },
    });
    expect(inboxArtifacts(escalation(), [implementation])).toEqual([
      { path: "docs/research.md", note: "变更文件", commit: "abcdef123456", previewable: true },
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
});
