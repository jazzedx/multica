"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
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
  isSmallTrack,
  rangeFor,
  rowsForHeight,
  timelineCounts,
  timelinePage,
  viewRange,
  throughCursor,
  type TimelineMode,
  type TimeRange,
} from "./task-timeline";

/** Rows per page where the chart is content-sized (stacked layout, no fill). */
const PAGE = 7;
export function TasksPlot({ toolbar, resetKey, filterKey = resetKey, ...data }: PlotProps) {
  const { t } = useT("overview");
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<TimelineMode>("all");
  const [expanded, setTaskId] = useState<string>();
  // The first row on screen, so a page size that follows the window height
  // keeps the same rows in view. It belongs to the range and project it was
  // set under: another task list opens on its first row (a refresh keeps it).
  // The reset is stored, so going back to an earlier range does not restore
  // the row that range was left on.
  const [row, setRow] = useState({ first: 0, filter: filterKey });
  if (row.filter !== filterKey) setRow({ first: 0, filter: filterKey });
  const firstRow = row.filter === filterKey ? row.first : 0;
  const setFirstRow = (first: number) => setRow({ first, filter: filterKey });
  // A task expanded before the range or project changed may be gone now.
  // Forget it then, so it does not reopen by itself when it comes back.
  const taskId = expanded && data.tasks.some((task) => task.id === expanded) ? expanded : undefined;
  if (expanded && !taskId) setTaskId(undefined);
  const model = useMemo(
    () => buildTimeline(data.tasks, data.events, query, mode, taskId),
    [data.tasks, data.events, query, mode, taskId],
  );
  const counts = useMemo(() => timelineCounts(data.tasks, data.events, query), [data.tasks, data.events, query]);
  const change = (next: TimelineMode) => {
    setMode(next);
    setFirstRow(0);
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
              className="min-w-40 flex-1 basis-48"
              query={query}
              label={t(($) => $.viz_search)}
              onChange={(v) => {
                setFirstRow(0);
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
        firstRow={firstRow}
        onFirstRow={setFirstRow}
        expand={setTaskId}
        strip={strip}
      />
    </PlotFrame>
  );
}

type Props = {
  data: SceneData;
  model: ReturnType<typeof buildTimeline>;
  firstRow: number;
  onFirstRow: (row: number) => void;
  expand: (id: string) => void;
  strip: HTMLElement | null;
};
function Timeline({ data, model, firstRow, onFirstRow, expand, strip }: Props) {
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
  // Hover and focus only light up the chart; the side panel changes on a
  // click (a pin) or with playback, so it does not flicker under the pointer.
  const active = pinned ?? hover ?? follow;
  const chosen = pinned ?? follow;
  const fit = useTrackFit();
  const perPage = detail
    ? kinds.length
    : fit.box
      ? rowsForHeight(fit.box.height, isSmallTrack(fit.box.width))
      : PAGE;
  const { page, pages, start, end } = detail
    ? timelinePage(tracks.length, perPage, 0)
    : timelinePage(tracks.length, perPage, firstRow, follow ? positions.get(follow.track) : undefined);
  const rows = useMemo(() => tracks.slice(start, end), [tracks, start, end]);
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
  const hit = chosen ? tracks[positions.get(chosen.track) ?? -1] : null;
  const task = detail ?? hit?.task;
  const relevant = chosen?.items ?? (hit ? throughCursor(hit, steps, play.index) : shown);
  // The footer readout follows the pointer like the chart does.
  const first = active?.items?.[0];
  const from = chosen?.items?.[0],
    to = chosen?.items?.at(-1);
  const anchor = from && to ? (from.at + to.at) / 2 : (current?.at ?? (range.from + range.to) / 2);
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
      <button type="button" className="viz-zoom" title={t(($) => $.viz_zoom_reset)} onClick={() => zoom(null)}>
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
          <span className="viz-timeline-key">
            {kinds.map((k) => (
              <span key={k}>
                <i style={{ background: badge(k) }} />
                {label[k]}
              </span>
            ))}
          </span>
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
          <div ref={fit.ref} className="viz-track-fit">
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
          </div>
          <div className="viz-pan-tools">
            <span className="viz-note">
              {first ? stamp(first.at) : window ? stamp(range.from) : t(($) => $.viz_groups)}
            </span>
            <div className="viz-track-tools">
              {!detail && (
                <PlotPager
                  page={page}
                  total={pages}
                  onPage={(p) => {
                    clear();
                    onFirstRow(p * perPage);
                    play.seek(null);
                  }}
                />
              )}
              {zoomControls}
            </div>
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
                      // Come back to the page in view, even when playback chose it.
                      onFirstRow(start);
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
          <EventFeed
            index={index}
            timeZone={timeZone}
            events={relevant}
            focus={current}
            onPick={seek}
            showTask={!task}
          />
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

/**
 * The box the rows have to fit in, or null where the rows set the height
 * themselves. CSS marks the fixed-height case with `--track-fit: 1` (the
 * fill layout above the stacked breakpoint); measuring a content-sized box
 * would only read back the rows it already holds. Measured before paint so a
 * remount (search, lens) does not flash the fallback page size.
 */
function useTrackFit() {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const fixed = getComputedStyle(el).getPropertyValue("--track-fit").trim() === "1";
      const width = el.clientWidth,
        height = el.clientHeight;
      setBox((old) =>
        !fixed || !width || !height
          ? null
          : old?.width === width && old.height === height
            ? old
            : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, box };
}
