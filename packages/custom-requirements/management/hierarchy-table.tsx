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

function DevIssueChip({ issue }: { issue: ManagedDevIssue }) {
  return (
    <Badge
      variant={issueBadgeVariant(issue)}
      title={`${issue.id} ${issue.title} · ${issue.statusLabel}`}
      data-dev-issue={issue.id}
      className="whitespace-nowrap px-1.5"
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
 * children; every row is selectable with click or Enter/Space and opens the
 * detail sheet. Source trace and doc status live in the detail sheet, not as
 * row columns.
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
      <table className="w-full min-w-[600px] table-fixed border-collapse text-left text-label">
        <colgroup>
          <col />
          <col className="w-[136px]" />
          <col className="w-[284px]" />
          <col className="w-[136px]" />
        </colgroup>
        <thead>
          <tr className="bg-muted/40 text-caption text-muted-foreground">
            <th className="px-3 py-2 font-medium">{COPY.columns.requirement}</th>
            <th className="px-3 py-2 font-medium">{COPY.columns.progress}</th>
            <th className="px-3 py-2 font-medium">{COPY.columns.devIssues}</th>
            <th className="px-3 py-2 font-medium">{COPY.columns.updated}</th>
          </tr>
        </thead>
        <tbody>
          {nodes.map((epic) => {
            const expanded = !collapsedIds.has(epic.requirement.id);
            const epicSelected = epic.requirement.id === selectedId;
            const epicIssues = epic.children.flatMap((child) => child.devIssues);
            const updated = shortDateTime(epic.updatedAt);
            const updatedLabel = updated ? COPY.updatedAt(updated) : COPY.dash;
            const epicProjectTitle = epic.requirement.projectId
              ? (projectTitles.get(epic.requirement.projectId) ?? epic.requirement.projectId)
              : COPY.projectUnset;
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
                    epicSelected ? "bg-surface-selected" : undefined,
                  )}
                >
                  <td className="px-3 py-2">
                    <div className="flex min-w-0 items-center gap-1.5">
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
                            "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground",
                            cellButtonClass(),
                          )}
                        >
                          <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                        </button>
                      ) : (
                        <span aria-hidden="true" className="size-6 shrink-0" />
                      )}
                      <span className="shrink-0 font-mono text-caption text-muted-foreground">
                        {epic.requirement.id}
                      </span>
                      <Badge variant="outline" className="shrink-0">
                        {COPY.levelBadge[epic.requirement.level]}
                      </Badge>
                      <span
                        className="min-w-0 truncate font-medium"
                        title={epic.requirement.title}
                      >
                        {epic.requirement.title}
                      </span>
                    </div>
                    <div className="mt-1 flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
                      <span className="shrink-0">{epic.requirement.priority}</span>
                      <span aria-hidden="true" className="shrink-0">
                        {"·"}
                      </span>
                      <span className="min-w-0 truncate" title={epicProjectTitle}>
                        {epicProjectTitle}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <Badge
                      variant={epic.phase === "terminated" ? "outline" : "secondary"}
                      title={COPY.phaseHints[epic.phase]}
                      className="whitespace-nowrap"
                    >
                      {COPY.phases[epic.phase]}
                    </Badge>
                    <div className="mt-1 text-caption text-muted-foreground">
                      {COPY.childCount(epic.children.length)}
                    </div>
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
                          className={cn(
                            "underline underline-offset-2 hover:text-foreground",
                            cellButtonClass(),
                          )}
                        >
                          {COPY.goDocsSplit}
                        </button>
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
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
                  <td className="px-3 py-2">
                    <div className="truncate text-caption text-muted-foreground" title={updatedLabel}>
                      {updatedLabel}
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
                      const featureUpdatedLabel = featureUpdated
                        ? COPY.updatedAt(featureUpdated)
                        : COPY.dash;
                      const parentLabel = `${COPY.detail.parentEpic}: ${epic.requirement.id} ${epic.requirement.title}`;
                      const prdLabel = feature.requirement.prdRefs?.length
                        ? feature.requirement.prdRefs.join("、")
                        : COPY.detail.prdRefsEmpty;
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
                            featureSelected ? "bg-surface-selected" : undefined,
                          )}
                        >
                          <td className="px-3 py-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span aria-hidden="true" className="size-6 shrink-0" />
                              <span className="shrink-0 font-mono text-caption text-muted-foreground">
                                {feature.requirement.id}
                              </span>
                              <Badge variant="outline" className="shrink-0">
                                {COPY.levelBadge[feature.requirement.level]}
                              </Badge>
                              <span
                                className="min-w-0 truncate font-medium"
                                title={feature.requirement.title}
                              >
                                {feature.requirement.title}
                              </span>
                            </div>
                            <div className="mt-1 flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
                              <span className="min-w-0 truncate" title={parentLabel}>
                                {parentLabel}
                              </span>
                              <span aria-hidden="true" className="shrink-0">
                                {"·"}
                              </span>
                              <span className="min-w-0 truncate" title={prdLabel}>
                                {prdLabel}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <Badge
                              variant={
                                feature.devState === "blocked"
                                  ? "destructive"
                                  : feature.devState === "done"
                                    ? "secondary"
                                    : "outline"
                              }
                              className="whitespace-nowrap"
                            >
                              {COPY.devStates[feature.devState]}
                            </Badge>
                          </td>
                          <td className="px-3 py-2">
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
                          <td className="px-3 py-2">
                            <div
                              className="truncate text-caption text-muted-foreground"
                              title={featureUpdatedLabel}
                            >
                              {featureUpdatedLabel}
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
