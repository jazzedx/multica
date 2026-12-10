"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import { issueListOptions } from "@multica/core/issues/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { ChevronDown, ChevronUp } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import type { CollaborationIndex } from "../boards-model";
import type { TaskBoardFilter } from "../board-views";
import { useBoardsT } from "../i18n";
import { TASK_BOARD_COLUMNS } from "./columns";
import {
  buildTaskBoardEntries,
  COLUMN_CARD_PREVIEW,
  COLUMN_CARD_SCROLL_MAX_PX,
  PINNED_LANE_PREVIEW,
  sortEntriesInColumn,
  type TaskBoardEntry,
} from "./task-board-data";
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
  const renderColumn = (col: (typeof TASK_BOARD_COLUMNS)[number]) => (
    <TaskColumn
      key={col.id}
      colId={col.id}
      labelKey={col.labelKey}
      optional={col.optional}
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
      <div className="hidden min-[1600px]:grid min-[1600px]:grid-cols-9 min-[1600px]:items-start min-[1600px]:gap-2.5">
        {TASK_BOARD_COLUMNS.map(renderColumn)}
      </div>
      <div
        className={cn(
          "grid items-start gap-2.5 min-[1600px]:hidden",
          "grid-cols-1 min-[1280px]:grid-cols-7",
        )}
      >
        {middleColumns.map(renderColumn)}
      </div>
      <div className="space-y-2.5 min-[1600px]:hidden">
        {TASK_BOARD_COLUMNS.filter((c) => c.pinned === "top").map((col) => (
          <PinnedRow
            key={col.id}
            labelKey={col.labelKey}
            issues={byColumn.get(col.id) ?? []}
            nowIso={nowIso}
            onSelectEntry={onSelectEntry}
          />
        ))}
        {TASK_BOARD_COLUMNS.filter((c) => c.pinned === "bottom").map((col) => (
          <PinnedRow
            key={col.id}
            labelKey={col.labelKey}
            issues={byColumn.get(col.id) ?? []}
            nowIso={nowIso}
            onSelectEntry={onSelectEntry}
          />
        ))}
      </div>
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

function PinnedRow({
  labelKey,
  issues,
  nowIso,
  onSelectEntry,
}: {
  labelKey: string;
  issues: TaskBoardEntry[];
  nowIso: string;
  onSelectEntry?: (entry: TaskBoardEntry) => void;
}) {
  const { t } = useBoardsT();
  const label = labelFor(t, labelKey);
  const [expanded, setExpanded] = useState(false);
  const hasItems = issues.length > 0;
  const visible = expanded ? issues : issues.slice(0, PINNED_LANE_PREVIEW);
  const hidden = issues.length - visible.length;

  return (
    <section className="rounded-[10px] border bg-card px-3 py-2.5" aria-label={label}>
      <header className="mb-2 flex min-h-6 items-center gap-2">
        <h3 className="text-body font-semibold leading-5">{label}</h3>
        <span className="rounded-full bg-surface-hover px-1.5 font-mono text-caption font-semibold tabular-nums text-muted-foreground">
          {issues.length}
        </span>
      </header>
      {!hasItems ? (
        <p className="pb-1 text-caption leading-[18px] text-faint-foreground">
          {t(($) => $.task.lane_empty)}
        </p>
      ) : (
        <>
          <div className="rounded-[10px] border border-border/80 bg-page-canvas">
            <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
              {visible.map((entry) => (
                <li key={entry.issueId}>
                  <TaskLaneRowItem entry={entry} nowIso={nowIso} onSelect={onSelectEntry} />
                </li>
              ))}
            </ul>
          </div>
          {hidden > 0 ? (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="mt-2 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-[10px] border border-dashed border-input bg-transparent px-2 py-2 text-label text-muted-foreground transition-colors hover:border-ring hover:bg-card hover:text-foreground"
            >
              {t(($) => $.task.column.more, { count: hidden })}
            </button>
          ) : expanded && issues.length > PINNED_LANE_PREVIEW ? (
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
    optional === true && !forceExpand && !opened && entries.length === 0;

  const visible = cardsExpanded ? entries : entries.slice(0, COLUMN_CARD_PREVIEW);
  const hidden = entries.length - visible.length;

  return (
    <section className="flex min-w-0 flex-col self-start" data-column={colId}>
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
        <div className="min-h-[4.5rem] px-0.5 py-2">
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