// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DeliveryRiskItem, DeliveryRow, Project, Issue } from "@multica/core/types";
import {
  canEditRow,
  computeKpis,
  filterRows,
  formatPlanRange,
  groupRisksByProject,
  riskBadgeCounts,
  riskCountsByProject,
  isProgressActive,
  focusRows,
  loadedIssues,
  ruleRisk,
  nearDeadline,
  taskStepPercent,
  toneOf,
  type DeliveryCtx,
} from "./delivery-model";

const ctx: DeliveryCtx = { today: "2026-12-15" };

type RowSpec = {
  start: string | null;
  due: string | null;
  issueCount: number;
  scope: number;
  percent: number;
  failed?: number;
  blocked?: number;
};

function row(spec: RowSpec): DeliveryRow {
  const project: Project = {
    id: `p-${spec.start ?? "none"}-${spec.due ?? "none"}-${spec.scope}-${spec.percent}`,
    workspace_id: "ws",
    title: "project",
    visibility: "workspace",
    description: null,
    icon: null,
    status: "in_progress",
    priority: "none",
    lead_type: null,
    lead_id: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    start_date: spec.start,
    due_date: spec.due,
    issue_count: spec.issueCount,
    done_count: 0,
    resource_count: 0,
    progress: {
      unit: "issues",
      scope: spec.scope,
      completed: 0,
      started: 0,
      unstarted: spec.scope,
      cancelled: 0,
      percent: spec.percent,
    },
  };
  return {
    project,
    delivery: null,
    health: { awaiting_me: 0, failed_issues: spec.failed ?? 0, blocked_issues: spec.blocked ?? 0 },
    can_edit: false,
  };
}

// The fixed sample from the detailed design (7.1). Each row is chosen to make
// one branch of one rule true, so a wrong branch shows up as a wrong number in
// exactly one cell.
const A = row({ start: "2026-12-10", due: "2026-12-31", issueCount: 5, scope: 5, percent: 40 });
const B = row({ start: "2026-12-01", due: "2026-12-20", issueCount: 0, scope: 0, percent: 0 });
const C = row({ start: "2026-12-01", due: "2026-12-10", issueCount: 3, scope: 3, percent: 60 });
const D = row({ start: null, due: null, issueCount: 2, scope: 2, percent: 100 });
const E = row({
  start: "2026-12-12",
  due: "2026-12-30",
  issueCount: 4,
  scope: 4,
  percent: 50,
  failed: 1,
});
const F = row({ start: null, due: null, issueCount: 0, scope: 0, percent: 0 });
const SAMPLE = [A, B, C, D, E, F];

describe("toneOf", () => {
  it("reads the sample's tones", () => {
    expect(SAMPLE.map(toneOf)).toEqual(["prog", "todo", "prog", "done", "risk", "todo"]);
  });

  it("treats a finished project as done even with a blocked task", () => {
    // 3c's easiest mistake: reading only health turns this into risk.
    const finished = row({ start: null, due: null, issueCount: 5, scope: 5, percent: 100, blocked: 2 });
    expect(toneOf(finished)).toBe("done");
  });

  it("treats a project with nothing in scope as todo whatever its health", () => {
    const empty = row({ start: null, due: null, issueCount: 0, scope: 0, percent: 0, failed: 3 });
    expect(toneOf(empty)).toBe("todo");
  });
});

describe("ruleRisk", () => {
  it("reports the reasons each sample row trips", () => {
    expect(SAMPLE.map((r) => ruleRisk(r, ctx))).toEqual([
      [],
      ["started_without_task"],
      ["overdue"],
      [],
      ["blocked_or_failed"],
      [],
    ]);
  });

  it("fires started_without_task when the plan has started and nothing is in scope", () => {
    expect(
      ruleRisk(row({ start: "2026-12-14", due: null, issueCount: 0, scope: 0, percent: 0 }), ctx),
    ).toEqual(["started_without_task"]);
  });

  it("does not fire started_without_task before the start date", () => {
    expect(
      ruleRisk(row({ start: "2026-12-16", due: null, issueCount: 0, scope: 0, percent: 0 }), ctx),
    ).toEqual([]);
  });

  it("fires overdue when the finish date has passed on unfinished work", () => {
    expect(
      ruleRisk(row({ start: null, due: "2026-12-14", issueCount: 5, scope: 5, percent: 40 }), ctx),
    ).toEqual(["overdue"]);
  });

  it("treats a finish date of today as not yet due", () => {
    expect(
      ruleRisk(row({ start: null, due: "2026-12-15", issueCount: 5, scope: 5, percent: 40 }), ctx),
    ).toEqual([]);
  });

  it("fires blocked_or_failed when a task is blocked on an unfinished project", () => {
    expect(
      ruleRisk(row({ start: null, due: null, issueCount: 5, scope: 5, percent: 40, blocked: 1 }), ctx),
    ).toEqual(["blocked_or_failed"]);
  });

  it("does not fire blocked_or_failed on a finished project", () => {
    expect(
      ruleRisk(row({ start: null, due: null, issueCount: 5, scope: 5, percent: 100, failed: 1 }), ctx),
    ).toEqual([]);
  });

  it("does not fire overdue without work in scope", () => {
    const allCancelled = row({ start: null, due: "2026-12-10", issueCount: 4, scope: 0, percent: 0 });
    expect(ruleRisk(allCancelled, ctx)).toEqual([]);
    expect(computeKpis([allCancelled], ctx).overdue).toBe(0);
  });
});

describe("computeKpis", () => {
  it("counts projects with reviews separately from failures or blockers", () => {
    expect(computeKpis(SAMPLE, ctx)).toEqual({
      rows: 6,
      mine: 0,
      blocked: 0,
      overdue: 1,
      incomplete: false,
    });
    const urgent = { ...C, health: { awaiting_me: 2, blocked_issues: 1, failed_issues: 1 } };
    const rows = [D, A, urgent, E];
    expect(computeKpis(rows, ctx)).toMatchObject({ rows: 4, mine: 1, blocked: 1, overdue: 1 });
    expect(focusRows(rows, ctx, "rows")).toEqual([urgent, E, A, D]);
    expect(focusRows(rows, ctx, "mine")).toEqual([urgent]);
    expect(focusRows(rows, ctx, "blocked")).toEqual([urgent]);
    expect(focusRows(rows, ctx, "overdue")).toEqual([urgent]);
  });

  it("never flags cancelled or completed projects as overdue", () => {
    for (const status of ["cancelled", "completed"] as const) {
      const finished = { ...C, project: { ...C.project, status } };
      expect(ruleRisk(finished, ctx)).toEqual([]);
      expect(computeKpis([finished], ctx).overdue).toBe(0);
    }
  });

  it("warns when the health snapshot is unavailable", () => {
    expect(computeKpis([{ ...A, health: { ...A.health, unavailable: true } }], ctx).incomplete).toBe(true);
  });

  it("3e does not count a project with no due date", () => {
    expect(
      computeKpis([row({ start: null, due: null, issueCount: 1, scope: 1, percent: 0 })], ctx).overdue,
    ).toBe(0);
  });

  it("3e does not count a project due today", () => {
    expect(
      computeKpis([row({ start: null, due: "2026-12-15", issueCount: 1, scope: 1, percent: 0 })], ctx)
        .overdue,
    ).toBe(0);
  });

  it("3e does not count a finished project", () => {
    expect(
      computeKpis([row({ start: null, due: "2026-12-10", issueCount: 1, scope: 1, percent: 100 })], ctx)
        .overdue,
    ).toBe(0);
  });

  it("returns zeros for an empty list", () => {
    expect(computeKpis([], ctx)).toEqual({ rows: 0, mine: 0, blocked: 0, overdue: 0, incomplete: false });
  });
});

describe("isProgressActive", () => {
  it("breathes while work is unfinished and at least one task has started", () => {
    expect(isProgressActive({ ...A.project.progress!, started: 1, percent: 40 })).toBe(true);
  });

  it("rests when nothing has started", () => {
    expect(isProgressActive({ ...A.project.progress!, started: 0, percent: 40 })).toBe(false);
  });

  it("rests when the bar is full", () => {
    expect(isProgressActive({ ...A.project.progress!, started: 1, percent: 100 })).toBe(false);
  });

  it("rests when the project has no tasks", () => {
    expect(isProgressActive(undefined)).toBe(false);
  });
});

describe("formatPlanRange", () => {
  it("shortens both ends to month-day", () => {
    expect(formatPlanRange("2026-12-01", "2026-12-31")).toBe("12-01 → 12-31");
  });

  it("leaves a missing end as a dash", () => {
    expect(formatPlanRange("2026-12-01", null)).toBe("12-01 → —");
    expect(formatPlanRange(null, "2026-12-31")).toBe("— → 12-31");
  });

  it("shows one dash when the project has no dates", () => {
    expect(formatPlanRange(null, null)).toBe("—");
  });
});

describe("canEditRow", () => {
  const leadRow: DeliveryRow = {
    ...A,
    project: { ...A.project, lead_type: "member", lead_id: "u-lead" },
  };
  const createdRow: DeliveryRow = {
    ...A,
    project: { ...A.project, creator_type: "member", creator_id: "u-creator" },
  };

  it("lets a manager edit any row", () => {
    expect(canEditRow(leadRow, { role: "owner", userId: "u-other" })).toBe(true);
    expect(canEditRow(leadRow, { role: "admin", userId: "u-other" })).toBe(true);
  });

  it("lets the project's human lead edit their row", () => {
    expect(canEditRow(leadRow, { role: "member", userId: "u-lead" })).toBe(true);
  });

  it("lets the project's creator edit a row they lead nobody on", () => {
    expect(canEditRow(createdRow, { role: "member", userId: "u-creator" })).toBe(true);
  });

  it("refuses an agent creator even when the caller's id matches", () => {
    const agentCreated = { ...createdRow, project: { ...createdRow.project, creator_type: "agent" as const } };
    expect(canEditRow(agentCreated, { role: "member", userId: "u-creator" })).toBe(false);
  });

  it("refuses a member who is neither the creator nor the lead", () => {
    expect(canEditRow(leadRow, { role: "member", userId: "u-other" })).toBe(false);
    expect(canEditRow(createdRow, { role: "member", userId: "u-other" })).toBe(false);
  });

  it("refuses a member on a project with no lead", () => {
    expect(canEditRow(A, { role: "member", userId: "u-other" })).toBe(false);
  });

  it("refuses a guest even as a project lead", () => {
    expect(canEditRow(leadRow, { role: "guest", userId: "u-lead" })).toBe(false);
    expect(canEditRow(createdRow, { role: "guest", userId: "u-creator" })).toBe(false);
  });
});

describe("filterRows", () => {
  const categorized = (category: string): DeliveryRow => ({
    ...A,
    delivery: {
      category_id: category,
      delivery_artifact: "",
      delivery_target: "",
      position: 0,
      created_at: "",
      updated_at: "",
    },
  });

  it("keeps every row when nothing is filtered", () => {
    expect(filterRows([A, B], { category: null, search: "" })).toHaveLength(2);
  });

  it("treats an ungrouped row as the empty category", () => {
    expect(filterRows([A, categorized("pipeline")], { category: "", search: "" })).toEqual([A]);
  });

  it("matches the project title case-insensitively", () => {
    const named = { ...A, project: { ...A.project, title: "Delivery Board" } };
    expect(filterRows([named, B], { category: null, search: "delivery" })).toEqual([named]);
  });
});

it("keeps the server order and removes overlaps between pages", () => {
  const task = (id: string) => ({ id }) as Issue;
  const pages = [{ issues: [task("a"), task("c")] }, { issues: [task("c"), task("b")] }];
  expect(loadedIssues(pages).map((task) => task.id)).toEqual(["a", "c", "b"]);
  expect(pages[1]?.issues).toHaveLength(2);
});

it("only marks open projects due on the next two calendar dates", () => {
  const item = row({ start: null, due: "2026-12-16", issueCount: 6, scope: 6, percent: 50 });
  expect(nearDeadline(item, ctx)).toBe("tomorrow");
  expect(nearDeadline(item, { today: "2026-12-16" })).toBe("today");
  expect(nearDeadline(item, { today: "2026-12-14" })).toBeNull();
  expect(nearDeadline(item, { today: "2026-12-17" })).toBeNull();
  item.project.status = "cancelled";
  expect(nearDeadline(item, ctx)).toBeNull();
  item.project.status = "completed";
  expect(nearDeadline(item, ctx)).toBeNull();
});

describe("taskStepPercent", () => {
  const steps = ["todo", "in_progress", "in_review", "done", "release"].map((status_key) => ({ status_key }));

  it("reads a finished task as 100% even when the workflow has steps after done", () => {
    expect(taskStepPercent(steps, { status: "done" })).toBe(100);
    expect(taskStepPercent(steps, { status: "released", status_category: "done" })).toBe(100);
  });

  it("has no progress for a cancelled task, so it can never read as finished", () => {
    expect(taskStepPercent(steps, { status: "cancelled" })).toBeNull();
  });

  it("measures an open task by the step it sits on, never 100", () => {
    expect(taskStepPercent(steps, { status: "in_progress" })).toBe(40);
    expect(taskStepPercent(steps, { status: "release" })).toBe(99);
  });

  it("counts a status the workflow does not define as not started", () => {
    expect(taskStepPercent(steps, { status: "unknown" })).toBe(0);
    expect(taskStepPercent([], { status: "todo" })).toBe(0);
  });
});

describe("groupRisksByProject", () => {
  const risk = (id: string, projectId: string | null): DeliveryRiskItem => ({
    id,
    identifier: id,
    title: id,
    status: "blocked",
    status_category: "started",
    priority: "none",
    priority_weight: 1,
    due_date: null,
    project_id: projectId,
    project_title: "",
    assignee_type: null,
    assignee_id: null,
    kinds: ["blocked"],
    days_overdue: 0,
    days_left: 0,
  });

  it("files only project-less tasks under no-project and drops unlisted projects", () => {
    const { byProject, noProject } = groupRisksByProject(
      [risk("a", "p1"), risk("b", null), risk("c", "archived"), risk("d", "p1")],
      new Set(["p1"]),
    );
    expect(byProject.get("p1")?.map((item) => item.id)).toEqual(["a", "d"]);
    expect(byProject.has("archived")).toBe(false);
    expect(noProject.map((item) => item.id)).toEqual(["b"]);
  });
});

describe("riskBadgeCounts", () => {
  const item: DeliveryRiskItem = {
    id: "a",
    identifier: "A-1",
    title: "a",
    status: "blocked",
    status_category: "started",
    priority: "none",
    priority_weight: 1,
    due_date: null,
    project_id: null,
    project_title: "",
    assignee_type: null,
    assignee_id: null,
    kinds: ["blocked", "overdue"],
    days_overdue: 1,
    days_left: 0,
  };

  it("prefers the server's counts, keyed with no-project under the empty key", () => {
    const counts = riskCountsByProject([
      { project_id: null, blocked: 5, overdue: 1, due_soon: 2, total: 7 },
    ]);
    expect(riskBadgeCounts([item], counts?.get(""))).toEqual({ blocked: 5, overdue: 1, due_soon: 2, total: 7 });
  });

  it("counts the listed items when the server sends no counts", () => {
    expect(riskCountsByProject(undefined)).toBeNull();
    expect(riskBadgeCounts([item], undefined)).toEqual({ blocked: 1, overdue: 1, due_soon: 0, total: 1 });
  });
});
