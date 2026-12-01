// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { FlowEdge, FlowModel, FlowNode } from "./boards-model";
import { fitFlowSize, layoutFlow, type FlowSize } from "./flow-layout";

const size: FlowSize = {
  nodeWidth: 100,
  nodeHeight: 40,
  gapX: 60,
  gapY: 10,
  marginLeft: 0,
  headerHeight: 20,
  groupLabelHeight: 16,
  groupGap: 24,
};

const node = (id: string, column: number, group: string | null = null) =>
  ({ id, column, group, state: "idle", kind: "outcome", outcome: "done", issues: [] }) as FlowNode;

const edge = (from: string, to: string): FlowEdge => ({
  id: `${from}>${to}`,
  from,
  to,
  kind: "handoff",
  state: "done",
  issues: ["issue"],
  handoffs: 1,
});

const model = (nodes: FlowNode[], edges: FlowEdge[] = []): FlowModel => ({
  columns: ["requesters", "agents", "outcomes"],
  nodes,
  edges,
  groups: [],
});

describe("layoutFlow", () => {
  it("puts each column at its place and centres the shorter ones beside the tallest", () => {
    const layout = layoutFlow(model([node("r", 0), node("a", 1), node("b", 1), node("c", 1), node("o", 2)]), size);
    expect(layout.columns).toEqual([0, 160, 320]);
    expect(layout.width).toBe(420);
    // Three rows of 40 with two gaps of 10, under the titles.
    expect(layout.height).toBe(20 + 140);
    const at = (id: string) => layout.nodes.find((placed) => placed.id === id)!;
    expect(at("a")).toMatchObject({ x: 160, y: 20 });
    expect(at("c").y).toBe(20 + 100);
    expect(at("r")).toMatchObject({ x: 0, y: 20 + 50 });
    expect(at("o").y).toBe(at("r").y);
  });

  it("gives each squad its own block under a label", () => {
    const layout = layoutFlow(model([node("a", 1, "dev"), node("b", 1, "dev"), node("c", 1, "qa")]), size);
    const at = (id: string) => layout.nodes.find((placed) => placed.id === id)!;
    expect(layout.groups).toEqual([
      { key: "dev", x: 160, y: 20 },
      { key: "qa", x: 160, y: 20 + 16 + 100 + 14 },
    ]);
    expect(at("a").y).toBe(20 + 16);
    expect(at("b").y).toBe(20 + 16 + 50);
    // The block gap, then the label, then the node.
    expect(at("c").y).toBe(20 + 16 + 100 + 14 + 16);
  });

  it("draws an edge between columns from one node's side to the other's", () => {
    const layout = layoutFlow(model([node("r", 0), node("a", 1)], [edge("r", "a")]), size);
    const placed = layout.edges[0]!;
    expect(placed.path.startsWith("M 100 40 C")).toBe(true);
    expect(placed.end).toEqual({ x: 160, y: 40 });
    expect(placed.mid).toEqual({ x: 130, y: 40 });
  });

  it("bows a hand-off inside a column out to the right, and splits a pair into two lanes", () => {
    const layout = layoutFlow(model([node("a", 1), node("b", 1)], [edge("a", "b"), edge("b", "a")]), size);
    const [down, up] = layout.edges;
    expect(down!.end.x).toBe(260);
    expect(down!.mid.x).toBeGreaterThan(260);
    expect(down!.mid.x).toBeLessThan(260 + size.gapX / 2);
    // The two directions do not share an anchor.
    expect(down!.end.y).toBe(70 + 20 - 6);
    expect(up!.end.y).toBe(20 + 20 - 6);
    // Their counts do not sit on one spot.
    expect(Math.abs(down!.mid.y - up!.mid.y)).toBeGreaterThanOrEqual(16);
  });

  it("stops centring a short column once the tallest is far taller", () => {
    const agents = Array.from({ length: 20 }, (_, n) => node(`a${n}`, 1));
    const layout = layoutFlow(model([node("r", 0), ...agents]), size);
    expect(layout.nodes.find((placed) => placed.id === "r")!.y).toBe(20 + 200);
  });

  it("leaves out an edge whose end is not on the board", () => {
    expect(layoutFlow(model([node("a", 1)], [edge("a", "gone")]), size).edges).toEqual([]);
  });
});

describe("layoutFlow on a squad's four columns", () => {
  const SIZE: FlowSize = {
    nodeWidth: 100,
    nodeHeight: 40,
    gapX: 20,
    gapY: 10,
    marginLeft: 16,
    headerHeight: 24,
    groupLabelHeight: 0,
    groupGap: 0,
  };

  function layout(nodes: FlowNode[], edges: FlowEdge[] = []) {
    const result = layoutFlow({ columns: ["issues", "leader", "members", "outcomes"], nodes, edges, groups: [] }, SIZE);
    const at = (id: string) => result.nodes.find((placed) => placed.id === id)!;
    const path = (from: string, to: string) => result.edges.find((placed) => placed.from === from && placed.to === to)!;
    return { result, at, path };
  }

  it("keeps each node in its own column, right of the margin, and stacks a column in model order", () => {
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
    // Each count sits toward its own arrowhead, so the two do not overlap.
    expect(out.mid.x).toBeGreaterThan(246);
    expect(back.mid.x).toBeLessThan(246);
    expect(Math.hypot(out.mid.x - back.mid.x, out.mid.y - back.mid.y)).toBeGreaterThanOrEqual(13);
  });

  it("bows an edge within a column out to the side that has room", () => {
    const { path } = layout(
      [node("i1", 0), node("i2", 0), node("m1", 2), node("m2", 2)],
      [edge("i1", "i2"), edge("m1", "m2")],
    );
    // Issues bow into the left margin and stay inside it.
    expect(path("i1", "i2").path).toBe("M 16 44 C 2 44, 2 94, 16 94");
    expect(path("i1", "i2").end).toEqual({ x: 16, y: 94 });
    // Members bow into the gap on their right, short of half of it.
    expect(path("m1", "m2").path).toBe("M 356 44 C 364 44, 364 94, 356 94");
  });

  it("gives every edge the same curve shape so one can tween into another", () => {
    const { result } = layout(
      [node("i1", 0), node("i2", 0), node("lead", 1), node("m1", 2), node("out", 3)],
      [edge("i1", "lead"), edge("i1", "i2"), edge("lead", "m1"), edge("m1", "lead"), edge("m1", "out")],
    );
    expect(result.edges).toHaveLength(5);
    for (const placed of result.edges) {
      expect(placed.path).toMatch(/^M -?[\d.]+ -?[\d.]+ C -?[\d.]+ -?[\d.]+, -?[\d.]+ -?[\d.]+, -?[\d.]+ -?[\d.]+$/);
    }
  });

  it("drops an edge whose node is not on the canvas", () => {
    const { result } = layout([node("lead", 1)], [edge("lead", "ghost")]);
    expect(result.edges).toEqual([]);
  });
});

describe("fitFlowSize", () => {
  const base: FlowSize = { ...size, nodeWidth: 142, gapX: 34, marginLeft: 14 };
  const widthOf = (fitted: FlowSize, columns: number) => fitted.marginLeft + columns * fitted.nodeWidth + (columns - 1) * fitted.gapX;

  it("leaves a size that fits alone, and one whose width is not known yet", () => {
    expect(fitFlowSize(base, 4, 684)).toBe(base);
    expect(fitFlowSize(base, 4, 0)).toBe(base);
  });

  it("gives up the gaps first, then narrows the nodes, to fit the width", () => {
    // Twelve pixels short: the gaps alone make it up.
    const tight = fitFlowSize(base, 4, 672);
    expect(tight).toMatchObject({ nodeWidth: 142, gapX: 30 });
    expect(widthOf(tight, 4)).toBeLessThanOrEqual(672);
    // Short by more than the gaps can give: the nodes narrow too.
    const narrow = fitFlowSize(base, 4, 591);
    expect(narrow).toMatchObject({ nodeWidth: 127, gapX: 22 });
    expect(widthOf(narrow, 4)).toBeLessThanOrEqual(591);
  });

  it("stops at the narrowest readable node and lets the canvas scroll past that", () => {
    expect(fitFlowSize(base, 4, 300)).toMatchObject({ nodeWidth: 112, gapX: 22 });
  });
});
