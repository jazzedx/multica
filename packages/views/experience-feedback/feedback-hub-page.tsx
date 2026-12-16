"use client";

import { useState, useCallback, useEffect } from "react";
import { useDebouncedValue } from "../common/use-debounced-value";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { experienceFeedbackKeys } from "@multica/core/experience-feedback/queries";
import { toast } from "sonner";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { useFeatureEnabled } from "@multica/core/config";
import type { ExperienceFeedbackViewFilter } from "@multica/core/experience-feedback/types";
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
import { FeedbackKpiStrip, type FeedbackBucket } from "./feedback-kpi-strip";
import { ExperienceFeedbackList } from "./feedback-list";
import { FeedbackToolbar } from "./feedback-toolbar";
import { FeedbackCreateDialog } from "./feedback-create-dialog";
import { FeedbackDetailSheet } from "./feedback-detail-sheet";
import { openExperienceFeedbackHandover } from "./feedback-handover";
import { useFeedbackSceneCatalog } from "./feedback-scene-catalog";
import { FeedbackVerifyPassConfirmDialog } from "./feedback-verify-pass-confirm";

export function FeedbackHubPage() {
  const enabled = useFeatureEnabled(EXPERIENCE_FEEDBACK_V1_FLAG, false);
  const wsId = useWorkspaceId() ?? "";
  const queryClient = useQueryClient();
  const { sceneLineFor } = useFeedbackSceneCatalog();
  const { t: tBoards } = useT("boards");
  const [bucket, setBucket] = useState<FeedbackBucket>("all");
  const [view, setView] = useState<ExperienceFeedbackViewFilter>("all");
  const [typeKey, setTypeKey] = useState("all");
  const [page, setPage] = useState(1);
  const [titleSearch, setTitleSearch] = useState("");
  const titleQuery = useDebouncedValue(titleSearch.trim(), 250);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailRef, setDetailRef] = useState<string | null>(null);
  const [verifyPassTarget, setVerifyPassTarget] = useState<ExperienceFeedbackListItem | null>(null);
  const [pageSize, setPageSize] = useState(10);

  const summaryQuery = useQuery({
    ...experienceFeedbackSummaryOptions(wsId),
    enabled: enabled && !!wsId,
  });
  const listSortWorkflow =
    view === "all" && bucket === "all" && typeKey === "all" && !titleQuery;
  const listQuery = useQuery({
    ...experienceFeedbackListOptions(wsId, {
      page,
      page_size: pageSize,
      bucket: view === "all" && bucket !== "all" ? bucket : undefined,
      view: view !== "all" ? view : undefined,
      type_key: typeKey === "all" ? undefined : typeKey,
      q: titleQuery || undefined,
      sort: listSortWorkflow ? "workflow" : undefined,
    }),
    enabled: enabled && !!wsId,
  });

  useEffect(() => {
    setPage(1);
  }, [titleQuery, view, bucket, typeKey]);

  const clearBucket = useCallback(() => {
    setBucket("all");
    setPage(1);
  }, []);

  const openDetail = useCallback((row: ExperienceFeedbackListItem) => {
    setDetailRef(row.display_id);
  }, []);

  const invalidateFeedback = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: experienceFeedbackKeys.all(wsId) });
  }, [queryClient, wsId]);

  const acceptMutation = useMutation({
    mutationFn: (displayId: string) =>
      api.transitionExperienceFeedback(wsId, displayId, { action: "accept" }),
    onSuccess: async () => {
      await invalidateFeedback();
      toast.success("已接纳");
    },
    onError: () => toast.error("接纳失败"),
  });

  const verifyPassMutation = useMutation({
    mutationFn: (displayId: string) =>
      api.transitionExperienceFeedback(wsId, displayId, { action: "verify_pass" }),
    onSuccess: async () => {
      await invalidateFeedback();
      toast.success("已通过");
      setVerifyPassTarget(null);
    },
    onError: () => toast.error("操作失败"),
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

  const handleAccept = useCallback(
    (row: ExperienceFeedbackListItem) => {
      acceptMutation.mutate(row.display_id);
    },
    [acceptMutation],
  );

  const handleVerifyPass = useCallback((row: ExperienceFeedbackListItem) => {
    setVerifyPassTarget(row);
  }, []);

  const confirmVerifyPass = useCallback(() => {
    if (!verifyPassTarget) return;
    verifyPassMutation.mutate(verifyPassTarget.display_id);
  }, [verifyPassMutation, verifyPassTarget]);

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
        }}
        bucket={bucket}
        onBucketChange={(next) => {
          setBucket(next);
          setView("all");
          setPage(1);
        }}
      />

      <FeedbackToolbar
        view={view}
        typeKey={typeKey}
        titleSearch={titleSearch}
        onTitleSearchChange={setTitleSearch}
        onViewChange={(next) => {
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
          bucket={bucket}
          totalInWorkspace={summary?.all ?? 0}
          onClearBucket={clearBucket}
          onOpenRow={openDetail}
          onAccept={handleAccept}
          acceptPending={acceptMutation.isPending}
          onHandover={handleHandover}
          onVerifyPass={handleVerifyPass}
          verifyPassPending={verifyPassMutation.isPending}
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

      <FeedbackCreateDialog open={createOpen} onOpenChange={setCreateOpen} workspaceId={wsId} />
      <FeedbackDetailSheet workspaceId={wsId} refId={detailRef} onClose={() => setDetailRef(null)} />
      <FeedbackVerifyPassConfirmDialog
        target={verifyPassTarget}
        open={!!verifyPassTarget}
        onOpenChange={(open) => {
          if (!open) setVerifyPassTarget(null);
        }}
        onConfirm={confirmVerifyPass}
        pending={verifyPassMutation.isPending}
      />
    </div>
  );
}