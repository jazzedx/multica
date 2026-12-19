"use client";
import { useMemo, useState } from "react";
import { Crown, Pin, Users, X } from "@multica/ui/icons";
import { useT } from "@multica/views/i18n";
import type { GraphTeam } from "../../graph-data";
import {
  ActivityPlayback,
  EventFeed,
  LensDetails,
  LensStrip,
  TaskJump,
  useActorText,
  type Lens,
  type PlotProps,
  type SceneData,
} from "./activity-content";
import { activitySummary, assignedOrHandled, isRun, teamRecords } from "./activity-series";
import { usePlayback } from "./playback";
import { PlotButton, PlotFrame, usePlotSize } from "@multica/views/common/plot-frame";
import { PlotPager } from "./plot-controls";
import {
  cellEvents,
  runMatrix,
  sameSeat,
  seatsFor,
  squadCalendar,
  teamSummary,
  type Selection,
} from "./squad-series";
import { SquadGrid, periodLabel } from "./squad-grid";

type SquadLens = "runs" | "handoffs";
type SquadScene = PlotProps & { onSquadChange: (id: string) => void };
export function SquadsPlot({ toolbar, resetKey, ...data }: SquadScene) {
  const { index, events, focusedSquad, onSquadChange } = data;
  const { t } = useT("overview");
  const name = useActorText();
  const [handoffs, setHandoffs] = useState(false);
  const teams = useMemo(() => teamSummary(index, events), [index, events]);
  const active = teams.findIndex((s) => s.team.id === focusedSquad);
  const selected = active < 0 ? 0 : active;
  const { ref, width } = usePlotSize();
  const perPage = Math.max(1, Math.min(6, Math.floor((width - 100) / 160)));
  const pages = Math.ceil(teams.length / perPage);
  const page = Math.floor(selected / perPage);
  const peak = teams.reduce((best, row) => Math.max(best, handoffs ? row.delegations : row.runs), 1);
  const team = teams[selected]?.team;
  // The lens counts are the selected squad's, the same numbers its card shows.
  const lenses: Lens<SquadLens>[] = [
    { id: "runs", label: t(($) => $.viz_runs), count: teams[selected]?.runs ?? 0 },
    { id: "handoffs", label: t(($) => $.viz_handoff), count: teams[selected]?.delegations ?? 0 },
  ];
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  return (
    <PlotFrame
      id="squads"
      fill
      title={t(($) => $.viz_team_flow)}
      icon={<Users />}
      caption={<span className="viz-note viz-date">{t(($) => $.viz_seat_hint)}</span>}
      tools={toolbar}
    >
      <div className="viz-squad-list" ref={ref} role="group" aria-label={t(($) => $.squads)}>
        {teams.slice(page * perPage, (page + 1) * perPage).map((item) => {
          const a = index.actors.get(item.team.id);
          const label = name(a);
          const count = handoffs ? item.delegations : item.runs;
          return (
            <button
              type="button"
              key={item.team.id}
              aria-pressed={team === item.team}
              aria-label={label}
              title={label}
              onClick={() => onSquadChange(item.team.id)}
            >
              <span className="viz-row gap-2">
                <Users />
                <span className="truncate">{label}</span>
                {a?.archived && <span className="viz-note">{t(($) => $.viz_frozen)}</span>}
                <b className="ml-auto">{count}</b>
              </span>
              <span className="viz-team-rail">
                <span style={{ width: (100 * count) / peak + "%" }} />
              </span>
            </button>
          );
        })}
        <PlotPager page={page} total={pages} onPage={(p) => onSquadChange(teams[p * perPage]!.team.id)} />
      </div>
      {team ? (
        <>
          <LensStrip
            slot={setStrip}
            lenses={lenses}
            value={handoffs ? "handoffs" : "runs"}
            onChange={(next) => setHandoffs(next === "handoffs")}
          />
          <SquadActivity
            key={[resetKey, team.id, handoffs].join("/")}
            {...data}
            team={team}
            handoffs={handoffs}
            strip={strip}
          />
        </>
      ) : (
        <p className="viz-note p-8 text-center">{t(($) => $.no_squads)}</p>
      )}
    </PlotFrame>
  );
}

function SquadActivity({
  index,
  today,
  timeZone,
  startDate,
  tasks,
  events,
  team,
  handoffs,
  strip,
}: SceneData & {
  team: GraphTeam;
  handoffs: boolean;
  strip: HTMLElement | null;
}) {
  const { t } = useT("overview");
  const actorName = useActorText();
  const [selection, pin] = useState<(Selection & { span: number }) | null>(null);
  const [hover, setHover] = useState<Selection | null>(null);
  const [seatPage, setSeatPage] = useState(0);
  const [taskPage, setTaskPage] = useState(0);
  const [showTasks, setShowTasks] = useState(false);
  const { ref, width } = usePlotSize();
  const records = useMemo(() => teamRecords(team.id, events), [events, team]);
  const stream = useMemo(
    () => (handoffs ? records.stream.filter((e) => e.kind === "delegated") : records.stream),
    [records, handoffs],
  );
  const play = usePlayback(stream.length, 950);
  const current = play.index == null ? null : stream[play.index];
  const shown = useMemo(
    () => (play.index === null ? stream : stream.slice(0, play.index + 1)),
    [play.index, stream],
  );
  const columns = Math.min(28, Math.max(5, Math.floor((width - (width < 480 ? 100 : 150)) / 30)));
  const grid = useMemo(
    () => squadCalendar(stream, timeZone, startDate, today, columns),
    [stream, timeZone, startDate, today, columns],
  );
  const seats = useMemo(() => seatsFor(index, team, records.stream), [team, records, index]);
  const matrix = useMemo(() => runMatrix(shown, grid), [shown, grid]);
  const summary = useMemo(() => activitySummary(shown), [shown]);
  const perPage = width < 480 ? 4 : 5;
  const pinned = selection && (selection.column == null || selection.span === grid.span) ? selection : null;
  const pages = Math.max(1, Math.ceil(seats.length / perPage));
  const focus =
    current && isRun(current) && current.to ? { actor: current.to, column: grid.buckets.get(current) } : null;
  const follow = pinned ?? focus;
  const cursor = follow ? seats.findIndex((entry) => entry.actor.id === follow.actor) : -1;
  const page = cursor < 0 ? Math.min(seatPage, pages - 1) : Math.floor(cursor / perPage);
  const visible = seats.slice(page * perPage, (page + 1) * perPage);
  const active = pinned ?? hover ?? focus;
  const chosen = active?.column != null ? grid.periods[active.column] : null;
  const participant = active ? index.actors.get(active.actor) : null;
  const metric = handoffs ? t(($) => $.viz_handoff) : t(($) => $.viz_runs);
  const filtered = useMemo(() => cellEvents(shown, active, grid), [shown, active, grid]);
  const linked = useMemo(() => {
    if (!active && !handoffs && play.index === null) return assignedOrHandled(tasks, team.id, records.ids);
    const ids = new Set(filtered.map((e) => e.issue));
    return tasks.filter((t) => ids.has(t.id));
  }, [active, handoffs, play.index, records, tasks, team.id, filtered]);
  const listPage = Math.min(taskPage, Math.max(0, Math.ceil(linked.length / 10) - 1));
  const clear = () => {
    pin(null);
    setHover(null);
    setTaskPage(0);
  };
  const choose = (next: Selection) => {
    setHover(null);
    pin(sameSeat(pinned, next) ? null : { ...next, span: grid.span });
    setSeatPage(page);
    setTaskPage(0);
    if (play.playing) play.seek(play.index);
  };
  const leader = team.leader ? index.actors.get(team.leader) : null;
  return (
    <>
      <LensDetails
        target={strip}
        stats={[
          { label: t(($) => $.tasks), value: summary.tasks },
          { label: t(($) => $.viz_executor), value: matrix.rows.size },
        ]}
        extras={
          leader && (
            <span className="viz-team-leader viz-note">
              <Crown />
              {t(($) => $.leader)} <b className="truncate">{actorName(leader)}</b>
            </span>
          )
        }
      />
      <div
        className="viz-stage viz-team-stage"
        onKeyDown={(e) => {
          if (e.key === "Escape" && pinned) {
            e.preventDefault();
            e.stopPropagation();
            clear();
          }
        }}
      >
        <div className="viz-squad-chart viz-dots">
          <div className="viz-grid-title">
            <h3 className="truncate font-semibold">{actorName(index.actors.get(team.id))}</h3>
            <span className="viz-note">{t(($) => $.viz_columns, { days: grid.span })}</span>
            <PlotPager
              page={page}
              total={pages}
              onPage={(p) => {
                clear();
                setSeatPage(p);
                play.seek(null);
              }}
            />
          </div>
          <div className="viz-grid-wrap" ref={ref}>
            <SquadGrid
              width={width}
              seats={visible}
              periods={grid.periods}
              matrix={matrix}
              active={active}
              pinned={pinned}
              metric={metric}
              choose={choose}
              hover={setHover}
            />
          </div>
          <div className="viz-grid-caption viz-note">
            {participant ? (
              <span className="viz-grid-readout">
                {pinned && <Pin />}
                <b className="truncate">{actorName(participant)}</b> {chosen && periodLabel(chosen)} ·{" "}
                {metric} {filtered.length}
              </span>
            ) : (
              <span>{matrix.peak ? t(($) => $.viz_squad_hint) : t(($) => $.viz_no_events)}</span>
            )}
            <span className="viz-grid-legend viz-row gap-2" data-summary={!!participant || undefined}>
              {metric} <b>0</b>
              <span className="viz-grid-scale" />
              <b>{matrix.peak}</b>
            </span>
          </div>
        </div>
        <aside className="viz-aside">
          <div className="viz-switch self-start">
            <PlotButton
              title={t(($) => $.viz_activity)}
              onClick={() => setShowTasks(false)}
              active={!showTasks}
            >
              {t(($) => $.viz_activity)}
            </PlotButton>
            <PlotButton
              title={t(($) => $.viz_task_links)}
              onClick={() => setShowTasks(true)}
              active={showTasks}
            >
              {t(($) => $.viz_task_links)} · {linked.length}
            </PlotButton>
          </div>
          {participant && (
            <div className="viz-profile">
              <div className="viz-row gap-1.5">
                <b className="truncate">{actorName(participant)}</b>
                {pinned && <Pin />}
                <span className="viz-note ml-auto">
                  {metric} {filtered.length}
                </span>
                <PlotButton
                  title={t(($) => $.viz_close)}
                  onClick={() => {
                    clear();
                    if (focus) play.seek(null);
                  }}
                >
                  <X />
                </PlotButton>
              </div>
              {chosen && <div className="viz-note">{periodLabel(chosen)}</div>}
            </div>
          )}
          {showTasks ? (
            <div className="viz-events">
              <ol className="viz-feed">
                {linked.slice(listPage * 10, listPage * 10 + 10).map((task) => (
                  <li key={task.id}>
                    <TaskJump task={task} index={index} />
                  </li>
                ))}
                {!linked.length && <li className="viz-note">{t(($) => $.viz_none)}</li>}
              </ol>
              <PlotPager page={listPage} total={Math.ceil(linked.length / 10)} onPage={setTaskPage} />
            </div>
          ) : (
            <EventFeed
              index={index}
              events={filtered}
              timeZone={timeZone}
              focus={current}
              title={t(($) => $.viz_record_count)}
              onPick={(event) => {
                clear();
                play.seek(stream.indexOf(event));
              }}
            />
          )}
        </aside>
      </div>
      <ActivityPlayback
        state={play}
        events={stream}
        timeZone={timeZone}
        onStart={() => {
          clear();
          setShowTasks(false);
        }}
      />
    </>
  );
}
