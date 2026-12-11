import type { AgentTask, GitHubPullRequest, IssueEnvironment } from "@multica/core/types";
import { DEV_PIPELINE_COLUMNS } from "../stage-model";

/**
 * The candidate — "the latest version a person could accept" — derived from
 * records the platform already holds. There is no candidate entity: the
 * candidate is a read over the issue's column, its linked pull requests, its
 * runs and its environments, recomputed whenever the underlying data changes.
 *
 * Nothing here may invent a record. Every fact is either read from one or
 * reported as missing; an agent saying it finished something is not an input.
 */

/** The first column at which an issue has a candidate at all. */
export const CANDIDATE_STATUS_KEY = "dev_candidate";

/** The human gate whose approval is the needs acceptance. */
export const ACCEPTANCE_STATUS_KEY = "dev_acceptance";

/** The seeded pipeline's evidence roles, matched by agent name. */
export const REVIEWER_AGENT_NAME = "质量审查 Reviewer";
export const QA_AGENT_NAME = "质量验证 QA";

export type PullRequestFact = Pick<
  GitHubPullRequest,
  | "id"
  | "number"
  | "repo_owner"
  | "repo_name"
  | "branch"
  | "head_sha"
  | "html_url"
  | "state"
  | "pr_updated_at"
>;

export type RunFact = Pick<
  AgentTask,
  "id" | "agent_id" | "status" | "completed_at" | "created_at"
>;

export type EnvironmentFact = Pick<
  IssueEnvironment,
  "id" | "name" | "label" | "url" | "state" | "task_id" | "started_at" | "ended_at"
>;

export interface AgentFact {
  id: string;
  name: string;
}

export interface EvidenceSource {
  /** The column the issue sits in right now. */
  statusKey: string;
  pullRequests: readonly PullRequestFact[];
  runs: readonly RunFact[];
  environments: readonly EnvironmentFact[];
  agents: readonly AgentFact[];
}

export interface Candidate {
  /** The linked pull request the code version comes from; null when none is linked. */
  pullRequest: PullRequestFact | null;
  /** That pull request's head commit, or null when it has none recorded. */
  headSha: string | null;
  /** The issue's latest completed run — the build record. */
  buildRun: RunFact | null;
  /** The issue's most recently started environment. */
  environment: EnvironmentFact | null;
}

export type EvidenceKey =
  | "review"
  | "verification"
  | "versionLock"
  | "regression"
  | "acceptance";

/** Why an evidence item is not satisfied. Never a placeholder: each names a real gap. */
export type EvidenceMissing =
  | "no_run"
  | "no_pull_request"
  | "no_head_sha"
  | "no_build_run"
  | "head_moved"
  | "no_environment"
  | "not_reached"
  | "gate_pending";

export interface EvidenceItem {
  key: EvidenceKey;
  satisfied: boolean;
  missing: EvidenceMissing | null;
  /** The run this item is, for the run-backed items. */
  run: RunFact | null;
  /** The pull request the version lock is about. */
  pullRequest: PullRequestFact | null;
  /** The environment the regression ran in. */
  environment: EnvironmentFact | null;
}

/** Epoch milliseconds of a wire timestamp; 0 when there is none to read. */
function at(value: string | null | undefined): number {
  const parsed = Date.parse(value ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * A candidate exists only once the issue has reached the candidate column.
 * Earlier columns mean there is nothing built to accept yet, so the panel
 * says so instead of assembling a candidate out of half-finished stages.
 */
export function candidateExists(statusKey: string): boolean {
  const from = DEV_PIPELINE_COLUMNS.indexOf(CANDIDATE_STATUS_KEY);
  const here = DEV_PIPELINE_COLUMNS.indexOf(statusKey);
  return here >= 0 && here >= from;
}

function latestPullRequest(
  pullRequests: readonly PullRequestFact[],
): PullRequestFact | null {
  let latest: PullRequestFact | null = null;
  for (const pullRequest of pullRequests) {
    if (!latest || at(pullRequest.pr_updated_at) > at(latest.pr_updated_at)) latest = pullRequest;
  }
  return latest;
}

/** The latest run that actually finished, optionally narrowed to some agents. */
function latestCompletedRun(
  runs: readonly RunFact[],
  agentIds?: ReadonlySet<string>,
): RunFact | null {
  let latest: RunFact | null = null;
  for (const run of runs) {
    if (run.status !== "completed" || !run.completed_at) continue;
    if (agentIds && !agentIds.has(run.agent_id)) continue;
    if (!latest || at(run.completed_at) > at(latest.completed_at)) latest = run;
  }
  return latest;
}

function latestEnvironment(
  environments: readonly EnvironmentFact[],
): EnvironmentFact | null {
  let latest: EnvironmentFact | null = null;
  for (const environment of environments) {
    if (!latest || at(environment.started_at) > at(latest.started_at)) latest = environment;
  }
  return latest;
}

function idsOf(agents: readonly AgentFact[], name: string): ReadonlySet<string> {
  return new Set(agents.filter((agent) => agent.name === name).map((agent) => agent.id));
}

function item(
  key: EvidenceKey,
  missing: EvidenceMissing | null,
  record: Partial<Pick<EvidenceItem, "run" | "pullRequest" | "environment">> = {},
): EvidenceItem {
  return {
    key,
    satisfied: missing === null,
    missing,
    run: record.run ?? null,
    pullRequest: record.pullRequest ?? null,
    environment: record.environment ?? null,
  };
}

/**
 * The candidate the issue's records add up to right now. Purely derived: a
 * pull request that gains a commit changes `headSha`, which is what makes the
 * previous candidate stale — nothing has to be told that it went stale.
 */
export function selectCandidate(source: EvidenceSource): Candidate {
  const pullRequest = latestPullRequest(source.pullRequests);
  return {
    pullRequest,
    headSha: pullRequest?.head_sha ? pullRequest.head_sha : null,
    buildRun: latestCompletedRun(source.runs),
    environment: latestEnvironment(source.environments),
  };
}

/**
 * The version lock: the candidate's code version is the pull request's head
 * commit, and the build it claims was made from that commit must not predate
 * the pull request's last recorded update. The platform records no commit per
 * build, so this is deliberately conservative — it may call a still-valid
 * candidate stale, but it never locks a version it cannot point at.
 */
function versionLock(candidate: Candidate): EvidenceItem {
  const { pullRequest, buildRun } = candidate;
  if (!pullRequest) return item("versionLock", "no_pull_request");
  if (!pullRequest.head_sha) return item("versionLock", "no_head_sha", { pullRequest });
  if (!buildRun) return item("versionLock", "no_build_run", { pullRequest });
  if (at(pullRequest.pr_updated_at) > at(buildRun.completed_at)) {
    return item("versionLock", "head_moved", { pullRequest, run: buildRun });
  }
  return item("versionLock", null, { pullRequest, run: buildRun });
}

/**
 * Human needs acceptance. The gate's approval state IS the column: an issue
 * sitting on `dev_acceptance` is waiting for a person, and one that has moved
 * past it was approved. Deriving both from the same column is what keeps the
 * panel from ever showing a passed gate next to an unfinished acceptance.
 */
function acceptance(statusKey: string): EvidenceItem {
  const here = DEV_PIPELINE_COLUMNS.indexOf(statusKey);
  const gate = DEV_PIPELINE_COLUMNS.indexOf(ACCEPTANCE_STATUS_KEY);
  if (here > gate) return item("acceptance", null);
  if (here === gate) return item("acceptance", "gate_pending");
  return item("acceptance", "not_reached");
}

/** The five evidence items, in the order the panel reads them. */
export function buildEvidence(
  source: EvidenceSource,
  candidate: Candidate,
): EvidenceItem[] {
  const review = latestCompletedRun(source.runs, idsOf(source.agents, REVIEWER_AGENT_NAME));
  const verification = latestCompletedRun(source.runs, idsOf(source.agents, QA_AGENT_NAME));
  return [
    item("review", review ? null : "no_run", { run: review }),
    item("verification", verification ? null : "no_run", { run: verification }),
    versionLock(candidate),
    item(
      "regression",
      candidate.environment ? null : "no_environment",
      { environment: candidate.environment },
    ),
    acceptance(source.statusKey),
  ];
}
