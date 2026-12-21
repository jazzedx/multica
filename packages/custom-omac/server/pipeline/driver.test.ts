import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig, type PipelineConfig } from "./config.ts";
import { driverRunId, runDriverTick, type DriverLogRecord, type DriverOptions } from "./driver.ts";
import { createPipelineDeps, startRun, type PipelineDeps } from "./engine.ts";
import { appendToChain, verifyEvidenceChain } from "./evidence-chain.ts";
import { acquireFileLock } from "./lock.ts";
import type { EvidencePayload } from "./schemas.ts";
import { MemoryStateStore } from "./state-branch.ts";
import {
  FakeMultica,
  REPO_ROOT,
  makeIssue,
  readFixture,
} from "./test-support.ts";
import { LINEAR_PROJECT_ID, LINEAR_PROJECT_NAME, LINEAR_WORKFLOW_NAME } from "./workflow.ts";

const OTHER_PROJECT_ID = "9398930c-ee7e-4b6e-929c-afcc2c77140c";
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

async function evidencePair(
  nodeId: string,
  options: { reviewVerdict?: "approve" | "reject"; includeReview?: boolean } = {},
): Promise<string[]> {
  const implementation = {
    ...((await readFixture("implementation")) as EvidencePayload),
    node_id: nodeId,
  } as EvidencePayload;
  const first = appendToChain([], implementation);
  if (options.includeReview === false) return [`${JSON.stringify(first, null, 2)}\n`];
  const review = {
    ...((await readFixture("review")) as EvidencePayload),
    node_id: nodeId,
    ...(options.reviewVerdict ? { verdict: options.reviewVerdict } : {}),
  } as EvidencePayload;
  const second = appendToChain([first], review);
  return [`${JSON.stringify(first, null, 2)}\n`, `${JSON.stringify(second, null, 2)}\n`];
}

describe("flowpilot driver", () => {
  it("derives stable run ids from issue identifiers", () => {
    expect(driverRunId({ id: "uuid-1", identifier: "MULT-220" })).toBe("run-mult-220");
    expect(driverRunId({ id: "uuid-1", identifier: "MULT-220" })).toBe(
      driverRunId({ id: "uuid-1", identifier: "MULT-220" }),
    );
    expect(driverRunId({ id: "AbC-123" })).toBe("run-issue-abc-123");
  });

  it("discovers project todo issues, starts one run, dispatches once, and ignores other projects/children", async () => {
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
    expect(harness.multica.assignCalls.filter((call) => call.id === "issue-1")).toEqual([
      { id: "issue-1", agentId: "agent-dev", options: { noStart: false } },
    ]);
    expect(harness.multica.comments.filter((comment) => comment.id === "issue-1")).toHaveLength(1);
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
  });

  it("waits for complete evidence before gating, then gates once and advances status", async () => {
    const harness = makeDriverHarness();
    harness.multica.addIssue(
      makeIssue("issue-1", {
        identifier: "MULT-220",
        title: "门禁推进",
        status: "todo",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    await runDriverTick(harness.options);

    const [implementationText] = await evidencePair("issue-1", { includeReview: false });
    await harness.store.writeFiles([
      { path: "evidence/run-mult-220/issue-1/1.json", content: implementationText! },
    ]);
    const commitsBeforePartial = harness.store.commits;
    const partial = await runDriverTick(harness.options);
    expect(partial.exitCode).toBe(0);
    expect(await harness.store.readText("evidence/run-mult-220/issue-1/3.json")).toBeNull();
    expect(harness.store.commits).toBe(commitsBeforePartial);
    expect(harness.multica.createCalls).toHaveLength(0);
    expect(harness.multica.statusCalls).toHaveLength(0);

    const [implText, reviewText] = await evidencePair("issue-1");
    await harness.store.writeFiles([
      { path: "evidence/run-mult-220/issue-1/1.json", content: implText! },
      { path: "evidence/run-mult-220/issue-1/2.json", content: reviewText! },
    ]);
    const gated = await runDriverTick(harness.options);
    expect(gated.exitCode).toBe(0);
    const gateRaw = await harness.store.readText("evidence/run-mult-220/issue-1/3.json");
    expect(gateRaw).toContain('"type": "gate"');
    expect(gateRaw).toContain('"verdict": "pass"');
    const chain = [
      JSON.parse((await harness.store.readText("evidence/run-mult-220/issue-1/1.json")) ?? "null"),
      JSON.parse((await harness.store.readText("evidence/run-mult-220/issue-1/2.json")) ?? "null"),
      JSON.parse(gateRaw ?? "null"),
    ];
    expect(verifyEvidenceChain(chain).valid).toBe(true);
    expect(harness.multica.statusCalls).toEqual([
      { id: "issue-1", status: "flow_design", options: { noStart: false } },
    ]);
    expect(gated.logs.some((log) => log.action === "gate" && log.result === "pass")).toBe(true);

    const commitsAfterGate = harness.store.commits;
    const repeat = await runDriverTick(harness.options);
    expect(repeat.exitCode).toBe(0);
    expect(harness.store.commits).toBe(commitsAfterGate);
    expect(harness.multica.statusCalls).toHaveLength(1);
    expect(await harness.store.readText("evidence/run-mult-220/issue-1/4.json")).toBeNull();
  });

  it("stops at flow_review and idempotently ensures a member wakeup without signing off", async () => {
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
      filterActorId: "30dc0192-201a-4ca2-8435-622c1fd8ae24",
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
    const [implText, reviewText] = await evidencePair("issue-3", { reviewVerdict: "reject" });
    await harness.store.writeFiles([
      { path: "evidence/run-mult-223/issue-3/1.json", content: implText! },
      { path: "evidence/run-mult-223/issue-3/2.json", content: reviewText! },
    ]);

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

  it("backs off failing runs and retries after the backoff window", async () => {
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
    expect(failed.exitCode).toBe(0);
    expect(failed.runs[0]?.error).toContain("timed out");
    expect(failed.logs.some((log) => log.action === "error" && log.exit_code === 1)).toBe(true);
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

  it("aborts the round on remote state conflict and pushes after a successful round", async () => {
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
});
