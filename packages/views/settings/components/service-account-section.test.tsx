// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { configStore } from "@multica/core/config";
import { renderWithI18n } from "../../test/i18n";
import { ServiceAccountSection } from "./service-account-section";

vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: {
    getWorkspaceServiceAccount: vi.fn(),
    enableWorkspaceServiceAccount: vi.fn(),
    disableWorkspaceServiceAccount: vi.fn(),
    issueServiceAccountBootstrapToken: vi.fn(),
    listServiceAccountDaemonCredentials: vi.fn(),
    revokeServiceAccountDaemonCredential: vi.fn(),
  },
}));

const WS = "ws1";
const ENABLED = {
  enabled: true,
  account: {
    user_id: "svc-1",
    name: "Self-hosted cloud · Acme",
    email: "svc-ws1@service.multica.invalid",
    created_by: "user-1",
    created_at: "2026-12-15T00:00:00Z",
  },
  impact: { runtimes: 2, agents: 3, daemon_credentials: 1, returned_runtimes: 0 },
};
const DISABLED = { enabled: false, account: null, impact: null };

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={qc}>
      <ServiceAccountSection wsId={WS} />
    </QueryClientProvider>,
  );
  return { qc, user: userEvent.setup() };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.listServiceAccountDaemonCredentials).mockResolvedValue([]);
  configStore.setState({ daemonSetupTarget: "self_host", daemonServerUrl: "https://multica.example.test/" });
});

describe("ServiceAccountSection", () => {
  it("turns the service account on", async () => {
    vi.mocked(api.getWorkspaceServiceAccount).mockResolvedValueOnce(DISABLED).mockResolvedValue(ENABLED);
    vi.mocked(api.enableWorkspaceServiceAccount).mockResolvedValue(ENABLED);
    const { user } = setup();

    const toggle = await screen.findByRole("switch", { name: "Create a service account" });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Create login token" })).toBeNull();
    await user.click(toggle);

    expect(api.enableWorkspaceServiceAccount).toHaveBeenCalledWith(WS);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Create a service account" })).toBeChecked());
    expect(screen.getByText("Self-hosted cloud · Acme · svc-ws1@service.multica.invalid")).toBeInTheDocument();
  });

  it("shows the impact and needs confirmation before turning it off", async () => {
    vi.mocked(api.getWorkspaceServiceAccount).mockResolvedValue(ENABLED);
    vi.mocked(api.disableWorkspaceServiceAccount).mockResolvedValue(undefined);
    const { user } = setup();

    await user.click(await screen.findByRole("switch", { name: "Create a service account" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByTestId("service-account-impact")).toHaveTextContent(
      "Affected: 2 runtimes · 3 agents · 1 connected daemons",
    );
    expect(api.disableWorkspaceServiceAccount).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.disableWorkspaceServiceAccount).not.toHaveBeenCalled();

    await user.click(screen.getByRole("switch", { name: "Create a service account" }));
    const again = await screen.findByRole("alertdialog");
    await waitFor(() => expect(within(again).getByRole("button", { name: "Turn off" })).toBeEnabled());
    await user.click(within(again).getByRole("button", { name: "Turn off" }));
    expect(api.disableWorkspaceServiceAccount).toHaveBeenCalledWith(WS);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("says which runtimes go back to their member instead of going offline", async () => {
    vi.mocked(api.getWorkspaceServiceAccount).mockResolvedValue({
      ...ENABLED,
      impact: { runtimes: 1, agents: 0, daemon_credentials: 1, returned_runtimes: 3 },
    });
    const { user } = setup();

    await user.click(await screen.findByRole("switch", { name: "Create a service account" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByTestId("service-account-impact-returned")).toHaveTextContent(
      "3 runtimes run on a member's own login: they go back to that member and stay online.",
    );
  });

  it("uses the singular form for one returned runtime", async () => {
    vi.mocked(api.getWorkspaceServiceAccount).mockResolvedValue({
      ...ENABLED,
      impact: { runtimes: 1, agents: 0, daemon_credentials: 1, returned_runtimes: 1 },
    });
    const { user } = setup();

    await user.click(await screen.findByRole("switch", { name: "Create a service account" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByTestId("service-account-impact-returned")).toHaveTextContent(
      "1 runtime runs on a member's own login: it goes back to that member and stays online.",
    );
  });

  it("omits the returned line when every runtime signs in as the account", async () => {
    vi.mocked(api.getWorkspaceServiceAccount).mockResolvedValue(ENABLED);
    const { user } = setup();

    await user.click(await screen.findByRole("switch", { name: "Create a service account" }));
    const dialog = await screen.findByRole("alertdialog");
    await within(dialog).findByTestId("service-account-impact");
    expect(within(dialog).queryByTestId("service-account-impact-returned")).toBeNull();
  });

  it("refetches the impact when the dialog opens and waits for it", async () => {
    let resolveFresh: (value: typeof ENABLED) => void = () => {};
    vi.mocked(api.getWorkspaceServiceAccount)
      .mockResolvedValueOnce(ENABLED)
      .mockReturnValueOnce(new Promise((resolve) => (resolveFresh = resolve)));
    const { user } = setup();

    await user.click(await screen.findByRole("switch", { name: "Create a service account" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(api.getWorkspaceServiceAccount).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByTestId("service-account-impact-loading")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Turn off" })).toBeDisabled();

    resolveFresh({ ...ENABLED, impact: { runtimes: 5, agents: 7, daemon_credentials: 2, returned_runtimes: 0 } });
    expect(await within(dialog).findByTestId("service-account-impact")).toHaveTextContent(
      "Affected: 5 runtimes · 7 agents · 2 connected daemons",
    );
    expect(within(dialog).getByRole("button", { name: "Turn off" })).toBeEnabled();
  });

  it("issues a login token and shows both commands for the server", async () => {
    vi.mocked(api.getWorkspaceServiceAccount).mockResolvedValue(ENABLED);
    vi.mocked(api.issueServiceAccountBootstrapToken).mockResolvedValue({
      token: "mul_bootstrap",
      expires_at: "2026-12-15T01:00:00Z",
    });
    const { user } = setup();

    await user.click(await screen.findByRole("button", { name: "Create login token" }));
    const commands = await screen.findByTestId("service-account-commands");
    expect(commands).toHaveTextContent(
      "multica login --token mul_bootstrap --profile self-hosted --server-url https://multica.example.test",
    );
    expect(commands).toHaveTextContent("multica daemon start --profile self-hosted");
    expect(within(commands).getAllByRole("button", { name: /^Copy:/ })).toHaveLength(2);
  });

  it("lists connected daemons and disconnects one after confirmation", async () => {
    vi.mocked(api.getWorkspaceServiceAccount).mockResolvedValue(ENABLED);
    vi.mocked(api.listServiceAccountDaemonCredentials).mockResolvedValue([
      {
        id: "cred-1",
        daemon_id: "d1",
        profile: "self-hosted",
        device_name: "runner-01",
        created_at: "2026-12-15T00:00:00Z",
        last_used_at: null,
      },
    ]);
    vi.mocked(api.revokeServiceAccountDaemonCredential).mockResolvedValue(undefined);
    const { user } = setup();

    await user.click(await screen.findByRole("button", { name: "Disconnect runner-01" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Disconnect runner-01?")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    expect(api.revokeServiceAccountDaemonCredential).toHaveBeenCalledWith(WS, "cred-1");
  });
});
