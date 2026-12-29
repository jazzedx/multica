import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../locales/en/common.json";
import enSettings from "../locales/en/settings.json";
import zhSettings from "../locales/zh-Hans/settings.json";
import enApps from "../apps/locales/en.json";

const mockApi = vi.hoisted(() => ({
  getSiteAppInfo: vi.fn(),
  connectSiteApp: vi.fn(),
  getAppsOverview: vi.fn(),
  listWorkspaceRelayChoices: vi.fn(),
  listWorkspaceRelays: vi.fn(),
}));

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: mockApi,
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: (_type: string, id: string) => id }),
}));
vi.mock("./use-viewer-apps-overview", () => ({
  useViewerAppsOverview: () => ({ agent_apps: [] }),
}));

import { ApiError } from "@multica/core/api";
import { ConnectSiteAppDialog } from "./connect-site-app-dialog";

const copy = enSettings.connected_apps.site_connect;
const modes = enSettings.relays;
const relay = (id: string, status = "online", extra = {}) => ({ id, name: `relay-${id}`, status, platform: null, last_seen_at: null, ...extra });
const info = (relayId?: string, mode?: string) => ({
  slug: "ones",
  name: "Ones",
  default_site: "https://ones.example.test",
  existing: {
    id: "conn-1", toolkit_slug: "ones", status: "active", connected_at: "", last_used_at: null,
    metadata: { account_name: "alice", site_url: "https://ones.example.test", ...(relayId ? { relay_id: relayId } : {}), ...(mode ? { connection_mode: mode } : {}) },
  },
});

function setup({ saved = null as unknown, relays = [] as unknown[] } = {}) {
  mockApi.getSiteAppInfo.mockResolvedValue(saved ?? { ...info(), existing: null });
  mockApi.listWorkspaceRelayChoices.mockResolvedValue({ relays });
}

function renderDialog(locale: "en" | "zh-Hans" = "en", slug = "ones", name = "Ones") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const ui = (open: boolean) => (
    <QueryClientProvider client={qc}>
      <I18nProvider
        locale={locale}
        resources={{ en: { common: enCommon, settings: enSettings }, "zh-Hans": { common: enCommon, settings: zhSettings } }}
      >
        <ConnectSiteAppDialog open={open} onOpenChange={vi.fn()} slug={slug} name={name} />
      </I18nProvider>
    </QueryClientProvider>
  );
  const view = render(ui(true));
  return { reopen: () => { view.rerender(ui(false)); view.rerender(ui(true)); } };
}

const modeSelect = () => screen.findByRole("combobox", { name: copy.relay_toggle });

async function pickMode(label: string) {
  const user = userEvent.setup();
  await user.click(await modeSelect());
  await user.click(await screen.findByRole("option", { name: label }));
}

async function submit(button: string) {
  fireEvent.change(screen.getByLabelText(copy.username_label), { target: { value: "alice" } });
  fireEvent.change(screen.getByLabelText(copy.password_label), { target: { value: "pw" } });
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalled());
  return mockApi.connectSiteApp.mock.calls[0]?.[1];
}

describe("ConnectSiteAppDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getAppsOverview.mockResolvedValue({ catalog_mode: "all", can_manage: true, team: [], personal: [], agent_apps: [] });
    mockApi.connectSiteApp.mockResolvedValue({ connection: info().existing });
  });

  it("opens a new connection in relay mode when a relay is available", async () => {
    setup({ relays: [relay("a")] });
    renderDialog();
    expect(await modeSelect()).toHaveTextContent(modes.mode_relay);
    expect(await submit(copy.connect)).toMatchObject({ connection_mode: "relay", relay_id: "a" });
  });

  it.each([
    ["no relay", []],
    ["only an offline relay", [relay("a", "offline")]],
  ])("opens a new connection as direct with %s", async (_name, relays) => {
    setup({ relays });
    renderDialog();
    expect(await modeSelect()).toHaveTextContent(modes.mode_direct);
    expect(await submit(copy.connect)).toMatchObject({ connection_mode: "direct" });
  });

  it("keeps a direct connection direct when re-authorised", async () => {
    setup({ saved: info(), relays: [relay("a")] });
    renderDialog();
    expect(await modeSelect()).toHaveTextContent(modes.mode_direct);
    expect(await submit(copy.reauthorize)).toMatchObject({ connection_mode: "direct" });
  });

  it("lets the member switch between relay and direct", async () => {
    setup({ saved: info("a", "relay"), relays: [relay("a"), relay("b")] });
    renderDialog();
    expect(await modeSelect()).toHaveTextContent(modes.mode_relay);
    await pickMode(modes.mode_direct);
    expect(await submit(copy.reauthorize)).toMatchObject({ connection_mode: "direct" });
  });

  it("disables relay modes when no relay is usable", async () => {
    setup({ saved: info("a", "relay"), relays: [relay("a", "offline")] });
    renderDialog();
    expect(await modeSelect()).toHaveTextContent(modes.mode_relay);
    expect(screen.getByText(copy.relay_none)).toBeVisible();
    await pickMode(modes.mode_direct);
    expect(await submit(copy.reauthorize)).toMatchObject({ connection_mode: "direct" });
  });

  it("reads the saved account again on every opening", async () => {
    setup({ saved: info("a", "relay"), relays: [relay("a")] });
    const { reopen } = renderDialog();
    expect(await modeSelect()).toHaveTextContent(modes.mode_relay);
    mockApi.getSiteAppInfo.mockResolvedValue(info());
    reopen();
    await waitFor(async () => expect(await modeSelect()).toHaveTextContent(modes.mode_direct));
  });

  it.each([
    ["relay_offline", enApps.site.errors.relay_offline],
    ["ones_captcha_required", enApps.site.errors.ones_captcha_required],
    ["site_address_invalid", "Ones only connects to https://ones.example.test. Enter that address."],
    ["membership_required", "You are no longer a full member of this workspace, so the Ones account was not saved."],
    ["some_future_code", enApps.site.errors.connect_failed.replace("{{app}}", "Ones")],
    [undefined, enApps.site.errors.connect_failed.replace("{{app}}", "Ones")],
  ])("explains a failure with code %s without the server's text", async (code, message) => {
    setup({ saved: info() });
    mockApi.connectSiteApp.mockRejectedValue(new ApiError("raw server text", 502, "Bad Gateway", { code }));
    renderDialog();
    await modeSelect();
    await submit(copy.reauthorize);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText(/raw server text/)).toBeNull();
  });

  it("uses the saved personal account without asking for the password again", async () => {
    setup({
      saved: { ...info(), existing: null, personal_account: { configured: true, username: "domain-user" } },
      relays: [],
    });
    renderDialog();
    const toggle = await screen.findByRole("switch", { name: copy.use_personal_account });
    expect(toggle).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalled());
    expect(mockApi.connectSiteApp.mock.calls[0]?.[1]).toMatchObject({
      username: "domain-user", password: "", use_personal_account: true,
    });
  });

  it("submits only the ONES MCP token from an explicit option", async () => {
    setup({ saved: { ...info(), existing: null, personal_account: { configured: true, username: "alice" } }, relays: [relay("a")] });
    renderDialog();
    await modeSelect();
    fireEvent.click(screen.getByRole("switch", { name: enApps.site.ones_token_mode }));
    const token = screen.getByLabelText(enApps.site.ones_mcp_token_label);
    expect(token).toHaveAttribute("type", "password");
    fireEvent.change(token, { target: { value: "fixture-grant" } });
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalledWith("ones", {
      site_url: info().default_site, username: "", password: "", ones_mcp_token: "fixture-grant",
      connection_mode: "relay", relay_id: "a",
    }));
  });

  it("submits a personal API key without the MCP token", async () => {
    setup({ saved: { ...info(), existing: null }, relays: [relay("a")] });
    renderDialog();
    await modeSelect();
    fireEvent.click(screen.getByRole("switch", { name: enApps.site.ones_token_mode }));
    fireEvent.change(screen.getByLabelText(enApps.site.ones_api_key_label), { target: { value: "fixture-api-key" } });
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalledWith("ones", {
      site_url: info().default_site, username: "", password: "", ones_api_key: "fixture-api-key",
      connection_mode: "relay", relay_id: "a",
    }));
  });

  it("submits both personal tokens when both are filled", async () => {
    setup({ saved: { ...info(), existing: null }, relays: [relay("a")] });
    renderDialog();
    await modeSelect();
    fireEvent.click(screen.getByRole("switch", { name: enApps.site.ones_token_mode }));
    fireEvent.change(screen.getByLabelText(enApps.site.ones_mcp_token_label), { target: { value: "fixture-grant" } });
    fireEvent.change(screen.getByLabelText(enApps.site.ones_api_key_label), { target: { value: "fixture-api-key" } });
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalledWith("ones", {
      site_url: info().default_site, username: "", password: "",
      ones_mcp_token: "fixture-grant", ones_api_key: "fixture-api-key",
      connection_mode: "relay", relay_id: "a",
    }));
  });

  it("submits a Confluence personal access token", async () => {
    setup({
      saved: {
        slug: "confluence", name: "Confluence", default_site: "https://wiki.example.test",
        existing: null, personal_account: { configured: true, username: "alice" },
      },
      relays: [],
    });
    renderDialog("en", "confluence", "Confluence");
    fireEvent.click(await screen.findByRole("switch", { name: enApps.site.confluence_token_mode }));
    const token = screen.getByLabelText(enApps.site.confluence_pat_label);
    expect(token).toHaveAttribute("type", "password");
    fireEvent.change(token, { target: { value: "fixture-pat" } });
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalledWith("confluence", {
      site_url: "https://wiki.example.test", username: "", password: "", confluence_pat: "fixture-pat",
      connection_mode: "direct",
    }));
  });

  it("forces relay mode for a token connection", async () => {
    setup({ saved: info("a", "direct"), relays: [relay("a")] });
    renderDialog();
    await modeSelect();
    fireEvent.click(screen.getByRole("switch", { name: enApps.site.ones_token_mode }));
    fireEvent.change(screen.getByLabelText(enApps.site.ones_mcp_token_label), { target: { value: "fixture-grant" } });
    fireEvent.click(screen.getByRole("button", { name: copy.reauthorize }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalledWith("ones", expect.objectContaining({ connection_mode: "relay" })));
  });
});
