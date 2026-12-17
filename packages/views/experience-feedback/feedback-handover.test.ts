// @vitest-environment node
import { expect, it, vi } from "vitest";
import { feedbackHandoverProject, FEEDBACK_HANDOVER_PROJECT_NAME } from "./feedback-handover";

vi.mock("@multica/core/modals", () => ({ useModalStore: {} }));

const fast = { id: "a", title: "Multica 快速修复", visibility: "workspace", status: "in_progress" } as const;
const full = { ...fast, id: "b", title: FEEDBACK_HANDOVER_PROJECT_NAME };

it("offers the active shared fast project for bugs and optimizations", () => {
  for (const type of ["problem", "optimization"]) {
    expect(feedbackHandoverProject([full, fast], type)).toEqual(fast);
  }
  expect(feedbackHandoverProject([fast, full], "requirement")).toEqual(full);
});

it("does not redirect to private, paused or ambiguous projects", () => {
  expect(feedbackHandoverProject([{ ...fast, visibility: "private" }, full], "problem")).toEqual(full);
  expect(feedbackHandoverProject([{ ...fast, status: "paused" }, full], "problem")).toEqual(full);
  expect(feedbackHandoverProject([fast, { ...fast, id: "c" }, full], "problem")).toEqual(full);
  expect(feedbackHandoverProject([], "problem")).toBeUndefined();
});
