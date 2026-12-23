import type { BoardGraph, GraphActor, GraphEvent, GraphTask } from "../../graph-data";

export function byId<T extends { id: string }>(list: readonly T[]) {
  return new Map(list.map((item) => [item.id, item]));
}
export function indexGraph(graph: BoardGraph) {
  const actors = byId(graph.actors);
  const tasks = byId(graph.tasks);
  const workspaces = byId(graph.workspaces);
  const projects = byId(graph.projects);
  const byTask = new Map<string, GraphEvent[]>();
  for (const event of graph.events) {
    const history = byTask.get(event.issue) ?? [];
    history.push(event);
    byTask.set(event.issue, history);
  }
  return { graph, actors, tasks, projects, workspaces, byTask };
}
export type GraphIndex = ReturnType<typeof indexGraph>;

export function eventIds(e: GraphEvent) {
  const ids = [];
  if (e.from) ids.push(e.from);
  if (e.to && e.to !== e.from) ids.push(e.to);
  return ids;
}
export function isRun(e: GraphEvent) {
  return e.kind === "run" || e.kind === "delegated";
}
/** Distinct tasks an event stream touches. */
export function distinctTasks(events: GraphEvent[]) {
  return new Set(events.map((e) => e.issue)).size;
}
export function activitySummary(events: GraphEvent[]) {
  const people = new Set<string>();
  const tasks = new Set<string>();
  let runs = 0,
    delegations = 0,
    assignments = 0;
  for (const e of events) {
    tasks.add(e.issue);
    for (const id of eventIds(e)) people.add(id);
    if (isRun(e)) runs++;
    if (e.kind === "delegated") delegations++;
    if (e.kind === "assigned" && e.to) assignments++;
  }
  return { runs, delegations, assignments, people: people.size, tasks: tasks.size };
}
export function includeEvent(event: GraphEvent, actorId: string) {
  return event.from === actorId || event.to === actorId;
}
export function activityWindow(index: GraphIndex, start: number | null, project: string) {
  const events = index.graph.events.filter(
    (e) => (start === null || e.at >= start) && (!project || index.tasks.get(e.issue)?.project === project),
  );
  const active = new Set(events.map((e) => e.issue));
  const tasks = index.graph.tasks.filter(
    (item) => (!project || item.project === project) && (start === null || active.has(item.id)),
  );
  return { events, tasks };
}
export function taskMatches(item: GraphTask, q: string) {
  return !q || (item.identifier + " " + item.title).toLowerCase().includes(q.trim().toLowerCase());
}
type Stats = {
  actor: GraphActor;
  links: number;
  events: number;
  runs: number;
  partners: Set<string>;
  taskIds: Set<string>;
  tasks: number;
};
type Pair = { source: string; target: string; count: number; newest: GraphEvent };
export function networkStats(index: GraphIndex, events: GraphEvent[]) {
  const activity = new Map<string, Stats>();
  const pairs = new Map<string, Pair>();
  for (const actor of index.actors.values()) {
    activity.set(actor.id, {
      actor,
      links: 0,
      events: 0,
      runs: 0,
      partners: new Set(),
      taskIds: new Set(),
      tasks: 0,
    });
  }
  for (const event of events) {
    const { from, to } = event;
    const source = from ? activity.get(from) : null;
    const target = to ? activity.get(to) : null;
    if (source) {
      source.events++;
      source.taskIds.add(event.issue);
    }
    if (target) {
      if (target !== source) target.events++;
      if (isRun(event)) target.runs++;
      target.taskIds.add(event.issue);
    }
    if (!from || !to || !target || !source || from === to) continue;
    source.links++;
    target.links++;
    source.partners.add(to);
    target.partners.add(from);
    const key = from + "/" + to;
    const existing = pairs.get(key);
    if (existing) {
      existing.count++;
      existing.newest = event;
    } else pairs.set(key, { source: from, target: to, count: 1, newest: event });
  }
  for (const stats of activity.values()) stats.tasks = stats.taskIds.size;
  const ranked = Array.from(activity.values()).sort(
    (a, b) => b.links - a.links || b.events - a.events || a.actor.id.localeCompare(b.actor.id),
  );
  return { activity, ranked, pairs: [...pairs.values()] };
}
export type NetworkStats = ReturnType<typeof networkStats>;
/** Distinct actor pairs that worked together: A→B and B→A are one link. */
export function linkCount(pairs: NetworkStats["pairs"]) {
  return new Set(pairs.map((p) => (p.source < p.target ? p.source + "/" + p.target : p.target + "/" + p.source)))
    .size;
}

export function teamRecords(teamId: string, events: GraphEvent[]) {
  // An agent can be seated on several teams. Membership alone is not evidence
  // that a task or run belongs to this team.
  const stream = events.filter((e) => e.squad === teamId || includeEvent(e, teamId));
  const ids = new Set(stream.map((e) => e.issue));
  return { stream, ids };
}
export function assignedOrHandled(tasks: GraphTask[], id: string, handled: Set<string>) {
  return tasks.filter((t) => t.owner === id || handled.has(t.id));
}
