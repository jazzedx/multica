import { api } from "@multica/core/api";
import { requestWorkbenchEndpoint } from "../../workbench-async";
import {
  parseConfirmationSheetResult,
  parseGapQuestionsReply,
  parseKnowledgeBase,
  parseKnowledgeBaseChanges,
  parseKnowledgeDraftReply,
  parseProjectImportReply,
  parseProjectResourcesResponse,
  parseResearchAssistantReply,
  parseAttachmentTextResult,
  parseWorkbenchAssistantReply,
  type ConfirmationSheetResult,
  type GapQuestionsReply,
  type KnowledgeBaseChanges,
  type KnowledgeDraftReply,
  type KnowledgeEntryAction,
  type KnowledgeEntryDraft,
  type ProjectImportReply,
  type ProjectKnowledgeBase,
  type ProjectResourceSummary,
  type ResearchAssistantReply,
  type WorkbenchAssistantIntent,
  type WorkbenchAssistantReply,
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

/**
 * Extracts plain text from a server-parsed document attachment
 * (.docx/.xlsx/.pptx/.pdf) so delivered materials can fill 可检索文本
 * automatically.
 */
export async function fetchAttachmentExtractedText(
  attachmentId: string,
  workspaceId: string,
  signal?: AbortSignal,
): Promise<string> {
  const raw = await api.request(`/api/attachments/${encodeURIComponent(attachmentId)}/text`, {
    headers: { "X-Workspace-Slug": "", "X-Workspace-ID": workspaceId },
    ...(signal ? { signal } : {}),
  });
  const parsed = parseAttachmentTextResult(raw);
  if (!parsed) throw new Error("附件正文提取返回内容无法识别");
  return parsed.text;
}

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
  decisionCode?: "adopt_new" | "keep_existing" | "merge_branch" | "defer_customer";
  confirmOverwrite?: boolean;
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

export interface WorkbenchAssistantRequestContext {
  scope: "selection" | "preview" | "global";
  materialIds?: readonly string[];
  previewMaterialId?: string;
  entryId?: string;
}

export { parseResearchAssistantReply };

export async function askResearchAssistant(input: {
  projectId: string;
  zone: ResearchAssistantZone;
  message: string;
  agentId?: string;
  signal?: AbortSignal;
}): Promise<ResearchAssistantReply> {
  const raw = await requestWorkbenchEndpoint(
    RESEARCH_ASSISTANT_ENDPOINT,
    {
      method: "POST",
      body: JSON.stringify({
        projectId: input.projectId,
        stageId: input.zone,
        message: input.message,
        ...(input.agentId ? { agentId: input.agentId } : {}),
      }),
    },
    { signal: input.signal },
  );
  return parseResearchAssistantReply(raw);
}

/** Asks the project-scoped research deliverable assistant (调研成稿 / 会议纪要) to draft or revise. */
export async function askResearchDeliverableAssistant(input: {
  projectId: string;
  stageId: string;
  message: string;
  materialIds?: readonly string[];
  agentId?: string;
}): Promise<ResearchAssistantReply> {
  const materialIds = (input.materialIds ?? []).map((id) => id.trim()).filter(Boolean);
  const raw = await requestWorkbenchEndpoint(RESEARCH_ASSISTANT_ENDPOINT, {
    method: "POST",
    body: JSON.stringify({
      projectId: input.projectId,
      stageId: input.stageId,
      message: input.message.trim(),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      context:
        materialIds.length > 0
          ? { scope: "selection", materialIds }
          : { scope: "global" },
    }),
  });
  return parseResearchAssistantReply(raw);
}

export async function askWorkbenchAssistant(input: {
  projectId: string;
  intent?: WorkbenchAssistantIntent | "auto";
  message?: string;
  context?: WorkbenchAssistantRequestContext;
  agentId?: string;
  signal?: AbortSignal;
}): Promise<WorkbenchAssistantReply> {
  const body: Record<string, unknown> = {
    projectId: input.projectId,
    intent: input.intent ?? "auto",
  };
  if (input.message !== undefined) body.message = input.message;
  if (input.agentId) body.agentId = input.agentId;
  if (input.context) {
    const context: Record<string, unknown> = { scope: input.context.scope };
    if (input.context.materialIds && input.context.materialIds.length > 0) {
      context.materialIds = [...input.context.materialIds];
    }
    if (input.context.previewMaterialId) context.previewMaterialId = input.context.previewMaterialId;
    if (input.context.entryId) context.entryId = input.context.entryId;
    body.context = context;
  }
  const raw = await requestWorkbenchEndpoint(
    RESEARCH_ASSISTANT_ENDPOINT,
    { method: "POST", body: JSON.stringify(body) },
    { signal: input.signal },
  );
  return parseWorkbenchAssistantReply(raw);
}

export async function extractKnowledgeDrafts(input: {
  projectId: string;
  materialIds: readonly string[];
  agentId?: string;
  signal?: AbortSignal;
}): Promise<KnowledgeDraftReply> {
  const materialIds = input.materialIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  if (materialIds.length === 0) throw new Error("至少选择一份可整理的素材");
  const body: Record<string, unknown> =
    materialIds.length === 1
      ? { projectId: input.projectId, materialId: materialIds[0] }
      : { projectId: input.projectId, materialIds };
  if (input.agentId) body.agentId = input.agentId;
  const raw = await requestWorkbenchEndpoint(
    KNOWLEDGE_DRAFTS_ENDPOINT,
    { method: "POST", body: JSON.stringify(body) },
    { signal: input.signal },
  );
  const reply = parseKnowledgeDraftReply(raw);
  if (!reply) throw new Error("知识草稿返回内容无法识别");
  return reply;
}

export async function generateGapQuestions(input: {
  projectId: string;
  materialIds?: readonly string[];
  agentId?: string;
  signal?: AbortSignal;
}): Promise<GapQuestionsReply> {
  const body: Record<string, unknown> = {
    projectId: input.projectId,
    intent: "gap_questions",
  };
  if (input.agentId) body.agentId = input.agentId;
  const materialIds = (input.materialIds ?? []).map((id) => id.trim()).filter(Boolean);
  if (materialIds.length > 0) body.materialIds = materialIds;
  const raw = await requestWorkbenchEndpoint(
    RESEARCH_ASSISTANT_ENDPOINT,
    { method: "POST", body: JSON.stringify(body) },
    { signal: input.signal },
  );
  const reply = parseGapQuestionsReply(raw);
  if (!reply) throw new Error("待追问问题返回内容无法识别");
  return reply;
}

/** Asks the assistant to read the project's Git repository / local directory and propose importable materials. */
export async function importProjectResources(input: {
  projectId: string;
  message?: string;
  agentId?: string;
  signal?: AbortSignal;
}): Promise<ProjectImportReply> {
  const body: Record<string, unknown> = {
    projectId: input.projectId,
    intent: "import_resources",
  };
  const message = input.message?.trim();
  if (message) body.message = message;
  if (input.agentId) body.agentId = input.agentId;
  const raw = await requestWorkbenchEndpoint(
    RESEARCH_ASSISTANT_ENDPOINT,
    { method: "POST", body: JSON.stringify(body) },
    { signal: input.signal },
  );
  return parseProjectImportReply(raw);
}

export async function fetchProjectResources(projectId: string): Promise<ProjectResourceSummary[]> {
  const raw = await api.request(`/api/projects/${encodeURIComponent(projectId)}/resources`);
  const resources = parseProjectResourcesResponse(raw);
  if (!resources) throw new Error("项目资源返回内容无法识别");
  return resources;
}
