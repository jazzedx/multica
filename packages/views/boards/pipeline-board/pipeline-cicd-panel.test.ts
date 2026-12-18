// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { BuildDeployment } from "@multica/core/resources";
import { activeBuild } from "./pipeline-cicd-panel";

const NOW = Date.parse("2026-12-18T12:00:00Z");

function build(id: string, status: BuildDeployment["status"], startedAt: string): BuildDeployment {
  return {
    id,
    workspace_id: "ws",
    repository_id: null,
    version: id,
    year_offset: 0,
    month: 12,
    seq: 1,
    commit_sha: null,
    commit_subject: null,
    branch: null,
    status,
    started_at: startedAt,
    finished_at: null,
    deployed_at: null,
    image: null,
    environment: null,
    triggered_by: null,
    created_at: null,
  } as BuildDeployment;
}

describe("activeBuild", () => {
  it("shows the newest build while it runs", () => {
    const running = build("b2", "building", "2026-12-18T11:50:00Z");
    expect(activeBuild([running, build("b1", "succeeded", "2026-12-18T10:00:00Z")], NOW)).toBe(running);
  });

  it("ignores an older build left building behind a newer one", () => {
    const records = [
      build("b2", "succeeded", "2026-12-18T11:00:00Z"),
      build("b1", "building", "2026-12-18T10:00:00Z"),
    ];
    expect(activeBuild(records, NOW)).toBeNull();
  });

  it("ignores a newest build that has been building past the threshold", () => {
    expect(activeBuild([build("b1", "building", "2026-12-18T09:00:00Z")], NOW)).toBeNull();
  });

  it("returns null for no records", () => {
    expect(activeBuild([], NOW)).toBeNull();
  });
});
