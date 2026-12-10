"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { memberListOptions } from "@multica/core/workspace/queries";
import { useWorkspacePaths } from "@multica/core/paths";
import { taskBoardSearch } from "../board-views";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { cn } from "@multica/ui/lib/utils";
import { SegmentedToggle } from "../../common/segmented-toggle";
import { AppLink } from "../../navigation";
import type { CollaborationIndex } from "../boards-model";
import { useBoardsT } from "../i18n";
import { TASK_BOARD_COLUMNS } from "./columns";
import { formatWaitSpan } from "./task-board-format";
import { TaskDurationSplitBar, TaskDurationSplitLegend } from "./task-duration-split-bar";
import {
  buildDeliveryTrendBuckets,
  buildStatsDurationRows,
  type StatsGroup,
} from "./task-stats-data";
import { TaskStatsTrendChart } from "./task-stats-trend-chart";
import { taskStandingTone } from "./task-relay-text";
import { BoardTableScroll } from "../board-table-scroll";

const GROUPS: StatsGroup[] = ["req", "squad", "iter", "requester"];

export function TaskStatsPanel({
  index,
  nowIso,
}: {
  index: CollaborationIndex;
  nowIso: string;
}) {
  const { t } = useBoardsT();
  const paths = useWorkspacePaths();
  const wsId = useWorkspaceId();
  const [group, setGroup] = useState<StatsGroup>("req");
  const { data: members = [] } = useQuery(memberListOptions(wsId));

  const memberDisplayName = useCallback(
    (userId: string) => {
      const member = members.find((m) => m.user_id === userId);
      if (!member) return undefined;
      const label = member.name?.trim();
      if (label) return label;
      const email = member.email?.trim();
      if (email) return email.split("@")[0] ?? email;
      return undefined;
    },
    [members],
  );

  const buckets = useMemo(() => buildDeliveryTrendBuckets(index), [index]);
  const rows = useMemo(
    () => buildStatsDurationRows(t, index, group, nowIso, memberDisplayName),
    [group, index, memberDisplayName, nowIso, t],
  );

  const stageName = (columnId: string) => {
    const col = TASK_BOARD_COLUMNS.find((c) => c.id === columnId);
    return col ? t(($) => $.task.columns[col.labelKey as keyof typeof $.task.columns]) : columnId;
  };

  const durationTitle = t(($) => $.task.stats.duration_title[group]);
  const durationCap = t(($) => $.task.stats.duration_cap[group]);
  const nameCol = t(($) => $.task.stats.col_name[group]);

  return (
    <div className="space-y-3">
      <TaskStatsTrendChart buckets={buckets} />

      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-col gap-2 px-4 pt-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <h3 className="text-label font-semibold">{durationTitle}</h3>
            <p className="text-caption text-muted-foreground">{durationCap}</p>
          </div>
          <SegmentedToggle
            size="board"
            label={t(($) => $.task.stats.group_label)}
            value={group}
            options={GROUPS.map((key) => [key, t(($) => $.task.stats.groups[key])] as const)}
            onChange={setGroup}
            aria-label={t(($) => $.task.stats.group_label)}
            className="shrink-0 sm:max-w-full"
          />
        </div>
        {group === "squad" || group === "iter" ? (
          <p className="px-4 pb-1 text-caption text-muted-foreground">
            {t(($) => $.task.stats.partial_group)}
          </p>
        ) : null}
        <div className="px-4 pb-2">
          <TaskDurationSplitLegend />
        </div>
        <p className="px-4 pb-2 text-caption text-muted-foreground">
          {t(($) => $.task.stats.snapshot_note)}
        </p>
        <BoardTableScroll
          tableClassName="min-w-[52rem]"
          colGroup={
            <colgroup>
              <col className="w-[22%]" />
              <col className="w-[28%]" />
              <col className="w-[12%]" />
              <col className="w-[10%]" />
              <col className="w-[10%]" />
              <col className="w-[18%]" />
            </colgroup>
          }
          headerRow={
            <>
              <th className="px-3 py-2.5 text-left font-medium">{nameCol}</th>
              <th className="px-3 py-2.5 text-left font-medium">
                {t(($) => $.task.stats.col_split)}
              </th>
              <th className="px-3 py-2.5 text-right font-medium">
                {t(($) => $.task.stats.col_elapsed[group])}
              </th>
              <th className="px-3 py-2.5 text-right font-medium">
                {t(($) => $.task.stats.col_work_pct)}
              </th>
              <th className="px-3 py-2.5 text-right font-medium">
                {t(($) => $.task.stats.col_returns)}
              </th>
              <th className="px-3 py-2.5 text-left font-medium">
                {t(($) => $.task.stats.col_status)}
              </th>
            </>
          }
          footer={
            rows.length === 0 ? (
              <p className="px-4 py-10 text-center text-caption text-muted-foreground">
                {t(($) => $.task.empty)}
              </p>
            ) : null
          }
        >
              {rows.map((row) => {
                const workTone =
                  row.workPct < 5 ? "text-warning font-semibold" : row.workPct >= 25 ? "font-semibold text-foreground" : "text-muted-foreground";
                return (
                  <tr key={row.id} className="border-b last:border-b-0 hover:bg-surface-hover">
                    <td className="px-3 py-2.5 align-top">
                      {group === "req" ? (
                        <AppLink
                          href={`${paths.boards()}${taskBoardSearch("panel", { issueId: row.issueId })}`}
                          className="block max-w-[18rem] text-foreground no-underline outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="font-mono text-caption font-semibold tabular-nums">
                            {row.identifier}
                          </span>{" "}
                          <span className="text-body font-medium leading-5 [overflow-wrap:anywhere]">
                            {row.name}
                          </span>
                        </AppLink>
                      ) : (
                        <span className="text-body font-medium text-foreground">{row.name}</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 align-middle">
                      <TaskDurationSplitBar segments={row.segments} />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
                      {row.elapsedMs > 0 ? formatWaitSpan(row.elapsedMs) : "—"}
                    </td>
                    <td className={cn("px-3 py-2.5 text-right font-mono tabular-nums", workTone)}>
                      {row.elapsedMs > 0 ? `${row.workPct}%` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
                      {row.returns > 0 ? row.returns : "—"}
                    </td>
                    <td className="px-3 py-2.5 align-top">
                      <TruncatedTooltip content={row.statusLabel}>
                        <span
                          className={cn(
                            "block max-w-[15rem] truncate text-body font-medium",
                            taskStandingTone(row.standing),
                          )}
                        >
                          {row.statusLabel}
                        </span>
                      </TruncatedTooltip>
                      {row.groupFooter ? (
                        <p className="mt-0.5 text-caption text-muted-foreground">{row.groupFooter}</p>
                      ) : (
                        <p className="mt-0.5 text-caption text-muted-foreground">
                          {stageName(row.columnId)}
                        </p>
                      )}
                    </td>
                  </tr>
                );
              })}
        </BoardTableScroll>
      </section>
    </div>
  );
}