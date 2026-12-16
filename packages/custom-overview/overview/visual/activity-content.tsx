"use client";
import { useMemo, useState, type ReactNode } from "react";
import { paths, issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { ArrowUpRight, Bot, User, Users } from "@multica/ui/icons";
import { AppLink } from "@multica/views/navigation";
import { useT, useLocale } from "@multica/views/i18n";
import { useStatusLabel } from "@multica/views/issues/utils/status-label";
import { useWorkspaceId } from "@multica/core/hooks";
import type { GraphActor, GraphEvent, GraphTask } from "../../graph-data";
import { activitySummary, type GraphIndex } from "./activity-series";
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
  const stamp = (at: number) => format.format(at);
  const shortStamp = (at: number) =>
    near.year.format(at) === near.year.format(Date.now()) ? near.short.format(at) : format.format(at);
  return {
    stamp,
    shortStamp,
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

export function ActivityMetrics({ events, executors }: { events: GraphEvent[]; executors?: number }) {
  const { t } = useT("overview");
  const data = useMemo(() => activitySummary(events), [events]);
  return (
    <div className="viz-activity-metrics">
      {[
        [t(($) => $.tasks), data.tasks, "blue"],
        [
          executors == null ? t(($) => $.viz_actors) : t(($) => $.viz_executor),
          executors ?? data.people,
          "iris",
        ],
        [t(($) => $.viz_runs), data.runs, "aqua"],
        [t(($) => $.viz_handoff), data.delegations, "amber"],
      ].map(([key, value, tone]) => (
        <span key={key}>
          {key}
          <b style={{ color: ink(String(tone)) }}>{value}</b>
        </span>
      ))}
    </div>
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
}: {
  index: GraphIndex;
  events: GraphEvent[];
  timeZone: string;
  onPick?: (e: GraphEvent) => void;
  focus?: GraphEvent | null;
  title?: string;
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
  return (
    <div className="viz-events">
      <div className="viz-row gap-2">
        <h3 className="truncate font-medium">{title ?? t(($) => $.viz_activity)}</h3>
        <span className="viz-note">{events.length}</span>
        <span className="ml-auto" />
        <PlotPager
          page={page}
          total={Math.ceil(events.length / 12)}
          onPage={(p) => setHistory({ page: p, first, last: newest, count: events.length })}
        />
      </div>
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
              <TaskJump index={index} task={task} />
            </li>
          );
        })}
      </ol>
    </div>
  );
}
