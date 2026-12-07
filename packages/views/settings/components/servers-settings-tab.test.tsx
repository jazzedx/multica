import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@multica/core/api/client";
import { renderWithI18n } from "../../test/i18n";
import { ServersSettingsTab } from "./servers-settings-tab";

const state = vi.hoisted(() => ({
  role: "admin",
  test: vi.fn(),
  save: vi.fn(),
  revoke: vi.fn(),
  editing: false,
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ serverDetail: () => "/ws/servers/s" }),
  useCurrentWorkspace: () => ({ id: "ws", name: "Workspace" }),
}));
vi.mock("../../navigation", () => ({
  AppLink: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));
vi.mock("@multica/core/permissions", () => ({
  useCurrentMember: () => ({ role: state.role, isLoading: false }),
}));
vi.mock("@multica/core/resources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/resources")>()),
  useServerActions: () => state,
  useServers: () => ({
    data: state.editing
      ? [
          {
            id: "s",
            name: "Build",
            protocol: "ssh",
            port: 22,
            host: "host",
            username: "agent",
            auth_type: "password",
            has_secret: true,
            host_fingerprint: "SHA256:old",
          },
        ]
      : [],
    isPending: false,
    error: null,
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  state.role = "admin";
  state.editing = false;
});
describe("server connection settings", () => {
  it("limits connection management to workspace admins", () => {
    state.role = "member";
    renderWithI18n(<ServersSettingsTab />);
    expect(
      screen.queryByRole("button", { name: "Add server connection" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Only workspace admins/)).toBeInTheDocument();
  });
  it("uses protocol defaults and supports only password authentication on legacy protocols", () => {
    renderWithI18n(<ServersSettingsTab />);
    fireEvent.click(
      screen.getByRole("button", { name: "Add server connection" }),
    );
    fireEvent.change(screen.getByLabelText("Protocol"), {
      target: { value: "ftp" },
    });
    expect(screen.getByLabelText("Port")).toHaveValue(21);
    expect(screen.getByText(/without encryption/)).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Private key" }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Authorized directory")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Protocol"), {
      target: { value: "sftp" },
    });
    expect(screen.getByLabelText("Port")).toHaveValue(22);
    expect(
      screen.getByRole("option", { name: "Private key" }),
    ).toBeInTheDocument();
  });
  it("asks for a replacement credential when a saved host presents a different key", async () => {
    state.editing = true;
    state.test.mockRejectedValueOnce(
      new ApiError("confirm", 409, "Conflict", {
        error: "host_key_confirmation_required",
        host_fingerprint: "SHA256:rotated",
      }),
    );
    renderWithI18n(<ServersSettingsTab />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("SHA256:rotated");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Trust verified fingerprint and retry",
      }),
    );
    expect(state.test).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "replacement" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("Connection test passed.");
    expect(state.test.mock.calls[1]?.[0]).toMatchObject({
      secret: "replacement",
      host_fingerprint: "SHA256:rotated",
    });
  });
  it("requires an explicit trust decision before resending a challenged connection", async () => {
    const fp = "SHA256:testFingerprint";
    state.test
      .mockRejectedValueOnce(
        new ApiError("confirm", 409, "Conflict", {
          error: "host_key_confirmation_required",
          host_fingerprint: fp,
        }),
      )
      .mockResolvedValueOnce(undefined);
    renderWithI18n(<ServersSettingsTab />);
    fireEvent.click(
      screen.getByRole("button", { name: "Add server connection" }),
    );
    for (const [label, value] of [
      ["Connection name", "Build"],
      ["Host", "host.example"],
      ["Username", "agent"],
      ["Password", "fixture"],
    ])
      fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText(fp)).toBeInTheDocument();
    expect(state.test).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Trust verified fingerprint and retry",
      }),
    );
    await screen.findByText("Connection test passed.");
    expect(state.test.mock.calls[1]?.[0]).toMatchObject({
      host_fingerprint: fp,
    });
    const save = screen.getByRole("button", { name: "Save connection" });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Authorize all workspace agents"));
    fireEvent.click(save);
    await waitFor(() =>
      expect(state.save).toHaveBeenCalledWith(
        expect.objectContaining({ host_fingerprint: fp }),
        undefined,
      ),
    );
  });
});
