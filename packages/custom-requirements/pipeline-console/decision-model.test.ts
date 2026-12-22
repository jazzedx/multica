import { describe, expect, it } from "vitest";
import {
  composeDecision,
  createDecisionId,
  validateDecisionRequest,
  verifyDecisionRecordMatchesRequest,
  type DecisionRequest,
} from "./decision-model";

const signoffBase: DecisionRequest = {
  kind: "signoff",
  run_id: "run-m1-196",
  node_id: "node-1",
  node_identifier: "MULT-199",
  issue_id: "issue-1",
  issue_identifier: "MULT-199",
  gate_name: "G5 人工审核",
  status_from: "flow_review",
  next_status_key: "flow_merge",
  back_status_key: "stage_4",
  choice: "approve",
  actor: "XHB",
  comment: "契约确认",
  auto_advance: true,
  conditions: [
    { label: "独立评审", checked: true },
    { label: "必需证据", checked: true },
  ],
  evidence_path: "evidence/run-m1-196/node-1/3.json",
  gate_hash: "a".repeat(64),
};

const escalationBase: DecisionRequest = {
  kind: "escalation",
  run_id: "run-m1-196",
  node_id: "node-2",
  node_identifier: "MULT-201",
  issue_id: "issue-2",
  issue_identifier: "MULT-201",
  gate_name: "G3 开发 · 重试超限",
  status_from: "",
  choice: "retry_extra",
  actor: "XHB",
  comment: "再试一次",
  reason: "independent_review: reviewer reviewer-qa is independent; verdict=reject",
  attempts: [
    { attempt: 1, verdict: "fail", reason: "reviewer reject", evidence_path: "evidence/run-m1-196/node-2/3.json", at: "2026-12-20T10:58:19.633Z" },
    { attempt: 2, verdict: "fail", reason: "reviewer reject", evidence_path: "evidence/run-m1-196/node-2/5.json", at: "2026-12-20T10:58:47.697Z" },
  ],
  evidence_path: "evidence/run-m1-196/node-2/7.json",
  gate_hash: "b".repeat(64),
};

describe("decision model", () => {
  it("validates required fields and choices", () => {
    expect(validateDecisionRequest(signoffBase).ok).toBe(true);
    expect(validateDecisionRequest({ ...signoffBase, kind: "unknown" }).ok).toBe(false);
    expect(validateDecisionRequest({ ...signoffBase, choice: "retry_extra" }).ok).toBe(false);
    expect(validateDecisionRequest({ ...escalationBase, choice: "approve" }).ok).toBe(false);
    expect(validateDecisionRequest({ ...signoffBase, actor: "  " }).ok).toBe(false);
    expect(validateDecisionRequest({ ...signoffBase, next_status_key: null }).ok).toBe(false);
    expect(validateDecisionRequest({ ...signoffBase, auto_advance: false, next_status_key: null }).ok).toBe(true);
    expect(validateDecisionRequest({ ...escalationBase, issue_id: "" }).ok).toBe(false);
    expect(validateDecisionRequest({ ...signoffBase, comment: "x".repeat(5000) }).ok).toBe(false);
    expect(validateDecisionRequest(null).ok).toBe(false);
  });

  it("composes an approve sign-off with template comment and status update", () => {
    const composed = composeDecision({
      id: "dec-1",
      at: "2026-12-20T12:00:00.000Z",
      request: signoffBase,
    });
    expect(composed.record.kind).toBe("signoff");
    expect(composed.record.choice_label).toBe("确认（通过并签认）");
    expect(composed.record.status_to).toBe("flow_merge");
    expect(composed.record.auto_advance).toBe(true);
    expect(composed.statusUpdate).toEqual({ issue_id: "issue-1", status: "flow_merge" });
    expect(composed.idempotencyKey).toBe("pipeline-console:decision:dec-1");
    expect(composed.comment).toContain("## 人工门禁签认");
    expect(composed.comment).toContain("结论：确认");
    expect(composed.comment).toContain("- 签认人：XHB");
    expect(composed.comment).toContain("- 签认后自动流转：flow_merge");
    expect(composed.comment).toContain("- [x] 独立评审");
    expect(composed.comment).toContain("- 意见：契约确认");
    expect(composed.comment).toContain("decisions/dec-1.json");
    expect(verifyDecisionRecordMatchesRequest(composed.record, signoffBase)).toBe(true);
  });

  it("maps reject and auto-advance off to no status update", () => {
    const reject = composeDecision({
      id: "dec-2",
      at: "2026-12-20T12:00:00.000Z",
      request: { ...signoffBase, choice: "reject" },
    });
    expect(reject.record.status_to).toBe("stage_4");
    expect(reject.statusUpdate).toEqual({ issue_id: "issue-1", status: "stage_4" });
    expect(reject.comment).toContain("结论：退回");

    const noAdvance = composeDecision({
      id: "dec-3",
      at: "2026-12-20T12:00:00.000Z",
      request: { ...signoffBase, choice: "reject", auto_advance: false },
    });
    expect(noAdvance.record.status_to).toBeNull();
    expect(noAdvance.statusUpdate).toBeNull();
    expect(noAdvance.comment).toContain("签认后自动流转：否");
  });

  it("composes non-terminate escalation decisions without status change", () => {
    const labels = {
      retry_extra: "追加一次重试（上限 +1）",
      adjust_acceptance: "调整验收标准",
      manual_takeover: "人工接管",
    } as const;
    for (const [choice, label] of Object.entries(labels)) {
      const composed = composeDecision({
        id: `dec-${choice}`,
        at: "2026-12-20T12:00:00.000Z",
        request: { ...escalationBase, choice: choice as DecisionRequest["choice"] },
      });
      expect(composed.record.choice_label).toBe(label);
      expect(composed.record.status_to).toBeNull();
      expect(composed.statusUpdate).toBeNull();
      expect(composed.comment).toContain("## 升级决策");
      expect(composed.comment).toContain(`决策：${label}`);
      expect(composed.comment).toContain("升级原因：independent_review");
      expect(composed.comment).toContain("attempt 2");
      expect(composed.comment).toContain("仅支持评论 + 人工步骤");
      expect(composed.comment).toContain(`decisions/dec-${choice}.json`);
    }
  });

  it("composes a terminate escalation that cancels the issue status", () => {
    const composed = composeDecision({
      id: "dec-terminate",
      at: "2026-12-20T12:00:00.000Z",
      request: { ...escalationBase, choice: "terminate" },
    });
    expect(composed.record.choice_label).toBe("终止运行");
    expect(composed.record.status_to).toBe("cancelled");
    expect(composed.statusUpdate).toEqual({ issue_id: "issue-2", status: "cancelled" });
    expect(composed.comment).toContain("决策：终止运行");
    expect(composed.comment).toContain("已终止运行并标记为未交付");
    expect(composed.comment).toContain("decisions/dec-terminate.json");
  });

  it("composes stuck-item intervention decisions with real status effects", () => {
    const base = {
      ...escalationBase,
      kind: "intervention" as const,
      choice: "redispatch" as const,
      gate_name: "G3 开发 · 卡住",
    };
    expect(validateDecisionRequest(base).ok).toBe(true);
    expect(validateDecisionRequest({ ...base, choice: "approve" }).ok).toBe(false);
    expect(validateDecisionRequest({ ...base, choice: "retry_extra" }).ok).toBe(false);

    const redispatch = composeDecision({
      id: "dec-redispatch",
      at: "2026-12-20T12:00:00.000Z",
      request: base,
    });
    expect(redispatch.record.choice_label).toBe("重新派发 / 重新处理");
    expect(redispatch.record.status_to).toBeNull();
    expect(redispatch.statusUpdate).toBeNull();
    expect(redispatch.comment).toContain("## 卡住处理");
    expect(redispatch.comment).toContain("操作：重新派发 / 重新处理");

    const takeover = composeDecision({
      id: "dec-takeover",
      at: "2026-12-20T12:00:00.000Z",
      request: { ...base, choice: "manual_takeover" },
    });
    expect(takeover.record.status_to).toBe("blocked");
    expect(takeover.statusUpdate).toEqual({ issue_id: "issue-2", status: "blocked" });
    expect(takeover.comment).toContain("转人工接管");

    const terminate = composeDecision({
      id: "dec-terminate-intervention",
      at: "2026-12-20T12:00:00.000Z",
      request: { ...base, choice: "terminate" },
    });
    expect(terminate.record.status_to).toBe("cancelled");
    expect(terminate.statusUpdate).toEqual({ issue_id: "issue-2", status: "cancelled" });
    expect(terminate.comment).toContain("终止运行");
  });

  it("creates compact deterministic decision ids", () => {
    expect(createDecisionId(Date.parse("2026-12-20T12:34:56.000Z"), "AbC-12")).toBe("dec-20261220123456-abc12");
    expect(createDecisionId(Date.parse("2026-12-20T12:34:56.000Z"), "")).toBe("dec-20261220123456-decision");
  });
});
