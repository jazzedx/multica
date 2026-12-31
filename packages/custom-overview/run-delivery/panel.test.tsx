// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import type { AgentTask } from "@multica/core/types";
import { RunPanel } from "./panel";
import en from "./locales/en.json";

const update = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/auth", () => ({ useAuthStore: () => "viewer" }));
vi.mock("@multica/core/paths", () => ({ useCurrentWorkspace: () => ({ id: "space" }) }));
vi.mock("@multica/core/issues/mutations", async () => {
  const { useMutation } = await import("@tanstack/react-query");
  return { useUpdateIssue: () => useMutation({ mutationFn: update }) };
});
vi.mock("@multica/views/common/use-viewing-timezone", () => ({ useViewingTimezone: () => "UTC" }));
vi.mock("@multica/views/i18n", () => ({ useLocale: () => "en" }));
vi.mock("./i18n", () => ({
  useRunT: () => ({ t: (selector: (bundle: typeof en) => string) => selector(en) }),
}));

const task: AgentTask = {
  id: "run", agent_id: "agent", issue_id: "issue", runtime_id: "runtime",
  priority: 0, status: "completed", error: null, result: null,
  created_at: "", completed_at: null, started_at: null, dispatched_at: null,
};
const scope = { wsId: "space", userId: "viewer", issueId: "issue", runId: "run" };

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  update.mockReset();
});

it.each(["submit", "receive", "accept"])("does not queue an offline %s action for reconnect", async (action) => {
  const writes = vi.fn();
  const delivery = {
    run_id: "run", revision: 3, issue_revision: 5, acceptance: "pending",
    delivery: { delivered_scope: "Changes", next_action: "Check" },
    receipt: action === "accept" ? { revision: 3, decision: "received" } : null,
    can_edit: action === "submit", can_receive: action === "receive", can_review: action === "accept",
  };
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (init.method === "PUT") writes(init);
    return Response.json(path.endsWith("/review") ? {
      revision: 5, reply: null, history: [], approve: { status: "done", handoff: false }, return: null,
    } : delivery);
  }));
  setApiInstance(new ApiClient("https://api.example.test"));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><RunPanel task={task} scope={scope} result={null} /></QueryClientProvider>);
  const button = (name: string) => screen.findByRole("button", { name });
  if (action === "submit") fireEvent.click(await button(en.edit));
  if (action === "receive") {
    fireEvent.click(await button(en.receipt));
    fireEvent.change(await screen.findByLabelText(en.decisionReason), { target: { value: "Checked" } });
  }
  if (action === "accept") {
    fireEvent.change(await screen.findByLabelText(en.reviewReason), { target: { value: "Accepted" } });
  }
  const send = await button(action === "accept" ? en.reviewConfirm : action === "receive" ? en.receive : en.new);
  expect(send.matches(":disabled")).toBe(false);
  act(() => onlineManager.setOnline(false));
  expect(screen.getByRole("alert").textContent).toBe(en.failed);
  expect(send.matches(":disabled")).toBe(true);
  fireEvent.click(send);
  await act(async () => { onlineManager.setOnline(true); });
  await waitFor(() => expect(send.matches(":disabled")).toBe(false));
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  expect(writes).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(send);
  await waitFor(() => expect(action === "accept" ? update : writes).toHaveBeenCalledTimes(1));
});
