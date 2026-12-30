import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@multica/core/api";
import { parseWithFallback } from "@multica/core/api/schema";
import { CompanyModelUsageSchema } from "@multica/core/company-usage";
import type { SiliconBoardSnapshot } from "./silicon-board-model";

export const SILICON_BOARD_AUTO_REFRESH_MS = 30_000;

const text = z.string().catch("");
const nullableText = z.string().nullable().catch(null);
const count = z.number().catch(0);
const state = z.enum(["work", "review", "blocked", "idle"]).catch("work");

const agentSchema = z
  .object({
    id: text,
    name: text,
    avatarUrl: nullableText,
    status: text,
    runsToday: count.optional(),
  })
  .loose();

const clusterSchema = z
  .object({
    key: text,
    name: text,
    count,
    state,
    waitMinutes: count.optional(),
    agent: agentSchema.nullable().optional(),
  })
  .loose();

const teamSchema = z
  .object({
    id: text,
    name: text,
    workspace: text,
    workspaceSlug: text,
    agentCount: count,
    openCount: count,
    activeCount: count,
    deliveredToday: count,
    agents: z.array(agentSchema).catch([]),
    clusters: z.array(clusterSchema).catch([]),
  })
  .loose();

const reviewSchema = z
  .object({
    id: text,
    identifier: text,
    number: count,
    title: text,
    workspace: text,
    workspaceSlug: text,
    squad: text,
    waitMinutes: count,
  })
  .loose();

const snapshotSchema = z
  .object({
    generatedAt: text,
    workspaceTotal: count,
    workingAgents: count,
    totalAgents: count,
    idleAgents: count,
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
    teams: z.array(teamSchema).catch([]),
    heart: clusterSchema,
    idle: clusterSchema,
    queue: z
      .object({ writing: count, merging: count, done: count })
      .loose(),
    review: z.array(reviewSchema).catch([]),
  })
  .loose();

export interface SiliconBoardQuery {
  tz: string;
}

export async function getSiliconBoard(query: SiliconBoardQuery): Promise<SiliconBoardSnapshot> {
  const search = new URLSearchParams({ tz: query.tz });
  const raw = await api.request(`/api/company/silicon-board?${search}`);
  const data = parseWithFallback<SiliconBoardSnapshot | null>(raw, snapshotSchema, null, {
    endpoint: "GET /api/company/silicon-board",
  });
  if (!data) throw new Error("Invalid silicon board response");
  return data;
}

export function siliconBoardOptions(wsId: string, tz: string) {
  return queryOptions({
    queryKey: ["silicon-board", wsId, tz] as const,
    queryFn: () => getSiliconBoard({ tz }),
    enabled: !!wsId,
    staleTime: SILICON_BOARD_AUTO_REFRESH_MS,
    retry: false,
    placeholderData: (previous) => previous,
  });
}
