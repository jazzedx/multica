"use client";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { ChevronDown } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { BoardTableScroll } from "../board-table-scroll";
import { formatWaitSpan } from "./task-board-format";
import {
  columnAverage,
  sumSegments,
  valueTone,
  type StageAggregateRow,
} from "./task-stage-data";
import { StageTag } from "./task-stage-tag";
import { ToneValue } from "./task-stage-value";

/** 工序 × 原因: each stage's time split across the four reason bands. */
export function TaskStageMatrix({
  aggregates,
  stageLabel,
}: {
  aggregates: readonly StageAggregateRow[];
  stageLabel: (statusKey: string) => string;
}) {
  const { t } = useBoardsT();
  const rows = aggregates.filter((a) => a.durationMs > 0);
  const totalMs = rows.reduce((sum, a) => sum + a.durationMs, 0);
  const reasonTotalOf = (row: StageAggregateRow) => sumSegments(row.reasons);
  const pctOf = (row: StageAggregateRow, ms: number) => {
    const total = reasonTotalOf(row);
    return total > 0 ? (ms / total) * 100 : null;
  };
  const avgPct = {
    agent: columnAverage(rows.map((r) => pctOf(r, r.reasons.agentMs))),
    human: columnAverage(rows.map((r) => pctOf(r, r.reasons.humanMs))),
    runtime: columnAverage(rows.map((r) => pctOf(r, r.reasons.runtimeMs))),
    queue: columnAverage(rows.map((r) => pctOf(r, r.reasons.queueMs))),
  };

  return (
    <Collapsible className="overflow-hidden rounded-xl border bg-card" defaultOpen={false}>
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left hover:bg-surface-hover">
        <span>
          <span className="text-label font-semibold">{t(($) => $.task.stats.matrix_title)}</span>
          <span className="ml-2 text-caption font-normal text-muted-foreground">
            {t(($) => $.task.stats.matrix_cap)}
          </span>
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t">
        {rows.length === 0 ? (
          <p className="px-4 py-8 text-center text-caption text-muted-foreground">
            {t(($) => $.task.stats.stage_empty)}
          </p>
        ) : (
          <BoardTableScroll
            tableClassName="min-w-[40rem]"
            colGroup={
              <colgroup>
                <col className="w-[24%]" />
                <col className="w-[13%]" />
                <col className="w-[13%]" />
                <col className="w-[13%]" />
                <col className="w-[13%]" />
                <col className="w-[24%]" />
              </colgroup>
            }
            headerRow={
              <>
                <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_stage)}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.legend_agent)}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.legend_human)}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.legend_runtime)}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.legend_queue)}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.matrix_col_total)}</th>
              </>
            }
          >
            {rows.map((row) => {
              const cell = (ms: number, average: number | null) => {
                const raw = pctOf(row, ms);
                if (raw == null || ms <= 0) {
                  return <span className="text-muted-foreground">—</span>;
                }
                return (
                  <ToneValue tone={valueTone(raw, average)} className="tabular-nums">
                    {Math.round(raw)}%
                  </ToneValue>
                );
              };
              return (
                <tr key={row.statusKey} className="border-b last:border-b-0">
                  <td className="px-3 py-2.5">
                    <span className="text-body font-medium">{stageLabel(row.statusKey)}</span>
                    {row.bottleneck ? (
                      <StageTag>{t(($) => $.task.stats.bottleneck)}</StageTag>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 text-right text-muted-foreground">
                    {cell(row.reasons.agentMs, avgPct.agent)}
                  </td>
                  <td className="px-3 py-2.5 text-right text-muted-foreground">
                    {cell(row.reasons.humanMs, avgPct.human)}
                  </td>
                  <td className="px-3 py-2.5 text-right text-muted-foreground">
                    {cell(row.reasons.runtimeMs, avgPct.runtime)}
                  </td>
                  <td className="px-3 py-2.5 text-right text-muted-foreground">
                    {cell(row.reasons.queueMs, avgPct.queue)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-foreground">
                    {formatWaitSpan(row.durationMs)}
                  </td>
                </tr>
              );
            })}
            <tr className="border-t bg-muted/40 font-medium">
              <td className="px-3 py-2.5">{t(($) => $.task.stats.total)}</td>
              <td className="px-3 py-2.5 text-right text-muted-foreground">—</td>
              <td className="px-3 py-2.5 text-right text-muted-foreground">—</td>
              <td className="px-3 py-2.5 text-right text-muted-foreground">—</td>
              <td className="px-3 py-2.5 text-right text-muted-foreground">—</td>
              <td className={cn("px-3 py-2.5 text-right font-mono tabular-nums")}>
                {formatWaitSpan(totalMs)}
              </td>
            </tr>
          </BoardTableScroll>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
