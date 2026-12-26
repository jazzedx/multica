"use client";

import { cn } from "@multica/ui/lib/utils";
import { BoardAccordionSection } from "../board-accordion-section";
import { useBoardsT } from "../i18n";
import { BoardTableScroll } from "../board-table-scroll";
import { formatWaitSpan } from "./task-board-format";
import {
  columnAverage,
  stageReasonShares,
  valueTone,
  type StageAggregateRow,
  type StageReasonShares,
} from "./task-stage-data";
import { StageTag } from "./task-stage-tag";
import { ToneValue } from "./task-stage-value";

const REASONS = ["agent", "human", "runtime", "queue", "idle"] as const satisfies readonly (keyof StageReasonShares)[];

/** Stage × reason: each stage's time split across the four reason bands and the rest. */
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
  const shares = new Map(rows.map((row) => [row.statusKey, stageReasonShares(row)]));
  const columns = REASONS.map((reason) => ({
    reason,
    average: columnAverage(rows.map((row) => shares.get(row.statusKey)?.[reason])),
  }));

  return (
    <BoardAccordionSection
      title={t(($) => $.task.stats.matrix_title)}
      highlight={t(($) => $.task.stats.matrix_cap)}
      testId="stage-matrix"
    >
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">
          {t(($) => $.task.stats.stage_empty)}
        </p>
      ) : (
        <BoardTableScroll
          tableClassName="min-w-180"
          colGroup={
            <colgroup>
              <col className="w-[22%]" />
              {REASONS.map((reason) => (
                <col key={reason} className="w-[12%]" />
              ))}
              <col className="w-[18%]" />
            </colgroup>
          }
          headerRow={
            <>
              <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_stage)}</th>
              {REASONS.map((reason) => (
                <th key={reason} className="px-3 py-2.5 text-right font-medium">
                  {t(($) => $.task.stats[`legend_${reason}`])}
                </th>
              ))}
              <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.matrix_col_total)}</th>
            </>
          }
        >
          {rows.map((row) => {
            const share = shares.get(row.statusKey);
            return (
              <tr key={row.statusKey} className="border-b last:border-b-0">
                <td className="px-3 py-2.5">
                  <span className="text-body font-medium">{stageLabel(row.statusKey)}</span>
                  {row.bottleneck ? (
                    <StageTag>{t(($) => $.task.stats.bottleneck)}</StageTag>
                  ) : null}
                </td>
                {columns.map(({ reason, average }) => {
                  const percent = share?.[reason] ?? 0;
                  return (
                    <td key={reason} className="px-3 py-2.5 text-right text-muted-foreground">
                      {percent > 0 ? (
                        <ToneValue tone={valueTone(percent, average)} className="tabular-nums">
                          {percent}%
                        </ToneValue>
                      ) : (
                        "—"
                      )}
                    </td>
                  );
                })}
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-foreground">
                  {formatWaitSpan(row.durationMs)}
                </td>
              </tr>
            );
          })}
          <tr className="border-t bg-muted/40 font-medium">
            <td className="px-3 py-2.5">{t(($) => $.task.stats.total)}</td>
            {REASONS.map((reason) => (
              <td key={reason} className="px-3 py-2.5 text-right text-muted-foreground">—</td>
            ))}
            <td className={cn("px-3 py-2.5 text-right font-mono tabular-nums")}>
              {formatWaitSpan(totalMs)}
            </td>
          </tr>
        </BoardTableScroll>
      )}
    </BoardAccordionSection>
  );
}
