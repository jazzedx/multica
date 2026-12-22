// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GatePrecheckPanel } from "./gate-precheck-panel";
import { IntakePanel } from "./intake-panel";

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
