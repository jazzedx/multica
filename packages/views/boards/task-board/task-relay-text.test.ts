// @vitest-environment node
import { describe, expect, it } from "vitest";
import enBoards from "../locales/en.json";
import { taskCardRelayDisplay, taskLaneRelayText, taskStandingTone } from "./task-relay-text";
import type { TaskRow } from "../boards-model";

const t = ((selector: (dict: typeof enBoards) => string) => selector(enBoards)) as Parameters<typeof taskCardRelayDisplay>[0];

const row = (over: Partial<TaskRow>): TaskRow =>
  ({
    lastActivity: "2026-12-01T00:00:00Z",
    ...over,
  }) as TaskRow;

describe("taskStandingTone", () => {
  it("maps standings to semantic tokens", () => {
    expect(taskStandingTone("running")).toBe("text-brand");
    expect(taskStandingTone("review")).toBe("text-warning");
    expect(taskStandingTone("attention")).toBe("text-destructive");
    expect(taskStandingTone("backlog")).toBe("text-muted-foreground");
  });
});

describe("taskCardRelayDisplay", () => {
  const now = "2026-12-10T00:00:00Z";

  it("shows wait once in the confirm lane", () => {
    const out = taskCardRelayDisplay(t, row({}), "review", "confirm", now);
    expect(out.show).toBe(true);
    expect(out.primary).toMatch(/Waiting/);
    expect(out.primary).not.toMatch(/Confirm/);
    expect(out.sub).toBeNull();
  });

  it("hides backlog relay in the inbox lane", () => {
    expect(taskCardRelayDisplay(t, row({}), "backlog", "inbox", now).show).toBe(false);
  });
});

describe("taskLaneRelayText", () => {
  const now = "2026-12-10T00:00:00Z";

  it("omits lane title for confirm review rows", () => {
    const text = taskLaneRelayText(t, row({}), "review", "confirm", now);
    expect(text).toMatch(/Waiting/);
    expect(text).not.toContain("·");
  });
});