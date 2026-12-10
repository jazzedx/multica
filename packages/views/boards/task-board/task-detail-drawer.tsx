"use client";

import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@multica/ui/components/ui/sheet";
import { BoardStatusIcon } from "../board-issue-link";
import { useBoardsT } from "../i18n";
import { AppLink } from "../../navigation";
import { TASK_BOARD_COLUMNS } from "./columns";
import type { TaskBoardEntry } from "./task-board-data";
import { formatWaitSpan, waitMsSince } from "./task-board-format";
import { TaskDurationSplitBar, TaskDurationSplitLegend } from "./task-duration-split-bar";
import { TaskRelayProgress } from "./task-relay-progress";
import { formatTaskRelay, taskStandingTone } from "./task-relay-text";
import { segmentsForRow } from "./task-stats-data";
import type { CollaborationIndex } from "../boards-model";
import { cn } from "@multica/ui/lib/utils";

export function TaskDetailDrawer({
  entry,
  index,
  nowIso,
  open,
  onOpenChange,
}: {
  entry: TaskBoardEntry | null;
  index: CollaborationIndex | null;
  nowIso: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useBoardsT();
  const paths = useWorkspacePaths();
  if (!entry) return null;

  const row = entry.row;
  const standing = row?.standing ?? "backlog";
  const relay = formatTaskRelay(t, row, standing, nowIso);
  const segments = row ? segmentsForRow(row, nowIso, index) : null;
  const stageCol = TASK_BOARD_COLUMNS.find((c) => c.id === entry.columnId);
  const stageLabel = stageCol
    ? t(($) => $.task.columns[stageCol.labelKey as keyof typeof $.task.columns])
    : entry.columnId === "delivered"
      ? t(($) => $.task.list.col_delivered)
      : entry.columnId;
  const elapsedMs = segments
    ? segments.agentMs + segments.humanMs + segments.runtimeMs + segments.queueMs
    : row?.lastActivity
      ? waitMsSince(row.lastActivity, nowIso)
      : 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 sm:max-w-md">
        <SheetHeader className="space-y-2 p-0 text-left">
          <span className="flex items-center gap-1.5 text-caption text-muted-foreground">
            <BoardStatusIcon status={entry.status} className="text-faint-foreground" />
            <span className="font-mono font-semibold tabular-nums text-foreground">{entry.identifier}</span>
          </span>
          <SheetTitle className="text-body font-medium leading-5 [overflow-wrap:anywhere]">
            {entry.title}
          </SheetTitle>
          <p className={cn("text-body font-medium leading-5", taskStandingTone(standing))}>{relay}</p>
          <p className="text-caption text-muted-foreground">{stageLabel}</p>
        </SheetHeader>

        <div className="mt-4 space-y-4 overflow-y-auto">
          <div>
            <p className="mb-2 text-label font-semibold">{t(($) => $.task.drawer.duration_title)}</p>
            {segments ? (
              <>
                <TaskDurationSplitBar segments={segments} className="w-full max-w-none" />
                <p className="mt-1.5 font-mono text-caption tabular-nums text-muted-foreground">
                  {elapsedMs > 0 ? formatWaitSpan(elapsedMs) : "—"}
                </p>
                <TaskDurationSplitLegend className="mt-2" />
                <p className="mt-2 text-caption text-muted-foreground">
                  {t(($) => $.task.stats.snapshot_note)}
                </p>
              </>
            ) : (
              <p className="text-caption text-muted-foreground">{t(($) => $.task.drawer.no_runs)}</p>
            )}
          </div>
          <div>
            <p className="mb-2 text-label font-semibold">{t(($) => $.task.drawer.relay_title)}</p>
            <TaskRelayProgress columnId={entry.columnId} />
          </div>
          <p className="text-caption text-muted-foreground">{t(($) => $.task.drawer.timeline_hint)}</p>
        </div>

        <SheetFooter className="mt-auto border-t pt-4">
          <Button
            type="button"
            className="w-full"
            render={
              <AppLink
                href={paths.issueDetail(
                  issueRouteRef({ id: entry.issueId, identifier: entry.identifier }),
                )}
              />
            }
          >
            {t(($) => $.task.drawer.open_issue)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}