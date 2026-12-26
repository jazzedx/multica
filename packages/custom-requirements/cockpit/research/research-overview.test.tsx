// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RESEARCH_COPY } from "./copy";
import type { ResearchOverviewModel } from "./overview-model";
import { ResearchOverview } from "./research-overview";

function overviewModel(overrides: Partial<ResearchOverviewModel> = {}): ResearchOverviewModel {
  return {
    empty: false,
    materialCount: 2,
    readyMaterialCount: 2,
    parsingMaterialCount: 0,
    failedMaterials: [],
    refinement: {
      readyCount: 2,
      extractedCount: 2,
      draftPendingCount: 0,
      extractingCount: 0,
      failedRetryableCount: 0,
      failedManualCount: 0,
      unextractedReadyCount: 0,
      notExtractableCount: 0,
      parseFailedCount: 0,
      parsingCount: 0,
    },
    knowledgeCount: 4,
    confirmedKnowledgeCount: 1,
    candidateCount: 3,
    deliverableCount: 1,
    coveragePercent: 33,
    coveredCategories: 2,
    categoryCount: 6,
    categoryCoverage: [],
    pendingCount: 2,
    pendingReviewCount: 2,
    conflictCount: 1,
    lastUpdatedAt: "2026-12-05T10:00:00Z",
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("ResearchOverview", () => {
  it("shows the project name, the four counters and the flow bar", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel()}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );

    expect(screen.getByText(RESEARCH_COPY.overviewPage.title)).toBeTruthy();
    expect(screen.getByText("项目一")).toBeTruthy();

    expect(document.querySelector('[data-overview-stat="coverage"]')?.textContent).toContain("33%");
    expect(document.querySelector('[data-overview-stat="coverage"]')?.textContent).toContain("2 / 6");
    expect(document.querySelector('[data-overview-stat="pending"]')?.textContent).toContain("2");
    expect(document.querySelector('[data-overview-stat="conflict"]')?.textContent).toContain("1");
    expect(document.querySelector('[data-overview-stat="requirements"]')?.textContent).toContain("3");

    expect(document.querySelector('[data-flow-step="materials"]')?.textContent).toContain("2");
    expect(document.querySelector('[data-flow-step="knowledge"]')?.textContent).toContain("1/4");
    expect(document.querySelector('[data-flow-step="requirements"]')?.textContent).toContain("3");
    expect(document.querySelector('[data-flow-step="deliverables"]')?.textContent).toContain("1");
  });

  it("draws the coverage bar at the coverage percent", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ coveragePercent: 50 })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    const bar = document.querySelector("[data-overview-coverage-bar]") as HTMLElement;
    expect(bar.style.width).toBe("50%");
  });

  it("opens the matching zone from every stat card and flow step", () => {
    const onSelectZone = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel()}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );

    fireEvent.click(document.querySelector('[data-overview-stat="coverage"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge");

    fireEvent.click(document.querySelector('[data-overview-stat="pending"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge", { knowledgeView: "review" });

    fireEvent.click(document.querySelector('[data-overview-stat="conflict"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge", { filter: "conflict" });

    fireEvent.click(document.querySelector('[data-overview-stat="requirements"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("requirements");

    fireEvent.click(document.querySelector('[data-flow-step="materials"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("materials");
    fireEvent.click(document.querySelector('[data-flow-step="deliverables"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("deliverables");
  });

  it("shows the last updated time and falls back to a dash without timestamps", () => {
    const { unmount } = render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel()}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-overview-last-updated]")?.textContent).toMatch(
      /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/,
    );
    unmount();

    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ lastUpdatedAt: null })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-overview-last-updated]")?.textContent).toContain(
      RESEARCH_COPY.overviewPage.lastUpdatedEmpty,
    );
  });

  it("hides the failed-materials card when no material failed to parse", () => {
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ failedMaterials: [] })}
        onSelectZone={vi.fn()}
        onAddMaterial={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-overview-failed-materials]")).toBeNull();
  });

  it("shows the first three failed materials with a view-all link to the failed filter", () => {
    const onSelectZone = vi.fn();
    const failedMaterials = [
      { id: "MAT-001", name: "访谈", parseError: "图片 / 音频等暂不支持自动识别，请补录正文" },
      { id: "MAT-002", name: "客户文档", parseError: "无法读取文本层" },
      { id: "MAT-003", name: "表单", parseError: "附件过大或正文超长" },
      { id: "MAT-004", name: "工单", parseError: "读取失败，可重试" },
    ];
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ failedMaterials })}
        onSelectZone={onSelectZone}
        onAddMaterial={vi.fn()}
      />,
    );

    const card = document.querySelector("[data-overview-failed-materials]") as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain(RESEARCH_COPY.evidence.overviewFailedMaterials(4));
    expect(card.querySelectorAll("[data-failed-material]")).toHaveLength(3);
    expect(card.querySelector('[data-failed-material="MAT-004"]')).toBeNull();
    expect(card.textContent).toContain("无法读取文本层");

    const viewAll = card.querySelector("[data-overview-failed-view-all]") as HTMLAnchorElement;
    expect(viewAll.getAttribute("href")).toBe("?zone=materials&materialStatus=failed");
    expect(viewAll.textContent).toBe(RESEARCH_COPY.evidence.overviewViewAll);
    fireEvent.click(viewAll);
    expect(onSelectZone).toHaveBeenLastCalledWith("materials", { materialStatus: "failed" });

    fireEvent.click(card.querySelector('[data-failed-material="MAT-002"]') as HTMLElement);
    expect(onSelectZone).toHaveBeenLastCalledWith("materials", {
      materialStatus: "failed",
      material: "MAT-002",
    });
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

  it("hides the refinement notice when every parsed material is refined or nothing is pending", () => {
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

  it("renders the empty state with the add-material primary action and the outline shortcut", () => {
    const onSelectZone = vi.fn();
    const onAddMaterial = vi.fn();
    render(
      <ResearchOverview
        projectName="项目一"
        model={overviewModel({ empty: true, coveragePercent: 0, pendingCount: 0, conflictCount: 0 })}
        onSelectZone={onSelectZone}
        onAddMaterial={onAddMaterial}
      />,
    );

    expect(document.querySelector("[data-overview-empty]")).toBeTruthy();
    expect(screen.getByText(RESEARCH_COPY.overviewPage.emptyTitle)).toBeTruthy();
    expect(document.querySelector('[data-overview-stat="coverage"]')).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.overviewPage.emptyAddMaterial }));
    expect(onAddMaterial).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: RESEARCH_COPY.overviewPage.emptyStartWithOutline }),
    );
    expect(onSelectZone).toHaveBeenCalledWith("gaps");
  });
});
