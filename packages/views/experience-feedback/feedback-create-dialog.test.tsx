import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import { FeedbackCreateDialog } from "./feedback-create-dialog";

vi.mock("./feedback-rich-editor-field", () => ({ FeedbackRichEditorField: () => null }));
vi.mock("./feedback-scene-catalog", () => ({
  useFeedbackSceneCatalog: () => ({ groups: [], defaultSceneKey: "boards.task" }),
}));
vi.mock("./feedback-scene-select", () => ({ FeedbackSceneSelect: () => null }));
vi.mock("./feedback-type-picker", () => ({ FeedbackTypePicker: () => null }));
vi.mock("./feedback-attachment-field", () => ({
  FeedbackAttachmentField: ({ onChange }: { onChange: (next: unknown[]) => void }) => (
    <button type="button" onClick={() => onChange([
      { key: "k1", id: "att-1", filename: "shot.png", sizeBytes: 1, status: "done" },
    ])}>
      attach-done
    </button>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("reuses the request key on lost replies and rotates it after an edit or a successful submission", async () => {
  const keys: Array<string | null> = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.method !== "POST") return Response.json({ matches: [] });
    keys.push(new Headers(init.headers).get("Idempotency-Key"));
    if (keys.length < 3) throw new TypeError("lost reply");
    return Response.json({
      id: "feedback", display_id: "F-1", title: "Changed", type_key: "problem",
      scene_key: "boards.task", status: "pending", updated_at: "2026-01-01",
    });
  });
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const close = vi.fn();
  renderWithI18n(<QueryClientProvider client={client}>
    <FeedbackCreateDialog open workspaceId="ws" onOpenChange={close} onExisting={vi.fn()} />
  </QueryClientProvider>, { locale: "zh-Hans" });
  const title = await screen.findByLabelText(/^标题/);
  const submit = async (n: number) => {
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(keys).toHaveLength(n));
    await waitFor(() => expect(screen.getByRole("button", { name: "提交" })).toBeEnabled());
  };
  fireEvent.change(title, { target: { value: "First" } });
  await submit(1);
  await submit(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  fireEvent.change(title, { target: { value: "Changed" } });
  await submit(3);
  expect(keys[2]).not.toBe(keys[1]);
  await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  fireEvent.change(title, { target: { value: "Changed" } });
  await submit(4);
  expect(keys[3]).not.toBe(keys[2]);
});

it("keeps the attachments when Esc is pressed while the submit is in flight", async () => {
  const deleted: string[] = [];
  let release: (() => void) | undefined;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "DELETE") {
      deleted.push(new URL(url).pathname);
      return new Response(null, { status: 204 });
    }
    if (init.method !== "POST") return Response.json({ matches: [] });
    await new Promise<void>((resolve) => { release = resolve; });
    return Response.json({
      id: "feedback", display_id: "F-1", title: "First", type_key: "problem",
      scene_key: "boards.task", status: "pending", updated_at: "2026-01-01",
    });
  });
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const close = vi.fn();
  renderWithI18n(<QueryClientProvider client={client}>
    <FeedbackCreateDialog open workspaceId="ws" onOpenChange={close} onExisting={vi.fn()} />
  </QueryClientProvider>, { locale: "zh-Hans" });
  fireEvent.change(await screen.findByLabelText(/^标题/), { target: { value: "First" } });
  fireEvent.click(screen.getByRole("button", { name: "attach-done" }));
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await screen.findByRole("button", { name: "提交中…" });
  await waitFor(() => expect(release).toBeDefined());

  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(close).not.toHaveBeenCalled();

  release?.();
  await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  expect(deleted).toEqual([]);
});

it("deletes unsubmitted attachments when the dialog unmounts with the page", async () => {
  const deleted: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "DELETE") {
      deleted.push(new URL(url).pathname);
      return new Response(null, { status: 204 });
    }
    return Response.json({ matches: [] });
  });
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = renderWithI18n(<QueryClientProvider client={client}>
    <FeedbackCreateDialog open workspaceId="ws" onOpenChange={vi.fn()} onExisting={vi.fn()} />
  </QueryClientProvider>, { locale: "zh-Hans" });
  fireEvent.click(await screen.findByRole("button", { name: "attach-done" }));
  unmount();
  await waitFor(() => expect(deleted).toEqual(["/api/attachments/att-1"]));
});
