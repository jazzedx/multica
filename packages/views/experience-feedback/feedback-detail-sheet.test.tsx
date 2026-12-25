import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import { FeedbackDetailSheet } from "./feedback-detail-sheet";

vi.mock("./feedback-scene-catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./feedback-scene-catalog")>()),
  useFeedbackSceneCatalog: () => ({
    groups: [{ id: "work", label: "工作", items: [
      { key: "work.projects", label: "项目" }, { key: "boards.collab.task", label: "任务" },
    ] }],
    labelFor: (key: string) => key,
    sceneLineFor: (key: string) => key,
  }),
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

it("reads the detail once after saving an edit", async () => {
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url);
    const method = init?.method ?? "GET";
    requests.push(`${method} ${pathname}`);
    if (pathname.endsWith("/comments")) return Response.json([]);
    return Response.json({
      id: "F-1", display_id: "F-1", type_key: "problem", title: "Title F-1",
      scene_key: "boards.task", status: "pending", updated_at: "2026-01-01",
      reporter: { type: "member", id: "u1" }, body: "",
      permissions: { can_edit: true },
    });
  });
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <FeedbackDetailSheet workspaceId="ws" refId="F-1" onClose={vi.fn()} />
    </QueryClientProvider>,
    { locale: "zh-Hans" },
  );
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
  requests.length = 0;
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "保存" })).toBeNull());
  const detailReads = requests.filter((r) => r === "GET /api/workspaces/ws/experience-feedback/F-1");
  expect(requests[0]).toBe("PUT /api/workspaces/ws/experience-feedback/F-1");
  expect(detailReads).toHaveLength(1);
});

it("edits classification from the list pencil and resets unsaved changes on cancel", async () => {
  const put = vi.fn();
  let item = {
    id: "feedback-1", display_id: "VERT-BUG-7", type_key: "problem", title: "Original",
    scene_key: "boards.task", status: "pending", updated_at: "2026-01-01",
    reporter: { type: "member", id: "u1" }, body: "Keep this", permissions: { can_edit: true },
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/comments")) return Response.json([]);
    if (init?.method === "PUT") {
      const payload = JSON.parse(String(init.body));
      put(payload);
      item = { ...item, ...payload };
    }
    return Response.json(item);
  });
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <FeedbackDetailSheet workspaceId="ws" refId="VERT-BUG-7" initialEditing onClose={vi.fn()} />
    </QueryClientProvider>,
    { locale: "zh-Hans" },
  );
  const type = (label: RegExp) => screen.getByRole("radio", { name: label });
  await screen.findByRole("radiogroup");
  expect(screen.getByRole("combobox")).toHaveTextContent("任务");
  fireEvent.click(type(/需求/));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(put).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  expect(type(/问题/)).toHaveAttribute("aria-checked", "true");
  fireEvent.click(type(/优化单/));
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name: "项目" }));
  expect(screen.getByRole("combobox")).toHaveTextContent("项目");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(put).toHaveBeenCalledWith({
    title: "Original", body: "Keep this", type_key: "optimization", scene_key: "work.projects",
  }));
  await waitFor(() => expect(screen.queryByRole("radiogroup")).toBeNull());
  expect(screen.getByText("VERT-BUG-7")).toBeInTheDocument();
  expect(screen.getByText("work.projects")).toBeInTheDocument();
});

it("says a linked task drives the feedback only once it is accepted", async () => {
  const detail = {
    id: "F-1", display_id: "F-1", type_key: "problem", title: "Linked",
    scene_key: "boards.task", status: "pending", updated_at: "2026-01-01",
    reporter: { type: "member", id: "u1" }, body: "",
    linked_issue: { id: "i1", identifier: "MUL-1" },
  };
  vi.stubGlobal("fetch", async (url: string) =>
    new URL(url).pathname.endsWith("/comments") ? Response.json([]) : Response.json(detail),
  );
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <FeedbackDetailSheet workspaceId="ws" refId="F-1" onClose={vi.fn()} />
    </QueryClientProvider>,
    { locale: "zh-Hans" },
  );
  expect(await screen.findByText(/尚未接纳/)).toBeInTheDocument();
  expect(screen.queryByText("处理人随主任务同步")).toBeNull();
  cleanup();

  detail.status = "accepted";
  const accepted = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={accepted}>
      <FeedbackDetailSheet workspaceId="ws" refId="F-1" onClose={vi.fn()} />
    </QueryClientProvider>,
    { locale: "zh-Hans" },
  );
  expect(await screen.findByText("处理人随主任务同步")).toBeInTheDocument();
});

it("renders the hub copy in English for an English viewer", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    new URL(url).pathname.endsWith("/comments")
      ? Response.json([])
      : Response.json({
          id: "F-1", display_id: "F-1", type_key: "problem", title: "English",
          scene_key: "boards.task", status: "pending", updated_at: "2026-01-01",
          reporter: { type: "member", id: "u1" }, body: "",
        }),
  );
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <FeedbackDetailSheet workspaceId="ws" refId="F-1" onClose={vi.fn()} />
    </QueryClientProvider>,
    { locale: "en" },
  );
  await screen.findByText("English");
  for (const tab of ["Details", "Workflow", "Comments", "Activity"]) {
    expect(screen.getByRole("button", { name: tab })).toBeInTheDocument();
  }
  expect(screen.getByText("Pending")).toBeInTheDocument();
  expect(screen.getByText("Bug")).toBeInTheDocument();
  expect(document.body.textContent ?? "").not.toMatch(/[\u4e00-\u9fff]/);
});
