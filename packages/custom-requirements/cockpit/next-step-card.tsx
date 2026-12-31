"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { issueRouteRef, paths } from "@multica/core/paths";
import { agentListOptions, memberListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import type { Requirement } from "../delivery-control/model";
import { nextStep, readEvidence, stepCopy as copy } from "./next-step";

type Props = { wsId: string; slug: string; row: Requirement; open: (href: string) => void };

export function NextStepCard({ wsId, slug, row, open }: Props) {
  const userId = useAuthStore((s) => s.user?.id);
  const issueId = row.issueId ?? "";
  const selected = useQuery({
    queryKey: ["custom-requirements", "next-step", wsId, userId, row.projectId, issueId, row.updatedAt],
    enabled: Boolean(userId && issueId && wsId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const [issue, raw] = await Promise.all([
        api.getIssue(issueId, { signal, workspace: { workspaceId: wsId } }),
        api.request(`/api/issues/${encodeURIComponent(issueId)}/latest-delivery`, {
          signal, headers: { "X-Workspace-ID": wsId },
        }),
      ]);
      if (issue.id !== issueId || issue.workspace_id !== wsId || issue.project_id !== row.projectId) {
        throw new Error("Requirement is no longer available");
      }
      return { issue, evidence: readEvidence(raw) };
    },
  });
  const issue = selected.data?.issue;
  const ownerType = issue?.assignee_type ?? row.pipelineOwner?.kind;
  const ownerId = issue?.assignee_id ?? row.pipelineOwner?.id;
  const members = useQuery({ ...memberListOptions(wsId), enabled: !!issue });
  const agents = useQuery({ ...agentListOptions(wsId), enabled: !!issue && ownerType === "agent" });
  const squads = useQuery({ ...squadListOptions(wsId), enabled: !!issue && ownerType === "squad" });
  if (!issueId || !userId || !wsId) return null;
  const retry = () => { void selected.refetch(); };
  if (selected.isFetching) return <p role="status" className="text-caption text-muted-foreground">{copy.loading}</p>;
  if (!issue || !selected.data || selected.error) {
    return (
      <div role="status" className="flex items-center gap-2 text-caption">
        {copy.unknown}
        <Button size="xs" type="button" variant="outline" onClick={retry}>{copy.refresh}</Button>
      </div>
    );
  }
  const member = (id: string | null | undefined) => members.data?.find((m) => m.user_id === id)?.name;
  const owner = ownerType === "agent"
    ? agents.data?.find((agent) => agent.id === ownerId)?.name
    : ownerType === "squad" ? squads.data?.find((squad) => squad.id === ownerId)?.name : member(ownerId);
  const reviewerId = issue.status !== "done" && issue.assignee_type === "member"
    ? issue.assignee_id : (issue.requester_id ?? (issue.creator_type === "member" ? issue.creator_id : null));
  const evidence = selected.data.evidence;
  const step = nextStep({
    issue, evidence,
    owner: owner ?? (ownerId ? copy.unknown : null),
    reviewer: member(reviewerId) ?? (reviewerId ? copy.unknown : null),
    candidate: row.lifecycle === "candidate",
    action: row.statusKey === issue.status ? row.chainStage?.nextAction : undefined,
    mine: ownerType === "member" && ownerId === userId,
  });
  const issueTime = Date.parse(issue.updated_at);
  const evidenceTime = evidence?.updated_at && evidence.issue_revision === issue.revision
    ? Date.parse(evidence.updated_at) : Number.NaN;
  const stamp = new Date(Number.isFinite(evidenceTime) && (!Number.isFinite(issueTime) || evidenceTime > issueTime)
    ? evidenceTime : issueTime);
  return (
    <section aria-label={copy.label} className="flex max-h-56 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 overflow-y-auto rounded-lg border bg-muted/30 p-3 text-caption">
      <div className="min-w-0 flex-1 basis-64 space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="font-semibold text-foreground">{step.next}</h2>
          {evidence?.revision && issue.revision === evidence.issue_revision ? (
            <span className="text-muted-foreground">{copy.version(evidence.revision)}</span>
          ) : null}
          {Number.isFinite(stamp.valueOf()) && <time className="text-muted-foreground" dateTime={stamp.toISOString()}>{copy.updated} {stamp.toLocaleString()}</time>}
        </div>
        <dl className="flex flex-wrap gap-x-5 gap-y-1">
          {[[copy.owner, step.owner], [copy.blocker, step.blocker], [copy.acceptance, step.criteria]].map(([key, value]) => (
            <div key={key} className="flex min-w-0 gap-2">
              <dt className="shrink-0 text-muted-foreground">{key}</dt>
              <dd className="line-clamp-2 wrap-anywhere" title={value}>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <Button size="sm" type="button" variant="brand"
        onClick={step.action === copy.refresh ? retry : () => open(paths.workspace(slug).issueDetail(issueRouteRef(issue)))}>
        {step.action}
      </Button>
    </section>
  );
}
