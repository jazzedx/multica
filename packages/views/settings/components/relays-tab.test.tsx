// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { NavigationProvider } from "../../navigation";
import { ApiError, api } from "@multica/core/api";
import { renderWithI18n } from "../../test/i18n";
import { RelaysTab } from "./relays-tab";

const viewer = vi.hoisted(() => ({ role: "admin" as string | null }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws1" }));
vi.mock("@multica/core/permissions", async (original) => ({
  ...(await original<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ userId: "u1", role: viewer.role, member: null, isLoading: false }),
}));
vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: {
    listWorkspaceRelays: vi.fn(),
    getWorkspaceRelayRouting: vi.fn(),
    updateWorkspaceRelayRouting: vi.fn(),
    getWorkspaceRelayPool: vi.fn(),
    updateWorkspaceRelayPool: vi.fn(),
    setWorkspaceRelayPaused: vi.fn(),
    request: vi.fn(),
    registerWorkspaceRelay: vi.fn(),
    createWorkspaceRelayEnrollment: vi.fn(),
    revokeWorkspaceRelay: vi.fn(),
    deleteWorkspaceRelay: vi.fn(),
    listMembers: vi.fn(),
    listVCSConnections: vi.fn(),
    listWorkspaceMcpServers: vi.fn(),
  },
}));
const site = {
  id: "r1",
  name: "Workshop",
  status: "online" as const,
  platform: "linux",
  last_seen_at: null,
};
const backup = { ...site, id: "r2", name: "Spare" };
function TestNavigation({ origin }: { origin: string }) {
  const [href, setHref] = useState("/acme/settings?tab=relays");
  const url = new URL(href, origin);
  return <NavigationProvider value={{ pathname: url.pathname, hash: "", searchParams: url.searchParams, push: setHref, replace: setHref, back: vi.fn(), getShareableUrl: (path) => origin + path }}><RelaysTab /></NavigationProvider>;
}
function setup(origin = "https://connected.example.test") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={qc}>
      <TestNavigation origin={origin} />
    </QueryClientProvider>,
  );
  return { qc, user: userEvent.setup() };
}
beforeEach(() => {
  vi.resetAllMocks();
  viewer.role = "admin";
  vi.mocked(api.listWorkspaceRelays).mockResolvedValue({
    relays: [site],
    can_manage: true,
  });
  vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [] });
  vi.mocked(api.getWorkspaceRelayPool).mockResolvedValue({
    primary_relay_id: site.id, backup_relay_ids: [], configured: true, resources: [],
    stations: [{ id: site.id, name: site.name, role: "primary", status: "online", paused: false, lastSeenAt: "2026-01-01T05:00:00Z", latencyMs: 87, checkedAt: "2026-01-01T05:00:00Z" }],
  });
  vi.mocked(api.listVCSConnections).mockResolvedValue({ connections: [] });
  vi.mocked(api.listWorkspaceMcpServers).mockResolvedValue([]);
  vi.mocked(api.listMembers).mockResolvedValue([]);
  vi.mocked(api.request).mockResolvedValue([]);
});

describe("workspace relay settings", () => {
  it("shows local upgrade commands for the reported platform and follows refreshed reports", async () => {
    const oldSite = { ...site, status: "offline" as const, upgrade: { status: "outdated" as const, running_version: "1.0.0", target_release: "1.1.0", goos: "windows" } };
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [oldSite], can_manage: true });
    const { user, qc } = setup();
    await user.click(await screen.findByRole("button", { name: "Upgrade available" }));
    const form = within(screen.getByRole("dialog", { name: "Upgrade Workshop" }));
    expect(form.getByText(/Target release 1\.1\.0/)).toHaveTextContent("Offline");
    expect(form.getByRole("tab", { name: "Windows PowerShell" })).toHaveAttribute("aria-selected", "true");
    await user.click(form.getByRole("button", { name: /Copy command for 1/ }));
    expect(await navigator.clipboard.readText()).toContain("$env:MULTICA_SERVER_URL = 'https://connected.example.test'");
    await user.click(form.getByRole("button", { name: /Copy command for 2/ }));
    expect(await navigator.clipboard.readText()).toContain("relay-r1");
    expect(await navigator.clipboard.readText()).toContain("Start-Process");
    await user.click(form.getByRole("tab", { name: /Linux/ }));
    await user.click(form.getByRole("button", { name: /Copy command for 1/ }));
    expect(await navigator.clipboard.readText()).toBe("curl -fsSL 'https://connected.example.test/api/cli/install.sh' | bash -s -- 'https://connected.example.test'");
    await user.click(form.getByRole("button", { name: /Copy command for 2/ }));
    expect(await navigator.clipboard.readText()).toContain("nohup");
    const method = form.getByRole("combobox", { name: /startup method/i });
    await user.selectOptions(method, "tmux");
    await user.click(form.getByRole("button", { name: /Copy command for 2/ }));
    expect(await navigator.clipboard.readText()).toBe("respawn-pane -k");
    await user.selectOptions(method, "foreground");
    expect(form.getByText(/Ctrl\+C/)).toHaveTextContent("--profile");
    await user.click(form.getByRole("button", { name: /Copy command for 2/ }));
    expect(await navigator.clipboard.readText()).toMatch(/multica" relay run$/);
    expect(form.queryByText(/relay register/)).toBeNull();
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [{ ...oldSite, upgrade: { ...oldSite.upgrade, target_release: "1.2.0" } }], can_manage: true });
    await qc.invalidateQueries();
    expect(await form.findByText(/Target release 1\.2\.0/)).toBeVisible();
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [{ ...site, upgrade: { status: "current", running_version: "1.2.0" } }], can_manage: true });
    await qc.invalidateQueries();
    expect(await screen.findByText("1.2.0")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /upgrade/i })).toBeNull();
  });

  it("offers instructions for legacy relays, hides ineligible rows, and requires HTTPS", async () => {
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [site,
      { ...site, id: "pending", status: "pending", upgrade: { status: "outdated" } },
      { ...site, id: "revoked", status: "revoked", upgrade: { status: "outdated" } },
    ], can_manage: true });
    const { user } = setup("http://connected.example.test");
    expect(await screen.findByText("Version unknown")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Upgrade available" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "View upgrade instructions" });
    trigger.focus();
    await user.keyboard("{Enter}");
    const form = within(screen.getByRole("dialog"));
    expect(form.getByRole("alert")).toHaveTextContent("HTTPS");
    expect(form.queryByRole("button", { name: /Copy command/ })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("creates a pending relay from only a name, then shows registration commands from the record", async () => {
    vi.mocked(api.registerWorkspaceRelay).mockResolvedValueOnce({
      id: "r2",
      enrollment_token: "enroll-once",
      expires_at: "2030-01-01T00:00:00Z",
    });
    const pendingSite = { ...site, id: "r2", name: "Spare", status: "pending" as const, platform: null, upgrade: undefined };
    const { user, qc } = setup();
    await user.click(await screen.findByRole("button", { name: "Register relay" }));
    const form = within(screen.getByRole("dialog", { name: "Register relay" }));
    expect(form.queryByRole("tab")).toBeNull();
    expect(form.queryByRole("button", { name: /Copy command/ })).toBeNull();
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [site, pendingSite], can_manage: true });
    await user.type(form.getByRole("textbox", { name: "Relay name" }), "Spare");
    await user.click(form.getByRole("button", { name: "Register relay" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Register relay" })).toBeNull());
    expect(api.registerWorkspaceRelay).toHaveBeenCalledWith("ws1", "Spare");
    await qc.invalidateQueries();
    const commandsButton = await screen.findByRole("button", { name: "View registration commands" });
    expect(commandsButton).toHaveAttribute("data-variant", "outline");
    await user.click(commandsButton);
    const commandsDialog = within(await screen.findByRole("dialog", { name: "Registration commands · Spare" }));
    expect(api.createWorkspaceRelayEnrollment).not.toHaveBeenCalled();
    expect(commandsDialog.getByDisplayValue("enroll-once")).toBeVisible();
    await user.click(commandsDialog.getByRole("button", { name: /Copy command for 1/ }));
    expect(await navigator.clipboard.readText()).toContain("install.sh' | bash -s -- 'https://connected.example.test'");
    await user.click(commandsDialog.getByRole("button", { name: /Copy command for 2/ }));
    expect(await navigator.clipboard.readText()).toContain("--profile 'relay-r2' relay register --server-url 'https://connected.example.test'");
    await user.click(commandsDialog.getByRole("button", { name: /Copy command for 3/ }));
    expect(await navigator.clipboard.readText()).toContain("nohup");
    await user.click(commandsDialog.getByRole("tab", { name: "Windows PowerShell" }));
    await user.click(commandsDialog.getByRole("button", { name: /Copy command for 1/ }));
    expect(await navigator.clipboard.readText()).toBe(`$env:MULTICA_SERVER_URL = 'https://connected.example.test'\nInvoke-RestMethod "$env:MULTICA_SERVER_URL/api/cli/install.ps1" | Invoke-Expression`);
    await user.click(commandsDialog.getByRole("button", { name: /Copy command for 2/ }));
    expect(await navigator.clipboard.readText()).toContain("& $exe --profile 'relay-r2' relay register");
    await user.click(commandsDialog.getByRole("button", { name: /Copy command for 3/ }));
    expect(await navigator.clipboard.readText()).toContain("Start-Process -FilePath $exe");
    await user.click(commandsDialog.getByRole("button", { name: "Copy registration code" }));
    expect(await navigator.clipboard.readText()).toBe("enroll-once");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByDisplayValue("enroll-once")).toBeNull(),
    );
    expect(qc.getMutationCache().getAll()).toHaveLength(0);
    expect(JSON.stringify(qc.getQueriesData({}))).not.toContain("enroll-once");
  });

  it("keeps the name after a failed registration and discards the dialog state on close", async () => {
    vi.mocked(api.registerWorkspaceRelay).mockRejectedValueOnce(new Error("Name in use"));
    const { user, qc } = setup();
    await user.click(await screen.findByRole("button", { name: "Register relay" }));
    const form = within(screen.getByRole("dialog"));
    const submit = form.getByRole("button", { name: "Register relay" });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute("data-variant", "outline");
    await user.type(form.getByRole("textbox", { name: "Relay name" }), "Spare");
    await user.click(submit);
    expect(await form.findByRole("alert")).toHaveTextContent("Name in use");
    expect(form.getByDisplayValue("Spare")).toBeVisible();
    await user.click(form.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(qc.getMutationCache().getAll()).toHaveLength(0);
    expect(JSON.stringify(qc.getQueriesData({}))).not.toContain("enroll-once");
  });

  it("issues a fresh code when viewing commands for an existing pending record and retries on failure", async () => {
    const pendingSite = { ...site, id: "pending", name: "Old pending", status: "pending" as const, platform: null, upgrade: undefined };
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [site, pendingSite], can_manage: true });
    vi.mocked(api.createWorkspaceRelayEnrollment)
      .mockRejectedValueOnce(new Error("Temporary failure"))
      .mockResolvedValueOnce({
        id: "pending",
        enrollment_token: "enroll-fresh",
        expires_at: "2030-01-01T00:00:00Z",
      });
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "View registration commands" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Registration commands · Old pending" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Temporary failure");
    await user.click(dialog.getByRole("button", { name: "Retry" }));
    expect(await dialog.findByDisplayValue("enroll-fresh")).toBeVisible();
    expect(api.createWorkspaceRelayEnrollment).toHaveBeenCalledWith("ws1", "pending");
    expect(api.createWorkspaceRelayEnrollment).toHaveBeenCalledTimes(2);
  });

  it("copies the selected station ID from the relay list", async () => {
    const id = "bc9e4885-7ab3-4970-9dbb-ce57cb9d26d4";
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({
      relays: [site, { ...site, id, name: "Backup" }],
      can_manage: true,
    });
    const { user } = setup();
    await user.click(
      await screen.findByRole("button", { name: "Copy relay ID for Backup" }),
    );
    expect(await navigator.clipboard.readText()).toBe(id);
    expect(
      screen.getByRole("link", { name: /View details.*Backup/ }),
    ).toBeVisible();
  });

  // The relay list is an owner/admin endpoint: a member's request is refused.
  it("never asks for the relay list as a member and says whom to ask", async () => {
    viewer.role = "member";
    setup();
    expect(await screen.findByRole("note")).toBeVisible();
    expect(screen.getByText(/A relay is a small program on a machine inside your network/)).toBeVisible();
    expect(screen.getByText(/Relays are managed by owners and admins/)).toBeVisible();
    // Neither that relays exist nor that none do.
    expect(screen.queryByText("No relays yet")).toBeNull();
    expect(screen.queryByText("Workshop")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Register relay" })).toBeNull();
    expect(api.listWorkspaceRelays).not.toHaveBeenCalled();
    expect(api.getWorkspaceRelayRouting).not.toHaveBeenCalled();
  });

  // No role after loading means the member list failed; the viewer may be an
  // admin, so the page must not tell them to ask one.
  it("offers a retry instead of the member explanation when the viewer's role is unknown", async () => {
    viewer.role = null;
    vi.mocked(api.listMembers).mockResolvedValue([]);
    setup();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load relay information.");
    expect(screen.queryByText(/Relays are managed by owners and admins/)).toBeNull();
    const calls = vi.mocked(api.listMembers).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(vi.mocked(api.listMembers).mock.calls.length).toBeGreaterThan(calls));
    expect(api.listWorkspaceRelays).not.toHaveBeenCalled();
  });

  it("still offers a retry when an admin's relay list fails to load", async () => {
    vi.mocked(api.listWorkspaceRelays).mockRejectedValue(new ApiError("Server error", 500, "Server error"));
    setup();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load relay information.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  });

  it("explains relays and teaches the registration step on an empty list", async () => {
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [], can_manage: true });
    const { user } = setup();
    expect(await screen.findByText("No relays yet")).toBeVisible();
    expect(screen.getByText(/A relay is a small program on a machine inside your network/)).toBeVisible();
    expect(screen.getByText(/run multica relay register and enter the one-time code/)).toBeVisible();
    const register = screen.getAllByRole("button", { name: "Register relay" });
    expect(register).toHaveLength(1);
    await user.click(register[0]!);
    expect(await screen.findByRole("dialog", { name: "Register relay" })).toBeVisible();
  });

  it("confirms a pause, then resumes the same relay from its details", async () => {
    const { user } = setup();
    const pause = await screen.findByRole("button", { name: /Pause · Workshop/ });
    await user.click(pause);
    let dialog = within(screen.getByRole("alertdialog"));
    expect(dialog.getByText(/new requests/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(api.setWorkspaceRelayPaused).not.toHaveBeenCalled();
    await user.click(pause);
    dialog = within(screen.getByRole("alertdialog"));
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [{ ...site, paused: true }], can_manage: true });
    await user.click(dialog.getByRole("button", { name: "Pause" }));
    expect(api.setWorkspaceRelayPaused).toHaveBeenCalledWith("ws1", site.id, true);
    await screen.findByRole("button", { name: /Resume · Workshop/ });
    await user.click(screen.getByRole("link", { name: /View details.*Workshop/ }));
    expect(screen.getByText("Paused")).toBeVisible();
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [site], can_manage: true });
    await user.click(screen.getByRole("button", { name: /Resume · Workshop/ }));
    await screen.findByRole("button", { name: /Pause · Workshop/ });
    expect(api.setWorkspaceRelayPaused).toHaveBeenLastCalledWith("ws1", site.id, false);
    expect(api.revokeWorkspaceRelay).not.toHaveBeenCalled();
  });

  it("requires the connected deployment’s HTTPS origin before issuing a code", async () => {
    const { user } = setup("http://unconfigured.example.test");
    await user.click(await screen.findByRole("button", { name: "Register relay" }));
    const form = within(screen.getByRole("dialog"));
    await user.type(form.getByRole("textbox", { name: "Relay name" }), "Host");
    expect(form.getByRole("button", { name: "Register relay" })).toBeDisabled();
    expect(form.getByRole("alert")).toHaveTextContent("HTTPS");
  });

  it("keeps a referenced record after a conflict and deletes it after confirmation", async () => {
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [{ ...site, status: "revoked" }], can_manage: true });
    vi.mocked(api.deleteWorkspaceRelay).mockRejectedValueOnce(new ApiError("Conflict", 409, "Conflict", {
      code: "relay_in_use", references: { git: 2, mcp: 1, servers: 3 },
    })).mockResolvedValueOnce(undefined);
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "Delete record" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(api.deleteWorkspaceRelay).not.toHaveBeenCalled();
    await user.click(screen.getByRole("link", { name: /View details.*Workshop/ }));
    await user.click(screen.getByRole("button", { name: "Delete record" }));
    const dialog = within(screen.getByRole("alertdialog"));
    await user.click(dialog.getByRole("button", { name: "Delete record" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Git connections: 2 · MCP servers: 1 · Servers: 3");
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [], can_manage: true });
    await user.click(dialog.getByRole("button", { name: "Delete record" }));
    expect(await screen.findByText("No relays yet")).toBeVisible();
    expect(api.deleteWorkspaceRelay).toHaveBeenCalledWith("ws1", site.id);
    expect(api.revokeWorkspaceRelay).not.toHaveBeenCalled();
  });

  it("waits for the delete request and closes a stale detail after a 404", async () => {
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [{ ...site, status: "revoked" }], can_manage: true });
    let reject!: (err: Error) => void;
    vi.mocked(api.deleteWorkspaceRelay).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const { user } = setup();
    await user.click(await screen.findByRole("link", { name: /View details.*Workshop/ }));
    await user.click(screen.getByRole("button", { name: "Delete record" }));
    const dialog = within(screen.getByRole("alertdialog"));
    await user.click(dialog.getByRole("button", { name: "Delete record" }));
    expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(dialog.getByRole("button", { busy: true })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Relays", hidden: true })).toHaveAttribute("href", "/acme/settings?tab=relays");
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [], can_manage: true });
    reject(new ApiError("Not found", 404, "Not found"));
    expect(await screen.findByText("No relays yet")).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("shows servers bound to the selected relay", async () => {
    vi.mocked(api.request).mockResolvedValue([
      {
        id: "s1",
        name: "Build",
        protocol: "ssh",
        host: "host",
        port: 22,
        relay_id: site.id,
      },
      {
        id: "s2",
        name: "Other",
        protocol: "sftp",
        host: "host",
        port: 22,
        relay_id: "other",
      },
    ]);
    const { user } = setup();
    await user.click(
      await screen.findByRole("link", { name: /View details.*Workshop/ }),
    );
    expect(await screen.findByText(/"trust_workspace_connections": false/)).toHaveTextContent("relay/resources.json");
    expect(await screen.findByText("SSH · Build")).toBeVisible();
    expect(screen.queryByText("SFTP · Other")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Access settings" }),
    ).toHaveAttribute("href", "/acme/settings?tab=servers");
  });

  it("revokes only after confirmation and refetches relay status", async () => {
    const { user } = setup();
    await user.click(
      await screen.findByRole("link", { name: /View details.*Workshop/ }),
    );
    await user.click(
      screen.getByRole("button", { name: "Revoke registration" }),
    );
    expect(api.revokeWorkspaceRelay).not.toHaveBeenCalled();
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({
      relays: [{ ...site, status: "revoked" }],
      can_manage: true,
    });
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Confirm revocation",
      }),
    );
    expect(await screen.findByText("Revoked")).toBeVisible();
    expect(api.revokeWorkspaceRelay).toHaveBeenCalledWith("ws1", site.id);
  });
});

describe("relay pool settings", () => {
  beforeEach(() => {
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [
      site, backup,
      { ...site, id: "r3", name: "Unavailable", status: "offline" },
      { ...site, id: "r4", name: "Retired", status: "revoked" },
    ], can_manage: true });
    vi.mocked(api.getWorkspaceRelayPool).mockResolvedValue({
      primary_relay_id: site.id,
      backup_relay_ids: [],
      configured: true,
      resources: [],
      stations: [{ id: site.id, name: site.name, role: "primary", status: "online", paused: false, lastSeenAt: "2026-01-01T05:00:00Z", latencyMs: 87, checkedAt: "2026-01-01T05:00:00Z" }],
    });
  });

  it("shows the pool primary with status, latency and latest health report", async () => {
    setup();
    expect(await screen.findByText("Online")).toBeVisible();
    expect(screen.getByText(/Latency 87 ms · Last health report/)).toBeVisible();
    expect(screen.queryByText(/GitLab · https:\/\/gl.example/)).toBeNull();
  });

  it("saves selected backups into the pool", async () => {
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "Configure" }));
    const dialog = within(screen.getByRole("dialog"));
    await user.click(dialog.getByRole("checkbox", { name: /Spare/ }));
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateWorkspaceRelayPool).toHaveBeenCalledWith("ws1", site.id, [backup.id]));
  });

  it("promotes an eligible backup to primary and keeps the old primary as a backup", async () => {
    vi.mocked(api.getWorkspaceRelayPool).mockResolvedValue({
      primary_relay_id: site.id, backup_relay_ids: [backup.id], configured: true, resources: [],
      stations: [
        { id: site.id, name: site.name, role: "primary", status: "online", paused: false, lastSeenAt: "2026-01-01T05:00:00Z", latencyMs: 87, checkedAt: "2026-01-01T05:00:00Z" },
        { id: backup.id, name: backup.name, role: "backup", status: "online", paused: false, lastSeenAt: "2026-01-01T05:00:00Z", latencyMs: 42, checkedAt: "2026-01-01T05:00:00Z" },
      ],
    });
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: /Make primary · Spare/ }));
    await waitFor(() => expect(api.updateWorkspaceRelayPool).toHaveBeenCalledWith("ws1", backup.id, [site.id]));
  });

  it("promotes an online backup while the old primary is offline and keeps it as a backup", async () => {
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [
      { ...site, status: "offline" },
      { ...backup, status: "online" },
    ], can_manage: true });
    vi.mocked(api.getWorkspaceRelayPool).mockResolvedValue({
      primary_relay_id: site.id, backup_relay_ids: [backup.id], configured: true, resources: [],
      stations: [
        { id: site.id, name: site.name, role: "primary", status: "offline", paused: false, lastSeenAt: "2026-01-01T05:00:00Z", latencyMs: 0, checkedAt: undefined },
        { id: backup.id, name: backup.name, role: "backup", status: "online", paused: false, lastSeenAt: "2026-01-01T05:00:00Z", latencyMs: 42, checkedAt: "2026-01-01T05:00:00Z" },
      ],
    });
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: /Make primary · Spare/ }));
    await waitFor(() => expect(api.updateWorkspaceRelayPool).toHaveBeenCalledWith("ws1", backup.id, [site.id]));
  });

  it("drops revoked stations when promoting a backup", async () => {
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [
      { ...site, status: "revoked" },
      { ...backup, status: "online" },
    ], can_manage: true });
    vi.mocked(api.getWorkspaceRelayPool).mockResolvedValue({
      primary_relay_id: site.id, backup_relay_ids: [backup.id], configured: true, resources: [],
      stations: [
        { id: site.id, name: site.name, role: "primary", status: "revoked", paused: false, lastSeenAt: undefined, latencyMs: 0, checkedAt: undefined },
        { id: backup.id, name: backup.name, role: "backup", status: "online", paused: false, lastSeenAt: "2026-01-01T05:00:00Z", latencyMs: 42, checkedAt: "2026-01-01T05:00:00Z" },
      ],
    });
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: /Make primary · Spare/ }));
    await waitFor(() => expect(api.updateWorkspaceRelayPool).toHaveBeenCalledWith("ws1", backup.id, []));
  });
});
