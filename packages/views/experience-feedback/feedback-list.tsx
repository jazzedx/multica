"use client";

import { useMemo, type ReactNode } from "react";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { MessageSquare } from "@multica/ui/icons";
import type { IconComponent } from "@multica/ui/icons";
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
import { FeedbackStatusCell, feedbackRowNeedsVerifyHint } from "./feedback-status-cell";
import { FeedbackListRowAction } from "./feedback-list-row-action";

function buildFeedbackColumns({
  onAccept,
  onHandover,
  onVerifyPass,
  acceptPending,
  verifyPending,
}: {
  onAccept?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  onVerifyPass?: (row: ExperienceFeedbackListItem) => void;
  acceptPending?: boolean;
  verifyPending?: boolean;
}): readonly CollectionDataTableColumn<ExperienceFeedbackListItem>[] {
  return [
  {
    key: "display_id",
    header: "反馈单号",
    width: "w-[9%]",
    cell: (row) => (
      <TruncatedTooltip content={row.display_id}>
        <span className="block truncate font-mono text-caption tabular-nums">{row.display_id}</span>
      </TruncatedTooltip>
    ),
  },
  {
    key: "type",
    header: "类型",
    width: "w-[6%]",
    cell: (row) => <FeedbackTypeTag typeKey={row.type_key} />,
  },
  {
    key: "title",
    header: "标题",
    width: "w-[24%]",
    cell: (row) => <span className="line-clamp-2 font-medium">{row.title}</span>,
  },
  {
    key: "status",
    header: "流程状态",
    width: "w-[11%]",
    cell: (row) => (
      <FeedbackStatusCell
        status={row.status}
        typeKey={row.type_key}
        showVerifyHint={feedbackRowNeedsVerifyHint(row)}
      />
    ),
  },
  {
    key: "updated",
    header: "更新",
    width: "w-[8%]",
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
    width: "w-[11%]",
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
    width: "w-[10%]",
    cell: (row) =>
      row.linked_issue?.identifier ? (
        <TruncatedTooltip content={row.linked_issue.identifier}>
          <span className="block truncate font-mono tabular-nums">{row.linked_issue.identifier}</span>
        </TruncatedTooltip>
      ) : (
        <CollectionEmptyValue />
      ),
  },
  {
    key: "actions",
    header: "操作",
    width: "w-[7%]",
    align: "left",
    cell: (row) => (
      <FeedbackListRowAction
        row={row}
        onAccept={onAccept}
        onHandover={onHandover}
        onVerifyPass={onVerifyPass}
        acceptPending={acceptPending}
        verifyPending={verifyPending}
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
  onAccept?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  onVerifyPass?: (row: ExperienceFeedbackListItem) => void;
  acceptPending?: boolean;
  verifyPassPending?: boolean;
  footer?: ReactNode;
}

export function ExperienceFeedbackList({
  rows,
  loading,
  bucket,
  totalInWorkspace,
  onClearBucket,
  onOpenRow,
  onAccept,
  onHandover,
  onVerifyPass,
  acceptPending,
  verifyPassPending,
  footer,
}: ExperienceFeedbackListProps) {
  const columns = useMemo(
    () =>
      buildFeedbackColumns({
        onAccept,
        onHandover,
        onVerifyPass,
        acceptPending,
        verifyPending: verifyPassPending,
      }),
    [onAccept, onHandover, onVerifyPass, acceptPending, verifyPassPending],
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
      tableClassName="min-w-[56rem]"
    />
  );
}