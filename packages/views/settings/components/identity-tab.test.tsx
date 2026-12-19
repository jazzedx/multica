// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { api, ApiError } from "@multica/core/api";
import enSettings from "../../locales/en/settings.json";
import { IdentityTab } from "./identity-tab";

vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: {
    poissonAccountConfigured: vi.fn(),
    listCodeHostIdentities: vi.fn(),
    bindCodeHostIdentity: vi.fn(),
    unbindCodeHostIdentity: vi.fn(),
    removeCodeHostIdentity: vi.fn(),
  },
}));
vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "test-member" }, status: "authenticated" };
  return { useAuthStore: (select: (s: typeof state) => unknown) => select(state) };
});
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => ({role: "member"}) }));
vi.mock("./relay-access", () => ({ RelayRouteName: ({ relayId }: { relayId?: string }) => relayId ?? "Direct connection" }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function setup() {
  render(<IdentityTab />, {
    wrapper: ({ children }) => (
      <I18nProvider locale="en" resources={{ en: { settings: enSettings } }}>
        <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
      </I18nProvider>
    ),
  });
}

const GITEA = { connection_id: "conn-1", relay_id: "hidden-station", provider: "gitea" as const, instance_url: "https://git.example.test", bound: false };

it("binds the member's own code host token without displaying it", async () => {
  vi.mocked(api.poissonAccountConfigured).mockResolvedValue(false);
  vi.mocked(api.listCodeHostIdentities)
    .mockResolvedValueOnce([GITEA])
    .mockResolvedValue([{ ...GITEA, bound: true, login: "alice" }]);
  vi.mocked(api.bindCodeHostIdentity).mockResolvedValue("alice");
  setup();
  expect(await screen.findByText("Gitea · https://git.example.test")).toBeVisible();
  expect(screen.getByText(enSettings.identity.not_bound)).toBeVisible();
  expect(screen.getByText(enSettings.poisson.description)).toBeVisible();
  expect(screen.queryByText("hidden-station")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: enSettings.identity.bind }));
  const dialog = await screen.findByRole("dialog");
  const input = within(dialog).getByLabelText<HTMLInputElement>(enSettings.identity.token_label);
  expect(input.type).toBe("password");
  fireEvent.change(input, { target: { value: "synthetic-token" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

  await waitFor(() => expect(api.bindCodeHostIdentity).toHaveBeenCalledWith("ws-1", "conn-1", "synthetic-token"));
  expect(await screen.findByText(/Acts as alice/)).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.body.textContent).not.toContain("synthetic-token");
});

it("explains a rejected token and keeps the dialog open", async () => {
  vi.mocked(api.poissonAccountConfigured).mockResolvedValue(true);
  vi.mocked(api.listCodeHostIdentities).mockResolvedValue([GITEA]);
  vi.mocked(api.bindCodeHostIdentity).mockRejectedValue(new ApiError("private detail", 400, ""));
  setup();
  fireEvent.click(await screen.findByRole("button", { name: enSettings.identity.bind }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(enSettings.identity.token_label), { target: { value: "synthetic-token" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(enSettings.identity.token_rejected);
  expect(document.body.textContent).not.toContain("private detail");
});

it("unbinds a token bound in another workspace after confirmation", async () => {
  vi.mocked(api.poissonAccountConfigured).mockResolvedValue(false);
  vi.mocked(api.listCodeHostIdentities)
    .mockResolvedValueOnce([{ provider: "gitlab", instance_url: "https://gitlab.example.test", bound: true, login: "alice" }])
    .mockResolvedValue([]);
  setup();
  expect(await screen.findByText(enSettings.identity.other_workspace, { exact: false })).toBeVisible();
  expect(screen.queryByRole("button", { name: enSettings.identity.rebind })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: enSettings.identity.unbind }));
  expect(api.removeCodeHostIdentity).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: enSettings.identity.confirm_unbind }));
  await waitFor(() => expect(api.removeCodeHostIdentity).toHaveBeenCalledWith("https://gitlab.example.test"));
  expect(await screen.findByText(enSettings.identity.empty)).toBeVisible();
});
