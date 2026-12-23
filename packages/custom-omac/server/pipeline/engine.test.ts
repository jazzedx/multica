import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  advanceState,
  appendNodeEvidence,
  computeReadyNodes,
  doctorPipeline,
  gateNode,
  initPipeline,
  resumeState,
  syncState,
} from "./engine.ts";
import { appendToChain, verifyEvidenceChain } from "./evidence-chain.ts";
import type { EvidencePayload } from "./schemas.ts";
import { MemoryStateStore } from "./state-branch.ts";
import { FIXTURES_DIR, makeDeps, makeIssue, readFixture } from "./test-support.ts";
import { parseManualSignoff } from "./workflow.ts";

async function seedNodeEvidence(
  store: MemoryStateStore,
  nodeId: string,
  options: { review?: Partial<EvidencePayload>; implementation?: Partial<EvidencePayload> } = {},
): Promise<{ implementation: EvidencePayload; review: EvidencePayload; hashes: string[] }> {
  const implementation = {
    ...((await readFixture("implementation")) as EvidencePayload),
    ...options.implementation,
    node_id: nodeId,
  } as EvidencePayload;
  const review = {
    ...((await readFixture("review")) as EvidencePayload),
    ...options.review,
    node_id: nodeId,
  } as EvidencePayload;
  const first = appendToChain([], implementation);
  const second = appendToChain([first], review);
  await store.writeFiles([
    { path: `evidence/run-test/${nodeId}/1.json`, content: `${JSON.stringify(first, null, 2)}\n` },
    { path: `evidence/run-test/${nodeId}/2.json`, content: `${JSON.stringify(second, null, 2)}\n` },
  ]);
  return { implementation, review, hashes: [first.hash, second.hash] };
}

describe("pipeline engine: sync", () => {
  it("aligns facts, records drift and is idempotent on repeated runs", async () => {
    const { deps, multica, store } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    multica.addIssue(makeIssue("child-a", { identifier: "MULT-2", parent_issue_id: "root" }), "root");
    multica.addIssue(
      makeIssue("child-b", { identifier: "MULT-3", parent_issue_id: "root", blocked_by: ["child-a"] }),
      "root",
    );

    const first = await syncState(deps);
    expect(first.changed).toBe(true);
    expect(first.drift.filter((entry) => entry.field === "created")).toHaveLength(3);
    expect(first.state.nodes["child-a"]?.deps).toEqual([]);
    expect(first.state.nodes["child-b"]?.deps).toEqual(["child-a"]);
    expect(store.commits).toBe(1);

    const second = await syncState(deps);
    expect(second.changed).toBe(false);
    expect(second.drift).toEqual([]);
    expect(store.commits).toBe(1);
    expect(second.state.drift).toHaveLength(first.state.drift.length);

    multica.setStatus("child-a", "in_progress");
    const third = await syncState(deps);
    expect(third.changed).toBe(true);
    expect(third.drift).toEqual([
      {
        at: "2026-12-20T10:00:00.000Z",
        issue_id: "child-a",
        field: "status",
        before: "todo",
        after: "in_progress",
      },
    ]);
    expect(store.commits).toBe(2);

    const fourth = await syncState(deps);
    expect(fourth.changed).toBe(false);
    expect(store.commits).toBe(2);
  });

  it("refreshes child blocked_by from issue get when the children summary omits it", async () => {
    const { deps, multica } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    multica.addIssue(makeIssue("a", { identifier: "MULT-2", parent_issue_id: "root" }), "root");
    multica.addIssue(
      makeIssue("b", { identifier: "MULT-3", parent_issue_id: "root", blocked_by: ["a"] }),
      "root",
    );
    const originalChildren = multica.issueChildren.bind(multica);
    multica.issueChildren = async (id: string) =>
      (await originalChildren(id)).map((issue) => ({ ...issue, blocked_by: [] }));

    const synced = await syncState(deps);
    expect(synced.state.nodes.b?.deps).toEqual(["a"]);
    expect(computeReadyNodes(synced.state, 2).map((node) => node.node_id)).toEqual(["a"]);
  });

  it("treats a root issue without children as a single node", async () => {
    const { deps, multica } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-9" }));
    const synced = await syncState(deps);
    expect(Object.keys(synced.state.nodes)).toEqual(["root"]);
    expect(synced.state.nodes.root?.identifier).toBe("MULT-9");
  });
});

describe("pipeline engine: ready node computation", () => {
  it("respects DAG dependencies, ordering and max_parallel", async () => {
    const { deps, multica } = makeDeps({ config: { max_parallel: 1 } });
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    multica.addIssue(makeIssue("a", { identifier: "MULT-a", parent_issue_id: "root" }), "root");
    multica.addIssue(
      makeIssue("b", { identifier: "MULT-b", parent_issue_id: "root", blocked_by: ["a"] }),
      "root",
    );
    multica.addIssue(makeIssue("c", { identifier: "MULT-c", parent_issue_id: "root" }), "root");
    multica.addIssue(
      makeIssue("d", { identifier: "MULT-d", parent_issue_id: "root", blocked_by: ["b"] }),
      "root",
    );
    const synced = await syncState(deps);
    expect(computeReadyNodes(synced.state, 1).map((node) => node.node_id)).toEqual(["a"]);
    expect(computeReadyNodes(synced.state, 2).map((node) => node.node_id)).toEqual(["a", "c"]);

    multica.setStatus("a", "done");
    const afterA = await syncState(deps);
    expect(afterA.state.nodes.a?.status).toBe("passed");
    expect(computeReadyNodes(afterA.state, 1).map((node) => node.node_id)).toEqual(["b"]);
    expect(computeReadyNodes(afterA.state, 2).map((node) => node.node_id)).toEqual(["b", "c"]);

    const dispatched = {
      ...afterA.state,
      nodes: {
        ...afterA.state.nodes,
        c: { ...afterA.state.nodes.c!, status: "dispatched" as const },
      },
    };
    expect(computeReadyNodes(dispatched, 1)).toEqual([]);
    expect(computeReadyNodes(dispatched, 2).map((node) => node.node_id)).toEqual(["b"]);
  });

  it("does not mark nodes ready while an unknown dependency is open", async () => {
    const { deps, multica } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    multica.addIssue(
      makeIssue("a", { identifier: "MULT-a", parent_issue_id: "root", blocked_by: ["external"] }),
      "root",
    );
    const synced = await syncState(deps);
    expect(computeReadyNodes(synced.state, 1)).toEqual([]);
  });
});

describe("pipeline engine: gate and advance", () => {
  it("appends a gate report idempotently and verifies the hash chain", async () => {
    const { deps, multica, store } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    await syncState(deps);
    await seedNodeEvidence(store, "root");

    const first = await gateNode(deps, { node: "root", ci: { status: "success" } });
    expect(first.passed).toBe(true);
    expect(first.appended).toBe(true);
    expect(first.seq).toBe(3);
    const chainAfterFirst = await loadChain(store, "root");
    expect(chainAfterFirst).toHaveLength(3);
    expect(verifyEvidenceChain(chainAfterFirst).valid).toBe(true);
    const commitsAfterFirst = store.commits;

    const second = await gateNode(deps, { node: "root", ci: { status: "success" } });
    expect(second.appended).toBe(false);
    expect(second.record.hash).toBe(first.record.hash);
    expect(await loadChain(store, "root")).toHaveLength(3);
    expect(store.commits).toBe(commitsAfterFirst);
  });

  it("rejects gate evidence with self-review", async () => {
    const { deps, multica, store } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    await syncState(deps);
    await seedNodeEvidence(store, "root", { review: { reviewer: "developer-bot" } });
    const result = await gateNode(deps, { node: "root" });
    expect(result.passed).toBe(false);
    expect(result.report.verdict).toBe("fail");
    expect(result.report.checks.find((check) => check.id === "independent_review")?.passed).toBe(false);
  });

  it("supports station-scoped required evidence without demanding an independent review", async () => {
    const { deps, multica, store } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    await syncState(deps);
    const implementation = {
      ...((await readFixture("implementation")) as EvidencePayload),
      node_id: "root",
    } as EvidencePayload;
    const first = appendToChain([], implementation);
    await store.writeFiles([
      { path: "evidence/run-test/root/1.json", content: `${JSON.stringify(first, null, 2)}\n` },
    ]);

    const strict = await gateNode(deps, { node: "root" });
    expect(strict.passed).toBe(false);
    expect(strict.report.checks.find((check) => check.id === "required_evidence")?.passed).toBe(false);

    const station = await gateNode(deps, {
      node: "root",
      requiredEvidence: ["implementation"],
      rules: { independent_review: false },
    });
    expect(station.passed).toBe(true);
    expect(station.report.verdict).toBe("pass");
  });

  it("advances issue status once on a passing gate (todo -> flow_design) and is idempotent", async () => {
    const { deps, multica, store } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    await syncState(deps);
    await seedNodeEvidence(store, "root");
    await gateNode(deps, { node: "root", ci: { status: "success" } });

    const first = await advanceState(deps, { ci: { status: "success" } });
    expect(first.exitCode).toBe(0);
    expect(multica.statusCalls).toEqual([
      { id: "root", status: "flow_design", options: { noStart: false } },
    ]);
    expect(first.actions.some((action) => action.type === "status_changed")).toBe(true);
    expect(multica.comments).toHaveLength(1);
    expect(multica.comments[0]?.options?.idempotencyKey).toContain(":gate:");
    expect(first.state.nodes.root?.status).toBe("passed");
    expect(first.state.issues.root?.status).toBe("flow_design");
    const commitsAfterFirst = store.commits;

    const second = await advanceState(deps, { ci: { status: "success" } });
    expect(second.exitCode).toBe(0);
    expect(multica.statusCalls).toHaveLength(1);
    expect(multica.comments).toHaveLength(1);
    expect(second.changed).toBe(false);
    expect(store.commits).toBe(commitsAfterFirst);
    expect(second.actions.every((action) => action.type === "already_handled")).toBe(true);
  });

  it("keeps the node passed when the project workflow rejects the mapped status", async () => {
    const { deps, multica, store } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    await syncState(deps);
    await seedNodeEvidence(store, "root");
    await gateNode(deps, { node: "root", ci: { status: "success" } });
    multica.issueStatus = async () => {
      throw new Error(
        'Invalid request: status "flow_design" is not part of this project\'s workflow "demo"',
      );
    };

    const result = await advanceState(deps, { ci: { status: "success" } });
    expect(result.exitCode).toBe(0);
    expect(result.state.nodes.root?.status).toBe("passed");
    expect(result.actions.some((action) => action.type === "status_skipped")).toBe(true);
    expect(multica.comments.some((comment) => comment.content.includes("门禁通过"))).toBe(true);
  });

  it("registers a member wakeup when entering the manual review gate", async () => {
    const { deps, multica, store } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1", status: "stage_4" }));
    await syncState(deps);
    await seedNodeEvidence(store, "root");
    await gateNode(deps, { node: "root" });
    const result = await advanceState(deps);
    expect(result.exitCode).toBe(0);
    expect(multica.statusCalls[0]).toMatchObject({ id: "root", status: "flow_review" });
    expect(multica.wakeups).toHaveLength(1);
    expect(multica.wakeups[0]?.options).toMatchObject({
      event: ["comment.created"],
      filterActorType: "member",
      filterActorId: "30dc0192-201a-4ca2-8435-622c1fd8ae24",
      agentId: "6b120b93-056f-461a-8c0d-ee0b1d1a694f",
    });
    expect(multica.comments.some((comment) => comment.content.includes("门禁通过"))).toBe(true);

    await advanceState(deps);
    expect(multica.wakeups).toHaveLength(1);
    expect(multica.statusCalls).toHaveLength(1);
  });

  it("posts the gate comment before creating the manual gate wakeup (MULT-221)", async () => {
    const { deps, multica, store } = makeDeps();
    multica.addIssue(makeIssue("root", { identifier: "MULT-1", status: "flow_design" }));
    await syncState(deps);
    await seedNodeEvidence(store, "root");
    await gateNode(deps, { node: "root" });

    await advanceState(deps);
    expect(multica.statusCalls[0]).toMatchObject({ id: "root", status: "flow_design_review" });
    const methods = multica.calls.map((call) => call.method);
    const commentAt = methods.indexOf("issueCommentAdd");
    const wakeupAt = methods.indexOf("issueWakeupCreate");
    expect(commentAt).toBeGreaterThanOrEqual(0);
    expect(wakeupAt).toBeGreaterThan(commentAt);
    // The driver-authored gate comment is a system comment and never a sign-off.
    const gateComment = multica.comments.find((comment) => comment.content.includes("门禁通过"));
    expect(gateComment?.content).toContain("## 门禁通过 / Gate passed");
    expect(parseManualSignoff(
      {
        content: gateComment?.content ?? "",
        author_type: "member",
        author_id: "30dc0192-201a-4ca2-8435-622c1fd8ae24",
      },
      "30dc0192-201a-4ca2-8435-622c1fd8ae24",
    )).toBeNull();
  });

  it("counts gate failures up to max_retries and escalates with exit code 20", async () => {
    const { deps, multica, store } = makeDeps({ config: { max_retries: 2 } });
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    await syncState(deps);
    await seedNodeEvidence(store, "root", { review: { verdict: "reject" } });

    await gateNode(deps, { node: "root" });
    const first = await advanceState(deps);
    expect(first.exitCode).toBe(0);
    expect(first.state.nodes.root?.retries).toBe(1);
    expect(first.state.nodes.root?.status).toBe("failed");
    expect(first.actions.some((action) => action.type === "rework")).toBe(true);
    expect(multica.comments[0]?.content).toContain("需返工");

    // Same gate hash is already handled: no extra retry or comment.
    const repeat = await advanceState(deps);
    expect(repeat.exitCode).toBe(0);
    expect(repeat.state.nodes.root?.retries).toBe(1);

    // New review evidence produces a new failing gate report.
    const reviewPayload = (await readFixture("review")) as EvidencePayload;
    const nextReview = {
      ...reviewPayload,
      node_id: "root",
      verdict: "reject",
      findings: [{ severity: "blocking", message: "still failing tests" }],
    } as EvidencePayload;
    await appendNodeEvidence(deps, "run-test", "root", nextReview);
    await gateNode(deps, { node: "root" });
    const second = await advanceState(deps);
    expect(second.exitCode).toBe(0);
    expect(second.state.nodes.root?.retries).toBe(2);
    expect(second.state.nodes.root?.status).toBe("failed");

    await appendNodeEvidence(deps, "run-test", "root", {
      ...nextReview,
      findings: [{ severity: "blocking", message: "third failure" }],
    } as EvidencePayload);
    await gateNode(deps, { node: "root" });
    const third = await advanceState(deps);
    expect(third.exitCode).toBe(20);
    expect(third.state.nodes.root?.retries).toBe(3);
    expect(third.state.nodes.root?.status).toBe("escalated");
    expect(third.state.nodes.root?.attempts).toHaveLength(3);
    expect(third.state.nodes.root?.attempts.every((attempt) => attempt.verdict === "fail")).toBe(true);
    expect(third.state.escalations).toHaveLength(1);
    expect(third.actions.some((action) => action.type === "escalation")).toBe(true);
    // Pending fix nodes of an escalated lineage are never ready to dispatch.
    expect(computeReadyNodes(third.state, 5)).toEqual([]);
    const escalationComment = multica.comments.find((comment) => comment.content.includes("升级人工"));
    expect(escalationComment).toBeDefined();
    expect(escalationComment?.content).toContain("尝试记录");
    expect(escalationComment?.content).toContain("attempt 1");
    expect(escalationComment?.content).toContain("attempt 3");
    expect(escalationComment?.content).toContain("建议选项");
    expect(escalationComment?.options?.idempotencyKey).toContain(":escalation:");
  });

  it("creates a fix node on a failed gate and rewires downstream dependencies", async () => {
    const { deps, multica, store } = makeDeps({
      config: { max_retries: 2, agents: { default: "agent-dev" } },
    });
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    multica.addIssue(
      makeIssue("impl", {
        identifier: "MULT-2",
        parent_issue_id: "root",
        assignee_id: "agent-dev",
        assignee_type: "agent",
      }),
      "root",
    );
    multica.addIssue(
      makeIssue("review", {
        identifier: "MULT-3",
        parent_issue_id: "root",
        blocked_by: ["impl"],
      }),
      "root",
    );
    await syncState(deps);
    await seedNodeEvidence(store, "impl", { review: { verdict: "reject" } });
    await gateNode(deps, { node: "impl" });

    const result = await advanceState(deps);
    expect(result.exitCode).toBe(0);
    expect(result.state.nodes.impl?.status).toBe("failed");
    expect(result.state.nodes.impl?.retries).toBe(1);

    const fixNode = Object.values(result.state.nodes).find((node) => node.kind === "fix");
    expect(fixNode).toBeDefined();
    expect(fixNode?.fix_of).toBe("impl");
    expect(fixNode?.deps).toEqual([]);
    expect(multica.createCalls).toHaveLength(1);
    expect(multica.createCalls[0]).toMatchObject({ parent: "root", blockedBy: [] });

    expect(result.state.nodes.review?.deps).toEqual([fixNode!.node_id]);
    expect(multica.updateCalls).toHaveLength(1);
    expect(multica.updateCalls[0]).toMatchObject({
      id: "review",
      options: {
        addBlockedBy: [fixNode!.node_id],
        removeBlockedBy: ["impl"],
      },
    });
    expect(result.actions.some((action) => action.type === "fix_created")).toBe(true);
    expect(result.actions.some((action) => action.type === "dependency_rewired")).toBe(true);
    expect(
      multica.comments.some(
        (comment) => comment.content.includes("需返工") && comment.content.includes(fixNode!.node_id),
      ),
    ).toBe(true);

    const repeat = await advanceState(deps);
    expect(multica.createCalls).toHaveLength(1);
    expect(repeat.state.nodes.impl?.retries).toBe(1);

    await seedNodeEvidence(store, fixNode!.node_id);
    await gateNode(deps, { node: fixNode!.node_id, ci: { status: "success" } });
    const afterFix = await advanceState(deps, { ci: { status: "success" } });
    expect(afterFix.exitCode).toBe(0);
    expect(afterFix.state.nodes[fixNode!.node_id]?.status).toBe("passed");
    // A passing fix closes the failed lineage root it reworks.
    expect(afterFix.state.nodes.impl?.status).toBe("passed");
  });

  it("resume syncs facts first and never dispatches a node twice", async () => {
    const { deps, multica, store } = makeDeps({
      config: { agents: { "child-a": "agent-dev", default: "agent-default" } },
    });
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    multica.addIssue(
      makeIssue("child-a", { identifier: "MULT-2", parent_issue_id: "root" }),
      "root",
    );

    const first = await resumeState(deps);
    expect(first.exitCode).toBe(0);
    expect(multica.assignCalls).toHaveLength(1);
    expect(multica.assignCalls[0]).toMatchObject({ id: "child-a", agentId: "agent-dev" });
    expect(multica.comments).toHaveLength(1);
    expect(multica.comments[0]?.options?.idempotencyKey).toBe(
      "pipeline:run-test:child-a:dispatch",
    );
    expect(first.state.nodes["child-a"]?.status).toBe("dispatched");
    const commitsAfterFirst = store.commits;

    const second = await resumeState(deps);
    expect(second.exitCode).toBe(0);
    expect(multica.assignCalls).toHaveLength(1);
    expect(multica.comments).toHaveLength(1);
    expect(second.changed).toBe(false);
    expect(store.commits).toBe(commitsAfterFirst);
  });

  it("records an externally assigned node as dispatched without re-assigning", async () => {
    const { deps, multica } = makeDeps({ config: { agents: { "child-a": "agent-dev" } } });
    multica.addIssue(makeIssue("root", { identifier: "MULT-1" }));
    multica.addIssue(
      makeIssue("child-a", {
        identifier: "MULT-2",
        parent_issue_id: "root",
        assignee_id: "agent-existing",
        assignee_type: "agent",
      }),
      "root",
    );
    const result = await resumeState(deps);
    expect(result.exitCode).toBe(0);
    expect(multica.assignCalls).toHaveLength(0);
    expect(result.state.nodes["child-a"]?.status).toBe("dispatched");
    expect(result.state.dispatch["child-a"]?.agent_id).toBe("agent-existing");
  });
});

describe("pipeline engine: init and doctor", () => {
  it("writes config.yaml and initialises state branch files idempotently", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "pipeline-init-"));
    try {
      const { deps, store, config } = makeDeps({ cwd: dir, config: { root_issue: "root" } });
      const first = await initPipeline(deps);
      expect(first.configWritten).toBe(true);
      expect(first.stateBranchChanged).toBe(true);
      const yaml = await readFile(path.join(dir, ".pipeline", "config.yaml"), "utf8");
      expect(yaml).toContain("project: 流水线定制");
      expect(yaml).toContain("max_retries: 3");
      expect(await store.readText(config.workflow_file)).toContain("flow_review:");
      expect(await store.readText("runs/run-test/state.json")).toContain('"version": 1');
      expect(await store.readText("runs/index.json")).toContain('"active_run": "run-test"');
      expect(await store.readText(config.state_file)).toBeNull();
      const commits = store.commits;

      const second = await initPipeline(deps);
      expect(second.configWritten).toBe(false);
      expect(second.stateBranchChanged).toBe(false);
      expect(store.commits).toBe(commits);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("doctor passes with multica CLI, git, state branch and fixtures; fails when pieces are missing", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "pipeline-doctor-"));
    try {
      const { deps, multica, store, config } = makeDeps({
        cwd: dir,
        config: { evidence_schema_dir: FIXTURES_DIR },
      });
      await initPipeline(deps);
      const ok = await doctorPipeline(deps);
      expect(ok.passed).toBe(true);
      expect(ok.checks.map((check) => check.id)).toEqual([
        "multica_cli",
        "git",
        "state_branch",
        "schema",
      ]);

      const emptyStore = new MemoryStateStore();
      const missingState = await doctorPipeline({
        ...deps,
        store: emptyStore,
        config,
      });
      expect(missingState.passed).toBe(false);
      expect(missingState.checks.find((check) => check.id === "state_branch")?.passed).toBe(false);

      multica.versionResult = { stdout: "", stderr: "not found", exitCode: 127 };
      const brokenCli = await doctorPipeline({ ...deps, store, config });
      expect(brokenCli.passed).toBe(false);
      expect(brokenCli.checks.find((check) => check.id === "multica_cli")?.passed).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

async function loadChain(store: MemoryStateStore, node: string): Promise<unknown[]> {
  const files = await store.listFiles(`evidence/run-test/${node}/`);
  const raw: unknown[] = [];
  for (const file of files) {
    const text = await store.readText(file);
    if (text) raw.push(JSON.parse(text));
  }
  return raw;
}
