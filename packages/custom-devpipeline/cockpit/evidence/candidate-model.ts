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
  /**
   * True when more than one open pull request is linked. The platform records
   * no pull request per build, so it cannot say which of them this build came
   * from — the version lock then stays off rather than naming a head it
   * cannot tie to the build.
   */
  pullRequestAmbiguous: boolean;
  /** That pull request's head commit, or null when it has none recorded. */
  headSha: string | null;
  /** The issue's latest completed run — the record the build is read from. */
  buildRun: RunFact | null;
  /** The environment this build run started, else the most recently started one. */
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
  | "roles_unread"
  | "run_before_build"
  | "no_pull_request"
  | "ambiguous_pull_request"
  | "no_head_sha"
  | "no_build_run"
  | "head_moved"
  | "head_unconfirmed"
  | "no_environment"
  | "environment_not_running"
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

/**
 * The pull request the code version comes from: the most recently updated
 * open one, falling back to the most recently updated of all when none is
 * open. `ambiguous` says the platform cannot tie this build to one head —
 * several open pull requests are linked and no record says which the build
 * used.
 */
function pickPullRequest(pullRequests: readonly PullRequestFact[]): {
  pullRequest: PullRequestFact | null;
  ambiguous: boolean;
} {
  const open = pullRequests.filter((pullRequest) => pullRequest.state === "open");
  let latest: PullRequestFact | null = null;
  for (const pullRequest of open.length > 0 ? open : pullRequests) {
    if (!latest || at(pullRequest.pr_updated_at) > at(latest.pr_updated_at)) latest = pullRequest;
  }
  return { pullRequest: latest, ambiguous: open.length > 1 };
}

/**
 * The latest run that actually finished, optionally narrowed to some agents
 * and to runs created no earlier than `notBefore`.
 */
function latestCompletedRun(
  runs: readonly RunFact[],
  agentIds?: ReadonlySet<string>,
  notBefore?: number,
): RunFact | null {
  let latest: RunFact | null = null;
  for (const run of runs) {
    if (run.status !== "completed" || !run.completed_at) continue;
    if (agentIds && !agentIds.has(run.agent_id)) continue;
    if (notBefore !== undefined && at(run.created_at) < notBefore) continue;
    if (!latest || at(run.completed_at) > at(latest.completed_at)) latest = run;
  }
  return latest;
}

function latestStarted(environments: readonly EnvironmentFact[]): EnvironmentFact | null {
  let latest: EnvironmentFact | null = null;
  for (const environment of environments) {
    if (!latest || at(environment.started_at) > at(latest.started_at)) latest = environment;
  }
  return latest;
}

/**
 * The environment the isolated regression ran in: the one this build run
 * started when an environment record names it, else the most recently started
 * one.
 */
function pickEnvironment(
  environments: readonly EnvironmentFact[],
  buildRun: RunFact | null,
): EnvironmentFact | null {
  if (buildRun) {
    const own = environments.filter((environment) => environment.task_id === buildRun.id);
    const started = latestStarted(own);
    if (started) return started;
  }
  return latestStarted(environments);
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
  const { pullRequest, ambiguous } = pickPullRequest(source.pullRequests);
  const buildRun = latestCompletedRun(source.runs);
  return {
    pullRequest,
    pullRequestAmbiguous: ambiguous,
    headSha: pullRequest?.head_sha ? pullRequest.head_sha : null,
    buildRun,
    environment: pickEnvironment(source.environments, buildRun),
  };
}

/**
 * The version lock: the candidate's code version is the pull request's head
 * commit, and the build it claims was made from that commit must have started
 * after the pull request's last recorded update. The platform records no
 * commit per build, so a build that began before the pull request moved —
 * even one that finished after it — may have read the old head and is not
 * allowed to lock the new one. Equal timestamps are read conservatively as
 * unlocked: the server truncates to seconds, so a build that began in the
 * same second the pull request moved cannot be told apart from one that began
 * before it. The price is calling a possibly still-valid candidate stale; the
 * price of the other direction is locking a version the build never read.
 */
function versionLock(candidate: Candidate): EvidenceItem {
  const { pullRequest, buildRun } = candidate;
  if (!pullRequest) return item("versionLock", "no_pull_request");
  if (candidate.pullRequestAmbiguous) {
    return item("versionLock", "ambiguous_pull_request", { pullRequest });
  }
  if (!pullRequest.head_sha) return item("versionLock", "no_head_sha", { pullRequest });
  if (!buildRun) return item("versionLock", "no_build_run", { pullRequest });
  const updated = at(pullRequest.pr_updated_at);
  const started = at(buildRun.created_at);
  if (updated > started) return item("versionLock", "head_moved", { pullRequest, run: buildRun });
  if (updated === started) {
    return item("versionLock", "head_unconfirmed", { pullRequest, run: buildRun });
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

/** The isolated regression: an environment that exists and is running. */
function regression(environment: EnvironmentFact | null): EvidenceItem {
  if (!environment) return item("regression", "no_environment");
  if (environment.state !== "running") {
    return item("regression", "environment_not_running", { environment });
  }
  return item("regression", null, { environment });
}

/**
 * One role's evidence item. A run that started before the candidate build did
 * is about an earlier version, so it never counts as this candidate's review
 * or verification — the reason says which of the two gaps it is.
 */
function roleItem(
  key: "review" | "verification",
  runs: readonly RunFact[],
  agentIds: ReadonlySet<string>,
  notBefore: number | undefined,
): EvidenceItem {
  const run = latestCompletedRun(runs, agentIds, notBefore);
  if (run) return item(key, null, { run });
  const earlier = latestCompletedRun(runs, agentIds);
  return item(key, earlier ? "run_before_build" : "no_run");
}

/** The five evidence items, in the order the panel reads them. */
export function buildEvidence(
  source: EvidenceSource,
  candidate: Candidate,
  options: { /** False while the workspace's agent roster has not been read. */ rolesRead?: boolean } = {},
): EvidenceItem[] {
  const rolesRead = options.rolesRead ?? true;
  // A role's run only counts for this candidate when it began no earlier than
  // the build it would be evidence for.
  const notBefore = candidate.buildRun ? at(candidate.buildRun.created_at) : undefined;
  const review = roleItem(
    "review",
    source.runs,
    idsOf(source.agents, REVIEWER_AGENT_NAME),
    notBefore,
  );
  const verification = roleItem(
    "verification",
    source.runs,
    idsOf(source.agents, QA_AGENT_NAME),
    notBefore,
  );
  return [
    // Without the roster, "this role has no completed run" cannot be told from
    // "this role is not in the workspace" — so neither is claimed.
    rolesRead ? review : item("review", "roles_unread"),
    rolesRead ? verification : item("verification", "roles_unread"),
    versionLock(candidate),
    regression(candidate.environment),
    acceptance(source.statusKey),
  ];
}
