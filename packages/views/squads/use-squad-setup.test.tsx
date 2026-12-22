import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { useSquadComputerStore } from "@multica/core/issues/stores/squad-computer-store";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider } from "../navigation";
import { useSquadSetup } from "./use-squad-setup";

const calls = vi.hoisted(() => ({
  check: vi.fn(), list: vi.fn(), create: vi.fn(), update: vi.fn(), send: vi.fn(), fail: vi.fn(),
  user: { id: "person", name: "Casey" }, push: vi.fn(),
}));
vi.mock("@multica/core/api", async (original) => ({
  ...await original<typeof import("@multica/core/api")>(),
  api: { getSquadPersonalSetup: calls.check, listRuntimes: calls.list, createAgent: calls.create, updateAgent: calls.update },
}));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ runtimes: () => "/acme/runtimes" }) }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: { getState: () => ({ user: calls.user }) } }));

function Composer() {
  const { prepare, dialog } = useSquadSetup("ws");
  return <>{dialog}<button onClick={async () => {
    try { if (await prepare("team")) calls.send(); } catch { calls.fail(); }
  }}>Assign</button></>;
}

const own = { id: "own", workspace_id: "ws", owner_id: "person", name: "Laptop", status: "offline" };
let missing: { id: string; name: string; existing_id?: string }[];
function setup(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const user = userEvent.setup();
  const navigation = { push: calls.push, replace: vi.fn(), back: vi.fn(), pathname: "/", searchParams: new URLSearchParams(), hash: "", getShareableUrl: (path: string) => path };
  renderWithI18n(<NavigationProvider value={navigation}><QueryClientProvider client={qc}><Composer /></QueryClientProvider></NavigationProvider>);
  return (name: string) => user.click(screen.getByRole("button", { name }));
}

describe("first squad assignment", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useSquadComputerStore.setState({ defaults: {} });
    missing = [{ id: "a", name: "Reviewer" }, { id: "b", name: "Writer" }];
    calls.check.mockImplementation(async () => ({ workspace_id: "ws", user_id: "person", missing: [...missing] }));
    calls.list.mockResolvedValue([own, { ...own, name: "Shared", visibility: "public", owner_id: "someone" }]);
    calls.create.mockImplementation(async ({ definition_source_id }) => {
      missing = missing.filter((item) => item.id !== definition_source_id);
      return { id: `copy-${definition_source_id}`, name: "copy" };
    });
  });

  it("creates only missing private agents, continues once and reuses an explicit preference", async () => {
    const click = setup();
    await click("Assign");
    expect(await screen.findByText("Reviewer")).toBeVisible();
    expect(screen.queryByText("Shared")).toBeNull();
    expect(screen.getByText("Wait for reconnection")).toBeVisible();
    expect(calls.create).not.toHaveBeenCalled();
    await click("Confirm and assign");
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(1));
    expect(calls.create).toHaveBeenCalledTimes(2);
    expect(calls.create).toHaveBeenCalledWith(expect.objectContaining({
      definition_source_id: "b", definition_squad_id: "team", permission_mode: "private", runtime_id: "own",
    }));
    missing.push({ id: "c", name: "Tester" });
    await click("Assign");
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(2));
    expect(calls.create).toHaveBeenCalledTimes(3);
    await click("Assign");
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(3));
    expect(calls.list).toHaveBeenCalledTimes(2);
  });

  it("cancels without creating or sending and never chooses another member's computer", async () => {
    calls.list.mockResolvedValue([{ ...own, owner_id: "other", visibility: "public" }]);
    const click = setup();
    await click("Assign");
    expect(await screen.findByText(/run only on your own computer/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirm and assign" })).toBeDisabled();
    await click("Cancel");
    expect(calls.create).not.toHaveBeenCalled();
    expect(calls.send).not.toHaveBeenCalled();
  });

  it("closes without assigning when the member goes to connect a computer", async () => {
    calls.list.mockResolvedValue([]);
    const click = setup();
    await click("Assign");
    await userEvent.click(await screen.findByRole("link", { name: "Connect a computer" }));
    expect(calls.push).toHaveBeenCalledWith("/acme/runtimes");
    await waitFor(() => expect(screen.queryByText("Reviewer")).toBeNull());
    expect(calls.send).not.toHaveBeenCalled();
  });

  it("stops on a changed roster or lost access and retries only the missing bindings", async () => {
    const click = setup();
    await click("Assign");
    await screen.findByText("Reviewer");
    missing.push({ id: "c", name: "Tester" });
    await click("Confirm and assign");
    await waitFor(() => expect(calls.fail).toHaveBeenCalledTimes(1));
    expect(calls.create).not.toHaveBeenCalled();
    calls.create.mockRejectedValueOnce(new Error("revoked"));
    await click("Assign");
    await screen.findByText("Tester");
    await click("Confirm and assign");
    await waitFor(() => expect(calls.fail).toHaveBeenCalledTimes(2));
    expect(calls.send).not.toHaveBeenCalled();
    expect(useSquadComputerStore.getState().defaults).toEqual({});
  });

  it("skips the preflight for a loaded roster without shared roles", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(workspaceKeys.squadMembers("ws", "team"), [{ member_type: "agent", member_id: "x", use_personal_runtime: false }]);
    const click = setup(qc);
    await click("Assign");
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(1));
    expect(calls.check).not.toHaveBeenCalled();
  });

  it("checks a newly shared leader even when the roster is still cached", async () => {
    const qc = new QueryClient();
    qc.setQueryData(workspaceKeys.squadMembers("ws", "team"), [{ member_type: "agent", member_id: "lead", use_personal_runtime: false }]);
    qc.setQueryData(workspaceKeys.agents("ws"), [{ id: "lead", share_definition: true }]);
    missing = [];
    const click = setup(qc);
    await click("Assign");
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(1));
    expect(calls.check).toHaveBeenCalledTimes(1);
  });

  it("asks the server when the cached roster was invalidated", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(workspaceKeys.squadMembers("ws", "team"), [{ member_type: "agent", member_id: "x", use_personal_runtime: false }]);
    // A squad event while the squad page is closed only marks the roster
    // invalidated; another member may have added a shared role.
    await qc.invalidateQueries({ queryKey: workspaceKeys.squadMembers("ws", "team") });
    missing = [];
    const click = setup(qc);
    await click("Assign");
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(1));
    expect(calls.check).toHaveBeenCalledTimes(1);
  });

  it("retries a taken name with a suffix", async () => {
    missing = [{ id: "a", name: "Reviewer" }];
    calls.create.mockRejectedValueOnce(new ApiError("taken", 409, "Conflict", { code: "agent_name_taken" }));
    const click = setup();
    await click("Assign");
    await screen.findByText("Reviewer");
    await click("Confirm and assign");
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(1));
    expect(calls.create.mock.calls.map(([body]) => body.name)).toEqual(["Reviewer · Casey", "Reviewer · Casey · pers"]);
  });

  it("assigns right away when the only shared roles are unavailable to the viewer", async () => {
    calls.check.mockResolvedValue({ workspace_id: "ws", user_id: "person", missing: [], unavailable: [{ id: "a", name: "Reviewer" }] });
    const click = setup();
    await click("Assign");
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Reviewer")).toBeNull();
    expect(calls.create).not.toHaveBeenCalled();
  });

  it("requires confirmation to repair an unbound copy and honors opting out", async () => {
    missing = [{ id: "a", name: "Reviewer", existing_id: "copy" }];
    useSquadComputerStore.getState().remember("person:ws:team", "own");
    calls.update.mockImplementation(async () => { missing = []; });
    const click = setup();
    await click("Assign");
    await screen.findByText(/existing binding/);
    await userEvent.click(screen.getByRole("checkbox"));
    await click("Confirm and assign");
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(1));
    expect(calls.update).toHaveBeenCalledWith("copy", { runtime_id: "own", definition_squad_id: "team" });
    expect(calls.create).not.toHaveBeenCalled();
    expect(useSquadComputerStore.getState().defaults).toEqual({});
  });
});
