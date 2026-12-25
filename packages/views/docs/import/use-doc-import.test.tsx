// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import { docKeys } from "@multica/core/docs";
import { I18nProvider } from "@multica/core/i18n/react";
import { useDocImport } from "./use-doc-import";

const apiMock = vi.hoisted(() => ({ createDoc: vi.fn() }));
const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const workspace = vi.hoisted(() => ({ slug: "acme" }));
vi.mock("@multica/core/api", async (original) => ({ ...await original<object>(), api: apiMock }));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@multica/core/hooks", async (original) => ({
  ...await original<object>(), useWorkspaceId: () => "ws",
}));
vi.mock("@multica/core/platform", async (original) => ({
  ...await original<object>(), getCurrentSlug: () => workspace.slug,
}));

let qc: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  workspace.slug = "acme";
  apiMock.createDoc.mockImplementation(async ({ title }: { title: string }) => ({ id: `id-${title}`, title }));
  qc = new QueryClient();
});
afterEach(() => { cleanup(); qc.clear(); });

function setup() {
  return renderHook(() => useDocImport(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <I18nProvider locale="en" resources={{ en: {} } as never}>{children}</I18nProvider>
      </QueryClientProvider>
    ),
  });
}
const md = (name: string, text = "body") => new File([text], name);
const ROOT = { folderId: null, visibility: "private" } as const;

it("creates one doc per file and states the visibility only at the top level", async () => {
  const view = setup();
  await act(() => view.result.current.importFiles([md("a.md", "# A")], ROOT));
  expect(apiMock.createDoc).toHaveBeenLastCalledWith({
    title: "a", content: "# A", folderId: null, visibility: "private",
  });
  await act(() => view.result.current.importFiles([md("b.txt")], { folderId: "specs", title: "Specs" }));
  expect(apiMock.createDoc).toHaveBeenLastCalledWith({ title: "b", content: "body", folderId: "specs" });
});

it("keeps going past files it cannot take and says why each was skipped", async () => {
  apiMock.createDoc.mockImplementation(async ({ title }: { title: string }) => {
    if (title === "denied") throw new ApiError("any text", 403, "Forbidden");
    if (title === "long") {
      throw new ApiError("any text", 413, "Too Large", { code: "field_too_long", max_chars: 262144 });
    }
    if (title === "down") throw new Error("network");
    return { id: `id-${title}`, title };
  });
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  const view = setup();
  await act(() => view.result.current.importFiles(
    [md("a.md"), md("b.pdf"), md("denied.md"), md("long.md"), md("down.md"), md("c.md")], ROOT,
  ));
  expect(view.result.current.pending).toBe(false);
  expect(view.result.current.result).toEqual({
    destination: ROOT,
    created: [
      { id: "id-a", title: "a", tooLongForLive: false },
      { id: "id-c", title: "c", tooLongForLive: false },
    ],
    skipped: [
      { fileName: "b.pdf", reason: "unsupported" },
      { fileName: "denied.md", reason: "forbidden" },
      { fileName: "long.md", reason: "too_long" },
      { fileName: "down.md", reason: "failed" },
    ],
  });
  expect(apiMock.createDoc).toHaveBeenCalledTimes(5);
  // One refresh for the whole batch.
  expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([docKeys.all("ws")]);
});

it("keeps at most four requests in flight", async () => {
  const finish: (() => void)[] = [];
  apiMock.createDoc.mockImplementation(({ title }: { title: string }) =>
    new Promise((resolve) => finish.push(() => resolve({ id: title, title }))),
  );
  const view = setup();
  let done: Promise<void>;
  act(() => {
    done = view.result.current.importFiles(Array.from({ length: 6 }, (_, i) => md(`${i}.md`)), ROOT);
  });
  await waitFor(() => expect(finish).toHaveLength(4));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(finish).toHaveLength(4);
  finish.slice(0, 4).forEach((run) => run());
  await waitFor(() => expect(finish).toHaveLength(6));
  finish.slice(4).forEach((run) => run());
  await act(() => done);
  expect(view.result.current.result?.created).toHaveLength(6);
});

it("does not carry the rest of a batch into another workspace", async () => {
  apiMock.createDoc.mockImplementation(async ({ title }: { title: string }) => {
    workspace.slug = "other";
    return { id: title, title };
  });
  const view = setup();
  await act(() => view.result.current.importFiles(
    Array.from({ length: 6 }, (_, i) => md(`${i}.md`)), ROOT,
  ));
  const { created, skipped } = view.result.current.result!;
  expect(created.length).toBe(apiMock.createDoc.mock.calls.length);
  expect(skipped.length).toBeGreaterThanOrEqual(2);
  expect(new Set(skipped.map(({ reason }) => reason))).toEqual(new Set(["workspace_changed"]));
});

it("reports by toast when the page was left meanwhile", async () => {
  let finish = () => {};
  apiMock.createDoc.mockImplementation(() => new Promise((resolve) => {
    finish = () => resolve({ id: "a", title: "a" });
  }));
  const view = setup();
  let done: Promise<void>;
  act(() => { done = view.result.current.importFiles([md("a.md"), md("b.pdf")], ROOT); });
  await waitFor(() => expect(apiMock.createDoc).toHaveBeenCalled());
  view.unmount();
  finish();
  await done!;
  expect(toastMock.error).toHaveBeenCalledWith("Docs created: 1. Files skipped: 1.");
});
