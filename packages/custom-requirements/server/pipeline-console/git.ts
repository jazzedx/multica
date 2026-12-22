import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ConsoleDirectory, SnapshotEnvelope } from "../../pipeline-console/model";
import { defaultConfig } from "@multica/custom-omac/server/pipeline/config";
import { readPipelineConfig } from "./config-store";
import { DEMO_EVIDENCE, DEMO_FILE_TIMES, DEMO_STATE, DEMO_WORKFLOW_YAML } from "./fixture";
import {
  normalizeRunsSnapshot,
  normalizeSnapshot,
  type AssigneeDirectory,
  type PathAllowlistInfo,
  type PipelineState,
  type RunSnapshotInput,
} from "./normalize";

const execFileAsync = promisify(execFile);

export const DEFAULT_STATE_BRANCH = "pipeline/state";
export const DEFAULT_STATE_FILE = "pipeline/state.json";
export const DEFAULT_RUNS_INDEX_FILE = "runs/index.json";
export const DEFAULT_WORKFLOW_FILE = "pipeline/workflow.yaml";
const EXCLUDED_DEV_RUN_PREFIX = "run-01a292df-";

export interface GitHead {
  sha: string;
  date: string;
}

/** Minimal read-only view of a git repository's state branch. */
export interface StateBranchSource {
  repoLabel: string;
  branch: string;
  readText(filePath: string): Promise<string | null>;
  listFiles(prefix: string): Promise<string[]>;
  head(): Promise<GitHead | null>;
  fileTimes(prefix: string): Promise<Record<string, string>>;
}

async function runGit(repoPath: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("git", ["-C", repoPath, ...args], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout, stderr };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: failure.stdout ?? "", stderr: failure.stderr ?? failure.message ?? "" };
  }
}

export function createGitSource(repoPath: string, branch = DEFAULT_STATE_BRANCH): StateBranchSource {
  const ref = `refs/heads/${branch}`;
  const repoLabel = path.basename(repoPath);
  return {
    repoLabel,
    branch,
    async readText(filePath: string) {
      const result = await runGit(repoPath, ["show", `${ref}:${filePath}`]);
      return result.ok ? result.stdout : null;
    },
    async listFiles(prefix: string) {
      const args = ["ls-tree", "-r", "--name-only", ref];
      if (prefix) args.push(prefix);
      const result = await runGit(repoPath, args);
      if (!result.ok) return [];
      return result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    },
    async head() {
      const sha = await runGit(repoPath, ["rev-parse", "--verify", "--quiet", ref]);
      if (!sha.ok || !sha.stdout.trim()) return null;
      const date = await runGit(repoPath, ["log", "-1", "--format=%cI", ref]);
      return { sha: sha.stdout.trim(), date: date.ok ? date.stdout.trim() : "" };
    },
    async fileTimes(prefix: string) {
      const result = await runGit(repoPath, [
        "log",
        "--format=__%cI",
        "--name-only",
        ref,
        "--",
        prefix,
      ]);
      const times: Record<string, string> = {};
      if (!result.ok) return times;
      let current: string | null = null;
      for (const line of result.stdout.split(/\r?\n/)) {
        if (line.startsWith("__")) {
          current = line.slice(2).trim();
          continue;
        }
        const filePath = line.trim();
        if (filePath && current && !times[filePath]) times[filePath] = current;
      }
      return times;
    },
  };
}

export function findRepoRoot(start: string): string {
  let current = path.resolve(start);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(path.join(current, ".git"))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(start);
}

export function resolveConsoleConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): { repoPath: string; branch: string } {
  const configured = env.PIPELINE_CONSOLE_REPO_PATH?.trim() || env.MULTICA_PIPELINE_CONSOLE_REPO?.trim();
  const branch = env.PIPELINE_CONSOLE_STATE_BRANCH?.trim() || DEFAULT_STATE_BRANCH;
  return {
    repoPath: configured ? path.resolve(configured) : findRepoRoot(cwd),
    branch,
  };
}

export interface LoadLiveOptions {
  repoPath: string;
  branch?: string;
  now?: number;
  /** Live Multica Issue statuses by Issue id, used to override state-branch facts. */
  issueStatusOverrides?: Readonly<Record<string, string>>;
  /** Workspace member/agent display names keyed by ID, used for readable task assignees. */
  assigneeNames?: AssigneeDirectory;
  /** Structured member/agent directory attached to the snapshot for candidate lists. */
  directory?: ConsoleDirectory;
}

function applyIssueStatusOverrides(
  state: PipelineState,
  overrides: Readonly<Record<string, string>>,
): PipelineState {
  const issues = state.issues;
  if (!issues) return state;
  let changed = false;
  const nextIssues = { ...issues };
  for (const [issueId, issue] of Object.entries(issues)) {
    const override = overrides[issueId];
    if (!override || !issue || issue.status === override) continue;
    nextIssues[issueId] = { ...issue, status: override };
    changed = true;
  }
  return changed ? { ...state, issues: nextIssues } : state;
}

function parseRunIndexEntries(
  text: string,
): Array<{ id: string; title: string }> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rawRuns = (parsed as { runs?: unknown }).runs;
    if (!Array.isArray(rawRuns)) return [];
    const entries: Array<{ id: string; title: string }> = [];
    for (const entry of rawRuns) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const id = (entry as { id?: unknown }).id;
      if (typeof id !== "string" || !id.trim()) continue;
      if (id.startsWith(EXCLUDED_DEV_RUN_PREFIX)) continue;
      if (entries.some((candidate) => candidate.id === id)) continue;
      const title = (entry as { title?: unknown }).title;
      entries.push({ id, title: typeof title === "string" ? title : "" });
    }
    return entries;
  } catch {
    return null;
  }
}

async function readRunEvidence(
  source: StateBranchSource,
  runId: string,
): Promise<Record<string, unknown>> {
  const prefix = `evidence/${runId}/`;
  const paths = await source.listFiles(prefix);
  const evidence: Record<string, unknown> = {};
  for (const rawPath of paths) {
    const evidencePath = rawPath.replace(/\\/g, "/");
    if (!evidencePath.startsWith(prefix)) continue;
    if (!/^[^/]+\/\d+\.json$/.test(evidencePath.slice(prefix.length))) continue;
    const text = await source.readText(evidencePath);
    if (text === null) continue;
    try {
      evidence[evidencePath] = JSON.parse(text);
    } catch {
      evidence[evidencePath] = { type: "implementation", parse_error: true, path: evidencePath };
    }
  }
  return evidence;
}

async function readDecisions(source: StateBranchSource): Promise<Record<string, unknown>> {
  const decisionPaths = await source.listFiles("decisions/");
  const decisions: Record<string, unknown> = {};
  for (const rawPath of decisionPaths) {
    const decisionPath = rawPath.replace(/\\/g, "/");
    if (!/^decisions\/[^/]+\.json$/.test(decisionPath)) continue;
    const text = await source.readText(decisionPath);
    if (text === null) continue;
    try {
      decisions[decisionPath] = JSON.parse(text);
    } catch {
      // A malformed decision record is ignored rather than breaking the snapshot.
    }
  }
  return decisions;
}

async function readPathAllowlist(repoPath: string): Promise<PathAllowlistInfo> {
  const result = await readPipelineConfig(repoPath);
  if (!result.ok) {
    return {
      paths: [],
      status: "unavailable",
      note: `.pipeline/config.yaml 不可读：${result.message}`,
    };
  }
  return {
    paths: result.config.gate.path_allowlist,
    status: result.exists ? "configured" : "default",
    note: result.exists
      ? `来自 .pipeline/config.yaml（${result.path}）`
      : "未配置 .pipeline/config.yaml，使用控制循环默认白名单",
  };
}

/** Reads the state branch and normalizes it; never fabricates a successful snapshot. */
export async function loadLiveEnvelope(options: LoadLiveOptions): Promise<SnapshotEnvelope> {
  const branch = options.branch || DEFAULT_STATE_BRANCH;
  const source = createGitSource(options.repoPath, branch);
  const head = await source.head();
  if (!head) {
    return {
      available: false,
      code: "state_branch_missing",
      message: `状态分支 ${branch} 不存在或仓库不可读：${options.repoPath}`,
    };
  }

  const runStates: Array<{ runId: string; state: PipelineState }> = [];
  const runTitles: Record<string, string> = {};
  const indexText = await source.readText(DEFAULT_RUNS_INDEX_FILE);
  if (indexText !== null) {
    const entries = parseRunIndexEntries(indexText);
    if (entries === null) {
      return {
        available: false,
        code: "state_invalid",
        message: `无法解析 ${DEFAULT_RUNS_INDEX_FILE}：格式错误`,
      };
    }
    for (const entry of entries) {
      const runId = entry.id;
      if (entry.title) runTitles[runId] = entry.title;
      const statePath = `runs/${runId}/state.json`;
      const stateText = await source.readText(statePath);
      if (stateText === null) {
        return {
          available: false,
          code: "state_invalid",
          message: `状态分支 ${branch} 缺少 ${statePath}`,
        };
      }
      try {
        const parsed: unknown = JSON.parse(stateText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("state root is not an object");
        }
        runStates.push({ runId, state: parsed as PipelineState });
      } catch (error) {
        return {
          available: false,
          code: "state_invalid",
          message: `无法解析 ${statePath}：${error instanceof Error ? error.message : "格式错误"}`,
        };
      }
    }
  } else {
    const stateText = await source.readText(DEFAULT_STATE_FILE);
    if (!stateText) {
      return {
        available: false,
        code: "state_invalid",
        message: `状态分支 ${branch} 缺少 ${DEFAULT_RUNS_INDEX_FILE} 与 ${DEFAULT_STATE_FILE}`,
      };
    }
    try {
      const parsed: unknown = JSON.parse(stateText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("state root is not an object");
      }
      const state = parsed as PipelineState;
      const runId =
        typeof state.run === "string" && state.run.trim() ? state.run.trim() : "run";
      if (!runId.startsWith(EXCLUDED_DEV_RUN_PREFIX)) {
        runStates.push({ runId, state });
      }
    } catch (error) {
      return {
        available: false,
        code: "state_invalid",
        message: `无法解析 ${DEFAULT_STATE_FILE}：${error instanceof Error ? error.message : "格式错误"}`,
      };
    }
  }

  const workflowYaml = await source.readText(DEFAULT_WORKFLOW_FILE);
  const decisions = await readDecisions(source);
  const fileTimes = await source.fileTimes("evidence/");
  const overrides = options.issueStatusOverrides;
  if (overrides && Object.keys(overrides).length > 0) {
    for (const item of runStates) {
      item.state = applyIssueStatusOverrides(item.state, overrides);
    }
  }
  const pathAllowlist = await readPathAllowlist(options.repoPath);
  const runs: RunSnapshotInput[] = [];
  for (const item of runStates) {
    runs.push({ state: item.state, evidence: await readRunEvidence(source, item.runId) });
  }
  const syncTimes = runStates
    .map((item) => (typeof item.state.last_sync_at === "string" ? item.state.last_sync_at : null))
    .filter((value): value is string => Boolean(value))
    .sort();
  const snapshot = normalizeRunsSnapshot({
    runs,
    runTitles,
    workflowYaml,
    decisions,
    fileTimes,
    pathAllowlist,
    ...(options.assigneeNames ? { assigneeNames: options.assigneeNames } : {}),
    ...(options.directory ? { directory: options.directory } : {}),
    source: {
      mode: "live",
      repo: source.repoLabel,
      state_branch: branch,
      revision: head.sha,
      synced_at: syncTimes[syncTimes.length - 1] ?? null,
      state_branch_updated_at: head.date || null,
      generated_at: new Date(options.now ?? Date.now()).toISOString(),
      workflow_file: DEFAULT_WORKFLOW_FILE,
    },
    now: options.now,
  });
  return { available: true, snapshot };
}

/** Bundled run-m1-196 evidence snapshot; labeled demo and never shadows live data. */
export function loadDemoEnvelope(now: number = Date.now()): SnapshotEnvelope {
  const snapshot = normalizeSnapshot({
    state: DEMO_STATE as PipelineState,
    workflowYaml: DEMO_WORKFLOW_YAML,
    evidence: DEMO_EVIDENCE,
    fileTimes: DEMO_FILE_TIMES,
    pathAllowlist: {
      paths: defaultConfig().gate.path_allowlist,
      status: "default",
      note: "演示数据使用控制循环默认白名单",
    },
    source: {
      mode: "demo",
      repo: "ps-harness-platform",
      state_branch: DEFAULT_STATE_BRANCH,
      revision: "run-m1-196",
      synced_at: "2026-12-20T11:22:19.759Z",
      state_branch_updated_at: "2026-12-20T11:22:19.759Z",
      generated_at: new Date(now).toISOString(),
      workflow_file: DEFAULT_WORKFLOW_FILE,
    },
    facts: {
      initiator: "XHB",
    },
    now,
  });
  // Keep the demo revision readable at its full length instead of the hash prefix.
  snapshot.source.revision_short = "run-m1-196";
  return { available: true, snapshot };
}

export interface LoadConsoleOptions extends LoadLiveOptions {
  mode?: string | null;
  run?: string | null;
  issue?: string | null;
}

export async function loadConsoleEnvelope(options: LoadConsoleOptions): Promise<SnapshotEnvelope> {
  const envelope =
    options.mode === "demo"
      ? loadDemoEnvelope(options.now)
      : await loadLiveEnvelope(options);
  if (!envelope.available) return envelope;
  const run = options.run?.trim();
  const issue = options.issue?.trim();
  if (!run && !issue) return envelope;
  const filtered = envelope.snapshot.runs.filter(
    (item) => (run && item.id === run) || (issue && (item.root_issue.id === issue || item.root_issue.identifier === issue)),
  );
  const runIds = new Set(filtered.map((item) => item.id));
  return {
    available: true,
    snapshot: {
      ...envelope.snapshot,
      runs: filtered,
      my_tasks: envelope.snapshot.my_tasks.filter((task) => runIds.has(task.run_id)),
    },
  };
}
