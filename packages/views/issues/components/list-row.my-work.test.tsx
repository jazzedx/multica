import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue } from "@multica/core/types";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { MyWorkViewProvider, type MyWorkViewValue } from "../surface/my-work-view-context";
import type { MyWorkRowRelations } from "../utils/row-relations";
import { ListRow } from "./list-row";

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

const mockAuthUser = { id: "user-1", email: "t@t.co", name: "Tester" };
vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(
    (selector?: (state: unknown) => unknown) => {
      const state = { user: mockAuthUser, isAuthenticated: true };
      return selector ? selector(state) : state;
    },
    { getState: () => ({ user: mockAuthUser, isAuthenticated: true }) },
  ),
}));

vi.mock("@multica/core/paths", () => ({
  issueRouteRef: (issue: { id: string; identifier?: string | null }) => issue.identifier || issue.id,
  useWorkspacePaths: () => ({ issueDetail: (id: string) => `/acme/issues/${id}` }),
}));

vi.mock("@multica/core/properties", () => ({
  propertyListOptions: () => ({ queryKey: ["properties"] }),
}));

vi.mock("@multica/core/issues/stores/view-store-context", () => ({
  useViewStore: (selector: (state: unknown) => unknown) =>
    selector({
      cardProperties: { assignee: true, priority: true },
      cardPropertyIds: [],
    }),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({ data: [] }),
}));

vi.mock("../../i18n", () => ({
  useLocale: () => "en",
  useTimeAgo: () => () => "just now",
  useT: () => ({
    t: (selector: (dict: Record<string, unknown>) => unknown, options?: Record<string, unknown>) => {
      const dict = {
        priority: { none: "No priority", low: "Low", medium: "Medium", high: "High", urgent: "Urgent" },
        status: {
          backlog: "Backlog",
          todo: "Todo",
          in_progress: "In Progress",
          in_review: "In Review",
          done: "Done",
          blocked: "Blocked",
          cancelled: "Cancelled",
        },
        detail: { prop_project: "Project", prop_assignee: "Assignee" },
        pickers: { assignee: { trigger_unassigned: "Unassigned" } },
        table: { select_issue: "Select issue" },
        card: { update_failed: "Update failed" },
        time: { just_now: "just now", minutes_ago: "{{count}}m ago", hours_ago: "{{count}}h ago", days_ago: "{{count}}d ago" },
        views: {
          my_work_rel_assigned: "Assigned to me",
          my_work_rel_created: "Created by me",
          my_work_rel_my_agents: "My agents",
          my_work_relation_aria: "Related to you: {{relations}}",
        },
      };
      try {
        const value = selector(dict);
        if (typeof value !== "string") return "Translated";
        return options
          ? value.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) =>
              options[key] === undefined ? match : String(options[key]),
            )
          : value;
      } catch {
        return "Translated";
      }
    },
  }),
}));

vi.mock("../actions", () => ({
  IssueActionsContextMenu: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("./issue-agent-activity-indicator", () => ({
  IssueAgentActivityIndicator: () => null,
}));

vi.mock("./custom-status-chip", () => ({
  CustomStatusChip: () => null,
}));

vi.mock("../../common/actor-avatar", () => ({
  ActorAvatar: ({ actorId }: { actorId: string }) => (
    <span data-testid={`actor-avatar-${actorId}`}>Avatar</span>
  ),
}));

const navigation: NavigationAdapter = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  pathname: "/acme/issues",
  searchParams: new URLSearchParams(),
  hash: "",
  getShareableUrl: (path) => `https://app.example${path}`,
};

const issue = {
  id: "issue-1",
  identifier: "MUL-1",
  title: "My work row",
  status: "todo",
  priority: "none",
  labels: [],
  properties: {},
  assignee_type: "member",
  assignee_id: "me",
  creator_type: "member",
  creator_id: "me",
  requester_id: null,
  project_id: null,
  updated_at: "2025-01-01T00:00:00Z",
} as unknown as Issue;

function renderRow({
  myWork,
  rowRelations,
  showRelationSlot = true,
  showUpdatedTimeSlot = true,
}: {
  myWork: MyWorkViewValue;
  rowRelations?: MyWorkRowRelations | null;
  showRelationSlot?: boolean;
  showUpdatedTimeSlot?: boolean;
}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NavigationProvider value={navigation}>
        <MyWorkViewProvider value={myWork}>
          <ListRow
            issue={issue}
            parity="even"
            rowRelations={rowRelations}
            showRelationSlot={showRelationSlot}
            showUpdatedTimeSlot={showUpdatedTimeSlot}
          />
        </MyWorkViewProvider>
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

describe("ListRow My work relation and updated-time slots", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the relation column and updated time only in All related", () => {
    const { container } = renderRow({
      myWork: { active: true, segment: "all" },
      rowRelations: { primary: "created", extras: [] },
    });
    const relation = container.querySelector('[data-slot="issue-row-relation"]');
    expect(relation).toBeInTheDocument();
    expect(screen.getByText("Created by me")).toBeInTheDocument();
    const updated = container.querySelector('[data-slot="issue-row-updated"]');
    expect(updated).toBeInTheDocument();
    expect(updated?.querySelector("time")).toHaveClass("tabular-nums");
  });

  it("hides the relation column in a single-relation segment, keeping the updated time", () => {
    const { container } = renderRow({
      myWork: { active: true, segment: "created" },
      rowRelations: { primary: "created", extras: [] },
      showRelationSlot: false,
    });
    expect(container.querySelector('[data-slot="issue-row-relation"]')).toBeNull();
    expect(container.querySelector('[data-slot="issue-row-updated"]')).toBeInTheDocument();
  });

  it("folds extra relations into +n with the full list on the label's accessible name", () => {
    renderRow({
      myWork: { active: true, segment: "all" },
      rowRelations: { primary: "assigned", extras: ["created"] },
    });
    const label = screen.getByLabelText("Related to you: Assigned to me and Created by me");
    expect(label).toHaveTextContent("Assigned to me");
    expect(label).toHaveTextContent("+1");
  });

  it("keeps the relation column empty when no relation matches", () => {
    const { container } = renderRow({
      myWork: { active: true, segment: "all" },
      rowRelations: null,
    });
    const relation = container.querySelector('[data-slot="issue-row-relation"]');
    expect(relation).toBeInTheDocument();
    expect(relation).toBeEmptyDOMElement();
  });

  it("renders no relation or updated slots outside My work", () => {
    const { container } = renderRow({
      myWork: { active: false, segment: "all" },
      rowRelations: null,
      showRelationSlot: false,
      showUpdatedTimeSlot: false,
    });
    expect(container.querySelector('[data-slot="issue-row-relation"]')).toBeNull();
    expect(container.querySelector('[data-slot="issue-row-updated"]')).toBeNull();
  });
});
