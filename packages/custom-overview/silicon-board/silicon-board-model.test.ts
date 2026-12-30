import { describe, expect, it } from "vitest";
import { buildSiliconBoardView, formatTokens, formatUsd, longestReviewWait, type SiliconBoardSnapshot } from "./silicon-board-model";

const snapshot: SiliconBoardSnapshot = {
  generatedAt: "2026-12-31T00:00:00+08:00",
  workspaceTotal: 12,
  workingAgents: 5,
  totalAgents: 900,
  idleAgents: 760,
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
  teams: [
    {
      id: "t1",
      name: "PLM-AI 研发小队",
      workspace: "PLM-AI",
      workspaceSlug: "plm-ai",
      agentCount: 14,
      openCount: 216,
      activeCount: 205,
      deliveredToday: 10,
      agents: [{ id: "a1", name: "PLM-AI 总调度", avatarUrl: null, status: "online" }],
      clusters: [
        { key: "in_review", name: "等复核", count: 91, state: "review", waitMinutes: 120 },
        { key: "todo", name: "待办", count: 0, state: "idle" },
      ],
    },
  ],
  heart: { key: "write-code", name: "写代码", count: 150, state: "work", agent: null },
  idle: { key: "idle", name: "空闲智能体", count: 760, state: "idle" },
  queue: { writing: 8, merging: 241, done: 12 },
  review: [
    { id: "i1", identifier: "PLM-1", number: 1, title: "等待复核", workspace: "PLM-AI", workspaceSlug: "plm-ai", squad: "PLM-AI 研发小队", waitMinutes: 120 },
  ],
};

describe("buildSiliconBoardView", () => {
  it("maps squads, clusters and review rows and drops empty clusters", () => {
    const view = buildSiliconBoardView(snapshot);
    expect(view.teams).toHaveLength(1);
    expect(view.teams[0]?.clusters).toHaveLength(1);
    expect(view.teams[0]?.clusters[0]?.agent?.name).toBe("PLM-AI 总调度");
    expect(view.teams[0]?.clusters[0]?.id).toBe("t1:in_review");
    expect(view.review).toHaveLength(1);
    expect(longestReviewWait(view)).toBe(120);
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
