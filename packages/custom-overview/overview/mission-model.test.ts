// @vitest-environment node

import type { Issue, IssueBlocker } from "@multica/core/types";
import { describe, expect, it } from "vitest";
import { buildMissionForest, buildMissionOverview } from "./mission-model";

function issue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    workspace_id: "ws",
    identifier: `MUL-${id}`,
    title: `Issue ${id}`,
    creator_id: "user",
    creator_type: "member",
    priority: "none",
    label_ids: [],
    blocked_by: [],
    sort_order: 0,
    status: "todo",
    status_category: "unstarted",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  } as Issue;
}

function blocker(id: string, identifier = `MUL-${id}`): IssueBlocker {
  return {
    id,
    identifier,
    title: `Issue ${id}`,
    status: "todo",
    via: "manual",
    closed: false,
  };
}

describe("buildMissionOverview", () => {
  it("lists only parent issues with direct children and counts all descendants", () => {
    const root = issue("root");
    const child = issue("child", { parent_issue_id: root.id });
    const grandchild = issue("grandchild", {
      parent_issue_id: child.id,
      status: "done",
      status_category: "done",
    });
    const standalone = issue("standalone");

    const model = buildMissionOverview([root, child, grandchild, standalone]);

    expect(model.missions.map((mission) => mission.root.id)).toEqual([root.id]);
    expect(model.missions[0]?.nodes).toHaveLength(2);
    expect(model.missions[0]?.counts).toMatchObject({
      total: 2,
      unstarted: 1,
      done: 1,
    });
    expect(model.missions[0]?.completion).toBe(50);
  });

  it("orders descendants into waves using both stage and internal blockers", () => {
    const root = issue("root");
    const first = issue("first", {
      parent_issue_id: root.id,
      stage: 1,
    });
    const second = issue("second", {
      parent_issue_id: root.id,
      blocked_by: [blocker(first.id, first.identifier)],
    });
    const third = issue("third", {
      parent_issue_id: root.id,
      stage: 2,
      blocked_by: [blocker(second.id, second.identifier)],
    });

    const mission = buildMissionOverview([root, third, second, first]).missions[0];

    expect(mission?.waves.map((wave) => wave.map((node) => node.issue.id))).toEqual([
      [first.id],
      [second.id],
      [third.id],
    ]);
    expect(mission?.edges).toEqual([
      expect.objectContaining({ sourceId: first.id, targetId: second.id }),
      expect.objectContaining({ sourceId: second.id, targetId: third.id }),
    ]);
  });

  it("places deeper hierarchy levels after their parents even without blockers", () => {
    const root = issue("root");
    const child = issue("child", { parent_issue_id: root.id });
    const grandchild = issue("grandchild", { parent_issue_id: child.id });

    const mission = buildMissionOverview([root, grandchild, child]).missions[0];

    expect(mission?.waves.map((wave) => wave.map((node) => node.issue.id))).toEqual([
      [child.id],
      [grandchild.id],
    ]);
  });

  it("separates unblocked stages into ordered waves", () => {
    const root = issue("root");
    const build = issue("build", { parent_issue_id: root.id, stage: 2 });
    const design = issue("design", { parent_issue_id: root.id, stage: 1 });
    const unassigned = issue("unassigned", { parent_issue_id: root.id, stage: null });

    const mission = buildMissionOverview([root, build, design, unassigned]).missions[0];

    expect(mission?.waves.map((wave) => wave.map((node) => node.issue.id))).toEqual([
      [unassigned.id],
      [design.id],
      [build.id],
    ]);
  });

  it("schedules a deeper blocker before a shallow task without declaring a false cycle", () => {
    const root = issue("root");
    const source = issue("source", { parent_issue_id: root.id });
    const detail = issue("detail", { parent_issue_id: source.id });
    const waiting = issue("waiting", {
      parent_issue_id: root.id,
      blocked_by: [blocker(detail.id), blocker(detail.id)],
    });
    const mission = buildMissionOverview([waiting, source, detail, root]).missions[0]!;
    expect(mission.hasCycles).toBe(false);
    expect(mission.waves.map((wave) => wave.map((n) => n.issue.id))).toEqual([
      ["source"],
      ["detail"],
      ["waiting"],
    ]);
  });

  it("keeps a long dependency chain in order without recursion", () => {
    const root = issue("root");
    const rows = Array.from({ length: 3000 }, (_, i) =>
      issue("item-" + i, {
        parent_issue_id: root.id,
        blocked_by: i ? [blocker("item-" + (i - 1))] : [],
      }),
    );
    const mission = buildMissionOverview([root, ...rows.reverse()]).missions[0]!;
    expect(mission.waves).toHaveLength(3000);
    expect(mission.waves.at(-1)?.[0]?.issue.id).toBe("item-2999");
    expect(mission.hasCycles).toBe(false);
  });

  it("keeps dependency order across mixed depths, stages and shuffled input", () => {
    const root = issue("root");
    const children = Array.from({ length: 115 }, (_, i) =>
      issue(String(i), {
        parent_issue_id: i % 3 === 0 && i > 4 ? String(i - 2) : root.id,
        stage: (i * 11) % 9,
        blocked_by: i >= 9 && i % 4 !== 2 ? [blocker(String(i - 9)), blocker(String(i - 3))] : [],
      }),
    );
    const mission = buildMissionOverview([root, ...children.reverse()]).missions[0]!;
    const rank = new Map(mission.waves.flatMap((wave, i) => wave.map((node) => [node.issue.id, i] as const)));
    expect(mission.hasCycles).toBe(false);
    expect(rank.size).toBe(children.length);
    for (const edge of mission.edges) expect(rank.get(edge.sourceId)).toBeLessThan(rank.get(edge.targetId)!);
  });

  it("breaks dependency cycles deterministically and preserves external blockers", () => {
    const root = issue("root");
    const external = issue("external");
    const first = issue("first", {
      parent_issue_id: root.id,
      blocked_by: [blocker("second"), blocker(external.id, external.identifier)],
    });
    const second = issue("second", {
      parent_issue_id: root.id,
      blocked_by: [blocker(first.id, first.identifier)],
    });

    const mission = buildMissionOverview([root, second, first, external]).missions[0];

    expect(
      mission?.waves
        .flat()
        .map((node) => node.issue.id)
        .sort(),
    ).toEqual([first.id, second.id]);
    expect(mission?.nodes.find((node) => node.issue.id === first.id)?.externalBlockers).toEqual([
      external.identifier,
    ]);
    expect(mission?.hasCycles).toBe(true);
  });

  it("sorts active missions before completed ones", () => {
    const active = issue("active");
    const activeChild = issue("active-child", { parent_issue_id: active.id });
    const done = issue("done");
    const doneChild = issue("done-child", {
      parent_issue_id: done.id,
      status: "done",
      status_category: "done",
    });

    const model = buildMissionOverview([done, doneChild, active, activeChild]);

    expect(model.missions.map((mission) => mission.root.id)).toEqual([active.id, done.id]);
  });
});

describe("buildMissionForest", () => {
  it("splits broken-down trees from standalone tasks and records depth", () => {
    const root = issue("root");
    const child = issue("child", { parent_issue_id: root.id });
    const grandchild = issue("grandchild", { parent_issue_id: child.id });
    const standalone = issue("standalone");

    const forest = buildMissionForest([root, child, grandchild, standalone]);

    expect(forest.trees.map((tree) => tree.root.issue.id)).toEqual([root.id]);
    expect(forest.standalone.map((node) => node.issue.id)).toEqual([standalone.id]);
    expect(forest.totals).toMatchObject({
      trees: 1,
      standalone: 1,
      tasks: 4,
      subtasks: 2,
      maxDepth: 2,
    });
    expect(forest.depthCounts).toEqual([2, 1, 1]);
    expect(forest.missionDepthCounts[2]).toBe(1);
    expect(forest.nodeById.get(root.id)?.subtreeSize).toBe(3);
    expect(forest.nodeById.get(root.id)?.subtreeDepth).toBe(2);
    expect(forest.nodeById.get(child.id)?.childIds).toEqual([grandchild.id]);
  });

  it("keeps parent cycles on the board instead of dropping them", () => {
    const first = issue("first");
    const second = issue("second");
    first.parent_issue_id = second.id;
    second.parent_issue_id = first.id;

    const forest = buildMissionForest([first, second]);

    expect(forest.totals.tasks).toBe(2);
    expect(forest.trees).toHaveLength(1);
    expect(forest.trees[0]!.nodes).toHaveLength(2);
    expect(forest.trees[0]!.depth).toBe(1);
  });

  it("marks blockers outside the tree as external", () => {
    const root = issue("root");
    const child = issue("child", {
      parent_issue_id: root.id,
      blocked_by: [blocker("outside", "MUL-outside"), blocker("root", root.identifier)],
    });
    const forest = buildMissionForest([root, child, issue("outside")]);
    expect(forest.nodeById.get(child.id)?.externalBlockers).toEqual(["MUL-outside"]);
  });
});
