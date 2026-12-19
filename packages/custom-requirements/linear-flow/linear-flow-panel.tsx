"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses";
import { issueDetailOptions, useUpdateIssue } from "@multica/core/issues";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { findLinearWorkflow, planLinearStage } from "./model";
import { LINEAR_FLOW_COPY } from "./copy";

/**
 * The linear pipeline's stage bar on the issue page. It shows where the issue
 * stands and offers confirming the next stage, or skipping a stage the
 * workflow marks skippable. It renders nothing outside a linear workflow and
 * for terminal statuses.
 */
export function LinearFlowBar({ issueId }: { issueId: string }) {
  const wsId = useWorkspaceId();
  const { data: issue } = useQuery(issueDetailOptions(wsId, issueId));
  const { data: workflows } = useQuery(issueWorkflowListOptions(wsId));
  const catalog = useIssueStatuses(wsId);
  const updateIssue = useUpdateIssue();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const workflow = useMemo(
    () => findLinearWorkflow(workflows ?? [], issue?.project_id),
    [workflows, issue?.project_id],
  );
  const plan = useMemo(
    () =>
      workflow && issue
        ? planLinearStage(workflow, issue.status, catalog.categoryOf, catalog.labelOf)
        : null,
    [workflow, issue, catalog.categoryOf, catalog.labelOf],
  );

  const move = async (target: string) => {
    if (!issue) return;
    setBusy(target);
    setError(null);
    try {
      await updateIssue.mutateAsync({ id: issue.id, status: target });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  if (!issue || !workflow || !plan || !plan.advance) return null;

  const disabled = busy !== null || updateIssue.isPending;

  return (
    <Card size="sm" className="mb-3 shadow-none">
      <CardHeader>
        <CardTitle>{LINEAR_FLOW_COPY.title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={plan.waiting ? "default" : "outline"}>
            {`${LINEAR_FLOW_COPY.current}：${plan.currentTitle}`}
          </Badge>
          <span className="text-body">{plan.advance.summary}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => void move(plan.advance!.to)}
          >
            {busy === plan.advance.to ? LINEAR_FLOW_COPY.working : plan.advance.title}
          </Button>
          {plan.skip ? (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void move(plan.skip!.to)}
            >
              {busy === plan.skip.to ? LINEAR_FLOW_COPY.working : plan.skip.title}
            </Button>
          ) : null}
          {plan.skip ? (
            <span className="text-caption text-muted-foreground">
              {LINEAR_FLOW_COPY.skipHint(plan.skip.skippedTitle)}
            </span>
          ) : null}
        </div>
        {error ? <p className="text-caption text-destructive">{error}</p> : null}
      </CardContent>
    </Card>
  );
}
