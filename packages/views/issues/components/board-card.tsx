"use client";

import { useCallback, memo } from "react";
import { AppLink } from "../../navigation";
import { useSortable, defaultAnimateLayoutChanges } from "@dnd-kit/sortable";
import type { AnimateLayoutChanges } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Issue, Project, UpdateIssueRequest } from "@multica/core/types";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { useModalStore } from "@multica/core/modals";
import { ActorAvatar } from "../../common/actor-avatar";
import { CardControl } from "../../common/card-control";
import { useWorkspacePaths, issueRouteRef } from "@multica/core/paths";
import { useActorName } from "@multica/core/workspace/hooks";
import { useT, useTimeAgo } from "../../i18n";
import { AssigneePicker } from "./pickers";
import { useViewStore } from "@multica/core/issues/stores/view-store-context";
import { IssueActionsContextMenu } from "../actions";
import { runConfirmIntent } from "../actions/run-confirm-gate";
import { LabelChip, type LabelChipTone } from "../../labels/label-chip";
import { IssueAgentActivityIndicator } from "./issue-agent-activity-indicator";
import { CustomStatusChip, useIsCustomStatus } from "./custom-status-chip";
import { IssueBlockedMarker } from "./issue-blockers";
import { IssueDuplicateOfMarker } from "./issue-duplicates";
import { IssueParkedMarker } from "./issue-standby-banner";
import { useIssueSurfaceActionsOptional } from "../surface/actions-context";
import {
  PEEK_TARGET_ATTR,
  useIsIssuePeeked,
  useIssuePeekActions,
  useIssuePeekLinkProps,
} from "../surface/peek-context";
import { useIsIssueCursor } from "../surface/issue-cursor";
import type { ChildProgress } from "./list-row";

// Labels that carry an urgency signal keep a semantic tint on the card. Every
// other label is neutral so the label row stops competing with the title.
const SEMANTIC_LABEL_TONES: Record<string, LabelChipTone> = {
  "紧急": "destructive",
  urgent: "destructive",
  "阻塞": "destructive",
  blocked: "destructive",
};

function labelToneOf(name: string): LabelChipTone {
  return SEMANTIC_LABEL_TONES[name.trim().toLowerCase()] ?? "neutral";
}

// The board card is a three-layer read: title first, one metadata line, at
// most one label line. The identifier sits above the title as its own micro
// row so it stays copyable and never truncates; everything else the card used
// to carry (description preview, priority, dates, child progress, PRs, custom
// properties) lives in the issue detail / peek.
export const BoardCardContent = memo(function BoardCardContent({
  issue,
  editable = false,
  project,
}: {
  issue: Issue;
  editable?: boolean;
  /** Kept so board callers stay unchanged; the condensed card no longer draws it. */
  childProgress?: ChildProgress;
  project?: Project;
}) {
  const { t } = useT("issues");
  const timeAgo = useTimeAgo();
  const storeProperties = useViewStore((s) => s.cardProperties);
  const viewMode = useViewStore((s) => s.viewMode);
  const grouping = useViewStore((s) => s.grouping);
  const swimlaneGrouping = useViewStore((s) => s.swimlaneGrouping);
  const cardGrouping =
    viewMode === "board"
      ? grouping
      : viewMode === "swimlane"
        ? swimlaneGrouping
        : null;
  const cardWsId = useWorkspaceId();
  const labels = issue.labels ?? [];

  const surfaceActions = useIssueSurfaceActionsOptional();
  const { entryOf } = useIssueStatuses(cardWsId);
  const openModal = useModalStore((s) => s.open);
  // Card pickers are single-issue writes like the right-click menu on this same
  // card, so handing the issue to an agent confirms first (MUL-6463).
  const handleUpdate = useCallback(
    (updates: Partial<UpdateIssueRequest>) => {
      const intent = runConfirmIntent(issue, updates, { entryOf });
      if (intent) {
        openModal("issue-run-confirm", intent);
        return;
      }
      surfaceActions?.updateIssue(issue.id, updates, {
        errorMessage: t(($) => $.card.update_failed),
      });
    },
    [issue, entryOf, openModal, surfaceActions, t],
  );
  const canEdit = editable && !!surfaceActions;

  const hasAssignee = !!issue.assignee_type && !!issue.assignee_id;
  const showAssigneeSection =
    storeProperties.assignee && cardGrouping !== "assignee" && hasAssignee;
  const showProject =
    storeProperties.project && cardGrouping !== "project" && !!project;
  const showLabels = storeProperties.labels && labels.length > 0;
  // Keeps the label row from rendering an empty flex container when the status
  // chip is the only thing in it and it decides to render nothing.
  const showCustomStatus = useIsCustomStatus(issue.status);

  const { getActorName } = useActorName();
  const assigneeName =
    hasAssignee && issue.assignee_type && issue.assignee_id
      ? getActorName(issue.assignee_type, issue.assignee_id)
      : null;

  // The parent row gives this container the leftover space; min-w-0 and
  // max-w-full make the nested picker trigger respect that limit.
  const assigneeContainerClass = assigneeName
    ? "flex min-w-0 max-w-full shrink-0 items-center"
    : "inline-flex shrink-0 items-center";

  const assigneeInner = hasAssignee ? (
    <span className="flex min-w-0 max-w-full items-center gap-1">
      <ActorAvatar
        actorType={issue.assignee_type!}
        actorId={issue.assignee_id!}
        size="xs"
        enableHoverCard
        profileLink={false}
        className="shrink-0"
      />
      {assigneeName && (
        <span className="min-w-0 max-w-16 truncate text-caption text-muted-foreground">{assigneeName}</span>
      )}
    </span>
  ) : (
    <span className="text-caption text-muted-foreground">{t(($) => $.pickers.assignee.trigger_unassigned)}</span>
  );

  const assigneeNode = showAssigneeSection ? (
    canEdit ? (
      <CardControl className={assigneeContainerClass}>
        <AssigneePicker
          assigneeType={issue.assignee_type}
          assigneeId={issue.assignee_id}
          onUpdate={handleUpdate}
          trigger={assigneeInner}
        />
      </CardControl>
    ) : (
      <span className={assigneeContainerClass}>{assigneeInner}</span>
    )
  ) : null;

  return (
    <div
      data-mc="board-card"
      data-status={issue.status}
      data-priority={issue.priority}
      data-assignee-type={issue.assignee_type ?? "none"}
      className="rounded-board-card border-[0.5px] border-board-card-border bg-board-card py-[var(--board-card-padding-y,var(--space-sm,0.75rem))] px-[var(--board-card-padding-x,0.625rem)] shadow-board-card transition-colors group-hover/card:border-foreground/15 group-hover/card:bg-board-card-hover group-data-[popup-open]/card:border-foreground/15 group-data-[popup-open]/card:bg-board-card-hover group-data-[peeked]/card:ring-2 group-data-[peeked]/card:ring-brand/50 group-data-[cursor]/card:border-foreground/15 group-data-[cursor]/card:bg-board-card-hover group-data-[cursor]/card:ring-1 group-data-[cursor]/card:ring-ring/60">
      {/* Row 1: identifier micro row (left), agent activity (right) */}
      <div className="flex min-w-0 items-center gap-1.5">
        <p
          data-slot="board-card-identifier"
          className="truncate text-caption tabular-nums text-muted-foreground transition-colors group-hover/card:text-foreground"
        >
          {issue.identifier}
        </p>
        <IssueBlockedMarker issue={issue} />
        <IssueParkedMarker issue={issue} />
        <IssueDuplicateOfMarker issue={issue} insideLink />
        <IssueAgentActivityIndicator issueId={issue.id} className="ml-auto" />
      </div>

      {/* Row 2: Title — the card's primary layer */}
      <p
        data-slot="board-card-title"
        className="mt-1 text-body font-medium leading-snug cjk:leading-normal line-clamp-2"
      >
        {issue.title}
      </p>

      {/* Row 3: one metadata line — assignee · project · updated */}
      <div
        data-slot="board-card-meta"
        className="mt-1.5 flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground"
      >
        {assigneeNode}
        {showAssigneeSection && showProject && (
          <span aria-hidden className="shrink-0 text-faint-foreground">·</span>
        )}
        {showProject && (
          <span className="min-w-0 flex-1 truncate" title={project!.title}>
            {project!.title}
          </span>
        )}
        <span className="ml-auto shrink-0 whitespace-nowrap">
          {t(($) => $.card.updated_ago, { time: timeAgo(issue.updated_at) })}
        </span>
      </div>

      {/* Row 4: at most one label line. The status chip renders only for a
          CUSTOM status — the column header already names the category.
          (MUL-6243) */}
      {(showCustomStatus || showLabels) && (
        <div
          data-slot="board-card-labels"
          className="mt-1.5 flex min-w-0 items-center gap-1.5 overflow-hidden"
        >
          <CustomStatusChip status={issue.status} />
          {showLabels && labels.slice(0, 2).map((label) => (
            <LabelChip
              key={label.id}
              label={label}
              tone={labelToneOf(label.name)}
              className="shrink-0"
            />
          ))}
          {showLabels && labels.length > 2 && (
            <span className="shrink-0 text-caption text-muted-foreground">
              +{labels.length - 2}
            </span>
          )}
        </div>
      )}
    </div>
  );
});

const animateLayoutChanges: AnimateLayoutChanges = (args) => {
  const { isSorting, wasDragging } = args;
  if (isSorting || wasDragging) return false;
  return defaultAnimateLayoutChanges(args);
};

export const DraggableBoardCard = memo(function DraggableBoardCard({
  issue,
  childProgress,
  project,
  disableSorting,
}: {
  issue: Issue;
  childProgress?: ChildProgress;
  project?: Project;
  disableSorting?: boolean;
}) {
  const p = useWorkspacePaths();
  const peek = useIssuePeekActions();
  const peeked = useIsIssuePeeked(issue.id);
  const cursor = useIsIssueCursor(issue.id);
  const peekLinkProps = useIssuePeekLinkProps(issue);
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: issue.id,
    data: { status: issue.status },
    animateLayoutChanges,
    disabled: disableSorting ? { droppable: true } : undefined,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <IssueActionsContextMenu issue={issue}>
      <div
        ref={setNodeRef}
        style={style}
        data-board-card=""
        {...{ [PEEK_TARGET_ATTR]: issue.id }}
        data-peeked={peeked ? "" : undefined}
        data-cursor={cursor ? "" : undefined}
        {...attributes}
        {...listeners}
        className={`group/card transition-opacity duration-150 ease-ui-out motion-reduce:transition-none ${isDragging ? "opacity-30" : ""}`}
        onKeyDown={
          peek
            ? (e) => {
                // Space peeks the focused card (the card itself or its link,
                // never a picker button inside it). The board registers no
                // keyboard drag sensor, so Space is free here.
                if (e.key !== " " || e.repeat) return;
                if (e.target !== e.currentTarget && (e.target as HTMLElement).tagName !== "A") return;
                e.preventDefault();
                peek.toggle(issue.id);
              }
            : undefined
        }
      >
        <AppLink
          href={p.issueDetail(issueRouteRef(issue))}
          newTabTitle={issue.identifier}
          className={`group block transition-colors ${isDragging ? "pointer-events-none" : ""}`}
          {...peekLinkProps}
        >
          <BoardCardContent
            issue={issue}
            editable
            childProgress={childProgress}
            project={project}
          />
        </AppLink>
      </div>
    </IssueActionsContextMenu>
  );
});
