import type { CompanyUsageModel } from "@multica/core/company-usage";
import { estimateCacheSavings, formatEstimatedCostUsd } from "@multica/views/runtimes/utils";
import { totalModelCost, totalModelTokens } from "../platform-board/platform-board-model";
import type { AiDeliveryKpi } from "../ai-delivery-board/ai-delivery-board-model";

export type SiliconStageKey =
  | "requirement"
  | "design"
  | "architecture"
  | "dev"
  | "frontend"
  | "review"
  | "test"
  | "fix"
  | "quality"
  | "docs"
  | "ops"
  | "delivery";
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
  kpis: AiDeliveryKpi[];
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
  kpis: AiDeliveryKpi[];
  todayMerged: number;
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

/** Prices the real model-usage rows with the shared reference rate table. */
function enrichCostKpis(snapshot: SiliconBoardSnapshot): AiDeliveryKpi[] {
  const periodCost = totalModelCost(snapshot.modelsToday ?? []);
  const totalCost = totalModelCost(snapshot.modelsTotal ?? []);
  const periodMerged = snapshot.todayMerged ?? 0;
  return (snapshot.kpis ?? []).map((kpi) => {
    if (kpi.key !== "cost") return kpi;
    const perMerge =
      periodCost != null && periodMerged > 0 ? formatEstimatedCostUsd(periodCost / periodMerged) : "—";
    return {
      ...kpi,
      value: periodCost == null ? "—" : formatEstimatedCostUsd(periodCost),
      unit: undefined,
      side: [
        { label: "累计费用", value: totalCost == null ? "—" : formatEstimatedCostUsd(totalCost) },
        { label: "单次合入", value: perMerge },
      ],
    };
  });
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

  const kpis = enrichCostKpis(snapshot);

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
