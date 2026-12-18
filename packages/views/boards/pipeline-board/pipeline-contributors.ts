// @vitest-environment node

import { NO_REQUESTER, type CollaborationIndex } from "../boards-model";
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

/** Task identifier (upper case) → owning member id, or null for nobody. */
export type IssueOwnerMap = ReadonlyMap<string, string | null>;

/**
 * Owners from the collaboration snapshot, keyed once by identifier. Only a
 * fallback: the snapshot covers recent work, so tasks from older commits are
 * resolved by the owner lookup instead. Reads the index's requesters, so an
 * agent-filed sub-issue counts for whoever asked for its parent, as on the
 * other boards.
 */
function snapshotOwners(index: CollaborationIndex | null): IssueOwnerMap {
  const owners = new Map<string, string | null>();
  if (!index) return owners;
  for (const issue of index.snapshot.issues) {
    const requester = index.requesterByIssue.get(issue.id);
    owners.set(issue.identifier.toUpperCase(), requester && requester !== NO_REQUESTER ? requester : null);
  }
  return owners;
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
  issueOwners = null,
  memberNames,
}: {
  commits: PipelineCommitRow[];
  merges: PipelineMergeRow[];
  collaborationIndex: CollaborationIndex | null;
  /** Owners resolved for the window's task identifiers; wins over the snapshot. */
  issueOwners?: IssueOwnerMap | null;
  memberNames: Map<string, string>;
}): ContributorRow[] {
  const fallback = snapshotOwners(collaborationIndex);
  const ownerOf = (taskId: string): string | null => {
    const key = taskId.toUpperCase();
    if (issueOwners?.has(key)) return issueOwners.get(key) ?? null;
    return fallback.get(key) ?? null;
  };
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
    const ownerId = ownerOf(commit.taskId);
    if (!ownerId) {
      unlinked.unlinkedCommits += 1;
      continue;
    }
    countTask(commit.taskId, ownerId);
    const row = rowFor(ownerId);
    if (commit.isAgent) row.agentCommits += 1;
    else row.selfCommits += 1;
  }

  for (const merge of merges) {
    if (!merge.taskId) {
      unlinked.unlinkedMerges += 1;
      continue;
    }
    const ownerId = ownerOf(merge.taskId);
    if (!ownerId) {
      unlinked.unlinkedMerges += 1;
      continue;
    }
    countTask(merge.taskId, ownerId);
    const row = rowFor(ownerId);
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
