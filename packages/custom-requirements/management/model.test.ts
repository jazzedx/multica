// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Issue, IssueWorkflow, Label, Project } from "@multica/core/types";
import type { Requirement } from "../delivery-control/model";
import type { RequirementSourceTrace } from "../model";
import {
  DEFAULT_MANAGEMENT_QUERY,
  buildRequirementHierarchy,
  canCreateDevIssue,
  devIssueDraft,
  devStageTrack,
  devWorkflowStart,
  docStateOf,
  featureEntriesOf,
  filterManagementNodes,
  findManagedNode,
  managementMetrics,
  managementStageCounts,
  managementUrl,
  parseManagementQuery,
  serializeManagementQuery,
  sourceWorkbenchOf,
  type ManagementHierarchyInput,
  type ManagedRequirementNode,
} from "./model";

function trace(partial: Partial<RequirementSourceTrace> = {}): RequirementSourceTrace {
  return {
    present: true,
    source: "客户",
    materials: [],
    knowledge: [],
    stageDocs: [],
    feedback: null,
    directInputBy: null,
    note: null,
    ...partial,
  };
}

function req(overrides: Partial<Requirement> = {}): Requirement {
  return {
    id: "REQ-101",
    issueId: "issue-101",
    title: "订单导出与批量对账",
    group: "human",
    statusKey: "backlog",
    status: "待办",
    priority: "必达",
    specStatus: "missing",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    projectId: "p1",
    lifecycle: "candidate",
    origin: "pool",
    level: "L0",
    sourceTrace: trace({ materials: ["MAT-001"] }),
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-10T00:00:00Z",
    ...overrides,
  };
}

function childIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "dev-uuid-1",
    workspace_id: "ws-1",
    number: 238,
    identifier: "MULT-238",
    title: "实现订单导出接口",
    description: null,
    status: "flow_dev",
    priority: "high",
    assignee_type: null,
    assignee_id: null,
    creator_type: "member",
    creator_id: "member-1",
    parent_issue_id: "issue-104",
    project_id: "p1",
    position: 0,
    stage: null,
    start_date: null,
    due_date: null,
    metadata: {},
    properties: {},
    created_at: "2026-12-11T00:00:00Z",
    updated_at: "2026-12-12T00:00:00Z",
    ...overrides,
  };
}

const WORKFLOWS: IssueWorkflow[] = [
  {
    id: "wf-default",
    workspace_id: "ws-1",
    name: "默认工作流",
    description: "",
    is_default: true,
    owner_id: null,
    steps: [{ status_key: "todo", handler: { type: "none" }, instructions: "" }],
    project_ids: [],
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  },
  {
    id: "wf-linear",
    workspace_id: "ws-1",
    name: "线性研发流水线",
    description: "",
    is_default: false,
    owner_id: null,
    steps: [
      { status_key: "flow_design", handler: { type: "none" }, instructions: "" },
      { status_key: "flow_dev", handler: { type: "none" }, instructions: "" },
      { status_key: "done", handler: { type: "none" }, instructions: "" },
    ],
    project_ids: ["p1"],
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  },
];

const PROJECTS: Project[] = [
  {
    id: "p1",
    workspace_id: "ws-1",
    title: "订单中台",
    visibility: "workspace",
    description: null,
    icon: null,
    status: "planned",
    priority: "none",
    lead_type: null,
    lead_id: null,
    start_date: null,
    due_date: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    issue_count: 0,
    done_count: 0,
    resource_count: 0,
    workflow_id: "wf-linear",
  },
  {
    id: "p2",
    workspace_id: "ws-1",
    title: "会员中心",
    visibility: "workspace",
    description: null,
    icon: null,
    status: "planned",
    priority: "none",
    lead_type: null,
    lead_id: null,
    start_date: null,
    due_date: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    issue_count: 0,
    done_count: 0,
    resource_count: 0,
  },
];

const STATUS_NAMES: Record<string, string> = {
  flow_design: "方案设计",
  flow_dev: "开发中",
  flow_blocked: "阻塞/需介入",
  done: "已完成",
  backlog: "待办",
  todo: "待办",
};

function hierarchyInput(
  requirements: readonly Requirement[],
  issuesByParent: Record<string, Issue[]> = {},
): ManagementHierarchyInput {
  return {
    requirements,
    devIssuesByParentId: new Map(Object.entries(issuesByParent)),
    projects: PROJECTS,
    workflows: WORKFLOWS,
    statusNames: STATUS_NAMES,
    statusCategories: { flow_dev: "started", flow_blocked: "started", done: "done" },
  };
}

function featureRow(overrides: Partial<Requirement> = {}): Requirement {
  return req({
    id: "REQ-104",
    issueId: "issue-104",
    title: "导出任务中心",
    level: "L1",
    parentIssueId: "issue-101",
    lifecycle: "ready_for_dev",
    origin: "analysis_passed",
    specStatus: "finalized",
    sourceTrace: trace({ source: "内部", stageDocs: ["PRD", "UED", "契约"] }),
    createdAt: "2026-12-05T00:00:00Z",
    updatedAt: "2026-12-09T00:00:00Z",
    ...overrides,
  });
}

describe("buildRequirementHierarchy", () => {
  it("attaches Feature/Story children under their Epic and leaves orphans at the root", () => {
    const orphan = req({
      id: "REQ-090",
      issueId: "issue-090",
      title: "孤儿需求",
      level: "L1",
      parentIssueId: "missing-uuid",
      updatedAt: "2026-11-01T00:00:00Z",
    });
    const nodes = buildRequirementHierarchy(
      hierarchyInput([
        req(),
        featureRow(),
        orphan,
        req({
          id: "REQ-091",
          issueId: "issue-091",
          title: "L2 任务",
          level: "L2",
          parentIssueId: "issue-104",
        }),
      ]),
    );
    expect(nodes.map((node) => node.requirement.id)).toEqual(["REQ-101", "REQ-090"]);
    const epic = nodes[0]!;
    expect(epic.children.map((node) => node.requirement.id)).toEqual(["REQ-104"]);
    expect(epic.children[0]!.parentId).toBe("REQ-101");
    expect(epic.children[0]!.requirement.level).toBe("L1");
    expect(nodes[1]!.parentId).toBeNull();
    expect(nodes.some((node) => node.requirement.id === "REQ-091")).toBe(false);
  });

  it("falls back to the parent link when 需求层级 is missing", () => {
    const nodes = buildRequirementHierarchy(
      hierarchyInput([
        req({ level: undefined }),
        featureRow({ level: undefined, lifecycle: "analyzing", specStatus: "draft" }),
      ]),
    );
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.requirement.level).toBe("L0");
    expect(nodes[0]!.children[0]!.requirement.level).toBe("L1");
  });

  it("sorts roots by the latest update including children and dev issues", () => {
    const older = req({
      id: "REQ-084",
      issueId: "issue-084",
      updatedAt: "2026-12-08T00:00:00Z",
    });
    const newer = req({
      id: "REQ-098",
      issueId: "issue-098",
      updatedAt: "2026-12-09T00:00:00Z",
      lifecycle: "analyzing",
    });
    const nodes = buildRequirementHierarchy(hierarchyInput([older, newer]));
    expect(nodes.map((node) => node.requirement.id)).toEqual(["REQ-098", "REQ-084"]);
  });
});

describe("chainStage derivation", () => {
  const stageOf = (input: ManagementHierarchyInput, id = "REQ-101") =>
    buildRequirementHierarchy(input).find((node) => node.requirement.id === id)?.chainStage;

  it("reports research for an Epic with no docs evidence or children", () => {
    const stage = stageOf(hierarchyInput([req()]));
    expect(stage?.key).toBe("research");
    expect(stage?.traceHint).toContain("backlog");
  });

  it("reports scope once analysis evidence exists and marks unread gates conservatively", () => {
    const stage = stageOf(hierarchyInput([req({ lifecycle: "analyzing", specStatus: "draft" })]));
    expect(stage?.key).toBe("scope");
    expect(stage?.trace).toEqual({
      kind: "analysis-gate",
      key: "gate_2",
      label: "范围确认",
      state: "unread",
    });
    expect(stage?.traceHint).toContain("未读取门禁记录");
  });

  it("keeps an Epic's own authoritative stage even when it has children", () => {
    const epic = buildRequirementHierarchy(hierarchyInput([req(), featureRow()]))[0]!;
    expect(epic.chainStage.key).toBe("research");
    expect(epic.children[0]!.chainStage.key).toBe("scope");
  });

  it("delegates to the earliest active child stage when the Epic itself is in development", () => {
    const input = hierarchyInput([req({ statusKey: "flow_dev", lifecycle: "in_dev" }), featureRow({ statusKey: "flow_dev" })], {
      "issue-104": [childIssue()],
    });
    const epic = buildRequirementHierarchy(input)[0]!;
    expect(epic.chainStage.key).toBe("develop");
    expect(epic.chainStage.trace).toEqual({
      kind: "pipeline-node",
      key: "flow_dev",
      label: "开发中",
    });
    expect(epic.children[0]!.chainStage.key).toBe("develop");
  });

  it("reports done when every child is done", () => {
    const input = hierarchyInput(
      [req({ statusKey: "flow_dev", lifecycle: "in_dev" }), featureRow({ statusKey: "done", lifecycle: "released" })],
      { "issue-104": [childIssue({ status: "done", status_category: "done" })] },
    );
    const epic = buildRequirementHierarchy(input)[0]!;
    expect(epic.children[0]!.devState).toBe("done");
    expect(epic.children[0]!.chainStage.key).toBe("done");
    expect(epic.chainStage.key).toBe("done");
  });

  it("reports cancelled when the Epic itself is cancelled", () => {
    expect(stageOf(hierarchyInput([req({ lifecycle: "terminated" })]))?.key).toBe("cancelled");
  });

  it("keeps the Epic's own stage when every child is cancelled", () => {
    const input = hierarchyInput([
      req({ statusKey: "flow_dev", lifecycle: "in_dev" }),
      featureRow({ lifecycle: "terminated", group: "terminal", statusKey: "cancelled" }),
    ]);
    expect(stageOf(input)?.key).toBe("develop");
  });
});

describe("docState and devState", () => {
  it("marks docs confirmed once the requirement is past analysis", () => {
    expect(docStateOf(req({ lifecycle: "ready_for_dev" }))).toEqual({
      prd: "confirmed",
      ued: "confirmed",
      contract: "confirmed",
    });
  });

  it("reads draft docs from the spec status and trace stage docs", () => {
    expect(
      docStateOf(
        req({
          lifecycle: "analyzing",
          specStatus: "finalized",
          sourceTrace: trace({ stageDocs: ["PRD", "UED 交互稿"] }),
        }),
      ),
    ).toEqual({ prd: "confirmed", ued: "draft", contract: "none" });
    expect(docStateOf(req({ lifecycle: "candidate", specStatus: "missing" }))).toEqual({
      prd: "none",
      ued: "none",
      contract: "none",
    });
  });

  const stateOf = (requirement: Requirement, issues: Issue[] = []) => {
    const epic = buildRequirementHierarchy(
      hierarchyInput([req(), requirement], { [requirement.issueId!]: issues }),
    )[0]!;
    return epic.children[0]!;
  };

  it("needs_docs until PRD and UED are confirmed", () => {
    const node = stateOf(
      featureRow({ lifecycle: "analyzing", specStatus: "finalized", sourceTrace: trace() }),
    );
    expect(node.devState).toBe("needs_docs");
    expect(canCreateDevIssue(node)).toBe(false);
  });

  it("no_issue when docs are confirmed but no dev issue exists yet", () => {
    const node = stateOf(featureRow());
    expect(node.devState).toBe("no_issue");
    expect(canCreateDevIssue(node)).toBe(true);
  });

  it("in_dev when a dev issue is open", () => {
    expect(stateOf(featureRow(), [childIssue({ status: "flow_dev" })]).devState).toBe("in_dev");
  });

  it("blocked when any dev issue is blocked", () => {
    const node = stateOf(featureRow(), [
      childIssue({ id: "dev-uuid-2", identifier: "MULT-239", title: "修复导出", status: "flow_blocked" }),
    ]);
    expect(node.devState).toBe("blocked");
  });

  it("done when every dev issue is done", () => {
    const node = stateOf(featureRow(), [
      childIssue({ status: "done", status_category: "done" }),
    ]);
    expect(node.devState).toBe("done");
  });
});

describe("dev issues", () => {
  it("maps project, bound workflow and status, and skips requirement children", () => {
    const epic = buildRequirementHierarchy(
      hierarchyInput([req(), featureRow()], {
        "issue-104": [
          childIssue(),
          childIssue({
            id: "child-req-uuid",
            identifier: "REQ-120",
            status: "backlog",
            labels: [{ id: "l-req", name: "需求", color: "#000" } as Label],
          }),
        ],
      }),
    )[0]!;
    const issues = epic.children[0]!.devIssues;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      id: "MULT-238",
      issueId: "dev-uuid-1",
      projectId: "p1",
      projectTitle: "订单中台",
      workflowId: "wf-linear",
      workflowName: "线性研发流水线",
      statusKey: "flow_dev",
      statusLabel: "开发中",
      statusCategory: "started",
    });
  });

  it("projects the workflow stage track and the start status", () => {
    const workflow = WORKFLOWS[1]!;
    expect(devWorkflowStart(workflow, STATUS_NAMES)).toEqual({
      key: "flow_design",
      label: "方案设计",
    });
    expect(
      devWorkflowStart(
        {
          ...workflow,
          steps: [
            { status_key: "backlog", handler: { type: "none" }, instructions: "" },
            { status_key: "todo", handler: { type: "agent", id: "agent-design" }, instructions: "" },
            { status_key: "flow_design", handler: { type: "agent", id: "agent-design" }, instructions: "" },
            { status_key: "done", handler: { type: "none" }, instructions: "" },
          ],
        },
        STATUS_NAMES,
      ),
    ).toEqual({ key: "todo", label: "待办" });
    expect(devWorkflowStart(null, STATUS_NAMES)).toEqual({ key: "todo", label: "待办" });
    expect(devStageTrack(workflow, "flow_dev", STATUS_NAMES)).toEqual([
      { key: "flow_design", label: "方案设计", state: "done" },
      { key: "flow_dev", label: "开发中", state: "current" },
      { key: "done", label: "已完成", state: "upcoming" },
    ]);
    expect(devStageTrack(null, "flow_dev", STATUS_NAMES)).toEqual([]);
  });

  it("builds the default dev issue title and description from the Feature/Story", () => {
    const epic = buildRequirementHierarchy(
      hierarchyInput([req(), featureRow({ prdRefs: ["REQ-101-01", "REQ-101-02"] })]),
    )[0]!;
    const draft = devIssueDraft(epic.children[0]!, epic);
    expect(draft.title).toBe("导出任务中心");
    expect(draft.description).toContain("来源：Feature/Story REQ-104 导出任务中心");
    expect(draft.description).toContain("父 Epic：REQ-101 订单导出与批量对账");
    expect(draft.description).toContain("PRD 条目：REQ-101-01、REQ-101-02");
  });
});

describe("sourceWorkbenchOf", () => {
  it("labels direct input, docs children, manual input and research output", () => {
    expect(
      sourceWorkbenchOf(req({ origin: "direct_input", sourceTrace: trace({ directInputBy: "张工" }) }), false),
    ).toBe("dev");
    expect(sourceWorkbenchOf(featureRow(), true)).toBe("docs");
    expect(sourceWorkbenchOf(req({ sourceTrace: trace() }), false)).toBe("manual");
    expect(sourceWorkbenchOf(req({ sourceTrace: trace({ materials: ["MAT-001"] }) }), false)).toBe(
      "research",
    );
    expect(sourceWorkbenchOf(req({ sourceTrace: undefined }), false)).toBe("research");
  });
});

describe("filters, counts and URL state", () => {
  const epicA = req({ id: "REQ-101", title: "订单导出与批量对账", projectId: "p1" });
  const epicB = req({
    id: "REQ-098",
    issueId: "issue-098",
    title: "会员积分互通",
    projectId: "p2",
    priority: "可选",
    lifecycle: "analyzing",
    specStatus: "draft",
    sourceTrace: trace(),
  });
  const nodes = buildRequirementHierarchy(
    hierarchyInput(
      [
        epicA,
        epicB,
        featureRow({
          id: "REQ-104",
          issueId: "issue-104",
          title: "导出任务中心",
          parentIssueId: "issue-101",
          prdRefs: ["REQ-101-01"],
        }),
      ],
      { "issue-104": [childIssue()] },
    ),
  );
  const epicChild = (node: ManagedRequirementNode) => node.children[0];

  it("filters by stage, source, project, priority, blocked and text", () => {
    const scope = filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, phase: "scope" });
    expect(scope.map((node) => node.requirement.id)).toEqual(["REQ-098"]);

    expect(
      filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, phase: "research" }).map(
        (node) => node.requirement.id,
      ),
    ).toEqual(["REQ-101"]);

    expect(
      filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, project: "p2" }).map(
        (node) => node.requirement.id,
      ),
    ).toEqual(["REQ-098"]);

    expect(
      filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, source: "manual" }).map(
        (node) => node.requirement.id,
      ),
    ).toEqual(["REQ-098"]);

    expect(
      filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, source: "docs" }).map(
        (node) => node.requirement.id,
      ),
    ).toEqual(["REQ-101"]);

    expect(
      filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, priority: "可选" }).map(
        (node) => node.requirement.id,
      ),
    ).toEqual(["REQ-098"]);

    expect(
      filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, q: "MULT-238" }).map(
        (node) => node.requirement.id,
      ),
    ).toEqual(["REQ-101"]);

    expect(
      filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, q: "REQ-101-01" }).map(
        (node) => node.requirement.id,
      ),
    ).toEqual(["REQ-101"]);
  });

  it("treats the epic as blocked when a child is blocked", () => {
    const blockedNodes = buildRequirementHierarchy(
      hierarchyInput([epicA, featureRow()], {
        "issue-104": [childIssue({ status: "flow_blocked" })],
      }),
    );
    expect(
      filterManagementNodes(blockedNodes, { ...DEFAULT_MANAGEMENT_QUERY, blocked: true }),
    ).toHaveLength(1);
    expect(
      filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, blocked: true }),
    ).toHaveLength(0);
  });

  it("counts tabs under the non-phase filters", () => {
    const query = { ...DEFAULT_MANAGEMENT_QUERY, source: "docs" as const };
    expect(managementStageCounts(nodes, query)).toEqual({
      all: 1,
      research: 1,
      scope: 0,
      spec: 0,
      contract: 0,
      develop: 0,
      release: 0,
      done: 0,
      cancelled: 0,
      unknown: 0,
    });
    expect(managementStageCounts(nodes, DEFAULT_MANAGEMENT_QUERY)).toMatchObject({
      all: 2,
      research: 1,
      scope: 1,
    });
    const total = filterManagementNodes(nodes, { ...DEFAULT_MANAGEMENT_QUERY, phase: "research" });
    expect(total).toHaveLength(managementStageCounts(nodes, DEFAULT_MANAGEMENT_QUERY).research);
  });

  it("round-trips the management query through the URL", () => {
    const query = {
      phase: "develop" as const,
      source: "research" as const,
      project: "p1",
      priority: "必达" as const,
      blocked: true,
      q: "导出",
      req: "REQ-104",
    };
    const serialized = serializeManagementQuery(query);
    expect(serialized).toBe(
      "?phase=develop&source=research&project=p1&priority=%E5%BF%85%E8%BE%BE&blocked=1&q=%E5%AF%BC%E5%87%BA&req=REQ-104",
    );
    expect(parseManagementQuery(serialized)).toEqual(query);
    expect(parseManagementQuery("?phase=unknown&source=other&priority=weird&blocked=0")).toEqual(
      DEFAULT_MANAGEMENT_QUERY,
    );
    expect(parseManagementQuery("?phase=docs").phase).toBe("all");
    expect(parseManagementQuery("?phase=dev").phase).toBe("develop");
    expect(parseManagementQuery("?phase=terminated").phase).toBe("cancelled");
    expect(serializeManagementQuery(DEFAULT_MANAGEMENT_QUERY)).toBe("");
    expect(managementUrl("/acme/cockpit/requirements", DEFAULT_MANAGEMENT_QUERY)).toBe(
      "/acme/cockpit/requirements",
    );
  });

  it("finds nodes and pairs features with their Epic", () => {
    expect(findManagedNode(nodes, "REQ-104")?.requirement.title).toBe("导出任务中心");
    expect(findManagedNode(nodes, "missing")).toBeNull();
    const entries = featureEntriesOf(nodes);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.epic.requirement.id).toBe("REQ-101");
    expect(epicChild(nodes[0]!)!.requirement.id).toBe("REQ-104");
  });
});

describe("managementMetrics", () => {
  it("summarizes epics, features, dev issues and blocked items", () => {
    const nodes = buildRequirementHierarchy(
      hierarchyInput(
        [req(), req({ id: "REQ-098", issueId: "issue-098", lifecycle: "analyzing" }), featureRow()],
        {
          "issue-104": [
            childIssue(),
            childIssue({
              id: "dev-uuid-2",
              identifier: "MULT-239",
              title: "导出权限",
              status: "done",
              status_category: "done",
            }),
          ],
        },
      ),
    );
    const metrics = managementMetrics(nodes);
    expect(metrics).toMatchObject({
      epics: 2,
      features: 1,
      featuresWithoutIssue: 0,
      devIssues: 2,
      devIssuesDone: 1,
      devIssuesInProgress: 1,
      blocked: 0,
    });
    expect(metrics.epicsBySource.research).toBe(2);
  });

  it("counts blocked Epics with the same rule as the blocked filter", () => {
    const nodes = buildRequirementHierarchy(
      hierarchyInput(
        [
          req(),
          req({ id: "REQ-098", issueId: "issue-098" }),
          featureRow(),
          featureRow({ id: "REQ-105", issueId: "issue-105", title: "导出任务审计" }),
        ],
        {
          "issue-104": [childIssue({ status: "flow_blocked" })],
          "issue-105": [
            childIssue({
              id: "dev-uuid-2",
              identifier: "MULT-239",
              title: "导出权限",
              status: "flow_blocked",
            }),
          ],
        },
      ),
    );
    const metrics = managementMetrics(nodes);
    const filtered = filterManagementNodes(nodes, {
      ...DEFAULT_MANAGEMENT_QUERY,
      blocked: true,
    });
    expect(metrics.blocked).toBe(1);
    expect(filtered).toHaveLength(metrics.blocked);
  });
});
