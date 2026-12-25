// @vitest-environment node

import { describe, expect, it } from "vitest";
import { boardMembers } from "./workspace";

describe("boardMembers", () => {
  it("draws people only, never the workspace service account", () => {
    const people = boardMembers([
      { id: "m1", user_id: "u1", name: "Alice", kind: "human", created_at: "2026-01-01T00:00:00Z" },
      { id: "m2", user_id: "svc", name: "Self-hosted cloud", kind: "service", created_at: "2026-01-02T00:00:00Z" },
      { id: "m3", user_id: "u2", name: "Bob", created_at: "2026-01-03T00:00:00Z" },
    ]);
    expect(people.map((person) => person.user_id)).toEqual(["u1", "u2"]);
  });
});
