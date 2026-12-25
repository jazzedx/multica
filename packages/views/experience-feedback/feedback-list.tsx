"use client";

import { useT } from "../i18n";
import { useMemo, type ReactNode } from "react";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { MessageSquare, Plus } from "@multica/ui/icons";
import type { IconComponent } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useSmBreakpoint } from "@multica/ui/hooks/use-mobile";
import { RelativeTime } from "../common/relative-time";
import {
  CollectionDataTable,
  CollectionEmptyValue,
  type CollectionDataTableColumn,
  type CollectionDataTableSort,
} from "../layout/collection-list";
import {
  CollectionListEmpty,
  CollectionNoMatches,
} from "../layout/collection-page";
import { FeedbackTypeTag } from "./feedback-type-tag";
import { FeedbackHandlerCell } from "./feedback-handler-cell";
import { FeedbackLinkedIssueCell, type LinkedIssueChoice } from "./feedback-linked-issue-cell";
import { FeedbackListRowAction } from "./feedback-list-row-action";
import { FeedbackWorkflowCell } from "./feedback-workflow-cell";
import { FeedbackStatusSince } from "./feedback-status-since";
import { FeedbackCopyButton } from "./feedback-copy-button";
import { FeedbackColumnFilter } from "./feedback-filter-controls";
import type { FeedbackT } from "./feedback-labels";

export interface FeedbackColumnFilterConfig {
  wsId: string;
  selected: readonly string[];
  onChange: (next: string[]) => void;
}

type StatusChoice = { to_status: string; action: string };

/** Identify feedback submitted from another workspace. */
export function FeedbackSourceChip({ row }: { row: ExperienceFeedbackListItem }) {
  const { t } = useT("issues");
  if (!row.source_workspace) return null;
  const label = row.source_workspace.name || row.source_workspace.slug;
  if (!label) return null;
  return (
    <span className="shrink-0 rounded-full border border-border bg-muted px-1.5 py-0.5 text-micro leading-none text-muted-foreground">
      {t(($) => $.feedback_board.source_label, { workspace: label })}
    </span>
  );
}

function buildFeedbackColumns({
  onTransitionStatus,
  onViewWorkflow,
  onEditRow,
  onDeleteRow,
  onAssignRow,
  onLinkRow,
  onHandover,
  statusPending,
  handoverPending,
  deletePending,
  submitterFilter,
  assigneeFilter,
  linkedStatusFilter,
  t,
}: {
  t: FeedbackT;
  submitterFilter?: FeedbackColumnFilterConfig;
  assigneeFilter?: FeedbackColumnFilterConfig;
  linkedStatusFilter?: FeedbackColumnFilterConfig;
  onTransitionStatus?: (row: ExperienceFeedbackListItem, choice: StatusChoice) => void;
  onViewWorkflow?: (row: ExperienceFeedbackListItem) => void;
  onEditRow?: (row: ExperienceFeedbackListItem) => void;
  onDeleteRow?: (row: ExperienceFeedbackListItem, onDone?: () => void) => void;
  onAssignRow?: (row: ExperienceFeedbackListItem, handler: { type: "member"; id: string }) => void;
  onLinkRow?: (row: ExperienceFeedbackListItem, issue: LinkedIssueChoice | null) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  statusPending?: boolean;
  handoverPending?: boolean;
  deletePending?: boolean;
}): readonly CollectionDataTableColumn<ExperienceFeedbackListItem>[] {
  // `table-fixed`: the narrow columns get pixel widths that fit their
  // content (a type tag, a status pill, at most three 28px action slots), and
  // the title takes the remainder. Percentages clipped the tag and the action
  // column as soon as the table was narrower than its min-width.
  //
  // The remainder is what is left of the table's min-width, so that min-width
  // (`tableClassName` below) must be the fixed columns shown at each breakpoint
  // plus a floor for the title; otherwise the title shrinks to nothing and the
  // table scrolls sideways without it. Change a width and the min-width together.
  return [
    {
      key: "display_id",
      header: t(($) => $.feedback_ui.list.display_id),
      width: "w-44",
      sortKey: "display_id",
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-1">
          <TruncatedTooltip content={row.display_id}>
            <span data-feedback-text={row.id} className="block truncate font-mono text-caption tabular-nums select-text">{row.display_id}</span>
          </TruncatedTooltip>
          <FeedbackCopyButton
            target={{ display_id: row.display_id, title: row.title, url: row.url }}
            size="xs"
            revealOnHover
          />
        </span>
      ),
    },
    {
      key: "type",
      header: t(($) => $.feedback_ui.list.type),
      width: "w-32",
      sortKey: "type_key",
      // The tag carries the type hue; the row reads kind-first because the
      // colour is consistent everywhere the type appears.
      cell: (row) => <FeedbackTypeTag typeKey={row.type_key} />,
    },
    {
      key: "title",
      header: t(($) => $.feedback_ui.list.title),
      width: "w-auto",
      sortKey: "title",
      cell: (row) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <span data-feedback-text={row.id} className="line-clamp-2 font-medium select-text">{row.title}</span>
          <FeedbackSourceChip row={row} />
        </span>
      ),
    },
    {
      key: "status",
      header: t(($) => $.feedback_board.status),
      width: "w-36",
      sortKey: "status",
      headerWrap: true,
      cell: (row) => (
        <>
          <FeedbackWorkflowCell
            row={row}
            onTransitionStatus={onTransitionStatus}
            onViewWorkflow={onViewWorkflow}
            pending={statusPending}
          />
          <FeedbackStatusSince row={row} className="mt-1 block" />
        </>
      ),
    },
    {
      key: "created_at",
      header: t(($) => $.feedback_ui.list.created_at),
      width: "w-24",
      sortKey: "created_at",
      cell: (row) => (
        <RelativeTime value={row.created_at} className="tabular-nums text-muted-foreground" />
      ),
    },
    {
      key: "updated",
      header: t(($) => $.feedback_ui.list.updated_at),
      width: "w-24",
      sortKey: "updated_at",
      // Below `2xl` the row already reads in workflow order, so the timestamp
      // is the column that yields; the detail sheet shows it.
      hideBelow: "2xl",
      cell: (row) => (
        <RelativeTime value={row.updated_at} className="tabular-nums text-muted-foreground" />
      ),
    },
    {
      key: "reporter",
      header: submitterFilter ? (
        <FeedbackColumnFilter
          wsId={submitterFilter.wsId}
          kind="submitter"
          label={t(($) => $.feedback_board.reporter)}
          ariaLabel={t(($) => $.feedback_ui.list.filter_reporter)}
          selected={submitterFilter.selected}
          onChange={submitterFilter.onChange}
          searchPlaceholder={t(($) => $.feedback_board.search_reporter)}
        />
      ) : (
        t(($) => $.feedback_board.reporter)
      ),
      width: "w-30",
      cell: (row) =>
        row.reporter.name?.trim() ? (
          <TruncatedTooltip content={row.reporter.name}>
            <span className="block truncate">{row.reporter.name}</span>
          </TruncatedTooltip>
        ) : (
          <CollectionEmptyValue />
        ),
    },
    {
      key: "handler",
      header: assigneeFilter ? (
        <FeedbackColumnFilter
          wsId={assigneeFilter.wsId}
          kind="assignee"
          label={t(($) => $.feedback_ui.list.current_handler)}
          ariaLabel={t(($) => $.feedback_ui.list.filter_handler)}
          selected={assigneeFilter.selected}
          onChange={assigneeFilter.onChange}
          searchPlaceholder={t(($) => $.feedback_board.search_handler)}
        />
      ) : (
        t(($) => $.feedback_ui.list.current_handler)
      ),
      width: "w-40",
      cellClassName: "relative p-0",
      // Mostly empty for members; below `xl` nine columns do not fit, so it
      // yields (the detail sheet still shows it).
      hideBelow: "xl",
      cell: (row) => (
        <FeedbackHandlerCell
          row={row}
          onAssign={onAssignRow}
          fullCell
          className="text-body"
        />
      ),
    },
    {
      key: "linked_issue",
      header: linkedStatusFilter ? (
        <FeedbackColumnFilter
          wsId={linkedStatusFilter.wsId}
          kind="linked-status"
          label={t(($) => $.feedback_ui.list.linked_issue)}
          ariaLabel={t(($) => $.feedback_ui.list.filter_linked)}
          selected={linkedStatusFilter.selected}
          onChange={linkedStatusFilter.onChange}
        />
      ) : (
        t(($) => $.feedback_ui.list.linked_issue)
      ),
      width: "w-40",
      cellClassName: "relative p-0",
      cell: (row) => (
        <FeedbackLinkedIssueCell
          row={row}
          onLink={onLinkRow}
          fullCell
          className="text-body"
        />
      ),
    },
    {
      key: "actions",
      header: t(($) => $.feedback_ui.list.actions),
      width: "w-36",
      align: "left",
      cell: (row) => (
        <FeedbackListRowAction
          row={row}
          onEdit={onEditRow}
          onHandover={onHandover}
          onDelete={onDeleteRow}
          handoverPending={handoverPending}
          deletePending={deletePending}
        />
      ),
    },
  ];
}

function buildEmptyState({
  totalInWorkspace,
  createLabel,
  filtered,
  hasSearch,
  onClearFilters,
  onCreate,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  noMatchTitle,
  noMatchDescription,
}: {
  noMatchTitle: string;
  noMatchDescription: string;
  totalInWorkspace: number;
  createLabel: string;
  /** Any view / type / bucket / search filter is narrowing the list. */
  filtered: boolean;
  hasSearch: boolean;
  onClearFilters: () => void;
  onCreate: () => void;
  emptyIcon: IconComponent;
  emptyTitle: string;
  emptyDescription: string;
}): ReactNode {
  // Rows exist but a filter hides them: say so, and offer to clear it. Only
  // a workspace with nothing matching at all gets the "nothing here yet" copy.
  if (filtered && totalInWorkspace > 0) {
    return (
      <CollectionNoMatches
        title={noMatchTitle}
        description={noMatchDescription}
        onReset={onClearFilters}
        hasFilters
        hasSearch={hasSearch}
      />
    );
  }
  return (
    <CollectionListEmpty
      icon={emptyIcon}
      title={emptyTitle}
      description={emptyDescription}
      actions={
        <Button type="button" size="sm" onClick={onCreate}>
          <Plus className="size-3.5" aria-hidden />
          {createLabel}
        </Button>
      }
    />
  );
}

export interface ExperienceFeedbackListProps {
  rows: readonly ExperienceFeedbackListItem[];
  loading?: boolean;
  totalInWorkspace: number;
  /** A view / type / bucket / search filter is narrowing the list. */
  filtered: boolean;
  hasSearch: boolean;
  /** Clears every filter (bucket included) and the search. */
  onClearFilters: () => void;
  onCreate: () => void;
  onOpenRow?: (row: ExperienceFeedbackListItem) => void;
  onEditRow?: (row: ExperienceFeedbackListItem) => void;
  onDeleteRow?: (row: ExperienceFeedbackListItem, onDone?: () => void) => void;
  onAssignRow?: (row: ExperienceFeedbackListItem, handler: { type: "member"; id: string }) => void;
  onLinkRow?: (row: ExperienceFeedbackListItem, issue: LinkedIssueChoice | null) => void;
  onTransitionStatus?: (row: ExperienceFeedbackListItem, choice: StatusChoice) => void;
  onViewWorkflow?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  statusPending?: boolean;
  handoverPending?: boolean;
  deletePending?: boolean;
  submitterFilter?: FeedbackColumnFilterConfig;
  assigneeFilter?: FeedbackColumnFilterConfig;
  linkedStatusFilter?: FeedbackColumnFilterConfig;
  sort?: CollectionDataTableSort;
  footer?: ReactNode;
}

export function ExperienceFeedbackList({
  rows,
  loading,
  totalInWorkspace,
  filtered,
  hasSearch,
  onClearFilters,
  onCreate,
  onOpenRow,
  onEditRow,
  onDeleteRow,
  onAssignRow,
  onLinkRow,
  onTransitionStatus,
  onViewWorkflow,
  onHandover,
  statusPending,
  handoverPending,
  deletePending,
  submitterFilter,
  assigneeFilter,
  linkedStatusFilter,
  sort,
  footer,
}: ExperienceFeedbackListProps) {
  const { t } = useT("issues");
  // A drag across cells can dispatch a click on their common row ancestor.
  const openUnlessSelecting = (row: ExperienceFeedbackListItem) => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) {
      const anchor = selection.anchorNode;
      const start = anchor instanceof HTMLElement ? anchor : anchor?.parentElement;
      if (start?.dataset.feedbackText === row.id) return;
    }
    onOpenRow?.(row);
  };
  const columns = useMemo(
    () =>
      buildFeedbackColumns({
        onTransitionStatus,
        onViewWorkflow,
        onEditRow,
        onDeleteRow,
        onAssignRow,
        onLinkRow,
        onHandover,
        statusPending,
        handoverPending,
        deletePending,
        submitterFilter,
        assigneeFilter,
        linkedStatusFilter,
        t,
      }),
    [
      t,
      onTransitionStatus,
      onViewWorkflow,
      onEditRow,
      onDeleteRow,
      onAssignRow,
      onLinkRow,
      onHandover,
      statusPending,
      handoverPending,
      deletePending,
      submitterFilter,
      assigneeFilter,
      linkedStatusFilter,
    ],
  );

  const empty = useMemo(
    () =>
      buildEmptyState({
        createLabel: t(($) => $.feedback_board.new),
        totalInWorkspace,
        filtered,
        hasSearch,
        onClearFilters,
        onCreate,
        emptyIcon: MessageSquare,
        emptyTitle: t(($) => $.feedback_ui.list.empty_title),
        emptyDescription: t(($) => $.feedback_ui.list.empty_description),
        noMatchTitle: t(($) => $.feedback_ui.list.no_match_title),
        noMatchDescription: t(($) => $.feedback_ui.list.no_match_description),
      }),
    [totalInWorkspace, filtered, hasSearch, onClearFilters, onCreate, t],
  );

  // Mount only the layout the viewport shows: every row carries pickers and
  // menus, so the hidden layout would double their cost. Until the width is
  // known (hydration) both render and CSS picks one.
  const narrow = useSmBreakpoint();

  return (
    <>
    {narrow !== true ? (
      <CollectionDataTable
        label={t(($) => $.feedback_ui.list.label)}
        columns={columns}
        rows={rows}
        loading={loading}
        getRowId={(row) => row.id}
        empty={empty}
        footer={footer}
        onRowClick={onOpenRow && openUnlessSelecting}
        sort={sort}
        tableClassName="min-w-294 xl:min-w-334 2xl:min-w-358"
        className="hidden sm:flex"
      />
    ) : null}
    {narrow !== false ? (
      <FeedbackCardList
        rows={rows}
        loading={loading}
        empty={empty}
        footer={footer}
        onOpenRow={onOpenRow && openUnlessSelecting}
        onEditRow={onEditRow}
        onDeleteRow={onDeleteRow}
        onAssignRow={onAssignRow}
        onLinkRow={onLinkRow}
        onTransitionStatus={onTransitionStatus}
        onViewWorkflow={onViewWorkflow}
        onHandover={onHandover}
        statusPending={statusPending}
        handoverPending={handoverPending}
        deletePending={deletePending}
      />
    ) : null}
    </>
  );
}

/**
 * Below `sm` the table is a horizontal scroller wider than the phone. A card
 * per feedback keeps the status and the row actions on screen instead.
 */
function FeedbackCardList({
  rows,
  loading,
  empty,
  footer,
  onOpenRow,
  onEditRow,
  onDeleteRow,
  onAssignRow,
  onLinkRow,
  onTransitionStatus,
  onViewWorkflow,
  onHandover,
  statusPending,
  handoverPending,
  deletePending,
}: {
  rows: readonly ExperienceFeedbackListItem[];
  loading?: boolean;
  empty: ReactNode;
  footer?: ReactNode;
  onOpenRow?: (row: ExperienceFeedbackListItem) => void;
  onEditRow?: (row: ExperienceFeedbackListItem) => void;
  onDeleteRow?: (row: ExperienceFeedbackListItem) => void;
  onAssignRow?: (row: ExperienceFeedbackListItem, handler: { type: "member"; id: string }) => void;
  onLinkRow?: (row: ExperienceFeedbackListItem, issue: LinkedIssueChoice | null) => void;
  onTransitionStatus?: (row: ExperienceFeedbackListItem, choice: StatusChoice) => void;
  onViewWorkflow?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  statusPending?: boolean;
  handoverPending?: boolean;
  deletePending?: boolean;
}) {
  const { t } = useT("issues");
  return (
    <div
      className="flex min-h-0 flex-1 flex-col sm:hidden"
      role="region"
      aria-label={t(($) => $.feedback_ui.list.label)}
    >
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          Array.from({ length: 4 }).map((_, i) => (
            <li key={i} className="border-b border-border px-4 py-3">
              <Skeleton className="mb-2 h-3.5 w-32" />
              <Skeleton className="h-4 w-full" />
            </li>
          ))
        ) : (
          rows.map((row) => (
            <li
              key={row.id}
              className={cn(
                "group border-b border-border px-4 py-3 transition-colors hover:bg-surface-hover",
                onOpenRow && "cursor-pointer",
              )}
              onClick={onOpenRow ? () => onOpenRow(row) : undefined}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span data-feedback-text={row.id} className="font-mono text-caption tabular-nums text-muted-foreground select-text">
                  {row.display_id}
                </span>
                <FeedbackCopyButton
                  target={{ display_id: row.display_id, title: row.title, url: row.url }}
                  size="xs"
                  revealOnHover
                />
                <FeedbackTypeTag typeKey={row.type_key} />
                <span className="ml-auto">
                  <FeedbackWorkflowCell
                    row={row}
                    onTransitionStatus={onTransitionStatus}
                    onViewWorkflow={onViewWorkflow}
                    pending={statusPending}
                  />
                </span>
              </div>
              <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-body font-medium">
                <span data-feedback-text={row.id} className="line-clamp-2 select-text">{row.title}</span>
                <FeedbackSourceChip row={row} />
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                <span className="truncate">
                  {row.reporter.name?.trim() || "—"}
                  <RelativeTime value={row.created_at} className="ml-1.5 text-muted-foreground" />
                </span>
                <FeedbackStatusSince row={row} />
                <span className="min-w-0 shrink" onClick={(event) => event.stopPropagation()}>
                  <FeedbackLinkedIssueCell row={row} onLink={onLinkRow} showEmptyValue={false} />
                </span>
                <span
                  className="min-w-14 max-w-full truncate"
                  onClick={(event) => event.stopPropagation()}
                >
                  <FeedbackHandlerCell row={row} onAssign={onAssignRow} />
                </span>
                <span className="ml-auto shrink-0" onClick={(event) => event.stopPropagation()}>
                  <FeedbackListRowAction
                    row={row}
                    onEdit={onEditRow}
                    onHandover={onHandover}
                    onDelete={onDeleteRow}
                    handoverPending={handoverPending}
                    deletePending={deletePending}
                  />
                </span>
              </div>
            </li>
          ))
        )}
        {!loading && rows.length === 0 ? (
          <li className="flex min-h-70 items-center justify-center">{empty}</li>
        ) : null}
      </ul>
      {footer ? <div className="shrink-0 border-t border-border bg-surface px-4 py-2">{footer}</div> : null}
    </div>
  );
}
