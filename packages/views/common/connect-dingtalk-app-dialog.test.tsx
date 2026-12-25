import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../locales/en/common.json";
import enSettings from "../locales/en/settings.json";
import { ConnectDingTalkAppDialog } from "./connect-dingtalk-app-dialog";

const mockApi = vi.hoisted(() => ({
  getDingTalkAppInfo: vi.fn(),
  saveDingTalkManualApp: vi.fn(),
  beginDingTalkAppAuth: vi.fn(),
  pollDingTalkAppAuth: vi.fn(),
  getAppsOverview: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({ api: mockApi }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: (_type: string, id: string) => id }),
}));
vi.mock("./use-viewer-apps-overview", () => ({
  useViewerAppsOverview: () => ({ agent_apps: [] }),
}));

function renderDialog(props?: Partial<React.ComponentProps<typeof ConnectDingTalkAppDialog>>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en" resources={{ en: { common: enCommon, settings: enSettings } }}>
        <ConnectDingTalkAppDialog
          open
          onOpenChange={vi.fn()}
          scope="personal"
          name="DingTalk"
          {...props}
        />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("ConnectDingTalkAppDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getAppsOverview.mockResolvedValue({
      catalog_mode: "all",
      can_manage: true,
      team: [],
      personal: [],
      agent_apps: [],
    });
    mockApi.getDingTalkAppInfo.mockResolvedValue({ existing_app: null });
  });

  it("walks disclosure -> DingTalk QR device flow", async () => {
    mockApi.beginDingTalkAppAuth.mockResolvedValue({
      session_token: "tok-dt",
      verification_url: "https://login.dingtalk.com/oauth2/device/verify.htm?user_code=ABCD-EFGH",
      user_code: "ABCD-EFGH",
      expires_in: 900,
      interval: 5,
      auth_mode: "mcp_cli",
      client_id: "dingmbw5n9ktkkbbjv3g",
    });

    renderDialog();
    expect(screen.getByText(/DingTalk's official CLI client/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => {
      expect(mockApi.beginDingTalkAppAuth).toHaveBeenCalledWith("personal");
    });
    expect(await screen.findByText("Scan with DingTalk to authorize")).toBeTruthy();
    expect(screen.getByText(/ABCD-EFGH/)).toBeTruthy();
  });

  it("supports manual AppKey / AppSecret entry before authorization", async () => {
    mockApi.saveDingTalkManualApp.mockResolvedValue({
      status: "ready",
      app_id: "ding_manual_1",
      auth_mode: "manual_app",
    });
    mockApi.beginDingTalkAppAuth.mockResolvedValue({
      session_token: "tok-dt-2",
      verification_url: "https://login.dingtalk.com/oauth2/device/verify.htm?user_code=MAN1",
      user_code: "MAN1",
      expires_in: 900,
      interval: 5,
      auth_mode: "manual_app",
      client_id: "ding_manual_1",
    });

    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: /self-built app/i }));
    fireEvent.click(screen.getByRole("button", { name: /continue/i }));
    expect(screen.getByRole("alert")).toHaveTextContent("Please enter both AppKey and AppSecret.");
    expect(mockApi.saveDingTalkManualApp).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("AppKey"), { target: { value: "ding_manual_1" } });
    fireEvent.change(screen.getByLabelText("AppSecret"), { target: { value: "sec_manual_1" } });
    fireEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => {
      expect(mockApi.saveDingTalkManualApp).toHaveBeenCalledWith("personal", "ding_manual_1", "sec_manual_1");
      expect(mockApi.beginDingTalkAppAuth).toHaveBeenCalledWith("personal");
    });
    expect(await screen.findByText("Authorize DingTalk")).toBeTruthy();
  });

  it("starts authorization immediately with initialStep='auth'", async () => {
    mockApi.beginDingTalkAppAuth.mockResolvedValue({
      session_token: "tok-dt-3",
      verification_url: "https://login.dingtalk.com/oauth2/device/verify.htm?user_code=RE1",
      user_code: "RE1",
      expires_in: 900,
      interval: 5,
      auth_mode: "mcp_cli",
      client_id: "dingmbw5n9ktkkbbjv3g",
    });

    renderDialog({ initialStep: "auth" });
    await waitFor(() => {
      expect(mockApi.beginDingTalkAppAuth).toHaveBeenCalledWith("personal");
    });
    expect(await screen.findByText("Authorize DingTalk")).toBeTruthy();
  });
});
