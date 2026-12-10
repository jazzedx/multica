// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  averageWaitHours,
  computeWaitHours,
  countUnlinkedMerges,
  extractTaskId,
  mapMergeRow,
  pickPipelineRepos,
  resolveTaskId,
  sortBuckets,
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
  it("matches vtx and vert prefixes", () => {
    expect(extractTaskId("VTX-17 deploy")).toBe("VTX-17");
    expect(extractTaskId("VERT-33019 chore")).toBe("VERT-33019");
    expect(extractTaskId("no task here")).toBeNull();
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

describe("sortBuckets", () => {
  it("orders by calendar date ascending", () => {
    const sorted = sortBuckets([
      { date: "2026-12-04", commits: 1, merges: 0 },
      { date: "2026-12-02", commits: 2, merges: 1 },
    ]);
    expect(sorted.map((b) => b.date)).toEqual(["2026-12-02", "2026-12-04"]);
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
    });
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
    expect(resolveTaskId({ title: "fix", branch: "feature/VERT-1" })).toBe("VERT-1");
  });
});