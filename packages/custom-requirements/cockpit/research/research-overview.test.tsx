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
    knowledgeCount: 4,
    confirmedKnowledgeCount: 1,
    candidateCount: 3,
    deliverableCount: 1,
    coveragePercent: 33,
    coveredCategories: 2,
    categoryCount: 6,
    categoryCoverage: [],
    pendingCount: 2,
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
    expect(onSelectZone).toHaveBeenLastCalledWith("knowledge", { filter: "pending" });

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
