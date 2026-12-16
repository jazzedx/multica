import type { TimelineRow } from "./api";
import { ACTIVE_RUN, MENTION_RE, preview, ts } from "./shared";
import { boardMembers, byCreatedAsc, type RawWorkspace } from "./workspace";

const REVIEW_RE = /review|评审|审查/i;
const EVENT_PREVIEW = 90;
const RUN_PREVIEW = 70;

type Extra = { v?: string | number; u?: number; x?: string; sq?: string; rv?: number; re?: number; d?: number };

type CollabEvent = {
  t: number;
  k: string;
  f: string | null;
  o: string | null;
  i: string | null;
};

type CollabEventWithExtra = CollabEvent & Extra;

type CollabMeta = {
  generated_at: string;
  generated_ts: number;
  workspace_id: string | null;
  commands: string[];
  counts: {
    members: number;
    agents: number;
    squads: number;
    projects: number;
    issues: number;
    runs: number;
    autopilots: number;
    events: number;
    by_type: Record<string, number>;
  };
  warnings: string[];
};

export type CollabSnapshot = {
  meta: CollabMeta;
  members: unknown[];
  autopilots: unknown[];
  agents: unknown[];
  squads: unknown[];
  projects: unknown[];
  issues: unknown[];
  active_runs: unknown[];
  events: CollabEventWithExtra[];
};

export type CollabCompact = Omit<CollabSnapshot, "events" | "meta"> & {
  meta: CollabMeta & {
    events_days: number;
    events_embedded: number;
    text_chars: number;
    run_text_chars: number;
  };
  kinds: string[];
  t0: number;
  ev: (string | number)[][];
};

const KINDS = ["create", "sub", "assign", "mention", "ask", "status", "run_start", "run_done", "run_fail", "run_cancel"];

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function detailsOf(event: TimelineRow): Record<string, unknown> {
  return event.details ?? {};
}

export function buildCollab(raw: RawWorkspace, generatedAt: Date): CollabSnapshot {
  const ids = new Map<string, string>();
  const reg = (prefix: string, uuid: string, index: number): string => {
    const id = `${prefix}${index}`;
    ids.set(uuid, id);
    return id;
  };
  const ref = (uuid?: string | null): string | null => (uuid ? (ids.get(uuid) ?? null) : null);

  const members = boardMembers(raw.members).map((member, index) => {
    const id = reg("m", member.user_id, index);
    for (const alias of member.aliases) ids.set(alias, id);
    return { id, name: member.name, role: member.role ?? null };
  });

  const squadsRaw = raw.squads.slice().sort(byCreatedAsc);
  squadsRaw.forEach((squad, index) => reg("s", squad.id, index));
  const agentsRaw = raw.agents.slice().sort(byCreatedAsc);
  agentsRaw.forEach((agent, index) => reg("a", agent.id, index));

  const roles = new Map<string, { squad: string; role: string; archived: boolean }[]>();
  const squads = squadsRaw.map((squad) => {
    const archived = Boolean(squad.archived_at);
    const seats: { id: string; role: string }[] = [];
    for (const member of raw.squadMembers.get(squad.id) ?? []) {
      const id = ids.get(member.member_id);
      if (!id) continue;
      seats.push({ id, role: member.role ?? "" });
      const entries = roles.get(member.member_id) ?? [];
      entries.push({ squad: squad.id, role: member.role ?? "", archived });
      roles.set(member.member_id, entries);
    }
    return {
      id: ids.get(squad.id),
      name: squad.name,
      desc: preview(squad.description, 140),
      leader: ref(squad.leader_id),
      handoff: squad.handoff_mode ?? null,
      archived,
      members: seats,
    };
  });

  const reviewers = new Set<string>();
  const agents = agentsRaw.map((agent) => {
    let reviewer: string | null = null;
    if (REVIEW_RE.test(agent.name)) reviewer = "名称";
    for (const entry of roles.get(agent.id) ?? []) {
      if (REVIEW_RE.test(entry.role)) reviewer = "小队角色";
    }
    if (reviewer) reviewers.add(agent.id);
    const avatar = agent.avatar_url ?? "";
    return {
      id: ids.get(agent.id),
      name: agent.name,
      desc: preview(agent.description, 140),
      status: agent.status ?? null,
      archived: Boolean(agent.archived_at),
      emoji: avatar.startsWith("emoji:") ? avatar.slice(6) : null,
      reviewer,
      squads: (roles.get(agent.id) ?? []).map((entry) => ({
        id: ids.get(entry.squad),
        role: entry.role,
        leader: squadsRaw.some((squad) => squad.id === entry.squad && squad.leader_id === agent.id),
      })),
    };
  });

  const projects = raw.projects
    .slice()
    .sort(byCreatedAsc)
    .map((project, index) => ({
      id: reg("p", project.id, index),
      title: project.title,
      desc: preview(project.description, 140),
      status: project.status ?? null,
      archived: Boolean(project.archived_at),
    }));

  const issuesRaw = raw.issues.slice().sort((a, b) => a.number - b.number);
  for (const issue of issuesRaw) ids.set(issue.id, `i${issue.number}`);

  const events: CollabEventWithExtra[] = [];
  const counts: Record<string, number> = {};
  const emit = (
    t: number | null,
    kind: string,
    from: string | null,
    to: string | null,
    issue: string | null,
    extra: Extra = {},
  ) => {
    if (t === null) return;
    const event: CollabEventWithExtra = { t, k: kind, f: from, o: to, i: issue };
    for (const [key, value] of Object.entries(extra)) {
      if (value === null || value === undefined || value === "" || value === 0) continue;
      (event as Record<string, unknown>)[key] = value;
    }
    events.push(event);
    counts[kind] = (counts[kind] ?? 0) + 1;
  };

  const reviewFlag = (a?: string | null, b?: string | null): number => {
    if (!a || !b || a === b) return 0;
    if (reviewers.has(b)) return 1;
    if (reviewers.has(a)) return 2;
    return 0;
  };

  const issues: unknown[] = [];
  for (const issue of issuesRaw) {
    const issueId = ids.get(issue.id) ?? null;
    const timeline = raw.timelines.get(issue.id) ?? [];
    const reassigned = timeline.some((event) => event.action === "assignee_changed");
    const initial = reassigned ? null : ref(issue.assignee_id);
    issues.push({
      id: issueId,
      key: issue.identifier,
      title: issue.title,
      status: issue.status,
      priority: issue.priority ?? null,
      assignee: ref(issue.assignee_id),
      creator: ref(issue.creator_id),
      requester: ref(issue.requester_id),
      parent: ref(issue.parent_issue_id),
      project: ref(issue.project_id),
      created: ts(issue.created_at),
      updated: ts(issue.last_activity_at ?? issue.updated_at ?? null),
    });

    let createdSeen = false;
    for (const event of timeline) {
      const t = ts(event.created_at);
      const actor = ref(event.actor_id);
      if (event.type === "activity") {
        const details = detailsOf(event);
        if (event.action === "created") {
          createdSeen = true;
          emit(t, issue.parent_issue_id ? "sub" : "create", actor, initial, issueId, {
            v: issue.requester_id && event.actor_type === "agent" ? "req" : undefined,
            u: reassigned ? 1 : 0,
          });
        } else if (event.action === "assignee_changed") {
          emit(t, "assign", actor, ref(asString(details.to_id)), issueId, {
            v: asString(details.to_type) ?? "none",
          });
        } else if (event.action === "status_changed") {
          emit(t, "status", actor, null, issueId, {
            v: `${asString(details.from) ?? "none"}>${asString(details.to) ?? "none"}`,
          });
        }
      } else if (event.type === "comment" && event.comment_type === "comment") {
        const seen = new Set<string>();
        for (const match of (event.content ?? "").matchAll(MENTION_RE)) {
          const mentionType = match[1];
          const mentionId = match[2];
          if (!mentionType || !mentionId) continue;
          const target = ref(mentionId);
          if (!target || seen.has(target)) continue;
          seen.add(target);
          if (mentionType === "member") {
            if (event.actor_type === "agent") {
              emit(t, "ask", actor, target, issueId, { x: preview(event.content, EVENT_PREVIEW) });
            }
          } else {
            emit(t, "mention", actor, target, issueId, {
              x: preview(event.content, EVENT_PREVIEW),
              rv: event.actor_type === "agent" ? reviewFlag(event.actor_id, mentionId) : 0,
            });
          }
        }
      }
    }
    if (!createdSeen) {
      emit(ts(issue.created_at), issue.parent_issue_id ? "sub" : "create", ref(issue.creator_id), initial, issueId);
    }
  }

  const activeRuns: unknown[] = [];
  for (const run of raw.runs.values()) {
    const attribution = run.attribution ?? {};
    const evidence = attribution.evidence?.kind ?? null;
    const delegatedFrom = attribution.delegated_from_task_id ?? null;
    const initiator = attribution.initiator?.id ?? null;
    const agent = ref(run.agent_id);
    if (!agent) continue;
    const issueId = ref(run.issue_id);
    let source: string | null = null;
    let squad: string | null = null;
    let review = 0;
    let via: string;

    if (delegatedFrom) {
      const from = raw.runs.get(delegatedFrom);
      const fromAgent = from?.agent_id ?? null;
      source = ref(fromAgent);
      if (evidence === "issue_wakeup") via = "wake";
      else if (evidence === "delegated_failure") via = "failback";
      else if (evidence === "issue_assignment") via = "aassign";
      else if (from && fromAgent === run.agent_id) via = "self";
      else if (from?.is_leader_task) via = "dispatch";
      else if (run.is_leader_task) via = "report";
      else via = "amention";
      if (!from) via += "?";
      if (run.is_leader_task) squad = ref(run.squad_id);
      else if (from?.is_leader_task) squad = ref(from.squad_id);
      review = reviewFlag(fromAgent, run.agent_id);
    } else {
      if (run.kind === "chat") via = "chat";
      else if (run.kind === "quick_create") via = "quick";
      else if (evidence === "issue_assignment") via = "hassign";
      else if (evidence === "issue_wakeup") via = run.wakeup_system_rule ? "syswake" : "hwake";
      else via = "hcomment";
      source = via === "syswake" ? null : ref(initiator);
      if (run.is_leader_task) squad = ref(run.squad_id);
    }

    const retry =
      attribution.retry_of_task_id || attribution.rerun_of_task_id || (run.attempt ?? 1) > 1 ? 1 : 0;
    const started = ts(run.started_at);
    const completed = ts(run.completed_at);
    emit(started, "run_start", source, agent, issueId, {
      v: via,
      sq: squad ?? undefined,
      rv: review,
      re: retry,
      x: preview(run.trigger_summary, RUN_PREVIEW),
    });
    if (ACTIVE_RUN.has(run.status)) {
      activeRuns.push({ a: agent, i: issueId, status: run.status, since: started ?? ts(run.created_at) });
      continue;
    }
    const back = issueId ? null : ref(initiator);
    const duration = completed !== null && started !== null ? completed - started : undefined;
    if (run.status === "completed") {
      emit(completed, "run_done", agent, back, issueId, { d: duration, sq: squad ?? undefined });
    } else if (run.status === "failed") {
      emit(completed, "run_fail", agent, back, issueId, {
        d: duration,
        sq: squad ?? undefined,
        x: `${run.failure_reason ?? ""}${run.error ? ` · ${preview(run.error, 60)}` : ""}`,
      });
    } else if (run.status === "cancelled") {
      emit(completed, "run_cancel", agent, back, issueId, {
        d: duration,
        sq: squad ?? undefined,
        x: run.cancelled_by?.name ? `取消人 ${run.cancelled_by.name}` : undefined,
      });
    }
  }

  events.sort((a, b) => a.t - b.t);

  return {
    meta: {
      generated_at: generatedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
      generated_ts: Math.floor(generatedAt.getTime() / 1000),
      workspace_id: raw.workspaceId,
      commands: [
        "workspace member list",
        "agent list --include-archived",
        "squad list",
        "squad get",
        "squad member list",
        "project list",
        "autopilot list",
        "issue list",
        "issue timeline",
        "agent tasks",
      ],
      counts: {
        members: members.length,
        agents: agents.length,
        squads: squads.length,
        projects: projects.length,
        issues: issues.length,
        runs: raw.runs.size,
        autopilots: raw.autopilots.length,
        events: events.length,
        by_type: counts,
      },
      warnings: raw.warnings,
    },
    members,
    autopilots: raw.autopilots.map((autopilot) => ({
      name: autopilot.name ?? autopilot.title ?? null,
      status: autopilot.status ?? null,
    })),
    agents,
    squads,
    projects,
    issues,
    active_runs: activeRuns,
    events,
  };
}

function cut(value: string | undefined, limit: number): string {
  if (!value || limit <= 0) return "";
  return value.length <= limit ? value : `${value.slice(0, limit).replace(/…$/, "")}…`;
}

export function compactCollab(snapshot: CollabSnapshot): CollabCompact {
  const end = snapshot.meta.generated_ts;
  const first = snapshot.events[0];
  const t0 = first ? first.t : end;
  const rows: (string | number)[][] = snapshot.events.map((event) => {
    const eventPreview = event.k === "run_start" ? cut(event.x, RUN_PREVIEW) : cut(event.x, EVENT_PREVIEW);
    const row: (string | number)[] = [
      event.t - t0,
      KINDS.indexOf(event.k),
      event.f ?? 0,
      event.o ?? 0,
      event.i ? Number.parseInt(event.i.slice(1), 10) : 0,
      event.v ?? 0,
      eventPreview || 0,
      event.sq ?? 0,
      event.rv ?? 0,
      event.d ?? 0,
    ];
    while (row.length > 0 && row[row.length - 1] === 0) row.pop();
    return row;
  });
  const { events: _events, meta, ...rest } = snapshot;
  return {
    ...rest,
    kinds: KINDS,
    t0,
    ev: rows,
    meta: {
      ...meta,
      events_days: 0,
      events_embedded: rows.length,
      text_chars: EVENT_PREVIEW,
      run_text_chars: RUN_PREVIEW,
    },
  };
}