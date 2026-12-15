"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { memberListOptions } from "@multica/core/workspace/queries";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { ChevronDown } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import type { IssueWorkflow, Project } from "@multica/core/types";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { SegmentedToggle } from "../../common/segmented-toggle";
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
import { filteredTaskRows, type IssueProjectLookup, type WorkflowScope } from "./task-board-scope";
import { TaskFlowTable } from "./task-flow-table";
import { TaskStaleSection } from "./task-stale-section";
import { TablePager } from "../../common/table-pager";

const GROUPS: StatsGroup[] = ["req", "requester"];
const DURATION_PAGE_SIZES = [10, 20, 50] as const;

export function TaskStatsPanel({
  index,
  nowIso,
  scope,
  workflows,
  projects,
  projectIdOf,
  onOpenIssue,
}: {
  index: CollaborationIndex;
  nowIso: string;
  scope: WorkflowScope;
  workflows: readonly IssueWorkflow[] | undefined;
  projects: readonly Pick<Project, "id" | "workflow_id">[] | undefined;
  projectIdOf?: IssueProjectLookup;
  onOpenIssue: (issueId: string) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const [group, setGroup] = useState<StatsGroup>("req");
  const [durationPage, setDurationPage] = useState(0);
  const [durationPerPage, setDurationPerPage] = useState<(typeof DURATION_PAGE_SIZES)[number]>(10);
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

  const scopedTasks = useMemo(
    () => filteredTaskRows(index, scope, workflows, projects, projectIdOf),
    [index, projectIdOf, projects, scope, workflows],
  );

  const buckets = useMemo(() => buildDeliveryTrendBuckets(index), [index]);
  const rows = useMemo(
    () => buildStatsDurationRows(t, index, group, nowIso, memberDisplayName, scopedTasks),
    [group, index, memberDisplayName, nowIso, scopedTasks, t],
  );

  const durationPageCount = Math.max(1, Math.ceil(rows.length / durationPerPage));
  const safeDurationPage = Math.min(durationPage, durationPageCount - 1);
  const durationSlice = rows.slice(
    safeDurationPage * durationPerPage,
    safeDurationPage * durationPerPage + durationPerPage,
  );

  useEffect(() => {
    setDurationPage(0);
  }, [group]);

  useEffect(() => {
    if (durationPage > durationPageCount - 1) {
      setDurationPage(Math.max(0, durationPageCount - 1));
    }
  }, [durationPage, durationPageCount]);

  const stageName = (columnId: string) => {
    const col = TASK_BOARD_COLUMNS.find((c) => c.id === columnId);
    return col ? t(($) => $.task.columns[col.labelKey as keyof typeof $.task.columns]) : columnId;
  };

  const durationTitle = t(($) => $.task.stats.duration_title[group]);
  const durationCap = t(($) => $.task.stats.duration_cap[group]);
  const nameCol = t(($) => $.task.stats.col_name[group]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2">
        <span className="text-label font-semibold">{t(($) => $.task.stats.legend_title)}</span>
        <TaskDurationSplitLegend />
      </div>

      <TaskFlowTable
        index={index}
        scope={scope}
        workflows={workflows}
        projects={projects}
        projectIdOf={projectIdOf}
        nowIso={nowIso}
      />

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
              <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_split)}</th>
              <th className="px-3 py-2.5 text-right font-medium">
                {t(($) => $.task.stats.col_elapsed[group])}
              </th>
              <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.col_work_pct)}</th>
              <th className="px-3 py-2.5 text-right font-medium">{t(($) => $.task.stats.col_returns)}</th>
              <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.stats.col_status)}</th>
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
          {durationSlice.map((row) => {
            const workTone =
              row.workPct < 5
                ? "text-warning font-semibold"
                : row.workPct >= 25
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground";
            return (
              <tr
                key={row.id}
                className="border-b last:border-b-0 hover:bg-surface-hover"
                tabIndex={group === "req" ? 0 : undefined}
                role={group === "req" ? "button" : undefined}
                onClick={group === "req" ? () => onOpenIssue(row.issueId) : undefined}
                onKeyDown={
                  group === "req"
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onOpenIssue(row.issueId);
                        }
                      }
                    : undefined
                }
              >
                <td className="px-3 py-2.5 align-top">
                  {group === "req" ? (
                    <span className="block max-w-[18rem] cursor-pointer">
                      <span className="font-mono text-caption font-semibold tabular-nums">{row.identifier}</span>{" "}
                      <span className="text-body font-medium leading-5 [overflow-wrap:anywhere]">{row.name}</span>
                    </span>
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
                    <p className="mt-0.5 text-caption text-muted-foreground">{stageName(row.columnId)}</p>
                  )}
                </td>
              </tr>
            );
          })}
        </BoardTableScroll>
        {rows.length > 0 ? (
          <TablePager
            page={safeDurationPage + 1}
            pageSize={durationPerPage}
            total={rows.length}
            pageSizeOptions={DURATION_PAGE_SIZES}
            onPageChange={(next) => setDurationPage(next - 1)}
            onPageSizeChange={(size) => {
              setDurationPerPage(size as (typeof DURATION_PAGE_SIZES)[number]);
              setDurationPage(0);
            }}
            ariaLabel={t(($) => $.task.stats.duration_pager_label)}
          />
        ) : null}
      </section>

      <TaskStaleSection
        index={index}
        scope={scope}
        workflows={workflows}
        projects={projects}
        projectIdOf={projectIdOf}
        nowIso={nowIso}
        onOpenIssue={onOpenIssue}
      />

      <Collapsible className="overflow-hidden rounded-xl border bg-card" defaultOpen={false}>
        <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left hover:bg-surface-hover">
          <span>
            <span className="text-label font-semibold">{t(($) => $.task.stats.trend_title)}</span>
            <span className="ml-2 text-caption font-normal text-muted-foreground">
              {t(($) => $.task.stats.trend_cap)}
            </span>
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t">
          <TaskStatsTrendChart buckets={buckets} embedded />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}