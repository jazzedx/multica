"use client";

import { useId, useMemo, useState } from "react";
import { useReducedMotion } from "@multica/core/appearance";
import type { GraphActor } from "../../graph-data";
import { Bot, Network, Pin, Target, User, Users, X } from "@multica/ui/icons";
import { useT } from "@multica/views/i18n";
import { PlotButton, PlotFrame, usePlotSize } from "@multica/views/common/plot-frame";
import { PlotSearch, PlotPager } from "./plot-controls";
import { MapViewport } from "./map-viewport";
import { usePlayback } from "./playback";
import {
  ActivityPlayback,
  ActorGlyph,
  actorColor,
  EventFeed,
  LensDetails,
  LensStrip,
  useActorText,
  type Lens,
  type PlotProps,
  type SceneData,
} from "./activity-content";
import { activitySummary, includeEvent, networkStats } from "./activity-series";
import {
  arrangeOrbit,
  arcBetween,
  orderOrbit,
  orbitScene,
  origin,
  rings,
  pocket,
  pocketOrigin,
  pocketRings,
  orbitPage,
} from "./orbit";

type Scope = "all" | "assigned" | "delegated";
export function AgentsPlot({ toolbar, resetKey, ...data }: PlotProps) {
  const [scope, setScope] = useState<Scope>("all");
  const { t } = useT("overview");
  const { events } = data;
  // Lens counts follow the range and project, never the playback cursor.
  const lenses = useMemo<Lens<Scope>[]>(() => {
    let assigned = 0,
      delegated = 0;
    for (const e of events) {
      if (e.kind === "assigned") assigned++;
      else if (e.kind === "delegated") delegated++;
    }
    return [
      { id: "all", label: t(($) => $.viz_all), count: events.length },
      { id: "assigned", label: t(($) => $.viz_assign), count: assigned },
      { id: "delegated", label: t(($) => $.viz_handoff), count: delegated },
    ];
  }, [events, t]);
  // The strip spans the frame, so it doubles as the frame's width probe.
  const { ref, width } = usePlotSize();
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  return (
    <PlotFrame
      id="agents"
      fill
      title={t(($) => $.viz_network)}
      icon={<Network />}
      caption={<span className="viz-date viz-note">{t(($) => $.viz_orbit_hint)}</span>}
      tools={toolbar}
    >
      <LensStrip ref={ref} slot={setStrip} lenses={lenses} value={scope} onChange={setScope} />
      <Orbit key={resetKey + "/" + scope} {...data} scope={scope} width={width} strip={strip} />
    </PlotFrame>
  );
}

function Orbit({
  index,
  events,
  timeZone,
  scope,
  width,
  strip,
}: SceneData & { scope: Scope; width: number; strip: HTMLElement | null }) {
  const { t } = useT("overview");
  const id = useId();
  const reduced = useReducedMotion();
  const actorName = useActorText();
  const [pivot, setPivot] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const stream = useMemo(
    () => (scope === "all" ? events : events.filter((e) => e.kind === scope)),
    [events, scope],
  );
  const play = usePlayback(stream.length, 850);
  const current = play.index === null ? null : stream[play.index];
  const shown = useMemo(
    () => (play.index === null ? stream : stream.slice(0, play.index + 1)),
    [play.index, stream],
  );
  const all = useMemo(() => networkStats(index, stream), [index, stream]);
  const stats = useMemo(
    () => (shown === stream ? all : networkStats(index, shown)),
    [index, shown, all, stream],
  );
  const summary = useMemo(() => activitySummary(shown), [shown]);
  const compact = !!width && width < 655;
  const scene = compact ? pocket : orbitScene;
  const hub = compact ? pocketOrigin : origin;
  const [requested, setPage] = useState(0);
  const order = useMemo(() => orderOrbit(all, pivot), [all, pivot]);
  const { page, pages, list } = useMemo(
    () =>
      orbitPage(
        order,
        compact,
        requested,
        [current?.to, current?.from].filter((s): s is string => !!s),
        index.actors,
      ),
    [order, compact, requested, current, index.actors],
  );
  const positions = useMemo(() => arrangeOrbit(list, compact), [list, compact]);
  const points = useMemo(() => new Map(positions.map((p) => [p.actor.id, p])), [positions]);
  const follow = current?.to ?? current?.from;
  const active = pinned ?? hover ?? follow;
  const statsOf = active ? stats.activity.get(active) : null;
  const actor = statsOf?.actor;
  const related = statsOf?.partners;
  const selected = active ? shown.filter((e) => includeEvent(e, active)) : shown;
  const visible = positions.length;
  const [searchOpen, setSearchOpen] = useState(false);
  const q = query.trim().toLowerCase();
  const matches = useMemo(() => all.ranked.filter((a) => a.actor.name.toLowerCase().includes(q)), [all, q]);
  const center = (a: GraphActor) => {
    setPage(0);
    setPivot(a.id);
    setPinned(a.id);
    setHover(null);
    setQuery("");
    setSearchOpen(false);
    play.seek(null);
  };
  const clear = () => {
    setPinned(null);
    setHover(null);
    setQuery("");
    setSearchOpen(false);
  };
  const reset = () => {
    clear();
    setPivot(null);
    setPage(0);
    play.seek(null);
  };
  const labels = {
    agent: t(($) => $.viz_agent),
    member: t(($) => $.viz_person),
    squad: t(($) => $.viz_squad),
  };
  const activePoint = follow ? points.get(follow) : pivot ? points.get(pivot) : null;
  const target = activePoint
    ? { x: activePoint.x, y: activePoint.y, key: (follow ? "event/" : "center/") + activePoint.actor.id }
    : null;
  const marks = useMemo(() => positions.map((p) => ({ ...p, color: actorColor(p.actor) })), [positions]);
  return (
    <>
      <LensDetails
        target={strip}
        stats={[
          { label: t(($) => $.viz_actors), value: summary.people },
          { label: t(($) => $.viz_links), value: stats.pairs.length },
        ]}
        extras={
          <>
            <span className="viz-actor-key">
              <span>
                <Bot />
                {labels.agent}
              </span>
              <span>
                <User />
                {labels.member}
              </span>
              <span>
                <Users />
                {labels.squad}
              </span>
            </span>
            <PlotPager
              page={page}
              total={pages}
              onPage={(next) => {
                setPage(next);
                clear();
                play.seek(null);
              }}
            />
          </>
        }
      />
      <div className="viz-stage viz-orbit-stage" data-compact={compact || undefined}>
        <MapViewport
          title={t(($) => $.viz_network)}
          scene={scene}
          origin={hub}
          target={target}
          minScale={0.6}
          markers={marks}
          onClear={pinned || pivot || current ? reset : undefined}
        >
          <svg className="viz-constellation" width={scene.width} height={scene.height} aria-hidden="true">
            <defs>
              <radialGradient id={id + "-sun"}>
                <stop stopColor="var(--viz-blue)" stopOpacity=".19" />
                <stop offset="1" stopColor="var(--viz-bg)" stopOpacity="0" />
              </radialGradient>
            </defs>
            <ellipse
              cx={hub.x}
              cy={hub.y}
              rx={scene.width * 0.49}
              ry={scene.height * 0.48}
              fill={`url(#${id}-sun)`}
            />
            <g fill="none" stroke="var(--viz-line)">
              {(compact ? pocketRings : rings).map((r, i) => (
                <ellipse key={i} cx={hub.x} cy={hub.y} rx={r.x} ry={r.y} strokeDasharray="3 6" />
              ))}
              <circle cx={hub.x} cy={hub.y} r="76" strokeDasharray="2 6" strokeWidth="4" />
              <circle cx={hub.x} cy={hub.y} r="65" />
            </g>
            {stats.pairs.map(({ source, target, count }, i) => {
              const a = points.get(source),
                b = points.get(target);
              if (!a || !b) return null;
              const path = arcBetween(a, b);
              const linked = active === source || active === target;
              const glowing = current?.from === source && current.to === target;
              const color = glowing ? "var(--viz-amber)" : actorColor(a.actor);
              const thickness = Math.min(4, 1 + Math.log2(count) * 0.45);
              return (
                <g
                  key={source + "/" + target}
                  className="viz-wire"
                  style={{ opacity: glowing ? 1 : active ? (linked ? 0.82 : 0.055) : 0.46 }}
                  data-active={linked || undefined}
                >
                  <path
                    d={path}
                    fill="none"
                    stroke={color}
                    strokeWidth={linked ? thickness + 1 : thickness}
                  />
                  {linked && (
                    <path
                      d={path}
                      fill="none"
                      stroke={color}
                      strokeOpacity=".15"
                      strokeWidth={thickness + 7}
                    />
                  )}
                  {linked && !reduced && (
                    <g>
                      <circle r={glowing ? 6 : 4} fill={color} stroke="var(--viz-bg)" strokeWidth={1}>
                        <animateMotion
                          path={path}
                          dur={glowing ? "1s" : "2.2s"}
                          begin={-i * 0.27 + "s"}
                          repeatCount="indefinite"
                        />
                      </circle>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>
          {positions.map((point, i) => {
            const a = point.actor;
            const summary = stats.activity.get(a.id)!;
            const name = actorName(a);
            const focus = active === a.id;
            return (
              <button
                className="viz-orbit-node"
                type="button"
                key={a.id}
                title={[labels[a.kind], name, t(($) => $.viz_record_count) + " " + summary.events].join(
                  " · ",
                )}
                aria-label={name}
                aria-pressed={pinned === a.id}
                data-center={i === 0 || undefined}
                data-active={focus || undefined}
                data-idle={!summary.events || undefined}
                style={{
                  left: point.x,
                  top: point.y,
                  color: actorColor(a),
                  opacity: active && !focus && !related?.has(a.id) ? 0.36 : 1,
                }}
                onPointerEnter={(e) => {
                  if (e.pointerType !== "touch" && !e.buttons) setHover(a.id);
                }}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(a.id)}
                onBlur={() => setHover(null)}
                onClick={() => {
                  setPinned(pinned === a.id ? null : a.id);
                  setHover(null);
                  setSearchOpen(false);
                  if (play.playing) play.seek(play.index);
                }}
                onDoubleClick={() => center(a)}
              >
                <span className="viz-orbit-glyph">
                  <ActorGlyph actor={a} />
                  <b>{summary.events}</b>
                </span>
                <span className="viz-orbit-label truncate">{name}</span>
              </button>
            );
          })}
          {!positions.length && (
            <p className="viz-note absolute inset-0 grid place-items-center">{t(($) => $.no_agents)}</p>
          )}
        </MapViewport>
        <aside className="viz-aside">
          <div className="viz-find-actor">
            <PlotSearch
              query={query}
              label={t(($) => $.viz_search_people)}
              onChange={(s) => {
                setQuery(s);
                setSearchOpen(!!s);
              }}
            />
            <PlotButton
              title={t(($) => $.viz_roster)}
              active={searchOpen}
              onClick={() => setSearchOpen(!searchOpen)}
            >
              <Users />
            </PlotButton>
          </div>
          {searchOpen ? (
            <div className="viz-roster">
              {!matches.length && <p className="viz-note">{t(($) => $.viz_roster_empty)}</p>}
              {matches.map(({ actor: a }) => (
                <button key={a.id} type="button" onClick={() => center(a)} title={actorName(a)}>
                  <span style={{ color: actorColor(a) }}>
                    <ActorGlyph actor={a} />
                  </span>
                  <span className="truncate">{actorName(a)}</span>
                  <span className="viz-note ml-auto">
                    {a.archived ? t(($) => $.viz_frozen) : labels[a.kind]}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <>
              {actor && statsOf ? (
                <div className="viz-profile">
                  <div className="viz-row gap-1.5">
                    <span style={{ color: actorColor(actor) }}>
                      <ActorGlyph actor={actor} />
                    </span>
                    <b className="truncate" title={actorName(actor)}>
                      {actorName(actor)}
                    </b>
                    {pinned && <Pin />}
                    <span className="ml-auto" />
                    <PlotButton title={t(($) => $.viz_center)} onClick={() => center(actor)}>
                      <Target />
                    </PlotButton>
                    <PlotButton title={t(($) => $.viz_close)} onClick={reset}>
                      <X />
                    </PlotButton>
                  </div>
                  <div className="viz-note">
                    {t(($) => $.viz_contacts)} {statsOf.partners.size} · {t(($) => $.viz_runs)} {statsOf.runs}
                  </div>
                </div>
              ) : (
                <div className="viz-note">
                  {t(($) => $.viz_visible)} {visible} / {order.length} · {t(($) => $.viz_actors)}
                </div>
              )}
              <EventFeed
                index={index}
                timeZone={timeZone}
                events={selected}
                focus={current}
                onPick={(e) => {
                  clear();
                  play.seek(stream.indexOf(e));
                }}
              />
            </>
          )}
        </aside>
      </div>
      <ActivityPlayback state={play} events={stream} timeZone={timeZone} onStart={clear} />
    </>
  );
}
