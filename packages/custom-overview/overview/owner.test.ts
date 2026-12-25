// @vitest-environment node
import { describe, expect, it } from "vitest";
import { issueOwner, type OwnerNames } from "./owner";

const names: OwnerNames = {
  agents: new Map([["a1", "Builder"]]),
  squads: new Map([["s1", "Archived team"]]),
  members: new Map([["u1", "Ada"], ["u2", "Grace"]]),
};
const labels = { unassigned: "Unassigned", member: "Member", agent: "Agent", squad: "Squad" };
const owner = (assignee_type: "member" | "agent" | "squad" | null, assignee_id: string | null) =>
  issueOwner({ assignee_type, assignee_id }, names, labels);

describe("issueOwner", () => {
  it("names each person separately", () => {
    expect(owner("member", "u1")).toEqual({ id: "member/u1", label: "Ada" });
    expect(owner("member", "u2")).toEqual({ id: "member/u2", label: "Grace" });
    expect(owner("member", "gone")).toEqual({ id: "member", label: "Member" });
  });

  it("never calls an unresolved squad or agent a member", () => {
    expect(owner("squad", "s1")).toEqual({ id: "squad/s1", label: "Archived team" });
    expect(owner("squad", "hidden")).toEqual({ id: "unresolved", label: "Squad" });
    expect(owner("agent", "a1")).toEqual({ id: "agent/a1", label: "Builder" });
    expect(owner("agent", "private")).toEqual({ id: "unresolved", label: "Agent" });
  });

  it("buckets unassigned issues", () => {
    expect(owner(null, null)).toEqual({ id: "unassigned", label: "Unassigned" });
  });
});
