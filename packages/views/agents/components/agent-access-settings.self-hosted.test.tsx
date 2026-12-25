// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setApiInstance } from "@multica/core/api";
import type { ApiClient } from "@multica/core/api/client";
import type { Agent, AgentRuntime, MemberWithUser } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { AgentAccessSettings } from "./agent-access-settings";
import type { AgentListRow } from "./agents-page";
import { canEditAgentAccessForRow } from "./use-can-edit-agent-access";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("../../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspacePaths: () => ({ settings: () => "/acme/settings" }),
}));
vi.mock("../../navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  AppLink: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

const MEMBERS = [
  { user_id: "admin", name: "Admin", role: "admin" },
  { user_id: "u1", name: "Alice", role: "member" },
  { user_id: "u2", name: "Bob", role: "member" },
] as unknown as MemberWithUser[];

function runtime(id: string, kind: "personal" | "self_hosted"): AgentRuntime {
  return {
    id,
    workspace_id: "ws-1",
    daemon_id: `daemon-${id}`,
    name: id,
    runtime_mode: "local",
    provider: "claude",
    launch_header: "",
    status: "online",
    device_info: "",
    metadata: {},
    last_seen_at: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    owner_id: kind === "self_hosted" ? "svc" : "u1",
    visibility: "public",
    machine: { kind, kind_source: kind === "self_hosted" ? "service_account" : "default", labels: [] },
  };
}

const RUNTIMES = [runtime("rt-svc", "self_hosted"), runtime("rt-pc", "personal")];

function agent(runtimeId: string): Agent {
  return {
    id: "a1",
    owner_id: "u1",
    runtime_id: runtimeId,
    visibility: "private",
    permission_mode: "private",
    invocation_targets: [],
    composio_toolkit_allowlist: [],
  } as unknown as Agent;
}

function renderAs(currentUserId: string, value: Agent) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(
    <QueryClientProvider client={qc}>
      <AgentAccessSettings
        agent={value}
        members={MEMBERS}
        currentUserId={currentUserId}
        canEdit
        onUpdate={vi.fn(async () => {})}
      />
    </QueryClientProvider>,
  );
}

describe("agent access on self-hosted machines", () => {
  const listRuntimes = vi.fn(async () => RUNTIMES);
  beforeEach(() => {
    listRuntimes.mockClear();
    setApiInstance({
      getWorkspaceFeatures: vi.fn(async () => ({ features: { agent_invocation_members: "available" } })),
      listRuntimes,
    } as unknown as ApiClient);
  });
  afterEach(cleanup);

  it("lets an admin edit access of an agent on a self-hosted machine", async () => {
    renderAs("admin", agent("rt-svc"));
    await waitFor(() => expect(listRuntimes).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId("access-readonly")).not.toBeInTheDocument());
    expect(screen.getByRole("radio", { name: /^Specific people/i })).toBeInTheDocument();
  });

  it("keeps access read-only for an admin on a personal computer", async () => {
    renderAs("admin", agent("rt-pc"));
    await waitFor(() => expect(listRuntimes).toHaveBeenCalled());
    expect(await screen.findByTestId("access-readonly")).toBeInTheDocument();
  });

  it("keeps access read-only for a plain member on a self-hosted machine", () => {
    renderAs("u2", agent("rt-svc"));
    expect(screen.getByTestId("access-readonly")).toBeInTheDocument();
    expect(listRuntimes).not.toHaveBeenCalled();
  });

  it("explains why an admin cannot change access when the agent mounts its owner's Composio apps", async () => {
    // Non-owners only see the redaction flag for a non-empty allowlist.
    renderAs("admin", {
      ...agent("rt-svc"),
      composio_toolkit_allowlist: undefined,
      composio_toolkit_allowlist_redacted: true,
    });
    expect(screen.getByTestId("access-readonly")).toBeInTheDocument();
    expect(
      await screen.findByText(/uses its owner's connected apps, so only the owner can change who can run it/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("keeps the plain owner-only explanation for a Composio agent on a personal computer", async () => {
    renderAs("admin", {
      ...agent("rt-pc"),
      composio_toolkit_allowlist: undefined,
      composio_toolkit_allowlist_redacted: true,
    });
    await waitFor(() => expect(listRuntimes).toHaveBeenCalled());
    expect(screen.getByText(/Only the agent owner can change who can run this agent/)).toBeInTheDocument();
    expect(screen.queryByText(/connected apps/)).not.toBeInTheDocument();
  });

  it("does not read runtimes for the agent owner", () => {
    renderAs("u1", agent("rt-pc"));
    expect(screen.queryByTestId("access-readonly")).not.toBeInTheDocument();
    expect(listRuntimes).not.toHaveBeenCalled();
  });
});

describe("canEditAgentAccessForRow", () => {
  function row(rt: AgentRuntime | null, canManage: boolean) {
    return { agent: agent(rt?.id ?? "") as AgentListRow["agent"], runtime: rt, canManage };
  }
  const [selfHosted, personal] = RUNTIMES;

  it("admits the owner and admins on self-hosted machines only", () => {
    expect(canEditAgentAccessForRow(row(personal!, true), "u1")).toBe(true);
    expect(canEditAgentAccessForRow(row(selfHosted!, true), "admin")).toBe(true);
    expect(canEditAgentAccessForRow(row(personal!, true), "admin")).toBe(false);
    expect(canEditAgentAccessForRow(row(null, true), "admin")).toBe(false);
    expect(canEditAgentAccessForRow(row(selfHosted!, false), "u2")).toBe(false);
  });

  it("leaves agents with a Composio overlay to their owner", () => {
    const withOverlay = {
      ...row(selfHosted!, true),
      agent: { ...agent("rt-svc"), composio_toolkit_allowlist_redacted: true } as AgentListRow["agent"],
    };
    expect(canEditAgentAccessForRow(withOverlay, "admin")).toBe(false);
  });
});
