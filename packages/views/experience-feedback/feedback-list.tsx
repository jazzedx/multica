"use client";

import { useMemo, type ReactNode } from "react";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { Button } from "@multica/ui/components/ui/button";
import { MessageSquare, Plus } from "@multica/ui/icons";
import type { IconComponent } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { RelativeTime } from "../common/relative-time";
import {
  CollectionDataTable,
  CollectionEmptyValue,
  type CollectionDataTableColumn,
} from "../layout/collection-list";
import {
  CollectionListEmpty,
  CollectionNoMatches,
} from "../layout/collection-page";
import { FeedbackTypeTag } from "./feedback-type-tag";
import { FeedbackListRowAction } from "./feedback-list-row-action";
import { FeedbackWorkflowCell } from "./feedback-workflow-cell";

type StatusChoice = { to_status: string; action: string };

function buildFeedbackColumns({
  onTransitionStatus,
  onViewWorkflow,
  onOpenRow,
  onEditRow,
  onDeleteRow,
  onHandover,
  statusPending,
  handoverPending,
  deletePending,
}: {
  onTransitionStatus?: (row: ExperienceFeedbackListItem, choice: StatusChoice) => void;
  onViewWorkflow?: (row: ExperienceFeedbackListItem) => void;
  onOpenRow?: (row: ExperienceFeedbackListItem) => void;
  onEditRow?: (row: ExperienceFeedbackListItem) => void;
  onDeleteRow?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  statusPending?: boolean;
  handoverPending?: boolean;
  deletePending?: boolean;
}): readonly CollectionDataTableColumn<ExperienceFeedbackListItem>[] {
  return [
    {
      key: "display_id",
      header: "反馈单号",
      width: "w-[10%]",
      cell: (row) => (
        <TruncatedTooltip content={row.display_id}>
          <span className="block truncate font-mono text-caption tabular-nums">{row.display_id}</span>
        </TruncatedTooltip>
      ),
    },
    {
      key: "type",
      header: "类型",
      width: "w-[5%]",
      // The tag carries the type hue; the row reads kind-first because the
      // colour is consistent everywhere the type appears.
      cell: (row) => <FeedbackTypeTag typeKey={row.type_key} />,
    },
    {
      key: "title",
      header: "标题",
      width: "w-[23%]",
      cell: (row) => <span className="line-clamp-2 font-medium">{row.title}</span>,
    },
    {
      key: "status",
      header: "流程状态",
      width: "w-[10%]",
      cell: (row) => (
        <FeedbackWorkflowCell
          row={row}
          onTransitionStatus={onTransitionStatus}
          onViewWorkflow={onViewWorkflow}
          pending={statusPending}
        />
      ),
    },
    {
      key: "updated",
      header: "更新",
      width: "w-[7%]",
      cell: (row) => (
        <RelativeTime value={row.updated_at} className="tabular-nums text-muted-foreground" />
      ),
    },
    {
      key: "reporter",
      header: "提交人",
      width: "w-[8%]",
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
      header: "当前处理人",
      width: "w-[9%]",
      cell: (row) =>
        row.handler?.name?.trim() ? (
          <TruncatedTooltip content={row.handler.name}>
            <span className="block truncate">{row.handler.name}</span>
          </TruncatedTooltip>
        ) : (
          <CollectionEmptyValue />
        ),
    },
    {
      key: "linked_issue",
      header: "关联任务号",
      width: "w-[9%]",
      cell: (row) =>
        row.linked_issue?.identifier ? (
          <TruncatedTooltip content={row.linked_issue.identifier}>
            <span className="block truncate font-mono tabular-nums text-info">
              {row.linked_issue.identifier}
            </span>
          </TruncatedTooltip>
        ) : (
          <CollectionEmptyValue />
        ),
    },
    {
      key: "actions",
      header: "操作",
      width: "w-[8%]",
      align: "left",
      cell: (row) => (
        <FeedbackListRowAction
          row={row}
          onOpen={onOpenRow}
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
  filtered,
  hasSearch,
  onClearFilters,
  onCreate,
  emptyIcon,
  emptyTitle,
  emptyDescription,
}: {
  totalInWorkspace: number;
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
        title="没有符合当前条件的反馈"
        description="换个关键词或清除筛选后再看。"
        onReset={onClearFilters}
        hasFilters
      />
    );
  }
  return (
    <CollectionListEmpty
      icon={emptyIcon}
      title={emptyTitle}
      description={emptyDescription}
    />
  );
}
        hasSearch={hasSearch}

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
      actions={
        <Button type="button" size="sm" onClick={onCreate}>
          <Plus className="size-3.5" aria-hidden />
          新建反馈
        </Button>
      }
  onEditRow?: (row: ExperienceFeedbackListItem) => void;
  onDeleteRow?: (row: ExperienceFeedbackListItem) => void;
  onTransitionStatus?: (row: ExperienceFeedbackListItem, choice: StatusChoice) => void;
  onViewWorkflow?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  statusPending?: boolean;
  handoverPending?: boolean;
  deletePending?: boolean;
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
  onTransitionStatus,
  onViewWorkflow,
  onHandover,
  statusPending,
  handoverPending,
  deletePending,
  footer,
}: ExperienceFeedbackListProps) {
  const columns = useMemo(
    () =>
      buildFeedbackColumns({
        onTransitionStatus,
        onViewWorkflow,
        onOpenRow,
        onEditRow,
        onDeleteRow,
        onHandover,
        statusPending,
        handoverPending,
        deletePending,
      }),
    [
      onTransitionStatus,
      onViewWorkflow,
      onOpenRow,
      onEditRow,
      onDeleteRow,
      onHandover,
      statusPending,
      handoverPending,
      deletePending,
    ],
  );

  const empty = useMemo(
    () =>
      buildEmptyState({
        totalInWorkspace,
        filtered,
        hasSearch,
        onClearFilters,
        onCreate,
        emptyIcon: MessageSquare,
        emptyTitle: "暂无反馈",
        emptyDescription:
          "成员提交的问题、优化与需求会集中出现在这里；管理员接纳后会关联任务并推进验证。",
      }),
    [totalInWorkspace, filtered, hasSearch, onClearFilters, onCreate],
  );

  return (
    <CollectionDataTable
      label="体验反馈列表"
      columns={columns}
      rows={rows}
      loading={loading}
      getRowId={(row) => row.id}
      empty={empty}
      footer={footer}
      onRowClick={onOpenRow}
      tableClassName={cn("min-w-[62rem]")}
    />
  );
}
