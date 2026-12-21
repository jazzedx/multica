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
import { RemoteStateSync } from "./state-sync.ts";
import type { StateStore } from "./state-branch.ts";
import { LINEAR_PROJECT_ID, LINEAR_PROJECT_NAME, LINEAR_WORKFLOW_NAME, stationForStatus } from "./workflow.ts";

export const DEFAULT_WORKSPACE_ID = "205fddf1-bedc-4fec-8a8f-96666ebf896a";
export const DEFAULT_REVIEW_MEMBER_ID = "30dc0192-201a-4ca2-8435-622c1fd8ae24";
export const DEFAULT_BACKOFF_MS = 30_000;
export const DEFAULT_MAX_BACKOFF_MS = 15 * 60_000;
const MANUAL_GATE_WAIT_STATUSES = new Set(["flow_review"]);
const SKIPPED_ISSUE_STATUSES = new Set(["flow_review", "blocked", "done", "cancelled"]);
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
  runner?: ProcessRunner;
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

function lastRecordOfType<T extends EvidenceRecord["type"]>(
  records: readonly EvidenceRecord[],
  type: T,
): Extract<EvidenceRecord, { type: T }> | undefined {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index]!;
    if (record.type === type) return record as Extract<EvidenceRecord, { type: T }>;
  }
  return undefined;
}

function sameHashes(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function wakeupMatchesMember(record: WakeupRecord, memberId: string): boolean {
  const actorType = record.filter_actor_type ?? (record as Record<string, unknown>).filterActorType;
  const actorId = record.filter_actor_id ?? (record as Record<string, unknown>).filterActorId;
  if (actorType !== "member" || actorId !== memberId) return false;
  if (record.enabled === false) return false;
  if (record.disabled_at !== undefined && record.disabled_at !== null && record.disabled_at !== "") {
    return false;
  }
  const events = record.event_types ?? (record as Record<string, unknown>).eventTypes;
  if (Array.isArray(events) && events.length > 0 && !events.includes("comment.created")) return false;
  return true;
}

async function ensureManualGateWakeup(
  deps: PipelineDeps,
  state: PipelineState,
  issueId: string,
  now: string,
): Promise<{ state: PipelineState; created: boolean }> {
  const issue = state.issues[issueId];
  const status = issue?.status ?? "";
  if (!issue || !MANUAL_GATE_WAIT_STATUSES.has(status)) return { state, created: false };
  const station = stationForStatus(status);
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
    instruction: `人工门禁签认：${station.instructions}`,
  });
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
    const evidence = await readNodeEvidence(deps.store, deps.config, state.run, node.node_id);
    if (evidence.raw.length === 0) continue;
    const records: EvidenceRecord[] = [];
    for (const raw of evidence.raw) {
      const parsed = evidenceRecordSchema.safeParse(raw);
      if (parsed.success) records.push(parsed.data);
    }
    const implementation = lastRecordOfType(records, "implementation");
    const review = lastRecordOfType(records, "review");
    if (!implementation || !review) continue;
    const gate = lastRecordOfType(records, "gate");
    if (gate && sameHashes(gate.evidence_hashes, [implementation.hash, review.hash])) continue;
    const result = await gateNode(deps, {
      node: node.node_id,
      runId: state.run,
      timestamp: now,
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

async function processRun(
  deps: PipelineDeps,
  rootIssue: MulticaIssue,
  runId: string,
  now: string,
  emit: (record: DriverLogInput) => void,
): Promise<DriverRunOutcome> {
  const synced = await syncState(deps, rootIssue.id, runId);
  let state = synced.state;
  const issue = state.issues[rootIssue.id] ?? rootIssue;
  if (MANUAL_GATE_WAIT_STATUSES.has(issue.status)) {
    const ensured = await ensureManualGateWakeup(deps, state, rootIssue.id, now);
    state = ensured.state;
    emit({
      run: runId,
      action: "manual_gate",
      result: ensured.created ? "wakeup_created" : "waiting",
      exit_code: 0,
      issue: issue.identifier ?? issue.id,
    });
    return { runId, exitCode: 0, changed: ensured.created, actions: 0, skipped: "flow_review" };
  }
  if (SKIPPED_ISSUE_STATUSES.has(issue.status)) {
    return { runId, exitCode: 0, changed: false, actions: 0, skipped: issue.status };
  }

  await gateReadyNodes(deps, state, now, emit);
  const advanced = await advanceState(deps, { rootIssue: rootIssue.id, runId });
  const actionSummary = advanced.actions
    .map((action) => `${action.type}${action.detail ? `:${action.detail}` : ""}`)
    .join("; ")
    .slice(0, 500);
  if (advanced.changed || advanced.actions.length > 0 || advanced.exitCode !== 0) {
    emit({
      run: runId,
      action: "advance",
      result: advanced.exitCode === 20 ? "escalated" : advanced.changed ? "changed" : "noop",
      exit_code: advanced.exitCode,
      ...(actionSummary ? { detail: actionSummary } : {}),
    });
  }

  const latest = await loadStateByRun(deps.store, deps.config, runId);
  const latestIssue = latest?.issues[rootIssue.id];
  if (latest && latestIssue && MANUAL_GATE_WAIT_STATUSES.has(latestIssue.status)) {
    const ensured = await ensureManualGateWakeup(deps, latest, rootIssue.id, now);
    if (ensured.created) {
      emit({
        run: runId,
        action: "manual_gate",
        result: "wakeup_created",
        exit_code: 0,
        issue: latestIssue.identifier ?? latestIssue.id,
      });
    }
  }
  return {
    runId,
    exitCode: advanced.exitCode,
    changed: advanced.changed,
    actions: advanced.actions.length,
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

    const deps = createPipelineDeps({
      cwd: options.cwd,
      config: options.config,
      multica: options.multica,
      store: options.store,
      now,
    });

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
        const outcome = await processRun(deps, rootIssue, entry.id, currentNow, emit);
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

    emit({
      run: null,
      action: "tick",
      result: "ok",
      exit_code: 0,
      started: started.length,
      processed: runs.length,
      changed: runs.filter((run) => run.changed).length,
    });
    return { exitCode: 0, locked: false, started, runs, logs };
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
