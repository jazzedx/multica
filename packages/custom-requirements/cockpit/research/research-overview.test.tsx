// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RESEARCH_COPY } from "./copy";
import {
  KNOWLEDGE_COVERAGE_CATEGORIES,
  type KnowledgeCoverage,
  type KnowledgeCoverageCategory,
  type OutlineCoverageSummary,
} from "./coverage-model";
import { OUTLINE_GROUP_IDS, OUTLINE_GROUP_TITLES } from "./gap-model";
import type { ResearchOverviewModel } from "./overview-model";
import { ResearchOverview } from "./research-overview";

const copy = RESEARCH_COPY.overviewPage;

function outlineFixture(overrides: Partial<OutlineCoverageSummary> = {}): OutlineCoverageSummary {
  const groups = OUTLINE_GROUP_IDS.map((groupId) => ({
    groupId,
    group: OUTLINE_GROUP_TITLES[groupId],
    covered: 2,
    total: 3,
    percent: 67,
    items: [],
  }));
  return { covered: 18, total: 21, missing: 3, percent: 86, groups, ...overrides };
}

function coverageFixture(overrides: Partial<KnowledgeCoverage> = {}): KnowledgeCoverage {
  const categoryCoverage: KnowledgeCoverageCategory[] = KNOWLEDGE_COVERAGE_CATEGORIES.map(
    (category) => ({
      key: category.key,
      title: category.title,
      count: 1,
      confirmedCount: 1,
      pendingReviewCount: 0,
      state: "covered",
      covered: true,
    }),
  );
  return {
    state: "partial",
    percent: 33,
    coveredCategories: 2,
    categoryCount: 6,
    pendingReviewCategories: 1,
    missingCategories: ["business_term"],
    categoryCoverage,
    outline: outlineFixture(),
    refinement: {
      parsing: 0,
      parseFailed: 0,
      unextracted: 0,
      extracting: 0,
      extractionFailed: 0,
      notExtractable: 0,
      blocking: 0,
    },
    canShowFull: false,
    ...overrides,
  };
}

function overviewModel(overrides: Partial<ResearchOverviewModel> = {}): ResearchOverviewModel {
  const coverage = overrides.coverage ?? coverageFixture();
  return {
    empty: false,
    materialCount: 2,
    readyMaterialCount: 2,
    parsingMaterialCount: 0,
    failedMaterials: [],
    knowledgeCount: 4,
    confirmedKnowledgeCount: 1,
    candidateCount: 3,
    deliverableCount: 1,
    coverage,
    coveragePercent: coverage.percent,
    coveredCategories: coverage.coveredCategories,
    categoryCount: coverage.categoryCount,
    categoryCoverage: coverage.categoryCoverage,
    pendingCount: 2,
    pendingReviewCount: 2,
    conflictCount: 1,
    lastUpdatedAt: new Date(2026, 11, 27, 9, 5).toISOString(),
    knowledgeStates: { confirmed: 1, pendingReview: 2, conflict: 1, deprecated: 0 },
    requirementStates: { 候选: 1, 待确认: 0, 已确认: 1, 已排期: 1, 已实现: 0, 已拒绝: 0 },
    confirmedRequirementCount: 1,
    pending: { total: 3, candidateFacts: 2, conflicts: 1, customerConfirmations: 1 },
    outline: coverage.outline,
    todos: [],
    activity: [],
    ...overrides,
  };
}

const NOW = new Date(2026, 11, 27, 10, 0);

afterEach(() => cleanup());

describe("ResearchOverview header and flow", () => {
  it("shows the header subtitle, top actions and the three-layer flow bar", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        projectLeadName="张敏"
        model={overviewModel()}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
        now={NOW}
      />,
    );

    expect(screen.getByText(copy.title)).toBeTruthy();
    expect(document.querySelector("[data-overview-project]")?.textContent).toBe("项目一");
    expect(document.querySelector("[data-overview-lead]")?.textContent).toBe("张敏");
    expect(document.querySelector("[data-overview-updated]")?.textContent).toBe("今天 09:05");
    expect(document.querySelector("[data-overview-last-updated]")?.textContent).toBe("今天 09:05");
    expect(document.querySelector('[data-overview-action="import"]')?.textContent).toBe(
      copy.actionImport,
    );
    expect(document.querySelector('[data-overview-action="review"]')?.textContent).toBe(
      copy.actionReview(2),
    );

    expect(document.querySelector('[data-flow-step="materials"]')?.textContent).toContain(
      "材料",
    );
    expect(document.querySelector('[data-flow-step="materials"]')?.textContent).toContain(
      "2 份材料",
    );
    expect(document.querySelector('[data-flow-step="knowledge"]')?.textContent).toContain(
      "知识",
    );
    expect(document.querySelector('[data-flow-step="knowledge"]')?.textContent).toContain(
      "4 页（已确认 1）",
    );
    expect(document.querySelector('[data-flow-step="requirements"]')?.textContent).toContain(
      "需求",
    );
    expect(document.querySelector('[data-flow-step="requirements"]')?.textContent).toContain(
      "3 条（已确认 1）",
    );
    expect(document.querySelector('[data-flow-step="deliverables"]')).toBeNull();
    expect(document.querySelector("[data-overview-flow-hint]")?.textContent).toBe(copy.flowRelationHint);
  });

  it("falls back to a dash for missing lead and updated time", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ lastUpdatedAt: null })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
        now={NOW}
      />,
    );
    expect(document.querySelector("[data-overview-lead]")?.textContent).toBe("—");
    expect(document.querySelector("[data-overview-updated]")?.textContent).toBe("—");
    expect(document.body.textContent).not.toContain("NaN");
    expect(document.body.textContent).not.toContain("Invalid Date");
  });

  it("opens the material dialog and the review queue from the top actions", () => {
    const onSelectZone = vi.fn();
    const onAddMaterial = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel()}
        onSelectZone={onSelectZone}
        onAddMaterial={onAddMaterial}
      />,
    );
    fireEvent.click(document.querySelector('[data-overview-action="import"]') as HTMLElement);
    expect(onAddMaterial).toHaveBeenCalledTimes(1);
    fireEvent.click(document.querySelector('[data-overview-action="review"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge", { knowledgeView: "review" });
  });

  it("opens the matching zone from each flow step", () => {
    const onSelectZone = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel()}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );
    fireEvent.click(document.querySelector('[data-flow-step="materials"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("materials");
    fireEvent.click(document.querySelector('[data-flow-step="knowledge"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge");
    fireEvent.click(document.querySelector('[data-flow-step="requirements"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("requirements");
  });
});

describe("ResearchOverview stat cards", () => {
  it("uses the outline coverage as the primary value and shows 7 group bars", () => {
    const onSelectZone = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({
          coverage: coverageFixture({ outline: outlineFixture({ covered: 13, percent: 62 }) }),
        })}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );

    const card = document.querySelector('[data-overview-stat="coverage"]') as HTMLElement;
    expect(card.getAttribute("data-coverage-state")).toBe("partial");
    expect(card.getAttribute("data-coverage-degraded")).toBe("true");
    expect(card.querySelector("[data-overview-coverage-value]")?.textContent).toBe("62%");
    expect(card.querySelector("[data-overview-coverage-caption]")?.textContent).toBe(
      copy.coverageCaption(13, 21),
    );
    expect(card.querySelector("[data-overview-coverage-category]")?.textContent).toContain(
      "类别覆盖 2 / 6 类",
    );
    const bar = card.querySelector("[data-overview-coverage-bar]") as HTMLElement;
    expect(bar.style.width).toBe("62%");

    const groups = card.querySelectorAll("[data-outline-group]");
    expect(groups).toHaveLength(7);
    expect(card.querySelector('[data-outline-group="role_org"]')?.textContent).toContain("角色与组织");
    expect(card.querySelector('[data-outline-group="role_org"]')?.textContent).toContain("2/3");
    const groupBar = card.querySelector(
      '[data-outline-group="role_org"] [data-outline-group-bar]',
    ) as HTMLElement;
    expect(groupBar.style.width).toBe("67%");

    fireEvent.click(document.querySelector("[data-overview-coverage-main]") as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge");
    fireEvent.click(
      document.querySelector('[data-outline-group="process_asis"]') as HTMLElement,
    );
    expect(onSelectZone).toHaveBeenLastCalledWith("gaps", { gapView: "outline" });
  });

  it("shows 100% only in the complete state", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({
          coverage: coverageFixture({
            state: "complete",
            percent: 100,
            coveredCategories: 6,
            pendingReviewCategories: 0,
            missingCategories: [],
            outline: outlineFixture({ covered: 21, missing: 0, percent: 100 }),
            canShowFull: true,
          }),
        })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    const card = document.querySelector('[data-overview-stat="coverage"]') as HTMLElement;
    expect(card.getAttribute("data-coverage-state")).toBe("complete");
    expect(card.getAttribute("data-coverage-degraded")).toBe("false");
    expect(card.querySelector("[data-overview-coverage-value]")?.textContent).toBe("100%");
    expect(card.querySelector("[data-overview-coverage-caption]")?.textContent).toBe(
      copy.coverageCaption(21, 21),
    );
    const bar = card.querySelector("[data-overview-coverage-bar]") as HTMLElement;
    expect(bar.style.width).toBe("100%");
    expect(bar.className).toContain("bg-primary");
    expect(card.querySelector("[data-overview-coverage-full-rule]")?.textContent).toBe(
      copy.coverageFullRule,
    );
    expect(card.querySelector("[data-overview-coverage-pending]")).toBeNull();
  });

  it("degrades to 待提炼 without a percentage while materials are pending", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({
          coverage: coverageFixture({
            state: "pending",
            coveredCategories: 6,
            pendingReviewCategories: 0,
            canShowFull: false,
            refinement: {
              parsing: 1,
              parseFailed: 0,
              unextracted: 2,
              extracting: 0,
              extractionFailed: 0,
              notExtractable: 0,
              blocking: 3,
            },
            outline: outlineFixture({ covered: 21, missing: 0, percent: 100 }),
          }),
        })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    const card = document.querySelector('[data-overview-stat="coverage"]') as HTMLElement;
    expect(card.getAttribute("data-coverage-state")).toBe("pending");
    expect(card.getAttribute("data-coverage-degraded")).toBe("true");
    const value = card.querySelector("[data-overview-coverage-value]")?.textContent ?? "";
    expect(value).toBe(copy.coveragePending);
    expect(value).not.toContain("%");
    expect(value).not.toContain("100%");
    expect(card.querySelector("[data-overview-coverage-pending]")).toBeTruthy();
    const reason = card.querySelector("[data-overview-coverage-reason]")?.textContent ?? "";
    expect(reason).toContain("3 份素材未完成提炼");
    expect(reason).toContain("解析中 1");
    expect(reason).toContain("待提炼 2");
    expect((card.querySelector("[data-overview-coverage-bar]") as HTMLElement).style.width).toBe(
      "0%",
    );
  });

  it("shows the empty coverage state with a dash and zero bar", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({
          coverage: coverageFixture({
            state: "empty",
            percent: 0,
            coveredCategories: 0,
            categoryCount: 0,
            pendingReviewCategories: 0,
            missingCategories: [],
            categoryCoverage: [],
            outline: outlineFixture({ covered: 0, missing: 21, percent: 0 }),
            canShowFull: false,
          }),
        })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    const card = document.querySelector('[data-overview-stat="coverage"]') as HTMLElement;
    expect(card.getAttribute("data-coverage-state")).toBe("empty");
    expect(card.querySelector("[data-overview-coverage-value]")?.textContent).toBe("—");
    expect(card.querySelector("[data-overview-coverage-reason]")?.textContent).toBe(
      copy.coverageReasonEmpty,
    );
    expect((card.querySelector("[data-overview-coverage-bar]") as HTMLElement).style.width).toBe(
      "0%",
    );
    expect(card.querySelector("[data-overview-coverage-scope]")?.textContent).toContain("分母 0 类");
  });

  it("renders the pending card total, segments and jump targets", () => {
    const onSelectZone = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({
          pending: { total: 5, candidateFacts: 3, conflicts: 1, customerConfirmations: 3 },
          pendingReviewCount: 3,
        })}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );
    const card = document.querySelector('[data-overview-stat="pending"]') as HTMLElement;
    expect(card.textContent).toContain(copy.pendingTitle);
    expect(card.querySelector("[data-overview-pending-total]")?.textContent).toBe("5");
    expect(card.textContent).toContain("候选事实 3 · 冲突裁决 1 · 待客户确认 3（去重后 5）");

    fireEvent.click(card.querySelector('[data-overview-pending-link="review"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge", { knowledgeView: "review" });
    fireEvent.click(card.querySelector('[data-overview-pending-link="conflict"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge", { filter: "conflict" });
    fireEvent.click(card.querySelector('[data-overview-pending-link="customer"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("gaps", { gapSection: "customer" });
    fireEvent.click(card.querySelector("[data-overview-pending-main]") as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge", { knowledgeView: "review" });
  });

  it("renders knowledge and requirement state distributions", () => {
    const onSelectZone = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({
          knowledgeStates: { confirmed: 7, pendingReview: 4, conflict: 1, deprecated: 2 },
          requirementStates: { 候选: 2, 待确认: 2, 已确认: 1, 已排期: 1, 已实现: 0, 已拒绝: 0 },
        })}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );
    const knowledge = document.querySelector('[data-overview-stat="knowledge"]') as HTMLElement;
    expect(knowledge.querySelector("[data-overview-knowledge-total]")?.textContent).toBe("4");
    expect(knowledge.textContent).toContain("已确认 7 · 待核实 4 · 有冲突 1 · 已废弃 2");
    fireEvent.click(knowledge);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge");

    const requirements = document.querySelector(
      '[data-overview-stat="requirements"]',
    ) as HTMLElement;
    expect(requirements.querySelector("[data-overview-requirement-total]")?.textContent).toBe("3");
    expect(requirements.textContent).toContain(
      "候选 2 · 待确认 2 · 已确认 1 · 已排期 1 · 已实现 0 · 已拒绝 0",
    );
    fireEvent.click(requirements);
    expect(onSelectZone).toHaveBeenLastCalledWith("requirements");
  });
});

describe("ResearchOverview todos and activity", () => {
  it("renders all four todo kinds with their jump targets", () => {
    const onSelectZone = vi.fn();
    const todos: ResearchOverviewModel["todos"] = [
      {
        kind: "review",
        id: "review",
        count: 2,
        materialNames: ["访谈记录-03"],
        targetTitles: ["流程：收货入库", "术语：波次拣货"],
      },
      {
        kind: "conflict",
        id: "BR-001",
        entryId: "BR-001",
        entryTitle: "先进先出",
        materialName: "仓库作业手册",
        existingSummary: "按入库时间",
        incomingSummary: "按批号",
      },
      {
        kind: "material",
        id: "MAT-004",
        materialId: "MAT-004",
        materialName: "收货流程表单",
        parseError: "扫描件无法读取文本",
      },
      { kind: "gaps", id: "gaps", customerCount: 3, missingCount: 2, conflictCount: 1 },
    ];
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ todos })}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );

    const section = document.querySelector("[data-overview-todos]") as HTMLElement;
    expect(section.textContent).toContain(copy.todosTitle);
    expect(section.querySelector("[data-overview-todos-count]")?.textContent).toBe("3 项");

    const review = section.querySelector('[data-overview-todo="review"]') as HTMLElement;
    expect(review.textContent).toContain("AI 新抽取 2 条候选事实等你审核");
    expect(review.textContent).toContain("来自《访谈记录-03》");
    expect(review.textContent).toContain("涉及「流程：收货入库」、「术语：波次拣货」");
    fireEvent.click(review.querySelector("[data-overview-todo-action]") as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge", { knowledgeView: "review" });

    const conflict = section.querySelector('[data-overview-todo-id="BR-001"]') as HTMLElement;
    expect(conflict.textContent).toContain("「先进先出」与《仓库作业手册》有冲突");
    expect(conflict.textContent).toContain("本侧：按入库时间");
    expect(conflict.textContent).toContain("来源侧：按批号");
    fireEvent.click(conflict.querySelector("[data-overview-todo-action]") as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge", { filter: "conflict" });

    const material = section.querySelector('[data-overview-todo-id="MAT-004"]') as HTMLElement;
    expect(material.textContent).toContain("《收货流程表单》解析失败");
    expect(material.textContent).toContain("扫描件无法读取文本");
    fireEvent.click(material.querySelector("[data-overview-todo-action]") as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("materials", {
      materialStatus: "failed",
      material: "MAT-004",
    });

    const gaps = section.querySelector('[data-overview-todo="gaps"]') as HTMLElement;
    expect(gaps.textContent).toContain("3 个待客户确认问题 · 2 个提纲缺失项");
    expect(gaps.textContent).toContain("可生成下一轮访谈追问清单");
    fireEvent.click(gaps.querySelector("[data-overview-todo-action]") as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("gaps");
  });

  it("caps material todos at three and offers a view-all link", () => {
    const onSelectZone = vi.fn();
    const todos: ResearchOverviewModel["todos"] = ["MAT-001", "MAT-002", "MAT-003", "MAT-004"].map(
      (id) => ({
        kind: "material" as const,
        id,
        materialId: id,
        materialName: id,
        parseError: "",
      }),
    );
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ todos })}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );
    const rows = document.querySelectorAll('[data-overview-todo="material"]');
    expect(rows).toHaveLength(3);
    expect(document.querySelector('[data-overview-todo-id="MAT-004"]')).toBeNull();
    expect(screen.getAllByText(copy.todoMaterialFallbackError)).toHaveLength(3);
    fireEvent.click(document.querySelector("[data-overview-todo-view-all]") as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("materials", { materialStatus: "failed" });
  });

  it("shows the empty todo hint when there is nothing to process", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ todos: [] })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-overview-todos]")?.textContent).toContain(copy.todoEmpty);
  });

  it("renders the recent activity feed with relative times and an empty hint", () => {
    const { unmount } = render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({
          activity: [
            {
              id: "k1",
              at: new Date(2026, 11, 27, 10, 40).toISOString(),
              kind: "knowledge",
              actor: "张敏",
              action: "确认",
              subject: "「术语：波次拣货」",
              result: "已确认",
            },
            {
              id: "r1",
              at: new Date(2026, 11, 26, 15, 0).toISOString(),
              kind: "requirement",
              action: "需求状态",
              subject: "REQ-004「支持按波次批量拣货」",
              result: "候选 → 待确认",
            },
            {
              id: "m1",
              at: new Date(2026, 11, 20, 8, 0).toISOString(),
              kind: "material",
              action: "材料",
              subject: "《收货流程表单.pdf》",
              result: "解析失败",
            },
            {
              id: "m2",
              at: new Date(2025, 11, 1, 8, 0).toISOString(),
              kind: "material",
              action: "材料",
              subject: "《旧材料.pdf》",
              result: "已解析",
            },
          ],
        })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
        now={NOW}
      />,
    );

    const items = document.querySelectorAll("[data-activity-item]");
    expect(items).toHaveLength(4);
    expect(items[0]?.textContent).toContain("10:40");
    expect(items[0]?.textContent).toContain("张敏 确认：「术语：波次拣货」 → 已确认");
    expect(items[0]?.getAttribute("data-activity-kind")).toBe("knowledge");
    expect(items[1]?.textContent).toContain("昨天");
    expect(items[1]?.textContent).toContain("需求状态：REQ-004「支持按波次批量拣货」 → 候选 → 待确认");
    expect(items[2]?.textContent).toContain("12-20");
    expect(items[3]?.textContent).toContain("2025-12-01");
    unmount();

    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ activity: [] })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-overview-activity]")?.textContent).toContain(
      copy.activityEmpty,
    );
  });
});

describe("ResearchOverview empty state", () => {
  it("renders the prototype empty state with two start paths and the callout", () => {
    const onAddMaterial = vi.fn();
    const onStartWithOutline = vi.fn();
    const onOpenDocsWorkbench = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ empty: true, todos: [], activity: [] })}
        onSelectZone={vi.fn()}
        onAddMaterial={onAddMaterial}
        onStartWithOutline={onStartWithOutline}
        onOpenDocsWorkbench={onOpenDocsWorkbench}
      />,
    );

    expect(document.querySelector("[data-overview-empty]")).toBeTruthy();
    expect(screen.getByText(copy.emptyTitle)).toBeTruthy();
    expect(screen.getByText(copy.emptyHint)).toBeTruthy();
    expect(document.querySelector('[data-overview-stat="coverage"]')).toBeNull();
    expect(document.querySelector('[data-empty-path="import"]')?.textContent).toContain(
      copy.emptyPathImportChip,
    );
    expect(document.querySelector('[data-empty-path="outline"]')?.textContent).toContain(
      copy.emptyPathOutlineChip,
    );

    fireEvent.click(screen.getByRole("button", { name: copy.emptyAddMaterial }));
    expect(onAddMaterial).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: copy.emptyStartWithOutline }));
    expect(onStartWithOutline).toHaveBeenCalledTimes(1);

    const callout = document.querySelector("[data-empty-callout]") as HTMLElement;
    expect(callout.textContent).toContain(copy.emptyCalloutProject);
    fireEvent.click(callout.querySelector("[data-empty-docs-link]") as HTMLElement);
    expect(onOpenDocsWorkbench).toHaveBeenCalledTimes(1);
  });

  it("falls back to the gaps outline view when no outline handler is supplied", () => {
    const onSelectZone = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ empty: true })}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: copy.emptyStartWithOutline }));
    expect(onSelectZone).toHaveBeenCalledWith("gaps", { gapView: "outline" });
  });

  it("shows the refinement notice with counts and jumps to the materials zone", () => {
    const onSelectZone = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({
          refinement: {
            readyCount: 5,
            extractedCount: 1,
            draftPendingCount: 0,
            extractingCount: 1,
            failedRetryableCount: 2,
            failedManualCount: 1,
            unextractedReadyCount: 1,
            notExtractableCount: 0,
            parseFailedCount: 0,
            parsingCount: 0,
          },
        })}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );
    const notice = document.querySelector("[data-overview-refinement]") as HTMLElement;
    expect(notice).toBeTruthy();
    expect(notice.textContent).toContain(RESEARCH_COPY.refinementNotice.overviewTitle(5));
    expect(notice.querySelector("[data-overview-refinement-unextracted]")?.textContent).toContain("1");
    expect(notice.querySelector("[data-overview-refinement-extracting]")?.textContent).toContain("1");
    expect(notice.querySelector("[data-overview-refinement-failed]")?.textContent).toContain("可重试 2");
    expect(notice.querySelector("[data-overview-refinement-failed]")?.textContent).toContain("需人工 1");
    fireEvent.click(notice.querySelector("[data-overview-refinement-go]") as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("materials");
  });

  it("hides the refinement notice when nothing is pending", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel()}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-overview-refinement]")).toBeNull();
  });
});
