import type {
  InboxStuckActiveTask,
  InboxStuckFollowup,
  InboxStuckFollowupActions,
  InboxStuckTaskRun,
  WorkflowInfo,
} from "./model";

const ACTIVE_TASK_STATUSES = new Set([
  "queued",
  "dispatched",
  "running",
  "waiting_local_directory",
  "pending",
  "in_progress",
]);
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

export type FollowupAction =
  | "cancel_task"
  | "resume"
  | "redispatch"
  | "terminate"
  | "trigger_loop"
  | "nudge";

export interface FollowupExpectedState {
  node_status: string;
  issue_status: string;
  active_task_id?: string | null;
}

export interface FollowupRequest {
  action: FollowupAction;
  run_id: string;
  node_id: string;
  issue_id: string;
  node_identifier: string;
  issue_identifier: string;
  gate_name?: string;
  task_id?: string;
  resume_status_key?: string;
  actor: string;
  comment?: string;
  waited_seconds?: number;
  reason?: string;
  next_owner?: string;
  expected?: FollowupExpectedState;
}

export type FollowupValidation =
  | { ok: true; value: FollowupRequest }
  | { ok: false; error: string; action: FollowupAction | null };

const FOLLOWUP_ACTIONS = new Set<string>([
  "cancel_task",
  "resume",
  "redispatch",
  "terminate",
  "trigger_loop",
  "nudge",
]);

const MAX_FOLLOWUP_COMMENT_CHARS = 4000;
export const MAX_NUDGE_NOTE_CHARS = 500;
const MAX_NUDGE_REASON_CHARS = 500;
const MAX_NUDGE_NEXT_OWNER_CHARS = 120;

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function asFollowupAction(value: unknown): FollowupAction | null {
  return typeof value === "string" && FOLLOWUP_ACTIONS.has(value)
    ? (value as FollowupAction)
    : null;
}

function collapseSingleLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function formatNudgeWait(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return `${hours}h ${minutes}m`;
}

export function buildNudgeComment(req: FollowupRequest): string {
  const lines = [
    "## 卡住催办",
    "",
    `- 催办人：${collapseSingleLine(req.actor)}`,
    `- 节点：${collapseSingleLine(req.issue_identifier)} · ${collapseSingleLine(req.node_identifier)}`,
    `- 当前工位：${collapseSingleLine(req.gate_name || "卡住处理 · 后续操作")}`,
  ];
  if (typeof req.waited_seconds === "number" && Number.isFinite(req.waited_seconds)) {
    lines.push(`- 已等待：${formatNudgeWait(req.waited_seconds)}`);
  }
  if (req.next_owner?.trim()) {
    lines.push(`- 下一步找谁：${collapseSingleLine(req.next_owner)}`);
  }
  if (req.reason?.trim()) {
    lines.push(`- 卡住原因：${collapseSingleLine(req.reason)}`);
  }
  lines.push("");
  const note = req.comment?.trim() ? req.comment : "请负责人尽快查看并处理该卡住项。";
  for (const line of note.split(/\r?\n/)) {
    lines.push(line.trim().length > 0 ? `> ${line}` : ">");
  }
  return lines.join("\n");
}

export function nudgeIdempotencyKey(req: FollowupRequest, now: number): string {
  return `pipeline-console:nudge:${req.issue_id}:${req.node_id}:${Math.floor(now / 600000)}`;
}

export function validateFollowupRequest(raw: unknown): FollowupValidation {
  const record = asRecord(raw);
  if (!record) {
    return { ok: false, error: "请求体必须是 JSON 对象", action: null };
  }
  const action = asFollowupAction(record.action);
  if (!action) {
    return {
      ok: false,
      error: "action 必须是 cancel_task / resume / redispatch / terminate / trigger_loop / nudge",
      action: null,
    };
  }
  const actor = asString(record.actor).trim();
  if (!actor) return { ok: false, error: "缺少操作人（actor）", action };
  for (const field of ["run_id", "node_id", "issue_id"] as const) {
    if (!asString(record[field]).trim()) {
      return { ok: false, error: `缺少字段 ${field}`, action };
    }
  }
  let expected: FollowupExpectedState | undefined;
  const hasExpected =
    action !== "nudge" || (record.expected !== undefined && record.expected !== null);
  if (hasExpected) {
    const expectedRaw = asRecord(record.expected);
    if (!expectedRaw) {
      return { ok: false, error: "缺少字段 expected", action };
    }
    const nodeStatus = asString(expectedRaw.node_status).trim();
    const issueStatus = asString(expectedRaw.issue_status).trim();
    if (!nodeStatus || !issueStatus) {
      return { ok: false, error: "expected 缺少 node_status 或 issue_status", action };
    }
    let activeTaskId: string | null | undefined;
    if (expectedRaw.active_task_id !== undefined) {
      if (expectedRaw.active_task_id === null) {
        activeTaskId = null;
      } else if (typeof expectedRaw.active_task_id === "string") {
        activeTaskId = expectedRaw.active_task_id.trim() || null;
      } else {
        return { ok: false, error: "expected.active_task_id 必须是字符串或 null", action };
      }
    }
    expected = {
      node_status: nodeStatus,
      issue_status: issueStatus,
      ...(activeTaskId !== undefined ? { active_task_id: activeTaskId } : {}),
    };
  }
  const taskId = asString(record.task_id).trim();
  if (action === "cancel_task" && !taskId) {
    return { ok: false, error: "取消任务需要提供 task_id", action };
  }
  const resumeStatusKey = asString(record.resume_status_key).trim();
  if ((action === "resume" || action === "redispatch") && !resumeStatusKey) {
    return { ok: false, error: "缺少恢复目标状态（resume_status_key）", action };
  }
  const comment = asString(record.comment).trim();
  const commentLimit = action === "nudge" ? MAX_NUDGE_NOTE_CHARS : MAX_FOLLOWUP_COMMENT_CHARS;
  if (comment.length > commentLimit) {
    return { ok: false, error: `说明过长（最多 ${commentLimit} 字符）`, action };
  }
  let waitedSeconds: number | undefined;
  if (record.waited_seconds !== undefined && record.waited_seconds !== null) {
    const raw = record.waited_seconds;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
      return { ok: false, error: "waited_seconds 必须是非负数字", action };
    }
    waitedSeconds = Math.round(raw);
  }
  const reason = asString(record.reason).trim();
  if (reason.length > MAX_NUDGE_REASON_CHARS) {
    return { ok: false, error: `原因过长（最多 ${MAX_NUDGE_REASON_CHARS} 字符）`, action };
  }
  const nextOwner = asString(record.next_owner).trim();
  if (nextOwner.length > MAX_NUDGE_NEXT_OWNER_CHARS) {
    return {
      ok: false,
      error: `提醒对象过长（最多 ${MAX_NUDGE_NEXT_OWNER_CHARS} 字符）`,
      action,
    };
  }
  const nodeId = asString(record.node_id).trim();
  const issueId = asString(record.issue_id).trim();
  return {
    ok: true,
    value: {
      action,
      run_id: asString(record.run_id).trim(),
      node_id: nodeId,
      issue_id: issueId,
      node_identifier: asString(record.node_identifier).trim() || nodeId,
      issue_identifier: asString(record.issue_identifier).trim() || issueId,
      gate_name: asString(record.gate_name).trim() || "卡住处理 · 后续操作",
      ...(taskId ? { task_id: taskId } : {}),
      ...(resumeStatusKey ? { resume_status_key: resumeStatusKey } : {}),
      ...(waitedSeconds !== undefined ? { waited_seconds: waitedSeconds } : {}),
      ...(reason ? { reason } : {}),
      ...(nextOwner ? { next_owner: nextOwner } : {}),
      actor,
      comment,
      ...(expected ? { expected } : {}),
    },
  };
}
