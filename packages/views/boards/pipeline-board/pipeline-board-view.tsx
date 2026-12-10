"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspacePaths } from "@multica/core/paths";
import { GitMerge } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { AppLink } from "../../navigation";
import { buttonVariants } from "@multica/ui/components/ui/button";
import { CollectionPageState } from "../../layout/collection-page";
import { useBoardsT } from "../i18n";
import { useLocale } from "../../i18n/use-locale";
import { PipelineSummaryStrip } from "./pipeline-summary-strip";
import { PipelineMergeScatter, type PipelineScatterFilter } from "./pipeline-scatter";
import { PipelineMergeTable } from "./pipeline-merge-table";
import { PipelineOpenSection } from "./pipeline-open-section";
import { PipelineBoardHeader } from "./pipeline-board-header";
import { PipelineDailyChart } from "./pipeline-daily-chart";
import { TablePager } from "../../common/table-pager";
import {
  DEFAULT_PIPELINE_PAGE_SIZE,
  PIPELINE_PAGE_SIZES,
} from "./pipeline-page-size";
import { formatDurationHours, SLOW_MERGE_HOURS } from "./pipeline-board-model";
import { usePipelineFilters } from "./pipeline-filters";
import { usePipelineActivity } from "./use-pipeline-activity";
import type { BoardHeaderSyncState } from "../board-header-sync";
import { TASK_BOARD_COLUMNS, columnIdForStatus } from "../task-board/columns";
import { openBlockCopy } from "./pipeline-open-block";
import { PipelineNoReadyPanel } from "./pipeline-no-ready-panel";

export function PipelineBoardView({
  onHeaderSync,
}: {
  onHeaderSync?: (state: BoardHeaderSyncState | null) => void;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const paths = useWorkspacePaths();
  const filters = usePipelineFilters();
  const activity = usePipelineActivity(filters);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [scatterFilter, setScatterFilter] = useState<PipelineScatterFilter>("all");
  const [syncing, setSyncing] = useState(false);
  const [refreshAnchor, setRefreshAnchor] = useState(0);

  const handleRefresh = useCallback(async () => {
    setSyncing(true);
    try {
      await activity.refetch();
    } finally {
      setSyncing(false);
      setRefreshAnchor(Date.now());
    }
  }, [activity.refetch]);

  useEffect(() => {
    if (activity.isLoading || activity.dataUpdatedAt <= 0) return;
    setRefreshAnchor((prev) => Math.max(prev, activity.dataUpdatedAt));
  }, [activity.dataUpdatedAt, activity.isLoading]);

  const syncUpdatedAt = refreshAnchor || activity.dataUpdatedAt;

  /** Pagination fetch must not block the live-sync control (avoids a stuck progress bar). */
  const headerSyncing = syncing;

  useEffect(() => {
    if (!onHeaderSync) return;
    if (activity.isError || activity.isLoading) {
      onHeaderSync(null);
      return;
    }
    onHeaderSync({
      updatedAt: syncUpdatedAt,
      syncing: headerSyncing,
      onRefresh: handleRefresh,
      autoRefresh: true,
    });
  }, [
    activity.dataUpdatedAt,
    activity.isError,
    activity.isLoading,
    handleRefresh,
    headerSyncing,
    onHeaderSync,
    syncUpdatedAt,
  ]);

  useEffect(() => {
    return () => onHeaderSync?.(null);
  }, [onHeaderSync]);

  const columnLabel = useCallback(
    (status: string) => {
      const id = columnIdForStatus(status);
      const col = TASK_BOARD_COLUMNS.find((c) => c.id === id);
      return col ? t(($) => $.task.columns[col.labelKey as keyof typeof $.task.columns]) : status;
    },
    [t],
  );

  const blockLabels = useMemo(
    () =>
      activity.openRows.map((row) =>
        openBlockCopy(row, activity.collaborationIndex, {
          columnLabel,
          unlinkedRepo: t(($) => $.pipeline.open_unlinked_repo),
          taskNotInWindow: (taskKey) => t(($) => $.pipeline.open_task_off_window, { task: taskKey }),
          stallFromProduct: (key) => t(($) => $.pipeline.stall[key]),
        }),
      ),
    [activity.collaborationIndex, activity.openRows, columnLabel, t],
  );

  const filteredMerges = useMemo(() => {
    if (scatterFilter === "all") return activity.merges;
    if (scatterFilter === "slow") {
      return activity.merges.filter((row) => (row.waitHours ?? 0) > SLOW_MERGE_HOURS);
    }
    if (scatterFilter === "unlinked") return activity.merges.filter((row) => !row.taskId);
    return activity.merges.filter((row) => row.isAgent);
  }, [activity.merges, scatterFilter]);

  const multiRepo = !activity.repositoryId && activity.readyRepos.length > 1;
  const unconfiguredCount = activity.allRepos.filter((repo) => repo.status !== "ready").length;

  const scopeNames = useMemo(() => {
    if (activity.scopedRepos.length > 0) {
      return activity.scopedRepos.map((repo) => repo.name).join("、");
    }
    return t(($) => $.pipeline.scope_unknown);
  }, [activity.scopedRepos, t]);

  const toolLine = useMemo(() => {
    const name = activity.picked.tool?.name;
    if (!name || activity.toolCommits <= 0) return null;
    return t(($) => $.pipeline.tool_line, { name, count: activity.toolCommits });
  }, [activity.picked.tool?.name, activity.toolCommits, t]);

  const scrollToId = useCallback((id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const focusOpenSection = useCallback(() => {
    scrollToId("pipeline-open-section");
  }, [scrollToId]);

  const focusUnlinkedMerges = useCallback(() => {
    setScatterFilter("unlinked");
    scrollToId("pipeline-merge-section");
  }, [scrollToId]);

  const prevPageRef = useRef(activity.page);
  useEffect(() => {
    if (prevPageRef.current === activity.page) return;
    prevPageRef.current = activity.page;
    setSelectedKey(null);
    scrollToId("pipeline-merge-section");
  }, [activity.page, scrollToId]);

  useEffect(() => {
    if (selectedKey && !filteredMerges.some((row) => row.key === selectedKey)) {
      setSelectedKey(null);
    }
  }, [filteredMerges, selectedKey]);

  if (activity.isError) {
    return (
      <CollectionPageState
        icon={GitMerge}
        title={t(($) => $.error)}
        actions={
          <Button variant="outline" size="sm" onClick={() => void handleRefresh()}>
            {t(($) => $.retry)}
          </Button>
        }
      />
    );
  }

  if (activity.isLoading) {
    return <PipelineSkeleton />;
  }

  if (activity.noReadyRepos) {
    return (
      <CollectionPageState
        icon={GitMerge}
        title={t(($) => $.pipeline.no_ready_title)}
        actions={
          <AppLink
            href={`${paths.settings()}?tab=code&section=repositories`}
            className={buttonVariants({ variant: "default", size: "sm" })}
          >
            {t(($) => $.pipeline.code_settings)}
          </AppLink>
        }
      >
        <PipelineNoReadyPanel repositories={activity.allRepos} />
      </CollectionPageState>
    );
  }

  const footerTime =
    activity.dataUpdatedAt > 0
      ? new Date(activity.dataUpdatedAt).toLocaleString(locale, { hour12: false })
      : "—";

  const avgWaitSub = (() => {
    if (activity.avgWaitLabel == null) return t(($) => $.pipeline.avg_wait_sub_pending);
    const delta = activity.waitDeltaPct;
    if (delta == null) return t(($) => $.pipeline.avg_wait_sub_ok);
    if (Math.abs(delta) < 5) return t(($) => $.pipeline.avg_wait_flat);
    if (delta < 0) {
      return t(($) => $.pipeline.avg_wait_faster, { pct: String(Math.round(Math.abs(delta))) });
    }
    return t(($) => $.pipeline.avg_wait_slower, { pct: String(Math.round(delta)) });
  })();

  const openSub =
    activity.openCount > 0 && activity.longestOpenHours != null
      ? t(($) => $.pipeline.open_longest, {
          time: formatDurationHours(activity.longestOpenHours),
        })
      : t(($) => $.pipeline.open_none);

  const mergePagerTotal = activity.mergeTotal > 0 ? activity.mergeTotal : undefined;

  return (
    <div className="min-w-0 space-y-3">
      <PipelineBoardHeader
        readyRepos={activity.readyRepos}
        repositoryId={activity.repositoryId}
        onRepositoryChange={(id) => filters.update({ repository: id })}
        period={filters.period}
        onPeriodChange={(days) => filters.update({ days })}
        scopeNames={scopeNames}
        unconfiguredCount={unconfiguredCount}
        dayCount={filters.dayCount}
        toolLine={toolLine}
      />

      <PipelineSummaryStrip
        commits={activity.commits}
        merges={activity.mergeTotal}
        agentMerges={activity.agentMerges}
        unlinked={activity.unlinked}
        openCount={activity.openCount}
        avgWaitLabel={activity.avgWaitLabel}
        avgWaitSub={avgWaitSub}
        openSub={openSub}
        onOpenFocus={activity.openCount > 0 ? focusOpenSection : undefined}
        onUnlinkedFocus={activity.unlinked > 0 ? focusUnlinkedMerges : undefined}
      />

      <PipelineMergeScatter
        merges={filteredMerges}
        rangeSince={activity.range.since}
        rangeUntil={activity.range.until}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        filter={scatterFilter}
        onFilterChange={setScatterFilter}
      />

      <PipelineMergeTable
        merges={filteredMerges}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        tz={activity.tz}
        showRepository={multiRepo}
        collaborationIndex={activity.collaborationIndex}
        pager={
          <TablePager
            page={activity.page}
            pageSize={filters.perPage}
            total={mergePagerTotal}
            hasMore={Boolean(activity.hasMoreMerges)}
            pageSizeOptions={PIPELINE_PAGE_SIZES}
            onPageChange={(n) => filters.update({ page: String(n) })}
            onPageSizeChange={(size) =>
              filters.update({
                per_page: size === DEFAULT_PIPELINE_PAGE_SIZE ? null : String(size),
                page: null,
              })
            }
            ariaLabel={t(($) => $.pipeline.merge_pager_label)}
          />
        }
      />

      <PipelineDailyChart buckets={activity.buckets} />

      <PipelineOpenSection
        rows={activity.openRows}
        blockLabels={blockLabels}
        collaborationIndex={activity.collaborationIndex}
        loadError={activity.openSectionError}
        loading={activity.openSectionLoading}
        onRetry={() => void handleRefresh()}
      />

      <footer className="text-caption text-muted-foreground">
        <p>{t(($) => $.pipeline.footer_data_as_of, { time: footerTime })}</p>
        {activity.partial ? <p className="text-warning">{t(($) => $.truncated)}</p> : null}
      </footer>
    </div>
  );
}

function PipelineSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true">
      <div className="h-12 animate-pulse rounded-lg border bg-muted/30" />
      <div className="h-24 animate-pulse rounded-xl border bg-muted/30" />
      <div className="h-48 animate-pulse rounded-lg border bg-muted/30" />
      <div className="h-56 animate-pulse rounded-xl border bg-muted/30" />
      <div className="h-52 animate-pulse rounded-xl border bg-muted/30" />
    </div>
  );
}