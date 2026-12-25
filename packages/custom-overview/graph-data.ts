import { z } from "zod";

// Only the identifiers and labels needed by the interactive plots cross the
// boundary. Full comments, task output and runtime settings never belong here.
const id = z.string().min(1);
const optional = id.nullish().catch(undefined);
const label = z.string().catch("");
const actor = z.object({
  id,
  name: label,
  kind: z.enum(["agent", "member", "squad"]),
  archived: z.boolean().catch(false),
});
const team = z.object({ id, leader: optional, seats: z.array(id).default([]) });
const item = z.object({
  id,
  identifier: id,
  title: label,
  status: id,
  statusCategory: optional,
  owner: optional,
  project: optional,
  workspace: optional,
  created: z.number().nullish().catch(undefined),
  updated: z.number().nullish().catch(undefined),
});
const event = z.object({
  at: z.number().finite(),
  kind: z.enum(["created", "assigned", "changed", "mentioned", "run", "delegated"]),
  issue: id,
  from: optional,
  to: optional,
  squad: optional,
  status: optional,
  end: z.number().nullish().catch(undefined),
});
const named = z.object({ id, name: label });
export const boardGraphSchema = z.object({
  asOf: z.number().finite(),
  actors: z.array(actor),
  teams: z.array(team),
  tasks: z.array(item),
  events: z.array(event),
  projects: z.array(named),
  workspaces: z.array(named.extend({ slug: optional })).default([]),
});
export type BoardGraph = z.infer<typeof boardGraphSchema>;
export type GraphEvent = BoardGraph["events"][number];
export type GraphTask = BoardGraph["tasks"][number];
export type GraphActor = BoardGraph["actors"][number];
export type GraphTeam = BoardGraph["teams"][number];

/**
 * Whether a board has nothing to draw. All boards read one graph per scope,
 * so each board decides emptiness itself: the task board needs tasks; the
 * others also draw agents and squads without tasks.
 */
export function boardGraphEmpty(view: "agents" | "squads" | "tasks", graph: BoardGraph): boolean {
  if (graph.tasks.length) return false;
  return view === "tasks" || !graph.actors.some((actor) => actor.kind !== "member");
}
