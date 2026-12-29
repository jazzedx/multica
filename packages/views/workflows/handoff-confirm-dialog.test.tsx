// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@multica/core/api/errors";
import { issueKeys } from "@multica/core/issues/queries";
import { projectListOptions } from "@multica/core/projects/queries";
import { agentListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { issueWorkflowKeys } from "@multica/core/issue-workflows";
import { buildIssueStatusCatalog } from "@multica/core/issue-statuses";
import type { WorkflowHandoffPreview } from "@multica/core/types";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider } from "../navigation";
import { WorkflowHandoffConfirmDialog } from "./handoff-confirm-dialog";

const previewWorkflowHandoff = vi.fn<(issueId: string, status: string) => Promise<WorkflowHandoffPreview>>();

vi.mock("@multica/core/api", () => ({
  api: { previewWorkflowHandoff: (issueId: string, status: string) => previewWorkflowHandoff(issueId, status) },
}));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ agentDetail: (id: string) => `/acme/agents/${id}` }) }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () =>
    buildIssueStatusCatalog([
      { id: "a", workspace_id: "ws-1", key: "implement", name: "Implement", description: "", category: "started", color: "#3b82f6", is_system: false, position: 1, archived_at: null, created_at: "", updated_at: "" },
      { id: "b", workspace_id: "ws-1", key: "code_review", name: "Code review", description: "", category: "started", color: "#a855f7", is_system: false, position: 2, archived_at: null, created_at: "", updated_at: "" },
    ]),
}));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: (_type: string, id: string) => ({ forge: "Forge", sentinel: "Sentinel" })[id] ?? "?" }),
}));
vi.mock("../common/actor-avatar", () => ({
  ActorAvatar: ({ actorId }: { actorId: string }) => <span data-testid={`avatar-${actorId}`} />,
}));

const handoff: WorkflowHandoffPreview = {
  handoff: true,
  workflow_name: "Delivery",
  from_status: "implement",
  to_status: "code_review",
  handler_type: "agent",
  handler_id: "sentinel",
  previous_assignee_type: "agent",
  previous_assignee_id: "forge",
  previous_runs: [{ task_id: "t1", agent_id: "forge", status: "running", started_at: new Date(Date.now() - 6 * 60_000).toISOString() }],
  brief: "This project's workflow — Delivery\nReview the PR.",
};

function renderDialog(cached?: WorkflowHandoffPreview) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (cached) qc.setQueryData(issueWorkflowKeys.handoffPreview("ws-1", "issue-1", "code_review"), cached);
  renderWithI18n(
    <QueryClientProvider client={qc}>
      <WorkflowHandoffConfirmDialog
        issue={{ id: "issue-1", identifier: "MUL-8121" }}
        toStatus="code_review"
        onCancel={onCancel}
        onConfirm={onConfirm}
      />
    </QueryClientProvider>,
  );
  return { onConfirm, onCancel };
}

afterEach(() => {
  cleanup();
  previewWorkflowHandoff.mockReset();
});

describe("WorkflowHandoffConfirmDialog (MUL-7420)", () => {
  it("names the handoff, warns about the running agent and stops it by default", async () => {
    previewWorkflowHandoff.mockResolvedValue(handoff);
    const { onConfirm } = renderDialog();

    expect(await screen.findByText(/Move MUL-8121 to “Code review”\?/)).toBeTruthy();
    expect(await screen.findByText(/who starts working right away/)).toBeTruthy();
    expect(screen.getByTestId("avatar-forge")).toBeTruthy();
    expect(screen.getByTestId("avatar-sentinel")).toBeTruthy();
    expect(screen.getByText(/Forge is still running \(for \d+ minutes\)/)).toBeTruthy();
    expect(screen.queryByText(/Review the PR\./)).toBeNull();
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByText(/Review the PR\./)).toBeTruthy();
    expect(previewWorkflowHandoff).toHaveBeenCalledWith("issue-1", "code_review");

    fireEvent.click(screen.getByRole("button", { name: "Move to Code review" }));
    expect(onConfirm).toHaveBeenCalledWith({ stopPreviousRuns: true, handoff: true });
  });

  it("keeps the previous run when the stop box is cleared", async () => {
    previewWorkflowHandoff.mockResolvedValue(handoff);
    const { onConfirm } = renderDialog();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Move to Code review" }));
    expect(onConfirm).toHaveBeenCalledWith({ stopPreviousRuns: false, handoff: true });
  });

  it.each(["queued", "deferred"])("words a %s run as waiting and cancels it", async (status) => {
    previewWorkflowHandoff.mockResolvedValue({
      ...handoff,
      previous_runs: [{ task_id: "t1", agent_id: "forge", status, started_at: new Date().toISOString() }],
    });
    const { onConfirm } = renderDialog();

    expect(await screen.findByText(/Forge’s run is still queued/)).toBeTruthy();
    expect(screen.queryByText(/still running/)).toBeNull();
    expect(screen.getByText(/Cancel Forge’s queued run/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Move to Code review" }));
    expect(onConfirm).toHaveBeenCalledWith({ stopPreviousRuns: true, handoff: true });
  });

  it.each([
    ["workflow_agent_forbidden", 403, "access to the shared agent"],
    ["workflow_agent_setup", 409, "one active personal copy"],
    ["workflow_agent_offline", 409, "Reconnect the computer"],
    ["workflow_squad_forbidden", 403, "permission to start this squad"],
    ["workflow_squad_setup", 409, "one active personal copy"],
    ["workflow_squad_offline", 409, "Reconnect the computer"],
  ] as const)("blocks confirmation and explains %s", async (code, status, hint) => {
    previewWorkflowHandoff.mockRejectedValue(new ApiError("Rejected", status, "", { code }));
    const { onConfirm } = renderDialog();
    expect((await screen.findByRole("alert")).textContent).toContain(hint);
    fireEvent.click(screen.getByRole("button", { name: "Move to Code review" }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByText(/who starts working right away/)).toBeNull();
  });

  it.each([
    ["workflow_agent_setup", { type: "agent", id: "source" }],
    ["workflow_agent_setup", { type: "project_lead" }],
    ["workflow_squad_setup", { type: "squad", id: "squad-1" }],
  ] as const)("names the shared agent behind %s for a %o step and links to it", async (code, handler) => {
    previewWorkflowHandoff.mockRejectedValue(new ApiError("Rejected", 409, "", { code }));
    const push = vi.fn();
    const navigation = { push, replace: vi.fn(), back: vi.fn(), pathname: "/", searchParams: new URLSearchParams(), hash: "", getShareableUrl: (path: string) => path };
    const onCancel = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    qc.setQueryData(issueKeys.detail("ws-1", "issue-1"), { id: "issue-1", project_id: "project-1" } as never);
    qc.setQueryData(projectListOptions("ws-1").queryKey, {
      projects: [{ id: "project-1", workflow_id: "wf", lead_type: "agent", lead_id: "source" }], total: 1,
    } as never);
    qc.setQueryData(issueWorkflowKeys.list("ws-1"), {
      workflows: [{ id: "wf", steps: [{ status_key: "code_review", handler, instructions: "" }] }],
    } as never);
    qc.setQueryData(agentListOptions("ws-1").queryKey, [{ id: "source", name: "Reviewer", share_definition: true }] as never);
    qc.setQueryData(squadListOptions("ws-1").queryKey, [{ id: "squad-1", name: "Review squad", leader_id: "source" }] as never);
    renderWithI18n(
      <NavigationProvider value={navigation}>
        <QueryClientProvider client={qc}>
          <WorkflowHandoffConfirmDialog
            issue={{ id: "issue-1", identifier: "MUL-8121" }}
            toStatus="code_review"
            onCancel={onCancel}
            onConfirm={vi.fn()}
          />
        </QueryClientProvider>
      </NavigationProvider>,
    );

    expect((await screen.findByRole("alert")).textContent).toContain("your personal copy of Reviewer");
    expect(screen.getByRole("button", { name: "Move to Code review" })).toBeDisabled();
    fireEvent.click(screen.getByRole("link", { name: "Open Reviewer" }));
    expect(onCancel).toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/acme/agents/source");
  });

  it("does not auto-submit a cached no-handoff answer while rechecking access", async () => {
    previewWorkflowHandoff.mockRejectedValue(new ApiError("Rejected", 403, "", { code: "workflow_squad_forbidden" }));
    const { onConfirm } = renderDialog({ ...handoff, handoff: false, handler_type: null, handler_id: null });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("applies without asking when the server finds no handoff", async () => {
    previewWorkflowHandoff.mockResolvedValue({ ...handoff, handoff: false, handler_type: null, handler_id: null });
    const { onConfirm } = renderDialog();
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({ stopPreviousRuns: false, handoff: false }));
    expect(screen.queryByText(/Move MUL-8121/)).toBeNull();
  });

  it("calls onNoHandoff instead of onConfirm when the server finds no handoff", async () => {
    previewWorkflowHandoff.mockResolvedValue({ ...handoff, handoff: false, handler_type: null, handler_id: null });
    const onConfirm = vi.fn();
    const onNoHandoff = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithI18n(
      <QueryClientProvider client={qc}>
        <WorkflowHandoffConfirmDialog
          issue={{ id: "issue-1", identifier: "MUL-8121" }}
          toStatus="code_review"
          onCancel={vi.fn()}
          onConfirm={onConfirm}
          onNoHandoff={onNoHandoff}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(onNoHandoff).toHaveBeenCalledTimes(1));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("offers 'Don't start yet' with independent stopPreviousRuns when allowSuppressRun is set", async () => {
    previewWorkflowHandoff.mockResolvedValue(handoff);
    const onConfirm = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithI18n(
      <QueryClientProvider client={qc}>
        <WorkflowHandoffConfirmDialog
          issue={{ id: "issue-1", identifier: "MUL-8121" }}
          toStatus="code_review"
          allowSuppressRun
          onCancel={vi.fn()}
          onConfirm={onConfirm}
        />
      </QueryClientProvider>,
    );

    const dontStart = await screen.findByRole("button", { name: "Don't start yet" });
    fireEvent.click(dontStart);
    expect(onConfirm).toHaveBeenCalledWith({ stopPreviousRuns: true, suppressRun: true, handoff: true });

    // Unchecking "Stop Forge" preserves stopPreviousRuns: false independently of suppressRun.
    onConfirm.mockClear();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(dontStart);
    expect(onConfirm).toHaveBeenCalledWith({ stopPreviousRuns: false, suppressRun: true, handoff: true });
  });

  it("hides 'Don't start yet' when the handoff targets a human member", async () => {
    previewWorkflowHandoff.mockResolvedValue({
      ...handoff,
      handler_type: "member",
      handler_id: "user-1",
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithI18n(
      <QueryClientProvider client={qc}>
        <WorkflowHandoffConfirmDialog
          issue={{ id: "issue-1", identifier: "MUL-8121" }}
          toStatus="code_review"
          allowSuppressRun
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/Move MUL-8121 to “Code review”\?/)).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Move to Code review" })).not.toBeDisabled(),
    );
    expect(screen.queryByRole("button", { name: "Don't start yet" })).toBeNull();
  });
});
