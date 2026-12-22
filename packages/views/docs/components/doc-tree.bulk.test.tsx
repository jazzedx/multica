import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { docKeys, useDocSidebarStore } from "@multica/core/docs";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { ApiError } from "@multica/core/api";
import { DocTree } from "./doc-tree";
import enDocs from "../../locales/en/docs.json";

const apiMock = vi.hoisted(() => ({
  listDocTree: vi.fn(),
  listMembers: vi.fn(),
  listAgents: vi.fn(),
  deleteDoc: vi.fn(),
  deleteDocFolder: vi.fn(),
  moveDoc: vi.fn(),
  moveDocFolder: vi.fn(),
}));
vi.mock("@multica/core/api", async (original) => ({ ...await original<object>(), api: apiMock }));
const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@multica/core/hooks", async (original) => ({
  ...await original<object>(), useWorkspaceId: () => "ws",
}));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) => select({ user: { id: "me" } }),
}));
vi.mock("@multica/core/paths", async (original) => ({
  ...await original<object>(), useWorkspacePaths: () => ({
    docs: () => "/docs", docDetail: (id: string) => `/docs/${id}`, docFolder: (id: string) => `/docs/folders/${id}`,
  }),
}));
// The open page, so a test can check whether a bulk delete navigates away.
const nav = vi.hoisted(() => ({ pathname: "/docs", push: vi.fn() }));
vi.mock("../../navigation", () => ({
  useNavigation: () => nav,
  AppLink: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock("./use-prefetch-doc", () => ({ usePrefetchDoc: () => () => ({}), useWarmDocPage: () => undefined }));

const tree = {
  folders: [],
  docs: [
    { id: "one", title: "One", folderId: null, visibility: "workspace", createdByType: "member", createdById: "me", updatedAt: "2026-11-18T00:00:00Z" },
    { id: "two", title: "Two", folderId: null, visibility: "workspace", createdByType: "member", createdById: "me", updatedAt: "2026-11-18T00:00:00Z" },
    { id: "three", title: "Three", folderId: null, visibility: "workspace", createdByType: "member", createdById: "other", updatedAt: "2026-11-18T00:00:00Z" },
  ],
};
let qc: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  nav.pathname = "/docs";
  apiMock.listDocTree.mockResolvedValue(tree);
  apiMock.deleteDoc.mockResolvedValue(undefined);
  apiMock.moveDoc.mockResolvedValue({});
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(docKeys.tree("ws"), tree);
  qc.setQueryData(workspaceKeys.agents("ws"), []);
  qc.setQueryData(workspaceKeys.members("ws"), [{ user_id: "me", role: "admin" }]);
});
afterEach(() => { cleanup(); qc.clear(); });

function mount() {
  render(<QueryClientProvider client={qc}><I18nProvider locale="en" resources={{ en: { docs: enDocs } }}><DocTree /></I18nProvider></QueryClientProvider>);
}

function enterSelection() {
  fireEvent.click(screen.getByRole("button", { name: "Select items" }));
}

it("batch deletes selected docs after confirmation", async () => {
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select One" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Two" }));
  expect(screen.getByText("2 selected")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(apiMock.deleteDoc).toHaveBeenCalledTimes(2));
  expect(apiMock.deleteDoc).toHaveBeenCalledWith("one");
  expect(apiMock.deleteDoc).toHaveBeenCalledWith("two");
});

it("keeps failed bulk-delete items selected", async () => {
  apiMock.deleteDoc.mockImplementation((id: string) =>
    id === "two" ? Promise.reject(new Error("forbidden")) : Promise.resolve(),
  );
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select One" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Two" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(apiMock.deleteDoc).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByText("1 selected")).toBeTruthy());
});

it("stays on the open doc when deleting it failed", async () => {
  nav.pathname = "/docs/two";
  apiMock.deleteDoc.mockImplementation((id: string) =>
    id === "two" ? Promise.reject(new Error("forbidden")) : Promise.resolve(),
  );
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select One" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Two" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.getByText("1 selected")).toBeTruthy());
  expect(nav.push).not.toHaveBeenCalled();
});

it("leaves the open doc once it was deleted", async () => {
  nav.pathname = "/docs/two";
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select One" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Two" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/docs"));
});

it("moves multiple selected docs through the move dialog", async () => {
  apiMock.moveDoc.mockResolvedValue({});
  qc.setQueryData(docKeys.tree("ws"), {
    ...tree,
    folders: [{ id: "specs", title: "Specs", parentId: null, visibility: "workspace", ownerId: null, createdByType: "member", createdById: "me", createdAt: "", updatedAt: "" }],
  });
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select One" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Two" }));
  fireEvent.click(screen.getByRole("button", { name: "Move to..." }));
  expect(screen.getByRole("heading", { name: "Move 2 items" })).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: "Specs" }));
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await waitFor(() => expect(apiMock.moveDoc).toHaveBeenCalledTimes(2));
  expect(apiMock.moveDoc).toHaveBeenCalledWith("one", "specs");
  expect(apiMock.moveDoc).toHaveBeenCalledWith("two", "specs");
});

it("keeps the bulk delete dialog open until every delete settles", async () => {
  const resolvers = new Map<string, () => void>();
  apiMock.deleteDoc.mockImplementation(
    (id: string) => new Promise<void>((resolve) => resolvers.set(id, resolve)),
  );
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select One" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Two" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(resolvers.size).toBe(2));

  // The latest delete finishing must not make the dialog dismissable while
  // the earlier one is still in flight.
  await act(async () => resolvers.get("two")!());
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(screen.getByRole("alertdialog")).toBeTruthy();

  await act(async () => resolvers.get("one")!());
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  // One refresh of the docs queries for the whole batch.
  const docsInvalidations = invalidate.mock.calls.filter(
    ([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(docKeys.all("ws")),
  );
  expect(docsInvalidations).toHaveLength(1);
});

it("refreshes the docs queries once after a bulk move", async () => {
  qc.setQueryData(docKeys.tree("ws"), {
    ...tree,
    folders: [{ id: "specs", title: "Specs", parentId: null, visibility: "workspace", ownerId: null, createdByType: "member", createdById: "me", createdAt: "", updatedAt: "" }],
  });
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select One" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Two" }));
  fireEvent.click(screen.getByRole("button", { name: "Move to..." }));
  fireEvent.click(screen.getByRole("option", { name: "Specs" }));
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await waitFor(() => expect(apiMock.moveDoc).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(
      invalidate.mock.calls.filter(
        ([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(docKeys.all("ws")),
      ),
    ).toHaveLength(1),
  );
});

it("leaves out items the member may not delete and says they are kept", async () => {
  qc.setQueryData(workspaceKeys.members("ws"), [{ user_id: "me", role: "member" }]);
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select One" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Three" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByRole("heading", { name: "Delete 1 selected items?" })).toBeTruthy();
  expect(screen.getByText("You can't delete 1 of the selected items; they will be kept.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(apiMock.deleteDoc).toHaveBeenCalledTimes(1));
  expect(apiMock.deleteDoc).toHaveBeenCalledWith("one");
});

it("disables bulk delete when nothing selected may be deleted", () => {
  qc.setQueryData(workspaceKeys.members("ws"), [{ user_id: "me", role: "member" }]);
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Three" }));
  expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
});

it("reports a refused delete in the UI's words, not the server's", async () => {
  apiMock.deleteDoc.mockImplementation((id: string) =>
    id === "two"
      ? Promise.reject(new ApiError("deletion is restricted to its creator", 403, "Forbidden"))
      : Promise.resolve(),
  );
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select One" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Two" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
  expect(toastMock.error).toHaveBeenCalledWith(
    "You don't have permission to delete 1 of the items; they were kept.",
  );
});

const specs = { id: "specs", title: "Specs", parentId: null, visibility: "workspace", ownerId: null, createdByType: "member", createdById: "me", createdAt: "", updatedAt: "" };
const isTicked = (title: string) =>
  screen.getByRole("checkbox", { name: `Select ${title}` }).getAttribute("aria-checked") === "true";
function openBulkMove(titles: string[], folders: object[] = [specs]) {
  const current = { ...tree, folders };
  apiMock.listDocTree.mockResolvedValue(current);
  qc.setQueryData(docKeys.tree("ws"), current);
  mount();
  enterSelection();
  for (const title of titles) fireEvent.click(screen.getByRole("checkbox", { name: `Select ${title}` }));
  fireEvent.click(screen.getByRole("button", { name: "Move to..." }));
}
function confirmMoveTo(folder: string) {
  fireEvent.click(screen.getByRole("option", { name: folder }));
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
}

it("keeps the selection when the bulk move is cancelled", async () => {
  openBulkMove(["One", "Two"]);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("2 selected")).toBeTruthy();
  expect(isTicked("One")).toBe(true);
  expect(isTicked("Two")).toBe(true);
  expect(apiMock.moveDoc).not.toHaveBeenCalled();
});

it("keeps only what failed to move selected, and says so in the UI's words", async () => {
  apiMock.moveDoc.mockImplementation((id: string) =>
    id === "two" ? Promise.reject(new ApiError("folder not found", 400, "Bad Request")) : Promise.resolve({}),
  );
  openBulkMove(["One", "Two"]);
  confirmMoveTo("Specs");
  await waitFor(() => expect(screen.getByText("1 selected")).toBeTruthy());
  expect(isTicked("Two")).toBe(true);
  expect(toastMock.error).toHaveBeenCalledTimes(1);
  expect(toastMock.error).toHaveBeenCalledWith("1 item could not be moved");
});

it("leaves selection mode once everything moved", async () => {
  openBulkMove(["One", "Two"]);
  confirmMoveTo("Specs");
  await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Bulk actions" })).toBeNull());
  expect(toastMock.error).not.toHaveBeenCalled();
});

it("keeps what the user ticked while the move was still running", async () => {
  let finish = () => {};
  apiMock.moveDoc.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({}); }));
  openBulkMove(["One"]);
  confirmMoveTo("Specs");
  await waitFor(() => expect(apiMock.moveDoc).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Three" }));
  await act(async () => finish());
  await waitFor(() => expect(screen.getByText("1 selected")).toBeTruthy());
  expect(isTicked("Three")).toBe(true);
});

it("names the item when a single selected one is moved", async () => {
  apiMock.moveDoc.mockRejectedValue(new ApiError("folder not found", 400, "Bad Request"));
  openBulkMove(["One"]);
  expect(screen.getByRole("heading", { name: 'Move "One"' })).toBeTruthy();
  confirmMoveTo("Specs");
  await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("1 item could not be moved"));
  expect(screen.getByText("1 selected")).toBeTruthy();
});

it("deselects a ticked doc that went along inside a moved folder", async () => {
  const runbooks = { ...specs, id: "runbooks", title: "Runbooks" };
  const inside = { ...tree.docs[0], id: "inside", title: "Inside", folderId: "runbooks" };
  const current = { folders: [specs, runbooks], docs: [...tree.docs, inside] };
  apiMock.moveDocFolder.mockResolvedValue({});
  apiMock.listDocTree.mockResolvedValue(current);
  useDocSidebarStore.setState({ expandedFolderIds: ["runbooks"] });
  qc.setQueryData(docKeys.tree("ws"), current);
  mount();
  enterSelection();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Runbooks" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Inside" }));
  fireEvent.click(screen.getByRole("button", { name: "Move to..." }));
  confirmMoveTo("Specs");
  await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Bulk actions" })).toBeNull());
  expect(apiMock.moveDoc).not.toHaveBeenCalled();
  useDocSidebarStore.setState({ expandedFolderIds: [] });
});

it("opens and closes a folder from its row while selecting, without ticking it", () => {
  const inside = { ...tree.docs[0], id: "inside", title: "Inside", folderId: "specs" };
  useDocSidebarStore.setState({ expandedFolderIds: [] });
  qc.setQueryData(docKeys.tree("ws"), { folders: [specs], docs: [inside] });
  mount();
  enterSelection();

  const expand = screen.getByRole("button", { name: "Expand Specs" });
  expect(expand).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(expand);
  expect(useDocSidebarStore.getState().expandedFolderIds).toEqual(["specs"]);
  expect(screen.getByRole("button", { name: "Collapse Specs" })).toHaveAttribute("aria-expanded", "true");
  expect(isTicked("Specs")).toBe(false);

  const row = screen.getByRole("button", { name: "Specs" });
  fireEvent.keyDown(row, { key: "ArrowLeft" });
  expect(useDocSidebarStore.getState().expandedFolderIds).toEqual([]);
  fireEvent.keyDown(row, { key: "ArrowRight" });
  expect(useDocSidebarStore.getState().expandedFolderIds).toEqual(["specs"]);
  expect(isTicked("Specs")).toBe(false);

  // The toolbar counts what an action covers, as its dialogs do.
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Inside" }));
  fireEvent.click(row);
  expect(isTicked("Specs")).toBe(true);
  expect(screen.getByText("1 selected")).toBeTruthy();
  useDocSidebarStore.setState({ expandedFolderIds: [] });
});
