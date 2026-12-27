import type { QueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { experienceFeedbackDetailOptions } from "@multica/core/experience-feedback/queries";
import { isProjectArchived, projectListOptions } from "@multica/core/projects";
import type { Issue, Project } from "@multica/core/types";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { useModalStore } from "@multica/core/modals";
import {
  rememberedFeedbackHandoverProject,
  useFeedbackHandoverStore,
} from "@multica/core/experience-feedback/handover-store";
import { toast } from "sonner";
import { experienceFeedbackTypeDocumentLabel, type FeedbackT } from "./feedback-labels";

type HandoverProject = Pick<Project, "id">;

/**
 * The project the create-issue modal preselects: the one this person last
 * handed this type of feedback over to, if it is still available. Nothing is
 * inferred from project names.
 */
export function feedbackHandoverProject<P extends HandoverProject>(
  projects: P[],
  rememberedProjectId: string | null,
): P | undefined {
  if (!rememberedProjectId) return undefined;
  return projects.find((p) => p.id === rememberedProjectId);
}

/** Same field order as「新建反馈」: 类型 → 场景 → 标题 → 说明 */
export function buildFeedbackHandoverDescription(
  t: FeedbackT,
  {
    typeKey,
    sceneLine,
    title,
    body,
  }: {
    typeKey: string;
    sceneLine: string;
    title: string;
    body: string;
  },
): string {
  const typeLabel = experienceFeedbackTypeDocumentLabel(t, typeKey);
  const bodyBlock = body.trim() || t(($) => $.feedback_ui.handover.empty_body);

  return [
    t(($) => $.feedback_ui.handover.type, { value: typeLabel }),
    "",
    t(($) => $.feedback_ui.handover.scene, { value: sceneLine }),
    "",
    t(($) => $.feedback_ui.handover.title, { value: title.trim() }),
    "",
    t(($) => $.feedback_ui.handover.body),
    bodyBlock,
  ].join("\n");
}

export async function openExperienceFeedbackHandover(opts: {
  queryClient: QueryClient;
  workspaceId: string;
  row: ExperienceFeedbackListItem;
  sceneLine: string;
  onLinked?: () => void | Promise<void>;
  t: FeedbackT;
}): Promise<void> {
  const { queryClient, workspaceId, row, sceneLine, onLinked, t } = opts;
  // Both reads go through the query cache, which realtime events keep
  // fresh, so a handover usually needs no request at all.
  const [detail, projectList] = await Promise.all([
    queryClient.fetchQuery(experienceFeedbackDetailOptions(workspaceId, row.display_id)),
    queryClient.fetchQuery(projectListOptions(workspaceId)),
  ]);
  if (!detail) return;

  const projects = projectList.projects.filter((p) => !isProjectArchived(p));
  const typeKey = detail.type_key;
  const project = feedbackHandoverProject(projects, rememberedFeedbackHandoverProject(workspaceId, typeKey));

  const displayId = row.display_id;

  useModalStore.getState().open("create-issue", {
    isolated_draft: true,
    initial_title: detail.title,
    initial_description: buildFeedbackHandoverDescription(t, {
      typeKey: detail.type_key,
      sceneLine,
      title: detail.title,
      body: detail.body,
    }),
    project_id: project?.id ?? null,
    // Carried into the agent quick-create request so the created issue links
    // back to this feedback even when the agent (not the modal) creates it.
    feedback_ref: displayId,
    on_created: async (issue: Issue) => {
      // Remember where this type of feedback went, so the next handover
      // starts there.
      useFeedbackHandoverStore.getState().remember(workspaceId, typeKey, issue.project_id ?? null);
      try {
        await api.transitionExperienceFeedback(workspaceId, displayId, {
          action: "link_issue",
          issue_id: issue.id,
        });
        await onLinked?.();
        toast.success(t(($) => $.feedback_ui.toast.handover_linked));
      } catch {
        toast.error(t(($) => $.feedback_ui.toast.handover_link_failed));
      }
    },
  });
}