import { withoutMarkerComments } from "./chat";
import { stepsInOrder } from "./config";
import type { FlowConfig, HandlerKind, HandlerRef } from "./contract";
import { COLLAB_COPY } from "./copy";
import { formatAnalysisPackage, type AnalysisPackage } from "./mika-analysis";
import type { WorkbenchDirectory } from "./workbench-types";

/**
 * Handing a confirmed analysis package to the fixed handler of the workflow's
 * first stage. The target is read from the same `FlowConfig` the stage strip
 * renders, never chosen in the chat: there is no temporary squad picker.
 *
 * Nothing here starts work by itself. `handoffBlockerReason` keeps the action
 * closed until the package exists and a person confirmed it, and
 * `createHandoffController` performs the one idempotent handoff per root
 * issue: the root issue's assignment is written first, then a `/note` record
 * carries the confirmed package and a `collab:handoff` marker.
 */

export interface FixedHandler {
  /** The first workflow stage this handler owns. */
  stepId: string;
  stepTitle: string;
  order: number;
  /** The handler kind, which is also the issue's `assignee_type`. */
  kind: HandlerKind;
  /** The value written to the issue's `assignee_id` (squad id, agent id, or member user id). */
  id: string;
  displayName: string;
  /** The squad leader's name when the handler is a squad. */
  leaderName: string | null;
  /** Ready-to-read label: `Clarifier（智能体）` or `需求小队（Squad · Leader：TechLead）`. */
  label: string;
}

export interface FixedHandlerLookup {
  target: FixedHandler | null;
  /** Plain-words reason when there is no target to hand work to. */
  problem: string | null;
}

function kindText(kind: HandlerKind): string {
  return COLLAB_COPY.network[kind];
}

/** A read-only label for one stage handler, shared by the stage strip and the graph view. */
export function handlerLabelOf(handler: HandlerRef | null | undefined, directory: WorkbenchDirectory): string {
  if (!handler) return COLLAB_COPY.stage.noHandler;
  if (handler.kind === "agent") {
    const agent = directory.agents.find((candidate) => candidate.id === handler.id);
    return `${agent?.name ?? handler.id}（${COLLAB_COPY.network.agent}）`;
  }
  if (handler.kind === "member") {
    const member = directory.members.find(
      (candidate) => candidate.id === handler.id || candidate.userId === handler.id,
    );
    return `${member?.name ?? handler.id}（${COLLAB_COPY.network.member}）`;
  }
  const squad = directory.squads.find((candidate) => candidate.id === handler.id);
  const leader = squad ? directory.agents.find((candidate) => candidate.id === squad.leaderId) : undefined;
  const name = squad?.name ?? handler.id;
  return leader
    ? `${name}（${COLLAB_COPY.network.squad} · ${COLLAB_COPY.network.leader}${COLLAB_COPY.separator}${leader.name}）`
    : `${name}（${COLLAB_COPY.network.squad}）`;
}

export interface StageHandlerRow {
  stepId: string;
  order: number;
  title: string;
  handlerLabel: string;
  gateTitle: string | null;
}

/** Every stage with its fixed handler and review gate, in workflow order. */
export function stageHandlerRows(
  config: FlowConfig,
  directory: WorkbenchDirectory,
): StageHandlerRow[] {
  return stepsInOrder(config).map((step, index) => ({
    stepId: step.id,
    order: index + 1,
    title: step.title,
    handlerLabel: handlerLabelOf(step.handler, directory),
    gateTitle: config.gates.find((gate) => gate.afterStep === step.id)?.title ?? null,
  }));
}

/**
 * The fixed target of "交给小队": the handler of the workflow's first stage.
 * The pipeline starts there, so the root issue is assigned to that handler —
 * a squad is assigned as a squad (the platform wakes its leader), an agent as
 * that agent, and a person as that member's user id.
 */
export function fixedHandoffTarget(
  config: FlowConfig,
  directory: WorkbenchDirectory,
): FixedHandlerLookup {
  const first = stepsInOrder(config)[0];
  if (!first) return { target: null, problem: COLLAB_COPY.mika.handoffNoTarget };
  const handler = first.handler;
  if (!handler) return { target: null, problem: COLLAB_COPY.mika.handoffNoTarget };

  const base = { stepId: first.id, stepTitle: first.title, order: 1 };

  if (handler.kind === "agent") {
    const agent = directory.agents.find((candidate) => candidate.id === handler.id);
    if (!agent) {
      return { target: null, problem: COLLAB_COPY.mika.handoffTargetMissing(first.title, kindText("agent")) };
    }
    return {
      target: {
        ...base,
        kind: "agent",
        id: agent.id,
        displayName: agent.name,
        leaderName: null,
        label: `${agent.name}（${COLLAB_COPY.network.agent}）`,
      },
      problem: null,
    };
  }

  if (handler.kind === "member") {
    const member = directory.members.find(
      (candidate) => candidate.id === handler.id || candidate.userId === handler.id,
    );
    if (!member) {
      return { target: null, problem: COLLAB_COPY.mika.handoffTargetMissing(first.title, kindText("member")) };
    }
    return {
      target: {
        ...base,
        kind: "member",
        id: member.userId ?? member.id,
        displayName: member.name,
        leaderName: null,
        label: `${member.name}（${COLLAB_COPY.network.member}）`,
      },
      problem: null,
    };
  }

  const squad = directory.squads.find((candidate) => candidate.id === handler.id);
  if (!squad) {
    return { target: null, problem: COLLAB_COPY.mika.handoffTargetMissing(first.title, kindText("squad")) };
  }
  const leader = directory.agents.find((candidate) => candidate.id === squad.leaderId);
  if (!leader) return { target: null, problem: COLLAB_COPY.mika.handoffSquadNoLeader(squad.name) };
  return {
    target: {
      ...base,
      kind: "squad",
      id: squad.id,
      displayName: squad.name,
      leaderName: leader.name,
      label: `${squad.name}（${COLLAB_COPY.network.squad} · ${COLLAB_COPY.network.leader}${COLLAB_COPY.separator}${leader.name}）`,
    },
    problem: null,
  };
}

/** The one key a root issue's handoff is recorded under; repeated clicks reuse it. */
export function handoffDispatchKey(issueId: string): string {
  return `collab-handoff.${issueId}`;
}

/** The machine marker written into the `/note` handoff record. */
export function handoffMarker(key: string, target: FixedHandler): string {
  return `<!-- collab:handoff dispatch_key=${key} target=${target.kind}:${target.id} step=${target.stepId} -->`;
}

export interface HandoffMarker {
  key: string;
  target: string | null;
  step: string | null;
}

const HANDOFF_MARKER = /<!--\s*collab:handoff\b([^>]*?)-->/g;
const ATTR = /([a-z_]+)=([^\s]+)/g;

/** Every handoff marker on the root issue's comments, oldest first. */
export function handoffMarkersIn(
  comments: readonly { content?: string | null }[],
): HandoffMarker[] {
  const markers: HandoffMarker[] = [];
  for (const comment of comments) {
    const content = comment.content ?? "";
    for (const match of content.matchAll(HANDOFF_MARKER)) {
      const attrs: Record<string, string> = {};
      for (const attr of (match[1] ?? "").matchAll(ATTR)) attrs[attr[1]!] = attr[2]!;
      const key = attrs.dispatch_key;
      if (!key) continue;
      markers.push({ key, target: attrs.target ?? null, step: attrs.step ?? null });
    }
  }
  return markers;
}

export function hasHandoffMarker(
  comments: readonly { content?: string | null }[],
  key: string,
): boolean {
  return handoffMarkersIn(comments).some((marker) => marker.key === key);
}

export interface HandoffIssueSnapshot {
  status: string | null;
  assignee_type: string | null;
  assignee_id: string | null;
}

/**
 * Whether the platform already shows this handoff: either the record marker
 * is on the root issue, or the root issue is already assigned to the fixed
 * target at its first stage. Both are read from real platform data, so a
 * reload or a second browser never offers the handoff twice.
 */
export function issueShowsHandoff(
  issue: HandoffIssueSnapshot,
  target: FixedHandler | null,
): boolean {
  if (!target) return false;
  return (
    issue.status === target.stepId &&
    issue.assignee_type === target.kind &&
    issue.assignee_id === target.id
  );
}

/** Why "交给小队" is not available right now; null when it can run. */
export function handoffBlockerReason(input: {
  analysis: AnalysisPackage | null;
  confirmed: boolean;
  target: FixedHandler | null;
  problem?: string | null;
  busy: boolean;
}): string | null {
  if (!input.analysis) return COLLAB_COPY.mika.handoffBlockedNoAnalysis;
  if (!input.confirmed) return COLLAB_COPY.mika.handoffBlockedUnconfirmed;
  if (input.busy) return COLLAB_COPY.mika.handoffBlockedBusy;
  if (!input.target) return input.problem ?? COLLAB_COPY.mika.handoffNoTarget;
  return null;
}

/** The `/note` record posted on the root issue: the confirmed package, handed to the fixed target. */
export function handoffNote(input: {
  key: string;
  target: FixedHandler;
  pkg: AnalysisPackage;
}): string {
  const pkg = withoutMarkerComments(formatAnalysisPackage(input.pkg));
  return [
    "/note",
    handoffMarker(input.key, input.target),
    "",
    `已确认的需求分析包，交接给固定处理者「${input.target.label}」，对应阶段：「${input.target.stepTitle}」。`,
    "",
    pkg,
  ].join("\n");
}

export interface HandoffDeps {
  listComments(): Promise<readonly { content?: string | null }[]>;
  updateIssue(patch: { assignee_type: HandlerKind; assignee_id: string; status: string }): Promise<unknown>;
  addComment(content: string): Promise<unknown>;
}

export interface HandoffInput {
  issueId: string;
  analysis: AnalysisPackage | null;
  confirmed: boolean;
  target: FixedHandler | null;
  problem?: string | null;
}

export type HandoffOutcome =
  | { status: "blocked"; reason: string }
  | { status: "already"; key: string }
  | { status: "done"; key: string; recordFailed?: boolean; warning?: string }
  | { status: "failed"; key: string; stage: "check" | "update"; reason: string };

export interface HandoffController {
  /** Runs the one handoff; a call while one is in flight shares that call. */
  handoff(input: HandoffInput): Promise<HandoffOutcome>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createHandoffController(deps: HandoffDeps): HandoffController {
  const completed = new Set<string>();
  let inflight: Promise<HandoffOutcome> | null = null;

  async function run(input: HandoffInput): Promise<HandoffOutcome> {
    const blocker = handoffBlockerReason({
      analysis: input.analysis,
      confirmed: input.confirmed,
      target: input.target,
      problem: input.problem ?? null,
      busy: false,
    });
    if (blocker || !input.analysis || !input.target) {
      return { status: "blocked", reason: blocker ?? COLLAB_COPY.mika.handoffNoTarget };
    }
    const key = handoffDispatchKey(input.issueId);
    if (completed.has(key)) return { status: "already", key };

    let comments: readonly { content?: string | null }[];
    try {
      comments = await deps.listComments();
    } catch (error) {
      return { status: "failed", key, stage: "check", reason: messageOf(error) };
    }
    if (hasHandoffMarker(comments, key)) {
      completed.add(key);
      return { status: "already", key };
    }

    try {
      await deps.updateIssue({
        assignee_type: input.target.kind,
        assignee_id: input.target.id,
        status: input.target.stepId,
      });
    } catch (error) {
      return { status: "failed", key, stage: "update", reason: messageOf(error) };
    }
    completed.add(key);

    try {
      await deps.addComment(handoffNote({ key, target: input.target, pkg: input.analysis }));
      return { status: "done", key };
    } catch (error) {
      return { status: "done", key, recordFailed: true, warning: messageOf(error) };
    }
  }

  return {
    handoff(input) {
      if (inflight) return inflight;
      inflight = run(input).finally(() => {
        inflight = null;
      });
      return inflight;
    },
  };
}
