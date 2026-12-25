// @vitest-environment node
import { expect, it } from "vitest";
import { InboxDecisionListSchema } from "./schemas";

it("keeps valid destinations when an inbox contains malformed or unknown decisions", () => {
  const id = "a9585f77-6334-4c5e-a5ca-28215def2702";
  const issue = { id, kind: "question", issue_id: id, identifier: "TEST-7" };
  const list = InboxDecisionListSchema.parse([
    { ...issue, kind: "future" }, null, { ...issue, identifier: "" },
    { ...issue, session_id: id }, issue, { id, kind: "action", session_id: id },
  ]);
  expect(list.map((row) => row.kind)).toEqual(["question", "action"]);
});
