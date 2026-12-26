import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setApiInstance } from "@multica/core/api";
import type { ApiClient } from "@multica/core/api/client";
import type { IssueTableFacetsRequest } from "@multica/core/types";
import {
  getMyWorkSegment,
  setMyWorkSegment,
} from "@multica/core/issue-views/my-work-segment-store";
import { renderWithI18n } from "../../test/i18n";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { MyWorkViewProvider, type MyWorkViewValue } from "../surface/my-work-view-context";
import type { IssueSurfaceController } from "../surface/use-issue-surface-controller";
import { IssuesPageEmptyState } from "./my-work-empty-state";

vi.mock("@multica/core/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/hooks")>()),
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});

vi.mock("../../chat/use-start-chat-with-draft", () => ({
  useStartChatWithDraft: () => null,
}));

const adapter: NavigationAdapter = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  pathname: "/acme/issues",
  searchParams: new URLSearchParams(),
  hash: "",
  getShareableUrl: (path) => path,
};

let listIssueTableFacets: ReturnType<typeof vi.fn>;

const VISIBLE_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done"];

const controller = {
  tableQuerySpec: {
    scope: { kind: "workspace" },
    filters: {},
    sort: { field: "position", direction: "asc" },
  },
  visibleStatuses: VISIBLE_STATUSES,
  openCreateIssue: vi.fn(),
} as unknown as IssueSurfaceController;

function renderEmpty(myWork: MyWorkViewValue, canCreate = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(
    <QueryClientProvider client={qc}>
      <NavigationProvider value={adapter}>
        <MyWorkViewProvider value={myWork}>
          <IssuesPageEmptyState controller={controller} canCreate={canCreate} />
        </MyWorkViewProvider>
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

function facetTotal(request: IssueTableFacetsRequest) {
  const relations = (request.query.filters.relations ?? []).join(",");
  if (relations === "assigned") return 0;
  if (relations === "assigned,my_agents,created") return 3;
  return 0;
}

beforeEach(() => {
  setMyWorkSegment("ws-1", "all");
  listIssueTableFacets = vi.fn(async (request: IssueTableFacetsRequest) => ({
    query_fingerprint: "fp",
    total: facetTotal(request),
    facets: [],
  }));
  setApiInstance({ listIssueTableFacets } as unknown as ApiClient);
});

describe("IssuesPageEmptyState for My work", () => {
  it("explains an empty segment while All related still has issues, and offers a way back", async () => {
    setMyWorkSegment("ws-1", "assigned");
    renderEmpty({ active: true, segment: "assigned" });

    expect(await screen.findByText("No issues in this segment")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByText('No "Assigned to me" issues under the current filters; "All related to me" still has 3.'),
      ).toBeInTheDocument(),
    );
    expect(screen.getByRole("link", { name: "View all issues" })).toHaveAttribute(
      "href",
      "/acme/issues",
    );

    await userEvent.setup().click(screen.getByRole("button", { name: "View all related to me" }));
    expect(getMyWorkSegment("ws-1")).toBe("all");
  });

  it("counts each segment with the list's visible statuses", async () => {
    setMyWorkSegment("ws-1", "assigned");
    renderEmpty({ active: true, segment: "assigned" });

    await waitFor(() => expect(listIssueTableFacets).toHaveBeenCalledTimes(5));
    for (const [request] of listIssueTableFacets.mock.calls) {
      const typed = request as IssueTableFacetsRequest;
      expect(typed.query.filters.statuses).toEqual(VISIBLE_STATUSES);
    }
  });

  it("falls back to the page's usual empty state when All related is empty too", async () => {
    listIssueTableFacets.mockResolvedValue({ query_fingerprint: "fp", total: 0, facets: [] });
    setMyWorkSegment("ws-1", "assigned");
    renderEmpty({ active: true, segment: "assigned" });

    expect(await screen.findByText("No issues yet")).toBeInTheDocument();
    expect(screen.queryByText("No issues in this segment")).toBeNull();
  });

  it("falls back to the page's usual empty state while the counts have not loaded", async () => {
    listIssueTableFacets.mockReturnValue(new Promise(() => {}));
    setMyWorkSegment("ws-1", "created");
    renderEmpty({ active: true, segment: "created" });

    expect(await screen.findByText("No issues yet")).toBeInTheDocument();
    expect(screen.queryByText("No issues in this segment")).toBeNull();
  });

  it("keeps the usual empty state outside My work", async () => {
    renderEmpty({ active: false, segment: "all" });
    expect(await screen.findByText("No issues yet")).toBeInTheDocument();
    expect(screen.queryByText("No issues in this segment")).toBeNull();
  });
});
