// @vitest-environment node
import { describe, expect, it } from "vitest";
import { taskStandingTone } from "./task-relay-text";

describe("taskStandingTone", () => {
  it("maps standings to semantic tokens", () => {
    expect(taskStandingTone("running")).toBe("text-brand");
    expect(taskStandingTone("review")).toBe("text-warning");
    expect(taskStandingTone("attention")).toBe("text-destructive");
    expect(taskStandingTone("backlog")).toBe("text-muted-foreground");
  });
});