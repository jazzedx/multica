"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ChevronDown, CircleUser, MessageSquare, UserRound } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { Issue } from "@multica/core/types";
import { useCurrentMember } from "@multica/core/permissions";
import { useWorkspaceId } from "@multica/core/hooks";
import { inboxListOptions } from "@multica/core/inbox/queries";
import { memberListOptions } from "@multica/core/workspace/queries";
import type { CollaborationIndex } from "../boards-model";
import { useBoardsT } from "../i18n";
import { computeWorkspaceMineSummary, type TaskBoardEntry } from "./task-board-data";
import { formatWaitSpan } from "./task-board-format";
import { TASK_BOARD_COLUMNS } from "./columns";
import { formatTaskRelay } from "./task-relay-text";
import { buildMineRows, type MineKind, type MineRow } from "./task-mine-data";

function mentionPreview(
  t: ReturnType<typeof useBoardsT>["t"],
  row: MineRow,
  actorLabel: string | undefined,
): string {
  const body = row.mention?.body?.trim();
  const snippet = body || row.mention?.title?.trim() || "";
  if (actorLabel && snippet) {
    return t(($) => $.task.mine.mention_preview, { actor: actorLabel, text: snippet });
  }
  return snippet || row.entry.title;
}

export function TaskMineSection({
  index,
  issues,
  nowIso,
  onOpenEntry,
}: {
  index: CollaborationIndex;
  issues: Issue[];
  nowIso: string;
  onOpenEntry: (entry: TaskBoardEntry) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId() ?? "";
  const { member } = useCurrentMember(wsId);
  const userId = member?.user_id;
  const [mineFilter, setMineFilter] = useState<MineKind | null>(null);
  const [open, setOpen] = useState(false);

  const inboxQuery = useQuery({ ...inboxListOptions(wsId), enabled: !!wsId });
  const { data: members = [] } = useQuery(memberListOptions(wsId));

  const actorLabel = useCallback(
    (actorId: string | null | undefined) => {
      if (!actorId) return undefined;
      const m = members.find((x) => x.user_id === actorId);
      if (!m) return undefined;
      const name = m.name?.trim();
      if (name) return name;
      const email = m.email?.trim();
      return email ? email.split("@")[0] : undefined;
    },
    [members],
  );

  const longestConfirmMs = useMemo(
    () => computeWorkspaceMineSummary(index, nowIso).longestConfirmMs,
    [index, nowIso],
  );

  const mineRows = useMemo(
    () => buildMineRows(index, issues, inboxQuery.data ?? [], userId),
    [index, inboxQuery.data, issues, userId],
  );

  const display = useMemo(() => {
    const filtered = mineFilter ? mineRows.filter((x) => x.kind === mineFilter) : mineRows;
    return [...filtered].sort((a, b) => {
      const ta =
        a.kind === "mention" && a.mention
          ? new Date(a.mention.created_at).getTime()
          : a.entry.row?.lastActivity
            ? new Date(a.entry.row.lastActivity).getTime()
            : 0;
      const tb =
        b.kind === "mention" && b.mention
          ? new Date(b.mention.created_at).getTime()
          : b.entry.row?.lastActivity
            ? new Date(b.entry.row.lastActivity).getTime()
            : 0;
      return tb - ta;
    });
  }, [mineFilter, mineRows]);

  const countFor = (kind: MineKind) => mineRows.filter((x) => x.kind === kind).length;

  const colLabel = (columnId: string) => {
    const col = TASK_BOARD_COLUMNS.find((c) => c.id === columnId);
    return col ? t(($) => $.task.columns[col.labelKey as keyof typeof $.task.columns]) : columnId;
  };

  const cells: Array<{
    kind: MineKind;
    label: string;
    hint: string;
    count: number;
    icon: typeof UserRound;
    tone: string;
  }> = [
    {
      kind: "confirm",
      label: t(($) => $.task.mine.confirm),
      hint: t(($) => $.task.mine.confirm_hint),
      count: countFor("confirm"),
      icon: UserRound,
      tone: "text-warning",
    },
    {
      kind: "mention",
      label: t(($) => $.task.mine.mention),
      hint: t(($) => $.task.mine.mention_hint),
      count: countFor("mention"),
      icon: MessageSquare,
      tone: "text-foreground",
    },
    {
      kind: "failed",
      label: t(($) => $.task.mine.failed),
      hint: t(($) => $.task.mine.failed_hint),
      count: countFor("failed"),
      icon: AlertCircle,
      tone: "text-destructive",
    },
  ];

  const kindLabel = (kind: MineKind) => {
    if (kind === "confirm") return t(($) => $.task.mine.confirm);
    if (kind === "mention") return t(($) => $.task.mine.mention);
    return t(($) => $.task.mine.failed);
  };

  const kindBadgeClass = (kind: MineKind) => {
    if (kind === "confirm") return "bg-warning/15 text-warning";
    if (kind === "mention") return "bg-muted text-foreground";
    return "bg-destructive/10 text-destructive";
  };

  return (
    <section
      className={cn("overflow-hidden rounded-xl border bg-card", open && "border-border")}
      aria-label={t(($) => $.task.mine.aria)}
    >
      <div className="flex min-h-14 flex-wrap items-center gap-2 px-3 py-2 lg:flex-nowrap">
        <span className="flex shrink-0 items-center gap-2 text-label font-semibold">
          <CircleUser className="size-4 text-muted-foreground" aria-hidden />
          {t(($) => $.task.mine.title)}
        </span>
        <div className="flex flex-wrap gap-1" role="group" aria-label={t(($) => $.task.mine.filter_group)}>
          {cells.map((cell) => {
            const Icon = cell.icon;
            const pressed = mineFilter === cell.kind;
            return (
              <button
                key={cell.kind}
                type="button"
                title={cell.hint}
                aria-pressed={pressed}
                disabled={cell.count === 0}
                onClick={() => {
                  const next = mineFilter === cell.kind ? null : cell.kind;
                  setMineFilter(next);
                  if (next) setOpen(true);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-label transition-colors",
                  pressed ? "bg-accent" : "hover:bg-surface-hover",
                  cell.count === 0 && "opacity-50",
                )}
              >
                <Icon className={cn("size-3.5", cell.tone)} aria-hidden />
                <span>{cell.label}</span>
                <span className={cn("font-mono text-title-sm font-semibold tabular-nums", cell.tone)}>
                  {cell.count}
                </span>
              </button>
            );
          })}
        </div>
        <div className="min-w-0 flex-1 text-caption lg:text-right">
          {longestConfirmMs != null ? (
            <span className="text-warning">
              {t(($) => $.task.summary.longest_wait, { time: formatWaitSpan(longestConfirmMs) })}
            </span>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0 gap-1"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? t(($) => $.task.mine.collapse) : t(($) => $.task.mine.expand, { count: mineRows.length })}
          <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
        </Button>
      </div>
      <div
        className={cn(
          "grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className={cn("border-t", open && "max-h-[19.5rem] overflow-y-auto")}>
            {display.length === 0 ? (
              <p className="px-4 py-6 text-center text-caption text-muted-foreground">
                {t(($) => $.task.mine.empty)}
              </p>
            ) : (
              display.map((row) => {
                const entry = row.entry;
                const standing = entry.row?.standing ?? "backlog";
                const relay =
                  row.kind === "mention"
                    ? mentionPreview(t, row, actorLabel(row.mention?.actor_id))
                    : entry.row
                      ? formatTaskRelay(t, entry.row, standing, nowIso)
                      : entry.title;
                const waitMs = entry.row?.lastActivity
                  ? Date.now() - new Date(entry.row.lastActivity).getTime()
                  : row.mention
                    ? Date.now() - new Date(row.mention.created_at).getTime()
                    : 0;
                const late = waitMs >= 48 * 60 * 60 * 1000;
                return (
                  <button
                    key={`${row.kind}-${entry.issueId}`}
                    type="button"
                    className="flex w-full min-h-12 items-center gap-3 border-b px-3 py-2 text-left last:border-b-0 hover:bg-surface-hover"
                    onClick={() => onOpenEntry(entry)}
                  >
                    <span
                      className={cn(
                        "shrink-0 rounded-md px-2 py-0.5 text-caption font-medium",
                        kindBadgeClass(row.kind),
                      )}
                    >
                      {kindLabel(row.kind)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">
                        <span className="font-mono text-caption font-semibold">{entry.identifier}</span>{" "}
                        <span className="text-body font-medium">{entry.title}</span>
                      </span>
                      <span className={cn("block truncate text-caption text-muted-foreground", late && "text-warning")}>
                        {relay}
                      </span>
                    </span>
                    <span className="hidden shrink-0 text-caption text-muted-foreground sm:block">
                      {colLabel(entry.columnId)}
                      {waitMs > 0 ? ` · ${formatWaitSpan(waitMs)}` : ""}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </section>
  );
}