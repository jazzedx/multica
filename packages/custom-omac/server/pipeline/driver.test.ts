import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig, type PipelineConfig } from "./config.ts";
import { driverRunId, runDriverTick, type DriverLogRecord, type DriverOptions } from "./driver.ts";
import {
  appendNodeEvidence,
  createPipelineDeps,
  loadStateByRun,
  saveState,
  startRun,
  syncState,
  type PipelineDeps,
} from "./engine.ts";
import { acquireFileLock } from "./lock.ts";
import type { EvidencePayload } from "./schemas.ts";
import { MemoryStateStore } from "./state-branch.ts";
import {
  FakeMultica,
  REPO_ROOT,
  makeIssue,
  readFixture,
} from "./test-support.ts";
import { LINEAR_PROJECT_ID, LINEAR_PROJECT_NAME, LINEAR_WORKFLOW_NAME, workflowMappingYaml } from "./workflow.ts";
import { WorkflowContractResolver } from "./workflow-resolution.ts";

const OTHER_PROJECT_ID = "9398930c-ee7e-4b6e-929c-afcc2c77140c";
const FLOW_DESIGNER_ID = "b7cf74dd-afb8-434f-82db-0afc77308232";
const FLOW_DEVELOPER_ID = "abe90ca8-bc70-4190-9d54-b7c21f5c9c21";
const FLOW_TESTER_ID = "284b9e93-92da-4216-8018-7d953ec1fe55";
const FLOW_MERGER_ID = "6b120b93-056f-461a-8c0d-ee0b1d1a694f";
const REVIEWER_QA_ID = "b02e3027-cd1a-412b-804e-dafd82fd8825";
const REVIEW_MEMBER_ID = "30dc0192-201a-4ca2-8435-622c1fd8ae24";
const NOW = "2026-12-21T06:00:00.000Z";
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "flowpilot-driver-"));
  tempDirs.push(dir);
  return dir;
}

function linearConfig(overrides: Partial<PipelineConfig> = {}): PipelineConfig {
  return defaultConfig({
    project: LINEAR_PROJECT_NAME,
    workflow: LINEAR_WORKFLOW_NAME,
    workspace_id: "ws-1",
    agents: { default: "agent-dev" },
    ...overrides,
  });
}

function makeDriverHarness(overrides: Partial<DriverOptions> = {}) {
  const multica = new FakeMultica();
  const store = new MemoryStateStore();
  const config = linearConfig();
  let clock = NOW;
  const logs: DriverLogRecord[] = [];
  const options: DriverOptions = {
    cwd: REPO_ROOT,
    config,
    multica,
    store,
    onLog: (record) => logs.push(record),
    now: () => clock,
    ...overrides,
  };
  const deps: PipelineDeps = createPipelineDeps({
    cwd: REPO_ROOT,
    config,
    multica,
    store,
    now: () => clock,
  });
  return {
    multica,
    store,
    config,
    logs,
    options,
    deps,
    setClock: (value: string) => {
      clock = value;
    },
  };
}

async function appendImplementation(
  deps: PipelineDeps,
  runId: string,
  nodeId: string,
  options: {
    author: string;
    commit: string;
    changedFiles?: string[];
  },
): Promise<EvidencePayload> {
  const payload = {
    ...((await readFixture("implementation")) as EvidencePayload),
    node_id: nodeId,
    author: options.author,
    commit: options.commit,
    ...(options.changedFiles ? { changed_files: options.changedFiles } : {}),
  } as EvidencePayload;
  await appendNodeEvidence(deps, runId, nodeId, payload);
  return payload;
}

async function appendReview(
  deps: PipelineDeps,
  runId: string,
  nodeId: string,
  options: { reviewer: string; author: string; verdict?: "approve" | "reject" },
): Promise<EvidencePayload> {
  const payload = {
    ...((await readFixture("review")) as EvidencePayload),
    node_id: nodeId,
    reviewer: options.reviewer,
    author: options.author,
    ...(options.verdict ? { verdict: options.verdict } : {}),
  } as EvidencePayload;
  await appendNodeEvidence(deps, runId, nodeId, payload);
  return payload;
}

describe("flowpilot driver", () => {
  it("derives stable run ids from issue identifiers", () => {
    expect(driverRunId({ id: "uuid-1", identifier: "MULT-220" })).toBe("run-mult-220");
    expect(driverRunId({ id: "uuid-1", identifier: "MULT-220" })).toBe(
      driverRunId({ id: "uuid-1", identifier: "MULT-220" }),
    );
    expect(driverRunId({ id: "AbC-123" })).toBe("run-issue-abc-123");
  });

  it("discovers todo issues, enters flow_design with FlowDesigner once, and ignores other projects/children", async () => {
    const harness = makeDriverHarness();
    harness.multica.addIssue(
      makeIssue("issue-1", {
        identifier: "MULT-220",
        title: "自动驱动测试任务",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    harness.multica.addIssue(
      makeIssue("issue-other", {
        identifier: "MULT-900",
        status: "todo",
        project_id: OTHER_PROJECT_ID,
      }),
    );
    harness.multica.addIssue(
      makeIssue("issue-child", {
        identifier: "MULT-221",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
        parent_issue_id: "issue-existing",
      }),
    );
    harness.multica.addIssue(
      makeIssue("issue-existing", {
        identifier: "MULT-222",
        title: "已有运行",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    await startRun(harness.deps, {
      runId: "run-mult-222",
      rootIssue: "issue-existing",
      title: "已有运行",
    });

    const first = await runDriverTick(harness.options);
    expect(first.exitCode).toBe(0);
    expect(first.started).toEqual(["run-mult-220"]);
    expect(first.locked).toBe(false);
    const index = JSON.parse((await harness.store.readText("runs/index.json")) ?? "null") as {
      runs: Array<{ id: string; root_issue: string; project: string }>;
    };
    expect(index.runs.map((entry) => entry.id).sort()).toEqual(["run-mult-220", "run-mult-222"]);
    expect(index.runs.find((entry) => entry.id === "run-mult-220")).toMatchObject({
      root_issue: "issue-1",
      project: LINEAR_PROJECT_NAME,
    });
    expect(await harness.store.readText("runs/run-mult-900/state.json")).toBeNull();
    expect(await harness.store.readText("runs/run-mult-221/state.json")).toBeNull();
    // The todo station has no handler; the driver moves it into flow_design and hands off to FlowDesigner,
    // never to the config default (FlowDeveloper).
    expect(harness.multica.statusCalls.filter((call) => call.id === "issue-1")).toEqual([
      { id: "issue-1", status: "flow_design", options: { noStart: false } },
    ]);
    expect(harness.multica.assignCalls.filter((call) => call.id === "issue-1")).toEqual([
      { id: "issue-1", agentId: FLOW_DESIGNER_ID, options: { noStart: false } },
    ]);
    const dispatchComments = harness.multica.comments.filter((comment) => comment.id === "issue-1");
    expect(dispatchComments).toHaveLength(1);
    expect(dispatchComments[0]?.content).toContain("flow_design");
    expect(dispatchComments[0]?.content).toContain("implementation");
    expect(dispatchComments[0]?.content).toContain("提交并推送到 `pipeline/state` 分支");
    expect(dispatchComments[0]?.content).toContain("控制循环只读取 pipeline/state 分支证据");
    const state = JSON.parse((await harness.store.readText("runs/run-mult-220/state.json")) ?? "null") as {
      issues: Record<string, { status: string; assignee_id?: string }>;
    };
    expect(state.issues["issue-1"]).toMatchObject({ status: "flow_design", assignee_id: FLOW_DESIGNER_ID });
    expect(harness.logs.some((log) => log.action === "start" && log.result === "created")).toBe(true);
    for (const log of harness.logs) {
      expect(typeof log.time).toBe("string");
      expect(log).toHaveProperty("run");
      expect(typeof log.action).toBe("string");
      expect(typeof log.result).toBe("string");
      expect(typeof log.exit_code).toBe("number");
    }

    const commitsAfterFirst = harness.store.commits;
    const second = await runDriverTick(harness.options);
    expect(second.exitCode).toBe(0);
    expect(second.started).toEqual([]);
    expect(harness.store.commits).toBe(commitsAfterFirst);
    expect(harness.multica.assignCalls.filter((call) => call.id === "issue-1")).toHaveLength(1);
    expect(harness.multica.comments.filter((comment) => comment.id === "issue-1")).toHaveLength(1);
    expect(harness.multica.statusCalls.filter((call) => call.id === "issue-1")).toHaveLength(1);
  });

  it("advances flow_design -> flow_design_review (manual gate) -> station_7 -> stage_4 -> flow_review using per-station evidence and independent review", async () => {
    const harness = makeDriverHarness();
    harness.multica.addIssue(
      makeIssue("issue-1", {
        identifier: "MULT-220",
        title: "端到端推进",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    const nodeId = "issue-1";
    const runId = "run-mult-220";

    // Tick 1: todo -> flow_design, assigned to FlowDesigner.
    await runDriverTick(harness.options);

    // flow_design only requires implementation: a single implementation gates
    // into flow_design_review (manual gate), never directly into station_7.
    await appendImplementation(harness.deps, runId, nodeId, {
      author: "FlowDesigner",
      commit: "74f0447",
    });
    const designGate = await runDriverTick(harness.options);
    expect(designGate.exitCode).toBe(0);
    expect(designGate.logs.some((log) => log.action === "gate" && log.result === "pass")).toBe(true);
    expect(harness.multica.statusCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      status: "flow_design_review",
    });
    // The design station did not require review, so no reviewer is involved.
    expect(harness.multica.assignCalls.some((call) => call.agentId === REVIEWER_QA_ID)).toBe(false);
    expect(harness.multica.assignCalls.some((call) => call.agentId === FLOW_DEVELOPER_ID)).toBe(false);
    // The gate comment is posted, but a member wakeup targets the next station agent.
    expect(harness.multica.comments.some((comment) => comment.content.includes("门禁通过"))).toBe(true);
    expect(harness.multica.wakeups).toHaveLength(1);
    expect(harness.multica.wakeups[0]?.options).toMatchObject({
      event: ["comment.created"],
      filterActorType: "member",
      filterActorId: REVIEW_MEMBER_ID,
      agentId: FLOW_DEVELOPER_ID,
    });

    // Repeated ticks stay at the manual gate: no status change, no dispatch,
    // no duplicate wakeup, no extra commit.
    const gateStatusCalls = harness.multica.statusCalls.length;
    const gateAssigns = harness.multica.assignCalls.length;
    const gateComments = harness.multica.comments.length;
    const gateCommits = harness.store.commits;
    const waiting = await runDriverTick(harness.options);
    expect(waiting.runs[0]?.skipped).toBe("flow_design_review");
    expect(harness.multica.statusCalls).toHaveLength(gateStatusCalls);
    expect(harness.multica.assignCalls).toHaveLength(gateAssigns);
    expect(harness.multica.comments).toHaveLength(gateComments);
    expect(harness.multica.wakeups).toHaveLength(1);
    expect(harness.store.commits).toBe(gateCommits);

    // XHB signs off "确认": the assigned agent moves the issue to station_7.
    await harness.multica.issueStatus(nodeId, "station_7");
    await runDriverTick(harness.options);
    expect(harness.multica.assignCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      agentId: FLOW_DEVELOPER_ID,
    });
    const devAssigns = harness.multica.assignCalls.filter((call) => call.agentId === FLOW_DEVELOPER_ID).length;
    await runDriverTick(harness.options);
    expect(harness.multica.assignCalls.filter((call) => call.agentId === FLOW_DEVELOPER_ID)).toHaveLength(devAssigns);

    await appendImplementation(harness.deps, runId, nodeId, {
      author: "FlowDeveloper",
      commit: "74f0448",
    });
    const reviewDispatch = await runDriverTick(harness.options);
    expect(reviewDispatch.exitCode).toBe(0);
    expect(reviewDispatch.logs.some((log) => log.action === "review_dispatch")).toBe(true);
    expect(harness.multica.assignCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      agentId: REVIEWER_QA_ID,
    });
    expect(harness.multica.statusCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      status: "station_7",
    });

    // While the reviewer is working the tick is a no-op (no duplicate dispatch/comment/commit).
    const commitsWhileReviewing = harness.store.commits;
    const assignsWhileReviewing = harness.multica.assignCalls.length;
    const commentsWhileReviewing = harness.multica.comments.length;
    const pending = await runDriverTick(harness.options);
    expect(pending.exitCode).toBe(0);
    expect(pending.runs[0]?.skipped).toBe("review_pending");
    expect(harness.store.commits).toBe(commitsWhileReviewing);
    expect(harness.multica.assignCalls).toHaveLength(assignsWhileReviewing);
    expect(harness.multica.comments).toHaveLength(commentsWhileReviewing);

    await appendReview(harness.deps, runId, nodeId, {
      reviewer: "ReviewerQA",
      author: "FlowDeveloper",
      verdict: "approve",
    });
    const devGate = await runDriverTick(harness.options);
    expect(devGate.exitCode).toBe(0);
    expect(devGate.logs.some((log) => log.action === "gate" && log.result === "pass")).toBe(true);
    expect(harness.multica.statusCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      status: "stage_4",
    });

    // stage_4: FlowTester implementation, independent review, then gate reaches flow_review.
    await runDriverTick(harness.options);
    expect(harness.multica.assignCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      agentId: FLOW_TESTER_ID,
    });
    await appendImplementation(harness.deps, runId, nodeId, {
      author: "FlowTester",
      commit: "74f0449",
    });
    await runDriverTick(harness.options);
    expect(harness.multica.assignCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      agentId: REVIEWER_QA_ID,
    });
    await appendReview(harness.deps, runId, nodeId, {
      reviewer: "ReviewerQA",
      author: "FlowTester",
      verdict: "approve",
    });
    const testGate = await runDriverTick(harness.options);
    expect(testGate.exitCode).toBe(0);
    expect(harness.multica.statusCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      status: "flow_review",
    });
    expect(harness.multica.wakeups).toHaveLength(2);
    expect(harness.multica.wakeups[1]?.options).toMatchObject({
      event: ["comment.created"],
      filterActorType: "member",
      filterActorId: REVIEW_MEMBER_ID,
      agentId: FLOW_MERGER_ID,
    });
    const gateRecord = JSON.parse(
      (await harness.store.readText(`evidence/${runId}/${nodeId}/1.json`)) ?? "null",
    ) as { type: string };
    expect(gateRecord.type).toBe("implementation");
    const index = JSON.parse((await harness.store.readText("runs/index.json")) ?? "null") as {
      runs: Array<{ id: string; status: string }>;
    };
    expect(index.runs.find((entry) => entry.id === runId)?.status).toBe("in_progress");

    // flow_review is a manual gate: stop and stay idempotent.
    const statusCallsAtReview = harness.multica.statusCalls.length;
    const commitsAtReview = harness.store.commits;
    const again = await runDriverTick(harness.options);
    expect(again.exitCode).toBe(0);
    expect(again.runs[0]?.skipped).toBe("flow_review");
    expect(harness.multica.statusCalls).toHaveLength(statusCallsAtReview);
    expect(harness.multica.wakeups).toHaveLength(2);
    expect(harness.store.commits).toBe(commitsAtReview);
  });

  it("dispatches a station agent once even when the platform already assigned it, and stays quiet on handled gates", async () => {
    const harness = makeDriverHarness();
    harness.multica.addIssue(
      makeIssue("issue-1", {
        identifier: "MULT-220",
        title: "平台已改派工位",
        status: "flow_design",
        project_id: LINEAR_PROJECT_ID,
        assignee_id: FLOW_DESIGNER_ID,
        assignee_type: "agent",
      }),
    );
    await startRun(harness.deps, {
      runId: "run-mult-220",
      rootIssue: "issue-1",
      title: "平台已改派工位",
    });

    // The platform assigned FlowDesigner on the status change, but a run only
    // starts from an explicit assignment; the driver still dispatches once.
    await runDriverTick(harness.options);
    expect(harness.multica.assignCalls.filter((call) => call.id === "issue-1")).toEqual([
      { id: "issue-1", agentId: FLOW_DESIGNER_ID, options: { noStart: false } },
    ]);
    const dispatchComments = harness.multica.comments.filter((comment) => comment.id === "issue-1");
    expect(dispatchComments).toHaveLength(1);
    expect(dispatchComments[0]?.content).toContain("flow_design");

    await runDriverTick(harness.options);
    expect(harness.multica.assignCalls.filter((call) => call.id === "issue-1")).toHaveLength(1);
    expect(harness.multica.comments.filter((comment) => comment.id === "issue-1")).toHaveLength(1);

    await appendImplementation(harness.deps, "run-mult-220", "issue-1", {
      author: "FlowDesigner",
      commit: "74f0447",
    });
    const gated = await runDriverTick(harness.options);
    expect(gated.exitCode).toBe(0);
    expect(gated.logs.some((log) => log.action === "gate" && log.result === "pass")).toBe(true);
    expect(harness.multica.statusCalls.filter((call) => call.id === "issue-1").at(-1)).toMatchObject({
      status: "flow_design_review",
    });

    // XHB signs off "确认": the issue advances to station_7.
    await harness.multica.issueStatus("issue-1", "station_7");

    // Simulate the platform auto-assigning FlowDeveloper when station_7 begins.
    const issue = harness.multica.issues.get("issue-1");
    if (!issue) throw new Error("issue missing");
    issue.assignee_id = FLOW_DEVELOPER_ID;
    issue.assignee_type = "agent";

    const logsBeforeDispatch = harness.logs.length;
    const dispatched = await runDriverTick(harness.options);
    expect(dispatched.exitCode).toBe(0);
    expect(harness.multica.assignCalls.filter((call) => call.id === "issue-1").at(-1)).toMatchObject({
      agentId: FLOW_DEVELOPER_ID,
    });
    expect(
      harness.logs.slice(logsBeforeDispatch).some((log) => log.action === "dispatch"),
    ).toBe(true);

    // The previous station's implementation is already gated and no station_7
    // evidence exists yet: the tick stays a quiet no-op without duplicate dispatch.
    const logsBeforeQuiet = harness.logs.length;
    const quiet = await runDriverTick(harness.options);
    expect(quiet.exitCode).toBe(0);
    expect(quiet.runs[0]?.changed).toBe(false);
    expect(harness.logs.slice(logsBeforeQuiet).some((log) => log.action === "dispatch")).toBe(false);
    expect(
      harness.logs
        .slice(logsBeforeQuiet)
        .some((log) => log.action === "advance" && log.result === "noop"),
    ).toBe(false);
    expect(harness.multica.assignCalls.filter((call) => call.id === "issue-1")).toHaveLength(2);
  });

  it("requests an independent reviewer when only a self review exists", async () => {
    const harness = makeDriverHarness();
    harness.multica.addIssue(
      makeIssue("issue-2", {
        identifier: "MULT-222",
        title: "自评审",
        status: "station_7",
        project_id: LINEAR_PROJECT_ID,
        assignee_id: FLOW_DEVELOPER_ID,
        assignee_type: "agent",
      }),
    );
    await startRun(harness.deps, {
      runId: "run-mult-222",
      rootIssue: "issue-2",
      title: "自评审",
    });
    await appendImplementation(harness.deps, "run-mult-222", "issue-2", {
      author: "FlowDeveloper",
      commit: "74f0447",
    });
    await appendReview(harness.deps, "run-mult-222", "issue-2", {
      reviewer: "FlowDeveloper",
      author: "FlowDeveloper",
      verdict: "approve",
    });

    const tick = await runDriverTick(harness.options);
    expect(tick.exitCode).toBe(0);
    expect(tick.logs.some((log) => log.action === "review_dispatch")).toBe(true);
    expect(harness.multica.assignCalls.filter((call) => call.id === "issue-2")).toEqual([
      { id: "issue-2", agentId: REVIEWER_QA_ID, options: { noStart: false } },
    ]);
    expect(harness.multica.statusCalls).toHaveLength(0);
  });

  it("stops at flow_review and idempotently ensures a member wakeup with an explicit agent target", async () => {
    const harness = makeDriverHarness();
    harness.multica.addIssue(
      makeIssue("issue-2", {
        identifier: "MULT-222",
        title: "人工门禁",
        status: "flow_review",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    await startRun(harness.deps, {
      runId: "run-mult-222",
      rootIssue: "issue-2",
      title: "人工门禁",
    });

    const first = await runDriverTick(harness.options);
    expect(first.exitCode).toBe(0);
    expect(harness.multica.wakeups).toHaveLength(1);
    expect(harness.multica.wakeups[0]?.options).toMatchObject({
      event: ["comment.created"],
      filterActorType: "member",
      filterActorId: REVIEW_MEMBER_ID,
      agentId: FLOW_MERGER_ID,
    });
    expect(harness.multica.statusCalls).toHaveLength(0);
    expect(harness.multica.comments).toHaveLength(0);
    expect(first.logs.some((log) => log.action === "manual_gate" && log.result === "wakeup_created")).toBe(true);
    const state = JSON.parse((await harness.store.readText("runs/run-mult-222/state.json")) ?? "null") as {
      wakeups: Record<string, unknown>;
    };
    expect(state.wakeups["issue-2:flow_review"]).toBeTruthy();

    const commitsAfterFirst = harness.store.commits;
    const second = await runDriverTick(harness.options);
    expect(second.exitCode).toBe(0);
    expect(harness.multica.wakeups).toHaveLength(1);
    expect(harness.store.commits).toBe(commitsAfterFirst);
    expect(harness.multica.statusCalls).toHaveLength(0);
  });

  it("stops at flow_design_review with a member wakeup targeting FlowDeveloper (derived, not hardcoded)", async () => {
    const harness = makeDriverHarness();
    harness.multica.addIssue(
      makeIssue("issue-3", {
        identifier: "MULT-223",
        title: "方案设计确认门禁",
        status: "flow_design_review",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    await startRun(harness.deps, {
      runId: "run-mult-223",
      rootIssue: "issue-3",
      title: "方案设计确认门禁",
    });

    const first = await runDriverTick(harness.options);
    expect(first.exitCode).toBe(0);
    expect(first.runs[0]?.skipped).toBe("flow_design_review");
    expect(harness.multica.wakeups).toHaveLength(1);
    expect(harness.multica.wakeups[0]?.options).toMatchObject({
      event: ["comment.created"],
      filterActorType: "member",
      filterActorId: REVIEW_MEMBER_ID,
      agentId: FLOW_DEVELOPER_ID,
    });
    expect(harness.multica.statusCalls).toHaveLength(0);
    expect(harness.multica.assignCalls).toHaveLength(0);
    expect(harness.multica.comments).toHaveLength(0);
    const state = JSON.parse((await harness.store.readText("runs/run-mult-223/state.json")) ?? "null") as {
      wakeups: Record<string, unknown>;
    };
    expect(state.wakeups["issue-3:flow_design_review"]).toBeTruthy();

    const commits = harness.store.commits;
    const second = await runDriverTick(harness.options);
    expect(second.exitCode).toBe(0);
    expect(harness.multica.wakeups).toHaveLength(1);
    expect(harness.store.commits).toBe(commits);
    expect(harness.multica.assignCalls).toHaveLength(0);
  });

  it("does not re-pass flow_design_review with old evidence after a 退回, but re-gates on new evidence", async () => {
    const harness = makeDriverHarness();
    harness.multica.addIssue(
      makeIssue("issue-4", {
        identifier: "MULT-224",
        title: "退回后重新判门",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    const nodeId = "issue-4";
    const runId = "run-mult-224";

    await runDriverTick(harness.options);
    await appendImplementation(harness.deps, runId, nodeId, {
      author: "FlowDesigner",
      commit: "aaaaaaa1",
    });
    const gated = await runDriverTick(harness.options);
    expect(gated.exitCode).toBe(0);
    expect(harness.multica.statusCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      status: "flow_design_review",
    });

    // XHB rejects: the agent sets the status back to flow_design.
    harness.multica.setStatus(nodeId, "flow_design");
    const afterBack = await runDriverTick(harness.options);
    expect(afterBack.exitCode).toBe(0);
    // todo -> flow_design and the first gate -> flow_design_review; no re-advance with old evidence.
    expect(harness.multica.statusCalls.filter((call) => call.id === nodeId)).toHaveLength(2);
    expect(harness.multica.assignCalls.filter((call) => call.agentId === FLOW_DEVELOPER_ID)).toHaveLength(0);

    // New design evidence must be required to re-enter the manual gate.
    await appendImplementation(harness.deps, runId, nodeId, {
      author: "FlowDesigner",
      commit: "aaaaaaa2",
    });
    const reGated = await runDriverTick(harness.options);
    expect(reGated.exitCode).toBe(0);
    expect(harness.multica.statusCalls.filter((call) => call.id === nodeId).at(-1)).toMatchObject({
      status: "flow_design_review",
    });
  });

  it("logs escalation exit code 20 and leaves the escalated run untouched afterwards", async () => {
    const harness = makeDriverHarness({ config: linearConfig({ max_retries: 0 }) });
    harness.multica.addIssue(
      makeIssue("issue-3", {
        identifier: "MULT-223",
        title: "升级测试",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    await runDriverTick(harness.options);
    // An implementation outside the path allowlist fails the flow_design gate and escalates.
    await appendImplementation(harness.deps, "run-mult-223", "issue-3", {
      author: "FlowDesigner",
      commit: "74f0447",
      changedFiles: ["README.md"],
    });

    const escalated = await runDriverTick(harness.options);
    expect(escalated.exitCode).toBe(0);
    expect(escalated.runs.find((run) => run.runId === "run-mult-223")?.exitCode).toBe(20);
    expect(
      escalated.logs.some(
        (log) => log.action === "advance" && log.result === "escalated" && log.exit_code === 20,
      ),
    ).toBe(true);
    const index = JSON.parse((await harness.store.readText("runs/index.json")) ?? "null") as {
      runs: Array<{ id: string; status: string }>;
    };
    expect(index.runs.find((entry) => entry.id === "run-mult-223")?.status).toBe("escalated");
    expect(harness.multica.createCalls).toHaveLength(0);
    const commentsAfterEscalation = harness.multica.comments.length;
    const commitsAfterEscalation = harness.store.commits;

    const again = await runDriverTick(harness.options);
    expect(again.exitCode).toBe(0);
    expect(harness.multica.comments.length).toBe(commentsAfterEscalation);
    expect(harness.store.commits).toBe(commitsAfterEscalation);
  });

  it("backs off failing runs, reports a failed tick, and retries after the backoff window", async () => {
    const dir = await tempDir();
    const driverStatePath = path.join(dir, "driver-state.json");
    const harness = makeDriverHarness({ driverStatePath, baseBackoffMs: 1000, maxBackoffMs: 8000 });
    harness.multica.addIssue(
      makeIssue("issue-4", {
        identifier: "MULT-224",
        title: "退避测试",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    let fail = true;
    let issueGetCalls = 0;
    const originalGet = harness.multica.issueGet.bind(harness.multica);
    harness.multica.issueGet = async (id: string) => {
      issueGetCalls += 1;
      if (fail) throw new Error("multica issue get timed out");
      return originalGet(id);
    };

    const failed = await runDriverTick(harness.options);
    expect(failed.exitCode).toBe(1);
    expect(failed.runs[0]?.error).toContain("timed out");
    expect(failed.logs.some((log) => log.action === "error" && log.exit_code === 1)).toBe(true);
    expect(failed.logs.at(-1)).toMatchObject({ action: "tick", result: "error", exit_code: 1 });
    const state = JSON.parse(await readFile(driverStatePath, "utf8")) as {
      failures: Record<string, { count: number; next_at: string }>;
    };
    expect(state.failures["run-mult-224"]?.count).toBe(1);
    expect(state.failures["run-mult-224"]?.next_at).toBe("2026-12-21T06:00:01.000Z");
    const callsAfterFailure = issueGetCalls;

    const skipped = await runDriverTick(harness.options);
    expect(skipped.exitCode).toBe(0);
    expect(skipped.runs).toEqual([]);
    expect(issueGetCalls).toBe(callsAfterFailure);

    fail = false;
    harness.setClock("2026-12-21T06:00:02.000Z");
    const recovered = await runDriverTick(harness.options);
    expect(recovered.exitCode).toBe(0);
    expect(recovered.runs.find((run) => run.runId === "run-mult-224")?.error).toBeUndefined();
    const cleared = JSON.parse(await readFile(driverStatePath, "utf8")) as {
      failures: Record<string, unknown>;
    };
    expect(cleared.failures["run-mult-224"]).toBeUndefined();
  });

  it("skips the tick when another process holds the lock and reclaims stale locks", async () => {
    const dir = await tempDir();
    const lockPath = path.join(dir, "driver.lock");
    const harness = makeDriverHarness({
      lockPath,
      lockIsProcessAlive: (pid) => pid === 4242,
    });
    harness.multica.addIssue(
      makeIssue("issue-5", {
        identifier: "MULT-225",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    const held = await acquireFileLock(lockPath, { pid: 4242, isProcessAlive: () => true });
    expect(held).not.toBeNull();
    const busy = await runDriverTick(harness.options);
    expect(busy.locked).toBe(true);
    expect(busy.logs.at(-1)).toMatchObject({ action: "tick", result: "locked", exit_code: 0 });
    expect(harness.multica.calls).toHaveLength(0);
    await held!.release();

    await writeFile(
      lockPath,
      `${JSON.stringify({ pid: 9999, token: "stale", at: NOW })}\n`,
      "utf8",
    );
    const reclaimed = await runDriverTick(harness.options);
    expect(reclaimed.locked).toBe(false);
    expect(reclaimed.started).toEqual(["run-mult-225"]);
  });

  it("aborts the round on remote state conflict, reports rejected pushes, and pushes after a successful round", async () => {
    const conflictHarness = makeDriverHarness({
      sync: {
        pullAndMerge: async () => ({
          status: "conflict",
          local: "remote-sha",
          remote: "remote-sha",
          detail: "CONFLICT (content): runs/index.json",
        }),
        push: async () => {
          throw new Error("push must not run after conflict");
        },
      },
    });
    const aborted = await runDriverTick(conflictHarness.options);
    expect(aborted.exitCode).toBe(0);
    expect(aborted.syncStatus).toBe("conflict");
    expect(conflictHarness.multica.calls).toHaveLength(0);
    expect(aborted.logs.some((log) => log.action === "state_sync" && log.result === "conflict")).toBe(true);
    expect(aborted.logs.some((log) => log.action === "tick" && log.result === "aborted_conflict")).toBe(true);

    const rejectedHarness = makeDriverHarness({
      sync: {
        pullAndMerge: async () => ({ status: "up_to_date", local: "sha", remote: "sha" }),
        push: async () => ({ status: "rejected", detail: "non-fast-forward" }),
      },
    });
    rejectedHarness.multica.addIssue(
      makeIssue("issue-rejected", {
        identifier: "MULT-227",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    const rejected = await runDriverTick(rejectedHarness.options);
    expect(rejected.exitCode).toBe(1);
    expect(
      rejected.logs.some(
        (log) => log.action === "state_sync" && log.result === "rejected" && log.exit_code === 1,
      ),
    ).toBe(true);
    expect(rejected.logs.at(-1)).toMatchObject({ action: "tick", result: "error", exit_code: 1 });

    let pushCalls = 0;
    const okHarness = makeDriverHarness({
      sync: {
        pullAndMerge: async () => ({ status: "up_to_date", local: "sha", remote: "sha" }),
        push: async () => {
          pushCalls += 1;
          return { status: "pushed", detail: "ok" };
        },
      },
    });
    okHarness.multica.addIssue(
      makeIssue("issue-6", {
        identifier: "MULT-226",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    const pushed = await runDriverTick(okHarness.options);
    expect(pushed.exitCode).toBe(0);
    expect(pushCalls).toBe(1);
    expect(pushed.logs.some((log) => log.action === "state_sync" && log.result === "pushed")).toBe(true);
  });

  it("gates a fix node against its lineage root station and advances the root issue", async () => {
    const harness = makeDriverHarness();
    harness.multica.addIssue(
      makeIssue("root-232", {
        identifier: "MULT-232",
        status: "station_7",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    await startRun(harness.deps, {
      runId: "run-mult-232",
      rootIssue: "root-232",
      title: "多工位返工",
    });
    await syncState(harness.deps, "root-232", "run-mult-232");
    harness.multica.addIssue(
      makeIssue("fix-234", {
        identifier: "MULT-234",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
        parent_issue_id: "root-232",
      }),
      "root-232",
    );
    await syncState(harness.deps, "root-232", "run-mult-232");

    const seeded = await loadStateByRun(harness.store, harness.config, "run-mult-232");
    expect(seeded).not.toBeNull();
    if (!seeded) return;
    const rootNode = seeded.nodes["root-232"];
    expect(rootNode).toBeDefined();
    const fixNodeId = Object.keys(seeded.nodes).find((id) => id !== "root-232");
    expect(fixNodeId).toBeDefined();
    if (!rootNode || !fixNodeId) return;
    seeded.nodes["root-232"] = {
      ...rootNode,
      status: "failed",
      retries: 1,
      dispatched_at: "2026-12-21T05:00:00.000Z",
    };
    seeded.nodes[fixNodeId] = {
      ...seeded.nodes[fixNodeId]!,
      kind: "fix",
      fix_of: "root-232",
      status: "dispatched",
      dispatched_at: "2026-12-21T05:30:00.000Z",
    };
    await saveState(harness.store, harness.config, seeded, "seed fix node");

    await appendImplementation(harness.deps, "run-mult-232", fixNodeId, {
      author: "FlowDeveloper",
      commit: "479e123",
    });
    await appendReview(harness.deps, "run-mult-232", fixNodeId, {
      reviewer: "ReviewerQA",
      author: "FlowDeveloper",
      verdict: "approve",
    });

    const result = await runDriverTick(harness.options);
    expect(result.exitCode).toBe(0);
    const after = await loadStateByRun(harness.store, harness.config, "run-mult-232");
    expect(after?.nodes[fixNodeId]?.status).toBe("passed");
    expect(after?.nodes["root-232"]?.status).toBe("dispatched");
    expect(after?.issues["root-232"]?.status).toBe("stage_4");
    expect(after?.issues["fix-234"]?.status).toBe("done");
    expect(harness.multica.issues.get("root-232")?.status).toBe("stage_4");
    expect(harness.multica.issues.get("fix-234")?.status).toBe("done");
  });

  it("resolves stations, handlers and gates from the project-bound workflow.yaml instead of a fixed list", async () => {
    const customAgentId = "22222222-2222-4222-8222-222222222222";
    const resolver = new WorkflowContractResolver();
    const harness = makeDriverHarness({
      projectId: OTHER_PROJECT_ID,
      config: linearConfig({ project: "自定义项目", workflow: "自定义流水线" }),
      workflowResolver: resolver,
    });
    harness.multica.addIssue(
      makeIssue("issue-custom", {
        identifier: "MULT-300",
        title: "自定义工作流",
        status: "todo",
        project_id: OTHER_PROJECT_ID,
      }),
    );
    const workflowYaml = [
      "workflow:",
      "  id: 11111111-1111-4111-8111-111111111111",
      "  name: 自定义流水线",
      `  project_id: ${OTHER_PROJECT_ID}`,
      "statuses:",
      "  todo:",
      "    station: 待办",
      "    handler_type: none",
      "    next_status_key: custom_station",
      "    confirm_before_advance: false",
      "    skippable: false",
      "    manual_gate: false",
      "    evidence_required: []",
      "    evidence_format: 无需证据",
      "  custom_station:",
      "    station: 自定义工位",
      "    handler_type: agent",
      `    handler_id: ${customAgentId}`,
      "    next_status_key: done",
      "    confirm_before_advance: true",
      "    skippable: false",
      "    manual_gate: false",
      "    evidence_required:",
      "      - implementation",
      "    evidence_format: 自定义证据",
      "    instructions: 执行自定义工位说明",
      "  done:",
      "    station: 完成",
      "    handler_type: none",
      "    evidence_required: []",
      "    evidence_format: 完成",
      "",
    ].join("\n");
    await harness.store.writeFiles([{ path: "pipeline/workflow.yaml", content: workflowYaml }]);

    const tick = await runDriverTick(harness.options);
    expect(tick.exitCode).toBe(0);
    expect(tick.logs.some((log) => log.action === "dispatch" && log.detail?.includes("custom_station"))).toBe(
      true,
    );
    expect(
      harness.multica.statusCalls.filter((call) => call.id === "issue-custom").at(-1),
    ).toMatchObject({ status: "custom_station" });
    expect(
      harness.multica.assignCalls.filter((call) => call.id === "issue-custom").at(-1),
    ).toMatchObject({ agentId: customAgentId });
    expect(
      harness.multica.comments.some(
        (comment) =>
          comment.content.includes("自定义工位") && comment.content.includes("执行自定义工位说明"),
      ),
    ).toBe(true);
    expect(
      harness.multica.assignCalls.some(
        (call) =>
          call.agentId === FLOW_DESIGNER_ID ||
          call.agentId === FLOW_DEVELOPER_ID ||
          call.agentId === FLOW_TESTER_ID,
      ),
    ).toBe(false);
    expect(resolver.size).toBe(1);

    const assignsAfterFirst = harness.multica.assignCalls.length;
    const second = await runDriverTick(harness.options);
    expect(second.exitCode).toBe(0);
    expect(resolver.size).toBe(1);
    expect(harness.multica.assignCalls).toHaveLength(assignsAfterFirst);
  });

  it("rejects a workflow.yaml bound to a different project before dispatching anything", async () => {
    const harness = makeDriverHarness({
      projectId: OTHER_PROJECT_ID,
      config: linearConfig({ project: "其他项目", workflow: LINEAR_WORKFLOW_NAME }),
    });
    harness.multica.addIssue(
      makeIssue("issue-outside", {
        identifier: "MULT-301",
        project_id: OTHER_PROJECT_ID,
      }),
    );
    await harness.store.writeFiles([
      { path: "pipeline/workflow.yaml", content: workflowMappingYaml() },
    ]);

    const tick = await runDriverTick(harness.options);
    expect(tick.exitCode).toBe(1);
    const failure = tick.logs.find((log) => log.action === "workflow");
    expect(failure).toMatchObject({ result: "invalid", exit_code: 1 });
    expect(failure?.detail).toContain("does not match project");
    expect(harness.multica.statusCalls).toEqual([]);
    expect(harness.multica.assignCalls).toEqual([]);
  });
});
