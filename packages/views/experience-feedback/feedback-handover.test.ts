// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { experienceFeedbackKeys } from "@multica/core/experience-feedback/queries";
import { projectKeys } from "@multica/core/projects";
import { createQueryClient } from "@multica/core/query-client";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { useFeedbackHandoverStore } from "@multica/core/experience-feedback/handover-store";
import type { Issue } from "@multica/core/types";
import { createI18n } from "@multica/core/i18n/react";
import enIssues from "../locales/en/issues.json";
import { buildFeedbackHandoverDescription, feedbackHandoverProject, openExperienceFeedbackHandover } from "./feedback-handover";
import type { FeedbackT } from "./feedback-labels";

const t = createI18n("en", { en: { issues: enIssues } }).getFixedT("en", "issues") as FeedbackT;

const modal = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@multica/core/modals", () => ({ useModalStore: { getState: () => modal } }));

beforeEach(() => {
  modal.open.mockReset();
  useFeedbackHandoverStore.setState({ lastProject: {} });
});

const fixFast = { id: "a", title: "Quick fixes" };
const intake = { id: "b", title: "Feedback intake" };

it("preselects only the remembered project, never one picked by its name", () => {
  expect(feedbackHandoverProject([fixFast, intake], null)).toBeUndefined();
  expect(feedbackHandoverProject([fixFast, intake], "b")).toEqual(intake);
  expect(feedbackHandoverProject([fixFast], "gone")).toBeUndefined();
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
      { ...intake, id: "archived", archived_at: "2026-01-01T00:00:00Z" },
      { ...intake, id: "live", archived_at: null },
    ],
  });

  useFeedbackHandoverStore.getState().remember("ws", "requirement", "archived");
  await openExperienceFeedbackHandover({
    queryClient: client,
    workspaceId: "ws",
    row: { display_id: "VERT-BUG-1" } as ExperienceFeedbackListItem,
    sceneLine: "scene",
    t,
  });

  expect(fetch).not.toHaveBeenCalled();
  expect(modal.open).toHaveBeenCalledWith(
    "create-issue",
    expect.objectContaining({ initial_title: "Cached", project_id: null, feedback_ref: "VERT-BUG-1" }),
  );

  // The project the task was created in is preselected next time, per type.
  const payload = modal.open.mock.calls[0]![1] as { on_created: (issue: Issue) => Promise<void> };
  await payload.on_created({ id: "issue-1", project_id: "live" } as Issue);
  modal.open.mockClear();
  await openExperienceFeedbackHandover({
    queryClient: client,
    workspaceId: "ws",
    row: { display_id: "VERT-BUG-1" } as ExperienceFeedbackListItem,
    sceneLine: "scene",
    t,
  });
  expect(modal.open).toHaveBeenCalledWith("create-issue", expect.objectContaining({ project_id: "live" }));
  expect(useFeedbackHandoverStore.getState().lastProject).toEqual({ "ws:requirement": "live" });
  vi.unstubAllGlobals();
});

it("writes the handover description in the viewer's language", () => {
  expect(
    buildFeedbackHandoverDescription(t, { typeKey: "problem", sceneLine: "Boards", title: " Crash ", body: "" }),
  ).toBe("[Feedback type] Bug report\n\n[Feedback scene] Boards\n\n[Feedback title] Crash\n\n[Feedback description]\n(none)");
});
