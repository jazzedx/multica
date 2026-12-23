import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitStateBranch } from "@multica/custom-omac/server/pipeline/state-branch";
import { parseYaml } from "@multica/custom-omac/server/pipeline/yaml-lite";
import { DEMO_WORKFLOW_YAML } from "./fixture";
import { loadWorkflowEnvelope, saveWorkflowDefinition } from "./workflow-store";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

let repoDir = "";

beforeEach(async () => {
  repoDir = await mkdtemp(path.join(os.tmpdir(), "pipeline-workflow-test-"));
  git(repoDir, ["init", "-q", "-b", "main"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "user.name", "Test User"]);
  await writeFile(path.join(repoDir, "README.md"), "# test\n", "utf8");
  git(repoDir, ["add", "README.md"]);
  git(repoDir, ["commit", "-q", "-m", "initial"]);
  const store = new GitStateBranch({ cwd: repoDir, branch: "pipeline/state" });
  await store.writeFiles([{ path: "pipeline/workflow.yaml", content: DEMO_WORKFLOW_YAML }], "init state");
});

afterEach(async () => {
  await rm(repoDir, { recursive: true, force: true });
});

describe("workflow definition store", () => {
  it("loads the real workflow.yaml mapping from the state branch", async () => {
    const envelope = await loadWorkflowEnvelope({ repoPath: repoDir, branch: "pipeline/state", mode: "live" });
    expect(envelope.available).toBe(true);
    if (!envelope.available) return;
    expect(envelope.revision).toBeTruthy();
    expect(envelope.workflows).toHaveLength(1);
    const workflow = envelope.workflows[0]!;
    expect(workflow.id).toBe("da89fee1-c56e-4bed-9268-c93983a65692");
    expect(workflow.name).toBe("线性研发流水线");
    expect(workflow.editable).toBe(true);
    expect(workflow.source).toBe("state_branch");
    expect(workflow.steps.map((step) => step.status_key)).toEqual([
      "todo",
      "flow_design",
      "flow_design_review",
      "station_7",
      "stage_4",
      "flow_review",
      "flow_merge",
      "done",
      "cancelled",
    ]);
    expect(workflow.steps.find((step) => step.status_key === "flow_review")?.handler_type).toBe("member");
  });

  it("saves edited steps to the state branch and reflects them on reload", async () => {
    const before = await loadWorkflowEnvelope({ repoPath: repoDir, branch: "pipeline/state", mode: "live" });
    if (!before.available) throw new Error("workflow missing");
    const workflow = before.workflows[0]!;
    const edited = workflow.steps.map((step) =>
      step.status_key === "station_7"
        ? { ...step, instructions: "按新方案实现并补齐单元测试。", confirm_before_advance: false }
        : step,
    );
    const outcome = await saveWorkflowDefinition({
      repoPath: repoDir,
      branch: "pipeline/state",
      baseRevision: before.revision,
      workflowId: workflow.id,
      steps: edited,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.revision).not.toBe(before.revision);
    expect(outcome.workflow?.steps.find((step) => step.status_key === "station_7")?.instructions).toBe(
      "按新方案实现并补齐单元测试。",
    );

    const reloaded = await loadWorkflowEnvelope({ repoPath: repoDir, branch: "pipeline/state", mode: "live" });
    if (!reloaded.available) throw new Error("workflow missing after save");
    expect(reloaded.revision).toBe(outcome.revision);
    const step = reloaded.workflows[0]!.steps.find((item) => item.status_key === "station_7");
    expect(step?.instructions).toBe("按新方案实现并补齐单元测试。");
    expect(step?.confirm_before_advance).toBe(false);

    // The rest of the workflow mapping stays intact on the state branch.
    const raw = git(repoDir, ["show", "pipeline/state:pipeline/workflow.yaml"]);
    const mapping = parseYaml(raw) as Record<string, unknown>;
    expect(mapping.review_comment_template).toContain("人工门禁签认");
    expect(mapping.evidence).toBeTruthy();
  });

  it("rejects invalid steps and stale base revisions", async () => {
    const before = await loadWorkflowEnvelope({ repoPath: repoDir, branch: "pipeline/state", mode: "live" });
    if (!before.available) throw new Error("workflow missing");
    const workflow = before.workflows[0]!;

    const dangling = workflow.steps.map((step) =>
      step.status_key === "flow_design" ? { ...step, next_status_key: "ghost" } : step,
    );
    const invalid = await saveWorkflowDefinition({
      repoPath: repoDir,
      branch: "pipeline/state",
      baseRevision: before.revision,
      workflowId: workflow.id,
      steps: dangling,
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.stage).toBe("validate");
    expect(invalid.error).toContain("ghost");

    const conflict = await saveWorkflowDefinition({
      repoPath: repoDir,
      branch: "pipeline/state",
      baseRevision: "0".repeat(40),
      workflowId: workflow.id,
      steps: workflow.steps,
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.stage).toBe("conflict");
  });

  it("reports a missing state branch and serves demo data read-only", async () => {
    const missing = await loadWorkflowEnvelope({
      repoPath: repoDir,
      branch: "pipeline/missing",
      mode: "live",
    });
    expect(missing.available).toBe(false);
    if (!missing.available) expect(missing.code).toBe("state_branch_missing");

    const demo = await loadWorkflowEnvelope({
      repoPath: repoDir,
      branch: "pipeline/state",
      mode: "demo",
    });
    expect(demo.available).toBe(true);
    if (!demo.available) return;
    expect(demo.workflows[0]?.editable).toBe(false);
    expect(demo.workflows[0]?.source).toBe("demo");
    expect(demo.workflows[0]?.steps.find((step) => step.status_key === "flow_review")?.instructions).toContain(
      "人工审核",
    );
  });
});
