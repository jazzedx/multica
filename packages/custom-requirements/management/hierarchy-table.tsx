"use client";

import { Fragment, type KeyboardEvent, type MouseEvent } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { MANAGEMENT_COPY as COPY } from "./copy";
import {
  isBlockedDevIssue,
  isDoneDevIssue,
  shortDateTime,
  type ManagedDevIssue,
  type ManagedRequirementNode,
} from "./model";

export interface HierarchyTableProps {
  nodes: readonly ManagedRequirementNode[];
  selectedId: string | null;
  collapsedIds: ReadonlySet<string>;
  /** Project id → title, for the Epic row's project label. */
  projectTitles: ReadonlyMap<string, string>;
  onToggleCollapse: (epicId: string) => void;
  onSelect: (node: ManagedRequirementNode) => void;
  onOpenDocs: (node: ManagedRequirementNode) => void;
  onOpenDev: (node: ManagedRequirementNode) => void;
}

type IssueBadgeVariant = "default" | "secondary" | "destructive" | "outline";

function issueBadgeVariant(issue: ManagedDevIssue): IssueBadgeVariant {
  if (isBlockedDevIssue(issue)) return "destructive";
  if (isDoneDevIssue(issue)) return "secondary";
  if (issue.statusCategory === "started") return "default";
  return "outline";
}

function stop(event: MouseEvent | KeyboardEvent) {
  event.stopPropagation();
}

function traceSummary(node: ManagedRequirementNode): string | null {
  const trace = node.requirement.sourceTrace;
  if (!trace?.present) return null;
  const parts: string[] = [];
  if (trace.materials.length > 0) {
    parts.push(`${COPY.traceSummary.materials} ${trace.materials.join("、")}`);
  }
  if (trace.knowledge.length > 0) {
    parts.push(`${COPY.traceSummary.knowledge} ${trace.knowledge.join("、")}`);
  }
  if (trace.feedback) parts.push(`${COPY.traceSummary.feedback} ${trace.feedback}`);
  if (trace.note) parts.push(`${COPY.traceSummary.note} ${trace.note}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function docChips(node: ManagedRequirementNode) {
  return (["prd", "ued", "contract"] as const).map((key) => (
    <Badge key={key} variant={node.docState[key] === "confirmed" ? "secondary" : "outline"}>
      {`${COPY.docLabels[key]} ${COPY.docStatus[node.docState[key]]}`}
    </Badge>
  ));
}

function DevIssueChip({ issue }: { issue: ManagedDevIssue }) {
  return (
    <Badge
      variant={issueBadgeVariant(issue)}
      title={`${issue.id} ${issue.title} · ${issue.statusLabel}`}
      data-dev-issue={issue.id}
    >
      {`${issue.id} · ${issue.statusLabel}`}
    </Badge>
  );
}

function cellButtonClass(): string {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

/**
 * Indented Epic → Feature/Story ledger. Epics expand to their Feature/Story
 * children; every row is selectable with click or Enter/Space and updates the
 * detail panel.
 */
export function HierarchyTable({
  nodes,
  selectedId,
  collapsedIds,
  projectTitles,
  onToggleCollapse,
  onSelect,
  onOpenDocs,
  onOpenDev,
}: HierarchyTableProps) {
  const rowKeyDown = (node: ManagedRequirementNode, event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onSelect(node);
  };

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto rounded-xl border bg-card">
      <table className="w-full min-w-[1120px] border-collapse text-left text-label">
        <thead>
          <tr className="bg-muted/40 text-caption text-muted-foreground">
            <th className="w-10 px-3 py-2 font-medium">{COPY.columns.expand}</th>
            <th className="px-3 py-2 font-medium">{COPY.columns.requirement}</th>
            <th className="px-3 py-2 font-medium">{COPY.columns.source}</th>
            <th className="px-3 py-2 font-medium">{COPY.columns.progress}</th>
            <th className="px-3 py-2 font-medium">{COPY.columns.docs}</th>
            <th className="px-3 py-2 font-medium">{COPY.columns.devIssues}</th>
            <th className="px-3 py-2 font-medium">{COPY.columns.updated}</th>
          </tr>
        </thead>
        <tbody>
          {nodes.map((epic) => {
            const expanded = !collapsedIds.has(epic.requirement.id);
            const epicSelected = epic.requirement.id === selectedId;
            const epicIssues = epic.children.flatMap((child) => child.devIssues);
            const summary = traceSummary(epic);
            const updated = shortDateTime(epic.updatedAt);
            return (
              <Fragment key={epic.requirement.id}>
                <tr
                  data-requirement={epic.requirement.id}
                  data-level="L0"
                  data-selected={epicSelected}
                  aria-selected={epicSelected}
                  tabIndex={0}
                  onClick={() => onSelect(epic)}
                  onKeyDown={(event) => rowKeyDown(epic, event)}
                  className={cn(
                    "cursor-pointer border-t align-top transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                    epicSelected ? "bg-primary/5" : undefined,
                  )}
                >
                  <td className="px-2 py-2.5">
                    {epic.children.length > 0 ? (
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-label={
                          expanded
                            ? COPY.collapseEpic(epic.requirement.id)
                            : COPY.expandEpic(epic.requirement.id)
                        }
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleCollapse(epic.requirement.id);
                        }}
                        onKeyDown={stop}
                        className={cn(
                          "inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground",
                          cellButtonClass(),
                        )}
                      >
                        <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                      </button>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-caption text-muted-foreground">
                        {epic.requirement.id}
                      </span>
                      <Badge variant="outline">{COPY.levelBadge[epic.requirement.level]}</Badge>
                      <span className="font-medium">{epic.requirement.title}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                      <span>{epic.requirement.priority}</span>
                      <span aria-hidden="true">{"·"}</span>
                      <span>
                        {epic.requirement.projectId
                          ? (projectTitles.get(epic.requirement.projectId) ??
                            epic.requirement.projectId)
                          : COPY.projectUnset}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="text-label">{COPY.sources[epic.sourceWorkbench]}</div>
                    {epic.requirement.sourceName ? (
                      <div className="text-caption text-muted-foreground">
                        {epic.requirement.sourceName}
                      </div>
                    ) : null}
                    {summary ? (
                      <div className="mt-0.5 max-w-56 truncate text-caption text-muted-foreground">
                        {summary}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge variant={epic.phase === "terminated" ? "outline" : "secondary"}>
                      {COPY.phases[epic.phase]}
                    </Badge>
                    <div className="mt-1 text-caption text-muted-foreground">
                      {COPY.phaseHints[epic.phase]}
                    </div>
                    <div className="mt-0.5 text-caption text-muted-foreground">
                      {COPY.childCount(epic.children.length)}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-1">{docChips(epic)}</div>
                    {epic.children.length === 0 ? (
                      <div className="mt-1 flex flex-wrap items-center gap-1 text-caption text-muted-foreground">
                        <span>{COPY.noChildren}</span>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenDocs(epic);
                          }}
                          onKeyDown={stop}
                          className={cn("underline underline-offset-2 hover:text-foreground", cellButtonClass())}
                        >
                          {COPY.goDocsSplit}
                        </button>
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5">
                    {epicIssues.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {epicIssues.map((issue) => (
                          <DevIssueChip key={issue.issueId} issue={issue} />
                        ))}
                      </div>
                    ) : (
                      <span className="text-caption text-muted-foreground">{COPY.noDevIssue}</span>
                    )}
                    {epicIssues.length > 0 ? (
                      <div className="mt-1 text-caption text-muted-foreground">
                        {COPY.devIssueProgress(epicIssues.length)}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="text-caption text-muted-foreground">
                      {updated ? COPY.updatedAt(updated) : COPY.dash}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenDocs(epic);
                        }}
                        onKeyDown={stop}
                      >
                        {COPY.viewDocs}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenDev(epic);
                        }}
                        onKeyDown={stop}
                      >
                        {COPY.viewDev}
                      </Button>
                    </div>
                  </td>
                </tr>
                {expanded
                  ? epic.children.map((feature) => {
                      const featureSelected = feature.requirement.id === selectedId;
                      const featureUpdated = shortDateTime(feature.updatedAt);
                      return (
                        <tr
                          key={feature.requirement.id}
                          data-requirement={feature.requirement.id}
                          data-level="L1"
                          data-parent={epic.requirement.id}
                          data-selected={featureSelected}
                          aria-selected={featureSelected}
                          tabIndex={0}
                          onClick={() => onSelect(feature)}
                          onKeyDown={(event) => rowKeyDown(feature, event)}
                          className={cn(
                            "cursor-pointer border-t border-dashed align-top transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                            featureSelected ? "bg-primary/5" : undefined,
                          )}
                        >
                          <td className="px-2 py-2.5" />
                          <td className="py-2.5 pr-3 pl-8">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-caption text-muted-foreground">
                                {feature.requirement.id}
                              </span>
                              <Badge variant="outline">
                                {COPY.levelBadge[feature.requirement.level]}
                              </Badge>
                              <span className="font-medium">{feature.requirement.title}</span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                              <span>{`${COPY.detail.parentEpic}: ${epic.requirement.id} ${epic.requirement.title}`}</span>
                              <span aria-hidden="true">{"·"}</span>
                              <span>
                                {feature.requirement.prdRefs?.length
                                  ? feature.requirement.prdRefs.join("、")
                                  : COPY.detail.prdRefsEmpty}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-label">
                            {COPY.sources[feature.sourceWorkbench]}
                          </td>
                          <td className="px-3 py-2.5">
                            <Badge
                              variant={
                                feature.devState === "blocked"
                                  ? "destructive"
                                  : feature.devState === "done"
                                    ? "secondary"
                                    : "outline"
                              }
                            >
                              {COPY.devStates[feature.devState]}
                            </Badge>
                            {feature.devIssues[0] ? (
                              <div className="mt-1 text-caption text-muted-foreground">
                                {`${feature.devIssues[0].id} · ${feature.devIssues[0].statusLabel}`}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap gap-1">
                              <Badge
                                variant={
                                  feature.docState.prd === "confirmed" ? "secondary" : "outline"
                                }
                              >
                                {`${COPY.docLabels.prd} ${COPY.docStatus[feature.docState.prd]}`}
                              </Badge>
                              <Badge
                                variant={
                                  feature.docState.ued === "confirmed" ? "secondary" : "outline"
                                }
                              >
                                {`${COPY.docLabels.ued} ${COPY.docStatus[feature.docState.ued]}`}
                              </Badge>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            {feature.devIssues.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {feature.devIssues.map((issue) => (
                                  <DevIssueChip key={issue.issueId} issue={issue} />
                                ))}
                              </div>
                            ) : (
                              <span className="text-caption text-muted-foreground">
                                {COPY.noDevIssue}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="text-caption text-muted-foreground">
                              {featureUpdated ? COPY.updatedAt(featureUpdated) : COPY.dash}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-1">
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onOpenDocs(feature);
                                }}
                                onKeyDown={stop}
                              >
                                {COPY.viewDocs}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onOpenDev(feature);
                                }}
                                onKeyDown={stop}
                              >
                                {feature.devIssues.length > 0 ? COPY.viewDev : COPY.createIssue}
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
