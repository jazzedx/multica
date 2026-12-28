import { api } from "@multica/core/api";
import { describeDocsActionError } from "./actionable-error";
import { parseAssistantReply, type AssistantReply } from "../../collab/assistant";
import { requestWorkbenchEndpoint } from "../../workbench-async";
import {
  ANALYSIS_STAGE_ID,
  parseAnalysisAssistantReply,
  type AnalysisAssistantReply,
} from "./analysis-model";
import { ARCHITECTURE_STAGE_ID } from "./architecture-model";
import {
  parseDocumentCitations,
  parseMaterialUsage,
  type DocumentCitation,
  type MaterialUsage,
} from "./material-model";
import {
  parseSplitChildrenResult,
  splitDraftPayload,
  type SplitChildrenCreateResult,
  type SplitDraftChild,
} from "./split-model";
import {
  parseDocsCatalog,
  parseDocsKnowledgeChanges,
  type DocsCatalog,
  type DocsKnowledgeChanges,
} from "./model";
import type { AnalysisPackage } from "./analysis-model";
import { WORKSHOP_STAGE_ID } from "./workshop-model";
import {
  generatePrdDraftForRequirement,
  type PrdDraftBundle,
} from "./prd-model";
import {
  generateUedDraftForRequirement,
  type UedDraftBundle,
  type UedPrdSource,
} from "./ued-model";
import {
  buildPrdDraftFromAi,
  buildUedDraftFromAi,
  parseSpecDraftReply,
  type SpecDraftReply,
} from "./spec-draft-model";

/**
 * The project knowledge-base REST endpoints and the requirement gate decision
 * call used by the docs workbench. Responses are validated before the UI
 * consumes them.
 */

const KNOWLEDGE_BASE_PATH = (projectId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/knowledge-base`;

export async function fetchProjectKnowledgeBase(projectId: string): Promise<DocsCatalog> {
  const raw = await api.request(KNOWLEDGE_BASE_PATH(projectId));
  const catalog = parseDocsCatalog(raw);
  if (!catalog) throw new Error("项目知识库返回内容无法识别");
  return catalog;
}

export async function ensureProjectKnowledgeBase(projectId: string): Promise<DocsCatalog> {
  const raw = await api.request(KNOWLEDGE_BASE_PATH(projectId), { method: "POST" });
  const catalog = parseDocsCatalog(raw);
  if (!catalog) throw new Error("项目知识库初始化返回内容无法识别");
  return catalog;
}

export async function fetchDocsKnowledgeChanges(projectId: string): Promise<DocsKnowledgeChanges> {
  const raw = await api.request(`${KNOWLEDGE_BASE_PATH(projectId)}/changes`);
  const changes = parseDocsKnowledgeChanges(raw);
  if (!changes) throw new Error("项目知识库变更记录无法识别");
  return changes;
}

export const DOCS_ASSISTANT_STAGE = "docs.spec";

/** Asks the project-scoped workbench assistant from the Spec & UED Studio. */
export async function askDocsAssistant(input: {
  projectId: string;
  message: string;
  contextRefs?: readonly string[];
  agentId?: string;
  signal?: AbortSignal;
}): Promise<AssistantReply> {
  const contextLine = input.contextRefs?.length
    ? `\n已挂载上下文：${input.contextRefs.join("、")}`
    : "";
  const raw = await requestWorkbenchEndpoint(
    "/api/workbench/assistant",
    {
      method: "POST",
      body: JSON.stringify({
        projectId: input.projectId,
        stageId: DOCS_ASSISTANT_STAGE,
        message: `${input.message.trim()}${contextLine}`,
        ...(input.agentId ? { agentId: input.agentId } : {}),
      }),
    },
    input.signal ? { signal: input.signal } : undefined,
  );
  return parseAssistantReply(raw);
}

/** Requests an AI-authored PRD or UED draft for one requirement. */
export async function requestSpecDraft(input: {
  projectId: string;
  issueId: string;
  requirementId: string;
  kind: "prd" | "ued";
  agentId?: string;
}): Promise<SpecDraftReply> {
  const raw = await requestWorkbenchEndpoint("/api/workbench/assistant", {
    method: "POST",
    body: JSON.stringify({
      projectId: input.projectId,
      issueId: input.issueId,
      requirementId: input.requirementId,
      intent: "spec_draft",
      draftKind: input.kind,
      stageId: DOCS_ASSISTANT_STAGE,
      ...(input.agentId ? { agentId: input.agentId } : {}),
    }),
  });
  return parseSpecDraftReply(raw, input.kind);
}

export type DraftSource = "ai" | "template";

export interface DraftWithSource<Bundle> {
  bundle: Bundle;
  source: DraftSource;
  /** Present when the AI path was unavailable and the template draft was used. */
  fallbackReason?: string;
}

function draftErrorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

/**
 * G3 entry: prefers an AI-authored PRD draft from the server `spec_draft`
 * intent; when the model is unconfigured, fails or returns unusable output,
 * falls back to the deterministic template draft and reports why.
 */
export async function generatePrdDraftWithFallback(input: {
  projectId: string;
  issueId: string;
  requirementId: string;
  requirementTitle: string;
  projectName: string;
  catalog: DocsCatalog | null;
  pkg: AnalysisPackage;
  parentRequirement?: string | null;
}): Promise<DraftWithSource<PrdDraftBundle>> {
  const template = () =>
    generatePrdDraftForRequirement({
      requirementId: input.requirementId,
      requirementTitle: input.requirementTitle,
      projectName: input.projectName,
      catalog: input.catalog,
      pkg: input.pkg,
      parentRequirement: input.parentRequirement,
    });
  try {
    const reply = await requestSpecDraft({
      projectId: input.projectId,
      issueId: input.issueId,
      requirementId: input.requirementId,
      kind: "prd",
    });
    if (reply.available) {
      return {
        bundle: buildPrdDraftFromAi({
          requirementId: input.requirementId,
          requirementTitle: input.requirementTitle,
          projectName: input.projectName,
          catalog: input.catalog,
          pkg: input.pkg,
          body: reply.body,
          citations: reply.citations,
        }),
        source: "ai",
      };
    }
    return { bundle: template(), source: "template", fallbackReason: reply.reason };
  } catch (error) {
    return { bundle: template(), source: "template", fallbackReason: draftErrorText(error) };
  }
}

/**
 * G4 entry: prefers an AI-authored UED draft based on the approved PRD; when
 * the model is unavailable or the server has no upstream PRD record, falls
 * back to the deterministic template draft and reports why.
 */
export async function generateUedDraftWithFallback(input: {
  projectId: string;
  issueId: string;
  requirementId: string;
  requirementTitle: string;
  projectName: string;
  catalog?: DocsCatalog | null;
  prd: UedPrdSource;
  parentRequirement?: string | null;
}): Promise<DraftWithSource<UedDraftBundle>> {
  const template = () =>
    generateUedDraftForRequirement({
      requirementId: input.requirementId,
      requirementTitle: input.requirementTitle,
      projectName: input.projectName,
      catalog: input.catalog ?? null,
      prd: input.prd,
      parentRequirement: input.parentRequirement,
    });
  try {
    const reply = await requestSpecDraft({
      projectId: input.projectId,
      issueId: input.issueId,
      requirementId: input.requirementId,
      kind: "ued",
    });
    if (reply.available) {
      return {
        bundle: buildUedDraftFromAi({
          requirementId: input.requirementId,
          requirementTitle: input.requirementTitle,
          projectName: input.projectName,
          catalog: input.catalog ?? null,
          prd: input.prd,
          body: reply.body,
          citations: reply.citations,
        }),
        source: "ai",
      };
    }
    return { bundle: template(), source: "template", fallbackReason: reply.reason };
  } catch (error) {
    return { bundle: template(), source: "template", fallbackReason: draftErrorText(error) };
  }
}

export type WorkshopAssistantReply =
  | {
      available: true;
      reply: string;
      grounded?: boolean;
      citations?: DocumentCitation[];
      materialUsage?: MaterialUsage;
    }
  | { available: false; reason: string };

/** Validates a workshop/architecture/research-deliverable assistant reply. */
export function parseWorkshopReply(raw: unknown): WorkshopAssistantReply {
  if (typeof raw !== "object" || raw === null) {
    return { available: false, reason: "助手返回的内容无法识别" };
  }
  const record = raw as Record<string, unknown>;
  if (record.available !== true) {
    const reason = typeof record.reason === "string" ? record.reason.trim() : "";
    return { available: false, reason: reason || "助手返回的内容无法识别" };
  }
  const reply = typeof record.reply === "string" ? record.reply.trim() : "";
  if (!reply) return { available: false, reason: "助手返回的内容无法识别" };
  const result: Extract<WorkshopAssistantReply, { available: true }> = {
    available: true,
    reply,
  };
  if (typeof record.grounded === "boolean") result.grounded = record.grounded;
  const citations = parseDocumentCitations(record.citations);
  if (citations.length > 0) result.citations = citations;
  const materialUsage = parseMaterialUsage(record.materialUsage);
  if (materialUsage) result.materialUsage = materialUsage;
  return result;
}

export function normalizeMaterialIdList(ids?: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of ids ?? []) {
    const id = raw.trim().toUpperCase();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/** Asks the project-scoped workshop assistant to draft or revise a workshop doc. */
export async function askWorkshopAssistant(input: {
  projectId: string;
  message: string;
  materialIds?: readonly string[];
  agentId?: string;
  signal?: AbortSignal;
}): Promise<WorkshopAssistantReply> {
  const materialIds = normalizeMaterialIdList(input.materialIds);
  const body: Record<string, unknown> = {
    projectId: input.projectId,
    stageId: WORKSHOP_STAGE_ID,
    message: input.message.trim(),
  };
  if (materialIds.length > 0) body.materialIds = materialIds;
  if (input.agentId) body.agentId = input.agentId;
  const raw = await requestWorkbenchEndpoint(
    "/api/workbench/assistant",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
    input.signal ? { signal: input.signal } : undefined,
  );
  return parseWorkshopReply(raw);
}

/** Asks the project-scoped 4A architecture assistant to draft/update a baseline. */
export async function askArchitectureAssistant(input: {
  projectId: string;
  message: string;
  agentId?: string;
}): Promise<AssistantReply> {
  const raw = await requestWorkbenchEndpoint("/api/workbench/assistant", {
    method: "POST",
    body: JSON.stringify({
      projectId: input.projectId,
      stageId: ARCHITECTURE_STAGE_ID,
      message: input.message.trim(),
      ...(input.agentId ? { agentId: input.agentId } : {}),
    }),
  });
  return parseAssistantReply(raw);
}

/** Asks the requirement-scoped analysis assistant with the requirement + package context. */
export async function askAnalysisAssistant(input: {
  issueId: string;
  projectId: string;
  message: string;
  materialIds?: readonly string[];
  agentId?: string;
  signal?: AbortSignal;
}): Promise<AnalysisAssistantReply> {
  const materialIds = normalizeMaterialIdList(input.materialIds);
  const body: Record<string, unknown> = {
    issueId: input.issueId,
    projectId: input.projectId,
    stageId: ANALYSIS_STAGE_ID,
    message: input.message.trim(),
  };
  if (materialIds.length > 0) body.materialIds = materialIds;
  if (input.agentId) body.agentId = input.agentId;
  const raw = await requestWorkbenchEndpoint(
    "/api/workbench/assistant",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
    input.signal ? { signal: input.signal } : undefined,
  );
  return parseAnalysisAssistantReply(raw);
}

export interface RequirementGateChoice {
  itemId: string;
  optionId: string;
}

export interface RequirementGateRequest {
  issueId: string;
  gateId: string;
  note?: string;
  architectureChanged?: boolean;
  choices?: RequirementGateChoice[];
}

export interface RecordedGateDocument {
  kind: string;
  docId: string;
  title: string;
  revision: number;
}

export interface RequirementGateDecision {
  itemId: string;
  question: string;
  optionId: string;
  label: string;
}

export interface RequirementGateResult {
  issueId: string;
  gateId: string;
  gateTitle: string;
  approvedGates: string[];
  recordedDocuments: RecordedGateDocument[];
  decisions: RequirementGateDecision[];
  comment: string;
}

export interface GateDecisionRequest {
  issueId: string;
  gateId: string;
  itemId: string;
  optionId: string;
}

export interface GateDecisionResult {
  issueId: string;
  gateId: string;
  itemId: string;
  optionId: string;
  optionLabel: string;
  question: string;
  commentId: string;
  comment: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseGateResult(raw: unknown): RequirementGateResult {
  const record = asRecord(raw);
  if (!record) throw new Error("门禁返回内容无法识别");
  const recorded = Array.isArray(record.recordedDocuments)
    ? record.recordedDocuments.flatMap((entry) => {
        const item = asRecord(entry);
        if (!item) return [];
        const docId = typeof item.docId === "string" ? item.docId : "";
        if (!docId) return [];
        return [
          {
            kind: typeof item.kind === "string" ? item.kind : "",
            docId,
            title: typeof item.title === "string" ? item.title : "",
            revision: typeof item.revision === "number" ? item.revision : 0,
          },
        ];
      })
    : [];
  const decisions = Array.isArray(record.decisions)
    ? record.decisions.flatMap((entry) => {
        const item = asRecord(entry);
        if (!item) return [];
        const itemId = typeof item.itemId === "string" ? item.itemId : "";
        if (!itemId) return [];
        return [
          {
            itemId,
            question: typeof item.question === "string" ? item.question : "",
            optionId: typeof item.optionId === "string" ? item.optionId : "",
            label: typeof item.label === "string" ? item.label : "",
          },
        ];
      })
    : [];
  return {
    issueId: typeof record.issueId === "string" ? record.issueId : "",
    gateId: typeof record.gateId === "string" ? record.gateId : "",
    gateTitle: typeof record.gateTitle === "string" ? record.gateTitle : "",
    approvedGates: Array.isArray(record.approvedGates)
      ? record.approvedGates.filter((entry): entry is string => typeof entry === "string")
      : [],
    recordedDocuments: recorded,
    decisions,
    comment: typeof record.comment === "string" ? record.comment : "",
  };
}

/** Reads the structured `problems` a blocked gate decision returns (HTTP 409). */
export function gateProblemsFromError(error: unknown): string[] {
  const described = describeDocsActionError(error).problems;
  if (described.length > 0) return described;
  const body = asRecord((error as { body?: unknown } | null)?.body);
  const problems = body?.problems;
  if (Array.isArray(problems)) {
    return problems.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "");
  }
  const message = error instanceof Error ? error.message : "";
  return message ? [message] : [];
}

export async function submitRequirementGate(
  input: RequirementGateRequest,
): Promise<RequirementGateResult> {
  const choices = input.choices?.filter(
    (choice) => choice.itemId.trim() !== "" && choice.optionId.trim() !== "",
  );
  const raw = await api.request("/api/requirements/gate", {
    method: "POST",
    body: JSON.stringify({
      issueId: input.issueId,
      gateId: input.gateId,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      ...(input.architectureChanged ? { architectureChanged: true } : {}),
      ...(choices && choices.length > 0 ? { choices } : {}),
    }),
  });
  return parseGateResult(raw);
}

/** Saves one human option choice for a precheck confirm item (server is the source of truth). */
export async function submitGateDecision(
  input: GateDecisionRequest,
): Promise<GateDecisionResult> {
  const raw = await api.request("/api/requirements/gate-decision", {
    method: "POST",
    body: JSON.stringify({
      issueId: input.issueId,
      gateId: input.gateId,
      itemId: input.itemId,
      optionId: input.optionId,
    }),
  });
  const record = asRecord(raw) ?? {};
  const str = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    issueId: str(record.issueId),
    gateId: str(record.gateId),
    itemId: str(record.itemId),
    optionId: str(record.optionId),
    optionLabel: str(record.optionLabel),
    question: str(record.question),
    commentId: str(record.commentId),
    comment: str(record.comment),
  };
}

/** Batch-creates the confirmed L1 child issues of an L0 requirement (idempotent by title). */
export async function createSplitChildren(input: {
  issueId: string;
  children: readonly SplitDraftChild[];
  enterGate2?: boolean;
}): Promise<SplitChildrenCreateResult> {
  const raw = await api.request("/api/requirements/split-children", {
    method: "POST",
    body: JSON.stringify({
      issueId: input.issueId,
      children: splitDraftPayload(input.children),
      enterGate2: input.enterGate2 === true,
    }),
  });
  const parsed = parseSplitChildrenResult(raw);
  if (!parsed) throw new Error("拆分创建返回内容无法识别");
  return parsed;
}
