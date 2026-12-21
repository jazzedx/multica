import { describe, expect, it } from "vitest";
import { defaultConfig } from "./config.ts";
import {
  advanceState,
  appendNodeEvidence,
  doctorPipeline,
  emptyState,
  ensureRunsLayout,
  gateNode,
  loadRunIndex,
  loadState,
  pipelineStateSchema,
  resumeState,
  startRun,
  syncState,
} from "./engine.ts";
import { appendToChain, verifyEvidenceChain } from "./evidence-chain.ts";
import type { EvidencePayload } from "./schemas.ts";
import { MemoryStateStore } from "./state-branch.ts";
import { FIXTURES_DIR, makeDeps, makeIssue, readFixture } from "./test-support.ts";

const NOW = "2026-12-20T10:00:00.000Z";
const ZERO_HASH = "0".repeat(64);

async function validPair(nodeId = "root"): Promise<{ raw: unknown[]; texts: string[] }> {
  const implementation = {
    ...((await readFixture("implementation")) as EvidencePayload),
    node_id: nodeId,
  } as EvidencePayload;
  const review = {
    ...((await readFixture("review")) as EvidencePayload),
    node_id: nodeId,
  } as EvidencePayload;
  const first = appendToChain([], implementation);
  const second = appendToChain([first], review);
  return {
    raw: [first, second],
    texts: [`${JSON.stringify(first, null, 2)}\n`, `${JSON.stringify(second, null, 2)}\n`],
  };
}

describe("multi-run state branch layout", () => {
  it("migrates legacy pipeline/state.json into runs/ without rewriting evidence and excludes dev runs", async () => {
    const config = defaultConfig({
      project: "流水线定制",
      workflow: "线性研发流水线",
      run_id: "run-m1-196",
      root_issue: "root",
    });
    const legacy = pipelineStateSchema.parse({
      ...emptyState(config, "root", NOW, "run-m1-196"),
      issues: {
        root: {
          id: "root",
          identifier: "MULT-196",
          title: "旧单运行记录",
          status: "done",
          status_category: "done",
          blocked_by: [],
        },
      },
      nodes: {
        root: {
          node_id: "root",
          issue_id: "root",
          identifier: "MULT-196",
          title: "旧单运行记录",
          status: "passed",
          updated_at: NOW,
        },
      },
    });
    const pair = await validPair();
    const devEvidence = '{"dev":true}\n';
    const store = new MemoryStateStore({
      "pipeline/state.json": `${JSON.stringify(legacy, null, 2)}\n`,
      "pipeline/workflow.yaml": "workflow:\n  id: legacy\n",
      "evidence/run-m1-196/root/1.json": pair.texts[0]!,
      "evidence/run-m1-196/root/2.json": pair.texts[1]!,
      "evidence/run-01a292df-62e1-796b-9256-79dfac734f9c/fake/1.json": devEvidence,
    });

    const index = await ensureRunsLayout(store, config, NOW);
    expect(index?.active_run).toBe("run-m1-196");
    expect(index?.runs.map((entry) => entry.id)).toEqual(["run-m1-196"]);
    expect(index?.runs[0]).toMatchObject({
      title: "旧单运行记录",
      status: "delivered",
      root_issue: "root",
      root_issue_identifier: "MULT-196",
      node_count: 1,
      evidence_count: 2,
    });

    expect(await store.readText("pipeline/state.json")).toBeNull();
    const migrated = JSON.parse((await store.readText("runs/run-m1-196/state.json")) ?? "null") as unknown;
    expect(migrated).toEqual(legacy);
    expect(await store.readText("evidence/run-m1-196/root/1.json")).toBe(pair.texts[0]);
    expect(await store.readText("evidence/run-m1-196/root/2.json")).toBe(pair.texts[1]);
    expect(await store.readText("evidence/run-01a292df-62e1-796b-9256-79dfac734f9c/fake/1.json")).toBe(devEvidence);
    expect(await store.readText("runs/run-01a292df-62e1-796b-9256-79dfac734f9c/state.json")).toBeNull();

    const chain = verifyEvidenceChain(pair.raw);
    expect(chain.valid).toBe(true);
    expect(chain.records).toHaveLength(2);

    const commits = store.commits;
    const again = await ensureRunsLayout(store, config, "2026-12-20T11:00:00.000Z");
    expect(again?.runs.map((entry) => entry.id)).toEqual(["run-m1-196"]);
    expect(store.commits).toBe(commits);
  });

  it("does not promote a dev-only legacy state into the formal runs index", async () => {
    const config = defaultConfig({ run_id: "run-01a292df-dev", root_issue: "root" });
    const legacy = emptyState(config, "root", NOW, "run-01a292df-dev");
    const store = new MemoryStateStore({
      "pipeline/state.json": `${JSON.stringify(legacy, null, 2)}\n`,
    });

    const index = await ensureRunsLayout(store, config, NOW);
    expect(index).toBeNull();
    expect(await loadRunIndex(store)).toBeNull();
    expect(store.commits).toBe(0);
  });

  it("starts a second run without overwriting the first run's state or evidence", async () => {
    const { deps, multica, store, config } = makeDeps({
      config: { run_id: "run-alpha", root_issue: "root-a", agents: { default: "agent-dev" } },
    });
    multica.addIssue(makeIssue("root-a", { identifier: "MULT-201", title: "第一条运行" }));
    await syncState(deps);
    const pair = await validPair("root-a");
    await store.writeFiles([
      { path: "evidence/run-alpha/root-a/1.json", content: pair.texts[0]! },
      { path: "evidence/run-alpha/root-a/2.json", content: pair.texts[1]! },
    ]);
    const alphaGate = await gateNode(deps, { node: "root-a", runId: "run-alpha", ci: { status: "success" } });
    expect(alphaGate.passed).toBe(true);
    const alphaStateBefore = await store.readText("runs/run-alpha/state.json");
    const alphaEvidenceBefore = await store.readText("evidence/run-alpha/root-a/1.json");

    const started = await startRun(deps, {
      runId: "run-beta",
      rootIssue: "root-b",
      title: "第二条运行",
    });
    expect(started.created).toBe(true);
    expect(started.state.run).toBe("run-beta");
    expect(started.state.root_issue).toBe("root-b");
    const indexAfterStart = await loadRunIndex(store);
    expect(indexAfterStart?.active_run).toBe("run-beta");
    expect(indexAfterStart?.runs.map((entry) => entry.id).sort()).toEqual(["run-alpha", "run-beta"]);
    expect(indexAfterStart?.runs.find((entry) => entry.id === "run-beta")).toMatchObject({
      title: "第二条运行",
      evidence_count: 0,
      node_count: 0,
    });
    expect(await store.readText("runs/run-alpha/state.json")).toBe(alphaStateBefore);
    expect(await store.readText("evidence/run-alpha/root-a/1.json")).toBe(alphaEvidenceBefore);

    const repeatStart = await startRun(deps, { runId: "run-beta", rootIssue: "root-b" });
    expect(repeatStart.created).toBe(false);
    expect(repeatStart.index.runs).toHaveLength(2);

    multica.addIssue(makeIssue("root-b", { identifier: "MULT-202", title: "第二条运行根" }), undefined);
    const betaSync = await syncState(deps, "root-b", "run-beta");
    expect(betaSync.state.root_issue).toBe("root-b");
    expect(betaSync.state.run).toBe("run-beta");
    const alphaAfterBeta = await loadState(store, config, "run-alpha");
    expect(alphaAfterBeta?.root_issue).toBe("root-a");
    expect(alphaAfterBeta?.issues["root-b"]).toBeUndefined();

    const betaPair = await validPair("root-b");
    await store.writeFiles([
      { path: "evidence/run-beta/root-b/1.json", content: betaPair.texts[0]! },
      { path: "evidence/run-beta/root-b/2.json", content: betaPair.texts[1]! },
    ]);
    const gate = await gateNode(deps, { node: "root-b", runId: "run-beta", ci: { status: "success" } });
    expect(gate.passed).toBe(true);
    const advanced = await advanceState(deps, { runId: "run-beta", ci: { status: "success" } });
    expect(advanced.state.nodes["root-b"]?.status).toBe("passed");
    expect(advanced.state.nodes["root-a"]).toBeUndefined();

    expect(await store.readText("runs/run-alpha/state.json")).toBe(alphaStateBefore);
    expect(await store.readText("evidence/run-alpha/root-a/1.json")).toBe(alphaEvidenceBefore);
    expect(await store.readText("evidence/run-alpha/root-a/2.json")).toBe(pair.texts[1]);
    expect(await store.readText("evidence/run-beta/root-b/3.json")).toContain('"type": "gate"');

    const indexAfterBeta = await loadRunIndex(store);
    expect(indexAfterBeta?.active_run).toBe("run-beta");
    expect(indexAfterBeta?.runs.find((entry) => entry.id === "run-alpha")).toMatchObject({
      status: "in_progress",
      evidence_count: 3,
    });
    expect(indexAfterBeta?.runs.find((entry) => entry.id === "run-beta")).toMatchObject({
      title: "第二条运行根",
      status: "delivered",
      node_count: 1,
      evidence_count: 3,
    });
    expect((await loadRunIndex(store))?.runs).toHaveLength(2);
  });

  it("targets an explicit run without moving active_run and keeps evidence chains per run", async () => {
    const { deps, multica, store, config } = makeDeps({
      config: { run_id: "run-one", root_issue: "root-one" },
    });
    multica.addIssue(makeIssue("root-one", { identifier: "MULT-1" }));
    await syncState(deps);
    await startRun(deps, { runId: "run-two", rootIssue: "root-two" });
    expect((await loadRunIndex(store))?.active_run).toBe("run-two");

    multica.addIssue(makeIssue("root-one", { identifier: "MULT-1", title: "更新后标题", status: "in_progress" }));
    const targeted = await syncState(deps, "root-one", "run-one");
    expect(targeted.state.run).toBe("run-one");
    expect(targeted.state.issues["root-one"]?.title).toBe("更新后标题");
    expect((await loadRunIndex(store))?.active_run).toBe("run-two");
    expect(await loadState(store, config, "run-two")).toMatchObject({ root_issue: "root-two" });

    const implementation = {
      ...((await readFixture("implementation")) as EvidencePayload),
      node_id: "shared-node",
    } as EvidencePayload;
    await appendNodeEvidence(deps, "run-one", "shared-node", implementation);
    await appendNodeEvidence(deps, "run-two", "shared-node", implementation);
    const one = JSON.parse((await store.readText("evidence/run-one/shared-node/1.json")) ?? "null") as { prev_hash: string };
    const two = JSON.parse((await store.readText("evidence/run-two/shared-node/1.json")) ?? "null") as { prev_hash: string };
    expect(one.prev_hash).toBe(ZERO_HASH);
    expect(two.prev_hash).toBe(ZERO_HASH);
    expect(verifyEvidenceChain([one]).valid).toBe(true);
    expect(verifyEvidenceChain([two]).valid).toBe(true);

    await expect(syncState(deps, "root-one", "run-missing")).rejects.toThrow("Unknown run: run-missing");
    await expect(startRun(deps, { runId: "run-01a292df-probe" })).rejects.toThrow(/reserved/);
    const status = await advanceState(deps, { runId: "run-one" });
    expect(status.exitCode).toBe(0);
    expect((await loadRunIndex(store))?.active_run).toBe("run-two");
  });

  it("resumes an explicit run without moving active_run or re-dispatching sibling runs", async () => {
    const { deps, multica, store } = makeDeps({
      config: {
        run_id: "run-alpha",
        root_issue: "root-a",
        agents: { "child-a": "agent-dev" },
      },
    });
    multica.addIssue(makeIssue("root-a", { identifier: "MULT-201", title: "第一条运行" }));
    multica.addIssue(
      makeIssue("child-a", { identifier: "MULT-202", parent_issue_id: "root-a" }),
      "root-a",
    );
    await syncState(deps);
    await startRun(deps, { runId: "run-beta", rootIssue: "root-b", title: "第二条运行" });
    const betaBefore = await store.readText("runs/run-beta/state.json");
    expect((await loadRunIndex(store))?.active_run).toBe("run-beta");

    const resumed = await resumeState(deps, { runId: "run-alpha" });
    expect(resumed.exitCode).toBe(0);
    expect(resumed.state.run).toBe("run-alpha");
    expect(resumed.state.nodes["child-a"]?.status).toBe("dispatched");
    expect(multica.assignCalls).toHaveLength(1);
    expect(multica.assignCalls[0]).toMatchObject({ id: "child-a", agentId: "agent-dev" });
    expect((await loadRunIndex(store))?.active_run).toBe("run-beta");
    expect(await store.readText("runs/run-beta/state.json")).toBe(betaBefore);

    const commits = store.commits;
    const again = await resumeState(deps, { runId: "run-alpha" });
    expect(again.changed).toBe(false);
    expect(multica.assignCalls).toHaveLength(1);
    expect(store.commits).toBe(commits);

    await expect(resumeState(deps, { runId: "run-missing" })).rejects.toThrow("Unknown run: run-missing");
  });

  it("doctor reports the multi-run index and accepts legacy state layout", async () => {
    const config = defaultConfig({
      run_id: "run-alpha",
      root_issue: "root-a",
      evidence_schema_dir: FIXTURES_DIR,
    });
    const alpha = emptyState(config, "root-a", NOW, "run-alpha");
    const beta = emptyState(config, "root-b", NOW, "run-beta");
    const store = new MemoryStateStore({
      "runs/index.json": JSON.stringify({
        version: 1,
        active_run: "run-beta",
        updated_at: NOW,
        runs: [
          {
            id: "run-alpha",
            title: "第一条运行",
            status: "in_progress",
            root_issue: "root-a",
            root_issue_identifier: "MULT-201",
            project: "流水线定制",
            workflow: "线性研发流水线",
            created_at: NOW,
            updated_at: NOW,
            node_count: 0,
            evidence_count: 0,
          },
          {
            id: "run-beta",
            title: "第二条运行",
            status: "in_progress",
            root_issue: "root-b",
            root_issue_identifier: "MULT-202",
            project: "流水线定制",
            workflow: "线性研发流水线",
            created_at: NOW,
            updated_at: NOW,
            node_count: 0,
            evidence_count: 0,
          },
        ],
      }),
      "runs/run-alpha/state.json": JSON.stringify(alpha),
      "runs/run-beta/state.json": JSON.stringify(beta),
    });
    const { deps } = makeDeps({ config, store });
    const multi = await doctorPipeline(deps);
    expect(multi.passed).toBe(true);
    expect(multi.checks.find((check) => check.id === "state_branch")?.detail).toContain(
      "runs/index.json readable (2 runs)",
    );

    const legacyStore = new MemoryStateStore({
      "pipeline/state.json": JSON.stringify(alpha),
    });
    const legacy = await doctorPipeline({ ...deps, store: legacyStore });
    expect(legacy.checks.find((check) => check.id === "state_branch")?.passed).toBe(true);
    expect(legacy.checks.find((check) => check.id === "state_branch")?.detail).toContain("pipeline/state.json");
  });
});
