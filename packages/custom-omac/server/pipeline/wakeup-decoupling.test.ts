import { describe, expect, it } from "vitest";
import { defaultConfig } from "./config.ts";
import { runDriverTick } from "./driver.ts";
import { createPipelineDeps, startRun } from "./engine.ts";
import { MemoryStateStore } from "./state-branch.ts";
import { FakeMultica, REPO_ROOT, makeIssue } from "./test-support.ts";
import { MANUAL_SIGNOFF_MARKER, LINEAR_PROJECT_ID, LINEAR_PROJECT_NAME, LINEAR_WORKFLOW_NAME } from "./workflow.ts";

const REVIEW_MEMBER_ID = "30dc0192-201a-4ca2-8435-622c1fd8ae24";
const FLOW_DEVELOPER_ID = "abe90ca8-bc70-4190-9d54-b7c21f5c9c21";
const NOW = "2026-12-22T14:30:00.000Z";

function harness() {
  const multica = new FakeMultica();
  const store = new MemoryStateStore();
  const config = defaultConfig({
    project: LINEAR_PROJECT_NAME,
    workflow: LINEAR_WORKFLOW_NAME,
    workspace_id: "ws-1",
    agents: { default: "agent-dev" },
  });
  const deps = createPipelineDeps({
    cwd: REPO_ROOT,
    config,
    multica,
    store,
    now: () => NOW,
  });
  return { multica, store, config, deps };
}

describe("manual gate wakeup decoupling", () => {
  it("registers a continuous wakeup filtered to the sign-off marker and does not rebuild it after it is consumed", async () => {
    const { multica, store, config, deps } = harness();
    multica.addIssue(
      makeIssue("issue-gate", {
        identifier: "MULT-240",
        title: "方案设计确认门禁",
        status: "flow_design_review",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    await startRun(deps, {
      runId: "run-mult-240",
      rootIssue: "issue-gate",
      title: "方案设计确认门禁",
    });
    const options = {
      cwd: REPO_ROOT,
      config,
      multica,
      store,
      now: () => NOW,
    };

    await runDriverTick(options);
    expect(multica.wakeups).toHaveLength(1);
    expect(multica.wakeups[0]?.options).toMatchObject({
      event: ["comment.created"],
      filterActorType: "member",
      filterActorId: REVIEW_MEMBER_ID,
      filterCommentMarker: MANUAL_SIGNOFF_MARKER,
      mode: "continuous",
      agentId: FLOW_DEVELOPER_ID,
    });
    expect(multica.wakeups[0]?.options.instruction).toContain("若评论不匹配签认模板，不发表任何评论");

    // A consumed continuous rule is reported as disabled by the platform. The
    // driver must recognise it as the gate's rule instead of creating another
    // one (the MULT-240 repeated-wakeup / empty-reply loop).
    const record = multica.wakeupRecords.get("issue-gate")?.[0];
    expect(record).toBeTruthy();
    record!.enabled = false;
    record!.disabled_at = "2026-12-22T14:31:00.000Z";
    const commitsBefore = store.commits;

    const second = await runDriverTick(options);
    expect(second.exitCode).toBe(0);
    expect(multica.wakeups).toHaveLength(1);
    expect(store.commits).toBe(commitsBefore);
    expect(multica.wakeupRecords.get("issue-gate")).toHaveLength(1);
  });

  it("replaces a legacy once/unfiltered gate rule with one marker-filtered rule and disables the old one", async () => {
    const { multica, store, config, deps } = harness();
    multica.addIssue(
      makeIssue("issue-legacy", {
        identifier: "MULT-241",
        title: "旧规则手工门禁",
        status: "flow_design_review",
        project_id: LINEAR_PROJECT_ID,
      }),
    );
    multica.wakeupRecords.set("issue-legacy", [
      {
        id: "legacy-wakeup",
        agent_id: FLOW_DEVELOPER_ID,
        mode: "once",
        event_types: ["comment.created"],
        filter_actor_type: "member",
        filter_actor_id: REVIEW_MEMBER_ID,
        filter_comment_marker: null,
        enabled: false,
      },
    ]);

    await startRun(deps, {
      runId: "run-mult-241",
      rootIssue: "issue-legacy",
      title: "旧规则手工门禁",
    });

    await runDriverTick({ cwd: REPO_ROOT, config, multica, store, now: () => NOW });

    expect(multica.wakeups).toHaveLength(1);
    expect(multica.wakeups[0]?.options).toMatchObject({
      mode: "continuous",
      filterCommentMarker: MANUAL_SIGNOFF_MARKER,
    });
    const records = multica.wakeupRecords.get("issue-legacy") ?? [];
    expect(records).toHaveLength(2);
    expect(records.find((item) => item.id === "legacy-wakeup")?.enabled).toBe(false);
    expect(records.find((item) => item.id !== "legacy-wakeup")?.enabled).toBe(true);
    expect(multica.calls.some((call) => call.method === "issueWakeupDisable")).toBe(true);
  });
});
