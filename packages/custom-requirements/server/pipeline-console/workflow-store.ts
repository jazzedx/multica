import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseYaml, stringifyYaml, type YamlValue } from "@multica/custom-omac/server/pipeline/yaml-lite";
import { DEMO_WORKFLOW_YAML } from "./fixture";
import {
  applyWorkflowStepsToMapping,
  parseWorkflowMappingToDefinition,
  renderWorkflowYaml,
  validateWorkflowSteps,
  type WorkflowDefinition,
  type WorkflowEnvelope,
  type WorkflowIssue,
  type WorkflowSaveResult,
  type WorkflowStep,
} from "../../pipeline-console/workflow-definition";

export const WORKFLOW_RELATIVE_PATH = "pipeline/workflow.yaml";
const WORKFLOW_FILE = "pipeline/workflow.yaml";

interface GitRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function runGit(
  cwd: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; input?: string } = {},
): Promise<GitRunResult> {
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

async function stateHead(repoPath: string, branch: string): Promise<string | null> {
  const result = await runGit(repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
  return result.ok && result.stdout.trim() ? result.stdout.trim() : null;
}

async function readStateFile(repoPath: string, branch: string, filePath: string): Promise<string | null> {
  const head = await stateHead(repoPath, branch);
  if (!head) return null;
  const result = await runGit(repoPath, ["show", `${head}:${filePath}`]);
  return result.ok ? result.stdout : null;
}

async function commitStateFile(
  repoPath: string,
  branch: string,
  parentSha: string,
  filePath: string,
  content: string,
  message: string,
): Promise<string> {
  const blob = await runGit(repoPath, ["hash-object", "-w", "--stdin"], { input: content });
  if (!blob.ok || !blob.stdout.trim()) {
    throw new Error(`无法写入 blob：${(blob.stderr || blob.stdout).trim()}`);
  }
  const name = await runGit(repoPath, ["config", "user.name"]);
  const email = await runGit(repoPath, ["config", "user.email"]);
  const identityEnv: Record<string, string> = {};
  if (!name.ok || !name.stdout.trim()) {
    identityEnv.GIT_AUTHOR_NAME = "pipeline";
    identityEnv.GIT_COMMITTER_NAME = "pipeline";
  }
  if (!email.ok || !email.stdout.trim()) {
    identityEnv.GIT_AUTHOR_EMAIL = "pipeline@local";
    identityEnv.GIT_COMMITTER_EMAIL = "pipeline@local";
  }
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "pipeline-workflow-index-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tempDir, "index") };
    const readTree = await runGit(repoPath, ["read-tree", parentSha], { env });
    if (!readTree.ok) throw new Error(`git read-tree 失败：${(readTree.stderr || readTree.stdout).trim()}`);
    const updateIndex = await runGit(
      repoPath,
      ["update-index", "--add", "--cacheinfo", `100644,${blob.stdout.trim()},${filePath}`],
      { env },
    );
    if (!updateIndex.ok) {
      throw new Error(`git update-index 失败：${(updateIndex.stderr || updateIndex.stdout).trim()}`);
    }
    const writeTree = await runGit(repoPath, ["write-tree"], { env });
    if (!writeTree.ok || !writeTree.stdout.trim()) {
      throw new Error(`git write-tree 失败：${(writeTree.stderr || writeTree.stdout).trim()}`);
    }
    const commit = await runGit(
      repoPath,
      ["commit-tree", writeTree.stdout.trim(), "-p", parentSha, "-m", message],
      { env: { ...env, ...identityEnv } },
    );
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

const DEMO_INSTRUCTIONS: Record<string, string> = {
  todo: "新需求进入待办，由负责人确认后进入 flow_design（方案设计）。进入下一状态时按工位要求产出证据。",
  flow_design:
    "输出方案设计：范围边界、技术方案、影响面与实施步骤。必须产出 implementation 证据并写入 pipeline/state 分支证据链。",
  station_7:
    "按已确认的方案实现代码与单元测试，记录变更文件与自测结果。必须产出 implementation 与独立 review 证据。",
  stage_4:
    "按验收标准执行业务场景测试与回归，记录用例、结果与缺陷。必须产出 implementation 与 review 证据。",
  flow_review:
    "人工审核交付物与测试结论，通过后进入代码合并。人工门禁统一用 multica issue wakeup 等待签认，评审评论按模板逐项签认。",
  flow_merge:
    "完成代码合并并记录合并结果与影响。必须产出 gate 证据与合并结果 evidence，按 squash 策略合并。",
  done: "流程完成，保留证据链与合并结果记录。",
  cancelled: "流程取消。",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function demoInstructionsFor(statusKey: string): string {
  return DEMO_INSTRUCTIONS[statusKey] ?? "";
}

export interface SaveWorkflowOptions {
  repoPath: string;
  branch: string;
  baseRevision?: string | null;
  workflowId: string;
  steps: WorkflowStep[];
}

function definitionFromYaml(
  yaml: string,
  options: { mode: "live" | "demo"; repo: string },
): WorkflowDefinition | null {
  let parsed: YamlValue;
  try {
    parsed = parseYaml(yaml);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const definition = parseWorkflowMappingToDefinition(parsed);
  if (!definition) return null;
  if (options.mode === "demo") {
    return {
      ...definition,
      source: "demo",
      editable: false,
      read_only_reason:
        "演示数据模式：仅预览演示工作流映射，不写回状态分支；切换到真实数据后可编辑并保存到 pipeline/workflow.yaml。",
      steps: definition.steps.map((step) => ({
        ...step,
        instructions: step.instructions || demoInstructionsFor(step.status_key),
      })),
    };
  }
  return definition;
}

/** Reads `pipeline/workflow.yaml` from the state branch into a definition envelope. */
export async function loadWorkflowEnvelope(options: {
  repoPath: string;
  branch: string;
  mode?: string | null;
}): Promise<WorkflowEnvelope> {
  const branch = options.branch;
  if (options.mode === "demo") {
    const definition = definitionFromYaml(DEMO_WORKFLOW_YAML, { mode: "demo", repo: "ps-harness-platform" });
    if (!definition) {
      return { available: false, code: "workflow_invalid", message: "演示工作流定义无法解析" };
    }
    return {
      available: true,
      repo: "ps-harness-platform",
      branch,
      revision: "run-m1-196",
      active_id: definition.id,
      workflows: [definition],
    };
  }
  const head = await stateHead(options.repoPath, branch);
  if (!head) {
    return {
      available: false,
      code: "state_branch_missing",
      message: `状态分支 ${branch} 不存在或仓库不可读：${options.repoPath}`,
    };
  }
  const raw = await readStateFile(options.repoPath, branch, WORKFLOW_FILE);
  if (!raw) {
    return {
      available: false,
      code: "workflow_missing",
      message: `状态分支 ${branch} 缺少 ${WORKFLOW_FILE}`,
    };
  }
  const definition = definitionFromYaml(raw, { mode: "live", repo: path.basename(options.repoPath) });
  if (!definition) {
    return {
      available: false,
      code: "workflow_invalid",
      message: `${WORKFLOW_FILE} 无法解析为工作流映射`,
    };
  }
  const editableNow: WorkflowDefinition = {
    ...definition,
    source: "state_branch",
    editable: true,
    read_only_reason: null,
    yaml: raw,
  };
  return {
    available: true,
    repo: path.basename(options.repoPath),
    branch,
    revision: head,
    active_id: editableNow.id,
    workflows: [editableNow],
  };
}

/**
 * Validates the edited steps and rewrites `pipeline/workflow.yaml` on the state
 * branch through git plumbing, keeping the rest of the mapping intact.
 */
export async function saveWorkflowDefinition(options: SaveWorkflowOptions): Promise<WorkflowSaveResult> {
  const validation = validateWorkflowSteps(options.steps);
  if (!validation.ok) {
    return {
      ok: false,
      stage: "validate",
      error: validation.errors.map((issue: WorkflowIssue) => issue.message).join("; "),
      errors: validation.errors,
    };
  }
  const head = await stateHead(options.repoPath, options.branch);
  if (!head) {
    return {
      ok: false,
      stage: "write",
      error: `状态分支 ${options.branch} 不存在，无法写回 ${WORKFLOW_FILE}`,
    };
  }
  if (options.baseRevision && options.baseRevision !== head) {
    return {
      ok: false,
      stage: "conflict",
      error: "工作流版本已被他人更新，请刷新后重试",
    };
  }
  const raw = await readStateFile(options.repoPath, options.branch, WORKFLOW_FILE);
  let currentMapping: Record<string, YamlValue>;
  try {
    const parsed = raw ? parseYaml(raw) : {};
    if (!isRecord(parsed)) throw new Error("workflow root is not a mapping");
    currentMapping = parsed as Record<string, YamlValue>;
  } catch (error) {
    return {
      ok: false,
      stage: "write",
      error: `读取现有 ${WORKFLOW_FILE} 失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const updatedMapping = applyWorkflowStepsToMapping(currentMapping, options.steps) as Record<
    string,
    YamlValue
  >;
  const nextYaml = stringifyYaml(updatedMapping);
  let commit: string;
  try {
    commit = await commitStateFile(
      options.repoPath,
      options.branch,
      head,
      WORKFLOW_FILE,
      nextYaml,
      `pipeline: update workflow ${options.workflowId || options.steps[0]?.status_key || "definition"}`,
    );
  } catch (error) {
    return {
      ok: false,
      stage: "write",
      error: `写入状态分支失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const parsedNext = parseWorkflowMappingToDefinition(updatedMapping as Record<string, unknown>);
  if (!parsedNext) {
    return { ok: false, stage: "write", error: "写回后的工作流映射无法解析" };
  }
  const workflow: WorkflowDefinition = {
    ...parsedNext,
    source: "state_branch",
    editable: true,
    read_only_reason: null,
    yaml: renderWorkflowYaml(parsedNext, options.steps),
  };
  return {
    ok: true,
    workflow,
    revision: commit,
  };
}

