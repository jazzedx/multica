// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  averageWaitHours,
  computeWaitHours,
  countUnlinkedMerges,
  countAgentMerges,
  pipelinePage,
  extractTaskId,
  mapMergeRow,
  pickPipelineRepos,
  resolveTaskId,
} from "./pipeline-board-model";

describe("pickPipelineRepos", () => {
  it("prefers aggregate repo and finds tool repo", () => {
    const repos = [
      { id: "1", name: "multica", provider: "gitea", status: "ready" as const },
      { id: "2", name: "ps-vertex-solution", provider: "gitea", status: "ready" as const },
    ];
    const picked = pickPipelineRepos(repos);
    expect(picked.primary?.id).toBe("2");
    expect(picked.tool?.id).toBe("1");
  });
});

describe("extractTaskId", () => {
  it("matches only the workspace prefix", () => {
    expect(extractTaskId("VTX-17 deploy", "VTX")).toBe("VTX-17");
    expect(extractTaskId("vert-33019 chore", "VERT")).toBe("VERT-33019");
    expect(extractTaskId("VTX-12 fix", "OPS")).toBeNull();
    expect(extractTaskId("no task here", "VTX")).toBeNull();
  });

  it("links nothing until the workspace prefix is known", () => {
    expect(extractTaskId("VTX-17 deploy")).toBeNull();
    expect(extractTaskId("VERT-33019 chore", null)).toBeNull();
  });
});

describe("countUnlinkedMerges", () => {
  it("counts merges without task id in title", () => {
    const rows = [
      { taskId: "VTX-1" },
      { taskId: null },
      { taskId: null },
    ] as const;
    expect(countUnlinkedMerges([...rows] as never)).toBe(2);
  });
});

describe("computeWaitHours", () => {
  it("measures hours between created and merged", () => {
    expect(
      computeWaitHours("2026-12-01T00:00:00Z", "2026-12-01T06:30:00Z"),
    ).toBeCloseTo(6.5);
  });
});

describe("mapMergeRow", () => {
  it("reads task id from branch when title has none", () => {
    const row = mapMergeRow({
      number: 1,
      title: "deploy config",
      pr_created_at: "2026-12-01T00:00:00Z",
      merged_at: "2026-12-01T01:00:00Z",
      branch: "agent/VTX-9-fix",
      author: "bot",
      attribution: "agent",
      additions: 1,
      deletions: 0,
    }, "VTX");
    expect(row.taskId).toBe("VTX-9");
    expect(row.waitHours).toBe(1);
  });
});

describe("averageWaitHours", () => {
  it("ignores rows without wait", () => {
    const avg = averageWaitHours([
      { waitHours: 2 } as never,
      { waitHours: null } as never,
      { waitHours: 4 } as never,
    ]);
    expect(avg).toBe(3);
  });
});

describe("resolveTaskId", () => {
  it("falls back to branch", () => {
    expect(resolveTaskId({ title: "fix", branch: "feature/VERT-1" }, "VERT")).toBe("VERT-1");
  });
});
describe("pipeline totals and pagination", () => {
  it("averages all 25 merges before slicing and filters by the active issue prefix", () => {
    const rows = Array.from({ length: 25 }, (_, index) => mapMergeRow({
      number: index + 1, title: index ? "BOAR-2 import" : "VERT-1 outside",
      pr_created_at: "2026-01-01T00:00:00Z",
      merged_at: index < 20 ? "2026-01-01T01:00:00Z" : "2026-01-01T21:00:00Z",
      author: "tester", attribution: index < 20 ? "agent" : "unattributed",
      additions: null, deletions: null,
    }, "BOAR"));
    for (const size of [10, 20, 50]) {
      for (const page of [1, 2, 3]) {
        const view = pipelinePage(rows, page, size);
        expect(view.rows).toHaveLength(Math.min(size, 25 - (view.page - 1) * size));
        expect(averageWaitHours(rows)).toEqual(5);
        expect(countAgentMerges(rows)).toBe(20);
        expect(countUnlinkedMerges(rows)).toBe(1);
      }
    }
    expect(pipelinePage(rows, 2, 20).rows[0]?.number).toEqual(21);
    expect(pipelinePage(rows, 9, 20).page).toEqual(2);
    expect(pipelinePage([], 2, 20)).toEqual({ rows: [], page: 1, hasMore: false });
    expect(extractTaskId("EXT-2 fix boar-7", "BOAR")).toBe("BOAR-7");
  });
  it("does not count unknown timestamps as years in review", () => {
    expect(computeWaitHours("0001-01-01T00:00:00Z", "2026-01-01T00:00:00Z")).toBeNull();
  });
});

describe("commit rows", () => {
  it("maps commit rows, detects task ids and computes the agent commit ratio", async () => {
    const { commitRowsFromActivity, agentCommitRatio } = await import("./pipeline-board-model");
    const rows = commitRowsFromActivity(
      {
        summary: {
          commits: 3,
          merges: 0,
          commit_additions: 1,
          commit_deletions: 0,
          merge_additions: 0,
          merge_deletions: 0,
        },
        contributors: [],
        commits: [
          {
            sha: "abcdef1234567890",
            subject: "feat: VTX-160 pipeline",
            author: "bot",
            committed_at: "2026-12-18T01:00:00Z",
            additions: 10,
            deletions: 2,
            attribution: "agent",
            agent_name: "流水线开发智能体",
          },
          {
            sha: "1234567abcdef",
            subject: "chore: no task",
            author: "ann",
            committed_at: "2026-12-18T02:00:00Z",
            additions: 1,
            deletions: 0,
            attribution: "unattributed",
          },
        ],
        merges: [],
        buckets: [],
        page: 1,
        per_page: 100,
        has_more: false,
        has_more_merges: false,
        open_merges: [],
        partial: false,
      },
      { id: "r1", name: "multica", provider: "gitea", status: "ready" },
      "VTX",
    );
    expect(rows[0]?.key).toBe("r1-1234567abcdef");
    expect(rows[1]?.shortSha).toBe("abcdef1");
    expect(rows[1]?.taskId).toBe("VTX-160");
    expect(rows[1]?.isAgent).toBe(true);
    expect(rows[1]?.repositoryName).toBe("multica");
    const ratio = agentCommitRatio(rows);
    expect(ratio).toEqual({ agent: 1, total: 2, pct: 50 });
    expect(agentCommitRatio([])).toEqual({ agent: 0, total: 0, pct: null });
  });
});
