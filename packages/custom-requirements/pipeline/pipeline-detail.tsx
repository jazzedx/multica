"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  childIssuesOptions,
  issueDetailOptions,
  issueTimelineOptions,
  useCreateComment,
} from "@multica/core/issues";
import { childrenByParentsOptions } from "@multica/core/issues/queries";
import { docDetailOptions, docTreeOptions, useCreateDocFolder } from "@multica/core/docs";
import { agentListOptions } from "@multica/core/workspace/queries";
import { issueRouteRef, useWorkspacePaths, useWorkspaceSlug } from "@multica/core/paths";
import { AppLink } from "@multica/views/navigation";
import { Badge } from "@multica/ui/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Progress, ProgressLabel, ProgressValue } from "@multica/ui/components/ui/progress";
import {
  coverageReport,
  parseAcceptanceCriteria,
} from "../model";
import { FlowDiagram } from "./flow-diagram";
import { PIPELINE_COPY } from "./copy";
import {
  ARCHITECTURE_FOLDER_TITLE,
  PIPELINE_STAGES,
  ROLE_AGENT_NAME,
  actionKey,
  derivePipelineState,
  dispatchComment,
  featureListProblems,
  featureRows,
  firstDocMention,
  gateComment,
  gateOf,
  missingRolesForStage,
  nextActions,
  pipelinePath,
  requirementListProblems,
  resolvePipelineAgents,
  resolvePipelineFolders,
  returnComment,
  stageOf,
  stageRound,
  type PipelineAction,
  type PipelineContext,
} from "./model";

/**
 * One requirement's pipeline: the flow diagram with its live status, the
 * products each stage registered, the human gates, and the coverage check
 * that closes the loop. Every button writes a comment on the requirement
 * issue — that comment is both the record and the trigger for the next agent.
 */
export function RequirementPipelineDetail({ issueId }: { issueId: string }) {
  const wsId = useWorkspaceId();
  const slug = useWorkspaceSlug();
  const paths = useWorkspacePaths();
  const queryClient = useQueryClient();
  const { data: issue } = useQuery(issueDetailOptions(wsId, issueId));
  const { data: timeline } = useQuery(issueTimelineOptions(issueId));
  const { data: children } = useQuery(childIssuesOptions(wsId, issueId));
  const { data: agentList } = useQuery(agentListOptions(wsId));
  const { data: tree } = useQuery(docTreeOptions(wsId));
  const createFolder = useCreateDocFolder();
  const createComment = useCreateComment(issueId);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [returnNote, setReturnNote] = useState("");

  const comments = useMemo(
    () => (timeline ?? []).filter((entry) => entry.type === "comment"),
    [timeline],
  );
  const subIssues = useMemo(() => children ?? [], [children]);
  // The second level: each confirmed feature's own children are its product
  // requirements (MULT-46). Fetch them in one batched read, keyed by a sorted,
  // deduplicated id list so the cache stays stable across renders.
  const featureIds = useMemo(
    () => [...new Set(subIssues.map((child) => child.id))].sort(),
    [subIssues],
  );
  const { data: requirementGroups } = useQuery(
    childrenByParentsOptions(wsId, featureIds, queryClient),
  );
  const requirements = useMemo(
    () => (requirementGroups ? [...requirementGroups.values()].flat() : []),
    [requirementGroups],
  );
  // The third level: implementation tasks under second-level requirements.
  // They only carry the completion ratio (MULT-47).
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
  const state = useMemo(
    () => derivePipelineState({ comments, childIssueCount: subIssues.length }),
    [comments, subIssues.length],
  );
  const agents = useMemo(() => resolvePipelineAgents(agentList ?? []), [agentList]);
  const folders = useMemo(() => resolvePipelineFolders(tree), [tree]);
  const brief = firstDocMention(issue?.description);
  const actions = useMemo(() => nextActions(state), [state]);

  const context: PipelineContext = useMemo(
    () => ({
      issueIdentifier: issue?.identifier ?? issueId,
      topic: issue?.title ?? "",
      agents,
      brief: brief ?? undefined,
      featureCount: subIssues.length,
      artifacts: {
        research: state.artifacts.research?.docId
          ? { id: state.artifacts.research.docId, title: state.artifacts.research.title ?? "" }
          : undefined,
        prd: state.artifacts.prd?.docId
          ? { id: state.artifacts.prd.docId, title: state.artifacts.prd.title ?? "" }
          : undefined,
        uiDraft: state.artifacts.ui_draft?.docId
          ? { id: state.artifacts.ui_draft.docId, title: state.artifacts.ui_draft.title ?? "" }
          : undefined,
        uiFinal: state.artifacts.ui_final?.docId
          ? { id: state.artifacts.ui_final.docId, title: state.artifacts.ui_final.title ?? "" }
          : undefined,
        architecture: state.artifacts.architecture?.docId
          ? { id: state.artifacts.architecture.docId, title: state.artifacts.architecture.title ?? "" }
          : undefined,
      },
    }),
    [issue?.identifier, issue?.title, issueId, agents, brief, subIssues.length, state.artifacts],
  );

  const featureProblems = useMemo(
    () => featureListProblems(subIssues, issue?.id ?? issueId),
    [subIssues, issue?.id, issueId],
  );
  const requirementProblems = useMemo(
    () => requirementListProblems(subIssues, requirements),
    [subIssues, requirements],
  );

  const blockedReasons = useMemo(() => {
    const reasons: Record<string, string> = {};
    for (const action of actions) {
      const missing = missingRolesForStage(
        action.kind === "dispatch" ? action.stage : action.gate,
        agents,
      );
      if (missing.length > 0) {
        reasons[actionKey(action)] =
          PIPELINE_COPY.action.missingAgent +
          missing.map((role) => ROLE_AGENT_NAME[role]).join("、") +
          PIPELINE_COPY.action.missingAgentHint;
      }
    }
    // Confirming an incomplete or nested feature list is what the return is for.
    if (actions.some((action) => action.kind === "gate" && action.gate === "feature_list")) {
      if (featureProblems.length > 0) {
        reasons["gate:feature_list"] = featureProblems[0]!;
      }
    }
    // The granularity gate only passes once every feature has a requirement
    // hanging under it at the second level (MULT-46).
    if (actions.some((action) => action.kind === "gate" && action.gate === "granularity")) {
      if (requirementProblems.length > 0) {
        reasons["gate:granularity"] = requirementProblems[0]!;
      }
    }
    return reasons;
  }, [actions, agents, featureProblems, requirementProblems]);

  const prdDocId = state.artifacts.prd?.docId;
  const { data: prd } = useQuery({
    ...docDetailOptions(wsId, prdDocId ?? ""),
    enabled: Boolean(prdDocId),
  });
  const featureTree = useMemo(
    () => featureRows([...subIssues, ...requirements], issue?.id ?? issueId),
    [subIssues, requirements, issue?.id, issueId],
  );
  const report = useMemo(
    () =>
      coverageReport(parseAcceptanceCriteria(prd?.content ?? ""), requirements, tasks),
    [prd?.content, requirements, tasks],
  );
  const uncoveredRequirements = report.requirements.filter(
    (requirement) => !requirement.covered,
  );

  async function run(action: PipelineAction) {
    setBusyKey(actionKey(action));
    setError(null);
    try {
      // The 4A stage files its document in an architecture folder that is not
      // part of the seeded defaults; create it the first time that stage runs.
      if (action.kind === "dispatch" && action.stage === "architecture" && folders.pool && !folders.architecture) {
        await createFolder.mutateAsync({ title: ARCHITECTURE_FOLDER_TITLE, parentId: folders.pool.id });
      }
      const content =
        action.kind === "dispatch"
          ? dispatchComment(action.stage, context)
          : action.kind === "return"
            ? returnComment(action.gate, context, {
                note: returnNote,
                round: stageRound(state, "features"),
              })
            : gateComment(action.gate, context);
      await createComment.mutateAsync({ content });
      if (action.kind === "return") setReturnNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  const products = PIPELINE_STAGES.flatMap((stage) => {
    const artifact = state.artifacts[stage.id];
    if (!artifact) return [];
    if (artifact.docId) {
      return [
        {
          key: stage.id,
          label: stage.title,
          href: paths.docDetail(artifact.docId),
          text: artifact.title ?? stage.artifactLabel ?? stage.title,
        },
      ];
    }
    if (artifact.subIssueCount !== undefined) {
      return [
        {
          key: stage.id,
          label: stage.title,
          href: paths.issueDetail(issueRouteRef({ id: issueId, identifier: issue?.identifier })),
          text: `${artifact.subIssueCount}${PIPELINE_COPY.diagram.subIssues}`,
        },
      ];
    }
    return [];
  });

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        {slug ? (
          <AppLink
            href={pipelinePath(slug)}
            className="text-caption text-muted-foreground hover:text-foreground"
          >
            {PIPELINE_COPY.detail.back}
          </AppLink>
        ) : null}
        {issue ? (
          <AppLink
            href={paths.issueDetail(issueRouteRef(issue))}
            className="text-caption text-primary hover:underline"
          >
            {PIPELINE_COPY.detail.requirement}
            {PIPELINE_COPY.separator}
            {issue.identifier}
          </AppLink>
        ) : null}
        {brief ? (
          <AppLink
            href={paths.docDetail(brief.id)}
            className="text-caption text-primary hover:underline"
          >
            {PIPELINE_COPY.detail.brief}
            {PIPELINE_COPY.separator}
            {brief.title}
          </AppLink>
        ) : null}
      </div>

      <FlowDiagram
        state={state}
        actions={actions}
        busyKey={busyKey}
        blockedReasons={blockedReasons}
        onDispatch={(stage) => void run({ kind: "dispatch", stage })}
        onApproveGate={(gate) => void run({ kind: "gate", gate })}
        onReturnGate={(gate) => void run({ kind: "return", gate })}
        returnNote={returnNote}
        onReturnNoteChange={setReturnNote}
      />

      {error ? (
        <p className="text-body text-destructive">
          {PIPELINE_COPY.action.failed}
          {error}
        </p>
      ) : null}

      <Card className="shadow-none">
        <CardHeader>
          <CardTitle>{PIPELINE_COPY.detail.nextStep}</CardTitle>
        </CardHeader>
        <CardContent>
          {actions.length === 0 ? (
            <p className="text-body text-muted-foreground">
              {state.artifacts.research ? PIPELINE_COPY.detail.noNextStep : PIPELINE_COPY.detail.waiting}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {actions.map((action) => (
                <li key={actionKey(action)} className="text-body text-muted-foreground">
                  {action.kind === "dispatch"
                    ? `${PIPELINE_COPY.action.dispatch}：${stageOf(action.stage).title}`
                    : action.kind === "return"
                      ? `${PIPELINE_COPY.action.sendBack}：${gateOf(action.gate).title}`
                      : gateOf(action.gate).title}
                  {blockedReasons[actionKey(action)] ? ` — ${blockedReasons[actionKey(action)]}` : ""}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="shadow-none">
        <CardHeader>
          <CardTitle>{PIPELINE_COPY.detail.products}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {products.length === 0 ? (
            <p className="text-body text-muted-foreground">{PIPELINE_COPY.diagram.noProduct}</p>
          ) : (
            products.map((product) => (
              <div key={product.key} className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">{product.label}</Badge>
                <AppLink
                  href={product.href}
                  className="text-body text-primary hover:underline"
                >
                  {product.text}
                </AppLink>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card className="shadow-none">
        <CardHeader>
          <CardTitle>{PIPELINE_COPY.detail.features.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {featureTree.length === 0 ? (
            <p className="text-body text-muted-foreground">{PIPELINE_COPY.detail.features.empty}</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {featureTree.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center gap-2"
                  style={{ paddingLeft: `${(row.depth - 1) * 16}px` }}
                >
                  <Badge variant="outline">{PIPELINE_COPY.detail.features.level(row.depth)}</Badge>
                  <AppLink
                    href={paths.issueDetail(issueRouteRef(row))}
                    className="text-caption text-primary hover:underline"
                  >
                    {row.identifier}
                  </AppLink>
                  <span className="text-body">{row.title}</span>
                  {row.statusCategory === "done" ? (
                    <Badge variant="default">{PIPELINE_COPY.detail.coverage.done}</Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="shadow-none">
        <CardHeader>
          <CardTitle>{PIPELINE_COPY.detail.coverage.title}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Progress value={Math.round(report.tasks.ratio * 100)}>
            <ProgressLabel>{PIPELINE_COPY.detail.coverage.subIssues}</ProgressLabel>
            <ProgressValue>
              {() =>
                PIPELINE_COPY.detail.coverage.progress(report.tasks.done, report.tasks.total)
              }
            </ProgressValue>
          </Progress>

          <div className="flex flex-col gap-2">
            <p className="text-body font-medium">
              {PIPELINE_COPY.detail.coverage.acceptance}
            </p>
            {report.criteria.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                {prdDocId
                  ? PIPELINE_COPY.detail.coverage.noCriteria
                  : PIPELINE_COPY.detail.coverage.noPrd}
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {report.criteria.map((criterion, index) => (
                  <li key={`${criterion.text}-${index}`} className="flex flex-col gap-1">
                    <div className="flex items-start gap-2">
                      <Badge variant={criterion.done ? "default" : "outline"}>
                        {criterion.covered
                          ? criterion.done
                            ? PIPELINE_COPY.detail.coverage.done
                            : PIPELINE_COPY.detail.coverage.covered
                          : PIPELINE_COPY.detail.coverage.uncovered}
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
            <p className="text-body font-medium">
              {PIPELINE_COPY.detail.coverage.requirementCoverage}
            </p>
            {requirements.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                {PIPELINE_COPY.detail.coverage.noRequirements}
              </p>
            ) : uncoveredRequirements.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                {PIPELINE_COPY.detail.coverage.allRequirementsCovered}
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {uncoveredRequirements.map((requirement) => (
                  <li
                    key={requirement.issue.id}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <Badge variant="outline">
                      {PIPELINE_COPY.detail.coverage.uncovered}
                    </Badge>
                    <AppLink
                      href={paths.issueDetail(issueRouteRef(requirement.issue))}
                      className="text-caption text-primary hover:underline"
                    >
                      {PIPELINE_COPY.detail.coverage.locate} {requirement.issue.identifier}
                    </AppLink>
                    <span className="text-body">{requirement.issue.title}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
