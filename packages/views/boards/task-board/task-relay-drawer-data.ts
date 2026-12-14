// @vitest-environment node

import type { CollaborationRun } from "@multica/core/collaboration";
import type { IssueWorkflow } from "@multica/core/types";
import type { TaskRow, TaskStanding } from "../boards-model";
import { runFlowState } from "../boards-model";
import type { DurationSegments } from "./task-stats-data";

export type StepMarkKind = "done" | "cur" | "wait" | "fail" | "todo" | "skip";

export type WorkflowStepMark = {
  statusKey: string;
  mark: StepMarkKind;
};

/** Workflow columns shown in the drawer (hide terminal cancelled). */
export function drawerWorkflowSteps(workflow: IssueWorkflow): IssueWorkflow["steps"] {
  return workflow.steps.filter((s) => s.status_key !== "cancelled");
}

export function buildWorkflowStepMarks(
  workflow: IssueWorkflow,
  issueStatus: string,
  statusCategory: string,
  standing: TaskStanding,
): WorkflowStepMark[] {
  const steps = drawerWorkflowSteps(workflow);
  if (steps.length === 0) return [];

  if (statusCategory === "done" || issueStatus === "done" || standing === "done") {
    return steps.map((s) => ({ statusKey: s.status_key, mark: "done" as const }));
  }

  let currentIdx = steps.findIndex((s) => s.status_key === issueStatus);
  if (currentIdx < 0) {
    if (issueStatus === "backlog" || statusCategory === "unstarted" || issueStatus === "todo") {
      currentIdx = steps.findIndex((s) => s.status_key === issueStatus);
      if (currentIdx < 0) currentIdx = 0;
    } else {
      currentIdx = 0;
    }
  }

  const failedHere = standing === "attention";
  const waitHere = standing === "review" || statusCategory === "in_review";

  return steps.map((step, i) => {
    if (i < currentIdx) {
      const skipped =
        step.handler.type === "none" &&
        steps.slice(i + 1, currentIdx + 1).every((s) => s.status_key !== step.status_key);
      return { statusKey: step.status_key, mark: skipped ? "skip" : "done" };
    }
    if (i > currentIdx) return { statusKey: step.status_key, mark: "todo" };
    if (failedHere) return { statusKey: step.status_key, mark: "fail" };
    if (waitHere) return { statusKey: step.status_key, mark: "wait" };
    if (standing === "running" || standing === "queued") {
      return { statusKey: step.status_key, mark: "cur" };
    }
    return { statusKey: step.status_key, mark: "cur" };
  });
}

export function stepProgressSummary(
  marks: WorkflowStepMark[],
  failed: boolean,
): { total: number; done: number; failedIndex: number | null } {
  const done = marks.filter((m) => m.mark === "done").length;
  const failIdx = failed ? marks.findIndex((m) => m.mark === "fail") : -1;
  return {
    total: marks.length,
    done,
    failedIndex: failIdx >= 0 ? failIdx + 1 : null,
  };
}

export function workPercent(segments: DurationSegments): number {
  const total = segments.agentMs + segments.humanMs + segments.runtimeMs + segments.queueMs;
  if (total <= 0) return 0;
  return Math.round((segments.agentMs / total) * 100);
}

export type RunGapNote = {
  index: number;
  labelKey: "queue" | "runtime" | "human" | "failed";
  ms: number;
};

export function buildRunGapNotes(
  row: TaskRow,
  standing: TaskStanding,
  nowIso: string,
): RunGapNote[] {
  const notes: RunGapNote[] = [];
  const runs = row.runs;
  for (let i = 0; i < runs.length - 1; i += 1) {
    const left = runs[i]!;
    const right = runs[i + 1]!;
    const end = left.completed_at ?? left.started_at ?? left.created_at;
    const start = right.created_at;
    const ms = new Date(start).getTime() - new Date(end).getTime();
    if (!Number.isFinite(ms) || ms <= 60_000) continue;
    const waitedRun = right.started_at
      ? new Date(right.started_at).getTime() - new Date(right.created_at).getTime()
      : ms;
    notes.push({
      index: notes.length + 1,
      labelKey: waitedRun > ms * 0.6 ? "runtime" : "queue",
      ms,
    });
  }
  if (standing === "review" && row.lastActivity) {
    const ms = new Date(nowIso).getTime() - new Date(row.lastActivity).getTime();
    if (Number.isFinite(ms) && ms > 0) {
      notes.push({ index: notes.length + 1, labelKey: "human", ms });
    }
  }
  if (standing === "attention" && row.lastActivity) {
    const ms = new Date(nowIso).getTime() - new Date(row.lastActivity).getTime();
    if (Number.isFinite(ms) && ms > 0) {
      notes.push({ index: notes.length + 1, labelKey: "failed", ms });
    }
  }
  return notes;
}

export function latestFailedRun(runs: CollaborationRun[]): CollaborationRun | null {
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const run = runs[i]!;
    if (runFlowState(run.status) === "failed") return run;
  }
  return null;
}

export function humanRunCount(runs: CollaborationRun[]): number {
  return runs.filter((r) => r.trigger_author_type === "user" || r.accountable_user_id).length;
}