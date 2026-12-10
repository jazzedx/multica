import { describe, expect, it } from "vitest";
import type { Label } from "@multica/core/types";
import {
  collabPath,
  findPipelineRootIssue,
  isPipelineRootIssue,
  pipelineRootDescription,
  pipelineRootMarker,
  pipelineRootTitle,
  requirementLabelIds,
} from "./model";

const PROJECT_ID = "project-1";

function issue(overrides: Partial<{ id: string; project_id: string | null; description: string | null }> = {}) {
  return {
    id: "issue-1",
    project_id: PROJECT_ID,
    description: pipelineRootMarker(PROJECT_ID),
    ...overrides,
  };
}

describe("pipelineRootMarker", () => {
  it("embeds the project id in an HTML comment so the description stays readable", () => {
    expect(pipelineRootMarker(PROJECT_ID)).toBe("<!-- requirement:pipeline:root project=project-1 -->");
  });
});

describe("isPipelineRootIssue", () => {
  it("accepts the issue this feature created for the project", () => {
    expect(isPipelineRootIssue(issue(), PROJECT_ID)).toBe(true);
  });

  it("rejects an issue filed under another project even when it carries the marker", () => {
    expect(isPipelineRootIssue(issue({ project_id: "project-2" }), PROJECT_ID)).toBe(false);
  });

  it("rejects a same-project issue that was created by hand without the marker", () => {
    expect(isPipelineRootIssue(issue({ description: "手写的需求说明" }), PROJECT_ID)).toBe(false);
  });

  it("rejects an issue whose description is missing", () => {
    expect(isPipelineRootIssue(issue({ description: null }), PROJECT_ID)).toBe(false);
  });
});

describe("findPipelineRootIssue", () => {
  it("returns the existing root requirement so a second click opens it instead of creating one", () => {
    const existing = issue({ id: "root-existing" });
    expect(findPipelineRootIssue([issue({ id: "other", project_id: "project-2" }), existing], PROJECT_ID)).toBe(
      existing,
    );
  });

  it("returns null when the project has no root requirement yet", () => {
    expect(findPipelineRootIssue([issue({ project_id: null, description: "旧需求" })], PROJECT_ID)).toBeNull();
  });

  it("picks the first root in the list, so repeated clicks land on the same issue", () => {
    const first = issue({ id: "root-1" });
    const second = issue({ id: "root-2" });
    expect(findPipelineRootIssue([first, second], PROJECT_ID)?.id).toBe("root-1");
  });
});

describe("pipelineRootTitle", () => {
  it("names the root after its project", () => {
    expect(pipelineRootTitle("流水线定制")).toBe("流水线定制 需求");
  });

  it("trims a project title padded with spaces", () => {
    expect(pipelineRootTitle("  流水线定制  ")).toBe("流水线定制 需求");
  });
});

describe("pipelineRootDescription", () => {
  it("keeps the marker first and names the project", () => {
    const content = pipelineRootDescription({ projectId: PROJECT_ID, projectTitle: "流水线定制" });
    expect(content.startsWith(pipelineRootMarker(PROJECT_ID))).toBe(true);
    expect(content).toContain("项目：流水线定制");
    expect(content).toContain("该项目绑定的 Workflow");
  });
});

describe("requirementLabelIds", () => {
  const labels: Label[] = [
    { id: "label-requirement", name: "需求" },
    { id: "label-source", name: "来源:客户" },
  ] as Label[];

  it("returns the seeded 需求 label so the root is a first-class requirement", () => {
    expect(requirementLabelIds(labels)).toEqual(["label-requirement"]);
  });

  it("returns no labels for a workspace that was never seeded", () => {
    expect(requirementLabelIds([])).toEqual([]);
  });
});

describe("collabPath", () => {
  it("points at the workbench route the collab page owns", () => {
    expect(collabPath("acme", "issue-1")).toBe("/acme/requirements/collab/issue-1");
  });

  it("encodes both path segments", () => {
    expect(collabPath("a b", "i/s")).toBe("/a%20b/requirements/collab/i%2Fs");
  });
});
