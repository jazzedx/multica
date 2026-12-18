// @vitest-environment node

import type { CollaborationIndex } from "../boards-model";
import type { PipelineCommitRow, PipelineMergeRow } from "./pipeline-board-model";

export const UNLINKED_CONTRIBUTOR_ID = "__unlinked__";

export type ContributorRow = {
  memberId: string;
  memberName: string;
  taskCount: number;
  agentCommits: number;
  agentMerges: number;
  selfCommits: number;
  selfMerges: number;
  unlinkedCommits: number;
  unlinkedMerges: number;
};

type IssueOwner = { ownerId: string | null };

function issueOwner(index: CollaborationIndex, taskId: string): IssueOwner | null {
  const key = taskId.toUpperCase();
  const issue = index.snapshot.issues.find(
    (row) => row.identifier.toUpperCase() === key,
  );
  if (!issue) return null;
  const ownerId =
    issue.requester_id ??
    (issue.creator_type === "member" && issue.creator_id ? issue.creator_id : null);
  return { ownerId };
}

/**
 * 人驱动智能体口径：以提交 / 合入上识别到的任务号 → 任务 → 任务创建人（无则请求人）
 * 归属到成员；任务指派给智能体时，智能体的提交 / 合入同时计入该成员驱动的产出。
 * 识别不到任务号的计入「未关联」，不强行分摊。
 */
export function aggregateMemberOutput({
  commits,
  merges,
  collaborationIndex,
  memberNames,
}: {
  commits: PipelineCommitRow[];
  merges: PipelineMergeRow[];
  collaborationIndex: CollaborationIndex | null;
  memberNames: Map<string, string>;
}): ContributorRow[] {
  const byMember = new Map<string, ContributorRow>();
  const unlinked: ContributorRow = {
    memberId: UNLINKED_CONTRIBUTOR_ID,
    memberName: "",
    taskCount: 0,
    agentCommits: 0,
    agentMerges: 0,
    selfCommits: 0,
    selfMerges: 0,
    unlinkedCommits: 0,
    unlinkedMerges: 0,
  };
  const rowFor = (memberId: string): ContributorRow => {
    let row = byMember.get(memberId);
    if (!row) {
      row = {
        memberId,
        memberName: memberNames.get(memberId) ?? memberId,
        taskCount: 0,
        agentCommits: 0,
        agentMerges: 0,
        selfCommits: 0,
        selfMerges: 0,
        unlinkedCommits: 0,
        unlinkedMerges: 0,
      };
      byMember.set(memberId, row);
    }
    return row;
  };

  const tasksByOwner = new Map<string, Set<string>>();
  const countTask = (taskId: string, ownerId: string) => {
    const set = tasksByOwner.get(ownerId) ?? new Set<string>();
    set.add(taskId.toUpperCase());
    tasksByOwner.set(ownerId, set);
  };

  for (const commit of commits) {
    if (!commit.taskId) {
      unlinked.unlinkedCommits += 1;
      continue;
    }
    const owner = collaborationIndex ? issueOwner(collaborationIndex, commit.taskId) : null;
    if (!owner?.ownerId) {
      unlinked.unlinkedCommits += 1;
      continue;
    }
    countTask(commit.taskId, owner.ownerId);
    const row = rowFor(owner.ownerId);
    if (commit.isAgent) row.agentCommits += 1;
    else row.selfCommits += 1;
  }

  for (const merge of merges) {
    if (!merge.taskId) {
      unlinked.unlinkedMerges += 1;
      continue;
    }
    const owner = collaborationIndex ? issueOwner(collaborationIndex, merge.taskId) : null;
    if (!owner?.ownerId) {
      unlinked.unlinkedMerges += 1;
      continue;
    }
    countTask(merge.taskId, owner.ownerId);
    const row = rowFor(owner.ownerId);
    if (merge.isAgent) row.agentMerges += 1;
    else row.selfMerges += 1;
  }

  for (const [ownerId, tasks] of tasksByOwner) {
    rowFor(ownerId).taskCount = tasks.size;
  }

  const rows = [...byMember.values()].sort((a, b) => {
    const aTotal = a.agentCommits + a.agentMerges + a.selfCommits + a.selfMerges;
    const bTotal = b.agentCommits + b.agentMerges + b.selfCommits + b.selfMerges;
    return bTotal - aTotal || a.memberName.localeCompare(b.memberName);
  });
  if (unlinked.unlinkedCommits > 0 || unlinked.unlinkedMerges > 0) {
    rows.push(unlinked);
  }
  return rows;
}
