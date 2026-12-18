import { api } from "@multica/core/api";
import { parseAssistantReply, type AssistantReply } from "../../collab/assistant";
import {
  parseConfirmationSheetResult,
  parseGapQuestionsReply,
  parseKnowledgeBase,
  parseKnowledgeBaseChanges,
  parseKnowledgeDraftReply,
  type ConfirmationSheetResult,
  type GapQuestionsReply,
  type KnowledgeBaseChanges,
  type KnowledgeDraftReply,
  type KnowledgeEntryAction,
  type KnowledgeEntryDraft,
  type ProjectKnowledgeBase,
} from "./model";

/**
 * The project knowledge-base REST endpoints, the server-owned knowledge entry
 * write endpoint and the project-scoped research assistant call. Responses are
 * validated before the UI consumes them.
 */

const KNOWLEDGE_BASE_PATH = (projectId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/knowledge-base`;

export async function fetchProjectKnowledgeBase(projectId: string): Promise<ProjectKnowledgeBase> {
  const raw = await api.request(KNOWLEDGE_BASE_PATH(projectId));
  const catalog = parseKnowledgeBase(raw);
  if (!catalog) throw new Error("项目知识库返回内容无法识别");
  return catalog;
}

export async function ensureProjectKnowledgeBase(projectId: string): Promise<ProjectKnowledgeBase> {
  const raw = await api.request(KNOWLEDGE_BASE_PATH(projectId), { method: "POST" });
  const catalog = parseKnowledgeBase(raw);
  if (!catalog) throw new Error("项目知识库初始化返回内容无法识别");
  return catalog;
}

export async function fetchKnowledgeBaseChanges(projectId: string): Promise<KnowledgeBaseChanges> {
  const raw = await api.request(`${KNOWLEDGE_BASE_PATH(projectId)}/changes`);
  const changes = parseKnowledgeBaseChanges(raw);
  if (!changes) throw new Error("项目知识库变更记录无法识别");
  return changes;
}

export const RESEARCH_ASSISTANT_ENDPOINT = "/api/workbench/assistant";
export const KNOWLEDGE_DRAFTS_ENDPOINT = "/api/workbench/knowledge-drafts";
export const KNOWLEDGE_ENTRIES_ENDPOINT = "/api/workbench/knowledge-entries";

export interface KnowledgeEntryWritePayload {
  projectId: string;
  categoryKey: string;
  docId?: string;
  baseRevision: number;
  action?: KnowledgeEntryAction;
  entry?: KnowledgeEntryDraft;
  entries?: readonly KnowledgeEntryDraft[];
  entryId?: string;
  decision?: string;
  message?: string;
}

export async function writeKnowledgeEntry(payload: KnowledgeEntryWritePayload): Promise<void> {
  await api.request(KNOWLEDGE_ENTRIES_ENDPOINT, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function requestConfirmationSheet(
  projectId: string,
  lockedOnly: boolean,
): Promise<ConfirmationSheetResult> {
  const raw = await api.request(`${KNOWLEDGE_BASE_PATH(projectId)}/confirmation-sheets`, {
    method: "POST",
    body: JSON.stringify({ lockedOnly }),
  });
  const result = parseConfirmationSheetResult(raw);
  if (!result) throw new Error("调研确认单返回内容无法识别");
  return result;
}

export type ResearchAssistantZone = "research.materials" | "research.knowledge" | "research.global";

export function parseResearchAssistantReply(raw: unknown): AssistantReply {
  return parseAssistantReply(raw);
}

export async function askResearchAssistant(input: {
  projectId: string;
  zone: ResearchAssistantZone;
  message: string;
}): Promise<AssistantReply> {
  const raw = await api.request(RESEARCH_ASSISTANT_ENDPOINT, {
    method: "POST",
    body: JSON.stringify({
      projectId: input.projectId,
      stageId: input.zone,
      message: input.message,
    }),
  });
  return parseResearchAssistantReply(raw);
}

export async function extractKnowledgeDrafts(input: {
  projectId: string;
  materialIds: readonly string[];
}): Promise<KnowledgeDraftReply> {
  const materialIds = input.materialIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  if (materialIds.length === 0) throw new Error("至少选择一份可整理的素材");
  const body =
    materialIds.length === 1
      ? { projectId: input.projectId, materialId: materialIds[0] }
      : { projectId: input.projectId, materialIds };
  const raw = await api.request(KNOWLEDGE_DRAFTS_ENDPOINT, {
    method: "POST",
    body: JSON.stringify(body),
  });
  const reply = parseKnowledgeDraftReply(raw);
  if (!reply) throw new Error("知识草稿返回内容无法识别");
  return reply;
}

export async function generateGapQuestions(input: {
  projectId: string;
}): Promise<GapQuestionsReply> {
  const raw = await api.request(RESEARCH_ASSISTANT_ENDPOINT, {
    method: "POST",
    body: JSON.stringify({
      projectId: input.projectId,
      intent: "gap_questions",
    }),
  });
  const reply = parseGapQuestionsReply(raw);
  if (!reply) throw new Error("待追问问题返回内容无法识别");
  return reply;
}
