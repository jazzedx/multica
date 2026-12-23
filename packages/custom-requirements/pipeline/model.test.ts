// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DocFolder, DocTree, IssueWorkflow, IssueWorkflowStep } from "@multica/core/types";
import {
  briefDocContent,
  pipelineIssueDescription,
  resolvePipelineFolders,
  stationTarget,
  type PipelineDraft,
} from "./model";

const draft: PipelineDraft = {
  title: "导出报表",
  targetUsers: "运营同学",
  scenario: "每周一汇总上月数据",
  source: "客户",
  priority: "high",
  targetVersion: "v2.4",
  materials: "客户访谈纪要 https://example.com/notes",
};

function folder(over: Partial<DocFolder>): DocFolder {
  return {
    id: "folder-1",
    workspaceId: "ws-1",
    parentId: null,
    title: "需求池",
    createdByType: "member",
    createdById: "u-1",
    createdAt: "2026-12-09T00:00:00Z",
    updatedAt: "2026-12-09T00:00:00Z",
    ...over,
  } as DocFolder;
}

function step(status_key: string): IssueWorkflowStep {
  return { status_key, handler: { type: "none" }, instructions: "" };
}

function workflow(over: Partial<IssueWorkflow> = {}): IssueWorkflow {
  return {
    id: "wf-station",
    workspace_id: "ws-1",
    name: "线性研发流水线",
    description: "",
    is_default: false,
    owner_id: "user-1",
    steps: [step("station_1"), step("gate_1"), step("station_2")],
    project_ids: ["project-station"],
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    ...over,
  };
}

describe("brief doc and requirement description", () => {
  it("writes the research brief with the inputs the first station needs", () => {
    const content = briefDocContent(draft, null);
    expect(content).toContain("# 导出报表 调研简报");
    expect(content).toContain("运营同学");
    expect(content).toContain("每周一汇总上月数据");
    expect(content).toContain("来源：客户");
    expect(content).toContain("客户访谈纪要");
    expect(content).not.toContain("mention://issue/");
  });

  it("links the brief back to the requirement item once it exists", () => {
    expect(briefDocContent(draft, "MUL-28")).toContain("[MUL-28](mention://issue/MUL-28)");
  });

  it("writes the requirement description with the brief link and the inputs", () => {
    const description = pipelineIssueDescription(draft, {
      id: "doc-brief",
      title: "导出报表 调研简报",
    });
    expect(description).toContain("[导出报表 调研简报](mention://doc/doc-brief)");
    expect(description).toContain("目标用户：运营同学");
    expect(description).toContain("场景：每周一汇总上月数据");
    expect(description).toContain("来源：客户");
    expect(description).toContain("目标版本：v2.4");
  });

  it("describes no flow of its own: the workbench reads the seeded workflow", () => {
    const description = pipelineIssueDescription(draft, { id: "doc-brief", title: "简报" });
    expect(description).not.toContain("pipeline:");
    expect(description).not.toContain("流水线");
  });

  it("omits an empty target version and empty materials", () => {
    const description = pipelineIssueDescription(
      { ...draft, targetVersion: "", materials: "  " },
      { id: "doc-brief", title: "简报" },
    );
    expect(description).not.toContain("目标版本");
    expect(description).not.toContain("人工材料");
  });
});

describe("folders", () => {
  const tree: DocTree = {
    folders: [
      folder({ id: "f-pool", title: "需求池", parentId: null }),
      folder({ id: "f-research", title: "调研", parentId: "f-pool" }),
      folder({ id: "f-prd", title: "PRD", parentId: "f-pool" }),
      folder({ id: "f-other", title: "调研", parentId: null }),
    ],
    docs: [],
  };

  it("resolves the seeded folders under 需求池", () => {
    expect(resolvePipelineFolders(tree)).toEqual({
      pool: expect.objectContaining({ id: "f-pool" }),
      research: expect.objectContaining({ id: "f-research" }),
      prd: expect.objectContaining({ id: "f-prd" }),
    });
  });

  it("resolves nothing when the workspace was never seeded", () => {
    expect(resolvePipelineFolders(undefined)).toEqual({});
    expect(resolvePipelineFolders({ folders: [], docs: [] })).toEqual({});
  });
});

describe("stationTarget", () => {
  it("files a new requirement under the project bound to the seeded workflow", () => {
    expect(
      stationTarget([workflow()], [{ id: "project-station", workflow_id: "wf-station" }]),
    ).toEqual({
      workflowId: "wf-station",
      projectId: "project-station",
      initialStatus: "station_1",
    });
  });

  it("resolves the target when a new workspace has only the unified workflow", () => {
    const seeded = workflow({ id: "wf-unified", project_ids: ["project-unified"] });
    expect(
      stationTarget([seeded], [{ id: "project-unified", workflow_id: seeded.id }]),
    ).toEqual({
      workflowId: "wf-unified",
      projectId: "project-unified",
      initialStatus: "station_1",
    });
  });

  it("resolves the target from any non-default workflow bound to a live project", () => {
    const other = workflow({ id: "wf-other", name: "别的流程" });
    expect(stationTarget([other], [{ id: "p-1", workflow_id: "wf-other" }])).toEqual({
      workflowId: "wf-other",
      projectId: "p-1",
      initialStatus: "station_1",
    });
    expect(stationTarget([], [])).toBeNull();
  });

  it("skips a custom workflow whose project is not bound to it", () => {
    const unbound = workflow({ id: "wf-unbound", project_ids: [] });
    const bound = workflow({ id: "wf-bound", project_ids: ["p-bound"] });
    expect(
      stationTarget([unbound, bound], [{ id: "p-bound", workflow_id: "wf-bound" }]),
    ).toEqual({
      workflowId: "wf-bound",
      projectId: "p-bound",
      initialStatus: "station_1",
    });
  });

  it("resolves nothing when no project binds the workflow", () => {
    expect(stationTarget([workflow()], [{ id: "p-1", workflow_id: null }])).toBeNull();
  });

  it("never files a new requirement under an archived project", () => {
    expect(
      stationTarget(
        [workflow()],
        [{ id: "p-archived", workflow_id: "wf-station", archived_at: "2026-12-01T00:00:00Z" }],
      ),
    ).toBeNull();
  });

  it("never resolves the workspace Default board", () => {
    const byDefault = workflow({ id: "wf-default", is_default: true });
    expect(stationTarget([byDefault], [{ id: "p-1", workflow_id: "wf-default" }])).toBeNull();
  });
});
