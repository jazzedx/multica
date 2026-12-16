import { z } from "zod";
import { parseWithFallback } from "@multica/core/api/schema";
import type { BoardsConfig } from "./config";
import * as schema from "./schemas";
import { mapLimit } from "./shared";

export type MemberRow = z.output<typeof schema.member>;
export type AgentRow = z.output<typeof schema.agent>;
export type SquadRow = z.output<typeof schema.squad>;
export type SquadMemberRow = z.output<typeof schema.seat>;
export type ProjectRow = z.output<typeof schema.project>;
export type IssueRow = z.output<typeof schema.issue>;
export type TimelineRow = z.output<typeof schema.event>;
export type TaskAttribution = z.output<typeof schema.attribution>;
export type TaskRow = z.output<typeof schema.task>;
export type AutopilotRow = z.output<typeof schema.autopilot>;
export type WorkspaceRow = z.output<typeof schema.workspace>;

class BoardRequestError extends Error {
  constructor(readonly status: number) {
    super(`Board query failed (${status})`);
  }
}

export class BoardsApi {
  constructor(
    private readonly config: BoardsConfig,
    private readonly warnings: string[] = [],
  ) {}

  private async request<S extends z.ZodType>(
    path: string,
    expected: S,
  ): Promise<{ data: z.output<S>; headers: Headers }> {
    const headers: Record<string, string> = {};
    if (this.config.sessionCookie) headers.Cookie = `multica_auth=${this.config.sessionCookie}`;
    else if (this.config.token) headers.Authorization = `Bearer ${this.config.token}`;
    if (this.config.workspaceId) headers["X-Workspace-ID"] = this.config.workspaceId;
    const res = await fetch(`${this.config.serverUrl}${path}`, {
      headers,
      cache: "no-store",
      redirect: "error",
      signal: this.config.signal,
    });
    if (!res.ok) throw new BoardRequestError(res.status);
    const data = parseWithFallback<z.output<S> | null>(await res.json(), expected, null, {
      endpoint: path.split("?")[0]!,
      sensitive: true,
    });
    if (data === null) throw new Error("Invalid board response");
    return { data, headers: res.headers };
  }

  private async get<S extends z.ZodType>(path: string, expected: S) {
    return (await this.request(path, expected)).data;
  }

  workspaces() {
    return this.get("/api/workspaces", schema.workspace.array());
  }
  members() {
    if (!this.config.workspaceId) throw new Error("Missing workspace");
    return this.get(
      `/api/workspaces/${encodeURIComponent(this.config.workspaceId)}/members`,
      schema.member.array(),
    );
  }
  agents() {
    return this.get("/api/agents?include_archived=true", schema.agent.array());
  }
  squads() {
    return this.get("/api/squads", schema.squad.array());
  }
  async squad(id: string) {
    try {
      return await this.get(`/api/squads/${encodeURIComponent(id)}`, schema.squad);
    } catch {
      this.config.signal?.throwIfAborted();
      this.warnings.push("Squad unavailable");
      return null;
    }
  }
  squadMembers(id: string) {
    return this.get(`/api/squads/${encodeURIComponent(id)}/members`, schema.seat.array());
  }
  async projects() {
    return (await this.get("/api/projects", schema.projects)).projects;
  }
  async autopilots() {
    return (await this.get("/api/autopilots", schema.autopilots)).autopilots;
  }

  async issues(): Promise<IssueRow[]> {
    const all = new Map<string, IssueRow>();
    // Current servers supply total. Older servers signalled the next page
    // with has_more instead. Stop on a repeated page or a moving boundary.
    const pageSize = 100,
      maxIssues = 10_000;
    let offset = 0;
    while (offset < maxIssues) {
      const page = await this.get(
        `/api/issues?limit=${pageSize}&offset=${offset}&sort=created_at&direction=asc`,
        schema.issuePage,
      );
      const previous = all.size;
      for (const row of page.issues) all.set(row.id, row);
      offset += page.issues.length;
      const more =
        page.total !== undefined ? offset < page.total : (page.has_more ?? page.issues.length === pageSize);
      if (!more || all.size === previous || offset >= maxIssues) {
        if (more || (page.total !== undefined && all.size < page.total))
          this.warnings.push("Incomplete issue list");
        break;
      }
    }
    return [...all.values()];
  }

  async timelines(ids: string[]) {
    const result = new Map<string, TimelineRow[]>();
    const individual: string[] = [];
    const ws = this.config.workspaceId;
    if (!ws) throw new Error("Missing workspace");
    const groups: string[][] = [];
    for (let i = 0; i < ids.length; i += 32) groups.push(ids.slice(i, i + 32));
    let legacy = false;
    await mapLimit(groups, 2, async (group) => {
      if (legacy) {
        individual.push(...group);
        return;
      }
      const path = `/api/workspaces/${encodeURIComponent(ws)}/collaboration-events?issues=${group.map(encodeURIComponent).join(",")}`;
      try {
        const batch = await this.get(path, schema.batchEvents);
        const retry = new Set(batch.individual);
        for (const id of group) {
          const rows = batch.timelines[id];
          if (retry.has(id)) individual.push(id);
          else if (Array.isArray(rows))
            result.set(
              id,
              rows.filter((row) => !row.deleted_at),
            );
          else this.warnings.push("Issue no longer available");
        }
      } catch (error) {
        this.config.signal?.throwIfAborted();
        if (error instanceof BoardRequestError && [404, 405, 414].includes(error.status)) {
          // Compatibility with older servers or a proxy limiting URL length.
          legacy = true;
          individual.push(...group);
          return;
        }
        if (error instanceof BoardRequestError && [401, 403].includes(error.status)) throw error;
        // Never amplify a service failure into a request for every issue.
        this.warnings.push("Incomplete activity history");
      }
    });
    await mapLimit(individual, 6, async (id) => {
      try {
        result.set(id, await this.timeline(id));
      } catch (error) {
        this.config.signal?.throwIfAborted();
        if (error instanceof BoardRequestError && [401, 403].includes(error.status)) throw error;
        this.warnings.push("Incomplete issue timeline");
      }
    });
    return result;
  }

  async timeline(issueId: string) {
    const { data, headers } = await this.request(
      `/api/issues/${encodeURIComponent(issueId)}/timeline`,
      schema.event.array(),
    );
    if (headers.get("x-timeline-truncated")) this.warnings.push("Incomplete timeline");
    return data.filter((row) => !row.deleted_at);
  }

  async agentTasks(agentId: string) {
    const out: TaskRow[] = [];
    let before: string | null = null;
    for (let page = 0; page < 20; page++) {
      const path: string = `/api/agents/${encodeURIComponent(agentId)}/tasks?limit=200${before ? "&before=" + encodeURIComponent(before) : ""}`;
      const { data, headers } = await this.request(path, schema.task.array());
      out.push(...data);
      const next = headers.get("x-agent-tasks-next-cursor");
      if (!next) break;
      if (before === next || data.length === 0 || page === 19) {
        this.warnings.push("Incomplete run history");
        break;
      }
      before = next;
    }
    return out;
  }
}
