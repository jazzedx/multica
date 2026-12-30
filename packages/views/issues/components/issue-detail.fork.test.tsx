import {
  TEST_RESOURCES,
  mockApiObj,
  mockIssue,
  mockTimeline,
  createTestQueryClient,
  renderIssueDetail,
  renderIssueDetailWithHighlight,
  hasHighlightedComment,
  resetIssueDetailTestState,
  scrollIntoViewIndexSpy,
} from "../../test/issue-detail-harness";
import type { ComponentProps } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { ScrollRestorationProvider, type ScrollRestorationAdapter } from "../../platform";
import type { AgentTask, Attachment, IssueUnread, TimelineEntry } from "@multica/core/types";
import { issueUnreadOptions } from "@multica/core/issues/unread";
import { issueKeys } from "@multica/core/issues/queries";
import { I18nProvider } from "@multica/core/i18n/react";
import { useCommentCollapseStore } from "@multica/core/issues/stores";
import { useWakeupBeamStore } from "@multica/core/wakeup";
import { IssueDetail } from "./issue-detail";
configure({ asyncUtilTimeout: 10_000 });

function renderIssueDetailWithUnread(unread: IssueUnread | null, initialProps: Partial<ComponentProps<typeof IssueDetail>> = {}) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(
    issueUnreadOptions("ws-1").queryKey,
    unread ? [unread] : [],
  );
  const page = (props: Partial<ComponentProps<typeof IssueDetail>>) => (
    <I18nProvider locale="en" resources={TEST_RESOURCES}>
      <QueryClientProvider client={queryClient}>
        <IssueDetail issueId="issue-1" {...props} />
      </QueryClientProvider>
    </I18nProvider>
  );
  const result = render(page(initialProps));
  return {
    ...result,
    queryClient,
    update: (props: Partial<ComponentProps<typeof IssueDetail>>) => result.rerender(page(props)),
  };
}


describe("IssueDetail shared agents and unread comments", () => {
  beforeEach(() => {
    resetIssueDetailTestState();
    useWakeupBeamStore.setState({ acked: {} });
  });

  it("docks the latest agent conversation composer at the bottom without a sidebar comment composer", async () => {
    const taskId = "7d5b3e2d-8a0c-4f3b-8d2e-23456789abcd";
    const task: AgentTask = {
      id: taskId, agent_id: "agent-1", runtime_id: "runtime-1", issue_id: "issue-1",
      status: "completed", priority: 0, created_at: "2026-01-17T00:00:00Z",
      started_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:00Z",
      completed_at: "2026-01-17T00:01:00Z", result: null, error: null,
      trigger_comment_id: "comment-1", delivered_comment_ids: [],
    };
    const root = mockTimeline[0]!;
    const agentReply: TimelineEntry = {
      ...mockTimeline[1]!, id: "agent-reply", parent_id: root.id, source_task_id: taskId,
    };
    mockApiObj.listTimeline.mockResolvedValue([root, agentReply]);
    mockApiObj.listTasksByIssue.mockResolvedValue([task]);

    const { container } = renderIssueDetail();

    await screen.findByText(agentReply.content!);
    await waitFor(() => expect(container.querySelector("[data-agent-reply-composer]")).not.toBeNull());
    expect(await screen.findByPlaceholderText("Reply to the agent...")).toBeInTheDocument();
    expect(container.querySelector("[data-sidebar-comment-composer]")).toBeNull();
    expect(screen.queryByTestId("reply-composer-shell")).toBeNull();
  });

  it("previews the docked agent reply against its thread root, not the issue assignee", async () => {
    const taskId = "7d5b3e2d-8a0c-4f3b-8d2e-23456789abcd";
    const task: AgentTask = {
      id: taskId, agent_id: "agent-1", runtime_id: "runtime-1", issue_id: "issue-1",
      status: "completed", priority: 0, created_at: "2026-01-17T00:00:00Z",
      started_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:00Z",
      completed_at: "2026-01-17T00:01:00Z", result: null, error: null,
      trigger_comment_id: "comment-1", delivered_comment_ids: [],
    };
    const root = mockTimeline[0]!;
    const agentReply: TimelineEntry = {
      ...mockTimeline[1]!, id: "agent-reply", parent_id: root.id, source_task_id: taskId,
    };
    mockApiObj.getIssue.mockResolvedValue({ ...mockIssue, assignee_type: "agent", assignee_id: "agent-2" });
    mockApiObj.listTimeline.mockResolvedValue([root, agentReply]);
    mockApiObj.listTasksByIssue.mockResolvedValue([task]);
    mockApiObj.previewCommentTriggers.mockResolvedValue({
      agents: [{ id: "agent-1", name: "Claude Agent", source: "thread_parent", reason: "" }],
      blocked: [],
    });

    const { container } = renderIssueDetail();
    await screen.findByText(agentReply.content!);
    await waitFor(() => expect(container.querySelector("[data-agent-reply-composer]")).not.toBeNull());
    const editor = await screen.findByPlaceholderText("Reply to the agent...");
    fireEvent.change(editor, { target: { value: "please continue" } });

    await waitFor(() =>
      expect(mockApiObj.previewCommentTriggers).toHaveBeenCalledWith("issue-1", "please continue", root.id, undefined),
    );
    await screen.findByRole("button", { name: /Claude Agent trigger/ });
  });

  it("lets the docked composer switch from the agent thread to a new conversation", async () => {
    const taskId = "7d5b3e2d-8a0c-4f3b-8d2e-23456789abcd";
    const task: AgentTask = {
      id: taskId, agent_id: "agent-1", runtime_id: "runtime-1", issue_id: "issue-1",
      status: "completed", priority: 0, created_at: "2026-01-17T00:00:00Z",
      started_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:00Z",
      completed_at: "2026-01-17T00:01:00Z", result: null, error: null,
      trigger_comment_id: "comment-1", delivered_comment_ids: [],
    };
    const root = mockTimeline[0]!;
    const agentReply: TimelineEntry = {
      ...mockTimeline[1]!, id: "agent-reply", parent_id: root.id, source_task_id: taskId,
    };
    mockApiObj.listTimeline.mockResolvedValue([root, agentReply]);
    mockApiObj.listTasksByIssue.mockResolvedValue([task]);
    mockApiObj.createComment.mockResolvedValue({
      id: "comment-new", issue_id: "issue-1", content: "New session opener",
      author_type: "member", author_id: "user-1", parent_id: null,
      type: "comment", created_at: "2026-01-18T00:00:00Z", updated_at: "2026-01-18T00:00:00Z",
    });

    const { container } = renderIssueDetail();
    await screen.findByText(agentReply.content!);
    await waitFor(() => expect(container.querySelector("[data-docked-composer-switch]")).not.toBeNull());
    const switcher = container.querySelector<HTMLElement>("[data-docked-composer-switch]")!;
    const threadTab = within(switcher).getByRole("tab", { name: "Reply to agent" });
    const newTab = within(switcher).getByRole("tab", { name: "New conversation" });
    expect(threadTab).toHaveAttribute("aria-selected", "true");
    expect(switcher.querySelector("[data-docked-composer-target]")?.textContent).toContain("Replying to");

    fireEvent.click(newTab);
    const editor = await screen.findByPlaceholderText("Start a new conversation...");
    expect(newTab).toHaveAttribute("aria-selected", "true");
    expect(switcher.querySelector("[data-docked-composer-target]")?.textContent).toBe("Starts a new conversation on this issue");
    expect(container.querySelector("[data-sidebar-comment-composer]")).toBeNull();

    fireEvent.change(editor, { target: { value: "New session opener" } });
    // Only the main composer holds the draft; there is no sidebar comment box
    // mirroring the same text.
    expect(editor).toHaveValue("New session opener");
    expect(container.querySelectorAll("[data-mc='comment-composer']")).toHaveLength(1);
    const composer = editor.closest<HTMLElement>("[data-mc='comment-composer']")!;
    fireEvent.click(within(composer).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mockApiObj.createComment).toHaveBeenCalled());
    expect(mockApiObj.createComment.mock.calls[0]?.slice(0, 4)).toEqual([
      "issue-1", "New session opener", undefined, undefined,
    ]);
  });

  it("switches the docked composer back to the thread when Reply is chosen from a comment menu", async () => {
    const taskId = "7d5b3e2d-8a0c-4f3b-8d2e-23456789abcd";
    const task: AgentTask = {
      id: taskId, agent_id: "agent-1", runtime_id: "runtime-1", issue_id: "issue-1",
      status: "completed", priority: 0, created_at: "2026-01-17T00:00:00Z",
      started_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:00Z",
      completed_at: "2026-01-17T00:01:00Z", result: null, error: null,
      trigger_comment_id: "comment-1", delivered_comment_ids: [],
    };
    const root = mockTimeline[0]!;
    const agentReply: TimelineEntry = {
      ...mockTimeline[1]!, id: "agent-reply", parent_id: root.id, source_task_id: taskId,
    };
    mockApiObj.listTimeline.mockResolvedValue([root, agentReply]);
    mockApiObj.listTasksByIssue.mockResolvedValue([task]);

    const { container } = renderIssueDetail();
    await screen.findByText(agentReply.content!);
    await waitFor(() => expect(container.querySelector("[data-docked-composer-switch]")).not.toBeNull());
    fireEvent.click(await screen.findByRole("tab", { name: "New conversation" }));
    await screen.findByPlaceholderText("Start a new conversation...");

    fireEvent.click(screen.getAllByRole("button", { name: "Comment actions" })[0]!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Reply" }));

    expect(await screen.findByPlaceholderText("Reply to the agent...")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Reply to agent" })).toHaveAttribute("aria-selected", "true");
  });

  it("opens the annotation editor in the docked composer when quoting a comment", async () => {
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1024 });
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 768 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 600, 400));
    Range.prototype.getBoundingClientRect = vi.fn(() => new DOMRect(20, 30, 120, 20));
    Range.prototype.getClientRects = vi.fn(() => [] as unknown as DOMRectList);
    const taskId = "7d5b3e2d-8a0c-4f3b-8d2e-23456789abcd";
    const task: AgentTask = {
      id: taskId, agent_id: "agent-1", runtime_id: "runtime-1", issue_id: "issue-1",
      status: "completed", priority: 0, created_at: "2026-01-17T00:00:00Z",
      started_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:00Z",
      completed_at: "2026-01-17T00:01:00Z", result: null, error: null,
      trigger_comment_id: "comment-1", delivered_comment_ids: [],
    };
    const root = mockTimeline[0]!;
    const agentReply: TimelineEntry = {
      ...mockTimeline[1]!, id: "agent-reply", parent_id: root.id, source_task_id: taskId,
    };
    mockApiObj.listTimeline.mockResolvedValue([root, agentReply]);
    mockApiObj.listTasksByIssue.mockResolvedValue([task]);

    const { container } = renderIssueDetail();
    await screen.findByText(agentReply.content!);
    await waitFor(() => expect(container.querySelector("[data-docked-composer-switch]")).not.toBeNull());
    const source = container.querySelector<HTMLElement>(`[data-comment-content="${root.id}"]`)!;
    fireEvent.pointerDown(source);
    const range = document.createRange();
    range.selectNodeContents(source);
    act(() => { window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range); });
    fireEvent.pointerUp(source);
    fireEvent.click(await screen.findByRole("button", { name: "Add to reply" }));

    expect(await screen.findByPlaceholderText("Add a comment...")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add annotation" })).toBeInTheDocument();
  });

  it("switches the docked composer to the thread when quoting a comment from New conversation mode", async () => {
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1024 });
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 768 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 600, 400));
    Range.prototype.getBoundingClientRect = vi.fn(() => new DOMRect(20, 30, 120, 20));
    Range.prototype.getClientRects = vi.fn(() => [] as unknown as DOMRectList);
    const taskId = "7d5b3e2d-8a0c-4f3b-8d2e-23456789abcd";
    const task: AgentTask = {
      id: taskId, agent_id: "agent-1", runtime_id: "runtime-1", issue_id: "issue-1",
      status: "completed", priority: 0, created_at: "2026-01-17T00:00:00Z",
      started_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:00Z",
      completed_at: "2026-01-17T00:01:00Z", result: null, error: null,
      trigger_comment_id: "comment-1", delivered_comment_ids: [],
    };
    const root = mockTimeline[0]!;
    const agentReply: TimelineEntry = {
      ...mockTimeline[1]!, id: "agent-reply", parent_id: root.id, source_task_id: taskId,
    };
    mockApiObj.listTimeline.mockResolvedValue([root, agentReply]);
    mockApiObj.listTasksByIssue.mockResolvedValue([task]);

    const { container } = renderIssueDetail();
    await screen.findByText(agentReply.content!);
    await waitFor(() => expect(container.querySelector("[data-docked-composer-switch]")).not.toBeNull());
    fireEvent.click(await screen.findByRole("tab", { name: "New conversation" }));
    await screen.findByPlaceholderText("Start a new conversation...");

    const source = container.querySelector<HTMLElement>(`[data-comment-content="${root.id}"]`)!;
    fireEvent.pointerDown(source);
    const range = document.createRange();
    range.selectNodeContents(source);
    act(() => { window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range); });
    fireEvent.pointerUp(source);
    fireEvent.click(await screen.findByRole("button", { name: "Add to reply" }));

    expect(await screen.findByPlaceholderText("Add a comment...")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Reply to agent" })).toHaveAttribute("aria-selected", "true");
  });

  it("names a shared copy on its failed run and on reports outside the agent directory", async () => {
    const name = "Reviewer · Alex";
    const root = mockTimeline[0]!;
    const task: AgentTask = {
      id: "4a2e8d1c-7f9b-4e2a-9c1d-123456789abc", agent_id: "copy", agent_name: name,
      runtime_id: "runtime-1", issue_id: "issue-1", status: "failed", priority: 0,
      created_at: root.created_at, started_at: root.created_at, dispatched_at: null,
      completed_at: "2026-01-16T00:01:00Z", result: null, error: null, trigger_comment_id: root.id,
    };
    const report = { ...mockTimeline[1]!, actor_id: "copy", actor_name: name };
    mockApiObj.listTimeline.mockResolvedValue([root, report]);
    mockApiObj.listTasksByIssue.mockResolvedValue([task]);
    const { container, queryClient } = renderIssueDetail();
    await waitFor(() => expect(container.querySelector(`[data-run-id="${task.id}"]`)).toHaveTextContent(name));
    expect(container.querySelector("#comment-comment-2")).toHaveTextContent(name);

    // Live comments can arrive without viewer-specific display metadata.
    const live = { ...report, id: "live", actor_name: undefined, content: "Live update" };
    act(() => queryClient.setQueryData(issueKeys.timeline("issue-1"), [root, report, live]));
    await waitFor(() => expect(container.querySelector("#comment-live")).toHaveTextContent(name));
    expect(live.actor_name).toBeUndefined();
  });

  it("partitions human comments, agent reports, and system events into separate filter tabs", async () => {
    mockApiObj.listTimeline.mockResolvedValue([
      {
        type: "activity", id: "a1", actor_type: "member", actor_id: "user-1",
        action: "created", details: {}, created_at: "2026-01-17T00:00:00Z",
      },
      {
        type: "comment", id: "h1", actor_type: "member", actor_id: "user-1",
        content: "Human note", parent_id: null,
        created_at: "2026-01-17T00:10:00Z", updated_at: "2026-01-17T00:10:00Z", comment_type: "comment",
      },
      {
        type: "comment", id: "agent-rep", actor_type: "agent", actor_id: "agent-1",
        content: "Agent report body", parent_id: null,
        created_at: "2026-01-17T00:20:00Z", updated_at: "2026-01-17T00:20:00Z", comment_type: "comment",
      },
    ] as TimelineEntry[]);

    const { container } = renderIssueDetail();
    await waitFor(() => expect(container.querySelector("#comment-h1")).not.toBeNull());
    // The agent-authored card carries the agent-report marker; the human one does not.
    expect(container.querySelector("#comment-agent-rep [data-agent-report-badge]")).not.toBeNull();
    expect(container.querySelector("#comment-h1 [data-agent-report-badge]")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /^Comments/ }));
    await waitFor(() => expect(container.querySelector("#comment-agent-rep")).toBeNull());
    expect(container.querySelector("#comment-h1")).not.toBeNull();
    expect(container.querySelector("[data-process-group]")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /^Agent reports/ }));
    await waitFor(() => expect(container.querySelector("#comment-agent-rep")).not.toBeNull());
    expect(container.querySelector("#comment-h1")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /^System events/ }));
    await waitFor(() => expect(container.querySelector("#comment-h1")).toBeNull());
    expect(container.querySelector("#comment-agent-rep")).toBeNull();
    expect(container.querySelector("[data-process-group]")).not.toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /^All$/i }));
    await waitFor(() => expect(container.querySelector("#comment-h1")).not.toBeNull());
    expect(container.querySelector("#comment-agent-rep")).not.toBeNull();
  });

  it("filters timeline rows to mentions of the current user, @all, and their squads", async () => {
    mockApiObj.listInvolvedSquadIds.mockResolvedValue(["squad-1"]);
    mockApiObj.listTimeline.mockResolvedValue([
      {
        type: "activity", id: "a1", actor_type: "member", actor_id: "user-1",
        action: "created", details: {}, created_at: "2026-01-17T00:00:00Z",
      },
      {
        type: "comment", id: "m-direct", actor_type: "member", actor_id: "user-2",
        content: "cc [@Test User](mention://member/user-1) please review", parent_id: null,
        created_at: "2026-01-17T00:10:00Z", updated_at: "2026-01-17T00:10:00Z", comment_type: "comment",
      },
      {
        type: "comment", id: "m-squad", actor_type: "member", actor_id: "user-2",
        content: "[@Squad](mention://squad/squad-1) heads up", parent_id: null,
        created_at: "2026-01-17T00:20:00Z", updated_at: "2026-01-17T00:20:00Z", comment_type: "comment",
      },
      {
        type: "comment", id: "m-all", actor_type: "member", actor_id: "user-2",
        content: "[@all](mention://all/all) release", parent_id: null,
        created_at: "2026-01-17T00:30:00Z", updated_at: "2026-01-17T00:30:00Z", comment_type: "comment",
      },
      {
        type: "comment", id: "m-other", actor_type: "member", actor_id: "user-2",
        content: "[@Other](mention://member/user-9) unrelated", parent_id: null,
        created_at: "2026-01-17T00:40:00Z", updated_at: "2026-01-17T00:40:00Z", comment_type: "comment",
      },
    ] as TimelineEntry[]);

    const { container } = renderIssueDetail();
    await waitFor(() => expect(container.querySelector("#comment-m-other")).not.toBeNull());

    const toggle = await waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>("[data-mentions-only]");
      if (!el) throw new Error("mentions toggle not rendered");
      return el;
    });
    fireEvent.click(toggle);
    await waitFor(() => expect(container.querySelector("#comment-m-other")).toBeNull());
    expect(container.querySelector("#comment-m-direct")).not.toBeNull();
    expect(container.querySelector("#comment-m-squad")).not.toBeNull();
    expect(container.querySelector("#comment-m-all")).not.toBeNull();
    expect(container.querySelector("[data-process-group]")).toBeNull();
  });

  describe("opening a running issue", () => {
    const liveTask = (overrides: Partial<AgentTask> = {}): AgentTask => ({
      id: "task-live", agent_id: "agent-1", runtime_id: "rt-1", issue_id: "issue-1", kind: "direct",
      status: "running", priority: 0,
      created_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:01Z",
      started_at: "2026-01-17T00:00:02Z", completed_at: null, result: null, error: null,
      delivered_comment_ids: [],
      ...overrides,
    });

    // Give the timeline container and the live run slots stable geometry that
    // moves with scrollTop, like a browser's.
    function mockRunGeometry(positions: Record<string, number>) {
      return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute("data-tab-scroll-root")) return new DOMRect(0, 0, 400, 200);
        const slot = this.getAttribute("data-run-slot-id");
        if (slot && slot in positions) {
          const scroller = this.closest<HTMLElement>("[data-tab-scroll-root]");
          return new DOMRect(0, positions[slot]! - (scroller?.scrollTop ?? 0), 400, 100);
        }
        return new DOMRect(0, 0, 0, 0);
      });
    }

    it("lands on the latest live run block instead of the previous reading position", async () => {
      mockApiObj.listTimeline.mockResolvedValue(mockTimeline);
      mockApiObj.listTasksByIssue.mockResolvedValue([liveTask()]);
      const adapter: ScrollRestorationAdapter = {
        get: (key) => (key === "main:issue-1" ? { top: 300, height: 2000 } : undefined),
      };
      const rect = mockRunGeometry({ "task-live": 900 });
      try {
        const { container } = render(
          <I18nProvider locale="en" resources={TEST_RESOURCES}>
            <QueryClientProvider client={createTestQueryClient()}>
              <ScrollRestorationProvider adapter={adapter}>
                <IssueDetail issueId="issue-1" />
              </ScrollRestorationProvider>
            </QueryClientProvider>
          </I18nProvider>,
        );
        await waitFor(() => expect(container.querySelector('[data-run-slot-id="task-live"]')).not.toBeNull());
        const scroller = container.querySelector<HTMLElement>("[data-tab-scroll-root]")!;
        await waitFor(() => expect(scroller.scrollTop).toBe(884));
      } finally {
        rect.mockRestore();
      }
    });

    it("picks the bottom-most live run when several are active", async () => {
      mockApiObj.listTimeline.mockResolvedValue(mockTimeline);
      mockApiObj.listTasksByIssue.mockResolvedValue([
        liveTask({ id: "task-older", created_at: "2026-01-17T00:00:00Z" }),
        liveTask({ id: "task-newer", created_at: "2026-01-17T01:00:00Z" }),
      ]);
      const rect = mockRunGeometry({ "task-older": 500, "task-newer": 900 });
      try {
        const { container } = renderIssueDetail();
        await waitFor(() => expect(container.querySelector('[data-run-slot-id="task-newer"]')).not.toBeNull());
        const scroller = container.querySelector<HTMLElement>("[data-tab-scroll-root]")!;
        await waitFor(() => expect(scroller.scrollTop).toBe(884));
      } finally {
        rect.mockRestore();
      }
    });

    it("leaves a finished issue on its restored position", async () => {
      mockApiObj.listTimeline.mockResolvedValue(mockTimeline);
      mockApiObj.listTasksByIssue.mockResolvedValue([
        liveTask({ status: "completed", completed_at: "2026-01-17T00:01:00Z" }),
      ]);
      const adapter: ScrollRestorationAdapter = {
        get: (key) => (key === "main:issue-1" ? { top: 300, height: 2000 } : undefined),
      };
      const rect = mockRunGeometry({ "task-live": 900 });
      try {
        const { container } = render(
          <I18nProvider locale="en" resources={TEST_RESOURCES}>
            <QueryClientProvider client={createTestQueryClient()}>
              <ScrollRestorationProvider adapter={adapter}>
                <IssueDetail issueId="issue-1" />
              </ScrollRestorationProvider>
            </QueryClientProvider>
          </I18nProvider>,
        );
        await screen.findByText("Started working on this");
        await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });
        const scroller = container.querySelector<HTMLElement>("[data-tab-scroll-root]")!;
        expect(scroller.scrollTop).toBe(300);
      } finally {
        rect.mockRestore();
      }
    });

    it("keeps a deep link to a comment over the live run", async () => {
      mockApiObj.listTimeline.mockResolvedValue(mockTimeline);
      mockApiObj.listTasksByIssue.mockResolvedValue([liveTask()]);
      const rect = mockRunGeometry({ "task-live": 900 });
      try {
        renderIssueDetailWithHighlight("comment-1");
        await waitFor(() => expect(hasHighlightedComment(
          document.getElementById("comment-comment-1"),
        )).toBe(true));
        await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 120)); });
        const scroller = document.querySelector<HTMLElement>("[data-tab-scroll-root]")!;
        expect(scroller.scrollTop).not.toBe(884);
      } finally {
        rect.mockRestore();
      }
    });

    it("yields when the reader scrolls before the opening jump lands", async () => {
      let finishTasks!: (tasks: AgentTask[]) => void;
      mockApiObj.listTimeline.mockResolvedValue(mockTimeline);
      mockApiObj.listTasksByIssue.mockReturnValue(new Promise<AgentTask[]>((resolve) => { finishTasks = resolve; }));
      const rect = mockRunGeometry({ "task-live": 900 });
      try {
        const { container } = renderIssueDetail();
        await screen.findByText("Started working on this");
        const scroller = container.querySelector<HTMLElement>("[data-tab-scroll-root]")!;
        fireEvent.wheel(scroller);
        await act(async () => { finishTasks([liveTask()]); });
        await waitFor(() => expect(container.querySelector('[data-run-slot-id="task-live"]')).not.toBeNull());
        await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 120)); });
        expect(scroller.scrollTop).not.toBe(884);
      } finally {
        rect.mockRestore();
      }
    });

    it("falls back to the end of the timeline when the live run row is not rendered", async () => {
      mockApiObj.listTimeline.mockResolvedValue([mockTimeline[0]]);
      // The run answers a comment this timeline does not carry, so it has no
      // row to land on.
      mockApiObj.listTasksByIssue.mockResolvedValue([liveTask({ delivered_comment_ids: ["missing-comment"] })]);
      const rect = mockRunGeometry({ "task-live": 900 });
      const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this.hasAttribute("data-tab-scroll-root") ? 200 : 0;
      });
      const scrollHeight = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this.hasAttribute("data-tab-scroll-root") ? 1000 : 0;
      });
      const scrollTopDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop");
      const tops = new WeakMap<Element, number>();
      Object.defineProperty(HTMLElement.prototype, "scrollTop", {
        configurable: true,
        get(this: Element) { return tops.get(this) ?? 0; },
        set(this: Element, value: number) { tops.set(this, value); },
      });
      try {
        const { container } = renderIssueDetail();
        await waitFor(() => expect(container.querySelector("[data-tab-scroll-root]")).not.toBeNull());
        const scroller = container.querySelector<HTMLElement>("[data-tab-scroll-root]")!;
        await waitFor(() => expect(scroller.scrollTop).toBe(800));
      } finally {
        if (scrollTopDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollTop", scrollTopDescriptor);
        rect.mockRestore();
        height.mockRestore();
        scrollHeight.mockRestore();
      }
    });
  });

  it("shows a floating processing hint while an agent run is active and clears it when done", async () => {
    const runningTask: AgentTask = {
      id: "run-wait", agent_id: "agent-1", runtime_id: "rt-1", issue_id: "issue-1", kind: "direct",
      status: "running", priority: 0,
      created_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:01Z",
      started_at: "2026-01-17T00:00:02Z", completed_at: null, result: null, error: null,
      delivered_comment_ids: [],
    };
    mockApiObj.listTimeline.mockResolvedValue([mockTimeline[0]]);
    mockApiObj.listTasksByIssue.mockResolvedValue([runningTask]);

    const { container, queryClient } = renderIssueDetail();
    await waitFor(() =>
      expect(container.querySelector('[data-issue-waiting-float="processing"]')).not.toBeNull(),
    );
    expect(screen.getByText("Agent is working, please wait")).toBeInTheDocument();
    // Docked directly above the comment composer rather than floating over the canvas.
    expect(
      container.querySelector('[data-comment-composer] [data-issue-waiting-float="processing"]'),
    ).not.toBeNull();
    // Existing comments stay rendered and readable behind the floating hint.
    expect(container.querySelector("#comment-comment-1")).not.toBeNull();

    act(() => {
      queryClient.setQueryData(issueKeys.tasks("issue-1"), [
        { ...runningTask, status: "completed", completed_at: "2026-01-17T00:05:00Z" },
      ]);
    });
    await waitFor(() => expect(container.querySelector("[data-issue-waiting-float]")).toBeNull());
  });

  it("turns the waiting hint into a failure reason with retry when the run fails", async () => {
    const runningTask: AgentTask = {
      id: "run-fail", agent_id: "agent-1", runtime_id: "rt-1", issue_id: "issue-1", kind: "direct",
      status: "running", priority: 0,
      created_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:01Z",
      started_at: "2026-01-17T00:00:02Z", completed_at: null, result: null, error: null,
      delivered_comment_ids: [],
    };
    mockApiObj.listTimeline.mockResolvedValue([]);
    mockApiObj.listTasksByIssue.mockResolvedValue([runningTask]);

    const { container, queryClient } = renderIssueDetail();
    await waitFor(() =>
      expect(container.querySelector('[data-issue-waiting-float="processing"]')).not.toBeNull(),
    );

    act(() => {
      queryClient.setQueryData(issueKeys.tasks("issue-1"), [
        { ...runningTask, status: "failed", completed_at: "2026-01-17T00:01:00Z", error: "policy blocked the run" },
      ]);
    });
    await waitFor(() =>
      expect(container.querySelector('[data-issue-waiting-float="failed"]')).not.toBeNull(),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("policy blocked the run");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(mockApiObj.rerunIssue).toHaveBeenCalledWith("issue-1", "run-fail"));
  });

  it("drops the failure hint once a retry's new run finishes", async () => {
    const runningTask: AgentTask = {
      id: "run-fail", agent_id: "agent-1", runtime_id: "rt-1", issue_id: "issue-1", kind: "direct",
      status: "running", priority: 0,
      created_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:01Z",
      started_at: "2026-01-17T00:00:02Z", completed_at: null, result: null, error: null,
      delivered_comment_ids: [],
    };
    const failedTask: AgentTask = {
      ...runningTask, status: "failed", completed_at: "2026-01-17T00:01:00Z", error: "policy blocked the run",
    };
    const rerun: AgentTask = {
      ...runningTask, id: "run-retry", created_at: "2026-01-17T00:02:00Z",
      dispatched_at: "2026-01-17T00:02:01Z", started_at: "2026-01-17T00:02:02Z",
    };
    mockApiObj.listTimeline.mockResolvedValue([]);
    mockApiObj.listTasksByIssue.mockResolvedValue([runningTask]);

    const { container, queryClient } = renderIssueDetail();
    await waitFor(() =>
      expect(container.querySelector('[data-issue-waiting-float="processing"]')).not.toBeNull(),
    );
    act(() => {
      queryClient.setQueryData(issueKeys.tasks("issue-1"), [failedTask]);
    });
    await waitFor(() =>
      expect(container.querySelector('[data-issue-waiting-float="failed"]')).not.toBeNull(),
    );

    // The retry creates a new run; the tasks refetch after it returns that run.
    mockApiObj.listTasksByIssue.mockResolvedValue([failedTask, rerun]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(container.querySelector('[data-issue-waiting-float="processing"]')).not.toBeNull(),
    );

    act(() => {
      queryClient.setQueryData(issueKeys.tasks("issue-1"), [
        failedTask,
        { ...rerun, status: "completed", completed_at: "2026-01-17T00:03:00Z" },
      ]);
    });
    await waitFor(() => expect(container.querySelector("[data-issue-waiting-float]")).toBeNull());
  });

  it("does not offer a retry for a run a member cancelled", async () => {
    const runningTask: AgentTask = {
      id: "run-stop", agent_id: "agent-1", runtime_id: "rt-1", issue_id: "issue-1", kind: "direct",
      status: "running", priority: 0,
      created_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:01Z",
      started_at: "2026-01-17T00:00:02Z", completed_at: null, result: null, error: null,
      delivered_comment_ids: [],
    };
    mockApiObj.listTimeline.mockResolvedValue([]);
    mockApiObj.listTasksByIssue.mockResolvedValue([runningTask]);

    const { container, queryClient } = renderIssueDetail();
    await waitFor(() =>
      expect(container.querySelector('[data-issue-waiting-float="processing"]')).not.toBeNull(),
    );
    act(() => {
      queryClient.setQueryData(issueKeys.tasks("issue-1"), [
        {
          ...runningTask, status: "cancelled", completed_at: "2026-01-17T00:01:00Z",
          cancelled_by: { type: "member", id: "user-1" },
        },
      ]);
    });
    await waitFor(() => expect(container.querySelector("[data-issue-waiting-float]")).toBeNull());
  });

  it.each<[string, Partial<AgentTask>]>([
    ["a wakeup run withdrawn before it started", { wakeup_id: "wakeup-1", error: "Wakeup disabled or updated" }],
    ["a run an agent cancelled", { cancelled_by: { type: "agent", id: "agent-2" }, error: "stopped" }],
  ])("shows no failure hint for %s", async (_name, cancellation) => {
    const queuedTask: AgentTask = {
      id: "run-withdrawn", agent_id: "agent-1", runtime_id: "rt-1", issue_id: "issue-1", kind: "direct",
      status: "queued", priority: 0,
      created_at: "2026-01-17T00:00:00Z", dispatched_at: null,
      started_at: null, completed_at: null, result: null, error: null,
      delivered_comment_ids: [],
    };
    mockApiObj.listTimeline.mockResolvedValue([]);
    mockApiObj.listTasksByIssue.mockResolvedValue([queuedTask]);

    const { container, queryClient } = renderIssueDetail();
    await waitFor(() =>
      expect(container.querySelector('[data-issue-waiting-float="processing"]')).not.toBeNull(),
    );
    act(() => {
      queryClient.setQueryData(issueKeys.tasks("issue-1"), [
        { ...queuedTask, status: "cancelled", completed_at: "2026-01-17T00:01:00Z", ...cancellation },
      ]);
    });
    await waitFor(() =>
      expect(container.querySelector('[data-issue-waiting-float="processing"]')).toBeNull(),
    );
    expect(container.querySelector("[data-issue-waiting-float]")).toBeNull();
  });

  describe("unread landing (VTX-242)", () => {
    const unreadMark = (overrides: Partial<IssueUnread> = {}): IssueUnread => ({
      issue_id: "issue-1",
      outcome: "completed",
      agent_id: "agent-1",
      task_id: "task-unread",
      comment_id: "unread-last",
      created_at: "2026-01-17T00:05:00Z",
      ...overrides,
    });
    const agentComment = (id: string, overrides: Partial<TimelineEntry> = {}): TimelineEntry => ({
      ...mockTimeline[1]!,
      id,
      source_task_id: "task-unread",
      parent_id: "root-read",
      content: `Unread ${id}`,
      created_at: "2026-01-17T00:00:00Z",
      ...overrides,
    });

    it("lands on the first unread comment, keeps it highlighted and shows the divider", async () => {
      mockApiObj.listTimeline.mockResolvedValue([
        { ...mockTimeline[0]!, id: "root-read", content: "Member question" },
        agentComment("unread-first", { created_at: "2026-01-17T00:00:00Z", content: "First unread output" }),
        agentComment("unread-last", { created_at: "2026-01-17T00:01:00Z", content: "Last unread output" }),
        agentComment("other-agent", { source_task_id: "task-other", created_at: "2026-01-17T00:02:00Z", content: "Other agent output" }),
      ]);
      mockApiObj.listTasksByIssue.mockResolvedValue([]);
      renderIssueDetailWithUnread(unreadMark());

      await waitFor(() => expect(document.querySelector("[data-unread-divider-label]")).not.toBeNull());
      expect(document.querySelector("[data-unread-divider-label]")).toHaveTextContent("2 unread updates below");
      expect(document.querySelector("[data-unread-badge]")).toHaveTextContent("Unread");
      expect(document.querySelector("[data-unread-countdown]")).toHaveTextContent(/Unread · clears in (60|59)s/);

      // Only the run's two comments carry the unread highlight; the earlier
      // member comment and another run's comment stay normal.
      await waitFor(() => {
        expect(document.querySelectorAll("[data-unread-highlight]")).toHaveLength(2);
      });
      const first = document.getElementById("comment-unread-first")!;
      const last = document.getElementById("comment-unread-last")!;
      expect(first).toHaveAttribute("data-unread-highlight");
      expect(last).toHaveAttribute("data-unread-highlight");
      expect(first).toHaveTextContent("First unread output");
      // The divider sits inside the first unread comment's anchor, before it.
      expect(first.querySelector("[data-unread-divider]")).not.toBeNull();
      expect(document.getElementById("comment-other-agent")).not.toHaveAttribute("data-unread-highlight");
      expect(document.getElementById("comment-root-read")).not.toHaveAttribute("data-unread-highlight");
      expect(first.className).toContain("border-l-brand");
      expect(scrollIntoViewIndexSpy).toHaveBeenCalled();
    });

    it("highlights a top-level unread comment block with its divider above it", async () => {
      mockApiObj.listTimeline.mockResolvedValue([
        { ...mockTimeline[0]!, id: "root-read", content: "Member question" },
        agentComment("unread-root", { parent_id: null, content: "Top-level unread result" }),
      ]);
      mockApiObj.listTasksByIssue.mockResolvedValue([]);
      renderIssueDetailWithUnread(unreadMark({ comment_id: "unread-root" }));

      await waitFor(() => expect(document.querySelector("[data-unread-badge]")).not.toBeNull());
      const anchor = document.getElementById("comment-unread-root")!;
      expect(anchor.querySelector("[data-unread-divider]")).not.toBeNull();
      expect(anchor.querySelector("[data-mc='comment']")?.className).toContain("border-l-brand");
    });

    it("clears the highlight and countdown early from Mark as read", async () => {
      mockApiObj.listTimeline.mockResolvedValue([
        { ...mockTimeline[0]!, id: "root-read", content: "Member question" },
        agentComment("unread-first", { content: "First unread output" }),
      ]);
      mockApiObj.listTasksByIssue.mockResolvedValue([]);
      renderIssueDetailWithUnread(unreadMark({ comment_id: "unread-first" }));

      await waitFor(() => expect(document.querySelector("[data-unread-countdown]")).not.toBeNull());
      const markRead = document.querySelector<HTMLButtonElement>("[data-unread-mark-read]")!;
      fireEvent.click(markRead);

      await waitFor(() => {
        expect(document.querySelector("[data-unread-countdown]")).toBeNull();
        expect(document.querySelector("[data-unread-divider]")).toBeNull();
        expect(document.querySelector("[data-unread-highlight]")).toBeNull();
      });
    });

    it("opens a manual unread mark from the top with no highlight or countdown", async () => {
      mockApiObj.listTimeline.mockResolvedValue([
        { ...mockTimeline[0]!, id: "root-read", content: "Member question" },
      ]);
      mockApiObj.listTasksByIssue.mockResolvedValue([]);
      renderIssueDetailWithUnread(unreadMark({ outcome: "manual", agent_id: null, task_id: null, comment_id: null }));

      await screen.findByText("Member question");
      await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 80)); });
      expect(document.querySelector("[data-unread-divider]")).toBeNull();
      expect(document.querySelector("[data-unread-countdown]")).toBeNull();
      expect(document.querySelector("[data-unread-badge]")).toBeNull();
      expect(scrollIntoViewIndexSpy).not.toHaveBeenCalled();
    });

    describe("with a place the reader asked for", () => {
      // Rows: older (0), root-read with the unread run's replies (1), newer (2).
      const timeline = () => [
        { ...mockTimeline[0]!, id: "older", content: "Older comment", created_at: "2026-01-15T00:00:00Z" },
        { ...mockTimeline[0]!, id: "root-read", content: "Member question", created_at: "2026-01-16T00:00:00Z" },
        agentComment("unread-first", { content: "First unread output" }),
        agentComment("unread-last", { created_at: "2026-01-17T00:01:00Z", content: "Last unread output" }),
        { ...mockTimeline[0]!, id: "newer", content: "Newer comment", created_at: "2026-01-18T00:00:00Z" },
      ];
      const landedRows = () => [...new Set(scrollIntoViewIndexSpy.mock.calls.map(([location]) => location.index))];
      const flashed = (id: string) => hasHighlightedComment(document.getElementById(`comment-${id}`));
      const settle = () => act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 150)); });

      beforeEach(() => {
        mockApiObj.listTimeline.mockResolvedValue(timeline());
        mockApiObj.listTasksByIssue.mockResolvedValue([]);
      });

      it("lands on a linked comment and still marks the unread run", async () => {
        const view = renderIssueDetailWithUnread(unreadMark(), { highlightCommentId: "older" });
        await waitFor(() => expect(flashed("older")).toBe(true));
        await settle();
        expect(landedRows()).toEqual([0]);
        expect(document.querySelectorAll("[data-unread-highlight]")).toHaveLength(2);
        expect(document.getElementById("comment-unread-first")!.querySelector("[data-unread-divider]")).not.toBeNull();

        // Clearing the link does not send the reader to the unread run.
        view.update({});
        await settle();
        expect(landedRows()).toEqual([0]);
      });

      it("opens at the unread start when the link only names the run's last result", async () => {
        const view = renderIssueDetailWithUnread(unreadMark(), { highlightCommentId: "unread-last", highlightRequestToken: 0 });
        await waitFor(() => expect(document.querySelector("[data-unread-divider]")).not.toBeNull());
        await settle();
        expect(landedRows()).toEqual([1]);
        expect(flashed("unread-last")).toBe(false);

        // Clicking the open notification again replays it.
        scrollIntoViewIndexSpy.mockClear();
        view.update({ highlightCommentId: "unread-last", highlightRequestToken: 1 });
        await waitFor(() => expect(landedRows()).toEqual([1]));
      });

      it("opens at the unread start when the linked comment is gone", async () => {
        renderIssueDetailWithUnread(unreadMark(), { highlightCommentId: "deleted-comment" });
        await waitFor(() => expect(document.querySelector("[data-unread-divider]")).not.toBeNull());
        expect(landedRows()).toEqual([1]);
      });

      it("follows a link that changes on the open page after the unread landing", async () => {
        const view = renderIssueDetailWithUnread(unreadMark());
        await waitFor(() => expect(document.querySelector("[data-unread-divider]")).not.toBeNull());
        await settle();
        scrollIntoViewIndexSpy.mockClear();

        view.update({ highlightCommentId: "newer" });
        await waitFor(() => expect(flashed("newer")).toBe(true));
        await settle();
        expect(landedRows()).toEqual([2]);
      });

      it("locates a deliverable's comment after the unread landing", async () => {
        const image: Attachment = { id: "chart", workspace_id: "ws-1", issue_id: "issue-1", comment_id: "newer",
          chat_session_id: null, chat_message_id: null, uploader_type: "agent", uploader_id: "agent-1",
          filename: "chart.png", content_type: "image/png", size_bytes: 100,
          url: "/chart.png", download_url: "/chart.png", markdown_url: "/chart.png", created_at: "2026-01-18T00:00:00Z" };
        mockApiObj.listTimeline.mockResolvedValue(timeline().map((entry) =>
          entry.id === "newer" ? { ...entry, attachments: [image] } : entry));
        renderIssueDetailWithUnread(unreadMark());
        await waitFor(() => expect(document.querySelector("[data-unread-divider]")).not.toBeNull());
        await settle();
        scrollIntoViewIndexSpy.mockClear();

        fireEvent.click(await screen.findByLabelText("View 1 deliverable"));
        const overview = await screen.findByRole("dialog", { name: /deliverables$/ });
        fireEvent.click(within(overview).getByRole("button", { name: "Show in comments" }));
        await waitFor(() => expect(flashed("newer")).toBe(true));
        await settle();
        expect(landedRows()).toEqual([2]);
      });
    });

    describe("60 seconds after the issue is on screen", () => {
      const minutePasses = () => act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      const quietRun: AgentTask = {
        id: "task-unread", agent_id: "agent-1", runtime_id: "rt-1", issue_id: "issue-1", kind: "direct",
        status: "completed", priority: 0,
        dispatched_at: "2026-01-17T00:00:00Z", started_at: "2026-01-17T00:00:00Z",
        completed_at: "2026-01-17T00:01:00Z", result: null, error: null,
        created_at: "2026-01-17T00:00:00Z", delivered_comment_ids: [],
      };
      const activity = {
        type: "activity", id: "a1", actor_type: "member", actor_id: "user-1",
        action: "status_changed", details: { from: "todo", to: "in_progress" },
        created_at: "2026-01-16T00:00:00Z",
      } as TimelineEntry;

      beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
      });
      afterEach(() => {
        vi.mocked(document.hasFocus).mockRestore();
        vi.useRealTimers();
      });

      it("clears the divider of a run that left no comment and has no countdown", async () => {
        mockApiObj.listTimeline.mockResolvedValue([activity]);
        mockApiObj.listTasksByIssue.mockResolvedValue([quietRun]);
        renderIssueDetailWithUnread(unreadMark({ comment_id: null }));
        await waitFor(() => expect(document.querySelector("[data-unread-divider]")).not.toBeNull());
        expect(document.querySelector("[data-unread-countdown]")).toBeNull();

        await minutePasses();
        expect(document.querySelector("[data-unread-divider]")).toBeNull();
      });

      it("ends the highlight while its comment is folded away", async () => {
        mockApiObj.listTimeline.mockResolvedValue([
          { ...mockTimeline[0]!, id: "root-read", content: "Member question" },
          agentComment("unread-first"),
        ]);
        mockApiObj.listTasksByIssue.mockResolvedValue([]);
        renderIssueDetailWithUnread(unreadMark());
        await waitFor(() => expect(document.querySelector("[data-unread-countdown]")).not.toBeNull());
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        act(() => useCommentCollapseStore.getState().toggle("issue-1", "root-read"));
        await waitFor(() => expect(document.querySelector("[data-unread-countdown]")).toBeNull());

        await minutePasses();
        act(() => useCommentCollapseStore.getState().toggle("issue-1", "root-read"));
        await waitFor(() => expect(document.getElementById("comment-unread-first")).not.toBeNull());
        expect(document.querySelector("[data-unread-highlight]")).toBeNull();
      });

      it("keeps the highlight for a reader who has not reached the tab yet", async () => {
        vi.mocked(document.hasFocus).mockReturnValue(false);
        mockApiObj.listTimeline.mockResolvedValue([activity]);
        mockApiObj.listTasksByIssue.mockResolvedValue([quietRun]);
        renderIssueDetailWithUnread(unreadMark({ comment_id: null }));
        await waitFor(() => expect(document.querySelector("[data-unread-divider]")).not.toBeNull());
        await minutePasses();
        expect(document.querySelector("[data-unread-divider]")).not.toBeNull();

        vi.mocked(document.hasFocus).mockReturnValue(true);
        act(() => { window.dispatchEvent(new Event("focus")); });
        await minutePasses();
        expect(document.querySelector("[data-unread-divider]")).toBeNull();
      });
    });

    it("shows no unread highlight when the issue is read", async () => {
      mockApiObj.listTimeline.mockResolvedValue(mockTimeline);
      renderIssueDetailWithUnread(null);

      await screen.findByText("Started working on this");
      await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 80)); });
      expect(document.querySelector("[data-unread-divider]")).toBeNull();
      expect(document.querySelector("[data-unread-countdown]")).toBeNull();
    });
  });

  describe("wakeup beam", () => {
    const wakeupTaskId = "7d5b3e2d-8a0c-4f3b-8d2e-23456789abcd";

    function dockedWakeupRun(): { task: AgentTask; agentReply: TimelineEntry } {
      const task: AgentTask = {
        id: wakeupTaskId, agent_id: "agent-1", runtime_id: "runtime-1", issue_id: "issue-1",
        status: "completed", priority: 0, created_at: "2026-01-17T00:00:00Z",
        started_at: "2026-01-17T00:00:00Z", dispatched_at: "2026-01-17T00:00:00Z",
        completed_at: "2026-01-17T00:01:00Z", result: null, error: null,
        trigger_comment_id: "comment-1", delivered_comment_ids: [],
        wakeup_id: "wakeup-1",
      };
      const root = mockTimeline[0]!;
      const agentReply: TimelineEntry = {
        ...mockTimeline[1]!, id: "agent-reply", parent_id: root.id, source_task_id: wakeupTaskId,
      };
      return { task, agentReply };
    }

    it("lights the docked reply composer after a new wakeup run", async () => {
      const { task, agentReply } = dockedWakeupRun();
      mockApiObj.listTimeline.mockResolvedValue([mockTimeline[0]!, agentReply]);
      mockApiObj.listTasksByIssue.mockResolvedValue([task]);
      // The page was opened before any wakeup fired: the baseline is empty.
      useWakeupBeamStore.setState({ acked: { "issue:issue-1": { fireId: "", at: 1 } } });

      const { container } = renderIssueDetail();

      await screen.findByText(agentReply.content!);
      await waitFor(() => expect(container.querySelector("[data-agent-reply-composer]")).not.toBeNull());
      await waitFor(() => expect(container.querySelector(".border-beam-ring")).not.toBeNull());
      expect(container.querySelector(".border-beam-ring")?.getAttribute("data-variant")).toBe("brand");
      expect(screen.getByRole("button", { name: "Dismiss wakeup highlight" })).toBeInTheDocument();
    });

    it("keeps the docked reply composer dark when the wakeup run was already seen", async () => {
      const { task, agentReply } = dockedWakeupRun();
      mockApiObj.listTimeline.mockResolvedValue([mockTimeline[0]!, agentReply]);
      mockApiObj.listTasksByIssue.mockResolvedValue([task]);
      useWakeupBeamStore.setState({ acked: { "issue:issue-1": { fireId: wakeupTaskId, at: 1 } } });

      const { container } = renderIssueDetail();

      await screen.findByText(agentReply.content!);
      await waitFor(() => expect(container.querySelector("[data-agent-reply-composer]")).not.toBeNull());
      expect(container.querySelector(".border-beam-ring")).toBeNull();
    });

    it("stays dark on first visit when tasks load asynchronously with a historical wakeup", async () => {
      const { task, agentReply } = dockedWakeupRun();
      mockApiObj.listTimeline.mockResolvedValue([mockTimeline[0]!, agentReply]);
      mockApiObj.listTasksByIssue.mockResolvedValue([task]);

      const { container } = renderIssueDetail();

      await screen.findByText(agentReply.content!);
      await waitFor(() => expect(container.querySelector("[data-agent-reply-composer]")).not.toBeNull());
      // The pre-load null fire id must not become an empty baseline: once the
      // tasks arrive, the historical wakeup run is adopted as the baseline.
      await waitFor(() =>
        expect(useWakeupBeamStore.getState().acked["issue:issue-1"]?.fireId).toBe(wakeupTaskId),
      );
      expect(container.querySelector(".border-beam-ring")).toBeNull();
    });

    it("lights up when a wakeup fires after the tasks first load with none", async () => {
      const { task, agentReply } = dockedWakeupRun();
      mockApiObj.listTimeline.mockResolvedValue([mockTimeline[0]!, agentReply]);
      // First load: a normal comment-triggered run, no wakeup yet.
      mockApiObj.listTasksByIssue.mockResolvedValue([{ ...task, wakeup_id: undefined }]);

      const { container, queryClient } = renderIssueDetail();

      await screen.findByText(agentReply.content!);
      await waitFor(() => expect(container.querySelector("[data-agent-reply-composer]")).not.toBeNull());
      await waitFor(() =>
        expect(useWakeupBeamStore.getState().acked["issue:issue-1"]?.fireId).toBe(""),
      );
      expect(container.querySelector(".border-beam-ring")).toBeNull();

      mockApiObj.listTasksByIssue.mockResolvedValue([task]);
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: issueKeys.tasks("issue-1") });
      });

      await waitFor(() => expect(container.querySelector(".border-beam-ring")).not.toBeNull());
      expect(container.querySelector(".border-beam-ring")?.getAttribute("data-variant")).toBe("brand");
    });

    it("lights the bottom reply composer on focus without a wakeup", async () => {
      const { container } = renderIssueDetail();

      await waitFor(() => expect(container.querySelector("[data-comment-composer] [data-mc='comment-composer']")).not.toBeNull());
      expect(container.querySelector(".border-beam-ring")).toBeNull();
      const composer = container.querySelector("[data-comment-composer] [data-mc='comment-composer']")!;
      fireEvent.pointerDown(composer);

      await waitFor(() => expect(container.querySelector(".border-beam-ring")).not.toBeNull());
      expect(container.querySelector(".border-beam-ring")?.getAttribute("data-variant")).toBe("brand");
      expect(screen.queryByRole("button", { name: "Dismiss wakeup highlight" })).toBeNull();
    });

    it("renders no sidebar comment composer next to the docked composer", async () => {
      const { task, agentReply } = dockedWakeupRun();
      mockApiObj.listTimeline.mockResolvedValue([mockTimeline[0]!, agentReply]);
      mockApiObj.listTasksByIssue.mockResolvedValue([task]);
      useWakeupBeamStore.setState({ acked: { "issue:issue-1": { fireId: wakeupTaskId, at: 1 } } });

      const { container } = renderIssueDetail();

      await screen.findByText(agentReply.content!);
      await waitFor(() => expect(container.querySelector("[data-agent-reply-composer]")).not.toBeNull());
      expect(container.querySelector("[data-sidebar-comment-composer]")).toBeNull();
      expect(container.querySelectorAll("[data-mc='comment-composer']")).toHaveLength(1);
    });

    it("ignores platform system-rule runs for the wakeup beam", async () => {
      const { task, agentReply } = dockedWakeupRun();
      mockApiObj.listTimeline.mockResolvedValue([mockTimeline[0]!, agentReply]);
      mockApiObj.listTasksByIssue.mockResolvedValue([{ ...task, wakeup_system_rule: "child_done" }]);
      useWakeupBeamStore.setState({ acked: { "issue:issue-1": { fireId: "", at: 1 } } });

      const { container } = renderIssueDetail();

      await screen.findByText(agentReply.content!);
      await waitFor(() => expect(container.querySelector("[data-agent-reply-composer]")).not.toBeNull());
      expect(container.querySelector(".border-beam-ring")).toBeNull();
    });
  });
});
