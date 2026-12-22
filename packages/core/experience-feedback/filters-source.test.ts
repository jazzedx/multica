import { describe, expect, it } from "vitest";
import {
  EMPTY_EXPERIENCE_FEEDBACK_FILTER,
  experienceFeedbackFilterApiParams,
  experienceFeedbackFilterCount,
  experienceFeedbackFilterIsActive,
  parseExperienceFeedbackFilter,
  serializeExperienceFeedbackFilter,
  type ExperienceFeedbackFilter,
} from "./filters";

const base: ExperienceFeedbackFilter = { ...EMPTY_EXPERIENCE_FEEDBACK_FILTER };

describe("experience feedback source filter", () => {
  it("round-trips the source workspace through the URL query", () => {
    const filter: ExperienceFeedbackFilter = { ...base, sourceWorkspaceId: "ws-inteplm" };
    const params = serializeExperienceFeedbackFilter(filter);
    expect(params.get("source")).toBe("ws-inteplm");
    expect(parseExperienceFeedbackFilter(params)).toEqual(filter);
  });

  it("leaves the source out of the URL when all sources are selected", () => {
    expect(serializeExperienceFeedbackFilter(base).has("source")).toBe(false);
    expect(parseExperienceFeedbackFilter(new URLSearchParams())).toEqual(base);
  });

  it("maps the source to the list endpoint's source_workspace_id", () => {
    expect(experienceFeedbackFilterApiParams(base, "UTC")).toEqual({});
    expect(
      experienceFeedbackFilterApiParams({ ...base, sourceWorkspaceId: "ws-inteplm" }, "UTC"),
    ).toEqual({ source_workspace_id: "ws-inteplm" });
  });

  it("counts the source as an active filter group", () => {
    expect(experienceFeedbackFilterIsActive(base)).toBe(false);
    expect(experienceFeedbackFilterCount(base)).toBe(0);
    const withSource = { ...base, sourceWorkspaceId: "ws-inteplm" };
    expect(experienceFeedbackFilterIsActive(withSource)).toBe(true);
    expect(experienceFeedbackFilterCount(withSource)).toBe(1);
  });
});
