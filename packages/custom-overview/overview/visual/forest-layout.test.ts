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

it("stacks trees top to bottom on one shared level axis", () => {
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
  const r1 = layout.points.get("r1")!;
  const a = layout.points.get("a")!;
  const b = layout.points.get("b")!;
  const r2 = layout.points.get("r2")!;
  const e = layout.points.get("e")!;
  const s1 = layout.points.get("s1")!;
  expect(a.x).toBeGreaterThan(r1.x);
  expect(b.x).toBeGreaterThan(a.x);
  expect(r2.x).toBe(r1.x);
  expect(s1.x).toBe(r1.x);
  expect(e.x).toBeGreaterThan(r2.x);
  expect(r2.y).toBeGreaterThan(r1.y);
  expect(s1.y).toBeGreaterThan(r2.y);
  expect(layout.axis.map((item) => item.level)).toEqual([1, 2, 3]);
  expect(layout.axis[0]!.x).toBe(r1.x);
  expect(layout.axis[1]!.x).toBe(a.x);
  expect(layout.axis[2]!.x).toBe(b.x);
  expect(layout.groups.filter((group) => !group.standalone)).toHaveLength(2);
  expect(layout.standaloneBounds).not.toBeNull();
  expect(layout.links).toHaveLength(5);
  const points = layout.pointList;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const left: ForestPoint = points[i]!;
      const right: ForestPoint = points[j]!;
      const apart =
        Math.abs(left.x - right.x) >= (left.width + right.width) / 2 ||
        Math.abs(left.y - right.y) >= (left.height + right.height) / 2;
      expect(apart, `${left.issue.id} overlaps ${right.issue.id}`).toBe(true);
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
  expect(sibling.y > bounds.top && sibling.y < bounds.bottom && sibling.x < bounds.right).toBe(false);
  const standalone = layoutOf([task("s1", null)]);
  const only = branchBounds(standalone, "s1")!;
  expect(only.left).toBeLessThan(standalone.points.get("s1")!.x);
  expect(only.right).toBeGreaterThan(standalone.points.get("s1")!.x);
});

it("bounds rendering for a crowded forest", () => {
  const issues = [task("root", null), ...Array.from({ length: 5000 }, (_, i) => task("t" + i, "root"))];
  const layout = layoutOf(issues);
  const visible = inFrame(layout, { left: 0, top: 0, right: 2800, bottom: 600 });
  expect(visible.points.length).toBeLessThan(40);
  expect(visible.points.length).toBeGreaterThan(0);
});
