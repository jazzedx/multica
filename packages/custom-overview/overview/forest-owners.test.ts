// @vitest-environment node
import type { Issue } from "@multica/core/types";
import { expect, it } from "vitest";
import { buildForestOwners, FOREST_OWNER_TONES } from "./forest-owners";

const issue = (id: string, owner: string) =>
  ({ id, assignee_id: owner === "unassigned" ? null : owner, assignee_type: owner === "unassigned" ? null : "agent" }) as Issue;

it("counts owners and excludes unassigned from the owner total", () => {
  const issues = [issue("1", "a"), issue("2", "a"), issue("3", "b"), issue("4", "unassigned")];
  const owners = buildForestOwners(
    issues,
    (item) => ({
      id: item.assignee_id ? "agent/" + item.assignee_id : "unassigned",
      label: item.assignee_id ?? "Unassigned",
    }),
    (count) => `Other (${count})`,
  );
  expect(owners.buckets.map((bucket) => [bucket.id, bucket.count, bucket.tone])).toEqual([
    ["agent/a", 2, FOREST_OWNER_TONES[0]],
    ["agent/b", 1, FOREST_OWNER_TONES[1]],
    ["unassigned", 1, FOREST_OWNER_TONES[2]],
  ]);
  expect(owners.ownerCount).toBe(2);
  expect(owners.unassignedCount).toBe(1);
  expect(owners.colorOf("agent/a")).toBe("var(--viz-iris)");
});

it("folds owners past the palette into one other bucket", () => {
  const issues = Array.from({ length: 10 }, (_, owner) =>
    Array.from({ length: 10 - owner }, (_, task) => issue(`${owner}-${task}`, `o${owner}`)),
  ).flat();
  const owners = buildForestOwners(
    issues,
    (item) => ({ id: item.assignee_id!, label: item.assignee_id! }),
    (count) => `Other (${count})`,
  );
  expect(owners.buckets).toHaveLength(FOREST_OWNER_TONES.length);
  const other = owners.buckets[owners.buckets.length - 1]!;
  expect(other.other).toBe(true);
  expect(other.label).toBe("Other (6)");
  expect(other.count).toBe(3 + 2 + 1);
  expect(owners.bucketOf(issue("9-0", "o9"))).toBe(other.id);
  expect(owners.colorOf(other.id)).toBe(`var(--viz-${FOREST_OWNER_TONES[FOREST_OWNER_TONES.length - 1]})`);
  expect(owners.ownerCount).toBe(10);
});
