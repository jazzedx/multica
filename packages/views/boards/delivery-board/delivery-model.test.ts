// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DeliveryRow, Project } from "@multica/core/types";
import {
  canEditRow,
  computeKpis,
  filterRows,
  formatPlanRange,
  isProgressActive,
  localDateOf,
  orderProjectIssues,
  ruleRisk,
  toneOf,
  workflowStepPercent,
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
    health: { failed_issues: spec.failed ?? 0, blocked_issues: spec.blocked ?? 0 },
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
    expect(ruleRisk(row({ start: "2026-12-14", due: null, issueCount: 0, scope: 0, percent: 0 }), ctx))
      .toEqual(["started_without_task"]);
  });

  it("does not fire started_without_task before the start date", () => {
    expect(ruleRisk(row({ start: "2026-12-16", due: null, issueCount: 0, scope: 0, percent: 0 }), ctx))
      .toEqual([]);
  });

  it("fires overdue when the finish date has passed on unfinished work", () => {
    expect(ruleRisk(row({ start: null, due: "2026-12-14", issueCount: 5, scope: 5, percent: 40 }), ctx))
      .toEqual(["overdue"]);
  });

  it("treats a finish date of today as not yet due", () => {
    expect(ruleRisk(row({ start: null, due: "2026-12-15", issueCount: 5, scope: 5, percent: 40 }), ctx))
      .toEqual([]);
  });

  it("fires blocked_or_failed when a task is blocked on an unfinished project", () => {
    expect(ruleRisk(row({ start: null, due: null, issueCount: 5, scope: 5, percent: 40, blocked: 1 }), ctx))
      .toEqual(["blocked_or_failed"]);
  });

  it("does not fire blocked_or_failed on a finished project", () => {
    expect(ruleRisk(row({ start: null, due: null, issueCount: 5, scope: 5, percent: 100, failed: 1 }), ctx))
      .toEqual([]);
  });

  it("does not fire overdue without work in scope", () => {
    // Same numbers as 3e's "difference" case below: 3e counts it, R2 does not.
    const allCancelled = row({ start: null, due: "2026-12-10", issueCount: 4, scope: 0, percent: 0 });
    expect(ruleRisk(allCancelled, ctx)).toEqual([]);
    expect(computeKpis([allCancelled], ctx).overdue).toBe(1);
  });
});

describe("computeKpis", () => {
  it("reproduces the sample's five cells", () => {
    expect(computeKpis(SAMPLE, ctx)).toEqual({
      rows: 6,
      risky: 3,
      blocked: 1,
      unlinked: 2,
      overdue: 1,
    });
  });

  it("3a counts rows, not delivery records", () => {
    const withRecord = { ...A, delivery: null };
    expect(computeKpis([withRecord, { ...B }], ctx).rows).toBe(2);
  });

  it("3d counts a project whose tasks were all cancelled", () => {
    const allCancelled = row({ start: null, due: null, issueCount: 4, scope: 0, percent: 0 });
    expect(computeKpis([allCancelled], ctx).unlinked).toBe(1);
  });

  it("3d does not count a project with work in scope", () => {
    expect(computeKpis([row({ start: null, due: null, issueCount: 4, scope: 4, percent: 0 })], ctx).unlinked)
      .toBe(0);
  });

  it("3e does not count a project with no due date", () => {
    expect(computeKpis([row({ start: null, due: null, issueCount: 1, scope: 1, percent: 0 })], ctx).overdue)
      .toBe(0);
  });

  it("3e does not count a project due today", () => {
    expect(computeKpis([row({ start: null, due: "2026-12-15", issueCount: 1, scope: 1, percent: 0 })], ctx).overdue)
      .toBe(0);
  });

  it("3e does not count a finished project", () => {
    expect(computeKpis([row({ start: null, due: "2026-12-10", issueCount: 1, scope: 1, percent: 100 })], ctx).overdue)
      .toBe(0);
  });

  it("returns zeros for an empty list", () => {
    expect(computeKpis([], ctx)).toEqual({ rows: 0, risky: 0, blocked: 0, unlinked: 0, overdue: 0 });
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

  it("lets a manager edit any row", () => {
    expect(canEditRow(leadRow, { role: "owner", userId: "u-other" })).toBe(true);
    expect(canEditRow(leadRow, { role: "admin", userId: "u-other" })).toBe(true);
  });

  it("lets the project's human lead edit their row", () => {
    expect(canEditRow(leadRow, { role: "member", userId: "u-lead" })).toBe(true);
  });

  it("refuses a member who is not the lead", () => {
    expect(canEditRow(leadRow, { role: "member", userId: "u-other" })).toBe(false);
  });

  it("refuses a member on a project with no lead", () => {
    expect(canEditRow(A, { role: "member", userId: "u-other" })).toBe(false);
  });

  it("refuses a guest even as a project lead", () => {
    expect(canEditRow(leadRow, { role: "guest", userId: "u-lead" })).toBe(false);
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

describe("orderProjectIssues", () => {
  const issue = (identifier: string, updated_at: string) => ({ identifier, updated_at });

  it("puts the most recently updated task first", () => {
    const ordered = orderProjectIssues([
      issue("MUL-3", "2026-12-10T00:00:00Z"),
      issue("MUL-9", "2026-12-12T00:00:00Z"),
    ]);
    expect(ordered.map((i) => i.identifier)).toEqual(["MUL-9", "MUL-3"]);
  });

  it("breaks a timestamp tie by identifier, numerically", () => {
    const at = "2026-12-12T00:00:00Z";
    const ordered = orderProjectIssues([
      issue("MUL-10", at),
      issue("MUL-2", at),
      issue("MUL-1", at),
    ]);
    expect(ordered.map((i) => i.identifier)).toEqual(["MUL-1", "MUL-2", "MUL-10"]);
  });

  it("does not mutate its input", () => {
    const input = [issue("MUL-1", "2026-12-10T00:00:00Z"), issue("MUL-2", "2026-12-11T00:00:00Z")];
    orderProjectIssues(input);
    expect(input.map((i) => i.identifier)).toEqual(["MUL-1", "MUL-2"]);
  });
});

describe("workflowStepPercent", () => {
  const steps = [{ status_key: "todo" }, { status_key: "dev" }, { status_key: "test" }, { status_key: "done" }];

  it("reads the first step as reached and the last as complete", () => {
    expect(workflowStepPercent(steps, "todo")).toBe(25);
    expect(workflowStepPercent(steps, "done")).toBe(100);
  });

  it("reads a middle step by its position", () => {
    expect(workflowStepPercent(steps, "test")).toBe(75);
  });

  it("reads an unknown status or an empty workflow as zero", () => {
    expect(workflowStepPercent(steps, "cancelled")).toBe(0);
    expect(workflowStepPercent([], "todo")).toBe(0);
  });
});

describe("localDateOf", () => {
  it("formats the local calendar day, zero-padded", () => {
    expect(localDateOf(new Date(2026, 11, 5, 13, 45))).toBe("2026-12-05");
  });

  it("does not shift the day for a late-evening local time", () => {
    expect(localDateOf(new Date(2026, 0, 1, 23, 59))).toBe("2026-01-01");
  });
});
