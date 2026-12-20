import { api } from "@multica/core/api";
import {
  parseGateMetricsResponse,
  parseGatePrecheckResponse,
  parseIntakeClarifyResponse,
  parseIntakeDraftResponse,
  parseReturnReasonResponse,
  parseRouteDecision,
  type ChannelSignalsView,
  type GateMetricsReportView,
  type GatePrecheckReportView,
  type IntakeDraftView,
  type RouteDecisionView,
} from "./model";

/**
 * P3 API adapters. Every response passes through the model parsers so a
 * degraded or malformed reply cannot fabricate a draft/precheck conclusion.
 */

function queryString(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export async function requestChannelRoute(input: {
  text?: string;
  signals?: ChannelSignalsView;
  override?: string;
  actor?: string;
}): Promise<RouteDecisionView> {
  const raw = await api.request("/api/requirements/channel-route", {
    method: "POST",
    body: JSON.stringify({
      ...(input.text ? { text: input.text } : {}),
      ...(input.signals ? { signals: input.signals } : {}),
      ...(input.override ? { override: input.override } : {}),
      ...(input.actor ? { actor: input.actor } : {}),
    }),
  });
  const record = (raw ?? {}) as Record<string, unknown>;
  return parseRouteDecision(record.decision ?? raw);
}

export async function generateIntakeDraft(input: {
  text: string;
  projectId?: string;
  projects?: { id: string; title: string }[];
  source?: string;
  materials?: string[];
  signals?: ChannelSignalsView;
  channelOverride?: string;
  channelOverrideBy?: string;
}): Promise<{ status: ReturnType<typeof parseIntakeDraftResponse>["status"]; draft: IntakeDraftView | null }> {
  const raw = await api.request("/api/requirements/intake-draft", {
    method: "POST",
    body: JSON.stringify({
      text: input.text,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.projects ? { projects: input.projects } : {}),
      ...(input.source ? { source: input.source } : {}),
      ...(input.materials ? { materials: input.materials } : {}),
      ...(input.signals ? { signals: input.signals } : {}),
      ...(input.channelOverride ? { channelOverride: input.channelOverride } : {}),
      ...(input.channelOverrideBy ? { channelOverrideBy: input.channelOverrideBy } : {}),
    }),
  });
  const parsed = parseIntakeDraftResponse(raw);
  return { status: parsed.status, draft: parsed.draft };
}

export async function clarifyIntakeDraft(input: {
  draft: IntakeDraftView;
  field: string;
  value: string;
}): Promise<{
  status: ReturnType<typeof parseIntakeClarifyResponse>["status"];
  draft: IntakeDraftView | null;
  problems: string[];
  markdown: string;
}> {
  const raw = await api.request("/api/requirements/intake-clarify", {
    method: "POST",
    body: JSON.stringify({ draft: input.draft, field: input.field, value: input.value }),
  });
  const parsed = parseIntakeClarifyResponse(raw);
  const record = (raw ?? {}) as Record<string, unknown>;
  return {
    status: parsed.status,
    draft: parsed.draft,
    problems: parsed.problems,
    markdown: typeof record.markdown === "string" ? record.markdown : "",
  };
}

export async function requestGatePrecheck(input: {
  issueId: string;
  gateId: string;
  architectureChanged?: boolean;
  disputed?: string[];
  risks?: string[];
  clarification?: { field: string; value: string };
}): Promise<{
  status: ReturnType<typeof parseGatePrecheckResponse>["status"];
  report: GatePrecheckReportView | null;
  clarificationProblems: string[];
  description: string;
}> {
  const raw = await api.request("/api/requirements/gate-precheck", {
    method: "POST",
    body: JSON.stringify({
      issueId: input.issueId,
      gateId: input.gateId,
      ...(input.architectureChanged ? { architectureChanged: true } : {}),
      ...(input.disputed?.length ? { disputed: input.disputed } : {}),
      ...(input.risks?.length ? { risks: input.risks } : {}),
      ...(input.clarification ? { clarification: input.clarification } : {}),
    }),
  });
  return parseGatePrecheckResponse(raw);
}

export async function recordReturnReason(input: {
  issueId: string;
  requirementId?: string;
  gateId: string;
  note: string;
}): Promise<{ commentId: string; record: ReturnType<typeof parseReturnReasonResponse>["record"] }> {
  const raw = await api.request("/api/requirements/return-reason", {
    method: "POST",
    body: JSON.stringify({
      issueId: input.issueId,
      ...(input.requirementId ? { requirementId: input.requirementId } : {}),
      gateId: input.gateId,
      note: input.note,
    }),
  });
  return parseReturnReasonResponse(raw);
}

export async function fetchGateMetrics(issueId: string): Promise<{
  metrics: GateMetricsReportView;
  summary: string;
}> {
  const raw = await api.request(
    `/api/requirements/gate-metrics${queryString({ issueId })}`,
  );
  return parseGateMetricsResponse(raw);
}
