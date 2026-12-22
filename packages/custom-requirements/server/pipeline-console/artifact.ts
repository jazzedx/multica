import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import {
  artifactKindForPath,
  type ArtifactEnvelope,
} from "../../pipeline-console/artifact-model";
import type { EvidenceDetail } from "../../pipeline-console/model";
import { loadConsoleEnvelope } from "./git";

const execFileAsync = promisify(execFile);

export const PRODUCT_REPO_ENV = "PIPELINE_CONSOLE_PRODUCT_REPO_PATH";
export const ARTIFACT_MAX_CHARS = 60000;
export const ARTIFACT_GIT_TIMEOUT_MS = 5000;
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const BRANCH_NAME_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+$/;
const MAX_CANDIDATE_REFS = 20;
const FALLBACK_HINT = "分支可能已更新，点击刷新重新读取";

/**
 * Product repo path used to read artifact bodies at an evidence commit. The
 * state repo path is the fallback because a local checkout holds both the
 * state branch and the product commits.
 */
export function resolveProductRepoPath(
  env: NodeJS.ProcessEnv = process.env,
  fallbackRepoPath: string,
): string {
  const configured = env[PRODUCT_REPO_ENV]?.trim();
  return path.resolve(configured || fallbackRepoPath);
}

function normalizeArtifactPath(value: string): string | null {
  const normalized = value.trim().replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.includes("\0")) return null;
  if (normalized.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return normalized;
}

function payloadStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

async function runGit(
  repoPath: string,
  args: string[],
): Promise<{ ok: true; stdout: string } | { ok: false; stderr: string }> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", repoPath, ...args], {
      encoding: "utf8",
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      timeout: ARTIFACT_GIT_TIMEOUT_MS,
    });
    return { ok: true, stdout };
  } catch (error) {
    const failure = error as { stderr?: string; message?: string };
    const firstLine =
      (failure.stderr ?? failure.message ?? "")
        .trim()
        .split(/\r?\n/)[0]
        ?.slice(0, 200) ?? "";
    return { ok: false, stderr: firstLine };
  }
}

export type ImplementationEvidenceLookup =
  | { ok: true; commit: string }
  | { ok: false; code: string; message: string };

export type ImplementationEvidenceMatch =
  | { ok: true; commit: string; evidence: EvidenceDetail }
  | { ok: false; code: string; message: string };

/**
 * Resolves the latest implementation evidence that declared the requested
 * file in `changed_files`. Only evidence-declared paths can be previewed, so
 * the route never exposes arbitrary repository files.
 */
export function findImplementationEvidenceMatch(input: {
  evidence: readonly EvidenceDetail[];
  nodeId: string;
  path: string;
}): ImplementationEvidenceMatch {
  const wanted = normalizeArtifactPath(input.path);
  if (!wanted) return { ok: false, code: "invalid_path", message: "文件路径无效" };
  const implementations = input.evidence
    .filter((item) => item.node_id === input.nodeId && item.type === "implementation")
    .slice()
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.seq - a.seq);
  if (implementations.length === 0) {
    return {
      ok: false,
      code: "evidence_missing",
      message: "该节点暂无实现证据，无法定位产物正文所在提交",
    };
  }
  for (const item of implementations) {
    const changed = payloadStringArray(item.payload.changed_files).map((file) =>
      file.replace(/\\/g, "/"),
    );
    if (!changed.includes(wanted)) continue;
    const commit = typeof item.payload.commit === "string" ? item.payload.commit.trim() : "";
    if (!COMMIT_PATTERN.test(commit)) {
      return { ok: false, code: "invalid_commit", message: "实现证据中的提交哈希无效" };
    }
    return { ok: true, commit, evidence: item };
  }
  return {
    ok: false,
    code: "path_not_allowed",
    message: "路径不在该节点实现证据的已声明变更文件中",
  };
}

export function findImplementationEvidenceCommit(input: {
  evidence: readonly EvidenceDetail[];
  nodeId: string;
  path: string;
}): ImplementationEvidenceLookup {
  const match = findImplementationEvidenceMatch(input);
  if (!match.ok) return match;
  return { ok: true, commit: match.commit };
}

async function readVersionAt(repoPath: string, commit: string, filePath: string): Promise<string> {
  const log = await runGit(repoPath, ["log", "-1", "--format=%cI", commit, "--", filePath]);
  if (log.ok && log.stdout.trim()) return log.stdout.trim();
  const show = await runGit(repoPath, ["show", "-s", "--format=%cI", commit]);
  return show.ok ? show.stdout.trim() : "";
}

async function readContentAt(
  repoPath: string,
  ref: string,
  filePath: string,
): Promise<string | null> {
  const result = await runGit(repoPath, ["show", `${ref}:${filePath}`]);
  return result.ok ? result.stdout : null;
}

function contentEnvelope(
  base: { path: string; kind: "markdown" | "text"; commit: string; ref: string; version_at: string },
  content: string,
  fallback: boolean,
  requestedCommit?: string,
): ArtifactEnvelope {
  const size = Buffer.byteLength(content, "utf8");
  const truncated = content.length > ARTIFACT_MAX_CHARS;
  return {
    available: true,
    path: base.path,
    commit: base.commit,
    ref: base.ref,
    kind: base.kind,
    content: truncated ? content.slice(0, ARTIFACT_MAX_CHARS) : content,
    truncated,
    size,
    version_at: base.version_at,
    fallback,
    ...(fallback && requestedCommit ? { requested_commit: requestedCommit } : {}),
  };
}

export async function readArtifactAtCommit(input: {
  repoPath: string;
  commit: string;
  path: string;
}): Promise<ArtifactEnvelope> {
  const filePath = normalizeArtifactPath(input.path);
  if (!filePath) return { available: false, code: "invalid_path", message: "文件路径无效" };
  if (!COMMIT_PATTERN.test(input.commit)) {
    return { available: false, code: "invalid_commit", message: "提交哈希无效" };
  }
  const kind = artifactKindForPath(filePath);
  if (!kind) {
    return {
      available: false,
      code: "unsupported",
      message: `暂不支持预览该文件类型：${filePath}`,
    };
  }
  const content = await readContentAt(input.repoPath, input.commit, filePath);
  if (content !== null) {
    const versionAt = await readVersionAt(input.repoPath, input.commit, filePath);
    return contentEnvelope(
      { path: filePath, kind, commit: input.commit, ref: input.commit, version_at: versionAt },
      content,
      false,
    );
  }
  const objectExists = await runGit(input.repoPath, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${input.commit}^{commit}`,
  ]);
  const reason = objectExists.ok ? "path_missing" : "commit_missing";
  const prefix = `无法读取提交 ${input.commit.slice(0, 8)} 中的 ${filePath}`;
  return {
    available: false,
    code: "not_found",
    reason,
    message: `${prefix}：提交或文件在当前产物仓库中不存在`,
    hint: FALLBACK_HINT,
    retryable: true,
  };
}

interface CandidateRef {
  ref: string;
  short: string;
  committedAt: string;
}

function shortRefName(ref: string): string {
  return ref.replace(/^refs\/remotes\/origin\//, "").replace(/^refs\/heads\//, "");
}

function isExcludedBranch(short: string, ref: string): boolean {
  if (!short) return true;
  if (short === "main" || short === "master") return true;
  if (short === "pipeline/state" || ref.endsWith("/HEAD")) return true;
  return false;
}

async function resolveRefCommit(repoPath: string, ref: string): Promise<string | null> {
  const result = await runGit(repoPath, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.ok ? result.stdout.trim() || null : null;
}

async function listBranchRefs(repoPath: string): Promise<CandidateRef[]> {
  const result = await runGit(repoPath, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname) %(committerdate:iso-strict)",
    "refs/heads",
    "refs/remotes/origin",
  ]);
  if (!result.ok) return [];
  const refs: CandidateRef[] = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const space = trimmed.indexOf(" ");
    const ref = space >= 0 ? trimmed.slice(0, space) : trimmed;
    const committedAt = space >= 0 ? trimmed.slice(space + 1).trim() : "";
    const short = shortRefName(ref);
    if (isExcludedBranch(short, ref)) continue;
    refs.push({ ref, short, committedAt });
  }
  return refs;
}

function explicitBranchNames(evidence: EvidenceDetail): string[] {
  const commands = Array.isArray(evidence.payload.commands)
    ? evidence.payload.commands
    : [];
  const names: string[] = [];
  for (const item of commands) {
    const cmd =
      item && typeof item === "object" && typeof (item as { cmd?: unknown }).cmd === "string"
        ? (item as { cmd: string }).cmd
        : "";
    if (!cmd) continue;
    const scriptMatch = /check-branch-name\.mjs\s+([A-Za-z0-9._/-]+)/.exec(cmd);
    if (scriptMatch?.[1] && BRANCH_NAME_PATTERN.test(scriptMatch[1])) names.push(scriptMatch[1]);
    for (const token of cmd.split(/\s+/)) {
      if (!BRANCH_NAME_PATTERN.test(token)) continue;
      if (token.startsWith("docs/") || token.startsWith("packages/") || token.startsWith("apps/")) {
        continue;
      }
      names.push(token);
    }
  }
  return names;
}

function issueNumberFrom(identifier: string): string {
  const match = /(\d+)/.exec(identifier);
  return match?.[1] ?? "";
}

/**
 * Builds the ordered fallback branch candidates: branches named by the
 * evidence commands first, then branches matching the node's issue number,
 * then other product branches by recency, and finally main/master.
 */
export async function collectCandidateRefs(input: {
  repoPath: string;
  evidence: EvidenceDetail;
  nodeIdentifier: string;
}): Promise<string[]> {
  const refs = await listBranchRefs(input.repoPath);
  const ordered: string[] = [];
  // Reserve the last slot for the main/master fallback so a busy branch list
  // cannot starve the trunk candidate.
  const maxProductRefs = MAX_CANDIDATE_REFS - 1;
  const push = (ref: string) => {
    if (ordered.length >= maxProductRefs) return;
    if (!ordered.includes(ref)) ordered.push(ref);
  };
  for (const name of explicitBranchNames(input.evidence)) {
    for (const candidate of [`refs/remotes/origin/${name}`, `refs/heads/${name}`]) {
      if (refs.some((item) => item.ref === candidate)) {
        push(candidate);
        break;
      }
    }
  }
  const issueNumber = issueNumberFrom(input.nodeIdentifier);
  if (issueNumber) {
    const pattern = new RegExp(`(?:^|[-_/])${issueNumber}(?:$|[-_/])`);
    for (const item of refs) {
      if (pattern.test(item.short)) push(item.ref);
    }
  }
  for (const item of refs) push(item.ref);
  for (const fallback of ["refs/remotes/origin/main", "refs/heads/main", "refs/heads/master"]) {
    if (ordered.length >= MAX_CANDIDATE_REFS) break;
    if (!ordered.includes(fallback) && (await resolveRefCommit(input.repoPath, fallback))) {
      ordered.push(fallback);
    }
  }
  return ordered;
}

export async function resolveArtifactFallback(input: {
  repoPath: string;
  evidence: EvidenceDetail;
  nodeIdentifier: string;
  path: string;
  kind: "markdown" | "text";
  requestedCommit: string;
}): Promise<ArtifactEnvelope> {
  const filePath = normalizeArtifactPath(input.path);
  if (!filePath) return { available: false, code: "invalid_path", message: "文件路径无效" };
  const candidates = await collectCandidateRefs({
    repoPath: input.repoPath,
    evidence: input.evidence,
    nodeIdentifier: input.nodeIdentifier,
  });
  for (const ref of candidates) {
    const tip = await resolveRefCommit(input.repoPath, ref);
    if (!tip) continue;
    const content = await readContentAt(input.repoPath, tip, filePath);
    if (content === null) continue;
    const versionAt = await readVersionAt(input.repoPath, tip, filePath);
    return contentEnvelope(
      { path: filePath, kind: input.kind, commit: tip, ref, version_at: versionAt },
      content,
      true,
      input.requestedCommit,
    );
  }
  const tried = candidates.length > 0 ? `已尝试 ${candidates.length} 个关联分支` : "无可用关联分支";
  return {
    available: false,
    code: "not_found",
    reason: candidates.length > 0 ? "no_candidate" : "no_candidate",
    message: `无法读取提交 ${input.requestedCommit.slice(0, 8)} 中的 ${filePath}，${tried}仍未找到该文件`,
    hint: FALLBACK_HINT,
    retryable: true,
  };
}

export interface LoadArtifactOptions {
  repoPath: string;
  branch?: string;
  productRepoPath?: string;
  mode?: string | null;
  runId: string;
  nodeId: string;
  path: string;
}

export async function loadArtifactEnvelope(options: LoadArtifactOptions): Promise<ArtifactEnvelope> {
  if (options.mode === "demo") {
    return {
      available: false,
      code: "demo_unsupported",
      message: "演示数据模式不读取真实仓库产物正文",
    };
  }
  const envelope = await loadConsoleEnvelope({
    mode: "live",
    repoPath: options.repoPath,
    branch: options.branch,
    run: options.runId,
  });
  if (!envelope.available) {
    return { available: false, code: envelope.code, message: envelope.message };
  }
  const snapshot = envelope.snapshot;
  if (!snapshot.runs.some((run) => run.id === options.runId)) {
    return { available: false, code: "run_not_found", message: `未找到运行 ${options.runId}` };
  }
  const lookup = findImplementationEvidenceMatch({
    evidence: snapshot.evidence,
    nodeId: options.nodeId,
    path: options.path,
  });
  if (!lookup.ok) return { available: false, code: lookup.code, message: lookup.message };
  const repoPath = options.productRepoPath
    ? path.resolve(options.productRepoPath)
    : path.resolve(options.repoPath);
  const primary = await readArtifactAtCommit({
    repoPath,
    commit: lookup.commit,
    path: options.path,
  });
  if (primary.available || primary.code !== "not_found") return primary;
  const normalizedPath = normalizeArtifactPath(options.path);
  if (!normalizedPath) return primary;
  const kind = artifactKindForPath(normalizedPath);
  if (!kind) return primary;
  const node = snapshot.nodes.find((candidate) => candidate.id === options.nodeId);
  const nodeIdentifier = node?.identifier || lookup.evidence.node_identifier || options.nodeId;
  return resolveArtifactFallback({
    repoPath,
    evidence: lookup.evidence,
    nodeIdentifier,
    path: normalizedPath,
    kind,
    requestedCommit: lookup.commit,
  });
}
