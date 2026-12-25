import type {
  AgentRow,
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
