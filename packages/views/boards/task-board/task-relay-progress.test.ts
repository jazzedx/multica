// @vitest-environment node
import { describe, expect, it } from "vitest";
import { TASK_RELAY_PHASE_IDS } from "./task-relay-progress";

describe("TASK_RELAY_PHASE_IDS", () => {
  it("maps workflow columns in relay order", () => {
    expect([...TASK_RELAY_PHASE_IDS]).toEqual([
      "req",
      "design",
      "dev",
      "test",
      "audit",
      "merge",
      "sync",
    ]);
  });
});