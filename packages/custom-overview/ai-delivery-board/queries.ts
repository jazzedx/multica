import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@multica/core/api";
import { parseWithFallback } from "@multica/core/api/schema";
import { CompanyModelUsageSchema } from "@multica/core/company-usage";
import { totalModelCost } from "../platform-board/platform-board-model";
import {
  AI_DELIVERY_AUTO_REFRESH_MS,
  type AiDeliverySnapshot,
} from "./ai-delivery-board-model";

export interface AiDeliveryBoardQuery {
  tz: string;
  workspace?: string;
  period?: string;
}

const text = z.string().catch("");
const nullableText = z.string().nullable().catch(null);
const count = z.number().catch(0);
const agentStatus = z.enum(["online", "idle"]).catch("idle");
const agentSchema = z
  .object({
    id: z.string().optional(),
    name: text,
    avatarUrl: nullableText,
    status: agentStatus,
  })
  .loose();
const stageAgentSchema = agentSchema
  .extend({ desc: text, done: z.boolean().optional() })
  .loose();
const kpiSideSchema = z
  .object({
    label: text,
    value: z.string().optional(),
    tone: z.enum(["green", "spark"]).optional(),
  })
  .loose();
const kpiSchema = z
  .object({
    key: text,
    label: text,
    hint: z.string().optional(),
    value: text,
    unit: z.string().optional(),
    icon: text,
    tone: z.enum(["green", "amber", "blue", "red", "cyan", "teal", "purple"]).catch("blue"),
    side: z.array(kpiSideSchema).catch([]),
    ring: z.number().nullable().optional(),
    spark: z.array(z.number()).optional(),
  })
  .loose();
const stageNavSchema = z
  .object({
    title: text,
    online: text,
    stages: z
      .array(
        z
          .object({
            key: text,
            name: text,
            meta: text,
            tone: z.enum(["green", "amber", "blue-red", "cyan"]).catch("green"),
          })
          .loose(),
      )
      .catch([]),
    links: z
      .array(
        z
          .object({
            from: count,
            to: count,
            label: text,
            tone: z.enum(["green", "amber", "cyan"]).catch("green"),
          })
          .loose(),
      )
      .catch([]),
  })
  .loose();
const flowLabelSchema = z
  .object({
    id: z
      .enum(["req-doc", "design-spec", "mr-test", "bug-return", "merge-delivery"])
      .catch("req-doc"),
    text,
  })
  .loose();
const stageInputSchema = z
  .object({
    name: text,
    count: text,
    tone: z.enum(["green", "amber"]).catch("green"),
  })
  .loose();
const stageOutputSchema = z
  .object({
    title: text,
    meta: text,
    checks: z.array(text).catch([]),
    confirm: z.string().optional(),
  })
  .loose();
const stageSchema = z
  .object({
    key: text,
    title: text,
    subtitle: text,
    tone: z.enum(["green", "amber"]).catch("green"),
    agentCount: text,
    status: text,
    inputsTitle: text,
    inputs: z.array(stageInputSchema).catch([]),
    agents: z.array(stageAgentSchema).catch([]),
    output: stageOutputSchema,
  })
  .loose();
const hubSchema = z
  .object({
    title: text,
    subtitle: text,
    avatarUrl: nullableText,
    status: agentStatus,
    autoPull: text,
    stats: z.array(z.object({ value: text, label: text }).loose()).catch([]),
    meta: text,
    queueTitle: text,
    queue: z.array(z.object({ id: text, name: text }).loose()).catch([]),
  })
  .loose();
const workStepSchema = z
  .object({ name: text, done: z.boolean().catch(false), active: z.boolean().optional() })
  .loose();
const workItemSchema = z
  .object({
    label: text,
    id: text,
    name: text,
    meta: text,
    avatarUrl: nullableText,
    status: agentStatus,
    progress: count,
    steps: z.array(workStepSchema).catch([]),
    log: text,
  })
  .loose();
const workGroupSchema = z
  .object({
    key: text,
    title: text,
    subtitle: text,
    tone: z.enum(["blue", "red"]).catch("blue"),
    status: text,
    agentCount: z.string().optional(),
    items: z.array(workItemSchema).catch([]),
  })
  .loose();
const gateSchema = z
  .object({
    title: text,
    subtitle: text,
    checks: z.array(z.object({ name: text, desc: text }).loose()).catch([]),
    footer: text,
    recent: z
      .array(z.object({ sha: text, state: text, time: text }).loose())
      .catch([]),
  })
  .loose();
const testAgentSchema = agentSchema.extend({ queue: text, desc: text }).loose();
const testStageSchema = z
  .object({
    key: text,
    title: text,
    subtitle: text,
    tone: z.literal("cyan").catch("cyan"),
    agentCount: text,
    status: text,
    agents: z.array(testAgentSchema).catch([]),
    coverage: z.array(z.object({ value: count, label: text }).loose()).catch([]),
    coverageTitle: z.string().optional(),
  })
  .loose();
const deliveryStageSchema = z
  .object({
    key: text,
    title: text,
    subtitle: text,
    tone: z.literal("green").catch("green"),
    status: text,
    counts: z.array(z.object({ value: text, label: text }).loose()).catch([]),
    summaryTitle: text,
    summaryChecks: z.array(text).catch([]),
    recentMerges: z
      .array(z.object({ id: text, title: text, time: text }).loose())
      .catch([]),
    progress: count.optional(),
    progressLabel: z.string().optional(),
    agentCount: z.string().optional(),
  })
  .loose();
const closureSchema = z
  .object({
    no: z.object({ badge: text, text }).loose(),
    yes: z.object({ badge: text, text }).loose(),
  })
  .loose();
const pipelineSchema = z
  .object({
    loopShell: z.object({ title: text, subtitle: text }).loose(),
    requirement: stageSchema,
    design: stageSchema,
    hub: hubSchema,
    dev: workGroupSchema,
    fix: workGroupSchema,
    ci: gateSchema,
    test: testStageSchema,
    delivery: deliveryStageSchema,
    closureRule: closureSchema,
  })
  .loose();
const eventSchema = z
  .object({
    time: text,
    actor: text,
    text,
    tag: text,
    tone: z.enum(["blue", "green", "amber", "red"]).catch("blue"),
  })
  .loose();
const snapshotSchema = z
  .object({
    generatedAt: text,
    workspace: text,
    period: text,
    workspaces: z
      .array(z.object({ id: text, name: text }).loose())
      .catch([]),
    summary: z.string().optional(),
    workspaceTotal: count,
    kpis: z.array(kpiSchema).catch([]),
    stageNav: stageNavSchema,
    flowLabels: z.array(flowLabelSchema).catch([]),
    pipeline: pipelineSchema,
    events: z.array(eventSchema).catch([]),
    modelsToday: z.array(CompanyModelUsageSchema).catch([]),
    modelsTotal: z.array(CompanyModelUsageSchema).catch([]),
    todayMerged: count,
  })
  .loose();

function formatMoney(value: number): { value: string; unit: string } {
  if (value >= 10000) return { value: `¥${(value / 10000).toFixed(2)}`, unit: "万元" };
  return { value: `¥${Math.round(value).toLocaleString("zh-CN")}`, unit: "元" };
}

function formatMoneyShort(value: number): string {
  const money = formatMoney(value);
  return money.unit === "万元" ? `${money.value} 万` : money.value;
}

/** Prices the real model-usage rows with the same rate table as the platform board. */
function enrichAiDeliveryBoard(snapshot: AiDeliverySnapshot): AiDeliverySnapshot {
  const todayCost = totalModelCost(snapshot.modelsToday ?? []);
  const totalCost = totalModelCost(snapshot.modelsTotal ?? []);
  const todayMerged = snapshot.todayMerged ?? 0;
  const kpis = snapshot.kpis.map((kpi) => {
    if (kpi.key !== "cost") return kpi;
    const periodLabel = kpi.side[0]?.label ?? "今日";
    const todayText = todayCost == null ? "—" : formatMoneyShort(todayCost);
    const totalMoney = totalCost == null ? { value: "—", unit: "元" } : formatMoney(totalCost);
    const perMerge =
      todayCost != null && todayMerged > 0 ? formatMoneyShort(todayCost / todayMerged) : "—";
    return {
      ...kpi,
      value: totalMoney.value,
      unit: totalMoney.unit,
      side: [
        { label: periodLabel, value: todayText },
        { label: "单次合入", value: perMerge },
      ],
    };
  });
  return { ...snapshot, kpis };
}

export async function getAiDeliveryBoard(query: AiDeliveryBoardQuery): Promise<AiDeliverySnapshot> {
  const search = new URLSearchParams({ tz: query.tz });
  if (query.workspace && query.workspace !== "all") search.set("workspace", query.workspace);
  if (query.period && query.period !== "today") search.set("period", query.period);
  const raw = await api.request(`/api/company/ai-delivery-board?${search}`);
  const data = parseWithFallback<AiDeliverySnapshot | null>(
    raw,
    snapshotSchema,
    null,
    { endpoint: "GET /api/company/ai-delivery-board" },
  );
  if (!data) throw new Error("Invalid AI delivery board response");
  return enrichAiDeliveryBoard(data);
}

export function aiDeliveryBoardOptions(
  wsId: string,
  tz: string,
  workspace = "all",
  period = "today",
) {
  return queryOptions({
    queryKey: ["ai-delivery-board", wsId, tz, workspace, period] as const,
    queryFn: () => getAiDeliveryBoard({ tz, workspace, period }),
    enabled: !!wsId,
    staleTime: AI_DELIVERY_AUTO_REFRESH_MS,
    retry: false,
    placeholderData: (previous) => previous,
  });
}
