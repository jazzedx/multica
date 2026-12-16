"use client";

import { useCallback, useMemo } from "react";
import type { IssueWorkflow } from "@multica/core/types";
import { useWorkspaceId } from "@multica/core/hooks";
import { cn } from "@multica/ui/lib/utils";
import type { CollaborationIndex, TaskRow } from "../boards-model";
import { useStatusLabel } from "../../issues/utils/status-label";
import { useBoardsT } from "../i18n";
import { workflowForScope, type WorkflowScope } from "./task-board-scope";
import { TaskDurationSplitBar } from "./task-duration-split-bar";
import { BoardTableScroll } from "../board-table-scroll";
import { buildFlowMetrics, formatWaitSpan, type FlowMetricsRow } from "./task-flow-stats";
export function TaskFlowTable({
  index,
  scope,
  workflows,
  scopedTasks,
  nowIso,
}: {
  index: CollaborationIndex;
  scope: WorkflowScope;
  workflows: readonly IssueWorkflow[] | undefined;
  scopedTasks: TaskRow[];
  nowIso: string;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId() ?? "";
  const statusLabel = useStatusLabel(wsId);
  const metrics = useMemo(
    () => buildFlowMetrics(index, scope, workflows, nowIso, scopedTasks),
    [index, nowIso, scopedTasks, scope, workflows],
  );

  const wf = workflowForScope(scope, workflows);
  const cap = !wf
    ? t(($) => $.task.flow.cap_all)
    : t(($) => $.task.flow.cap_workflow, {
        name: wf?.name ?? "—",
        count: metrics.length,
      });

  const stepLabel = useCallback(
    (row: FlowMetricsRow) => {
      if (row.flow.kind === "step") return statusLabel(row.flow.statusKey);
      const key = row.flow.key;
      return t(($) => $.task.flow.category[key]);
    },
    [statusLabel, t],
  );

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="px-4 pt-3">
        <h3 className="text-label font-semibold">{t(($) => $.task.flow.title)}</h3>
        <p className="text-caption text-muted-foreground">{cap}</p>
      </div>
      <BoardTableScroll
        tableClassName="min-w-[48rem]"
        colGroup={
          <colgroup>
            <col className="w-[18%]" />
            <col className="w-[8%]" />
            <col className="w-[24%]" />
            <col className="w-[12%]" />
            <col className="w-[12%]" />
            <col className="w-[10%]" />
            <col className="w-[10%]" />
          </colgroup>
        }
        headerRow={
          <>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.flow.col_step)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.flow.col_wip)}</th>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_split)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.flow.col_avg)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.flow.col_max)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.col_returns)}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.flow.col_stale)}</th>
          </>
        }
      >
        {metrics.map((row) => {
          const total =
            row.avgSegments == null
              ? 0
              : row.avgSegments.agentMs +
                row.avgSegments.humanMs +
                row.avgSegments.runtimeMs +
                row.avgSegments.queueMs;
          return (
            <tr
              key={row.flow.kind === "step" ? row.flow.statusKey : row.flow.key}
              className="border-b last:border-b-0"
            >
              <td className="px-3 py-2.5 align-top">
                <span className="text-body font-medium">{stepLabel(row)}</span>
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">{row.wip || "—"}</td>
              <td className="px-3 py-2.5">
                {row.flow.isDone && row.doneCount != null ? (
                  <span className="text-caption text-muted-foreground">
                    {t(($) => $.task.flow.done_window, { count: row.doneCount })}
                  </span>
                ) : row.avgSegments && total > 0 ? (
                  <TaskDurationSplitBar segments={row.avgSegments} />
                ) : (
                  "—"
                )}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
                {row.avgSegments && total > 0 ? formatWaitSpan(total) : "—"}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
                {row.maxElapsedMs != null ? formatWaitSpan(row.maxElapsedMs) : "—"}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
                {row.returns > 0 ? row.returns : "—"}
              </td>
              <td
                className={cn(
                  "px-3 py-2.5 text-right font-mono tabular-nums",
                  row.staleCount > 0 && "font-semibold text-warning",
                )}
              >
                {row.flow.isDone ? "—" : row.staleCount > 0 ? row.staleCount : "—"}
              </td>
            </tr>
          );
        })}
      </BoardTableScroll>
    </section>
  );
}
