"use client";

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { childIssuesOptions, issueDetailOptions } from "@multica/core/issues";
import { childrenByParentsOptions } from "@multica/core/issues/queries";
import { issueLabelsOptions } from "@multica/core/labels/queries";
import { docDetailOptions } from "@multica/core/docs";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { Badge } from "@multica/ui/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Progress, ProgressLabel, ProgressValue } from "@multica/ui/components/ui/progress";
import { AppLink } from "@multica/views/navigation";
import {
  coverageReport,
  featureListProblems,
  isRequirementIssue,
  parseAcceptanceCriteria,
  prdDocIdOf,
  requirementListProblems,
} from "./model";

/** The customization does not take part in i18n (project rule). */
const COVERAGE_COPY = {
  title: "覆盖率校验",
  tasks: "任务完成度",
  progress: (done: number, total: number) => `${done} / ${total}`,
  acceptance: "验收标准 ↔ 二级需求",
  requirementCoverage: "二级需求覆盖",
  hierarchy: "层级问题",
  noPrd: "PRD 尚未登记，暂无验收标准可校验。",
  noCriteria: "PRD 里还没有验收标准清单。",
  noRequirements: "还没有二级需求：先在需求拆解阶段把特性拆成二级需求。",
  allRequirementsCovered: "二级需求都已被验收标准覆盖。",
  done: "已完成",
  covered: "已覆盖",
  uncovered: "未覆盖",
  locate: "定位",
};

/**
 * Coverage of the root requirement item's PRD. The hierarchy is three levels
 * (MULT-46): the root's children are features, each feature's children are
 * second-level product requirements, and tasks hang under those. Coverage is
 * judged only between acceptance criteria and the second-level requirements;
 * tasks just supply the completion ratio (MULT-47).
 */
export function RequirementCoveragePanel({ issueId }: { issueId: string }) {
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const queryClient = useQueryClient();
  const { data: issue } = useQuery(issueDetailOptions(wsId, issueId));
  const { data: labels } = useQuery(issueLabelsOptions(wsId, issueId));
  const { data: features } = useQuery({
    ...childIssuesOptions(wsId, issueId),
    enabled: Boolean(issue),
  });

  // The second level: each feature's own children are its product requirements.
  const featureIds = useMemo(
    () => [...new Set((features ?? []).map((feature) => feature.id))].sort(),
    [features],
  );
  const { data: requirementGroups } = useQuery(
    childrenByParentsOptions(wsId, featureIds, queryClient),
  );
  const requirements = useMemo(
    () => (requirementGroups ? [...requirementGroups.values()].flat() : []),
    [requirementGroups],
  );

  // The third level: tasks only mark how much of the requirement is done.
  const requirementIds = useMemo(
    () => [...new Set(requirements.map((requirement) => requirement.id))].sort(),
    [requirements],
  );
  const { data: taskGroups } = useQuery(
    childrenByParentsOptions(wsId, requirementIds, queryClient),
  );
  const tasks = useMemo(
    () => (taskGroups ? [...taskGroups.values()].flat() : []),
    [taskGroups],
  );

  const prdDocId = prdDocIdOf(issue?.description);
  const { data: prd } = useQuery({
    ...docDetailOptions(wsId, prdDocId ?? ""),
    enabled: Boolean(prdDocId),
  });

  const report = useMemo(
    () => coverageReport(parseAcceptanceCriteria(prd?.content ?? ""), requirements, tasks),
    [prd?.content, requirements, tasks],
  );

  // A split at the wrong level breaks the coverage check that reads it, so the
  // panel names what is misplaced. It only speaks once both levels exist: an
  // empty level is a split that has not started, which the sections below
  // already describe in their own words.
  const hierarchyProblems = useMemo(() => {
    if (!features?.length || requirements.length === 0) return [];
    return [
      ...featureListProblems(features, issue?.id ?? issueId),
      ...requirementListProblems(features, requirements),
    ];
  }, [features, requirements, issue?.id, issueId]);

  if (!issue || !isRequirementIssue(labels)) return null;

  const uncovered = report.requirements.filter((requirement) => !requirement.covered);

  return (
    <Card size="sm" className="mb-3 shadow-none">
      <CardHeader>
        <CardTitle>{COVERAGE_COPY.title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Progress value={Math.round(report.tasks.ratio * 100)}>
          <ProgressLabel>{COVERAGE_COPY.tasks}</ProgressLabel>
          <ProgressValue>
            {() => COVERAGE_COPY.progress(report.tasks.done, report.tasks.total)}
          </ProgressValue>
        </Progress>

        <div className="flex flex-col gap-2">
          <p className="text-body font-medium">{COVERAGE_COPY.acceptance}</p>
          {report.criteria.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {prdDocId ? COVERAGE_COPY.noCriteria : COVERAGE_COPY.noPrd}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {report.criteria.map((criterion, index) => (
                <li key={`${criterion.text}-${index}`} className="flex flex-col gap-1">
                  <div className="flex items-start gap-2">
                    <Badge variant={criterion.done ? "default" : "outline"}>
                      {criterion.covered
                        ? criterion.done
                          ? COVERAGE_COPY.done
                          : COVERAGE_COPY.covered
                        : COVERAGE_COPY.uncovered}
                    </Badge>
                    <span className="text-body">{criterion.text}</span>
                  </div>
                  {criterion.requirements.length > 0 ? (
                    <div className="flex flex-wrap gap-2 pl-2">
                      {criterion.requirements.map((requirement) => (
                        <AppLink
                          key={requirement.id}
                          href={paths.issueDetail(issueRouteRef(requirement))}
                          className="text-caption text-muted-foreground hover:text-foreground"
                        >
                          {requirement.identifier}
                        </AppLink>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-body font-medium">{COVERAGE_COPY.requirementCoverage}</p>
          {requirements.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {COVERAGE_COPY.noRequirements}
            </p>
          ) : uncovered.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {COVERAGE_COPY.allRequirementsCovered}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {uncovered.map((requirement) => (
                <li key={requirement.issue.id} className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{COVERAGE_COPY.uncovered}</Badge>
                  <AppLink
                    href={paths.issueDetail(issueRouteRef(requirement.issue))}
                    className="text-caption text-primary hover:underline"
                  >
                    {COVERAGE_COPY.locate} {requirement.issue.identifier}
                  </AppLink>
                  <span className="text-body">{requirement.issue.title}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {hierarchyProblems.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-body font-medium">{COVERAGE_COPY.hierarchy}</p>
            <ul className="flex flex-col gap-1">
              {hierarchyProblems.map((problem, index) => (
                <li key={`${index}-${problem}`} className="text-caption text-destructive">
                  {problem}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
