import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { SnapshotEnvelope } from "../../pipeline-console/model";
import { DEMO_EVIDENCE, DEMO_FILE_TIMES, DEMO_STATE, DEMO_WORKFLOW_YAML } from "./fixture";
import { normalizeSnapshot, type PipelineState } from "./normalize";

const execFileAsync = promisify(execFile);

export const DEFAULT_STATE_BRANCH = "pipeline/state";
export const DEFAULT_STATE_FILE = "pipeline/state.json";
export const DEFAULT_WORKFLOW_FILE = "pipeline/workflow.yaml";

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
  const stateText = await source.readText(DEFAULT_STATE_FILE);
  if (!stateText) {
    return {
      available: false,
      code: "state_invalid",
      message: `状态分支 ${branch} 缺少 ${DEFAULT_STATE_FILE}`,
    };
  }
  let state: PipelineState;
  try {
    const parsed: unknown = JSON.parse(stateText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("state root is not an object");
    state = parsed as PipelineState;
  } catch (error) {
    return {
      available: false,
      code: "state_invalid",
      message: `无法解析 ${DEFAULT_STATE_FILE}：${error instanceof Error ? error.message : "格式错误"}`,
    };
  }
  const workflowYaml = await source.readText(DEFAULT_WORKFLOW_FILE);
  const stateRun = typeof state.run === "string" && state.run.trim() ? state.run.trim() : null;
  const evidencePrefix = stateRun ? `evidence/${stateRun}/` : "evidence/";
  const evidencePaths = await source.listFiles(evidencePrefix);
  const evidence: Record<string, unknown> = {};
  for (const evidencePath of evidencePaths) {
    if (!/^evidence\/run-[^/]+\/.+\/\d+\.json$/.test(evidencePath)) continue;
    const text = await source.readText(evidencePath);
    if (text === null) continue;
    try {
      evidence[evidencePath] = JSON.parse(text);
    } catch {
      evidence[evidencePath] = { type: "implementation", parse_error: true, path: evidencePath };
    }
  }
  const decisionPaths = await source.listFiles("decisions/");
  const decisions: Record<string, unknown> = {};
  for (const decisionPath of decisionPaths) {
    if (!/^decisions\/[^/]+\.json$/.test(decisionPath)) continue;
    const text = await source.readText(decisionPath);
    if (text === null) continue;
    try {
      decisions[decisionPath] = JSON.parse(text);
    } catch {
      // A malformed decision record is ignored rather than breaking the snapshot.
    }
  }
  const fileTimes = await source.fileTimes("evidence/");
  const snapshot = normalizeSnapshot({
    state,
    workflowYaml,
    evidence,
    decisions,
    fileTimes,
    source: {
      mode: "live",
      repo: source.repoLabel,
      state_branch: branch,
      revision: head.sha,
      synced_at: typeof state.last_sync_at === "string" ? state.last_sync_at : null,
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
    source: {
      mode: "demo",
      repo: "ps-harness-platform",
      state_branch: DEFAULT_STATE_BRANCH,
      revision: "run-m1-196",
      synced_at: "2026-12-20T11:22:19.759Z",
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
  return {
    available: true,
    snapshot: { ...envelope.snapshot, runs: filtered },
  };
}
