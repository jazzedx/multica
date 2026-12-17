import { api } from "@multica/core/api";
import type { Issue, Project } from "@multica/core/types";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { useModalStore } from "@multica/core/modals";
import { toast } from "sonner";
import { experienceFeedbackTypeDocumentLabel } from "./feedback-labels";

/** Default handover target when a workspace project matches this name. */
export const FEEDBACK_HANDOVER_PROJECT_NAME = "Vertex Multica体验反馈收集";

type HandoverProject = Pick<Project, "id" | "title" | "visibility" | "status">;

export function feedbackHandoverProject(projects: HandoverProject[], type: string) {
  if (type === "problem" || type === "optimization") {
    const fast = projects.filter((p) =>
      p.title === "Multica 快速修复" && p.visibility === "workspace" && p.status === "in_progress",
    );
    if (fast.length === 1) return fast[0];
  }
  return projects.find((p) => p.title === FEEDBACK_HANDOVER_PROJECT_NAME) ??
    projects.find((p) => p.title.includes("体验反馈收集"));
}

/** Same field order as「新建反馈」: 类型 → 场景 → 标题 → 说明 */
export function buildFeedbackHandoverDescription({
  typeKey,
  sceneLine,
  title,
  body,
}: {
  typeKey: string;
  sceneLine: string;
  title: string;
  body: string;
}): string {
  const typeLabel = experienceFeedbackTypeDocumentLabel(typeKey);
  const bodyBlock = body.trim() || "（无）";

  return [
    `【反馈类型】${typeLabel}`,
    "",
    `【反馈场景】${sceneLine}`,
    "",
    `【反馈标题】${title.trim()}`,
    "",
    "【反馈说明】",
    bodyBlock,
  ].join("\n");
}

export async function openExperienceFeedbackHandover(opts: {
  workspaceId: string;
  row: ExperienceFeedbackListItem;
  sceneLine: string;
  onLinked?: () => void | Promise<void>;
}): Promise<void> {
  const { workspaceId, row, sceneLine, onLinked } = opts;
  const detail = await api.getExperienceFeedbackDetail(workspaceId, row.display_id);
  if (!detail) return;

  const { projects } = await api.listProjects({ include_archived: false });
  const project = feedbackHandoverProject(projects, detail.type_key);

  const displayId = row.display_id;

  useModalStore.getState().open("create-issue", {
    isolated_draft: true,
    initial_title: detail.title,
    initial_description: buildFeedbackHandoverDescription({
      typeKey: detail.type_key,
      sceneLine,
      title: detail.title,
      body: detail.body,
    }),
    project_id: project?.id ?? null,
    on_created: async (issue: Issue) => {
      try {
        await api.transitionExperienceFeedback(workspaceId, displayId, {
          action: "link_issue",
          issue_id: issue.id,
        });
        await onLinked?.();
        toast.success("任务已创建并关联反馈");
      } catch {
        toast.error("任务已创建，但未能更新反馈流程，请稍后在详情中重试");
      }
    },
  });
}