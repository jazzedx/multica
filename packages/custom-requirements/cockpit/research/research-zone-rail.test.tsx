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
    const labels = Array.from(rail.querySelectorAll("button")).map((button) => {
      const step = button.querySelector("[data-zone-step]");
      return step
        ? (button.textContent ?? "").slice((step.textContent ?? "").length)
        : button.textContent;
    });
    expect(labels).toEqual(RESEARCH_ZONES.map((zone) => RESEARCH_COPY.zoneLabels[zone.id]));
    expect(RESEARCH_COPY.zoneLabels.requirements).toBe("候选需求");
  });

  it("omits group headings and separates groups with dividers", () => {
    render(<ResearchZoneRail zone="overview" onSelect={vi.fn()} />);
    const rail = screen.getByRole("navigation", { name: RESEARCH_COPY.zoneRailLabel });
    expect(rail.querySelectorAll("[data-zone-group]")).toHaveLength(0);
    expect(rail.textContent).not.toMatch(/入口|三层|推进/);
    const separators = Array.from(rail.querySelectorAll("[data-zone-separator]"));
    expect(separators.map((node) => node.getAttribute("data-zone-separator"))).toEqual([
      "layers",
      "followup",
    ]);
    const [layersSeparator, followupSeparator] = separators;
    expect(layersSeparator).toBeTruthy();
    expect(followupSeparator).toBeTruthy();
    expect(layersSeparator!.parentElement?.querySelector('[data-zone="materials"]')).toBeTruthy();
    expect(
      layersSeparator!.parentElement?.previousElementSibling?.querySelector(
        '[data-zone="overview"]',
      ),
    ).toBeTruthy();
    expect(followupSeparator!.parentElement?.querySelector('[data-zone="gaps"]')).toBeTruthy();
    expect(
      followupSeparator!.parentElement?.previousElementSibling?.querySelector(
        '[data-zone="requirements"]',
      ),
    ).toBeTruthy();
  });

  it("renders numbered step dots only for the three layer zones", () => {
    render(<ResearchZoneRail zone="overview" onSelect={vi.fn()} />);
    const rail = screen.getByRole("navigation", { name: RESEARCH_COPY.zoneRailLabel });
    const steps = Array.from(rail.querySelectorAll("[data-zone-step]"));
    expect(
      steps.map((node) => [
        node.closest("button")?.getAttribute("data-zone"),
        node.getAttribute("data-zone-step"),
        node.textContent,
      ]),
    ).toEqual([
      ["materials", "1", "1"],
      ["knowledge", "2", "2"],
      ["requirements", "3", "3"],
    ]);
  });

  it("adds the layer tooltip title only to the three layer buttons", () => {
    render(<ResearchZoneRail zone="overview" onSelect={vi.fn()} />);
    for (const id of ["materials", "knowledge", "requirements"]) {
      expect(document.querySelector(`[data-zone="${id}"]`)?.getAttribute("title")).toBe(
        RESEARCH_COPY.layerTooltip,
      );
    }
    for (const id of ["overview", "gaps", "deliverables"]) {
      expect(document.querySelector(`[data-zone="${id}"]`)?.getAttribute("title")).toBeNull();
    }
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

  it("reports clicks on a layer button with its step dot", () => {
    const onSelect = vi.fn();
    render(<ResearchZoneRail zone="overview" onSelect={onSelect} />);
    fireEvent.click(document.querySelector('[data-zone="requirements"]') as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith("requirements");
  });
});
