import { describe, expect, it } from "vitest";
import { layoutDag } from "./dag-layout";
import type { ConsoleEdge, ConsoleNode } from "./model";

const node = (
  id: string,
  deps: string[] = [],
  kind: "task" | "fix" = "task",
  fixOf: string | null = null,
): ConsoleNode => ({
  id,
  key: id,
  identifier: id,
  title: id,
  kind,
  fix_of: fixOf,
  status: "pending",
  status_label: "待开始",
  station_key: "station_7",
  station_name: "开发",
  issue_status: "",
  assignee: null,
  deps,
  fix_node_ids: [],
  retries: 0,
  max_retries: 2,
  attempts: [],
  evidence_ids: [],
  gate: null,
  checks: [],
  findings: [],
  merge_commit: null,
  merge_pr_url: null,
  dispatched_at: null,
  updated_at: "",
  acs: [],
  work_package: null,
});

const edge = (from: string, to: string, kind: ConsoleEdge["kind"] = "dep"): ConsoleEdge => ({
  id: `${kind}:${from}->${to}`,
  from,
  to,
  kind,
  state: kind === "rework" ? "rework" : "pending",
});

describe("layoutDag", () => {
  it("places dependency chains and fix nodes in increasing layers", () => {
    const nodes = [
      node("a"),
      node("b", ["a"]),
      node("fix-a", [], "fix", "a"),
      node("c", ["fix-a", "b"]),
    ];
    const edges = [edge("a", "b"), edge("a", "fix-a", "rework"), edge("fix-a", "c"), edge("b", "c")];
    const layout = layoutDag(nodes, edges);
    const byId = new Map(layout.nodes.map((item) => [item.id, item]));
    expect(byId.get("a")?.layer).toBe(0);
    expect(byId.get("b")?.layer).toBe(1);
    expect(byId.get("fix-a")?.layer).toBe(1);
    expect(byId.get("c")?.layer).toBe(2);
    expect(layout.edges).toHaveLength(4);
    const rework = layout.edges.find((item) => item.kind === "rework");
    expect(rework?.path.startsWith("M ")).toBe(true);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
  });

  it("ignores edges whose endpoints are not in the run", () => {
    const layout = layoutDag([node("a")], [edge("a", "missing")]);
    expect(layout.nodes).toHaveLength(1);
    expect(layout.edges).toHaveLength(0);
  });
});
