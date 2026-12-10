// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Issue } from "@multica/core/types";
import {
  buildTaskBoardEntries,
  computeTriageWaitHints,
  DELIVERED_COLUMN_ID,
  rowMatchesFilter,
} from "./task-board-data";

describe("rowMatchesFilter", () => {
  it("filters confirm by status when row missing", () => {
    expect(rowMatchesFilter(null, "confirm", "in_review")).toBe(true);
    expect(rowMatchesFilter(null, "confirm", "backlog")).toBe(false);
  });

  it("passes all", () => {
    expect(rowMatchesFilter(null, "all", "backlog")).toBe(true);
  });
});

describe("buildTaskBoardEntries deliverables", () => {
  const doneIssue = {
    id: "done-1",
    identifier: "MUL-9",
    title: "Shipped",
    status: "done",
    status_category: "done",
  } as Issue;

  it("excludes delivered unless list mode", () => {
    expect(buildTaskBoardEntries(null, [doneIssue], "all")).toHaveLength(0);
    const rows = buildTaskBoardEntries(null, [doneIssue], "all", { includeDelivered: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.columnId).toBe(DELIVERED_COLUMN_ID);
  });
});

describe("computeTriageWaitHints", () => {
  it("returns nulls without rows", () => {
    expect(computeTriageWaitHints(null, [], new Date().toISOString())).toEqual({
      longestConfirmMs: null,
      longestQueuedMs: null,
      maxFailedRuns: null,
    });
  });
});