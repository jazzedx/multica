// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { setApiInstance } from "@multica/core/api";
import type { ApiClient } from "@multica/core/api/client";
import { useActorDirectory } from "./use-actor-directory";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCurrentMember: () => ({ userId: "u1", role: "member" }),
}));
vi.mock("@multica/core/agents", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspacePresenceMap: () => ({ byAgent: new Map() }),
}));

describe("useActorDirectory", () => {
  it("lists people only, never the workspace service account", async () => {
    setApiInstance({
      listMembers: async () => [
        { id: "m1", user_id: "u1", name: "Alice", role: "member", kind: "human" },
        { id: "m2", user_id: "svc", name: "Self-hosted cloud", role: "member", kind: "service" },
        { id: "m3", user_id: "u2", name: "Bob", role: "member" },
      ],
      listAgents: async () => [],
      listSquads: async () => [],
      listRuntimes: async () => [],
    } as unknown as ApiClient);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useActorDirectory(true), { wrapper });
    await waitFor(() => expect(result.current.members).toHaveLength(2));
    expect(result.current.members.map((m) => m.user_id)).toEqual(["u1", "u2"]);
  });
});
