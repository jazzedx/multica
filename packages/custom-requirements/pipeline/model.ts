import { workflowMiddleKeys } from "@multica/core/issue-workflows";
import { isProjectArchived } from "@multica/core/projects";
import type { DocFolder, DocTree, IssuePriority, IssueWorkflow } from "@multica/core/types";
import {
  POOL_FOLDER_TITLE,
  PRD_FOLDER_TITLE,
  RESEARCH_FOLDER_TITLE,
  type DocRef,
  type RequirementSource,
} from "../model";

/**
 * What the start page needs to create one requirement: the research brief the
 * first station reads, and the issue that carries it. The flow itself is not
 * described here — it is read from the workspace's workflow config, and the
 * workbench reads it from there.
 */

export interface PipelineDraft {
  title: string;
  targetUsers: string;
  scenario: string;
  source: RequirementSource;
  priority: IssuePriority;
  targetVersion: string;
  /** What the human already has: interview notes, links, data. */
  materials: string;
}

function issueMention(identifier: string): string {
  return `[${identifier}](mention://issue/${identifier})`;
}

function docMention(doc: DocRef): string {
  return `[${doc.title}](mention://doc/${doc.id})`;
}

/** The research brief: what the human knows, and what the first station must answer. */
export function briefDocContent(draft: PipelineDraft, issueIdentifier: string | null): string {
  const lines = [
    `# ${draft.title} 调研简报`,
    "",
    `- 需求项：${issueIdentifier ? issueMention(issueIdentifier) : "待创建"}`,
    `- 目标用户：${draft.targetUsers.trim() || "待补充"}`,
    `- 场景：${draft.scenario.trim() || "待补充"}`,
    `- 来源：${draft.source}`,
    `- 目标版本：${draft.targetVersion.trim() || "待定"}`,
    "",
    "## 人工材料",
    "",
    draft.materials.trim() || "（暂无，Researcher 需联网检索补齐）",
    "",
    "## 调研问题",
    "",
    "1. 目标用户在当前场景下的真实痛点是什么？",
    "2. 现有方案为什么不够用？有哪些替代做法？",
    "3. 有哪些约束（合规、性能、依赖）会限制方案？",
    "",
    "## 期望产出",
    "",
    `- 在「${POOL_FOLDER_TITLE} / ${RESEARCH_FOLDER_TITLE}」目录下产出《${draft.title} 原始调研》Doc`,
    "- 每条外部结论附来源链接与可信度（高 / 中 / 低）",
    "",
  ];
  return lines.join("\n");
}

/** The requirement issue body: the brief it starts from and the inputs a person gave. */
export function pipelineIssueDescription(draft: PipelineDraft, brief: DocRef): string {
  const lines = [
    `调研简报：${docMention(brief)}`,
    `目标用户：${draft.targetUsers.trim() || "待补充"}`,
    `场景：${draft.scenario.trim() || "待补充"}`,
    `来源：${draft.source}`,
  ];
  if (draft.targetVersion.trim()) lines.push(`目标版本：${draft.targetVersion.trim()}`);
  if (draft.materials.trim()) lines.push(`人工材料：${draft.materials.trim()}`);
  lines.push("");
  return lines.join("\n");
}

export interface PipelineFolders {
  pool?: DocFolder;
  research?: DocFolder;
  prd?: DocFolder;
}

/** The seeded 需求池 folders; empty when the workspace was never seeded. */
export function resolvePipelineFolders(tree: DocTree | undefined): PipelineFolders {
  const pool = tree?.folders.find(
    (folder) => folder.title === POOL_FOLDER_TITLE && !folder.parentId,
  );
  if (!pool) return {};
  const child = (title: string) =>
    tree?.folders.find((folder) => folder.title === title && folder.parentId === pool.id);
  return { pool, research: child(RESEARCH_FOLDER_TITLE), prd: child(PRD_FOLDER_TITLE) };
}

/** The project row the start page matches against a workflow. */
export interface StationProjectRow {
  id: string;
  workflow_id?: string | null;
  archived_at?: string | null;
}

export interface StationTarget {
  workflowId: string;
  projectId: string;
  /** The workflow's first column: where a new requirement enters the pipeline. */
  initialStatus: string;
}

/**
 * Where a new requirement enters the workspace's pipeline, read from the
 * workflow config: the first non-default workflow with a live project bound
 * to it, using the workflow's first column as the issue's starting status.
 * Null when the workspace has no such workflow and project, or when the
 * workflow has no column to start in — an issue outside a project bound to
 * the workflow cannot use its columns at all, so the page says so instead of
 * creating an issue the flow can never reach.
 */
export function stationTarget(
  workflows: readonly IssueWorkflow[],
  projects: readonly StationProjectRow[],
): StationTarget | null {
  for (const workflow of workflows) {
    if (workflow.is_default) continue;
    const project = projects.find(
      (candidate) => !isProjectArchived(candidate) && candidate.workflow_id === workflow.id,
    );
    if (!project) continue;
    const initialStatus = workflowMiddleKeys(workflow)[0];
    if (!initialStatus) continue;
    return { workflowId: workflow.id, projectId: project.id, initialStatus };
  }
  return null;
}
