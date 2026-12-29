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
import { BoardCardContent, formatShortUpdated } from "./board-card";

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({ data: [] }),
}));

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));

vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => ({ role: "member" }) }));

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

const i18nDict = {
  common: { time: { just_now: "just now" } },
  issues: {
    card: {
      updated_ago: "Updated {{time}}",
      project_tooltip: "Project: {{title}}",
      child_progress_tooltip: "Sub-issue progress: {{done}}/{{total}} completed",
    },
    pickers: { assignee: { trigger_unassigned: "Unassigned" } },
  },
};

vi.mock("../../i18n", () => ({
  useLocale: () => "en",
  useT: (ns: "common" | "issues") => ({
    t: (selector: (dict: unknown) => unknown, vars?: Record<string, unknown>) => {
      const dict = i18nDict[ns as keyof typeof i18nDict];
      if (!dict) return "Translated";
      try {
        const value = selector(dict);
        return typeof value === "string"
          ? value.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(vars?.[key] ?? ""))
          : String(value);
      } catch {
        return "Translated";
      }
    },
  }),
  useTimeAgo: () => () => "1h ago",
}));

vi.mock("../../common/use-viewing-timezone", () => ({
  useViewingTimezone: () => "UTC",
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

function renderCard(issue: Issue, withProject = true, childProgress?: { done: number; total: number }) {
  return renderWithI18n(
    <NavigationProvider value={navigation}>
      <BoardCardContent
        issue={issue}
        project={withProject ? project : undefined}
        childProgress={childProgress}
      />
    </NavigationProvider>,
  );
}

describe("BoardCardContent condensed layout", () => {
  it("lays the card out as identifier → title → chip line → bottom metadata line", () => {
    const { container } = renderCard(makeIssue());

    const card = container.querySelector('[data-mc="board-card"]')!;
    const identifier = card.querySelector('[data-slot="board-card-identifier"]')!;
    const title = card.querySelector('[data-slot="board-card-title"]')!;
    const labels = card.querySelector('[data-slot="board-card-labels"]')!;
    const meta = card.querySelector('[data-slot="board-card-meta"]')!;
    expect(identifier.textContent).toBe("MUL-6082");
    expect(title.textContent).toBe("Fix Board assignee interaction");
    expect(title.className).toContain("line-clamp-2");
    expect(card.querySelectorAll('[data-slot="board-card-meta"]')).toHaveLength(1);
    expect(labels.querySelector('[data-slot="board-card-project"]')).not.toBeNull();

    // Document order: identifier → title → chip row (project pill) → metadata row.
    const precedes = (a: Element, b: Element) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(precedes(identifier, title)).toBe(true);
    expect(precedes(title, labels)).toBe(true);
    expect(precedes(labels, meta)).toBe(true);
    // The assignee, child progress and updated time stay on the bottom row.
    expect(meta.textContent).toContain("Assigned member");
    expect(meta.querySelector('[data-slot="board-card-updated"]')).not.toBeNull();
  });

  it("keeps assignee and updated time in the metadata line and moves the project to a pill", () => {
    const { container } = renderCard(makeIssue());

    const meta = container.querySelector('[data-slot="board-card-meta"]')!;
    // avatar + name and updated hint only; the project no longer shares this line.
    expect(meta.querySelector('[data-slot="avatar"]')).not.toBeNull();
    expect(meta.textContent).toContain("Assigned member");
    expect(meta.textContent).toMatch(/\d+d/);
    expect(meta.textContent).not.toContain("Multica 体验优化");

    const pill = container.querySelector('[data-slot="board-card-project"]')!;
    expect(pill.textContent).toContain("Multica 体验优化");
    // No custom icon: the pill falls back to the outlined FolderKanban icon,
    // the same glyph the sidebar project row uses (not the 📁 emoji).
    const icon = pill.querySelector("svg")!;
    expect(icon).not.toBeNull();
    expect(icon.getAttribute("class")).toContain("size-3.5");
    expect(icon.getAttribute("class")).toContain("text-muted-foreground");
    expect(pill.textContent).not.toContain("📁");
    expect(pill.className).toContain("rounded-full");
    expect(pill.className).toContain("bg-muted/60");
    // Hover info uses the shared tooltip + aria-label instead of a native title.
    expect(pill.getAttribute("title")).toBeNull();
    expect(pill.getAttribute("aria-label")).toBe("Project: Multica 体验优化");
    expect(pill.getAttribute("tabindex")).toBe("0");
  });

  it("keeps a project's custom emoji icon in the pill", () => {
    const { container } = renderWithI18n(
      <NavigationProvider value={navigation}>
        <BoardCardContent issue={makeIssue()} project={{ ...project, icon: "🚀" }} />
      </NavigationProvider>,
    );

    const pill = container.querySelector('[data-slot="board-card-project"]')!;
    expect(pill.textContent).toContain("🚀");
    expect(pill.textContent).toContain("Multica 体验优化");
    expect(pill.querySelector("svg")).toBeNull();
  });

  it("renders the project pill even when the issue has no labels", () => {
    const { container } = renderCard(makeIssue({ labels: [] }));

    const row = container.querySelector('[data-slot="board-card-labels"]')!;
    expect(row.querySelector('[data-slot="board-card-project"]')?.textContent).toContain(
      "Multica 体验优化",
    );
    expect(row.querySelectorAll('[data-mc="label-chip"]')).toHaveLength(0);
  });

  it("hides the project pill when the card is grouped by project or the project property is off", () => {
    viewState.grouping = "project";
    try {
      const grouped = renderCard(makeIssue());
      expect(grouped.container.querySelector('[data-slot="board-card-project"]')).toBeNull();
      expect(grouped.container.querySelector('[data-slot="board-card-labels"]')).toBeNull();
    } finally {
      viewState.grouping = "status";
    }

    viewState.cardProperties.project = false;
    try {
      const off = renderCard(makeIssue());
      expect(off.container.querySelector('[data-slot="board-card-project"]')).toBeNull();
    } finally {
      viewState.cardProperties.project = true;
    }
  });

  it("drops the description preview and the priority glyph even when display options ask for them", () => {
    const { container } = renderCard(makeIssue());

    expect(container.textContent).not.toContain("A long description");
    expect(container.querySelector('[data-mc="priority-icon"]')).toBeNull();
  });

  it("drops start and due dates from the card surface", () => {
    const { container } = renderCard(
      makeIssue({ start_date: "2026-08-12", due_date: "2026-08-13" }),
    );

    // No date-only formatter output ("Aug 12") leaks onto the card.
    expect(container.textContent).not.toMatch(/Aug 1[23]/);
  });

  it("shows child progress as a ring and done/total beside the updated time", () => {
    const { container } = renderCard(makeIssue(), true, { done: 3, total: 4 });

    const meta = container.querySelector('[data-slot="board-card-meta"]')!;
    const progress = meta.querySelector('[data-slot="board-card-child-progress"]')!;
    expect(progress.querySelector('[data-slot="progress-ring"]')).not.toBeNull();
    expect(progress.querySelector('[data-slot="progress-ring"]')?.getAttribute("width")).toBe("14");
    expect(progress.textContent).toBe("3/4");
    expect(progress.getAttribute("aria-label")).toBe("Sub-issue progress: 3/4 completed");
    expect(progress.getAttribute("tabindex")).toBe("0");
    expect(meta.querySelector('[data-slot="board-card-updated"]')).not.toBeNull();
  });

  it("opens the project pill tooltip with the full project name on keyboard focus", async () => {
    const { container } = renderCard(makeIssue());

    const pill = container.querySelector<HTMLElement>('[data-slot="board-card-project"]')!;
    pill.focus();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.body.textContent).toContain("Project: Multica 体验优化");
  });

  it("opens the child progress tooltip on keyboard focus", async () => {
    const { container } = renderCard(makeIssue(), true, { done: 1, total: 3 });

    const progress = container.querySelector<HTMLElement>(
      '[data-slot="board-card-child-progress"]',
    )!;
    progress.focus();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.body.textContent).toContain("Sub-issue progress: 1/3 completed");
  });

  it("hides child progress when the card property is off or the issue has no children", () => {
    viewState.cardProperties.childProgress = false;
    try {
      const off = renderCard(makeIssue(), true, { done: 3, total: 4 });
      expect(off.container.querySelector('[data-slot="board-card-child-progress"]')).toBeNull();
    } finally {
      viewState.cardProperties.childProgress = true;
    }

    const none = renderCard(makeIssue());
    expect(none.container.querySelector('[data-slot="board-card-child-progress"]')).toBeNull();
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

  it("does not render the chip row when the issue has no labels and no project", () => {
    const { container } = renderCard(makeIssue({ labels: [] }), false);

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

describe("BoardCardContent updated time (plan B)", () => {
  const NOW = Date.parse("2026-12-25T06:00:00Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it("formats the short hint at each threshold and hides invalid timestamps", () => {
    expect(formatShortUpdated(ago(59_999), NOW, "just now")).toBe("just now");
    expect(formatShortUpdated(ago(MIN), NOW, "just now")).toBe("1m");
    expect(formatShortUpdated(ago(59 * MIN), NOW, "just now")).toBe("59m");
    expect(formatShortUpdated(ago(HOUR), NOW, "just now")).toBe("1h");
    expect(formatShortUpdated(ago(23 * HOUR), NOW, "just now")).toBe("23h");
    expect(formatShortUpdated(ago(DAY), NOW, "just now")).toBe("1d");
    expect(formatShortUpdated(ago(12 * DAY), NOW, "just now")).toBe("12d");
    expect(formatShortUpdated(ago(-5 * MIN), NOW, "just now")).toBe("just now");
    expect(formatShortUpdated("", NOW, "just now")).toBeNull();
    expect(formatShortUpdated("not-a-date", NOW, "just now")).toBeNull();
  });

  it("shows a clock icon and condensed time with the full time on aria-label", () => {
    const updated = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    const { container } = renderCard(makeIssue({ updated_at: updated }));

    const time = container.querySelector<HTMLElement>('[data-slot="board-card-updated"]')!;
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("dateTime")).toBe(updated);
    expect(time.getAttribute("tabindex")).toBe("0");
    expect(time.textContent).toBe("3h");
    // No "更新于"/"Updated" prefix on the card face.
    expect(container.querySelector('[data-slot="board-card-meta"]')?.textContent).not.toContain("Updated");
    expect(time.querySelector("svg")).not.toBeNull();
    expect(time.className).toContain("shrink-0");
    expect(time.className).toContain("whitespace-nowrap");
    expect(time.className).toContain("text-caption");
    expect(time.className).toContain("tabular-nums");

    const aria = time.getAttribute("aria-label")!;
    expect(aria).toContain("Updated 1h ago · ");
    expect(aria).toContain(new Intl.DateTimeFormat("en", {
      month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
    }).format(new Date(updated)));
  });

  it("opens the tooltip with relative and exact time on keyboard focus", async () => {
    const updated = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    const { container } = renderCard(makeIssue({ updated_at: updated }));

    const time = container.querySelector<HTMLElement>('[data-slot="board-card-updated"]')!;
    time.focus();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.body.textContent).toContain("Updated 1h ago · ");
  });

  it("omits the updated hint when the issue has no timestamp", () => {
    const { container } = renderCard(makeIssue({ updated_at: "" }));

    expect(container.querySelector('[data-slot="board-card-updated"]')).toBeNull();
  });
});
