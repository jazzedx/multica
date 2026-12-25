// @vitest-environment node
import { it, expect } from "vitest";
import type { Issue, IssueBlocker } from "@multica/core/types";
import { buildMissionOverview } from "../mission-model";
import { missionScene, tracePlan, inFrame } from "./mission-scene";

const task = (id: string, parent = "root", after: string[] = []) =>
  ({
    id,
    title: id,
    identifier: id,
    status: "todo",
    updated_at: "2026-01-01",
    parent_issue_id: parent,
    blocked_by: after.map((id) => ({ id }) as IssueBlocker),
  }) as Issue;

it("separates decomposition from prerequisites and does not cross sibling branches", () => {
  const mission = buildMissionOverview([
    task("root", ""),
    task("a"),
    task("b", "a"),
    task("c", "root", ["a"]),
    task("d", "root", ["c"]),
    task("e", "root", ["a"]),
  ]).missions[0]!;
  const plan = missionScene(mission, "dependencies");
  const tree = missionScene(mission, "tree");
  expect(plan.points.has("root")).toBe(false);
  expect(plan.links).toHaveLength(3);
  expect([...tracePlan(plan, "c")].sort()).toEqual(["a", "c", "d"]);
  expect(tree.columns.map((c) => c.size)).toEqual([1, 4, 1]);
  expect([...tracePlan(tree, "a")].sort()).toEqual(["a", "b", "root"]);
});

it("bounds rendering for a crowded stage", () => {
  const mission = buildMissionOverview([
    task("root", ""),
    ...Array.from({ length: 5000 }, (_, i) => task("t" + i)),
  ]).missions[0]!;
  const { nodes } = inFrame(missionScene(mission, "dependencies"), {
    left: 0,
    top: 0,
    right: 520,
    bottom: 500,
  });
  expect(nodes.length).toBeLessThan(8);
  expect(nodes.length).toBeGreaterThan(0);
});
