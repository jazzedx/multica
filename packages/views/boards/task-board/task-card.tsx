"use client";

import { useReducedMotion } from "@multica/core/appearance";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { cn } from "@multica/ui/lib/utils";
import { Loader2 } from "@multica/ui/icons";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { TaskRow, TaskStanding } from "../boards-model";
import { AppLink } from "../../navigation";
import { BoardStatusIcon } from "../board-issue-link";
import { useBoardsT } from "../i18n";
import { formatWaitSpan, waitMsSince } from "./task-board-format";
import type { TaskBoardEntry } from "./task-board-data";
import { TaskRelayProgress } from "./task-relay-progress";
import { formatTaskRelay, taskStandingTone } from "./task-relay-text";

const STANDING_CARD: Partial<Record<TaskStanding, string>> = {
  attention: "is-failed",
  review: "is-wait",
  running: "is-running",
  queued: "is-queued",
};

const cardSurfaceClass =
  "flex flex-col gap-1 rounded-[10px] border bg-card px-3 py-2.5 text-label outline-none transition-[border-color,background-color] duration-150 hover:border-ring hover:bg-card focus-visible:ring-2 focus-visible:ring-ring";

export function TaskCard({
  entry,
  nowIso,
  density = "column",
  className,
  highlighted,
  onSelect,
}: {
  entry: TaskBoardEntry;
  nowIso: string;
  density?: "column" | "lane";
  className?: string;
  highlighted?: boolean;
  onSelect?: (entry: TaskBoardEntry) => void;
}) {
  const { t } = useBoardsT();
  const paths = useWorkspacePaths();
  const reduceMotion = useReducedMotion();
  const row = entry.row;
  const standing = row?.standing ?? "backlog";
  const relay = relayParts(t, row, standing, nowIso);
  const sub = relaySub(t, row, standing, nowIso);
  const stateClass = STANDING_CARD[standing] ?? "";

  const body = (
    <>
      <span className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
        <BoardStatusIcon status={entry.status} className="text-faint-foreground" />
        <span className="font-mono text-caption font-semibold text-foreground tabular-nums">
          {entry.identifier}
        </span>
      </span>
      <span className="text-body font-medium leading-5 text-foreground [overflow-wrap:anywhere]">
        {entry.title}
      </span>
      <div
        className={cn(
          "flex min-w-0 items-start gap-1.5 text-body font-medium leading-5",
          standing === "running" && "text-brand",
          standing === "review" && "text-warning",
          standing === "attention" && "text-destructive",
          standing === "queued" && "text-info",
          standing !== "running" &&
            standing !== "review" &&
            standing !== "attention" &&
            standing !== "queued" &&
            "text-foreground",
        )}
      >
        {standing === "running" ? (
          <Loader2
            className={cn("mt-0.5 size-3.5 shrink-0", !reduceMotion && "animate-spin")}
            aria-hidden
          />
        ) : null}
        <span className="flex min-w-0 flex-col">
          <span className="line-clamp-2 [overflow-wrap:anywhere]">{relay.primary}</span>
          {relay.secondary ? (
            <span className="line-clamp-2 text-body font-normal text-muted-foreground [overflow-wrap:anywhere]">
              {relay.secondary}
            </span>
          ) : null}
        </span>
      </div>
      {sub && density === "column" ? (
        <p className={cn("line-clamp-2 text-caption leading-[18px] text-muted-foreground", sub.late && "text-warning")}>
          {sub.text}
        </p>
      ) : null}
      {density === "column" ? (
        <div className="mt-0.5 flex min-h-[18px] flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
          <TaskRelayProgress columnId={entry.columnId} className="ml-auto" />
        </div>
      ) : null}
    </>
  );

  const surfaceClass = cn(
    cardSurfaceClass,
    stateClass === "is-running" && "hover:bg-card",
    highlighted && "border-foreground ring-2 ring-ring",
    className,
  );

  if (onSelect) {
    return (
      <div
        role="button"
        tabIndex={0}
        data-standing={standing}
        className={cn(surfaceClass, "cursor-pointer")}
        onClick={() => onSelect(entry)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect(entry);
          }
        }}
        aria-label={`${entry.identifier} ${entry.title}`}
      >
        {body}
      </div>
    );
  }

  return (
    <AppLink
      href={paths.issueDetail(issueRouteRef({ id: entry.issueId, identifier: entry.identifier }))}
      className={cn(surfaceClass, "no-underline")}
      data-standing={standing}
    >
      {body}
    </AppLink>
  );
}

/** Compact single-line row for human lanes (inbox / confirm). */
export function TaskLaneRowItem({
  entry,
  nowIso,
  onSelect,
}: {
  entry: TaskBoardEntry;
  nowIso: string;
  onSelect?: (entry: TaskBoardEntry) => void;
}) {
  const { t } = useBoardsT();
  const paths = useWorkspacePaths();
  const reduceMotion = useReducedMotion();
  const row = entry.row;
  const standing = row?.standing ?? "backlog";
  const relay = formatTaskRelay(t, row, standing, nowIso);

  const rowBody = (
    <>
      <span className="flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
        <BoardStatusIcon status={entry.status} className="text-faint-foreground" />
        <span className="font-mono text-caption font-semibold tabular-nums text-foreground">
          {entry.identifier}
        </span>
      </span>
      <TruncatedTooltip content={entry.title}>
        <span className="min-w-0 flex-1 truncate text-body font-medium leading-5 text-foreground">
          {entry.title}
        </span>
      </TruncatedTooltip>
      <span
        className={cn(
          "flex max-w-[42%] shrink-0 items-center gap-1 text-caption font-medium sm:max-w-[38%]",
          taskStandingTone(standing),
        )}
      >
        {standing === "running" ? (
          <Loader2
            className={cn("size-3.5 shrink-0", !reduceMotion && "animate-spin")}
            aria-hidden
          />
        ) : null}
        <span className="truncate">{relay}</span>
      </span>
    </>
  );

  const rowClass = cn(
    "flex min-h-11 items-center gap-2 rounded-[8px] px-2 py-2 text-label outline-none",
    "transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring",
  );

  if (onSelect) {
    return (
      <button
        type="button"
        data-standing={standing}
        className={cn(rowClass, "w-full cursor-pointer border-0 bg-transparent text-left")}
        onClick={() => onSelect(entry)}
        aria-label={`${entry.identifier} ${entry.title}`}
      >
        {rowBody}
      </button>
    );
  }

  return (
    <AppLink
      href={paths.issueDetail(issueRouteRef({ id: entry.issueId, identifier: entry.identifier }))}
      className={cn(rowClass, "no-underline")}
      data-standing={standing}
    >
      {rowBody}
    </AppLink>
  );
}

function relayParts(
  t: ReturnType<typeof useBoardsT>["t"],
  row: TaskRow | null,
  standing: TaskStanding,
  nowIso: string,
): { primary: string; secondary: string | null } {
  const full = formatTaskRelay(t, row, standing, nowIso);
  const split = full.indexOf(" · ");
  if (split < 0) return { primary: full, secondary: null };
  return { primary: full.slice(0, split), secondary: full.slice(split + 3) };
}

function relaySub(
  t: ReturnType<typeof useBoardsT>["t"],
  row: TaskRow | null,
  standing: TaskStanding,
  nowIso: string,
): { text: string; late?: boolean } | null {
  if (!row?.lastActivity) return null;
  if (standing === "review" || standing === "queued") {
    const wait = formatWaitSpan(waitMsSince(row.lastActivity, nowIso));
    return {
      text: t(($) => $.task.relay.sub_wait, { span: wait }),
      late: standing === "review",
    };
  }
  return null;
}