import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  composeDecision,
  createDecisionId,
  validateDecisionRequest,
} from "../../pipeline-console/decision-model";
import type { DecisionRecord } from "../../pipeline-console/model";

export interface GitDecisionResult {
  path: string;
  commit: string;
  created: boolean;
}

export interface DecisionPort {
  addComment(issueId: string, content: string, idempotencyKey: string): Promise<void>;
  updateIssueStatus(issueId: string, status: string): Promise<void>;
}

export interface ExecuteDecisionOptions {
  repoPath: string;
  branch: string;
  payload: unknown;
  now?: number;
  id?: string;
  randomPart?: string;
}

export interface DecisionOutcome {
  ok: boolean;
  decision?: DecisionRecord;
  comment?: string;
  status_updated?: string | null;
  git_commit?: string;
  error?: string;
  stage?: "validate" | "decision_file" | "comment" | "status";
}

interface GitRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export interface StateFileWrite {
  path: string;
  content: string;
}

export interface TerminateStatePlan {
  files: StateFileWrite[];
  issueIds: string[];
}

export interface UnblockStatePlan {
  files: StateFileWrite[];
  statusUpdates: Array<{ issue_id: string; status: string }>;
}

const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TERMINAL_ISSUE_STATUSES = new Set(["done", "cancelled"]);
const TERMINAL_NODE_STATUSES = new Set(["passed", "cancelled"]);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseJsonObject(text: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error(`${label} 不是 JSON 对象`);
  return parsed;
}

function runGit(cwd: string, args: string[], options: { env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<GitRunResult> {
  return new Promise((resolve) => {
    const child = spawn("git", ["-C", cwd, ...args], {
      env: options.env ?? process.env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      resolve({ ok: false, stdout, stderr: error.message });
    });
    child.on("close", (code) => {
      resolve({ ok: code === 0, stdout, stderr });
    });
    if (options.input !== undefined) child.stdin.end(options.input, "utf8");
    else child.stdin.end();
  });
}

async function stateBranchHead(repoPath: string, branch: string): Promise<string> {
  const ref = `refs/heads/${branch}`;
  const parent = await runGit(repoPath, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (!parent.ok || !parent.stdout.trim()) {
    throw new Error(`状态分支 ${branch} 不存在或不可读：${repoPath}`);
  }
  return parent.stdout.trim();
}

async function readStateFile(repoPath: string, commit: string, filePath: string): Promise<string | null> {
  const result = await runGit(repoPath, ["show", `${commit}:${filePath}`]);
  return result.ok ? result.stdout : null;
}

async function commitStateFiles(
  repoPath: string,
  branch: string,
  parentSha: string,
  files: StateFileWrite[],
  message: string,
): Promise<string> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "pipeline-decision-index-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tempDir, "index") };
    const readTree = await runGit(repoPath, ["read-tree", parentSha], { env });
    if (!readTree.ok) throw new Error(`git read-tree 失败：${(readTree.stderr || readTree.stdout).trim()}`);
    for (const file of files) {
      const blob = await runGit(repoPath, ["hash-object", "-w", "--stdin"], { input: file.content });
      if (!blob.ok || !blob.stdout.trim()) {
        throw new Error(`无法写入 blob：${(blob.stderr || blob.stdout).trim()}`);
      }
      const updateIndex = await runGit(
        repoPath,
        ["update-index", "--add", "--cacheinfo", `100644,${blob.stdout.trim()},${file.path}`],
        { env },
      );
      if (!updateIndex.ok) {
        throw new Error(`git update-index 失败：${(updateIndex.stderr || updateIndex.stdout).trim()}`);
      }
    }
    const writeTree = await runGit(repoPath, ["write-tree"], { env });
    if (!writeTree.ok || !writeTree.stdout.trim()) {
      throw new Error(`git write-tree 失败：${(writeTree.stderr || writeTree.stdout).trim()}`);
    }
    const commit = await runGit(repoPath, [
      "commit-tree",
      writeTree.stdout.trim(),
      "-p",
      parentSha,
      "-m",
      message,
    ]);
    if (!commit.ok || !commit.stdout.trim()) {
      throw new Error(`git commit-tree 失败：${(commit.stderr || commit.stdout).trim()}`);
    }
    const commitSha = commit.stdout.trim();
    const updateRef = await runGit(repoPath, ["update-ref", `refs/heads/${branch}`, commitSha, parentSha]);
    if (!updateRef.ok) {
      throw new Error(`git update-ref 失败（状态分支可能已被并发更新）：${(updateRef.stderr || updateRef.stdout).trim()}`);
    }
    return commitSha;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export interface RunStateRead {
  head: string;
  statePath: string;
  stateText: string;
  indexText: string | null;
}

export async function readBranchFile(
  repoPath: string,
  branch: string,
  filePath: string,
): Promise<string | null> {
  const head = await stateBranchHead(repoPath, branch);
  return readStateFile(repoPath, head, filePath);
}

export async function loadRunStateForWrite(
  repoPath: string,
  branch: string,
  runId: string,
): Promise<RunStateRead> {
  if (!RUN_ID_PATTERN.test(runId)) throw new Error(`运行 ID 不合法：${runId}`);
  const head = await stateBranchHead(repoPath, branch);
  const indexText = await readStateFile(repoPath, head, "runs/index.json");
  let statePath = `runs/${runId}/state.json`;
  let stateText = await readStateFile(repoPath, head, statePath);
  if (stateText === null) {
    const legacyText = await readStateFile(repoPath, head, "pipeline/state.json");
    if (legacyText !== null) {
      try {
        const legacy = parseJsonObject(legacyText, "pipeline/state.json");
        if (typeof legacy.run !== "string" || !legacy.run || legacy.run === runId) {
          statePath = "pipeline/state.json";
          stateText = legacyText;
        }
      } catch {
        // Fall through to the missing-state error below.
      }
    }
  }
  if (stateText === null) {
    throw new Error(`状态分支 ${branch} 缺少运行 ${runId} 的状态文件`);
  }
  const state = parseJsonObject(stateText, statePath);
  if (typeof state.run === "string" && state.run && state.run !== runId) {
    throw new Error(`状态文件 ${statePath} 属于运行 ${state.run}，与 ${runId} 不一致`);
  }
  return { head, statePath, stateText, indexText };
}

export async function prepareTerminateState(
  repoPath: string,
  branch: string,
  runId: string,
  issueId: string,
  nowIso: string,
): Promise<TerminateStatePlan> {
  const { statePath, stateText, indexText } = await loadRunStateForWrite(repoPath, branch, runId);
  const state = parseJsonObject(stateText, statePath);

  const issues = isRecord(state.issues) ? { ...state.issues } : {};
  const nodes = isRecord(state.nodes) ? { ...state.nodes } : {};
  const issueIds: string[] = [];
  for (const [id, rawIssue] of Object.entries(issues)) {
    if (!isRecord(rawIssue)) continue;
    const status = typeof rawIssue.status === "string" ? rawIssue.status : "";
    if (TERMINAL_ISSUE_STATUSES.has(status)) continue;
    issues[id] = { ...rawIssue, status: "cancelled", status_category: "cancelled", updated_at: nowIso };
    issueIds.push(id);
  }
  if (issueId && !(issueId in issues) && !issueIds.includes(issueId)) issueIds.push(issueId);
  for (const [nodeId, rawNode] of Object.entries(nodes)) {
    if (!isRecord(rawNode)) continue;
    const status = typeof rawNode.status === "string" ? rawNode.status : "";
    if (TERMINAL_NODE_STATUSES.has(status)) continue;
    nodes[nodeId] = { ...rawNode, status: "cancelled", updated_at: nowIso };
  }
  const nextState = {
    ...state,
    issues,
    nodes,
    escalations: [],
    updated_at: nowIso,
  };
  const files: StateFileWrite[] = [
    { path: statePath, content: `${JSON.stringify(nextState, null, 2)}\n` },
  ];
  if (indexText !== null) {
    try {
      const index = parseJsonObject(indexText, "runs/index.json");
      if (Array.isArray(index.runs)) {
        let changed = false;
        const runs = index.runs.map((entry) => {
          if (!isRecord(entry) || entry.id !== runId) return entry;
          changed = true;
          return { ...entry, status: "cancelled", updated_at: nowIso };
        });
        if (changed) {
          const sorted = [...runs].sort((left, right) => {
            const leftUpdated = isRecord(left) && typeof left.updated_at === "string" ? left.updated_at : "";
            const rightUpdated = isRecord(right) && typeof right.updated_at === "string" ? right.updated_at : "";
            const leftId = isRecord(left) && typeof left.id === "string" ? left.id : "";
            const rightId = isRecord(right) && typeof right.id === "string" ? right.id : "";
            return rightUpdated.localeCompare(leftUpdated) || leftId.localeCompare(rightId);
          });
          files.push({
            path: "runs/index.json",
            content: `${JSON.stringify({ ...index, updated_at: nowIso, runs: sorted }, null, 2)}\n`,
          });
        }
      }
    } catch {
      // A malformed index should not block terminating the run state itself.
    }
  }
  return { files, issueIds };
}

interface InterventionStatePlan {
  files: StateFileWrite[];
  statusUpdates: Array<{ issue_id: string; status: string }>;
}

export function findStateNode(
  state: Record<string, unknown>,
  nodeId: string,
  issueId: string,
): { nodes: Record<string, unknown>; nodeKey: string; node: Record<string, unknown> } {
  const nodes = isRecord(state.nodes) ? { ...state.nodes } : {};
  for (const [key, rawNode] of Object.entries(nodes)) {
    if (!isRecord(rawNode)) continue;
    if (key === nodeId || rawNode.node_id === nodeId || rawNode.issue_id === issueId) {
      return { nodes, nodeKey: key, node: rawNode };
    }
  }
  throw new Error(`状态中未找到节点 ${nodeId || issueId}`);
}

async function prepareInterventionState(
  repoPath: string,
  branch: string,
  runId: string,
  nodeId: string,
  issueId: string,
  action: "redispatch" | "manual_takeover",
  nowIso: string,
): Promise<InterventionStatePlan> {
  const { statePath, stateText, indexText } = await loadRunStateForWrite(repoPath, branch, runId);
  const state = parseJsonObject(stateText, statePath);
  const { nodes, nodeKey, node } = findStateNode(state, nodeId, issueId);
  const nodeIssueId = typeof node.issue_id === "string" && node.issue_id ? node.issue_id : issueId;
  const issues = isRecord(state.issues) ? { ...state.issues } : {};
  const dispatch = isRecord(state.dispatch) ? { ...state.dispatch } : {};
  const files: StateFileWrite[] = [];
  let nextState: Record<string, unknown>;

  if (action === "redispatch") {
    nodes[nodeKey] = { ...node, status: "pending", dispatched_at: null, updated_at: nowIso };
    for (const key of Object.keys(dispatch)) {
      if (
        key === nodeKey ||
        key === nodeId ||
        key === nodeIssueId ||
        key.startsWith(`station:${nodeIssueId}:`) ||
        key.startsWith(`review:${nodeKey}:`) ||
        key.startsWith(`review:${nodeId}:`)
      ) {
        delete dispatch[key];
      }
    }
    const issue = issues[nodeIssueId] ?? issues[issueId];
    if (isRecord(issue)) {
      issues[nodeIssueId] = { ...issue, updated_at: nowIso };
    }
    nextState = { ...state, nodes, issues, dispatch, updated_at: nowIso };
  } else {
    nodes[nodeKey] = { ...node, status: "blocked", updated_at: nowIso };
    const issue = issues[nodeIssueId] ?? issues[issueId];
    if (isRecord(issue)) {
      issues[nodeIssueId] = {
        ...issue,
        status: "blocked",
        status_category: "blocked",
        updated_at: nowIso,
      };
    }
    nextState = { ...state, nodes, issues, updated_at: nowIso };
  }
  files.push({ path: statePath, content: `${JSON.stringify(nextState, null, 2)}\n` });
  if (indexText !== null) {
    try {
      const index = parseJsonObject(indexText, "runs/index.json");
      if (Array.isArray(index.runs)) {
        const runs = index.runs.map((entry) =>
          isRecord(entry) && entry.id === runId
            ? { ...entry, updated_at: nowIso }
            : entry,
        );
        files.push({
          path: "runs/index.json",
          content: `${JSON.stringify({ ...index, updated_at: nowIso, runs }, null, 2)}\n`,
        });
      }
    } catch {
      // A malformed index should not block recording the intervention.
    }
  }
  return {
    files,
    statusUpdates: action === "manual_takeover" ? [{ issue_id: nodeIssueId, status: "blocked" }] : [],
  };
}

const ISSUE_STATUS_CATEGORY: Record<string, string> = {
  backlog: "unstarted",
  todo: "unstarted",
  in_progress: "started",
  in_review: "started",
  blocked: "started",
  done: "done",
  cancelled: "closed",
};

function issueStatusCategory(status: string): string {
  return ISSUE_STATUS_CATEGORY[status] ?? "started";
}

function clearNodeDispatch(
  dispatch: Record<string, unknown>,
  nodeKey: string,
  nodeId: string,
  nodeIssueId: string,
): void {
  for (const key of Object.keys(dispatch)) {
    if (
      key === nodeKey ||
      key === nodeId ||
      key === nodeIssueId ||
      key.startsWith(`station:${nodeIssueId}:`) ||
      key.startsWith(`review:${nodeKey}:`) ||
      key.startsWith(`review:${nodeId}:`)
    ) {
      delete dispatch[key];
    }
  }
}

/**
 * Releases a manual takeover: resets the node to pending and restores the
 * Issue status to the pre-takeover station. `clearDispatch` distinguishes
 * redispatch (drop dispatch records so the loop dispatches again) from resume
 * (keep the current dispatch facts for the loop to reconcile).
 */
export async function prepareUnblockState(
  repoPath: string,
  branch: string,
  runId: string,
  nodeId: string,
  issueId: string,
  targetStatus: string,
  clearDispatch: boolean,
  nowIso: string,
): Promise<UnblockStatePlan> {
  const { statePath, stateText, indexText } = await loadRunStateForWrite(repoPath, branch, runId);
  const state = parseJsonObject(stateText, statePath);
  const { nodes, nodeKey, node } = findStateNode(state, nodeId, issueId);
  const nodeIssueId = typeof node.issue_id === "string" && node.issue_id ? node.issue_id : issueId;
  const issues = isRecord(state.issues) ? { ...state.issues } : {};
  const issue = issues[nodeIssueId] ?? issues[issueId];
  nodes[nodeKey] = { ...node, status: "pending", dispatched_at: null, updated_at: nowIso };
  if (isRecord(issue)) {
    issues[nodeIssueId] = {
      ...issue,
      status: targetStatus,
      status_category: issueStatusCategory(targetStatus),
      updated_at: nowIso,
    };
  }
  let nextState: Record<string, unknown>;
  if (clearDispatch) {
    const dispatch = isRecord(state.dispatch) ? { ...state.dispatch } : {};
    clearNodeDispatch(dispatch, nodeKey, nodeId, nodeIssueId);
    nextState = { ...state, nodes, issues, dispatch, updated_at: nowIso };
  } else {
    nextState = { ...state, nodes, issues, updated_at: nowIso };
  }
  const files: StateFileWrite[] = [
    { path: statePath, content: `${JSON.stringify(nextState, null, 2)}\n` },
  ];
  if (indexText !== null) {
    try {
      const index = parseJsonObject(indexText, "runs/index.json");
      if (Array.isArray(index.runs)) {
        const runs = index.runs.map((entry) =>
          isRecord(entry) && entry.id === runId ? { ...entry, updated_at: nowIso } : entry,
        );
        files.push({
          path: "runs/index.json",
          content: `${JSON.stringify({ ...index, updated_at: nowIso, runs }, null, 2)}\n`,
        });
      }
    } catch {
      // A malformed index should not block releasing the manual takeover.
    }
  }
  return {
    files,
    statusUpdates: [{ issue_id: nodeIssueId, status: targetStatus }],
  };
}

/**
 * Appends the decision JSON to the state branch via git plumbing without
 * touching any working tree or checked-out branch. Idempotent for a repeated
 * decision id with identical content.
 */
export async function appendDecisionFile(
  repoPath: string,
  branch: string,
  id: string,
  record: Omit<DecisionRecord, "path">,
  extraFiles: StateFileWrite[] = [],
): Promise<GitDecisionResult> {
  const filePath = `decisions/${id}.json`;
  const content = `${JSON.stringify(record, null, 2)}\n`;
  const parentSha = await stateBranchHead(repoPath, branch);
  const existing = await runGit(repoPath, ["show", `${parentSha}:${filePath}`]);
  if (existing.ok) {
    return { path: filePath, commit: parentSha, created: false };
  }
  const commitSha = await commitStateFiles(
    repoPath,
    branch,
    parentSha,
    [{ path: filePath, content }, ...extraFiles],
    `pipeline: decision ${id} (${record.kind} ${record.node_identifier})`,
  );
  return { path: filePath, commit: commitSha, created: true };
}

/**
 * Runs the full write-back contract: validate -> append decision to the state
 * branch -> publish comment -> update issue status (sign-off only).
 */
export async function executeDecision(
  port: DecisionPort,
  options: ExecuteDecisionOptions,
): Promise<DecisionOutcome> {
  const validation = validateDecisionRequest(options.payload);
  if (!validation.ok) {
    return { ok: false, stage: "validate", error: validation.error };
  }
  const request = validation.value;
  const nowMs = options.now ?? Date.now();
  const id = options.id ?? createDecisionId(nowMs, options.randomPart ?? Math.random().toString(36).slice(2));
  const at = new Date(nowMs).toISOString();
  const composed = composeDecision({ id, at, request });
  const terminating =
    (request.kind === "escalation" || request.kind === "intervention") &&
    request.choice === "terminate";
  let terminatePlan: TerminateStatePlan | null = null;
  let interventionPlan: InterventionStatePlan | null = null;
  try {
    if (terminating) {
      terminatePlan = await prepareTerminateState(
        options.repoPath,
        options.branch,
        request.run_id,
        request.issue_id,
        at,
      );
    } else if (request.kind === "intervention") {
      interventionPlan = await prepareInterventionState(
        options.repoPath,
        options.branch,
        request.run_id,
        request.node_id,
        request.issue_id,
        request.choice === "manual_takeover" ? "manual_takeover" : "redispatch",
        at,
      );
    }
  } catch (error) {
    return {
      ok: false,
      stage: "decision_file",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  let file: GitDecisionResult;
  try {
    file = await appendDecisionFile(
      options.repoPath,
      options.branch,
      id,
      composed.record,
      terminatePlan?.files ?? interventionPlan?.files ?? [],
    );
  } catch (error) {
    return {
      ok: false,
      stage: "decision_file",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const decision: DecisionRecord = { ...composed.record, path: file.path };
  try {
    await port.addComment(request.issue_id, composed.comment, composed.idempotencyKey);
  } catch (error) {
    return {
      ok: false,
      stage: "comment",
      decision,
      comment: composed.comment,
      git_commit: file.commit,
      error: `决策记录 ${file.path} 已写入，但评论发布失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const statusUpdates = terminating
    ? (terminatePlan?.issueIds ?? []).map((issueId) => ({ issue_id: issueId, status: "cancelled" }))
    : interventionPlan
      ? interventionPlan.statusUpdates
      : composed.statusUpdate
        ? [composed.statusUpdate]
        : [];
  let statusUpdated: string | null = null;
  for (const update of statusUpdates) {
    try {
      await port.updateIssueStatus(update.issue_id, update.status);
      statusUpdated = update.status;
    } catch (error) {
      return {
        ok: false,
        stage: "status",
        decision,
        comment: composed.comment,
        git_commit: file.commit,
        error: `决策记录与评论已写入，但状态更新为 ${update.status} 失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  return {
    ok: true,
    decision,
    comment: composed.comment,
    status_updated: statusUpdated,
    git_commit: file.commit,
  };
}
