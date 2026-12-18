// @vitest-environment node

import { describe, expect, it } from "vitest";
import { indexCollaboration, type CollaborationIndex } from "../boards-model";
import { aggregateMemberOutput, UNLINKED_CONTRIBUTOR_ID } from "./pipeline-contributors";
import type { PipelineCommitRow, PipelineMergeRow } from "./pipeline-board-model";

function indexWith(issues: Array<Record<string, unknown>>): CollaborationIndex {
  const rows = issues.map((issue, i) => ({
    id: `issue-${i}`,
    parent_issue_id: null,
    status_category: "in_progress",
    ...issue,
  }));
  return indexCollaboration({ issues: rows, runs: [] } as unknown as Parameters<typeof indexCollaboration>[0]);
}

function commit(overrides: Partial<PipelineCommitRow>): PipelineCommitRow {
  return {
    key: "sha",
    sha: "sha",
    shortSha: "sha",
    subject: "feat",
    author: "a",
    isAgent: false,
    additions: 1,
    deletions: 0,
    taskId: null,
    committedAt: "2026-12-18T00:00:00Z",
    ...overrides,
  };
}

function merge(overrides: Partial<PipelineMergeRow>): PipelineMergeRow {
  return {
    key: "1",
    number: 1,
    title: "feat",
    createdAt: null,
    mergedAt: "2026-12-18T00:00:00Z",
    author: "a",
    isAgent: false,
    additions: 1,
    deletions: 0,
    taskId: null,
    waitHours: null,
    ...overrides,
  };
}

describe("aggregateMemberOutput", () => {
  it("attributes agent and self output to the task owner and keeps unlinked separate", () => {
    const index = indexWith([
      { identifier: "VTX-1", creator_type: "member", creator_id: "u-ann", requester_id: "u-ann" },
      { identifier: "VTX-2", creator_type: "member", creator_id: "u-bob", requester_id: "u-bob" },
    ]);
    const rows = aggregateMemberOutput({
      commits: [
        commit({ key: "1", taskId: "VTX-1", isAgent: true }),
        commit({ key: "2", taskId: "VTX-1", isAgent: false }),
        commit({ key: "3", taskId: "VTX-2", isAgent: true }),
        commit({ key: "4", taskId: null, isAgent: true }),
      ],
      merges: [
        merge({ key: "1", taskId: "VTX-1", isAgent: true }),
        merge({ key: "2", taskId: "VTX-2", isAgent: false }),
        merge({ key: "3", taskId: null, isAgent: false }),
      ],
      collaborationIndex: index,
      memberNames: new Map([
        ["u-ann", "Ann"],
        ["u-bob", "Bob"],
      ]),
    });
    const ann = rows.find((row) => row.memberId === "u-ann")!;
    expect(ann.memberName).toBe("Ann");
    expect(ann.taskCount).toBe(1);
    expect(ann.agentCommits).toBe(1);
    expect(ann.selfCommits).toBe(1);
    expect(ann.agentMerges).toBe(1);
    const bob = rows.find((row) => row.memberId === "u-bob")!;
    expect(bob.agentCommits).toBe(1);
    expect(bob.selfMerges).toBe(1);
    const unlinked = rows.find((row) => row.memberId === UNLINKED_CONTRIBUTOR_ID)!;
    expect(unlinked.unlinkedCommits).toBe(1);
    expect(unlinked.unlinkedMerges).toBe(1);
    expect(rows[rows.length - 1]?.memberId).toBe(UNLINKED_CONTRIBUTOR_ID);
  });

  it("falls back to the requester when the creator is an agent", () => {
    const index = indexWith([
      { identifier: "VTX-9", creator_type: "agent", creator_id: "agent-1", requester_id: "u-ann" },
    ]);
    const rows = aggregateMemberOutput({
      commits: [commit({ taskId: "VTX-9", isAgent: true })],
      merges: [],
      collaborationIndex: index,
      memberNames: new Map([["u-ann", "Ann"]]),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.memberId).toBe("u-ann");
    expect(rows[0]?.agentCommits).toBe(1);
  });

  it("credits an agent-filed sub-issue to its parent's requester", () => {
    const index = indexWith([
      { id: "parent", identifier: "VTX-10", creator_type: "member", creator_id: "u-ann", requester_id: null },
      {
        id: "child",
        parent_issue_id: "parent",
        identifier: "VTX-11",
        creator_type: "agent",
        creator_id: "agent-1",
        requester_id: null,
      },
    ]);
    const rows = aggregateMemberOutput({
      commits: [commit({ taskId: "VTX-11", isAgent: true })],
      merges: [],
      collaborationIndex: index,
      memberNames: new Map([["u-ann", "Ann"]]),
    });
    expect(rows.map((row) => row.memberId)).toEqual(["u-ann"]);
    expect(rows[0]?.agentCommits).toBe(1);
  });

  it("counts tasks outside the collaboration window as unlinked", () => {
    const rows = aggregateMemberOutput({
      commits: [commit({ taskId: "VTX-404", isAgent: true })],
      merges: [],
      collaborationIndex: indexWith([]),
      memberNames: new Map(),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.memberId).toBe(UNLINKED_CONTRIBUTOR_ID);
  });

  it("attributes tasks outside the snapshot through the resolved owners", () => {
    const rows = aggregateMemberOutput({
      commits: [
        commit({ key: "1", taskId: "vtx-120", isAgent: true }),
        commit({ key: "2", taskId: "VTX-121", isAgent: false }),
        commit({ key: "3", taskId: "VTX-9", isAgent: false }),
      ],
      merges: [merge({ key: "1", taskId: "VTX-120", isAgent: true })],
      collaborationIndex: indexWith([
        { identifier: "VTX-9", creator_type: "member", creator_id: "u-bob", requester_id: null },
      ]),
      // VTX-121 resolved to nobody; VTX-9 is only in the snapshot.
      issueOwners: new Map([
        ["VTX-120", "u-ann"],
        ["VTX-121", null],
      ]),
      memberNames: new Map([
        ["u-ann", "Ann"],
        ["u-bob", "Bob"],
      ]),
    });
    const ann = rows.find((row) => row.memberId === "u-ann")!;
    expect(ann.agentCommits).toBe(1);
    expect(ann.agentMerges).toBe(1);
    expect(ann.taskCount).toBe(1);
    expect(rows.find((row) => row.memberId === "u-bob")?.selfCommits).toBe(1);
    expect(rows.find((row) => row.memberId === UNLINKED_CONTRIBUTOR_ID)?.unlinkedCommits).toBe(1);
  });

  it("prefers the resolved owner over the snapshot", () => {
    const rows = aggregateMemberOutput({
      commits: [commit({ taskId: "VTX-5" })],
      merges: [],
      collaborationIndex: indexWith([
        { identifier: "VTX-5", creator_type: "member", creator_id: "u-bob", requester_id: null },
      ]),
      issueOwners: new Map([["VTX-5", "u-ann"]]),
      memberNames: new Map(),
    });
    expect(rows.map((row) => row.memberId)).toEqual(["u-ann"]);
  });
});
