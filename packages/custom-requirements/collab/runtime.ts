import { parseGateDecisions } from "./config";
import { stepStatus } from "./network";
import type {
  CollabArtifactFact,
  CollabDirectory,
  CollabFlowConfig,
  CollabGateFact,
  CollabHandoffFact,
  CollabRunState,
  CollabSnapshot,
  CollabStepRuntime,
  CollabTaskState,
} from "./types";

/**
 * Reads the platform's own records into the snapshot the network draws.
 *
 * - products and dispatches: the markers the requirement issue's comments
 *   already carry (`pipeline:artifact` / `pipeline:dispatch`), read in order;
 * - gate decisions: the `collab:gate` marker, with the older `pipeline:gate`
 *   marker read as an approval;
 * - runs: the issue's task runs, matched to a step by the handler's agent or
 *   squad;
 * - sub-tasks: the issue's sub-issues, matched by assignee;
 * - handoffs: passed in as facts. The workspace client has no read for squad
 *   activity records yet, so the page never invents one.
 *
 * Nothing is inferred: a step with no record behind it stays "idle".
 */

export interface CollabCommentSource {
  content?: string | null;
  created_at?: string;
  actor_name?: string;
}

/** The fields of a task run the snapshot reads. */
export interface CollabRunSource {
  id: string;
  agent_id: string;
  status: string;
  created_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
  squad_id?: string;
}

export interface CollabChildIssueSource {
  id: string;
  identifier: string;
  title: string;
  status: string;
  assignee_id?: string | null;
  assignee_type?: string | null;
}

export interface CollabRuntimeSources {
  config: CollabFlowConfig;
  comments: readonly CollabCommentSource[];
  childIssues: readonly CollabChildIssueSource[];
  runs: readonly CollabRunSource[];
  directory: CollabDirectory;
  link: { doc: (id: string) => string; issue: (id: string) => string };
  handoffs?: readonly CollabHandoffFact[];
}

const ARTIFACT_MARKER = /<!--\s*pipeline:artifact\s+stage=([a-z0-9_]+)\s*-->/g;
const DISPATCH_MARKER = /<!--\s*pipeline:dispatch\s+stage=([a-z0-9_]+)\s*-->/g;
const LEGACY_GATE_MARKER = /<!--\s*pipeline:gate\s+gate=([a-z0-9_]+)\s*-->/g;
/** The page's own comments quote the registration format; they register nothing. */
const INSTRUCTION_MARKER = "pipeline:instruction";
const DOC_MENTION = /\[([^\]]*)\]\(mention:\/\/doc\/([^)\s]+)\)/;

const RUN_STATE: Record<string, CollabRunState> = {
  queued: "queued",
  dispatched: "queued",
  waiting_local_directory: "queued",
  deferred: "queued",
  running: "running",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
};

const TASK_STATE: Record<string, CollabTaskState> = {
  backlog: "backlog",
  todo: "todo",
  in_progress: "in_progress",
  in_review: "in_progress",
  blocked: "blocked",
  done: "done",
  closed: "done",
  cancelled: "cancelled",
};

function secondsBetween(start: string | null | undefined, end: string | null | undefined): number | null {
  if (!start || !end) return null;
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) ? Math.max(0, Math.trunc(ms / 1000)) : null;
}

function nameOf(
  directory: CollabDirectory,
  kind: string | null | undefined,
  id: string | null | undefined,
): string | null {
  if (!id) return null;
  const entries =
    kind === "agent" ? directory.agents : kind === "member" ? directory.members : [...directory.agents, ...directory.members];
  return entries.find((entry) => entry.id === id)?.name ?? null;
}

function belongsToHandler(
  handler: NonNullable<CollabFlowConfig["steps"][number]["handler"]>,
  assigneeId: string | null | undefined,
  directory: CollabDirectory,
): boolean {
  if (!assigneeId) return false;
  if (handler.kind !== "squad") return assigneeId === handler.id;
  const squad = directory.squads.find((candidate) => candidate.id === handler.id);
  return squad?.members.some((member) => member.id === assigneeId) ?? false;
}

export function buildSnapshot(sources: CollabRuntimeSources): CollabSnapshot {
  const { config, comments, directory } = sources;
  const gateIds = config.steps.filter((step) => step.kind === "gate").map((step) => step.id);

  const steps: Record<string, CollabStepRuntime> = {};
  for (const step of config.steps) {
    steps[step.id] = { stepId: step.id, status: "idle", runs: [], tasks: [], dispatched: false };
  }
  const artifacts: CollabArtifactFact[] = [];
  const gates: Record<string, CollabGateFact> = {};

  // Comments are read oldest first, so a later decision can supersede an
  // earlier product: a gate that returns work withdraws the product it reviewed.
  comments.forEach((comment, index) => {
    const content = comment.content ?? "";
    if (!content.includes("pipeline:") && !content.includes("collab:gate")) return;
    const at = comment.created_at ?? null;
    const actor = comment.actor_name ?? null;

    if (!content.includes(INSTRUCTION_MARKER)) {
      for (const match of content.matchAll(ARTIFACT_MARKER)) {
        const step = config.steps.find((candidate) => candidate.id === match[1]);
        if (!step) continue;
        const doc = DOC_MENTION.exec(content);
        artifacts.push({
          id: `${step.id}:${index}`,
          stepId: step.id,
          title: doc?.[1] || step.artifactLabel || step.title,
          href: doc?.[2] ? sources.link.doc(doc[2]) : null,
        });
      }
    }
    for (const match of content.matchAll(DISPATCH_MARKER)) {
      if (match[1] && steps[match[1]]) steps[match[1]]!.dispatched = true;
    }
    for (const match of content.matchAll(LEGACY_GATE_MARKER)) {
      const gateId = match[1];
      if (gateId && gateIds.includes(gateId)) {
        gates[gateId] = { stepId: gateId, decision: "approve", note: "", at, actor };
      }
    }
    for (const [gateId, record] of Object.entries(parseGateDecisions([content], gateIds))) {
      gates[gateId] = { stepId: gateId, decision: record.decision, note: record.note, at, actor };
      if (record.decision !== "return") continue;
      const reviewed = config.steps.find((step) => step.id === gateId)?.after;
      if (!reviewed) continue;
      for (let position = artifacts.length - 1; position >= 0; position -= 1) {
        if (artifacts[position]?.stepId === reviewed) artifacts.splice(position, 1);
      }
      if (steps[reviewed]) steps[reviewed]!.dispatched = false;
    }
  });

  // A squad that owns several steps has one chain of runs and sub-issues, and
  // nothing yet ties one run to one step. They are shown on the first of
  // those steps without a registered product, which is where the squad is
  // working; the steps after it stay untouched instead of borrowing activity.
  const squadFocus = new Map<string, string>();
  for (const step of config.steps) {
    if (step.handler?.kind !== "squad" || squadFocus.has(step.handler.id)) continue;
    if (!artifacts.some((artifact) => artifact.stepId === step.id)) squadFocus.set(step.handler.id, step.id);
  }

  for (const step of config.steps) {
    const handler = step.handler;
    if (step.kind === "gate" || !handler) continue;
    if (handler.kind === "squad" && squadFocus.get(handler.id) !== step.id) continue;
    const runtime = steps[step.id]!;
    // A squad's work shows through every run of its chain: the leader's and
    // the members' alike. An agent's own runs are the ones outside any squad.
    const squadAgents = new Set(
      handler.kind === "squad"
        ? (directory.squads.find((squad) => squad.id === handler.id)?.members ?? []).map((member) => member.id)
        : [],
    );
    if (handler.kind === "squad" && directory.squads.find((squad) => squad.id === handler.id)?.leaderId) {
      squadAgents.add(directory.squads.find((squad) => squad.id === handler.id)!.leaderId);
    }
    const owns =
      handler.kind === "squad"
        ? (run: CollabRunSource) => run.squad_id === handler.id || squadAgents.has(run.agent_id)
        : (run: CollabRunSource) => run.agent_id === handler.id && !run.squad_id;
    runtime.runs = sources.runs.filter(owns).map((run) => ({
      id: run.id,
      state: RUN_STATE[run.status] ?? "completed",
      actorName: nameOf(directory, "agent", run.agent_id) ?? run.agent_id,
      actorId: run.agent_id,
      createdAt: run.created_at,
      durationSec: secondsBetween(run.started_at, run.completed_at),
      error: run.error ?? null,
    }));
    runtime.tasks = sources.childIssues
      .filter((child) => belongsToHandler(handler, child.assignee_id, directory))
      .map((child) => ({
        id: child.id,
        identifier: child.identifier,
        title: child.title,
        state: TASK_STATE[child.status] ?? "todo",
        assigneeId: child.assignee_id ?? null,
        assigneeName: nameOf(directory, child.assignee_type, child.assignee_id),
        href: sources.link.issue(child.id),
      }));
  }

  const snapshot: CollabSnapshot = {
    steps,
    artifacts,
    gates,
    handoffs: [...(sources.handoffs ?? [])],
  };
  for (const step of config.steps) {
    steps[step.id]!.status = stepStatus(step, config, snapshot);
  }
  return snapshot;
}
