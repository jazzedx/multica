import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithI18n } from "../../test/i18n";

const mockConnect = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
const mockRotate = vi.hoisted(() => vi.fn());
const mockDelete = vi.hoisted(() => vi.fn());
const mockTestConnection = vi.hoisted(() => vi.fn());
const listing = vi.hoisted(() => ({
  current: {
    connections: [] as {
      id: string;
      provider: "forgejo" | "gitea" | "gitlab";
      instance_url: string;
      account_login: string;
      relay_id?: string;
    }[],
    configured: true,
    can_manage: true,
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: string[] }) => {
    const data = options.queryKey.at(-1) === "relays"
      ? { relays: [{ id: "r1", name: "Workshop", status: "online" }] } : listing.current;
    return { data, refetch: async () => ({ data }) };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  queryOptions: <T,>(opts: T) => opts,
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/api", () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
  api: {
    connectVCS: mockConnect,
    updateVCSRouting: mockUpdate,
    rotateVCSWebhook: mockRotate,
    deleteVCSConnection: mockDelete,
    testVCSConnection: mockTestConnection,
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { VCSConnectionRows } from "./code-vcs";

const CONNECTION = {
  id: "vcs-1",
  provider: "gitea" as const,
  instance_url: "https://git.acme.dev",
  account_login: "bot",
};

beforeEach(() => {
  vi.clearAllMocks();
  listing.current = { connections: [], configured: true, can_manage: true };
});

describe("VCSConnectionRows", () => {
  it("connects an instance from a dialog and then shows the one-time webhook secret", async () => {
    mockConnect.mockResolvedValue({
      ...CONNECTION,
      webhook_url: "https://api.example/webhooks/vcs/vcs-1",
      webhook_path: "/webhooks/vcs/vcs-1",
      webhook_secret: "s3cret",
    });
    const user = userEvent.setup();
    renderWithI18n(<VCSConnectionRows />);

    await user.click(screen.getByRole("button", { name: "Connect" }));
    const form = await screen.findByRole("dialog");
    await user.type(within(form).getByLabelText("Instance URL"), " https://git.acme.dev ");
    await user.type(within(form).getByLabelText("Access token"), "tok");
    await user.click(within(form).getByRole("button", { name: "Connect" }));

    await waitFor(() =>
      expect(mockConnect).toHaveBeenCalledWith("ws-1", {
        provider: "forgejo",
        instance_url: "https://git.acme.dev",
        auth_mode: "fixed",
        access_token: "tok",
      }),
    );
    const webhook = await screen.findByRole("dialog", { name: /Finish setup/ });
    expect(within(webhook).getByDisplayValue("s3cret")).toBeInTheDocument();
    await user.click(within(webhook).getByRole("button", { name: "I've saved it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("changes an existing GitLab connection to a personal relay identity without rewriting its token", async () => {
    listing.current.connections = [{ ...CONNECTION, provider: "gitlab" }];
    const user = userEvent.setup();
    renderWithI18n(<VCSConnectionRows />);
    await user.click(screen.getByRole("button", { name: /Actions for/ }));
    await user.click(screen.getByRole("menuitem", { name: "Access settings" }));
    await user.click(screen.getByRole("combobox", { name: "Relay" }));
    await user.click(await screen.findByRole("option", { name: /Workshop/ }));
    expect(screen.getByText(/bind code host connections here/i)).toBeVisible();
    await user.click(screen.getByRole("radio", { name: "Initiator’s own token" }));
    expect(screen.queryByText(/bind code host connections here/i)).toBeNull();
    expect(screen.getByText(/Settings → Identity/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith("ws-1", "vcs-1", { relay_id: "r1", auth_mode: "personal" }));
  });

  it("connects a direct Gitea instance that acts as each initiator without a shared token", async () => {
    mockConnect.mockResolvedValue({ ...CONNECTION, webhook_url: "", webhook_path: "/webhooks/vcs/vcs-1", webhook_secret: "s3cret" });
    const user = userEvent.setup();
    renderWithI18n(<VCSConnectionRows />);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    const form = await screen.findByRole("dialog");
    await user.click(within(form).getByRole("combobox", { name: "Provider" }));
    await user.click(await screen.findByRole("option", { name: "Gitea" }));
    await user.type(within(form).getByLabelText("Instance URL"), "https://git.acme.dev");
    await user.click(within(form).getByRole("radio", { name: "Initiator’s own token" }));
    expect(within(form).queryByLabelText("Access token")).toBeNull();
    await user.click(within(form).getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(mockConnect).toHaveBeenCalledWith("ws-1", { provider: "gitea", instance_url: "https://git.acme.dev", auth_mode: "personal" }),
    );
  });

  it("tests a connected instance with its stored credential and reports the account", async () => {
    mockTestConnection.mockResolvedValue("probe-user");
    listing.current.connections = [CONNECTION];
    const user = userEvent.setup();
    renderWithI18n(<VCSConnectionRows />);

    await user.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(mockTestConnection).toHaveBeenCalledWith("ws-1", "vcs-1"));
    expect(await screen.findByText("Connected as probe-user")).toBeInTheDocument();
  });

  it("surfaces a rejected token when the connection test fails", async () => {
    const ApiError = (await import("@multica/core/api")).ApiError;
    mockTestConnection.mockRejectedValue(new ApiError("the code host rejected the token", 400, ""));
    listing.current.connections = [CONNECTION];
    const user = userEvent.setup();
    renderWithI18n(<VCSConnectionRows />);

    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("the code host rejected the token");
  });

  it("does not offer copy or repository browsing on connected rows", () => {
    const id = "14cb6c64-e146-4525-b527-692d8f73a17f";
    listing.current.connections = [
      { ...CONNECTION, id, provider: "gitlab", relay_id: "r1" },
      { ...CONNECTION, id: "direct", provider: "gitlab", instance_url: "https://direct.example" },
      { ...CONNECTION, id: "other", relay_id: "r1", instance_url: "https://other.example" },
    ];
    renderWithI18n(<VCSConnectionRows />);

    expect(screen.queryAllByRole("button", { name: /Copy resource ID/ })).toHaveLength(0);
    expect(screen.queryAllByRole("button", { name: /Browse repositories/ })).toHaveLength(0);
  });

  it("lists connected instances with their actions", async () => {
    listing.current.connections = [CONNECTION];
    const user = userEvent.setup();
    renderWithI18n(<VCSConnectionRows />);

    expect(screen.getByText("Gitea · https://git.acme.dev")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Actions for https://git.acme.dev" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Regenerate webhook" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Disconnect" })).toBeInTheDocument();
    // Another instance can still be added.
    expect(screen.getByRole("button", { name: "Connect another" })).toBeInTheDocument();
  });

  it("explains the missing server key instead of offering a dead connect", () => {
    listing.current.configured = false;
    renderWithI18n(<VCSConnectionRows />);

    expect(screen.getByText("MULTICA_VCS_SECRET_KEY")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
  });

  it("asks members to contact an admin when nothing is connected", () => {
    listing.current.can_manage = false;
    renderWithI18n(<VCSConnectionRows />);

    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.getByText(/Ask a workspace admin/)).toBeInTheDocument();
  });
});
