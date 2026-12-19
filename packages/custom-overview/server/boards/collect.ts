import { viewerGraph } from "./build-graph";
import { BoardsApi, type SquadMemberRow, type SquadRow, type TaskRow } from "./api";
import type { BoardsConfig, BoardsScope } from "./config";
import { mapLimit } from "./shared";
import type { RawWorkspace } from "./workspace";

const CONCURRENCY = 6;

export async function collectWorkspace(config: BoardsConfig): Promise<RawWorkspace> {
  const warnings: string[] = [];
  const api = new BoardsApi(config, warnings);

  const [members, agents, squadList, projects, issues] = await Promise.all([
    api.members(),
    api.agents(),
    api.squads(),
    api.projects(),
    api.issues(),
  ]);

  const timelines = await api.timelines(issues.map((issue) => issue.id));

  const runs = new Map<string, TaskRow>();
  const agentTasks = await mapLimit(agents, CONCURRENCY, async (agent) => {
    try {
      return await api.agentTasks(agent.id);
    } catch (error) {
      config.signal?.throwIfAborted();
      warnings.push(`agent tasks ${agent.name}: ${describe(error)}`);
      return [] as TaskRow[];
    }
  });
  for (const chunk of agentTasks) {
    for (const run of chunk) if (!runs.has(run.id)) runs.set(run.id, run);
  }

  // Squads referenced by runs, issue assignment, or timeline but missing from
  // the list (deleted squads) still get their name and seats resolved.
  const known = new Set(squadList.map((squad) => squad.id));
  const referenced = new Set<string>();
  for (const run of runs.values()) if (run.squad_id) referenced.add(run.squad_id);
  for (const issue of issues) {
    if (issue.assignee_type === "squad" && issue.assignee_id) referenced.add(issue.assignee_id);
  }
  for (const timeline of timelines.values()) {
    for (const event of timeline) {
      const details = event.details ?? {};
      if (typeof details.squad_id === "string") referenced.add(details.squad_id);
      if (details.to_type === "squad" && typeof details.to_id === "string") referenced.add(details.to_id);
    }
  }
  const extraSquads: SquadRow[] = [];
  const missing = [...referenced].filter((id) => !known.has(id)).sort();
  for (const id of missing) {
    const squad = await api.squad(id);
    if (squad) extraSquads.push(squad);
  }
  const squads = [...squadList, ...extraSquads];

  const squadMembers = new Map(
    await mapLimit(squads, CONCURRENCY, async (squad): Promise<[string, SquadMemberRow[]]> => {
      try {
        return [squad.id, await api.squadMembers(squad.id)];
      } catch (error) {
        config.signal?.throwIfAborted();
        warnings.push(`squad members ${squad.name}: ${describe(error)}`);
        return [squad.id, []];
      }
    }),
  );

  return {
    workspaceId: config.workspaceId ?? members[0]?.workspace_id ?? null,
    members,
    agents,
    squads,
    squadMembers,
    projects,
    issues,
    timelines,
    runs,
    generatedAt: new Date(),
    warnings,
  };
}

// Collect one viewer's graph for every request. Never cache one viewer's
// results for a later request.
export async function collectViewerGraph(config: BoardsConfig, scope: BoardsScope) {
  const units = scope === "global"
    ? await mapLimit(await new BoardsApi(config).workspaces(), 3, async (workspace) => ({
        workspace: { id: workspace.id, name: workspace.name ?? workspace.slug ?? "", slug: workspace.slug },
        raw: await collectWorkspace({ ...config, workspaceId: workspace.id }),
      }))
    : [{ raw: await collectWorkspace(config) }];
  return {
    graph: viewerGraph(units),
    warnings: units.reduce((sum, unit) => sum + unit.raw.warnings.length, 0),
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}