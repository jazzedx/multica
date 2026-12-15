import type { Issue } from "@multica/core/types";
import { issueStatusCategory } from "@multica/core/issues";
import type { Mission } from "../mission-model";
import type { FlowNode } from "./flow-layout";

const palette = ["iris", "blue", "aqua", "pink", "amber", "green", "red", "dim"];
const destinations = ["blocked", "started", "unstarted", "done", "closed", "unknown"] as const;
export type Destination = (typeof destinations)[number];
export const statusTone: Record<Destination, string> = {
  blocked: "red",
  started: "blue",
  unstarted: "amber",
  done: "aqua",
  closed: "muted",
  unknown: "dim",
};
export const ink = (tone: string) => "var(--viz-" + tone + ")";
export function issueGroup(issue: Pick<Issue, "status" | "status_category">): Destination {
  return issue.status === "blocked" ? "blocked" : (issueStatusCategory(issue) ?? "unknown");
}
export function missionMap(missions: Mission[]) {
  const map = new Map<string, Issue>();
  for (const mission of missions) {
    map.set(mission.root.id, mission.root);
    for (const node of mission.nodes) map.set(node.issue.id, mission.root);
  }
  return map;
}
export function distribution(
  issues: Issue[],
  group: (issue: Issue) => { id: string; label: string },
  other: string,
) {
  const grouped = new Map<string, { id: string; label: string; count: number }>();
  const rows = issues.map((issue) => {
    const source = group(issue);
    const bucket = grouped.get(source.id);
    if (bucket) bucket.count += 1;
    else grouped.set(source.id, { ...source, count: 1 });
    return { issue, from: source.id, to: issueGroup(issue) };
  });
  const sorted = Array.from(grouped.values()).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const keys = sorted.length > 8 ? [...sorted.slice(0, 7), { id: "others", label: other }] : sorted;
  const left: FlowNode[] = keys.map(({ id, label }, index) => ({ id, label, color: ink(palette[index]!) }));
  const ids = new Set(left.map((n) => n.id));
  const pairs = new Map<string, { from: string; to: Destination; count: number }>();
  const totals = new Map<Destination, number>();
  for (const row of rows) {
    if (!ids.has(row.from)) row.from = "others";
    const { from, to } = row;
    const key = from + "|" + to;
    const edge = pairs.get(key);
    if (edge) edge.count++;
    else pairs.set(key, { from, to, count: 1 });
    totals.set(to, (totals.get(to) ?? 0) + 1);
  }
  rows.sort(
    (a, b) =>
      destinations.indexOf(a.to) - destinations.indexOf(b.to) ||
      b.issue.updated_at.localeCompare(a.issue.updated_at) ||
      b.issue.number - a.issue.number,
  );
  return {
    rows,
    left,
    links: [...pairs.values()],
    destinations: destinations.filter((key) => totals.has(key)),
    totals,
  };
}
