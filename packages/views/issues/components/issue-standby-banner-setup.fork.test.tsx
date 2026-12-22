// @vitest-environment jsdom
// The banner with the real squad setup hook; only the API is a stand-in.

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import type { Issue } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { IssueStandbyBanner } from "./issue-standby-banner";

const mocks = vi.hoisted(() => ({
  setup: vi.fn(),
  create: vi.fn(),
  move: vi.fn(),
  toastError: vi.fn(),
  agents: [
    { id: "private-lead", workspace_id: "ws-1", owner_id: "them", runtime_id: "rt-1", archived_at: null, permission_mode: "private" },
    { id: "archived-lead", workspace_id: "ws-1", owner_id: "me", runtime_id: "rt-2", archived_at: "2026-01-01T00:00:00Z", permission_mode: "public_to" },
    { id: "shared-lead", workspace_id: "ws-1", owner_id: "them", runtime_id: "rt-3", archived_at: null, permission_mode: "public_to", share_definition: true },
  ],
  squads: [
    { id: "ordinary", leader_id: "private-lead" },
    { id: "archived", leader_id: "archived-lead" },
    { id: "shared", leader_id: "shared-lead" },
  ],
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));
vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: {
    getSquadPersonalSetup: mocks.setup,
    createAgent: mocks.create,
    listRuntimes: async () => [
      { id: "laptop", workspace_id: "ws-1", owner_id: "me", name: "Laptop", status: "online" },
    ],
    listAgents: async () => mocks.agents,
    listSquads: async () => mocks.squads,
    listPersonalCopies: async () => [],
  },
}));
vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "me", name: "Me" } };
  return {
    useAuthStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }),
  };
});
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({ isParked: (status: string) => status === "backlog", entryOf: () => undefined, labelOf: (status: string) => status }),
}));
vi.mock("@multica/core/issue-workflows", () => ({
  useProjectWorkflow: () => null, stepHandsOff: () => false, workflowStep: () => undefined,
}));
vi.mock("@multica/core/issues/mutations", () => ({ useUpdateIssue: () => ({ mutate: mocks.move, isPending: false }) }));
vi.mock("@multica/core/agents", async (original) => ({
  ...(await original<typeof import("@multica/core/agents")>()),
  agentTaskSnapshotOptions: () => ({ queryKey: ["tasks"], queryFn: async () => [] }),
}));
vi.mock("@multica/core/workspace/hooks", () => ({ useActorName: () => ({ getActorName: () => "Team" }) }));
vi.mock("../../workflows/handoff-confirm-dialog", () => ({ WorkflowHandoffConfirmDialog: () => null }));

const refused = (status: number) => new ApiError("squad unavailable", status, "", { error: "squad unavailable" });

function clickMove(squadId: string) {
  const issue = { id: "issue-1", identifier: "MUL-1", status: "backlog", assignee_type: "squad", assignee_id: squadId, blocked_count: 0 } as Issue;
  renderWithI18n(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <IssueStandbyBanner issue={issue} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /Move to Todo/ }));
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("standby banner and squad setup", () => {
  it.each([["an ordinary squad the viewer may not run", "ordinary"], ["a squad with an archived leader", "archived"]])(
    "moves the issue of %s",
    async (_, squadId) => {
      mocks.setup.mockRejectedValue(refused(403));
      clickMove(squadId);
      await waitFor(() => expect(mocks.move).toHaveBeenCalledWith({ id: "issue-1", status: "todo" }, expect.any(Object)));
      expect(mocks.setup).toHaveBeenCalledWith(squadId);
      expect(mocks.toastError).not.toHaveBeenCalled();
    },
  );

  it("leaves the issue parked on any other failure of the check", async () => {
    mocks.setup.mockRejectedValue(refused(500));
    clickMove("ordinary");
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.move).not.toHaveBeenCalled();
  });

  const missing = { workspace_id: "ws-1", user_id: "me", missing: [{ id: "shared-lead", name: "Reviewer" }] };

  it("still asks for a computer when the squad's leader is shared, and stays parked on cancel", async () => {
    mocks.setup.mockResolvedValue(missing);
    clickMove("shared");
    expect(await screen.findByText("Reviewer")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Reviewer")).toBeNull());
    expect(mocks.move).not.toHaveBeenCalled();
  });

  it("stays parked when access is lost while the copy is being created", async () => {
    mocks.setup.mockResolvedValue(missing);
    mocks.create.mockRejectedValue(refused(403));
    clickMove("shared");
    fireEvent.click(await screen.findByRole("button", { name: "Confirm and assign" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.create).toHaveBeenCalled();
    expect(mocks.move).not.toHaveBeenCalled();
  });
});
