// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  FILTERED_BUILTIN_VIEWS,
  MY_WORK_BASELINES,
  MY_WORK_PRIMARY_SEGMENTS,
  MY_WORK_SEGMENT_ORDER,
  MY_WORK_SEGMENT_RELATIONS,
  filteredBuiltinBaseline,
  isMyWorkSegment,
  myWorkSegmentBaseline,
} from "./builtin-issue-views";

describe("My work built-in view segments", () => {
  it("lists assigned, owned agents and created by default, with no duplicates", () => {
    expect(FILTERED_BUILTIN_VIEWS.my_work.query).toEqual({
      relationFilters: ["assigned", "my_agents", "created"],
    });
    expect(MY_WORK_SEGMENT_RELATIONS.all).toEqual(["assigned", "my_agents", "created"]);
    expect(new Set(MY_WORK_SEGMENT_RELATIONS.all).size).toBe(MY_WORK_SEGMENT_RELATIONS.all.length);
  });

  it("maps every segment to its relation set in page order", () => {
    expect(MY_WORK_SEGMENT_ORDER).toEqual(["all", "assigned", "created", "my_agents", "subscribed"]);
    expect(MY_WORK_PRIMARY_SEGMENTS).toEqual(["all", "assigned", "created"]);
    expect(MY_WORK_SEGMENT_RELATIONS).toEqual({
      all: ["assigned", "my_agents", "created"],
      assigned: ["assigned"],
      created: ["created"],
      my_agents: ["my_agents"],
      subscribed: ["subscribed"],
    });
  });

  it("recognizes only known segments", () => {
    for (const segment of MY_WORK_SEGMENT_ORDER) expect(isMyWorkSegment(segment)).toBe(true);
    expect(isMyWorkSegment("blocked")).toBe(false);
    expect(isMyWorkSegment(undefined)).toBe(false);
  });

  it("returns the baseline for the active My work segment, and keeps other built-ins unchanged", () => {
    expect(filteredBuiltinBaseline({ id: "my_work" }, "created")?.raw.relationFilters).toEqual(["created"]);
    expect(filteredBuiltinBaseline({ id: "my_work" })?.raw.relationFilters).toEqual([
      "assigned",
      "my_agents",
      "created",
    ]);
    expect(filteredBuiltinBaseline({ id: "subscribed" }, "created")?.raw.relationFilters).toEqual([
      "subscribed",
    ]);
    expect(filteredBuiltinBaseline({ id: "saved-view-1" }, "created")).toBeNull();
    expect(myWorkSegmentBaseline("assigned")).toBe(MY_WORK_BASELINES.assigned);
  });
});
