// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { expect, it, vi } from "vitest";
import { ApiError } from "@multica/core/api";
import { renderWithI18n } from "../../test/i18n";
import { QuickActionsTab } from "./quick-actions-tab";

const update = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("../../quick-actions/components/quick-action-dialog", () => ({ QuickActionDialog: () => null }));
vi.mock("@multica/core/quick-actions", () => ({
  quickActionListOptions: () => ({
    queryKey: ["quick-actions"],
    queryFn: async () => [{
      id: "qa-1", workspace_id: "ws-1", name: "Review", description: "", assignee_type: "agent", assignee_id: "shared",
      prompt: "Go", visibility: "public", status: "archived", created_by_id: "user-1", created_at: "", updated_at: "",
      last_used_at: null, use_count: 0, target_name: "Reviewer", target_public: false, target_missing: false,
    }],
  }),
  useCreateQuickAction: () => ({ mutateAsync: vi.fn() }),
  useUpdateQuickAction: () => ({ mutateAsync: update }),
  useDeleteQuickAction: () => ({ mutateAsync: vi.fn() }),
}));

it("says what to do when a team action on a shared agent can't be restored", async () => {
  update.mockRejectedValue(new ApiError("server text", 400, "Bad Request", { code: "quick_action_shared_agent" }));
  renderWithI18n(
    <QueryClientProvider client={new QueryClient()}>
      <QuickActionsTab />
    </QueryClientProvider>,
  );
  await screen.findByText("Review");
  const buttons = screen.getAllByRole("button");
  await userEvent.click(buttons[buttons.length - 1]!);
  await userEvent.click(await screen.findByRole("menuitem", { name: "Restore" }));
  expect(update).toHaveBeenCalledWith({ id: "qa-1", status: "active" });
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Choose a squad it leads/)));
});
