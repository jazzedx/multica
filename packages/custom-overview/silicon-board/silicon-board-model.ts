import type { CompanyUsageModel } from "@multica/core/company-usage";
import { estimateCacheSavings } from "@multica/views/runtimes/utils";
import { totalModelCost, totalModelTokens } from "../platform-board/platform-board-model";

export type SiliconClusterState = "work" | "review" | "blocked" | "idle";

export interface SiliconAgent {
  id: string;
  name: string;
  avatarUrl: string | null;
  status: string;
  runsToday?: number;
}

export interface SiliconCluster {
  id: string;
  key: string;
  name: string;
  count: number;
  state: SiliconClusterState;
  waitMinutes: number;
  agent: SiliconAgent | null;
  teamId: string;
  teamName: string;
  workspace: string;
  workspaceSlug: string;
}

export interface SiliconTeam {
  id: string;
  name: string;
  workspace: string;
  workspaceSlug: string;
  agentCount: number;
  openCount: number;
  activeCount: number;
  deliveredToday: number;
  agents: SiliconAgent[];
  clusters: SiliconCluster[];
}

export interface SiliconReviewIssue {
  id: string;
  identifier: string;
  number: number;
  title: string;
  workspace: string;
  workspaceSlug: string;
  squad: string;
  waitMinutes: number;
}

export interface SiliconKpi {
  id: "working" | "review" | "runs" | "tokens" | "cost";
  value: string;
  of?: string;
  unit?: string;
  label: string;
  sub?: string;
  danger?: boolean;
  click?: "review";
}

export interface SiliconBoardViewModel {
  generatedAt: string;
  workspaceTotal: number;
  workingAgents: number;
  totalAgents: number;
  idleAgents: number;
  reviewIssues: number;
  inReviewIssues: number;
  devIssues: number;
  doneToday: number;
  runningTasks: number;
  queuedTasks: number;
  completedToday: number;
  failedToday: number;
  tokensToday: number;
  costToday: number | null;
  officialCost: number | null;
  teams: SiliconTeam[];
  heart: SiliconCluster;
  idle: SiliconCluster;
  queue: { writing: number; merging: number; done: number };
  review: SiliconReviewIssue[];
  kpis: SiliconKpi[];
}

export interface SiliconBoardSnapshot {
  generatedAt: string;
  workspaceTotal: number;
  workingAgents: number;
  totalAgents: number;
  idleAgents: number;
  reviewIssues: number;
  inReviewIssues: number;
  devIssues: number;
  doneToday: number;
  runningTasks: number;
  queuedTasks: number;
  completedToday: number;
  failedToday: number;
  tokensToday: number;
  modelsToday: CompanyUsageModel[];
  modelsTotal: CompanyUsageModel[];
  teams: Array<{
    id: string;
    name: string;
    workspace: string;
    workspaceSlug: string;
    agentCount: number;
    openCount: number;
    activeCount: number;
    deliveredToday: number;
    agents: SiliconAgent[];
    clusters: Array<{
      key: string;
      name: string;
      count: number;
      state: SiliconClusterState;
      waitMinutes?: number;
      agent?: SiliconAgent | null;
    }>;
  }>;
  heart: { key: string; name: string; count: number; state: SiliconClusterState; agent?: SiliconAgent | null };
  idle: { key: string; name: string; count: number; state: SiliconClusterState };
  queue: { writing: number; merging: number; done: number };
  review: SiliconReviewIssue[];
}

export function formatInt(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

export function formatTokens(value: number): string {
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(1)} 万`;
  return formatInt(value);
}

export function formatUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `$${formatInt(value)}`;
}

export function dur(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h ? `${h} 小时${r ? ` ${r} 分` : ""}` : `${r} 分钟`;
}

export function shortDur(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h ? `${h}h${r ? `${r}m` : ""}` : `${r}m`;
}

export function buildSiliconBoardView(snapshot: SiliconBoardSnapshot): SiliconBoardViewModel {
  const costToday = totalModelCost(snapshot.modelsToday);
  const savings = snapshot.modelsToday.reduce((sum, model) => sum + estimateCacheSavings(model), 0);
  const officialCost = costToday === null ? null : costToday + savings;
  const tokensToday = snapshot.tokensToday || totalModelTokens(snapshot.modelsToday) || 0;

  const teams: SiliconTeam[] = snapshot.teams.map((team) => ({
    ...team,
    agents: team.agents ?? [],
    clusters: (team.clusters ?? [])
      .filter((cluster) => cluster.count > 0)
      .map((cluster, index) => ({
        id: `${team.id}:${cluster.key}`,
        key: cluster.key,
        name: cluster.name,
        count: cluster.count,
        state: cluster.state,
        waitMinutes: cluster.waitMinutes ?? 0,
        agent: cluster.agent ?? team.agents[index % Math.max(1, team.agents.length)] ?? null,
        teamId: team.id,
        teamName: team.name,
        workspace: team.workspace,
        workspaceSlug: team.workspaceSlug,
      })),
  }));

  const heart: SiliconCluster = {
    id: "heart",
    key: snapshot.heart.key,
    name: snapshot.heart.name,
    count: snapshot.heart.count,
    state: snapshot.heart.state,
    waitMinutes: 0,
    agent: snapshot.heart.agent ?? null,
    teamId: "heart",
    teamName: "批量执行",
    workspace: "",
    workspaceSlug: "",
  };
  const idle: SiliconCluster = {
    id: "idle",
    key: snapshot.idle.key,
    name: snapshot.idle.name,
    count: snapshot.idle.count,
    state: "idle",
    waitMinutes: 0,
    agent: null,
    teamId: "idle",
    teamName: "空闲",
    workspace: "",
    workspaceSlug: "",
  };

  const kpis: SiliconKpi[] = [
    {
      id: "working",
      value: formatInt(snapshot.workingAgents),
      of: `/ ${formatInt(snapshot.totalAgents)}`,
      label: "在干活",
    },
    {
      id: "review",
      value: formatInt(snapshot.reviewIssues),
      label: "排队等复核",
      click: "review",
    },
    {
      id: "runs",
      value: formatInt(snapshot.completedToday),
      label: "今日运行",
      sub: `失败 ${formatInt(snapshot.failedToday)} 次`,
      danger: true,
    },
    {
      id: "tokens",
      value: formatTokens(tokensToday),
      label: "token",
      sub: "今日",
    },
    {
      id: "cost",
      value: formatUsd(costToday),
      label: "折后价",
      sub: `官方价 ${formatUsd(officialCost)}`,
    },
  ];

  return {
    generatedAt: snapshot.generatedAt,
    workspaceTotal: snapshot.workspaceTotal,
    workingAgents: snapshot.workingAgents,
    totalAgents: snapshot.totalAgents,
    idleAgents: snapshot.idleAgents,
    reviewIssues: snapshot.reviewIssues,
    inReviewIssues: snapshot.inReviewIssues,
    devIssues: snapshot.devIssues,
    doneToday: snapshot.doneToday,
    runningTasks: snapshot.runningTasks,
    queuedTasks: snapshot.queuedTasks,
    completedToday: snapshot.completedToday,
    failedToday: snapshot.failedToday,
    tokensToday,
    costToday,
    officialCost,
    teams,
    heart,
    idle,
    queue: snapshot.queue,
    review: snapshot.review ?? [],
    kpis,
  };
}

/** The most urgent wait in the review queue, in minutes. */
export function longestReviewWait(view: SiliconBoardViewModel): number {
  return view.review.reduce((max, issue) => Math.max(max, issue.waitMinutes), 0);
}
