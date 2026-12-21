"use client";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { ChevronDown } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { BoardTableScroll } from "../board-table-scroll";
import { formatWaitSpan } from "./task-board-format";
import { sumSegments, type StageAggregateRow } from "./task-stage-data";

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
              const reasonTotal = sumSegments(row.reasons);
              const pct = (ms: number) =>
                reasonTotal > 0 && ms > 0 ? `${Math.round((ms / reasonTotal) * 100)}%` : "—";
              return (
                <tr key={row.statusKey} className="border-b last:border-b-0">
                  <td className="px-3 py-2.5">
                    <span className="text-body font-medium">{stageLabel(row.statusKey)}</span>
                    {row.bottleneck ? (
                      <span className="ml-1.5 rounded-xs bg-muted px-1.5 text-caption text-foreground">
                        {t(($) => $.task.stats.bottleneck)}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                    {pct(row.reasons.agentMs)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                    {pct(row.reasons.humanMs)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                    {pct(row.reasons.runtimeMs)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                    {pct(row.reasons.queueMs)}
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
