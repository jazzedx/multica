import type { GraphActor } from "../../graph-data";
import type { NetworkStats } from "./activity-series";
import type { Point } from "./camera";

export const MAX_ORBIT = 20;
export const orbitScene = { width: 960, height: 604 };
export const origin = { x: orbitScene.width / 2, y: orbitScene.height / 2 - 8 };
export const rings = [
  { x: 212, y: 122 },
  { x: 398, y: 232 },
];
export const pocket = { width: 432, height: 470 };
export const pocketOrigin = { x: 216, y: 225 };
export const pocketRings = [{ x: 152, y: 171 }];

export function orderOrbit(stats: NetworkStats, pivotId: string | null) {
  const active = stats.ranked.filter((a) => a.events || (!a.actor.archived && a.actor.kind === "agent"));
  const pivot = pivotId ? stats.activity.get(pivotId) : null;
  const center = pivot ?? active.find((n) => n.actor.kind === "agent") ?? active[0];
  if (!center) return [];
  const counts = new Map<string, number>();
  for (const pair of stats.pairs) {
    const id =
      pair.source === center.actor.id ? pair.target : pair.target === center.actor.id ? pair.source : null;
    if (id) counts.set(id, (counts.get(id) ?? 0) + pair.count);
  }
  const partners = active.filter((a) => center.partners.has(a.actor.id));
  partners.sort((a, b) => (counts.get(b.actor.id) ?? 0) - (counts.get(a.actor.id) ?? 0));
  const remaining = active.filter((a) => a !== center && !center.partners.has(a.actor.id));
  return [center, ...partners, ...remaining].map((s) => s.actor);
}

// Retain the hub across pages. When replaying a transfer, keep both endpoints
// visible without moving unrelated nodes between steps.
export function orbitPage(
  order: GraphActor[],
  compact: boolean,
  requested: number,
  follow: string[],
  actors: Map<string, GraphActor>,
) {
  const size = (compact ? 9 : MAX_ORBIT) - 1;
  const pages = Math.max(1, Math.ceil((order.length - 1) / size));
  const idx = follow[0] ? order.findIndex((a) => a.id === follow[0]) : -1;
  const page = idx > 0 ? Math.floor((idx - 1) / size) : Math.min(requested, pages - 1);
  const list = order.slice(0, 1).concat(order.slice(1 + page * size, 1 + (page + 1) * size));
  for (const id of follow) {
    const actor = actors.get(id);
    if (!actor || list.some((a) => a.id === id)) continue;
    if (list.length <= size) list.push(actor);
    else {
      const last = list.findLastIndex((a, i) => i > 0 && !follow.includes(a.id));
      if (last > 0) list[last] = actor;
    }
  }
  return { page, pages, list };
}
export function arrangeOrbit(actors: GraphActor[], compact = false) {
  const hub = compact ? pocketOrigin : origin;
  return actors.map((actor, i) => {
    if (i === 0) return { actor, ...hub };
    const inner = i < 7;
    const count = compact ? actors.length - 1 : inner ? Math.min(6, actors.length - 1) : actors.length - 7;
    const rank = inner || compact ? i - 1 : i - 7;
    const a = (2 * Math.PI * rank) / count + (inner && !compact ? 0 : -Math.PI / 2);
    const ring = compact ? pocketRings[0]! : inner ? rings[0]! : rings[1]!;
    return { actor, x: hub.x + ring.x * Math.cos(a), y: hub.y + ring.y * Math.sin(a) };
  });
}
export function arcBetween(a: Point, b: Point) {
  const c = arcControl(a, b);
  return `M${a.x},${a.y}Q${c.x},${c.y} ${b.x},${b.y}`;
}
function arcControl(a: Point, b: Point) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const curve = Math.min(0.19, 64 / (length || 1));
  return { x: (a.x + b.x) / 2 - (b.y - a.y) * curve, y: (a.y + b.y) / 2 + (b.x - a.x) * curve };
}
/**
 * The same arc as `arcBetween`, cut back from both ends along its tangents so
 * it starts at the source node's rim and stops `end` short of the target's
 * centre, where an arrowhead can sit outside the target node. Arcs too short
 * to cut keep their full length.
 */
export function wireBetween(a: Point, b: Point, start: number, end: number) {
  const c = arcControl(a, b);
  if (Math.hypot(b.x - a.x, b.y - a.y) <= start + end + 8) return arcBetween(a, b);
  const along = (from: Point, to: Point, by: number) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: from.x + ((to.x - from.x) * by) / length, y: from.y + ((to.y - from.y) * by) / length };
  };
  const p = along(a, c, start),
    q = along(b, c, end);
  const round = (n: number) => Math.round(n * 100) / 100;
  return `M${round(p.x)},${round(p.y)}Q${c.x},${c.y} ${round(q.x)},${round(q.y)}`;
}

/** Stroke width of a pair, on a square-root scale from 1px to 5px against the busiest pair. */
export function wireWidth(count: number, max: number) {
  if (max <= 0 || count <= 0) return 1;
  return 1 + 4 * Math.sqrt(Math.min(count, max) / max);
}

/**
 * How strongly a pair is drawn. With an active actor, its pairs are traced and
 * the rest dimmed. With nothing active, the hub's pairs keep their normal
 * strength and the others fade, so the dial opens on one readable answer
 * (who the hub works with) instead of every arc at once.
 */
export type WireTone = "trace" | "dim" | "normal" | "faint";
export function wireTone(
  pair: { source: string; target: string },
  active: string | null | undefined,
  hub: string | null | undefined,
): WireTone {
  if (active) return pair.source === active || pair.target === active ? "trace" : "dim";
  return hub && (pair.source === hub || pair.target === hub) ? "normal" : "faint";
}
export const wireOpacity: Record<WireTone, number> = { trace: 0.82, dim: 0.055, normal: 0.5, faint: 0.14 };
