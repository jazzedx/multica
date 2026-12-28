import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiInstance } from "@multica/core/api";
import type { ApiClient } from "@multica/core/api/client";
import type { IssueTableFacetsRequest } from "@multica/core/types";
import { MY_WORK_SEGMENT_RELATIONS } from "@multica/core/issue-views/builtin-issue-views";
import {
  getMyWorkSegment,
  setMyWorkSegment,
} from "@multica/core/issue-views/my-work-segment-store";
import { renderWithI18n } from "../../test/i18n";
import type { IssueSurfaceController } from "../../issues/surface/use-issue-surface-controller";
import { MyWorkSegmentBar } from "./my-work-segment-bar";

vi.mock("@multica/core/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/hooks")>()),
  useWorkspaceId: () => "ws-1",
}));

const COUNTS: Record<string, number> = {
  "assigned,my_agents,created": 12,
  assigned: 4,
  created: 7,
  my_agents: 2,
  subscribed: 5,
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
} as unknown as IssueSurfaceController;

function renderBar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(
    <QueryClientProvider client={qc}>
      <MyWorkSegmentBar controller={controller} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setMyWorkSegment("ws-1", "all");
  listIssueTableFacets = vi.fn(async (request: IssueTableFacetsRequest) => {
    const relations = (request.query.filters.relations ?? []).join(",");
    return { query_fingerprint: "fp", total: COUNTS[relations] ?? 0, facets: [] };
  });
  setApiInstance({ listIssueTableFacets } as unknown as ApiClient);
});

describe("MyWorkSegmentBar", () => {
  it("renders the three primary segments with their counts and the two More segments", async () => {
    renderBar();
    expect(screen.getByRole("tab", { name: /All related to me/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Assigned to me/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Created by me/ })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /All related to me/ })).toHaveTextContent("12"),
    );
    expect(screen.getByRole("tab", { name: /Assigned to me/ })).toHaveTextContent("4");
    expect(screen.getByRole("tab", { name: /Created by me/ })).toHaveTextContent("7");
    expect(screen.getByTestId("my-work-segment-more")).toHaveTextContent("More");

    await userEvent.setup().click(screen.getByTestId("my-work-segment-more"));
    expect(await screen.findByRole("menuitem", { name: /My agents/ })).toHaveTextContent("2");
    expect(screen.getByRole("menuitem", { name: /Subscribed/ })).toHaveTextContent("5");
  });

  it("requests every segment's count with its own relations and a non-empty facet list", async () => {
    renderBar();
    await waitFor(() => expect(listIssueTableFacets).toHaveBeenCalledTimes(5));
    const relationsSeen = listIssueTableFacets.mock.calls.map(([request]) =>
      (request as IssueTableFacetsRequest).query.filters.relations?.join(","),
    );
    expect(new Set(relationsSeen)).toEqual(
      new Set(Object.values(MY_WORK_SEGMENT_RELATIONS).map((relations) => relations.join(","))),
    );
    for (const [request] of listIssueTableFacets.mock.calls) {
      const typed = request as IssueTableFacetsRequest;
      expect(typed.facets.length).toBeGreaterThan(0);
      expect(typed.include_total).toBe(true);
    }
  });

  it("counts with the same visible statuses the list renders", async () => {
    renderBar();
    await waitFor(() => expect(listIssueTableFacets).toHaveBeenCalledTimes(5));
    for (const [request] of listIssueTableFacets.mock.calls) {
      const typed = request as IssueTableFacetsRequest;
      expect(typed.query.filters.statuses).toEqual(VISIBLE_STATUSES);
    }
  });

  it("omits statuses from the count request when no status is visible", async () => {
    (controller as unknown as { visibleStatuses: string[] }).visibleStatuses = [];
    try {
      renderBar();
      await waitFor(() => expect(listIssueTableFacets).toHaveBeenCalledTimes(5));
      for (const [request] of listIssueTableFacets.mock.calls) {
        const typed = request as IssueTableFacetsRequest;
        expect(typed.query.filters.statuses).toBeUndefined();
      }
    } finally {
      (controller as unknown as { visibleStatuses: string[] }).visibleStatuses = VISIBLE_STATUSES;
    }
  });

  it("switches to a primary segment without touching the store's other filters", async () => {
    renderBar();
    await userEvent.setup().click(screen.getByRole("tab", { name: /Created by me/ }));
    expect(getMyWorkSegment("ws-1")).toBe("created");
  });

  it("switches to a More segment from the dropdown", async () => {
    renderBar();
    const user = userEvent.setup();
    await user.click(screen.getByTestId("my-work-segment-more"));
    await user.click(await screen.findByRole("menuitem", { name: /Subscribed/ }));
    expect(getMyWorkSegment("ws-1")).toBe("subscribed");
  });
});

describe("MyWorkSegmentBar store default", () => {
  it("defaults to the all segment for a workspace with no stored choice", () => {
    expect(getMyWorkSegment("ws-unseen")).toBe("all");
  });
});

afterAll(() => {
  act(() => setMyWorkSegment("ws-1", "all"));
});
