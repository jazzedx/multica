/**
 * @vitest-environment jsdom
 *
 * An issue assigned to a colleague's personal copy of a shared agent. The copy
 * is not in the viewer's agent list; its name still has to reach the table and
 * the CSV export.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setApiInstance } from "@multica/core/api";
import type { ApiClient } from "@multica/core/api/client";
import { ViewStoreProvider } from "@multica/core/issues/stores/view-store-context";
import { getIssueSurfaceViewStore } from "@multica/core/issues/stores/surface-view-store";
import type {
  Issue,
  IssueTableQuerySpec,
  IssueTableRowsRequest,
} from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { IssueSurfaceSelectionProvider } from "../surface/selection-context";
import type { IssueSurfaceSelection } from "../surface/selection-context";
import { TableView } from "./table-view";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));

// jsdom has no layout, so the real row virtualizer sees a 0-height viewport and
// renders nothing. Render every row inline instead.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (options: {
    count: number;
    getItemKey?: (index: number) => unknown;
  }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: options.getItemKey?.(index) ?? index,
        start: index * 41,
        end: (index + 1) * 41,
        size: 41,
        lane: 0,
      })),
    getTotalSize: () => options.count * 41,
    measureElement: () => {},
  }),
}));

const authState = { user: { id: "user-1", email: "t@t.co", name: "Tester" }, isAuthenticated: true };
vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(
    (selector?: (state: unknown) => unknown) =>
      selector ? selector(authState) : authState,
    { getState: () => authState },
  ),
}));

vi.mock("../../navigation", () => ({
  AppLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
  useNavigation: () => ({
    push: () => {},
    openInNewTab: () => {},
    getShareableUrl: (path: string) => `https://app.example${path}`,
    pathname: "/",
  }),
  resolveClickIntent: () => "push",
  useIntentNavigate: () => () => {},
}));

vi.mock("@multica/core/paths", async () => {
  const actual =
    await vi.importActual<typeof import("@multica/core/paths")>(
      "@multica/core/paths",
    );
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("test") };
});

class ObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

function makeIssue(id: string, agentId: string): Issue {
  return {
    id,
    workspace_id: "ws-1",
    number: 1,
    identifier: `MUL-${id}`,
    title: `Task ${id}`,
    description: null,
    status: "todo",
    priority: "none",
    assignee_type: "agent",
    assignee_id: agentId,
    creator_type: "member",
    creator_id: "member-1",
    parent_issue_id: null,
    project_id: null,
    position: 1,
    stage: null,
    start_date: null,
    due_date: null,
    labels: [],
    metadata: {},
    properties: {},
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const serverQuery: IssueTableQuerySpec = {
  scope: { kind: "workspace" },
  filters: {},
  sort: { field: "position", direction: "asc" },
};

const selection: IssueSurfaceSelection = {
  selectedIds: new Set<string>(),
  toggle: () => {},
  select: () => {},
  deselect: () => {},
  clear: () => {},
};

const ROWS = [makeIssue("copy", "copy-1"), makeIssue("gone", "deleted-agent")];

describe("Table row assigned to a colleague's personal copy", () => {
  let queryClient: QueryClient;
  let copiesFail: boolean;

  beforeEach(() => {
    copiesFail = false;
    vi.stubGlobal("IntersectionObserver", ObserverStub);
    vi.stubGlobal("ResizeObserver", ObserverStub);
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    setApiInstance({
      getBaseUrl: () => "",
      listProperties: async () => ({ properties: [] }),
      listMembers: async () => [],
      listAgents: async () => [],
      listPersonalCopies: async () => {
        if (copiesFail) throw new Error("unavailable");
        return [{ id: "copy-1", name: "Reviewer · Alex", avatar_url: null, owner_id: "user-2", definition_source_id: "agent-1" }];
      },
      listSquads: async () => [],
      listIssueStatuses: async () => ({ statuses: [] }),
      listProjects: async () => ({ projects: [], total: 0 }),
      listIssueTableRows: async (request: IssueTableRowsRequest) => ({
        query_fingerprint: "test",
        group_key: request.group_key ?? null,
        parent_id: request.parent_id ?? null,
        total: ROWS.length,
        rows: ROWS.map((issue) => ({ issue, direct_child_count: 0 })),
        branch_total: ROWS.length,
        next_cursor: null,
      }),
    } as unknown as ApiClient);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function render() {
    const store = getIssueSurfaceViewStore(`personal-copy-${Math.floor(Math.random() * 1e9)}`);
    renderWithI18n(
      <QueryClientProvider client={queryClient}>
        <ViewStoreProvider store={store}>
          <IssueSurfaceSelectionProvider selection={selection}>
            <TableView
              serverQuery={serverQuery}
              childProgressMap={new Map()}
              search=""
              onSearchChange={() => {}}
              onLoadedIssuesChange={() => {}}
              onCreateIssue={() => {}}
              exportIssues={() => Promise.resolve(ROWS)}
              resolveExportLookups={() =>
                Promise.resolve({ projectMap: new Map(), childProgressMap: new Map() })
              }
            />
          </IssueSurfaceSelectionProvider>
        </ViewStoreProvider>
      </QueryClientProvider>,
    );
  }

  async function exportCsv(): Promise<string> {
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:test";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: /export/i }));
    fireEvent.click(await screen.findByText(/export all/i));
    await waitFor(() => expect(blobs).toHaveLength(1));
    return blobs[0]!.text();
  }

  it("shows the copy's name, and the generic one only for an agent nobody knows", async () => {
    render();
    expect(await screen.findByText("Reviewer · Alex")).toBeTruthy();
    expect(screen.getByText("Unknown Agent")).toBeTruthy();
  });

  it("exports the copy's name", async () => {
    render();
    await screen.findByText("MUL-copy");
    expect(await exportCsv()).toContain("Reviewer · Alex");
  });

  it("still exports when the copies cannot be read", async () => {
    copiesFail = true;
    render();
    await screen.findByText("MUL-copy");
    const csv = await exportCsv();
    expect(csv).toContain("Task copy");
    expect(csv).toContain("Unknown Agent");
  });
});
