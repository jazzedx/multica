import type {
  AgentRow,
  AutopilotRow,
  IssueRow,
  MemberRow,
  ProjectRow,
  SquadMemberRow,
  SquadRow,
  TaskRow,
  TimelineRow,
} from "./api";

export type RawWorkspace = {
  workspaceId: string | null;
  members: MemberRow[];
  agents: AgentRow[];
  squads: SquadRow[];
  squadMembers: Map<string, SquadMemberRow[]>;
  projects: ProjectRow[];
  autopilots: AutopilotRow[];
  issues: IssueRow[];
  timelines: Map<string, TimelineRow[]>;
  runs: Map<string, TaskRow>;
  generatedAt: Date;
  warnings: string[];
};

export function byCreatedAsc<T extends { created_at: string }>(a: T, b: T): number {
  return a.created_at.localeCompare(b.created_at);
}

function uniqueById<T extends { id: string }>(groups: T[][]): T[] {
  const byId = new Map<string, T>();
  for (const group of groups) {
    for (const item of group) if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()];
}

function mergeMaps<T>(maps: Map<string, T>[]): Map<string, T> {
  const merged = new Map<string, T>();
  for (const map of maps) {
    for (const [key, value] of map) if (!merged.has(key)) merged.set(key, value);
  }
  return merged;
}

/** Merge per-workspace snapshots into one dataset for the global board view. */
export function mergeRawWorkspaces(workspaces: RawWorkspace[]): RawWorkspace {
  const first = workspaces[0];
  if (!first) throw new Error("boards: no workspace snapshots to merge");
  if (workspaces.length === 1) return first;
  const autopilots: AutopilotRow[] = [];
  const seenAutopilots = new Set<string>();
  for (const workspace of workspaces) {
    for (const autopilot of workspace.autopilots) {
      const key = autopilot.name ?? autopilot.title ?? "";
      if (seenAutopilots.has(key)) continue;
      seenAutopilots.add(key);
      autopilots.push(autopilot);
    }
  }
  return {
    workspaceId: null,
    members: uniqueById(workspaces.map((workspace) => workspace.members)),
    agents: uniqueById(workspaces.map((workspace) => workspace.agents)),
    squads: uniqueById(workspaces.map((workspace) => workspace.squads)),
    squadMembers: mergeMaps(workspaces.map((workspace) => workspace.squadMembers)),
    projects: uniqueById(workspaces.map((workspace) => workspace.projects)),
    autopilots,
    issues: uniqueById(workspaces.map((workspace) => workspace.issues)),
    timelines: mergeMaps(workspaces.map((workspace) => workspace.timelines)),
    runs: mergeMaps(workspaces.map((workspace) => workspace.runs)),
    generatedAt: new Date(Math.max(...workspaces.map((workspace) => workspace.generatedAt.getTime()))),
    warnings: workspaces.flatMap((workspace) =>
      workspace.warnings.map((warning) => `${workspace.workspaceId ?? "workspace"}: ${warning}`),
    ),
  };
}
