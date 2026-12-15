// @vitest-environment node

import type { CollaborationIndex } from "../boards-model";
import { buildTaskRows, runFlowState } from "../boards-model";
import type { PipelineOpenRow } from "./pipeline-board-model";
import { columnIdForStatus } from "../task-board/columns";

export type OpenBlockCopy = {
  stageTitle: string;
  stallReason: string | null;
};

type LabelFns = {
  columnLabel: (status: string) => string;
  unlinkedRepo: string;
  taskNotInWindow: (taskKey: string) => string;
  stallFromProduct: (key: "review" | "human" | "failed" | "blocked" | "merge" | "default") => string;
};

function issueForTaskKey(
  index: CollaborationIndex | null,
  taskKey: string | null,
): { issueId: string; status: string } | null {
  if (!index || !taskKey) return null;
  const key = taskKey.toUpperCase();
  const hit = index.snapshot.issues.find((issue) => issue.identifier.toUpperCase() === key);
  return hit ? { issueId: hit.id, status: hit.status } : null;
}

function taskRowForIssue(index: CollaborationIndex, issueId: string) {
  return buildTaskRows(index).find((row) => row.id === issueId) ?? null;
}

function activeAgentId(index: CollaborationIndex, issueId: string): string | null {
  const runs = index.runsByIssue.get(issueId) ?? [];
  const active = runs.find((run) => runFlowState(run.status) === "running");
  return active?.agent_id ?? null;
}

function stallFromStanding(
  labels: LabelFns,
  standing: ReturnType<typeof buildTaskRows>[number]["standing"] | null,
  status: string,
): string {
  if (standing === "review") return labels.stallFromProduct("review");
  if (standing === "attention") return labels.stallFromProduct("human");
  if (standing === "running") return labels.stallFromProduct("default");
  if (standing === "queued") return labels.stallFromProduct("blocked");
  const col = columnIdForStatus(status);
  if (col === "merge") return labels.stallFromProduct("merge");
  return labels.stallFromProduct("default");
}

/** Primary = agent or workflow column label; secondary = stall reason (MR review / task state). */
export function openBlockCopy(
  row: PipelineOpenRow,
  index: CollaborationIndex | null,
  labels: LabelFns,
): OpenBlockCopy {
  if (!row.taskId) {
    return { stageTitle: labels.unlinkedRepo, stallReason: null };
  }
  const linked = issueForTaskKey(index, row.taskId);
  if (!linked || !index) {
    if (row.stuckLabel) {
      return { stageTitle: row.taskId, stallReason: row.stuckLabel };
    }
    return {
      stageTitle: labels.taskNotInWindow(row.taskId),
      stallReason: labels.stallFromProduct("default"),
    };
  }
  const taskRow = taskRowForIssue(index, linked.issueId);
  const column = labels.columnLabel(linked.status);
  const agentId = activeAgentId(index, linked.issueId);
  const stageTitle = agentId ? agentId : column;
  const derived = stallFromStanding(labels, taskRow?.standing ?? null, linked.status);
  const stallReason = row.stuckLabel ?? (agentId ? column : derived);
  return { stageTitle, stallReason };
}