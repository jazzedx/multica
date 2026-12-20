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
): Promise<GitDecisionResult> {
  const ref = `refs/heads/${branch}`;
  const filePath = `decisions/${id}.json`;
  const content = `${JSON.stringify(record, null, 2)}\n`;
  const parent = await runGit(repoPath, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (!parent.ok || !parent.stdout.trim()) {
    throw new Error(`状态分支 ${branch} 不存在或不可读：${repoPath}`);
  }
  const parentSha = parent.stdout.trim();
  const existing = await runGit(repoPath, ["show", `${parentSha}:${filePath}`]);
  if (existing.ok) {
    return { path: filePath, commit: parentSha, created: false };
  }
  const blob = await runGit(repoPath, ["hash-object", "-w", "--stdin"], { input: content });
  if (!blob.ok || !blob.stdout.trim()) {
    throw new Error(`无法写入决策 blob：${(blob.stderr || blob.stdout).trim()}`);
  }
  const blobSha = blob.stdout.trim();
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "pipeline-decision-index-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tempDir, "index") };
    const readTree = await runGit(repoPath, ["read-tree", parentSha], { env });
    if (!readTree.ok) throw new Error(`git read-tree 失败：${(readTree.stderr || readTree.stdout).trim()}`);
    const updateIndex = await runGit(
      repoPath,
      ["update-index", "--add", "--cacheinfo", `100644,${blobSha},${filePath}`],
      { env },
    );
    if (!updateIndex.ok) {
      throw new Error(`git update-index 失败：${(updateIndex.stderr || updateIndex.stdout).trim()}`);
    }
    const writeTree = await runGit(repoPath, ["write-tree"], { env });
    if (!writeTree.ok || !writeTree.stdout.trim()) {
      throw new Error(`git write-tree 失败：${(writeTree.stderr || writeTree.stdout).trim()}`);
    }
    const treeSha = writeTree.stdout.trim();
    const commit = await runGit(repoPath, [
      "commit-tree",
      treeSha,
      "-p",
      parentSha,
      "-m",
      `pipeline: decision ${id} (${record.kind} ${record.node_identifier})`,
    ]);
    if (!commit.ok || !commit.stdout.trim()) {
      throw new Error(`git commit-tree 失败：${(commit.stderr || commit.stdout).trim()}`);
    }
    const commitSha = commit.stdout.trim();
    const updateRef = await runGit(repoPath, ["update-ref", ref, commitSha, parentSha]);
    if (!updateRef.ok) {
      throw new Error(`git update-ref 失败（状态分支可能已被并发更新）：${(updateRef.stderr || updateRef.stdout).trim()}`);
    }
    return { path: filePath, commit: commitSha, created: true };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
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
  let file: GitDecisionResult;
  try {
    file = await appendDecisionFile(options.repoPath, options.branch, id, composed.record);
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
  if (composed.statusUpdate) {
    try {
      await port.updateIssueStatus(composed.statusUpdate.issue_id, composed.statusUpdate.status);
    } catch (error) {
      return {
        ok: false,
        stage: "status",
        decision,
        comment: composed.comment,
        git_commit: file.commit,
        error: `决策记录与评论已写入，但状态更新为 ${composed.statusUpdate.status} 失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  return {
    ok: true,
    decision,
    comment: composed.comment,
    status_updated: composed.statusUpdate?.status ?? null,
    git_commit: file.commit,
  };
}
