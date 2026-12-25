"use client";
import { useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Crown } from "@multica/ui/icons";
import { useT } from "@multica/views/i18n";
import { useActorText } from "./activity-content";
import { ink } from "./overview-series";
import {
  sameSeat,
  seatRise,
  seatRow,
  type Period,
  type Selection,
  type seatsFor,
  type taskMatrix,
} from "./squad-series";

export function periodLabel(period: Period) {
  return period.start === period.end ? period.start : period.start + " – " + period.end;
}
const tones = ["aqua", "iris", "amber", "blue", "pink"];
export const seatColor = (i: number) => ink(tones[i % tones.length]!);

type Props = {
  width: number;
  /** The height the rows share; omitted when the chart is content-sized. */
  height?: number;
  /**
   * The row count `height` is shared by: a full page, so every page of the
   * chart draws the same count at the same bar height. Defaults to `seats`.
   */
  rows?: number;
  seats: ReturnType<typeof seatsFor>;
  periods: Period[];
  matrix: ReturnType<typeof taskMatrix>;
  active: Selection | null;
  pinned: Selection | null;
  choose: (point: Selection) => void;
  hover: (point: Selection | null) => void;
  metric: string;
};
const dateMark = (iso: string) => Number(iso.slice(5, 7)) + "/" + Number(iso.slice(8, 10));
/** Room above each bar band for the value labels. */
const LABEL_ROOM = 16;
type Cell = { row: number; column: number };

/**
 * One row of flat bars per executor over a shared time axis: every row uses
 * the same x scale, so a date tick lines up with every row's bar, and a bar's
 * height is its count relative to the peak cell.
 */
export function SquadGrid({ width, height, rows, seats, periods, matrix, active, pinned, choose, hover, metric }: Props) {
  const { t } = useT("overview");
  const actorName = useActorText();
  const svg = useRef<SVGSVGElement>(null);
  const [rover, setRover] = useState<Selection | null>(null);
  if (!seats.length) return <div className="viz-note m-auto">{t(($) => $.viz_team_empty)}</div>;
  if (!width) return null;
  const compact = width < 480;
  const count = periods.length;
  const labelWidth = compact ? 80 : 114;
  const space = compact ? 8 : 18;
  const cellWidth = (width - labelWidth - space) / count;
  const gap = cellWidth > 21 ? 4 : 2;
  const barWidth = Math.max(1, cellWidth - gap);
  const rise = seatRise(height, Math.max(rows ?? 0, seats.length), compact);
  const pitch = rise + seatRow.extra;
  const chartHeight = seats.length * pitch;
  const total = chartHeight + seatRow.axis;
  const tickEvery = Math.max(1, Math.ceil(46 / cellWidth));
  // Every bar gets its number when the columns have room for the widest one.
  const labelAll = cellWidth >= Math.max(18, String(matrix.peak).length * 8);
  const value = (row: number, column: number) => matrix.rows.get(seats[row]!.actor.id)?.[column] ?? 0;
  const baseline = (row: number) => row * pitch + LABEL_ROOM + rise;

  // One tab stop for the whole chart; arrow keys move between bars that have a value.
  const filled = (row: number) => periods.flatMap((_, column) => (value(row, column) ? [column] : []));
  const tabCell = (): Cell | null => {
    for (const seat of [rover, pinned]) {
      if (seat?.column == null) continue;
      const row = seats.findIndex((entry) => entry.actor.id === seat.actor);
      if (row >= 0 && value(row, seat.column)) return { row, column: seat.column };
    }
    for (let row = 0; row < seats.length; row++) {
      const first = filled(row)[0];
      if (first !== undefined) return { row, column: first };
    }
    return null;
  };
  const tabbable = tabCell();
  const nearest = (row: number, column: number) =>
    filled(row).reduce<number | undefined>(
      (best, c) => (best === undefined || Math.abs(c - column) < Math.abs(best - column) ? c : best),
      undefined,
    );
  const move = (from: Cell, e: KeyboardEvent) => {
    let target: Cell | null = null;
    const columns = filled(from.row);
    if (e.key === "ArrowRight") {
      const next = columns.find((c) => c > from.column);
      if (next !== undefined) target = { row: from.row, column: next };
    } else if (e.key === "ArrowLeft") {
      const next = columns.findLast((c) => c < from.column);
      if (next !== undefined) target = { row: from.row, column: next };
    } else if (e.key === "Home" || e.key === "End") {
      const next = e.key === "Home" ? columns[0] : columns.at(-1);
      if (next !== undefined) target = { row: from.row, column: next };
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      for (let row = from.row + step; row >= 0 && row < seats.length; row += step) {
        const column = nearest(row, from.column);
        if (column !== undefined) {
          target = { row, column };
          break;
        }
      }
    } else return;
    e.preventDefault();
    if (!target) return;
    svg.current?.querySelector<SVGGElement>(`[data-cell="${target.row}-${target.column}"]`)?.focus();
  };

  return (
    <div className="viz-surface-grid" style={{ height: total }}>
      {seats.map(({ actor, leader, member }, i) => {
        const cell = { actor: actor.id };
        const sum = matrix.totals.get(actor.id) ?? 0;
        const name = actorName(actor);
        const note = leader ? t(($) => $.leader) : member ? "" : t(($) => $.viz_outside);
        return (
          <button
            key={actor.id}
            type="button"
            className="viz-seat"
            title={[name, note, t(($) => $.viz_cell_tip, { count: sum })].filter(Boolean).join(" · ")}
            aria-label={name}
            aria-pressed={sameSeat(pinned, cell)}
            style={
              {
                "--seat-color": seatColor(i),
                width: labelWidth - 4,
                top: baseline(i) - rise / 2,
              } as CSSProperties
            }
            data-active={active?.actor === actor.id || undefined}
            onPointerEnter={(e) => {
              if (e.pointerType !== "touch") hover(cell);
            }}
            onPointerLeave={() => hover(null)}
            onFocus={() => hover(cell)}
            onBlur={() => hover(null)}
            onClick={() => choose(cell)}
          >
            <span className="truncate">{name}</span>
            <span className="viz-row gap-1">
              {leader && <Crown aria-label={note} />}
              <b>{sum}</b>
              {(!member || leader) && !compact && <span className="viz-note truncate">{note}</span>}
            </span>
          </button>
        );
      })}
      <svg ref={svg} className="viz-bars" width={width} height={total} role="group" aria-label={metric}>
        {active?.column != null && (
          <rect
            className="viz-bar-column"
            x={labelWidth + active.column * cellWidth}
            y={0}
            width={cellWidth}
            height={chartHeight}
            rx={4}
          />
        )}
        {seats.map(({ actor }, row) => {
          const y0 = baseline(row);
          const tone = seatColor(row);
          const muted = !!active && active.actor !== actor.id;
          const rowFocus = active?.actor === actor.id && active.column != null;
          return (
            <g key={actor.id} className="viz-bar-row" style={{ color: tone, opacity: muted ? 0.45 : 1 }}>
              <line
                x1={labelWidth}
                x2={labelWidth + count * cellWidth}
                y1={y0 + 0.5}
                y2={y0 + 0.5}
                stroke="var(--viz-line)"
              />
              {periods.map((period, column) => {
                const n = value(row, column);
                if (!n) return null;
                const cell = { actor: actor.id, column };
                const chosen = sameSeat(active, cell);
                const x = labelWidth + column * cellWidth + gap / 2;
                const h = Math.max(2, (rise * n) / matrix.peak);
                const title = [
                  actorName(actor),
                  periodLabel(period),
                  t(($) => $.viz_cell_tip, { count: n }),
                ].join(" · ");
                const here = { row, column };
                const labelled = labelAll || chosen || (!active && n === matrix.peak);
                return (
                  <g
                    key={period.start}
                    className="viz-bar"
                    data-cell={row + "-" + column}
                    role="button"
                    tabIndex={tabbable?.row === row && tabbable.column === column ? 0 : -1}
                    aria-label={title}
                    aria-pressed={sameSeat(pinned, cell)}
                    style={{ opacity: rowFocus && !chosen ? 0.55 : 1 }}
                    onPointerEnter={(e) => {
                      if (e.pointerType !== "touch") hover(cell);
                    }}
                    onPointerLeave={() => hover(null)}
                    onFocus={() => {
                      setRover(cell);
                      hover(cell);
                    }}
                    onBlur={() => hover(null)}
                    onClick={() => choose(cell)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        choose(cell);
                      } else move(here, e);
                    }}
                  >
                    <title>{title}</title>
                    <rect
                      className="viz-bar-hit"
                      x={x - gap / 2}
                      y={y0 - rise - LABEL_ROOM}
                      width={cellWidth}
                      height={rise + LABEL_ROOM}
                    />
                    <rect
                      className="viz-bar-fill"
                      x={x}
                      y={y0 - h}
                      width={barWidth}
                      height={h}
                      rx={Math.min(2, barWidth / 2, h / 2)}
                      fill={tone}
                      data-chosen={chosen || undefined}
                    />
                    {labelled && (
                      <text
                        className="viz-bar-value"
                        x={x + barWidth / 2}
                        y={y0 - h - 4}
                        textAnchor="middle"
                        fill={chosen ? "var(--viz-ink)" : tone}
                      >
                        {n}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          );
        })}
        {periods.map((period, i) =>
          i % tickEvery === 0 || (i === count - 1 && i % tickEvery > tickEvery * 0.7) ? (
            <text
              key={i}
              className="viz-bar-tick"
              x={labelWidth + (i + 0.5) * cellWidth}
              y={total - 9}
              textAnchor={i === count - 1 && cellWidth < 36 ? "end" : "middle"}
              fill={active?.column === i ? "var(--viz-ink)" : "var(--viz-muted)"}
            >
              {dateMark(period.start)}
            </text>
          ) : null,
        )}
      </svg>
    </div>
  );
}
