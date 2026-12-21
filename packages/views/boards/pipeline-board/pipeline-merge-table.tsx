"use client";

import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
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
  onRetry?: () => void;
  tz: string;
  showRepository?: boolean;
  ambiguousNames: ReadonlySet<string>;
  collaborationIndex: CollaborationIndex | null;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();

  const renderRow = (row: Row) => {
    const at = "mergedAt" in row ? row.mergedAt : row.createdAt;
    const day = calendarDateInTz(at, tz);
    const clock = formatActivityClock(at, locale, tz);
    const waiting = "mergedAt" in row ? null : row.waitHours;
    return (
      <tr key={row.key} className="border-b last:border-b-0 hover:bg-surface-hover">
        <td className="whitespace-nowrap px-4 py-2 text-muted-foreground tabular-nums">
          {day} {clock}
          {waiting != null ? (
            <span
              className={cn(
                "ml-2",
                waiting > SLOW_MERGE_HOURS ? "font-medium text-warning" : "text-faint-foreground",
              )}
            >
              {t(($) => $.pipeline.open_wait_prefix, { time: formatDurationHours(waiting) })}
            </span>
          ) : null}
        </td>
        {showRepository ? (
          <td className="max-w-[10rem] px-3 py-2 text-muted-foreground">
            <PipelineRepositoryCell
              name={row.repositoryName}
              provider={row.repositoryProvider}
              ambiguous={row.repositoryName != null && ambiguousNames.has(row.repositoryName)}
            />
          </td>
        ) : null}
        <td className="max-w-[280px] px-3 py-2">
          <TruncatedTooltip content={`#${row.number} ${row.title}`}>
            <span className="block min-w-0 truncate">
              <span className="font-mono font-semibold">#{row.number}</span>{" "}
              <span>{row.title}</span>
            </span>
          </TruncatedTooltip>
        </td>
        <td className="px-3 py-2">
          <PipelineOriginChip origin={row.origin} />
        </td>
        <td className="max-w-[10rem] px-3 py-2">
          {handlerLabel(row.origin, row.author, (name) =>
            t(($) => $.pipeline.handler_agent_via, { name }),
          )}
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

  return (
    <section id="pipeline-merge-section" className="overflow-hidden rounded-xl border bg-card scroll-mt-3">
      <Tabs
        value={tab}
        onValueChange={(value) => onTabChange(value === "open" ? "open" : "merged")}
        className="gap-0"
      >
        <div className="flex items-center gap-3 px-4 pt-2">
          <h3 className="text-label font-semibold">{t(($) => $.pipeline.merges_title)}</h3>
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
              {t(($) => $.pipeline.merged_empty)}
            </p>
          ) : (
            <div
              className={cn(
                "overflow-x-auto",
                merges.length > 12 && "max-h-[min(70vh,520px)] overflow-y-auto",
              )}
            >
              <table className="w-full min-w-[760px] border-collapse text-caption">
                <thead className="sticky top-0 z-1 bg-card shadow-[0_1px_0_var(--border)]">{head}</thead>
                <tbody>{merges.map(renderRow)}</tbody>
              </table>
            </div>
          )}
          {pager}
        </TabsContent>
        <TabsContent value="open">
          {openError ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-caption text-muted-foreground">
              <p>{t(($) => $.pipeline.open_load_failed)}</p>
              {onRetry ? (
                <button
                  type="button"
                  className="text-brand hover:underline"
                  onClick={() => onRetry()}
                >
                  {t(($) => $.retry)}
                </button>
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
              <table className="w-full min-w-[760px] border-collapse text-caption">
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
