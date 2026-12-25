import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { docKeys } from "@multica/core/docs";
import { DocsHomePage } from "./docs-home-page";
import enDocs from "../../locales/en/docs.json";
import enLayout from "../../locales/en/layout.json";

const apiMock = vi.hoisted(() => ({ listDocTree: vi.fn(), createDoc: vi.fn() }));
const push = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/api", async (original) => ({ ...await original<object>(), api: apiMock }));
vi.mock("@multica/core/hooks", async (original) => ({
  ...await original<object>(), useWorkspaceId: () => "ws",
}));
vi.mock("@multica/core/paths", async (original) => ({
  ...await original<object>(), useWorkspacePaths: () => ({
    docs: () => "/docs", docDetail: (id: string) => `/docs/${id}`, docFolder: (id: string) => `/docs/folders/${id}`,
  }),
}));
vi.mock("../../navigation", () => ({
  useNavigation: () => ({ pathname: "/docs", push }),
  AppLink: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("./use-prefetch-doc", () => ({ usePrefetchDoc: () => () => ({}), useWarmDocPage: () => undefined }));

const doc = (id: string, title: string, folderId: string | null = null) => ({
  id, title, folderId, createdByType: "member", createdById: "me", updatedAt: "2026-11-18T00:00:00Z",
});

let qc: QueryClient;
beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
});
afterEach(() => { cleanup(); qc.clear(); vi.clearAllMocks(); });

function mount(folderId?: string) {
  render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en" resources={{ en: { docs: enDocs, layout: enLayout } }}>
        <DocsHomePage folderId={folderId} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

it("introduces Docs on an empty workspace and creates the first doc", async () => {
  qc.setQueryData(docKeys.tree("ws"), { folders: [], docs: [] });
  apiMock.createDoc.mockResolvedValue(doc("first", ""));
  mount();

  expect(screen.getByRole("heading", { level: 2, name: enDocs.intro.title })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Read the docs" }).getAttribute("href"))
    .toBe("https://multica.ai/docs/workspace-docs");

  fireEvent.click(screen.getByRole("button", { name: "New doc" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/docs/first"));
  expect(apiMock.createDoc).toHaveBeenCalledWith(expect.objectContaining({ title: "", folderId: null }));
});

it("lists the top level once anything exists", () => {
  qc.setQueryData(docKeys.tree("ws"), { folders: [], docs: [doc("a", "Runbook")] });
  mount();

  expect(screen.queryByRole("heading", { level: 2, name: enDocs.intro.title })).toBeNull();
  expect(screen.getByRole("link", { name: "Runbook" })).toBeTruthy();
});

it("offers to fill an empty folder instead of saying there are no docs", async () => {
  qc.setQueryData(docKeys.tree("ws"), {
    folders: [{ id: "specs", title: "Specs", parentId: null }],
    docs: [doc("a", "Runbook")],
  });
  apiMock.createDoc.mockResolvedValue(doc("new", "", "specs"));
  mount("specs");

  expect(screen.getByRole("heading", { level: 1, name: "Specs" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "This folder is empty" })).toBeTruthy();
  expect(screen.getByText(/Create a doc in "Specs", or upload .md and .txt files/)).toBeTruthy();
  expect(screen.queryByText("No docs yet")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "New folder" }));
  expect(await screen.findByRole("dialog", { name: "New folder" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "New doc" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/docs/new"));
  expect(apiMock.createDoc).toHaveBeenCalledWith(expect.objectContaining({ folderId: "specs" }));
});

it("says a folder link is gone and leads back to Docs", () => {
  qc.setQueryData(docKeys.tree("ws"), { folders: [], docs: [doc("a", "Runbook")] });
  mount("deleted");

  expect(screen.getByRole("heading", { level: 1, name: "Docs" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "Folder not found" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Docs" }).getAttribute("href")).toBe("/docs");
});

it("explains a failed load and retries it", async () => {
  apiMock.listDocTree.mockRejectedValueOnce(new Error("Network unreachable"));
  mount();

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Couldn't load docs");
  expect(alert.textContent).toContain("Network unreachable");

  apiMock.listDocTree.mockResolvedValueOnce({ folders: [], docs: [doc("a", "Runbook")] });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("link", { name: "Runbook" })).toBeTruthy();
});

const specs = { id: "specs", title: "Specs", parentId: null };
const file = (name: string) => new File(["# Hi"], name);
/** Stands in for the native picker, which jsdom does not open. */
function pickFiles(button: HTMLElement, files: File[]) {
  const input = screen.getByTestId<HTMLInputElement>("doc-upload-input");
  const opened = vi.spyOn(input, "click").mockImplementation(() => undefined);
  fireEvent.click(button);
  expect(opened).toHaveBeenCalledTimes(1);
  fireEvent.change(input, { target: { files } });
}

it.each([
  ["empty home", { folders: [], docs: [] }, undefined, 2],
  ["home with docs", { folders: [], docs: [doc("a", "Runbook")] }, undefined, 1],
  ["empty folder", { folders: [specs], docs: [] }, "specs", 2],
  ["folder with docs", { folders: [specs], docs: [doc("a", "Runbook", "specs")] }, "specs", 1],
])("offers uploading on the %s", (_name, tree, folderId, buttons) => {
  qc.setQueryData(docKeys.tree("ws"), tree);
  mount(folderId);
  expect(screen.getAllByRole("button", { name: "Upload documents" })).toHaveLength(buttons);
});

it("does not offer uploading into a folder that is gone", () => {
  qc.setQueryData(docKeys.tree("ws"), { folders: [], docs: [] });
  mount("deleted");
  expect(screen.queryByRole("button", { name: "Upload documents" })).toBeNull();
});

it("uploads picked files to the top level and lists what was created and skipped", async () => {
  qc.setQueryData(docKeys.tree("ws"), { folders: [], docs: [doc("a", "Runbook")] });
  apiMock.createDoc.mockResolvedValue(doc("new", "Guide"));
  mount();
  pickFiles(screen.getByRole("button", { name: "Upload documents" }), [file("Guide.md"), file("photo.png")]);

  const dialog = await screen.findByRole("dialog", { name: "Upload finished" });
  expect(apiMock.createDoc).toHaveBeenCalledTimes(1);
  expect(apiMock.createDoc).toHaveBeenCalledWith({
    title: "Guide", content: "# Hi", folderId: null, visibility: "workspace",
  });
  expect(within(dialog).getByText("Upload to: Workspace (top level)")).toBeTruthy();
  expect(within(dialog).getByRole("link", { name: "Guide" }).getAttribute("href")).toBe("/docs/new");
  expect(within(dialog).getByText("photo.png")).toBeTruthy();
  expect(within(dialog).getByText("Only .md, .markdown and .txt files can be uploaded.")).toBeTruthy();
});

it("takes files dropped on a folder page and names the destination", async () => {
  qc.setQueryData(docKeys.tree("ws"), { folders: [specs], docs: [] });
  apiMock.createDoc.mockResolvedValue(doc("new", "Guide", "specs"));
  mount("specs");
  const area = screen.getByTestId("doc-drop-area");

  // Something dragged inside the browser is not a file from the computer.
  fireEvent.dragEnter(area, { dataTransfer: { types: ["text/plain"], files: [] } });
  expect(screen.queryByRole("status")).toBeNull();

  const dataTransfer = { types: ["Files"], files: [file("Guide.md")] };
  fireEvent.dragEnter(area, { dataTransfer });
  expect(screen.getByRole("status").textContent).toBe("Drop to upload to: Specs");
  fireEvent.drop(area, { dataTransfer });
  expect(screen.queryByRole("status")).toBeNull();
  await screen.findByRole("dialog", { name: "Upload finished" });
  expect(apiMock.createDoc).toHaveBeenCalledWith({ title: "Guide", content: "# Hi", folderId: "specs" });
});
