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
import { Clock, FolderKanban } from "@multica/ui/icons";
import { useLocale, useT, useTimeAgo } from "../../i18n";
import { DeferredTooltip } from "../../common/deferred-tooltip";
import { useMinuteNow } from "../../common/use-now";
import { useViewingTimezone } from "../../common/use-viewing-timezone";
import { formattableTimeZone, formatExactTime } from "../../common/relative-time";
import { AssigneePicker } from "./pickers";
import { useViewStore } from "@multica/core/issues/stores/view-store-context";
import { IssueActionsContextMenu } from "../actions";
import { runConfirmIntent } from "../actions/run-confirm-gate";
import { LabelChip, type LabelChipTone } from "../../labels/label-chip";
import { ProjectIcon } from "../../projects/components/project-icon";
import { IssueAgentActivityIndicator } from "./issue-agent-activity-indicator";
import { CustomStatusChip, useIsCustomStatus } from "./custom-status-chip";
import { IssueBlockedMarker } from "./issue-blockers";
import { IssueDuplicateOfMarker } from "./issue-duplicates";
import { IssuePullRequestChips, useIssuePullRequestSummaries } from "./pull-request-chips";
import { IssueParkedMarker } from "./issue-standby-banner";
import { useIssueSurfaceActionsOptional } from "../surface/actions-context";
import {
  PEEK_TARGET_ATTR,
  isIssueRowLink,
  useIsIssuePeeked,
  useIssuePeekActions,
  useIssuePeekLinkProps,
} from "../surface/peek-context";
import { useIsIssueCursor } from "../surface/issue-cursor";
import { ProgressRing } from "./progress-ring";
import type { ChildProgress } from "./list-row";

// Labels that carry an urgency signal keep a semantic tint on the card. Every
// other label is neutral so the label row stops competing with the title.
const URGENT_LABEL_NAMES = new Set(["紧急", "urgent", "阻塞", "blocked"]);

function labelToneOf(name: string): LabelChipTone {
  return URGENT_LABEL_NAMES.has(name.trim().toLowerCase()) ? "destructive" : "neutral";
}

const MINUTE_MS = 60_000;

/**
 * The condensed update hint on a board card: "just now" under a minute, then
 * `5m` / `3h` / `12d`. Returns null for a missing or unparsable timestamp so
 * the caller can omit the hint entirely.
 */
export function formatShortUpdated(
  iso: string,
  nowMs: number,
  justNow: string,
): string | null {
  if (!iso) return null;
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return null;
  const minutes = Math.floor((nowMs - at) / MINUTE_MS);
  if (minutes < 1) return justNow;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

// The board card is a three-layer read: title first, one metadata line, at
// most one chip line (project pill + labels). The identifier sits above the
// title as its own micro row so it stays copyable and never truncates;
// everything else the card used to carry (description preview, priority,
// dates, custom properties) lives in the issue detail /
// peek.
export const BoardCardContent = memo(function BoardCardContent({
  issue,
  editable = false,
  childProgress,
  project,
}: {
  issue: Issue;
  editable?: boolean;
  childProgress?: ChildProgress;
  project?: Project | null;
}) {
  const { t } = useT("issues");
  const { t: tCommon } = useT("common");
  const timeAgo = useTimeAgo();
  const locale = useLocale();
  const now = useMinuteNow();
  const timeZone = formattableTimeZone(useViewingTimezone());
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
    storeProperties.project && cardGrouping !== "project" && project !== undefined;
  const showChildProgress = storeProperties.childProgress && !!childProgress;
  const shortUpdated = formatShortUpdated(
    issue.updated_at,
    now,
    tCommon(($) => $.time.just_now),
  );
  const fullUpdated = shortUpdated
    ? `${t(($) => $.card.updated_ago, { time: timeAgo(issue.updated_at) })} · ${formatExactTime(issue.updated_at, locale, timeZone)}`
    : null;
  const projectTooltip = project
    ? t(($) => $.card.project_tooltip, { title: project.title })
    : null;
  const childProgressTooltip = childProgress
    ? t(($) => $.card.child_progress_tooltip, {
        done: childProgress.done,
        total: childProgress.total,
      })
    : null;
  const showLabels = storeProperties.labels && labels.length > 0;
  const pullRequests = useIssuePullRequestSummaries(issue.id, storeProperties.pullRequests);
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
      <CardControl className={"relative z-10 " + assigneeContainerClass}>
        <AssigneePicker
          assigneeType={issue.assignee_type}
          assigneeId={issue.assignee_id}
          onUpdate={handleUpdate}
          trigger={assigneeInner}
        />
      </CardControl>
    ) : (
      <span className={"relative z-10 " + assigneeContainerClass}>{assigneeInner}</span>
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
        <IssueBlockedMarker className="relative z-10" issue={issue} />
        <IssueParkedMarker className="relative z-10" issue={issue} />
        <IssueDuplicateOfMarker issue={issue} className="relative z-10" />
        <IssueAgentActivityIndicator issueId={issue.id} className="relative z-10 ml-auto" />
      </div>

      {/* Row 2: Title — the card's primary layer */}
      <p
        data-slot="board-card-title"
        className="mt-1 text-body font-medium leading-snug cjk:leading-normal line-clamp-2"
      >
        {issue.title}
      </p>

      {/* Row 3: at most one chip line — project pill + at most two labels + N.
          The status chip renders only for a CUSTOM status — the column header
          already names the category. (MUL-6243) */}
      {(showCustomStatus || showProject || showLabels || pullRequests.length > 0) && (
        <div
          data-slot="board-card-labels"
          className="mt-1.5 flex min-w-0 items-center gap-1.5"
        >
          <CustomStatusChip status={issue.status} />
          {showProject && !project && <span aria-hidden className="h-[1lh] w-20 rounded-full bg-muted py-0.5 box-content text-micro" />}
          {showProject && project && (
            <DeferredTooltip
              openOnFocus
              content={projectTooltip}
              trigger={
                <span
                  data-slot="board-card-project"
                  tabIndex={0}
                  aria-label={projectTooltip ?? project.title}
                  className="relative z-10 inline-flex min-w-0 items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 text-micro text-muted-foreground max-w-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {project.icon ? (
                    <ProjectIcon project={project} size="sm" />
                  ) : (
                    <FolderKanban
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate">{project.title}</span>
                </span>
              }
            />
          )}
          {pullRequests.length > 0 && (
            <IssuePullRequestChips pullRequests={pullRequests} max={1} className="relative z-10" />
          )}
          {showLabels && labels.slice(0, 2).map((label) => (
            <LabelChip
              key={label.id}
              label={label}
              tone={labelToneOf(label.name)}
              className="min-w-0"
            />
          ))}
          {showLabels && labels.length > 2 && (
            <span className="shrink-0 text-caption text-muted-foreground">
              +{labels.length - 2}
            </span>
          )}
        </div>
      )}

      {/* Row 4: bottom metadata line — assignee · child progress · updated.
          The project pill sits above in the chip row so the project name is
          not squeezed by the assignee and the timestamp. */}
      <div
        data-slot="board-card-meta"
        className="mt-1.5 flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground"
      >
        {assigneeNode}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {showChildProgress && (
            <DeferredTooltip
              openOnFocus
              content={childProgressTooltip}
              trigger={
                <span
                  data-slot="board-card-child-progress"
                  tabIndex={0}
                  aria-label={childProgressTooltip ?? undefined}
                  className="relative z-10 inline-flex shrink-0 items-center gap-1 rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <ProgressRing done={childProgress!.done} total={childProgress!.total} size={14} />
                  <span className="text-micro text-muted-foreground tabular-nums font-medium">
                    {childProgress!.done}/{childProgress!.total}
                  </span>
                </span>
              }
            />
          )}
          {shortUpdated && (
            <DeferredTooltip
              openOnFocus
              content={fullUpdated}
              trigger={
                <time
                  data-slot="board-card-updated"
                  dateTime={issue.updated_at}
                  tabIndex={0}
                  aria-label={fullUpdated ?? undefined}
                  className="relative z-10 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm text-caption text-muted-foreground tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <Clock className="size-3 text-faint-foreground" aria-hidden="true" />
                  <span>{shortUpdated}</span>
                </time>
              }
            />
          )}
        </span>
      </div>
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
  /** null while resolving an assigned project; undefined when no chip applies. */
  project?: Project | null;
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
        className={`group/card relative isolate transition-opacity duration-150 ease-ui-out motion-reduce:transition-none ${isDragging ? "opacity-30" : ""}`}
        onKeyDown={
          peek
            ? (e) => {
                // Space peeks the focused card (the card itself or its link,
                // never a picker button inside it). The board registers no
                // keyboard drag sensor, so Space is free here.
                if (e.key !== " " || e.repeat) return;
                if (e.target !== e.currentTarget && !isIssueRowLink(e.target)) return;
                e.preventDefault();
                peek.toggle(issue.id);
              }
            : undefined
        }
      >
        {/* Stretch the issue link behind independent controls, as in list rows. */}
        <AppLink
          href={p.issueDetail(issueRouteRef(issue))}
          newTabTitle={issue.identifier}
          aria-label={`${issue.identifier} ${issue.title}`}
          className={`absolute inset-0 rounded-board-card ${isDragging ? "pointer-events-none" : ""}`}
          {...peekLinkProps}
        />
        <BoardCardContent
          issue={issue}
          editable
          childProgress={childProgress}
          project={project}
        />
      </div>
    </IssueActionsContextMenu>
  );
});
