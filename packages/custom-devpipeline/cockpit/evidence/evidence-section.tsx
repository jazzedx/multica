"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import {
  buildEvidence,
  candidateExists,
  selectCandidate,
  type EnvironmentFact,
  type EvidenceSource,
  type PullRequestFact,
  type RunFact,
} from "./candidate-model";
import { EvidencePanel } from "./evidence-panel";
import {
  agentListOptions,
  childIssuesOptions,
  issueAttachmentsOptions,
  issueEnvironmentsOptions,
  issuePullRequestsOptions,
  issueTasksOptions,
  issueTimelineOptions,
} from "./queries";
import { buildTraceChain } from "./trace-model";

export interface EvidenceSectionProps {
  wsId: string;
  issue: { id: string; identifier: string; title: string; status: string } | null;
}

// Stable empties for the still-loading reads: a fresh `= []` default on every
// render would make every memo below recompute on every render.
const NO_AGENTS: { id: string; name: string }[] = [];
const NO_RUNS: RunFact[] = [];
const NO_PULL_REQUESTS: PullRequestFact[] = [];
const NO_ENVIRONMENTS: EnvironmentFact[] = [];

/**
 * Reads the selected issue's real records and hands the panel a candidate, its
 * evidence and its trace chain. Everything is derived at render time from what
 * the queries hold, so a pull request that gains a commit, a run that finishes
 * or an environment that starts changes the panel on the next invalidation —
 * no candidate is stored anywhere to go stale.
 */
export function EvidenceSection({ wsId, issue }: EvidenceSectionProps) {
  const paths = useWorkspacePaths();
  const issueId = issue?.id ?? "";
  const enabled = !!issueId;

  const runsQuery = useQuery({ ...issueTasksOptions(issueId), enabled });
  const environmentsQuery = useQuery({
    ...issueEnvironmentsOptions(wsId, issueId),
    enabled: enabled && !!wsId,
  });
  const childrenQuery = useQuery({ ...childIssuesOptions(wsId, issueId), enabled: enabled && !!wsId });
  const attachmentsQuery = useQuery({ ...issueAttachmentsOptions(issueId), enabled });
  const timelineQuery = useQuery({ ...issueTimelineOptions(issueId), enabled });
  const pullRequestsQuery = useQuery({ ...issuePullRequestsOptions(issueId), enabled });
  const agentsQuery = useQuery({ ...agentListOptions(wsId), enabled: !!wsId });

  const queries = [
    runsQuery,
    environmentsQuery,
    childrenQuery,
    attachmentsQuery,
    timelineQuery,
    pullRequestsQuery,
    // The agent roster decides whether "this role has no completed run" can be
    // said at all, so an unread roster is an unread evidence list.
    agentsQuery,
  ];
  const loading = enabled && queries.some((query) => query.isPending);
  const failed = enabled && queries.some((query) => query.isError);

  const agents = agentsQuery.data ?? NO_AGENTS;
  const runs = runsQuery.data ?? NO_RUNS;
  const pullRequests = pullRequestsQuery.data?.pull_requests ?? NO_PULL_REQUESTS;
  const environments = environmentsQuery.data?.environments ?? NO_ENVIRONMENTS;

  const source = useMemo<EvidenceSource>(
    () => ({
      statusKey: issue?.status ?? "",
      pullRequests,
      runs,
      environments,
      agents,
    }),
    [issue?.status, pullRequests, runs, environments, agents],
  );

  const candidate = useMemo(
    () => (candidateExists(source.statusKey) ? selectCandidate(source) : null),
    [source],
  );
  const evidence = useMemo(
    () =>
      candidate
        ? buildEvidence(source, candidate, { rolesRead: agentsQuery.isSuccess })
        : [],
    [source, candidate, agentsQuery.isSuccess],
  );
  const trace = useMemo(
    () =>
      buildTraceChain(
        {
          attachments: attachmentsQuery.data ?? [],
          timeline: timelineQuery.data ?? [],
          runs,
          children: childrenQuery.data ?? [],
          pullRequests,
        },
        // An unread runs list is not an empty one: without it there is no
        // baseline window, and the panel must not treat every attachment as
        // the human baseline.
        runsQuery.isSuccess,
      ),
    [
      attachmentsQuery.data,
      timelineQuery.data,
      runs,
      childrenQuery.data,
      pullRequests,
      runsQuery.isSuccess,
    ],
  );

  const agentNames = useMemo(
    () => new Map(agents.map((agent) => [agent.id, agent.name])),
    [agents],
  );

  return (
    <EvidencePanel
      issue={issue ? { identifier: issue.identifier, title: issue.title } : null}
      loading={loading}
      failed={failed}
      candidate={candidate}
      evidence={evidence}
      trace={trace}
      agentName={(agentId) => agentNames.get(agentId) ?? agentId}
      issueHref={(child) => paths.issueDetail(issueRouteRef(child))}
      deliverableHref={(filename) =>
        issue ? paths.issueDeliverable(issueRouteRef(issue), filename) : ""
      }
    />
  );
}
