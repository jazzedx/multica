import { describe, expect, it } from "vitest";
import { buildSiliconBoardView, formatTokens, formatUsd, type SiliconBoardSnapshot } from "./silicon-board-model";

const snapshot: SiliconBoardSnapshot = {
  generatedAt: "2026-12-31T00:00:00+08:00",
  workspace: "all",
  workspaceName: "全部工作区",
  days: 1,
  workspaces: [],
  workspaceTotal: 12,
  workingAgents: 5,
  totalAgents: 900,
  idleAgents: 760,
  offlineAgents: 135,
  reviewIssues: 248,
  inReviewIssues: 241,
  devIssues: 150,
  doneToday: 12,
  runningTasks: 8,
  queuedTasks: 4,
  completedToday: 300,
  failedToday: 20,
  tokensToday: 302_700_000,
  modelsToday: [
    {
      provider: "claude",
      model: "claude-opus-5-5",
      input_tokens: 1000,
      output_tokens: 500,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      cost_usd_ticks: 0,
      uncosted_input_tokens: 1000,
      uncosted_output_tokens: 500,
      uncosted_cache_read_tokens: 0,
      uncosted_cache_write_tokens: 0,
    },
  ],
  modelsTotal: [],
  kpis: [
    { key: "agents", label: "智能体", value: "5", unit: "个", icon: "agents", tone: "blue", side: [{ label: "运行中", value: "5" }] },
    { key: "cost", label: "成本费用", value: "—", unit: "元", icon: "cost", tone: "red", side: [{ label: "今日", value: "—" }, { label: "单次合入", value: "—" }] },
  ],
  todayMerged: 2,
  stages: [
    { key: "requirement", name: "需求设计", agentCount: 4, workingCount: 1 },
    { key: "dev", name: "代码开发", agentCount: 6, workingCount: 2 },
  ],
  agents: [
    {
      id: "a1",
      name: "PLM-AI 总调度",
      avatarUrl: null,
      status: "working",
      rawStatus: "working",
      stage: "dev",
      role: "调度开发",
      workspaceName: "PLM-AI",
      workspaceSlug: "plm-ai",
      task: {
        id: "t1",
        status: "running",
        issueId: "i1",
        issueIdentifier: "PLM-1",
        issueTitle: "实现看板",
        issueStatus: "in_progress",
        durationMinutes: 30,
        attempt: 1,
        createdAt: "2026-12-31T00:00:00+08:00",
      },
      runsToday: 3,
      runsSucceededToday: 2,
      runsFailedToday: 1,
    },
    {
      id: "a2",
      name: "测试智能体",
      avatarUrl: null,
      status: "idle",
      rawStatus: "idle",
      stage: "dev",
      role: "验证",
      workspaceName: "PLM-AI",
      workspaceSlug: "plm-ai",
      task: null,
      runsToday: 0,
      runsSucceededToday: 0,
      runsFailedToday: 0,
    },
  ],
  edges: [
    { from: "a1", to: "a2", kind: "handoff" },
    { from: "a1", to: "missing", kind: "squad" },
  ],
};

describe("buildSiliconBoardView", () => {
  it("keeps agents and only edges between known agents", () => {
    const view = buildSiliconBoardView(snapshot);
    expect(view.agents).toHaveLength(2);
    expect(view.agents[0]?.task?.trajectory).toEqual([]);
    expect(view.edges).toEqual([{ from: "a1", to: "a2", kind: "handoff" }]);
    expect(view.stages).toHaveLength(2);
  });

  it("keeps the AI delivery KPI cards and enriches cost", () => {
    const view = buildSiliconBoardView(snapshot);
    expect(view.kpis.map((kpi) => kpi.key)).toEqual(["agents", "cost"]);
    expect(view.kpis[0]?.value).toBe("5");
    const cost = view.kpis[1];
    expect(cost?.value).toBe("$0.01");
    expect(cost?.unit).toBeUndefined();
    expect(cost?.side[0]?.label).toBe("累计费用");
    expect(cost?.side[0]?.value).toBe("$0.00");
    expect(cost?.side[1]?.value).toBe("<$0.01");
  });
});

describe("formatting", () => {
  it("formats tokens and dollars", () => {
    expect(formatTokens(302_700_000)).toBe("3.03 亿");
    expect(formatTokens(123_456)).toBe("12.3 万");
    expect(formatUsd(1230)).toBe("$1,230");
    expect(formatUsd(null)).toBe("—");
  });
});
