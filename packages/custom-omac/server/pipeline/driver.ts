import { appendFileSync, mkdirSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfigYaml, pipelineConfigSchema, type PipelineConfig } from "./config.ts";
import {
  advanceState,
  assertRunId,
  createPipelineDeps,
  ensureRunsLayout,
  gateNode,
  isExcludedDevRun,
  lineageRoot,
  loadRunIndex,
  loadStateByRun,
  readNodeEvidence,
  saveState,
  startRun,
  syncState,
  type PipelineDeps,
  type PipelineState,
} from "./engine.ts";
import { acquireFileLock } from "./lock.ts";
import type { MulticaIssue, MulticaPort, WakeupRecord } from "./multica-cli.ts";
import { spawnRunner, type ProcessRunner } from "./runner.ts";
import { evidenceRecordSchema, type EvidenceRecord } from "./schemas.ts";
import { sha256Hex } from "./evidence-chain.ts";
import type { GateRuleId } from "./gate.ts";
import { RemoteStateSync } from "./state-sync.ts";
import type { StateStore } from "./state-branch.ts";
import {
  LINEAR_PROJECT_ID,
  LINEAR_PROJECT_NAME,
  LINEAR_WORKFLOW_NAME,
  MANUAL_SIGNOFF_MARKER,
  manualGateWakeupInstruction,
} from "./workflow.ts";
import {
  WorkflowContractResolver,
  workflowLookupOf,
  type ResolvedWorkflow,
} from "./workflow-resolution.ts";

export const DEFAULT_WORKSPACE_ID = "205fddf1-bedc-4fec-8a8f-96666ebf896a";
export const DEFAULT_REVIEW_MEMBER_ID = "30dc0192-201a-4ca2-8435-622c1fd8ae24";
export const DEFAULT_INDEPENDENT_REVIEWER_AGENT_ID = "b02e3027-cd1a-412b-804e-dafd82fd8825";
export const DEFAULT_BACKOFF_MS = 30_000;
export const DEFAULT_MAX_BACKOFF_MS = 15 * 60_000;
/**
 * A manual gate is any station handled by a member with `manual_gate: true`.
 * Deriving this from the station definition avoids missing a newly added gate
 * (e.g. flow_design_review) because of a hardcoded status list.
 */
function isManualGateWaitStatus(status: string, workflow?: ResolvedWorkflow): boolean {
  const station = workflowLookupOf(workflow).stationForStatus(status);
  return Boolean(station?.manual_gate && station.handler.type === "member" && station.handler.id);
}
const sharedWorkflowResolver = new WorkflowContractResolver();
const SKIPPED_ISSUE_STATUSES = new Set(["blocked", "done", "cancelled"]);
const TERMINAL_RUN_STATUSES = new Set(["delivered", "cancelled", "escalated"]);

export interface DriverLogInput {
  run: string | null;
  action: string;
  result: string;
  exit_code: number;
  detail?: string;
  issue?: string;
  node?: string;
  [key: string]: unknown;
}

export interface DriverLogRecord extends DriverLogInput {
  time: string;
}

export interface DriverFailureState {
  count: number;
  last_error: string;
  last_at: string;
  next_at: string;
}

export interface DriverStateFile {
  failures: Record<string, DriverFailureState>;
}

export interface DriverRunOutcome {
  runId: string;
  exitCode: number;
  changed: boolean;
  actions: number;
  skipped?: string;
  error?: string;
}

export interface DriverTickResult {
  exitCode: number;
  locked: boolean;
  syncStatus?: string;
  started: string[];
  runs: DriverRunOutcome[];
  logs: DriverLogRecord[];
}

export interface DriverOptions {
  cwd: string;
  config: PipelineConfig;
  multica: MulticaPort;
  store: StateStore;
  sync?: Pick<RemoteStateSync, "pullAndMerge" | "push"> | null;
  lockPath?: string;
  driverStatePath?: string;
  logPath?: string;
  onLog?: (record: DriverLogRecord) => void;
  now?: () => string;
  projectId?: string;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  lockIsProcessAlive?: (pid: number) => boolean;
  pid?: number;
  remoteOwner?: string | null;
  remotePath?: string;
  reviewerAgentId?: string | null;
  runner?: ProcessRunner;
  workflowResolver?: WorkflowContractResolver;
}

/**
 * Stable run id for an issue: `run-<identifier lowercased>` (e.g. MULT-220 ->
 * run-mult-220). Falls back to `run-issue-<issue uuid>` when no identifier is
 * available. Re-running discovery with the same issue yields the same id.
 */
export function driverRunId(issue: Pick<MulticaIssue, "id" | "identifier">): string {
  const identifier = issue.identifier?.trim();
  const base = identifier
    ? identifier
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
    : "";
  return assertRunId(base ? `run-${base}` : `run-issue-${issue.id.toLowerCase()}`);
}

function emptyDriverState(): DriverStateFile {
  return { failures: {} };
}

async function loadDriverState(filePath?: string): Promise<DriverStateFile> {
  if (!filePath) return emptyDriverState();
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as Partial<DriverStateFile>;
    return { failures: parsed.failures && typeof parsed.failures === "object" ? parsed.failures : {} };
  } catch {
    return emptyDriverState();
  }
}

async function saveDriverState(filePath: string | undefined, state: DriverStateFile): Promise<void> {
  if (!filePath) return;
  await mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp-${process.pid}`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(temp, filePath);
}

type RequiredEvidenceType = "implementation" | "review";

function stationRequiredEvidence(
  status: string,
  config: PipelineConfig,
  workflow?: ResolvedWorkflow,
): RequiredEvidenceType[] {
  const station = workflowLookupOf(workflow).stationForStatus(status);
  const raw = station ? station.evidence_required : config.gate.required_evidence;
  return raw.filter((item): item is RequiredEvidenceType => item === "implementation" || item === "review");
}

function summarizeNodeEvidence(raw: readonly unknown[]): {
  records: EvidenceRecord[];
  implementation?: { record: Extract<EvidenceRecord, { type: "implementation" }>; index: number };
  review?: { record: Extract<EvidenceRecord, { type: "review" }>; index: number };
  independentReview?: { record: Extract<EvidenceRecord, { type: "review" }>; index: number };
  gate?: Extract<EvidenceRecord, { type: "gate" }>;
} {
  const records: EvidenceRecord[] = [];
  for (const item of raw) {
    const parsed = evidenceRecordSchema.safeParse(item);
    if (parsed.success) records.push(parsed.data);
  }
  let implementation: { record: Extract<EvidenceRecord, { type: "implementation" }>; index: number } | undefined;
  let review: { record: Extract<EvidenceRecord, { type: "review" }>; index: number } | undefined;
  let gate: Extract<EvidenceRecord, { type: "gate" }> | undefined;
  const reviews: Array<{ record: Extract<EvidenceRecord, { type: "review" }>; index: number }> = [];
  records.forEach((record, index) => {
    if (record.type === "implementation") {
      implementation = { record, index };
    } else if (record.type === "review") {
      review = { record, index };
      reviews.push({ record, index });
    } else if (record.type === "gate") {
      gate = record;
    }
  });
  let independentReview: { record: Extract<EvidenceRecord, { type: "review" }>; index: number } | undefined;
  if (implementation) {
    const author = implementation.record.author;
    const implIndex = implementation.index;
    for (let index = reviews.length - 1; index >= 0; index -= 1) {
      const candidate = reviews[index]!;
      if (candidate.index <= implIndex) continue;
      if (candidate.record.reviewer === author || candidate.record.reviewer === candidate.record.author) continue;
      independentReview = candidate;
      break;
    }
  }
  return {
    records,
    ...(implementation ? { implementation } : {}),
    ...(review ? { review } : {}),
    ...(independentReview ? { independentReview } : {}),
    ...(gate ? { gate } : {}),
  };
}

function sameHashes(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function wakeupStr(record: WakeupRecord, snake: string, camel: string): string {
  const value = record[snake] ?? (record as Record<string, unknown>)[camel];
  return typeof value === "string" ? value : "";
}

function wakeupMatchesMember(record: WakeupRecord, memberId: string): boolean {
  const actorType = wakeupStr(record, "filter_actor_type", "filterActorType");
  const actorId = wakeupStr(record, "filter_actor_id", "filterActorId");
  if (actorType !== "member" || actorId !== memberId) return false;
  // A consumed/disabled continuous rule is still the gate's registered rule:
  // recreating one after each comment is exactly the MULT-240 wakeup storm.
  const events = record.event_types ?? (record as Record<string, unknown>).eventTypes;
  if (Array.isArray(events) && events.length > 0 && !events.includes("comment.created")) return false;
  if (wakeupStr(record, "filter_comment_marker", "filterCommentMarker") !== MANUAL_SIGNOFF_MARKER) {
    return false;
  }
  return wakeupStr(record, "mode", "mode") !== "once";
}

/** An older one-shot or unfiltered gate rule for the same member/target agent. */
function isLegacyManualGateWakeup(
  record: WakeupRecord,
  memberId: string,
  agentId: string | null,
): boolean {
  if (wakeupMatchesMember(record, memberId)) return false;
  const actorType = wakeupStr(record, "filter_actor_type", "filterActorType");
  const actorId = wakeupStr(record, "filter_actor_id", "filterActorId");
  if (actorType !== "member" || actorId !== memberId) return false;
  const events = record.event_types ?? (record as Record<string, unknown>).eventTypes;
  if (Array.isArray(events) && events.length > 0 && !events.includes("comment.created")) return false;
  const recordAgent = wakeupStr(record, "agent_id", "agentId");
  if (agentId && recordAgent && recordAgent !== agentId) return false;
  return true;
}

async function disableLegacyGateWakeups(
  deps: PipelineDeps,
  issueId: string,
  records: readonly WakeupRecord[],
  memberId: string,
  agentId: string | null,
): Promise<void> {
  if (typeof deps.multica.issueWakeupDisable !== "function") return;
  for (const record of records) {
    if (!record.id || !isLegacyManualGateWakeup(record, memberId, agentId)) continue;
    try {
      await deps.multica.issueWakeupDisable(issueId, record.id);
    } catch {
      // Best effort: the marker filter on the new rule still prevents ordinary
      // comments from waking the target; a leftover rule is disabled next tick.
    }
  }
}

async function ensureManualGateWakeup(
  deps: PipelineDeps,
  state: PipelineState,
  issueId: string,
  now: string,
): Promise<{ state: PipelineState; created: boolean }> {
  const issue = state.issues[issueId];
  const status = issue?.status ?? "";
  const lookup = workflowLookupOf(deps.workflow);
  if (!issue || !isManualGateWaitStatus(status, deps.workflow)) return { state, created: false };
  const station = lookup.stationForStatus(status);
  if (!station?.manual_gate || station.handler.type !== "member" || !station.handler.id) {
    return { state, created: false };
  }
  const memberId = station.handler.id;
  const wakeupKey = `${issueId}:${status}`;
  let listed: WakeupRecord[] | null = null;
  if (typeof deps.multica.issueWakeupList === "function") {
    try {
      listed = await deps.multica.issueWakeupList(issueId);
    } catch {
      listed = null;
    }
  }
  const wakeupAgentId = lookup.nextStationAgentForStatus(status);
  if (listed) {
    if (listed.some((record) => wakeupMatchesMember(record, memberId))) {
      if (state.wakeups[wakeupKey]) return { state, created: false };
      const nextState = pipelineStateSchemaWithWakeup(state, wakeupKey, issueId, status, now);
      await saveState(deps.store, deps.config, nextState, `pipeline: record manual gate wakeup ${issueId}`);
      return { state: nextState, created: false };
    }
  } else if (state.wakeups[wakeupKey]) {
    return { state, created: false };
  }
  await deps.multica.issueWakeupCreate(issueId, {
    event: ["comment.created"],
    filterActorType: "member",
    filterActorId: memberId,
    filterCommentMarker: MANUAL_SIGNOFF_MARKER,
    ...(wakeupAgentId ? { agentId: wakeupAgentId } : {}),
    mode: "continuous",
    instruction: manualGateWakeupInstruction(station.instructions),
  });
  if (listed) {
    await disableLegacyGateWakeups(deps, issueId, listed, memberId, wakeupAgentId ?? null);
  }
  const nextState = pipelineStateSchemaWithWakeup(state, wakeupKey, issueId, status, now);
  await saveState(deps.store, deps.config, nextState, `pipeline: ensure manual gate wakeup ${issueId}`);
  return { state: nextState, created: true };
}

function pipelineStateSchemaWithWakeup(
  state: PipelineState,
  wakeupKey: string,
  issueId: string,
  status: string,
  now: string,
): PipelineState {
  return {
    ...state,
    updated_at: now,
    wakeups: {
      ...state.wakeups,
      [wakeupKey]: { at: now, issue_id: issueId, status_key: status },
    },
  };
}

async function gateReadyNodes(
  deps: PipelineDeps,
  state: PipelineState,
  now: string,
  emit: (record: DriverLogInput) => void,
): Promise<void> {
  const nodes = Object.values(state.nodes).sort((left, right) =>
    (left.identifier ?? left.node_id).localeCompare(right.identifier ?? right.node_id),
  );
  for (const node of nodes) {
    const issue = state.issues[node.issue_id];
    // A fix issue is rework for its lineage root's current station; gate its
    // evidence against that station even while the fix issue itself is still todo.
    const owner = node.kind === "fix" ? lineageRoot(state, node) : node;
    const ownerIssue = state.issues[owner.issue_id] ?? issue;
    const status = ownerIssue?.status ?? "";
    const station = workflowLookupOf(deps.workflow).stationForStatus(status);
    if (!station) continue;
    const required = stationRequiredEvidence(status, deps.config, deps.workflow);
    if (required.length === 0) continue;
    const evidence = await readNodeEvidence(deps.store, deps.config, state.run, node.node_id);
    if (evidence.raw.length === 0) continue;
    const summary = summarizeNodeEvidence(evidence.raw);
    if (required.includes("implementation") && !summary.implementation) continue;
    if (required.includes("review") && !summary.independentReview) continue;
    const currentHashes: string[] = [];
    if (summary.implementation) currentHashes.push(summary.implementation.record.hash);
    if (summary.review) currentHashes.push(summary.review.record.hash);
    if (summary.gate && sameHashes(summary.gate.evidence_hashes, currentHashes)) continue;
    const rules: Partial<Record<GateRuleId, boolean>> = {
      ...deps.config.gate.rules,
      ...(required.includes("review") ? {} : { independent_review: false }),
    };
    const result = await gateNode(deps, {
      node: node.node_id,
      runId: state.run,
      timestamp: now,
      requiredEvidence: required,
      rules,
    });
    emit({
      run: state.run,
      action: "gate",
      result: result.passed ? "pass" : "fail",
      exit_code: 0,
      issue: node.identifier ?? node.node_id,
      node: node.node_id,
      seq: result.seq,
    });
  }
}

async function ensureStationAgent(
  deps: PipelineDeps,
  state: PipelineState,
  issueId: string,
  now: string,
  emit: (record: DriverLogInput) => void,
): Promise<{ state: PipelineState; changed: boolean; actions: number }> {
  const issue = state.issues[issueId];
  if (!issue) return { state, changed: false, actions: 0 };
  const station = workflowLookupOf(deps.workflow).stationForStatus(issue.status);
  if (!station || station.handler.type !== "agent" || !station.handler.id) {
    return { state, changed: false, actions: 0 };
  }
  const agentId = station.handler.id;
  const dispatchKey = `station:${issue.id}:${issue.status}`;
  if (state.dispatch[dispatchKey]) return { state, changed: false, actions: 0 };
  const key = `pipeline:${state.run}:${issue.id}:dispatch:${issue.status}`;
  await deps.multica.issueAssign(issue.id, agentId, { noStart: false });
  const required = stationRequiredEvidence(issue.status, deps.config, deps.workflow);
  const comment = [
    "## 流水线派发 / Pipeline dispatch",
    `- Node: ${issue.identifier ?? issue.id}`,
    `- Station: ${issue.status} (${station.station})`,
    `- Agent: ${agentId}`,
    `- 必需证据: ${required.length > 0 ? required.join(", ") : "无"}`,
    `- 证据必须提交并推送到 \`pipeline/state\` 分支：\`${deps.config.evidence_dir}/${state.run}/${issue.id}/<seq>.json\`（只追加，带 prev_hash/hash 哈希链；prev_hash 取上一条证据 hash，首条为 64 个 0）`,
    "- 仅写在 Issue 评论、附件或本地工作树不算完成；控制循环只读取 pipeline/state 分支证据，未写入证据不会推进状态。",
    "- 写入后在 Issue 评论中贴出证据路径与 hash。",
    "### 工位要求",
    station.instructions,
  ].join("\n");
  await deps.multica.issueCommentAdd(issue.id, comment, { idempotencyKey: key });
  const nextState: PipelineState = {
    ...state,
    updated_at: now,
    issues: {
      ...state.issues,
      [issue.id]: { ...issue, assignee_id: agentId, assignee_type: "agent" },
    },
    dispatch: {
      ...state.dispatch,
      [dispatchKey]: {
        issue_id: issue.id,
        agent_id: agentId,
        at: now,
        idempotency_key: key,
      },
    },
  };
  await saveState(
    deps.store,
    deps.config,
    nextState,
    `pipeline: dispatch ${issue.identifier ?? issue.id} to ${issue.status}`,
  );
  emit({
    run: state.run,
    action: "dispatch",
    result: "assigned",
    exit_code: 0,
    issue: issue.identifier ?? issue.id,
    node: issue.id,
    detail: `station ${issue.status} -> agent ${agentId}`,
  });
  return { state: nextState, changed: true, actions: 1 };
}

async function ensureIndependentReview(
  deps: PipelineDeps,
  state: PipelineState,
  issueId: string,
  now: string,
  reviewerAgentId: string | null | undefined,
  emit: (record: DriverLogInput) => void,
): Promise<{ state: PipelineState; changed: boolean; pending: boolean; requested: boolean }> {
  const issue = state.issues[issueId];
  if (!issue) return { state, changed: false, pending: false, requested: false };
  const nodeId =
    Object.values(state.nodes).find((node) => node.issue_id === issueId)?.node_id ?? issueId;
  const evidence = await readNodeEvidence(deps.store, deps.config, state.run, nodeId);
  if (evidence.raw.length === 0) return { state, changed: false, pending: false, requested: false };
  const summary = summarizeNodeEvidence(evidence.raw);
  if (!summary.implementation) return { state, changed: false, pending: false, requested: false };
  const implementation = summary.implementation.record;
  const gated = summary.gate ? summary.gate.evidence_hashes.includes(implementation.hash) : false;
  if (gated) return { state, changed: false, pending: false, requested: false };
  if (summary.independentReview) return { state, changed: false, pending: false, requested: false };
  const dispatchKey = `review:${nodeId}:${implementation.hash}`;
  if (state.dispatch[dispatchKey]) return { state, changed: false, pending: true, requested: false };
  const reviewerId = reviewerAgentId?.trim();
  if (!reviewerId) return { state, changed: false, pending: true, requested: false };
  const key = `pipeline:${state.run}:${nodeId}:review:${implementation.hash}`;
  const prevHash = summary.records.at(-1)?.hash ?? "0".repeat(64);
  const station = workflowLookupOf(deps.workflow).stationForStatus(issue.status);
  const comment = [
    "## 独立评审派发 / Independent review dispatch",
    `- Node: ${issue.identifier ?? issue.id} (${nodeId})`,
    `- Station: ${issue.status}${station ? ` (${station.station})` : ""}`,
    `- Implementation author: ${implementation.author}`,
    `- Implementation hash: ${implementation.hash}`,
    "- 请以独立评审 Agent 身份评审上述实现，并仅向 `pipeline/state` 分支追加一条 `review` 证据：",
    `  - 路径：\`${deps.config.evidence_dir}/${state.run}/${nodeId}/${evidence.nextSeq}.json\``,
    `  - 字段：\`type: "review"\`、\`node_id: "${nodeId}"\`、\`reviewer: "<评审人名称>"\`、\`author: "${implementation.author}"\`、\`verdict: "approve" | "reject"\`、\`findings: [...]\`、\`prev_hash: "${prevHash}"\`，以及 \`hash\`（不含该字段的 canonical JSON sha256）；参考 \`packages/custom-omac/server/pipeline/fixtures/review.json\` 与 \`evidence-chain.ts\`。`,
    "- 不要修改 issue 状态与 Assignee，不要改写或删除既有证据；证据必须实际提交并推送到 `pipeline/state` 分支，仅写在 Issue 评论或本地不算完成；完成后在 Issue 评论中给出评审结论、证据路径与 hash。",
  ].join("\n");
  await deps.multica.issueAssign(issue.id, reviewerId, { noStart: false });
  await deps.multica.issueCommentAdd(issue.id, comment, { idempotencyKey: key });
  const nextState: PipelineState = {
    ...state,
    updated_at: now,
    issues: {
      ...state.issues,
      [issue.id]: { ...issue, assignee_id: reviewerId, assignee_type: "agent" },
    },
    dispatch: {
      ...state.dispatch,
      [dispatchKey]: {
        issue_id: issue.id,
        agent_id: reviewerId,
        at: now,
        idempotency_key: key,
      },
    },
  };
  await saveState(
    deps.store,
    deps.config,
    nextState,
    `pipeline: review dispatch ${issue.identifier ?? issue.id}`,
  );
  emit({
    run: state.run,
    action: "review_dispatch",
    result: "assigned",
    exit_code: 0,
    issue: issue.identifier ?? issue.id,
    node: nodeId,
    detail: `independent reviewer ${reviewerId} for implementation ${implementation.hash.slice(0, 12)}`,
  });
  return { state: nextState, changed: true, pending: false, requested: true };
}

async function processRun(
  deps: PipelineDeps,
  rootIssue: MulticaIssue,
  runId: string,
  now: string,
  emit: (record: DriverLogInput) => void,
  reviewerAgentId: string | null | undefined,
): Promise<DriverRunOutcome> {
  const synced = await syncState(deps, rootIssue.id, runId);
  let state = synced.state;
  let issue = state.issues[rootIssue.id] ?? rootIssue;
  if (isManualGateWaitStatus(issue.status, deps.workflow)) {
    const ensured = await ensureManualGateWakeup(deps, state, rootIssue.id, now);
    state = ensured.state;
    emit({
      run: runId,
      action: "manual_gate",
      result: ensured.created ? "wakeup_created" : "waiting",
      exit_code: 0,
      issue: issue.identifier ?? issue.id,
    });
    return { runId, exitCode: 0, changed: ensured.created, actions: 0, skipped: issue.status };
  }
  if (SKIPPED_ISSUE_STATUSES.has(issue.status)) {
    return { runId, exitCode: 0, changed: false, actions: 0, skipped: issue.status };
  }

  let changed = false;
  let actions = 0;

  // The todo station has no handler: entering the workflow moves the issue to its next station.
  if (issue.status === "todo") {
    const nextStatus = workflowLookupOf(deps.workflow).stationForStatus("todo")?.next_status_key;
    if (nextStatus) {
      await deps.multica.issueStatus(rootIssue.id, nextStatus, { noStart: false });
      emit({
        run: runId,
        action: "advance",
        result: "changed",
        exit_code: 0,
        issue: issue.identifier ?? issue.id,
        detail: `status: todo -> ${nextStatus}`,
      });
      changed = true;
      actions += 1;
      const resynced = await syncState(deps, rootIssue.id, runId);
      state = resynced.state;
      issue = state.issues[rootIssue.id] ?? issue;
      if (isManualGateWaitStatus(issue.status, deps.workflow) || SKIPPED_ISSUE_STATUSES.has(issue.status)) {
        return { runId, exitCode: 0, changed, actions, skipped: issue.status };
      }
    }
  }

  const required = stationRequiredEvidence(issue.status, deps.config, deps.workflow);
  const nodeId =
    Object.values(state.nodes).find((node) => node.issue_id === rootIssue.id)?.node_id ?? rootIssue.id;
  const evidenceBefore = await readNodeEvidence(deps.store, deps.config, state.run, nodeId);
  const summaryBefore = summarizeNodeEvidence(evidenceBefore.raw);
  const implementationIsNew = Boolean(
    summaryBefore.implementation &&
      !(summaryBefore.gate?.evidence_hashes.includes(summaryBefore.implementation.record.hash) ?? false),
  );

  if (required.includes("review")) {
    const review = await ensureIndependentReview(deps, state, rootIssue.id, now, reviewerAgentId, emit);
    state = review.state;
    if (review.changed) {
      changed = true;
      actions += 1;
      return { runId, exitCode: 0, changed, actions };
    }
    if (review.pending) {
      return { runId, exitCode: 0, changed, actions, skipped: "review_pending" };
    }
  }

  if (!implementationIsNew) {
    const dispatched = await ensureStationAgent(deps, state, rootIssue.id, now, emit);
    state = dispatched.state;
    if (dispatched.changed) {
      changed = true;
      actions += dispatched.actions;
    }
  }

  await gateReadyNodes(deps, state, now, emit);
  const advanced = await advanceState(deps, { rootIssue: rootIssue.id, runId, stationChain: true });
  const actionSummary = advanced.actions
    .filter((action) => action.type !== "already_handled")
    .map((action) => `${action.type}${action.detail ? `:${action.detail}` : ""}`)
    .join("; ")
    .slice(0, 500);
  if (advanced.changed || actionSummary || advanced.exitCode !== 0) {
    emit({
      run: runId,
      action: "advance",
      result: advanced.exitCode === 20 ? "escalated" : advanced.changed ? "changed" : "noop",
      exit_code: advanced.exitCode,
      ...(actionSummary ? { detail: actionSummary } : {}),
    });
  }
  changed = changed || advanced.changed;
  actions += advanced.actions.length;

  const latest = await loadStateByRun(deps.store, deps.config, runId);
  const latestIssue = latest?.issues[rootIssue.id];
  if (latest && latestIssue && isManualGateWaitStatus(latestIssue.status, deps.workflow)) {
    const ensured = await ensureManualGateWakeup(deps, latest, rootIssue.id, now);
    if (ensured.created) {
      emit({
        run: runId,
        action: "manual_gate",
        result: "wakeup_created",
        exit_code: 0,
        issue: latestIssue.identifier ?? latestIssue.id,
      });
      changed = true;
      actions += 1;
    }
  }
  return {
    runId,
    exitCode: advanced.exitCode,
    changed,
    actions,
  };
}

export async function runDriverTick(options: DriverOptions): Promise<DriverTickResult> {
  const now = options.now ?? (() => new Date().toISOString());
  const projectId = options.projectId ?? LINEAR_PROJECT_ID;
  const baseBackoff = options.baseBackoffMs ?? DEFAULT_BACKOFF_MS;
  const maxBackoff = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const logs: DriverLogRecord[] = [];

  const emit = (record: DriverLogInput): void => {
    const entry: DriverLogRecord = { time: now(), ...record };
    logs.push(entry);
    if (options.logPath) {
      try {
        appendFileSync(options.logPath, `${JSON.stringify(entry)}\n`, "utf8");
      } catch {
        // log file failures must not break the control loop
      }
    }
    options.onLog?.(entry);
  };

  const tickLocked = async (): Promise<DriverTickResult> => {
    const sync = options.sync ?? null;
    if (sync) {
      try {
        const pull = await sync.pullAndMerge();
        if (pull.status !== "up_to_date") {
          emit({
            run: null,
            action: "state_sync",
            result: pull.status,
            exit_code: 0,
            ...(pull.detail ? { detail: pull.detail } : {}),
          });
        }
        if (pull.status === "conflict") {
          emit({
            run: null,
            action: "tick",
            result: "aborted_conflict",
            exit_code: 0,
            detail: pull.detail ?? "remote state conflict; remote version kept",
          });
          return { exitCode: 0, locked: false, syncStatus: pull.status, started: [], runs: [], logs };
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        emit({ run: null, action: "state_sync", result: "error", exit_code: 1, detail: detail.slice(0, 500) });
        return { exitCode: 1, locked: false, syncStatus: "error", started: [], runs: [], logs };
      }
    }

    const baseDeps = createPipelineDeps({
      cwd: options.cwd,
      config: options.config,
      multica: options.multica,
      store: options.store,
      now,
    });

    const workflowSource = await options.store.readText(options.config.workflow_file);
    let workflow: ResolvedWorkflow | undefined;
    if (workflowSource !== null) {
      const resolver = options.workflowResolver ?? sharedWorkflowResolver;
      const resolved = resolver.resolveSource({
        source: workflowSource,
        revision: sha256Hex(workflowSource),
        projectId,
      });
      if (!resolved.ok) {
        emit({
          run: null,
          action: "workflow",
          result: "invalid",
          exit_code: 1,
          detail: resolved.errors.join("; ").slice(0, 500),
        });
        return { exitCode: 1, locked: false, started: [], runs: [], logs };
      }
      workflow = resolved.workflow;
    }
    const deps: PipelineDeps = workflow ? { ...baseDeps, workflow } : baseDeps;

    let listed: MulticaIssue[];
    try {
      listed = await options.multica.issueList({ project: projectId });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      emit({ run: null, action: "discover", result: "error", exit_code: 1, detail: detail.slice(0, 500) });
      return { exitCode: 1, locked: false, started: [], runs: [], logs };
    }
    const projectIssues = listed.filter((issue) => issue.project_id === projectId);
    const issueById = new Map(projectIssues.map((issue) => [issue.id, issue]));

    let index = await loadRunIndex(options.store);
    if (!index) index = await ensureRunsLayout(options.store, options.config, now());
    const knownRoots = new Set(
      (index?.runs ?? []).map((entry) => entry.root_issue).filter((id): id is string => Boolean(id)),
    );

    const started: string[] = [];
    for (const issue of projectIssues) {
      if (issue.parent_issue_id) continue;
      if (issue.status !== "todo") continue;
      if (knownRoots.has(issue.id)) continue;
      const runId = driverRunId(issue);
      const existing = await loadStateByRun(options.store, options.config, runId);
      if (existing && existing.root_issue !== issue.id) {
        emit({
          run: runId,
          action: "start",
          result: "skipped_collision",
          exit_code: 1,
          issue: issue.identifier ?? issue.id,
        });
        continue;
      }
      try {
        const result = await startRun(deps, {
          runId,
          rootIssue: issue.id,
          ...(issue.title ? { title: issue.title } : {}),
        });
        if (result.created) {
          started.push(runId);
          knownRoots.add(issue.id);
          emit({
            run: runId,
            action: "start",
            result: "created",
            exit_code: 0,
            issue: issue.identifier ?? issue.id,
          });
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        emit({
          run: runId,
          action: "start",
          result: "error",
          exit_code: 1,
          issue: issue.identifier ?? issue.id,
          detail: detail.slice(0, 500),
        });
      }
    }

    index = await loadRunIndex(options.store);
    const driverState = await loadDriverState(options.driverStatePath);
    let driverStateDirty = false;
    const runs: DriverRunOutcome[] = [];
    const currentNow = now();

    for (const entry of index?.runs ?? []) {
      if (isExcludedDevRun(entry.id)) continue;
      if (TERMINAL_RUN_STATUSES.has(entry.status)) continue;
      const rootIssue = entry.root_issue ? issueById.get(entry.root_issue) : undefined;
      if (!rootIssue) continue;
      const failure = driverState.failures[entry.id];
      if (failure && failure.next_at > currentNow) continue;
      try {
        const outcome = await processRun(
          deps,
          rootIssue,
          entry.id,
          currentNow,
          emit,
          options.reviewerAgentId ?? DEFAULT_INDEPENDENT_REVIEWER_AGENT_ID,
        );
        runs.push(outcome);
        if (failure) {
          delete driverState.failures[entry.id];
          driverStateDirty = true;
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const count = (failure?.count ?? 0) + 1;
        const delay = Math.min(baseBackoff * 2 ** (count - 1), maxBackoff);
        const nextAt = new Date(new Date(currentNow).getTime() + delay).toISOString();
        driverState.failures[entry.id] = {
          count,
          last_error: detail.slice(0, 500),
          last_at: currentNow,
          next_at: nextAt,
        };
        driverStateDirty = true;
        emit({
          run: entry.id,
          action: "error",
          result: "failed",
          exit_code: 1,
          detail: detail.slice(0, 500),
          next_attempt_at: nextAt,
        });
        runs.push({ runId: entry.id, exitCode: 1, changed: false, actions: 0, error: detail.slice(0, 500) });
      }
    }
    if (driverStateDirty) await saveDriverState(options.driverStatePath, driverState);

    if (sync) {
      try {
        const pushed = await sync.push();
        if (pushed.status !== "up_to_date") {
          emit({
            run: null,
            action: "state_sync",
            result: pushed.status,
            exit_code: pushed.status === "rejected" ? 1 : 0,
            ...(pushed.detail ? { detail: pushed.detail } : {}),
          });
        }
        if (pushed.status === "pushed" && options.remoteOwner && options.remotePath) {
          const getuid = (process as NodeJS.Process & { getuid?: () => number }).getuid;
          if (typeof getuid === "function" && getuid() === 0) {
            const runner = options.runner ?? spawnRunner;
            const chown = await runner("chown", ["-R", options.remoteOwner, options.remotePath]);
            if (chown.exitCode !== 0) {
              emit({
                run: null,
                action: "state_sync",
                result: "chown_failed",
                exit_code: 1,
                detail: chown.stderr.trim().slice(0, 300),
              });
            }
          }
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        emit({ run: null, action: "state_sync", result: "push_error", exit_code: 1, detail: detail.slice(0, 500) });
      }
    }

    const failed = logs.some((record) => record.exit_code === 1);
    emit({
      run: null,
      action: "tick",
      result: failed ? "error" : "ok",
      exit_code: failed ? 1 : 0,
      started: started.length,
      processed: runs.length,
      changed: runs.filter((run) => run.changed).length,
    });
    return { exitCode: failed ? 1 : 0, locked: false, started, runs, logs };
  };

  if (!options.lockPath) return tickLocked();
  const lock = await acquireFileLock(options.lockPath, {
    ...(options.pid !== undefined ? { pid: options.pid } : {}),
    ...(options.lockIsProcessAlive ? { isProcessAlive: options.lockIsProcessAlive } : {}),
    now: () => new Date(now()),
  });
  if (!lock) {
    emit({ run: null, action: "tick", result: "locked", exit_code: 0 });
    return { exitCode: 0, locked: true, started: [], runs: [], logs };
  }
  try {
    const result = await tickLocked();
    return { ...result, logs };
  } finally {
    await lock.release();
  }
}

export const DRIVER_USAGE = `Usage: tsx packages/custom-omac/server/pipeline/driver.ts [options]

Runs one FlowPilot control-loop tick: pull/merge console state -> discover
issues in the linear workflow project -> start runs -> sync/gate/advance ->
push state back to the console state repository.

Options:
  --repo <dir>            Local clone of pipeline/state (default $FLOWPILOT_STATE_REPO or /data/ps_harness/flowpilot-driver/state-repo)
  --remote <dir>          Console state repository (default $FLOWPILOT_REMOTE_STATE_REPO or /data/ps_harness/ps-harness-platform/.pipeline-state)
  --config <path>         Pipeline config yaml (default $FLOWPILOT_CONFIG or <remote>/.pipeline/config.yaml)
  --lock <path>           Lock file (default $FLOWPILOT_LOCK or /data/ps_harness/flowpilot-driver/driver.lock)
  --state <path>          Backoff state file (default $FLOWPILOT_DRIVER_STATE or /data/ps_harness/flowpilot-driver/driver-state.json)
  --log <path>            JSONL log file (default $FLOWPILOT_LOG or /data/ps_harness/flowpilot-driver/driver.log)
  --workspace-id <id>     Multica workspace id (default $MULTICA_WORKSPACE_ID or ${DEFAULT_WORKSPACE_ID})
  --multica-bin <path>    multica executable (default $MULTICA_CLI_PATH or multica)
  --project <id>          Project id to drive (default $FLOWPILOT_PROJECT_ID or ${LINEAR_PROJECT_ID})
  --remote-owner <uid:gid> Owner applied to remote state repo after push (default $FLOWPILOT_STATE_OWNER or 1001:1001)
  --reviewer-agent <id>   Independent review agent for review-required stations (default $FLOWPILOT_REVIEWER_AGENT_ID or ${DEFAULT_INDEPENDENT_REVIEWER_AGENT_ID})
  --help                  Show this help
`;

function parseDriverArgs(argv: readonly string[]): { flags: Record<string, string>; help: boolean } {
  const flags: Record<string, string> = {};
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--help" || token === "-h") {
      help = true;
      continue;
    }
    if (!token.startsWith("--")) continue;
    const name = token.slice(2);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`Missing value for --${name}`);
    flags[name] = value;
    index += 1;
  }
  return { flags, help };
}

export async function runDriverMain(argv: readonly string[]): Promise<number> {
  const { flags, help } = parseDriverArgs(argv);
  if (help) {
    process.stdout.write(DRIVER_USAGE);
    return 0;
  }
  const env = process.env;
  const repoDir = flags.repo ?? env.FLOWPILOT_STATE_REPO ?? "/data/ps_harness/flowpilot-driver/state-repo";
  const remotePath =
    flags.remote ??
    env.FLOWPILOT_REMOTE_STATE_REPO ??
    "/data/ps_harness/ps-harness-platform/.pipeline-state";
  const configPath =
    flags.config ?? env.FLOWPILOT_CONFIG ?? path.join(remotePath, ".pipeline", "config.yaml");
  const lockPath = flags.lock ?? env.FLOWPILOT_LOCK ?? "/data/ps_harness/flowpilot-driver/driver.lock";
  const driverStatePath =
    flags.state ??
    env.FLOWPILOT_DRIVER_STATE ??
    "/data/ps_harness/flowpilot-driver/driver-state.json";
  const logPath = flags.log ?? env.FLOWPILOT_LOG ?? "/data/ps_harness/flowpilot-driver/driver.log";
  const workspaceId = flags["workspace-id"] ?? env.MULTICA_WORKSPACE_ID ?? DEFAULT_WORKSPACE_ID;
  const multicaBin = flags["multica-bin"] ?? env.MULTICA_CLI_PATH ?? "multica";
  const projectId = flags.project ?? env.FLOWPILOT_PROJECT_ID ?? LINEAR_PROJECT_ID;
  const remoteOwner =
    flags["remote-owner"] ?? env.FLOWPILOT_STATE_OWNER ?? "1001:1001";
  const reviewerAgentId =
    flags["reviewer-agent"] ??
    env.FLOWPILOT_REVIEWER_AGENT_ID ??
    DEFAULT_INDEPENDENT_REVIEWER_AGENT_ID;

  const rawConfig = parseConfigYaml(await readFile(configPath, "utf8"));
  const {
    root_issue: _rootIssue,
    run_id: _runId,
    ...restConfig
  } = rawConfig;
  const config: PipelineConfig = pipelineConfigSchema.parse({
    ...restConfig,
    project: LINEAR_PROJECT_NAME,
    workflow: LINEAR_WORKFLOW_NAME,
    workspace_id: workspaceId,
    multica_bin: multicaBin,
  });

  mkdirSync(path.dirname(lockPath), { recursive: true });
  mkdirSync(path.dirname(driverStatePath), { recursive: true });
  mkdirSync(path.dirname(logPath), { recursive: true });
  await mkdir(repoDir, { recursive: true });

  const { MulticaCli } = await import("./multica-cli.ts");
  const { GitStateBranch } = await import("./state-branch.ts");
  const multica = new MulticaCli({ bin: multicaBin, workspaceId, cwd: repoDir, timeoutMs: 30_000 });
  const store = new GitStateBranch({ cwd: repoDir, branch: config.state_branch });
  const sync = new RemoteStateSync({ repoDir, remotePath, branch: config.state_branch });
  const result = await runDriverTick({
    cwd: repoDir,
    config,
    multica,
    store,
    sync,
    lockPath,
    driverStatePath,
    logPath,
    projectId,
    remoteOwner,
    remotePath,
    reviewerAgentId,
    onLog: (record) => {
      process.stdout.write(`${JSON.stringify(record)}\n`);
    },
  });
  return result.exitCode;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
const self = fileURLToPath(import.meta.url);
if (entry === self) {
  try {
    process.exitCode = await runDriverMain(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
