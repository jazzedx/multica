// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  buildEvidence,
  candidateExists,
  selectCandidate,
  type EvidenceSource,
  type EnvironmentFact,
  type PullRequestFact,
  type RunFact,
} from "./candidate-model";

const REVIEWER = "质量审查 Reviewer";
const QA = "质量验证 QA";

const AGENTS = [
  { id: "agent-reviewer", name: REVIEWER },
  { id: "agent-qa", name: QA },
  { id: "agent-dev", name: "研发实现 Developer" },
];

function pr(overrides: Partial<PullRequestFact> = {}): PullRequestFact {
  return {
    id: "pr-1",
    number: 7,
    repo_owner: "acme",
    repo_name: "widget",
    branch: "fix/login",
    head_sha: "aaa111",
    html_url: "https://github.com/acme/widget/pull/7",
    state: "open",
    pr_updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function run(overrides: Partial<RunFact> = {}): RunFact {
  return {
    id: "run-1",
    agent_id: "agent-reviewer",
    status: "completed",
    completed_at: "2026-01-03T00:00:00Z",
    created_at: "2026-01-02T12:00:00Z",
    ...overrides,
  };
}

function env(overrides: Partial<EnvironmentFact> = {}): EnvironmentFact {
  return {
    id: "env-1",
    name: "isolated",
    label: "隔离回归",
    url: "http://127.0.0.1:3000",
    state: "running",
    task_id: "run-1",
    started_at: "2026-01-03T00:10:00Z",
    ended_at: null,
    ...overrides,
  };
}

function source(overrides: Partial<EvidenceSource> = {}): EvidenceSource {
  return {
    statusKey: "dev_candidate",
    pullRequests: [pr()],
    runs: [],
    environments: [],
    agents: AGENTS,
    ...overrides,
  };
}

describe("candidateExists", () => {
  it("is true from the candidate column onwards", () => {
    for (const statusKey of ["dev_candidate", "dev_acceptance", "dev_release", "dev_released"]) {
      expect(candidateExists(statusKey)).toBe(true);
    }
  });

  it("is false before the candidate column and outside the pipeline", () => {
    for (const statusKey of [
      "dev_baseline",
      "dev_build",
      "dev_gate_design",
      "dev_verify",
      "dev_gate_evidence",
      "todo",
    ]) {
      expect(candidateExists(statusKey)).toBe(false);
    }
  });
});

describe("selectCandidate", () => {
  it("takes the code version from the most recently updated linked pull request", () => {
    const candidate = selectCandidate(
      source({
        pullRequests: [
          pr({ id: "pr-old", number: 3, head_sha: "old", pr_updated_at: "2026-01-01T00:00:00Z" }),
          pr({ id: "pr-new", number: 9, head_sha: "new", pr_updated_at: "2026-01-05T00:00:00Z" }),
        ],
      }),
    );
    expect(candidate.pullRequest?.id).toBe("pr-new");
    expect(candidate.headSha).toBe("new");
  });

  it("has no code version when no pull request is linked", () => {
    const candidate = selectCandidate(source({ pullRequests: [] }));
    expect(candidate.pullRequest).toBeNull();
    expect(candidate.headSha).toBeNull();
  });

  it("builds from the latest completed run and ignores the ones still going", () => {
    const candidate = selectCandidate(
      source({
        runs: [
          run({ id: "run-old", completed_at: "2026-01-02T00:00:00Z" }),
          run({ id: "run-failed", status: "failed", completed_at: "2026-01-09T00:00:00Z" }),
          run({ id: "run-live", status: "running", completed_at: null }),
          run({ id: "run-new", completed_at: "2026-01-04T00:00:00Z" }),
        ],
      }),
    );
    expect(candidate.buildRun?.id).toBe("run-new");
  });

  it("names the most recently started environment", () => {
    const candidate = selectCandidate(
      source({
        environments: [
          env({ id: "env-old", started_at: "2026-01-01T00:00:00Z" }),
          env({ id: "env-new", started_at: "2026-01-06T00:00:00Z" }),
        ],
      }),
    );
    expect(candidate.environment?.id).toBe("env-new");
  });
});

describe("buildEvidence", () => {
  function item(key: string, src: EvidenceSource) {
    const found = buildEvidence(src, selectCandidate(src)).find((entry) => entry.key === key);
    if (!found) throw new Error(`no evidence item for ${key}`);
    return found;
  }

  it("points the independent review at the Reviewer's latest completed run", () => {
    const review = item(
      "review",
      source({
        runs: [
          run({ id: "run-reviewer-old", completed_at: "2026-01-01T00:00:00Z" }),
          run({ id: "run-dev", agent_id: "agent-dev", completed_at: "2026-01-08T00:00:00Z" }),
          run({ id: "run-reviewer-new", completed_at: "2026-01-05T00:00:00Z" }),
        ],
      }),
    );
    expect(review.satisfied).toBe(true);
    expect(review.run?.id).toBe("run-reviewer-new");
  });

  it("leaves the independent review unfinished when the Reviewer has no completed run", () => {
    const review = item(
      "review",
      source({
        runs: [
          run({ id: "run-dev", agent_id: "agent-dev" }),
          run({ id: "run-reviewer-failed", status: "failed", completed_at: "2026-01-05T00:00:00Z" }),
        ],
      }),
    );
    expect(review.satisfied).toBe(false);
    expect(review.missing).toBe("no_run");
    expect(review.run).toBeNull();
  });

  it("points the technical verification at the QA agent's latest completed run", () => {
    const verification = item(
      "verification",
      source({
        runs: [
          run({ id: "run-reviewer", agent_id: "agent-reviewer" }),
          run({ id: "run-qa", agent_id: "agent-qa", completed_at: "2026-01-06T00:00:00Z" }),
        ],
      }),
    );
    expect(verification.satisfied).toBe(true);
    expect(verification.run?.id).toBe("run-qa");
  });

  it("locks the version when the candidate build finished after the pull request's last update", () => {
    const lock = item(
      "versionLock",
      source({ runs: [run({ id: "run-build", completed_at: "2026-01-03T00:00:00Z" })] }),
    );
    expect(lock.satisfied).toBe(true);
    expect(lock.pullRequest?.head_sha).toBe("aaa111");
  });

  it("invalidates the lock when the pull request moved on after the build", () => {
    const lock = item(
      "versionLock",
      source({ runs: [run({ id: "run-build", completed_at: "2026-01-01T00:00:00Z" })] }),
    );
    expect(lock.satisfied).toBe(false);
    expect(lock.missing).toBe("head_moved");
  });

  it("says which record is missing rather than locking a version it cannot show", () => {
    expect(item("versionLock", source({ pullRequests: [] })).missing).toBe("no_pull_request");
    expect(item("versionLock", source({ pullRequests: [pr({ head_sha: "" })] })).missing).toBe(
      "no_head_sha",
    );
    expect(item("versionLock", source({ runs: [] })).missing).toBe("no_build_run");
  });

  it("treats a pull request with no recorded head commit as unlocked", () => {
    const lock = item(
      "versionLock",
      source({ pullRequests: [pr({ head_sha: undefined })], runs: [run()] }),
    );
    expect(lock.satisfied).toBe(false);
    expect(lock.missing).toBe("no_head_sha");
  });

  it("records the isolated regression only from a real environment record", () => {
    expect(item("regression", source({ environments: [env()] })).satisfied).toBe(true);
    const missing = item("regression", source({ environments: [] }));
    expect(missing.satisfied).toBe(false);
    expect(missing.missing).toBe("no_environment");
  });

  it("keeps human acceptance in step with the gate it sits behind", () => {
    expect(item("acceptance", source({ statusKey: "dev_candidate" })).missing).toBe("not_reached");
    expect(item("acceptance", source({ statusKey: "dev_acceptance" })).missing).toBe("gate_pending");
    expect(item("acceptance", source({ statusKey: "dev_release" })).satisfied).toBe(true);
    expect(item("acceptance", source({ statusKey: "dev_released" })).satisfied).toBe(true);
  });

  it("never shows a passed gate next to an unfinished acceptance", () => {
    const acceptance = item("acceptance", source({ statusKey: "dev_acceptance" }));
    expect(acceptance.satisfied).toBe(false);
  });
});
