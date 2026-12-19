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
    setWorkspaceRelayPaused: vi.fn(),
    request: vi.fn(),
    registerWorkspaceRelay: vi.fn(),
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
const route = {
  resourceId: "service", name: "Search", kind: "mcp" as const, revision: "v1", relayId: site.id,
  authType: undefined, lastSwitch: undefined, lastUsed: undefined, boundRelayId: undefined,
  health: [{ relayId: site.id, status: "healthy" as const, inFlight: 3, latencyMs: 87, checkedAt: undefined }],
  fallbackIds: [] as string[],
};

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

  it("keeps the name after failure and discards the code when the registration dialog closes", async () => {
    vi.mocked(api.registerWorkspaceRelay)
      .mockRejectedValueOnce(new Error("Name in use"))
      .mockResolvedValueOnce({
        id: "r2",
        enrollment_token: "enroll-once",
        expires_at: "2030-01-01T00:00:00Z",
      });
    const { qc, user } = setup();
    await user.click(
      await screen.findByRole("button", { name: "Register relay" }),
    );
    const form = within(screen.getByRole("dialog"));
    await user.click(form.getByRole("button", { name: /Copy command for 1/ }));
    expect(await navigator.clipboard.readText()).toContain("install.sh' | bash -s -- 'https://connected.example.test'");
    const submit = form.getByRole("button", { name: "Register relay" });
    expect(submit).toBeDisabled();
    await user.type(form.getByRole("textbox", { name: "Relay name" }), "Spare");
    await user.click(submit);
    expect(await form.findByRole("alert")).toHaveTextContent("Name in use");
    expect(form.getByDisplayValue("Spare")).toBeVisible();
    await user.click(submit);
    expect(await form.findByDisplayValue("enroll-once")).toBeVisible();
    const commandCopy = () => form.getByRole("button", { name: /Copy command for 2/ });
    await user.click(commandCopy());
    expect(await navigator.clipboard.readText()).toContain("--profile 'relay-r2' relay register --server-url 'https://connected.example.test'");
    expect(await navigator.clipboard.readText()).not.toContain("enroll-once");
    await user.click(form.getByRole("button", { name: /Copy command for 3/ }));
    expect(await navigator.clipboard.readText()).toContain("nohup");
    await user.click(form.getByRole("tab", { name: "Windows PowerShell" }));
    await user.click(form.getByRole("button", { name: /Copy command for 1/ }));
    expect(await navigator.clipboard.readText()).toBe(`$env:MULTICA_SERVER_URL = 'https://connected.example.test'\nInvoke-RestMethod "$env:MULTICA_SERVER_URL/api/cli/install.ps1" | Invoke-Expression`);
    await user.click(commandCopy());
    expect(await navigator.clipboard.readText()).toContain("& $exe --profile 'relay-r2' relay register");
    await user.click(form.getByRole("button", { name: /Copy command for 3/ }));
    expect(await navigator.clipboard.readText()).toContain("Start-Process -FilePath $exe");
    await user.click(form.getByRole("button", { name: "Copy registration code" }));
    expect(await navigator.clipboard.readText()).toBe("enroll-once");
    await user.click(form.getByRole("button", { name: "I've saved it" }));
    await waitFor(() =>
      expect(screen.queryByDisplayValue("enroll-once")).toBeNull(),
    );
    expect(qc.getMutationCache().getAll()).toHaveLength(0);
    expect(JSON.stringify(qc.getQueriesData({}))).not.toContain("enroll-once");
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

describe("service relay selection", () => {
  beforeEach(() => {
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [
      site, backup,
      { ...site, id: "r3", name: "Unavailable", status: "offline" },
      { ...site, id: "r4", name: "Retired", status: "revoked" },
    ], can_manage: true });
    vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [route] });
  });

  it("shows the last successful relay without a switch and promotes only the reviewed backup", async () => {
    const usage = { relayId: site.id, at: "2026-01-01T05:00:00Z" };
    vi.mocked(api.listWorkspaceMcpServers).mockResolvedValue([{
      id: route.resourceId, workspace_id: "ws1", name: route.name, relay_id: site.id,
      personal_auth: true, transport: "http", created_at: usage.at, updated_at: usage.at,
    }]);
    vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [{
      ...route, fallbackIds: [backup.id], lastUsed: usage,
    }] });
    const { user } = setup();
    expect(await screen.findByText(/Last used · Workshop/)).toBeVisible();
    await user.click(screen.getByRole("link", { name: /View details.*Spare/ }));
    vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [{
      ...route, revision: "v2", relayId: backup.id, fallbackIds: [site.id], lastUsed: usage, boundRelayId: site.id,
    }] });
    await user.click(await screen.findByRole("button", { name: /Make primary · Spare/ }));
    expect(api.updateWorkspaceRelayRouting).toHaveBeenCalledWith("ws1", {
      resourceId: route.resourceId, kind: "mcp", revision: "v1", relayId: site.id,
      fallbackIds: [backup.id], promoteId: backup.id,
    }, undefined);
    expect(await screen.findByText(/Primary · Spare/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Access settings" })).toHaveAttribute("href", "/acme/settings?tab=mcp");
    expect(screen.getByText(/Last used · Workshop/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Configure · MCP/ }));
    expect(screen.getByRole("checkbox", { name: /Workshop/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(/restore .* as primary/i)).toBeVisible();
  });

  it("excludes paused, offline and unapproved relays from promotion", async () => {
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [
      site, { ...backup, paused: true }, { ...site, id: "r3", name: "Disconnected", status: "offline" },
      { ...site, id: "r4", name: "Unapproved" }, { ...site, id: "r5", name: "Maintenance", paused: true },
    ], can_manage: true });
    vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [{ ...route, fallbackIds: [backup.id, "r3"] }] });
    const { user } = setup();
    expect(await screen.findByText(/No successful requests/)).toBeVisible();
    expect(screen.getByText(/Backup · Spare · Paused/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Make primary/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Configure · MCP/ }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByRole("checkbox", { name: /Maintenance/ })).toBeNull();
    expect(dialog.getByRole("checkbox", { name: /Unapproved/ })).toBeVisible();
  });

  it("saves only explicitly selected online backups, shows health and switch history, and can return to fixed routing", async () => {
    const { user } = setup();
    await screen.findByText("Fixed");
    expect(screen.getByText(/Workshop · Reachable · 87 ms/)).toHaveTextContent("Active requests · 3");
    const configure = await screen.findByRole("button", { name: /Configure · MCP · Search/ });
    await user.click(configure);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/may receive credentials/)).toBeVisible();
    const submit = dialog.getByRole("button", { name: "Save" });
    expect(submit).toBeDisabled();
    expect(dialog.getAllByRole("checkbox")).toHaveLength(1);
    await user.click(dialog.getByRole("checkbox", { name: /Spare/ }));
    expect(api.updateWorkspaceRelayRouting).not.toHaveBeenCalled();
    vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [{
      ...route, revision: "v2", fallbackIds: [backup.id],
      lastSwitch: { from: site.id, to: backup.id, at: "2026-01-01T00:00:00Z" },
    }] });
    await user.click(submit);
    expect(api.updateWorkspaceRelayRouting).toHaveBeenCalledWith("ws1", {
      resourceId: route.resourceId, kind: "mcp", revision: "v1", relayId: site.id, fallbackIds: [backup.id],
    }, undefined);
    expect(await screen.findByText("Automatic")).toBeVisible();
    expect(screen.getByText(/Last switch · Workshop → Spare/)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(configure);
    const removal = within(screen.getByRole("dialog"));
    await user.click(removal.getByRole("checkbox", { name: /Spare/ }));
    await user.click(removal.getByRole("button", { name: "Save" }));
    expect(api.updateWorkspaceRelayRouting).toHaveBeenLastCalledWith("ws1", expect.objectContaining({
      revision: "v2", fallbackIds: [],
    }), undefined);
  });

  it("requires fresh approval when a different admin changes the binding", async () => {
    const { user, qc } = setup();
    await user.click(await screen.findByRole("button", { name: /Configure · MCP/ }));
    await user.click(screen.getByRole("checkbox", { name: /Spare/ }));
    vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [{ ...route, revision: "v2" }] });
    await qc.invalidateQueries();
    expect(await screen.findByRole("alert")).toHaveTextContent(/connection changed/i);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(api.updateWorkspaceRelayRouting).not.toHaveBeenCalled();
  });

  it("limits new approvals to eight and explains a relay that is no longer eligible", async () => {
    const stations = Array.from({ length: 9 }, (_, n) => ({ ...site, id: `relay-${n}`, name: `Site ${n}` }));
    vi.mocked(api.listWorkspaceRelays).mockResolvedValue({ relays: [site, ...stations], can_manage: true });
    vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [{
      ...route, fallbackIds: stations.slice(0, 7).map((station) => station.id),
    }] });
    vi.mocked(api.updateWorkspaceRelayRouting).mockRejectedValueOnce(new ApiError("restricted", 400, "Bad request"));
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: /Configure · MCP/ }));
    await user.click(screen.getByRole("checkbox", { name: /Site 7/ }));
    expect(screen.getByRole("checkbox", { name: /Site 8/ })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/allowed to access this service/);
    expect(screen.getByRole("checkbox", { name: /Site 7/ })).toBeChecked();
  });

  it("requires a masked server password before adding a trusted station", async () => {
    vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [{
      ...route, kind: "server", authType: "password",
    }] });
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: /Configure · Servers/ }));
    await user.click(screen.getByRole("checkbox", { name: /Spare/ }));
    const input = screen.getByLabelText(/Password/);
    expect(input).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(api.updateWorkspaceRelayRouting).not.toHaveBeenCalled();
    await user.type(input, "test password");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(api.updateWorkspaceRelayRouting).toHaveBeenCalledWith("ws1", expect.objectContaining({
      kind: "server", fallbackIds: [backup.id],
    }), "test password");
  });

  it("checks a new server backup without caching the supplied key and clears it after a failed attempt", async () => {
    vi.mocked(api.getWorkspaceRelayRouting).mockResolvedValue({ resources: [{
      ...route, kind: "server", authType: "private_key", fallbackIds: ["r3"],
    }] });
    vi.mocked(api.updateWorkspaceRelayRouting).mockRejectedValueOnce(new ApiError("private detail", 422, "Failed"));
    const { user, qc } = setup();
    await user.click(await screen.findByRole("button", { name: /Configure · Servers/ }));
    await user.click(screen.getByRole("checkbox", { name: /Unavailable/ }));
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: /Spare/ }));
    const input = screen.getByRole("textbox", { name: /Private key/ });
    const value = "synthetic\nmultiline key\n";
    fireEvent.change(input, { target: { value } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(api.updateWorkspaceRelayRouting).toHaveBeenCalledWith("ws1", expect.objectContaining({
      kind: "server", fallbackIds: [backup.id],
    }), value);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Could not verify access/);
    expect(input).toHaveValue("");
    expect(qc.getMutationCache().getAll()).toHaveLength(0);
    expect(JSON.stringify(qc.getQueriesData({}))).not.toContain("synthetic");
    await user.click(screen.getByRole("checkbox", { name: /Spare/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(api.updateWorkspaceRelayRouting).toHaveBeenLastCalledWith("ws1", expect.objectContaining({
      kind: "server", fallbackIds: [],
    }), undefined);
  });
});
