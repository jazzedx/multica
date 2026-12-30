import type { CompanyUsageModel } from "@multica/core/company-usage";
import { estimateCacheSavings } from "@multica/views/runtimes/utils";
import { totalModelCost, totalModelTokens } from "../platform-board/platform-board-model";

export type SiliconStageKey = "requirement" | "design" | "dev" | "test" | "fix" | "delivery";
export type SiliconAgentStatus = "working" | "idle" | "offline";

export interface SiliconStage {
  key: SiliconStageKey;
  name: string;
  agentCount: number;
  workingCount: number;
}

export interface SiliconTrajectoryItem {
  seq: number;
  type: string;
  tool: string;
  content: string;
  createdAt: string;
}

export interface SiliconTask {
  id: string;
  status: string;
  issueId?: string;
  issueIdentifier?: string;
  issueTitle?: string;
  issueStatus?: string;
  triggerSummary?: string;
  handoffNote?: string;
  startedAt?: string;
  createdAt: string;
  completedAt?: string;
  durationMinutes: number;
  attempt: number;
  error?: string;
  trajectory: SiliconTrajectoryItem[];
}

export interface SiliconAgent {
  id: string;
  name: string;
  avatarUrl: string | null;
  status: SiliconAgentStatus;
  rawStatus: string;
  stage: SiliconStageKey;
  role: string;
  squadId?: string;
  squadName?: string;
  workspaceName: string;
  workspaceSlug: string;
  model?: string;
  task: SiliconTask | null;
  runsToday: number;
  runsSucceededToday: number;
  runsFailedToday: number;
  lastActiveAt?: string;
}

export interface SiliconEdge {
  from: string;
  to: string;
  kind: "handoff" | "issue" | "squad";
  label?: string;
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

export interface SiliconWorkspaceOption {
  id: string;
  name: string;
}

export interface SiliconBoardViewModel {
  generatedAt: string;
  workspace: string;
  workspaceName: string;
  days: number;
  workspaces: SiliconWorkspaceOption[];
  workspaceTotal: number;
  workingAgents: number;
  totalAgents: number;
  idleAgents: number;
  offlineAgents: number;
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
  stages: SiliconStage[];
  agents: SiliconAgent[];
  edges: SiliconEdge[];
  kpis: SiliconKpi[];
}

export interface SiliconBoardSnapshot {
  generatedAt: string;
  workspace: string;
  workspaceName: string;
  days: number;
  workspaces: SiliconWorkspaceOption[];
  workspaceTotal: number;
  workingAgents: number;
  totalAgents: number;
  idleAgents: number;
  offlineAgents: number;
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
  stages: Array<{ key: SiliconStageKey; name: string; agentCount: number; workingCount: number }>;
  agents: Array<
    Omit<SiliconAgent, "task"> & {
      task: (Omit<SiliconTask, "trajectory"> & { trajectory?: SiliconTrajectoryItem[] }) | null;
    }
  >;
  edges: SiliconEdge[];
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

  const agents: SiliconAgent[] = (snapshot.agents ?? []).map((agent) => ({
    ...agent,
    task: agent.task
      ? {
          ...agent.task,
          trajectory: agent.task.trajectory ?? [],
        }
      : null,
  }));
  const agentIds = new Set(agents.map((agent) => agent.id));
  const edges = (snapshot.edges ?? []).filter((edge) => agentIds.has(edge.from) && agentIds.has(edge.to));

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
      label: "运行",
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
    workspace: snapshot.workspace ?? "all",
    workspaceName: snapshot.workspaceName ?? "",
    days: snapshot.days ?? 1,
    workspaces: snapshot.workspaces ?? [],
    workspaceTotal: snapshot.workspaceTotal,
    workingAgents: snapshot.workingAgents,
    totalAgents: snapshot.totalAgents,
    idleAgents: snapshot.idleAgents,
    offlineAgents: snapshot.offlineAgents,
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
    stages: snapshot.stages ?? [],
    agents,
    edges,
    kpis,
  };
}
