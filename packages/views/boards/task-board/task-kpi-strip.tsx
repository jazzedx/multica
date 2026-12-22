"use client";

import { useMemo } from "react";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { cn } from "@multica/ui/lib/utils";
import type { CollaborationIndex, TaskRow } from "../boards-model";
import { useBoardsT } from "../i18n";
import { formatWaitSpan } from "./task-board-format";
import { isOpenTask, isStaleTask } from "./task-flow-stats";
import { median, rowsCompletedInWindow, taskDeliveryMs } from "./task-stage-data";

export function TaskKpiStrip({
  index,
  rows,
  nowIso,
}: {
  index: CollaborationIndex;
  rows: TaskRow[];
  nowIso: string;
}) {
  const { t } = useBoardsT();
  const kpis = useMemo(() => {
    const doneRows = rowsCompletedInWindow(rows, index);
    const delivered = doneRows
      .map((row) => taskDeliveryMs(row, index, nowIso))
      .filter((ms) => ms > 0);
    const avgMs = delivered.length > 0 ? delivered.reduce((a, b) => a + b, 0) / delivered.length : null;
    const medianMs = median(delivered);
    const wip = rows.filter(isOpenTask).length;
    const stale = rows.filter((row) => isStaleTask(row, nowIso)).length;
    return [
      {
        key: "avg" as const,
        value: avgMs == null ? "—" : formatWaitSpan(avgMs),
        hint: medianMs == null ? "" : t(($) => $.task.kpi.avg_median, { span: formatWaitSpan(medianMs) }),
        warn: false,
        tip: t(($) => $.task.kpi.avg_tip),
      },
      {
        key: "done" as const,
        value: String(doneRows.length),
        hint: t(($) => $.task.kpi.done_hint),
        warn: false,
        tip: t(($) => $.task.kpi.done_tip),
      },
      {
        key: "wip" as const,
        value: String(wip),
        hint: t(($) => $.task.kpi.wip_hint),
        warn: false,
        tip: t(($) => $.task.kpi.wip_tip),
      },
      {
        key: "stale" as const,
        value: String(stale),
        hint: t(($) => $.task.kpi.stale_hint),
        warn: stale > 0,
        tip: t(($) => $.task.kpi.stale_tip),
      },
    ];
  }, [index, nowIso, rows, t]);

  return (
    <div
      className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border @md:grid-cols-4"
      role="list"
      aria-label={t(($) => $.task.kpi.aria)}
    >
      {kpis.map((k) => (
        <TruncatedTooltip key={k.key} content={k.tip}>
          <div role="listitem" className="flex min-w-0 flex-col gap-0.5 bg-card px-3 py-2.5" tabIndex={0}>
            <span className="text-caption text-muted-foreground">{t(($) => $.task.kpi[k.key])}</span>
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span
                className={cn(
                  "text-title-sm font-medium tabular-nums",
                  k.warn ? "text-warning" : "text-foreground",
                )}
              >
                {k.value}
              </span>
              {k.hint ? (
                <span className="text-caption tabular-nums text-muted-foreground">{k.hint}</span>
              ) : null}
            </span>
          </div>
        </TruncatedTooltip>
      ))}
    </div>
  );
}
