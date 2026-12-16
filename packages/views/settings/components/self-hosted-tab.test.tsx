// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import type { AgentRuntime, MemberWithUser } from "@multica/core/types";
import { memberListOptions } from "@multica/core/workspace/queries";
import { serviceAccountOptions } from "@multica/core/service-account";
import { renderWithI18n } from "../../test/i18n";
import { SelfHostedTab } from "./self-hosted-tab";

const WS = "ws1";
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws1" }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (state: unknown) => unknown) =>
    select({ user: { id: "user-1" } }),
}));

function runtime(overrides: Partial<AgentRuntime>): AgentRuntime {
  return {
    id: "rt",
    workspace_id: WS,
    daemon_id: "daemon-1",
    name: "Claude (laptop)",
    runtime_mode: "local",
    provider: "claude",
    launch_header: "",
    status: "online",
    device_info: "laptop",
    metadata: {},
    owner_id: "user-1",
    visibility: "private",
    last_seen_at: new Date().toISOString(),
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

const RUNTIMES = [
  runtime({ id: "rt-laptop" }),
  runtime({
    id: "rt-runner",
    daemon_id: "daemon-runner",
    name: "Claude (zz-runner)",
    device_info: "zz-runner",
    owner_id: "user-2",
    visibility: "public",
    machine: { kind: "self_hosted", kind_source: "override", labels: ["ci"] },
  }),
  runtime({
    id: "rt-vendor",
    daemon_id: null,
    name: "Vendor cloud",
    runtime_mode: "cloud",
    provider: "vendor",
  }),
];

function member(userId: string, role: MemberWithUser["role"], name: string): MemberWithUser {
  return {
    id: `member-${userId}`,
    workspace_id: WS,
    user_id: userId,
    role,
    created_at: "2026-12-01T00:00:00Z",
    name,
    email: `${userId}@example.test`,
    avatar_url: null,
  } as MemberWithUser;
}

function setup(role: MemberWithUser["role"]) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  qc.setQueryData(runtimeListOptions(WS).queryKey, RUNTIMES);
  qc.setQueryData(serviceAccountOptions(WS).queryKey, { enabled: false, account: null, impact: null });
  qc.setQueryData(memberListOptions(WS).queryKey, [
    member("user-1", role, "Me"),
    member("user-2", "member", "Ops"),
  ]);
  renderWithI18n(
    <QueryClientProvider client={qc}>
      <SelfHostedTab />
    </QueryClientProvider>,
  );
}

describe("SelfHostedTab", () => {
  it("lists daemon machines self-hosted first with kind pickers for admins", () => {
    setup("admin");

    const pickers = screen.getAllByRole("combobox", { name: "Kind" });
    expect(pickers).toHaveLength(2);
    const runner = screen.getByText("zz-runner");
    const laptop = screen.getByText("laptop");
    expect(runner.compareDocumentPosition(laptop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText("Vendor cloud")).toBeNull();
    expect(screen.getByText("Owner: Ops")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add label" })).toHaveLength(2);
    expect(screen.getByRole("switch", { name: "Create a service account" })).toBeInTheDocument();
  });

  it("shows members a read-only list where they can label only their own machines", () => {
    setup("member");

    expect(screen.queryByRole("combobox", { name: "Kind" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Add label" })).toHaveLength(1);
    expect(screen.getByText("ci")).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Create a service account" })).toBeNull();
  });
});
