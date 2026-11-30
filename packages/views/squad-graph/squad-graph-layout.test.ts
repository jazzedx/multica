// @vitest-environment node
import { describe, expect, it } from "vitest";
import { layoutSquadGraph } from "./squad-graph-layout";
import type { SquadGraphEdge, SquadGraphModel, SquadGraphNode } from "./squad-graph-model";

const SIZE = { nodeWidth: 100, nodeHeight: 40, gapX: 20, gapY: 10, marginLeft: 16, headerHeight: 24 };

const node = (id: string, column: 0 | 1 | 2 | 3) => ({ id, column, state: "idle", kind: "overflow", hidden: 0 }) as SquadGraphNode;
const edge = (from: string, to: string): SquadGraphEdge => ({ id: `${from}>${to}`, from, to, kind: "handoff", state: "done", issues: [] });

function layout(nodes: SquadGraphNode[], edges: SquadGraphEdge[] = []) {
  const model: SquadGraphModel = { nodes, edges, running: 0, requesters: [], requesterByIssue: new Map(), issueById: new Map() };
  const result = layoutSquadGraph(model, SIZE);
  const at = (id: string) => result.nodes.find((placed) => placed.id === id)!;
  const path = (from: string, to: string) => result.edges.find((placed) => placed.from === from && placed.to === to)!;
  return { result, at, path };
}

describe("layoutSquadGraph", () => {
  it("keeps each node in its own column and stacks a column in model order", () => {
    const { result, at } = layout([node("i1", 0), node("i2", 0), node("lead", 1), node("m1", 2), node("out", 3)]);

    expect(result.columns).toEqual([16, 136, 256, 376]);
    expect(at("i1")).toMatchObject({ x: 16, y: 24 });
    expect(at("i2")).toMatchObject({ x: 16, y: 74 });
    expect(at("out").x).toBe(376);
    expect(result.width).toBe(476);
    expect(result.height).toBe(24 + 90);
  });

  it("centres a shorter column beside the tallest one", () => {
    const { at } = layout([node("lead", 1), node("m1", 2), node("m2", 2), node("m3", 2)]);
    expect(at("lead").y).toBe(at("m2").y);
  });

  it("runs a forward edge from the source's right edge to the target's left", () => {
    const { path } = layout([node("lead", 1), node("m1", 2)], [edge("lead", "m1")]);
    expect(path("lead", "m1").path).toBe("M 236 44 C 250 44, 242 44, 256 44");
    expect(path("lead", "m1").end).toEqual({ x: 256, y: 44 });
    expect(path("lead", "m1").mid).toEqual({ x: 246, y: 44 });
  });

  it("draws a hand-off and the report back as two lanes", () => {
    const { path } = layout([node("lead", 1), node("m1", 2)], [edge("lead", "m1"), edge("m1", "lead")]);
    const out = path("lead", "m1");
    const back = path("m1", "lead");
    expect(out.end).toEqual({ x: 256, y: 38 });
    // The report back arrives on the leader's right edge, below the hand-off.
    expect(back.end).toEqual({ x: 236, y: 50 });
    expect(back.path.startsWith("M 256 50 ")).toBe(true);
  });

  it("bows an edge within a column out to the side that has room", () => {
    const { path } = layout(
      [node("i1", 0), node("i2", 0), node("m1", 2), node("m2", 2)],
      [edge("i1", "i2"), edge("m1", "m2")],
    );
    // Issues bow into the left margin and stay inside it.
    expect(path("i1", "i2").path).toBe("M 16 44 C 4 44, 4 94, 16 94");
    // Members bow into the gap on their right, at most half of it.
    expect(path("m1", "m2").path).toBe("M 356 44 C 366 44, 366 94, 356 94");
  });

  it("gives every edge the same curve shape so one can tween into another", () => {
    const { result } = layout(
      [node("i1", 0), node("i2", 0), node("lead", 1), node("m1", 2), node("out", 3)],
      [edge("i1", "lead"), edge("i1", "i2"), edge("lead", "m1"), edge("m1", "lead"), edge("m1", "out")],
    );
    for (const placed of result.edges) {
      expect(placed.path).toMatch(/^M -?[\d.]+ -?[\d.]+ C -?[\d.]+ -?[\d.]+, -?[\d.]+ -?[\d.]+, -?[\d.]+ -?[\d.]+$/);
    }
  });

  it("drops an edge whose node is not on the canvas", () => {
    const { result } = layout([node("lead", 1)], [edge("lead", "ghost")]);
    expect(result.edges).toEqual([]);
  });
});
