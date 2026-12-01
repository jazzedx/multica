"use client";

import { useMemo } from "react";
import { cn } from "@multica/ui/lib/utils";
import type { CollaborationRun } from "@multica/core/collaboration";
import { useActorName } from "@multica/core/workspace/hooks";
import { ActorAvatar } from "../common/actor-avatar";
import { formatMessageTime } from "../chat/lib/format";
import { useLocale, useTimeAgo } from "../i18n";
import {
  buildTaskTimeline,
  type CollaborationIndex,
  type FlowState,
  type TaskRow,
  type TaskStanding,
  type TaskTimeline,
  type TimelineBar,
} from "./boards-model";
import { BoardIssueLink, BoardRunList, BoardStatusIcon } from "./flow-detail";
import { useBoardsT } from "./i18n";
import { RequesterMark } from "./requester-mark";
import { RunList } from "./run-list";

/** Agents shown on a row before the rest fold into a count. */
const ROW_AGENTS = 4;
const LANE_HEIGHT = 28;
const BAR_HEIGHT = 12;
/** The link overlay's own horizontal units; it stretches to the track. */
const LINK_UNITS = 1000;

const ROW_GRID = "grid grid-cols-[minmax(0,1fr)_7rem_6rem_5.5rem_4.5rem_4rem_6.5rem] items-center gap-x-3";

const BAR_CLASS: Record<Exclude<FlowState, "idle">, string> = {
  running: "bg-brand",
  queued: "bg-warning/70",
  failed: "bg-destructive",
  done: "bg-muted-foreground/45",
};

const LINK_CLASS: Record<Exclude<FlowState, "idle">, string> = {
  running: "text-brand",
  queued: "text-warning",
  failed: "text-destructive",
  done: "text-faint-foreground",
};

/** What a row's standing is called at its end; a quiet row says nothing. */
const STANDING_CLASS: Partial<Record<TaskStanding, string>> = {
  attention: "text-destructive",
  review: "text-warning",
  running: "text-brand",
  queued: "text-muted-foreground",
  backlog: "text-muted-foreground",
};

/** `45s`, `12m`, `3h 5m`, `2d 4h`: how long a span is, to its two largest units. */
export function formatSpan(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

/**
 * Every top-level issue with agent work, what waits on a person first. The
 * list scrolls inside its own frame, so the timeline under it stays in reach
 * however long it is.
 */
export function TaskTable({
  rows,
  selected,
  onSelect,
}: {
  rows: TaskRow[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const { t } = useBoardsT();
  const timeAgo = useTimeAgo();
  const label = (key: "progress" | "runs" | "time" | "handoffs") => (
    <span className="sr-only">{t(($) => $.tasks.columns[key])} </span>
  );
  return (
    // One scroller for both directions, so its scrollbars stay at the visible
    // edges; the padding keeps a focused row clear of the sticky header.
    <div className="relative max-h-[min(26rem,50vh)] scroll-pt-8 overflow-auto rounded-lg border bg-card/30">
      <div className="min-w-[52rem]">
        <div
          aria-hidden="true"
          className={cn(ROW_GRID, "sticky top-0 z-10 h-8 border-b bg-card px-3 text-caption font-medium text-muted-foreground")}
        >
          <span>{t(($) => $.tasks.columns.task)}</span>
          <span>{t(($) => $.tasks.columns.progress)}</span>
          <span>{t(($) => $.tasks.columns.agents)}</span>
          <span>{t(($) => $.tasks.columns.runs)}</span>
          <span>{t(($) => $.tasks.columns.time)}</span>
          <span>{t(($) => $.tasks.columns.handoffs)}</span>
          <span className="text-right">{t(($) => $.tasks.columns.last)}</span>
        </div>
        <ul className="m-0 list-none divide-y p-0">
          {rows.map((row) => {
            const standing = row.standing === "idle" || row.standing === "done" ? null : row.standing;
            return (
              <li key={row.id} data-task={row.id} data-standing={row.standing}>
                <button
                  type="button"
                  aria-current={selected === row.id ? "true" : undefined}
                  onClick={() => onSelect(row.id)}
                  className={cn(
                    ROW_GRID,
                    // Relative, so the screen-reader labels inside scroll with the row.
                    "relative min-h-10 w-full px-3 py-1.5 text-left text-caption outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    selected === row.id && "bg-accent hover:bg-accent",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <BoardStatusIcon status={row.issue.status} />
                    <span className="shrink-0 tabular-nums text-muted-foreground">{row.issue.identifier}</span>
                    <span className="min-w-0 truncate text-foreground">{row.issue.title}</span>
                    <span className="flex shrink-0 items-center">
                      <RequesterMark requester={row.requester} />
                    </span>
                  </span>
                  <span className="flex min-w-0 items-center gap-2">
                    {label("progress")}
                    <SubIssueProgress row={row} />
                  </span>
                  <span aria-hidden="true" className="flex min-w-0 items-center">
                    {row.agents.slice(0, ROW_AGENTS).map((agentId) => (
                      <span key={agentId} className="-mr-1 flex rounded-full ring-2 ring-background">
                        <ActorAvatar actorType="agent" actorId={agentId} size="xs" profileLink={false} />
                      </span>
                    ))}
                    {row.agents.length > ROW_AGENTS ? (
                      <span className="ml-2 tabular-nums text-muted-foreground">+{row.agents.length - ROW_AGENTS}</span>
                    ) : null}
                  </span>
                  <span className="flex min-w-0 items-baseline gap-1.5 tabular-nums">
                    {label("runs")}
                    <span>{row.runs.length}</span>
                    {row.failedRuns > 0 ? (
                      <span className="truncate text-muted-foreground">
                        {t(($) => $.tasks.failed_runs, { count: row.failedRuns })}
                      </span>
                    ) : null}
                  </span>
                  <span className="truncate tabular-nums">
                    {label("time")}
                    {row.runMs > 0 ? formatSpan(row.runMs) : <span className="text-faint-foreground">—</span>}
                  </span>
                  <span className="tabular-nums">
                    {label("handoffs")}
                    {row.handoffs}
                  </span>
                  <span className="flex min-w-0 flex-col items-end">
                    {standing ? (
                      <span className={cn("truncate", STANDING_CLASS[standing])}>
                        {standing === "attention" && row.attention > 1
                          ? t(($) => $.counts.attention, { count: row.attention })
                          : t(($) => $.standing[standing])}
                      </span>
                    ) : null}
                    <span className="truncate text-muted-foreground">{timeAgo(row.lastActivity)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function SubIssueProgress({ row }: { row: TaskRow }) {
  if (row.subIssues === 0) return <span className="text-faint-foreground">—</span>;
  return (
    <>
      <span aria-hidden="true" className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
        <span
          className="block h-full rounded-full bg-success transition-[width] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          style={{ width: `${(row.subIssuesDone / row.subIssues) * 100}%` }}
        />
      </span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {row.subIssuesDone}/{row.subIssues}
      </span>
    </>
  );
}

/**
 * One task's runs over time: a lane per agent, a bar per run, a line per
 * handoff, on a real time axis. A bar picks its run; under the lanes, the
 * picked run and then every run, each with its transcript.
 */
export function TaskTimelinePanel({
  row,
  index,
  pickedRun,
  onPickRun,
}: {
  row: TaskRow;
  index: CollaborationIndex;
  pickedRun: string | null;
  onPickRun: (runId: string | null) => void;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const { getActorName } = useActorName();
  const now = index.snapshot.generated_at || new Date().toISOString();
  const timeline = useMemo(() => buildTaskTimeline(row, now), [row, now]);
  const newestFirst = useMemo(() => [...row.runs].reverse(), [row.runs]);
  const picked = timeline?.bars.find((bar) => bar.run.id === pickedRun) ?? null;

  const lead = (run: CollaborationRun) => {
    const issue = index.issueById.get(run.issue_id);
    return (
      <>
        <span className="shrink-0 font-medium">{getActorName("agent", run.agent_id)}</span>
        {issue ? (
          <>
            <BoardIssueLink issue={issue} />
            <span className="min-w-0 truncate text-muted-foreground">{issue.title}</span>
          </>
        ) : null}
      </>
    );
  };

  return (
    <section data-timeline={row.id} className="space-y-3 rounded-lg border bg-card/30 p-3">
      <header className="flex min-w-0 items-center gap-1.5 text-caption">
        <BoardStatusIcon status={row.issue.status} />
        <BoardIssueLink issue={row.issue} />
        <h3 className="min-w-0 flex-1 truncate text-body font-medium">{row.issue.title}</h3>
        {timeline ? (
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {formatMessageTime(timeline.from, locale)} – {formatMessageTime(timeline.to, locale)}
            {" · "}
            {formatSpan(new Date(timeline.to).getTime() - new Date(timeline.from).getTime())}
          </span>
        ) : null}
      </header>
      {timeline ? (
        <>
          <TimelineLanes
            timeline={timeline}
            index={index}
            label={t(($) => $.tasks.timeline_aria, { identifier: row.issue.identifier })}
            picked={pickedRun}
            onPick={(id) => onPickRun(pickedRun === id ? null : id)}
          />
          <TimelineLegend />
          {picked ? (
            <div data-picked-run={picked.run.id} className="animate-inbox-enter-fade rounded-md border bg-background px-2.5 py-1">
              <RunList
                runs={[picked.run]}
                lead={lead}
                heading={t(($) => $.tasks.selected_run)}
              />
              <p className="pb-1 text-caption tabular-nums text-muted-foreground">
                {[
                  picked.waitMs >= 1000 ? t(($) => $.tasks.waited, { span: formatSpan(picked.waitMs) }) : null,
                  picked.run.started_at ? t(($) => $.tasks.ran, { span: formatSpan(picked.runMs) }) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
          ) : null}
          <BoardRunList runs={newestFirst} lead={lead} />
        </>
      ) : (
        <p className="text-caption text-muted-foreground">{t(($) => $.tasks.timeline_empty)}</p>
      )}
    </section>
  );
}

/** What the timeline's colours and marks stand for, in words. */
function TimelineLegend() {
  const { t } = useBoardsT();
  return (
    <div className="space-y-1.5 text-caption text-muted-foreground">
      <ul className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-1 p-0">
        {(["running", "queued", "done", "failed"] as const).map((state) => (
          <li key={state} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn("h-2 w-4 rounded-sm", BAR_CLASS[state])} />
            {t(($) => $.state[state])}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="w-4 border-t-2 border-muted-foreground/45" />
          {t(($) => $.tasks.wait)}
        </li>
      </ul>
      <p>{t(($) => $.tasks.timeline_hint)}</p>
    </div>
  );
}

/**
 * Where several bars lie under the pointer, a click on the picked one moves
 * to the next, so each can be reached. Null when there is one bar there, or
 * the click came from the keyboard.
 */
function nextBarAt(event: React.MouseEvent, picked: string | null): string | null {
  if (typeof document.elementsFromPoint !== "function") return null;
  const stack = document
    .elementsFromPoint(event.clientX, event.clientY)
    .flatMap((element) => (element instanceof HTMLElement && element.dataset.bar ? [element.dataset.bar] : []));
  const at = picked ? stack.indexOf(picked) : -1;
  return stack.length > 1 && at !== -1 ? stack[(at + 1) % stack.length]! : null;
}

function TimelineLanes({
  timeline,
  index,
  label,
  picked,
  onPick,
}: {
  timeline: TaskTimeline;
  index: CollaborationIndex;
  label: string;
  picked: string | null;
  onPick: (runId: string) => void;
}) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
  const height = timeline.lanes.length * LANE_HEIGHT;
  const laneY = (lane: number) => lane * LANE_HEIGHT + LANE_HEIGHT / 2;
  const describe = (bar: TimelineBar) =>
    [
      index.issueById.get(bar.run.issue_id)?.identifier,
      getActorName("agent", bar.run.agent_id),
      t(($) => $.state[bar.state]),
      bar.waitMs >= 1000 ? t(($) => $.tasks.waited, { span: formatSpan(bar.waitMs) }) : null,
      bar.run.started_at ? t(($) => $.tasks.ran, { span: formatSpan(bar.runMs) }) : null,
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3">
      <ul aria-hidden="true" className="m-0 list-none p-0">
        {timeline.lanes.map((agentId) => (
          <li key={agentId} className="flex min-w-0 items-center gap-1.5 text-caption" style={{ height: LANE_HEIGHT }}>
            <ActorAvatar actorType="agent" actorId={agentId} size="xs" profileLink={false} />
            <span className="min-w-0 truncate">{getActorName("agent", agentId)}</span>
          </li>
        ))}
      </ul>
      {/* Each bar is a button named for its run, so the track is a group of
          them rather than one picture. */}
      <div role="group" aria-label={label} className="relative" style={{ height }}>
        {timeline.lanes.map((agentId, lane) => (
          <span
            key={agentId}
            aria-hidden="true"
            className="absolute inset-x-0 border-t border-dashed border-border/60"
            style={{ top: laneY(lane) }}
          />
        ))}
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={`0 0 ${LINK_UNITS} ${height}`}
          preserveAspectRatio="none"
        >
          {timeline.links.map((link) => (
            <path
              key={link.id}
              data-link={link.id}
              className={LINK_CLASS[link.state]}
              // Along the upstream's lane until the handoff, then across to
              // the lane that took it: the corner is when it happened.
              d={`M ${link.from.x * LINK_UNITS} ${laneY(link.from.lane)} H ${link.to.x * LINK_UNITS} V ${laneY(link.to.lane)}`}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.25}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {timeline.bars.map((bar) =>
          bar.start > bar.queuedAt ? (
            <span
              key={`wait:${bar.run.id}`}
              data-wait={bar.run.id}
              aria-hidden="true"
              className="absolute border-t-2 border-muted-foreground/45"
              style={{ left: `${bar.queuedAt * 100}%`, width: `${(bar.start - bar.queuedAt) * 100}%`, top: laneY(bar.lane) - 1 }}
            />
          ) : null,
        )}
        {timeline.bars.map((bar) => (
          <button
            key={bar.run.id}
            type="button"
            data-bar={bar.run.id}
            data-state={bar.state}
            aria-pressed={picked === bar.run.id}
            aria-label={describe(bar)}
            title={describe(bar)}
            onClick={(event) => onPick(nextBarAt(event, picked) ?? bar.run.id)}
            className={cn(
              // Short runs close together overlap: the one pointed at, focused
              // or picked comes to the front.
              "absolute min-w-1.5 rounded-sm outline-none transition-shadow hover:z-10 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
              BAR_CLASS[bar.state],
              picked === bar.run.id && "z-10 ring-2 ring-foreground ring-offset-1 ring-offset-background",
            )}
            style={{
              left: `${bar.start * 100}%`,
              width: `${(bar.end - bar.start) * 100}%`,
              top: laneY(bar.lane) - BAR_HEIGHT / 2,
              height: BAR_HEIGHT,
            }}
          />
        ))}
      </div>
    </div>
  );
}
