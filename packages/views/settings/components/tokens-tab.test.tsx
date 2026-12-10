// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { api } from "@multica/core/api";
import enSettings from "../../locales/en/settings.json";
import { TokensTab } from "./tokens-tab";

vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: {
    listPersonalAccessTokens: vi.fn(),
    listDaemonCredentials: vi.fn(),
    revokePersonalAccessToken: vi.fn(),
    revokeDaemonCredential: vi.fn(),
    createPersonalAccessToken: vi.fn(),
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const created = "2026-12-01T00:00:00Z";
const token = (id: string, name: string, source?: "manual" | "cli" | "desktop") => ({
  id,
  name,
  token_prefix: "mul_abcd1234",
  expires_at: null,
  last_used_at: null,
  created_at: created,
  source,
});

function setup() {
  render(<TokensTab />, {
    wrapper: ({ children }) => (
      <I18nProvider locale="en" resources={{ en: { settings: enSettings } }}>
        {children}
      </I18nProvider>
    ),
  });
}

function section(title: string) {
  return screen.getByRole("heading", { name: title }).closest("section")!;
}

it("lists manual tokens apart from the ones daemons and the CLI created", async () => {
  vi.mocked(api.listPersonalAccessTokens).mockResolvedValue([
    token("t-1", "My script"),
    token("t-2", "CLI (agent-08)", "cli"),
    token("t-3", "Multica Desktop", "desktop"),
  ]);
  vi.mocked(api.listDaemonCredentials).mockResolvedValue([
    { id: "d-1", daemon_id: "daemon-1", profile: "", device_name: "agent-08", created_at: created, last_used_at: null },
  ]);
  setup();

  await screen.findByText("My script");
  const manual = section(enSettings.tokens.manual_section_title);
  const auto = section(enSettings.tokens.auto_section_title);
  expect(within(manual).getByText("My script")).toBeVisible();
  expect(within(manual).queryByText("CLI (agent-08)")).toBeNull();
  expect(within(auto).getByText("CLI (agent-08)")).toBeVisible();
  expect(within(auto).getByText("Multica Desktop")).toBeVisible();
  expect(within(auto).getByText("agent-08")).toBeVisible();
  expect(within(auto).getByText(enSettings.tokens.source_badge.daemon)).toBeVisible();
});

it("warns about the machine before disconnecting a daemon", async () => {
  vi.mocked(api.listPersonalAccessTokens).mockResolvedValue([]);
  vi.mocked(api.listDaemonCredentials).mockResolvedValue([
    { id: "d-1", daemon_id: "daemon-1", profile: "", device_name: "agent-08", created_at: created, last_used_at: null },
  ]);
  vi.mocked(api.revokeDaemonCredential).mockResolvedValue();
  setup();

  fireEvent.click(await screen.findByRole("button", { name: "Revoke agent-08" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText(enSettings.tokens.revoke_daemon_title)).toBeVisible();
  expect(within(dialog).getByText(/The daemon on agent-08 disconnects at once/)).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: enSettings.tokens.revoke_daemon_confirm }));
  await waitFor(() => expect(api.revokeDaemonCredential).toHaveBeenCalledWith("d-1"));
  expect(api.revokePersonalAccessToken).not.toHaveBeenCalled();
});

it("explains what revoking a CLI sign-in token affects", async () => {
  vi.mocked(api.listPersonalAccessTokens).mockResolvedValue([token("t-2", "CLI (agent-08)", "cli")]);
  vi.mocked(api.listDaemonCredentials).mockResolvedValue([]);
  setup();

  fireEvent.click(await screen.findByRole("button", { name: "Revoke CLI (agent-08)" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText(/created automatically when the CLI signed in/)).toBeVisible();
});
