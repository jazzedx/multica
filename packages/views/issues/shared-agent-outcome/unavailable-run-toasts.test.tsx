// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentTask } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { RetryRunButton } from "../components/retry-run-button";
import { useRunAutopilotNow } from "../../autopilots/components/use-run-autopilot-now";

const mocks = vi.hoisted(() => ({ rerun: vi.fn(), trigger: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: mocks.error, warning: mocks.warning, success: vi.fn() } }));
vi.mock("@multica/core/api", () => ({
  api: { rerunIssue: mocks.rerun },
  dispatchReasonCode: (e: { reason?: string }) => e.reason,
  clientErrorMessage: () => "",
}));
vi.mock("@multica/core/autopilots/mutations", () => ({
  useTriggerAutopilot: () => ({ mutateAsync: mocks.trigger, isPending: false }),
}));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

function RunNow() {
  const { runNow } = useRunAutopilotNow();
  return <button onClick={() => void runNow("ap")}>run</button>;
}

it("says on a retry that the shared agent is no longer available", async () => {
  mocks.rerun.mockRejectedValue(Object.assign(new Error("server text"), { reason: "shared_agent_unavailable" }));
  renderWithI18n(<RetryRunButton task={{ id: "t" } as AgentTask} issueId="i" />);
  fireEvent.click(screen.getByRole("button"));
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining("no longer shared with you")));
});

it("says why an autopilot run was skipped for a lost leader", async () => {
  mocks.trigger.mockResolvedValue({ status: "skipped", reason_code: "shared_agent_unavailable" });
  renderWithI18n(<RunNow />);
  fireEvent.click(screen.getByText("run"));
  await waitFor(() => expect(mocks.warning).toHaveBeenCalledWith("Not triggered: the agent that leads this autopilot's squad is no longer shared with you"));
});
