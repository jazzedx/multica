"use client";

import { useBoardClock } from "../use-board-clock";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useWorkspacePaths } from "@multica/core/paths";
import { GitMerge } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { AppLink } from "../../navigation";
import { CollectionPageState } from "../../layout/collection-page";
import { TeachingEmptyState } from "../../explain";
import { useBoardsT } from "../i18n";
import { PipelineSummaryStrip } from "./pipeline-summary-strip";
import { PipelineMergeTable } from "./pipeline-merge-table";
import { PipelineOpenSection } from "./pipeline-open-section";
import { PipelineBoardHeader } from "./pipeline-board-header";
import { PipelineDailyChart } from "./pipeline-daily-chart";
import { PipelineCommitTable } from "./pipeline-commit-table";
import { PipelineContributorPanel } from "./pipeline-contributor-panel";
import { PipelineCicdPanel } from "./pipeline-cicd-panel";
import { TablePager } from "../../common/table-pager";
import {
  DEFAULT_PIPELINE_PAGE_SIZE,
  PIPELINE_PAGE_SIZES,
} from "./pipeline-page-size";
import { formatDurationHours, pipelinePage } from "./pipeline-board-model";
import { usePipelineFilters } from "./pipeline-filters";
import { usePipelineActivity } from "./use-pipeline-activity";
import type { BoardHeaderSyncState } from "../board-header-sync";
import { TASK_BOARD_COLUMNS, columnIdForStatus } from "../task-board/columns";
import { openBlockCopy } from "./pipeline-open-block";
import { PipelineNoReadyPanel } from "./pipeline-no-ready-panel";
import { PipelineBoardSkeleton } from "../board-skeleton";
import { useLocale } from "../../i18n/use-locale";
import { calendarDateInTz, formatActivityClock } from "../../resources/activity-time";

export function PipelineBoardView({
  onHeaderSync,
}: {
  onHeaderSync?: (state: BoardHeaderSyncState | null) => void;
}) {
  const { t } = useBoardsT();
  const clock = useBoardClock();
  const paths = useWorkspacePaths();
  const locale = useLocale();
  const filters = usePipelineFilters();
  const activity = usePipelineActivity(filters);
  const { refetch } = activity;

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [refreshAnchor, setRefreshAnchor] = useState(0);

  const handleRefresh = useCallback(async () => {
    setSyncing(true);
    try {
      await refetch();
    } finally {
      setSyncing(false);
      setRefreshAnchor(Date.now());
    }
  }, [refetch]);

  useEffect(() => {
    if (activity.isLoading || activity.dataUpdatedAt <= 0) return;
    setRefreshAnchor((prev) => Math.max(prev, activity.dataUpdatedAt));
  }, [activity.dataUpdatedAt, activity.isLoading]);

  const syncUpdatedAt = refreshAnchor || activity.dataUpdatedAt;

  /** Pagination fetch must not block the live-sync control (avoids a stuck progress bar). */
  const headerSyncing = syncing;

  useEffect(() => {
    if (!onHeaderSync) return;
    if (activity.isError || activity.isLoading || activity.noReadyRepos) {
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
    activity.noReadyRepos,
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

  const filteredMerges = activity.merges;

  const multiRepo = !activity.repositoryId && activity.readyRepos.length > 1;
  const unconfiguredCount = activity.allRepos.filter((repo) => repo.status !== "ready").length;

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

  const table = pipelinePage(filteredMerges, filters.page, filters.perPage);
  const commitTable = pipelinePage(activity.commits, filters.commitPage, filters.commitPerPage);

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
    return <PipelineBoardSkeleton />;
  }

  if (activity.noReadyRepos) {
    // Repositories that are connected but not ready are listed below the
    // state, so the copy asks to finish their setup rather than to connect one.
    const pending = activity.allRepos.length > 0;
    return (
      <TeachingEmptyState
        icon={GitMerge}
        title={
          pending
            ? t(($) => $.pipeline.no_ready_pending_title)
            : t(($) => $.pipeline.no_ready_title)
        }
        description={
          pending
            ? t(($) => $.pipeline.no_ready_pending_desc)
            : t(($) => $.pipeline.no_ready_desc)
        }
        memberNote={
          pending
            ? t(($) => $.pipeline.no_ready_pending_member)
            : t(($) => $.pipeline.no_ready_member)
        }
        adminAction={
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<AppLink href={`${paths.settings()}?tab=code&section=repositories`} />}
          >
            {t(($) => $.pipeline.code_settings)}
          </Button>
        }
      >
        <PipelineNoReadyPanel repositories={activity.allRepos} />
      </TeachingEmptyState>
    );
  }

  const footerTime =
    activity.dataUpdatedAt > 0
      ? clock.long(activity.dataUpdatedAt)
      : "—";

  const openSub =
    activity.openCount > 0 && activity.longestOpenHours != null
      ? t(($) => $.pipeline.open_longest, {
          time: formatDurationHours(activity.longestOpenHours),
        })
      : t(($) => $.pipeline.open_none);

  const deployments = activity.deployments ?? [];
  const currentDeployment =
    deployments.find((row) => row.status === "succeeded" && row.deployed_at) ??
    deployments.find((row) => row.status === "succeeded") ??
    deployments.find((row) => row.status === "building") ??
    null;
  const currentVersionSub = currentDeployment
    ? currentDeployment.deployed_at || currentDeployment.finished_at
      ? `${calendarDateInTz(currentDeployment.deployed_at ?? currentDeployment.finished_at ?? "", activity.tz)} ${formatActivityClock(currentDeployment.deployed_at ?? currentDeployment.finished_at ?? "", locale, activity.tz)}`
      : t(($) => $.pipeline.cicd_building)
    : t(($) => $.pipeline.cicd_not_connected);

  return (
    <div className="min-w-0 space-y-3">
      <PipelineBoardHeader
        readyRepos={activity.readyRepos}
        repositoryId={activity.repositoryId}
        onRepositoryChange={(id) => filters.update({ repository: id })}
        period={filters.period}
        onPeriodChange={(days) => filters.update({ days })}
        unconfiguredCount={unconfiguredCount}
        toolLine={toolLine}
      />

      {activity.failedRepos.length > 0 ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-md bg-warning/10 px-3 py-2 text-caption text-warning"
        >
          <span className="min-w-0 flex-1">
            {t(($) => $.pipeline.repos_unreadable, {
              names: activity.failedRepos.map((repo) => repo.name).join(", "),
            })}
          </span>
          <Button variant="outline" size="xs" onClick={() => void handleRefresh()}>
            {t(($) => $.retry)}
          </Button>
        </div>
      ) : null}

      <PipelineSummaryStrip
        commits={activity.commitsTotal}
        merges={activity.mergeTotal}
        agentMerges={activity.agentMerges}
        agentCommitPct={activity.agentCommitPct}
        agentCommits={activity.agentCommits}
        openCount={activity.openCount}
        currentVersion={currentDeployment?.version ?? null}
        currentVersionSub={currentVersionSub}
        openSub={multiRepo && activity.openRepository ? `${activity.openRepository} · ${openSub}` : openSub}
        onOpenFocus={activity.openCount > 0 ? focusOpenSection : undefined}
        onVersionFocus={() => scrollToId("pipeline-cicd-section")}
      />

      <PipelineDailyChart buckets={activity.buckets} />

      <PipelineContributorPanel rows={activity.memberOutput} />

      <PipelineCicdPanel
        deployments={activity.deployments}
        isError={activity.deploymentsError}
        isLoading={activity.deploymentsLoading}
        filtered={activity.deploymentsFiltered}
        tz={activity.tz}
      />

      <PipelineMergeTable
        merges={table.rows}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        tz={activity.tz}
        showRepository={multiRepo}
        collaborationIndex={activity.collaborationIndex}
        pager={
          <TablePager
            page={table.page}
            pageSize={filters.perPage}
            total={filteredMerges.length}
            hasMore={table.hasMore}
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

      <PipelineCommitTable
        commits={commitTable.rows}
        tz={activity.tz}
        showRepository={multiRepo}
        collaborationIndex={activity.collaborationIndex}
        pager={
          <TablePager
            page={commitTable.page}
            pageSize={filters.commitPerPage}
            total={activity.commits.length}
            hasMore={commitTable.hasMore}
            pageSizeOptions={PIPELINE_PAGE_SIZES}
            onPageChange={(n) => filters.update({ commit_page: String(n) })}
            onPageSizeChange={(size) =>
              filters.update({
                commit_per_page: size === DEFAULT_PIPELINE_PAGE_SIZE ? null : String(size),
                commit_page: null,
              })
            }
            ariaLabel={t(($) => $.pipeline.commits_pager_label)}
          />
        }
      />

      <PipelineOpenSection
        repository={multiRepo ? activity.openRepository : undefined}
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
