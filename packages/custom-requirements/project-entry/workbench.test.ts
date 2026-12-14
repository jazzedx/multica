import { describe, expect, it } from "vitest";
import type { Issue, IssueWorkflow, Project } from "@multica/core/types";
import { pipelineRootMarker } from "./model";
import { boundProject, stationWorkflow, workbenchIssue } from "./workbench-model";

const WORKFLOW_ID = "workflow-station";
const PROJECT_ID = "project-station";

function workflow(overrides: Partial<IssueWorkflow> = {}): IssueWorkflow {
  return {
    id: WORKFLOW_ID,
    steps: [{ status_key: "station_1", handler: { type: "agent" }, instructions: "" }],
    ...overrides,
  } as IssueWorkflow;
}

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: PROJECT_ID,
    title: "人机协作研发流水线",
    workflow_id: WORKFLOW_ID,
    archived_at: null,
    ...overrides,
  } as Project;
}

function issue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "issue-1",
    project_id: PROJECT_ID,
    description: null,
    ...overrides,
  } as Issue;
}

describe("stationWorkflow", () => {
  it("finds the workflow that contains the first station", () => {
    const target = workflow({ id: "target", name: "人机协作研发流水线" });
    const other = workflow({ id: "other", steps: [{ status_key: "todo", handler: { type: "none" }, instructions: "" }] });
    expect(stationWorkflow([other, target])).toBe(target);
  });

  it("returns null when no workflow has a station column", () => {
    expect(stationWorkflow([])).toBeNull();
    expect(stationWorkflow([workflow({ steps: [] })])).toBeNull();
  });
});

describe("boundProject", () => {
  it("finds the active project bound to the station workflow", () => {
    const target = project({ id: "target" });
    expect(boundProject([project({ id: "other", workflow_id: null }), target], workflow())).toBe(
      target,
    );
  });

  it("skips an archived project so the entry never resolves to a closed pipeline", () => {
    expect(
      boundProject([project({ id: "archived", archived_at: "2026-01-01T00:00:00Z" })], workflow()),
    ).toBeNull();
  });

  it("returns null without a workflow", () => {
    expect(boundProject([project()], null)).toBeNull();
  });
});

describe("workbenchIssue", () => {
  it("opens the marked root issue even when it is not listed first", () => {
    const other = issue({ id: "other" });
    const root = issue({
      id: "root",
      description: pipelineRootMarker(PROJECT_ID),
    });
    expect(workbenchIssue([other, root], PROJECT_ID)?.id).toBe("root");
  });

  it("ignores a root marker that belongs to another project", () => {
    const root = issue({ id: "foreign", description: pipelineRootMarker("other-project") });
    expect(workbenchIssue([root], PROJECT_ID)?.id).toBe("foreign");
  });

  it("falls back to the first listed issue for a project with no root yet", () => {
    expect(workbenchIssue([issue({ id: "first" }), issue({ id: "second" })], PROJECT_ID)?.id).toBe(
      "first",
    );
  });

  it("returns null for an empty project", () => {
    expect(workbenchIssue([], PROJECT_ID)).toBeNull();
  });
});
