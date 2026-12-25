// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { BuildDeployment } from "@multica/core/resources";
import {
  activeBuild,
  busCommitCount,
  busCommitLines,
  busPassengers,
  carriedByRow,
  liveBuild,
  queuedCount,
} from "./pipeline-cicd-panel";

const NOW = Date.parse("2026-12-18T12:00:00Z");

function build(overrides: Partial<BuildDeployment> & { id: string; status: BuildDeployment["status"] }): BuildDeployment {
  return {
    workspace_id: "ws",
    repository_id: null,
    version: overrides.id,
    year_offset: 0,
    month: 12,
    seq: 1,
    commit_sha: null,
    commit_subject: null,
    commit_author: null,
    branch: null,
    started_at: "2026-12-18T11:00:00Z",
    finished_at: null,
    deployed_at: null,
    image: null,
    environment: null,
    triggered_by: null,
    superseded_by: null,
    is_express: false,
    express_downgraded: false,
    queued_at: null,
    batch_head_sha: null,
    batch_commit_count: 0,
    created_at: null,
    ...overrides,
  } as BuildDeployment;
}

describe("activeBuild", () => {
  it("shows the newest build while it runs", () => {
    const running = build({ id: "b2", status: "building", started_at: "2026-12-18T11:50:00Z" });
    expect(
      activeBuild([running, build({ id: "b1", status: "succeeded", started_at: "2026-12-18T10:00:00Z" })], NOW),
    ).toBe(running);
  });

  it("ignores an older build left building behind a newer one", () => {
    const records = [
      build({ id: "b2", status: "succeeded", started_at: "2026-12-18T11:00:00Z" }),
      build({ id: "b1", status: "building", started_at: "2026-12-18T10:00:00Z" }),
    ];
    expect(activeBuild(records, NOW)).toBeNull();
  });

  it("ignores a newest build that has been building past the threshold", () => {
    expect(activeBuild([build({ id: "b1", status: "building", started_at: "2026-12-18T09:00:00Z" })], NOW)).toBeNull();
  });

  it("sees the running build behind deploys that queued or merged after it", () => {
    const running = build({ id: "b1", status: "building", started_at: "2026-12-18T11:30:00Z" });
    const done = build({ id: "b0", status: "succeeded", started_at: "2026-12-18T10:00:00Z" });
    const queued = build({ id: "b3", status: "queued", started_at: "2026-12-18T11:50:00Z" });
    const merged = build({ id: "b2", status: "superseded", started_at: "2026-12-18T11:40:00Z" });
    expect(activeBuild([queued, running, done], NOW)).toBe(running);
    expect(activeBuild([queued, merged, running, done], NOW)).toBe(running);
  });

  it("sees the running build behind a deploy that stopped while queued", () => {
    const running = build({
      id: "b1",
      status: "building",
      started_at: "2026-12-18T11:30:00Z",
      queued_at: "2026-12-18T11:20:00Z",
      batch_head_sha: "aaaa",
    });
    const stopped = build({
      id: "b2",
      status: "failed",
      started_at: "2026-12-18T11:40:00Z",
      queued_at: "2026-12-18T11:40:00Z",
      finished_at: "2026-12-18T11:45:00Z",
      batch_head_sha: "",
    });
    expect(activeBuild([stopped, running], NOW)).toBe(running);
    // One that failed after its build started is the newest build.
    expect(activeBuild([{ ...stopped, batch_head_sha: "bbbb" }, running], NOW)).toBeNull();
    expect(activeBuild([{ ...stopped, started_at: "2026-12-18T11:41:00Z" }, running], NOW)).toBeNull();
  });

  it("keeps ignoring a finished or stale build behind a queued deploy", () => {
    const queued = build({ id: "b3", status: "queued", started_at: "2026-12-18T11:50:00Z" });
    const done = build({ id: "b2", status: "succeeded", started_at: "2026-12-18T10:30:00Z" });
    const left = build({ id: "b1", status: "building", started_at: "2026-12-18T09:00:00Z" });
    expect(activeBuild([queued, done], NOW)).toBeNull();
    expect(activeBuild([queued, done, left], NOW)).toBeNull();
    expect(activeBuild([queued, left], NOW)).toBeNull();
  });

  it("returns null for no records", () => {
    expect(activeBuild([], NOW)).toBeNull();
  });
});

describe("liveBuild", () => {
  const listed = build({ id: "b2", status: "succeeded" });
  const deployed = build({ id: "b1", status: "succeeded", deployed_at: "2026-12-18T10:10:00Z" });

  it("uses the reported build even when no listed row went live", () => {
    expect(liveBuild([build({ id: "b9", status: "superseded" })], deployed)).toBe(deployed);
  });

  it("falls back to the listed rows when the backend reports none", () => {
    expect(liveBuild([listed, deployed], null)).toBe(deployed);
    expect(liveBuild([listed], undefined)).toBe(listed);
    expect(liveBuild([build({ id: "b9", status: "building" })], null)).toBeNull();
  });
});

describe("queuedCount", () => {
  it("counts the deploys waiting for the release lock", () => {
    const records = [
      build({ id: "b3", status: "queued", started_at: "2026-12-18T11:30:00Z" }),
      build({ id: "b2", status: "queued", started_at: "2026-12-18T11:20:00Z" }),
      build({ id: "b1", status: "building", started_at: "2026-12-18T11:10:00Z" }),
      build({ id: "b0", status: "superseded", started_at: "2026-12-18T11:00:00Z" }),
    ];
    expect(queuedCount(records)).toBe(2);
  });
});

describe("busPassengers and busCommitCount", () => {
  const bus = build({
    id: "bus",
    status: "succeeded",
    version: "v0.12.35",
    batch_commit_count: 4,
    commit_sha: "aaaa",
  });
  const passenger = build({ id: "p1", status: "superseded", superseded_by: "bus", commit_sha: "bbbb" });
  const other = build({ id: "p2", status: "superseded", superseded_by: "elsewhere" });

  it("lists the records a build carried", () => {
    expect(busPassengers([other, passenger, bus], bus)).toEqual([passenger]);
  });

  it("prefers the reported batch count over the passenger list", () => {
    expect(busCommitCount(bus, [passenger])).toBe(4);
  });

  it("falls back to the passengers plus the bus's own commit", () => {
    const quiet = build({ id: "bus", status: "succeeded", batch_commit_count: 0 });
    expect(busCommitCount(quiet, [passenger])).toBe(2);
  });

  it("shows no +N for a build that carried nothing", () => {
    expect(busCommitCount(build({ id: "bus", status: "succeeded" }), [])).toBe(0);
  });
});

describe("busCommitLines", () => {
  it("prefers the commit list the deploy reported over the passengers", () => {
    const bus = build({
      id: "bus",
      status: "succeeded",
      batch_commits: [
        { sha: "aaabbb111111111111111111111111111111111", author: "Ada", subject: "fix one" },
        { sha: "cccddd222222222222222222222222222222222", author: "Lin", subject: "fix two" },
      ],
    });
    const passenger = build({ id: "p1", status: "superseded", superseded_by: "bus", commit_sha: "bbbb" });
    expect(busCommitLines(bus, [passenger])).toEqual([
      "aaabbb1 fix one（Ada）",
      "cccddd2 fix two（Lin）",
    ]);
  });

  it("falls back to the passengers linked to the build", () => {
    const bus = build({ id: "bus", status: "succeeded", batch_commit_count: 2 });
    const passenger = build({
      id: "p1",
      status: "superseded",
      superseded_by: "bus",
      commit_sha: "bbbb111",
      commit_subject: "fix the outage",
      commit_author: "Ada",
    });
    expect(busCommitLines(bus, [passenger])).toEqual(["bbbb111 fix the outage（Ada）"]);
  });
});

describe("carriedByRow", () => {
  it("resolves the build that carried a superseded row live", () => {
    const bus = build({ id: "bus", status: "succeeded", version: "v0.12.35" });
    const merged = build({ id: "p1", status: "superseded", superseded_by: "bus" });
    expect(carriedByRow([bus, merged], merged)).toBe(bus);
  });

  it("returns null when the carrying build is not on the board", () => {
    const merged = build({ id: "p1", status: "superseded", superseded_by: "gone" });
    expect(carriedByRow([merged], merged)).toBeNull();
  });
});
