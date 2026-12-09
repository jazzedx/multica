"use client";

import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { childIssuesOptions, issueDetailOptions } from "@multica/core/issues";
import { issueLabelsOptions } from "@multica/core/labels/queries";
import { docDetailOptions } from "@multica/core/docs";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { Badge } from "@multica/ui/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Progress, ProgressLabel, ProgressValue } from "@multica/ui/components/ui/progress";
import { AppLink } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";
import {
  acceptanceCoverage,
  isRequirementIssue,
  parseAcceptanceCriteria,
  prdDocIdOf,
  subIssueCoverage,
} from "./model";

/**
 * Coverage of a requirement item: how many of its sub-issues are done, and
 * which acceptance criteria of its PRD are covered by a sub-issue. Renders
 * nothing for an issue that is not a requirement.
 */
export function RequirementCoveragePanel({ issueId }: { issueId: string }) {
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const { t } = useT("requirements");
  const { data: issue } = useQuery(issueDetailOptions(wsId, issueId));
  const { data: labels } = useQuery(issueLabelsOptions(wsId, issueId));
  const { data: children } = useQuery({
    ...childIssuesOptions(wsId, issueId),
    enabled: Boolean(issue),
  });
  const prdDocId = prdDocIdOf(issue?.description);
  const { data: prd } = useQuery({
    ...docDetailOptions(wsId, prdDocId ?? ""),
    enabled: Boolean(prdDocId),
  });

  if (!issue || !isRequirementIssue(labels)) return null;

  const subIssues = children ?? [];
  const coverage = subIssueCoverage(subIssues);
  const criteria = acceptanceCoverage(parseAcceptanceCriteria(prd?.content ?? ""), subIssues);

  return (
    <Card size="sm" className="mb-3 shadow-none">
      <CardHeader>
        <CardTitle>{t(($) => $.coverage.title)}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Progress value={Math.round(coverage.ratio * 100)}>
          <ProgressLabel>{t(($) => $.coverage.sub_issues)}</ProgressLabel>
          <ProgressValue>
            {() => t(($) => $.coverage.progress, { done: coverage.done, total: coverage.total })}
          </ProgressValue>
        </Progress>

        <div className="flex flex-col gap-2">
          <p className="text-body font-medium">{t(($) => $.coverage.acceptance)}</p>
          {criteria.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {prdDocId ? t(($) => $.coverage.no_criteria) : t(($) => $.coverage.no_prd)}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {criteria.map((criterion, index) => (
                <li key={`${criterion.text}-${index}`} className="flex flex-col gap-1">
                  <div className="flex items-start gap-2">
                    <Badge variant={criterion.done ? "default" : "outline"}>
                      {criterion.covered
                        ? criterion.done
                          ? t(($) => $.coverage.done)
                          : t(($) => $.coverage.covered)
                        : t(($) => $.coverage.uncovered)}
                    </Badge>
                    <span className="text-body">{criterion.text}</span>
                  </div>
                  {criterion.issues.length > 0 ? (
                    <div className="flex flex-wrap gap-2 pl-2">
                      {criterion.issues.map((child) => (
                        <AppLink
                          key={child.id}
                          href={paths.issueDetail(issueRouteRef(child))}
                          className="text-caption text-muted-foreground hover:text-foreground"
                        >
                          {child.identifier}
                        </AppLink>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
