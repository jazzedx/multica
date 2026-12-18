import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import { FeedbackDetailSheet } from "./feedback-detail-sheet";

vi.mock("./feedback-scene-catalog", () => ({
  useFeedbackSceneCatalog: () => ({ labelFor: () => "", sceneLineFor: () => "" }),
}));
vi.mock("./feedback-comment-composer", () => ({
  FeedbackCommentComposer: ({ value, onChange }: { value: string; onChange: (next: string) => void }) => (
    <textarea aria-label="comment-draft" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock("./feedback-comment-thread", () => ({ FeedbackCommentThread: () => null }));
vi.mock("./feedback-handler-cell", () => ({ FeedbackHandlerCell: () => null }));
vi.mock("./feedback-linked-issue-cell", () => ({ FeedbackLinkedIssueCell: () => null }));
vi.mock("./feedback-detail-attachments", () => ({ FeedbackDetailAttachments: () => null }));
vi.mock("./feedback-rich-editor-field", () => ({ FeedbackRichEditorField: () => null }));
vi.mock("./feedback-rich-text-field", () => ({ FeedbackRichTextField: () => null }));
vi.mock("../editor", () => ({ ReadonlyContent: () => null }));
vi.mock("../common/relative-time", () => ({ RelativeTime: () => null }));
vi.mock("./feedback-event-timeline", () => ({ FeedbackEventTimeline: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("does not carry an unsent comment over to another feedback", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/comments")) return Response.json([]);
    const ref = decodeURIComponent(pathname.split("/").at(-1) ?? "");
    return Response.json({
      id: ref, display_id: ref, type_key: "problem", title: `Title ${ref}`,
      scene_key: "boards.task", status: "pending", updated_at: "2026-01-01",
      reporter: { type: "member", id: "u1" }, body: "",
    });
  });
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const sheet = (refId: string) => (
    <QueryClientProvider client={client}>
      <FeedbackDetailSheet workspaceId="ws" refId={refId} initialTab="comments" onClose={vi.fn()} />
    </QueryClientProvider>
  );
  const { rerender } = renderWithI18n(sheet("F-1"), { locale: "zh-Hans" });
  fireEvent.change(await screen.findByLabelText("comment-draft"), { target: { value: "meant for F-1" } });
  expect(screen.getByLabelText("comment-draft")).toHaveValue("meant for F-1");

  rerender(sheet("F-2"));
  await screen.findByText("Title F-2");
  expect(await screen.findByLabelText("comment-draft")).toHaveValue("");
});
