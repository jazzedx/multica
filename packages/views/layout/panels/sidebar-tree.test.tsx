import { cloneElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { agentTaskSnapshotOptions } from "@multica/core/agents";
import { buildIssueStatusCatalog } from "@multica/core/issue-statuses/queries";
import { issueKeys } from "@multica/core/issues/queries";
import type { SidebarIssuesRequest } from "@multica/core/issues/sidebar-list";
import { issueUnreadOptions } from "@multica/core/issues/unread";
import { workspaceWakeupSummariesOptions } from "@multica/core/issues/wakeups";
import type { AgentTask, Issue, IssueUnread, IssueWakeupSummaryRow } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { IssueContextMenuProvider } from "../../issues/actions";
import { panelRowStateClass } from "../panel-nav";
import { SidebarIssueList, TreeRow } from "./sidebar-tree";

vi.mock("../../issues/actions/issue-actions-menu-items", () => ({
  contextPrimitives: {},
  IssueActionsMenuItems: ({ issue, variant }: { issue: Issue; variant?: string }) => (
    <div>{`${variant} menu: ${issue.title}`}</div>
  ),
}));
const updateField = vi.hoisted(() => vi.fn());
vi.mock("../../issues/actions/use-issue-actions", () => ({ useIssueActions: () => ({ updateField }) }));
vi.mock("../../issues/components/pickers/status-picker", () => ({
  StatusPicker: ({
    open,
    onUpdate,
    trigger,
    triggerRender,
  }: {
    open: boolean;
    onUpdate: (updates: { status: string }) => void;
    trigger: ReactNode;
    triggerRender: React.ReactElement;
  }) => (
    <>
      {cloneElement(triggerRender, {}, trigger)}
      {open && (
        <button type="button" onClick={() => onUpdate({ status: "done" })}>
          Pick Done
        </button>
      )}
    </>
  ),
}));

vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => buildIssueStatusCatalog([]),
}));
vi.mock("../../navigation", () => ({
  useWarmRoute: () => undefined,
  AppLink: ({
    children,
    href,
    newTabTitle: _newTabTitle,
    ...props
  }: { children: ReactNode; href: string; newTabTitle?: string } & React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("../../issues/components/status-icon", () => ({ StatusIcon: () => <span /> }));
vi.mock("../../common/use-viewing-timezone", () => ({
  useViewingTimezone: () => "UTC",
}));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: () => "Lambda" }),
}));
vi.mock("../../agents/components/agent-avatar-stack", () => ({
  AgentAvatarStack: ({ agentIds }: { agentIds: string[] }) => <span data-testid="agents">{agentIds.join(",")}</span>,
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});

const SOURCE = "project:p1";
const PARAMS: SidebarIssuesRequest = {
  table: {
    scope: { kind: "project", project_id: "p1" },
    filters: {},
    sort: { field: "updated_at", direction: "desc" },
  },
};
const issues = (count: number): Issue[] =>
  Array.from({ length: count }, (_, i) => ({ id: `issue-${i + 1}`, identifier: `MUL-${i + 1}`, title: `Issue ${i + 1}`, status: "todo" }) as Issue);

function renderList({
  total = 18,
  params = PARAMS,
  tasks = [],
  unread = [],
  wakeups = [],
  pinned = [],
  activeIssueId = "issue-2",
  openIssueId,
  onCollapse = vi.fn(),
}: {
  total?: number;
  params?: SidebarIssuesRequest | null;
  tasks?: Partial<AgentTask>[];
  unread?: IssueUnread[];
  wakeups?: Partial<IssueWakeupSummaryRow>[];
  /** Issue ids the project order returns pinned. */
  pinned?: string[];
  /** The issue the page has open; lights its row. */
  activeIssueId?: string | null;
  /** The issue open in the workspace; stays bold wherever it is listed. */
  openIssueId?: string | null;
  onCollapse?: () => void;
} = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const all = issues(total).map((issue) =>
    pinned.includes(issue.id) ? ({ ...issue, pinned_rank: 1 } as Issue) : issue,
  );
  for (const limit of [5, 15, 25]) {
    qc.setQueryData(issueKeys.sidebar("ws-1", SOURCE, PARAMS, limit), { issues: all.slice(0, limit), total });
  }
  qc.setQueryData(agentTaskSnapshotOptions("ws-1").queryKey, tasks as AgentTask[]);
  qc.setQueryData(issueUnreadOptions("ws-1").queryKey, unread);
  qc.setQueryData(workspaceWakeupSummariesOptions("ws-1").queryKey, wakeups as IssueWakeupSummaryRow[]);
  const view = renderWithI18n(
    <QueryClientProvider client={qc}>
      <IssueContextMenuProvider variant="sidebar">
        <SidebarIssueList
          id="list"
          wsId="ws-1"
          source={SOURCE}
          params={params}
          activeIssueId={activeIssueId}
          openIssueId={openIssueId}
          onCollapse={onCollapse}
        />
      </IssueContextMenuProvider>
    </QueryClientProvider>,
  );
  return { onCollapse, unmount: view.unmount };
}

const rows = () => screen.getAllByRole("link");

describe("SidebarIssueList", () => {
  it("links an unread issue plainly — the issue page lands on its first unread content", () => {
    const run = { outcome: "completed", agent_id: "agent-1", created_at: "2026-11-03T10:00:00Z" };
    renderList({
      unread: [
        { ...run, issue_id: "issue-1", task_id: "task-1", comment_id: "comment-1" },
        { ...run, issue_id: "issue-3", outcome: "failed", task_id: "task-3", comment_id: null },
        { ...run, issue_id: "issue-4", outcome: "manual", agent_id: null, task_id: null, comment_id: null },
      ],
    });
    expect(rows().map((row) => row.getAttribute("href"))).toEqual([
      "/acme/issues/MUL-1",
      "/acme/issues/MUL-2",
      "/acme/issues/MUL-3",
      "/acme/issues/MUL-4",
      "/acme/issues/MUL-5",
    ]);
  });

  it("marks an unread row with a bold title, a blue dot and a New tag", () => {
    const past = new Date(Date.now() - 60 * 1000).toISOString();
    renderList({
      total: 3,
      unread: [
        { issue_id: "issue-1", outcome: "completed", agent_id: "a1", task_id: "t1", created_at: past, comment_id: null },
      ],
    });
    const unreadRow = screen.getByRole("link", { name: /Issue 1/ });
    expect(unreadRow.querySelector("[data-unread-tag]")).toHaveTextContent("New");
    expect(unreadRow.querySelector(".bg-brand")).not.toBeNull();
    expect(unreadRow.querySelector("span.font-medium")).not.toBeNull();
    // Issue 2 is the open row here (see renderList); check a read row that is not open.
    const readRow = screen.getByRole("link", { name: "Issue 3" });
    expect(readRow.querySelector("[data-unread-tag]")).toBeNull();
    expect(readRow.querySelector("span.font-medium")).toBeNull();
  });

  it("loads more in steps, then shows less", () => {
    renderList();
    expect(rows()).toHaveLength(5);
    expect(screen.getByRole("link", { name: "Issue 2" })).toHaveAttribute("aria-current", "page");

    fireEvent.click(screen.getByRole("button", { name: "Load more 13" }));
    expect(rows()).toHaveLength(15);
    fireEvent.click(screen.getByRole("button", { name: "Load more 3" }));
    expect(rows()).toHaveLength(18);

    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(rows()).toHaveLength(5);
  });

  it("offers neither control when everything fits", () => {
    renderList({ total: 4 });
    expect(rows()).toHaveLength(4);
    expect(screen.queryByRole("button", { name: /Load more|Show less/ })).toBeNull();
  });

  it("shows the empty state when the settings match nothing", () => {
    renderList({ params: null });
    expect(screen.getByText("No issues")).toBeInTheDocument();
  });

  it("marks issues an agent is working on or queued for", () => {
    renderList({
      tasks: [
        { id: "t1", issue_id: "issue-1", agent_id: "a1", status: "running" },
        { id: "t2", issue_id: "issue-3", agent_id: "a2", status: "queued" },
      ],
    });
    const working = screen.getByRole("link", { name: /^Issue 1/ });
    expect(working).toHaveTextContent("Working");
    expect(working.querySelector(".shimmer-text")).not.toBeNull();
    const queued = screen.getByRole("link", { name: /^Issue 3/ });
    expect(queued).toHaveTextContent("Queued");
    expect(queued.querySelector(".shimmer-text")).toBeNull();
    expect(screen.getByRole("link", { name: "Issue 2" }).querySelector("[data-testid=agents]")).toBeNull();
  });

  it("shows a waiting badge instead of the unread dot during an active one-shot wakeup", () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const past = new Date(Date.now() - 60 * 1000).toISOString();
    renderList({
      total: 3,
      unread: [
        { issue_id: "issue-1", outcome: "completed", agent_id: "a1", task_id: "t1", created_at: past, comment_id: null },
        { issue_id: "issue-3", outcome: "completed", agent_id: "a1", task_id: "t3", created_at: past, comment_id: null },
      ],
      wakeups: [
        {
          id: "w-1",
          issue_id: "issue-1",
          agent_id: "a1",
          agent_name: "Agent A",
          kind: "event",
          mode: "once",
          event_types: [],
          expires_at: future,
          condition: { type: "pull_request", event: "checks_finished" },
          active_count: 1,
          event_count: 1,
        },
        {
          id: "w-3",
          issue_id: "issue-3",
          agent_id: "a1",
          agent_name: "Agent A",
          kind: "event",
          mode: "continuous",
          event_types: ["comment.created"],
          expires_at: future,
          active_count: 1,
          event_count: 1,
        },
      ],
    });

    // issue-1 has an unexpired one-shot wakeup: shows waiting badge, hides unread dot & bright title.
    const waitingRow = screen.getByRole("link", { name: /Issue 1/ });
    expect(waitingRow.querySelector(".bg-brand")).toBeNull();
    expect(waitingRow.querySelector("span.text-foreground")).toBeNull();
    expect(waitingRow.querySelector("[role=img]")).not.toBeNull();

    // issue-3 only has a continuous listener wakeup: keeps normal unread dot.
    const unreadRow = screen.getByRole("link", { name: /Issue 3/ });
    expect(unreadRow.querySelector(".bg-brand")).not.toBeNull();
  });

  it("clears the waiting badge automatically when its wakeup expires", () => {
    vi.useFakeTimers();
    try {
      const expiresSoon = new Date(Date.now() + 5_000).toISOString();
      const past = new Date(Date.now() - 60 * 1000).toISOString();
      renderList({
        total: 1,
        unread: [{ issue_id: "issue-1", outcome: "completed", agent_id: "a1", task_id: "t1", created_at: past, comment_id: null }],
        wakeups: [
          {
            id: "w-exp",
            issue_id: "issue-1",
            agent_id: "a1",
            agent_name: "Agent A",
            kind: "event",
            mode: "once",
            event_types: [],
            expires_at: expiresSoon,
            condition: { type: "pull_request", event: "checks_finished" },
            active_count: 1,
            event_count: 1,
          },
        ],
      });

      const row = screen.getByRole("link", { name: /Issue 1/ });
      expect(row.querySelector(".bg-brand")).toBeNull();

      act(() => {
        vi.advanceTimersByTime(5_100);
      });
      expect(row.querySelector(".bg-brand")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("collapses the row from the keyboard", () => {
    const { onCollapse } = renderList();
    fireEvent.keyDown(rows()[0]!, { key: "ArrowLeft" });
    expect(onCollapse).toHaveBeenCalled();
  });

  it("opens the sidebar issue menu on right-click and keeps the row lit while it is open", async () => {
    renderList();
    const row = screen.getByRole("link", { name: "Issue 3" }).parentElement!;
    const selected = screen.getByRole("link", { name: "Issue 2" }).parentElement!;
    fireEvent.contextMenu(row);

    expect(await screen.findByText("sidebar menu: Issue 3")).toBeInTheDocument();
    expect(row).toHaveAttribute("data-popup-open");
    expect(row.className).toContain("data-popup-open:bg-surface-hover");
    // The selected row keeps its own fill.
    expect(selected.className).not.toContain("data-popup-open:");
  });

  it("changes the status from the row's status icon without opening the issue", () => {
    updateField.mockReset();
    renderList({ total: 1 });
    const status = screen.getByRole("button", { name: "Todo" });
    expect(status.closest("a")).toBeNull();

    fireEvent.click(status);
    fireEvent.click(screen.getByRole("button", { name: "Pick Done" }));
    expect(updateField).toHaveBeenCalledWith({ status: "done" });
  });
});

// jsdom does not lay out the sidebar: model clipping at the existing label.
function clipLabel(el: HTMLElement) {
  el.style.overflowX = "hidden";
  Object.defineProperties(el, {
    scrollWidth: { configurable: true, value: 320 },
    clientWidth: { configurable: true, value: 100 },
  });
}

describe("sidebar title disclosure", () => {
  it("reveals a clipped project title on keyboard focus without replacing the link", async () => {
    const label = "A project title longer than the sidebar";
    renderWithI18n(<TreeRow href="/acme/projects/p1" label={label} icon={<span />} active={false} />);
    const link = screen.getByRole("link", { name: label });
    clipLabel(link);
    await act(async () => link.focus());
    expect(document.querySelector("[data-slot=tooltip-content]")).toHaveTextContent(label);
    expect(screen.getByRole("link", { name: label })).toBe(link);
    expect(link).toHaveAttribute("href", "/acme/projects/p1");
    await act(async () => link.blur());
    await waitFor(() => expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull());
  });

  it("reveals a clipped issue title in a marquee bubble", async () => {
    renderList();
    const link = screen.getByRole("link", { name: "Issue 1" });
    clipLabel(screen.getByText("Issue 1"));
    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(link, { pointerType: "mouse" });
      await act(async () => { vi.advanceTimersByTime(550); });
    } finally {
      vi.useRealTimers();
    }
    const popup = document.querySelector("[data-slot=tooltip-content]");
    expect(popup).toHaveTextContent("Issue 1");
    expect(popup?.querySelector("[data-marquee-track]")).not.toBeNull();
    expect(link).toHaveAttribute("href", "/acme/issues/MUL-1");
  });

  it("shows no bubble when the issue title fits", async () => {
    renderList();
    const link = screen.getByRole("link", { name: "Issue 1" });
    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(link, { pointerType: "mouse" });
      await act(async () => { vi.advanceTimersByTime(550); });
    } finally {
      vi.useRealTimers();
    }
    expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull();
  });
});

describe("SidebarIssueList project pin", () => {
  it("marks a task pinned in its project at the end of its row", () => {
    renderList({ total: 3, pinned: ["issue-2"] });
    const badge = screen.getByRole("img", { name: "Pinned in project" });
    expect(badge.closest("a")).toBeNull();
    expect(badge.parentElement).toContainElement(screen.getByRole("link", { name: "Issue 2" }));
    expect(screen.getAllByRole("img", { name: "Pinned in project" })).toHaveLength(1);
  });
});

describe("SidebarIssueRow active title emphasis", () => {
  const titleSpan = (label: string) => screen.getByRole("link", { name: label }).querySelector("span.truncate")!;

  it("bolds the open issue's title even in a list that does not light it", () => {
    renderList({ total: 3, activeIssueId: null, openIssueId: "issue-2" });
    expect(titleSpan("Issue 2")).toHaveClass("font-medium");
    expect(titleSpan("Issue 1")).not.toHaveClass("font-medium");
    const open = screen.getByRole("link", { name: "Issue 2" });
    expect(open).not.toHaveAttribute("aria-current");
    expect(open.parentElement).not.toHaveClass("bg-nav-item-active");
  });

  it("bolds the title of the open issue and leaves the other rows at normal weight", () => {
    renderList({ total: 3 });
    // Issue 2 is the open issue in renderList.
    expect(screen.getByRole("link", { name: "Issue 2" })).toHaveAttribute("aria-current", "page");
    expect(titleSpan("Issue 2")).toHaveClass("font-medium");
    expect(titleSpan("Issue 1")).not.toHaveClass("font-medium");
    expect(titleSpan("Issue 3")).not.toHaveClass("font-medium");
    // Only the title text carries the weight: the row and its icon stay as they are.
    const link = screen.getByRole("link", { name: "Issue 2" });
    expect(link).not.toHaveClass("font-medium");
    expect(link.parentElement).not.toHaveClass("font-medium");
  });

  it("bolds whichever issue is open, and only that one", () => {
    renderList({ total: 3, activeIssueId: "issue-1" });
    expect(titleSpan("Issue 1")).toHaveClass("font-medium");
    expect(titleSpan("Issue 2")).not.toHaveClass("font-medium");
    expect(titleSpan("Issue 3")).not.toHaveClass("font-medium");
  });

  it("leaves the shared selected-row style free of any font weight", () => {
    for (const className of [panelRowStateClass(true), panelRowStateClass(false)]) {
      expect(className).not.toMatch(/font-(thin|light|normal|medium|semibold|bold|extrabold|black)/);
    }
  });
});
