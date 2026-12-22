import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import enSettings from "../locales/en/settings.json";
import enBilling from "../locales/en/billing.json";

const { mockConnectApp, mockOpenExternal, platformState } = vi.hoisted(() => ({
  mockConnectApp: vi.fn(),
  mockOpenExternal: vi.fn(),
  platformState: { desktop: false },
}));

vi.mock("@multica/core/api", () => ({
  api: {
    connectApp: mockConnectApp,
    getAppsOverview: vi.fn().mockResolvedValue({
      catalog_mode: "all",
      allowed_toolkits: [],
      team_connections: [],
      personal_connections: [],
      agent_apps: [],
    }),
  },
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: () => "Agent" }),
}));

vi.mock("@multica/core/auth", () => ({
  useAuthStore: (selector: (s: { user: { id: string } | null }) => unknown) =>
    selector({ user: { id: "user-1" } }),
}));

vi.mock("../navigation", () => ({
  useNavigation: () => ({
    pathname: "/acme/apps",
    search: "",
    searchParams: new URLSearchParams(),
    hash: "",
    push: vi.fn(),
    replace: vi.fn(),
  }),
  currentPath: ({ pathname, search }: { pathname: string; search?: string }) =>
    `${pathname}${search ? `?${search}` : ""}`,
}));

vi.mock("../platform", () => ({
  isDesktopShell: () => platformState.desktop,
  openExternal: mockOpenExternal,
}));

vi.mock("./connect-lark-app-dialog", () => ({ ConnectLarkAppDialog: () => <p>lark dialog</p> }));
vi.mock("./connect-dingtalk-app-dialog", () => ({ ConnectDingTalkAppDialog: () => <p>dingtalk dialog</p> }));
vi.mock("./connect-site-app-dialog", () => ({ ConnectSiteAppDialog: () => <p>site dialog</p> }));

import { api } from "@multica/core/api";
import { ConnectAppDialog } from "./connect-app-dialog";

function renderDialog(onOpenChange = vi.fn(), slug = "gmail", name = "Gmail") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider
        locale="en"
        resources={{ en: { settings: enSettings, billing: enBilling } }}
      >
        <ConnectAppDialog
          open
          onOpenChange={onOpenChange}
          scope="personal"
          slug={slug}
          name={name}
        />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("ConnectAppDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    platformState.desktop = false;
    mockConnectApp.mockResolvedValue({ redirect_url: "https://oauth.example.test" });
  });

  it("omits the desktop flag on web", async () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: enSettings.connected_apps.disclosure.continue }));

    await waitFor(() => {
      expect(mockConnectApp).toHaveBeenCalledWith("personal", "gmail", "/acme/apps", undefined);
    });
    expect(mockOpenExternal).toHaveBeenCalledWith("https://oauth.example.test", {
      webTarget: "same-tab",
    });
  });

  it("passes desktop: true and closes the dialog on Desktop", async () => {
    platformState.desktop = true;
    const onOpenChange = vi.fn();
    renderDialog(onOpenChange);

    fireEvent.click(screen.getByRole("button", { name: enSettings.connected_apps.disclosure.continue }));

    await waitFor(() => {
      expect(mockConnectApp).toHaveBeenCalledWith("personal", "gmail", "/acme/apps", {
        desktop: true,
      });
    });
    expect(mockOpenExternal).toHaveBeenCalledWith("https://oauth.example.test", {
      webTarget: "same-tab",
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  const overview = { catalog_mode: "all" as const, can_manage: false, team: [], personal: [], agent_apps: [] };
  const continueButton = () => screen.findByRole("button", { name: enSettings.connected_apps.disclosure.continue });

  it.each([["feishu", "lark dialog"], ["dingtalk", "dingtalk dialog"], ["ones", "site dialog"]])(
    "opens the native dialog for %s only where the server connects it itself",
    async (slug, dialog) => {
      vi.mocked(api.getAppsOverview).mockResolvedValue({ ...overview, native_apps: [slug] });
      const enabled = renderDialog(undefined, slug, slug);
      expect(await screen.findByText(dialog)).toBeInTheDocument();
      enabled.unmount();

      vi.mocked(api.getAppsOverview).mockResolvedValue({ ...overview, native_apps: [] });
      const disabled = renderDialog(undefined, slug, slug);
      fireEvent.click(await continueButton());
      await waitFor(() => expect(mockConnectApp).toHaveBeenCalledWith("personal", slug, "/acme/apps", undefined));
      expect(screen.queryByText(dialog)).not.toBeInTheDocument();
      disabled.unmount();

      // Older servers do not say, and an unreachable overview cannot.
      vi.mocked(api.getAppsOverview).mockResolvedValue(overview);
      const older = renderDialog(undefined, slug, slug);
      expect(await screen.findByText(dialog)).toBeInTheDocument();
      older.unmount();
      vi.mocked(api.getAppsOverview).mockRejectedValue(new Error("down"));
      renderDialog(undefined, slug, slug);
      expect(await screen.findByText(dialog)).toBeInTheDocument();
    },
  );
});
