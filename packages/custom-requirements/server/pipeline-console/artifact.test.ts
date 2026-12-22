import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitStateBranch } from "@multica/custom-omac/server/pipeline/state-branch";
import type { EvidenceDetail } from "../../pipeline-console/model";
import {
  ARTIFACT_MAX_CHARS,
  PRODUCT_REPO_ENV,
  collectCandidateRefs,
  findImplementationEvidenceCommit,
  loadArtifactEnvelope,
  readArtifactAtCommit,
  resolveArtifactFallback,
  resolveProductRepoPath,
} from "./artifact";
import { DEMO_WORKFLOW_YAML } from "./fixture";
import { loadDemoEnvelope } from "./git";
import { computeRecordHash, type PipelineState } from "./normalize";

const ZERO_HASH = "0".repeat(64);
const repos: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

async function initRepo(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  repos.push(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  return dir;
}

async function createProductRepo(files: Record<string, string>): Promise<{ dir: string; commit: string }> {
  const dir = await initRepo("pipeline-artifact-product-");
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(dir, relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "product commit"]);
  return { dir, commit: git(dir, ["rev-parse", "HEAD"]) };
}

function demoEvidence(overrides: Partial<EvidenceDetail>): EvidenceDetail {
  const envelope = loadDemoEnvelope(Date.parse("2026-12-20T12:00:00.000Z"));
  if (!envelope.available) throw new Error("demo unavailable");
  const base = envelope.snapshot.evidence.find((item) => item.type === "implementation");
  if (!base) throw new Error("demo implementation evidence missing");
  return { ...base, ...overrides };
}

afterEach(async () => {
  for (const dir of repos.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("artifact evidence lookup", () => {
  const nodeId = "node-a";
  const designPath = "docs/design.md";

  it("resolves the latest implementation evidence that declares the path", () => {
    const older = demoEvidence({
      id: "evidence/run/node-a/1.json",
      seq: 1,
      created_at: "2026-12-20T09:00:00.000Z",
      node_id: nodeId,
      payload: { type: "implementation", commit: "1111111", changed_files: [designPath] },
    });
    const newer = demoEvidence({
      id: "evidence/run/node-a/2.json",
      seq: 2,
      created_at: "2026-12-20T10:00:00.000Z",
      node_id: nodeId,
      payload: { type: "implementation", commit: "2222222", changed_files: [designPath] },
    });
    const otherNode = demoEvidence({
      id: "evidence/run/node-b/1.json",
      seq: 3,
      created_at: "2026-12-20T11:00:00.000Z",
      node_id: "node-b",
      payload: { type: "implementation", commit: "3333333", changed_files: [designPath] },
    });
    const review = demoEvidence({
      id: "evidence/run/node-a/4.json",
      seq: 4,
      created_at: "2026-12-20T12:00:00.000Z",
      type: "review",
      node_id: nodeId,
      payload: { type: "review", findings: [] },
    });

    expect(
      findImplementationEvidenceCommit({ evidence: [older, newer, otherNode, review], nodeId, path: designPath }),
    ).toEqual({ ok: true, commit: "2222222" });
    expect(
      findImplementationEvidenceCommit({ evidence: [older], nodeId, path: "docs/other.md" }),
    ).toMatchObject({ ok: false, code: "path_not_allowed" });
    expect(
      findImplementationEvidenceCommit({ evidence: [older, review], nodeId: "node-x", path: designPath }),
    ).toMatchObject({ ok: false, code: "evidence_missing" });
    expect(
      findImplementationEvidenceCommit({ evidence: [older], nodeId, path: "../secret.md" }),
    ).toMatchObject({ ok: false, code: "invalid_path" });

    const invalidCommit = demoEvidence({
      node_id: nodeId,
      payload: { type: "implementation", commit: "not-a-sha", changed_files: [designPath] },
    });
    expect(
      findImplementationEvidenceCommit({ evidence: [invalidCommit], nodeId, path: designPath }),
    ).toMatchObject({ ok: false, code: "invalid_commit" });
  });
});

describe("artifact content reader", () => {
  it("reads declared files at a commit and rejects unsupported or missing ones", async () => {
    const { dir, commit } = await createProductRepo({
      "docs/design.md": "# 设计稿\n\n正文\n",
      "src/app.ts": "export const value = 1;\n",
      "assets/logo.png": "not-really-an-image",
      "notes/long.txt": "x".repeat(ARTIFACT_MAX_CHARS + 10),
    });

    expect(await readArtifactAtCommit({ repoPath: dir, commit, path: "docs/design.md" })).toMatchObject({
      available: true,
      path: "docs/design.md",
      commit,
      kind: "markdown",
      content: "# 设计稿\n\n正文\n",
      truncated: false,
    });
    expect(await readArtifactAtCommit({ repoPath: dir, commit, path: "src/app.ts" })).toMatchObject({
      available: true,
      kind: "text",
      content: "export const value = 1;\n",
    });
    expect(await readArtifactAtCommit({ repoPath: dir, commit, path: "assets/logo.png" })).toMatchObject({
      available: false,
      code: "unsupported",
    });
    expect(await readArtifactAtCommit({ repoPath: dir, commit, path: "docs/missing.md" })).toMatchObject({
      available: false,
      code: "not_found",
    });
    expect(await readArtifactAtCommit({ repoPath: dir, commit, path: "../secret.md" })).toMatchObject({
      available: false,
      code: "invalid_path",
    });
    expect(await readArtifactAtCommit({ repoPath: dir, commit: "not-a-sha", path: "docs/design.md" })).toMatchObject({
      available: false,
      code: "invalid_commit",
    });

    const long = await readArtifactAtCommit({ repoPath: dir, commit, path: "notes/long.txt" });
    expect(long.available).toBe(true);
    if (long.available) {
      expect(long.truncated).toBe(true);
      expect(long.content.length).toBe(ARTIFACT_MAX_CHARS);
    }
  });

  it("resolves the product repo from env with a fallback to the state repo", () => {
    expect(resolveProductRepoPath({ [PRODUCT_REPO_ENV]: " /tmp/product " }, "/tmp/state")).toBe(
      path.resolve("/tmp/product"),
    );
    expect(resolveProductRepoPath({}, "/tmp/state")).toBe(path.resolve("/tmp/state"));
  });
});

describe("artifact envelope loader", () => {
  it("rejects demo mode without touching repositories", async () => {
    const envelope = await loadArtifactEnvelope({
      repoPath: path.join(os.tmpdir(), "pipeline-artifact-missing"),
      mode: "demo",
      runId: "run-artifact",
      nodeId: "node-a",
      path: "docs/design.md",
    });
    expect(envelope).toMatchObject({ available: false, code: "demo_unsupported" });
  });

  it("loads a declared artifact from the product repository for a live run", async () => {
    const product = await createProductRepo({ "docs/design.md": "# 设计稿\n\n正文\n" });
    const stateRepo = await initRepo("pipeline-artifact-state-");
    const state: PipelineState = {
      version: 1,
      run: "run-artifact",
      root_issue: "issue-root",
      project: "流水线定制",
      workflow: "线性研发流水线",
      created_at: "2026-12-21T08:00:00.000Z",
      updated_at: "2026-12-21T09:00:00.000Z",
      last_sync_at: "2026-12-21T09:00:00.000Z",
      issues: {
        "issue-root": {
          id: "issue-root",
          identifier: "MULT-400",
          title: "产物预览测试",
          status: "in_progress",
          status_category: "in_progress",
          blocked_by: [],
        },
        "node-a": {
          id: "node-a",
          identifier: "MULT-401",
          title: "节点 A",
          status: "in_progress",
          status_category: "in_progress",
          blocked_by: [],
        },
      },
      drift: [],
      nodes: {
        "node-a": {
          node_id: "node-a",
          issue_id: "node-a",
          identifier: "MULT-401",
          title: "节点 A",
          deps: [],
          status: "dispatched",
          retries: 0,
          attempts: [],
          evidence_seq: 1,
          last_gate_hash: null,
          last_gate_verdict: null,
          handled_gate_hash: null,
          dispatched_at: "2026-12-21T08:30:00.000Z",
          merge_commit: null,
          merge_pr_url: null,
          updated_at: "2026-12-21T08:30:00.000Z",
        },
      },
      dispatch: {},
      wakeups: {},
      escalations: [],
    };
    const payload = {
      type: "implementation",
      node_id: "node-a",
      author: "DevBot",
      commit: product.commit,
      changed_files: ["docs/design.md"],
      commands: [{ cmd: "git diff --check", exit_code: 0, stdout_hash: "0".repeat(64), tail: "" }],
      contract_refs: ["MULT-401"],
    };
    const record = { ...payload, prev_hash: ZERO_HASH };
    const evidenceRecord = { ...record, hash: computeRecordHash(record) };
    const index = {
      version: 1,
      active_run: "run-artifact",
      updated_at: "2026-12-21T09:00:00.000Z",
      runs: [{ id: "run-artifact", title: "产物预览测试" }],
    };
    const store = new GitStateBranch({ cwd: stateRepo, branch: "pipeline/state" });
    await store.writeFiles(
      [
        { path: "pipeline/workflow.yaml", content: DEMO_WORKFLOW_YAML },
        { path: "runs/index.json", content: `${JSON.stringify(index, null, 2)}\n` },
        { path: "runs/run-artifact/state.json", content: `${JSON.stringify(state, null, 2)}\n` },
        { path: "evidence/run-artifact/node-a/1.json", content: `${JSON.stringify(evidenceRecord, null, 2)}\n` },
      ],
      "seed artifact state",
    );

    const envelope = await loadArtifactEnvelope({
      repoPath: stateRepo,
      branch: "pipeline/state",
      productRepoPath: product.dir,
      mode: "live",
      runId: "run-artifact",
      nodeId: "node-a",
      path: "docs/design.md",
    });
    expect(envelope).toMatchObject({
      available: true,
      path: "docs/design.md",
      commit: product.commit,
      kind: "markdown",
      content: "# 设计稿\n\n正文\n",
      truncated: false,
    });

    expect(
      await loadArtifactEnvelope({
        repoPath: stateRepo,
        branch: "pipeline/state",
        productRepoPath: product.dir,
        mode: "live",
        runId: "run-artifact",
        nodeId: "node-a",
        path: "docs/other.md",
      }),
    ).toMatchObject({ available: false, code: "path_not_allowed" });

    expect(
      await loadArtifactEnvelope({
        repoPath: stateRepo,
        branch: "pipeline/state",
        productRepoPath: product.dir,
        mode: "live",
        runId: "run-missing",
        nodeId: "node-a",
        path: "docs/design.md",
      }),
    ).toMatchObject({ available: false, code: "run_not_found" });

    // Without the product repo mapping the state repo does not contain the commit.
    expect(
      await loadArtifactEnvelope({
        repoPath: stateRepo,
        branch: "pipeline/state",
        mode: "live",
        runId: "run-artifact",
        nodeId: "node-a",
        path: "docs/design.md",
      }),
    ).toMatchObject({ available: false, code: "not_found" });
  }, 60000);
});

describe("artifact fallback and error contract", () => {
  async function setupFallback(options: {
    branches?: Record<string, Record<string, string>>;
    mainFiles?: Record<string, string>;
    commands?: string[];
  }) {
    const product = await createProductRepo(
      options.mainFiles ?? {
        "docs/design.md": "# main 版本\n",
        "docs/branch-only.md": "# main 补充\n",
      },
    );
    for (const [branch, files] of Object.entries(options.branches ?? {})) {
      git(product.dir, ["checkout", "-q", "main"]);
      git(product.dir, ["checkout", "-q", "-b", branch]);
      for (const [relative, content] of Object.entries(files)) {
        const absolute = path.join(product.dir, relative);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, content);
      }
      git(product.dir, ["add", "-A"]);
      git(product.dir, ["commit", "-q", "-m", `branch ${branch}`]);
    }
    git(product.dir, ["checkout", "-q", "main"]);

    const stateRepo = await initRepo("pipeline-artifact-fallback-");
    const missingCommit = "a".repeat(40);
    const state: PipelineState = {
      version: 1,
      run: "run-artifact",
      root_issue: "issue-root",
      project: "流水线定制",
      workflow: "线性研发流水线",
      created_at: "2026-12-21T08:00:00.000Z",
      updated_at: "2026-12-21T09:00:00.000Z",
      last_sync_at: "2026-12-21T09:00:00.000Z",
      issues: {
        "node-a": {
          id: "node-a",
          identifier: "MULT-236",
          title: "节点 A",
          status: "flow_design_review",
          status_category: "in_progress",
          blocked_by: [],
        },
      },
      drift: [],
      nodes: {
        "node-a": {
          node_id: "node-a",
          issue_id: "node-a",
          identifier: "MULT-236",
          title: "节点 A",
          deps: [],
          status: "dispatched",
          retries: 0,
          attempts: [],
          evidence_seq: 1,
          last_gate_hash: null,
          last_gate_verdict: null,
          handled_gate_hash: null,
          dispatched_at: "2026-12-21T08:30:00.000Z",
          merge_commit: null,
          merge_pr_url: null,
          updated_at: "2026-12-21T08:30:00.000Z",
        },
      },
      dispatch: {},
      wakeups: {},
      escalations: [],
    };
    const payload = {
      type: "implementation",
      node_id: "node-a",
      author: "FlowDesigner",
      commit: missingCommit,
      changed_files: ["docs/design.md"],
      commands: (options.commands ?? []).map((cmd) => ({
        cmd,
        exit_code: 0,
        stdout_hash: "0".repeat(64),
        tail: "",
      })),
      contract_refs: ["MULT-236"],
    };
    const record = { ...payload, prev_hash: ZERO_HASH };
    const evidenceRecord = { ...record, hash: computeRecordHash(record) };
    const index = {
      version: 1,
      active_run: "run-artifact",
      updated_at: "2026-12-21T09:00:00.000Z",
      runs: [{ id: "run-artifact", title: "回退测试" }],
    };
    const store = new GitStateBranch({ cwd: stateRepo, branch: "pipeline/state" });
    await store.writeFiles(
      [
        { path: "pipeline/workflow.yaml", content: DEMO_WORKFLOW_YAML },
        { path: "runs/index.json", content: `${JSON.stringify(index, null, 2)}\n` },
        { path: "runs/run-artifact/state.json", content: `${JSON.stringify(state, null, 2)}\n` },
        { path: "evidence/run-artifact/node-a/1.json", content: `${JSON.stringify(evidenceRecord, null, 2)}\n` },
      ],
      "seed fallback state",
    );
    return { product, stateRepo, missingCommit };
  }

  it("falls back to the issue-number branch when the evidence commit is missing", async () => {
    const { product, stateRepo, missingCommit } = await setupFallback({
      branches: {
        "xuhaibo/fea_236": { "docs/design.md": "# 分支最新版本\n" },
        "xuhaibo/fea_999": { "docs/design.md": "# 无关分支\n" },
      },
    });
    const envelope = await loadArtifactEnvelope({
      repoPath: stateRepo,
      branch: "pipeline/state",
      productRepoPath: product.dir,
      mode: "live",
      runId: "run-artifact",
      nodeId: "node-a",
      path: "docs/design.md",
    });
    expect(envelope).toMatchObject({
      available: true,
      path: "docs/design.md",
      fallback: true,
      requested_commit: missingCommit,
      ref: "refs/heads/xuhaibo/fea_236",
      kind: "markdown",
      content: "# 分支最新版本\n",
    });
    if (envelope.available) {
      expect(envelope.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(envelope.version_at).not.toBe("");
    }
  }, 60000);

  it("prefers the branch named in evidence commands over other candidates", async () => {
    const { product, stateRepo } = await setupFallback({
      branches: {
        "xuhaibo/fea_236": { "docs/design.md": "# 编号分支\n" },
        "xuhaibo/fea_236-fix": { "docs/design.md": "# 命令分支\n" },
      },
      commands: ["node scripts/check-branch-name.mjs xuhaibo/fea_236-fix"],
    });
    const envelope = await loadArtifactEnvelope({
      repoPath: stateRepo,
      branch: "pipeline/state",
      productRepoPath: product.dir,
      mode: "live",
      runId: "run-artifact",
      nodeId: "node-a",
      path: "docs/design.md",
    });
    expect(envelope).toMatchObject({
      available: true,
      fallback: true,
      ref: "refs/heads/xuhaibo/fea_236-fix",
      content: "# 命令分支\n",
    });
  }, 60000);

  it("rejects undeclared paths without attempting fallback", async () => {
    const { product, stateRepo } = await setupFallback({
      mainFiles: {
        "docs/design.md": "# main 版本\n",
        "docs/branch-only.md": "# main 补充\n",
      },
    });
    const envelope = await loadArtifactEnvelope({
      repoPath: stateRepo,
      branch: "pipeline/state",
      productRepoPath: product.dir,
      mode: "live",
      runId: "run-artifact",
      nodeId: "node-a",
      path: "docs/branch-only.md",
    });
    expect(envelope).toMatchObject({ available: false, code: "path_not_allowed" });
  }, 60000);

  it("returns an actionable not_found error with hint and retryable when no candidate has the file", async () => {
    const { product, stateRepo, missingCommit } = await setupFallback({
      mainFiles: { "docs/unrelated.md": "# 无目标文件\n" },
      branches: { "xuhaibo/fea_236": { "docs/other.md": "# 无关\n" } },
    });
    const envelope = await loadArtifactEnvelope({
      repoPath: stateRepo,
      branch: "pipeline/state",
      productRepoPath: product.dir,
      mode: "live",
      runId: "run-artifact",
      nodeId: "node-a",
      path: "docs/design.md",
    });
    expect(envelope).toMatchObject({
      available: false,
      code: "not_found",
      reason: "no_candidate",
      retryable: true,
      hint: expect.stringContaining("刷新"),
    });
    if (!envelope.available) {
      expect(envelope.message).toContain(missingCommit.slice(0, 8));
      expect(envelope.message).toContain("docs/design.md");
      expect(envelope.message).not.toContain(product.dir);
      expect(envelope.message).not.toContain(stateRepo);
    }
  }, 60000);

  it("reserves a candidate slot for the trunk fallback when more than 20 branches exist", async () => {
    const product = await initRepo("pipeline-artifact-many-branches-");
    repos.push(product);
    await mkdir(path.join(product, "docs"), { recursive: true });
    await writeFile(path.join(product, "docs", "seed.md"), "# seed\n");
    git(product, ["add", "docs"]);
    git(product, ["commit", "-q", "-m", "seed"]);
    for (let index = 0; index < 22; index += 1) {
      const branch = `xuhaibo/fea_${300 + index}`;
      git(product, ["checkout", "-q", "-b", branch]);
      await writeFile(path.join(product, "docs", `branch-${index}.md`), `# branch ${index}\n`);
      git(product, ["add", "-A"]);
      git(product, ["commit", "-q", "-m", `branch ${index}`]);
    }
    git(product, ["checkout", "-q", "main"]);
    await mkdir(path.join(product, "docs"), { recursive: true });
    await writeFile(path.join(product, "docs", "design.md"), "# 主干版本\n");
    git(product, ["add", "-A"]);
    git(product, ["commit", "-q", "-m", "main design"]);
    const mainCommit = git(product, ["rev-parse", "HEAD"]);

    const evidence = demoEvidence({
      node_id: "node-a",
      node_identifier: "MULT-238",
      payload: {
        type: "implementation",
        node_id: "node-a",
        author: "FlowDeveloper",
        commit: "a".repeat(40),
        changed_files: ["docs/design.md"],
        commands: [],
      },
    });
    const candidates = await collectCandidateRefs({
      repoPath: product,
      evidence,
      nodeIdentifier: "MULT-238",
    });
    expect(candidates.length).toBeLessThanOrEqual(20);
    expect(candidates[candidates.length - 1]).toBe("refs/heads/main");

    const fallback = await resolveArtifactFallback({
      repoPath: product,
      evidence,
      nodeIdentifier: "MULT-238",
      path: "docs/design.md",
      kind: "markdown",
      requestedCommit: "a".repeat(40),
    });
    expect(fallback).toMatchObject({
      available: true,
      fallback: true,
      ref: "refs/heads/main",
      commit: mainCommit,
      content: "# 主干版本\n",
    });
  }, 60000);
});
