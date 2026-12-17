"use client";

import type { LinkedIssueChoice } from "./feedback-linked-issue-cell";

import { useState, useCallback, useEffect } from "react";
import { useDebouncedValue } from "../common/use-debounced-value";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { experienceFeedbackKeys } from "@multica/core/experience-feedback/queries";
import { toast } from "sonner";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { useFeatureEnabled } from "@multica/core/config";
import { isWorkspaceAdminLike, useCurrentMember } from "@multica/core/permissions";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { MessageSquare, TriangleAlert } from "@multica/ui/icons";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  experienceFeedbackListOptions,
  experienceFeedbackSummaryOptions,
} from "@multica/core/experience-feedback/queries";
import { Button } from "@multica/ui/components/ui/button";
import { CollectionPageState } from "../layout/collection-page";
import { TablePager } from "../common/table-pager";
import { useT } from "../i18n";
import { useNavigation } from "../navigation";
import { FeedbackKpiStrip, type FeedbackBucket } from "./feedback-kpi-strip";
import { ExperienceFeedbackList } from "./feedback-list";
import { FeedbackToolbar, type FeedbackView } from "./feedback-toolbar";
import { FeedbackCreateDialog } from "./feedback-create-dialog";
import { FeedbackDetailSheet } from "./feedback-detail-sheet";
import { openExperienceFeedbackHandover } from "./feedback-handover";
import { useFeedbackSceneCatalog } from "./feedback-scene-catalog";
import { FeedbackWorkflowDialog } from "./feedback-workflow-dialog";
import { FeedbackDeclineConfirmDialog } from "./feedback-decline-confirm";

export function FeedbackHubPage() {
  const enabled = useFeatureEnabled(EXPERIENCE_FEEDBACK_V1_FLAG, false);
  const wsId = useWorkspaceId() ?? "";
  const { role } = useCurrentMember(wsId);
  const isAdmin = isWorkspaceAdminLike(role);
  const queryClient = useQueryClient();
  const { searchParams, replaceSearch } = useNavigation();
  const { sceneLineFor } = useFeedbackSceneCatalog();
  const { t: tBoards } = useT("boards");
  const [bucket, setBucket] = useState<FeedbackBucket>("all");
  const [selectedView, setView] = useState<FeedbackView>("all");
  const view = selectedView === "pending_admin" && !isAdmin ? "all" : selectedView;
  const [typeKey, setTypeKey] = useState("all");
  const [page, setPage] = useState(1);
  const [titleSearch, setTitleSearch] = useState("");
  const debouncedTitle = useDebouncedValue(titleSearch.trim(), 250);
  const titleQuery = titleSearch.trim() ? debouncedTitle : "";
  const [createOpen, setCreateOpen] = useState(false);
  const [detailRef, setDetailRef] = useState<string | null>(null);
  // A feedback link opens the item directly: /{workspace}/feedback?ref=VERT-BUG-12.
  const linkedRef = searchParams.get("ref");
  useEffect(() => {
    if (linkedRef) setDetailRef(linkedRef);
  }, [linkedRef]);
  const closeDetail = useCallback(() => {
    setDetailRef(null);
    if (searchParams.has("ref") && replaceSearch) {
      const next = new URLSearchParams(searchParams);
      next.delete("ref");
      replaceSearch(next);
    }
  }, [searchParams, replaceSearch]);
  const [detailEditing, setDetailEditing] = useState(false);
  const [workflowRow, setWorkflowRow] = useState<ExperienceFeedbackListItem | null>(null);
  const [declineTarget, setDeclineTarget] = useState<ExperienceFeedbackListItem | null>(null);
  const [pageSize, setPageSize] = useState(20);
  const [sortField, setSortField] = useState("created_at");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const summaryQuery = useQuery({
    ...experienceFeedbackSummaryOptions(wsId),
    enabled: enabled && !!wsId,
  });
  const listQuery = useQuery({
    ...experienceFeedbackListOptions(wsId, {
      page,
      page_size: pageSize,
      bucket: view === "all" && bucket !== "all" ? bucket : undefined,
      // The API's pending view filters by handler, not workflow status.
      statuses: view === "pending_admin" ? "pending" : undefined,
      view: view !== "all" && view !== "pending_admin" ? view : undefined,
      type_key: typeKey === "all" ? undefined : typeKey,
      q: titleQuery || undefined,
      sort: sortField,
      order: sortDir,
    }),
    enabled: enabled && !!wsId,
  });

  useEffect(() => {
    setPage(1);
  }, [titleQuery, view, bucket, typeKey]);

  // Every filter the list can narrow with, cleared in one go for the
  // no-matches empty state.
  const clearFilters = useCallback(() => {
    setBucket("all");
    setView("all");
    setTypeKey("all");
    setTitleSearch("");
    setPage(1);
  }, []);

  const filtered =
    bucket !== "all" || view !== "all" || typeKey !== "all" || titleSearch.trim() !== "";

  const handleToggleSort = useCallback((field: string) => {
    setSortField((prevField) => {
      if (prevField === field) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        return prevField;
      }
      // Text fields read best A→Z first; time fields newest-first.
      setSortDir(field === "created_at" || field === "updated_at" ? "desc" : "asc");
      return field;
    });
    setPage(1);
  }, []);

  const openDetail = useCallback((row: ExperienceFeedbackListItem, editing = false) => {
    setDetailEditing(editing);
    setDetailRef(row.display_id);
  }, []);

  const invalidateFeedback = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: experienceFeedbackKeys.all(wsId) });
  }, [queryClient, wsId]);

  const transitionStatusMutation = useMutation({
    mutationFn: ({
      row,
      choice,
    }: {
      row: ExperienceFeedbackListItem;
      choice: { to_status: string; action: string; handler_type?: string; handler_id?: string };
    }) =>
      api.transitionExperienceFeedback(wsId, row.display_id, {
        action: choice.action,
        to_status: choice.to_status,
        handler_type: choice.handler_type,
        handler_id: choice.handler_id,
      }),
    onSuccess: async () => {
      await invalidateFeedback();
      toast.success("流程状态已更新");
    },
    onError: () => toast.error("状态流转失败"),
  });

  const assignMutation = useMutation({
    mutationFn: ({
      row,
      handler,
    }: { row: ExperienceFeedbackListItem; handler: { type: "member" | "agent"; id: string } }) =>
      api.transitionExperienceFeedback(wsId, row.display_id, {
        action: "set_handler",
        handler_type: handler.type,
        handler_id: handler.id,
      }),
    onSuccess: async () => {
      await invalidateFeedback();
      toast.success("处理人已更新");
    },
    onError: () => toast.error("指派失败"),
  });

  const linkMutation = useMutation({
    mutationFn: ({
      row,
      issue,
    }: {
      row: ExperienceFeedbackListItem;
      issue: LinkedIssueChoice | null;
    }) =>
      api.transitionExperienceFeedback(wsId, row.display_id, {
        action: issue?.action ?? "link_issue",
        issue_id: issue?.id ?? "",
      }),
    onSuccess: async (_data, { issue }) => {
      await invalidateFeedback();
      toast.success(issue && issue.action !== "remove_issue" ? "已关联任务" : "已取消关联");
    },
    onError: () => toast.error("关联任务失败"),
  });

  const deleteMutation = useMutation({
    mutationFn: (row: ExperienceFeedbackListItem) => api.deleteExperienceFeedback(wsId, row.display_id),
    onSuccess: async (_data, row) => {
      if (detailRef === row.display_id) setDetailRef(null);
      await invalidateFeedback();
      toast.success("反馈已删除");
    },
    onError: () => toast.error("删除失败"),
  });

  const handleHandover = useCallback(
    async (row: ExperienceFeedbackListItem) => {
      try {
        await openExperienceFeedbackHandover({
          workspaceId: wsId,
          row,
          sceneLine: sceneLineFor(row.scene_key),
          onLinked: invalidateFeedback,
        });
      } catch {
        toast.error("无法打开创建任务");
      }
    },
    [wsId, sceneLineFor, invalidateFeedback],
  );

  const handleTransitionStatus = useCallback(
    (row: ExperienceFeedbackListItem, choice: { to_status: string; action: string }) => {
      if (choice.action === "decline") {
        setDeclineTarget(row);
        return;
      }
      transitionStatusMutation.mutate({ row, choice });
    },
    [transitionStatusMutation],
  );

  const handleViewWorkflow = useCallback((row: ExperienceFeedbackListItem) => {
    setWorkflowRow(row);
  }, []);

  const handleDelete = useCallback(
    (row: ExperienceFeedbackListItem, onDone?: () => void) => {
      deleteMutation.mutate(row, { onSettled: () => onDone?.() });
    },
    [deleteMutation],
  );

  const handleLink = useCallback(
    (row: ExperienceFeedbackListItem, issue: LinkedIssueChoice | null) => {
      linkMutation.mutate({ row, issue });
    },
    [linkMutation],
  );

  const handleAssign = useCallback(
    (row: ExperienceFeedbackListItem, handler: { type: "member" | "agent"; id: string }) => {
      assignMutation.mutate({ row, handler });
    },
    [assignMutation],
  );

  if (!enabled) {
    return (
      <CollectionPageState
        icon={MessageSquare}
        title="体验反馈"
        description="当前环境未开启 experience_feedback_v1。"
      />
    );
  }

  if (listQuery.isError) {
    return (
      <CollectionPageState
        icon={TriangleAlert}
        title="体验反馈"
        description="列表加载失败"
        tone="destructive"
        actions={
          <Button variant="outline" size="sm" onClick={() => void listQuery.refetch()}>
            {tBoards(($) => $.retry)}
          </Button>
        }
      />
    );
  }

  const summary = summaryQuery.data;
  const list = listQuery.data;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-title font-semibold text-foreground">体验反馈</h1>
        <p className="text-caption text-muted-foreground">工作区成员可提交；管理员受理并关联任务。</p>
      </header>

      <FeedbackKpiStrip
        counts={{
          all: summary?.all ?? 0,
          accepted: summary?.accepted_bucket ?? 0,
          closed: summary?.closed_bucket ?? 0,
          pending_admin: isAdmin ? summary?.pending_for_admin ?? 0 : undefined,
          needs_verify: summary?.needs_verify_for_reporter ?? 0,
        }}
        selected={view === "all" ? bucket : view === "pending_admin" || view === "needs_verify" ? view : null}
        onSelect={(next) => {
          if (next === "pending_admin" || next === "needs_verify") {
            setBucket("all");
            setView(next);
            setTypeKey("all");
            setTitleSearch("");
          } else {
            setBucket(next);
            setView("all");
          }
          setPage(1);
        }}
      />

      <FeedbackToolbar
        view={view}
        isAdmin={isAdmin}
        typeKey={typeKey}
        titleSearch={titleSearch}
        onTitleSearchChange={setTitleSearch}
        onViewChange={(next) => {
          setBucket("all");
          setView(next);
          setPage(1);
        }}
        onTypeChange={(next) => {
          setTypeKey(next);
          setPage(1);
        }}
        onCreate={() => setCreateOpen(true)}
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-surface">
        <ExperienceFeedbackList
          rows={list?.items ?? []}
          loading={listQuery.isLoading}
          totalInWorkspace={summary?.all ?? 0}
          filtered={filtered}
          hasSearch={titleSearch.trim() !== ""}
          onClearFilters={clearFilters}
          onCreate={() => setCreateOpen(true)}
          onOpenRow={openDetail}
          onEditRow={(row) => openDetail(row, true)}
          onDeleteRow={handleDelete}
          onAssignRow={handleAssign}
          onLinkRow={handleLink}
          onTransitionStatus={handleTransitionStatus}
          onViewWorkflow={handleViewWorkflow}
          onHandover={handleHandover}
          statusPending={transitionStatusMutation.isPending}
          handoverPending={false}
          deletePending={deleteMutation.isPending}
          sort={{
            field: sortField,
            direction: sortDir,
            onToggle: handleToggleSort,
          }}
          footer={
            list && list.total > 0 ? (
              <TablePager
                total={list.total}
                page={page}
                pageSize={pageSize}
                pageSizeOptions={[10, 20, 50]}
                className="border-t-0 bg-transparent px-0 py-0"
                onPageChange={setPage}
                onPageSizeChange={(size) => {
                  setPageSize(size);
                  setPage(1);
                }}
              />
            ) : undefined
          }
        />
      </div>

      <FeedbackCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        workspaceId={wsId}
        onExisting={(ref) => {
          setDetailEditing(false);
          setDetailRef(ref);
        }}
      />
      <FeedbackDetailSheet
        workspaceId={wsId}
        refId={detailRef}
        initialEditing={detailEditing}
        onClose={closeDetail}
      />
      <FeedbackWorkflowDialog
        row={workflowRow}
        open={!!workflowRow}
        onOpenChange={(open) => {
          if (!open) setWorkflowRow(null);
        }}
        pending={transitionStatusMutation.isPending}
        onTransitionStatus={(choice) => {
          if (!workflowRow) return;
          handleTransitionStatus(workflowRow, choice);
        }}
      />
      <FeedbackDeclineConfirmDialog
        target={declineTarget}
        open={!!declineTarget}
        onOpenChange={(open) => {
          if (!open) setDeclineTarget(null);
        }}
        onConfirm={() => {
          if (!declineTarget) return;
          const row = declineTarget;
          setDeclineTarget(null);
          transitionStatusMutation.mutate({ row, choice: { to_status: "declined", action: "decline" } });
        }}
        pending={transitionStatusMutation.isPending}
      />
    </div>
  );
}
