import type { TaskRow, TimelineRow } from "./api";
import { MENTION_RE, preview, ts } from "./shared";
import { boardMembers, byCreatedAsc, type RawWorkspace } from "./workspace";

const STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"];
const KINDS = ["human", "dispatch", "report", "relay", "self", "system", "failback", "cross"];
const RUN_STATUS: Record<string, number> = { completed: 0, failed: 1, cancelled: 2 };
const WAKE = ["wakeup_created", "wakeup_triggered", "wakeup_checkin"];

type RunRow = {
  t: number;
  d: number;
  a: number;
  i: number;
  s: number;
  p: number;
  k: number;
  v: number;
  sr: number;
  sm: number;
  st: number;
  x: string;
  tr: string;
  n: number;
  f: string;
};

type AskRow = { t: number; a: number; m: number; i: number; r: number; x: string };

type WakeRow = Record<string, unknown>;

type IssueRowOut = {
  n: number;
  key: string;
  title: string;
  s: number;
  s0: number;
  a: number[] | null;
  c: number[] | null;
  rq: number;
  par: number;
  pj: number;
  tc: number;
  tu: number;
  asq: number[];
  born: number;
  sg: number;
  ah: (string | number)[][];
  wk: WakeRow[];
};

export type SquadsSnapshot = {
  meta: {
    generated_at: string;
    generated_ts: number;
    t0: number;
    workspace_id: string | null;
    selected_squad_index?: number;
    commands: string[];
    task_fields: { wake_event: string[]; wake_condition: string[]; party: string[] };
    counts: Record<string, unknown>;
    warnings: string[];
  };
  statuses: string[];
  kinds: string[];
  members: { name: string }[];
  agents: { name: string; emoji: string; archived: boolean; status: string; desc: string }[];
  squads: {
    name: string;
    desc: string;
    archived: boolean;
    leader: number;
    handoff: string;
    tc: number;
    seats: [number, string][];
  }[];
  projects: { title: string }[];
  issues: IssueRowOut[];
  runs: RunRow[];
  asks: AskRow[];
  stat: (string | number)[][];
};

export type SquadsCompact = Omit<SquadsSnapshot, "meta" | "runs" | "asks"> & {
  meta: SquadsSnapshot["meta"] & { text_chars: { reason: number; trigger: number; ask: number } };
  runs: (string | number)[][];
  asks: (string | number)[][];
  run_fields: string[];
  ask_fields: string[];
};

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function statusIndex(value: string | null): number {
  if (!value) return -1;
  return STATUSES.indexOf(value);
}

export function buildSquads(raw: RawWorkspace, generatedAt: Date, focusedSquad?: string): SquadsSnapshot {
  const members = boardMembers(raw.members);
  const mIdx = new Map<string, number>();
  members.forEach((member, index) => {
    mIdx.set(member.user_id, index);
    for (const alias of member.aliases) mIdx.set(alias, index);
  });

  const agents = raw.agents.slice().sort(byCreatedAsc);
  const aIdx = new Map(agents.map((agent, index) => [agent.id, index]));

  const squads = raw.squads.slice().sort(byCreatedAsc);
  const sIdx = new Map(squads.map((squad, index) => [squad.id, index]));
  const squadAt = (id: string | null) => (id ? squads[sIdx.get(id) ?? -1] : undefined);

  const projects = raw.projects.slice().sort(byCreatedAsc);
  const pIdx = new Map(projects.map((project, index) => [project.id, index]));

  const issues = raw.issues.slice().sort((a, b) => a.number - b.number);
  const iNo = new Map(issues.map((issue) => [issue.id, issue.number]));
  const runs = raw.runs;

  const seats = new Map<string, Map<string, string>>();
  for (const squad of squads) {
    const seat = new Map<string, string>();
    for (const member of raw.squadMembers.get(squad.id) ?? []) {
      if (aIdx.has(member.member_id)) seat.set(member.member_id, member.role ?? "");
    }
    if (squad.leader_id && aIdx.has(squad.leader_id) && !seat.has(squad.leader_id)) {
      seat.set(squad.leader_id, "leader");
    }
    seats.set(squad.id, seat);
  }

  const actor = (event: TimelineRow): number[] => {
    if (event.actor_type === "agent" && event.actor_id) {
      const index = aIdx.get(event.actor_id);
      if (index !== undefined) return [0, index];
    }
    if (event.actor_type === "member" && event.actor_id) {
      const index = mIdx.get(event.actor_id);
      if (index !== undefined) return [1, index];
    }
    return [2, -1];
  };

  const party = (kind: unknown, uid: unknown): number[] => {
    const id = asString(uid);
    const type = asString(kind);
    if (!id) return [-1, -1];
    if (type === "agent") {
      const index = aIdx.get(id);
      if (index !== undefined) return [0, index];
    }
    if (type === "member") {
      const index = mIdx.get(id);
      if (index !== undefined) return [1, index];
    }
    if (type === "squad") {
      const index = sIdx.get(id);
      if (index !== undefined) return [2, index];
    }
    return [-1, -1];
  };

  const delegatedFrom = (run: TaskRow): TaskRow | undefined =>
    runs.get(run.attribution?.delegated_from_task_id ?? "");

  // Squad of a run: recorded on leader runs, otherwise the nearest leader run
  // up the delegation chain, accepted only when the running agent holds a seat.
  const ctx = new Map<string, [string | null, number]>();
  for (const run of runs.values()) {
    let current: TaskRow | undefined = run;
    let depth = 0;
    const seen = new Set<string>();
    let found: string | null = null;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.squad_id && sIdx.has(current.squad_id)) {
        found = current.squad_id;
        break;
      }
      current = delegatedFrom(current);
      depth += 1;
    }
    if (found && seats.get(found)?.has(run.agent_id)) ctx.set(run.id, [found, depth === 0 ? 0 : 1]);
    else ctx.set(run.id, [null, 3]);
  }

  // Squads an issue was handed to (current assignee + assignment history).
  const assigned = new Map<string, string[]>(issues.map((issue) => [issue.id, []]));
  for (const issue of issues) {
    const list = assigned.get(issue.id);
    if (!list) continue;
    for (const event of raw.timelines.get(issue.id) ?? []) {
      const details = event.details ?? {};
      const toId = asString(details.to_id);
      if (event.action === "assignee_changed" && details.to_type === "squad" && toId && sIdx.has(toId)) {
        if (!list.includes(toId)) list.push(toId);
      }
    }
    if (issue.assignee_type === "squad" && issue.assignee_id && sIdx.has(issue.assignee_id)) {
      if (!list.includes(issue.assignee_id)) list.push(issue.assignee_id);
    }
  }

  // Inference: no leader chain, but the issue was handled by exactly one squad
  // and the agent sits in it.
  const handled = new Map<string, Set<string>>();
  for (const issue of issues) handled.set(issue.id, new Set(assigned.get(issue.id) ?? []));
  for (const run of runs.values()) {
    const squad = ctx.get(run.id)?.[0];
    if (squad && run.issue_id && handled.has(run.issue_id)) handled.get(run.issue_id)?.add(squad);
  }
  for (const run of runs.values()) {
    const entry = ctx.get(run.id);
    if (!entry || entry[0] !== null || !run.issue_id) continue;
    const candidates = handled.get(run.issue_id);
    if (!candidates || candidates.size !== 1) continue;
    const squadId = candidates.values().next().value;
    if (squadId && seats.get(squadId)?.has(run.agent_id)) ctx.set(run.id, [squadId, 2]);
  }

  const start = (run: TaskRow): number | null => ts(run.started_at ?? run.dispatched_at ?? run.created_at);

  const ordered = [...runs.values()]
    .filter((run) => aIdx.has(run.agent_id))
    .sort((a, b) => (start(a) ?? 0) - (start(b) ?? 0) || a.id.localeCompare(b.id));
  const rIdx = new Map(ordered.map((run, index) => [run.id, index]));

  // Empty workspaces may still have standalone runs. Avoid spreading large
  // histories into Math.min, and ignore missing timestamps instead of 1970.
  let t0 = Math.floor(generatedAt.getTime() / 1000);
  for (const run of ordered) t0 = Math.min(t0, start(run) ?? t0);
  for (const issue of issues) t0 = Math.min(t0, ts(issue.created_at) ?? t0);

  const reasons = new Map<string, { outcome: unknown; reason: unknown }>();
  for (const issue of issues) {
    for (const event of raw.timelines.get(issue.id) ?? []) {
      if (event.action !== "squad_leader_evaluated") continue;
      const details = event.details ?? {};
      const taskId = asString(details.task_id);
      if (taskId) reasons.set(taskId, { outcome: details.outcome, reason: details.reason });
    }
  }

  const runRows: RunRow[] = [];
  const precisionCount = [0, 0, 0, 0];
  for (const run of ordered) {
    const attribution = run.attribution ?? {};
    const evidence = attribution.evidence?.kind ?? null;
    const from = delegatedFrom(run);
    const ctxEntry = ctx.get(run.id);
    const squad = ctxEntry ? ctxEntry[0] : null;
    const precision = ctxEntry ? ctxEntry[1] : 3;
    precisionCount[precision] = (precisionCount[precision] ?? 0) + 1;
    const isLead = Boolean(squad) && squadAt(squad)?.leader_id === run.agent_id;

    let sourceRun = -1;
    let sourceMember = -1;
    let via = evidence === "issue_assignment" ? 1 : evidence === "issue_wakeup" ? 2 : 0;
    let kind: string;
    if (from && rIdx.has(from.id)) {
      sourceRun = rIdx.get(from.id) ?? -1;
      const fromSquad = ctx.get(from.id)?.[0] ?? null;
      const fromLead = Boolean(fromSquad) && squadAt(fromSquad)?.leader_id === from.agent_id;
      if (evidence === "delegated_failure") kind = "failback";
      else if (from.agent_id === run.agent_id) kind = "self";
      else if (fromSquad !== squad) kind = "cross";
      else if (fromLead && !isLead) kind = "dispatch";
      else if (isLead) kind = "report";
      else kind = "relay";
    } else if (evidence === "issue_wakeup") {
      kind = "system";
    } else {
      kind = "human";
      sourceMember = mIdx.get(attribution.initiator?.id ?? "") ?? -1;
      via = run.kind === "chat" ? 3 : run.kind === "quick_create" ? 4 : via;
    }

    const started = start(run) ?? 0;
    const completed = ts(run.completed_at);
    const reason = reasons.get(run.id);
    const text = typeof reason?.reason === "string" ? preview(reason.reason, 200) : "";
    const note = reason?.outcome === "no_action" ? 1 : reason?.outcome === "failed" ? 2 : 0;
    runRows.push({
      t: started - t0,
      d: completed !== null ? Math.max(0, completed - started) : 0,
      a: aIdx.get(run.agent_id) ?? 0,
      i: iNo.get(run.issue_id ?? "") ?? 0,
      s: squad ? (sIdx.get(squad) ?? -1) : -1,
      p: precision,
      k: KINDS.indexOf(kind),
      v: via,
      sr: sourceRun,
      sm: sourceMember,
      st: RUN_STATUS[run.status] ?? 3,
      x: text,
      tr: preview(run.trigger_summary, 200),
      n: note,
      f: run.status === "failed" ? (run.failure_reason ?? "failed") : "",
    });
  }

  const wakeRow = (event: TimelineRow, t: number): WakeRow => {
    const details = event.details ?? {};
    const wakeup = (details.wakeup ?? {}) as Record<string, unknown>;
    const condition = (wakeup.condition ?? {}) as Record<string, unknown>;
    const row: WakeRow = { t: t - t0, e: WAKE.indexOf(event.action ?? ""), by: actor(event) };
    const agentId = asString(wakeup.agent_id);
    if (agentId && aIdx.has(agentId)) row.ag = aIdx.get(agentId);
    if (condition.type === "other_issue") {
      row.c = 1;
      row.ci = iNo.get(asString(condition.issue_id) ?? "") ?? 0;
      row.cs = statusIndex(asString(condition.state));
    } else if (condition.type === "children_done") {
      row.c = 2;
    } else if (wakeup.kind === "every" || wakeup.interval_seconds) {
      row.c = 3;
      row.sec = wakeup.interval_seconds ?? 0;
    } else {
      row.c = 0;
      const events = details.events ?? wakeup.event_types ?? [];
      row.ev = Array.isArray(events) ? events.join(",") : "";
    }
    const taskId = asString(details.task_id);
    if (taskId && rIdx.has(taskId)) row.r = rIdx.get(taskId);
    const observed = (details.observed ?? {}) as Record<string, unknown>;
    const observedStatus = asString(observed.status);
    if (observedStatus && STATUSES.includes(observedStatus)) row.os = STATUSES.indexOf(observedStatus);
    if (details.stage !== undefined && details.stage !== null) row.sg = details.stage;
    if (details.total !== undefined && details.total !== null) row.n = details.total;
    if (details.outcome) row.o = details.outcome;
    return row;
  };

  const asks: AskRow[] = [];
  const stat: (string | number)[][] = [];
  const issueRows: IssueRowOut[] = [];

  for (const issue of issues) {
    const timeline = raw.timelines.get(issue.id) ?? [];
    const createdTs = ts(issue.created_at) ?? 0;
    let firstFrom: string | null = null;
    const assignHistory: (string | number)[][] = [];
    const wakeups: WakeRow[] = [];

    for (const event of timeline) {
      const t = ts(event.created_at);
      if (t === null) continue;
      const details = event.details ?? {};
      if (event.action === "assignee_changed") {
        assignHistory.push([t - t0, ...actor(event), ...party(details.to_type, details.to_id)]);
      } else if (event.action && WAKE.includes(event.action)) {
        wakeups.push(wakeRow(event, t));
      }
      const toStatus = asString(details.to);
      if (event.action === "status_changed" && toStatus && STATUSES.includes(toStatus)) {
        if (firstFrom === null) firstFrom = asString(details.from);
        const fromStatus = asString(details.from);
        stat.push([
          t - t0,
          issue.number,
          STATUSES.indexOf(toStatus),
          ...actor(event),
          fromStatus && STATUSES.includes(fromStatus) ? STATUSES.indexOf(fromStatus) : -1,
        ]);
      } else if (event.type === "comment" && event.comment_type === "comment" && event.actor_type === "agent") {
        const actorIdx = event.actor_id ? aIdx.get(event.actor_id) : undefined;
        if (actorIdx === undefined) continue;
        const seen = new Set<string>();
        for (const match of (event.content ?? "").matchAll(MENTION_RE)) {
          const mentionId = match[2];
          if (match[1] !== "member" || !mentionId) continue;
          const memberIdx = mIdx.get(mentionId);
          if (memberIdx === undefined || seen.has(mentionId)) continue;
          seen.add(mentionId);
          asks.push({
            t: t - t0,
            a: actorIdx,
            m: memberIdx,
            i: issue.number,
            r: rIdx.get(event.source_task_id ?? "") ?? -1,
            x: preview(event.content, 200),
          });
        }
      }
    }

    // The run creating this issue: same agent, running at creation time.
    let born = -1;
    if (issue.creator_type === "agent" && issue.creator_id && aIdx.has(issue.creator_id)) {
      const candidates: [number, number, number][] = [];
      for (const run of ordered) {
        if (run.agent_id !== issue.creator_id || !run.started_at) continue;
        const own = run.issue_id === issue.id;
        if (own && run.kind !== "quick_create") continue;
        const started = ts(run.started_at);
        const completed = ts(run.completed_at) ?? 9e18;
        if (started !== null && started <= createdTs + 2 && completed >= createdTs - 2) {
          candidates.push([own ? 1 : 0, started, rIdx.get(run.id) ?? -1]);
        }
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
        born = candidates[candidates.length - 1]?.[2] ?? -1;
      }
    }

    let creator: number[] | null = null;
    if (issue.creator_id) {
      const agentIdx = aIdx.get(issue.creator_id);
      const memberIdx = mIdx.get(issue.creator_id);
      if (agentIdx !== undefined) creator = [0, agentIdx];
      else if (memberIdx !== undefined) creator = [1, memberIdx];
    }

    let assignee: number[] | null = null;
    if (issue.assignee_id) {
      if (issue.assignee_type === "agent") {
        const index = aIdx.get(issue.assignee_id);
        if (index !== undefined) assignee = [0, index];
      } else if (issue.assignee_type === "member") {
        const index = mIdx.get(issue.assignee_id);
        if (index !== undefined) assignee = [1, index];
      } else if (issue.assignee_type === "squad") {
        const index = sIdx.get(issue.assignee_id);
        if (index !== undefined) assignee = [2, index];
      }
    }

    const initial = firstFrom && STATUSES.includes(firstFrom) ? firstFrom : issue.status;
    issueRows.push({
      n: issue.number,
      key: issue.identifier,
      title: issue.title,
      s: STATUSES.includes(issue.status) ? STATUSES.indexOf(issue.status) : 0,
      s0: STATUSES.includes(initial) ? STATUSES.indexOf(initial) : 0,
      a: assignee,
      c: creator,
      rq: mIdx.get(issue.requester_id ?? "") ?? -1,
      par: iNo.get(issue.parent_issue_id ?? "") ?? 0,
      pj: pIdx.get(issue.project_id ?? "") ?? -1,
      tc: createdTs - t0,
      tu: (ts(issue.last_activity_at ?? issue.updated_at ?? issue.created_at) ?? createdTs) - t0,
      asq: (assigned.get(issue.id) ?? []).map((squad) => sIdx.get(squad) ?? -1).filter((index) => index >= 0),
      born,
      sg: issue.stage ?? 0,
      ah: assignHistory,
      wk: wakeups,
    });
  }

  asks.sort((a, b) => a.t - b.t);
  stat.sort((a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      const left = a[i];
      const right = b[i];
      if (left === right) continue;
      return Number(left) - Number(right);
    }
    return a.length - b.length;
  });

  const topLevel = issueRows.filter((issue) => issue.par === 0);
  const children = issueRows.filter((issue) => issue.par !== 0);
  const parents = new Set(children.map((issue) => issue.par));

  const emoji = (avatarUrl: string | null | undefined) => {
    const avatar = avatarUrl ?? "";
    return avatar.startsWith("emoji:") ? avatar.slice(6) : "";
  };

  return {
    meta: {
      generated_at: generatedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
      generated_ts: Math.floor(generatedAt.getTime() / 1000),
      t0,
      workspace_id: raw.workspaceId,
      // Resolve only inside the visible list. Never send the input ID to the template.
      selected_squad_index: focusedSquad ? sIdx.get(focusedSquad) ?? -1 : undefined,
      commands: [
        "workspace member list",
        "agent list --include-archived",
        "squad list",
        "squad get",
        "squad member list",
        "project list",
        "issue list",
        "issue timeline",
        "agent tasks",
      ],
      task_fields: {
        wake_event: WAKE,
        wake_condition: ["event", "other_issue", "children_done", "timer"],
        party: ["agent", "member", "squad_or_system"],
      },
      counts: {
        members: members.length,
        agents: agents.length,
        squads: squads.length,
        issues: issues.length,
        runs: runRows.length,
        asks: asks.length,
        status_changes: stat.length,
        top: topLevel.length,
        parents: parents.size,
        children: children.length,
        staged: children.filter((issue) => issue.sg !== 0).length,
        assign_changes: issueRows.reduce((sum, issue) => sum + issue.ah.length, 0),
        wakeups: issueRows.reduce((sum, issue) => sum + issue.wk.length, 0),
        run_precision: {
          leader_recorded: precisionCount[0] ?? 0,
          chain: precisionCount[1] ?? 0,
          inferred: precisionCount[2] ?? 0,
          solo: precisionCount[3] ?? 0,
        },
      },
      warnings: raw.warnings,
    },
    statuses: STATUSES,
    kinds: KINDS,
    members: members.map((member) => ({ name: member.name })),
    agents: agents.map((agent) => ({
      name: agent.name,
      emoji: emoji(agent.avatar_url),
      archived: Boolean(agent.archived_at),
      status: agent.status ?? "",
      desc: preview(agent.description, 120),
    })),
    squads: squads.map((squad) => ({
      name: squad.name,
      desc: preview(squad.description, 160),
      archived: Boolean(squad.archived_at),
      leader: aIdx.get(squad.leader_id ?? "") ?? -1,
      handoff: squad.handoff_mode ?? "",
      tc: (ts(squad.created_at) ?? t0) - t0,
      seats: [...(seats.get(squad.id) ?? new Map<string, string>()).entries()].map(([agentId, role]) => [
        aIdx.get(agentId) ?? -1,
        role,
      ]),
    })),
    projects: projects.map((project) => ({ title: project.title })),
    issues: issueRows,
    runs: runRows,
    asks,
    stat,
  };
}

const RUN_FIELDS = ["t", "d", "a", "i", "s", "p", "k", "v", "sr", "sm", "st", "n", "f", "x", "tr"];
const ASK_FIELDS = ["t", "a", "m", "i", "r", "x"];

function cut(value: string, limit: number): string {
  if (limit <= 0) return "";
  if (value.length <= limit) return value;
  return `${value.slice(0, limit).replace(/…$/, "")}…`;
}

export function compactSquads(snapshot: SquadsSnapshot, reason = 80, trigger = 70, ask = 80): SquadsCompact {
  const { runs, asks, meta, ...rest } = snapshot;
  const runRows = runs.map((run) => {
    const record = run as unknown as Record<string, unknown>;
    const row = RUN_FIELDS.map((field) => record[field] ?? 0);
    row[13] = cut(run.x, reason);
    row[14] = cut(run.tr, trigger);
    while (row.length > 0 && row[row.length - 1] === "") row.pop();
    return row as (string | number)[];
  });
  return {
    ...rest,
    meta: { ...meta, text_chars: { reason, trigger, ask } },
    runs: runRows,
    asks: asks.map((entry) => [entry.t, entry.a, entry.m, entry.i, entry.r, cut(entry.x, ask)]),
    run_fields: RUN_FIELDS,
    ask_fields: ASK_FIELDS,
  };
}