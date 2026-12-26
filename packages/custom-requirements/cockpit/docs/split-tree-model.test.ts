// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Issue } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";
import { parseDocsCatalog } from "./model";
import {
  buildSplitTrees,
  findSplitNode,
  parentRequirementIdOf,
  scopeSplitTrees,
} from "./split-tree-model";

function requirementRow(
  overrides: Partial<WorkbenchRequirement> & { id: string; issueId: string },
): WorkbenchRequirement {
  return {
    title: overrides.id,
    group: "human",
    statusKey: "station_2",
    status: "客户调研",
    priority: "必达",
    specStatus: "draft",
    approvedGates: [],
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    ...overrides,
  };
}

const CATALOG = parseDocsCatalog({
  project_id: "p1",
  project_name: "项目一",
  exists: true,
  tree: {
    root_folder: { id: "f-root", title: "项目知识库" },
    project_folder: { id: "f-project", title: "项目一" },
    folders: {
      materials: { id: "f-materials", title: "01 原始素材" },
      knowledge: { id: "f-knowledge", title: "02 业务知识" },
      stages: { id: "f-stages", title: "03 阶段文档" },
      archive: { id: "f-archive", title: "04 复盘归档" },
    },
  },
  knowledge: [
    {
      key: "open_question",
      title: "待确认问题",
      prefix: "OQ",
      documents: [{ id: "doc-oq", title: "待确认问题", revision: 1 }],
      entries: [
        {
          id: "OQ-001",
          title: "L1 待确认",
          content: "待确认",
          source: "需求：REQ-A1",
          related_requirements: ["REQ-A1"],
          status: "待确认",
        },
        {
          id: "OQ-002",
          title: "L1 已确认",
          content: "已确认",
          source: "需求：REQ-A1",
          related_requirements: ["REQ-A1"],
          status: "已确认",
        },
        {
          id: "OQ-003",
          title: "L0 待确认",
          content: "待确认",
          source: "需求：REQ-A",
          related_requirements: ["REQ-A"],
          status: "待确认",
        },
      ],
    },
  ],
  stage_docs: [
    {
      doc_id: "doc-prd-l0",
      doc_title: "PRD - REQ-A 母需求",
      revision: 1,
      category: "PRD",
      project: "项目一",
      related_requirements: ["REQ-A"],
      version_note: "v1",
      source_knowledge_ids: [],
    },
    {
      doc_id: "doc-ued-l1",
      doc_title: "UED - REQ-A1 子需求一",
      revision: 1,
      category: "UED",
      project: "项目一",
      related_requirements: ["REQ-A1"],
      version_note: "v1",
      source_knowledge_ids: [],
      parent_requirement: "REQ-A",
      split_item: "REQ-A1",
    },
  ],
})!;

describe("L0→L1 split tree projection", () => {
  const pool = [
    requirementRow({ id: "REQ-A", issueId: "issue-a", title: "母需求", statusKey: "station_3" }),
    requirementRow({
      id: "REQ-A1",
      issueId: "issue-a1",
      title: "子需求一",
      parentIssueId: "issue-a",
      statusKey: "station_2",
    }),
    requirementRow({
      id: "REQ-A2",
      issueId: "issue-a2",
      title: "子需求二",
      parentIssueId: "issue-a",
      statusKey: "gate_4",
    }),
    requirementRow({ id: "REQ-B", issueId: "issue-b", title: "独立需求" }),
  ];

  it("nests direct child requirements under their L0 root and keeps standalone roots", () => {
    const trees = buildSplitTrees(pool, CATALOG);
    expect(trees.map((node) => node.requirement.id)).toEqual(["REQ-A", "REQ-B"]);
    expect(trees[0]?.level).toBe("L0");
    expect(trees[0]?.children.map((node) => node.requirement.id)).toEqual(["REQ-A1", "REQ-A2"]);
    expect(trees[0]?.children[0]?.level).toBe("L1");
    expect(trees[0]?.children[0]?.parentId).toBe("REQ-A");
    expect(trees[1]?.children).toEqual([]);
  });

  it("projects each node's gate, PRD/UED presence and pending confirmation count", () => {
    const trees = buildSplitTrees(pool, CATALOG);
    const root = trees[0]!;
    expect(root.nextGate).toBe("gate_3");
    expect(root.prd?.docId).toBe("doc-prd-l0");
    expect(root.ued).toBeNull();
    expect(root.pendingCount).toBe(1);

    const [childOne, childTwo] = root.children;
    expect(childOne?.nextGate).toBe("gate_2");
    expect(childOne?.prd).toBeNull();
    expect(childOne?.ued?.docId).toBe("doc-ued-l1");
    expect(childOne?.pendingCount).toBe(1);
    expect(childTwo?.nextGate).toBe("gate_4");
    expect(childTwo?.prd).toBeNull();
    expect(childTwo?.ued).toBeNull();
  });

  it("does not cross-match an L0 PRD to an L1 whose identifier shares its prefix", () => {
    const prefixPool = [
      requirementRow({ id: "REQ-1", issueId: "issue-1", title: "母" }),
      requirementRow({
        id: "REQ-10",
        issueId: "issue-10",
        title: "子",
        parentIssueId: "issue-1",
      }),
    ];
    const catalog = parseDocsCatalog({
      project_id: "p1",
      project_name: "项目一",
      exists: true,
      tree: {
        root_folder: { id: "f-root", title: "项目知识库" },
        folders: { stages: { id: "f-stages", title: "03 阶段文档" } },
      },
      stage_docs: [
        {
          doc_id: "doc-prd-req1",
          doc_title: "PRD - REQ-1 母需求",
          revision: 1,
          category: "PRD",
          project: "项目一",
          related_requirements: ["REQ-1"],
          version_note: "v1",
        },
      ],
    })!;
    const trees = buildSplitTrees(prefixPool, catalog);
    const root = trees[0]!;
    expect(root.prd?.docId).toBe("doc-prd-req1");
    expect(root.children[0]?.prd).toBeNull();
  });

  it("resolves parent requirement identifiers and ignores missing or self parents", () => {
    expect(parentRequirementIdOf(pool[1]!, pool)).toBe("REQ-A");
    expect(parentRequirementIdOf(pool[0]!, pool)).toBeNull();
    expect(
      parentRequirementIdOf(
        requirementRow({ id: "REQ-X", issueId: "issue-x", parentIssueId: "issue-x" }),
        pool,
      ),
    ).toBeNull();
    expect(
      parentRequirementIdOf(
        requirementRow({ id: "REQ-Y", issueId: "issue-y", parentIssueId: "missing" }),
        pool,
      ),
    ).toBeNull();
  });

  it("finds nodes by requirement identifier across the trees", () => {
    const trees = buildSplitTrees(pool, CATALOG);
    expect(findSplitNode(trees, "REQ-A1")?.requirement.title).toBe("子需求一");
    expect(findSplitNode(trees, "REQ-B")?.level).toBe("L0");
    expect(findSplitNode(trees, "REQ-MISSING")).toBeNull();
  });

  it("MULT-228: derives readable Chinese stage, real next action and no fake G2 for linear pipeline", () => {
    const linearRoot = requirementRow({
      id: "MULT-228",
      issueId: "issue-228",
      title: "线性研发流水线 需求",
      statusKey: "flow_design",
      status: "方案设计",
    });
    const trees = buildSplitTrees([linearRoot], null);
    const presentation = trees[0]!.presentation;
    expect(presentation.stageLabel).toBe("研发");
    expect(presentation.gate).toBeNull();
    expect(presentation.nextActionLabel).toBe("等待方案设计完成");
    expect(presentation.prdApplicable).toBe(false);
    expect(presentation.uedApplicable).toBe(false);
    expect(presentation.nodeKind).toBe("l1");
  });

  it("MULT-222: completed research L0 shows no fake gate or PRD/UED applicability", () => {
    const doneRoot = requirementRow({
      id: "MULT-222",
      issueId: "issue-222",
      title: "调研 oh-my-multica",
      statusKey: "done",
      status: "已完成",
      requirementType: "轻量",
      startPhase: "调研",
    });
    const trees = buildSplitTrees([doneRoot], null);
    const presentation = trees[0]!.presentation;
    expect(presentation.stageLabel).toBe("已交付");
    expect(presentation.gate).toBeNull();
    expect(presentation.nextActionLabel).toBeNull();
    expect(presentation.prdApplicable).toBe(false);
    expect(presentation.uedApplicable).toBe(false);
  });

  it("MULT-224: merges real child issues, labels rework nodes and avoids duplicates", () => {
    const doneRoot = requirementRow({
      id: "MULT-222",
      issueId: "issue-222",
      title: "调研 oh-my-multica",
      statusKey: "done",
      status: "已完成",
    });
    const childIssues = new Map<string, Issue[]>([
      [
        "issue-222",
        [
          {
            id: "issue-224",
            identifier: "MULT-224",
            title: "修复 MULT-222 门禁失败 #1",
            status: "done",
            status_name: "已完成",
            parent_issue_id: "issue-222",
            project_id: "p1",
          } as unknown as Issue,
          {
            // Same child already present in the requirement pool: must be deduped.
            id: "issue-225",
            identifier: "MULT-225",
            title: "已有 L1 子需求",
            status: "done",
            status_name: "已完成",
            parent_issue_id: "issue-222",
            project_id: "p1",
          } as unknown as Issue,
        ],
      ],
    ]);
    const poolL1 = requirementRow({
      id: "MULT-225",
      issueId: "issue-225",
      title: "已有 L1 子需求",
      parentIssueId: "issue-222",
      statusKey: "done",
      status: "已完成",
    });
    const trees = buildSplitTrees([doneRoot, poolL1], null, childIssues);
    expect(trees[0]!.children.map((child) => child.requirement.id)).toEqual([
      "MULT-225",
      "MULT-224",
    ]);
    const l1 = trees[0]!.children[0]!;
    expect(l1.presentation.nodeKind).toBe("l1");
    expect(l1.presentation.childKindLabel).toBeNull();
    const childIssue = trees[0]!.children[1]!;
    expect(childIssue.presentation.nodeKind).toBe("child_issue");
    expect(childIssue.presentation.childKindLabel).toBe("子 Issue（返工/修复）");
    expect(childIssue.presentation.stageLabel).toBe("已交付");
    expect(childIssue.presentation.gate).toBeNull();
    expect(childIssue.presentation.nextActionLabel).toBeNull();
  });
});

describe("scopeSplitTrees", () => {
  const trees = buildSplitTrees(
    [
      requirementRow({ id: "REQ-A", issueId: "issue-a", title: "母需求", statusKey: "station_3" }),
      requirementRow({
        id: "REQ-A1",
        issueId: "issue-a1",
        title: "子需求一",
        parentIssueId: "issue-a",
      }),
      requirementRow({ id: "REQ-B", issueId: "issue-b", title: "另一个母需求", statusKey: "station_3" }),
    ],
    CATALOG,
  );

  it("returns no tree without a selection so the sidebar never lists every requirement", () => {
    expect(scopeSplitTrees(trees, null)).toEqual([]);
    expect(scopeSplitTrees(trees, "")).toEqual([]);
    expect(scopeSplitTrees(trees, "REQ-MISSING")).toEqual([]);
  });

  it("keeps only the tree of the selected L0 root", () => {
    const scoped = scopeSplitTrees(trees, "REQ-A");
    expect(scoped).toHaveLength(1);
    expect(scoped[0]!.requirement.id).toBe("REQ-A");
    expect(scoped[0]!.children.map((child) => child.requirement.id)).toEqual(["REQ-A1"]);
  });

  it("keeps the owning root when an L1 child is selected", () => {
    const scoped = scopeSplitTrees(trees, "REQ-A1");
    expect(scoped).toHaveLength(1);
    expect(scoped[0]!.requirement.id).toBe("REQ-A");
  });

  it("matches a selected requirement by its issue UUID as well as its identifier", () => {
    const scoped = scopeSplitTrees(trees, "issue-b");
    expect(scoped).toHaveLength(1);
    expect(scoped[0]!.requirement.id).toBe("REQ-B");
  });
});
