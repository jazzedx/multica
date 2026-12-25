// @vitest-environment node
import { describe, expect, it } from "vitest";
import { flowLayout, matchesFlow } from "./flow-layout";
const nodes = ["a", "b", "c"].map((id) => ({ id, label: id, color: "" }));
describe("task distribution", () => {
  it("folds duplicate cells, ignores invalid links and conserves both sides", () => {
    const layout = flowLayout(
      nodes,
      nodes,
      [
        { from: "a", to: "a", count: 1 },
        { from: "a", to: "b", count: 2 },
        { from: "a", to: "b", count: 3 },
        { from: "b", to: "b", count: 50 },
        { from: "c", to: "absent", count: 30 },
        { from: "c", to: "b", count: -1 },
      ],
      300,
    );
    expect(layout.bands.map((b) => b.count)).toEqual([1, 5, 50]);
    expect(layout.targets.map((t) => t.count)).toEqual([1, 55]);
    for (const s of layout.sources)
      expect(layout.bands.filter((b) => b.from === s.id).reduce((v, b) => v + b.thickness, 0)).toBeCloseTo(
        s.length,
      );
    for (const t of layout.targets)
      expect(layout.bands.filter((b) => b.to === t.id).reduce((v, b) => v + b.thickness, 0)).toBeCloseTo(
        t.length,
      );
    expect(layout.bands[2]!.thickness / layout.bands[0]!.thickness).toBeCloseTo(50);
    expect(layout.sources.every((n) => n.y >= 15 && n.y <= 285)).toBe(true);
  });
  it("handles an empty map", () => expect(flowLayout(nodes, nodes, [], 180).bands).toEqual([]));
  it("can trace one side, a pair, or all open tasks", () => {
    const edge = { from: "a", to: "started" };
    expect(matchesFlow(edge, { open: true })).toBe(true);
    expect(matchesFlow({ ...edge, to: "done" }, { open: true })).toBe(false);
    expect(matchesFlow(edge, { from: "a" })).toBe(true);
    expect(matchesFlow(edge, { from: "a", to: "blocked" })).toBe(false);
  });
});
