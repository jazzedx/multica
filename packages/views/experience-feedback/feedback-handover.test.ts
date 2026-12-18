// @vitest-environment node
import { expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { experienceFeedbackKeys } from "@multica/core/experience-feedback/queries";
import { projectKeys } from "@multica/core/projects";
import { createQueryClient } from "@multica/core/query-client";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import {
  feedbackHandoverProject,
  FEEDBACK_HANDOVER_PROJECT_NAME,
  openExperienceFeedbackHandover,
} from "./feedback-handover";

const modal = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@multica/core/modals", () => ({ useModalStore: { getState: () => modal } }));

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

it("reads the detail and projects from the query cache, skipping archived projects", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 500 }));
  vi.stubGlobal("fetch", fetch);
  setApiInstance(new ApiClient("https://example.test"));
  const client = createQueryClient();
  client.setQueryData(experienceFeedbackKeys.detail("ws", "VERT-BUG-1"), {
    display_id: "VERT-BUG-1", type_key: "requirement", title: "Cached", body: "body",
  });
  client.setQueryData(projectKeys.list("ws"), {
    projects: [
      { ...full, id: "archived", archived_at: "2026-01-01T00:00:00Z" },
      { ...full, id: "live", archived_at: null },
    ],
  });

  await openExperienceFeedbackHandover({
    queryClient: client,
    workspaceId: "ws",
    row: { display_id: "VERT-BUG-1" } as ExperienceFeedbackListItem,
    sceneLine: "scene",
  });

  expect(fetch).not.toHaveBeenCalled();
  expect(modal.open).toHaveBeenCalledWith(
    "create-issue",
    expect.objectContaining({ initial_title: "Cached", project_id: "live" }),
  );
  vi.unstubAllGlobals();
});
