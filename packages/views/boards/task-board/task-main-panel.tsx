"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import { issueListOptions } from "@multica/core/issues/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { ChevronDown, ChevronUp, CircleUser } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import type { CollaborationIndex } from "../boards-model";
import type { TaskBoardFilter } from "../board-views";
import { useBoardsT } from "../i18n";
import { TASK_BOARD_COLUMNS } from "./columns";
import {
  buildTaskBoardEntries,
  COLUMN_CARD_PREVIEW,
  COLUMN_CARD_SCROLL_MAX_PX,
  longestLaneWaitMs,
  PINNED_LANE_PREVIEW,
  sortEntriesInColumn,
  type TaskBoardEntry,
} from "./task-board-data";
import { formatWaitSpan } from "./task-board-format";
import { TaskCard, TaskLaneRowItem } from "./task-card";

export function TaskMainPanel({
  index,
  filter,
  nowIso,
  highlightIssueId,
  onClearFilter,
  onSelectEntry,
}: {
  index: CollaborationIndex;
  filter: TaskBoardFilter;
  nowIso: string;
  highlightIssueId?: string | null;
  onClearFilter?: () => void;
  onSelectEntry?: (entry: TaskBoardEntry) => void;
}) {
  const wsId = useWorkspaceId();
  const { data: issues = [], isLoading } = useQuery({
    ...issueListOptions(wsId, { sort_by: "updated_at", sort_direction: "desc" }),
  });
  const [openedCols, setOpenedCols] = useState<Record<string, boolean>>({});
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const forceExpand = filter !== "all";

  const entries = useMemo(
    () => buildTaskBoardEntries(index, issues, filter),
    [index, issues, filter],
  );

  const byColumn = useMemo(() => {
    const map = new Map<string, TaskBoardEntry[]>();
    for (const col of TASK_BOARD_COLUMNS) map.set(col.id, []);
    for (const entry of entries) {
      map.get(entry.columnId)?.push(entry);
    }
    for (const list of map.values()) list.sort(sortEntriesInColumn);
    return map;
  }, [entries]);

  const highlightRef = useRef<string | null>(null);

  useEffect(() => {
    if (!highlightIssueId || highlightRef.current === highlightIssueId) return;
    const node = document.querySelector<HTMLElement>(`[data-task-issue="${highlightIssueId}"]`);
    if (!node) return;
    highlightRef.current = highlightIssueId;
    node.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [entries, highlightIssueId]);

  if (isLoading) {
    return <div className="h-48 animate-pulse rounded-lg border bg-muted/30" aria-busy="true" />;
  }

  const middleColumns = TASK_BOARD_COLUMNS.filter((c) => !c.pinned);
  const renderColumn = (
    col: (typeof TASK_BOARD_COLUMNS)[number],
    opts?: { collapseOptionalWhenEmpty?: boolean; workflowWide?: boolean },
  ) => (
    <TaskColumn
      key={col.id}
      colId={col.id}
      labelKey={col.labelKey}
      optional={col.optional}
      workflowWide={opts?.workflowWide === true}
      collapseOptionalWhenEmpty={opts?.collapseOptionalWhenEmpty ?? true}
      entries={byColumn.get(col.id) ?? []}
      opened={forceExpand || openedCols[col.id] === true}
      cardsExpanded={forceExpand || expandedCards[col.id] === true}
      onOpenColumn={() => setOpenedCols((e) => ({ ...e, [col.id]: true }))}
      onCloseColumn={() =>
        setOpenedCols((e) => {
          const next = { ...e };
          delete next[col.id];
          return next;
        })
      }
      onToggleCards={() => setExpandedCards((e) => ({ ...e, [col.id]: !e[col.id] }))}
      forceExpand={forceExpand}
      nowIso={nowIso}
      highlightIssueId={highlightIssueId}
      onSelectEntry={onSelectEntry}
    />
  );

  return (
    <div className="@container space-y-2.5 pt-2">
      <div
        className={cn(
          "grid items-start gap-2.5 min-[1600px]:hidden",
          "min-[1280px]:grid-cols-7",
          "max-[1279px]:grid-cols-[repeat(auto-fill,minmax(13.75rem,1fr))]",
        )}
      >
        {middleColumns.map((col) => renderColumn(col))}
      </div>
      <div
        className="hidden min-[1600px]:grid min-[1600px]:grid-cols-7 min-[1600px]:items-start min-[1600px]:gap-2.5"
        data-workflow-columns
      >
        {middleColumns.map((col) =>
          renderColumn(col, { collapseOptionalWhenEmpty: false, workflowWide: true }),
        )}
      </div>
      <HumanLane
        laneId="inbox"
        labelKey="inbox"
        entries={byColumn.get("inbox") ?? []}
        nowIso={nowIso}
        onSelectEntry={onSelectEntry}
      />
      <HumanLane
        laneId="confirm"
        labelKey="confirm"
        entries={byColumn.get("confirm") ?? []}
        nowIso={nowIso}
        onSelectEntry={onSelectEntry}
      />
      {entries.length === 0 ? (
        <TaskBoardEmpty filter={filter} onClearFilter={onClearFilter} />
      ) : null}
    </div>
  );
}

function TaskBoardEmpty({
  filter,
  onClearFilter,
}: {
  filter: TaskBoardFilter;
  onClearFilter?: () => void;
}) {
  const { t } = useBoardsT();
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed px-4 py-6">
      <p className="text-caption text-muted-foreground">
        {filter === "all" ? t(($) => $.task.empty) : t(($) => $.task.empty_filtered)}
      </p>
      {filter !== "all" && onClearFilter ? (
        <Button type="button" variant="outline" size="sm" onClick={onClearFilter}>
          {t(($) => $.task.empty_clear)}
        </Button>
      ) : null}
    </div>
  );
}

function labelFor(t: ReturnType<typeof useBoardsT>["t"], labelKey: string) {
  return t(($) => $.task.columns[labelKey as keyof typeof $.task.columns]);
}

function HumanLane({
  laneId,
  labelKey,
  entries,
  nowIso,
  onSelectEntry,
}: {
  laneId: "inbox" | "confirm";
  labelKey: string;
  entries: TaskBoardEntry[];
  nowIso: string;
  onSelectEntry?: (entry: TaskBoardEntry) => void;
}) {
  const { t } = useBoardsT();
  const label = labelFor(t, labelKey);
  const [expanded, setExpanded] = useState(false);
  const hasItems = entries.length > 0;
  const visible = expanded ? entries : entries.slice(0, PINNED_LANE_PREVIEW);
  const hidden = entries.length - visible.length;
  const longestMs = longestLaneWaitMs(entries, laneId, nowIso);
  const ageHint =
    longestMs != null
      ? laneId === "confirm"
        ? t(($) => $.task.summary.longest_wait, { time: formatWaitSpan(longestMs) })
        : t(($) => $.task.lane_longest_inbox, { time: formatWaitSpan(longestMs) })
      : null;

  return (
    <section
      className={cn(
        "rounded-[10px] border border-border/80 bg-card px-3 py-2.5",
        "min-[1600px]:border-dashed min-[1600px]:bg-muted/15",
      )}
      aria-label={label}
      data-human-lane={laneId}
    >
      <header className="mb-2 flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
        <CircleUser
          className="hidden size-4 shrink-0 text-muted-foreground min-[1600px]:block"
          aria-hidden
        />
        <h3 className="text-body font-semibold leading-5">{label}</h3>
        <span className="rounded-full bg-surface-hover px-1.5 font-mono text-caption font-semibold tabular-nums text-muted-foreground">
          {entries.length}
        </span>
        {ageHint ? (
          <span
            className={cn(
              "text-caption text-muted-foreground",
              laneId === "confirm" && "text-warning",
            )}
          >
            {ageHint}
          </span>
        ) : null}
      </header>
      {!hasItems ? (
        <p className="pb-1 text-caption leading-[18px] text-faint-foreground">
          {t(($) => $.task.lane_empty)}
        </p>
      ) : (
        <>
          <ul
            className={cn(
              "m-0 flex list-none flex-col divide-y divide-border rounded-[10px] border border-border/80 bg-page-canvas p-0",
              "min-[1600px]:grid min-[1600px]:grid-cols-[repeat(auto-fill,minmax(13.75rem,1fr))] min-[1600px]:gap-2 min-[1600px]:divide-y-0 min-[1600px]:rounded-none min-[1600px]:border-0 min-[1600px]:bg-transparent",
            )}
          >
            {visible.map((entry) => (
              <li
                key={entry.issueId}
                className="min-w-0 min-[1600px]:rounded-[10px] min-[1600px]:border min-[1600px]:border-border/80 min-[1600px]:bg-card"
              >
                <TaskLaneRowItem entry={entry} nowIso={nowIso} onSelect={onSelectEntry} />
              </li>
            ))}
          </ul>
          {hidden > 0 ? (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="mt-2 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-[10px] border border-dashed border-input bg-transparent px-2 py-2 text-label text-muted-foreground transition-colors hover:border-ring hover:bg-card hover:text-foreground"
            >
              {t(($) => $.task.column.more, { count: hidden })}
            </button>
          ) : expanded && entries.length > PINNED_LANE_PREVIEW ? (
            <ColumnCollapseButton
              className="mt-2"
              onClick={() => setExpanded(false)}
              label={t(($) => $.task.column.collapse)}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

function TaskColumn({
  colId,
  labelKey,
  optional,
  workflowWide,
  collapseOptionalWhenEmpty,
  entries,
  opened,
  cardsExpanded,
  onOpenColumn,
  onCloseColumn,
  onToggleCards,
  forceExpand,
  nowIso,
  highlightIssueId,
  onSelectEntry,
}: {
  colId: string;
  labelKey: string;
  optional?: boolean;
  /** Wide workflow grid (≥1600): cap column width like the former nine-column row. */
  workflowWide?: boolean;
  /** Empty optional columns collapse behind “Expand”. */
  collapseOptionalWhenEmpty: boolean;
  entries: TaskBoardEntry[];
  opened: boolean;
  cardsExpanded: boolean;
  onOpenColumn: () => void;
  onCloseColumn: () => void;
  onToggleCards: () => void;
  forceExpand: boolean;
  nowIso: string;
  highlightIssueId?: string | null;
  onSelectEntry?: (entry: TaskBoardEntry) => void;
}) {
  const { t } = useBoardsT();
  const label = labelFor(t, labelKey);
  const bodyCollapsed =
    collapseOptionalWhenEmpty &&
    optional === true &&
    !forceExpand &&
    !opened &&
    entries.length === 0;

  const visible = cardsExpanded ? entries : entries.slice(0, COLUMN_CARD_PREVIEW);
  const hidden = entries.length - visible.length;

  return (
    <section
      className={cn(
        "flex min-w-0 w-full flex-col self-start",
        workflowWide && "max-w-[13rem] justify-self-center",
      )}
      data-column={colId}
    >
      <header className="mb-2 flex min-h-[1.625rem] items-baseline gap-1.5 border-b border-border pb-1.5">
        <TruncatedTooltip content={label}>
          <span
            className={cn(
              "min-w-0 truncate text-label font-semibold",
              optional && "text-muted-foreground",
            )}
          >
            {label}
          </span>
        </TruncatedTooltip>
        <span className="shrink-0 font-mono text-caption font-medium tabular-nums text-muted-foreground">
          {entries.length}
        </span>
      </header>
      {bodyCollapsed ? (
        <ColumnExpandButton
          onClick={onOpenColumn}
          label={t(($) => $.task.column.expand)}
          className="min-h-[4.5rem] py-3"
        />
      ) : entries.length === 0 ? (
        <div className="px-0.5 pb-1 pt-0.5">
          <p className="text-caption leading-[18px] text-faint-foreground">
            {t(($) => $.task.lane_empty)}
          </p>
          {optional && opened && !forceExpand ? (
            <ColumnCollapseButton className="mt-2" onClick={onCloseColumn} label={t(($) => $.task.column.collapse)} />
          ) : null}
        </div>
      ) : (
        <>
          <ul
            className={cn(
              "m-0 flex list-none flex-col gap-2 p-0",
              cardsExpanded &&
                entries.length > COLUMN_CARD_PREVIEW &&
                "overflow-y-auto overscroll-y-contain pr-0.5 [scrollbar-width:thin]",
            )}
            style={
              cardsExpanded && entries.length > COLUMN_CARD_PREVIEW
                ? { maxHeight: COLUMN_CARD_SCROLL_MAX_PX }
                : undefined
            }
          >
            {visible.map((entry) => (
              <li key={entry.issueId} data-task-issue={entry.issueId}>
                <TaskCard
                  entry={entry}
                  nowIso={nowIso}
                  highlighted={highlightIssueId === entry.issueId}
                  onSelect={onSelectEntry}
                />
              </li>
            ))}
          </ul>
          {hidden > 0 ? (
            <button
              type="button"
              onClick={onToggleCards}
              className="mt-2 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-[10px] border border-dashed border-input bg-transparent px-2 py-2 text-label text-muted-foreground transition-colors hover:border-ring hover:bg-card hover:text-foreground"
            >
              {t(($) => $.task.column.more, { count: hidden })}
            </button>
          ) : cardsExpanded && entries.length > COLUMN_CARD_PREVIEW ? (
        <ColumnCollapseButton
          className="mt-2"
          onClick={onToggleCards}
          label={t(($) => $.task.column.collapse)}
        />
      ) : null}
        </>
      )}
    </section>
  );
}

function ColumnExpandButton({
  label,
  onClick,
  className,
}: {
  label: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={false}
      className={cn(
        "flex w-full items-center justify-center gap-1.5 rounded-[10px] border border-dashed border-border bg-page-canvas px-2 text-label font-medium text-muted-foreground outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {label}
    </button>
  );
}

function ColumnCollapseButton({
  label,
  onClick,
  className,
}: {
  label: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex min-h-11 w-full items-center justify-center gap-1.5 rounded-[10px] border border-dashed border-input px-2 py-2 text-label font-medium text-muted-foreground transition-colors hover:border-ring hover:bg-card hover:text-foreground",
        className,
      )}
    >
      <ChevronUp className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {label}
    </button>
  );
}