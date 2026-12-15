"use client";

import type { IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { StepMarkKind, WorkflowStepMark } from "./task-relay-drawer-data";

const MARK_DOT: Record<StepMarkKind, string> = {
  done: "bg-muted-foreground border-muted-foreground",
  cur: "border-brand bg-brand shadow-[inset_0_0_0_3px_var(--surface)]",
  wait: "border-warning bg-warning",
  fail: "border-destructive bg-destructive",
  skip: "border-dashed border-border bg-transparent",
  visited: "border-muted-foreground bg-muted-foreground",
};

const MARK_LINE: Record<StepMarkKind, string> = {
  done: "bg-muted-foreground",
  cur: "bg-input",
  wait: "bg-input",
  fail: "bg-input",
  skip: "bg-input",
  visited: "bg-input",
};

function StepDot({ mark }: { mark: StepMarkKind }) {
  return (
    <span
      className={cn("block size-4 shrink-0 rounded-full border-2", MARK_DOT[mark])}
      aria-hidden
    />
  );
}

function stepResultLabel(
  t: ReturnType<typeof useBoardsT>["t"],
  mark: StepMarkKind,
  detail: string | null,
): string {
  if (detail) return detail;
  switch (mark) {
    case "done":
      return t(($) => $.task.drawer.step_done);
    case "fail":
      return t(($) => $.task.drawer.step_fail);
    case "wait":
      return t(($) => $.task.drawer.step_wait);
    case "cur":
      return t(($) => $.task.drawer.step_cur);
    case "skip":
      return t(($) => $.task.drawer.step_skip);
    case "visited":
      return t(($) => $.task.drawer.step_visited);
  }
}

export function TaskRelayStepProgress({
  workflow,
  marks,
  stepLabel,
  handlerLabel,
  failureDetail,
}: {
  workflow: IssueWorkflow;
  marks: WorkflowStepMark[];
  stepLabel: (step: IssueWorkflowStep) => string;
  handlerLabel: (step: IssueWorkflowStep) => string | null;
  failureDetail: string | null;
}) {
  const { t } = useBoardsT();
  const steps = workflow.steps.filter((s) => s.status_key !== "cancelled");
  const markByKey = new Map(marks.map((m) => [m.statusKey, m.mark]));

  return (
    <div className="space-y-2.5">
      <ol className="flex list-none gap-0 p-0" aria-hidden>
        {steps.map((step, i) => {
          const mark = markByKey.get(step.status_key) ?? "skip";
          const lineTone = i < steps.length - 1 ? marks[i]?.mark ?? mark : null;
          return (
            <li key={step.status_key} className="relative min-w-0 flex-1 first:[&::before]:left-[9px] last:[&::before]:right-[calc(100%-9px)]">
              {i < steps.length - 1 ? (
                <span
                  className={cn(
                    "absolute top-2 right-0 left-0 h-0.5",
                    lineTone ? MARK_LINE[lineTone] : "bg-input",
                  )}
                  aria-hidden
                />
              ) : null}
              <span className="relative left-px top-px block w-4">
                <StepDot mark={mark} />
              </span>
            </li>
          );
        })}
      </ol>
      <ul className="m-0 list-none space-y-0 p-0">
        {steps.map((step) => {
          const mark = markByKey.get(step.status_key) ?? "skip";
          const handler = handlerLabel(step);
          const result =
            mark === "fail" && failureDetail
              ? failureDetail
              : stepResultLabel(t, mark, null);
          return (
            <li
              key={step.status_key}
              className="grid min-h-[30px] grid-cols-[14px_minmax(0,1fr)_minmax(0,0.85fr)_minmax(0,1fr)] items-center gap-x-2.5 border-b border-border py-1 text-caption text-muted-foreground last:border-b-0"
            >
              <span className={cn("size-2 justify-self-center rounded-full", MARK_DOT[mark].split(" ")[0], mark === "skip" ? "border border-dashed border-input bg-transparent" : "")} aria-hidden />
              <span
                className={cn(
                  "truncate text-label font-semibold leading-[18px]",
                  mark === "skip" ? "font-medium text-muted-foreground" : "text-foreground",
                  mark === "fail" && "text-destructive",
                  mark === "wait" && "text-warning",
                  mark === "cur" && "text-brand",
                )}
              >
                {stepLabel(step)}
              </span>
              <span className="max-w-[7rem] truncate">{handler ?? "—"}</span>
              <span
                className={cn(
                  "max-w-[11rem] truncate text-end",
                  mark === "fail" && "font-semibold text-destructive",
                  mark === "wait" && "font-semibold text-warning",
                  mark === "cur" && "font-semibold text-brand",
                )}
              >
                {result}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}