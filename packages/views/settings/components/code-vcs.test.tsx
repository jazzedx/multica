import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithI18n } from "../../test/i18n";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";

const mockConnect = vi.hoisted(() => vi.fn());
const listing = vi.hoisted(() => ({
  current: {
    connections: [] as {
      id: string;
      provider: "forgejo" | "gitea" | "gitlab";
      instance_url: string;
      account_login: string;
      relay_id?: string;
      auth_mode?: string;
      board_token_set?: boolean;
      board_account_login?: string;
    }[],
    configured: true,
    can_manage: true,
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: listing.current }),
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
  api: { connectVCS: mockConnect },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { VCSConnectionRows } from "./code-vcs";

const CONNECTION = {
  id: "vcs-1",
  provider: "gitea" as const,
  instance_url: "https://git.acme.dev",
  account_login: "bot",
};

const navigation: NavigationAdapter = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  pathname: "/acme/settings",
  searchParams: new URLSearchParams("tab=code"),
  hash: "",
  getShareableUrl: (path: string) => `https://app.example${path}`,
};

function renderRows() {
  return renderWithI18n(
    <NavigationProvider value={navigation}>
      <VCSConnectionRows />
    </NavigationProvider>,
  );
}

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
    renderRows();

    await user.click(screen.getByRole("button", { name: "Connect" }));
    const form = await screen.findByRole("dialog");
    await user.type(within(form).getByLabelText("Instance URL"), " https://git.acme.dev ");
    await user.click(within(form).getByRole("button", { name: "Connect" }));

    await waitFor(() =>
      expect(mockConnect).toHaveBeenCalledWith("ws-1", {
        provider: "forgejo",
        instance_url: "https://git.acme.dev",
        auth_mode: "personal",
        connection_mode: "adaptive",
      }),
    );
    const webhook = await screen.findByRole("dialog", { name: /Finish setup/ });
    expect(within(webhook).getByDisplayValue("s3cret")).toBeInTheDocument();
    await user.click(within(webhook).getByRole("button", { name: "I've saved it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("connects a direct Gitea instance from a simplified form", async () => {
    mockConnect.mockResolvedValue({ ...CONNECTION, webhook_url: "", webhook_path: "/webhooks/vcs/vcs-1", webhook_secret: "s3cret" });
    const user = userEvent.setup();
    renderRows();
    await user.click(screen.getByRole("button", { name: "Connect" }));
    const form = await screen.findByRole("dialog");
    await user.click(within(form).getByRole("combobox", { name: "Provider" }));
    await user.click(await screen.findByRole("option", { name: "Gitea" }));
    await user.type(within(form).getByLabelText("Instance URL"), "https://git.acme.dev");
    await user.click(within(form).getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(mockConnect).toHaveBeenCalledWith("ws-1", { provider: "gitea", instance_url: "https://git.acme.dev", auth_mode: "personal", connection_mode: "adaptive" }),
    );
  });

  it("opens each connected instance's detail page instead of inline actions", () => {
    listing.current.connections = [CONNECTION];
    renderRows();

    const link = screen.getByRole("link", { name: /Gitea · https:\/\/git.acme.dev/ });
    expect(link).toHaveAttribute("href", "/acme/settings?tab=code&connection=vcs-1");
    expect(screen.getByText("Member mode")).toBeInTheDocument();
    expect(screen.getByText("Not configured")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Actions for/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Connect another" })).toBeInTheDocument();
  });

  it("shows fixed-token mode and a configured team account on the row summary", () => {
    listing.current.connections = [
      { ...CONNECTION, auth_mode: "fixed", board_token_set: true, board_account_login: "board-reader" },
    ];
    renderRows();
    expect(screen.getByText("Fixed-token mode")).toBeInTheDocument();
    expect(screen.getByText("Configured")).toBeInTheDocument();
  });

  it("explains the missing server key instead of offering a dead connect", () => {
    listing.current.configured = false;
    renderRows();

    expect(screen.getByText("MULTICA_VCS_SECRET_KEY")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
  });

  it("hides connect from members and asks them to contact an admin", () => {
    listing.current.can_manage = false;
    renderRows();

    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.getByText(/Ask a workspace admin/)).toBeInTheDocument();
  });
});
