// All thicknesses share the same scale. Labels for small categories retain a
// minimum hit area, but the bands keep their true proportional thickness.
export type FlowNode = { id: string; label: string; color: string };
export type FlowEdge = { from: string; to: string; count: number };
export type FlowSelection = { from?: string; to?: string; open?: boolean };
type Segment = FlowNode & { y: number; length: number; count: number };
export function matchesFlow(edge: Pick<FlowEdge, "from" | "to">, focus: FlowSelection | null) {
  return (
    (!focus?.from || edge.from === focus.from) &&
    (!focus?.to || edge.to === focus.to) &&
    (!focus?.open || edge.to === "blocked" || edge.to === "started" || edge.to === "unstarted")
  );
}

function place(nodes: FlowNode[], counts: Map<string, number>, height: number, unit: number) {
  const used = nodes.filter((n) => counts.has(n.id));
  const length = used.reduce((sum, n) => sum + Math.max(30, (counts.get(n.id) ?? 0) * unit), 0);
  const gap = (height - length) / used.length;
  let offset = gap / 2;
  return used.map((item) => {
    const count = counts.get(item.id)!;
    const length = count * unit;
    const y = offset + Math.max(30, length) / 2;
    offset += Math.max(30, length) + gap;
    return { ...item, count, y, length };
  });
}
export function flowLayout(left: FlowNode[], right: FlowNode[], edges: FlowEdge[], height: number) {
  const leftIds = new Set(left.map((n) => n.id)),
    rightIds = new Set(right.map((n) => n.id));
  const fromCounts = new Map<string, number>(),
    toCounts = new Map<string, number>();
  const matrix = new Map<string, Map<string, number>>();
  for (const { from, to, count } of edges) {
    if (count <= 0 || !Number.isFinite(count) || !leftIds.has(from) || !rightIds.has(to)) continue;
    fromCounts.set(from, (fromCounts.get(from) ?? 0) + count);
    toCounts.set(to, (toCounts.get(to) ?? 0) + count);
    const row = matrix.get(from) ?? new Map<string, number>();
    row.set(to, (row.get(to) ?? 0) + count);
    matrix.set(from, row);
  }
  if (!fromCounts.size) return { sources: [], targets: [], bands: [] };
  const fit = (counts: Map<string, number>) => {
    let lo = 0,
      hi = height;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      let total = 0;
      for (const count of counts.values()) total += Math.max(30, mid * count) + 8;
      if (total > height) hi = mid;
      else lo = mid;
    }
    return lo;
  };
  const unit = Math.min(fit(fromCounts), fit(toCounts));
  const sources = place(left, fromCounts, height, unit),
    targets = place(right, toCounts, height, unit);
  const cursor = (n: Segment) => n.y - n.length / 2;
  const end = targets.map(cursor);
  const bands = [];
  for (const source of sources) {
    let start = cursor(source);
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i]!;
      const count = matrix.get(source.id)?.get(target.id);
      if (!count) continue;
      const thickness = count * unit;
      bands.push({ from: source.id, to: target.id, source, target, count, thickness, start, end: end[i]! });
      start += thickness;
      end[i] = end[i]! + thickness;
    }
  }
  return { sources, targets, bands };
}
export function bandPath(x: number, y: number, x2: number, y2: number, width: number) {
  const mid = (x + x2) / 2;
  return `M${x},${y} C${mid},${y} ${mid},${y2} ${x2},${y2} v${width} C${mid},${y2 + width} ${mid},${y + width} ${x},${y + width}Z`;
}
