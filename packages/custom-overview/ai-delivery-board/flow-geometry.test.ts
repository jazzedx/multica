// @vitest-environment node
import { describe, expect, it } from "vitest";
import { computeFlowLayout, roundedPath, type FlowAnchors, type FlowRect } from "./flow-geometry";

function rect(left: number, top: number, width: number, height: number): FlowRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    cx: left + width / 2,
    cy: top + height / 2,
  };
}

function anchors(): FlowAnchors {
  return {
    leftCol: rect(0, 0, 370, 700),
    midCol: rect(466, 0, 760, 700),
    rightCol: rect(1294, 0, 370, 700),
    reqDoc: rect(252, 140, 100, 120),
    designSpec: rect(252, 540, 100, 100),
    stage01: rect(0, 0, 370, 340),
    stage02: rect(0, 390, 370, 310),
    hub: rect(481, 55, 150, 100),
    ci: rect(1109, 55, 102, 190),
    test: rect(1294, 0, 370, 350),
    fix: rect(647, 420, 446, 250),
    deliver: rect(1294, 380, 370, 320),
    dev: rect(647, 60, 446, 280),
    loopCenter: rect(647, 55, 446, 615),
    loopBody: rect(481, 55, 730, 616),
    closure: rect(481, 683, 730, 34),
    reqInputs: [rect(30, 150, 80, 40), rect(30, 210, 80, 40)],
    reqAgents: [rect(190, 150, 130, 42), rect(190, 210, 130, 42)],
    reqOutput: rect(252, 140, 100, 120),
    designInputs: [rect(30, 520, 80, 40)],
    designAgents: [rect(190, 520, 130, 42)],
    designOutput: rect(252, 540, 100, 100),
  };
}

describe("computeFlowLayout", () => {
  it("keeps exactly the five approved magenta routes", () => {
    const layout = computeFlowLayout(anchors());
    expect(layout.magenta.map((route) => route.id)).toEqual([
      "req-doc",
      "design-spec",
      "mr-test",
      "bug-return",
      "merge-delivery",
    ]);
    const reqDoc = layout.magenta.find((route) => route.id === "req-doc")!;
    expect(reqDoc.points[0]).toEqual([302, 260]);
    expect(reqDoc.points[1]).toEqual([302, 540]);
    const merge = layout.magenta.find((route) => route.id === "merge-delivery")!;
    expect(merge.points[0]![0]).toBeCloseTo(1294 + 370 * 0.78);
    expect(merge.points[0]![1]).toBe(350);
    expect(merge.points[1]![1]).toBe(380);
  });

  it("routes the return flow below the loop body and never crosses MR test", () => {
    const layout = computeFlowLayout(anchors());
    const bug = layout.magenta.find((route) => route.id === "bug-return")!;
    expect(bug.points[2]![1]).toBe((671 + 683) / 2);
    expect(bug.points[4]![0]).toBe((647 + 446 + 1109) / 2);
    expect(bug.points[0]![1]).toBeGreaterThan(300);
    const mr = layout.magenta.find((route) => route.id === "mr-test")!;
    expect(Math.max(...mr.points.map((p) => p[1]))).toBeLessThan(150);
  });

  it("draws the internal gray buses without labels", () => {
    const layout = computeFlowLayout(anchors());
    expect(layout.gray.length).toBeGreaterThanOrEqual(10);
    expect(layout.gray.every((points) => points.length >= 2)).toBe(true);
  });
});

describe("roundedPath", () => {
  it("rounds corners and drops duplicate points", () => {
    const path = roundedPath([[0, 0], [0, 0], [0, 20], [20, 20]], 4);
    expect(path.startsWith("M 0 0")).toBe(true);
    expect(path).toContain("Q");
    expect(path).not.toContain("L 0 0");
  });
});
