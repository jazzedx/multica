"use client";
import { useMemo, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { paths, issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { ArrowUpRight, Bot, User, Users } from "@multica/ui/icons";
import { AppLink } from "@multica/views/navigation";
import { useT, useLocale } from "@multica/views/i18n";
import { useStatusLabel } from "@multica/views/issues/utils/status-label";
import { useWorkspaceId } from "@multica/core/hooks";
import type { GraphActor, GraphEvent, GraphTask } from "../../graph-data";
import type { GraphIndex } from "./activity-series";
import { ink } from "./overview-series";
import { PlotPager } from "./plot-controls";
import { Playback, usePlayback } from "./playback";

export type SceneData = {
  index: GraphIndex;
  events: GraphEvent[];
  tasks: GraphTask[];
  today: string;
  startDate?: string;
  timeZone: string;
  focusedSquad?: string;
};
/** What the board shell hands each plot on top of its data. */
export type PlotProps = SceneData & {
  /** Project, range and refresh controls, shown in the frame header. */
  toolbar?: ReactNode;
  /** Changes when the data window or snapshot changes; plots key their inner state on it. */
  resetKey: string;
  /** Changes when the range or project changes, but not on a refresh. */
  filterKey?: string;
};
export const actorColor = (actor: GraphActor) =>
  ink({ agent: "aqua", squad: "amber", member: "iris" }[actor.kind]!);
export function ActorGlyph({ actor }: { actor: GraphActor }) {
  const Icon = actor.kind === "agent" ? Bot : actor.kind === "squad" ? Users : User;
  return <Icon aria-hidden="true" />;
}
export function useActorText() {
  const { t } = useT("overview");
  const kind = { agent: t(($) => $.viz_agent), member: t(($) => $.viz_person), squad: t(($) => $.viz_squad) };
  return (a: GraphActor | undefined) => (!a ? t(($) => $.unassigned) : a.name || kind[a.kind]);
}
export function useActivityText(timeZone: string) {
  const locale = useLocale();
  const { t } = useT("overview");
  const wsId = useWorkspaceId();
  const statusLabel = useStatusLabel(wsId);
  const label = {
    created: t(($) => $.viz_created),
    assigned: t(($) => $.viz_assign),
    changed: t(($) => $.viz_changed),
    mentioned: t(($) => $.viz_mentioned),
    run: t(($) => $.viz_started_run),
    delegated: t(($) => $.viz_delegated),
  };
  const format = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        timeZone,
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
    [locale, timeZone],
  );
  // Feed rows drop the year inside the current year so the event title keeps
  // its room; older events still carry it.
  const near = useMemo(
    () => ({
      short: new Intl.DateTimeFormat(locale, {
        timeZone,
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
      year: new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }),
    }),
    [locale, timeZone],
  );
  // The toolbar clock: time only for a snapshot taken today, else day + time.
  const clocks = useMemo(
    () => ({
      time: new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
      day: new Intl.DateTimeFormat(locale, {
        timeZone,
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
    }),
    [locale, timeZone],
  );
  const stamp = (at: number) => format.format(at);
  const shortStamp = (at: number) =>
    near.year.format(at) === near.year.format(Date.now()) ? near.short.format(at) : format.format(at);
  return {
    stamp,
    shortStamp,
    clock: (at: number, today: boolean) => (today ? clocks.time : clocks.day).format(at),
    label,
    eventTitle: (e: GraphEvent) =>
      e.kind === "changed" && e.status ? label.changed + " · " + statusLabel(e.status) : label[e.kind],
  };
}
export const eventTone = (event: Pick<GraphEvent, "kind">) =>
  ink(
    {
      created: "iris",
      assigned: "blue",
      changed: "green",
      run: "aqua",
      delegated: "amber",
      mentioned: "pink",
    }[event.kind],
  );

export function TaskJump({
  index,
  task,
  children,
}: {
  index: GraphIndex;
  task: GraphTask;
  children?: ReactNode;
}) {
  const local = useWorkspacePaths();
  const workspace = task.workspace ? index.workspaces.get(task.workspace) : null;
  const text = children ?? (
    <span className="truncate">
      {task.identifier} · {task.title}
    </span>
  );
  if (task.workspace && !workspace?.slug) return <span className="truncate">{text}</span>;
  const destination = workspace?.slug ? paths.workspace(workspace.slug) : local;
  return (
    <AppLink
      className="viz-jump"
      href={destination.issueDetail(issueRouteRef(task))}
      title={[workspace?.name, task.identifier, task.title].filter(Boolean).join(" · ")}
    >
      {text}
      <ArrowUpRight />
    </AppLink>
  );
}

export type Lens<T extends string> = { id: T; label: string; count: number };
export type LensStat = { label: string; value: number };

/**
 * The one row between a board's header and its chart: lens tabs with the
 * number of records each lens holds, plain stats of what is shown, and the
 * board's own extras (legend, leader, pager) pushed to the right.
 *
 * A board renders the strip in its outer component, where the lens state
 * lives, so the tabs keep focus when a lens remounts the chart. The stats and
 * extras usually depend on the chart's inner state (playback, pages); the
 * inner part sends them into the strip with `LensDetails`, aimed at the
 * element the strip hands to `slot`.
 */
export function LensStrip<T extends string>({
  lenses,
  value,
  onChange,
  lead,
  slot,
  ref,
}: {
  /** The root, for boards that measure their frame width on the strip (it always spans it). */
  ref?: Ref<HTMLDivElement>;
  lenses?: readonly Lens<T>[];
  value?: T;
  onChange?: (next: T) => void;
  lead?: ReactNode;
  /** Receives the element `LensDetails` renders into. */
  slot?: (element: HTMLDivElement | null) => void;
}) {
  const { t } = useT("overview");
  return (
    <div ref={ref} className="viz-lens-strip">
      {lead}
      {!!lenses?.length && (
        <div className="viz-lens-tabs" role="group" aria-label={t(($) => $.viz_lens)}>
          {lenses.map((lens) => (
            <button
              key={lens.id}
              type="button"
              aria-pressed={lens.id === value}
              onClick={() => onChange?.(lens.id)}
            >
              <span>{lens.label}</span>{" "}
              <b>{lens.count}</b>
            </button>
          ))}
        </div>
      )}
      <div ref={slot} className="viz-lens-slot" />
    </div>
  );
}

/** Plain stats and board extras, rendered into a `LensStrip` slot. */
export function LensDetails({
  target,
  stats,
  extras,
}: {
  target: HTMLElement | null;
  stats: readonly LensStat[];
  extras?: ReactNode;
}) {
  if (!target) return null;
  return createPortal(
    <>
      {!!stats.length && (
        <dl className="viz-lens-stats">
          {stats.map((stat) => (
            <div key={stat.label}>
              <dt>{stat.label}</dt>
              <dd>{stat.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {extras && <div className="viz-lens-extras">{extras}</div>}
    </>,
    target,
  );
}

export function ActivityPlayback({
  state,
  events,
  timeZone,
  onStart,
}: {
  state: ReturnType<typeof usePlayback>;
  events: GraphEvent[];
  timeZone: string;
  onStart?: () => void;
}) {
  const { t } = useT("overview");
  const { stamp } = useActivityText(timeZone);
  return (
    <Playback
      state={state}
      label={t(($) => $.viz_replay)}
      stepTitle={(i) => stamp(events[i]!.at)}
      onStart={onStart}
    />
  );
}

export function EventFeed({
  index,
  events,
  timeZone,
  onPick,
  focus,
  title,
  showTask = true,
  heading = true,
  pagerTarget,
}: {
  index: GraphIndex;
  events: GraphEvent[];
  timeZone: string;
  onPick?: (e: GraphEvent) => void;
  focus?: GraphEvent | null;
  title?: string;
  /** Off when the list is already scoped to one task, so its link is not repeated on every row. */
  showTask?: boolean;
  /** Off where something else (a tab) already names and counts the list. */
  heading?: boolean;
  /**
   * Where to render the page controls instead of the list's own header row,
   * e.g. beside the tabs above it. Null while that element is not mounted.
   */
  pagerTarget?: HTMLElement | null;
}) {
  const { t } = useT("overview");
  const { stamp, shortStamp, eventTitle } = useActivityText(timeZone);
  const actorName = useActorText();
  const [history, setHistory] = useState<{
    page: number;
    first?: GraphEvent;
    last?: GraphEvent;
    count: number;
  }>();
  const first = events[0],
    newest = events.at(-1);
  const page =
    history && history.first === first && history.last === newest && history.count === events.length
      ? history.page
      : 0;
  const end = events.length - page * 12;
  const last = events.slice(Math.max(0, end - 12), end).reverse();
  const pager = (
    <PlotPager
      page={page}
      total={Math.ceil(events.length / 12)}
      onPage={(p) => setHistory({ page: p, first, last: newest, count: events.length })}
    />
  );
  const ownPager = pagerTarget === undefined;
  return (
    <div className="viz-events">
      {(heading || ownPager) && (
        <div className="viz-row gap-2">
          {heading && (
            <>
              <h3 className="truncate font-medium">{title ?? t(($) => $.viz_activity)}</h3>
              <span className="viz-note">{events.length}</span>
            </>
          )}
          <span className="ml-auto" />
          {ownPager && pager}
        </div>
      )}
      {pagerTarget && createPortal(pager, pagerTarget)}
      <ol key={page} className="viz-feed">
        {!last.length && <li className="viz-note">{t(($) => $.viz_no_events)}</li>}
        {last.map((e, i) => {
          const task = index.tasks.get(e.issue);
          if (!task) return null;
          const names = Array.from(
            new Set(
              [e.from, e.to]
                .map((id) => (id ? index.actors.get(id) : undefined))
                .filter(Boolean)
                .map(actorName),
            ),
          ).join(" → ");
          const content = (
            <>
              <span className="viz-row justify-between gap-2">
                <strong style={{ color: eventTone(e) }} className="truncate font-medium">
                  {eventTitle(e)}
                </strong>
                <time title={stamp(e.at)}>{shortStamp(e.at)}</time>
              </span>
              {names && (
                <span className="truncate" title={names}>
                  {names}
                </span>
              )}
            </>
          );
          return (
            <li key={end - i} data-current={e === focus || undefined}>
              {onPick ? (
                <button className="viz-event-caption" type="button" onClick={() => onPick(e)}>
                  {content}
                </button>
              ) : (
                <div className="viz-event-caption">{content}</div>
              )}
              {showTask && <TaskJump index={index} task={task} />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
