// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import type { AgentRuntime, MemberWithUser, WorkspaceMachine } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { MachineConnectedByProperty, MachineKindSelect } from "./machine-kind";

vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: { updateWorkspaceMachine: vi.fn() },
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

vi.mock("../../common/actor-avatar", () => ({
  ActorAvatar: () => null,
}));

const member = { user_id: "user-a", name: "Alice" } as MemberWithUser;

function runtime(machine: AgentRuntime["machine"]): AgentRuntime {
  return { id: "rt-1", owner_id: "svc", machine } as AgentRuntime;
}

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("MachineConnectedByProperty", () => {
  it("names the member whose login runs the machine", () => {
    renderWithI18n(
      <MachineConnectedByProperty
        machine={{
          runtimes: [
            runtime({ kind: "self_hosted", kind_source: "override", labels: [], connected_by: "user-a" }),
          ],
        }}
        members={[member]}
      />,
    );
    expect(screen.getByText("Connected with")).toBeInTheDocument();
    expect(screen.getByTestId("machine-connected-by")).toHaveTextContent("Alice's login");
  });

  it("shows nothing when the machine signs in as the service account", () => {
    const { container } = renderWithI18n(
      <MachineConnectedByProperty
        machine={{ runtimes: [runtime({ kind: "self_hosted", kind_source: "override", labels: [] })] }}
        members={[member]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("MachineKindSelect", () => {
  const machine = {
    daemonId: "daemon-1",
    kind: "personal" as const,
    kindSource: "default" as const,
    labels: [] as string[],
  };

  async function chooseSelfHosted(result: WorkspaceMachine) {
    vi.mocked(api.updateWorkspaceMachine).mockResolvedValue(result);
    const user = userEvent.setup();
    renderWithQuery(<MachineKindSelect wsId="ws-1" machine={machine} />);
    await user.click(screen.getByRole("combobox", { name: "Kind" }));
    await user.click(await screen.findByRole("option", { name: "Self-hosted cloud" }));
    await waitFor(() =>
      expect(api.updateWorkspaceMachine).toHaveBeenCalledWith("ws-1", "daemon-1", { kind: "self_hosted" }),
    );
  }

  it("tells the admin to turn on the service account first", async () => {
    await chooseSelfHosted({
      daemon_id: "daemon-1",
      kind: "self_hosted",
      kind_source: "override",
      labels: [],
      service_account_required: true,
    });
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        expect.stringContaining("Turn on the service account"),
      ),
    );
  });

  it("warns about shared agents that stop running on the machine", async () => {
    await chooseSelfHosted({
      daemon_id: "daemon-1",
      kind: "self_hosted",
      kind_source: "override",
      labels: [],
      shared_definition_agents: 2,
    });
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining("2 shared agents")),
    );
  });

  it("uses the singular form for one shared agent", async () => {
    await chooseSelfHosted({
      daemon_id: "daemon-1",
      kind: "self_hosted",
      kind_source: "override",
      labels: [],
      shared_definition_agents: 1,
    });
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        expect.stringContaining("1 shared agent on this machine only runs on its requester's"),
      ),
    );
  });

  it("stays quiet when the change needs no follow-up", async () => {
    await chooseSelfHosted({ daemon_id: "daemon-1", kind: "self_hosted", kind_source: "override", labels: [] });
    await waitFor(() => expect(api.updateWorkspaceMachine).toHaveBeenCalled());
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
