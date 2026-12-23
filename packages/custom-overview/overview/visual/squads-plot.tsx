"use client";
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Crown, Pin, Users, X } from "@multica/ui/icons";
import { useT } from "@multica/views/i18n";
import type { GraphTeam } from "../../graph-data";
import {
  EventFeed,
  LensDetails,
  LensStrip,
  TaskJump,
  useActorText,
  type PlotProps,
  type SceneData,
} from "./activity-content";
import { assignedOrHandled, includeEvent, teamRecords } from "./activity-series";
import { PlotButton, PlotFrame, usePlotSize } from "@multica/views/common/plot-frame";
import { SegmentedToggle } from "@multica/views/common/segmented-toggle";
import { PlotPager } from "./plot-controls";
import {
  cellTasks,
  sameSeat,
  seatsFor,
  seatsPerPage,
  squadCalendar,
  taskMatrix,
  teamSummary,
  type Selection,
} from "./squad-series";
import { SquadGrid, periodLabel } from "./squad-grid";

type SquadScene = PlotProps & { onSquadChange: (id: string) => void };
export function SquadsPlot({ toolbar, resetKey, ...data }: SquadScene) {
  const { index, events, focusedSquad, onSquadChange } = data;
  const { t } = useT("overview");
  const name = useActorText();
  // The picker ranks squads by the tasks they took on.
  const teams = useMemo(() => teamSummary(index, events), [index, events]);
  // The squad on screen is held by id, so re-ranking the picker (a range or
  // project change) never swaps it for whichever squad now ranks first. Only
  // a squad that left the data falls back to the first one.
  const [shownSquad, setShownSquad] = useState<string>();
  const wanted = focusedSquad ?? shownSquad;
  const active = wanted ? teams.findIndex((s) => s.team.id === wanted) : -1;
  const selected = active < 0 ? 0 : active;
  const selectedId = teams[selected]?.team.id;
  if (selectedId !== shownSquad) setShownSquad(selectedId);
  const { ref, width } = usePlotSize();
  // Before the first measure, assume a full row rather than flash a single card.
  const perPage = width ? Math.max(1, Math.min(6, Math.floor((width - 100) / 160))) : 6;
  const pages = Math.ceil(teams.length / perPage);
  // Turning a picker page only browses; the selection changes on a click.
  const [browse, setBrowse] = useState<number | null>(null);
  const page = Math.min(pages - 1, browse ?? Math.floor(selected / perPage));
  const peak = teams.reduce((best, row) => Math.max(best, row.tasks), 1);
  const team = teams[selected]?.team;
  const stats = teams[selected];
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
      <div
        className="viz-squad-list"
        ref={ref}
        role="group"
        aria-label={t(($) => $.squads)}
        style={{ "--picker-size": perPage } as CSSProperties}
      >
        {teams.slice(page * perPage, (page + 1) * perPage).map((item) => {
          const a = index.actors.get(item.team.id);
          const label = name(a);
          const count = item.tasks;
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
        <PlotPager page={page} total={pages} onPage={setBrowse} />
      </div>
      {team && stats ? (
        <>
          <LensStrip slot={setStrip} />
          <SquadActivity
            key={[resetKey, team.id].join("/")}
            {...data}
            team={team}
            stats={stats}
            strip={strip}
          />
        </>
      ) : (
        <p className="viz-note p-8 text-center">{t(($) => $.no_squads)}</p>
      )}
    </PlotFrame>
  );
}

const TASKS_PER_PAGE = 12;

function SquadActivity({
  index,
  today,
  timeZone,
  startDate,
  tasks,
  events,
  team,
  stats,
  strip,
}: SceneData & {
  team: GraphTeam;
  stats: { tasks: number; completed: number; members: number };
  strip: HTMLElement | null;
}) {
  const { t } = useT("overview");
  const actorName = useActorText();
  const [selection, pin] = useState<(Selection & { span: number }) | null>(null);
  const [hover, setHover] = useState<Selection | null>(null);
  const [seatPage, setSeatPage] = useState(0);
  const [taskPage, setTaskPage] = useState(0);
  const [showTasks, setShowTasks] = useState(false);
  const [pagerSlot, setPagerSlot] = useState<HTMLDivElement | null>(null);
  const { ref, width, height, fixed } = useGridBox();
  const records = useMemo(() => teamRecords(team.id, events), [events, team]);
  const stream = records.stream;
  const compact = width < 480;
  const columns = Math.min(28, Math.max(5, Math.floor((width - (compact ? 100 : 150)) / 30)));
  const grid = useMemo(
    () => squadCalendar(stream, timeZone, startDate, today, columns),
    [stream, timeZone, startDate, today, columns],
  );
  const seats = useMemo(() => seatsFor(index, team, stream), [team, stream, index]);
  const matrix = useMemo(() => taskMatrix(stream, grid), [stream, grid]);
  // With a fixed-height chart area the rows per page follow its height; a
  // content-sized chart keeps a fixed number of rows.
  const perPage = seatsPerPage(height, compact, fixed);
  const pinned = selection && (selection.column == null || selection.span === grid.span) ? selection : null;
  const pages = Math.max(1, Math.ceil(seats.length / perPage));
  // Hover only emphasises the chart; the side panel follows a click.
  const follow = pinned;
  const cursor = follow ? seats.findIndex((entry) => entry.actor.id === follow.actor) : -1;
  const page = cursor < 0 ? Math.min(seatPage, pages - 1) : Math.floor(cursor / perPage);
  const visible = seats.slice(page * perPage, (page + 1) * perPage);
  const active = pinned ?? hover;
  const metric = t(($) => $.viz_tasks);
  const reading = active ? index.actors.get(active.actor) : null;
  const readCount = useMemo(
    () => (active ? cellTasks(stream, active, grid).length : 0),
    [stream, active, grid],
  );
  const readPeriod = active?.column != null ? grid.periods[active.column] : null;
  const participant = follow ? index.actors.get(follow.actor) : null;
  const chosen = follow?.column != null ? grid.periods[follow.column] : null;
  const recordEvents = useMemo(
    () =>
      follow
        ? stream.filter(
            (e) =>
              includeEvent(e, follow.actor) &&
              (follow.column == null || grid.buckets.get(e) === follow.column),
          )
        : stream,
    [stream, follow, grid],
  );
  const filtered = useMemo(() => cellTasks(stream, follow, grid), [stream, follow, grid]);
  const linked = useMemo(() => {
    if (!follow) return assignedOrHandled(tasks, team.id, records.ids);
    const ids = new Set(filtered);
    return tasks.filter((task) => ids.has(task.id));
  }, [follow, records, tasks, team.id, filtered]);
  const taskPages = Math.ceil(linked.length / TASKS_PER_PAGE);
  const listPage = Math.min(taskPage, Math.max(0, taskPages - 1));
  const clear = () => {
    pin(null);
    setHover(null);
    setTaskPage(0);
  };
  const choose = (next: Selection) => {
    pin(sameSeat(pinned, next) ? null : { ...next, span: grid.span });
    setSeatPage(page);
    setTaskPage(0);
  };
  const leader = team.leader ? index.actors.get(team.leader) : null;
  const recordsTab = t(($) => $.viz_records_tab, { count: recordEvents.length });
  const tasksTab = t(($) => $.viz_tasks_tab, { count: linked.length });
  return (
    <>
      <LensDetails
        target={strip}
        stats={[
          { label: t(($) => $.viz_tasks), value: stats.tasks },
          { label: t(($) => $.viz_tasks_done), value: stats.completed },
          { label: t(($) => $.viz_members), value: stats.members },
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
            <h3 className="truncate font-medium">{actorName(index.actors.get(team.id))}</h3>
            <span className="viz-note">{t(($) => $.viz_columns, { days: grid.span })}</span>
            <PlotPager
              page={page}
              total={pages}
              onPage={(p) => {
                clear();
                setSeatPage(p);
              }}
            />
          </div>
          <div className="viz-grid-wrap" ref={ref}>
            <SquadGrid
              width={width}
              height={fixed ? height : undefined}
              rows={Math.min(seats.length, perPage)}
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
            {reading ? (
              <span className="viz-grid-readout">
                {pinned && <Pin />}
                <b className="truncate">{actorName(reading)}</b> {readPeriod && periodLabel(readPeriod)} ·{" "}
                {metric} {readCount}
              </span>
            ) : (
              <span>{matrix.rows.size ? t(($) => $.viz_squad_hint) : t(($) => $.viz_no_events)}</span>
            )}
            {!!matrix.rows.size && (
              <span className="viz-grid-legend" data-summary={!!reading || undefined}>
                {metric} · {t(($) => $.viz_peak, { count: matrix.peak })}
              </span>
            )}
          </div>
        </div>
        <aside className="viz-aside">
          {/* The tabs name and count both lists; the shown list's pager sits
              on their row. */}
          <div className="viz-aside-tabs">
            <SegmentedToggle
              value={showTasks ? "tasks" : "records"}
              aria-label={t(($) => $.viz_records_tab, { count: recordEvents.length })}
              options={[
                ["records", recordsTab],
                ["tasks", tasksTab],
              ]}
              onChange={(next) => setShowTasks(next === "tasks")}
            />
            {showTasks ? (
              <div key="tasks" className="viz-aside-pager">
                <PlotPager page={listPage} total={taskPages} onPage={setTaskPage} />
              </div>
            ) : (
              // The record list renders its pager into this element.
              <div key="records" ref={setPagerSlot} className="viz-aside-pager" />
            )}
          </div>
          {participant && (
            <div className="viz-profile">
              <div className="viz-row gap-1.5">
                {pinned && <Pin />}
                <b className="truncate">{actorName(participant)}</b>
                <span className="ml-auto" />
                <PlotButton title={t(($) => $.viz_close)} onClick={clear}>
                  <X />
                </PlotButton>
              </div>
              {chosen && <div className="viz-note">{periodLabel(chosen)}</div>}
            </div>
          )}
          {showTasks ? (
            <div className="viz-events">
              <ol className="viz-feed">
                {linked.slice(listPage * TASKS_PER_PAGE, (listPage + 1) * TASKS_PER_PAGE).map((task) => (
                  <li key={task.id}>
                    <TaskJump task={task} index={index} />
                  </li>
                ))}
                {!linked.length && <li className="viz-note">{t(($) => $.viz_none)}</li>}
              </ol>
            </div>
          ) : (
            <EventFeed
              index={index}
              events={recordEvents}
              timeZone={timeZone}
              heading={false}
              pagerTarget={pagerSlot}
            />
          )}
        </aside>
      </div>
    </>
  );
}

/**
 * The chart area's size, and whether it has a fixed height. CSS marks that
 * case with `--grid-fit: 1` (the fill layout above the stacked breakpoint),
 * so the plot reads the same breakpoint the stylesheet applies instead of
 * comparing a rounded width with it. A content-sized area would only read
 * back the rows it already holds.
 */
function useGridBox() {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0, fixed: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const fixed = getComputedStyle(el).getPropertyValue("--grid-fit").trim() === "1";
      const width = el.clientWidth,
        height = el.clientHeight;
      if (!width || !height) return;
      setBox((old) =>
        old.width === width && old.height === height && old.fixed === fixed ? old : { width, height, fixed },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, ...box };
}
