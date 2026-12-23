"use client";

import { Fragment, useState } from "react";
import { toast } from "sonner";
import type { BuildDeployment, BuildDurationStats } from "@multica/core/resources";
import { useWorkspaceId } from "@multica/core/hooks";
import { Copy, Rocket } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Spinner } from "@multica/ui/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { copyText } from "@multica/ui/lib/clipboard";
import { TablePager } from "../../common/table-pager";
import { TeachingEmptyState } from "../../explain";
import { useBoardsT } from "../i18n";
import { useLocale } from "../../i18n/use-locale";
import { calendarDateInTz, formatActivityClock } from "../../resources/activity-time";
import { EllipsisText } from "../ellipsis-text";
import { BoardHelpTooltip } from "../board-help-tooltip";
import { pipelinePage } from "./pipeline-board-model";
import { DEFAULT_PIPELINE_PAGE_SIZE, PIPELINE_PAGE_SIZES, type PipelinePageSize } from "./pipeline-page-size";
import { deploymentStatusClass } from "./pipeline-summary-strip";

function formatTime(iso: string | null | undefined, tz: string, locale: string): string {
  if (!iso || iso.startsWith("0001-01-01")) return "—";
  return `${calendarDateInTz(iso, tz)} ${formatActivityClock(iso, locale, tz)}`;
}

/** `4m12s` style wall time; null while a build is still running or times are unusable. */
export function formatBuildDuration(
  startedAt: string,
  finishedAt: string | null | undefined,
): string | null {
  if (!finishedAt || finishedAt.startsWith("0001-01-01")) return null;
  const ms = Date.parse(finishedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

/** Matches the server's buildDeploymentStaleAfter. */
const BUILD_STALE_MS = 2 * 60 * 60 * 1000;

/**
 * A deploy that stopped while it was still queued: it failed without a build.
 * Starting a queued build moves started_at and names the head it builds, so
 * neither has changed on such a row.
 */
export function neverBuilt(row: BuildDeployment): boolean {
  return row.status === "failed" && !row.batch_head_sha && row.started_at === row.queued_at;
}

/**
 * The build the "building" badge stands for: the newest record that reached
 * the build step, while it is still building and started recently. Deploys
 * that queued behind it, or never built because a later build carried them or
 * they stopped while waiting, sort above it and are skipped. An older row left in "building" by a deploy
 * that died before reporting finish must not keep the badge up.
 */
export function activeBuild(records: BuildDeployment[], now: number): BuildDeployment | null {
  const newest = records.find(
    (row) => row.status !== "queued" && row.status !== "superseded" && !neverBuilt(row),
  );
  if (!newest || newest.status !== "building") return null;
  const started = Date.parse(newest.started_at);
  if (!Number.isFinite(started) || now - started > BUILD_STALE_MS) return null;
  return newest;
}

/**
 * The build that is live: the one the backend names, else (an older backend)
 * the newest succeeded build among the listed rows.
 */
export function liveBuild(
  records: BuildDeployment[],
  reported: BuildDeployment | null | undefined,
): BuildDeployment | null {
  return (
    reported ??
    records.find((row) => row.status === "succeeded" && row.deployed_at) ??
    records.find((row) => row.status === "succeeded") ??
    null
  );
}

/** Newest first; a broken release stays in time order rather than pinned up. */
export function sortDeployments(records: BuildDeployment[]): BuildDeployment[] {
  return [...records].sort((a, b) => b.started_at.localeCompare(a.started_at));
}

/** How many deploys are waiting for the release lock. */
export function queuedCount(records: BuildDeployment[]): number {
  return records.filter((row) => row.status === "queued").length;
}

/**
 * The queued records one build carried: each points at the build that took
 * its commit live. They supply the "+N commits" hover with SHA, subject and
 * author per passenger.
 */
export function busPassengers(records: BuildDeployment[], row: BuildDeployment): BuildDeployment[] {
  return records.filter((record) => record.superseded_by === row.id);
}

/** The build that carried a superseded row live, when it is on the board. */
export function carriedByRow(
  records: BuildDeployment[],
  row: BuildDeployment,
): BuildDeployment | null {
  if (!row.superseded_by) return null;
  return records.find((record) => record.id === row.superseded_by) ?? null;
}

/**
 * The "+N" a build row shows: how many commits it carried past the previous
 * build, falling back to the passengers linked to it when the deploy did not
 * report a count.
 */
export function busCommitCount(row: BuildDeployment, passengers: BuildDeployment[]): number {
  if (row.batch_commit_count > 1) return row.batch_commit_count;
  if (passengers.length > 0) return passengers.length + 1;
  return 0;
}

/** "abc1234 fix the outage（Ada）" per queued record a build carried. */
function passengerLines(passengers: BuildDeployment[]): string[] {
  return passengers.map((record) => {
    const sha = record.commit_sha ? `${record.commit_sha.slice(0, 7)} ` : "";
    const author = record.commit_author ? `（${record.commit_author}）` : "";
    return `${sha}${record.commit_subject ?? ""}${author}`;
  });
}

/**
 * The hover lines for a build's +N badge: what the deploy reported as the
 * commits this bus carried, falling back to the passengers linked to it when
 * the deploy predates the commit list.
 */
export function busCommitLines(
  row: BuildDeployment,
  passengers: BuildDeployment[],
): string[] {
  if (row.batch_commits && row.batch_commits.length > 0) {
    return row.batch_commits.map((commit) => {
      const sha = commit.sha ? `${commit.sha.slice(0, 7)} ` : "";
      const author = commit.author ? `（${commit.author}）` : "";
      return `${sha}${commit.subject ?? ""}${author}`;
    });
  }
  return passengerLines(passengers);
}

export function PipelineCicdPanel({
  deployments,
  awaitingDeploys,
  durationStats,
  isError,
  isLoading,
  onRetry,
  filtered,
  tz,
}: {
  deployments: BuildDeployment[] | undefined;
  /**
   * Commits on the main branch that the newest live build predates; null when
   * the selection does not cover the deployed repository or nothing is live
   * yet, in which case the line says nothing rather than claims "all clear".
   */
  awaitingDeploys?: number | null;
  /** Typical / fastest / slowest successful build over all history. */
  durationStats?: BuildDurationStats | null;
  isError?: boolean;
  isLoading?: boolean;
  onRetry?: () => void;
  /** The list is narrowed to one repository by the board's filter. */
  filtered?: boolean;
  tz: string;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const records = deployments ?? [];
  const building = activeBuild(records, Date.now());
  const groups = sortDeployments(records).map((row) => [row]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PipelinePageSize>(DEFAULT_PIPELINE_PAGE_SIZE);
  const paged = pipelinePage(groups, page, pageSize);

  return (
    <section id="pipeline-cicd-section" className="overflow-hidden rounded-xl border bg-card scroll-mt-3">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <h3 className="text-label font-medium">{t(($) => $.pipeline.cicd_title)}</h3>
        {building ? (
          <span className="inline-flex h-4.5 items-center rounded-full bg-warning/15 px-1.5 text-caption text-warning">
            {t(($) => $.pipeline.cicd_building)}
          </span>
        ) : null}
        <BusStatusLine records={records} building={building} />
        {records.length > 0 ? <BusHelp stats={durationStats} /> : null}
        <DurationFigures stats={durationStats} />
      </div>
      {isError ? (
        <div role="alert" className="flex flex-col items-center gap-2 px-4 py-8 text-center text-caption text-muted-foreground">
          <p>{t(($) => $.pipeline.cicd_load_failed)}</p>
          {onRetry ? (
            <Button variant="outline" size="sm" onClick={onRetry}>
              {t(($) => $.retry)}
            </Button>
          ) : null}
        </div>
      ) : isLoading ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">
          {t(($) => $.pipeline.cicd_loading)}
        </p>
      ) : records.length === 0 && filtered ? (
        <div className="space-y-1 px-4 py-8 text-center text-caption text-muted-foreground">
          <p>{t(($) => $.pipeline.cicd_empty_filtered)}</p>
          <p>{t(($) => $.pipeline.cicd_empty_filtered_hint)}</p>
        </div>
      ) : records.length === 0 ? (
        <NoBuildsState />
      ) : (
        <>
          <AwaitingDeploysLine count={awaitingDeploys} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-290 table-fixed border-collapse text-caption">
              {/* Fixed layout makes the column widths binding: under auto layout
                  a long commit subject widened the table instead of truncating.
                  The commit column has no width and takes the space the sized
                  columns leave, so the subject gets the room the version never
                  needed; `min-w-290` keeps it about 230px wide at the minimum
                  before the wrapper scrolls horizontally. */}
              <colgroup>
                {/* Wide enough for the version plus its "+N commits" chip
                    (measured 163px); the commit column stays the flexible one. */}
                <col className="w-44" />
                <col />
                <col className="w-28" />
                <col className="w-30" />
                <col className="w-30" />
                <col className="w-40" />
                <col className="w-36" />
                <col className="w-20" />
              </colgroup>
              <thead>
                <tr className="border-y border-border text-left text-muted-foreground">
                  <th className="px-4 py-2 font-medium">{t(($) => $.pipeline.cicd_col_version)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_commit)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_status)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_author)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_branch)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_image)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.cicd_col_started_at)}</th>
                  <th className="px-4 py-2 text-right font-medium">{t(($) => $.pipeline.cicd_col_duration)}</th>
                </tr>
              </thead>
              <tbody>
                {paged.rows.map((group) => {
                  const row = group[0]!;
                  const passengers = busPassengers(records, row);
                  const batchCount = busCommitCount(row, passengers);
                  const carried = carriedByRow(records, row);
                  return (
                    <Fragment key={row.id}>
                      <tr
                        id={`build-row-${row.id}`}
                        className={cn(
                          "border-b last:border-b-0 hover:bg-surface-hover",
                          row.status === "failed" && "bg-destructive/5",
                        )}
                      >
                        <td className="whitespace-nowrap px-4 py-2 font-mono font-medium">
                          {row.version}
                          {batchCount > 1 ? (
                            <BoardHelpTooltip
                              title={t(($) => $.pipeline.cicd_batch_tip, { count: batchCount })}
                              items={busCommitLines(row, passengers)}
                              trigger={
                                <button
                                  type="button"
                                  aria-label={t(($) => $.pipeline.cicd_batch_tip, {
                                    count: batchCount,
                                  })}
                                  // eslint-disable-next-line no-restricted-syntax -- count chip: a named exception, counts stay round
                                  className="ml-1.5 inline-flex h-4.5 items-center rounded-full bg-surface-hover px-1.5 font-sans font-medium text-caption text-muted-foreground"
                                >
                                  {t(($) => $.pipeline.cicd_batch_commits, { count: batchCount })}
                                </button>
                              }
                            />
                          ) : null}
                        </td>
                        <td className="px-3 py-2 font-mono">
                          <EllipsisText
                            content={
                              row.commit_sha
                                ? `${row.commit_sha.slice(0, 7)}${row.commit_subject ? ` ${row.commit_subject}` : ""}`
                                : "—"
                            }
                          />
                        </td>
                        <td className="px-3 py-2">
                          {row.status === "failed" ? (
                            row.failure_reason ? (
                              <Tooltip>
                                <TooltipTrigger render={<Badge variant="destructive" />}>
                                  {t(($) => $.pipeline.cicd_status.failed)}
                                </TooltipTrigger>
                                <TooltipContent side="top">
                                  {row.failure_reason === "build_stalled"
                                    ? t(($) => $.pipeline.cicd_failure_stalled)
                                    : row.failure_reason}
                                </TooltipContent>
                              </Tooltip>
                            ) : (
                              <Badge variant="destructive">
                                {t(($) => $.pipeline.cicd_status.failed)}
                              </Badge>
                            )
                          ) : (
                            <span
                              className={cn(
                                "inline-flex h-4.5 items-center whitespace-nowrap rounded-md px-1.5 text-caption",
                                deploymentStatusClass(row.status),
                              )}
                            >
                              {row.status === "building" ? (
                                // The build is really running, so the label
                                // spins; the status word beside it carries the
                                // meaning for assistive tech, so the icon is
                                // silent. "Queued" only waits: a still dot.
                                <Spinner
                                  aria-hidden="true"
                                  role="presentation"
                                  className="mr-1 size-3"
                                  strokeWidth={2.5}
                                />
                              ) : row.status === "queued" ? (
                                <span
                                  aria-hidden="true"
                                  className="mr-1 size-1.5 rounded-full bg-current"
                                />
                              ) : null}
                              {t(($) => $.pipeline.cicd_status[row.status])}
                            </span>
                          )}
                          {row.is_express ? <ExpressChip downgraded={row.express_downgraded} /> : null}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          <EllipsisText content={row.commit_author || "—"} />
                        </td>
                        <td className="px-3 py-2 font-mono text-muted-foreground">
                          <EllipsisText content={row.branch || "—"} />
                        </td>
                        <td className="px-3 py-2 font-mono text-muted-foreground">
                          <EllipsisText content={row.image || "—"} />
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-muted-foreground tabular-nums">
                          {formatTime(row.started_at, tz, locale)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2 text-right font-mono text-muted-foreground tabular-nums">
                          {row.status === "queued" || row.status === "superseded" || neverBuilt(row)
                            ? "—"
                            : (formatBuildDuration(row.started_at, row.finished_at) ?? "—")}
                        </td>
                      </tr>
                      {row.status === "superseded" && carried ? (
                        <tr className="border-b last:border-b-0">
                          <td colSpan={8} className="px-4 pt-0 pb-2 text-caption text-muted-foreground">
                            <button
                              type="button"
                              className="hover:text-foreground hover:underline"
                              onClick={() =>
                                document
                                  .getElementById(`build-row-${carried.id}`)
                                  ?.scrollIntoView({ block: "center" })
                              }
                            >
                              {t(($) => $.pipeline.cicd_superseded_by, { version: carried.version })}
                            </button>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <TablePager
            page={paged.page}
            pageSize={pageSize}
            total={groups.length}
            pageSizeOptions={PIPELINE_PAGE_SIZES}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size as PipelinePageSize);
              setPage(1);
            }}
            ariaLabel={t(($) => $.pipeline.cicd_pager_label)}
          />
        </>
      )}
    </section>
  );
}

/**
 * The line under the block title. It used to repeat the live version, deploy
 * time and status — all of which the summary card above already shows. It now
 * answers the question that card cannot: is everything on the main branch
 * live? Work still waiting is the one thing worth a reader's attention here,
 * so it gets the "needs attention" colour (amber, not the error red: nothing
 * is broken). When everything is live it settles to a quiet confirmation.
 * Silent when there is no live build to compare against.
 */
function AwaitingDeploysLine({ count }: { count?: number | null }) {
  const { t } = useBoardsT();
  if (count == null) return null;
  if (count > 0) {
    const label = t(($) => $.pipeline.cicd_pending_deploy, { count });
    return (
      <p className="px-4 pt-1 pb-2 text-caption">
        <BoardHelpTooltip
          title={label}
          items={[
            t(($) => $.pipeline.cicd_pending_deploy_tip),
            t(($) => $.pipeline.cicd_pending_deploy_caveat),
          ]}
          trigger={
            <span
              tabIndex={0}
              className="inline-flex h-4.5 cursor-help items-center rounded-full bg-warning-soft px-1.5 text-warning outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {label}
            </span>
          }
        />
      </p>
    );
  }
  return (
    <p className="px-4 pt-1 pb-2 text-caption text-muted-foreground">
      {t(($) => $.pipeline.cicd_pending_deploy_none)}
    </p>
  );
}

/**
 * The one-line deploy state beside the block title: what the running build
 * carries and how many more are waiting. It names the mechanism plainly
 * ("this build", "queued") rather than the internal "bus" metaphor, and never
 * repeats a prefix — one clause per fact, joined by a middot.
 */
function BusStatusLine({
  records,
  building,
}: {
  records: BuildDeployment[];
  building: BuildDeployment | null;
}) {
  const { t } = useBoardsT();
  if (records.length === 0) return null;
  const queued = queuedCount(records);
  if (building) {
    const carried = building.batch_commit_count;
    if (carried <= 1 && queued === 0) return null;
    const parts: string[] = [];
    if (carried > 1) parts.push(t(($) => $.pipeline.cicd_bus_building, { count: carried }));
    if (queued > 0) parts.push(t(($) => $.pipeline.cicd_bus_queued_while_building, { count: queued }));
    return <span className="text-caption text-muted-foreground">{parts.join(' · ')}</span>;
  }
  if (queued > 0) {
    return (
      <span className="text-caption text-muted-foreground">
        {t(($) => $.pipeline.cicd_bus_queued, { count: queued })}
        <span aria-hidden> · </span>
        {t(($) => $.pipeline.cicd_bus_next)}
      </span>
    );
  }
  // Nothing building, nothing waiting: say nothing. The rules, including the
  // express lane, live in the help tooltip beside the title.
  return null;
}

/**
 * The rules beside the block title: what the merge window and the express
 * lane do, and how the duration figures are counted. Explanation only —
 * nothing here triggers a deploy.
 */
function BusHelp({ stats }: { stats?: BuildDurationStats | null }) {
  const { t } = useBoardsT();
  const statsLine = t(($) => $.pipeline.cicd_help_stats);
  return (
    <BoardHelpTooltip
      title={t(($) => $.pipeline.cicd_help_title)}
      align="start"
      items={[
        t(($) => $.pipeline.cicd_help_window),
        t(($) => $.pipeline.cicd_help_express),
        stats && stats.express_count > 0
          ? `${statsLine} ${t(($) => $.pipeline.cicd_help_express_count, { count: stats.express_count })}`
          : statsLine,
      ]}
    />
  );
}

/**
 * The chip beside a build's status marking an express ride. Clicking it
 * explains how the build was triggered; a throttled express says it queued
 * normally instead.
 */
function ExpressChip({ downgraded }: { downgraded: boolean }) {
  const { t } = useBoardsT();
  return (
    <BoardHelpTooltip
      title={t(($) => $.pipeline.cicd_express_chip)}
      items={[
        downgraded
          ? t(($) => $.pipeline.cicd_express_downgraded)
          : t(($) => $.pipeline.cicd_express_note),
      ]}
      trigger={
        <button
          type="button"
          // eslint-disable-next-line no-restricted-syntax -- status chip: an existing round pill trigger, unchanged in shape
          className="ml-1.5 inline-flex h-4.5 items-center rounded-full border border-warning/50 px-1.5 text-caption font-medium text-warning"
          aria-label={t(($) => $.pipeline.cicd_express_chip)}
        >
          {t(($) => $.pipeline.cicd_express_chip)}
        </button>
      }
    />
  );
}

/** `4m22s` / `40m00s` / `1h05m` from whole seconds; "—" without a figure. */
export function formatDurationSeconds(seconds: number | null | undefined): string {
  if (seconds == null) return "—";
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  return `${minutes}m${String(secs).padStart(2, "0")}s`;
}

/**
 * The deploy-health summary beside the block title: the typical build (a
 * median, so one slow build cannot speak for the rest), and the fastest and
 * slowest with the version to find them in the table. Hidden until the backend
 * reports a usable sample.
 */
function DurationFigures({ stats }: { stats?: BuildDurationStats | null }) {
  const { t } = useBoardsT();
  if (!stats || stats.samples === 0 || stats.median_seconds == null) return null;
  const label = "text-caption text-muted-foreground";
  const value = "font-mono font-medium tabular-nums text-foreground";
  return (
    <dl className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-caption">
      <div className="flex items-baseline gap-1.5">
        <dt className={label}>{t(($) => $.pipeline.cicd_duration_typical)}</dt>
        <dd className={value}>{formatDurationSeconds(stats.median_seconds)}</dd>
      </div>
      <div className="flex items-baseline gap-1.5">
        <dt className={label}>{t(($) => $.pipeline.cicd_duration_fastest)}</dt>
        <dd className={value}>{formatDurationSeconds(stats.fastest_seconds)}</dd>
        {stats.fastest_version ? (
          <dd className={`${label} font-mono`}>({stats.fastest_version})</dd>
        ) : null}
      </div>
      <div className="flex items-baseline gap-1.5">
        <dt className={label}>{t(($) => $.pipeline.cicd_duration_slowest)}</dt>
        <dd className={value}>{formatDurationSeconds(stats.slowest_seconds)}</dd>
        {stats.slowest_version ? (
          <dd className={`${label} font-mono`}>({stats.slowest_version})</dd>
        ) : null}
      </div>
    </dl>
  );
}

/**
 * No build has been reported at all (the list is not narrowed to one
 * repository). Records come only from the deploy process
 * calling scripts/build-report.sh with the server's shared report token, so
 * there is no settings page to send anyone to: an admin gets the
 * prerequisite and the workspace ID the script needs, a member is told who
 * sets it up.
 */
function NoBuildsState() {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  // copyText falls back to execCommand on plain-http instances, where
  // navigator.clipboard does not exist.
  const copyWorkspaceId = () => {
    void copyText(wsId).then((ok) =>
      ok
        ? toast.success(t(($) => $.pipeline.cicd_workspace_id_copied))
        : toast.error(t(($) => $.pipeline.cicd_workspace_id_copy_failed)),
    );
  };
  return (
    <TeachingEmptyState
      size="compact"
      className="py-8"
      icon={Rocket}
      title={t(($) => $.pipeline.cicd_empty)}
      description={t(($) => $.pipeline.cicd_empty_desc)}
      adminAction={
        <Tooltip disableHoverablePopup={false}>
          <TooltipTrigger
            render={
              <Button variant="outline" size="sm" onClick={copyWorkspaceId}>
                <Copy aria-hidden="true" />
                {t(($) => $.pipeline.cicd_copy_workspace_id)}
              </Button>
            }
          />
          <TooltipContent side="top" className="max-w-xs">
            {t(($) => $.pipeline.cicd_empty_admin_tip)}
          </TooltipContent>
        </Tooltip>
      }
      memberNote={t(($) => $.pipeline.cicd_empty_member)}
    />
  );
}
