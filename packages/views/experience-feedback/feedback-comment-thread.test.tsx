import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { FeedbackCommentThread } from "./feedback-comment-thread";

vi.mock("../common/relative-time", () => ({ RelativeTime: () => null }));
vi.mock("../rich-content", () => ({
  RichContent: ({ content }: { content: string }) => <p data-testid="comment-body">{content}</p>,
}));
vi.mock("../editor", () => ({
  Attachment: ({ attachment }: { attachment: { kind: "record"; attachment: { id: string } } }) => (
    <img data-testid={`comment-image-${attachment.attachment.id}`} alt="" />
  ),
  AttachmentDownloadProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ImageThumbnailsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

afterEach(cleanup);

const attachment = {
  id: "att-1",
  workspace_id: "ws-1",
  issue_id: null,
  comment_id: null,
  chat_session_id: null,
  chat_message_id: null,
  uploader_type: "member",
  uploader_id: "u-1",
  filename: "shot.png",
  url: "/api/attachments/att-1/download",
  download_url: "/api/attachments/att-1/download",
  markdown_url: "/api/attachments/att-1/download",
  content_type: "image/png",
  size_bytes: 10,
  created_at: "2026-01-01T00:00:00Z",
};

describe("FeedbackCommentThread images", () => {
  it("renders an image-only comment as a thumbnail attachment", () => {
    renderWithI18n(
      <FeedbackCommentThread
        reporterUserId="u-1"
        comments={[
          {
            id: "c-1",
            author_type: "member",
            author_id: "u-1",
            content: "",
            created_at: "2026-01-01T00:00:00Z",
            attachments: [attachment],
          },
        ]}
      />,
      { locale: "en" },
    );
    expect(screen.getByTestId("comment-image-att-1")).toBeInTheDocument();
  });

  it("does not repeat an image already embedded in the comment body", () => {
    renderWithI18n(
      <FeedbackCommentThread
        reporterUserId="u-1"
        comments={[
          {
            id: "c-1",
            author_type: "member",
            author_id: "u-1",
            content: "see ![shot](/api/attachments/att-1/download)",
            created_at: "2026-01-01T00:00:00Z",
            attachments: [attachment],
          },
        ]}
      />,
      { locale: "en" },
    );
    expect(screen.getByTestId("comment-body")).toBeInTheDocument();
    expect(screen.queryByTestId("comment-image-att-1")).toBeNull();
  });
});
