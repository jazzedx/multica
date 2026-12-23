"use client";

import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import {
  ANALYSIS_GATE_SEQUENCE,
  ANALYSIS_GATE_TITLES,
  type AnalysisGateId,
} from "../../lifecycle";
import { DOCS_COPY } from "./copy";
import { NodeMeta, SplitNodeActions, type SplitChildrenLoadState } from "./split-tree";
import type { RequirementSplitNode } from "./split-tree-model";

/**
 * Epic workspace chrome: the G2–G5 gate step bar, the single next action strip
 * and the Feature / Story output panel rendered beside the studio cards.
 */

const COPY = DOCS_COPY.epicWorkspace;

export type EpicGateState = "done" | "now" | "todo";

export interface EpicGateStep {
  gateId: AnalysisGateId;
  state: EpicGateState;
}

/** Derives done/now/todo for G2–G5 from the requirement's current next gate. */
export function epicGateSteps(nextGate: AnalysisGateId | null): EpicGateStep[] {
  if (!nextGate) {
    return ANALYSIS_GATE_SEQUENCE.map((gateId) => ({ gateId, state: "done" }));
  }
  const currentIndex = ANALYSIS_GATE_SEQUENCE.indexOf(nextGate);
  return ANALYSIS_GATE_SEQUENCE.map((gateId, index) => ({
    gateId,
    state: index < currentIndex ? "done" : index === currentIndex ? "now" : "todo",
  }));
}

function locateGateCard(gateId: AnalysisGateId) {
  if (typeof document === "undefined") return;
  const card = document.querySelector(`[data-gate-card="${gateId}"]`);
  card?.scrollIntoView?.({ block: "start" });
}

export function EpicGateStrip({ nextGate }: { nextGate: AnalysisGateId | null }) {
  const steps = epicGateSteps(nextGate);
  return (
    <section aria-label={COPY.gatesLabel} data-epic-gates className="grid min-w-0 gap-2">
      <ol className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-4">
        {steps.map(({ gateId, state }) => (
          <li
            key={gateId}
            data-epic-gate-step={gateId}
            data-epic-gate-state={state}
            aria-current={state === "now" ? "step" : undefined}
            className={cn(
              "flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2",
              state === "done" && "border-primary/30 bg-primary/5",
              state === "now" && "border-primary bg-background",
              state === "todo" && "border-dashed bg-background",
            )}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 font-mono text-caption font-semibold text-muted-foreground">
                {COPY.gateCodes[gateId]}
              </span>
              <span className="min-w-0 break-words text-label font-medium">
                {ANALYSIS_GATE_TITLES[gateId]}
              </span>
            </span>
            <span className="text-caption text-muted-foreground">
              {COPY.gateStates[state]}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function EpicNextStrip({ nextGate }: { nextGate: AnalysisGateId | null }) {
  return (
    <section
      aria-label={COPY.nextStripLabel}
      data-epic-next-strip
      data-epic-next-gate={nextGate ?? "none"}
      className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/20 px-3 py-2"
    >
      <p className="min-w-0 flex-1 break-words text-caption text-muted-foreground">
        {nextGate
          ? COPY.nextHint(`${COPY.gateCodes[nextGate]} ${ANALYSIS_GATE_TITLES[nextGate]}`)
          : COPY.nextAllPassed}
      </p>
      {nextGate ? (
        <Button
          type="button"
          size="sm"
          variant="default"
          data-epic-next-action
          onClick={() => locateGateCard(nextGate)}
        >
          {COPY.locateGate(ANALYSIS_GATE_TITLES[nextGate])}
        </Button>
      ) : null}
    </section>
  );
}

export interface EpicOutputPanelProps {
  epic: RequirementSplitNode;
  nextGate: AnalysisGateId | null;
  childrenLoadState?: SplitChildrenLoadState;
  onSelect: (requirementId: string) => void;
  onOpenDoc: (docId: string, category: "PRD" | "UED") => void;
  onRequestArtifact: (node: RequirementSplitNode, kind: "prd" | "ued") => void;
  onOpenTrace: (requirementId: string) => void;
}

/** Feature / Story (L1) output of the selected Epic, beside the studio cards. */
export function EpicOutputPanel({
  epic,
  nextGate,
  childrenLoadState,
  onSelect,
  onOpenDoc,
  onRequestArtifact,
  onOpenTrace,
}: EpicOutputPanelProps) {
  const children = epic.children;
  return (
    <section
      aria-label={COPY.outputTitle}
      data-epic-output
      className="grid min-w-0 content-start gap-2 self-start rounded-xl border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-label font-semibold">{COPY.outputTitle}</h3>
        <Badge variant="outline" data-epic-output-count>
          {COPY.outputCount(children.length)}
        </Badge>
      </div>
      {children.length === 0 ? (
        <div data-epic-output-empty className="grid gap-2 rounded-lg border border-dashed p-3">
          <p className="break-words text-caption text-muted-foreground">
            {childrenLoadState === "loading"
              ? COPY.outputChildrenLoading
              : childrenLoadState === "error"
                ? COPY.outputChildrenError
                : COPY.outputEmpty}
          </p>
          {nextGate === "gate_2" ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-epic-output-locate-g2
              className="justify-self-start"
              onClick={() => locateGateCard("gate_2")}
            >
              {COPY.outputLocateG2}
            </Button>
          ) : null}
        </div>
      ) : (
        <ul className="grid min-w-0 gap-2">
          {children.map((child) => {
            const id = child.requirement.id;
            const isChildIssue = child.presentation.nodeKind === "child_issue";
            return (
              <li
                key={id}
                data-epic-output-node={id}
                data-epic-output-kind={child.presentation.nodeKind}
                className="grid min-w-0 gap-1.5 rounded-lg border bg-background px-2.5 py-2"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="shrink-0">
                    {isChildIssue
                      ? child.presentation.childKindLabel
                      : DOCS_COPY.splitTreeLevelLabels[child.level]}
                  </Badge>
                  <span className="font-mono text-caption text-muted-foreground">{id}</span>
                  <span className="min-w-0 break-words text-label font-medium leading-snug">
                    {child.requirement.title}
                  </span>
                </div>
                <NodeMeta node={child} />
                <SplitNodeActions
                  node={child}
                  onSelect={onSelect}
                  onOpenDoc={onOpenDoc}
                  onRequestArtifact={onRequestArtifact}
                  onOpenTrace={onOpenTrace}
                />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
