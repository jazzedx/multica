"use client";

import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { IssueProperty } from "@multica/core/types";
import { RESEARCH_COPY } from "./copy";
import type { WorkbenchRequirement } from "../workbench-model";
import type { ProjectKnowledgeBase } from "./model";
import {
  allowedTransitions,
  firstRequirementEvidence,
  groupByState,
  hasRequirementProperties,
  requirementEvidenceDisplay,
  requirementStateOf,
  REQUIREMENT_STATES,
  type RequirementState,
} from "./requirement-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/**
 * Six-column requirement board (候选 / 待确认 / 已确认 / 已排期 / 已实现 / 已拒绝).
 * Columns scroll horizontally on narrow screens; transitions are buttons, not
 * drag-and-drop, and go through the same state machine as the detail panel.
 */
export function RequirementBoard({
  requirements,
  definitions,
  catalog,
  selectedId,
  busy,
  onSelect,
  onTransition,
  onRequestConfirm,
}: {
  requirements: readonly WorkbenchRequirement[];
  definitions: readonly IssueProperty[];
  catalog: ProjectKnowledgeBase | null;
  selectedId: string | null;
  busy?: boolean;
  onSelect: (id: string) => void;
  onTransition: (requirement: WorkbenchRequirement, to: RequirementState) => void;
  onRequestConfirm: (requirement: WorkbenchRequirement) => void;
}) {
  const groups = groupByState(requirements, definitions);
  const propertiesReady = hasRequirementProperties(definitions);
  const columns: { key: string; label: string; rows: readonly WorkbenchRequirement[] }[] =
    propertiesReady
      ? REQUIREMENT_STATES.map((state) => ({
          key: state,
          label: state,
          rows: groups[state],
        }))
      : [
          {
            key: RESEARCH_COPY.requirementStateUnset,
            label: RESEARCH_COPY.requirementStateUnset,
            rows: requirements,
          },
        ];
  return (
    <div
      data-requirement-board
      role="group"
      aria-label={RESEARCH_COPY.requirementBoardTitle}
      className="grid min-w-0 gap-2 rounded-xl border bg-card p-2"
    >
      {!propertiesReady ? (
        <p role="status" data-requirement-props-missing className="min-w-0 break-words text-caption text-muted-foreground">
          {RESEARCH_COPY.requirementPropsMissing}
        </p>
      ) : null}
      <div className="min-w-0 overflow-x-auto">
        <div className="grid auto-cols-[minmax(220px,1fr)] grid-flow-col gap-2">
          {columns.map((column) => {
            const { key, label, rows } = column;
            return (
              <section
                key={key}
                data-board-column={key}
                aria-label={RESEARCH_COPY.requirementBoardColumn(label, rows.length)}
                className="grid min-w-0 content-start gap-2 rounded-lg border border-surface-border bg-surface p-2"
              >
                <header className="flex min-w-0 items-center gap-1.5">
                  <h3 className="min-w-0 truncate text-label font-semibold text-foreground">{label}</h3>
                  <Badge variant="outline" className="shrink-0 tabular-nums">
                    {rows.length}
                  </Badge>
                </header>
                {rows.length === 0 ? (
                  <p className="text-caption text-muted-foreground">{RESEARCH_COPY.requirementBoardEmpty}</p>
                ) : (
                  <ul className="grid min-w-0 gap-1.5">
                    {rows.map((row) => {
                      const state = requirementStateOf(row, definitions);
                      const transitions = propertiesReady ? allowedTransitions(state) : [];
                      const selected = row.id === selectedId;
                      const evidence = requirementEvidenceDisplay(
                        catalog,
                        firstRequirementEvidence(row.description),
                      );
                      return (
                        <li key={row.id} className="min-w-0">
                          <div
                            data-board-card={row.id}
                            data-selected={selected}
                            className={cn(
                              "grid min-w-0 gap-1 rounded-lg border bg-card p-2",
                              selected && "border-primary/70 ring-1 ring-primary/25",
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => onSelect(row.id)}
                              aria-label={`${RESEARCH_COPY.requirementBoardOpen} ${row.id}`}
                              className={cn(
                                "grid min-w-0 gap-0.5 rounded-sm text-left",
                                focusRing,
                              )}
                            >
                              <span className="min-w-0 break-words text-label font-medium text-foreground">
                                {row.title}
                              </span>
                              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted-foreground">
                                <span className="font-mono">{row.id}</span>
                                <span>{`${RESEARCH_COPY.requirementColPriority}：${row.priority}`}</span>
                                {evidence ? (
                                  <span data-board-evidence-anchor={evidence.anchor} className="font-mono">
                                    {evidence.anchor}
                                  </span>
                                ) : null}
                                {!propertiesReady ? (
                                  <span data-board-state-unset>
                                    {`${RESEARCH_COPY.requirementFilterState}：${RESEARCH_COPY.requirementStateUnset}`}
                                  </span>
                                ) : null}
                              </span>
                            </button>
                            {transitions.length > 0 ? (
                              <div className="flex min-w-0 flex-wrap gap-1">
                                {transitions.map((to) => (
                                  <Button
                                    key={to}
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    aria-label={RESEARCH_COPY.requirementTransitionTo(to)}
                                    disabled={busy || !propertiesReady}
                                    onClick={() =>
                                      to === "已确认"
                                        ? onRequestConfirm(row)
                                        : onTransition(row, to)
                                    }
                                  >
                                    {RESEARCH_COPY.requirementTransitionLabel(state, to)}
                                  </Button>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
