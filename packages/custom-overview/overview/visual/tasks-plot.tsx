"use client";

import { useMemo, useState } from "react";
import { calendarInZone } from "@multica/core/calendar";
import {
  ArrowLeft,
  ChartGantt,
  ChevronLeft,
  ChevronRight,
  Layers,
  Minus,
  Pin,
  Plus,
  RotateCcw,
  Scan,
  X,
} from "@multica/ui/icons";
import { useT } from "@multica/views/i18n";
import type { GraphEvent } from "../../graph-data";
import { PlotButton, PlotFrame } from "@multica/views/common/plot-frame";
import { PlotPager, PlotSearch } from "./plot-controls";
import {
  ActivityPlayback,
  EventFeed,
  LensDetails,
  LensStrip,
  TaskJump,
  useActivityText,
  eventTone,
  type Lens,
  type PlotProps,
  type SceneData,
} from "./activity-content";
import { activitySummary } from "./activity-series";
import { usePlayback } from "./playback";
import { TimeTracks, sameMoment, type Moment } from "./time-tracks";
import {
  buildTimeline,
  kinds,
  rangeFor,
  timelineCounts,
  viewRange,
  throughCursor,
  type TimelineMode,
  type TimeRange,
} from "./task-timeline";

const PAGE = 7;
export function TasksPlot({ toolbar, resetKey, ...data }: PlotProps) {
  const { t } = useT("overview");
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<TimelineMode>("all");
  const [expanded, setTaskId] = useState<string>();
  const [page, setPage] = useState(0);
  // A task expanded before the range or project changed may be gone now.
  const taskId = expanded && data.tasks.some((task) => task.id === expanded) ? expanded : undefined;
  const model = useMemo(
    () => buildTimeline(data.tasks, data.events, query, mode, taskId),
    [data.tasks, data.events, query, mode, taskId],
  );
  const counts = useMemo(() => timelineCounts(data.tasks, data.events, query), [data.tasks, data.events, query]);
  const change = (next: TimelineMode) => {
    setMode(next);
    setPage(0);
  };
  const lenses: Lens<TimelineMode>[] = [
    { id: "all", label: t(($) => $.viz_all), count: counts.all },
    { id: "status", label: t(($) => $.viz_changed), count: counts.status },
    { id: "runs", label: t(($) => $.viz_runs_and_handoffs), count: counts.runs },
  ];
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  return (
    <PlotFrame
      id="tasks"
      fill
      title={t(($) => $.viz_river)}
      icon={<ChartGantt />}
      caption={<span className="viz-note viz-date">{t(($) => $.viz_timeline_hint)}</span>}
      tools={
        <>
          {model.detail ? (
            <PlotButton title={t(($) => $.viz_back_timeline)} onClick={() => setTaskId(undefined)}>
              <ArrowLeft />
              {t(($) => $.viz_back_timeline)}
            </PlotButton>
          ) : (
            <PlotSearch
              query={query}
              label={t(($) => $.viz_search)}
              onChange={(v) => {
                setPage(0);
                setQuery(v);
              }}
            />
          )}
          {toolbar}
        </>
      }
    >
      <LensStrip
        slot={setStrip}
        lead={model.detail ? <TaskJump index={data.index} task={model.detail} /> : undefined}
        lenses={model.detail ? undefined : lenses}
        value={mode}
        onChange={change}
      />
      <Timeline
        key={JSON.stringify([resetKey, taskId, query, mode])}
        data={data}
        model={model}
        requested={page}
        onPage={setPage}
        expand={setTaskId}
        strip={strip}
      />
    </PlotFrame>
  );
}

type Props = {
  data: SceneData;
  model: ReturnType<typeof buildTimeline>;
  requested: number;
  onPage: (n: number) => void;
  expand: (id: string) => void;
  strip: HTMLElement | null;
};
function Timeline({ data, model, requested, onPage, expand, strip }: Props) {
  const { timeZone, index, startDate } = data;
  const { t } = useT("overview");
  const { label, stamp } = useActivityText(timeZone);
  const { detail, stream, tracks, positions } = model;
  const play = usePlayback(stream.length, 920);
  const [pinned, pin] = useState<Moment | null>(null);
  const [hover, setHover] = useState<Moment | null>(null);
  const [window, setWindow] = useState<TimeRange | null>(null);
  const steps = useMemo(() => new Map(stream.map((e, i) => [e, i])), [stream]);
  const shown = useMemo(
    () => (play.index === null ? stream : stream.slice(0, play.index + 1)),
    [play.index, stream],
  );
  const current = play.index == null ? undefined : stream[play.index];
  const summary = useMemo(() => activitySummary(shown), [shown]);
  const follow: Moment | null = current ? { track: detail ? current.kind : current.issue } : null;
  const active = pinned ?? hover ?? follow;
  const pages = Math.max(1, Math.ceil(tracks.length / PAGE));
  const page = detail
    ? 0
    : follow && positions.has(follow.track)
      ? Math.floor(positions.get(follow.track)! / PAGE)
      : Math.min(requested, pages - 1);
  const rows = useMemo(() => tracks.slice(page * PAGE, (page + 1) * PAGE), [tracks, page]);
  const bounds = useMemo(
    () =>
      !detail && startDate
        ? rangeFor(stream, calendarInZone(timeZone).start(startDate), index.graph.asOf)
        : rangeFor(stream),
    [stream, detail, timeZone, startDate, index.graph.asOf],
  );
  const duration = bounds.to - bounds.from;
  const range = window ?? bounds;
  const size = range.to - range.from;
  const level = duration / size;
  const maxLevel = Math.min(256, Math.max(1, duration / 1000));
  const zoom = (next: TimeRange | null) => {
    const factor = next ? Math.min(maxLevel, duration / Math.max(1, next.to - next.from)) : 1;
    setWindow(next && factor > 1.0001 ? viewRange(bounds, factor, (next.from + next.to) / 2) : null);
    setHover(null);
    pin(null);
    if (play.playing) play.seek(play.index);
  };
  const hit = active ? tracks[positions.get(active.track) ?? -1] : null;
  const task = detail ?? hit?.task;
  const relevant = active?.items ?? (hit ? throughCursor(hit, steps, play.index) : shown);
  const first = active?.items?.[0],
    last = active?.items?.at(-1);
  const anchor = first && last ? (first.at + last.at) / 2 : (current?.at ?? (range.from + range.to) / 2);
  const jump = (factor: number) => zoom(viewRange(bounds, factor, anchor));
  const focus = () => {
    const extent = rangeFor(relevant);
    const pad = (extent.to - extent.from) * 0.12;
    zoom({ from: extent.from - pad, to: extent.to + pad });
  };
  const clear = () => {
    pin(null);
    setHover(null);
  };
  const select = (value: Moment) => {
    const next = sameMoment(pinned, value) ? null : value;
    pin(next);
    setHover(null);
    if (play.playing) play.seek(play.index);
  };
  const seek = (e: GraphEvent) => {
    clear();
    setWindow(null);
    play.seek(steps.get(e) ?? null);
  };
  const reset = () => {
    clear();
    setWindow(null);
    play.seek(null);
  };
  const zoomControls = (
    <div className="viz-row gap-1">
      <PlotButton
        title={t(($) => $.viz_earlier_time)}
        disabled={range.from <= bounds.from}
        onClick={() => zoom({ from: range.from - size * 0.6, to: range.to - size * 0.6 })}
      >
        <ChevronLeft />
      </PlotButton>
      <PlotButton title={t(($) => $.viz_zoom_out)} disabled={!window} onClick={() => jump(level * 0.5)}>
        <Minus />
      </PlotButton>
      <button type="button" className="viz-zoom" title={t(($) => $.viz_reset)} onClick={() => zoom(null)}>
        {Number(level.toFixed(1))}×
      </button>
      <PlotButton
        title={t(($) => $.viz_zoom_in)}
        disabled={level >= maxLevel - 0.001}
        onClick={() => jump(level * 2)}
      >
        <Plus />
      </PlotButton>
      <PlotButton
        title={t(($) => $.viz_later_time)}
        disabled={range.to >= bounds.to}
        onClick={() => zoom({ from: range.from + size * 0.6, to: range.to + size * 0.6 })}
      >
        <ChevronRight />
      </PlotButton>
      <PlotButton title={t(($) => $.viz_reset)} onClick={reset}>
        <RotateCcw />
      </PlotButton>
    </div>
  );
  const badge = (e: GraphEvent["kind"]) => eventTone({ kind: e });
  return (
    <>
      <LensDetails
        target={strip}
        stats={[
          detail
            ? { label: t(($) => $.viz_record_count), value: shown.length }
            : { label: t(($) => $.tasks), value: summary.tasks },
        ]}
        extras={
          <>
            <span className="viz-timeline-key">
              {kinds.map((k) => (
                <span key={k}>
                  <i style={{ background: badge(k) }} />
                  {label[k]}
                </span>
              ))}
            </span>
            {!detail && (
              <PlotPager
                page={page}
                total={pages}
                onPage={(p) => {
                  clear();
                  onPage(p);
                  play.seek(null);
                }}
              />
            )}
          </>
        }
      />
      <div
        className="viz-stage viz-history-stage"
        onKeyDown={(e) => {
          if (e.key === "Escape" && (pinned || window || current)) {
            e.preventDefault();
            e.stopPropagation();
            reset();
          }
        }}
      >
        <div className="viz-track-area">
          {rows.length ? (
            <TimeTracks
              tracks={rows}
              range={range}
              timeZone={timeZone}
              current={current}
              cursor={play.index}
              positions={steps}
              picked={pinned}
              active={active}
              choose={select}
              hover={setHover}
              zoom={zoom}
              zoomed={!!window}
            />
          ) : (
            <p className="viz-note m-auto">{t(($) => $.viz_none)}</p>
          )}
          <div className="viz-pan-tools">
            <span className="viz-note">
              {first ? stamp(first.at) : window ? stamp(range.from) : t(($) => $.viz_groups)}
            </span>
            {zoomControls}
          </div>
        </div>
        <aside className="viz-aside">
          {task ? (
            <div className="viz-profile">
              <div className="viz-row gap-1">
                {pinned && <Pin />}
                <TaskJump index={index} task={task} />
                <span className="ml-auto" />
                {!!pinned && (
                  <PlotButton title={t(($) => $.viz_close)} onClick={clear}>
                    <X />
                  </PlotButton>
                )}
              </div>
              <div className="viz-note mt-1 truncate">
                {task.workspace
                  ? index.workspaces.get(task.workspace)?.name
                  : task.project
                    ? index.projects.get(task.project)?.name
                    : null}
              </div>
              <div className="viz-row mt-1 flex-wrap">
                {!detail && (
                  <PlotButton
                    title={t(($) => $.viz_focus_task)}
                    onClick={() => {
                      onPage(page);
                      expand(task.id);
                    }}
                  >
                    <Layers />
                    {t(($) => $.viz_focus_task)}
                  </PlotButton>
                )}
                {relevant.length > 0 && level < maxLevel - 0.001 && (
                  <PlotButton title={t(($) => $.viz_group_detail)} onClick={focus}>
                    <Scan />
                    {t(($) => $.viz_group_detail)}
                  </PlotButton>
                )}
              </div>
            </div>
          ) : null}
          <EventFeed index={index} timeZone={timeZone} events={relevant} focus={current} onPick={seek} />
        </aside>
      </div>
      <ActivityPlayback
        state={play}
        events={stream}
        timeZone={timeZone}
        onStart={() => {
          clear();
          setWindow(null);
        }}
      />
    </>
  );
}
