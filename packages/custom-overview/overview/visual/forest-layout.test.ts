// @vitest-environment node
import type { Issue, IssueBlocker } from "@multica/core/types";
import { expect, it } from "vitest";
import { buildMissionForest } from "../mission-model";
import { branchBounds, forestLayout, inFrame, traceForest, type ForestPoint } from "./forest-layout";

const task = (id: string, parent: string | null, overrides: Partial<Issue> = {}) =>
  ({
    id,
    number: Number(id.replace(/\D/g, "")) || 0,
    identifier: id,
    title: id,
    status: "todo",
    parent_issue_id: parent,
    blocked_by: [] as IssueBlocker[],
    position: 0,
    updated_at: "2026-01-01",
    ...overrides,
  }) as Issue;

function layoutOf(issues: Issue[]) {
  return forestLayout(buildMissionForest(issues), (issue) => "var(--viz-" + (issue.assignee_id ?? "dim") + ")");
}

it("lays out trees by depth without overlapping cards", () => {
  const layout = layoutOf([
    task("r1", null),
    task("a", "r1"),
    task("b", "a"),
    task("c", "a"),
    task("d", "r1"),
    task("r2", null),
    task("e", "r2"),
    task("s1", null),
  ]);
  const root = layout.points.get("r1")!;
  const child = layout.points.get("a")!;
  const grandchild = layout.points.get("b")!;
  expect(root.x).toBeLessThan(child.x);
  expect(child.x).toBeLessThan(grandchild.x);
  expect(child.depth).toBe(1);
  expect(grandchild.depth).toBe(2);
  expect(layout.groups.filter((group) => !group.standalone)).toHaveLength(2);
  expect(layout.standaloneGroup?.count).toBe(1);
  expect(layout.links).toHaveLength(5);
  const points = layout.pointList;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const a: ForestPoint = points[i]!;
      const b: ForestPoint = points[j]!;
      const apart =
        Math.abs(a.x - b.x) >= (a.width + b.width) / 2 ||
        Math.abs(a.y - b.y) >= (a.height + b.height) / 2;
      expect(apart, `${a.issue.id} overlaps ${b.issue.id}`).toBe(true);
    }
  }
  for (const point of points) {
    expect(point.x - point.width / 2).toBeGreaterThanOrEqual(0);
    expect(point.y - point.height / 2).toBeGreaterThanOrEqual(0);
    expect(point.x + point.width / 2).toBeLessThanOrEqual(layout.scene.width);
    expect(point.y + point.height / 2).toBeLessThanOrEqual(layout.scene.height);
  }
});

it("traces one branch and bounds its subtree", () => {
  const layout = layoutOf([
    task("r1", null),
    task("a", "r1"),
    task("b", "a"),
    task("c", "a"),
    task("d", "r1"),
  ]);
  expect([...traceForest(layout, "a")].sort()).toEqual(["a", "b", "c", "r1"]);
  const bounds = branchBounds(layout, "a")!;
  for (const id of ["a", "b", "c"]) {
    const point = layout.points.get(id)!;
    expect(point.x).toBeGreaterThan(bounds.left);
    expect(point.x).toBeLessThan(bounds.right);
    expect(point.y).toBeGreaterThan(bounds.top);
    expect(point.y).toBeLessThan(bounds.bottom);
  }
  const sibling = layout.points.get("d")!;
  expect(sibling.x < bounds.right && sibling.y > bounds.top && sibling.y < bounds.bottom).toBe(false);
});

it("bounds rendering for a crowded forest", () => {
  const issues = [task("root", null), ...Array.from({ length: 5000 }, (_, i) => task("t" + i, "root"))];
  const layout = layoutOf(issues);
  const visible = inFrame(layout, { left: 0, top: 0, right: 900, bottom: 600 });
  expect(visible.points.length).toBeLessThan(60);
  expect(visible.points.length).toBeGreaterThan(0);
});
