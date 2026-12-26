"use client";

import { ListTodo, MessageSquare, Plus } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { setMyWorkSegment } from "@multica/core/issue-views/my-work-segment-store";
import { AppLink } from "../../navigation";
import { useStartChatWithDraft } from "../../chat/use-start-chat-with-draft";
import { useT } from "../../i18n";
import { CollectionPageState } from "../../layout/collection-page";
import { useMyWorkView } from "../surface/my-work-view-context";
import { useMyWorkSegmentCounts } from "../../issue-views/components/my-work-segment-bar";
import type { IssueSurfaceController } from "../surface/use-issue-surface-controller";

/**
 * The issues page empty state. A My work segment that is empty while other
 * segments still hold issues says why and offers a way back; everything else
 * falls through to the page's usual "no issues yet" state.
 */
export function IssuesPageEmptyState({
  controller,
  canCreate,
}: {
  controller: IssueSurfaceController;
  canCreate: boolean;
}) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const startChat = useStartChatWithDraft();
  const myWork = useMyWorkView();
  const counts = useMyWorkSegmentCounts(wsId, controller.tableQuerySpec, controller.visibleStatuses);

  const segmentCount = counts[myWork.segment];
  const allCount = counts.all ?? 0;
  const segmentEmptyWithOthers =
    myWork.active && myWork.segment !== "all" && segmentCount === 0 && allCount > 0;

  if (segmentEmptyWithOthers) {
    const segmentLabel =
      myWork.segment === "assigned"
        ? t(($) => $.views.my_work_segment_assigned)
        : myWork.segment === "created"
          ? t(($) => $.views.my_work_segment_created)
          : myWork.segment === "my_agents"
            ? t(($) => $.views.my_work_segment_my_agents)
            : t(($) => $.views.my_work_segment_subscribed);
    return (
      <CollectionPageState
        icon={ListTodo}
        title={t(($) => $.views.my_work_empty_segment_title)}
        description={t(($) => $.views.my_work_empty_segment_description, {
          segment: segmentLabel,
          count: allCount,
        })}
        actions={
          <>
            <Button size="sm" onClick={() => setMyWorkSegment(wsId, "all")}>
              {t(($) => $.views.my_work_empty_show_all)}
            </Button>
            <Button variant="outline" size="sm" render={<AppLink href={paths.issues()} />}>
              {t(($) => $.views.view_all_issues)}
            </Button>
          </>
        }
      />
    );
  }

  return (
    <CollectionPageState
      icon={ListTodo}
      title={t(($) => $.page.empty_title)}
      description={t(($) => $.page.empty_description)}
      actions={
        canCreate && <>
          <Button size="sm" onClick={() => controller.openCreateIssue()}>
            <Plus aria-hidden="true" />
            {t(($) => $.views.new_issue)}
          </Button>
          {startChat ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => startChat(t(($) => $.page.break_down_prompt))}
            >
              <MessageSquare aria-hidden="true" />
              {t(($) => $.page.break_down_with_chat)}
            </Button>
          ) : null}
        </>
      }
    />
  );
}
