/**
 * @vitest-environment jsdom
 *
 * VTX-326: a status column's header carries the status identity — only the
 * three "needs attention" statuses get a semantic wash on the header strip,
 * the rest read neutral, and custom statuses keep their own color.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueStatus, IssueStatusEntry } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { BoardColumn, type BoardColumnGroup } from "./board-column";

const statusEntries = vi.hoisted(() => ({ value: undefined as IssueStatusEntry[] | undefined }));
const droppable = vi.hoisted(() => ({ isOver: false }));

vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  useDroppable: () => ({ setNodeRef: () => {}, isOver: droppable.isOver }),
}));

beforeEach(() => {
  droppable.isOver = false;
});

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));

vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => ({ role: "member" }) }));

vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({
    getActorName: () => "Someone",
    getActorInitials: () => "S",
    getActorAvatarUrl: () => null,
    hasActor: () => true,
  }),
}));

vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme" }),
  useWorkspacePaths: () => ({
    memberDetail: (id: string) => `/acme/members/${id}`,
    agentDetail: (id: string) => `/acme/agents/${id}`,
    squadDetail: (id: string) => `/acme/squads/${id}`,
  }),
}));

vi.mock("@multica/core/issue-statuses/hooks", () => {
  const entryOf = (key: string) => statusEntries.value?.find((entry) => entry.key === key);
  return {
    useIssueStatuses: () => ({
      entryOf,
      categoryOf: (key: string) => entryOf(key)?.category ?? "unstarted",
      colorOf: (key: string) => entryOf(key)?.color ?? null,
      iconOf: (key: string) => entryOf(key)?.icon ?? null,
      isParked: () => false,
      labelOf: (key: string) => entryOf(key)?.name ?? key,
    }),
  };
});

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

vi.mock("@multica/core/issues/stores/view-store-context", () => ({
  useViewStoreApi: () => ({ getState: () => ({ hideStatus: () => {} }) }),
}));

vi.mock("@multica/core/appearance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/appearance")>()),
  useReducedMotion: () => false,
}));

function renderColumn(group: BoardColumnGroup) {
  return renderWithI18n(
    <BoardColumn
      group={group}
      issueIds={[]}
      issueMap={new Map<string, Issue>()}
      totalCount={2}
    />,
  );
}

function statusColumn(status: IssueStatus): BoardColumnGroup {
  return { id: `col-${status}`, title: status, status };
}

const header = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-slot="board-column-header"]')!;
const column = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-mc="board-column"]')!;
const columnBody = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-tab-scroll-root]")!;

describe("BoardColumn status tone", () => {
  it.each<[IssueStatus, string]>([
    ["backlog", "neutral"],
    ["todo", "neutral"],
    ["in_progress", "warning"],
    ["in_review", "success"],
    ["blocked", "destructive"],
    ["done", "neutral"],
  ])("marks the %s column with the %s tone", (status, tone) => {
    const { container } = renderColumn(statusColumn(status));

    expect(column(container)).toHaveAttribute("data-status-tone", tone);
  });

  it.each<[IssueStatus, string | null]>([
    ["in_progress", "bg-status-in-progress/10"],
    ["in_review", "bg-status-in-review/10"],
    ["blocked", "bg-status-blocked/10"],
    ["backlog", null],
    ["todo", null],
    ["done", null],
  ])("washes only the header of the %s column (%s)", (status, tintClass) => {
    const { container } = renderColumn(statusColumn(status));

    const head = header(container).className;
    if (tintClass) {
      expect(head).toContain(tintClass);
    } else {
      expect(head).not.toMatch(/bg-status-/);
    }
    // The wash never covers the column body or the column itself.
    expect(column(container).className).not.toMatch(/bg-status-/);
  });

  it("keeps the heading a readable icon + name pair, not a color-only signal", () => {
    const { container } = renderColumn(statusColumn("in_progress"));

    const head = header(container);
    expect(head.querySelector('[data-mc="status-icon"]')).not.toBeNull();
    expect(head.textContent?.trim()).not.toBe("");
  });

  it("leaves non-status columns (assignee / project grouping) neutral with no wash", () => {
    const { container } = renderColumn({
      id: "col-assignee-1",
      title: "Someone",
      assigneeType: "member",
      assigneeId: "member-1",
    });

    expect(column(container)).toHaveAttribute("data-status-tone", "neutral");
    expect(header(container).className).not.toMatch(/bg-status-/);
  });

  it("does not wash a custom status column and keeps its own color", () => {
    statusEntries.value = [
      {
        id: "status-custom",
        workspace_id: "ws-1",
        key: "waiting_update",
        name: "待确认",
        description: "",
        category: "unstarted",
        color: "#8b5cf6",
        icon: "circle",
        is_system: false,
        position: 1,
        archived_at: null,
        parked: false,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      } as IssueStatusEntry,
    ];
    try {
      const { container } = renderColumn(statusColumn("waiting_update"));

      expect(column(container)).toHaveAttribute("data-status-tone", "neutral");
      expect(header(container).className).not.toMatch(/bg-status-/);
      const icon = header(container).querySelector('[data-mc="status-icon"]');
      expect(icon).toHaveAttribute("data-color", "#8b5cf6");
      // A custom status column still reads at board heading scale, aligned
      // with the built-in columns beside it, but keeps its own icon color.
      expect(icon?.getAttribute("class")).toContain("h-3.5 w-3.5");
      expect(icon?.getAttribute("class")).not.toContain("text-status-");
      expect(header(container).querySelector("span.inline-flex")?.className).toContain("text-body");
    } finally {
      statusEntries.value = undefined;
    }
  });
});

describe("BoardColumn drag-over wash", () => {
  it.each<[IssueStatus, string]>([
    ["in_progress", "bg-status-in-progress/10"],
    ["in_review", "bg-status-in-review/10"],
    ["blocked", "bg-status-blocked/10"],
  ])("washes the %s drop target with its status tint", (status, tintClass) => {
    droppable.isOver = true;
    const { container } = renderColumn(statusColumn(status));

    expect(columnBody(container).className).toContain(tintClass);
    // The wash stays inside the column body; the column shell stays neutral.
    expect(column(container).className).not.toMatch(/bg-status-/);
  });

  it.each<IssueStatus>(["backlog", "todo", "done"])(
    "keeps the neutral %s drop target on the plain accent wash",
    (status) => {
      droppable.isOver = true;
      const { container } = renderColumn(statusColumn(status));

      const body = columnBody(container).className;
      expect(body).toContain("bg-accent/60");
      expect(body).not.toMatch(/bg-status-/);
    },
  );

  it("does not wash a custom status drop target with a status token", () => {
    statusEntries.value = [
      {
        id: "status-custom",
        workspace_id: "ws-1",
        key: "waiting_update",
        name: "待确认",
        description: "",
        category: "unstarted",
        color: "#8b5cf6",
        icon: "circle",
        is_system: false,
        position: 1,
        archived_at: null,
        parked: false,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      } as IssueStatusEntry,
    ];
    try {
      droppable.isOver = true;
      const { container } = renderColumn(statusColumn("waiting_update"));

      const body = columnBody(container).className;
      expect(body).toContain("bg-accent/60");
      expect(body).not.toMatch(/bg-status-/);
    } finally {
      statusEntries.value = undefined;
    }
  });

  it("leaves the column body unwashed when nothing hovers it", () => {
    const { container } = renderColumn(statusColumn("in_review"));

    const body = columnBody(container).className;
    expect(body).not.toMatch(/bg-status-/);
    expect(body).not.toContain("bg-accent/60");
  });
});
