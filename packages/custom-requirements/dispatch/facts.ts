import { issueStatusCategory } from "@multica/core/issues";
import type { AgentTask } from "@multica/core/types";
import type { RunFacts, RunSnapshot, RunTaskFact } from "../collab";
import type { DispatchIssueLike, DispatchSquadLike } from "./gateway";
import { readRootMarkers, type RootCommentLike } from "./markers";

/**
 * Maps what the platform holds — the root issue's comments, its sub-issues,
 * their runs and the workspace squads — onto the run facts the collaboration
 * graph draws.
 *
 * Runs never decide business state here. Which step the root issue is in, which
 * gates are approved and which steps were accepted come only from markers a
 * person or the page wrote; a finished or failed run shows up as a task's run
 * and nothing more.
 */

export interface RunFactsInput {
  comments: readonly RootCommentLike[];
  children: readonly DispatchIssueLike[];
  /** Every run of a sub-issue, keyed by the sub-issue id. */
  runs: Readonly<Record<string, readonly AgentTask[]>>;
  squads: readonly DispatchSquadLike[];
  /** The dispatch record a sub-issue's description carries, if any. */
  recordOf: (child: DispatchIssueLike) => RunTaskFact["record"] | undefined;
}

/** The newest run of an issue: a sub-issue gets a run per start, so the last one is current. */
export function latestRun(runs: readonly AgentTask[]): RunSnapshot | null {
  let latest: AgentTask | undefined;
  for (const run of runs) {
    if (!latest || Date.parse(run.created_at) >= Date.parse(latest.created_at)) latest = run;
  }
  return latest ? { task_id: latest.id, status: latest.status } : null;
}

/** One handoff inside a squad: a leader run, then a member run of the same squad. */
export interface SquadHandoffFact {
  issue_id: string;
  squad_id: string;
  from_agent_id: string;
  to_agent_id: string;
  task_id: string;
  status: AgentTask["status"];
}

/** Handoffs inside one issue: each member run of a squad, attributed to the leader run before it. */
export function squadHandoffsOf(issueId: string, runs: readonly AgentTask[]): SquadHandoffFact[] {
  const handoffs: SquadHandoffFact[] = [];
  const leaderBySquad = new Map<string, string>();
  for (const run of runs) {
    if (run.squad_id && run.is_leader_task && run.agent_id && !leaderBySquad.has(run.squad_id)) {
      leaderBySquad.set(run.squad_id, run.agent_id);
    }
  }
  for (const run of runs) {
    const from = run.squad_id ? leaderBySquad.get(run.squad_id) : undefined;
    if (!from || !run.agent_id || run.agent_id === from) continue;
    handoffs.push({
      issue_id: issueId,
      squad_id: run.squad_id!,
      from_agent_id: from,
      to_agent_id: run.agent_id,
      task_id: run.id,
      status: run.status,
    });
  }
  return handoffs;
}

export function collectRunFacts(input: RunFactsInput): RunFacts & { handoffs: SquadHandoffFact[] } {
  const markers = readRootMarkers(input.comments);
  const tasks: RunTaskFact[] = [];
  const handoffs: SquadHandoffFact[] = [];

  for (const child of input.children) {
    const record = input.recordOf(child);
    // A sub-issue without a dispatch record was not dispatched by this flow.
    if (!record) continue;
    const squad =
      record.target.kind === "squad"
        ? input.squads.find((candidate) => candidate.id === record.target.id)
        : undefined;
    tasks.push({
      record,
      title: child.title,
      issueStatus: child.status ?? null,
      issueCategory: child.status ? issueStatusCategory({ status: child.status, status_category: child.status_category ?? undefined }) : null,
      run: latestRun(input.runs[child.id] ?? []),
      // A squad never runs as a group: its leader takes the task and hands work on.
      dispatchedBy: squad ? { kind: "agent", id: squad.leader_id } : null,
    });
    handoffs.push(...squadHandoffsOf(child.id, input.runs[child.id] ?? []));
  }

  return { ...markers, tasks, handoffs };
}
