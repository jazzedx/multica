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
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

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

export type ImplementationEvidenceLookup =
  | { ok: true; commit: string }
  | { ok: false; code: string; message: string };

/**
 * Resolves the commit of the latest implementation evidence that declared the
 * requested file in `changed_files`. Only evidence-declared paths can be
 * previewed, so the route never exposes arbitrary repository files.
 */
export function findImplementationEvidenceCommit(input: {
  evidence: readonly EvidenceDetail[];
  nodeId: string;
  path: string;
}): ImplementationEvidenceLookup {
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
    return { ok: true, commit };
  }
  return {
    ok: false,
    code: "path_not_allowed",
    message: "路径不在该节点实现证据的已声明变更文件中",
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
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", input.repoPath, "show", `${input.commit}:${filePath}`],
      { encoding: "utf8", maxBuffer: GIT_MAX_BUFFER, windowsHide: true },
    );
    const size = Buffer.byteLength(stdout, "utf8");
    const truncated = stdout.length > ARTIFACT_MAX_CHARS;
    return {
      available: true,
      path: filePath,
      commit: input.commit,
      kind,
      content: truncated ? stdout.slice(0, ARTIFACT_MAX_CHARS) : stdout,
      truncated,
      size,
    };
  } catch (error) {
    const failure = error as { stderr?: string; message?: string };
    const firstLine =
      (failure.stderr ?? failure.message ?? "")
        .trim()
        .split(/\r?\n/)[0]
        ?.slice(0, 200) ?? "";
    const prefix = `无法读取 ${input.commit.slice(0, 8)} 中的 ${filePath}`;
    return {
      available: false,
      code: "not_found",
      message: firstLine ? `${prefix}：${firstLine}` : prefix,
    };
  }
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
  const lookup = findImplementationEvidenceCommit({
    evidence: snapshot.evidence,
    nodeId: options.nodeId,
    path: options.path,
  });
  if (!lookup.ok) return { available: false, code: lookup.code, message: lookup.message };
  const repoPath = options.productRepoPath
    ? path.resolve(options.productRepoPath)
    : path.resolve(options.repoPath);
  return readArtifactAtCommit({ repoPath, commit: lookup.commit, path: options.path });
}
