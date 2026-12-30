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

  it("builds the five KPIs from the snapshot", () => {
    const view = buildSiliconBoardView(snapshot);
    expect(view.kpis.map((kpi) => kpi.id)).toEqual(["working", "review", "runs", "tokens", "cost"]);
    expect(view.kpis[0]?.value).toBe("5");
    expect(view.kpis[0]?.of).toBe("/ 900");
    expect(view.kpis[1]?.value).toBe("248");
    expect(view.kpis[2]?.value).toBe("300");
    expect(view.kpis[2]?.sub).toContain("20");
    expect(view.kpis[3]?.value).toContain("亿");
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
