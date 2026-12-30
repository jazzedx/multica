"use client";

import { useBoardClock } from "../use-board-clock";

import { useCallback, useEffect, useState } from "react";
import { useWorkspacePaths } from "@multica/core/paths";
import { GitMerge } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { AppLink } from "../../navigation";
import { CollectionPageState } from "../../layout/collection-page";
import { TeachingEmptyState, useWorkspaceAdmin } from "../../explain";
import { useBoardsT } from "../i18n";
import { PipelineSummaryStrip } from "./pipeline-summary-strip";
import { PipelineMergeTable, type PipelineMergeTab } from "./pipeline-merge-table";
import { PipelineBoardHeader } from "./pipeline-board-header";
import { PipelineDailyChart } from "./pipeline-daily-chart";
import { PipelineRepositoryList } from "./pipeline-repository-list";
import { PipelineContributors } from "./pipeline-contributors";
import { PipelineCommitTable } from "./pipeline-commit-table";
import { PipelineCicdPanel, liveBuild } from "./pipeline-cicd-panel";
import { TablePager } from "../../common/table-pager";
import {
  DEFAULT_PIPELINE_PAGE_SIZE,
  PIPELINE_PAGE_SIZES,
} from "./pipeline-page-size";
import { countCommitsAwaitingDeploy, pipelinePage, versionCardState } from "./pipeline-board-model";
import { usePipelineFilters } from "./pipeline-filters";
import { usePipelineActivity } from "./use-pipeline-activity";
import type { BoardHeaderSyncState } from "../board-header-sync";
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
  const admin = useWorkspaceAdmin();
  const locale = useLocale();
  const filters = usePipelineFilters();
  const activity = usePipelineActivity(filters);
  const { refetch } = activity;
  // The board shows as soon as one repository answered. Until the rest settle
  // its figures still grow, so nothing below may read as a final result.
  const reposPending = activity.repositoryLoad.pending;

  const [mergeTab, setMergeTab] = useState<PipelineMergeTab>("merged");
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
    if (activity.isLoading || reposPending || activity.dataUpdatedAt <= 0) return;
    setRefreshAnchor((prev) => Math.max(prev, activity.dataUpdatedAt));
  }, [activity.dataUpdatedAt, activity.isLoading, reposPending]);

  const syncUpdatedAt = refreshAnchor || activity.dataUpdatedAt;

  /** Pagination fetch must not block the live-sync control (avoids a stuck progress bar). */
  const headerSyncing = syncing;

  useEffect(() => {
    if (!onHeaderSync) return;
    if (activity.isError || activity.isLoading || reposPending || activity.noReadyRepos) {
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
    reposPending,
    syncUpdatedAt,
  ]);

  useEffect(() => {
    return () => onHeaderSync?.(null);
  }, [onHeaderSync]);

  const multiRepo = !activity.repositoryId && activity.readyRepos.length > 1;
  const unconfiguredCount = activity.allRepos.filter((repo) => repo.status !== "ready").length;

  const scrollToId = useCallback((id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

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
    activity.refreshedAt > 0
      ? clock.long(activity.refreshedAt)
      : activity.dataUpdatedAt > 0
        ? clock.long(activity.dataUpdatedAt)
        : "—";

  const deployments = activity.deployments ?? [];
  const currentDeployment =
    liveBuild(deployments, activity.currentBuild) ??
    deployments.find((row) => row.status === "building") ??
    null;
  const deployedAt = currentDeployment?.deployed_at ?? currentDeployment?.finished_at;
  const currentVersionSub = currentDeployment
    ? deployedAt
      ? `${calendarDateInTz(deployedAt, activity.tz)} ${formatActivityClock(deployedAt, locale, activity.tz)}`
      : t(($) => $.pipeline.cicd_building)
    : null;

  // The version card is about the Multica deployment: name it after the
  // product when the selection covers the multica repository, and hide it when
  // another repository alone is selected (that repository has no deployments).
  const versionCard = versionCardState(activity.readyRepos, activity.repositoryId);
  const versionTitle = versionCard.multicaTitle
    ? t(($) => $.pipeline.current_version_multica)
    : t(($) => $.pipeline.current_version);
  // Commits on the main branch that the newest live build predates. Only
  // meaningful when the selection covers the deployed repository; otherwise
  // there is nothing to compare the commits against.
  const awaitingDeploys = versionCard.show
    ? countCommitsAwaitingDeploy(activity.commits, liveBuild(deployments, activity.currentBuild)?.deployed_at)
    : null;

  const mergeTable = pipelinePage(activity.merges, filters.page, filters.perPage);
  const changePageSize = (size: number) =>
    filters.update({ per_page: size === DEFAULT_PIPELINE_PAGE_SIZE ? null : String(size) });

  return (
    <div className="min-w-0 space-y-3">
      <PipelineBoardHeader
        readyRepos={activity.readyRepos}
        repositoryId={activity.repositoryId}
        onRepositoryChange={(id) => filters.update({ repository: id })}
        period={filters.period}
        onPeriodChange={(days) => filters.update({ days, since: null, until: null })}
        unconfiguredCount={unconfiguredCount}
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

      {reposPending ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t(($) => $.pipeline.repos_loading, {
            loaded: activity.repositoryLoad.loaded,
            total: activity.repositoryLoad.total,
          })}
        </p>
      ) : null}

      <PipelineSummaryStrip
        loading={reposPending}
        commits={activity.origin?.scope ?? activity.commits.length}
        showVersion={versionCard.show}
        versionTitle={versionTitle}
        current={currentDeployment}
        currentVersionSub={currentVersionSub}
        share={activity.share}
        repos={activity.repoCount}
        lineChanges={activity.lineChanges}
        members={activity.memberCount}
        onVersionFocus={() => scrollToId("pipeline-cicd-section")}
      />

      <PipelineCicdPanel
        deployments={activity.deployments}
        awaitingDeploys={awaitingDeploys}
        durationStats={activity.durationStats}
        isError={activity.deploymentsError}
        isLoading={activity.deploymentsLoading}
        onRetry={() => void handleRefresh()}
        filtered={activity.deploymentsFiltered}
        tz={activity.tz}
      />

      <PipelineDailyChart buckets={activity.buckets} loading={reposPending} />

      <PipelineRepositoryList
        repositories={activity.allRepos}
        rows={activity.repoRows}
        loading={reposPending}
        admin={admin === true}
        settingsHref={`${paths.settings()}?tab=code&section=repositories`}
      />

      <PipelineContributors rows={activity.repoRows} loading={reposPending} />

      <PipelineCommitTable
        loading={reposPending}
        rows={activity.commits}
        origin={activity.origin}
        authors={activity.authors}
        originFilter={filters.originFilter}
        onOriginFilterChange={(origin) => filters.update({ origin: origin === "all" ? null : origin })}
        memberFilter={filters.author}
        onMemberFilterChange={(author) => filters.update({ author })}
        page={filters.commitPage}
        perPage={filters.perPage}
        onPageChange={(n) => filters.update({ commit_page: n === 1 ? null : String(n) })}
        onPageSizeChange={changePageSize}
        tz={activity.tz}
        showRepository={multiRepo}
        ambiguousNames={activity.ambiguousNames}
        collaborationIndex={activity.collaborationIndex}
      />

      <PipelineMergeTable
        loading={reposPending}
        tab={mergeTab}
        onTabChange={setMergeTab}
        mergedCount={activity.merges.length}
        openCount={activity.openCount}
        merges={mergeTable.rows}
        pager={
          <TablePager
            page={mergeTable.page}
            pageSize={filters.perPage}
            total={activity.merges.length}
            pageSizeOptions={PIPELINE_PAGE_SIZES}
            onPageChange={(n) => filters.update({ page: n === 1 ? null : String(n) })}
            onPageSizeChange={changePageSize}
            ariaLabel={t(($) => $.pipeline.merge_pager_label)}
          />
        }
        openRows={activity.openRows}
        openLoading={activity.openSectionLoading}
        openError={activity.openSectionError}
        onRetry={() => void handleRefresh()}
        tz={activity.tz}
        showRepository={multiRepo}
        ambiguousNames={activity.ambiguousNames}
        collaborationIndex={activity.collaborationIndex}
      />

      <footer className="text-caption text-muted-foreground">
        <p>{t(($) => $.pipeline.footer_data_as_of, { time: footerTime })}</p>
        {activity.partial ? <p className="text-warning">{t(($) => $.truncated)}</p> : null}
      </footer>
    </div>
  );
}
