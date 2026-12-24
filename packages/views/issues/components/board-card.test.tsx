/**
 * @vitest-environment jsdom
 *
 * VTX-326: the board card is condensed to identifier → title → one metadata
 * line → at most one label line. These tests pin that structure and the
 * neutral label treatment so the card stays quiet next to the column header.
 */
import { describe, expect, it, vi } from "vitest";
import type { Issue, Label, Project } from "@multica/core/types";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";
import { BoardCardContent } from "./board-card";

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({ data: [] }),
}));

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));

vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({ entryOf: () => undefined }),
}));

vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({
    getActorName: (type: string) => `Assigned ${type}`,
    getActorInitials: () => "AA",
    getActorAvatarUrl: () => null,
    hasActor: () => true,
  }),
}));

const viewState = vi.hoisted(() => ({
  viewMode: "board",
  grouping: "status",
  swimlaneGrouping: "assignee",
  cardProperties: {
    priority: true,
    description: true,
    assignee: true,
    startDate: true,
    dueDate: true,
    project: true,
    childProgress: true,
    labels: true,
    pullRequests: true,
  },
  cardPropertyIds: [] as string[],
}));

vi.mock("@multica/core/issues/stores/view-store-context", () => ({
  useViewStore: (selector: (state: typeof viewState) => unknown) => selector(viewState),
}));

vi.mock("../../i18n", () => ({
  useLocale: () => "en",
  useT: () => ({ t: () => "Translated" }),
  useTimeAgo: () => () => "now",
}));

vi.mock("./issue-agent-activity-indicator", () => ({
  IssueAgentActivityIndicator: () => null,
}));

vi.mock("./issue-blockers", () => ({
  IssueBlockedMarker: () => null,
}));

vi.mock("./issue-standby-banner", () => ({
  IssueParkedMarker: () => null,
}));

vi.mock("./issue-duplicates", () => ({
  IssueDuplicateOfMarker: () => null,
}));

vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme" }),
  useWorkspacePaths: () => ({
    memberDetail: (id: string) => `/acme/members/${id}`,
    agentDetail: (id: string) => `/acme/agents/${id}`,
    squadDetail: (id: string) => `/acme/squads/${id}`,
  }),
}));

vi.mock("../surface/actions-context", () => ({
  useIssueSurfaceActionsOptional: () => null,
}));

vi.mock("../actions", () => ({
  IssueActionsContextMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("../../agents/components/agent-profile-card", () => ({
  AgentProfileCard: () => null,
}));

vi.mock("../../agents/components/agent-live-peek-card", () => ({
  AgentLivePeekCard: () => null,
}));

vi.mock("../../members/member-profile-card", () => ({
  MemberProfileCard: () => null,
}));

vi.mock("../../squads/components/squad-profile-card", () => ({
  SquadProfileCard: () => null,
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

const label = (id: string, name: string): Label => ({
  id,
  workspace_id: "ws-1",
  name,
  color: "#8b5cf6",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

const project: Project = {
  id: "project-1",
  workspace_id: "ws-1",
  title: "Multica 体验优化",
  description: null,
  icon: null,
  status: "in_progress",
  priority: "none",
  lead_type: null,
  lead_id: null,
  start_date: null,
  due_date: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  issue_count: 0,
  done_count: 0,
  resource_count: 0,
};

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "issue-1",
    workspace_id: "ws-1",
    number: 6082,
    identifier: "MUL-6082",
    title: "Fix Board assignee interaction",
    description: "A long description that the condensed card must not preview",
    status: "todo",
    priority: "urgent",
    assignee_type: "member",
    assignee_id: "member-1",
    creator_type: "member",
    creator_id: "member-1",
    parent_issue_id: null,
    project_id: "project-1",
    position: 1,
    stage: null,
    start_date: "2026-08-12",
    due_date: "2026-08-13",
    metadata: {},
    properties: {},
    labels: [],
    created_at: "2026-08-12T00:00:00Z",
    updated_at: "2026-08-12T00:00:00Z",
    ...overrides,
  };
}

function renderCard(issue: Issue, withProject = true) {
  return renderWithI18n(
    <NavigationProvider value={navigation}>
      <BoardCardContent issue={issue} project={withProject ? project : undefined} />
    </NavigationProvider>,
  );
}

describe("BoardCardContent condensed layout", () => {
  it("lays the card out as identifier → title → one metadata line", () => {
    const { container } = renderCard(makeIssue());

    const card = container.querySelector('[data-mc="board-card"]')!;
    expect(card.querySelector('[data-slot="board-card-identifier"]')?.textContent).toBe("MUL-6082");
    expect(card.querySelector('[data-slot="board-card-title"]')?.textContent).toBe(
      "Fix Board assignee interaction",
    );
    expect(card.querySelector('[data-slot="board-card-title"]')?.className).toContain("line-clamp-2");
    expect(card.querySelectorAll('[data-slot="board-card-meta"]')).toHaveLength(1);
    expect(card.querySelector('[data-slot="board-card-labels"]')).toBeNull();
  });

  it("folds assignee, project and updated time into the single metadata line", () => {
    const { container } = renderCard(makeIssue());

    const meta = container.querySelector('[data-slot="board-card-meta"]')!;
    // avatar + name, separator, project, updated hint
    expect(meta.querySelector('[data-slot="avatar"]')).not.toBeNull();
    expect(meta.textContent).toContain("Assigned member");
    expect(meta.textContent).toContain("Multica 体验优化");
    expect(meta.textContent).toContain("Translated");
  });

  it("drops the description preview and the priority glyph even when display options ask for them", () => {
    const { container } = renderCard(makeIssue());

    expect(container.textContent).not.toContain("A long description");
    expect(container.querySelector('[data-mc="board-card"] svg')).toBeNull();
  });

  it("drops dates, child progress and PR chips from the card surface", () => {
    const { container } = renderCard(
      makeIssue({ start_date: "2026-08-12", due_date: "2026-08-13" }),
    );

    // No date-only formatter output ("Aug 12") leaks onto the card.
    expect(container.textContent).not.toMatch(/Aug 1[23]/);
  });
});

describe("BoardCardContent label row", () => {
  it("renders at most two labels plus a +N overflow counter", () => {
    const issue = makeIssue({
      labels: [label("l1", "Design"), label("l2", "Backend"), label("l3", "UI")],
    });
    const { container } = renderCard(issue);

    const row = container.querySelector('[data-slot="board-card-labels"]')!;
    const chips = row.querySelectorAll('[data-mc="label-chip"]');
    expect(chips).toHaveLength(2);
    expect(row.textContent).toContain("+1");
  });

  it("does not render the label row when the issue has no labels", () => {
    const { container } = renderCard(makeIssue({ labels: [] }));

    expect(container.querySelector('[data-slot="board-card-labels"]')).toBeNull();
  });

  it("keeps ordinary labels neutral and gives urgent/blocked labels a semantic tint", () => {
    const issue = makeIssue({
      labels: [label("l1", "Design"), label("l2", "紧急"), label("l3", "阻塞")],
    });
    const { container } = renderCard(issue);

    const chips = [...container.querySelectorAll('[data-mc="label-chip"]')];
    // First two are rendered (Design, 紧急); the third is folded into +1.
    expect(chips.map((chip) => chip.getAttribute("data-tone"))).toEqual([
      "neutral",
      "destructive",
    ]);
    expect(container.textContent).toContain("+1");
  });

  it("renders a neutral chip without the label palette color", () => {
    const issue = makeIssue({ labels: [label("l1", "Design")] });
    const { container } = renderCard(issue);

    const chip = container.querySelector('[data-mc="label-chip"]')!;
    expect(chip).toHaveAttribute("data-tone", "neutral");
    expect(chip.getAttribute("data-color")).toBeNull();
    expect(chip.className).toContain("bg-muted");
  });

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty"])(
    "treats the object-key label name %s as a plain neutral label",
    (name) => {
      const { container } = renderCard(makeIssue({ labels: [label("l1", name)] }));

      const chip = container.querySelector('[data-mc="label-chip"]')!;
      expect(chip).toHaveAttribute("data-tone", "neutral");
      expect(chip.className).not.toContain("undefined");
      expect(chip.textContent).toBe(name);
    },
  );

  it("lets long labels shrink and truncate instead of clipping, keeping +N visible", () => {
    const long = "A very long label name that cannot fit one board card row";
    const { container } = renderCard(
      makeIssue({
        labels: [label("l1", long), label("l2", "Backend"), label("l3", "UI")],
      }),
    );

    const row = container.querySelector<HTMLElement>('[data-slot="board-card-labels"]')!;
    // The row must not hard-clip: chips shrink (min-w-0, no shrink-0) so the
    // inner name truncates with an ellipsis and the +N counter stays visible.
    expect(row.className).not.toContain("overflow-hidden");
    const chips = [...row.querySelectorAll<HTMLElement>('[data-mc="label-chip"]')];
    for (const chip of chips) {
      expect(chip.className).not.toContain("shrink-0");
      expect(chip.className).toContain("min-w-0");
    }
    const counter = [...row.querySelectorAll<HTMLElement>("span")].find(
      (span) => span.textContent === "+1",
    )!;
    expect(counter.className).toContain("shrink-0");
  });
});
