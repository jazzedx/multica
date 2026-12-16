// @vitest-environment node

import { describe, expect, it } from "vitest";
import { layoutBlueprintGraph } from "./blueprint-graph-layout";
import type { BlueprintTask } from "./model";

function task(id: string, deps: string[] = []): BlueprintTask {
  return {
    id,
    title: `任务 ${id}`,
    role: "Worker",
    deps,
    acceptance: ["验收"],
  };
}

describe("OMAC blueprint DAG layout", () => {
  it("places tasks into dependency columns and draws one edge per dependency", () => {
    const layout = layoutBlueprintGraph([
      task("TASK-1"),
      task("TASK-2", ["TASK-1"]),
      task("TASK-3", ["TASK-1"]),
      task("TASK-4", ["TASK-2", "TASK-3"]),
    ]);

    const columns = Object.fromEntries(layout.nodes.map((node) => [node.id, node.column]));
    expect(columns).toEqual({ "TASK-1": 0, "TASK-2": 1, "TASK-3": 1, "TASK-4": 2 });
    expect(layout.edges.map((edge) => `${edge.from}->${edge.to}`)).toEqual([
      "TASK-1->TASK-2",
      "TASK-1->TASK-3",
      "TASK-2->TASK-4",
      "TASK-3->TASK-4",
    ]);
    expect(layout.edges.every((edge) => edge.path.startsWith("M "))).toBe(true);
    expect(layout.hasCycle).toBe(false);

    const first = layout.nodes.find((node) => node.id === "TASK-1")!;
    const third = layout.nodes.find((node) => node.id === "TASK-3")!;
    expect(third.x).toBeGreaterThan(first.x);
    expect(third.y).toBeGreaterThan(first.y);
    expect(layout.nodes.map((node) => node.wave)).toEqual([1, 2, 2, 3]);
    expect(layout.waves.map((wave) => ({ wave: wave.wave, taskIds: wave.taskIds }))).toEqual([
      { wave: 1, taskIds: ["TASK-1"] },
      { wave: 2, taskIds: ["TASK-2", "TASK-3"] },
      { wave: 3, taskIds: ["TASK-4"] },
    ]);
    expect(layout.waves.every((wave) => wave.width > 0)).toBe(true);
  });

  it("ignores unknown dependencies and terminates on cycles", () => {
    const unknown = layoutBlueprintGraph([
      task("TASK-1", ["TASK-404"]),
      task("TASK-2", ["TASK-1"]),
    ]);
    expect(unknown.edges).toHaveLength(1);
    expect(unknown.edges[0]).toMatchObject({ from: "TASK-1", to: "TASK-2" });
    expect(unknown.hasCycle).toBe(false);

    const cyclic = layoutBlueprintGraph([
      task("TASK-1", ["TASK-2"]),
      task("TASK-2", ["TASK-1"]),
    ]);
    expect(cyclic.hasCycle).toBe(true);
    expect(cyclic.nodes).toHaveLength(2);
    expect(cyclic.edges).toHaveLength(2);
    expect(Number.isFinite(cyclic.width)).toBe(true);
    expect(Number.isFinite(cyclic.height)).toBe(true);
  });
});
