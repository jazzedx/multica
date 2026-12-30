"use client";

import type { ReactNode } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "../../navigation";
import { cn } from "@multica/ui/lib/utils";
import type { CollaborationIndex } from "../boards-model";
import {
  SLOW_MERGE_HOURS,
  formatDurationHours,
  type PipelineMergeRow,
  type PipelineOpenRow,
  type PipelineOrigin,
} from "./pipeline-board-model";
import { isMulticaOrigin } from "./pipeline-board-model";
import { PipelineLineDelta } from "./pipeline-line-delta";
import { PipelineOriginChip } from "./pipeline-origin-chip";
import { PipelineRepositoryCell } from "./pipeline-repository-cell";
import { PipelineTaskLink } from "./pipeline-task-link";
import { EllipsisText } from "../ellipsis-text";
import { useBoardsT } from "../i18n";
import { useLocale } from "../../i18n/use-locale";
import { calendarDateInTz, formatActivityClock } from "../../resources/activity-time";

export type PipelineMergeTab = "merged" | "open";

/** `智能体（经 {{name}}）` for work that went through a Multica task; the author otherwise. */
export function handlerLabel(
  origin: PipelineOrigin | null,
  author: string,
  agentVia: (name: string) => string,
): string {
  return isMulticaOrigin(origin) ? agentVia(author) : author;
}

type Row = PipelineMergeRow | PipelineOpenRow;

export function PipelineMergeTable({
  tab,
  onTabChange,
  mergedCount,
  openCount,
  merges,
  pager,
  openRows,
  openLoading,
  openError,
  loading,
  onRetry,
  tz,
  showRepository,
  ambiguousNames,
  collaborationIndex,
}: {
  tab: PipelineMergeTab;
  onTabChange: (tab: PipelineMergeTab) => void;
  /** Merges in the window and open requests, before paging. */
  mergedCount: number;
  openCount: number;
  merges: PipelineMergeRow[];
  pager?: ReactNode;
  openRows: PipelineOpenRow[];
  openLoading?: boolean;
  openError?: boolean;
  /** Repositories are still loading, so no rows does not mean no merges. */
  loading?: boolean;
  onRetry?: () => void;
  tz: string;
  showRepository?: boolean;
  ambiguousNames: ReadonlySet<string>;
  collaborationIndex: CollaborationIndex | null;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const paths = useWorkspacePaths();

  const renderRow = (row: Row) => {
    const at = "mergedAt" in row ? row.mergedAt : row.createdAt;
    const href = row.repositoryId && row.sha
      ? paths.repositoryActivity(row.repositoryId, row.sha)
      : null;
    const day = calendarDateInTz(at, tz);
    const clock = formatActivityClock(at, locale, tz);
    const waiting = "mergedAt" in row ? null : row.waitHours;
    const handler = handlerLabel(row.origin, row.author, (name) =>
      t(($) => $.pipeline.handler_agent_via, { name }),
    );
    return (
      <tr key={row.key} className="border-b last:border-b-0 hover:bg-surface-hover">
        <td className="px-4 py-2 text-muted-foreground tabular-nums">
          <span className="whitespace-nowrap">
            {day} {clock}
          </span>
          {waiting != null ? (
            <span
              className={cn(
                "ml-2 whitespace-nowrap",
                waiting > SLOW_MERGE_HOURS ? "font-medium text-warning" : "text-muted-foreground",
              )}
            >
              {t(($) => $.pipeline.open_wait_prefix, { time: formatDurationHours(waiting) })}
            </span>
          ) : null}
        </td>
        {showRepository ? (
          <td className="px-3 py-2 text-muted-foreground">
            <PipelineRepositoryCell
              name={row.repositoryName}
              provider={row.repositoryProvider}
              ambiguous={row.repositoryName != null && ambiguousNames.has(row.repositoryName)}
            />
          </td>
        ) : null}
        <td className="px-3 py-2">
          <TruncatedTooltip content={`#${row.number} ${row.title}`}>
            {href ? (
              <AppLink
                href={href}
                className="block min-w-0 truncate hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="font-mono font-medium">#{row.number}</span>{" "}
                <span>{row.title}</span>
              </AppLink>
            ) : (
              <span className="block min-w-0 truncate">
                <span className="font-mono font-medium">#{row.number}</span>{" "}
                <span>{row.title}</span>
              </span>
            )}
          </TruncatedTooltip>
        </td>
        <td className="px-3 py-2">
          <PipelineOriginChip origin={row.origin} />
        </td>
        <td className="px-3 py-2">
          <EllipsisText content={handler} />
        </td>
        <td className="px-3 py-2">
          <PipelineLineDelta added={row.additions} removed={row.deletions} />
        </td>
        <td className="whitespace-nowrap px-3 py-2">
          {row.taskId ? (
            <PipelineTaskLink taskId={row.taskId} collaborationIndex={collaborationIndex} />
          ) : (
            <span className="text-muted-foreground">{t(($) => $.pipeline.task_none)}</span>
          )}
        </td>
      </tr>
    );
  };

  const head = (
    <tr className="border-b text-left text-muted-foreground">
      <th className="px-4 py-2 font-medium">{t(($) => $.pipeline.col_time)}</th>
      {showRepository ? (
        <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_repo)}</th>
      ) : null}
      <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_mr)}</th>
      <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_origin)}</th>
      <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_handler)}</th>
      <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_delta)}</th>
      <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_task)}</th>
    </tr>
  );

  // Fixed layout is what makes the column widths binding: under auto layout a
  // `w-*` on the cell was only a preference, so a 200-character title widened
  // the whole table instead of truncating. The title column has no width and
  // takes whatever the sized columns leave; `min-w-288` guarantees it at least
  // 280px before the wrapper starts scrolling horizontally.
  const colGroup = (
    <colgroup>
      <col className="w-44" />
      {showRepository ? <col className="w-40" /> : null}
      <col />
      <col className="w-36" />
      <col className="w-36" />
      <col className="w-32" />
      <col className="w-30" />
    </colgroup>
  );

  return (
    <section id="pipeline-merge-section" className="overflow-hidden rounded-xl border bg-card scroll-mt-3">
      <Tabs
        value={tab}
        onValueChange={(value) => onTabChange(value === "open" ? "open" : "merged")}
        className="gap-0"
      >
        <div className="flex items-center gap-3 px-4 pt-2">
          <h3 className="text-label font-medium">{t(($) => $.pipeline.merges_title)}</h3>
        <TabsList variant="line">
          <TabsTrigger value="merged">
            {t(($) => $.pipeline.tab_merged, { count: mergedCount })}
          </TabsTrigger>
          <TabsTrigger value="open">
            {t(($) => $.pipeline.tab_open, { count: openCount })}
          </TabsTrigger>
        </TabsList>
        </div>
        <TabsContent value="merged" className="scroll-mt-3">
          {merges.length === 0 ? (
            <p className="px-4 py-8 text-center text-caption text-muted-foreground">
              {loading ? t(($) => $.pipeline.activity_loading) : t(($) => $.pipeline.merged_empty)}
            </p>
          ) : (
            <div className="overflow-x-auto">
              {/* Header and body are separate tables sharing one colgroup, so
                  the column widths bind identically in both. The header sits
                  above the scrolling body, keeping the vertical scrollbar on
                  the rows only. Both reserve a scrollbar gutter so their
                  content widths match whether or not the body shows a bar. */}
              <div className="overflow-y-auto [scrollbar-gutter:stable]">
                <table className="w-full min-w-288 table-fixed border-collapse text-caption">
                  {colGroup}
                  <thead>{head}</thead>
                </table>
              </div>
              <div
                className={cn(
                  "overflow-y-auto [scrollbar-gutter:stable]",
                  merges.length > 12 && "max-h-[min(70vh,520px)]",
                )}
              >
                <table className="w-full min-w-288 table-fixed border-collapse text-caption">
                  {colGroup}
                  <tbody>{merges.map(renderRow)}</tbody>
                </table>
              </div>
            </div>
          )}
          {pager}
        </TabsContent>
        <TabsContent value="open">
          {openError ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-caption text-muted-foreground">
              <p>{t(($) => $.pipeline.open_load_failed)}</p>
              {onRetry ? (
                <Button variant="outline" size="sm" onClick={() => onRetry()}>
                  {t(($) => $.retry)}
                </Button>
              ) : null}
            </div>
          ) : openLoading ? (
            <p className="px-4 py-8 text-center text-caption text-muted-foreground">
              {t(($) => $.pipeline.open_loading)}
            </p>
          ) : openRows.length === 0 ? (
            <p className="px-4 py-8 text-center text-caption text-muted-foreground">
              {t(($) => $.pipeline.open_none)}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-288 table-fixed border-collapse text-caption">
                {colGroup}
                <thead>{head}</thead>
                <tbody>{openRows.map(renderRow)}</tbody>
              </table>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}
