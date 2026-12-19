/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithI18n } from "../test/i18n";

vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...await importOriginal<typeof import("@multica/core/paths")>(),
  useWorkspacePaths: () => ({ feedback: () => "/test/feedback" }),
}));
vi.mock("../navigation", () => ({ AppLink: "a" }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));

const flag = vi.hoisted(() => ({ on: true }));
vi.mock("@multica/core/config", () => ({ useFeatureEnabled: () => flag.on }));

const listExperienceFeedback = vi.fn();
vi.mock("@multica/core/api", () => ({
  api: { listExperienceFeedback: (...args: unknown[]) => listExperienceFeedback(...args) },
}));

import { IssueLinkedFeedback } from "./issue-linked-feedback";

function renderRow(locale: "en" | "zh-Hans" = "zh-Hans") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(
    <QueryClientProvider client={client}>
      <IssueLinkedFeedback issueId="issue-1" />
    </QueryClientProvider>,
    { locale },
  );
}

beforeEach(() => {
  flag.on = true;
});

afterEach(() => {
  cleanup();
  listExperienceFeedback.mockReset();
});

describe("IssueLinkedFeedback", () => {
  it("links each feedback item linked to the issue to the hub", async () => {
    listExperienceFeedback.mockResolvedValue({
      items: [
        { id: "fb-1", display_id: "VERT-BUG-3", title: "崩溃" },
        { id: "fb-2", display_id: "VERT-FEAT-6", title: "导出" },
      ],
      total: 2,
      page: 1,
      page_size: 5,
    });
    renderRow();
    expect(await screen.findByRole("link", { name: "VERT-BUG-3" })).toHaveAttribute(
      "href",
      "/test/feedback?ref=VERT-BUG-3",
    );
    expect(screen.getByRole("link", { name: "VERT-FEAT-6" })).toHaveAttribute(
      "href",
      "/test/feedback?ref=VERT-FEAT-6",
    );
    expect(screen.getByTestId("issue-linked-feedback")).toHaveTextContent("关联反馈");
    expect(listExperienceFeedback).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({ linked_issue_id: "issue-1" }),
    );
  });

  it("renders nothing when no feedback links to the issue", async () => {
    listExperienceFeedback.mockResolvedValue({ items: [], total: 0, page: 1, page_size: 5 });
    renderRow("en");
    await waitFor(() => expect(listExperienceFeedback).toHaveBeenCalled());
    expect(screen.queryByTestId("issue-linked-feedback")).toBeNull();
  });

  it("does not ask for feedback while the feedback hub is off", () => {
    flag.on = false;
    renderRow("en");
    expect(listExperienceFeedback).not.toHaveBeenCalled();
    expect(screen.queryByTestId("issue-linked-feedback")).toBeNull();
  });
});
