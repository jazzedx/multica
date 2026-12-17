import { api } from "@multica/core/api";
import { parseAssistantReply, type AssistantReply } from "../../collab/assistant";
import {
  parseKnowledgeBase,
  parseKnowledgeDraftReply,
  type KnowledgeDraftReply,
  type ProjectKnowledgeBase,
} from "./model";

/**
 * The project knowledge-base REST endpoints and the project-scoped research
 * assistant call. Responses are validated by `parseKnowledgeBase` /
 * `parseAssistantReply` before the UI consumes them.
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

export const RESEARCH_ASSISTANT_ENDPOINT = "/api/workbench/assistant";
export const KNOWLEDGE_DRAFTS_ENDPOINT = "/api/workbench/knowledge-drafts";

export type ResearchAssistantZone = "research.materials" | "research.knowledge";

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
  materialId: string;
}): Promise<KnowledgeDraftReply> {
  const raw = await api.request(KNOWLEDGE_DRAFTS_ENDPOINT, {
    method: "POST",
    body: JSON.stringify({
      projectId: input.projectId,
      materialId: input.materialId,
    }),
  });
  const reply = parseKnowledgeDraftReply(raw);
  if (!reply) throw new Error("知识草稿返回内容无法识别");
  return reply;
}
