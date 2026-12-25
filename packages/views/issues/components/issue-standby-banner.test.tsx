// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Issue } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";

const mocks = vi.hoisted(() => ({
  updateMutate: vi.fn(),
  prepare: vi.fn(),
  toastError: vi.fn(),
  handoffDialogOpen: false,
  answerHandoff: (_answer: { stopPreviousRuns: boolean; handoff: boolean }) => {},
  copies: [] as unknown[] | Promise<never>,
  isParked: (status: string) => status === "backlog" || status === "icebox",
  activeTasks: [] as Array<{ id: string; issue_id: string; agent_id: string; status: string }>,
  agents: [
    { id: "agent-1", runtime_id: "rt-1", archived_at: null },
    { id: "agent-offline", runtime_id: "", archived_at: null },
    { id: "shared-ready", workspace_id: "ws-1", owner_id: "author", runtime_id: "rt-author", archived_at: null, share_definition: true, permission_mode: "public_to" },
    { id: "shared-unbound", workspace_id: "ws-1", owner_id: "author", runtime_id: "", archived_at: null, share_definition: true, permission_mode: "public_to" },
    { id: "my-copy", workspace_id: "ws-1", owner_id: "me", runtime_id: "rt-me", archived_at: null, definition_source_id: "shared-unbound", permission_mode: "private" },
    { id: "listed-copy", workspace_id: "ws-1", owner_id: "them", runtime_id: "rt-them", archived_at: null, definition_source_id: "shared-ready", permission_mode: "private" },
  ],
  squads: [
    { id: "squad-1", leader_id: "agent-1" },
    { id: "squad-no-copy", leader_id: "shared-ready" },
    { id: "squad-my-copy", leader_id: "shared-unbound" },
  ],
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: "me" } }),
}));
vi.mock("../../squads/use-squad-setup", () => ({
  useSquadSetup: () => ({ prepare: mocks.prepare, dialog: <div data-testid="squad-setup-dialog" /> }),
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({
    isParked: (status: string) => mocks.isParked(status),
    entryOf: (status: string) => (status === "icebox" ? { name: "Icebox" } : undefined),
    labelOf: (status: string) => (status === "icebox" ? "Icebox" : status),
    categoryOf: () => "unstarted",
    colorOf: () => null,
    iconOf: () => null,
  }),
}));
vi.mock("@multica/core/issue-workflows", () => ({
  useProjectWorkflow: () => null,
  stepHandsOff: () => false,
  workflowStep: () => undefined,
}));
vi.mock("@multica/core/issues/mutations", () => ({
  useUpdateIssue: () => ({ mutate: mocks.updateMutate, isPending: false }),
}));
vi.mock("@multica/core/agents", () => ({
  agentTaskSnapshotOptions: () => ({
    queryKey: ["agent-tasks"],
    queryFn: async () => mocks.activeTasks,
  }),
}));
vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: () => ({ queryKey: ["agents"], queryFn: async () => mocks.agents }),
  squadListOptions: () => ({ queryKey: ["squads"], queryFn: async () => mocks.squads }),
}));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: () => "Lambda" }),
}));
vi.mock("@multica/core/workspace/personal-copies", () => ({
  personalCopyListOptions: () => ({ queryKey: ["copies"], queryFn: async () => mocks.copies }),
}));
vi.mock("../../workflows/handoff-confirm-dialog", () => ({
  WorkflowHandoffConfirmDialog: ({ issue, onConfirm }: { issue: { id: string } | null; onConfirm: typeof mocks.answerHandoff }) => {
    mocks.handoffDialogOpen = issue !== null;
    mocks.answerHandoff = onConfirm;
    return issue !== null ? <div data-testid="handoff-confirm-dialog" /> : null;
  },
}));

import { IssueStandbyBanner } from "./issue-standby-banner";

afterEach(() => {
  cleanup();
  mocks.updateMutate.mockReset();
  mocks.prepare.mockReset();
  mocks.toastError.mockReset();
  mocks.handoffDialogOpen = false;
  mocks.activeTasks = [];
  mocks.copies = [];
});

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "issue-1",
    identifier: "MUL-1",
    title: "Test issue",
    status: "backlog",
    priority: "medium",
    assignee_type: "agent",
    assignee_id: "agent-1",
    blocked_count: 0,
    ...overrides,
  } as Issue;
}

function renderBanner(issue: Issue, guest = false) {
  return renderWithI18n(
    <QueryClientProvider client={new QueryClient()}>
      <IssueStandbyBanner issue={issue} guest={guest} />
    </QueryClientProvider>,
  );
}

describe("IssueStandbyBanner", () => {
  it("renders for a parked issue assigned to an agent and moves directly to todo on click", () => {
    renderBanner(makeIssue());
    expect(screen.getByTestId("issue-standby-banner")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Move to Todo & start" });
    fireEvent.click(button);
    expect(mocks.updateMutate).toHaveBeenCalledWith(
      { id: "issue-1", status: "todo" },
      expect.any(Object),
    );
  });

  it("renders for a custom parked status", () => {
    renderBanner(makeIssue({ status: "icebox" }));
    expect(screen.getByTestId("issue-standby-banner")).toHaveTextContent("Icebox");
  });

  it("stays hidden for non-parked, guest, member-assigned, or active-run issues", () => {
    const { rerender } = renderBanner(makeIssue({ status: "todo" }));
    expect(screen.queryByTestId("issue-standby-banner")).toBeNull();

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <IssueStandbyBanner issue={makeIssue()} guest />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("issue-standby-banner")).toBeNull();

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <IssueStandbyBanner issue={makeIssue({ assignee_type: "member", assignee_id: "u-1" })} />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("issue-standby-banner")).toBeNull();
  });

  it("adapts action copy to Move to Todo when blocked by open dependencies", () => {
    renderBanner(makeIssue({ blocked_count: 2 }));
    expect(screen.getByRole("button", { name: "Move to Todo" })).toBeInTheDocument();
  });

  it("opens workflow handoff confirmation instead of directly writing when a project workflow has not loaded yet", () => {
    renderBanner(makeIssue({ project_id: "proj-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Todo & start" }));
    expect(mocks.updateMutate).not.toHaveBeenCalled();
    expect(screen.getByTestId("handoff-confirm-dialog")).toBeInTheDocument();
  });

  const squadIssue = (id: string) => makeIssue({ assignee_type: "squad", assignee_id: id });

  it("judges a squad led by a shared agent by the viewer's copy, not the author's computer", async () => {
    renderBanner(squadIssue("squad-no-copy"));
    expect(await screen.findByText(/runtime unavailable/)).toBeInTheDocument();
    cleanup();

    renderBanner(squadIssue("squad-my-copy"));
    // The banner assumes nothing about the leader until both lists have loaded.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByText(/runtime unavailable/)).toBeNull();
    expect(screen.getByRole("button", { name: "Move to Todo & start" })).toBeInTheDocument();
  });

  it("sets up the viewer's copies before moving a squad's issue", async () => {
    let finish = (_ready: boolean) => {};
    mocks.prepare.mockImplementation(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    renderBanner(squadIssue("squad-1"));
    const button = screen.getByRole("button", { name: "Move to Todo & start" });
    fireEvent.click(button);
    expect(mocks.prepare).toHaveBeenCalledWith("squad-1", { allowRefused: true });
    expect(screen.getByTestId("squad-setup-dialog")).toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(mocks.updateMutate).not.toHaveBeenCalled();
    await act(async () => finish(true));
    expect(mocks.updateMutate).toHaveBeenCalledWith({ id: "issue-1", status: "todo" }, expect.any(Object));
    expect(button).toBeEnabled();
  });

  it("leaves the issue parked when setup is cancelled or refused", async () => {
    mocks.prepare.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("no access"));
    renderBanner(squadIssue("squad-1"));
    const button = screen.getByRole("button", { name: "Move to Todo & start" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(mocks.toastError).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("no access"));
    expect(mocks.updateMutate).not.toHaveBeenCalled();
  });

  it("moves a waiting squad issue without asking for setup", () => {
    renderBanner(makeIssue({ assignee_type: "squad", assignee_id: "squad-1", blocked_count: 1 }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Todo" }));
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.updateMutate).toHaveBeenCalledWith({ id: "issue-1", status: "todo" }, expect.any(Object));
  });

  it("still sets up the squad when the workflow turns out to hand off to nobody", async () => {
    mocks.prepare.mockResolvedValue(false);
    renderBanner(makeIssue({ project_id: "proj-1", assignee_type: "squad", assignee_id: "squad-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Todo & start" }));
    await act(async () => mocks.answerHandoff({ stopPreviousRuns: false, handoff: false }));
    expect(mocks.prepare).toHaveBeenCalledWith("squad-1", { allowRefused: true });
    expect(mocks.updateMutate).not.toHaveBeenCalled();
  });

  it("moves without setup when the workflow hands the issue off", async () => {
    renderBanner(makeIssue({ project_id: "proj-1", assignee_type: "squad", assignee_id: "squad-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Todo & start" }));
    await act(async () => mocks.answerHandoff({ stopPreviousRuns: true, handoff: true }));
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.updateMutate).toHaveBeenCalledWith(
      { id: "issue-1", status: "todo", stop_previous_assignee_runs: true },
      expect.any(Object),
    );
  });
  const colleaguesCopy = { id: "their-copy", name: "Lambda", owner_id: "them", definition_source_id: "shared-ready" };

  it("says that a colleague's personal copy is not the viewer's to start", async () => {
    mocks.copies = [colleaguesCopy];
    renderBanner(makeIssue({ assignee_id: "their-copy" }));
    expect(await screen.findByText(/a colleague's personal copy, so you can't start it/)).toBeInTheDocument();
    expect(screen.queryByText(/runtime unavailable/)).toBeNull();
    expect(screen.getByRole("button", { name: "Move to Todo" })).toBeInTheDocument();
  });

  it("says the same to an admin, whose agent list holds the copy", async () => {
    renderBanner(makeIssue({ assignee_id: "listed-copy" }));
    expect(await screen.findByText(/so you can't start it/)).toBeInTheDocument();
  });

  it("does not call an agent unavailable while the copies are loading", async () => {
    mocks.copies = new Promise<never>(() => {});
    renderBanner(makeIssue({ assignee_id: "their-copy" }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByText(/runtime unavailable/)).toBeNull();
  });

  it("keeps the ordinary wording for the viewer's own copy and for an unknown agent", async () => {
    renderBanner(makeIssue({ assignee_id: "my-copy" }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.getByRole("button", { name: "Move to Todo & start" })).toBeInTheDocument();
    cleanup();
    renderBanner(makeIssue({ assignee_id: "nobody-knows" }));
    expect(await screen.findByText(/runtime unavailable/)).toBeInTheDocument();
  });
});
