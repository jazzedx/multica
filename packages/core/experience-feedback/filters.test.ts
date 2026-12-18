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
    expect(experienceFeedbackFilterApiParams(EMPTY_EXPERIENCE_FEEDBACK_FILTER)).toEqual({});
    expect(
      experienceFeedbackFilterApiParams({
        keyword: "  crash ",
        submitterIds: ["me"],
        assigneeIds: ["unassigned"],
        statuses: ["pending"],
        types: ["problem"],
        createdFrom: "2026-12-01",
        createdTo: "",
      }),
    ).toEqual({
      q: "crash",
      submitter_ids: "me",
      assignee_ids: "unassigned",
      statuses: "pending",
      type_key: "problem",
      created_from: "2026-12-01",
    });
  });

  it("sends type_keys when more than one type is selected", () => {
    expect(
      experienceFeedbackFilterApiParams({
        ...EMPTY_EXPERIENCE_FEEDBACK_FILTER,
        types: ["problem", "requirement"],
      }),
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
      }),
    ).toBe(6);
    expect(
      experienceFeedbackFilterIsActive({ ...EMPTY_EXPERIENCE_FEEDBACK_FILTER, keyword: " " }),
    ).toBe(false);
  });

  it("toggles a value in and out", () => {
    expect(toggleFilterValue([], "a")).toEqual(["a"]);
    expect(toggleFilterValue(["a", "b"], "a")).toEqual(["b"]);
  });
});
