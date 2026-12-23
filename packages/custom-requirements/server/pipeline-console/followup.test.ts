import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_WORKFLOW_YAML } from "./fixture";
import { executeFollowup, validateFollowupRequest, type FollowupPort } from "./followup";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

async function createFollowupRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pipeline-followup-test-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  const runsDir = path.join(dir, "runs");
  const runDir = path.join(runsDir, "run-mult-228");
  const pipelineDir = path.join(dir, "pipeline");
  await mkdir(runDir, { recursive: true });
  await mkdir(pipelineDir, { recursive: true });
  await writeFile(path.join(pipelineDir, "workflow.yaml"), DEMO_WORKFLOW_YAML);
  await writeFile(
    path.join(runsDir, "index.json"),
    `${JSON.stringify(
      {
        version: 1,
        active_run: "run-mult-228",
        updated_at: "2026-12-22T09:00:00.000Z",
        runs: [
          {
            id: "run-mult-228",
            title: "卡住的需求",
            status: "waiting_confirmation",
            root_issue: "root-1",
            root_issue_identifier: "MULT-228",
            updated_at: "2026-12-22T09:00:00.000Z",
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(runDir, "state.json"),
    `${JSON.stringify(
      {
        version: 1,
        run: "run-mult-228",
        root_issue: "root-1",
        created_at: "2026-12-22T08:00:00.000Z",
        updated_at: "2026-12-22T09:20:00.000Z",
        issues: {
          "root-1": {
            id: "root-1",
            identifier: "MULT-228",
            status: "blocked",
            status_category: "blocked",
          },
          "child-1": {
            id: "child-1",
            identifier: "MULT-229",
            status: "flow_design",
            status_category: "in_progress",
          },
          "done-1": {
            id: "done-1",
            identifier: "MULT-230",
            status: "done",
            status_category: "done",
          },
          "cancelled-1": {
            id: "cancelled-1",
            identifier: "MULT-231",
            status: "cancelled",
            status_category: "cancelled",
          },
        },
        nodes: {
          "root-1": {
            node_id: "root-1",
            issue_id: "root-1",
            identifier: "MULT-228",
            status: "blocked",
            dispatched_at: "2026-12-22T09:00:00.000Z",
            updated_at: "2026-12-22T09:20:00.000Z",
          },
          "child-1": {
            node_id: "child-1",
            issue_id: "child-1",
            identifier: "MULT-229",
            status: "dispatched",
          },
          "done-1": {
            node_id: "done-1",
            issue_id: "done-1",
            identifier: "MULT-230",
            status: "passed",
          },
          "cancelled-1": {
            node_id: "cancelled-1",
            issue_id: "cancelled-1",
            identifier: "MULT-231",
            status: "cancelled",
          },
        },
        dispatch: {
          "root-1": {
            issue_id: "root-1",
            agent_id: "agent-design",
            at: "2026-12-22T09:00:00.000Z",
          },
          "station:root-1:flow_design": {
            issue_id: "root-1",
            agent_id: "agent-design",
            at: "2026-12-22T09:00:00.000Z",
          },
          "other:keep": {
            issue_id: "done-1",
            agent_id: "agent-dev",
            at: "2026-12-22T08:30:00.000Z",
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  git(dir, ["add", "."]);
  git(dir, ["commit", "-q", "-m", "initial followup state"]);
  git(dir, ["branch", "pipeline/state"]);
  return dir;
}

function fakeFollowupPort(overrides: Partial<FollowupPort> = {}) {
  const addComment = vi.fn(
    overrides.addComment ??
      (async (_issueId: string, _content: string, _key: string) => undefined),
  );
  const updateIssueStatus = vi.fn(
    overrides.updateIssueStatus ?? (async (_issueId: string, _status: string) => undefined),
  );
  const cancelTask = vi.fn(overrides.cancelTask ?? (async (_taskId: string) => undefined));
  const triggerLoop = vi.fn(
    overrides.triggerLoop ?? (async (_runId: string) => ({ triggered: true })),
  );
  const port: FollowupPort = {
    addComment,
    updateIssueStatus,
    cancelTask,
    triggerLoop,
  };
  return { port, addComment, updateIssueStatus, cancelTask, triggerLoop };
}

const basePayload = {
  run_id: "run-mult-228",
  node_id: "root-1",
  issue_id: "root-1",
  node_identifier: "MULT-228",
  issue_identifier: "MULT-228",
  actor: "xhb",
  expected: { node_status: "blocked", issue_status: "blocked" },
};

interface StoredState {
  updated_at?: string;
  issues: Record<string, { status?: string; status_category?: string }>;
  nodes: Record<string, { status?: string; dispatched_at?: string | null }>;
  dispatch?: Record<string, unknown>;
}

function readState(repo: string): StoredState {
  return JSON.parse(git(repo, ["show", "pipeline/state:runs/run-mult-228/state.json"])) as StoredState;
}

function readIndex(repo: string): { runs: Array<{ id: string; status?: string; updated_at?: string }>; updated_at?: string } {
  return JSON.parse(git(repo, ["show", "pipeline/state:runs/index.json"])) as {
    runs: Array<{ id: string; status?: string; updated_at?: string }>;
    updated_at?: string;
  };
}

describe("validateFollowupRequest", () => {
  it("rejects unknown actions and missing required fields", () => {
    expect(validateFollowupRequest(null)).toMatchObject({ ok: false, action: null });
    expect(validateFollowupRequest({ ...basePayload, action: "pause" })).toMatchObject({
      ok: false,
      action: null,
    });
    expect(validateFollowupRequest({ ...basePayload, action: "resume", actor: " " })).toMatchObject({
      ok: false,
      action: "resume",
    });
    expect(
      validateFollowupRequest({ ...basePayload, action: "resume", resume_status_key: "" }),
    ).toMatchObject({ ok: false, action: "resume" });
    expect(validateFollowupRequest({ ...basePayload, action: "cancel_task" })).toMatchObject({
      ok: false,
      action: "cancel_task",
    });
    expect(
      validateFollowupRequest({ ...basePayload, action: "resume", expected: { node_status: "blocked" } }),
    ).toMatchObject({ ok: false, action: "resume" });
  });

  it("normalizes defaults for identifiers and expected state", () => {
    const result = validateFollowupRequest({
      action: "cancel_task",
      run_id: " run-1 ",
      node_id: "node-1",
      issue_id: "issue-1",
      actor: " xhb ",
      task_id: " task-1 ",
      expected: { node_status: "blocked", issue_status: "blocked", active_task_id: "task-1" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      action: "cancel_task",
      run_id: "run-1",
      node_identifier: "node-1",
      issue_identifier: "issue-1",
      actor: "xhb",
      task_id: "task-1",
      gate_name: "卡住处理 · 后续操作",
      expected: { node_status: "blocked", issue_status: "blocked", active_task_id: "task-1" },
    });
  });
});

describe("executeFollowup", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await createFollowupRepo();
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("rejects a stale expected state with a conflict and writes nothing", async () => {
    const { port, addComment, updateIssueStatus, cancelTask } = fakeFollowupPort();
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: {
        ...basePayload,
        action: "resume",
        resume_status_key: "flow_design",
        expected: { node_status: "pending", issue_status: "blocked" },
      },
    });
    expect(outcome).toMatchObject({ ok: false, action: "resume", stage: "conflict" });
    expect(addComment).not.toHaveBeenCalled();
    expect(updateIssueStatus).not.toHaveBeenCalled();
    expect(cancelTask).not.toHaveBeenCalled();
    expect(git(repo, ["ls-tree", "--name-only", "pipeline/state", "decisions"])).toBe("");
  });

  it("cancels the active task, records a follow-up decision and keeps the node blocked", async () => {
    const { port, addComment, updateIssueStatus, cancelTask, triggerLoop } = fakeFollowupPort();
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: {
        ...basePayload,
        action: "cancel_task",
        task_id: "task-1",
        comment: "排队太久",
        expected: { node_status: "blocked", issue_status: "blocked", active_task_id: "task-1" },
      },
      now: Date.parse("2026-12-22T09:30:00.000Z"),
      id: "dec-cancel",
    });
    expect(outcome).toMatchObject({
      ok: true,
      action: "cancel_task",
      decision_id: "dec-cancel",
      decision_path: "decisions/dec-cancel.json",
      status_to: null,
      task_cancelled: true,
    });
    expect(cancelTask).toHaveBeenCalledWith("task-1");
    expect(updateIssueStatus).not.toHaveBeenCalled();
    expect(triggerLoop).not.toHaveBeenCalled();
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addComment.mock.calls[0]?.[0]).toBe("root-1");
    expect(String(addComment.mock.calls[0]?.[1])).toContain("## 后续操作");
    expect(String(addComment.mock.calls[0]?.[1])).toContain("取消任务");
    expect(String(addComment.mock.calls[0]?.[1])).toContain("task-1");
    expect(addComment.mock.calls[0]?.[2]).toMatch(
      /^followup:cancel_task:run-mult-228:root-1:[0-9a-f]{16}$/,
    );

    const stored = JSON.parse(
      git(repo, ["show", "pipeline/state:decisions/dec-cancel.json"]),
    ) as Record<string, unknown>;
    expect(stored).toMatchObject({
      id: "dec-cancel",
      kind: "followup",
      choice: "cancel_task",
      choice_label: "取消任务",
      actor: "xhb",
      status_from: "blocked",
      status_to: null,
      task_id: "task-1",
      at: "2026-12-22T09:30:00.000Z",
    });
    expect(readState(repo).nodes["root-1"]?.status).toBe("blocked");
    expect(readState(repo).issues["root-1"]?.status).toBe("blocked");
    expect(git(repo, ["status", "--porcelain"])).toBe("");
  });

  it("leaves the state branch untouched when cancelling the task fails", async () => {
    const { port, addComment } = fakeFollowupPort({
      cancelTask: vi.fn(async () => {
        throw new Error("取消任务失败（HTTP 409：任务已结束）");
      }),
    });
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: {
        ...basePayload,
        action: "cancel_task",
        task_id: "task-1",
        expected: { node_status: "blocked", issue_status: "blocked", active_task_id: "task-1" },
      },
    });
    expect(outcome).toMatchObject({ ok: false, action: "cancel_task", stage: "task" });
    expect(outcome.error).toContain("409");
    expect(addComment).not.toHaveBeenCalled();
    expect(git(repo, ["ls-tree", "--name-only", "pipeline/state", "decisions"])).toBe("");
  });

  it("rejects a task id that no longer matches the expected active task", async () => {
    const { port, cancelTask } = fakeFollowupPort();
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: {
        ...basePayload,
        action: "cancel_task",
        task_id: "task-2",
        expected: { node_status: "blocked", issue_status: "blocked", active_task_id: "task-1" },
      },
    });
    expect(outcome).toMatchObject({ ok: false, action: "cancel_task", stage: "conflict" });
    expect(cancelTask).not.toHaveBeenCalled();
  });

  it("resumes a takeover by restoring the issue status and keeping dispatch facts", async () => {
    const { port, addComment, updateIssueStatus, triggerLoop } = fakeFollowupPort();
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: {
        ...basePayload,
        action: "resume",
        resume_status_key: "flow_design",
        comment: "继续推进",
      },
      now: Date.parse("2026-12-22T09:40:00.000Z"),
      id: "dec-resume",
    });
    expect(outcome).toMatchObject({
      ok: true,
      action: "resume",
      decision_id: "dec-resume",
      decision_path: "decisions/dec-resume.json",
      status_to: "flow_design",
      loop_triggered: true,
    });
    expect(triggerLoop).toHaveBeenCalledWith("run-mult-228");
    expect(updateIssueStatus).toHaveBeenCalledWith("root-1", "flow_design");
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(String(addComment.mock.calls[0]?.[1])).toContain("恢复自动推进");
    expect(String(addComment.mock.calls[0]?.[1])).toContain("结果状态：flow_design");

    const state = readState(repo);
    expect(state.nodes["root-1"]).toMatchObject({ status: "pending", dispatched_at: null });
    expect(state.issues["root-1"]).toMatchObject({
      status: "flow_design",
      status_category: "started",
    });
    expect(state.dispatch?.["root-1"]).toBeDefined();
    expect(state.dispatch?.["station:root-1:flow_design"]).toBeDefined();
    expect(state.dispatch?.["other:keep"]).toBeDefined();
    expect(state.updated_at).toBe("2026-12-22T09:40:00.000Z");
    const index = readIndex(repo);
    expect(index.updated_at).toBe("2026-12-22T09:40:00.000Z");
    expect(index.runs.find((entry) => entry.id === "run-mult-228")?.updated_at).toBe(
      "2026-12-22T09:40:00.000Z",
    );

    const stored = JSON.parse(
      git(repo, ["show", "pipeline/state:decisions/dec-resume.json"]),
    ) as Record<string, unknown>;
    expect(stored).toMatchObject({
      kind: "followup",
      choice: "resume",
      choice_label: "恢复自动推进",
      status_from: "blocked",
      status_to: "flow_design",
      auto_advance: true,
    });
    expect(git(repo, ["status", "--porcelain"])).toBe("");
  });

  it("redispatch also clears the node dispatch records", async () => {
    const { port } = fakeFollowupPort();
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...basePayload, action: "redispatch", resume_status_key: "flow_design" },
      now: Date.parse("2026-12-22T09:45:00.000Z"),
      id: "dec-redispatch",
    });
    expect(outcome).toMatchObject({
      ok: true,
      action: "redispatch",
      status_to: "flow_design",
    });
    const state = readState(repo);
    expect(state.nodes["root-1"]).toMatchObject({ status: "pending", dispatched_at: null });
    expect(state.issues["root-1"]).toMatchObject({ status: "flow_design" });
    expect(state.dispatch?.["root-1"]).toBeUndefined();
    expect(state.dispatch?.["station:root-1:flow_design"]).toBeUndefined();
    expect(state.dispatch?.["other:keep"]).toBeDefined();
  });

  it("rejects a resume target outside the workflow and keeps the state unchanged", async () => {
    const { port, updateIssueStatus } = fakeFollowupPort();
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...basePayload, action: "resume", resume_status_key: "unknown_status" },
    });
    expect(outcome).toMatchObject({ ok: false, action: "resume", stage: "validate" });
    expect(outcome.error).toContain("unknown_status");
    expect(updateIssueStatus).not.toHaveBeenCalled();
    expect(readState(repo).nodes["root-1"]?.status).toBe("blocked");
    expect(git(repo, ["ls-tree", "--name-only", "pipeline/state", "decisions"])).toBe("");
  });

  it("rejects a resume target that is blocked or terminal", async () => {
    const { port } = fakeFollowupPort();
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...basePayload, action: "resume", resume_status_key: "done" },
    });
    expect(outcome).toMatchObject({ ok: false, action: "resume", stage: "validate" });
    expect(outcome.error).toContain("done");
  });

  it("reports a conflict when the takeover was already released", async () => {
    const { port } = fakeFollowupPort();
    const first = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...basePayload, action: "resume", resume_status_key: "flow_design" },
      now: Date.parse("2026-12-22T09:40:00.000Z"),
      id: "dec-resume",
    });
    expect(first.ok).toBe(true);
    const second = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...basePayload, action: "resume", resume_status_key: "flow_design" },
      now: Date.parse("2026-12-22T09:41:00.000Z"),
      id: "dec-resume-2",
    });
    expect(second).toMatchObject({ ok: false, action: "resume", stage: "conflict" });
  });

  it("succeeds even when the post-write loop trigger is unavailable", async () => {
    const { port } = fakeFollowupPort({
      triggerLoop: vi.fn(async () => {
        throw new Error("触发端点不可用");
      }),
    });
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...basePayload, action: "resume", resume_status_key: "flow_design" },
      id: "dec-resume",
    });
    expect(outcome).toMatchObject({
      ok: true,
      action: "resume",
      status_to: "flow_design",
      loop_triggered: false,
      loop_message: "触发端点不可用",
    });
  });

  it("reports the issue stage when the status restore fails after the state write", async () => {
    const { port } = fakeFollowupPort({
      updateIssueStatus: vi.fn(async () => {
        throw new Error("更新 Issue 状态失败（HTTP 500）");
      }),
    });
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...basePayload, action: "resume", resume_status_key: "flow_design" },
      id: "dec-resume",
    });
    expect(outcome).toMatchObject({
      ok: false,
      action: "resume",
      stage: "issue",
      decision_id: "dec-resume",
      decision_path: "decisions/dec-resume.json",
    });
    expect(readState(repo).nodes["root-1"]?.status).toBe("pending");
  });

  it("terminates the run, cancels active issues and best-effort cancels the active task", async () => {
    const { port, updateIssueStatus, cancelTask } = fakeFollowupPort();
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: {
        ...basePayload,
        action: "terminate",
        expected: { node_status: "blocked", issue_status: "blocked", active_task_id: "task-1" },
      },
      now: Date.parse("2026-12-22T09:50:00.000Z"),
      id: "dec-terminate",
    });
    expect(outcome).toMatchObject({
      ok: true,
      action: "terminate",
      decision_id: "dec-terminate",
      status_to: "cancelled",
      task_cancelled: true,
    });
    expect(cancelTask).toHaveBeenCalledWith("task-1");
    expect(updateIssueStatus).toHaveBeenCalledWith("root-1", "cancelled");
    expect(updateIssueStatus).toHaveBeenCalledWith("child-1", "cancelled");
    expect(updateIssueStatus).not.toHaveBeenCalledWith("done-1", "cancelled");
    expect(updateIssueStatus).not.toHaveBeenCalledWith("cancelled-1", "cancelled");
    const state = readState(repo);
    expect(state.issues["root-1"]).toMatchObject({
      status: "cancelled",
      status_category: "cancelled",
    });
    expect(state.issues["done-1"]?.status).toBe("done");
    expect(state.nodes["root-1"]?.status).toBe("cancelled");
    expect(state.nodes["done-1"]?.status).toBe("passed");
    expect(readIndex(repo).runs.find((entry) => entry.id === "run-mult-228")?.status).toBe(
      "cancelled",
    );
  });

  it("still terminates when the best-effort task cancel fails", async () => {
    const { port, updateIssueStatus } = fakeFollowupPort({
      cancelTask: vi.fn(async () => {
        throw new Error("任务已结束");
      }),
    });
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: {
        ...basePayload,
        action: "terminate",
        expected: { node_status: "blocked", issue_status: "blocked", active_task_id: "task-1" },
      },
      id: "dec-terminate",
    });
    expect(outcome).toMatchObject({
      ok: true,
      action: "terminate",
      status_to: "cancelled",
      task_cancelled: false,
    });
    expect(updateIssueStatus).toHaveBeenCalledWith("root-1", "cancelled");
  });

  it("handles trigger_loop without writing decisions, comments or state", async () => {
    const { port, addComment, triggerLoop } = fakeFollowupPort({
      triggerLoop: vi.fn(async () => ({ triggered: false, message: "未配置控制循环触发能力" })),
    });
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...basePayload, action: "trigger_loop" },
      id: "dec-loop",
    });
    expect(outcome).toMatchObject({
      ok: true,
      action: "trigger_loop",
      loop_triggered: false,
      loop_message: "未配置控制循环触发能力",
    });
    expect(triggerLoop).toHaveBeenCalledWith("run-mult-228");
    expect(addComment).not.toHaveBeenCalled();
    expect(git(repo, ["ls-tree", "--name-only", "pipeline/state", "decisions"])).toBe("");
  });

  it("reports the trigger stage when an explicit trigger_loop call fails", async () => {
    const { port } = fakeFollowupPort({
      triggerLoop: vi.fn(async () => {
        throw new Error("触发失败");
      }),
    });
    const outcome = await executeFollowup(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...basePayload, action: "trigger_loop" },
    });
    expect(outcome).toMatchObject({ ok: false, action: "trigger_loop", stage: "trigger" });
  });
});
