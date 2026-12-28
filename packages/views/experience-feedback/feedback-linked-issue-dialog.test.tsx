/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithI18n } from "../test/i18n";

const getLinkedIssue = vi.fn();
vi.mock("@multica/core/api", () => ({
  api: {
    getExperienceFeedbackLinkedIssue: (...args: unknown[]) => getLinkedIssue(...args),
  },
}));
vi.mock("../common/relative-time", () => ({ RelativeTime: ({ value }: { value: string }) => <span>{value}</span> }));
vi.mock("../issues/utils/status-label", () => ({ useStatusLabel: () => (key: string) => key }));
vi.mock("../issues/components/activity-text", () => ({ formatActivity: () => "activity" }));
vi.mock("../editor", () => ({
  ReadonlyContent: ({
    content,
    attachments,
  }: {
    content: string;
    attachments?: Array<{ id: string }>;
  }) => (
    <div data-testid="content" data-attachments={(attachments ?? []).map((a) => a.id).join(",")}>
      {content}
    </div>
  ),
}));
vi.mock("../issues/components/comment-card", () => ({
  AttachmentList: ({ attachments }: { attachments?: Array<{ id: string }> }) => (
    <div data-testid="attachment-list">{(attachments ?? []).map((a) => a.id).join(",")}</div>
  ),
}));

import { FeedbackLinkedIssueDialog } from "./feedback-linked-issue-dialog";

afterEach(() => {
  cleanup();
  getLinkedIssue.mockReset();
});

function attachment(id: string, commentId: string | null) {
  return {
    id,
    workspace_id: "ws-hub",
    issue_id: "issue-1",
    comment_id: commentId,
    chat_session_id: null,
    chat_message_id: null,
    uploader_type: "agent",
    uploader_id: "agent-1",
    filename: id + ".png",
    url: "/api/attachments/" + id + "/download",
    download_url: "/api/attachments/" + id + "/download",
    markdown_url: "/api/attachments/" + id + "/download",
    content_type: "image/png",
    size_bytes: 100,
    created_at: "2026-12-28T09:46:26Z",
  };
}

describe("FeedbackLinkedIssueDialog", () => {
  it("shows the design images attached to the linked task and its comments", async () => {
    getLinkedIssue.mockResolvedValue({
      id: "issue-1",
      identifier: "VTX-493",
      title: "增加适配于FDE工作台的模式",
      description: "Design brief",
      status: "todo",
      status_category: "todo",
      priority: "high",
      created_at: "2026-12-28T08:00:00Z",
      updated_at: "2026-12-28T09:00:00Z",
      labels: [],
      attachments: [attachment("att-issue", null)],
      activity: [
        {
          type: "comment",
          id: "comment-1",
          actor_type: "agent",
          actor_id: "agent-1",
          actor_name: "方案设计智能体",
          created_at: "2026-12-28T09:46:26Z",
          content: "方案设计交付",
          attachments: [attachment("att-comment", "comment-1")],
        },
      ],
      actor_names: {},
      status_names: {},
      read_only: true,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithI18n(
      <QueryClientProvider client={client}>
        <FeedbackLinkedIssueDialog
          wsId="ws-source"
          refId="VERT-FEAT-23"
          issueId="issue-1"
          identifier="VTX-493"
          open
          onOpenChange={vi.fn()}
        />
      </QueryClientProvider>,
      { locale: "zh-Hans" },
    );
    await waitFor(() => expect(screen.getByText("增加适配于FDE工作台的模式")).toBeInTheDocument());
    const contents = screen.getAllByTestId("content");
    expect(contents[0]).toHaveAttribute("data-attachments", "att-issue");
    expect(contents[1]).toHaveAttribute("data-attachments", "att-comment");
    expect(screen.getByTestId("attachment-list")).toHaveTextContent("att-comment");
  });
});
