"use client";

import { useMemo, type ReactNode } from "react";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { MessageSquare } from "@multica/ui/icons";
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
import type { FeedbackBucket } from "./feedback-kpi-strip";
import { FeedbackListRowAction } from "./feedback-list-row-action";
import { FeedbackWorkflowCell } from "./feedback-workflow-cell";

type StatusChoice = { to_status: string; action: string };

function buildFeedbackColumns({
  onTransitionStatus,
  onViewWorkflow,
  onOpenRow,
  onEditRow,
  onDeleteRow,
  onAssignRow,
  onHandover,
  statusPending,
  handoverPending,
  deletePending,
}: {
  onTransitionStatus?: (row: ExperienceFeedbackListItem, choice: StatusChoice) => void;
  onViewWorkflow?: (row: ExperienceFeedbackListItem) => void;
  onOpenRow?: (row: ExperienceFeedbackListItem) => void;
  onEditRow?: (row: ExperienceFeedbackListItem) => void;
  onDeleteRow?: (row: ExperienceFeedbackListItem, onDone?: () => void) => void;
  onAssignRow?: (row: ExperienceFeedbackListItem, handler: { type: "member" | "agent"; id: string }) => void;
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
          onAssign={onAssignRow}
          handoverPending={handoverPending}
          deletePending={deletePending}
        />
      ),
    },
  ];
}

function buildEmptyState({
  bucket,
  totalInWorkspace,
  onClearBucket,
  emptyIcon,
  emptyTitle,
  emptyDescription,
}: {
  bucket: FeedbackBucket;
  totalInWorkspace: number;
  onClearBucket: () => void;
  emptyIcon: IconComponent;
  emptyTitle: string;
  emptyDescription: string;
}): ReactNode {
  if (bucket !== "all" && totalInWorkspace > 0) {
    return (
      <CollectionNoMatches
        title="没有符合当前分类的反馈"
        description="切换到「全部」查看工作区内的所有反馈。"
        onReset={onClearBucket}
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

export interface ExperienceFeedbackListProps {
  rows: readonly ExperienceFeedbackListItem[];
  loading?: boolean;
  bucket: FeedbackBucket;
  totalInWorkspace: number;
  onClearBucket: () => void;
  onOpenRow?: (row: ExperienceFeedbackListItem) => void;
  onEditRow?: (row: ExperienceFeedbackListItem) => void;
  onDeleteRow?: (row: ExperienceFeedbackListItem, onDone?: () => void) => void;
  onAssignRow?: (row: ExperienceFeedbackListItem, handler: { type: "member" | "agent"; id: string }) => void;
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
  bucket,
  totalInWorkspace,
  onClearBucket,
  onOpenRow,
  onEditRow,
  onDeleteRow,
  onAssignRow,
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
        onAssignRow,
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
      onAssignRow,
      onHandover,
      statusPending,
      handoverPending,
      deletePending,
    ],
  );

  const empty = useMemo(
    () =>
      buildEmptyState({
        bucket,
        totalInWorkspace,
        onClearBucket,
        emptyIcon: MessageSquare,
        emptyTitle: "暂无反馈",
        emptyDescription:
          "成员提交的问题、优化与需求会集中出现在这里；管理员接纳后会关联任务并推进验证。",
      }),
    [bucket, totalInWorkspace, onClearBucket],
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
