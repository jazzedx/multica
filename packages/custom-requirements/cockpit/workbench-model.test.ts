import { describe, expect, it } from "vitest";
import type { Project } from "@multica/core/types";
import type { Requirement } from "../delivery-control/model";
import {
  cockpitProjectPrefKey,
  legacyCockpitRedirectTarget,
  parseDocsViewParam,
  projectRequirements,
  readLastProjectId,
  requirementLifecycleLabel,
  requirementLifecycleState,
  requirementOrigin,
  requirementOriginLabel,
  requirementWorkbenchSlices,
  resolveCockpitProjectContext,
  sliceRequirements,
  workbenchSliceLabel,
  workbenchStatusProjection,
  workbenchUrl,
  writeLastProjectId,
  type WorkbenchRequirement,
} from "./workbench-model";

function requirement(overrides: Partial<Requirement> & { projectId?: string | null }): WorkbenchRequirement {
  return {
    id: "REQ-1",
    issueId: "issue-1",
    title: "需求",
    group: "human",
    status: "待处理",
    priority: "必达",
    specStatus: "missing",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    ...overrides,
  } as WorkbenchRequirement;
}

function project(overrides: Partial<Project>): Project {
  return {
    id: "p1",
    workspace_id: "ws-1",
    title: "项目一",
    visibility: "workspace",
    description: null,
    icon: null,
    status: "planned",
    priority: "none",
    lead_type: null,
    lead_id: null,
    start_date: null,
    due_date: null,
    created_at: "",
    updated_at: "",
    issue_count: 0,
    done_count: 0,
    resource_count: 0,
    ...overrides,
  };
}

describe("workbench URLs and legacy redirects", () => {
  it("builds workbench URLs with project/req and optional research locate params", () => {
    expect(workbenchUrl("acme", "research")).toBe("/acme/cockpit/research");
    expect(workbenchUrl("acme", "docs", { project: "p1", req: "REQ-1" })).toBe(
      "/acme/cockpit/docs?project=p1&req=REQ-1",
    );
    expect(workbenchUrl("acme", "dev", { project: "p1", req: "" })).toBe(
      "/acme/cockpit/dev?project=p1",
    );
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        req: "REQ-1",
        entry: "BR-005",
        category: "business_rule",
      }),
    ).toBe(
      "/acme/cockpit/research?project=p1&req=REQ-1&entry=BR-005&category=business_rule",
    );
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        req: "REQ-1",
        zone: "output",
      }),
    ).toBe("/acme/cockpit/research?project=p1&req=REQ-1&zone=output");
    expect(workbenchUrl("acme", "research", { project: "p1", entry: " ", category: null })).toBe(
      "/acme/cockpit/research?project=p1",
    );
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "materials",
        intake: "material",
      }),
    ).toBe("/acme/cockpit/research?project=p1&zone=materials&intake=material");
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "materials",
        intake: "bogus" as never,
      }),
    ).toBe("/acme/cockpit/research?project=p1&zone=materials");
  });

  it("passes evidence deep-link params through and drops empty or invalid values", () => {
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "materials",
        material: "MAT-001",
        anchor: "p-09",
        materialStatus: "failed",
      }),
    ).toBe(
      "/acme/cockpit/research?project=p1&zone=materials&material=MAT-001&anchor=p-09&materialStatus=failed",
    );
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "materials",
        material: "T-1",
        anchor: "p-1",
        materialStatus: "broken",
      }),
    ).toBe("/acme/cockpit/research?project=p1&zone=materials");
    expect(
      workbenchUrl("acme", "research", { project: "p1", material: " ", anchor: "", materialStatus: null }),
    ).toBe("/acme/cockpit/research?project=p1");
  });

  it("passes the docs view deep-link through and drops empty or invalid values", () => {
    expect(
      workbenchUrl("acme", "docs", { project: "p1", req: "MULT-1", docsView: "review" }),
    ).toBe("/acme/cockpit/docs?project=p1&req=MULT-1&docsView=review");
    expect(
      workbenchUrl("acme", "docs", { project: "p1", req: "MULT-1", docsView: " REVIEW " }),
    ).toBe("/acme/cockpit/docs?project=p1&req=MULT-1&docsView=review");
    expect(
      workbenchUrl("acme", "docs", { project: "p1", req: "MULT-1", docsView: "bogus" }),
    ).toBe("/acme/cockpit/docs?project=p1&req=MULT-1");
    expect(workbenchUrl("acme", "docs", { project: "p1", docsView: "" })).toBe(
      "/acme/cockpit/docs?project=p1",
    );
    expect(workbenchUrl("acme", "docs", { project: "p1", docsView: null })).toBe(
      "/acme/cockpit/docs?project=p1",
    );
  });

  it("passes knowledge deep-link params through and drops invalid values", () => {
    expect(
      workbenchUrl("acme", "research", { project: "p1", zone: "knowledge", page: "bp-003" }),
    ).toBe("/acme/cockpit/research?project=p1&zone=knowledge&page=BP-003");
    expect(
      workbenchUrl("acme", "research", { project: "p1", zone: "knowledge", knowledgeView: "Index" }),
    ).toBe("/acme/cockpit/research?project=p1&zone=knowledge&knowledgeView=index");
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "knowledge",
        page: "XX-1",
        knowledgeView: "gallery",
      }),
    ).toBe("/acme/cockpit/research?project=p1&zone=knowledge");
    expect(
      workbenchUrl("acme", "research", { project: "p1", page: " ", knowledgeView: null }),
    ).toBe("/acme/cockpit/research?project=p1");
  });

  it("writes the normalized extraction batch param and drops invalid values", () => {
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "knowledge",
        knowledgeView: "review",
        extract: " mat-001 ",
      }),
    ).toBe(
      "/acme/cockpit/research?project=p1&zone=knowledge&knowledgeView=review&extract=MAT-001",
    );
    expect(
      workbenchUrl("acme", "research", { project: "p1", extract: "MAT-1x" }),
    ).toBe("/acme/cockpit/research?project=p1");
    expect(
      workbenchUrl("acme", "research", { project: "p1", knowledgeView: "review", extract: null }),
    ).toBe("/acme/cockpit/research?project=p1&knowledgeView=review");
  });

  it("passes intake and knowledge filter params through with whitelist validation", () => {
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "materials",
        intake: "material",
      }),
    ).toBe("/acme/cockpit/research?project=p1&zone=materials&intake=material");
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "materials",
        intake: "bogus" as "material",
      }),
    ).toBe("/acme/cockpit/research?project=p1&zone=materials");
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "knowledge",
        filter: "LOCKED",
        change: "Revised",
      }),
    ).toBe("/acme/cockpit/research?project=p1&zone=knowledge&filter=locked&change=revised");
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "knowledge",
        filter: "pending",
        change: "all",
      }),
    ).toBe("/acme/cockpit/research?project=p1&zone=knowledge&filter=pending&change=all");
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "knowledge",
        filter: "everything",
        change: "conflict",
      }),
    ).toBe("/acme/cockpit/research?project=p1&zone=knowledge");
  });

  it("passes the requirement view param through and drops invalid values", () => {
    expect(
      workbenchUrl("acme", "research", { project: "p1", zone: "requirements", reqView: "Board" }),
    ).toBe("/acme/cockpit/research?project=p1&zone=requirements&reqView=board");
    expect(
      workbenchUrl("acme", "research", {
        project: "p1",
        zone: "requirements",
        req: "REQ-1",
        reqView: "board",
      }),
    ).toBe("/acme/cockpit/research?project=p1&req=REQ-1&zone=requirements&reqView=board");
    expect(
      workbenchUrl("acme", "research", { project: "p1", zone: "requirements", reqView: "gallery" }),
    ).toBe("/acme/cockpit/research?project=p1&zone=requirements");
    expect(
      workbenchUrl("acme", "research", { project: "p1", reqView: " ", }),
    ).toBe("/acme/cockpit/research?project=p1");
  });

  it("serializes docsView=review after scenario/reqs and drops invalid values", () => {
    expect(parseDocsViewParam(" REVIEW ")).toBe("review");
    expect(parseDocsViewParam("home")).toBe("home");
    expect(parseDocsViewParam("board")).toBeNull();
    expect(parseDocsViewParam("")).toBeNull();
    expect(parseDocsViewParam(null)).toBeNull();

    expect(
      workbenchUrl("acme", "docs", {
        project: "p1",
        req: "REQ-1",
        scenario: "prd",
        reqs: "REQ-1,REQ-2",
        docsView: "review",
      }),
    ).toBe(
      "/acme/cockpit/docs?project=p1&req=REQ-1&scenario=prd&reqs=REQ-1%2CREQ-2&docsView=review",
    );
    expect(
      workbenchUrl("acme", "docs", { project: "p1", req: "REQ-1", docsView: "unknown" }),
    ).toBe("/acme/cockpit/docs?project=p1&req=REQ-1");
    expect(workbenchUrl("acme", "docs", { project: "p1", docsView: "review" })).toBe(
      "/acme/cockpit/docs?project=p1&docsView=review",
    );
  });

  it("maps /cockpit default and view params to the canonical workbench", () => {
    expect(legacyCockpitRedirectTarget("acme", "cockpit")).toBe("/acme/cockpit/research");
    expect(legacyCockpitRedirectTarget("acme", "cockpit", "view=business")).toBe(
      "/acme/cockpit/research",
    );
    expect(legacyCockpitRedirectTarget("acme", "cockpit", "view=engineering")).toBe(
      "/acme/cockpit/dev",
    );
    expect(
      legacyCockpitRedirectTarget(
        "acme",
        "cockpit",
        new URLSearchParams("view=engineering&project=p1&req=REQ-1"),
      ),
    ).toBe("/acme/cockpit/dev?project=p1&req=REQ-1");
  });

  it("redirects retired entries and drops old view/tab params", () => {
    expect(legacyCockpitRedirectTarget("acme", "omac")).toBe("/acme/cockpit/dev");
    expect(legacyCockpitRedirectTarget("acme", "delivery")).toBe("/acme/cockpit/research");
    expect(legacyCockpitRedirectTarget("acme", "delivery", "tab=requirements")).toBe(
      "/acme/cockpit/research",
    );
    expect(
      legacyCockpitRedirectTarget("acme", "delivery", "tab=requirements&project=p1&req=REQ-1"),
    ).toBe("/acme/cockpit/research?project=p1&req=REQ-1");
    expect(legacyCockpitRedirectTarget("acme", "requirements-new")).toBe(
      "/acme/cockpit/research",
    );
  });
});

describe("project context resolution and last accessible project", () => {
  const p1 = project({ id: "p1" });
  const p2 = project({ id: "p2" });

  it("resolves ready, unavailable, select, restore, no-projects, loading and error states", () => {
    expect(
      resolveCockpitProjectContext({
        projectParam: "p1",
        projects: [p1, p2],
        loading: false,
        error: false,
        lastProjectId: null,
      }),
    ).toEqual({ status: "ready", project: p1 });

    expect(
      resolveCockpitProjectContext({
        projectParam: "private",
        projects: [p1],
        loading: false,
        error: false,
        lastProjectId: null,
      }),
    ).toEqual({ status: "unavailable", projectId: "private" });

    expect(
      resolveCockpitProjectContext({
        projectParam: null,
        projects: [p1],
        loading: false,
        error: false,
        lastProjectId: null,
      }),
    ).toEqual({ status: "select" });

    expect(
      resolveCockpitProjectContext({
        projectParam: null,
        projects: [p1, p2],
        loading: false,
        error: false,
        lastProjectId: "p2",
      }),
    ).toEqual({ status: "restore", project: p2 });

    expect(
      resolveCockpitProjectContext({
        projectParam: null,
        projects: [p1],
        loading: false,
        error: false,
        lastProjectId: "private",
      }),
    ).toEqual({ status: "select" });

    expect(
      resolveCockpitProjectContext({
        projectParam: null,
        projects: [],
        loading: false,
        error: false,
        lastProjectId: "p1",
      }),
    ).toEqual({ status: "no-projects" });

    expect(
      resolveCockpitProjectContext({
        projectParam: "p1",
        projects: [p1],
        loading: true,
        error: false,
        lastProjectId: null,
      }),
    ).toEqual({ status: "loading" });

    expect(
      resolveCockpitProjectContext({
        projectParam: "p1",
        projects: [p1],
        loading: false,
        error: true,
        lastProjectId: null,
      }),
    ).toEqual({ status: "error" });
  });

  it("remembers the last project per workspace and tolerates blocked storage", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
    };
    expect(readLastProjectId("ws-1", storage)).toBeNull();
    writeLastProjectId("ws-1", "p1", storage);
    expect(data.get(cockpitProjectPrefKey("ws-1"))).toBe("p1");
    expect(readLastProjectId("ws-1", storage)).toBe("p1");
    expect(readLastProjectId("ws-2", storage)).toBeNull();
    expect(
      readLastProjectId("ws-1", {
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toBeNull();
    expect(() =>
      writeLastProjectId("ws-1", "p1", {
        setItem: () => {
          throw new Error("blocked");
        },
      }),
    ).not.toThrow();
  });
});

describe("workbench requirement slices and labels", () => {
  it("filters requirement rows by project and never leaks another project", () => {
    const rows = [
      requirement({ id: "REQ-1", projectId: "p1" }),
      requirement({ id: "REQ-2", projectId: "p2" }),
      requirement({ id: "REQ-3" }),
    ];
    expect(projectRequirements(rows, "p1").map((row) => row.id)).toEqual(["REQ-1"]);
    expect(projectRequirements(rows, null)).toEqual([]);
  });

  it("derives the seven-state lifecycle and workbench slices from status keys", () => {
    expect(requirementLifecycleState(requirement({ statusKey: "station_1" }))).toBe("candidate");
    expect(requirementLifecycleState(requirement({ statusKey: "design_spec" }))).toBe("analyzing");
    expect(requirementLifecycleState(requirement({ statusKey: "ready" }))).toBe("ready_for_dev");
    expect(requirementLifecycleState(requirement({ statusKey: "in_progress" }))).toBe("in_dev");
    expect(requirementLifecycleState(requirement({ statusKey: "biz_audit" }))).toBe("in_dev");
    expect(requirementLifecycleState(requirement({ statusKey: "ready_to_release" }))).toBe("in_dev");
    expect(requirementLifecycleState(requirement({ statusKey: "stage_1" }))).toBe("candidate");
    expect(requirementLifecycleState(requirement({ statusKey: "station_4" }))).toBe("analyzing");
    expect(requirementLifecycleState(requirement({ statusKey: "station_7" }))).toBe("in_dev");
    expect(requirementLifecycleState(requirement({ statusKey: "released" }))).toBe("released");
    expect(requirementLifecycleState(requirement({ statusKey: "archived" }))).toBe("retro_done");
    expect(
      requirementLifecycleState(requirement({ statusKey: "cancelled", group: "terminal" })),
    ).toBe("terminated");

    expect(requirementWorkbenchSlices(requirement({ statusKey: "station_1" }))).toEqual([
      "research",
      "docs",
    ]);
    expect(requirementWorkbenchSlices(requirement({ statusKey: "station_4" }))).toEqual(["docs"]);
    expect(requirementWorkbenchSlices(requirement({ statusKey: "station_7" }))).toEqual(["dev"]);
    expect(requirementWorkbenchSlices(requirement({ statusKey: "released" }))).toEqual(["dev"]);
    expect(requirementWorkbenchSlices(requirement({ statusKey: "archived" }))).toEqual(["dev"]);
    expect(
      requirementWorkbenchSlices(requirement({ statusKey: "cancelled", group: "terminal" })),
    ).toEqual([]);
    expect(
      requirementWorkbenchSlices(
        requirement({ statusKey: "station_1", requirementType: "轻量" }),
      ),
    ).toEqual(["dev"]);
  });

  it("prefers the lifecycle fields supplied by the requirement model for legacy statuses", () => {
    const row = requirement({
      statusKey: "station_4",
      lifecycle: "candidate",
      lifecycleLabel: "候选",
      workbenchSlices: ["research", "docs"],
      origin: "direct_input",
    });
    expect(requirementLifecycleState(row)).toBe("candidate");
    expect(requirementLifecycleLabel(row)).toBe("候选");
    expect(requirementWorkbenchSlices(row)).toEqual(["research", "docs"]);
    expect(requirementOrigin(row)).toBe("direct_input");
    expect(requirementOriginLabel(row)).toBe("工程师直接输入");
  });

  it("MULT-237: linear pipeline nodes project explicitly even when a stale lifecycle is injected", () => {
    for (const statusKey of [
      "flow_design",
      "flow_design_review",
      "flow_dev",
      "flow_self_review",
      "flow_test",
      "flow_review",
      "flow_merge",
    ]) {
      const row = requirement({
        statusKey,
        lifecycle: "analyzing",
        lifecycleLabel: "分析中",
        workbenchSlices: ["docs"],
      });
      expect(requirementLifecycleState(row)).toBe("in_dev");
      expect(requirementWorkbenchSlices(row)).toEqual(["dev"]);
    }
    const flowTest = requirement({
      statusKey: "flow_test",
      status: "业务验证",
      lifecycle: "unknown",
      lifecycleLabel: "待识别",
      workbenchSlices: ["docs"],
    });
    expect(requirementLifecycleLabel(flowTest)).toBe("研发中");
    expect(workbenchSliceLabel("dev", flowTest)).toBe("研发中");
    expect(workbenchStatusProjection(flowTest)).toMatchObject({
      kind: "linear-node",
      statusKey: "flow_test",
      lifecycle: "in_dev",
      node: { key: "flow_test", label: "业务验证", stage: "test" },
    });
    expect(requirementWorkbenchSlices(requirement({ statusKey: "todo" }))).toEqual(["research", "docs"]);
    expect(requirementWorkbenchSlices(requirement({ statusKey: "done" }))).toEqual(["dev"]);
    expect(requirementWorkbenchSlices(requirement({ statusKey: "cancelled", group: "terminal" }))).toEqual([]);
    expect(requirementLifecycleState(requirement({ statusKey: "done" }))).toBe("released");
  });

  it("MULT-237: unknown status keys become explicit unknown and stay in the dev slice", () => {
    const row = requirement({ statusKey: "mystery_status", status: "新状态" });
    expect(requirementLifecycleState(row)).toBe("unknown");
    expect(requirementLifecycleLabel(row)).toBe("待识别");
    expect(requirementWorkbenchSlices(row)).toEqual(["dev"]);
    expect(workbenchSliceLabel("dev", row)).toBe("待识别节点");
    const projection = workbenchStatusProjection(row);
    expect(projection.kind).toBe("unknown");
    const linear = requirement({ statusKey: "flow_design_review", status: "方案设计确认" });
    const linearProjection = workbenchStatusProjection(linear);
    expect(linearProjection.kind).toBe("linear-node");
  });

  it("slices rows for each workbench and labels candidate as 待分析 in docs", () => {
    const rows = [
      requirement({ id: "REQ-C", statusKey: "station_1" }),
      requirement({ id: "REQ-A", statusKey: "station_3" }),
      requirement({ id: "REQ-D", statusKey: "station_7" }),
      requirement({ id: "REQ-R", statusKey: "archived" }),
    ];
    expect(sliceRequirements(rows, "research").map((row) => row.id)).toEqual(["REQ-C"]);
    expect(sliceRequirements(rows, "docs").map((row) => row.id)).toEqual(["REQ-C", "REQ-A"]);
    expect(sliceRequirements(rows, "dev").map((row) => row.id)).toEqual(["REQ-D", "REQ-R"]);

    const candidate = rows[0]!;
    expect(workbenchSliceLabel("research", candidate)).toBe("候选");
    expect(workbenchSliceLabel("docs", candidate)).toBe("待分析");
    expect(workbenchSliceLabel("docs", rows[1]!)).toBe("分析中");
    expect(workbenchSliceLabel("dev", rows[2]!)).toBe("研发中");
    expect(workbenchSliceLabel("dev", rows[3]!)).toBe("复盘完成");
    expect(requirementOriginLabel(rows[2]!)).toBe("分析通过");
    expect(requirementOriginLabel(candidate)).toBe("需求池");
  });
});

describe("docs workbench deep-link params", () => {
  it("serialises scenario and reqs and drops invalid values", () => {
    expect(
      workbenchUrl("acme", "docs", {
        project: "p1",
        scenario: "PRD",
        reqs: " MULT-101, MULT-102 ",
      }),
    ).toBe("/acme/cockpit/docs?project=p1&scenario=prd&reqs=MULT-101%2CMULT-102");
    expect(
      workbenchUrl("acme", "docs", {
        project: "p1",
        req: "MULT-101",
        scenario: "prd",
        reqs: "MULT-101",
      }),
    ).toBe("/acme/cockpit/docs?project=p1&req=MULT-101&scenario=prd&reqs=MULT-101");
    expect(
      workbenchUrl("acme", "docs", {
        project: "p1",
        scenario: "unknown",
        reqs: "not-a-requirement",
      }),
    ).toBe("/acme/cockpit/docs?project=p1");
    expect(
      workbenchUrl("acme", "docs", { project: "p1", scenario: null, reqs: "" }),
    ).toBe("/acme/cockpit/docs?project=p1");
  });

  it("serialises reqPending after reqs and keeps only ids present in reqs", () => {
    expect(
      workbenchUrl("acme", "docs", {
        project: "p1",
        req: "MULT-101",
        scenario: "prd",
        reqs: "MULT-101,MULT-103,MULT-102",
        reqPending: " mult-103, MULT-999 ",
      }),
    ).toBe(
      "/acme/cockpit/docs?project=p1&req=MULT-101&scenario=prd&reqs=MULT-101%2CMULT-103%2CMULT-102&reqPending=MULT-103",
    );
    expect(
      workbenchUrl("acme", "docs", {
        project: "p1",
        reqs: "MULT-101",
        reqPending: "MULT-999",
      }),
    ).toBe("/acme/cockpit/docs?project=p1&reqs=MULT-101");
    expect(
      workbenchUrl("acme", "docs", {
        project: "p1",
        reqs: "MULT-101",
        reqPending: "not-a-requirement",
      }),
    ).toBe("/acme/cockpit/docs?project=p1&reqs=MULT-101");
    expect(
      workbenchUrl("acme", "docs", { project: "p1", reqPending: "MULT-101" }),
    ).toBe("/acme/cockpit/docs?project=p1");
  });
});

describe("gapView URL param", () => {
  it("writes gapView=outline only and drops list/invalid values", () => {
    expect(
      workbenchUrl("acme", "research", { project: "p1", zone: "gaps", gapView: "outline" }),
    ).toBe("/acme/cockpit/research?project=p1&zone=gaps&gapView=outline");
    expect(
      workbenchUrl("acme", "research", { project: "p1", zone: "gaps", gapView: "OUTLINE" }),
    ).toBe("/acme/cockpit/research?project=p1&zone=gaps&gapView=outline");
    expect(
      workbenchUrl("acme", "research", { project: "p1", zone: "gaps", gapView: "list" }),
    ).toBe("/acme/cockpit/research?project=p1&zone=gaps");
    expect(
      workbenchUrl("acme", "research", { project: "p1", zone: "gaps", gapView: "bogus" }),
    ).toBe("/acme/cockpit/research?project=p1&zone=gaps");
  });
});
