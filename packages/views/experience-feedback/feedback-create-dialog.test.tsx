import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { renderWithI18n } from "../test/i18n";
import { FeedbackCreateDialog } from "./feedback-create-dialog";

vi.mock("./feedback-rich-editor-field", () => ({ FeedbackRichEditorField: () => null }));
vi.mock("./feedback-scene-catalog", () => ({
  useFeedbackSceneCatalog: () => ({ groups: [], defaultSceneKey: "boards.task" }),
}));
// Stand-ins that show the current choice and switch to a non-default one.
vi.mock("./feedback-scene-select", () => ({
  FeedbackSceneSelect: ({ value, onValueChange }: { value: string; onValueChange: (key: string) => void }) => (
    <button type="button" data-testid="scene" onClick={() => onValueChange("ops.other")}>{value}</button>
  ),
}));
vi.mock("./feedback-type-picker", () => ({
  FeedbackTypePicker: ({ value, onValueChange }: { value: string; onValueChange: (key: string) => void }) => (
    <button type="button" data-testid="type" onClick={() => onValueChange("requirement")}>{value}</button>
  ),
}));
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
  await screen.findByRole("button", { name: "提交中..." });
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

function stubSimilar(deleted: string[]) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (init.method === "DELETE") {
      deleted.push(new URL(url).pathname);
      return new Response(null, { status: 204 });
    }
    return Response.json({
      matches: [{ display_id: "VERT-BUG-1", title: "Existing", status: "pending", type_key: "problem" }],
    });
  });
  setApiInstance(new ApiClient("https://example.test"));
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

it("views a similar feedback without discarding the draft when the host keeps it", async () => {
  const deleted: string[] = [];
  const client = stubSimilar(deleted);
  const close = vi.fn();
  const onExisting = vi.fn();
  renderWithI18n(<QueryClientProvider client={client}>
    <FeedbackCreateDialog open workspaceId="ws" onOpenChange={close} onExisting={onExisting} keepsDraftOnExisting />
  </QueryClientProvider>, { locale: "zh-Hans" });
  fireEvent.click(await screen.findByRole("button", { name: "attach-done" }));
  fireEvent.change(screen.getByLabelText(/^标题/), { target: { value: "Similar" } });
  fireEvent.click(await screen.findByRole("button", { name: "查看已有" }));
  expect(onExisting).toHaveBeenCalledWith("VERT-BUG-1");
  expect(close).toHaveBeenCalledWith(false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(deleted).toEqual([]);
});

it("asks before a host that unmounts the dialog loses the draft", async () => {
  const deleted: string[] = [];
  const client = stubSimilar(deleted);
  const onExisting = vi.fn();
  renderWithI18n(<QueryClientProvider client={client}>
    <FeedbackCreateDialog open workspaceId="ws" onOpenChange={vi.fn()} onExisting={onExisting} />
  </QueryClientProvider>, { locale: "zh-Hans" });
  fireEvent.click(await screen.findByRole("button", { name: "attach-done" }));
  fireEvent.change(screen.getByLabelText(/^标题/), { target: { value: "Similar" } });
  fireEvent.click(await screen.findByRole("button", { name: "查看已有" }));
  expect(onExisting).not.toHaveBeenCalled();
  expect(deleted).toEqual([]);
  expect(screen.getByRole("alert")).toHaveTextContent("将被丢弃");
  fireEvent.click(screen.getByRole("button", { name: "放弃草稿并查看" }));
  expect(onExisting).toHaveBeenCalledWith("VERT-BUG-1");
  await waitFor(() => expect(deleted).toEqual(["/api/attachments/att-1"]));
});

function ReopenableDialog({ onExisting = vi.fn() }: { onExisting?: (ref: string) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>reopen</button>
      <FeedbackCreateDialog open={open} workspaceId="ws" onOpenChange={setOpen} onExisting={onExisting} keepsDraftOnExisting />
    </>
  );
}

it("keeps the whole draft, type and scene included, after viewing a similar feedback", async () => {
  const client = stubSimilar([]);
  renderWithI18n(<QueryClientProvider client={client}>
    <ReopenableDialog />
  </QueryClientProvider>, { locale: "zh-Hans" });
  fireEvent.click(await screen.findByTestId("type"));
  fireEvent.click(screen.getByTestId("scene"));
  fireEvent.change(screen.getByLabelText(/^标题/), { target: { value: "Similar" } });
  fireEvent.click(await screen.findByRole("button", { name: "查看已有" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "reopen" }));
  expect(await screen.findByTestId("type")).toHaveTextContent("requirement");
  expect(screen.getByTestId("scene")).toHaveTextContent("ops.other");
  expect(screen.getByLabelText(/^标题/)).toHaveValue("Similar");
});

it("starts from the default type and scene after a successful submit", async () => {
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
    if (init.method !== "POST") return Response.json({ matches: [] });
    return Response.json({
      id: "feedback", display_id: "F-1", title: "Done", type_key: "requirement",
      scene_key: "ops.other", status: "pending", updated_at: "2026-01-01",
    });
  });
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(<QueryClientProvider client={client}>
    <ReopenableDialog />
  </QueryClientProvider>, { locale: "zh-Hans" });
  fireEvent.click(await screen.findByTestId("type"));
  fireEvent.click(screen.getByTestId("scene"));
  fireEvent.change(screen.getByLabelText(/^标题/), { target: { value: "Done" } });
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "reopen" }));
  expect(await screen.findByTestId("type")).toHaveTextContent("problem");
  expect(screen.getByTestId("scene")).toHaveTextContent("boards.task");
  expect(screen.getByLabelText(/^标题/)).toHaveValue("");
});
