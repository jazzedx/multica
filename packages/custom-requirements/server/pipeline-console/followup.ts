import { createHash } from "node:crypto";
import { createDecisionId } from "../../pipeline-console/decision-model";
import type { DecisionRecord } from "../../pipeline-console/model";
import {
  appendDecisionFile,
  findStateNode,
  isRecord,
  loadRunStateForWrite,
  parseJsonObject,
  prepareTerminateState,
  prepareUnblockState,
  readBranchFile,
  type DecisionPort,
  type GitDecisionResult,
  type StateFileWrite,
} from "./decision";
import { parseWorkflowYaml } from "./normalize";

export type FollowupAction = "cancel_task" | "resume" | "redispatch" | "terminate" | "trigger_loop";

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
  expected: FollowupExpectedState;
}

export interface FollowupPort extends DecisionPort {
  cancelTask(taskId: string): Promise<void>;
  triggerLoop(runId: string): Promise<{ triggered: boolean; message?: string }>;
}

export interface ExecuteFollowupOptions {
  repoPath: string;
  branch: string;
  payload: unknown;
  now?: number;
  id?: string;
  randomPart?: string;
}

export interface FollowupOutcome {
  ok: boolean;
  action: FollowupAction | null;
  stage?: "validate" | "conflict" | "state" | "task" | "issue" | "comment" | "trigger";
  error?: string;
  decision_id?: string;
  decision_path?: string;
  status_to?: string | null;
  task_cancelled?: boolean;
  loop_triggered?: boolean;
  loop_message?: string;
}

const FOLLOWUP_ACTIONS = new Set<string>([
  "cancel_task",
  "resume",
  "redispatch",
  "terminate",
  "trigger_loop",
]);

const FOLLOWUP_LABEL: Record<FollowupAction, string> = {
  cancel_task: "取消任务",
  resume: "恢复自动推进",
  redispatch: "重新派发",
  terminate: "终止运行",
  trigger_loop: "触发控制循环",
};

const UNBLOCK_EXCLUDED_STATUSES = new Set(["blocked", "cancelled", "done", "passed"]);
const MAX_COMMENT_CHARS = 4000;

export type FollowupValidation =
  | { ok: true; value: FollowupRequest }
  | { ok: false; error: string; action: FollowupAction | null };

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

function asAction(value: unknown): FollowupAction | null {
  return typeof value === "string" && FOLLOWUP_ACTIONS.has(value)
    ? (value as FollowupAction)
    : null;
}

export function validateFollowupRequest(raw: unknown): FollowupValidation {
  if (!isRecord(raw)) {
    return { ok: false, error: "请求体必须是 JSON 对象", action: null };
  }
  const action = asAction(raw.action);
  if (!action) {
    return {
      ok: false,
      error: "action 必须是 cancel_task / resume / redispatch / terminate / trigger_loop",
      action: null,
    };
  }
  const actor = asString(raw.actor).trim();
  if (!actor) return { ok: false, error: "缺少操作人（actor）", action };
  const required = ["run_id", "node_id", "issue_id"] as const;
  for (const field of required) {
    if (!asString(raw[field]).trim()) {
      return { ok: false, error: `缺少字段 ${field}`, action };
    }
  }
  const expectedRaw = raw.expected;
  if (!isRecord(expectedRaw)) {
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
  const taskId = asString(raw.task_id).trim();
  if (action === "cancel_task" && !taskId) {
    return { ok: false, error: "取消任务需要提供 task_id", action };
  }
  const resumeStatusKey = asString(raw.resume_status_key).trim();
  if ((action === "resume" || action === "redispatch") && !resumeStatusKey) {
    return { ok: false, error: "缺少恢复目标状态（resume_status_key）", action };
  }
  const comment = asString(raw.comment).trim();
  if (comment.length > MAX_COMMENT_CHARS) {
    return { ok: false, error: `说明过长（最多 ${MAX_COMMENT_CHARS} 字符）`, action };
  }
  const nodeId = asString(raw.node_id).trim();
  const issueId = asString(raw.issue_id).trim();
  return {
    ok: true,
    value: {
      action,
      run_id: asString(raw.run_id).trim(),
      node_id: nodeId,
      issue_id: issueId,
      node_identifier: asString(raw.node_identifier).trim() || nodeId,
      issue_identifier: asString(raw.issue_identifier).trim() || issueId,
      gate_name: asString(raw.gate_name).trim() || "卡住处理 · 后续操作",
      ...(taskId ? { task_id: taskId } : {}),
      ...(resumeStatusKey ? { resume_status_key: resumeStatusKey } : {}),
      actor,
      comment,
      expected: {
        node_status: nodeStatus,
        issue_status: issueStatus,
        ...(activeTaskId !== undefined ? { active_task_id: activeTaskId } : {}),
      },
    },
  };
}

function expectedHash(request: FollowupRequest): string {
  const payload = JSON.stringify({
    action: request.action,
    run_id: request.run_id,
    node_id: request.node_id,
    expected: request.expected,
    task_id: request.task_id ?? null,
    resume_status_key: request.resume_status_key ?? null,
  });
  return createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

function idempotencyKeyFor(request: FollowupRequest): string {
  return `followup:${request.action}:${request.run_id}:${request.node_id}:${expectedHash(request)}`;
}

function buildRecord(input: {
  id: string;
  at: string;
  request: FollowupRequest;
  choiceLabel: string;
  statusFrom: string;
  statusTo: string | null;
  autoAdvance: boolean;
  taskId?: string;
}): Omit<DecisionRecord, "path"> {
  const { request } = input;
  return {
    id: input.id,
    run_id: request.run_id,
    kind: "followup",
    node_id: request.node_id,
    node_identifier: request.node_identifier,
    issue_id: request.issue_id,
    issue_identifier: request.issue_identifier,
    gate_name: request.gate_name ?? "卡住处理 · 后续操作",
    choice: request.action,
    choice_label: input.choiceLabel,
    actor: request.actor,
    comment: request.comment ?? "",
    auto_advance: input.autoAdvance,
    status_from: input.statusFrom,
    status_to: input.statusTo,
    conditions: [],
    at: input.at,
    ...(input.taskId ? { task_id: input.taskId } : {}),
  };
}

function recordTail(id: string, comment: string | undefined): string[] {
  return [`- 意见：${comment || "无"}`, `- 决策记录：decisions/${id}.json`];
}

function composeCancelTaskComment(request: FollowupRequest, id: string, taskId: string): string {
  return [
    "## 后续操作",
    `- 操作：${FOLLOWUP_LABEL.cancel_task}`,
    `- 操作人：${request.actor}`,
    `- 节点：${request.node_identifier}`,
    `- 任务：${taskId}`,
    "- 结果：已向任务发送取消请求，节点与 Issue 保持 blocked",
    "- 下一步：确认任务停止后，选择「重新派发」或「恢复自动推进」",
    ...recordTail(id, request.comment),
  ].join("\n");
}

function composeUnblockComment(
  request: FollowupRequest,
  id: string,
  targetStatus: string,
): string {
  const actionText =
    request.action === "redispatch"
      ? "解除阻塞并清除该节点派发记录，控制循环下一轮按现有证据判门或重新派发。"
      : "解除阻塞并保留当前派发记录，控制循环按当前状态对账继续推进。";
  return [
    "## 后续操作",
    `- 操作：${FOLLOWUP_LABEL[request.action]}`,
    `- 操作人：${request.actor}`,
    `- 节点：${request.node_identifier}`,
    `- 执行动作：${actionText}`,
    `- 结果状态：${targetStatus}`,
    ...recordTail(id, request.comment),
  ].join("\n");
}

function composeTerminateComment(request: FollowupRequest, id: string): string {
  return [
    "## 后续操作",
    `- 操作：${FOLLOWUP_LABEL.terminate}`,
    `- 操作人：${request.actor}`,
    `- 节点：${request.node_identifier}`,
    "- 执行动作：取消运行及未完成 Issue，未交付改动不再推进。",
    "- 结果状态：cancelled",
    ...recordTail(id, request.comment),
  ].join("\n");
}

interface LoadedFollowupState {
  state: Record<string, unknown>;
  nodeKey: string;
  nodeIssueId: string;
  nodeStatus: string;
  issueStatus: string;
}

async function loadFollowupState(
  repoPath: string,
  branch: string,
  request: FollowupRequest,
): Promise<LoadedFollowupState> {
  const { statePath, stateText } = await loadRunStateForWrite(repoPath, branch, request.run_id);
  const state = parseJsonObject(stateText, statePath);
  const { nodeKey, node } = findStateNode(state, request.node_id, request.issue_id);
  const nodeIssueId =
    typeof node.issue_id === "string" && node.issue_id ? node.issue_id : request.issue_id;
  const issues = isRecord(state.issues) ? state.issues : {};
  const issue = issues[nodeIssueId] ?? issues[request.issue_id];
  return {
    state,
    nodeKey,
    nodeIssueId,
    nodeStatus: typeof node.status === "string" ? node.status : "",
    issueStatus: isRecord(issue) && typeof issue.status === "string" ? issue.status : "",
  };
}

async function validateResumeTarget(
  repoPath: string,
  branch: string,
  targetStatus: string,
): Promise<string | null> {
  const workflowText = await readBranchFile(repoPath, branch, "pipeline/workflow.yaml");
  if (!workflowText) return "状态分支缺少 pipeline/workflow.yaml，无法校验恢复目标状态";
  const workflow = parseWorkflowYaml(workflowText);
  if (!workflow) return "无法解析 pipeline/workflow.yaml";
  if (UNBLOCK_EXCLUDED_STATUSES.has(targetStatus)) {
    return `不能恢复到阻塞或终态状态：${targetStatus}`;
  }
  if (!workflow.stations.some((station) => station.status_key === targetStatus)) {
    return `恢复目标状态不在工作流中：${targetStatus}`;
  }
  return null;
}

type WriteResult =
  | { ok: true; decisionId: string; decisionPath: string }
  | {
      ok: false;
      stage: "state" | "comment";
      error: string;
      decisionId: string;
      decisionPath?: string;
    };

async function writeFollowupDecision(input: {
  port: FollowupPort;
  repoPath: string;
  branch: string;
  id: string;
  record: Omit<DecisionRecord, "path">;
  comment: string;
  idempotencyKey: string;
  extraFiles: StateFileWrite[];
}): Promise<WriteResult> {
  let file: GitDecisionResult;
  try {
    file = await appendDecisionFile(
      input.repoPath,
      input.branch,
      input.id,
      input.record,
      input.extraFiles,
    );
  } catch (error) {
    return {
      ok: false,
      stage: "state",
      error: error instanceof Error ? error.message : String(error),
      decisionId: input.id,
    };
  }
  try {
    await input.port.addComment(input.record.issue_id, input.comment, input.idempotencyKey);
  } catch (error) {
    return {
      ok: false,
      stage: "comment",
      error: `决策记录 ${file.path} 已写入，但评论发布失败：${error instanceof Error ? error.message : String(error)}`,
      decisionId: input.id,
      decisionPath: file.path,
    };
  }
  return { ok: true, decisionId: input.id, decisionPath: file.path };
}

async function triggerLoopBestEffort(
  port: FollowupPort,
  runId: string,
): Promise<{ triggered: boolean; message?: string }> {
  try {
    const result = await port.triggerLoop(runId);
    return {
      triggered: result.triggered === true,
      ...(result.message ? { message: result.message } : {}),
    };
  } catch (error) {
    return { triggered: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export async function executeFollowup(
  port: FollowupPort,
  options: ExecuteFollowupOptions,
): Promise<FollowupOutcome> {
  const validation = validateFollowupRequest(options.payload);
  if (!validation.ok) {
    return { ok: false, action: validation.action, stage: "validate", error: validation.error };
  }
  const request = validation.value;
  const action = request.action;
  const nowMs = options.now ?? Date.now();
  const id =
    options.id ??
    createDecisionId(nowMs, options.randomPart ?? Math.random().toString(36).slice(2));
  const at = new Date(nowMs).toISOString();
  const idempotencyKey = idempotencyKeyFor(request);

  if (action === "trigger_loop") {
    try {
      const result = await port.triggerLoop(request.run_id);
      return {
        ok: true,
        action,
        loop_triggered: result.triggered === true,
        ...(result.message ? { loop_message: result.message } : {}),
      };
    } catch (error) {
      return {
        ok: false,
        action,
        stage: "trigger",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  let loaded: LoadedFollowupState;
  try {
    loaded = await loadFollowupState(options.repoPath, options.branch, request);
  } catch (error) {
    return {
      ok: false,
      action,
      stage: "state",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (
    loaded.nodeStatus !== request.expected.node_status ||
    loaded.issueStatus !== request.expected.issue_status
  ) {
    return { ok: false, action, stage: "conflict", error: "状态已变化，请刷新后重试" };
  }

  if (action === "cancel_task") {
    const taskId = request.task_id ?? "";
    const expectedActive = request.expected.active_task_id ?? null;
    if (expectedActive && expectedActive !== taskId) {
      return { ok: false, action, stage: "conflict", error: "活动任务已变化，请刷新后重试" };
    }
    try {
      await port.cancelTask(taskId);
    } catch (error) {
      return {
        ok: false,
        action,
        stage: "task",
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const record = buildRecord({
      id,
      at,
      request,
      choiceLabel: FOLLOWUP_LABEL.cancel_task,
      statusFrom: loaded.nodeStatus,
      statusTo: null,
      autoAdvance: false,
      taskId,
    });
    const write = await writeFollowupDecision({
      port,
      repoPath: options.repoPath,
      branch: options.branch,
      id,
      record,
      comment: composeCancelTaskComment(request, id, taskId),
      idempotencyKey,
      extraFiles: [],
    });
    if (!write.ok) {
      return {
        ok: false,
        action,
        stage: write.stage,
        error: write.error,
        decision_id: write.decisionId,
        ...(write.decisionPath ? { decision_path: write.decisionPath } : {}),
      };
    }
    return {
      ok: true,
      action,
      decision_id: write.decisionId,
      decision_path: write.decisionPath,
      status_to: null,
      task_cancelled: true,
    };
  }

  if (action === "resume" || action === "redispatch") {
    if (loaded.nodeStatus !== "blocked" || loaded.issueStatus !== "blocked") {
      return {
        ok: false,
        action,
        stage: "conflict",
        error: "节点或 Issue 当前不是 blocked，请刷新后重试",
      };
    }
    const targetStatus = request.resume_status_key ?? "";
    const targetError = await validateResumeTarget(options.repoPath, options.branch, targetStatus);
    if (targetError) {
      return { ok: false, action, stage: "validate", error: targetError };
    }
    let plan: Awaited<ReturnType<typeof prepareUnblockState>>;
    try {
      plan = await prepareUnblockState(
        options.repoPath,
        options.branch,
        request.run_id,
        request.node_id,
        request.issue_id,
        targetStatus,
        action === "redispatch",
        at,
      );
    } catch (error) {
      return {
        ok: false,
        action,
        stage: "state",
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const record = buildRecord({
      id,
      at,
      request,
      choiceLabel: FOLLOWUP_LABEL[action],
      statusFrom: loaded.nodeStatus,
      statusTo: targetStatus,
      autoAdvance: true,
    });
    const write = await writeFollowupDecision({
      port,
      repoPath: options.repoPath,
      branch: options.branch,
      id,
      record,
      comment: composeUnblockComment(request, id, targetStatus),
      idempotencyKey,
      extraFiles: plan.files,
    });
    if (!write.ok) {
      return {
        ok: false,
        action,
        stage: write.stage,
        error: write.error,
        decision_id: write.decisionId,
        ...(write.decisionPath ? { decision_path: write.decisionPath } : {}),
      };
    }
    for (const update of plan.statusUpdates) {
      try {
        await port.updateIssueStatus(update.issue_id, update.status);
      } catch (error) {
        return {
          ok: false,
          action,
          stage: "issue",
          decision_id: write.decisionId,
          decision_path: write.decisionPath,
          error: `决策记录已写入，但 Issue 状态恢复为 ${update.status} 失败：${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const loop = await triggerLoopBestEffort(port, request.run_id);
    return {
      ok: true,
      action,
      decision_id: write.decisionId,
      decision_path: write.decisionPath,
      status_to: targetStatus,
      loop_triggered: loop.triggered,
      ...(loop.message ? { loop_message: loop.message } : {}),
    };
  }

  // terminate
  const activeTaskId = request.expected.active_task_id ?? null;
  let taskCancelled = false;
  if (activeTaskId) {
    try {
      await port.cancelTask(activeTaskId);
      taskCancelled = true;
    } catch {
      // Terminating the run still proceeds; the active task is best-effort.
    }
  }
  let plan: Awaited<ReturnType<typeof prepareTerminateState>>;
  try {
    plan = await prepareTerminateState(
      options.repoPath,
      options.branch,
      request.run_id,
      request.issue_id,
      at,
    );
  } catch (error) {
    return {
      ok: false,
      action,
      stage: "state",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const record = buildRecord({
    id,
    at,
    request,
    choiceLabel: FOLLOWUP_LABEL.terminate,
    statusFrom: loaded.nodeStatus,
    statusTo: "cancelled",
    autoAdvance: false,
  });
  const write = await writeFollowupDecision({
    port,
    repoPath: options.repoPath,
    branch: options.branch,
    id,
    record,
    comment: composeTerminateComment(request, id),
    idempotencyKey,
    extraFiles: plan.files,
  });
  if (!write.ok) {
    return {
      ok: false,
      action,
      stage: write.stage,
      error: write.error,
      decision_id: write.decisionId,
      ...(write.decisionPath ? { decision_path: write.decisionPath } : {}),
    };
  }
  for (const issueId of plan.issueIds) {
    try {
      await port.updateIssueStatus(issueId, "cancelled");
    } catch (error) {
      return {
        ok: false,
        action,
        stage: "issue",
        decision_id: write.decisionId,
        decision_path: write.decisionPath,
        task_cancelled: taskCancelled,
        error: `决策记录已写入，但取消 Issue 失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  const loop = await triggerLoopBestEffort(port, request.run_id);
  return {
    ok: true,
    action,
    decision_id: write.decisionId,
    decision_path: write.decisionPath,
    status_to: "cancelled",
    task_cancelled: taskCancelled,
    loop_triggered: loop.triggered,
    ...(loop.message ? { loop_message: loop.message } : {}),
  };
}
