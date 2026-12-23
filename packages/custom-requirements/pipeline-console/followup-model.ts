import type {
  InboxStuckActiveTask,
  InboxStuckFollowup,
  InboxStuckFollowupActions,
  InboxStuckTaskRun,
  WorkflowInfo,
} from "./model";

const ACTIVE_TASK_STATUSES = new Set(["queued", "pending", "running", "in_progress"]);
const RESUME_EXCLUDED_STATUSES = new Set(["blocked", "cancelled", "done", "passed"]);

export function isActiveTaskStatus(status: string | null | undefined): boolean {
  return typeof status === "string" && ACTIVE_TASK_STATUSES.has(status.trim().toLowerCase());
}

/**
 * Resolves the Issue status to restore after a manual takeover. The takeover
 * decision's `status_from` wins, then the node's current station key; a status
 * missing from the workflow (or a terminal/blocked one) is rejected so the
 * control loop is never handed an unknown status.
 */
export function resolveFollowupResumeStatusKey(
  workflow: WorkflowInfo,
  candidates: ReadonlyArray<string | null | undefined>,
): string | null {
  const known = new Set(workflow.stations.map((station) => station.status_key));
  for (const candidate of candidates) {
    const key = typeof candidate === "string" ? candidate.trim() : "";
    if (!key || RESUME_EXCLUDED_STATUSES.has(key)) continue;
    if (!known.has(key)) continue;
    return key;
  }
  return null;
}

export function buildStuckActiveTask(
  taskRun: InboxStuckTaskRun | null | undefined,
  now: number,
): InboxStuckActiveTask | null {
  if (!taskRun) return null;
  const taskId = typeof taskRun.task_id === "string" ? taskRun.task_id.trim() : "";
  if (!taskId || !isActiveTaskStatus(taskRun.status)) return null;
  const atMs = taskRun.at ? Date.parse(taskRun.at) : Number.NaN;
  return {
    task_id: taskId,
    status: taskRun.status,
    attempt: taskRun.attempt ?? null,
    max_attempts: taskRun.max_attempts ?? null,
    at: taskRun.at ?? null,
    waited_seconds: Number.isFinite(atMs) ? Math.max(0, Math.round((now - atMs) / 1000)) : null,
  };
}

export interface StuckFollowupInput {
  active: boolean;
  blockedAt?: string | null;
  actor?: string | null;
  stationKey: string;
  resumeStatusKey?: string | null;
  taskRun?: InboxStuckTaskRun | null;
  now?: number;
  baseActions?: { redispatch?: boolean; terminate?: boolean };
}

/**
 * Derives the follow-up action panel from the takeover state. A non-takeover
 * stuck item keeps the existing first-decision capabilities; a takeover item
 * exposes resume/redispatch/terminate and cancels only when an active task id
 * is known. Loop triggering stays disabled until the server exposes it.
 */
export function buildStuckFollowup(input: StuckFollowupInput): InboxStuckFollowup {
  const now = input.now ?? Date.now();
  const activeTask = input.active ? buildStuckActiveTask(input.taskRun, now) : null;
  const resumeStatusKey = input.active ? input.resumeStatusKey ?? null : null;
  const actions: InboxStuckFollowupActions = input.active
    ? {
        cancel_task: activeTask !== null,
        resume: resumeStatusKey !== null,
        redispatch: resumeStatusKey !== null,
        terminate: true,
        trigger_loop: false,
      }
    : {
        cancel_task: false,
        resume: false,
        redispatch: input.baseActions?.redispatch ?? true,
        terminate: input.baseActions?.terminate ?? true,
        trigger_loop: false,
      };
  return {
    active: input.active,
    blocked_at: input.active ? input.blockedAt ?? null : null,
    actor: input.active ? input.actor ?? null : null,
    station_key: input.stationKey,
    resume_status_key: resumeStatusKey,
    active_task: activeTask,
    actions,
  };
}

/**
 * Recomputes the live task facts after `requirements.ts` attaches the latest
 * Issue task run to a normalized snapshot.
 */
export function withStuckFollowupTaskRun(
  followup: InboxStuckFollowup | undefined,
  taskRun: InboxStuckTaskRun | null | undefined,
  now: number,
): InboxStuckFollowup | undefined {
  if (!followup) return undefined;
  const activeTask = followup.active ? buildStuckActiveTask(taskRun, now) : null;
  return {
    ...followup,
    active_task: activeTask,
    actions: { ...followup.actions, cancel_task: followup.active && activeTask !== null },
  };
}
