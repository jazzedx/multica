// @vitest-environment node
import { expect, it } from "vitest";
import type { MemberActivityPerson } from "@multica/core/dashboard";
import { nextMemberActivitySort, sortMemberActivity } from "./member-activity-model";

const person = (name: string, over: Partial<MemberActivityPerson> = {}): MemberActivityPerson => ({
  user_id: name, name, avatar_url: null, last_active_on: null,
  chats_started: 0, messages_sent: 0, issues_created: 0, comments: 0, ...over,
});
const names = (rows: MemberActivityPerson[]) => rows.map((row) => row.name);

it("keeps rows without a value last in both directions and breaks ties by name", () => {
  const rows = [
    person("Cy", { comments: null }),
    person("Bo", { comments: 2 }),
    person("Al", { comments: 2 }),
    person("Di", { comments: 9 }),
  ];
  expect(names(sortMemberActivity(rows, { key: "comments", direction: "desc" }, "en"))).toEqual(["Di", "Al", "Bo", "Cy"]);
  expect(names(sortMemberActivity(rows, { key: "comments", direction: "asc" }, "en"))).toEqual(["Al", "Bo", "Di", "Cy"]);
});

it("sorts the last active day as a date and leaves the input alone", () => {
  const rows = [person("Al", { last_active_on: "2026-03-01" }), person("Bo"), person("Cy", { last_active_on: "2026-03-18" })];
  expect(names(sortMemberActivity(rows, { key: "last_active_on", direction: "desc" }, "en"))).toEqual(["Cy", "Al", "Bo"]);
  expect(names(rows)).toEqual(["Al", "Bo", "Cy"]);
});

it("opens a count at its largest value, a name at A, and flips on the second click", () => {
  const byName = { key: "name", direction: "asc" } as const;
  const byChats = nextMemberActivitySort(byName, "chats_started");
  expect(byChats).toEqual({ key: "chats_started", direction: "desc" });
  expect(nextMemberActivitySort(byChats, "chats_started").direction).toBe("asc");
  expect(nextMemberActivitySort(byChats, "name")).toEqual(byName);
});
