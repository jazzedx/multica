// @vitest-environment node
import { describe, expect, it } from "vitest";
import { humanMembers, isServiceAccountMember } from "./members";

describe("humanMembers", () => {
  it("drops the workspace service account and keeps rows without a kind", () => {
    const rows = [
      { user_id: "a", kind: "human" },
      { user_id: "b" },
      { user_id: "svc", kind: "service" },
      { user_id: "c", kind: "robot" },
    ];
    expect(humanMembers(rows).map((m) => m.user_id)).toEqual(["a", "b", "c"]);
    expect(isServiceAccountMember(rows[2]!)).toBe(true);
    expect(isServiceAccountMember({ kind: null })).toBe(false);
  });
});
