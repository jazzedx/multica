// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GatePrecheckPanel } from "./gate-precheck-panel";
import { IntakePanel } from "./intake-panel";
import {
  artifactGateCards,
  artifactGateItemsFromPrecheck,
  locateTargetForItem,
} from "../docs/docs-artifact-panel-model";

const mocks = vi.hoisted(() => ({
  clarifyIntakeDraft: vi.fn(),
  fetchGateMetrics: vi.fn(),
  generateIntakeDraft: vi.fn(),
  recordReturnReason: vi.fn(),
  requestChannelRoute: vi.fn(),
  requestGatePrecheck: vi.fn(),
}));

vi.mock("./api", () => ({
  clarifyIntakeDraft: mocks.clarifyIntakeDraft,
  fetchGateMetrics: mocks.fetchGateMetrics,
  generateIntakeDraft: mocks.generateIntakeDraft,
  recordReturnReason: mocks.recordReturnReason,
  requestChannelRoute: mocks.requestChannelRoute,
  requestGatePrecheck: mocks.requestGatePrecheck,
}));

function mockEmptyMetrics() {
  mocks.fetchGateMetrics.mockResolvedValue({
    metrics: {
      requirementId: "REQ-001",
      approvedGates: [],
      totalApprovals: 0,
      totalReturns: 0,
      overallReturnRate: 0,
      categoryCounts: {},
      gates: [],
      returnReasons: [],
    },
    summary: "",
  });
}

const draftFixture = {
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
    goal: { value: "待确认", pending: true },
    scope: { value: "待确认", pending: true },
    exclusions: { value: "待确认", pending: true },
    nfrs: [{ name: "易用性", value: "待确认", pending: true }],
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
        given: { value: "待确认", pending: true },
        when: { value: "待确认", pending: true },
        then: { value: "待确认", pending: true },
      },
    ],
    keyStates: [{ name: "空状态", value: "待确认", pending: true }],
  },
  pending: ["项目", "L0 目标"],
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  mockEmptyMetrics();
});

describe("P3 panels", () => {
  it("shows an explicit degraded state instead of a fabricated draft", async () => {
    mocks.generateIntakeDraft.mockResolvedValue({
      status: { available: false, degraded: true, reason: "服务端未配置模型", retryable: false },
      draft: null,
    });
    render(<IntakePanel />);
    fireEvent.change(screen.getByPlaceholderText(/例如/), { target: { value: "导出审批订单" } });
    fireEvent.click(screen.getByRole("button", { name: "生成结构草稿" }));
    expect(await screen.findByText("AI 入口已降级")).toBeTruthy();
    expect(screen.getByText("服务端未配置模型")).toBeTruthy();
    expect(screen.queryByText("L0 包需求草稿")).toBeNull();
  });

  it("renders pending markers and submits a one-click clarification", async () => {
    mocks.generateIntakeDraft.mockResolvedValue({
      status: { available: true, degraded: false, reason: "", retryable: false },
      draft: draftFixture,
    });
    mocks.clarifyIntakeDraft.mockResolvedValue({
      status: { available: true, degraded: false, reason: "", retryable: false },
      draft: { ...draftFixture, projectPending: false, projectId: "proj-1", pending: [] },
      problems: [],
      markdown: "## L0 包需求：导出审批订单",
    });
    render(<IntakePanel />);
    fireEvent.change(screen.getByPlaceholderText(/例如/), { target: { value: "导出审批订单" } });
    fireEvent.click(screen.getByRole("button", { name: "生成结构草稿" }));
    expect(await screen.findByText("L0 包需求草稿")).toBeTruthy();
    expect(screen.getByText("按轻量处理建议")).toBeTruthy();
    expect(screen.getAllByText("待确认").length).toBeGreaterThan(0);
    const projectInput = screen.getByLabelText("项目");
    fireEvent.change(projectInput, { target: { value: "proj-1" } });
    const clarifyButtons = screen.getAllByRole("button", { name: "补充并刷新" });
    fireEvent.click(clarifyButtons[0]!);
    await waitFor(() => expect(mocks.clarifyIntakeDraft).toHaveBeenCalledTimes(1));
    expect(mocks.clarifyIntakeDraft.mock.calls[0]?.[0]).toMatchObject({ field: "project", value: "proj-1" });
  });

  it("shows only exception items for sign-off and refreshes after clarification", async () => {
    const blockedReport = {
      available: true,
      degraded: false,
      reason: "",
      retryable: false,
      gateId: "gate_3",
      gateTitle: "PRD 确认",
      requirementType: "标准",
      conclusion: "blocked",
      passed: 1,
      missing: 1,
      risks: 0,
      disputed: 0,
      items: [
        { id: "gate_3-acceptance", key: "acceptance", checklist: "通过项", category: "acceptance", status: "pass", detail: "", evidence: [], requiresConfirmation: false },
        { id: "gate_3-artifact", key: "artifact", checklist: "PRD 阶段文档已登记", category: "artifact", status: "missing", detail: "PRD 确认需要先登记 PRD 阶段文档", evidence: [{ label: "PRD", link: "mention://doc/d1" }], requiresConfirmation: true },
      ],
      signoffItems: [
        { id: "gate_3-artifact", key: "artifact", checklist: "PRD 阶段文档已登记", category: "artifact", status: "missing", detail: "PRD 确认需要先登记 PRD 阶段文档", evidence: [{ label: "PRD", link: "mention://doc/d1" }], requiresConfirmation: true },
      ],
      evidence: [{ label: "PRD", link: "mention://doc/d1" }],
    };
    mocks.requestGatePrecheck
      .mockResolvedValueOnce({ status: { available: true, degraded: false, reason: "", retryable: false }, report: blockedReport, clarificationProblems: [], description: "" })
      .mockResolvedValueOnce({
        status: { available: true, degraded: false, reason: "", retryable: false },
        report: { ...blockedReport, conclusion: "pass", passed: 2, missing: 0, signoffItems: [] },
        clarificationProblems: [],
        description: "补充后的描述",
      });
    const onApplyDescription = vi.fn();
    render(<GatePrecheckPanel issueId="issue-1" gateId="gate_3" requirementType="标准" onApplyDescription={onApplyDescription} />);
    expect(await screen.findByText("PRD 阶段文档已登记")).toBeTruthy();
    expect(screen.queryByText("通过项")).toBeNull();
    expect(screen.getByText("存在缺项，暂不可签认放行")).toBeTruthy();
    expect(screen.getByText("mention://doc/d1")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("PRD 阶段文档已登记"), { target: { value: "已登记 PRD 文档" } });
    fireEvent.click(screen.getByRole("button", { name: "一键澄清并刷新" }));
    await waitFor(() => expect(onApplyDescription).toHaveBeenCalledWith("补充后的描述"));
    expect(mocks.requestGatePrecheck.mock.calls[1]?.[0]).toMatchObject({
      clarification: { field: "prd", value: "已登记 PRD 文档" },
    });
  });

  it("does not show or allow sign-off when precheck is degraded", async () => {
    mocks.requestGatePrecheck.mockResolvedValue({
      status: { available: false, degraded: true, reason: "AI 服务暂时不可用", retryable: true },
      report: null,
      clarificationProblems: [],
      description: "",
    });
    render(<GatePrecheckPanel issueId="issue-1" gateId="gate_8" requirementType="轻量" />);
    expect(await screen.findByText("AI 预检已降级")).toBeTruthy();
    expect(screen.getByText("暂不可用，可重试")).toBeTruthy();
    expect(screen.queryByText("预检通过，可签认放行")).toBeNull();
    expect(screen.queryByRole("button", { name: "一键澄清并刷新" })).toBeNull();
  });

  it("merges a failed precheck request into one concise notice without raw error codes and retries", async () => {
    mocks.requestGatePrecheck.mockRejectedValueOnce(new Error("API error: 404 Not Found"));
    render(<GatePrecheckPanel issueId="issue-1" gateId="gate_6" requirementType="标准" />);
    expect(await screen.findByText("AI 预检已降级")).toBeTruthy();
    expect(screen.getByText("暂不可用，可重试")).toBeTruthy();
    expect(screen.queryByText(/API error|404/)).toBeNull();
    expect(screen.queryAllByText(/请求失败/)).toHaveLength(0);
    mocks.requestGatePrecheck.mockResolvedValueOnce({
      status: { available: false, degraded: true, reason: "AI 服务暂时不可用", retryable: true },
      report: null,
      clarificationProblems: [],
      description: "",
    });
    fireEvent.click(screen.getByRole("button", { name: "重试预检" }));
    await waitFor(() => expect(mocks.requestGatePrecheck).toHaveBeenCalledTimes(2));
  });

  it("compresses empty gate metrics into a single muted line", async () => {
    mocks.requestGatePrecheck.mockResolvedValue({
      status: { available: true, degraded: false, reason: "", retryable: false },
      report: {
        available: true,
        degraded: false,
        reason: "",
        retryable: false,
        gateId: "gate_6",
        gateTitle: "粒度确认",
        requirementType: "标准",
        conclusion: "pass",
        passed: 1,
        missing: 0,
        risks: 0,
        disputed: 0,
        items: [],
        signoffItems: [],
        evidence: [],
      },
      clarificationProblems: [],
      description: "",
    });
    render(<GatePrecheckPanel issueId="issue-1" gateId="gate_6" requirementType="标准" />);
    expect(await screen.findByText("门禁度量：暂无数据")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "门禁度量" })).toBeNull();
  });
});

describe("MULT-239 G2 precheck per-item locate and clarify", () => {
  const g2Item = (over: Record<string, unknown>) => ({
    evidence: [],
    requiresConfirmation: true,
    category: "scope",
    detail: "",
    ...over,
  });

  it("offers locate on every item, prefills clarifiable fields and never sends clarifications for structured items", async () => {
    const report = {
      available: true,
      degraded: false,
      reason: "",
      retryable: false,
      gateId: "gate_2",
      gateTitle: "范围确认",
      requirementType: "标准",
      conclusion: "blocked",
      passed: 1,
      missing: 2,
      risks: 0,
      disputed: 0,
      items: [],
      signoffItems: [
        g2Item({ id: "gate_2-scope", key: "scope", checklist: "需求范围明确", category: "scope", status: "missing", detail: "范围确认预检：缺少范围说明" }),
        g2Item({ id: "gate_2-split", key: "split", checklist: "L0 拆分清单已签认（L1 子 Issue 可独立验收与交付，禁止按技术层拆分）", category: "split", status: "missing", detail: "范围确认预检：L0 尚未拆出 L1 子 Issue（拆分清单为空）" }),
      ],
      evidence: [],
    };
    mocks.requestGatePrecheck.mockResolvedValueOnce({
      status: { available: true, degraded: false, reason: "", retryable: false },
      report,
      clarificationProblems: [],
      description: "",
    });
    const onLocate = vi.fn();
    render(
      <GatePrecheckPanel
        issueId="issue-1"
        gateId="gate_2"
        requirementType="标准"
        clarificationValues={{ scope: "列表导出", exclusions: "导入" }}
        onLocate={onLocate}
      />,
    );
    expect(await screen.findByText("需求范围明确")).toBeTruthy();
    expect(screen.getByText("范围确认预检：L0 尚未拆出 L1 子 Issue（拆分清单为空）")).toBeTruthy();
    // Both items offer 去补全 and call onLocate.
    const locateButtons = screen.getAllByRole("button", { name: "去补全" });
    expect(locateButtons).toHaveLength(2);
    fireEvent.click(locateButtons[1]!);
    expect(onLocate).toHaveBeenCalledWith(expect.objectContaining({ key: "split" }));
    // Clarifiable scope item is prefilled from the G2 card values.
    const scopeInput = screen.getByLabelText("需求范围明确") as HTMLInputElement;
    expect(scopeInput.value).toBe("列表导出");
    fireEvent.click(screen.getByRole("button", { name: "一键澄清并刷新" }));
    await waitFor(() => expect(mocks.requestGatePrecheck).toHaveBeenCalledTimes(2));
    expect(mocks.requestGatePrecheck.mock.calls[1]?.[0]).toMatchObject({
      clarification: { field: "scope", value: "列表导出" },
    });
    // The structured split item has no clarification input.
    expect(screen.queryByLabelText("L0 拆分清单已签认（L1 子 Issue 可独立验收与交付，禁止按技术层拆分）")).toBeNull();
  });

  it("keeps the clarify button clickable on an empty value and focuses the input instead of sending", async () => {
    const report = {
      available: true,
      degraded: false,
      reason: "",
      retryable: false,
      gateId: "gate_2",
      gateTitle: "范围确认",
      requirementType: "标准",
      conclusion: "blocked",
      passed: 1,
      missing: 1,
      risks: 0,
      disputed: 0,
      items: [],
      signoffItems: [
        g2Item({ id: "gate_2-exclusions", key: "exclusions", checklist: "排除项明确", category: "scope", status: "missing", detail: "范围确认预检：缺少排除项说明" }),
      ],
      evidence: [],
    };
    mocks.requestGatePrecheck.mockResolvedValueOnce({
      status: { available: true, degraded: false, reason: "", retryable: false },
      report,
      clarificationProblems: [],
      description: "",
    });
    render(<GatePrecheckPanel issueId="issue-1" gateId="gate_2" requirementType="标准" />);
    expect(await screen.findByText("排除项明确")).toBeTruthy();
    const input = screen.getByLabelText("排除项明确") as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "一键澄清并刷新" }));
    expect(document.activeElement).toBe(input);
    expect(mocks.requestGatePrecheck).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/请填写「排除项明确」的补充内容后再澄清/)).toBeTruthy();
  });
});

describe("VTX-340 gate precheck items feeding the artifact gate cards", () => {
  const blockedReport = {
    available: true,
    degraded: false,
    reason: "",
    retryable: false,
    gateId: "gate_3",
    gateTitle: "PRD 确认",
    requirementType: "标准",
    conclusion: "blocked" as const,
    passed: 0,
    missing: 1,
    risks: 0,
    disputed: 1,
    items: [
      {
        id: "gate_3-risk",
        key: "risks",
        checklist: "风险等级与应对",
        category: "acceptance",
        status: "missing" as const,
        detail: "§4.3 缺风险等级与应对措施",
        evidence: [],
        requiresConfirmation: true,
        question: "",
        options: [],
        selectedOptionId: "",
        selectedOptionLabel: "",
      },
      {
        id: "gate_3-mobile",
        key: "scope",
        checklist: "范围是否包含移动端窄屏？",
        category: "acceptance",
        status: "disputed" as const,
        detail: "PRD 只写了 1440 桌面端",
        evidence: [],
        requiresConfirmation: true,
        question: "",
        options: [],
        selectedOptionId: "",
        selectedOptionLabel: "",
      },
    ],
    signoffItems: [],
    evidence: [],
  };

  it("separates 待补全 from 待确认 items and derives the § locate target", () => {
    const rows = artifactGateItemsFromPrecheck(blockedReport);
    expect(rows.map((row) => [row.id, row.kind, row.target])).toEqual([
      ["gate_3-risk", "supplement", "4.3"],
      ["gate_3-mobile", "confirm", null],
    ]);
    expect(locateTargetForItem(blockedReport.items[0]!)).toBe("4.3");
  });

  it("keeps signing blocked until the missing item is completed", () => {
    const blocked = artifactGateCards({
      approvedGates: ["gate_2"],
      records: {},
      precheck: blockedReport,
    });
    expect(blocked[1]?.canSign).toBe(false);
    const resolved = artifactGateCards({
      approvedGates: ["gate_2"],
      records: {},
      precheck: {
        ...blockedReport,
        conclusion: "attention",
        missing: 0,
        items: [
          {
            ...blockedReport.items[1]!,
            status: "pass",
            requiresConfirmation: true,
            selectedOptionId: "ack",
            selectedOptionLabel: "已核对",
          },
        ],
      },
    });
    expect(resolved[1]?.canSign).toBe(true);
  });
});
