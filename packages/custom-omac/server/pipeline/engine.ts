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
import { runGate, type CiConclusion, type GateResult, type GateRuleId } from "./gate.ts";
import type { MulticaIssue, MulticaPort } from "./multica-cli.ts";
import {
  evidenceRecordSchema,
  evidencePayloadSchema,
  exportJsonSchemas,
  sha256HexSchema,
  type EvidencePayload,
  type GateEvidence,
  type GateRecord,
  type MergeRecord,
} from "./schemas.ts";
import { spawnRunner } from "./runner.ts";
import { GitStateBranch, type StateStore, type WriteResult } from "./state-branch.ts";
import { nextStationAgentForStatus, nextStatusFor, reworkStatusFor, stationForStatus, workflowMappingYaml } from "./workflow.ts";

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

export const nodeAttemptSchema = z.object({
  attempt: z.number().int().positive(),
  gate_hash: sha256HexSchema,
  verdict: z.enum(["pass", "fail"]),
  reason: z.string().default(""),
  evidence_path: z.string().nullable().default(null),
  fix_node_id: z.string().nullable().default(null),
  at: z.string(),
});
export type NodeAttempt = z.infer<typeof nodeAttemptSchema>;

export const pipelineNodeSchema = z.object({
  node_id: z.string().min(1),
  issue_id: z.string().min(1),
  identifier: z.string().optional(),
  title: z.string().default(""),
  kind: z.enum(["task", "fix"]).default("task"),
  fix_of: z.string().nullable().default(null),
  deps: z.array(z.string()).default([]),
  status: nodeStatusSchema.default("pending"),
  retries: z.number().int().nonnegative().default(0),
  attempts: z.array(nodeAttemptSchema).default([]),
  evidence_seq: z.number().int().nonnegative().default(0),
  last_gate_hash: z.string().nullable().default(null),
  last_gate_verdict: z.enum(["pass", "fail"]).nullable().default(null),
  handled_gate_hash: z.string().nullable().default(null),
  dispatched_at: z.string().nullable().default(null),
  merge_commit: z.string().nullable().default(null),
  merge_pr_url: z.string().nullable().default(null),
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

export const RUNS_DIR = "runs";
export const RUNS_INDEX_FILE = "runs/index.json";
const DEV_TEST_RUN_PREFIX = "run-01a292df-";

export const runStatusSummarySchema = z.enum([
  "in_progress",
  "waiting_confirmation",
  "escalated",
  "delivered",
  "cancelled",
]);
export type RunStatusSummary = z.infer<typeof runStatusSummarySchema>;

export const runIndexEntrySchema = z.object({
  id: z.string().min(1),
  title: z.string().default(""),
  status: runStatusSummarySchema.default("in_progress"),
  root_issue: z.string().nullable().default(null),
  root_issue_identifier: z.string().default(""),
  project: z.string().default(""),
  workflow: z.string().default(""),
  created_at: z.string().default(""),
  updated_at: z.string().default(""),
  node_count: z.number().int().nonnegative().default(0),
  evidence_count: z.number().int().nonnegative().default(0),
});
export type RunIndexEntry = z.infer<typeof runIndexEntrySchema>;

export const runIndexSchema = z.object({
  version: z.literal(1).default(1),
  active_run: z.string().nullable().default(null),
  updated_at: z.string().default(""),
  runs: z.array(runIndexEntrySchema).default([]),
});
export type RunIndex = z.infer<typeof runIndexSchema>;

export function isExcludedDevRun(runId: string): boolean {
  return runId.startsWith(DEV_TEST_RUN_PREFIX);
}

export function runStateFile(runId: string): string {
  return `${RUNS_DIR}/${runId}/state.json`;
}

export function assertRunId(runId: string): string {
  const trimmed = runId.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) {
    throw new PipelineError(`Invalid run id: ${runId}`);
  }
  if (isExcludedDevRun(trimmed)) {
    throw new PipelineError(`Run id ${trimmed} is reserved for development test data`);
  }
  return trimmed;
}

function deriveSummaryStatus(state: PipelineState): RunStatusSummary {
  const rootStatus = state.root_issue ? (state.issues[state.root_issue]?.status ?? "") : "";
  const nodes = Object.values(state.nodes);
  if (
    rootStatus === "cancelled" ||
    (nodes.length > 0 && nodes.every((node) => node.status === "cancelled"))
  ) {
    return "cancelled";
  }
  if (state.escalations.length > 0) return "escalated";
  if (nodes.some((node) => node.status === "blocked")) return "waiting_confirmation";
  if (nodes.length > 0 && nodes.every((node) => node.status === "passed")) return "delivered";
  if (rootStatus === "done") return "delivered";
  return "in_progress";
}

async function countRunEvidence(
  store: StateStore,
  config: PipelineConfig,
  runId: string,
): Promise<number> {
  const prefix = `${config.evidence_dir}/${runId}/`;
  const files = await store.listFiles(prefix);
  let count = 0;
  for (const file of files) {
    const normalized = file.replace(/\\/g, "/");
    if (!normalized.startsWith(prefix)) continue;
    if (/^[^/]+\/\d+\.json$/.test(normalized.slice(prefix.length))) count += 1;
  }
  return count;
}

function buildRunEntry(
  state: PipelineState,
  evidenceCount: number,
  previous?: RunIndexEntry,
): RunIndexEntry {
  const rootIssue = state.root_issue ? state.issues[state.root_issue] : undefined;
  const title = rootIssue?.title?.trim() || previous?.title || state.run;
  return runIndexEntrySchema.parse({
    id: state.run,
    title,
    status: deriveSummaryStatus(state),
    root_issue: state.root_issue ?? null,
    root_issue_identifier: rootIssue?.identifier ?? "",
    project: state.project,
    workflow: state.workflow,
    created_at: state.created_at,
    updated_at: state.updated_at,
    node_count: Object.keys(state.nodes).length,
    evidence_count: evidenceCount,
  });
}

function makeRunIndex(
  entries: readonly RunIndexEntry[],
  activeRun: string | null,
  fallbackUpdatedAt: string,
): RunIndex {
  const sorted = [...entries].sort(
    (left, right) => right.updated_at.localeCompare(left.updated_at) || left.id.localeCompare(right.id),
  );
  const latest = sorted.reduce(
    (value, entry) => (entry.updated_at > value ? entry.updated_at : value),
    "",
  );
  const active =
    activeRun && sorted.some((entry) => entry.id === activeRun)
      ? activeRun
      : (sorted[0]?.id ?? null);
  return runIndexSchema.parse({
    version: 1,
    active_run: active,
    updated_at: latest || fallbackUpdatedAt,
    runs: sorted,
  });
}

export async function loadRunIndex(store: StateStore): Promise<RunIndex | null> {
  const text = await store.readText(RUNS_INDEX_FILE);
  if (text === null) return null;
  try {
    return runIndexSchema.parse(JSON.parse(text));
  } catch (error) {
    throw new PipelineError(
      `Invalid ${RUNS_INDEX_FILE}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Ensures the runs/ layout exists. A legacy `pipeline/state.json` branch is
 * migrated into `runs/<run>/state.json` + `runs/index.json` without touching
 * any evidence file, and development-only test runs stay out of the index.
 */
export async function ensureRunsLayout(
  store: StateStore,
  config: PipelineConfig,
  now: string,
  message = "pipeline: migrate state to runs layout",
): Promise<RunIndex | null> {
  const existing = await loadRunIndex(store);
  if (existing) return existing;

  const runFiles = (await store.listFiles(`${RUNS_DIR}/`))
    .map((file) => file.replace(/\\/g, "/"))
    .filter((file) => /^runs\/[^/]+\/state\.json$/.test(file));
  if (runFiles.length > 0) {
    const entries: RunIndexEntry[] = [];
    for (const file of runFiles) {
      const text = await store.readText(file);
      if (text === null) continue;
      let state: PipelineState;
      try {
        state = pipelineStateSchema.parse(JSON.parse(text));
      } catch {
        continue;
      }
      if (isExcludedDevRun(state.run)) continue;
      entries.push(buildRunEntry(state, await countRunEvidence(store, config, state.run)));
    }
    const index = makeRunIndex(entries, null, now);
    await store.writeFiles(
      [{ path: RUNS_INDEX_FILE, content: `${JSON.stringify(index, null, 2)}\n` }],
      message,
    );
    return index;
  }

  const legacyText = await store.readText(config.state_file);
  if (legacyText === null) return null;
  let legacyState: PipelineState;
  try {
    legacyState = pipelineStateSchema.parse(JSON.parse(legacyText));
  } catch (error) {
    throw new PipelineError(
      `Invalid ${config.state_file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (isExcludedDevRun(legacyState.run)) return null;

  const entry = buildRunEntry(
    legacyState,
    await countRunEvidence(store, config, legacyState.run),
  );
  const index = makeRunIndex([entry], legacyState.run, now);
  const changes: Array<{ path: string; content: string | null }> = [
    { path: runStateFile(legacyState.run), content: `${JSON.stringify(legacyState, null, 2)}\n` },
    { path: RUNS_INDEX_FILE, content: `${JSON.stringify(index, null, 2)}\n` },
  ];
  if (
    config.state_file !== RUNS_INDEX_FILE &&
    config.state_file !== runStateFile(legacyState.run)
  ) {
    changes.push({ path: config.state_file, content: null });
  }
  await store.writeFiles(changes, message);
  return index;
}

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

export function emptyState(
  config: PipelineConfig,
  rootIssueId: string | null,
  now: string,
  runIdOverride?: string,
): PipelineState {
  const run = runIdOverride ?? config.run_id ?? `run-${rootIssueId ?? "local"}`;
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

export async function loadStateByRun(
  store: StateStore,
  config: PipelineConfig,
  runId: string,
): Promise<PipelineState | null> {
  const safeRun = assertRunId(runId);
  const text = await store.readText(runStateFile(safeRun));
  if (text !== null) return pipelineStateSchema.parse(JSON.parse(text));
  const legacyText = await store.readText(config.state_file);
  if (legacyText !== null) {
    const legacy = pipelineStateSchema.parse(JSON.parse(legacyText));
    if (legacy.run === safeRun && !isExcludedDevRun(legacy.run)) return legacy;
    return null;
  }
  return null;
}

export async function loadState(
  store: StateStore,
  config: PipelineConfig,
  runId?: string,
): Promise<PipelineState | null> {
  if (runId) return loadStateByRun(store, config, runId);
  const index = await loadRunIndex(store);
  if (index) {
    const activeId =
      index.active_run && index.runs.some((entry) => entry.id === index.active_run)
        ? index.active_run
        : (index.runs[0]?.id ?? null);
    if (!activeId) return null;
    return loadStateByRun(store, config, activeId);
  }
  const text = await store.readText(config.state_file);
  if (text === null) return null;
  const state = pipelineStateSchema.parse(JSON.parse(text));
  if (isExcludedDevRun(state.run)) return null;
  return state;
}

export async function saveState(
  store: StateStore,
  config: PipelineConfig,
  state: PipelineState,
  message: string,
  options: { activate?: boolean; title?: string } = {},
): Promise<WriteResult> {
  if (isExcludedDevRun(state.run)) {
    throw new PipelineError(`Run id ${state.run} is reserved for development test data`);
  }
  const currentIndex = await loadRunIndex(store);
  const entries = [...(currentIndex?.runs ?? [])];
  const existingPosition = entries.findIndex((entry) => entry.id === state.run);
  const evidenceCount = await countRunEvidence(store, config, state.run);
  const entry = buildRunEntry(
    state,
    evidenceCount,
    existingPosition >= 0 ? entries[existingPosition] : undefined,
  );
  if (options.title && (!entry.title || entry.title === state.run)) {
    entry.title = options.title;
  }
  if (existingPosition >= 0) entries[existingPosition] = entry;
  else entries.push(entry);
  let activeRun = options.activate ? state.run : (currentIndex?.active_run ?? null);
  if (!activeRun || !entries.some((candidate) => candidate.id === activeRun)) {
    activeRun = state.run;
  }
  const nextIndex = makeRunIndex(entries, activeRun, state.updated_at);
  return store.writeFiles(
    [
      { path: runStateFile(state.run), content: `${JSON.stringify(state, null, 2)}\n` },
      { path: RUNS_INDEX_FILE, content: `${JSON.stringify(nextIndex, null, 2)}\n` },
    ],
    message,
  );
}

async function resolveTargetRun(
  store: StateStore,
  config: PipelineConfig,
  explicitRun: string | undefined,
  now: string,
  rootIssueHint?: string | null,
): Promise<{ runId: string; index: RunIndex | null; existing: PipelineState | null }> {
  const index = await ensureRunsLayout(store, config, now);
  if (explicitRun !== undefined && explicitRun.trim() !== "") {
    const runId = assertRunId(explicitRun);
    const existing = await loadStateByRun(store, config, runId);
    if (!existing) throw new PipelineError(`Unknown run: ${runId}`);
    return { runId, index, existing };
  }
  if (index) {
    const activeId =
      index.active_run && index.runs.some((entry) => entry.id === index.active_run)
        ? index.active_run
        : (index.runs[0]?.id ?? null);
    if (activeId) {
      const existing = await loadStateByRun(store, config, activeId);
      if (!existing) throw new PipelineError(`State missing for active run: ${activeId}`);
      return { runId: activeId, index, existing };
    }
  }
  const fallbackRunId = config.run_id?.trim()
    ? assertRunId(config.run_id)
    : assertRunId(`run-${rootIssueHint ?? "local"}`);
  return { runId: fallbackRunId, index, existing: null };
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
export async function syncState(
  deps: PipelineDeps,
  rootIssueArg?: string,
  runIdArg?: string,
): Promise<SyncResult> {
  const now = (deps.now ?? defaultNow)();
  const { store, multica, config } = deps;
  const target = await resolveTargetRun(
    store,
    config,
    runIdArg,
    now,
    rootIssueArg?.trim() || config.root_issue?.trim() || null,
  );
  const rootIssueId =
    rootIssueArg?.trim() || target.existing?.root_issue?.trim() || config.root_issue?.trim();
  if (!rootIssueId) {
    throw new PipelineError("Root issue is required: set root_issue in .pipeline/config.yaml or pass --issue");
  }
  const root = await multica.issueGet(rootIssueId);
  const children = await multica.issueChildren(root.id);
  // The children summary omits blocked_by relations in the live API; refresh
  // each child through issue get so the DAG reflects platform dependencies.
  const detailedChildren = await Promise.all(
    children.map(async (child) => {
      try {
        return await multica.issueGet(child.id);
      } catch {
        return child;
      }
    }),
  );
  const facts: MulticaIssue[] = [root, ...detailedChildren];
  const existing = target.existing;
  const state = existing ?? emptyState(config, root.id, now, target.runId);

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

  const targetIssues = [...detailedChildren];
  const seenTargets = new Set(targetIssues.map((issue) => issue.id));
  if (detailedChildren.length === 0 || state.nodes[root.id]) {
    if (!seenTargets.has(root.id)) targetIssues.push(root);
  }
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
      const root = lineageRoot(state, node);
      return root.node_id === node.node_id || root.status !== "escalated";
    })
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
  runId?: string;
  requiredEvidence?: Array<"implementation" | "review">;
  rules?: Partial<Record<GateRuleId, boolean>>;
}

/** Collects node evidence, runs the GateEngine and persists a `gate` record. */
export async function gateNode(
  deps: PipelineDeps,
  options: GateCommandOptions,
): Promise<GateRunResult> {
  const now = (deps.now ?? defaultNow)();
  const { store, config } = deps;
  const target = await resolveTargetRun(store, config, options.runId, now);
  let state = target.existing;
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
      rules: options.rules ? { ...config.gate.rules, ...options.rules } : config.gate.rules,
      requiredEvidence: options.requiredEvidence ?? config.gate.required_evidence,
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
    | "status_skipped"
    | "comment"
    | "wakeup"
    | "dispatch"
    | "escalation"
    | "blocked"
    | "rework"
    | "fix_created"
    | "dependency_rewired"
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
  stationChain = false,
): Promise<{ state: PipelineState; exitCode: number; changed: boolean }> {
  const { multica, config } = deps;
  const issue = state.issues[node.issue_id];
  if (gate.verdict === "pass") {
    // A fix node is a rework attempt for its lineage root: passing it advances
    // the root issue to the next station and closes the fix issue.
    const logicalNode = node.kind === "fix" ? lineageRoot(state, node) : node;
    const logicalIssue = state.issues[logicalNode.issue_id] ?? issue;
    const transitionIssueId = logicalIssue?.id ?? node.issue_id;
    const currentStatus = logicalIssue?.status ?? "";
    const nextStatus = nextStatusFor(currentStatus);
    let nextIssues = state.issues;
    if (logicalIssue && nextStatus && nextStatus !== currentStatus) {
      try {
        await multica.issueStatus(transitionIssueId, nextStatus, { noStart });
        actions.push({
          type: "status_changed",
          node_id: node.node_id,
          issue_id: transitionIssueId,
          detail: `${currentStatus} -> ${nextStatus}`,
        });
        nextIssues = {
          ...nextIssues,
          [transitionIssueId]: { ...logicalIssue, status: nextStatus },
        };
      } catch (error) {
        actions.push({
          type: "status_skipped",
          node_id: node.node_id,
          issue_id: transitionIssueId,
          detail: `${currentStatus} -> ${nextStatus}: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    // Entering the next agent station already starts that station's handoff run;
    // a comment right now can race the handoff and enqueue a duplicate agent
    // task, so station chains skip the redundant comment for agent stations.
    const skipHandoffComment =
      stationChain &&
      Boolean(nextStatus && nextStatus !== currentStatus) &&
      stationForStatus(nextStatus ?? "")?.handler.type === "agent";
    if (!skipHandoffComment) {
      const comment = formatGateComment("门禁通过 / Gate passed", node, gate, evidencePath);
      const commentKey = `pipeline:${state.run}:${node.node_id}:gate:${gate.hash}`;
      await multica.issueCommentAdd(transitionIssueId, comment, { idempotencyKey: commentKey });
      actions.push({
        type: "comment",
        node_id: node.node_id,
        issue_id: transitionIssueId,
        detail: commentKey,
      });
    }
    // The driver posts the gate comment as member XHB, so the wakeup must be
    // created AFTER that comment. Otherwise the wakeup is triggered by this
    // very system comment and misread as a human sign-off (MULT-221).
    if (logicalIssue && nextStatus && nextStatus !== currentStatus) {
      const targetStation = stationForStatus(nextStatus);
      const wakeupKey = `${logicalNode.node_id}:${nextStatus}`;
      if (
        targetStation?.manual_gate &&
        targetStation.handler.type === "member" &&
        !state.wakeups[wakeupKey]
      ) {
        const memberId = targetStation.handler.id;
        const wakeupAgentId = nextStationAgentForStatus(nextStatus);
        try {
          await multica.issueWakeupCreate(transitionIssueId, {
            event: ["comment.created"],
            filterActorType: "member",
            ...(memberId ? { filterActorId: memberId } : {}),
            ...(wakeupAgentId ? { agentId: wakeupAgentId } : {}),
            instruction: `人工门禁签认：${targetStation.instructions}`,
          });
          actions.push({
            type: "wakeup",
            node_id: node.node_id,
            issue_id: transitionIssueId,
            detail: `waiting for member sign-off on ${nextStatus}`,
          });
          state = pipelineStateSchema.parse({
            ...state,
            wakeups: {
              ...state.wakeups,
              [wakeupKey]: { at: now, issue_id: transitionIssueId, status_key: nextStatus },
            },
          });
        } catch (error) {
          actions.push({
            type: "status_skipped",
            node_id: node.node_id,
            issue_id: transitionIssueId,
            detail: `wakeup ${nextStatus}: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
    }
    const passedStatus: PipelineNode["status"] =
      node.kind === "fix"
        ? "passed"
        : stationChain && nextStatus && nextStatus !== "done" && stationForStatus(nextStatus)
          ? node.status === "passed"
            ? "dispatched"
            : node.status
          : "passed";
    const updatedNode: PipelineNode = {
      ...node,
      status: passedStatus,
      last_gate_hash: gate.hash,
      last_gate_verdict: "pass",
      handled_gate_hash: gate.hash,
      updated_at: now,
    };
    const nextNodes: Record<string, PipelineNode> = {
      ...state.nodes,
      [node.node_id]: updatedNode,
    };
    if (node.kind === "fix") {
      const root = lineageRoot(state, node);
      if (
        root.node_id !== node.node_id &&
        (root.status === "pending" ||
          root.status === "ready" ||
          root.status === "dispatched" ||
          root.status === "failed")
      ) {
        nextNodes[root.node_id] = {
          ...root,
          status: stationChain ? "dispatched" : "passed",
          updated_at: now,
        };
      }
      const fixIssue = state.issues[node.issue_id];
      if (fixIssue && fixIssue.status !== "done" && fixIssue.status !== "cancelled") {
        try {
          await multica.issueStatus(node.issue_id, "done", { noStart: true });
          nextIssues = {
            ...nextIssues,
            [node.issue_id]: { ...fixIssue, status: "done" },
          };
          actions.push({
            type: "status_changed",
            node_id: node.node_id,
            issue_id: node.issue_id,
            detail: `${fixIssue.status} -> done`,
          });
        } catch (error) {
          actions.push({
            type: "status_skipped",
            node_id: node.node_id,
            issue_id: node.issue_id,
            detail: `${fixIssue.status} -> done: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
    }
    state = pipelineStateSchema.parse({
      ...state,
      issues: nextIssues,
      updated_at: now,
      nodes: nextNodes,
    });
    return { state, exitCode: 0, changed: true };
  }

  const lineage = lineageRoot(state, node);
  const retries = lineage.retries + 1;
  const escalated = retries > config.max_retries;
  const reason = gate.checks
    .filter((item) => !item.passed)
    .map((item) => `${item.id}: ${item.detail}`)
    .join("; ");
  const ownerIssue = state.issues[lineage.node_id] ?? issue;
  const failedStatus = ownerIssue?.status ?? "";
  if (escalated) {
    const attempts = [
      ...lineage.attempts,
      {
        attempt: retries,
        gate_hash: gate.hash,
        verdict: "fail" as const,
        reason,
        evidence_path: evidencePath,
        fix_node_id: null,
        at: now,
      },
    ];
    const historyLines = attempts.map(
      (item, index) =>
        `${index + 1}. attempt ${item.attempt}: gate ${item.gate_hash.slice(0, 12)} ${item.verdict} - ${item.reason || "见门禁报告"}（证据: ${item.evidence_path ?? "未记录"}${item.fix_node_id ? `；fix 节点: ${item.fix_node_id}` : ""}）`,
    );
    const blockedStation = stationForStatus("flow_blocked");
    const comment = [
      formatGateComment("门禁未通过：重试超限，升级人工决策", node, gate, evidencePath),
      "",
      `- Retries: ${retries}/${config.max_retries}`,
      `- Reason: ${reason}`,
      blockedStation
        ? `- 阻塞工位: flow_blocked（${blockedStation.station}，XHB 人工介入）`
        : "",
      "- 建议选项：修复后重新提交证据 / 调整范围 / 人工豁免并记录理由",
      "",
      "### 尝试记录",
      ...historyLines,
    ]
      .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
      .join("\n");
    const key = `pipeline:${state.run}:${node.node_id}:escalation:${gate.hash}`;
    await multica.issueCommentAdd(node.issue_id, comment, { idempotencyKey: key });
    actions.push({
      type: "escalation",
      node_id: node.node_id,
      issue_id: node.issue_id,
      detail: `retries ${retries} > max_retries ${config.max_retries}: ${reason}`,
    });
    let nextIssues = state.issues;
    if (
      blockedStation?.handler.type === "member" &&
      blockedStation.handler.id &&
      ownerIssue &&
      ownerIssue.status !== "done" &&
      ownerIssue.status !== "cancelled" &&
      ownerIssue.status !== "flow_blocked"
    ) {
      try {
        await multica.issueStatus(ownerIssue.id, "flow_blocked", { noStart: true });
        nextIssues = {
          ...nextIssues,
          [ownerIssue.id]: { ...ownerIssue, status: "flow_blocked" },
        };
        actions.push({
          type: "blocked",
          node_id: node.node_id,
          issue_id: ownerIssue.id,
          detail: `${failedStatus} -> flow_blocked`,
        });
      } catch (error) {
        actions.push({
          type: "status_skipped",
          node_id: node.node_id,
          issue_id: ownerIssue.id,
          detail: `flow_blocked: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      try {
        await multica.issueAssign(ownerIssue.id, blockedStation.handler.id, { noStart: true });
        const latest = nextIssues[ownerIssue.id] ?? ownerIssue;
        nextIssues = {
          ...nextIssues,
          [ownerIssue.id]: {
            ...latest,
            assignee_id: blockedStation.handler.id,
            assignee_type: "member",
          },
        };
        actions.push({
          type: "blocked",
          node_id: node.node_id,
          issue_id: ownerIssue.id,
          detail: `assigned to member ${blockedStation.handler.id}`,
        });
      } catch (error) {
        actions.push({
          type: "status_skipped",
          node_id: node.node_id,
          issue_id: ownerIssue.id,
          detail: `assign flow_blocked: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    const updatedLineage: PipelineNode = {
      ...lineage,
      status: "escalated",
      retries,
      attempts,
      last_gate_hash: gate.hash,
      last_gate_verdict: "fail",
      handled_gate_hash: gate.hash,
      updated_at: now,
    };
    const updatedCurrent: PipelineNode =
      node.node_id === lineage.node_id
        ? updatedLineage
        : {
            ...node,
            status: "escalated",
            last_gate_hash: gate.hash,
            last_gate_verdict: "fail",
            handled_gate_hash: gate.hash,
            updated_at: now,
          };
    state = pipelineStateSchema.parse({
      ...state,
      updated_at: now,
      issues: nextIssues,
      nodes: {
        ...state.nodes,
        [lineage.node_id]: updatedLineage,
        [node.node_id]: updatedCurrent,
      },
      escalations: [
        ...state.escalations,
        { node_id: lineage.node_id, reason, at: now },
      ],
    });
    return { state, exitCode: config.escalation_exit_code, changed: true };
  }

  const reworkStatus = reworkStatusFor(failedStatus);
  if (reworkStatus) {
    const reworkStation = stationForStatus(reworkStatus);
    const attempt = {
      attempt: retries,
      gate_hash: gate.hash,
      verdict: "fail" as const,
      reason,
      evidence_path: evidencePath,
      fix_node_id: null,
      at: now,
    };
    const lineageIssueId = ownerIssue?.id ?? node.issue_id;
    const comment = [
      formatGateComment(
        `门禁未通过：打回「${reworkStation?.station ?? reworkStatus}」`,
        node,
        gate,
        evidencePath,
      ),
      "",
      `- Retries: ${retries}/${config.max_retries}`,
      `- Reason: ${reason}`,
      `- 打回工位: ${reworkStatus}${reworkStation ? `（${reworkStation.station}）` : ""}`,
    ].join("\n");
    const key = `pipeline:${state.run}:${node.node_id}:rework:${gate.hash}`;
    await multica.issueCommentAdd(lineageIssueId, comment, { idempotencyKey: key });
    let nextIssues = state.issues;
    if (
      ownerIssue &&
      ownerIssue.status !== reworkStatus &&
      ownerIssue.status !== "done" &&
      ownerIssue.status !== "cancelled"
    ) {
      try {
        await multica.issueStatus(lineageIssueId, reworkStatus, { noStart });
        nextIssues = {
          ...nextIssues,
          [lineageIssueId]: { ...ownerIssue, status: reworkStatus },
        };
        actions.push({
          type: "status_changed",
          node_id: node.node_id,
          issue_id: lineageIssueId,
          detail: `${failedStatus} -> ${reworkStatus} (rework)`,
        });
      } catch (error) {
        actions.push({
          type: "status_skipped",
          node_id: node.node_id,
          issue_id: lineageIssueId,
          detail: `${failedStatus} -> ${reworkStatus}: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    // Clearing the target station dispatch record lets the loop hand the
    // reworked issue back to that station's agent (new run, new evidence).
    const nextDispatch = { ...state.dispatch };
    delete nextDispatch[`station:${lineageIssueId}:${reworkStatus}`];
    const updatedLineage: PipelineNode = {
      ...lineage,
      status: "failed",
      retries,
      attempts: [...lineage.attempts, attempt],
      last_gate_hash: gate.hash,
      last_gate_verdict: "fail",
      handled_gate_hash: gate.hash,
      updated_at: now,
    };
    const updatedCurrent: PipelineNode =
      node.node_id === lineage.node_id
        ? updatedLineage
        : {
            ...node,
            status: "failed",
            last_gate_hash: gate.hash,
            last_gate_verdict: "fail",
            handled_gate_hash: gate.hash,
            updated_at: now,
          };
    actions.push({
      type: "rework",
      node_id: node.node_id,
      issue_id: node.issue_id,
      detail: `retry ${retries}/${config.max_retries}: back to ${reworkStatus}: ${reason}`,
    });
    state = pipelineStateSchema.parse({
      ...state,
      updated_at: now,
      issues: nextIssues,
      nodes: {
        ...state.nodes,
        [lineage.node_id]: updatedLineage,
        [node.node_id]: updatedCurrent,
      },
      dispatch: nextDispatch,
    });
    return { state, exitCode: 0, changed: true };
  }

  const rootIssueId = state.root_issue ?? issue?.parent_issue_id ?? undefined;
  const fixStatus = ownerIssue?.status && ownerIssue.status !== "cancelled" && ownerIssue.status !== "done"
    ? ownerIssue.status
    : "todo";
  const fixTitle = `修复 ${node.identifier ?? node.node_id} 门禁失败 #${retries}`;
  const fixDescription = [
    `## 返工节点 / Fix node`,
    `- Failed node: ${node.identifier ?? node.node_id} (${node.node_id})`,
    `- Attempt: ${retries}/${config.max_retries}`,
    `- Failed gate: ${gate.hash}`,
    `- Reason: ${reason}`,
    `- Evidence: ${evidencePath}`,
    "- 请修复失败项并产出新的 implementation + 独立 review 证据，写入 pipeline/state 分支证据链。",
  ].join("\n");
  const fixIssue = await multica.issueCreate({
    title: fixTitle,
    description: fixDescription,
    ...(rootIssueId ? { parent: rootIssueId } : {}),
    blockedBy: node.deps,
    status: fixStatus,
  });
  const fixNode = pipelineNodeSchema.parse({
    node_id: fixIssue.id,
    issue_id: fixIssue.id,
    ...(fixIssue.identifier ? { identifier: fixIssue.identifier } : {}),
    title: fixIssue.title ?? fixTitle,
    kind: "fix",
    fix_of: lineage.node_id,
    deps: normalizeDeps(fixIssue.blocked_by, fixIssue.id),
    status: "pending",
    updated_at: now,
  });
  const attempt = {
    attempt: retries,
    gate_hash: gate.hash,
    verdict: "fail" as const,
    reason,
    evidence_path: evidencePath,
    fix_node_id: fixNode.node_id,
    at: now,
  };

  const comment = [
    formatGateComment("门禁未通过：需返工", node, gate, evidencePath),
    "",
    `- Retries: ${retries}/${config.max_retries}`,
    `- Reason: ${reason}`,
    `- Fix node: ${fixNode.identifier ?? fixNode.node_id} (${fixNode.node_id})`,
  ].join("\n");
  const key = `pipeline:${state.run}:${node.node_id}:rework:${gate.hash}`;
  await multica.issueCommentAdd(node.issue_id, comment, { idempotencyKey: key });
  actions.push({
    type: "rework",
    node_id: node.node_id,
    issue_id: node.issue_id,
    detail: `retry ${retries}/${config.max_retries}: ${reason}`,
  });
  actions.push({
    type: "fix_created",
    node_id: fixNode.node_id,
    issue_id: fixNode.node_id,
    detail: `fix node for ${node.node_id} (attempt ${retries})`,
  });

  const updatedLineage: PipelineNode = {
    ...lineage,
    retries,
    attempts: [...lineage.attempts, attempt],
    updated_at: now,
  };
  const updatedFailed: PipelineNode =
    node.node_id === lineage.node_id
      ? {
          ...updatedLineage,
          status: "failed",
          last_gate_hash: gate.hash,
          last_gate_verdict: "fail",
          handled_gate_hash: gate.hash,
        }
      : {
          ...node,
          status: "failed",
          last_gate_hash: gate.hash,
          last_gate_verdict: "fail",
          handled_gate_hash: gate.hash,
          updated_at: now,
        };

  let nextNodes: Record<string, PipelineNode> = {
    ...state.nodes,
    [lineage.node_id]: updatedLineage,
    [node.node_id]: updatedFailed,
    [fixNode.node_id]: fixNode,
  };
  let nextIssues: Record<string, PipelineIssueState> = {
    ...state.issues,
    [fixIssue.id]: issueStateFromIssue(fixIssue),
  };
  for (const downstream of Object.values(state.nodes)) {
    if (downstream.node_id === node.node_id || downstream.node_id === fixNode.node_id) continue;
    if (!downstream.deps.includes(node.node_id)) continue;
    const rewiredDeps = [
      ...new Set(
        downstream.deps.map((dep) => (dep === node.node_id ? fixNode.node_id : dep)),
      ),
    ].sort();
    nextNodes = {
      ...nextNodes,
      [downstream.node_id]: { ...downstream, deps: rewiredDeps, updated_at: now },
    };
    const downstreamIssue = state.issues[downstream.issue_id];
    if (downstreamIssue) {
      nextIssues = {
        ...nextIssues,
        [downstream.issue_id]: {
          ...downstreamIssue,
          blocked_by: rewiredDeps,
        },
      };
    }
    await multica.issueUpdate(downstream.issue_id, {
      addBlockedBy: [fixNode.node_id],
      removeBlockedBy: [node.node_id],
      noStart: true,
    });
    actions.push({
      type: "dependency_rewired",
      node_id: downstream.node_id,
      issue_id: downstream.issue_id,
      detail: `${node.node_id} -> ${fixNode.node_id}`,
    });
  }

  state = pipelineStateSchema.parse({
    ...state,
    updated_at: now,
    issues: nextIssues,
    nodes: nextNodes,
  });
  return { state, exitCode: 0, changed: true };
}

export function lineageRoot(state: PipelineState, node: PipelineNode): PipelineNode {
  let current = node;
  const seen = new Set<string>();
  while (current.fix_of && !seen.has(current.node_id)) {
    seen.add(current.node_id);
    const parent = state.nodes[current.fix_of];
    if (!parent) break;
    current = parent;
  }
  return current;
}

export interface AdvanceOptions {
  rootIssue?: string;
  ci?: CiConclusion | null;
  noStart?: boolean;
  timestamp?: string;
  runId?: string;
  /** Multi-station runs: keep the node out of "passed" until the final station. */
  stationChain?: boolean;
}

/**
 * One control-loop round in fixed order: sync -> judge -> act -> persist.
 * Re-running with unchanged facts/evidence performs no writes or dispatches.
 */
export async function advanceState(deps: PipelineDeps, options: AdvanceOptions = {}): Promise<AdvanceResult> {
  const now = (deps.now ?? defaultNow)();
  const { store, multica, config } = deps;
  const synced = await syncState(deps, options.rootIssue, options.runId);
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
      options.stationChain ?? false,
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
      (node.fix_of ? config.agents[node.fix_of] : undefined) ??
      (node.identifier ? config.agents[node.identifier] : undefined) ??
      config.agents.default;
    if (!agentId) continue;
    const key = `pipeline:${state.run}:${node.node_id}:dispatch`;
    await multica.issueAssign(node.issue_id, agentId, { noStart: options.noStart ?? false });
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

export interface MergeOptions {
  node: string;
  sourceBranch: string;
  targetBranch: string;
  prUrl: string;
  mergedBy?: string;
  commitMessage?: string;
  runId?: string;
}

export interface MergeResult {
  nodeId: string;
  commit: string;
  changedFiles: string[];
  evidencePath: string;
  evidenceHash: string;
  record: MergeRecord;
  appended: boolean;
  state: PipelineState;
}

/**
 * Squash-merges the source branch into the target branch using git plumbing
 * (merge-tree + commit-tree + update-ref, never touching a checked-out branch)
 * and appends a `merge` evidence record linked into the node's hash chain.
 */
export async function mergeNode(deps: PipelineDeps, options: MergeOptions): Promise<MergeResult> {
  const now = (deps.now ?? defaultNow)();
  const { store, config } = deps;
  await ensureRunsLayout(store, config, now);
  let state: PipelineState | null;
  if (options.runId) {
    const runId = assertRunId(options.runId);
    state = await loadStateByRun(store, config, runId);
    if (!state) throw new PipelineError(`Unknown run: ${runId}`);
  } else {
    state = await loadState(store, config);
  }
  if (!state) throw new PipelineError("No pipeline state yet; run init and sync first");
  const node = resolveNode(state, options.node);
  if (!node) throw new PipelineError(`Unknown node: ${options.node}`);
  const nodeId = node.node_id;
  const evidence = await readNodeEvidence(store, config, state.run, nodeId);
  const verification = verifyEvidenceChain(evidence.raw);
  if (!verification.valid) {
    throw new PipelineError(`Evidence chain invalid for ${state.run}/${nodeId}: ${verification.errors.join("; ")}`);
  }
  const existingIndex = verification.records.findIndex(
    (record) =>
      record.type === "merge" &&
      record.source_branch === options.sourceBranch &&
      record.target_branch === options.targetBranch &&
      record.pr_url === options.prUrl,
  );
  if (existingIndex >= 0) {
    const existing = verification.records[existingIndex] as MergeRecord;
    return {
      nodeId,
      commit: existing.commit,
      changedFiles: [...existing.changed_files],
      evidencePath: evidence.files[existingIndex] ?? `${evidence.prefix}/1.json`,
      evidenceHash: existing.hash,
      record: existing,
      appended: false,
      state,
    };
  }
  const gate = lastGateRecord(evidence.raw);
  if (!gate || gate.verdict !== "pass") {
    throw new PipelineError(`Cannot merge node ${nodeId}: no passing gate evidence`);
  }
  if (config.merge_strategy !== "squash") {
    throw new PipelineError(
      `Unsupported merge_strategy "${config.merge_strategy}": only "squash" is implemented`,
    );
  }
  const cwd = deps.cwd ?? process.cwd();
  const runGit = async (args: string[]): Promise<string> => {
    const result = await spawnRunner("git", args, { cwd });
    if (result.exitCode !== 0) {
      throw new PipelineError(
        `git ${args.join(" ")} failed (${result.exitCode}): ${(result.stderr || result.stdout).trim()}`,
      );
    }
    return result.stdout.trim();
  };
  const targetRef = `refs/heads/${options.targetBranch}`;
  const targetSha = await runGit(["rev-parse", "--verify", targetRef]);
  const sourceSha = await runGit(["rev-parse", "--verify", `${options.sourceBranch}^{commit}`]);
  const merge = await spawnRunner(
    "git",
    ["merge-tree", "--write-tree", "--messages", targetSha, sourceSha],
    { cwd },
  );
  if (merge.exitCode !== 0) {
    throw new PipelineError(
      `git merge-tree failed (${merge.exitCode}): ${(merge.stderr || merge.stdout).trim().slice(0, 2000)}`,
    );
  }
  const tree = merge.stdout.split(/\r?\n/)[0]?.trim();
  if (!tree) throw new PipelineError("git merge-tree produced no tree");
  const prefix = node.identifier ?? state.root_issue ?? "MULT-196";
  const message =
    options.commitMessage ??
    `${prefix} merge(pipeline): squash ${options.sourceBranch} into ${options.targetBranch}`;
  const commit = await runGit(["commit-tree", tree, "-p", targetSha, "-m", message]);
  await runGit(["update-ref", targetRef, commit, targetSha]);
  const diff = await runGit(["diff", "--name-only", targetSha, commit]);
  const changedFiles = diff
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const appended = await appendNodeEvidence(deps, state.run, nodeId, {
    type: "merge",
    node_id: nodeId,
    merged_by: options.mergedBy ?? "pipeline",
    strategy: "squash",
    commit,
    source_branch: options.sourceBranch,
    target_branch: options.targetBranch,
    pr_url: options.prUrl,
    changed_files: changedFiles,
  });
  const updatedNode: PipelineNode = {
    ...node,
    merge_commit: commit,
    merge_pr_url: options.prUrl,
    updated_at: now,
  };
  const nextState = pipelineStateSchema.parse({
    ...state,
    updated_at: now,
    nodes: { ...state.nodes, [nodeId]: updatedNode },
  });
  await saveState(store, config, nextState, `pipeline: merge ${node.identifier ?? nodeId}`);
  return {
    nodeId,
    commit,
    changedFiles,
    evidencePath: appended.path,
    evidenceHash: appended.record.hash,
    record: appended.record as MergeRecord,
    appended: true,
    state: nextState,
  };
}

export interface InitResult {
  configPath: string;
  configWritten: boolean;
  stateBranchChanged: boolean;
  runId: string;
  state: PipelineState;
}

export async function initPipeline(
  deps: PipelineDeps,
  rootIssueArg?: string,
  options: { runId?: string } = {},
): Promise<InitResult> {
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
  const hadRunsLayout = (await loadRunIndex(store)) !== null;
  const index = await ensureRunsLayout(store, config, now);
  const migrated = !hadRunsLayout && index !== null;
  const requestedRun = options.runId?.trim() ? assertRunId(options.runId) : undefined;
  const activeRun = index?.active_run ?? index?.runs[0]?.id ?? null;
  const runId =
    requestedRun ??
    activeRun ??
    (config.run_id?.trim() ? assertRunId(config.run_id) : `run-${rootIssueId ?? "local"}`);
  const existingState = await loadStateByRun(store, config, runId);
  const state = existingState ?? emptyState(config, rootIssueId, now, runId);
  const evidenceCount = await countRunEvidence(store, config, runId);
  const entry = buildRunEntry(
    state,
    evidenceCount,
    index?.runs.find((candidate) => candidate.id === runId),
  );
  const entries = [
    ...(index?.runs ?? []).filter((candidate) => candidate.id !== runId),
    entry,
  ];
  const nextIndex = makeRunIndex(entries, runId, now);
  const workflowContent = workflowMappingYaml();
  const write = await store.writeFiles(
    [
      { path: config.workflow_file, content: workflowContent },
      { path: runStateFile(runId), content: `${JSON.stringify(state, null, 2)}\n` },
      { path: RUNS_INDEX_FILE, content: `${JSON.stringify(nextIndex, null, 2)}\n` },
    ],
    "pipeline: init state branch",
  );
  return {
    configPath,
    configWritten,
    stateBranchChanged: write.changed || migrated,
    runId,
    state,
  };
}

export interface StartRunResult {
  runId: string;
  created: boolean;
  changed: boolean;
  state: PipelineState;
  index: RunIndex;
}

export async function startRun(
  deps: PipelineDeps,
  options: { runId?: string; rootIssue?: string | null; title?: string } = {},
): Promise<StartRunResult> {
  const now = (deps.now ?? defaultNow)();
  const { store, config } = deps;
  const rootIssueId = options.rootIssue?.trim() || config.root_issue?.trim() || null;
  const runId = options.runId?.trim()
    ? assertRunId(options.runId)
    : config.run_id?.trim()
      ? assertRunId(config.run_id)
      : assertRunId(`run-${rootIssueId ?? "local"}`);
  const index = await ensureRunsLayout(store, config, now);
  const existingState = await loadStateByRun(store, config, runId);
  if (existingState) {
    const currentIndex =
      index ?? (await loadRunIndex(store)) ?? makeRunIndex([], runId, now);
    return {
      runId,
      created: false,
      changed: false,
      state: existingState,
      index: currentIndex,
    };
  }
  const state = emptyState(config, rootIssueId, now, runId);
  const entry = buildRunEntry(state, 0);
  if (options.title && (!entry.title || entry.title === runId)) {
    entry.title = options.title;
  }
  const entries = [
    ...(index?.runs ?? []).filter((candidate) => candidate.id !== runId),
    entry,
  ];
  const nextIndex = makeRunIndex(entries, runId, now);
  const write = await store.writeFiles(
    [
      { path: runStateFile(runId), content: `${JSON.stringify(state, null, 2)}\n` },
      { path: RUNS_INDEX_FILE, content: `${JSON.stringify(nextIndex, null, 2)}\n` },
    ],
    `pipeline: start run ${runId}`,
  );
  return {
    runId,
    created: true,
    changed: write.changed,
    state,
    index: nextIndex,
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
    const statePresent = async (): Promise<{ ok: boolean; detail: string }> => {
      const index = await loadRunIndex(store);
      if (index) {
        return {
          ok: index.runs.length > 0,
          detail:
            index.runs.length > 0
              ? `${RUNS_INDEX_FILE} readable (${index.runs.length} runs)`
              : `${RUNS_INDEX_FILE} has no runs; run init/start`,
        };
      }
      const runStates = await store.listFiles(`${RUNS_DIR}/`);
      if (runStates.length > 0) {
        return { ok: true, detail: `${RUNS_DIR}/ readable (${runStates.length} files)` };
      }
      const legacy = await store.readText(config.state_file);
      if (legacy) {
        return { ok: true, detail: `${config.state_file} readable (legacy)` };
      }
      return { ok: false, detail: "state files missing; run init" };
    };
    if (store instanceof GitStateBranch) {
      const exists = await store.refExists();
      if (!exists) {
        checks.push({
          id: "state_branch",
          passed: false,
          detail: `${store.branch} missing; run init`,
        });
      } else {
        const stateCheck = await statePresent();
        checks.push({
          id: "state_branch",
          passed: stateCheck.ok,
          detail: exists ? `${store.branch} readable; ${stateCheck.detail}` : `${store.branch} missing; run init`,
        });
      }
    } else {
      const stateCheck = await statePresent();
      checks.push({ id: "state_branch", passed: stateCheck.ok, detail: stateCheck.detail });
    }
  } catch (error) {
    checks.push({ id: "state_branch", passed: false, detail: error instanceof Error ? error.message : String(error) });
  }

  // schema availability: zod export + sample fixtures
  try {
    const schemas = exportJsonSchemas();
    const keys = ["implementation", "review", "gate", "merge", "evidence_record"];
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
