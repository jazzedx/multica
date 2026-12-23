import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../locales/en/common.json";
import enSettings from "../locales/en/settings.json";
import zhSettings from "../locales/zh-Hans/settings.json";
import enApps from "../apps/locales/en.json";
import zhApps from "../apps/locales/zh-Hans.json";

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
const relay = (id: string, status = "online", extra = {}) => ({ id, name: `relay-${id}`, status, platform: null, last_seen_at: null, ...extra });
const info = (relayId?: string) => ({
  slug: "ones",
  name: "Ones",
  default_site: "https://ones.example.test",
  existing: {
    id: "conn-1", toolkit_slug: "ones", status: "active", connected_at: "", last_used_at: null,
    metadata: { account_name: "alice", site_url: "https://ones.example.test", ...(relayId ? { relay_id: relayId } : {}) },
  },
});

function setup({ saved = null as unknown, relays = [] as unknown[] } = {}) {
  mockApi.getSiteAppInfo.mockResolvedValue(saved ?? { ...info(), existing: null });
  mockApi.listWorkspaceRelayChoices.mockResolvedValue({ relays });
}

function renderDialog(locale: "en" | "zh-Hans" = "en") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const ui = (open: boolean) => (
    <QueryClientProvider client={qc}>
      <I18nProvider
        locale={locale}
        resources={{ en: { common: enCommon, settings: enSettings }, "zh-Hans": { common: enCommon, settings: zhSettings } }}
      >
        <ConnectSiteAppDialog open={open} onOpenChange={vi.fn()} slug="ones" name="Ones" />
      </I18nProvider>
    </QueryClientProvider>
  );
  const view = render(ui(true));
  return { reopen: () => { view.rerender(ui(false)); view.rerender(ui(true)); } };
}

const relaySwitch = () => screen.findByRole("switch", { name: copy.relay_toggle });
const relaySelect = () => screen.queryByRole("combobox", { name: copy.relay_select_label });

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

  it("keeps forwarding turned off when an account that used a relay is re-authorised", async () => {
    setup({ saved: info("a"), relays: [relay("a"), relay("b")] });
    renderDialog();
    const toggle = await relaySwitch();
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(await submit(copy.reauthorize)).toMatchObject({ use_relay: false, relay_id: undefined });
  });

  it("keeps the relay the member switches to", async () => {
    setup({ saved: info("a"), relays: [relay("a"), relay("b", "offline")] });
    renderDialog();
    await relaySwitch();
    expect(relaySelect()).toHaveTextContent("relay-a · Online");
    const user = userEvent.setup();
    await user.click(relaySelect()!);
    await user.click(await screen.findByRole("option", { name: "relay-b · Offline" }));
    await waitFor(() => expect(relaySelect()).toHaveTextContent("relay-b"));
    expect(await submit(copy.reauthorize)).toMatchObject({ use_relay: true, relay_id: "b" });
  });

  it("does not move a direct connection to a relay", async () => {
    setup({ saved: info(), relays: [relay("a")] });
    renderDialog();
    expect(await relaySwitch()).not.toBeChecked();
    expect(await submit(copy.reauthorize)).toMatchObject({ use_relay: false });
  });

  it("lets a member pick a relay through the member-visible choices list", async () => {
    setup({ relays: [relay("a", "online", { platform: undefined, last_seen_at: undefined })] });
    renderDialog();
    expect(await relaySwitch()).toBeChecked();
    expect(relaySelect()).toHaveTextContent("relay-a");
    expect(mockApi.listWorkspaceRelayChoices).toHaveBeenCalledWith("ws-1");
    expect(mockApi.listWorkspaceRelays).not.toHaveBeenCalled();
  });

  it("uses the first online relay for a new connection", async () => {
    setup({ relays: [relay("a", "offline"), relay("p", "online", { paused: true }), relay("b"), relay("r", "revoked")] });
    renderDialog();
    expect(await relaySwitch()).toBeChecked();
    expect(relaySelect()).toHaveTextContent("relay-b");
  });

  it.each([
    ["no relay", []],
    ["only an offline relay", [relay("a", "offline")]],
  ])("opens a new connection as a direct one with %s", async (_name, relays) => {
    setup({ relays });
    renderDialog();
    expect(await relaySwitch()).not.toBeChecked();
    expect(screen.queryByText(copy.relay_none)).toBeNull();
    expect(await submit(copy.connect)).toMatchObject({ use_relay: false });
  });

  it("asks for another relay when the saved one was revoked", async () => {
    setup({ saved: info("a"), relays: [relay("a", "revoked"), relay("b")] });
    renderDialog();
    expect(await relaySwitch()).toBeChecked();
    expect(screen.getByText(enApps.site.relay_gone)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(copy.password_label), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: copy.reauthorize }));
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.relay_required);
    expect(mockApi.connectSiteApp).not.toHaveBeenCalled();
  });

  it("keeps the saved relay when the relay list cannot be read", async () => {
    setup({ saved: info("a") });
    mockApi.listWorkspaceRelayChoices.mockRejectedValue(new Error("boom"));
    renderDialog();
    expect(await relaySwitch()).toBeChecked();
    expect(relaySelect()).toHaveTextContent(enApps.site.relay_saved);
    expect(await submit(copy.reauthorize)).toMatchObject({ use_relay: true, relay_id: "a" });
  });

  it("reads the saved account again on every opening", async () => {
    setup({ saved: info("a"), relays: [relay("a")] });
    const { reopen } = renderDialog();
    expect(await relaySwitch()).toBeChecked();
    mockApi.getSiteAppInfo.mockResolvedValue(info());
    reopen();
    await waitFor(async () => expect(await relaySwitch()).not.toBeChecked());
  });

  it("offers a retry instead of a form that forgot the relay", async () => {
    setup({ saved: info("a"), relays: [relay("a")] });
    mockApi.getSiteAppInfo.mockRejectedValueOnce(new Error("boom"));
    renderDialog();
    expect(await screen.findByText(enApps.site.load_failed)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: enApps.site.retry }));
    expect(await relaySwitch()).toBeChecked();
  });

  it("translates the relay status", async () => {
    setup({ saved: info("a"), relays: [relay("a", "offline")] });
    renderDialog("zh-Hans");
    expect(await screen.findByRole("combobox")).toHaveTextContent(`relay-a · ${zhApps.site.relay_status.offline}`);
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
    await relaySwitch();
    await submit(copy.reauthorize);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText(/raw server text/)).toBeNull();
  });

  it("says the password is stored and which way it is sent", async () => {
    setup({ relays: [relay("a")] });
    renderDialog();
    await relaySwitch();
    expect(screen.getByText(enApps.site.ones_description)).toHaveTextContent(/encrypts your credentials/);
    expect(screen.getByText(enApps.site.relay_hint)).toHaveTextContent(/password is sent to the relay station/);
  });

  it("uses the saved personal account without asking for the password again", async () => {
    setup({
      saved: { ...info(), existing: null, personal_account: { configured: true, username: "domain-user" } },
      relays: [],
    });
    renderDialog();
    const toggle = await screen.findByRole("switch", { name: copy.use_personal_account });
    expect(toggle).toBeChecked();
    expect(screen.getByLabelText(copy.username_label)).toHaveValue("domain-user");
    expect(screen.getByLabelText(copy.username_label)).toHaveAttribute("readonly");
    expect(screen.getByLabelText(copy.password_label)).toBeDisabled();
    expect(screen.getByLabelText(copy.password_label)).toHaveAttribute("placeholder", copy.saved_password_placeholder);
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalled());
    expect(mockApi.connectSiteApp.mock.calls[0]?.[1]).toMatchObject({
      username: "domain-user",
      password: "",
      use_personal_account: true,
    });
  });

  it("lets the member switch to entering another account", async () => {
    setup({
      saved: { ...info(), existing: null, personal_account: { configured: true, username: "domain-user" } },
      relays: [],
    });
    renderDialog();
    const toggle = await screen.findByRole("switch", { name: copy.use_personal_account });
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(screen.getByLabelText(copy.username_label)).not.toBeDisabled();
    expect(screen.getByLabelText(copy.username_label)).toHaveValue("domain-user");
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.credentials_required);
    expect(mockApi.connectSiteApp).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(copy.username_label), { target: { value: "other" } });
    fireEvent.change(screen.getByLabelText(copy.password_label), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalled());
    const body = mockApi.connectSiteApp.mock.calls[0]?.[1];
    expect(body).toMatchObject({ username: "other", password: "pw" });
    expect(body.use_personal_account).toBeUndefined();
  });

  it("keeps manual entry when the saved connection used another account", async () => {
    setup({
      saved: {
        ...info(),
        existing: { ...info().existing, metadata: { account_name: "someone-else", site_url: "https://ones.example.test" } },
        personal_account: { configured: true, username: "domain-user" },
      },
      relays: [],
    });
    renderDialog();
    const toggle = await screen.findByRole("switch", { name: copy.use_personal_account });
    expect(toggle).not.toBeChecked();
    expect(screen.getByLabelText(copy.username_label)).toHaveValue("someone-else");
    fireEvent.change(screen.getByLabelText(copy.password_label), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: copy.reauthorize }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalled());
    const body = mockApi.connectSiteApp.mock.calls[0]?.[1];
    expect(body).toMatchObject({ username: "someone-else", password: "pw" });
    expect(body.use_personal_account).toBeUndefined();
  });

  it("explains a missing personal account without the server's text", async () => {
    setup({
      saved: { ...info(), existing: null, personal_account: { configured: true, username: "domain-user" } },
      relays: [],
    });
    mockApi.connectSiteApp.mockRejectedValue(new ApiError("raw server text", 400, "", { code: "personal_account_missing" }));
    renderDialog();
    await screen.findByRole("switch", { name: copy.use_personal_account });
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    expect(await screen.findByRole("alert")).toHaveTextContent(enApps.site.errors.personal_account_missing);
    expect(screen.queryByText(/raw server text/)).toBeNull();
  });

  it("submits only the ONES token and the selected relay after explicit opt-in", async () => {
    setup({ saved: { ...info(), existing: null, personal_account: { configured: true, username: "alice" } }, relays: [relay("a")] });
    renderDialog();
    await relaySwitch();
    fireEvent.click(screen.getByRole("switch", { name: enApps.site.ones_token_mode }));
    expect(screen.queryByLabelText(copy.password_label)).toBeNull();
    const token = screen.getByLabelText(enApps.site.ones_token_label);
    expect(token).toHaveAttribute("type", "password");
    fireEvent.change(token, { target: { value: "fixture-grant" } });
    fireEvent.click(screen.getByRole("button", { name: copy.connect }));
    await waitFor(() => expect(mockApi.connectSiteApp).toHaveBeenCalledWith("ones", {
      site_url: info().default_site, username: "", password: "", ones_mcp_token: "fixture-grant",
      use_relay: true, relay_id: "a",
    }));
  });

  it("requires a relay and a fresh token when renewing a token connection", async () => {
    const saved = info("a");
    setup({ saved: { ...saved, existing: { ...saved.existing, metadata: { ...saved.existing.metadata, auth_mode: "ones_mcp_token" } } }, relays: [relay("a")] });
    renderDialog();
    const toggle = await relaySwitch();
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByLabelText(enApps.site.ones_token_label)).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: copy.reauthorize }));
    expect(await screen.findByRole("alert")).toHaveTextContent(enApps.site.errors.ones_token_invalid);
    expect(mockApi.connectSiteApp).not.toHaveBeenCalled();
  });

  // A general failure must not blame the password alone.
  it("names every usual cause when the sign-in fails without a known reason", () => {
    expect(enApps.site.errors.connect_failed).toMatch(/password.*verification code.*unreachable.*server log/);
    expect(zhApps.site.errors.connect_failed).toMatch(/密码.*验证码.*访问不到.*服务器日志/);
  });
});
