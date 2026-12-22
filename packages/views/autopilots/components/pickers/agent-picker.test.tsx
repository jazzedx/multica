// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { renderWithI18n } from "../../../test/i18n";
import { AgentPicker, type AssigneeSelection } from "./agent-picker";

vi.mock("@multica/core/api", () => ({ api: {}, clientErrorMessage: () => null }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: "me" } }),
}));
vi.mock("../../../common/actor-avatar", () => ({ ActorAvatar: () => null }));

const agent = (id: string, name: string, extra: object = {}) =>
  ({ id, name, archived_at: null, runtime_id: `rt-${id}`, owner_id: "author", ...extra });

const AGENTS = [
  agent("plain", "Builder"),
  agent("source", "Reviewer", { share_definition: true }),
  agent("mine", "My shared", { share_definition: true, owner_id: "me" }),
  agent("my-copy", "Reviewer · Me", { definition_source_id: "source", owner_id: "me" }),
  agent("their-copy", "Reviewer · Bo", { definition_source_id: "source", owner_id: "bo" }),
];

async function openPicker(use?: "automation" | "quick_action", assignee: AssigneeSelection | null = null) {
  const onChange = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(agentListOptions("ws-1").queryKey, AGENTS as never);
  qc.setQueryData(squadListOptions("ws-1").queryKey, [
    { id: "squad-plain", name: "Build squad", archived_at: null, leader_id: "plain" },
    { id: "squad-shared", name: "Review squad", archived_at: null, leader_id: "source" },
  ] as never);
  renderWithI18n(
    <QueryClientProvider client={qc}>
      <AgentPicker assignee={assignee} onChange={onChange} use={use} triggerRender={<button type="button" aria-label="target" />} />
    </QueryClientProvider>,
  );
  const trigger = screen.getByRole("button", { name: "target" });
  const shown = trigger.textContent;
  fireEvent.click(trigger);
  await screen.findByRole("button", { name: "Builder" });
  return { onChange, shown };
}

const row = (name: string) => screen.getByRole("button", { name });

afterEach(cleanup);

describe("AgentPicker with shared agents", () => {
  it("disables shared agents and the squads they lead for an autopilot, and says why", async () => {
    const { onChange } = await openPicker();
    for (const name of ["Reviewer", "My shared", "Review squad"]) expect(row(name)).toBeDisabled();
    for (const name of ["Builder", "Reviewer · Me", "Build squad"]) expect(row(name)).toBeEnabled();

    const reason = (text: string) => within(screen.getByRole("group", { name: text }));
    expect(reason("A shared agent can't be used for automation directly. Choose your own copy.").getByText("Reviewer")).toBeVisible();
    expect(reason("A shared agent can't be used for automation directly. Choose an agent that isn't shared.").getByText("My shared")).toBeVisible();
    expect(reason("A squad led by a shared agent can't be chosen here.").getByText("Review squad")).toBeVisible();

    fireEvent.click(row("Reviewer · Me"));
    expect(onChange).toHaveBeenCalledWith({ type: "agent", id: "my-copy" });
  });

  it("hides copies owned by other people but still names a saved one", async () => {
    const { shown } = await openPicker("automation", { type: "agent", id: "their-copy" });
    expect(shown).toContain("Reviewer · Bo");
    expect(screen.queryByRole("button", { name: "Reviewer · Bo" })).toBeNull();
  });

  it("words the reason for a quick action, which its author's own shared agent can still run", async () => {
    await openPicker("quick_action");
    expect(row("My shared")).toBeEnabled();
    expect(row("Reviewer")).toBeDisabled();
    expect(screen.getByText(/can't be used in a quick action directly/)).toBeVisible();
  });

  it("offers a squad led by a shared agent to a quick action, which the runner's own copy leads", async () => {
    const { onChange } = await openPicker("quick_action");
    fireEvent.click(row("Review squad"));
    expect(onChange).toHaveBeenCalledWith({ type: "squad", id: "squad-shared" });
  });
});
