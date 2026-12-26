"use client";

import type { IssueWorkflow } from "@multica/core/types";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { RequirementSourceTrace } from "../model";
import { MANAGEMENT_COPY as COPY } from "./copy";
import { RequirementStageBadge, RequirementStageTrail } from "../stage-chain/stage-badge";
import {
  canCreateDevIssue,
  devStageTrack,
  hasDocProgress,
  isBlockedDevIssue,
  isDoneDevIssue,
  shortDateTime,
  type DevStageTrackItem,
  type ManagedDevIssue,
  type ManagedRequirementNode,
} from "./model";

export interface RequirementDetailPanelProps {
  node: ManagedRequirementNode;
  epic: ManagedRequirementNode | null;
  workflows: readonly IssueWorkflow[];
  statusNames: Readonly<Record<string, string>>;
  projectTitles: ReadonlyMap<string, string>;
  hiddenNotice: boolean;
  onClearFilters: () => void;
  onOpenResearch: (epic: ManagedRequirementNode | null) => void;
  onOpenDocs: (node: ManagedRequirementNode) => void;
  onOpenDev: (node: ManagedRequirementNode) => void;
}

type ChainState = "done" | "current" | "pending";

function chainStateLabel(state: ChainState): string {
  if (state === "done") return COPY.detail.chainDone;
  if (state === "current") return COPY.detail.chainCurrent;
  return COPY.detail.chainPending;
}

function stageTrackStateLabel(state: DevStageTrackItem["state"]): string {
  if (state === "done") return COPY.detail.chainDone;
  if (state === "current") return COPY.detail.chainCurrent;
  return COPY.detail.chainPending;
}

function traceRows(trace: RequirementSourceTrace | undefined): Array<[string, string]> {
  if (!trace?.present) return [];
  const rows: Array<[string, string]> = [];
  if (trace.source) rows.push([COPY.detail.traceFields.source, trace.source]);
  if (trace.materials.length > 0) {
    rows.push([COPY.detail.traceFields.materials, trace.materials.join("、")]);
  }
  if (trace.knowledge.length > 0) {
    rows.push([COPY.detail.traceFields.knowledge, trace.knowledge.join("、")]);
  }
  if (trace.stageDocs.length > 0) {
    rows.push([COPY.detail.traceFields.stageDocs, trace.stageDocs.join("、")]);
  }
  if (trace.feedback) rows.push([COPY.detail.traceFields.feedback, trace.feedback]);
  if (trace.directInputBy) {
    rows.push([COPY.detail.traceFields.directInputBy, trace.directInputBy]);
  }
  if (trace.note) rows.push([COPY.detail.traceFields.note, trace.note]);
  return rows;
}

function latestIssueUpdatedAt(issues: readonly ManagedDevIssue[]): string | undefined {
  let latest: string | undefined;
  for (const issue of issues) {
    if (issue.updatedAt && (!latest || issue.updatedAt > latest)) latest = issue.updatedAt;
  }
  return latest;
}

function ChainStep({
  index,
  title,
  state,
  description,
}: {
  index: number;
  title: string;
  state: ChainState;
  description: string;
}) {
  return (
    <li className="flex min-w-0 items-start gap-2" data-chain-state={state}>
      <span
        aria-hidden="true"
        className={cn(
          "mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border text-caption tabular-nums",
          state === "done"
            ? "border-primary bg-primary text-primary-foreground"
            : state === "current"
              ? "border-primary text-primary"
              : "border-border text-muted-foreground",
        )}
      >
        {index}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-label font-medium">{title}</span>
          <Badge
            variant={
              state === "done" ? "secondary" : state === "current" ? "default" : "outline"
            }
          >
            {chainStateLabel(state)}
          </Badge>
        </div>
        <p className="mt-0.5 min-w-0 break-words text-caption text-muted-foreground">
          {description}
        </p>
      </div>
    </li>
  );
}

function IssueCard({
  issue,
  workflows,
  statusNames,
  projectTitles,
}: {
  issue: ManagedDevIssue;
  workflows: readonly IssueWorkflow[];
  statusNames: Readonly<Record<string, string>>;
  projectTitles: ReadonlyMap<string, string>;
}) {
  const workflow = issue.workflowId
    ? workflows.find((entry) => entry.id === issue.workflowId) ?? null
    : null;
  const track = devStageTrack(workflow, issue.statusKey, statusNames);
  const blocked = isBlockedDevIssue(issue);
  const done = isDoneDevIssue(issue);
  return (
    <li
      data-dev-issue={issue.id}
      className="min-w-0 rounded-lg border bg-muted/20 p-2.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="font-mono text-caption text-muted-foreground">{issue.id}</span>
        <span className="min-w-0 break-words text-label font-medium">{issue.title}</span>
        <Badge variant={blocked ? "destructive" : done ? "secondary" : "outline"}>
          {issue.statusLabel}
        </Badge>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
        <span>
          {issue.projectId
            ? (issue.projectTitle ?? projectTitles.get(issue.projectId) ?? issue.projectId)
            : COPY.projectUnset}
        </span>
        <span aria-hidden="true">{"·"}</span>
        <span>{issue.workflowName ?? COPY.detail.workflowUnset}</span>
      </div>
      {track.length > 0 ? (
        <ol aria-label={issue.id} className="mt-1.5 flex flex-wrap items-center gap-1">
          {track.map((step) => (
            <li
              key={step.key}
              data-stage-state={step.state}
              title={stageTrackStateLabel(step.state)}
              className={cn(
                "rounded-md border px-1.5 py-0.5 text-caption",
                step.state === "current"
                  ? "border-primary bg-primary/10 font-medium text-primary"
                  : step.state === "done"
                    ? "bg-muted text-foreground"
                    : "border-border text-muted-foreground",
              )}
            >
              {step.label}
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/**
 * Chain detail for the selected requirement: chain progress, source trace,
 * docs, dev issues with their workflow stage track and timestamps. Rendered
 * inside `RequirementSheet`, which owns the dialog frame and scrolling.
 */
export function RequirementDetailPanel({
  node,
  epic,
  workflows,
  statusNames,
  projectTitles,
  hiddenNotice,
  onClearFilters,
  onOpenResearch,
  onOpenDocs,
  onOpenDev,
}: RequirementDetailPanelProps) {
  const root = epic ?? node;
  const isFeature = epic !== null && epic.requirement.id !== node.requirement.id;
  const row = node.requirement;
  const rootDocState = root.docState;
  const docsState: ChainState =
    rootDocState.prd === "confirmed" &&
    rootDocState.ued === "confirmed" &&
    rootDocState.contract === "confirmed"
      ? "done"
      : hasDocProgress(rootDocState)
        ? "current"
        : "pending";
  const featuresState: ChainState =
    root.children.length > 0 ? "done" : hasDocProgress(rootDocState) ? "current" : "pending";
  const devIssues = isFeature
    ? node.devIssues
    : root.children.flatMap((child) => child.devIssues);
  const devIssuesDone = devIssues.filter(isDoneDevIssue).length;
  const devIssuesState: ChainState =
    devIssues.length === 0 ? "pending" : devIssuesDone === devIssues.length ? "done" : "current";
  const trace = traceRows(row.sourceTrace);
  const updated = shortDateTime(row.updatedAt);
  const issueUpdated = shortDateTime(latestIssueUpdatedAt(devIssues));
  const projectTitle = row.projectId
    ? (projectTitles.get(row.projectId) ?? row.projectId)
    : COPY.projectUnset;
  const blocked = node.devState === "blocked" || row.blocked === true || row.group === "abnormal";

  return (
    <div
      data-detail-requirement={row.id}
      className="flex min-w-0 flex-col gap-3"
    >
      {hiddenNotice ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-caption"
        >
          <span>{COPY.hiddenNotice}</span>
          <Button type="button" size="xs" variant="outline" onClick={onClearFilters}>
            {COPY.clearFilters}
          </Button>
        </div>
      ) : null}

      <header className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">{COPY.levelBadge[row.level]}</Badge>
          {isFeature ? (
            <Badge variant="outline">{COPY.devStates[node.devState]}</Badge>
          ) : (
            <RequirementStageBadge stage={node.chainStage} />
          )}
          {blocked ? <Badge variant="destructive">{COPY.blockedBadge}</Badge> : null}
        </div>
        <div className="mt-1.5 flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 font-mono text-caption text-muted-foreground">{row.id}</span>
          <h3 className="min-w-0 break-words text-title-sm font-semibold">{row.title}</h3>
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-caption">
          <div className="min-w-0">
            <dt className="text-muted-foreground">{COPY.projectLabel}</dt>
            <dd className="truncate">{projectTitle}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-muted-foreground">{COPY.priorityLabel}</dt>
            <dd>{row.priority}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-muted-foreground">{COPY.sourceLabel}</dt>
            <dd>{COPY.sources[node.sourceWorkbench]}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-muted-foreground">{COPY.detail.traceFields.source}</dt>
            <dd>{row.sourceName ?? COPY.dash}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-muted-foreground">{COPY.updatedLabel}</dt>
            <dd className="tabular-nums">{updated || COPY.dash}</dd>
          </div>
        </dl>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button type="button" size="xs" variant="outline" onClick={() => onOpenDocs(node)}>
            {COPY.detail.openDocs}
          </Button>
          <Button
            type="button"
            size="xs"
            variant={isFeature && canCreateDevIssue(node) ? "default" : "outline"}
            onClick={() => onOpenDev(node)}
          >
            {isFeature && canCreateDevIssue(node)
              ? COPY.detail.createIssue
              : COPY.detail.openDev}
          </Button>
          {!isFeature ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onOpenResearch(root)}
            >
              {COPY.detail.openResearch}
            </Button>
          ) : null}
        </div>
      </header>

      <RequirementStageTrail stage={node.chainStage} />

      {isFeature && epic ? (
        <p className="min-w-0 break-words rounded-lg bg-muted/40 px-3 py-2 text-caption">
          {`${COPY.detail.parentEpic}: ${epic.requirement.id} ${epic.requirement.title}`}
        </p>
      ) : null}

      <section aria-label={COPY.detail.chainTitle} className="min-w-0">
        <h4 className="text-label font-semibold">{COPY.detail.chainTitle}</h4>
        <ol className="mt-2 grid gap-2.5">
          <ChainStep
            index={1}
            title={COPY.detail.chain.epic}
            state="done"
            description={`${root.requirement.id} ${root.requirement.title}`}
          />
          <ChainStep
            index={2}
            title={COPY.detail.chain.docs}
            state={docsState}
            description={(["prd", "ued", "contract"] as const)
              .map(
                (key) =>
                  `${COPY.docLabels[key]} ${COPY.docStatus[rootDocState[key]]}`,
              )
              .join(" · ")}
          />
          <ChainStep
            index={3}
            title={COPY.detail.chain.features}
            state={featuresState}
            description={COPY.detail.chainFeatures(root.children.length)}
          />
          <ChainStep
            index={4}
            title={COPY.detail.chain.devIssues}
            state={devIssuesState}
            description={COPY.detail.chainDevIssues(devIssues.length)}
          />
        </ol>
      </section>

      <section aria-label={COPY.detail.traceTitle} className="min-w-0">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-label font-semibold">{COPY.detail.traceTitle}</h4>
          {!isFeature ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onOpenResearch(root)}
            >
              {COPY.detail.traceBack}
            </Button>
          ) : null}
        </div>
        {trace.length === 0 ? (
          <p className="mt-1 text-caption text-muted-foreground">{COPY.detail.traceEmpty}</p>
        ) : (
          <dl className="mt-1.5 grid gap-1 text-caption">
            {trace.map(([label, value]) => (
              <div key={label} className="grid grid-cols-[88px_minmax(0,1fr)] gap-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section aria-label={COPY.detail.docsTitle} className="min-w-0">
        <h4 className="text-label font-semibold">{COPY.detail.docsTitle}</h4>
        <div className="mt-1.5 flex flex-wrap gap-1">
          {(["prd", "ued", "contract"] as const).map((key) => (
            <Badge
              key={key}
              variant={node.docState[key] === "confirmed" ? "secondary" : "outline"}
            >
              {`${COPY.docLabels[key]} ${COPY.docStatus[node.docState[key]]}`}
            </Badge>
          ))}
        </div>
        {isFeature ? (
          <dl className="mt-1.5 grid gap-1 text-caption">
            <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-2">
              <dt className="text-muted-foreground">{COPY.detail.prdRefs}</dt>
              <dd className="min-w-0 break-words">
                {row.prdRefs && row.prdRefs.length > 0
                  ? row.prdRefs.join("、")
                  : COPY.detail.prdRefsEmpty}
              </dd>
            </div>
          </dl>
        ) : null}
      </section>

      <section aria-label={COPY.detail.devIssueTitle} className="min-w-0">
        <h4 className="text-label font-semibold">{COPY.detail.devIssueTitle}</h4>
        {devIssues.length === 0 ? (
          <div className="mt-1.5 rounded-lg border border-dashed px-3 py-2 text-caption text-muted-foreground">
            <p className="font-medium text-foreground">{COPY.detail.devIssueEmpty}</p>
            <p className="mt-0.5">
              {isFeature && node.devState === "needs_docs"
                ? COPY.detail.devIssueNeedsDocs
                : COPY.detail.devIssueEmptyHint}
            </p>
          </div>
        ) : (
          <ul className="mt-1.5 grid gap-2">
            {devIssues.map((issue) => (
              <IssueCard
                key={issue.issueId}
                issue={issue}
                workflows={workflows}
                statusNames={statusNames}
                projectTitles={projectTitles}
              />
            ))}
          </ul>
        )}
      </section>

      <section aria-label={COPY.detail.timelineTitle} className="min-w-0">
        <h4 className="text-label font-semibold">{COPY.detail.timelineTitle}</h4>
        <dl className="mt-1.5 grid gap-1 text-caption">
          <div className="flex justify-between gap-2">
            <dt className="text-muted-foreground">{COPY.detail.timelineCreated}</dt>
            <dd className="tabular-nums">{shortDateTime(row.createdAt) || COPY.dash}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-muted-foreground">{COPY.detail.timelineUpdated}</dt>
            <dd className="tabular-nums">{updated || COPY.dash}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-muted-foreground">{COPY.detail.timelineIssueUpdated}</dt>
            <dd className="tabular-nums">{issueUpdated || COPY.dash}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
