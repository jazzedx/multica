// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RESEARCH_COPY } from "./copy";
import { ResearchZoneRail } from "./research-zone-rail";
import { RESEARCH_ZONES } from "./zones";

afterEach(() => cleanup());

describe("ResearchZoneRail", () => {
  it("renders six zone buttons in order under the rail label", () => {
    render(<ResearchZoneRail zone="overview" onSelect={vi.fn()} />);
    const rail = screen.getByRole("navigation", { name: RESEARCH_COPY.zoneRailLabel });
    const buttons = Array.from(rail.querySelectorAll("button"));
    expect(buttons.map((button) => button.textContent)).toEqual(
      RESEARCH_ZONES.map((zone) => RESEARCH_COPY.zoneLabels[zone.id]),
    );
    expect(RESEARCH_COPY.zoneLabels.requirements).toBe("候选需求");
  });

  it("renders group headings 入口 / 调研内容 / 推进 at the group boundaries", () => {
    render(<ResearchZoneRail zone="overview" onSelect={vi.fn()} />);
    const rail = screen.getByRole("navigation", { name: RESEARCH_COPY.zoneRailLabel });
    const headings = Array.from(rail.querySelectorAll("[data-zone-group]"));
    expect(headings.map((node) => node.getAttribute("data-zone-group"))).toEqual([
      "entry",
      "layers",
      "followup",
    ]);
    expect(headings.map((node) => node.textContent)).toEqual(["入口", "调研内容", "推进"]);
  });

  it("marks the active zone with aria-current", () => {
    render(<ResearchZoneRail zone="knowledge" onSelect={vi.fn()} />);
    expect(document.querySelector('[data-zone="knowledge"]')?.getAttribute("aria-current")).toBe(
      "page",
    );
    expect(document.querySelector('[data-zone="overview"]')?.getAttribute("aria-current")).toBeNull();
  });

  it("shows badges only for the zones that pass a count", () => {
    render(
      <ResearchZoneRail
        zone="overview"
        counts={{ materials: 2, knowledge: 5, requirements: 1, deliverables: 0 }}
        onSelect={vi.fn()}
      />,
    );
    expect(document.querySelector('[data-zone="materials"]')?.textContent).toContain("2");
    expect(document.querySelector('[data-zone="knowledge"]')?.textContent).toContain("5");
    expect(document.querySelector('[data-zone="requirements"]')?.textContent).toContain("1");
    expect(document.querySelector('[data-zone="deliverables"]')?.textContent).toContain("0");
    expect(document.querySelector('[data-zone="gaps"]')?.textContent).toBe(RESEARCH_COPY.zoneLabels.gaps);
  });

  it("reports the clicked zone", () => {
    const onSelect = vi.fn();
    render(<ResearchZoneRail zone="overview" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.zoneLabels.gaps }));
    expect(onSelect).toHaveBeenCalledWith("gaps");
  });
});
