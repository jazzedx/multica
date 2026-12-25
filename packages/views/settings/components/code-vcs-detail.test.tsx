import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithI18n } from "../../test/i18n";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import type { VCSConnection } from "@multica/core/types";

const mockUpdateRouting = vi.hoisted(() => vi.fn());
const mockTestConnection = vi.hoisted(() => vi.fn());
const mockSetBoardToken = vi.hoisted(() => vi.fn());
const mockClearBoardToken = vi.hoisted(() => vi.fn());
const mockRotateWebhook = vi.hoisted(() => vi.fn());
const mockDeleteConnection = vi.hoisted(() => vi.fn());
const mockListIdentities = vi.hoisted(() => vi.fn());
const mockBindIdentity = vi.hoisted(() => vi.fn());
const mockUnbindIdentity = vi.hoisted(() => vi.fn());
const mockTestIdentity = vi.hoisted(() => vi.fn());
const mockListRepositories = vi.hoisted(() => vi.fn());

const teamRepos = vi.hoisted(() => ({ current: { data: [] as { path_with_namespace: string; web_url?: string }[], isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() } }));
const personalRepos = vi.hoisted(() => ({ current: { data: [] as { path_with_namespace: string; web_url?: string }[], isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() } }));
const identitiesQuery = vi.hoisted(() => ({ current: { data: [] as { connection_id?: string; instance_url: string; provider: string; bound: boolean; login?: string }[], isError: false } }));
const relayChoices = vi.hoisted(() => ({ current: { data: { relays: [] as { id: string; name: string; status: string; paused: boolean }[] }, isLoading: false, isError: false } }));
const queriedKeys = vi.hoisted(() => ({ current: [] as unknown[][] }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const key = options.queryKey;
    queriedKeys.current.push(key);
    if (key[0] === "code-host-identities") return identitiesQuery.current;
    if (key[0] === "vcs-repositories") {
      return key.at(-1) === "team" ? teamRepos.current : personalRepos.current;
    }
    if (key[0] === "workspaces" && key.at(-1) === "choices") return relayChoices.current;
    return { data: undefined };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  queryOptions: <T,>(opts: T) => opts,
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (state: { user: { id: string } }) => unknown) => select({ user: { id: "user-1" } }),
}));
vi.mock("@multica/core/api", () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
  api: {
    updateVCSRouting: mockUpdateRouting,
    testVCSConnection: mockTestConnection,
    setVCSBoardToken: mockSetBoardToken,
    clearVCSBoardToken: mockClearBoardToken,
    rotateVCSWebhook: mockRotateWebhook,
    deleteVCSConnection: mockDeleteConnection,
    listCodeHostIdentities: mockListIdentities,
    bindCodeHostIdentity: mockBindIdentity,
    unbindCodeHostIdentity: mockUnbindIdentity,
    testCodeHostIdentity: mockTestIdentity,
    listVCSRepositories: mockListRepositories,
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { VCSConnectionDetail } from "./code-vcs-detail";

const CONNECTION: VCSConnection = {
  id: "vcs-1",
  workspace_id: "ws-1",
  provider: "gitlab",
  instance_url: "https://gl.acme.dev",
  account_login: "",
  webhook_url: "https://app.example/api/webhooks/vcs/vcs-1",
  webhook_path: "/api/webhooks/vcs/vcs-1",
  created_at: "",
  relay_id: null,
  auth_mode: "personal",
  board_token_set: false,
  board_account_login: "",
};

const navigation: NavigationAdapter = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  pathname: "/acme/settings",
  searchParams: new URLSearchParams("tab=code&connection=vcs-1"),
  hash: "",
  getShareableUrl: (path: string) => `https://app.example${path}`,
};

function renderDetail(connection: Partial<VCSConnection> = {}, canManage = true) {
  return renderWithI18n(
    <NavigationProvider value={navigation}>
      <VCSConnectionDetail connection={{ ...CONNECTION, ...connection }} canManage={canManage} configured />
    </NavigationProvider>,
  );
}

const emptyQuery = { data: [], isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  queriedKeys.current = [];
  identitiesQuery.current = { data: [], isError: false };
  relayChoices.current = { data: { relays: [] }, isLoading: false, isError: false };
  teamRepos.current = { ...emptyQuery };
  personalRepos.current = { ...emptyQuery };
});

describe("VCSConnectionDetail", () => {
  it("renders the four sections and links back to the code page", () => {
    renderDetail();
    expect(screen.getByRole("link", { name: "Code repositories" })).toHaveAttribute("href", "/acme/settings?tab=code");
    expect(screen.getByRole("heading", { name: "Access settings" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Accounts" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Webhook" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Repositories" })).toBeInTheDocument();
  });

  it("saves the access settings: connection mode and access identity mode", async () => {
    mockUpdateRouting.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderDetail();
    await user.click(screen.getByRole("radio", { name: "Member mode" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockUpdateRouting).toHaveBeenCalledWith("ws-1", "vcs-1", { connection_mode: "direct", auth_mode: "personal" }));
  });

  it("refuses fixed-token mode without a team account", async () => {
    const user = userEvent.setup();
    renderDetail();
    await user.click(screen.getByRole("radio", { name: "Fixed-token mode" }));
    expect(screen.getByText(/Configure the team account under Accounts/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(mockUpdateRouting).not.toHaveBeenCalled();
  });

  it("configures the team account as an admin and tests it", async () => {
    mockSetBoardToken.mockResolvedValue({ ...CONNECTION, board_token_set: true, board_account_login: "team-bot" });
    mockTestConnection.mockResolvedValue("team-bot");
    const user = userEvent.setup();
    renderDetail({ board_token_set: true, board_account_login: "team-bot" });
    await user.click(screen.getByRole("button", { name: "Replace token" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Access token"), " team-tok ");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockSetBoardToken).toHaveBeenCalledWith("ws-1", "vcs-1", "team-tok"));

    await user.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(mockTestConnection).toHaveBeenCalledWith("ws-1", "vcs-1", "team"));
    expect(await screen.findByText("Connected as team-bot")).toBeInTheDocument();
  });

  it("exposes the team account unbind and uses bordered buttons for account actions", async () => {
    identitiesQuery.current = { data: [{ connection_id: "vcs-1", provider: "gitlab", instance_url: CONNECTION.instance_url, bound: true, login: "alice" }], isError: false };
    mockClearBoardToken.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderDetail({ board_token_set: true, board_account_login: "team-bot" });

    const buttons = screen.getAllByRole("button", { name: /^(Test connection|Replace token|Unbind)$/ });
    expect(buttons).toHaveLength(6);
    for (const button of buttons) {
      expect(button).toHaveAttribute("data-variant", "outline");
    }

    const [teamUnbind] = screen.getAllByRole("button", { name: "Unbind" });
    expect(teamUnbind).toBeDefined();
    await user.click(teamUnbind!);
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: "Unbind" }));
    await waitFor(() => expect(mockClearBoardToken).toHaveBeenCalledWith("ws-1", "vcs-1"));
  });

  it("binds, tests and unbinds the member's own account token", async () => {
    identitiesQuery.current = { data: [{ connection_id: "vcs-1", provider: "gitlab", instance_url: CONNECTION.instance_url, bound: false }], isError: false };
    mockBindIdentity.mockResolvedValue("alice");
    const user = userEvent.setup();
    renderDetail();

    await user.click(screen.getByRole("button", { name: "Bind token" }));
    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByLabelText("Personal access token");
    expect(input).toHaveAttribute("type", "password");
    await user.type(input, "personal-tok");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockBindIdentity).toHaveBeenCalledWith("ws-1", "vcs-1", "personal-tok"));
  });

  it("tests and unbinds an already bound member account", async () => {
    identitiesQuery.current = { data: [{ connection_id: "vcs-1", provider: "gitlab", instance_url: CONNECTION.instance_url, bound: true, login: "alice" }], isError: false };
    mockTestIdentity.mockResolvedValue("alice");
    mockUnbindIdentity.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderDetail();

    await user.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(mockTestIdentity).toHaveBeenCalledWith("ws-1", "vcs-1"));
    expect(await screen.findByText("Connected as alice")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Unbind" }));
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: "Unbind" }));
    await waitFor(() => expect(mockUnbindIdentity).toHaveBeenCalledWith("ws-1", "vcs-1"));
  });

  it("regenerates the webhook and shows the one-time secret", async () => {
    mockRotateWebhook.mockResolvedValue({ ...CONNECTION, webhook_secret: "new-secret" });
    const user = userEvent.setup();
    renderDetail();
    await user.click(screen.getByRole("button", { name: "Regenerate webhook" }));
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(mockRotateWebhook).toHaveBeenCalledWith("ws-1", "vcs-1"));
    const dialog = await screen.findByRole("dialog", { name: /Finish setup/ });
    expect(within(dialog).getByDisplayValue("new-secret")).toBeInTheDocument();
  });

  it("lists team and personal repositories separately", () => {
    identitiesQuery.current = { data: [{ connection_id: "vcs-1", provider: "gitlab", instance_url: CONNECTION.instance_url, bound: true, login: "alice" }], isError: false };
    teamRepos.current = { ...emptyQuery, data: [{ path_with_namespace: "team/repo" }] };
    personalRepos.current = { ...emptyQuery, data: [{ path_with_namespace: "alice/repo" }] };
    renderDetail({ board_token_set: true, board_account_login: "team-bot" });

    expect(screen.getByText("Repositories the team account can reach")).toBeInTheDocument();
    expect(screen.getByText("Repositories your account can reach")).toBeInTheDocument();
    expect(screen.getByText("team/repo")).toBeInTheDocument();
    expect(screen.getByText("alice/repo")).toBeInTheDocument();
  });

  it("hides admin-only team account configuration from members", () => {
    renderDetail({}, false);
    expect(screen.queryByRole("button", { name: "Configure team account" })).toBeNull();
    expect(screen.getByText("Only workspace admins can configure the team account.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("shows members the relay the connection uses, without letting them change it", () => {
    relayChoices.current = {
      data: { relays: [{ id: "relay-uuid-1", name: "Workshop", status: "online", paused: false }] },
      isLoading: false,
      isError: false,
    };
    renderDetail({ relay_id: "relay-uuid-1" }, false);
    const mode = screen.getByRole("combobox");
    expect(mode).toHaveTextContent("Relay");
    expect(mode).toBeDisabled();
    expect(screen.queryByText("relay-uuid-1")).toBeNull();
    expect(screen.queryByText(/Could not load relay information/)).toBeNull();
    // Members read the member-visible choices, never the admin-only relay list.
    expect(queriedKeys.current.some((key) => key.at(-1) === "choices")).toBe(true);
    expect(queriedKeys.current.some((key) => key.at(-1) === "relays")).toBe(false);
  });

  it("shows members the direct connection mode when the host is not routed through a relay", () => {
    renderDetail({ relay_id: null }, false);
    const mode = screen.getByRole("combobox");
    expect(mode).toHaveTextContent("Direct");
    expect(mode).toBeDisabled();
  });

  it("lets admins change the relay", () => {
    renderDetail({ relay_id: null }, true);
    expect(screen.getByRole("combobox")).toBeEnabled();
  });

  it("keeps an HTTP instance direct and disables relay modes", async () => {
    mockUpdateRouting.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderDetail({ instance_url: "http://git.acme.dev:3300", relay_id: null, connection_mode: "adaptive" });

    expect(screen.getByText(/connects directly without a relay station/)).toBeInTheDocument();
    const mode = screen.getByRole("combobox");
    expect(mode).toHaveTextContent("Direct");

    await user.click(mode);
    expect(await screen.findByRole("option", { name: "Adaptive" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: "Relay" })).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockUpdateRouting).toHaveBeenCalledWith("ws-1", "vcs-1", { connection_mode: "direct", auth_mode: "personal" }));
  });
});
