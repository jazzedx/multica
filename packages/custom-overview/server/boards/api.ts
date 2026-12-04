import type { BoardsConfig } from "./config";

export type MemberRow = {
  id: string;
  user_id: string;
  workspace_id?: string | null;
  name: string;
  role?: string | null;
  created_at: string;
};

export type AgentRow = {
  id: string;
  name: string;
  description?: string | null;
  status?: string | null;
  archived_at?: string | null;
  avatar_url?: string | null;
  created_at: string;
};

export type SquadRow = {
  id: string;
  name: string;
  description?: string | null;
  handoff_mode?: string | null;
  leader_id?: string | null;
  archived_at?: string | null;
  created_at: string;
};

export type SquadMemberRow = {
  member_id: string;
  member_type?: string | null;
  role?: string | null;
};

export type ProjectRow = {
  id: string;
  title: string;
  description?: string | null;
  status?: string | null;
  archived_at?: string | null;
  created_at: string;
};

export type IssueRow = {
  id: string;
  number: number;
  identifier: string;
  title: string;
  status: string;
  priority?: string | null;
  assignee_type?: string | null;
  assignee_id?: string | null;
  creator_type?: string | null;
  creator_id?: string | null;
  requester_id?: string | null;
  parent_issue_id?: string | null;
  project_id?: string | null;
  stage?: number | null;
  created_at: string;
  updated_at?: string | null;
  last_activity_at?: string | null;
};

export type TimelineRow = {
  type: string;
  action?: string | null;
  id: string;
  actor_type?: string | null;
  actor_id?: string | null;
  actor_name?: string | null;
  created_at: string;
  content?: string | null;
  comment_type?: string | null;
  source_task_id?: string | null;
  details?: Record<string, unknown> | null;
};

export type TaskAttribution = {
  delegated_from_task_id?: string | null;
  retry_of_task_id?: string | null;
  rerun_of_task_id?: string | null;
  initiator?: { id?: string | null } | null;
  originator?: { id?: string | null } | null;
  evidence?: { kind?: string | null; ref_id?: string | null } | null;
};

export type TaskRow = {
  id: string;
  agent_id: string;
  issue_id?: string | null;
  squad_id?: string | null;
  is_leader_task?: boolean | null;
  kind?: string | null;
  status: string;
  attempt?: number | null;
  wakeup_system_rule?: boolean | null;
  created_at: string;
  dispatched_at?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  failure_reason?: string | null;
  error?: string | null;
  trigger_summary?: string | null;
  cancelled_by?: { name?: string | null } | null;
  attribution?: TaskAttribution | null;
};

export type AutopilotRow = { name?: string | null; title?: string | null; status?: string | null };
export type WorkspaceRow = { id: string; slug?: string | null; name?: string | null };

type PageOf<T> = { issues?: T[]; has_more?: boolean };

export class BoardsApi {
  constructor(private readonly config: BoardsConfig) {}

  withWorkspace(workspaceId: string): BoardsApi {
    return new BoardsApi({ ...this.config, workspaceId });
  }

  private workspaceId(): string {
    if (!this.config.workspaceId) throw new Error("boards: workspace id required for this endpoint");
    return this.config.workspaceId;
  }

  private async request<T>(path: string): Promise<{ data: T; headers: Headers }> {
    const headers: Record<string, string> = {};
    // A self-hosted browser session is forwarded from the incoming request;
    // bare-metal runs keep using the CLI/env token.
    if (this.config.sessionCookie) headers.Cookie = `multica_session=${this.config.sessionCookie}`;
    else if (this.config.token) headers.Authorization = `Bearer ${this.config.token}`;
    if (this.config.workspaceId) headers["X-Workspace-ID"] = this.config.workspaceId;
    const res = await fetch(`${this.config.serverUrl}${path}`, {
      headers,
      cache: "no-store",
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`GET ${path} -> ${res.status} ${body.slice(0, 200)}`.trim());
    }
    return { data: (await res.json()) as T, headers: res.headers };
  }

  private async get<T>(path: string): Promise<T> {
    return (await this.request<T>(path)).data;
  }

  workspaces(): Promise<WorkspaceRow[]> {
    return this.get("/api/workspaces");
  }

  members(): Promise<MemberRow[]> {
    return this.get(`/api/workspaces/${encodeURIComponent(this.workspaceId())}/members`);
  }

  agents(): Promise<AgentRow[]> {
    return this.get("/api/agents?include_archived=true");
  }

  squads(): Promise<SquadRow[]> {
    return this.get("/api/squads");
  }

  async squad(id: string): Promise<SquadRow | null> {
    try {
      return await this.get<SquadRow>(`/api/squads/${id}`);
    } catch {
      return null;
    }
  }

  squadMembers(id: string): Promise<SquadMemberRow[]> {
    return this.get(`/api/squads/${id}/members`);
  }

  async projects(): Promise<ProjectRow[]> {
    const page = await this.get<{ projects?: ProjectRow[] }>("/api/projects");
    return page.projects ?? [];
  }

  async autopilots(): Promise<AutopilotRow[]> {
    const page = await this.get<{ autopilots?: AutopilotRow[] }>("/api/autopilots");
    return page.autopilots ?? [];
  }

  async issues(): Promise<IssueRow[]> {
    const all: IssueRow[] = [];
    for (let offset = 0; ;) {
      const page = await this.get<PageOf<IssueRow>>(
        `/api/issues?limit=100&offset=${offset}&sort=created_at&direction=asc`,
      );
      const batch = page.issues ?? [];
      all.push(...batch);
      if (!page.has_more || batch.length === 0) break;
      offset += batch.length;
    }
    return [...new Map(all.map((issue) => [issue.id, issue])).values()];
  }

  timeline(issueId: string): Promise<TimelineRow[]> {
    return this.get(`/api/issues/${issueId}/timeline`);
  }

  async agentTasks(agentId: string): Promise<TaskRow[]> {
    const out: TaskRow[] = [];
    let before: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const query: string = `/api/agents/${agentId}/tasks?limit=200${before ? `&before=${encodeURIComponent(before)}` : ""}`;
      const { data, headers }: { data: TaskRow[]; headers: Headers } = await this.request<TaskRow[]>(query);
      out.push(...data);
      before = headers.get("x-agent-tasks-next-cursor");
      if (!before || data.length === 0) break;
    }
    return out;
  }
}