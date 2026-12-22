import { describe, expect, it } from "vitest";
import {
  EMPTY_EXPERIENCE_FEEDBACK_FILTER,
  experienceFeedbackFilterApiParams,
  experienceFeedbackFilterCount,
  experienceFeedbackFilterIsActive,
  parseExperienceFeedbackFilter,
  serializeExperienceFeedbackFilter,
  toggleFilterValue,
} from "./filters";

describe("experience feedback filter model", () => {
  it("round-trips through the URL query", () => {
    const filter = {
      keyword: "登录",
      submitterIds: ["me", "u1"],
      assigneeIds: ["u2", "unassigned"],
      statuses: ["pending", "in_progress"],
      types: ["problem", "optimization"],
      createdFrom: "2026-12-01",
      createdTo: "2026-12-18",
      linkedIssueStatuses: ["done", "in_review"],
    };
    const params = serializeExperienceFeedbackFilter(filter);
    expect(parseExperienceFeedbackFilter(params)).toEqual(filter);
  });

  it("parses an empty query into the empty filter", () => {
    expect(parseExperienceFeedbackFilter(new URLSearchParams())).toEqual(
      EMPTY_EXPERIENCE_FEEDBACK_FILTER,
    );
  });

  it("maps to API params and omits empty fields", () => {
    expect(experienceFeedbackFilterApiParams(EMPTY_EXPERIENCE_FEEDBACK_FILTER, "Asia/Shanghai")).toEqual({});
    expect(
      experienceFeedbackFilterApiParams({
        keyword: "  crash ",
        submitterIds: ["me"],
        assigneeIds: ["unassigned"],
        statuses: ["pending"],
        types: ["problem"],
        createdFrom: "2026-12-01",
        createdTo: "",
        linkedIssueStatuses: ["done"],
      }, "Asia/Shanghai"),
    ).toEqual({
      q: "crash",
      submitter_ids: "me",
      assignee_ids: "unassigned",
      statuses: "pending",
      type_key: "problem",
      created_from: "2026-11-30T16:00:00.000Z",
      linked_issue_statuses: "done",
    });
  });

  it("keeps the linked-task status filter separate from the feedback status filter", () => {
    const parsed = parseExperienceFeedbackFilter(
      new URLSearchParams("status=closed&link_status=done,in_review"),
    );
    expect(parsed.statuses).toEqual(["closed"]);
    expect(parsed.linkedIssueStatuses).toEqual(["done", "in_review"]);
    expect(experienceFeedbackFilterApiParams(parsed, "UTC")).toEqual({
      statuses: "closed",
      linked_issue_statuses: "done,in_review",
    });
  });

  it("sends type_keys when more than one type is selected", () => {
    expect(
      experienceFeedbackFilterApiParams({
        ...EMPTY_EXPERIENCE_FEEDBACK_FILTER,
        types: ["problem", "requirement"],
      }, "UTC"),
    ).toEqual({ type_keys: "problem,requirement" });
  });

  it("counts active filter groups and detects activity", () => {
    expect(experienceFeedbackFilterIsActive(EMPTY_EXPERIENCE_FEEDBACK_FILTER)).toBe(false);
    expect(experienceFeedbackFilterCount(EMPTY_EXPERIENCE_FEEDBACK_FILTER)).toBe(0);
    expect(
      experienceFeedbackFilterCount({
        ...EMPTY_EXPERIENCE_FEEDBACK_FILTER,
        keyword: "x",
        submitterIds: ["u1"],
        assigneeIds: ["u1"],
        statuses: ["pending"],
        types: ["problem"],
        createdFrom: "2026-12-01",
        linkedIssueStatuses: ["done"],
      }),
    ).toBe(7);
    expect(
      experienceFeedbackFilterIsActive({ ...EMPTY_EXPERIENCE_FEEDBACK_FILTER, keyword: " " }),
    ).toBe(false);
  });

  it("toggles a value in and out", () => {
    expect(toggleFilterValue([], "a")).toEqual(["a"]);
    expect(toggleFilterValue(["a", "b"], "a")).toEqual(["b"]);
  });
});
