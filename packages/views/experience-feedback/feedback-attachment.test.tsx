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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function attachmentResponse(id: string, filename: string, size = 12) {
  return Response.json({
    id,
    url: `/api/attachments/${id}/download`,
    download_url: `/api/attachments/${id}/download`,
    filename,
    content_type: "application/octet-stream",
    size_bytes: size,
  });
}

function feedbackResponse() {
  return Response.json({
    id: "feedback",
    display_id: "FEAT-1",
    title: "With attachments",
    type_key: "problem",
    scene_key: "boards.task",
    status: "pending",
    updated_at: "2026-01-01",
  });
}

function renderDialog(close = vi.fn()) {
  setApiInstance(new ApiClient("https://example.test"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = renderWithI18n(
    <QueryClientProvider client={client}>
      <FeedbackCreateDialog open workspaceId="ws" onOpenChange={close} onExisting={vi.fn()} />
    </QueryClientProvider>,
    { locale: "zh-Hans" },
  );
  return { ...result, close };
}

async function pickFiles(files: File[]) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  expect(input).toBeTruthy();
  expect(input.multiple).toBe(true);
  expect(input.accept).toBe("");
  fireEvent.change(input, { target: { files } });
}

it("uploads any file type, lists it, and submits attachment_ids", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const uploads: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = String(url);
    const method = init.method ?? "GET";
    if (u.includes("/api/upload-file")) {
      const form = init.body as FormData;
      const file = form.get("file") as File;
      uploads.push(`${file.name}:${file.type}`);
      return attachmentResponse("att-1", file.name, file.size);
    }
    if (u.includes("/api/attachments/") && method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (u.includes("/experience-feedback") && method === "POST") {
      bodies.push(JSON.parse(init.body as string));
      return feedbackResponse();
    }
    return Response.json({ matches: [] });
  });

  renderDialog();
  fireEvent.change(await screen.findByLabelText(/^标题/), {
    target: { value: "With attachments" },
  });
  await pickFiles([
    new File(["# notes"], "notes.md", { type: "text/markdown" }),
    new File(["log line"], "error.log", { type: "text/plain" }),
    new File(["doc"], "spec.doc", { type: "application/msword" }),
    new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }),
  ]);

  await screen.findByText("notes.md");
  await screen.findByText("error.log");
  await screen.findByText("spec.doc");
  await screen.findByText("shot.png");
  expect(uploads).toEqual([
    "notes.md:text/markdown",
    "error.log:text/plain",
    "spec.doc:application/msword",
    "shot.png:image/png",
  ]);

  const submit = screen.getByRole("button", { name: "提交" });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]?.attachment_ids).toEqual([
    "att-1",
    "att-1",
    "att-1",
    "att-1",
  ]);
});

it("removes an uploaded attachment and excludes it from submission", async () => {
  const deletes: string[] = [];
  const bodies: Array<Record<string, unknown>> = [];
  let uploadCount = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = String(url);
    const method = init.method ?? "GET";
    if (u.includes("/api/upload-file")) {
      uploadCount += 1;
      return attachmentResponse(`att-${uploadCount}`, `file-${uploadCount}.txt`, 5);
    }
    if (u.includes("/api/attachments/") && method === "DELETE") {
      deletes.push(u);
      return new Response(null, { status: 204 });
    }
    if (u.includes("/experience-feedback") && method === "POST") {
      bodies.push(JSON.parse(init.body as string));
      return feedbackResponse();
    }
    return Response.json({ matches: [] });
  });

  renderDialog();
  fireEvent.change(await screen.findByLabelText(/^标题/), {
    target: { value: "Remove one" },
  });
  await pickFiles([
    new File(["one"], "keep.txt", { type: "text/plain" }),
    new File(["two"], "drop.txt", { type: "text/plain" }),
  ]);
  await screen.findByText("file-1.txt");
  await screen.findByText("file-2.txt");

  const removeButtons = screen.getAllByRole("button", { name: "移除附件" });
  fireEvent.click(removeButtons[1]!);
  await waitFor(() => expect(deletes).toHaveLength(1));
  expect(deletes[0]).toContain("/api/attachments/att-2");
  await waitFor(() => expect(screen.queryByText("file-2.txt")).toBeNull());

  const submit = screen.getByRole("button", { name: "提交" });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]?.attachment_ids).toEqual(["att-1"]);
});

it("discards uploaded files when the dialog is cancelled", async () => {
  const deletes: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = String(url);
    const method = init.method ?? "GET";
    if (u.includes("/api/upload-file")) {
      return attachmentResponse("att-cancel", "cancel.log", 9);
    }
    if (u.includes("/api/attachments/") && method === "DELETE") {
      deletes.push(u);
      return new Response(null, { status: 204 });
    }
    return Response.json({ matches: [] });
  });

  const { close } = renderDialog();
  await pickFiles([new File(["x"], "cancel.log", { type: "text/plain" })]);
  await screen.findByText("cancel.log");

  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(deletes).toHaveLength(1));
  expect(deletes[0]).toContain("/api/attachments/att-cancel");
  expect(close).toHaveBeenCalledWith(false);
});

it("blocks submission while an upload is in flight and reports a failed upload", async () => {
  let resolveUpload!: (response: Response) => void;
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = String(url);
    const method = init.method ?? "GET";
    if (u.includes("/api/upload-file")) {
      return new Promise<Response>((resolve) => {
        resolveUpload = resolve;
      });
    }
    if (u.includes("/api/attachments/") && method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (u.includes("/experience-feedback") && method === "POST") {
      bodies.push(JSON.parse(init.body as string));
      return feedbackResponse();
    }
    return Response.json({ matches: [] });
  });

  renderDialog();
  fireEvent.change(await screen.findByLabelText(/^标题/), {
    target: { value: "Pending" },
  });
  await pickFiles([new File(["slow"], "slow.txt", { type: "text/plain" })]);

  const submit = screen.getByRole("button", { name: "提交" });
  await waitFor(() => expect(submit).toBeDisabled());
  expect(screen.getByText("附件上传中，请稍候...")).toBeTruthy();

  resolveUpload(attachmentResponse("att-slow", "slow.txt", 4));
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]?.attachment_ids).toEqual(["att-slow"]);
});

it("keeps the dialog usable after a failed upload and submits without it", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = String(url);
    const method = init.method ?? "GET";
    if (u.includes("/api/upload-file")) {
      return Response.json({ error: "storage unavailable" }, { status: 400 });
    }
    if (u.includes("/experience-feedback") && method === "POST") {
      bodies.push(JSON.parse(init.body as string));
      return feedbackResponse();
    }
    return Response.json({ matches: [] });
  });

  renderDialog();
  fireEvent.change(await screen.findByLabelText(/^标题/), {
    target: { value: "Failed upload" },
  });
  await pickFiles([new File(["bad"], "bad.bin")]);
  await screen.findByText("上传失败");
  await screen.findByText("bad.bin");

  const submit = screen.getByRole("button", { name: "提交" });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]?.attachment_ids).toBeUndefined();
});
