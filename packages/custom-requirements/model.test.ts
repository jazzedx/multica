// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Issue, IssueProperty, Label } from "@multica/core/types";
import {
  acceptanceCoverage,
  coverageReport,
  featureListProblems,
  firstDocMention,
  isRequirementIssue,
  parseAcceptanceCriteria,
  parseSourceTrace,
  parseTraceRefs,
  prdDocContent,
  prdDocIdOf,
  prdDocTitle,
  requirementCoverage,
  requirementDescription,
  requirementListProblems,
  requirementMetaFromIssue,
  requirementPropertyValues,
  researchDocContent,
  researchDocTitle,
  resolveRequirementLabels,
  resolveRequirementProperties,
  sourceLabelName,
  subIssueCoverage,
  type RequirementDraft,
} from "./model";

const draft: RequirementDraft = {
  title: "导出报表",
  priority: "high",
  source: "客户",
  targetVersion: "v2.4",
  researchTitle: "客户访谈",
};

function issue(over: Partial<Issue>): Issue {
  return {
    id: "issue-1",
    identifier: "MUL-1",
    status: "todo",
    ...over,
  } as Issue;
}

function property(over: Partial<IssueProperty>): IssueProperty {
  return {
    id: "prop-1",
    name: "类型",
    type: "select",
    config: {},
    ...over,
  } as IssueProperty;
}

describe("titles and label names", () => {
  it("derives the PRD and research doc titles from the requirement title", () => {
    expect(prdDocTitle(draft)).toBe("导出报表 PRD");
    expect(researchDocTitle(draft)).toBe("客户访谈");
  });

  it("falls back to the requirement title when no research title is given", () => {
    expect(researchDocTitle({ ...draft, researchTitle: "" })).toBe("导出报表 调研");
  });

  it("names the source label the way the seeded catalog does", () => {
    expect(sourceLabelName("客户")).toBe("来源:客户");
    expect(sourceLabelName("用户反馈")).toBe("来源:用户反馈");
  });
});

describe("doc content", () => {
  it("links the research doc to the PRD that cites it", () => {
    const content = researchDocContent(draft, prdDocTitle(draft), "doc-prd");
    expect(content).toContain("# 客户访谈 原始调研记录");
    expect(content).toContain("- 来源：客户");
    expect(content).toContain("[导出报表 PRD](mention://doc/doc-prd)");
    expect(content).toContain("## 可信度与局限");
  });

  it("leaves the research doc's PRD link empty until a PRD exists", () => {
    const content = researchDocContent(draft, prdDocTitle(draft), null);
    expect(content).not.toContain("mention://doc/");
  });

  it("links the PRD to its research doc and requirement issue", () => {
    const content = prdDocContent(draft, "doc-research", "MUL-7");
    expect(content).toContain("# 导出报表 PRD");
    expect(content).toContain("[客户访谈](mention://doc/doc-research)");
    expect(content).toContain("[MUL-7](mention://issue/MUL-7)");
    expect(content).toContain("## 验收标准");
    expect(content).toContain("- [ ] 标准 1");
  });

  it("keeps the PRD's mention slots empty before the links exist", () => {
    const content = prdDocContent(draft, null, null);
    expect(content).not.toContain("mention://");
  });

  it("writes the requirement description with the PRD link and source", () => {
    const description = requirementDescription(draft, prdDocTitle(draft), "doc-prd");
    expect(description).toContain("[导出报表 PRD](mention://doc/doc-prd)");
    expect(description).toContain("来源：客户");
    expect(description).toContain("目标版本：v2.4");
  });

  it("omits an empty target version", () => {
    const description = requirementDescription({ ...draft, targetVersion: "" }, "PRD", "doc-prd");
    expect(description).not.toContain("目标版本");
  });
});

describe("label and property resolution", () => {
  const labels: Label[] = [
    { id: "l-req", name: "需求", color: "#3b82f6" } as Label,
    { id: "l-customer", name: "来源:客户", color: "#6b7280" } as Label,
    { id: "l-other", name: "来源:其他", color: "#6b7280" } as Label,
  ];

  it("finds the requirement and source labels", () => {
    expect(resolveRequirementLabels(labels, "客户")).toEqual({
      requirement: "l-req",
      source: "l-customer",
    });
  });

  it("reports a missing label instead of guessing one", () => {
    expect(resolveRequirementLabels(labels, "工单")).toEqual({
      requirement: "l-req",
      source: undefined,
    });
    expect(resolveRequirementLabels([], "客户")).toEqual({
      requirement: undefined,
      source: undefined,
    });
  });

  const definitions: IssueProperty[] = [
    property({
      id: "p-type",
      name: "类型",
      type: "select",
      config: {
        options: [
          { id: "o-req", name: "需求", color: "#3b82f6" },
          { id: "o-task", name: "任务", color: "#6b7280" },
        ],
      },
    }),
    property({
      id: "p-source",
      name: "来源",
      type: "select",
      config: { options: [{ id: "o-customer", name: "客户", color: "#6b7280" }] },
    }),
    property({ id: "p-version", name: "目标版本", type: "text" }),
  ];

  it("resolves the seeded property definitions and option ids", () => {
    expect(resolveRequirementProperties(definitions, "客户")).toEqual({
      typePropertyId: "p-type",
      typeOptionId: "o-req",
      sourcePropertyId: "p-source",
      sourceOptionId: "o-customer",
      targetVersionPropertyId: "p-version",
      requirementTypePropertyId: undefined,
      requirementTypeOptionIds: undefined,
      startPhasePropertyId: undefined,
      startPhaseOptionIds: undefined,
      levelPropertyId: undefined,
      levelOptionIds: undefined,
      requirementStatePropertyId: undefined,
      requirementStateOptionIds: undefined,
      confirmerPropertyId: undefined,
      confirmerOptionIds: undefined,
    });
  });

  it("leaves a property unset when the workspace has none", () => {
    expect(resolveRequirementProperties([], "客户")).toEqual({
      typePropertyId: undefined,
      typeOptionId: undefined,
      sourcePropertyId: undefined,
      sourceOptionId: undefined,
      targetVersionPropertyId: undefined,
      requirementTypePropertyId: undefined,
      requirementTypeOptionIds: undefined,
      startPhasePropertyId: undefined,
      startPhaseOptionIds: undefined,
      levelPropertyId: undefined,
      levelOptionIds: undefined,
      requirementStatePropertyId: undefined,
      requirementStateOptionIds: undefined,
      confirmerPropertyId: undefined,
      confirmerOptionIds: undefined,
    });
  });

  it("writes property values only for the definitions that exist", () => {
    expect(
      requirementPropertyValues(resolveRequirementProperties(definitions, "客户"), "v2.4"),
    ).toEqual({
      "p-type": "o-req",
      "p-source": "o-customer",
      "p-version": "v2.4",
    });
    expect(requirementPropertyValues(resolveRequirementProperties([], "客户"), "v2.4")).toEqual({});
  });

  it("skips an empty target version", () => {
    expect(
      requirementPropertyValues(resolveRequirementProperties(definitions, "客户"), ""),
    ).toEqual({ "p-type": "o-req", "p-source": "o-customer" });
  });

  const levelDefinitions: IssueProperty[] = [
    property({
      id: "p-level",
      name: "需求层级",
      type: "select",
      config: {
        options: [
          { id: "o-l0", name: "L0 包需求", color: "#3b82f6" },
          { id: "o-l1", name: "L1 Feature/Story", color: "#0ea5e9" },
          { id: "o-l2", name: "L2 Task", color: "#6b7280" },
        ],
      },
    }),
  ];

  it("resolves requirement level options and writes the selected level", () => {
    const ids = resolveRequirementProperties(levelDefinitions, "客户");
    expect(ids.levelPropertyId).toBe("p-level");
    expect(ids.levelOptionIds).toEqual({ L0: "o-l0", L1: "o-l1", L2: "o-l2" });
    expect(requirementPropertyValues(ids, "", { level: "L0" })).toEqual({ "p-level": "o-l0" });
    expect(requirementPropertyValues(resolveRequirementProperties([], "客户"), "", { level: "L0" })).toEqual({});
  });

  const requirementLayerDefinitions: IssueProperty[] = [
    property({
      id: "p-state",
      name: "需求状态",
      type: "select",
      config: {
        options: [
          { id: "o-candidate", name: "候选", color: "#3b82f6" },
          { id: "o-pending", name: "待确认", color: "#6b7280" },
          { id: "o-confirmed", name: "已确认", color: "#6b7280" },
        ],
      },
    }),
    property({
      id: "p-confirmer",
      name: "确认人",
      type: "select",
      config: {
        options: [
          { id: "o-customer", name: "客户", color: "#6b7280" },
          { id: "o-internal", name: "内部", color: "#6b7280" },
        ],
      },
    }),
  ];

  it("resolves 需求状态 / 确认人 options and writes 候选 by default", () => {
    const ids = resolveRequirementProperties(requirementLayerDefinitions, "客户");
    expect(ids.requirementStatePropertyId).toBe("p-state");
    expect(ids.requirementStateOptionIds).toEqual({
      候选: "o-candidate",
      待确认: "o-pending",
      已确认: "o-confirmed",
    });
    expect(ids.confirmerPropertyId).toBe("p-confirmer");
    expect(ids.confirmerOptionIds).toEqual({ 客户: "o-customer", 内部: "o-internal" });
    expect(requirementPropertyValues(ids, "")).toEqual({ "p-state": "o-candidate" });
    expect(
      requirementPropertyValues(ids, "", { requirementState: "已确认", confirmer: "内部" }),
    ).toEqual({ "p-state": "o-confirmed", "p-confirmer": "o-internal" });
  });

  it("skips 需求状态 / 确认人 when the workspace has no such properties", () => {
    expect(requirementPropertyValues(resolveRequirementProperties([], "客户"), "")).toEqual({});
  });

  it("reads the stored requirement level and reports when it is absent", () => {
    expect(
      requirementMetaFromIssue(
        { properties: { "p-level": "o-l1" } } as unknown as Pick<Issue, "properties">,
        levelDefinitions,
      ),
    ).toMatchObject({ level: "L1", hasLevelValue: true });
    expect(
      requirementMetaFromIssue(
        { properties: { "p-level": "unknown-option" } } as unknown as Pick<Issue, "properties">,
        levelDefinitions,
      ),
    ).toMatchObject({ level: null, hasLevelValue: false });
    expect(requirementMetaFromIssue({ properties: {} } as Pick<Issue, "properties">, [])).toMatchObject({
      level: null,
      hasLevelValue: false,
    });
  });
});

describe("sub-issue coverage", () => {
  it("counts done sub-issues over the total", () => {
    const coverage = subIssueCoverage([
      issue({ id: "a", status: "done" }),
      issue({ id: "b", status: "in_progress" }),
      issue({ id: "c", status: "todo" }),
    ]);
    expect(coverage).toEqual({ total: 3, done: 1, ratio: 1 / 3 });
  });

  it("trusts the server status category over the status key", () => {
    const coverage = subIssueCoverage([
      issue({ id: "a", status: "shipped", status_category: "done" }),
      issue({ id: "b", status: "done", status_category: "started" }),
    ]);
    expect(coverage).toEqual({ total: 2, done: 1, ratio: 0.5 });
  });

  it("does not count a cancelled sub-issue as done", () => {
    expect(subIssueCoverage([issue({ status: "cancelled" })])).toEqual({
      total: 1,
      done: 0,
      ratio: 0,
    });
  });

  it("reports zero ratio for a requirement without sub-issues", () => {
    expect(subIssueCoverage([])).toEqual({ total: 0, done: 0, ratio: 0 });
  });
});

describe("acceptance criteria", () => {
  const prd = `# 导出报表 PRD

## 验收标准

- [ ] 支持按时间范围导出 [MUL-2](mention://issue/MUL-2)
- [x] 导出失败有提示 [MUL-3](mention://issue/MUL-3) [MUL-4](mention://issue/MUL-4)
- [ ] 权限校验

## 决策记录

- [ ] 这不是验收标准 [MUL-9](mention://issue/MUL-9)
`;

  it("reads only the checklist under 验收标准", () => {
    const criteria = parseAcceptanceCriteria(prd);
    expect(criteria).toHaveLength(3);
    expect(criteria[0]!.text).toBe("支持按时间范围导出");
    expect(criteria[0]!.refs).toEqual(["MUL-2"]);
    expect(criteria[1]!.checked).toBe(true);
    expect(criteria[1]!.refs).toEqual(["MUL-3", "MUL-4"]);
    expect(criteria[2]!.refs).toEqual([]);
  });

  it("returns nothing when the PRD has no acceptance section", () => {
    expect(parseAcceptanceCriteria("# PRD\n\n## 背景\n")).toEqual([]);
  });

  it("matches mentioned requirement items by identifier and by id", () => {
    const requirements = [
      issue({ id: "uuid-2", identifier: "MUL-2", status: "done" }),
      issue({ id: "uuid-3", identifier: "MUL-3", status: "todo" }),
      issue({ id: "uuid-4", identifier: "MUL-4", status: "done" }),
    ];
    const items = acceptanceCoverage(parseAcceptanceCriteria(prd), requirements);

    expect(items[0]).toMatchObject({ covered: true, done: true });
    expect(items[1]).toMatchObject({ covered: true, done: false });
    expect(items[2]).toMatchObject({ covered: false, done: false, requirements: [] });
  });

  it("keeps a criterion uncovered when it mentions an issue that is not a requirement item", () => {
    const items = acceptanceCoverage(parseAcceptanceCriteria(prd), []);
    expect(items.every((item) => !item.covered)).toBe(true);
  });

  it("does not count a task mention as coverage", () => {
    // MUL-9 is an implementation task, not a second-level requirement item.
    const items = acceptanceCoverage(parseAcceptanceCriteria(prd), [
      issue({ id: "uuid-9", identifier: "MUL-9", status: "done" }),
    ]);
    expect(items.every((item) => !item.covered)).toBe(true);
  });
});

describe("requirement item coverage", () => {
  const criteria = parseAcceptanceCriteria(`# PRD

## 验收标准

- [ ] 支持按时间范围导出 [MUL-2](mention://issue/MUL-2)
- [ ] 支持导出失败提示 [MUL-3](mention://issue/MUL-3)
`);

  it("marks a requirement item covered when a criterion mentions it", () => {
    const items = requirementCoverage(criteria, [
      issue({ id: "uuid-2", identifier: "MUL-2" }),
      issue({ id: "uuid-4", identifier: "MUL-4" }),
    ]);
    expect(items).toEqual([
      { issue: expect.objectContaining({ identifier: "MUL-2" }), criteria: ["支持按时间范围导出"], covered: true },
      { issue: expect.objectContaining({ identifier: "MUL-4" }), criteria: [], covered: false },
    ]);
  });

  it("lists every criterion that mentions the item", () => {
    const items = requirementCoverage(criteria, [issue({ id: "uuid-3", identifier: "MUL-3" })]);
    expect(items[0]!.criteria).toEqual(["支持导出失败提示"]);
  });

  it("keeps the order of the requirement items it was given", () => {
    const items = requirementCoverage(criteria, [
      issue({ id: "uuid-4", identifier: "MUL-4" }),
      issue({ id: "uuid-2", identifier: "MUL-2" }),
    ]);
    expect(items.map((item) => item.issue.identifier)).toEqual(["MUL-4", "MUL-2"]);
  });
});

describe("coverage report", () => {
  const criteria = parseAcceptanceCriteria(`# PRD

## 验收标准

- [ ] 支持按时间范围导出 [MUL-2](mention://issue/MUL-2)
- [ ] 权限校验
`);
  const requirements = [
    issue({ id: "uuid-2", identifier: "MUL-2", status: "todo" }),
    issue({ id: "uuid-3", identifier: "MUL-3", status: "done" }),
  ];

  it("judges coverage on requirement items and completion on tasks", () => {
    const report = coverageReport(criteria, requirements, [
      issue({ id: "task-1", status: "done" }),
      issue({ id: "task-2", status: "todo" }),
    ]);

    expect(report.criteria.map((item) => item.covered)).toEqual([true, false]);
    expect(report.requirements.map((item) => item.covered)).toEqual([true, false]);
    // Two tasks, one done — unrelated to the requirement items' own statuses.
    expect(report.tasks).toEqual({ total: 2, done: 1, ratio: 0.5 });
  });

  it("reports zero task completion when there are no tasks", () => {
    expect(coverageReport(criteria, requirements, []).tasks).toEqual({
      total: 0,
      done: 0,
      ratio: 0,
    });
  });
});

describe("requirement detection", () => {
  it("reads the PRD doc id out of an issue description", () => {
    expect(prdDocIdOf("PRD：[导出报表 PRD](mention://doc/doc-prd)")).toBe("doc-prd");
    expect(prdDocIdOf("PRD：[导出报表 PRD](mention://doc/doc-prd)\n来源：客户")).toBe("doc-prd");
  });

  it("reports no PRD when the description links none", () => {
    expect(prdDocIdOf("只有文字")).toBeNull();
    expect(prdDocIdOf(null)).toBeNull();
  });

  it("recognizes a requirement by its 需求 label", () => {
    expect(isRequirementIssue([{ id: "l", name: "需求" } as Label])).toBe(true);
    expect(isRequirementIssue([{ id: "l", name: "来源:客户" } as Label])).toBe(false);
    expect(isRequirementIssue([])).toBe(false);
    expect(isRequirementIssue(undefined)).toBe(false);
  });
});

describe("doc links", () => {
  it("reads the first doc a text links to", () => {
    expect(
      firstDocMention("调研简报：[简报](mention://doc/doc-brief)\nPRD：[x](mention://doc/d)"),
    ).toEqual({ id: "doc-brief", title: "简报" });
    expect(firstDocMention("没有链接")).toBeNull();
    expect(firstDocMention(null)).toBeNull();
  });
});

function treeIssue(
  over: Partial<Issue> & { id: string; identifier: string },
): Issue {
  return {
    title: "特性",
    status: "todo",
    status_category: "unstarted",
    parent_issue_id: null,
    ...over,
  } as Issue;
}

describe("feature list checks", () => {
  const rootId = "root-1";

  it("accepts a non-empty list of direct children", () => {
    const children = [
      treeIssue({ id: "f1", identifier: "MUL-101", parent_issue_id: rootId }),
      treeIssue({ id: "f2", identifier: "MUL-102", parent_issue_id: rootId }),
    ];
    expect(featureListProblems(children, rootId)).toEqual([]);
  });

  it("reports an empty list", () => {
    expect(featureListProblems([], rootId)).toEqual([
      "特性清单为空：请先创建一级特性子 Issue",
    ]);
  });

  it("reports a child that is not hanging under the requirement", () => {
    const children = [treeIssue({ id: "f1", identifier: "MUL-101", parent_issue_id: "other" })];
    expect(featureListProblems(children, rootId)[0]).toContain("MUL-101");
  });

  it("reports a feature that carries features of its own", () => {
    const children = [
      treeIssue({ id: "f1", identifier: "MUL-101", parent_issue_id: rootId }),
      treeIssue({ id: "f2", identifier: "MUL-102", parent_issue_id: "f1" }),
    ];
    expect(featureListProblems(children, rootId).join("")).toContain("只能有一级");
  });
});

describe("requirement list checks", () => {
  const features = [
    { id: "f1", identifier: "MUL-101", title: "支付", parent_issue_id: "root-1" },
    { id: "f2", identifier: "MUL-102", title: "退款", parent_issue_id: "root-1" },
  ];

  it("accepts second-level requirements that hang under a feature", () => {
    const requirements = [
      { id: "r1", identifier: "MUL-201", title: "支付风控", parent_issue_id: "f1" },
      { id: "r2", identifier: "MUL-202", title: "退款审核", parent_issue_id: "f2" },
    ];
    expect(requirementListProblems(features, requirements)).toEqual([]);
  });

  it("reports an empty requirement list", () => {
    expect(requirementListProblems(features, [])).toEqual([
      "需求清单为空：请先把特性拆成二级需求",
    ]);
  });

  it("reports a requirement that is not hanging under a feature", () => {
    const requirements = [
      { id: "r1", identifier: "MUL-201", title: "支付风控", parent_issue_id: "root-1" },
    ];
    expect(requirementListProblems(features, requirements).join("")).toContain("MUL-201");
  });

  it("reports a requirement nested under another requirement", () => {
    const requirements = [
      { id: "r1", identifier: "MUL-201", title: "支付风控", parent_issue_id: "f1" },
      { id: "r2", identifier: "MUL-202", title: "风控规则", parent_issue_id: "r1" },
    ];
    expect(requirementListProblems(features, requirements).join("")).toContain(
      "只能挂在一级特性下",
    );
  });

  it("reports a feature that has no requirement yet", () => {
    const requirements = [
      { id: "r1", identifier: "MUL-201", title: "支付风控", parent_issue_id: "f1" },
    ];
    expect(requirementListProblems(features, requirements).join("")).toContain("MUL-102");
  });
});

describe("source trace reference parsing", () => {
  it("extracts canonical ids from bare, anchored and mention-wrapped items", () => {
    const description = [
      "## 来源追溯",
      "",
      "- 来源：内部",
      "- 素材：MAT-003（[MAT-003 互联网调研：AI 原生研发全链路与 FDE 控制台对标](mention://doc/86aa9464-7527-42bc-8c3a-5f183f7eea89)）",
      "- 知识条目：[BR-001 退货规则](mention://doc/doc-br) 说明、OQ-003",
    ].join("\n");
    const trace = parseSourceTrace(description);
    expect(trace.present).toBe(true);
    expect(trace.materials).toEqual(["MAT-003"]);
    expect(trace.materialRefs?.[0]).toEqual({
      id: "MAT-003",
      label:
        "MAT-003（[MAT-003 互联网调研：AI 原生研发全链路与 FDE 控制台对标](mention://doc/86aa9464-7527-42bc-8c3a-5f183f7eea89)）",
      docId: "86aa9464-7527-42bc-8c3a-5f183f7eea89",
    });
    expect(trace.knowledge).toEqual(["BR-001", "OQ-003"]);
  });

  it("keeps original labels per item while deduping canonical ids", () => {
    expect(parseTraceRefs("mat-004#p-12、MAT-005, MAT-005")).toEqual([
      { id: "MAT-004", label: "mat-004#p-12", docId: "" },
      { id: "MAT-005", label: "MAT-005", docId: "" },
    ]);
    const trace = parseSourceTrace("## 来源追溯\n\n- 素材：MAT-001#p-03、MAT-001");
    expect(trace.materials).toEqual(["MAT-001"]);
    expect(trace.materialRefs?.map((ref) => [ref.id, ref.label])).toEqual([
      ["MAT-001", "MAT-001#p-03"],
      ["MAT-001", "MAT-001"],
    ]);
  });

  it("falls back to the original text when no canonical id is present", () => {
    expect(parseTraceRefs("访谈纪要（[原文](mention://doc/doc-old)）")).toEqual([
      {
        id: "访谈纪要（[原文](mention://doc/doc-old)）",
        label: "访谈纪要（[原文](mention://doc/doc-old)）",
        docId: "doc-old",
      },
    ]);
  });
});
