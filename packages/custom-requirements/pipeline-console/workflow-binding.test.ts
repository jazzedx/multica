import { describe, expect, it } from "vitest";
import {
  buildProjectTitleMap,
  parseProjectIds,
  resolveWorkflowBinding,
  selectActiveWorkflowId,
  type NativeWorkflowBinding,
} from "./workflow-binding";

describe("parseProjectIds", () => {
  it("keeps only non-empty string ids", () => {
    expect(parseProjectIds(["a", "", 1, null, "b"])).toEqual(["a", "b"]);
    expect(parseProjectIds(undefined)).toEqual([]);
  });
});

describe("buildProjectTitleMap", () => {
  it("reads { projects: [...] } and ignores malformed entries", () => {
    const titles = buildProjectTitleMap({
      projects: [
        { id: "p1", title: "流水线定制" },
        { id: "", title: "ignored" },
        { title: "missing id" },
        null,
        "bad",
        { id: "p2", title: "流水线测试" },
      ],
    });
    expect(titles.get("p1")).toBe("流水线定制");
    expect(titles.get("p2")).toBe("流水线测试");
    expect(titles.size).toBe(2);
  });

  it("accepts a bare array payload", () => {
    const titles = buildProjectTitleMap([{ id: "p1", title: "线性研发流水线" }]);
    expect(titles.get("p1")).toBe("线性研发流水线");
  });

  it("returns an empty map for non-list payloads", () => {
    expect(buildProjectTitleMap(null).size).toBe(0);
    expect(buildProjectTitleMap("nope").size).toBe(0);
  });
});

describe("resolveWorkflowBinding", () => {
  const titles = new Map([
    ["p1", "流水线定制"],
    ["p2", "流水线测试"],
    ["p3", "线性研发流水线"],
  ]);

  it("joins multiple bound project titles with 、 and exposes the first id", () => {
    expect(resolveWorkflowBinding(["p1", "p2"], titles)).toEqual({
      project: "流水线定制、流水线测试",
      project_id: "p1",
    });
  });

  it("dedupes ids while preserving native order", () => {
    expect(resolveWorkflowBinding(["p3", "p1", "p3"], titles)).toEqual({
      project: "线性研发流水线、流水线定制",
      project_id: "p3",
    });
  });

  it("falls back to the id when a title is missing", () => {
    expect(resolveWorkflowBinding(["p-unknown"], titles)).toEqual({
      project: "p-unknown",
      project_id: "p-unknown",
    });
  });

  it("returns empty fields when no project is bound", () => {
    expect(resolveWorkflowBinding([], titles)).toEqual({ project: "", project_id: "" });
  });
});

describe("selectActiveWorkflowId", () => {
  const workflows: NativeWorkflowBinding[] = [
    { id: "wf-default", is_default: true, project_ids: ["p1", "p2"] },
    { id: "wf-linear", is_default: false, project_ids: ["p3"] },
  ];

  it("skips the native-first Default workflow and picks the bound non-default pipeline", () => {
    expect(selectActiveWorkflowId(workflows)).toBe("wf-linear");
  });

  it("honors an explicit project_id match even when it points at Default", () => {
    expect(selectActiveWorkflowId(workflows, "p2")).toBe("wf-default");
  });

  it("falls back to the normal rule for an unknown project_id", () => {
    expect(selectActiveWorkflowId(workflows, "missing")).toBe("wf-linear");
  });

  it("falls back to Default when no non-default workflow is bound to a project", () => {
    const unbound: NativeWorkflowBinding[] = [
      { id: "wf-default", is_default: true, project_ids: ["p1"] },
      { id: "wf-draft", is_default: false, project_ids: [] },
    ];
    expect(selectActiveWorkflowId(unbound)).toBe("wf-default");
  });

  it("falls back to the first workflow when nothing is marked default", () => {
    const noDefault: NativeWorkflowBinding[] = [
      { id: "wf-a", project_ids: [] },
      { id: "wf-b", project_ids: [] },
    ];
    expect(selectActiveWorkflowId(noDefault)).toBe("wf-a");
  });

  it("returns an empty id for an empty list", () => {
    expect(selectActiveWorkflowId([])).toBe("");
  });
});
