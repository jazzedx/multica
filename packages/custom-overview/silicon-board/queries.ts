import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@multica/core/api";
import { parseWithFallback } from "@multica/core/api/schema";
import { CompanyModelUsageSchema } from "@multica/core/company-usage";
import type { SiliconAgent, SiliconBoardSnapshot } from "./silicon-board-model";

export const SILICON_BOARD_AUTO_REFRESH_MS = 180_000;

const text = z.string().catch("");
const nullableText = z.string().nullable().catch(null);
const count = z.number().catch(0);
const stageKey = z
  .enum(["requirement", "design", "architecture", "dev", "frontend", "review", "test", "fix", "quality", "docs", "ops", "delivery"])
  .catch("dev");
const agentStatus = z.enum(["working", "idle", "offline"]).catch("idle");
const edgeKind = z.enum(["handoff", "issue", "squad"]).catch("handoff");

const trajectorySchema = z
  .object({
    seq: count,
    type: text,
    tool: text,
    content: text,
    createdAt: text,
  })
  .loose();

const taskSchema = z
  .object({
    id: text,
    status: text,
    issueId: text.optional(),
    issueIdentifier: text.optional(),
    issueTitle: text.optional(),
    issueStatus: text.optional(),
    triggerSummary: text.optional(),
    handoffNote: text.optional(),
    startedAt: text.optional(),
    createdAt: text,
    completedAt: text.optional(),
    durationMinutes: count,
    attempt: count,
    error: text.optional(),
    trajectory: z.array(trajectorySchema).catch([]),
  })
  .loose();

const agentSchema = z
  .object({
    id: text,
    name: text,
    avatarUrl: nullableText,
    status: agentStatus,
    rawStatus: text,
    stage: stageKey,
    role: text,
    squadId: text.optional(),
    squadName: text.optional(),
    workspaceName: text,
    workspaceSlug: text,
    model: text.optional(),
    task: taskSchema.nullable().optional(),
    runsToday: count,
    runsSucceededToday: count,
    runsFailedToday: count,
    lastActiveAt: text.optional(),
  })
  .loose();

const kpiSideSchema = z
  .object({
    label: text,
    value: text.optional(),
    tone: z.enum(["green", "spark"]).optional(),
  })
  .loose();

const kpiSchema = z
  .object({
    key: text,
    label: text,
    hint: text.optional(),
    value: text,
    unit: text.optional(),
    icon: text,
    tone: text.catch("blue"),
    side: z.array(kpiSideSchema).catch([]),
    ring: count.nullable().optional(),
    spark: z.array(count).optional(),
  })
  .loose();

const snapshotSchema = z
  .object({
    generatedAt: text,
    workspace: text,
    workspaceName: text,
    days: count,
    workspaces: z.array(z.object({ id: text, name: text }).loose()).catch([]),
    workspaceTotal: count,
    workingAgents: count,
    totalAgents: count,
    idleAgents: count,
    offlineAgents: count,
    reviewIssues: count,
    inReviewIssues: count,
    devIssues: count,
    doneToday: count,
    runningTasks: count,
    queuedTasks: count,
    completedToday: count,
    failedToday: count,
    tokensToday: count,
    modelsToday: z.array(CompanyModelUsageSchema).catch([]),
    modelsTotal: z.array(CompanyModelUsageSchema).catch([]),
    kpis: z.array(kpiSchema).catch([]),
    todayMerged: count,
    stages: z
      .array(z.object({ key: stageKey, name: text, agentCount: count, workingCount: count }).loose())
      .catch([]),
    agents: z.array(agentSchema).catch([]),
    edges: z
      .array(z.object({ from: text, to: text, kind: edgeKind, label: text.optional() }).loose())
      .catch([]),
  })
  .loose();

export interface SiliconBoardQuery {
  tz: string;
  workspace?: string;
  days?: number;
}

export async function getSiliconBoard(query: SiliconBoardQuery): Promise<SiliconBoardSnapshot> {
  const search = new URLSearchParams({ tz: query.tz });
  if (query.workspace && query.workspace !== "all") search.set("workspace", query.workspace);
  if (query.days) search.set("days", String(query.days));
  const raw = await api.request(`/api/company/silicon-board?${search}`);
  const data = parseWithFallback<SiliconBoardSnapshot | null>(raw, snapshotSchema, null, {
    endpoint: "GET /api/company/silicon-board",
  });
  if (!data) throw new Error("Invalid silicon board response");
  return data;
}

export async function getSiliconAgent(agentId: string, query: SiliconBoardQuery): Promise<SiliconAgent> {
  const search = new URLSearchParams({ tz: query.tz });
  if (query.days) search.set("days", String(query.days));
  const raw = await api.request(`/api/company/silicon-board/agent/${encodeURIComponent(agentId)}?${search}`);
  const data = parseWithFallback<SiliconAgent | null>(raw, agentSchema, null, {
    endpoint: "GET /api/company/silicon-board/agent",
  });
  if (!data) throw new Error("Invalid silicon board agent response");
  return { ...data, task: data.task ? { ...data.task, trajectory: data.task.trajectory ?? [] } : null };
}

export function siliconAgentDetailOptions(wsId: string, agentId: string, tz: string, days = 1) {
  return queryOptions({
    queryKey: ["silicon-board", "agent", wsId, agentId, tz, days] as const,
    queryFn: () => getSiliconAgent(agentId, { tz, days }),
    enabled: !!wsId && !!agentId,
    staleTime: 15_000,
    retry: false,
  });
}

export function siliconBoardOptions(wsId: string, tz: string, workspace = "all", days = 1) {
  return queryOptions({
    queryKey: ["silicon-board", wsId, tz, workspace, days] as const,
    queryFn: () => getSiliconBoard({ tz, workspace, days }),
    enabled: !!wsId,
    staleTime: SILICON_BOARD_AUTO_REFRESH_MS,
    retry: false,
    placeholderData: (previous) => previous,
  });
}
