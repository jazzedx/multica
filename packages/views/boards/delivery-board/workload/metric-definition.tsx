"use client";

import { useId, type ReactElement, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { useBoardsT } from "../../i18n";

/**
 * Every figure the workload half of the board puts in a headline card or a
 * roster column. Each has a written definition: what one unit is, which date
 * places it in the period, whose row it lands on and what is left out.
 */
export const DEFINED_METRICS = [
  "member",
  "people",
  "issues_created",
  "issues_completed",
  "issues_done",
  "priorityScore",
  "priorityScoreCompleted",
  "completion",
  "comments",
  "runs",
  "tokens",
  "estimatedCostUsd",
  "code",
  "commits",
  "code_merges",
  "codeLines",
  "codeRepos",
] as const;

export type DefinedMetric = (typeof DEFINED_METRICS)[number];

export function useMetricDefinition(metric: DefinedMetric): string {
  const { t } = useBoardsT();
  return t(($) => $.delivery.workload.definitions[metric]);
}

/**
 * Attaches a metric's definition to the element that shows it. `render` must
 * be focusable: the tooltip opens on hover and on keyboard focus, and the same
 * text is the element's accessible description, so it does not depend on the
 * tooltip being open.
 */
export function MetricDefinition({
  metric,
  detail,
  render,
  children,
}: {
  metric: DefinedMetric;
  /** An extra line about the current figures, such as repository coverage. */
  detail?: string;
  render: ReactElement;
  children: ReactNode;
}) {
  const id = useId();
  const definition = useMetricDefinition(metric);
  return (
    <>
      <Tooltip>
        <TooltipTrigger render={render} aria-describedby={id}>
          {children}
        </TooltipTrigger>
        <TooltipContent className="flex-col items-start">
          <span>{definition}</span>
          {detail ? <span>{detail}</span> : null}
        </TooltipContent>
      </Tooltip>
      <span id={id} hidden>
        {[definition, detail].filter(Boolean).join(" ")}
      </span>
    </>
  );
}
