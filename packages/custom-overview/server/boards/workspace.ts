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

// A global graph draws one person per user, but either a membership ID or
// a user ID can appear in an assignment. Preserve every alias and avoid
// attributing one workspace's role to all of them. The workspace service
// account is a machine login, not a person, so it is never drawn.
export function boardMembers(rows: MemberRow[]) {
  const people = new Map<string, MemberRow & { aliases: string[] }>();
  for (const row of rows.slice().sort(byCreatedAsc)) {
    if (row.kind === "service") continue;
    const existing = people.get(row.user_id);
    if (existing) {
      existing.aliases.push(row.id);
      if (existing.role !== row.role) existing.role = null;
    } else {
      people.set(row.user_id, { ...row, aliases: [row.id] });
    }
  }
  return [...people.values()];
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
    // The compact HTML formats use positive integers as local join keys.
    // Workspace issue numbers can collide. Keep identifiers for display and
    // allocate unique local keys only for the combined view.
    issues: uniqueById(workspaces.map((workspace) => workspace.issues))
      .map((row, index) => ({ ...row, number: index + 1 })),
    timelines: mergeMaps(workspaces.map((workspace) => workspace.timelines)),
    runs: mergeMaps(workspaces.map((workspace) => workspace.runs)),
    generatedAt: new Date(Math.max(...workspaces.map((workspace) => workspace.generatedAt.getTime()))),
    warnings: workspaces.flatMap((workspace) =>
      workspace.warnings.map((warning) => `${workspace.workspaceId ?? "workspace"}: ${warning}`),
    ),
  };
}
