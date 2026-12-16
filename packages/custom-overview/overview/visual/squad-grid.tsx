"use client";
import { useId, type CSSProperties } from "react";
import { Crown } from "@multica/ui/icons";
import { useT } from "@multica/views/i18n";
import { useActorText } from "./activity-content";
import { ink } from "./overview-series";
import { sameSeat, type Period, type Selection, type seatsFor, type runMatrix } from "./squad-series";

export function periodLabel(period: Period) {
  return period.start === period.end ? period.start : period.start + " – " + period.end;
}
const tones = ["aqua", "iris", "amber", "blue", "pink"];
export const seatColor = (i: number) => ink(tones[i % tones.length]!);

type Props = {
  width: number;
  seats: ReturnType<typeof seatsFor>;
  periods: Period[];
  matrix: ReturnType<typeof runMatrix>;
  active: Selection | null;
  pinned: Selection | null;
  choose: (point: Selection) => void;
  hover: (point: Selection | null) => void;
  metric: string;
};
function polygon(x: number, y: number, w: number, d: number, lean: number) {
  return `M${x},${y}h${w}l${-lean},${d}h${-w}Z`;
}
const dateMark = (iso: string) => Number(iso.slice(5, 7)) + "/" + Number(iso.slice(8, 10));

export function SquadGrid({ width, seats, periods, matrix, active, pinned, choose, hover, metric }: Props) {
  const { t } = useT("overview");
  const actorName = useActorText();
  const id = useId();
  if (!width || !seats.length) return <div className="viz-note m-auto">{t(($) => $.viz_team_empty)}</div>;
  const compact = width < 480;
  const count = periods.length;
  const labelWidth = compact ? 80 : 114;
  const space = compact ? 8 : 18;
  const lean = Math.min(compact ? 10 : 23, ((width - labelWidth - space) * 0.16) / seats.length);
  const cellWidth = (width - labelWidth - space - lean * seats.length) / count;
  const gap = cellWidth > 21 ? 4 : 2;
  const depth = compact ? 14 : 22;
  const rise = compact ? 39 : seats.length > 3 ? 45 : 60;
  const spacing = depth + rise + (compact ? 15 : 20);
  const top = rise + 24;
  const height = top + spacing * (seats.length - 1) + depth + 40;
  const tickEvery = Math.max(1, Math.ceil(46 / cellWidth));
  return (
    <div className="viz-surface-grid" style={{ height }}>
      <svg className="viz-blocks" width={width} height={height} role="group" aria-label={metric}>
        <defs>
          {seats.map(({ actor }, row) => (
            <linearGradient x1="0" x2="0" y1="0" y2="1" key={actor.id} id={id + "-shade" + row}>
              <stop stopColor={seatColor(row)} stopOpacity=".96" />
              <stop offset="1" stopColor={seatColor(row)} stopOpacity=".31" />
            </linearGradient>
          ))}
        </defs>
        {active?.column != null && (
          <path
            d={seats
              .map((_, i) => {
                const x =
                  labelWidth +
                  (seats.length - i - 0.5) * lean +
                  ((active.column ?? 0) + 0.5) * cellWidth -
                  gap / 2;
                return (i ? "L" : "M") + x + "," + (top + i * spacing + depth / 2);
              })
              .join("")}
            fill="none"
            stroke="var(--viz-muted)"
            strokeOpacity=".72"
            strokeDasharray="3 4"
          />
        )}
        {seats.map(({ actor }, row) => {
          const x0 = labelWidth + (seats.length - row) * lean;
          const y = top + row * spacing;
          const tone = seatColor(row);
          const muted = active && active.actor !== actor.id;
          return (
            <g key={actor.id} className="viz-cube-row" style={{ color: tone, opacity: muted ? 0.38 : 1 }}>
              <path
                d={`M${x0 - lean},${y + depth + 5}h${count * cellWidth}`}
                stroke={tone}
                opacity={0.25}
                strokeDasharray="2 4"
              />
              {periods.map((period, column) => {
                const cell = { actor: actor.id, column };
                const chosen = sameSeat(active, cell);
                const value = matrix.rows.get(actor.id)?.[column] ?? 0;
                const x = x0 + column * cellWidth,
                  w = cellWidth - gap;
                const h = value ? Math.max(3, (rise * value) / matrix.peak) : 0;
                const title = [actorName(actor), periodLabel(period), metric + " " + value].join(" · ");
                const focusColumn = active?.column === column;
                const emphasis = chosen || (active?.actor === actor.id && active.column == null);
                const fill = emphasis ? "var(--viz-ink)" : tone;
                const topFace = polygon(x, y - h, w, depth, lean);
                return (
                  <g
                    key={period.start}
                    className="viz-cube"
                    data-elevated={!!value || undefined}
                    role={value ? "button" : undefined}
                    tabIndex={value ? 0 : undefined}
                    aria-label={value ? title : undefined}
                    aria-pressed={value ? sameSeat(pinned, cell) : undefined}
                    onPointerEnter={(e) => {
                      if (e.pointerType !== "touch" && value) hover(cell);
                    }}
                    onPointerLeave={() => hover(null)}
                    onFocus={() => hover(cell)}
                    onBlur={() => hover(null)}
                    onClick={() => {
                      if (value) choose(cell);
                    }}
                    onKeyDown={(e) => {
                      if (value && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        e.stopPropagation();
                        choose(cell);
                      }
                    }}
                  >
                    <title>{title}</title>
                    <path
                      d={polygon(x, y, w, depth, lean)}
                      fill={tone}
                      fillOpacity={focusColumn ? 0.21 : 0.07}
                      stroke={tone}
                      strokeOpacity={focusColumn ? 0.67 : 0.21}
                    />
                    {!!value && (
                      <g
                        className="viz-cube-rise"
                        style={{ opacity: active && !muted && !emphasis ? 0.46 : 1 }}
                      >
                        <path
                          d={`M${x - lean},${y + depth}v${-h}h${w}v${h}Z`}
                          fill={`url(#${id}-shade${row})`}
                          stroke={tone}
                          strokeOpacity=".33"
                        />
                        <path
                          d={`M${x + w - lean},${y + depth}v${-h}l${lean},${-depth}v${h}Z`}
                          fill={tone}
                          fillOpacity=".43"
                          stroke={tone}
                          strokeOpacity=".25"
                        />
                        <path
                          className="viz-cube-face"
                          d={topFace}
                          fill={fill}
                          stroke={fill}
                          strokeWidth={chosen ? 2 : 1}
                        />
                        {(chosen || (!active && matrix.peak === value && cellWidth >= 23)) && (
                          <text
                            className="viz-cube-value"
                            x={x + (w - lean) / 2}
                            y={y - h - 6}
                            textAnchor="middle"
                            fill={fill}
                          >
                            {value}
                          </text>
                        )}
                      </g>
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
              x={labelWidth + (i + 0.5) * cellWidth}
              y={height - 11}
              textAnchor={i === count - 1 && cellWidth < 36 ? "end" : "middle"}
              fill={active?.column === i ? "var(--viz-ink)" : "var(--viz-muted)"}
            >
              {dateMark(period.start)}
            </text>
          ) : null,
        )}
      </svg>
      {seats.map(({ actor, leader, member }, i) => {
        const cell = { actor: actor.id };
        const total = matrix.rows.get(actor.id)?.reduce((a, n) => a + n, 0) ?? 0;
        const name = actorName(actor);
        const note = leader ? t(($) => $.leader) : member ? "" : t(($) => $.viz_outside);
        return (
          <button
            key={actor.id}
            type="button"
            className="viz-seat"
            title={[name, note, metric + " " + total].filter(Boolean).join(" · ")}
            aria-label={name}
            aria-pressed={sameSeat(pinned, cell)}
            style={
              {
                "--seat-color": seatColor(i),
                width: labelWidth - 4,
                left: (seats.length - i - 1) * lean,
                top: top + i * spacing + depth / 2,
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
              <b>{total}</b>
              {(!member || leader) && !compact && <span className="viz-note truncate">{note}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
