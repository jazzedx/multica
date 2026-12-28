import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { api } from "@multica/core/api";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@multica/core/api/client";
import { renderWithI18n } from "../../test/i18n";
import { ServersSettingsTab } from "./servers-settings-tab";

const state = vi.hoisted(() => ({
  role: "admin",
  test: vi.fn(),
  save: vi.fn(),
  revoke: vi.fn(),
  editing: false,
  protocol: "ssh",
  connectionMode: null as "relay" | "direct" | null,
  access: { agent_access: "all", allowed_agent_ids: [] as string[] },
}));
vi.mock("@multica/core/api", () => ({
  api: { listWorkspaceRelays: vi.fn(), listWorkspaceRelayChoices: vi.fn(), listAgents: vi.fn() },
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ serverDetail: () => "/ws/servers/s" }),
  useCurrentWorkspace: () => ({ id: "ws", name: "Workspace" }),
}));
vi.mock("../../navigation", () => ({
  AppLink: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));
vi.mock("@multica/core/permissions", () => ({
  useCurrentMember: () => ({ role: state.role, isLoading: false }),
}));
vi.mock("@multica/core/resources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/resources")>()),
  useServerActions: () => state,
  useServers: () => ({
    data: state.editing
      ? [
          {
            id: "s",
            name: "Build",
            relay_id: state.connectionMode === "relay" ? "r1" : null,
            connection_mode: state.connectionMode ?? "direct",
            protocol: state.protocol,
            root_path: state.protocol === "sftp" ? "/srv/multica" : "/proc",
            port: 22,
            host: "host",
            username: "agent",
            auth_type: "password",
            has_secret: true,
            host_fingerprint: "SHA256:old",
            ...state.access,
          },
        ]
      : [],
    isPending: false,
    error: null,
  }),
}));

const site = {
  id: "r1",
  name: "Workshop",
  status: "online" as const,
  platform: null,
  last_seen_at: null,
  paused: false,
};
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <ServersSettingsTab />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  state.role = "admin";
  state.editing = false;
  state.connectionMode = null;
  state.protocol = "ssh";
  state.access = { agent_access: "all", allowed_agent_ids: [] };
  vi.mocked(api.listWorkspaceRelays).mockResolvedValue({
    relays: [site],
    can_manage: true,
  });
  vi.mocked(api.listWorkspaceRelayChoices).mockResolvedValue({
    relays: [site],
  });
  vi.mocked(api.listAgents).mockResolvedValue([
    { id: "agent-ops", name: "Ops agent", archived_at: null },
    { id: "agent-old", name: "Retired agent", archived_at: "2026-01-01T00:00:00Z" },
  ] as Awaited<ReturnType<typeof api.listAgents>>);
});
describe("server connection settings", () => {
  it("saves a new connection for the selected agents only, never all agents by default", async () => {
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Add server connection" }));
    expect(screen.getByRole("combobox", { name: "Agent access" })).toHaveValue("selected");
    const group = await screen.findByRole("group", { name: "Agent access" });
    expect(group).not.toHaveTextContent("Retired agent");
    await user.click(await screen.findByRole("checkbox", { name: "Ops agent" }));
    fireEvent.change(screen.getByLabelText("Connection name"), { target: { value: "Build" } });
    fireEvent.change(screen.getByLabelText("Host"), { target: { value: "host" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "agent" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
    await user.click(
      screen.getByRole("checkbox", {
        name: "Authorize the agents chosen above to use this connection",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Save connection" }));
    await waitFor(() =>
      expect(state.save).toHaveBeenCalledWith(
        expect.objectContaining({
          agent_access: "selected",
          allowed_agent_ids: ["agent-ops"],
        }),
        undefined,
      ),
    );
  });
  it("shows which agents may use each connection", async () => {
    state.editing = true;
    state.access = { agent_access: "selected", allowed_agent_ids: ["agent-ops"] };
    setup();
    expect(await screen.findByText("Agents: Ops agent")).toBeInTheDocument();
  });
  it("marks connections open to every agent", () => {
    state.editing = true;
    state.access = { agent_access: "all", allowed_agent_ids: [] };
    setup();
    expect(screen.getByText("All workspace agents")).toHaveClass("text-warning");
  });
  it("limits connection management to workspace admins", () => {
    state.role = "member";
    setup();
    expect(
      screen.queryByRole("button", { name: "Add server connection" }),
    ).not.toBeInTheDocument();
    // Same pattern as the other admin-managed tabs: a read-only notice, then
    // a member empty state that says whom to ask.
    expect(screen.getByRole("note")).toHaveTextContent("View only");
    expect(screen.getByText("No server connections yet")).toBeInTheDocument();
    expect(screen.getByText(/Ask one of them to add a server you need/)).toBeInTheDocument();
  });
  it("lists existing connections read-only for members", () => {
    state.role = "member";
    state.editing = true;
    setup();
    expect(screen.getByRole("note")).toHaveTextContent("View only");
    expect(screen.getByText("Build")).toBeInTheDocument();
    expect(screen.getByText("SSH · host:22")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View" })).toHaveAttribute("href", "/ws/servers/s");
    expect(screen.queryByText("No server connections yet")).not.toBeInTheDocument();
    for (const name of ["Add server connection", "Test connection", "Edit", "Revoke"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });
  it("says what the tab is for and teaches the first step on an empty list", () => {
    setup();
    expect(screen.getByText(/Agents use them to run commands on a server/)).toBeInTheDocument();
    expect(screen.getByText("No server connections yet")).toBeInTheDocument();
    expect(screen.getByText(/enter the server's address and sign-in details/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add server connection" })).toHaveLength(1);
  });
  it("uses protocol defaults and supports only password authentication on legacy protocols", () => {
    setup();
    fireEvent.click(
      screen.getByRole("button", { name: "Add server connection" }),
    );
    fireEvent.change(screen.getByLabelText("Protocol"), {
      target: { value: "ftp" },
    });
    expect(screen.getByLabelText("Port")).toHaveValue(21);
    expect(screen.getByText(/without encryption/)).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Private key" }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Authorized directory")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Protocol"), {
      target: { value: "sftp" },
    });
    expect(screen.getByLabelText("Port")).toHaveValue(22);
    expect(
      screen.getByRole("option", { name: "Private key" }),
    ).toBeInTheDocument();
  });
  it.each(["ssh", "sftp", "telnet", "ftp"])(
    "tests and saves an unsaved %s connection in relay mode",
    async (protocol) => {
      const user = setup();
      await user.click(
        screen.getByRole("button", { name: "Add server connection" }),
      );
      fireEvent.change(screen.getByRole("combobox", { name: "Protocol" }), {
        target: { value: protocol },
      });
      await user.click(screen.getByRole("combobox", { name: "Connection mode" }));
      await user.click(await screen.findByRole("option", { name: "Relay" }));
      expect(
        screen.getByText(
          protocol === "ssh" || protocol === "sftp"
            ? /verify the host fingerprint here/i
            : /manage bound servers here/i,
        ),
      ).toBeVisible();
      for (const [label, value] of [
        ["Connection name", "Build"],
        ["Host", "host.example"],
        ["Username", "agent"],
        ["Password", "fixture"],
      ] as const) {
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
      }
      const payload = expect.objectContaining({
        protocol,
        connection_mode: "relay",
        secret: "fixture",
      });
      await user.click(screen.getByRole("button", { name: "Test connection" }));
      await screen.findByText("Connection test passed.");
      expect(state.test).toHaveBeenCalledWith(payload, undefined);
      await user.click(
        screen.getByRole("checkbox", {
          name: "Authorize the agents chosen above to use this connection",
        }),
      );
      await user.click(screen.getByRole("button", { name: "Save connection" }));
      await waitFor(() =>
        expect(state.save).toHaveBeenCalledWith(payload, undefined),
      );
    },
  );
  it("discards a cancelled replacement and requires an explicit grant before saving", async () => {
    state.editing = true;
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const replace = screen.getByRole("checkbox", { name: "Replace saved credential" });
    await user.click(replace);
    await user.type(screen.getByLabelText("Password"), "fixture");
    await user.click(screen.getByText("Replace saved credential"));
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    await user.click(replace);
    expect(screen.getByLabelText("Password")).toHaveValue("");
    const grant = screen.getByRole("checkbox", { name: "Authorize the agents chosen above to use this connection" });
    await user.click(grant);
    expect(screen.getByRole("button", { name: "Save connection" })).toBeDisabled();
    await user.keyboard("[Space]");
    expect(screen.getByRole("button", { name: "Save connection" })).toBeEnabled();
    expect(state.save).not.toHaveBeenCalled();
  });
  it("rechecks an online relay and uses relay mode for an existing server's test and update", async () => {
    state.editing = true;
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("combobox", { name: "Connection mode" }));
    await user.click(await screen.findByRole("option", { name: "Relay" }));
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "replacement" },
    });
    vi.mocked(api.listWorkspaceRelayChoices).mockResolvedValueOnce({
      relays: [{ ...site, status: "offline" }],
    });
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Choose an online relay",
    );
    expect(state.test).not.toHaveBeenCalled();
    state.test.mockRejectedValueOnce(
      new ApiError("workspace relay unavailable", 503, "Service Unavailable"),
    );
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Choose an online relay",
    );
    state.test.mockRejectedValueOnce(
      new ApiError("remote operation unavailable", 502, "Bad Gateway"),
    );
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Check the address and credentials",
    );
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("Connection test passed.");
    const payload = expect.objectContaining({
      connection_mode: "relay",
      secret: "replacement",
    });
    expect(state.test).toHaveBeenCalledWith(payload, "s");
    await user.click(screen.getByRole("button", { name: "Save connection" }));
    await waitFor(() => expect(state.save).toHaveBeenCalledWith(payload, "s"));
  });
  it.each(["test", "save"] as const)(
    "distinguishes SSH host trust from permission errors on %s",
    async (intent) => {
      state.editing = true;
      state.connectionMode = "relay";
      const user = setup();
      await user.click(screen.getByRole("button", { name: "Edit" }));
      const submit = screen.getByRole("button", {
        name: intent === "test" ? "Test connection" : "Save connection",
      });
      state[intent].mockRejectedValueOnce(
        new ApiError("SSH host is not trusted by the relay", 403, "Forbidden"),
      );
      await user.click(submit);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /relay operator.*host and port.*known_hosts/i,
      );
      expect(screen.queryByRole("button", {
        name: "Trust verified fingerprint and retry",
      })).not.toBeInTheDocument();

      state[intent].mockRejectedValueOnce(
        new ApiError("forbidden", 403, "Forbidden"),
      );
      await user.click(submit);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "You don’t have access to this resource.",
      );
    },
  );
  it("requires a replacement credential when editing a relay's transfer directory", async () => {
    state.editing = true;
    state.connectionMode = "relay";
    state.protocol = "sftp";
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const directory = screen.getByRole("textbox", {
      name: "Authorized directory",
    });
    expect(screen.queryByLabelText("Password")).toBeNull();
    await user.clear(directory);
    expect(screen.queryByLabelText("Password")).toBeNull();
    await user.type(directory, "/srv/build");
    expect(screen.getByLabelText("Password")).toBeRequired();
  });
  it("can switch to direct access when the relay list is unavailable", async () => {
    state.editing = true;
    state.connectionMode = "relay";
    vi.mocked(api.listWorkspaceRelayChoices).mockRejectedValue(
      new Error("unavailable"),
    );
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("combobox", { name: "Connection mode" }));
    await user.click(await screen.findByRole("option", { name: "Direct" }));
    expect(screen.getByRole("combobox", { name: "Connection mode" })).toHaveTextContent(
      "Direct",
    );
    expect(screen.getByLabelText("Password")).toBeRequired();
  });
  it("clears the relay and old fingerprint before testing or saving the direct route", async () => {
    state.editing = true;
    state.connectionMode = "relay";
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const route = screen.getByRole("combobox", { name: "Connection mode" });
    await waitFor(() => expect(route).toHaveTextContent("Relay"));
    await user.click(route);
    await user.click(await screen.findByRole("option", { name: "Direct" }));
    expect(screen.queryByText("SHA256:old")).toBeNull();
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "replacement" },
    });
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("Connection test passed.");
    const [input, id] = state.test.mock.calls[0]!;
    expect(id).toBe("s");
    expect(input).toMatchObject({ connection_mode: "direct", secret: "replacement" });
    expect(input).not.toHaveProperty("host_fingerprint");
    await user.click(screen.getByRole("button", { name: "Save connection" }));
    await waitFor(() => expect(state.save).toHaveBeenCalledWith(input, id));
  });
  it("asks for a replacement credential when a saved host presents a different key", async () => {
    state.editing = true;
    state.test.mockRejectedValueOnce(
      new ApiError("confirm", 409, "Conflict", {
        error: "host_key_confirmation_required",
        host_fingerprint: "SHA256:rotated",
      }),
    );
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("SHA256:rotated");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Trust verified fingerprint and retry",
      }),
    );
    expect(state.test).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "replacement" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("Connection test passed.");
    expect(state.test.mock.calls[1]?.[0]).toMatchObject({
      secret: "replacement",
      host_fingerprint: "SHA256:rotated",
    });
  });
  it.each([
    ["ssh", null], ["ssh", "relay"], ["sftp", "relay"],
  ] as const)("requires explicit host trust before retrying %s via %s", async (protocol, relayMode) => {
    const fp = "SHA256:testFingerprint";
    state.test
      .mockRejectedValueOnce(
        new ApiError("confirm", 409, "Conflict", {
          error: "host_key_confirmation_required",
          host_fingerprint: fp,
        }),
      )
      .mockResolvedValueOnce(undefined);
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Add server connection" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Protocol" }), {
      target: { value: protocol },
    });
    if (relayMode) {
      await user.click(screen.getByRole("combobox", { name: "Connection mode" }));
      await user.click(await screen.findByRole("option", { name: "Relay" }));
    }
    for (const [label, value] of [
      ["Connection name", "Build"],
      ["Host", "host.example"],
      ["Username", "agent"],
      ["Password", "fixture"],
    ])
      fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText(fp)).toBeInTheDocument();
    expect(state.test).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Trust verified fingerprint and retry",
      }),
    );
    await screen.findByText("Connection test passed.");
    expect(state.test.mock.calls[1]?.[0]).toMatchObject({
      connection_mode: relayMode ?? "direct",
      protocol,
      host_fingerprint: fp,
    });
    const save = screen.getByRole("button", { name: "Save connection" });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Authorize the agents chosen above to use this connection" }));
    fireEvent.click(save);
    await waitFor(() =>
      expect(state.save).toHaveBeenCalledWith(
        expect.objectContaining({ host_fingerprint: fp }),
        undefined,
      ),
    );
  });
});
