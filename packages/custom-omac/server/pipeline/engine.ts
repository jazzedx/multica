import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  defaultConfig,
  parseConfigYaml,
  serializeConfigYaml,
  type PipelineConfig,
} from "./config.ts";
import {
  appendToChain,
  verifyEvidenceChain,
} from "./evidence-chain.ts";
import { runGate, type CiConclusion, type GateResult } from "./gate.ts";
import type { MulticaIssue, MulticaPort } from "./multica-cli.ts";
import {
  evidenceRecordSchema,
  evidencePayloadSchema,
  exportJsonSchemas,
  type EvidencePayload,
  type GateEvidence,
  type GateRecord,
} from "./schemas.ts";
import { GitStateBranch, type StateStore, type WriteResult } from "./state-branch.ts";
import { nextStatusFor, stationForStatus, workflowMappingYaml } from "./workflow.ts";

export class PipelineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PipelineError";
  }
}

export const nodeStatusSchema = z.enum([
  "pending",
  "ready",
  "dispatched",
  "passed",
  "failed",
  "escalated",
  "blocked",
  "cancelled",
]);

export const pipelineIssueStateSchema = z.object({
  id: z.string().min(1),
  identifier: z.string().optional(),
  title: z.string().default(""),
  status: z.string().default(""),
  status_category: z.string().optional(),
  assignee_id: z.string().nullable().optional(),
  assignee_type: z.string().nullable().optional(),
  parent_issue_id: z.string().nullable().optional(),
  blocked_by: z.array(z.string()).default([]),
  revision: z.number().optional(),
  updated_at: z.string().optional(),
});
export type PipelineIssueState = z.infer<typeof pipelineIssueStateSchema>;

export const pipelineNodeSchema = z.object({
  node_id: z.string().min(1),
  issue_id: z.string().min(1),
  identifier: z.string().optional(),
  title: z.string().default(""),
  deps: z.array(z.string()).default([]),
  status: nodeStatusSchema.default("pending"),
  retries: z.number().int().nonnegative().default(0),
  evidence_seq: z.number().int().nonnegative().default(0),
  last_gate_hash: z.string().nullable().default(null),
  last_gate_verdict: z.enum(["pass", "fail"]).nullable().default(null),
  handled_gate_hash: z.string().nullable().default(null),
  dispatched_at: z.string().nullable().default(null),
  updated_at: z.string().nullable().default(null),
});
export type PipelineNode = z.infer<typeof pipelineNodeSchema>;

export const driftEntrySchema = z.object({
  at: z.string(),
  issue_id: z.string(),
  field: z.string(),
  before: z.unknown(),
  after: z.unknown(),
});
export type DriftEntry = z.infer<typeof driftEntrySchema>;

export const dispatchRecordSchema = z.object({
  issue_id: z.string().min(1),
  agent_id: z.string().nullable().default(null),
  at: z.string(),
  idempotency_key: z.string().min(1),
});
export type DispatchRecord = z.infer<typeof dispatchRecordSchema>;

export const pipelineStateSchema = z.object({
  version: z.literal(1).default(1),
  run: z.string().min(1),
  root_issue: z.string().nullable().default(null),
  project: z.string().default(""),
  workflow: z.string().default(""),
  created_at: z.string(),
  updated_at: z.string(),
  last_sync_at: z.string().nullable().default(null),
  issues: z.record(z.string(), pipelineIssueStateSchema).default({}),
  drift: z.array(driftEntrySchema).default([]),
  nodes: z.record(z.string(), pipelineNodeSchema).default({}),
  dispatch: z.record(z.string(), dispatchRecordSchema).default({}),
  wakeups: z.record(z.string(), z.object({ at: z.string(), issue_id: z.string(), status_key: z.string() })).default({}),
  escalations: z.array(z.object({ node_id: z.string(), reason: z.string(), at: z.string() })).default([]),
});
export type PipelineState = z.infer<typeof pipelineStateSchema>;

export interface PipelineDeps {
  store: StateStore;
  multica: MulticaPort;
  config: PipelineConfig;
  cwd?: string;
  now?: () => string;
}

function defaultNow(): string {
  return new Date().toISOString();
}

function issueStateFromIssue(issue: MulticaIssue): PipelineIssueState {
  return {
    id: issue.id,
    ...(issue.identifier ? { identifier: issue.identifier } : {}),
    title: issue.title ?? "",
    status: issue.status,
    ...(issue.status_category ? { status_category: issue.status_category } : {}),
    ...(issue.assignee_id !== undefined ? { assignee_id: issue.assignee_id } : {}),
    ...(issue.assignee_type !== undefined ? { assignee_type: issue.assignee_type } : {}),
    ...(issue.parent_issue_id !== undefined ? { parent_issue_id: issue.parent_issue_id } : {}),
    blocked_by: [...issue.blocked_by],
    ...(issue.revision !== undefined ? { revision: issue.revision } : {}),
    ...(issue.updated_at ? { updated_at: issue.updated_at } : {}),
  };
}

const DRIFT_FIELDS = [
  "title",
  "status",
  "status_category",
  "assignee_id",
  "assignee_type",
  "parent_issue_id",
  "blocked_by",
] as const;

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export function emptyState(config: PipelineConfig, rootIssueId: string | null, now: string): PipelineState {
  const run = config.run_id ?? `run-${rootIssueId ?? "local"}`;
  return pipelineStateSchema.parse({
    version: 1,
    run,
    root_issue: rootIssueId,
    project: config.project,
    workflow: config.workflow,
    created_at: now,
    updated_at: now,
    last_sync_at: null,
    issues: {},
    drift: [],
    nodes: {},
    dispatch: {},
    wakeups: {},
    escalations: [],
  });
}

export async function loadState(store: StateStore, config: PipelineConfig): Promise<PipelineState | null> {
  const text = await store.readText(config.state_file);
  if (text === null) return null;
  return pipelineStateSchema.parse(JSON.parse(text));
}

export async function saveState(
  store: StateStore,
  config: PipelineConfig,
  state: PipelineState,
  message: string,
): Promise<WriteResult> {
  return store.writeFiles(
    [{ path: config.state_file, content: `${JSON.stringify(state, null, 2)}\n` }],
    message,
  );
}

export function resolveRootIssue(config: PipelineConfig, explicit?: string): string {
  const root = explicit?.trim() || config.root_issue?.trim();
  if (!root) {
    throw new PipelineError("Root issue is required: set root_issue in .pipeline/config.yaml or pass --issue");
  }
  return root;
}

function resolveNode(state: PipelineState, nodeArg: string): PipelineNode | undefined {
  const direct = state.nodes[nodeArg];
  if (direct) return direct;
  return Object.values(state.nodes).find(
    (node) => node.issue_id === nodeArg || node.identifier === nodeArg,
  );
}

function normalizeDeps(blockedBy: readonly string[], selfId: string): string[] {
  return [...new Set(blockedBy.filter((dep) => dep && dep !== selfId))].sort();
}

function nextNodeStatus(
  issue: MulticaIssue,
  existing: PipelineNode | undefined,
): PipelineNode["status"] {
  if (issue.status === "done") return "passed";
  if (issue.status === "cancelled") return "cancelled";
  if (issue.status === "blocked") return "blocked";
  if (
    existing &&
    (existing.status === "passed" ||
      existing.status === "cancelled" ||
      existing.status === "dispatched" ||
      existing.status === "failed" ||
      existing.status === "escalated")
  ) {
    return existing.status;
  }
  return "pending";
}

export interface SyncResult {
  state: PipelineState;
  changed: boolean;
  drift: DriftEntry[];
}

/**
 * Aligns local state with `multica issue get/children/list` facts and records
 * drift. A second sync with unchanged facts performs no write.
 */
export async function syncState(deps: PipelineDeps, rootIssueArg?: string): Promise<SyncResult> {
  const now = (deps.now ?? defaultNow)();
  const { store, multica, config } = deps;
  const rootIssueId = resolveRootIssue(config, rootIssueArg);
  const root = await multica.issueGet(rootIssueId);
  const children = await multica.issueChildren(root.id);
  const facts: MulticaIssue[] = [root, ...children];
  const existing = await loadState(store, config);
  const state = existing ?? emptyState(config, root.id, now);

  const newDrift: DriftEntry[] = [];
  let changed = existing === null;
  const nextIssues: Record<string, PipelineIssueState> = { ...state.issues };
  const factIds = new Set<string>();

  for (const issue of facts) {
    factIds.add(issue.id);
    const next = issueStateFromIssue(issue);
    const prev = state.issues[issue.id];
    if (!prev) {
      newDrift.push({ at: now, issue_id: issue.id, field: "created", before: null, after: next.status });
      changed = true;
      nextIssues[issue.id] = next;
      continue;
    }
    let issueChanged = false;
    for (const field of DRIFT_FIELDS) {
      if (!sameValue(prev[field], next[field])) {
        newDrift.push({
          at: now,
          issue_id: issue.id,
          field,
          before: prev[field] ?? null,
          after: next[field] ?? null,
        });
        issueChanged = true;
      }
    }
    if (issueChanged) {
      changed = true;
      nextIssues[issue.id] = next;
    }
  }

  for (const id of Object.keys(nextIssues)) {
    if (!factIds.has(id)) {
      newDrift.push({ at: now, issue_id: id, field: "removed", before: nextIssues[id]?.status ?? null, after: null });
      delete nextIssues[id];
      changed = true;
    }
  }

  const targetIssues = children.length > 0 ? children : [root];
  const targetIds = new Set(targetIssues.map((issue) => issue.id));
  const nextNodes: Record<string, PipelineNode> = {};
  for (const issue of targetIssues) {
    const prev = state.nodes[issue.id];
    const deps = normalizeDeps(issue.blocked_by, issue.id);
    const candidate = pipelineNodeSchema.parse({
      ...(prev ?? {}),
      node_id: issue.id,
      issue_id: issue.id,
      ...(issue.identifier ? { identifier: issue.identifier } : {}),
      title: issue.title ?? prev?.title ?? "",
      deps,
      status: nextNodeStatus(issue, prev),
    });
    nextNodes[issue.id] = candidate;
    if (!prev || !sameValue(prev, candidate)) changed = true;
  }
  for (const nodeId of Object.keys(state.nodes)) {
    if (!targetIds.has(nodeId)) changed = true;
  }

  if (!changed && existing) {
    return { state: existing, changed: false, drift: [] };
  }

  const nextState = pipelineStateSchema.parse({
    ...state,
    root_issue: root.id,
    project: config.project,
    workflow: config.workflow,
    updated_at: now,
    last_sync_at: now,
    issues: nextIssues,
    drift: [...state.drift, ...newDrift],
    nodes: nextNodes,
  });
  const write = await saveState(store, config, nextState, `pipeline: sync ${root.identifier ?? root.id}`);
  return { state: nextState, changed: write.changed, drift: newDrift };
}

function depSatisfied(state: PipelineState, depId: string): boolean {
  const depNode = state.nodes[depId];
  if (depNode) {
    return depNode.status === "passed" || depNode.status === "cancelled";
  }
  const depIssue = state.issues[depId];
  return Boolean(depIssue && (depIssue.status === "done" || depIssue.status === "cancelled"));
}

/**
 * Computes ready nodes from the DAG (dependencies satisfied, node not already
 * dispatched/passed, active dispatches below `max_parallel`).
 */
export function computeReadyNodes(state: PipelineState, maxParallel: number): PipelineNode[] {
  const limit = Math.max(0, Math.trunc(maxParallel));
  if (limit === 0) return [];
  const active = Object.values(state.nodes).filter((node) => node.status === "dispatched");
  const slots = limit - active.length;
  if (slots <= 0) return [];
  const candidates = Object.values(state.nodes)
    .filter((node) => node.status === "pending" || node.status === "ready")
    .filter((node) => !state.dispatch[node.node_id])
    .filter((node) => {
      const issue = state.issues[node.issue_id];
      if (issue && (issue.status === "done" || issue.status === "cancelled")) return false;
      return node.deps.every((dep) => depSatisfied(state, dep));
    })
    .sort((left, right) =>
      (left.identifier ?? left.node_id).localeCompare(right.identifier ?? right.node_id),
    );
  return candidates.slice(0, slots);
}

export interface NodeEvidence {
  prefix: string;
  seqs: number[];
  files: string[];
  raw: unknown[];
  nextSeq: number;
}

export function evidencePrefix(config: PipelineConfig, run: string, node: string): string {
  return `${config.evidence_dir}/${run}/${node}`;
}

export async function readNodeEvidence(
  store: StateStore,
  config: PipelineConfig,
  run: string,
  node: string,
): Promise<NodeEvidence> {
  const prefix = evidencePrefix(config, run, node);
  const files = (await store.listFiles(`${prefix}/`))
    .map((file) => file.replace(/\\/g, "/"))
    .filter((file) => /^(\d+)\.json$/.test(path.posix.basename(file)))
    .sort((left, right) => {
      const leftSeq = Number(path.posix.basename(left, ".json"));
      const rightSeq = Number(path.posix.basename(right, ".json"));
      return leftSeq - rightSeq;
    });
  const seqs: number[] = [];
  const raw: unknown[] = [];
  for (const file of files) {
    const seq = Number(path.posix.basename(file, ".json"));
    seqs.push(seq);
    const text = await store.readText(file);
    if (text === null) continue;
    try {
      raw.push(JSON.parse(text) as unknown);
    } catch {
      raw.push({ __invalid_json: text });
    }
  }
  const maxSeq = seqs.length > 0 ? Math.max(...seqs) : 0;
  return { prefix, seqs, files, raw, nextSeq: maxSeq + 1 };
}

export interface AppendEvidenceResult {
  seq: number;
  path: string;
  record: EvidencePayload & { prev_hash: string; hash: string };
}

export async function appendNodeEvidence(
  deps: Pick<PipelineDeps, "store" | "config">,
  run: string,
  node: string,
  payload: EvidencePayload,
): Promise<AppendEvidenceResult> {
  const evidence = await readNodeEvidence(deps.store, deps.config, run, node);
  const verification = verifyEvidenceChain(evidence.raw);
  if (!verification.valid) {
    throw new PipelineError(`Evidence chain invalid for ${run}/${node}: ${verification.errors.join("; ")}`);
  }
  const record = appendToChain(verification.records, evidencePayloadSchema.parse(payload));
  const seq = evidence.nextSeq;
  const filePath = `${evidence.prefix}/${seq}.json`;
  await deps.store.writeFiles(
    [{ path: filePath, content: `${JSON.stringify(record, null, 2)}\n` }],
    `pipeline: append evidence ${run}/${node}/${seq}`,
  );
  return { seq, path: filePath, record };
}

export interface GateRunResult {
  nodeId: string;
  report: GateEvidence;
  passed: boolean;
  record: GateRecord;
  appended: boolean;
  seq: number;
  evidencePath: string;
}

function lastGateRecord(raw: readonly unknown[]): GateRecord | null {
  for (let index = raw.length - 1; index >= 0; index -= 1) {
    const parsed = evidenceRecordSchema.safeParse(raw[index]);
    if (parsed.success && parsed.data.type === "gate") return parsed.data;
  }
  return null;
}

function sameGateReport(left: GateEvidence, right: GateEvidence): boolean {
  return (
    left.node_id === right.node_id &&
    left.verdict === right.verdict &&
    sameValue(left.checks, right.checks) &&
    sameValue(left.evidence_hashes, right.evidence_hashes)
  );
}

export interface GateCommandOptions {
  node: string;
  ci?: CiConclusion | null;
  timestamp?: string;
}

/** Collects node evidence, runs the GateEngine and persists a `gate` record. */
export async function gateNode(
  deps: PipelineDeps,
  options: GateCommandOptions,
): Promise<GateRunResult> {
  const now = (deps.now ?? defaultNow)();
  const { store, config } = deps;
  let state = await loadState(store, config);
  if (!state) {
    const rootIssueId = resolveRootIssue(config);
    const synced = await syncState(deps, rootIssueId);
    state = synced.state;
  }
  const node = resolveNode(state, options.node);
  const nodeId = node?.node_id ?? options.node;
  const evidence = await readNodeEvidence(store, config, state.run, nodeId);
  const result: GateResult = runGate({
    nodeId,
    records: evidence.raw,
    options: {
      allowlist: config.gate.path_allowlist,
      rules: config.gate.rules,
      requiredEvidence: config.gate.required_evidence,
      ci: options.ci ?? null,
      ...(options.timestamp ? { timestamp: options.timestamp } : {}),
    },
  });
  const previous = lastGateRecord(evidence.raw);
  let record: GateRecord;
  let appended = false;
  let seq = evidence.seqs.length > 0 ? evidence.seqs[evidence.seqs.length - 1]! : 0;
  let evidencePath = `${evidence.prefix}/${seq}.json`;
  if (previous && sameGateReport(previous, result.report)) {
    record = previous;
    evidencePath = evidence.files[evidence.files.length - 1] ?? evidencePath;
  } else {
    const appendedRecord = await appendNodeEvidence(deps, state.run, nodeId, result.report);
    record = appendedRecord.record as GateRecord;
    appended = true;
    seq = appendedRecord.seq;
    evidencePath = appendedRecord.path;
  }
  if (node) {
    const evidenceSeq = Math.max(node.evidence_seq, seq);
    if (
      node.evidence_seq !== evidenceSeq ||
      node.last_gate_hash !== record.hash ||
      node.last_gate_verdict !== record.verdict
    ) {
      const updated: PipelineNode = {
        ...node,
        evidence_seq: evidenceSeq,
        last_gate_hash: record.hash,
        last_gate_verdict: record.verdict,
        updated_at: now,
      };
      state = pipelineStateSchema.parse({
        ...state,
        updated_at: now,
        nodes: { ...state.nodes, [node.node_id]: updated },
      });
      await saveState(store, config, state, `pipeline: gate ${node.identifier ?? node.node_id}`);
    }
  }
  return {
    nodeId,
    report: result.report,
    passed: result.passed,
    record,
    appended,
    seq,
    evidencePath,
  };
}

export interface AdvanceAction {
  type:
    | "status_changed"
    | "comment"
    | "wakeup"
    | "dispatch"
    | "escalation"
    | "rework"
    | "already_handled";
  node_id: string;
  issue_id?: string;
  detail: string;
}

export interface AdvanceResult {
  exitCode: number;
  actions: AdvanceAction[];
  state: PipelineState;
  changed: boolean;
}

function formatGateComment(
  title: string,
  node: PipelineNode,
  gate: GateRecord,
  evidencePath: string,
): string {
  const checks = gate.checks
    .map((item) => `- [${item.passed ? "x" : " "}] ${item.id}: ${item.detail}`)
    .join("\n");
  return [
    `## ${title}`,
    `- Node: ${node.identifier ?? node.node_id}`,
    `- Issue: ${node.issue_id}`,
    `- Gate verdict: ${gate.verdict}`,
    `- Evidence: ${evidencePath}`,
    `- Gate hash: ${gate.hash}`,
    "",
    "### Gate checks",
    checks,
  ].join("\n");
}

async function handleGateVerdict(
  deps: PipelineDeps,
  state: PipelineState,
  node: PipelineNode,
  gate: GateRecord,
  evidencePath: string,
  now: string,
  noStart: boolean,
  actions: AdvanceAction[],
): Promise<{ state: PipelineState; exitCode: number; changed: boolean }> {
  const { multica, config } = deps;
  const issue = state.issues[node.issue_id];
  if (gate.verdict === "pass") {
    const currentStatus = issue?.status ?? "";
    const nextStatus = nextStatusFor(currentStatus);
    let nextIssues = state.issues;
    if (issue && nextStatus && nextStatus !== currentStatus) {
      await multica.issueStatus(node.issue_id, nextStatus, { noStart });
      actions.push({
        type: "status_changed",
        node_id: node.node_id,
        issue_id: node.issue_id,
        detail: `${currentStatus} -> ${nextStatus}`,
      });
      nextIssues = {
        ...state.issues,
        [node.issue_id]: { ...issue, status: nextStatus },
      };
      const targetStation = stationForStatus(nextStatus);
      const wakeupKey = `${node.node_id}:${nextStatus}`;
      if (targetStation?.manual_gate && !state.wakeups[wakeupKey]) {
        const memberId = targetStation.handler.id;
        await multica.issueWakeupCreate(node.issue_id, {
          event: ["comment.created"],
          filterActorType: "member",
          ...(memberId ? { filterActorId: memberId } : {}),
          instruction: `人工门禁签认：${targetStation.instructions}`,
        });
        actions.push({
          type: "wakeup",
          node_id: node.node_id,
          issue_id: node.issue_id,
          detail: `waiting for member sign-off on ${nextStatus}`,
        });
        state = pipelineStateSchema.parse({
          ...state,
          wakeups: {
            ...state.wakeups,
            [wakeupKey]: { at: now, issue_id: node.issue_id, status_key: nextStatus },
          },
        });
      }
    }
    const comment = formatGateComment("门禁通过 / Gate passed", node, gate, evidencePath);
    const commentKey = `pipeline:${state.run}:${node.node_id}:gate:${gate.hash}`;
    await multica.issueCommentAdd(node.issue_id, comment, { idempotencyKey: commentKey });
    actions.push({
      type: "comment",
      node_id: node.node_id,
      issue_id: node.issue_id,
      detail: commentKey,
    });
    const updatedNode: PipelineNode = {
      ...node,
      status: "passed",
      last_gate_hash: gate.hash,
      last_gate_verdict: "pass",
      handled_gate_hash: gate.hash,
      updated_at: now,
    };
    state = pipelineStateSchema.parse({
      ...state,
      issues: nextIssues,
      updated_at: now,
      nodes: { ...state.nodes, [node.node_id]: updatedNode },
    });
    return { state, exitCode: 0, changed: true };
  }

  const retries = node.retries + 1;
  const escalated = retries > config.max_retries;
  const reason = gate.checks
    .filter((item) => !item.passed)
    .map((item) => `${item.id}: ${item.detail}`)
    .join("; ");
  if (escalated) {
    const comment = [
      formatGateComment("门禁未通过：重试超限，升级人工决策", node, gate, evidencePath),
      "",
      `- Retries: ${retries}/${config.max_retries}`,
      `- Reason: ${reason}`,
      "- 建议选项：修复后重新提交证据 / 调整范围 / 人工豁免并记录理由",
    ].join("\n");
    const key = `pipeline:${state.run}:${node.node_id}:escalation:${gate.hash}`;
    await multica.issueCommentAdd(node.issue_id, comment, { idempotencyKey: key });
    actions.push({
      type: "escalation",
      node_id: node.node_id,
      issue_id: node.issue_id,
      detail: `retries ${retries} > max_retries ${config.max_retries}: ${reason}`,
    });
    const updatedNode: PipelineNode = {
      ...node,
      status: "escalated",
      retries,
      last_gate_hash: gate.hash,
      last_gate_verdict: "fail",
      handled_gate_hash: gate.hash,
      updated_at: now,
    };
    state = pipelineStateSchema.parse({
      ...state,
      updated_at: now,
      nodes: { ...state.nodes, [node.node_id]: updatedNode },
      escalations: [
        ...state.escalations,
        { node_id: node.node_id, reason, at: now },
      ],
    });
    return { state, exitCode: config.escalation_exit_code, changed: true };
  }

  const comment = [
    formatGateComment("门禁未通过：需返工", node, gate, evidencePath),
    "",
    `- Retries: ${retries}/${config.max_retries}`,
    `- Reason: ${reason}`,
  ].join("\n");
  const key = `pipeline:${state.run}:${node.node_id}:rework:${gate.hash}`;
  await multica.issueCommentAdd(node.issue_id, comment, { idempotencyKey: key });
  actions.push({
    type: "rework",
    node_id: node.node_id,
    issue_id: node.issue_id,
    detail: `retry ${retries}/${config.max_retries}: ${reason}`,
  });
  const updatedNode: PipelineNode = {
    ...node,
    status: "failed",
    retries,
    last_gate_hash: gate.hash,
    last_gate_verdict: "fail",
    handled_gate_hash: gate.hash,
    updated_at: now,
  };
  state = pipelineStateSchema.parse({
    ...state,
    updated_at: now,
    nodes: { ...state.nodes, [node.node_id]: updatedNode },
  });
  return { state, exitCode: 0, changed: true };
}

export interface AdvanceOptions {
  rootIssue?: string;
  ci?: CiConclusion | null;
  noStart?: boolean;
  timestamp?: string;
}

/**
 * One control-loop round in fixed order: sync -> judge -> act -> persist.
 * Re-running with unchanged facts/evidence performs no writes or dispatches.
 */
export async function advanceState(deps: PipelineDeps, options: AdvanceOptions = {}): Promise<AdvanceResult> {
  const now = (deps.now ?? defaultNow)();
  const { store, multica, config } = deps;
  const synced = await syncState(deps, options.rootIssue);
  let state = synced.state;
  const actions: AdvanceAction[] = [];
  let changed = false;
  let exitCode = 0;

  const nodeList = Object.values(state.nodes).sort((left, right) =>
    (left.identifier ?? left.node_id).localeCompare(right.identifier ?? right.node_id),
  );

  for (const originalNode of nodeList) {
    const node = state.nodes[originalNode.node_id] ?? originalNode;
    const evidence = await readNodeEvidence(store, config, state.run, node.node_id);
    const gate = lastGateRecord(evidence.raw);
    if (!gate) continue;
    if (node.handled_gate_hash === gate.hash) {
      actions.push({
        type: "already_handled",
        node_id: node.node_id,
        issue_id: node.issue_id,
        detail: `gate ${gate.hash} already handled`,
      });
      continue;
    }
    const gateIndex = evidence.raw.findIndex((item) => {
      const parsed = evidenceRecordSchema.safeParse(item);
      return parsed.success && parsed.data.type === "gate" && parsed.data.hash === gate.hash;
    });
    const gateSeq = gateIndex >= 0 ? evidence.seqs[gateIndex] : evidence.seqs[evidence.seqs.length - 1];
    const evidencePath = `${evidence.prefix}/${gateSeq ?? 1}.json`;
    const handled = await handleGateVerdict(
      deps,
      state,
      node,
      gate,
      evidencePath,
      now,
      options.noStart ?? false,
      actions,
    );
    state = handled.state;
    changed = changed || handled.changed;
    if (handled.exitCode !== 0) exitCode = handled.exitCode;
  }

  // Dispatch ready nodes (never duplicate an already-dispatched node).
  const ready = computeReadyNodes(state, config.max_parallel);
  for (const node of ready) {
    if (state.dispatch[node.node_id]) continue;
    const issue = state.issues[node.issue_id];
    if (!issue) continue;
    if (issue.assignee_type === "agent" && issue.assignee_id) {
      // Already assigned on the platform: record it, do not dispatch twice.
      const key = `pipeline:${state.run}:${node.node_id}:dispatch`;
      const updatedNode: PipelineNode = {
        ...node,
        status: "dispatched",
        dispatched_at: now,
        updated_at: now,
      };
      state = pipelineStateSchema.parse({
        ...state,
        updated_at: now,
        nodes: { ...state.nodes, [node.node_id]: updatedNode },
        dispatch: {
          ...state.dispatch,
          [node.node_id]: {
            issue_id: node.issue_id,
            agent_id: issue.assignee_id,
            at: now,
            idempotency_key: key,
          },
        },
      });
      changed = true;
      continue;
    }
    const agentId =
      config.agents[node.node_id] ??
      (node.identifier ? config.agents[node.identifier] : undefined) ??
      config.agents.default;
    if (!agentId) continue;
    const key = `pipeline:${state.run}:${node.node_id}:dispatch`;
    await multica.issueAssign(node.issue_id, agentId, { noStart: false });
    const comment = [
      "## 流水线派发 / Pipeline dispatch",
      `- Node: ${node.identifier ?? node.node_id}`,
      `- Agent: ${agentId}`,
      `- Deps satisfied: ${node.deps.length === 0 ? "无" : node.deps.join(", ")}`,
      "- 请产出 implementation 证据并写入 pipeline/state 分支证据链。",
    ].join("\n");
    await multica.issueCommentAdd(node.issue_id, comment, { idempotencyKey: key });
    actions.push({
      type: "dispatch",
      node_id: node.node_id,
      issue_id: node.issue_id,
      detail: `assigned to agent ${agentId}`,
    });
    const updatedNode: PipelineNode = {
      ...node,
      status: "dispatched",
      dispatched_at: now,
      updated_at: now,
    };
    state = pipelineStateSchema.parse({
      ...state,
      updated_at: now,
      issues: {
        ...state.issues,
        [node.issue_id]: {
          ...issue,
          assignee_id: agentId,
          assignee_type: "agent",
        },
      },
      nodes: { ...state.nodes, [node.node_id]: updatedNode },
      dispatch: {
        ...state.dispatch,
        [node.node_id]: { issue_id: node.issue_id, agent_id: agentId, at: now, idempotency_key: key },
      },
    });
    changed = true;
  }

  if (changed) {
    state = pipelineStateSchema.parse({ ...state, updated_at: now });
    await saveState(store, config, state, `pipeline: advance ${state.run}`);
  }

  return { exitCode, actions, state, changed };
}

/** Resumes after interruption: sync facts first, then act without re-dispatching. */
export async function resumeState(deps: PipelineDeps, options: AdvanceOptions = {}): Promise<AdvanceResult> {
  return advanceState(deps, options);
}

export interface InitResult {
  configPath: string;
  configWritten: boolean;
  stateBranchChanged: boolean;
  state: PipelineState;
}

export async function initPipeline(deps: PipelineDeps, rootIssueArg?: string): Promise<InitResult> {
  const now = (deps.now ?? defaultNow)();
  const { store, config } = deps;
  const cwd = deps.cwd ?? process.cwd();
  const configPath = path.join(cwd, ".pipeline", "config.yaml");
  let configWritten = false;
  let existingConfig: string | null = null;
  try {
    existingConfig = await readFile(configPath, "utf8");
  } catch {
    existingConfig = null;
  }
  if (existingConfig === null) {
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, serializeConfigYaml(config), "utf8");
    configWritten = true;
  } else {
    // Validate an existing config; never overwrite user edits.
    parseConfigYaml(existingConfig);
  }

  const rootIssueId = rootIssueArg?.trim() || config.root_issue?.trim() || null;
  let state = await loadState(store, config);
  let stateContent: string;
  if (state) {
    stateContent = `${JSON.stringify(state, null, 2)}\n`;
  } else {
    state = emptyState(config, rootIssueId, now);
    stateContent = `${JSON.stringify(state, null, 2)}\n`;
  }
  const workflowContent = workflowMappingYaml();
  const write = await store.writeFiles(
    [
      { path: config.workflow_file, content: workflowContent },
      { path: config.state_file, content: stateContent },
    ],
    "pipeline: init state branch",
  );
  return {
    configPath,
    configWritten,
    stateBranchChanged: write.changed,
    state,
  };
}

export interface DoctorCheck {
  id: string;
  passed: boolean;
  detail: string;
}

export interface DoctorResult {
  passed: boolean;
  checks: DoctorCheck[];
}

export async function doctorPipeline(
  deps: PipelineDeps & { runner?: (bin: string, args: readonly string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }> },
): Promise<DoctorResult> {
  const { store, multica, config } = deps;
  const checks: DoctorCheck[] = [];
  const cwd = deps.cwd ?? process.cwd();
  const runner = deps.runner;

  // multica CLI
  try {
    if (typeof multica.version !== "function") {
      checks.push({ id: "multica_cli", passed: false, detail: "multica client exposes no version()" });
    } else {
      const version = await multica.version();
      checks.push({
        id: "multica_cli",
        passed: version.exitCode === 0,
        detail:
          version.exitCode === 0
            ? version.stdout.trim() || version.stderr.trim() || "ok"
            : `exit ${version.exitCode}: ${version.stderr.trim()}`,
      });
    }
  } catch (error) {
    checks.push({
      id: "multica_cli",
      passed: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  }

  // git
  try {
    if (runner) {
      const git = await runner("git", ["--version"]);
      checks.push({
        id: "git",
        passed: git.exitCode === 0,
        detail: git.exitCode === 0 ? git.stdout.trim() : `exit ${git.exitCode}: ${git.stderr.trim()}`,
      });
    } else {
      const { spawnRunner } = await import("./runner.ts");
      const git = await spawnRunner("git", ["--version"], { cwd });
      checks.push({
        id: "git",
        passed: git.exitCode === 0,
        detail: git.exitCode === 0 ? git.stdout.trim() : `exit ${git.exitCode}: ${git.stderr.trim()}`,
      });
    }
  } catch (error) {
    checks.push({ id: "git", passed: false, detail: error instanceof Error ? error.message : String(error) });
  }

  // state branch
  try {
    if (store instanceof GitStateBranch) {
      const exists = await store.refExists();
      checks.push({
        id: "state_branch",
        passed: exists,
        detail: exists ? `${store.branch} readable` : `${store.branch} missing; run init`,
      });
    } else {
      const files = await store.listFiles();
      const hasState = await store.readText(config.state_file);
      checks.push({
        id: "state_branch",
        passed: Boolean(hasState) || files.length > 0,
        detail: hasState ? `${config.state_file} readable` : "state file missing; run init",
      });
    }
  } catch (error) {
    checks.push({ id: "state_branch", passed: false, detail: error instanceof Error ? error.message : String(error) });
  }

  // schema availability: zod export + sample fixtures
  try {
    const schemas = exportJsonSchemas();
    const keys = ["implementation", "review", "gate", "evidence_record"];
    const missingKeys = keys.filter((key) => !(key in schemas));
    const fixturesDir = path.resolve(cwd, config.evidence_schema_dir);
    const fixtureErrors: string[] = [];
    for (const [name, schema] of [
      ["implementation", evidencePayloadSchema],
      ["review", evidencePayloadSchema],
      ["gate", evidencePayloadSchema],
    ] as const) {
      try {
        const text = await readFile(path.join(fixturesDir, `${name}.json`), "utf8");
        schema.parse(JSON.parse(text));
      } catch (error) {
        fixtureErrors.push(`${name}.json: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const passed = missingKeys.length === 0 && fixtureErrors.length === 0;
    checks.push({
      id: "schema",
      passed,
      detail: passed
        ? `zod schemas exported (${keys.length}) and 3 fixtures valid`
        : [...missingKeys.map((key) => `missing schema ${key}`), ...fixtureErrors].join("; "),
    });
  } catch (error) {
    checks.push({ id: "schema", passed: false, detail: error instanceof Error ? error.message : String(error) });
  }

  return { passed: checks.every((check) => check.passed), checks };
}

export function createPipelineDeps(options: {
  cwd: string;
  config?: PipelineConfig;
  multica: MulticaPort;
  store?: StateStore;
  now?: () => string;
}): PipelineDeps {
  const config = options.config ?? defaultConfig();
  return {
    config,
    multica: options.multica,
    store: options.store ?? new GitStateBranch({ cwd: options.cwd, branch: config.state_branch }),
    cwd: options.cwd,
    ...(options.now ? { now: options.now } : {}),
  };
}
