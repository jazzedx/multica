import type { BoardGraph, GraphActor, GraphEvent, GraphTask, GraphTeam } from "../../graph-data";
import { boardMembers, type RawWorkspace } from "./workspace";
import { MENTION_RE } from "./shared";

function stamp(value?: string | null) {
  if (!value) return undefined;
  const n = Date.parse(value);
  return Number.isFinite(n) ? n : undefined;
}
type Unit = { workspace?: BoardGraph["workspaces"][number]; raw: RawWorkspace };

export function viewerGraph(units: Unit[]): BoardGraph {
  const actors = new Map<string, GraphActor>();
  const teams: GraphTeam[] = [],
    tasks: GraphTask[] = [],
    events: GraphEvent[] = [];
  const projects: BoardGraph["projects"] = [],
    workspaces: BoardGraph["workspaces"] = [];
  let asOf = 0;
  for (const { workspace, raw } of units) {
    if (workspace) workspaces.push(workspace);
    asOf = Math.max(asOf, raw.generatedAt.getTime());
    // Never resolve an alias or relationship against another workspace.
    const aliases = new Map<string, string>();
    const put = (entry: GraphActor) => {
      if (!actors.has(entry.id)) actors.set(entry.id, entry);
      aliases.set(entry.id, entry.id);
    };
    const visible = (value: unknown) => (typeof value === "string" ? aliases.get(value) : undefined);
    for (const member of boardMembers(raw.members)) {
      put({ id: member.user_id, name: member.name, kind: "member", archived: false });
      for (const id of member.aliases) aliases.set(id, member.user_id);
    }
    for (const a of raw.agents) put({ id: a.id, name: a.name, kind: "agent", archived: !!a.archived_at });
    for (const s of raw.squads) put({ id: s.id, name: s.name, kind: "squad", archived: !!s.archived_at });
    const squads = new Set(raw.squads.map((s) => s.id));
    for (const s of raw.squads) {
      const leader = visible(s.leader_id);
      const seats = new Set<string>();
      if (leader) seats.add(leader);
      for (const member of raw.squadMembers.get(s.id) ?? []) {
        const id = visible(member.member_id);
        if (id && !squads.has(id)) seats.add(id);
      }
      teams.push({ id: s.id, leader, seats: [...seats] });
    }
    const available = new Set(raw.projects.map((p) => p.id));
    for (const p of raw.projects) projects.push({ id: p.id, name: p.title });
    const issues = new Set(raw.issues.map((i) => i.id));
    for (const issue of raw.issues) {
      const created = stamp(issue.created_at);
      const timeline = raw.timelines.get(issue.id) ?? [];
      const owner = visible(issue.assignee_id);
      const project = issue.project_id && available.has(issue.project_id) ? issue.project_id : undefined;
      tasks.push({
        id: issue.id,
        title: issue.title,
        identifier: issue.identifier,
        status: issue.status,
        statusCategory: issue.status_category,
        created,
        updated: stamp(issue.last_activity_at) ?? stamp(issue.updated_at),
        owner,
        project,
        workspace: workspace?.id,
      });
      if (created !== undefined) {
        events.push({
          kind: "created",
          issue: issue.id,
          at: created,
          from: visible(issue.creator_id) ?? visible(issue.requester_id),
        });
      }
      for (const e of timeline) {
        const at = stamp(e.created_at);
        if (at === undefined || e.deleted_at) continue;
        const from = visible(e.actor_id);
        const details = e.details;
        if (e.type === "activity" && e.action === "assignee_changed") {
          const to = visible(details?.to_id);
          events.push({
            kind: "assigned",
            issue: issue.id,
            at,
            from,
            to,
            squad: to && squads.has(to) ? to : undefined,
          });
        } else if (
          e.type === "activity" &&
          e.action === "status_changed" &&
          typeof details?.to === "string"
        ) {
          events.push({ kind: "changed", issue: issue.id, at, from, status: details.to });
        } else if (e.type === "comment" && e.comment_type === "comment" && from) {
          const seen = new Set<string>();
          for (const part of (e.content ?? "").matchAll(MENTION_RE)) {
            const to = visible(part[2]);
            if (!to || to === from || seen.has(to)) continue;
            seen.add(to);
            events.push({
              kind: "mentioned",
              issue: issue.id,
              at,
              from,
              to,
              squad: squads.has(to) ? to : undefined,
            });
          }
        }
      }
    }
    for (const run of raw.runs.values()) {
      // Exclude chats, hidden tasks and any delegation originating outside the viewer's task set.
      const issue = run.issue_id;
      const to = visible(run.agent_id);
      if (!issue || !issues.has(issue) || !to) continue;
      const at = stamp(run.started_at) ?? stamp(run.dispatched_at) ?? stamp(run.created_at);
      if (at === undefined) continue;
      const priorId = run.attribution?.delegated_from_task_id;
      const prior = priorId ? raw.runs.get(priorId) : undefined;
      const from = priorId
        ? prior?.issue_id && issues.has(prior.issue_id)
          ? visible(prior.agent_id)
          : undefined
        : visible(run.attribution?.initiator?.id);
      const kind = priorId && from && from !== to ? "delegated" : "run";
      const end = stamp(run.completed_at);
      events.push({
        kind,
        issue,
        at,
        from,
        to,
        status: run.status,
        end: end !== undefined && end >= at ? end : undefined,
        squad: run.squad_id && squads.has(run.squad_id) ? run.squad_id : undefined,
      });
    }
  }
  events.sort((a, b) => a.at - b.at);
  return { actors: [...actors.values()], teams, projects, tasks, events, workspaces, asOf };
}
