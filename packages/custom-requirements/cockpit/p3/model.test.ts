import { describe, expect, it } from "vitest";
import {
  PENDING_MARK,
  canSignOffFromPrecheck,
  degradedStatus,
  lightweightHumanOperationsSummary,
  parseGateMetricsResponse,
  parseGatePrecheckResponse,
  parseIntakeDraftResponse,
  parseRouteDecision,
  pendingDraftFields,
  precheckClarificationField,
  precheckClarificationSpec,
  precheckLocateTarget,
  precheckConclusionLabel,
  type IntakeDraftView,
} from "./model";

const availableDraft = {
  available: true,
  degraded: false,
  reason: "",
  retryable: false,
  channel: "standard",
  channelDecision: {
    channel: "standard",
    confidence: "low",
    reasons: ["存在不确定信号，默认标准通道"],
    suggestedChannel: "lightweight",
    suggestionReasons: ["按轻量处理建议"],
    uncertain: true,
    available: true,
    degraded: false,
  },
  projectId: "待确认",
  projectTitle: "",
  projectPending: true,
  labels: ["需求", "来源:内部"],
  source: "内部",
  l0: {
    level: "L0",
    title: { value: "导出审批订单", pending: false },
    goal: { value: "让运营快速导出", pending: false },
    scope: { value: "待确认", pending: true },
    exclusions: { value: "待确认", pending: true },
    nfrs: [
      { name: "性能效率", value: "1 秒内", pending: false },
      { name: "易用性", value: "待确认", pending: true },
    ],
    successMetrics: { value: "待确认", pending: true },
    provenance: { value: "待确认", pending: true },
  },
  story: {
    level: "L1",
    title: { value: "导出审批订单", pending: false },
    acceptance: [
      {
        id: "GWT-001",
        reqId: "REQ-001",
        given: { value: "已选择审批状态", pending: false },
        when: { value: "待确认", pending: true },
        then: { value: "待确认", pending: true },
      },
    ],
    keyStates: [{ name: "空状态", value: "待确认", pending: true }],
  },
  pending: ["项目", "L0 范围", "L0 排除项", "L0 NFR：易用性", "L0 可衡量成功标准", "L0 来源溯源", "GWT-001 When", "GWT-001 Then", "Story 关键状态：空状态"],
};

describe("P3 client model", () => {
  it("keeps degraded responses explicit and drops fabricated drafts", () => {
    const degraded = parseIntakeDraftResponse({
      available: false,
      degraded: true,
      reason: "服务端未配置模型，AI 能力已降级",
      draft: availableDraft,
    });
    expect(degraded.status.available).toBe(false);
    expect(degraded.status.degraded).toBe(true);
    expect(degraded.draft).toBeNull();
    expect(degradedStatus("超时").reason).toBe("超时");
  });

  it("lists every pending field for one-click clarification", () => {
    const { draft } = parseIntakeDraftResponse({ available: true, draft: availableDraft });
    expect(draft).not.toBeNull();
    const view = draft as IntakeDraftView;
    const fields = pendingDraftFields(view);
    expect(fields.map((item) => item.field)).toEqual([
      "project",
      "scope",
      "exclusions",
      "nfr:易用性",
      "success",
      "provenance",
      "gwt:GWT-001:when",
      "gwt:GWT-001:then",
      "state:空状态",
    ]);
    expect(view.l0.scope.value).toBe(PENDING_MARK);
  });

  it("parses precheck reports and exposes only exception items for sign-off", () => {
    const parsed = parseGatePrecheckResponse({
      available: true,
      report: {
        available: true,
        gateId: "gate_3",
        gateTitle: "PRD 确认",
        requirementType: "标准",
        conclusion: "blocked",
        passed: 2,
        missing: 1,
        risks: 0,
        disputed: 0,
        items: [
          { id: "gate_3-acceptance", key: "acceptance", checklist: "验收标准", category: "acceptance", status: "pass", detail: "", evidence: [] },
          { id: "gate_3-artifact", key: "artifact", checklist: "PRD", category: "artifact", status: "missing", detail: "缺少 PRD 阶段文档", evidence: [{ label: "PRD", link: "mention://doc/d1" }] },
          { id: "gate_3-risk", key: "risk", checklist: "风险", category: "other", status: "risk", detail: "上游已修订", evidence: [] },
        ],
        signoffItems: [
          { id: "gate_3-artifact", key: "artifact", checklist: "PRD", category: "artifact", status: "missing", detail: "缺少 PRD 阶段文档", evidence: [{ label: "PRD", link: "mention://doc/d1" }] },
          { id: "gate_3-risk", key: "risk", checklist: "风险", category: "other", status: "risk", detail: "上游已修订", evidence: [] },
          { id: "gate_3-pass", key: "pass", checklist: "通过项", category: "other", status: "pass", detail: "", evidence: [] },
        ],
      },
    });
    expect(parsed.report?.conclusion).toBe("blocked");
    expect(parsed.report?.signoffItems.map((item) => item.id)).toEqual(["gate_3-artifact", "gate_3-risk"]);
    expect(canSignOffFromPrecheck(parsed.report)).toBe(false);
    expect(precheckConclusionLabel(parsed.report!)).toBe("缺项 1 项");
    expect(precheckClarificationField(parsed.report!.signoffItems[0]!)).toBe("prd");
    expect(precheckClarificationField(parsed.report!.signoffItems[1]!)).toBe("acceptance");
    // Legacy responses without question/options parse with safe empty defaults.
    expect(parsed.report?.items[1]).toMatchObject({
      question: "",
      options: [],
      selectedOptionId: "",
      selectedOptionLabel: "",
    });
  });

  it("parses confirm item options and the server-selected option", () => {
    const parsed = parseGatePrecheckResponse({
      available: true,
      report: {
        available: true,
        gateId: "gate_3",
        conclusion: "attention",
        passed: 1,
        missing: 0,
        risks: 0,
        disputed: 0,
        items: [
          {
            id: "gate_3-q-abc",
            key: "scope",
            checklist: "范围是否包含移动端窄屏？",
            category: "scope",
            status: "pass",
            detail: "",
            evidence: [],
            requiresConfirmation: true,
            question: "范围是否包含移动端窄屏？",
            options: [
              { id: "opt-mobile", label: "包含移动端" },
              { id: "", label: "丢弃空选项" },
              { id: "opt-desktop", label: "仅桌面端" },
            ],
            selectedOptionId: "opt-mobile",
            selectedOptionLabel: "包含移动端",
          },
        ],
        signoffItems: [],
        evidence: [],
      },
    });
    expect(parsed.report?.items[0]).toMatchObject({
      id: "gate_3-q-abc",
      question: "范围是否包含移动端窄屏？",
      options: [
        { id: "opt-mobile", label: "包含移动端" },
        { id: "opt-desktop", label: "仅桌面端" },
      ],
      selectedOptionId: "opt-mobile",
      selectedOptionLabel: "包含移动端",
    });
  });

  it("never allows sign-off on degraded or missing precheck", () => {
    const degraded = parseGatePrecheckResponse({ available: false, reason: "AI 服务暂时不可用" });
    expect(degraded.report).toBeNull();
    expect(degraded.status.degraded).toBe(true);
    expect(canSignOffFromPrecheck(null)).toBe(false);
    expect(canSignOffFromPrecheck({
      available: true,
      degraded: false,
      reason: "",
      retryable: false,
      gateId: "gate_3",
      gateTitle: "G3",
      requirementType: "标准",
      conclusion: "pass",
      passed: 1,
      missing: 0,
      risks: 0,
      disputed: 0,
      items: [],
      signoffItems: [],
      evidence: [],
    })).toBe(true);
  });

  it("parses route decisions and keeps unknown channels empty", () => {
    const decision = parseRouteDecision({
      available: true,
      channel: "standard",
      confidence: "low",
      reasons: ["存在不确定信号"],
      suggestedChannel: "lightweight",
      suggestionReasons: ["按轻量处理建议"],
      uncertain: true,
    });
    expect(decision.channel).toBe("standard");
    expect(decision.suggestedChannel).toBe("lightweight");
    const degraded = parseRouteDecision({ available: false, reason: "未配置模型" });
    expect(degraded.channel).toBe("");
    expect(degraded.degraded).toBe(true);
  });

  it("parses gate metrics and summarizes durations and return categories", () => {
    const { metrics, summary } = parseGateMetricsResponse({
      metrics: {
        requirementId: "REQ-001",
        approvedGates: ["gate_3"],
        totalApprovals: 1,
        totalReturns: 1,
        overallReturnRate: 0.5,
        categoryCounts: { acceptance: 1 },
        gates: [
          { gateId: "gate_3", title: "PRD 确认", approvals: 1, returns: 1, returnRate: 0.5, hasDuration: true, averageDurationSeconds: 1800, categoryCounts: { acceptance: 1 } },
        ],
        returnReasons: [{ requirementId: "REQ-001", gateId: "gate_3", categories: ["acceptance"], note: "缺少验收标准" }],
      },
      summary: "门禁 1 次通过、1 次打回，打回率 50%",
    });
    expect(metrics.gates[0]?.hasDuration).toBe(true);
    expect(metrics.categoryCounts.acceptance).toBe(1);
    expect(summary).toContain("50%");
    expect(lightweightHumanOperationsSummary()).toContain("3 次");
  });
});


describe("MULT-239 per-key precheck spec and locate targets", () => {
  const item = (key: string, category: string, detail = "") => ({
    id: `gate_2-${key}`,
    key,
    checklist: key,
    category,
    status: "missing" as const,
    detail,
    evidence: [],
    requiresConfirmation: true,
    question: "",
    options: [],
    selectedOptionId: "",
    selectedOptionLabel: "",
  });

  it("clarifies only single-field G2 items and skips structured ones", () => {
    expect(precheckClarificationSpec(item("scope", "scope"), "gate_2")).toMatchObject({
      field: "scope",
      prefillFrom: "scope",
    });
    expect(precheckClarificationSpec(item("exclusions", "scope"), "gate_2")).toMatchObject({
      field: "exclusions",
      prefillFrom: "exclusions",
    });
    expect(precheckClarificationSpec(item("trace", "trace"), "gate_2")).toMatchObject({ field: "trace" });
    expect(precheckClarificationSpec(item("nfr", "split"), "gate_2")).toMatchObject({ field: "nfr" });
    for (const key of ["split", "invest", "knowledge", "oq"]) {
      expect(precheckClarificationSpec(item(key, "split"), "gate_2")).toBeNull();
    }
    // Non-G2 gates keep the legacy category-based mapping.
    expect(precheckClarificationSpec(item("artifact", "artifact"), "gate_3")).toMatchObject({ field: "prd" });
  });

  it("maps precheck keys to the G2 control to focus", () => {
    expect(precheckLocateTarget(item("scope", "scope"), "gate_2")).toBe("scope");
    expect(precheckLocateTarget(item("exclusions", "scope"), "gate_2")).toBe("exclusions");
    expect(precheckLocateTarget(item("trace", "trace"), "gate_2")).toBe("trace");
    expect(precheckLocateTarget(item("nfr", "split"), "gate_2")).toBe("nfr");
    expect(precheckLocateTarget(item("split", "split", "L1「导出」缺少可追溯来源"), "gate_2")).toBe("split-sources");
    expect(precheckLocateTarget(item("split", "split"), "gate_2")).toBe("split-list");
    expect(
      precheckLocateTarget(item("knowledge", "knowledge", "待确认知识 BR-001 尚未有结论"), "gate_2"),
    ).toBe("knowledge-BR-001");
    expect(precheckLocateTarget(item("oq", "knowledge", "OQ-001 尚未有处理结论"), "gate_2")).toBe("oq-OQ-001");
    expect(precheckLocateTarget(item("artifact", "artifact"), "gate_3")).toBe("detail");
  });
});
