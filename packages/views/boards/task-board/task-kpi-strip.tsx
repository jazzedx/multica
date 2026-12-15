"use client";

import { useMemo } from "react";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { cn } from "@multica/ui/lib/utils";
import type { CollaborationIndex, TaskRow } from "../boards-model";
import { useBoardsT } from "../i18n";
import { segmentsForRow } from "./task-stats-data";
import { formatWaitSpan } from "./task-board-format";
import { isOpenTask, isStaleTask } from "./task-flow-stats";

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
    const work = rows.filter(isOpenTask);
    let agentMs = 0;
    let totalMs = 0;
    for (const row of work) {
      const s = segmentsForRow(row, nowIso, index);
      agentMs += s.agentMs;
      totalMs += s.agentMs + s.humanMs + s.runtimeMs + s.queueMs;
    }
    let stale = 0;
    for (const row of work) {
      if (isStaleTask(row, nowIso)) stale += 1;
    }
    const done7 = rows.filter((r) => r.issue.status_category === "done").length;
    const workPct = totalMs > 0 ? Math.round((agentMs / totalMs) * 100) : null;
    const avgMs = work.length > 0 ? totalMs / work.length : null;
    return [
      { key: "wip", value: String(work.length), warn: false, tip: t(($) => $.task.kpi.wip_tip) },
      {
        key: "work_pct",
        value: workPct == null ? "—" : `${workPct}%`,
        warn: false,
        tip: t(($) => $.task.kpi.work_pct_tip),
      },
      {
        key: "avg",
        value: avgMs == null ? "—" : formatWaitSpan(avgMs),
        warn: false,
        tip: t(($) => $.task.kpi.avg_tip),
      },
      { key: "done7", value: String(done7), warn: false, tip: t(($) => $.task.kpi.done7_tip) },
      { key: "stale", value: String(stale), warn: stale > 0, tip: t(($) => $.task.kpi.stale_tip) },
    ] as const;
  }, [index, nowIso, rows, t]);

  return (
    <div
      className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border @md:grid-cols-3 @2xl:grid-cols-5"
      role="list"
      aria-label={t(($) => $.task.kpi.aria)}
    >
      {kpis.map((k) => (
        <TruncatedTooltip key={k.key} content={k.tip}>
          <div role="listitem" className="flex min-w-0 flex-col gap-0.5 bg-card px-3 py-2.5" tabIndex={0}>
            <span className="text-caption text-muted-foreground">{t(($) => $.task.kpi[k.key])}</span>
            <span
              className={cn(
                "font-mono text-title-sm font-semibold tabular-nums",
                k.warn ? "text-warning" : "text-foreground",
              )}
            >
              {k.value}
            </span>
          </div>
        </TruncatedTooltip>
      ))}
    </div>
  );
}
