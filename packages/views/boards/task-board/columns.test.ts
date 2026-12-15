// @vitest-environment node
import { describe, expect, it } from "vitest";
import { columnIdForStatus } from "./columns";

describe("columnIdForStatus", () => {
  it("maps known statuses", () => {
    expect(columnIdForStatus("in_review")).toBe("confirm");
    expect(columnIdForStatus("backlog")).toBe("inbox");
  });

  it("falls back to inbox", () => {
    expect(columnIdForStatus("unknown_status")).toBe("inbox");
  });
});