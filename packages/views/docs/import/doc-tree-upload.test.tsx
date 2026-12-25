import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { docKeys } from "@multica/core/docs";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { DocTree } from "../components/doc-tree";
import enDocs from "../../locales/en/docs.json";

const apiMock = vi.hoisted(() => ({
  listDocTree: vi.fn(), listMembers: vi.fn(), listAgents: vi.fn(), createDoc: vi.fn(),
}));
vi.mock("@multica/core/api", async (original) => ({ ...await original<object>(), api: apiMock }));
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
vi.mock("../../navigation", () => ({
  useNavigation: () => ({ pathname: "/docs", push: vi.fn() }),
  AppLink: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock("../components/use-prefetch-doc", () => ({ usePrefetchDoc: () => () => ({}), useWarmDocPage: () => undefined }));

let qc: QueryClient;
beforeEach(() => {
  apiMock.listDocTree.mockResolvedValue({ folders: [], docs: [] });
  apiMock.createDoc.mockResolvedValue({ id: "new", title: "Notes", folderId: null, visibility: "private" });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(docKeys.tree("ws"), { folders: [], docs: [] });
  qc.setQueryData(workspaceKeys.agents("ws"), []);
  qc.setQueryData(workspaceKeys.members("ws"), [{ user_id: "me", role: "member" }]);
});
afterEach(() => { cleanup(); qc.clear(); });

it.each([["Only me", "private"], ["Workspace", "workspace"]])(
  "uploads into %s from the section's add menu",
  async (section, visibility) => {
    render(
      <QueryClientProvider client={qc}>
        <I18nProvider locale="en" resources={{ en: { docs: enDocs } }}><DocTree /></I18nProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: `New in ${section}` }));
    const input = screen.getByTestId<HTMLInputElement>("doc-upload-input");
    const opened = vi.spyOn(input, "click").mockImplementation(() => undefined);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Upload documents" }));
    expect(opened).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { files: [new File(["text"], "Notes.txt")] } });
    await waitFor(() =>
      expect(apiMock.createDoc).toHaveBeenLastCalledWith({
        title: "Notes", content: "text", folderId: null, visibility,
      }),
    );
    expect(await screen.findByText(`Upload to: ${section} (top level)`)).toBeTruthy();
  },
);
