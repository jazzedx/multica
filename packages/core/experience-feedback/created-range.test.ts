// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createdRangeApiParams } from "./created-range";

describe("created range in the viewer's time zone", () => {
  it("covers whole Beijing days", () => {
    expect(createdRangeApiParams("2026-12-16", "2026-12-22", "Asia/Shanghai")).toEqual({
      created_from: "2026-12-15T16:00:00.000Z",
      created_to: "2026-12-22T16:00:00.000Z",
    });
  });

  it("follows the clock change within a range", () => {
    // New York leaves daylight time on 1 November 2026: that day has 25 hours.
    expect(createdRangeApiParams("2026-11-01", "2026-11-01", "America/New_York")).toEqual({
      created_from: "2026-11-01T04:00:00.000Z",
      created_to: "2026-11-02T05:00:00.000Z",
    });
    // And enters it on 8 March: 23 hours.
    expect(createdRangeApiParams("2026-03-08", "2026-03-08", "America/New_York")).toEqual({
      created_from: "2026-03-08T05:00:00.000Z",
      created_to: "2026-03-09T04:00:00.000Z",
    });
  });

  it("starts the day at its first instant where midnight is skipped", () => {
    // Santiago jumps from 23:59 on 5 September 2026 to 01:00 on the 6th.
    expect(createdRangeApiParams("2026-09-06", "", "America/Santiago")).toEqual({
      created_from: "2026-09-06T04:00:00.000Z",
    });
  });

  it("sends only the bounds that are set", () => {
    expect(createdRangeApiParams("", "", "Asia/Shanghai")).toEqual({});
    expect(createdRangeApiParams("", "2026-12-31", "UTC")).toEqual({
      created_to: "2027-01-01T00:00:00.000Z",
    });
  });

  it("leaves out values that are not calendar days", () => {
    for (const bad of ["yesterday", "2026-02-31", "2026-13-01", "2026-12-16T00:00:00Z", "12026-01-01"]) {
      expect(createdRangeApiParams(bad, bad, "Asia/Shanghai")).toEqual({});
    }
    expect(createdRangeApiParams("2026-02-31", "2026-03-01", "UTC")).toEqual({
      created_to: "2026-03-02T00:00:00.000Z",
    });
  });

  it("counts an unknown time zone as UTC", () => {
    expect(createdRangeApiParams("2026-12-16", "2026-12-16", "Mars/Olympus")).toEqual({
      created_from: "2026-12-16T00:00:00.000Z",
      created_to: "2026-12-17T00:00:00.000Z",
    });
  });
});
