import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecisionPort } from "./decision";
import { appendDecisionFile, executeDecision } from "./decision";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

async function createStateRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pipeline-decision-test-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  await writeFile(path.join(dir, "state.json"), '{"version":1}\n');
  git(dir, ["add", "state.json"]);
  git(dir, ["commit", "-q", "-m", "initial state"]);
  git(dir, ["branch", "pipeline/state"]);
  return dir;
}

const signoffPayload = {
  kind: "signoff",
  run_id: "run-m1-196",
  node_id: "node-1",
  node_identifier: "MULT-199",
  issue_id: "issue-1",
  issue_identifier: "MULT-199",
  gate_name: "G5 人工审核",
  status_from: "flow_review",
  next_status_key: "flow_merge",
  back_status_key: "stage_4",
  choice: "approve",
  actor: "XHB",
  comment: "契约确认",
  auto_advance: true,
  conditions: [{ label: "独立评审", checked: true }],
  evidence_path: "evidence/run-m1-196/node-1/3.json",
  gate_hash: "a".repeat(64),
};

const escalationPayload = {
  kind: "escalation",
  run_id: "run-m1-196",
  node_id: "node-2",
  node_identifier: "MULT-201",
  issue_id: "issue-2",
  issue_identifier: "MULT-201",
  gate_name: "G3 开发 · 重试超限",
  status_from: "",
  choice: "adjust_acceptance",
  actor: "XHB",
  comment: "调整阈值",
  reason: "independent_review rejected",
  attempts: [{ attempt: 1, verdict: "fail", reason: "reject", evidence_path: "evidence/a.json", at: "2026-12-20T10:00:00.000Z" }],
};

function fakePort(overrides: Partial<DecisionPort> = {}) {
  const addComment = vi.fn(async (_issueId: string, _content: string, _idempotencyKey: string) => undefined);
  const updateIssueStatus = vi.fn(async (_issueId: string, _status: string) => undefined);
  return {
    port: { addComment, updateIssueStatus, ...overrides } satisfies DecisionPort,
    addComment,
    updateIssueStatus,
  };
}

describe("pipeline console decision write-back", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await createStateRepo();
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("writes the decision file, comment and status update for a sign-off", async () => {
    const { port, addComment, updateIssueStatus } = fakePort();
    const outcome = await executeDecision(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: signoffPayload,
      now: Date.parse("2026-12-20T12:30:00.000Z"),
      id: "dec-test1",
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.status_updated).toBe("flow_merge");
    expect(outcome.decision?.path).toBe("decisions/dec-test1.json");
    expect(outcome.decision?.actor).toBe("XHB");
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addComment.mock.calls[0]?.[0]).toBe("issue-1");
    expect(String(addComment.mock.calls[0]?.[1])).toContain("## 人工门禁签认");
    expect(addComment.mock.calls[0]?.[2]).toBe("pipeline-console:decision:dec-test1");
    expect(updateIssueStatus).toHaveBeenCalledWith("issue-1", "flow_merge");

    const stored = JSON.parse(git(repo, ["show", "pipeline/state:decisions/dec-test1.json"])) as Record<string, unknown>;
    expect(stored.id).toBe("dec-test1");
    expect(stored.choice).toBe("approve");
    expect(stored.status_to).toBe("flow_merge");
    expect(stored.at).toBe("2026-12-20T12:30:00.000Z");
    expect(stored.path).toBeUndefined();
    const log = git(repo, ["log", "--format=%s", "-1", "pipeline/state"]);
    expect(log).toContain("dec-test1");
    expect(git(repo, ["status", "--porcelain"])).toBe("");
  });

  it("records an escalation decision without touching issue status", async () => {
    const { port, addComment, updateIssueStatus } = fakePort();
    const outcome = await executeDecision(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: escalationPayload,
      now: Date.parse("2026-12-20T12:31:00.000Z"),
      id: "dec-test2",
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.status_updated).toBeNull();
    expect(updateIssueStatus).not.toHaveBeenCalled();
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(String(addComment.mock.calls[0]?.[1])).toContain("## 升级决策");
    expect(String(addComment.mock.calls[0]?.[1])).toContain("调整验收标准");
    const stored = JSON.parse(git(repo, ["show", "pipeline/state:decisions/dec-test2.json"])) as Record<string, unknown>;
    expect(stored.kind).toBe("escalation");
    expect(stored.status_to).toBeNull();
  });

  it("is idempotent when the same decision id is appended twice", async () => {
    const record = {
      id: "dec-dup",
      run_id: "run-m1-196",
      kind: "signoff" as const,
      node_id: "node-1",
      node_identifier: "MULT-199",
      issue_id: "issue-1",
      issue_identifier: "MULT-199",
      gate_name: "G5 人工审核",
      choice: "approve",
      choice_label: "确认",
      actor: "XHB",
      comment: "",
      auto_advance: true,
      status_from: "flow_review",
      status_to: "flow_merge",
      conditions: [],
      at: "2026-12-20T12:00:00.000Z",
    };
    const first = await appendDecisionFile(repo, "pipeline/state", "dec-dup", record);
    expect(first.created).toBe(true);
    const second = await appendDecisionFile(repo, "pipeline/state", "dec-dup", record);
    expect(second.created).toBe(false);
    expect(second.commit).toBe(first.commit);
    expect(git(repo, ["rev-parse", "pipeline/state"])).toBe(first.commit);
  });

  it("rejects invalid payloads before writing anything", async () => {
    const { port, addComment, updateIssueStatus } = fakePort();
    const outcome = await executeDecision(port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: { ...signoffPayload, choice: "bogus" },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.stage).toBe("validate");
    expect(addComment).not.toHaveBeenCalled();
    expect(updateIssueStatus).not.toHaveBeenCalled();
    expect(git(repo, ["log", "--format=%s", "-1", "pipeline/state"])).toBe("initial state");
  });

  it("reports a missing state branch as a decision_file failure", async () => {
    const { port, addComment } = fakePort();
    const outcome = await executeDecision(port, {
      repoPath: repo,
      branch: "pipeline/missing",
      payload: signoffPayload,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.stage).toBe("decision_file");
    expect(outcome.error).toContain("pipeline/missing");
    expect(addComment).not.toHaveBeenCalled();
  });

  it("surfaces comment and status failures with the stage and partial outcome", async () => {
    const commentFail = fakePort({
      addComment: vi.fn(async (_issueId: string, _content: string, _key: string) => {
        throw new Error("HTTP 403 forbidden");
      }),
    });
    const first = await executeDecision(commentFail.port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: signoffPayload,
      id: "dec-fail-comment",
    });
    expect(first.ok).toBe(false);
    expect(first.stage).toBe("comment");
    expect(first.error).toContain("decisions/dec-fail-comment.json");
    expect(first.error).toContain("HTTP 403 forbidden");
    expect(git(repo, ["show", "pipeline/state:decisions/dec-fail-comment.json"])).toContain("dec-fail-comment");

    const statusFail = fakePort({
      updateIssueStatus: vi.fn(async (_issueId: string, _status: string) => {
        throw new Error("HTTP 500 upstream");
      }),
    });
    const second = await executeDecision(statusFail.port, {
      repoPath: repo,
      branch: "pipeline/state",
      payload: signoffPayload,
      id: "dec-fail-status",
    });
    expect(second.ok).toBe(false);
    expect(second.stage).toBe("status");
    expect(second.error).toContain("flow_merge");
    expect(statusFail.addComment).toHaveBeenCalledTimes(1);
  });
});
