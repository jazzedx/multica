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