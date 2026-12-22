import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitStateBranch } from "@multica/custom-omac/server/pipeline/state-branch";
import { DEMO_EVIDENCE, DEMO_STATE, DEMO_WORKFLOW_YAML } from "./fixture";
import { loadConsoleEnvelope, loadLiveEnvelope } from "./git";
import {
  computeRecordHash,
  normalizeRunsSnapshot,
  type PipelineState,
} from "./normalize";

const ZERO_HASH = "0".repeat(64);
const repos: string[] = [];

async function createRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pipeline-console-multirun-"));
  repos.push(dir);
  execFileSync("git", ["-C", dir, "init", "-q"]);
  execFileSync("git", ["-C", dir, "config", "user.name", "Pipeline Test"]);
  execFileSync("git", ["-C", dir, "config", "user.email", "pipeline@test.local"]);
  return dir;
}

function secondState(): Record<string, unknown> {
  return {
    version: 1,
    run: "run-other",
    root_issue: "issue-b",
    project: "流水线定制",
    workflow: "线性研发流水线",
    created_at: "2026-12-21T08:00:00.000Z",
    updated_at: "2026-12-21T09:00:00.000Z",
    last_sync_at: "2026-12-21T09:00:00.000Z",
    issues: {
      "issue-b": {
        id: "issue-b",
        identifier: "MULT-300",
        title: "第二条真实运行",
        status: "in_progress",
        status_category: "in_progress",
        blocked_by: [],
      },
      "node-b": {
        id: "node-b",
        identifier: "MULT-301",
        title: "子节点 B",
        status: "in_progress",
        status_category: "in_progress",
        blocked_by: [],
      },
    },
    drift: [],
    nodes: {
      "node-b": {
        node_id: "node-b",
        issue_id: "node-b",
        identifier: "MULT-301",
        title: "子节点 B",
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
}

function secondEvidence(): Record<string, unknown> {
  const payload = {
    type: "implementation",
    node_id: "node-b",
    author: "dev-bot",
    commit: "abcdef123456",
    changed_files: ["packages/custom-requirements/pipeline-console/model.ts"],
    commands: [{ cmd: "true", exit_code: 0, stdout_hash: "0".repeat(64), tail: "" }],
    contract_refs: ["MULT-300"],
  };
  const record = { ...payload, prev_hash: ZERO_HASH };
  const hash = computeRecordHash(record);
  return {
    "evidence/run-other/node-b/1.json": { ...record, hash },
  };
}

function indexWith(ids: string[]): string {
  return JSON.stringify({
    version: 1,
    active_run: ids[ids.length - 1] ?? null,
    updated_at: "2026-12-21T09:00:00.000Z",
    runs: ids.map((id) => ({
      id,
      title: id === "run-other" ? "第二条真实运行" : "第一条运行",
      status: id === "run-other" ? "in_progress" : "escalated",
      root_issue: null,
      root_issue_identifier: "",
      project: "流水线定制",
      workflow: "线性研发流水线",
      created_at: "2026-12-20T10:00:00.000Z",
      updated_at: "2026-12-21T09:00:00.000Z",
      node_count: 0,
      evidence_count: 0,
    })),
  });
}

afterEach(async () => {
  for (const dir of repos.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("pipeline console multi-run snapshot", () => {
  it("loads runs/index.json plus every runs/<id>/state.json and per-run evidence", async () => {
    const dir = await createRepo();
    const store = new GitStateBranch({ cwd: dir, branch: "pipeline/state" });
    const files: Array<{ path: string; content: string }> = [
      { path: "pipeline/workflow.yaml", content: DEMO_WORKFLOW_YAML },
      { path: "runs/index.json", content: `${indexWith(["run-m1-196", "run-other"])}\n` },
      { path: "runs/run-m1-196/state.json", content: `${JSON.stringify(DEMO_STATE, null, 2)}\n` },
      { path: "runs/run-other/state.json", content: `${JSON.stringify(secondState(), null, 2)}\n` },
    ];
    for (const [evidencePath, record] of Object.entries(DEMO_EVIDENCE)) {
      files.push({ path: evidencePath, content: `${JSON.stringify(record, null, 2)}\n` });
    }
    for (const [evidencePath, record] of Object.entries(secondEvidence())) {
      files.push({ path: evidencePath, content: `${JSON.stringify(record, null, 2)}\n` });
    }
    await store.writeFiles(files, "seed multi-run state");

    const envelope = await loadLiveEnvelope({
      repoPath: dir,
      branch: "pipeline/state",
      now: Date.parse("2026-12-21T10:00:00.000Z"),
    });
    expect(envelope.available).toBe(true);
    if (!envelope.available) return;
    const { snapshot } = envelope;
    expect(snapshot.source.mode).toBe("live");
    expect(snapshot.source.state_branch_updated_at).toBeTruthy();
    expect(Number.isFinite(Date.parse(snapshot.source.state_branch_updated_at ?? ""))).toBe(true);
    expect(snapshot.runs).toHaveLength(2);
    expect(snapshot.runs.map((run) => run.id)).toEqual(["run-other", "run-m1-196"]);
    expect(snapshot.runs.find((run) => run.id === "run-m1-196")).toMatchObject({
      status: "escalated",
      retry_limit_exceeded: true,
    });
    expect(snapshot.runs.find((run) => run.id === "run-other")).toMatchObject({
      title: "第二条真实运行",
      status: "in_progress",
      root_issue: { identifier: "MULT-300" },
    });
    expect(snapshot.nodes).toHaveLength(7);
    expect(snapshot.evidence).toHaveLength(15);
    expect(snapshot.health.hash_chain_ok).toBe(true);
    expect(snapshot.health.hash_chain_verified).toBe(15);
    expect(snapshot.health.hash_chain_total).toBe(15);
    expect(snapshot.metrics.active_runs).toBe(1);
    expect(snapshot.metrics.waiting_confirmation).toBe(1);
    expect(snapshot.metrics.pass_rate_7d.manual).toBe(1);
    expect(snapshot.inbox.escalations[0]).toMatchObject({
      run_id: "run-m1-196",
      node_identifier: "MULT-201",
    });

    const filtered = await loadConsoleEnvelope({
      repoPath: dir,
      branch: "pipeline/state",
      run: "run-other",
      now: Date.parse("2026-12-21T10:00:00.000Z"),
    });
    expect(filtered.available).toBe(true);
    if (!filtered.available) return;
    expect(filtered.snapshot.runs.map((run) => run.id)).toEqual(["run-other"]);
  }, 60000);

  it("keeps reading the legacy pipeline/state.json structure while runs/ is absent", async () => {
    const dir = await createRepo();
    const store = new GitStateBranch({ cwd: dir, branch: "pipeline/state" });
    const files: Array<{ path: string; content: string }> = [
      { path: "pipeline/workflow.yaml", content: DEMO_WORKFLOW_YAML },
      { path: "pipeline/state.json", content: `${JSON.stringify(DEMO_STATE, null, 2)}\n` },
    ];
    for (const [evidencePath, record] of Object.entries(DEMO_EVIDENCE)) {
      files.push({ path: evidencePath, content: `${JSON.stringify(record, null, 2)}\n` });
    }
    await store.writeFiles(files, "seed legacy state");

    const envelope = await loadLiveEnvelope({ repoPath: dir, branch: "pipeline/state" });
    expect(envelope.available).toBe(true);
    if (!envelope.available) return;
    expect(envelope.snapshot.runs).toHaveLength(1);
    expect(envelope.snapshot.runs[0]?.id).toBe("run-m1-196");
    expect(envelope.snapshot.evidence).toHaveLength(14);
    expect(envelope.snapshot.health.hash_chain_ok).toBe(true);
  }, 60000);

  it("filters development test runs out of the live run list", async () => {
    const dir = await createRepo();
    const store = new GitStateBranch({ cwd: dir, branch: "pipeline/state" });
    const files: Array<{ path: string; content: string }> = [
      { path: "pipeline/workflow.yaml", content: DEMO_WORKFLOW_YAML },
      {
        path: "runs/index.json",
        content: `${indexWith(["run-01a292df-62e1-796b-9256-79dfac734f9c", "run-m1-196"])}\n`,
      },
      { path: "runs/run-m1-196/state.json", content: `${JSON.stringify(DEMO_STATE, null, 2)}\n` },
    ];
    for (const [evidencePath, record] of Object.entries(DEMO_EVIDENCE)) {
      files.push({ path: evidencePath, content: `${JSON.stringify(record, null, 2)}\n` });
    }
    await store.writeFiles(files, "seed dev + real runs");

    const envelope = await loadLiveEnvelope({ repoPath: dir, branch: "pipeline/state" });
    expect(envelope.available).toBe(true);
    if (!envelope.available) return;
    expect(envelope.snapshot.runs.map((run) => run.id)).toEqual(["run-m1-196"]);
  }, 60000);

  it("keeps node and evidence ids distinct when two runs reuse a node id", () => {
    const state = (run: string): PipelineState => ({
      version: 1,
      run,
      root_issue: "shared",
      project: "流水线定制",
      workflow: "线性研发流水线",
      created_at: "2026-12-21T08:00:00.000Z",
      updated_at: "2026-12-21T09:00:00.000Z",
      last_sync_at: "2026-12-21T09:00:00.000Z",
      issues: {
        shared: { id: "shared", identifier: "MULT-1", title: `运行 ${run}`, status: "in_progress", blocked_by: [] },
      },
      drift: [],
      nodes: {
        shared: {
          node_id: "shared",
          issue_id: "shared",
          identifier: "MULT-1",
          title: `节点 ${run}`,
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
          updated_at: "2026-12-21T09:00:00.000Z",
        },
      },
      dispatch: {},
      wakeups: {},
      escalations: [],
    });
    const evidenceFor = (run: string): Record<string, unknown> => {
      const payload = {
        type: "implementation",
        node_id: "shared",
        author: "dev-bot",
        commit: "abcdef123456",
        changed_files: ["packages/x.ts"],
        commands: [],
        contract_refs: [],
      };
      const record = { ...payload, prev_hash: ZERO_HASH };
      return {
        [`evidence/${run}/shared/1.json`]: { ...record, hash: computeRecordHash(record) },
      };
    };
    const snapshot = normalizeRunsSnapshot({
      runs: [
        { state: state("run-a"), evidence: evidenceFor("run-a") },
        { state: state("run-b"), evidence: evidenceFor("run-b") },
      ],
      workflowYaml: DEMO_WORKFLOW_YAML,
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-21T10:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
      now: Date.parse("2026-12-21T10:00:00.000Z"),
    });
    expect(snapshot.nodes).toHaveLength(2);
    expect(new Set(snapshot.nodes.map((node) => node.id)).size).toBe(2);
    for (const run of snapshot.runs) {
      const nodeId = snapshot.nodes.find((node) => node.id === run.node_ids[0])?.id;
      expect(nodeId?.startsWith(`${run.id}::`)).toBe(true);
    }
    expect(snapshot.evidence.every((item) => item.chain_ok)).toBe(true);
    expect(snapshot.health.hash_chain_verified).toBe(2);
  });

  it("clears a signed manual gate when live Issue status overrides the state branch", async () => {
    const dir = await createRepo();
    const store = new GitStateBranch({ cwd: dir, branch: "pipeline/state" });
    const state = {
      version: 1,
      run: "run-gate",
      root_issue: "issue-1",
      project: "流水线定制",
      workflow: "线性研发流水线",
      created_at: "2026-12-21T08:00:00.000Z",
      updated_at: "2026-12-21T09:00:00.000Z",
      last_sync_at: "2026-12-21T09:00:00.000Z",
      issues: {
        "issue-1": {
          id: "issue-1",
          identifier: "MULT-401",
          title: "待签认节点",
          status: "flow_design_review",
          status_category: "in_progress",
          blocked_by: [],
        },
      },
      drift: [],
      nodes: {
        "node-1": {
          node_id: "node-1",
          issue_id: "issue-1",
          identifier: "MULT-401",
          title: "待签认节点",
          deps: [],
          status: "dispatched",
          retries: 0,
          attempts: [],
          evidence_seq: 0,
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
      wakeups: {
        "node-1": {
          at: "2026-12-21T08:31:00.000Z",
          issue_id: "issue-1",
          status_key: "flow_design_review",
        },
      },
      escalations: [],
    };
    await store.writeFiles(
      [
        { path: "pipeline/workflow.yaml", content: DEMO_WORKFLOW_YAML },
        { path: "runs/index.json", content: `${indexWith(["run-gate"])}\n` },
        { path: "runs/run-gate/state.json", content: `${JSON.stringify(state, null, 2)}\n` },
      ],
      "seed manual gate state",
    );

    const before = await loadLiveEnvelope({ repoPath: dir, branch: "pipeline/state" });
    expect(before.available).toBe(true);
    if (!before.available) return;
    expect(before.snapshot.inbox.waiting_signoffs.map((item) => item.status_key)).toEqual([
      "flow_design_review",
    ]);

    const after = await loadLiveEnvelope({
      repoPath: dir,
      branch: "pipeline/state",
      issueStatusOverrides: { "issue-1": "station_7" },
    });
    expect(after.available).toBe(true);
    if (!after.available) return;
    expect(after.snapshot.inbox.waiting_signoffs).toHaveLength(0);
    expect(after.snapshot.nodes.find((node) => node.identifier === "MULT-401")).toMatchObject({
      station_key: "station_7",
      issue_status: "station_7",
    });
  }, 60000);

  it("uses the runs/index.json title until the root issue has its own title", () => {
    const state = {
      version: 1,
      run: "run-title-only",
      root_issue: "smoke-root",
      project: "",
      workflow: "",
      created_at: "2026-12-21T09:00:00.000Z",
      updated_at: "2026-12-21T09:00:00.000Z",
      last_sync_at: null,
      issues: {},
      drift: [],
      nodes: {},
      dispatch: {},
      wakeups: {},
      escalations: [],
    } as unknown as PipelineState;
    const snapshot = normalizeRunsSnapshot({
      runs: [{ state, evidence: {} }],
      runTitles: { "run-title-only": "MULT-212 新运行标题" },
      workflowYaml: DEMO_WORKFLOW_YAML,
      source: {
        mode: "live",
        repo: "test",
        state_branch: "pipeline/state",
        revision: "abc1234",
        synced_at: null,
        generated_at: "2026-12-21T10:00:00.000Z",
        workflow_file: "pipeline/workflow.yaml",
      },
      now: Date.parse("2026-12-21T10:00:00.000Z"),
    });
    expect(snapshot.runs[0]?.title).toBe("MULT-212 新运行标题");
  });
});
