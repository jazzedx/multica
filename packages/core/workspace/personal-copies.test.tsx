/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { setApiInstance } from "../api";
import { ApiClient } from "../api/client";
import { ApiError } from "../api/errors";
import { buildActorNameResolver, useActorName } from "./hooks";
import { personalCopyListOptions } from "./personal-copies";
import { workspaceKeys } from "./queries";

vi.mock("../hooks", () => ({ useWorkspaceId: () => "ws-1" }));

const copy = {
  id: "copy-1",
  name: "Reviewer · Alex",
  avatar_url: "https://example.test/reviewer.png",
  owner_id: "user-2",
  definition_source_id: "agent-1",
};

describe("personal copies", () => {
  let qc: QueryClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const serve = (listPersonalCopies: () => Promise<unknown>) =>
    setApiInstance({
      getBaseUrl: () => "",
      listMembers: async () => [],
      listAgents: async () => [{ id: "agent-1", name: "Reviewer", avatar_url: null }],
      listSquads: async () => [],
      listPersonalCopies,
    } as unknown as ApiClient);

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  afterEach(() => {
    qc.clear();
    vi.unstubAllGlobals();
  });

  it("names a colleague's copy without making it a directory entry", async () => {
    serve(async () => [copy, { ...copy, id: "agent-1", name: "stale" }]);
    const { result } = renderHook(() => useActorName(), { wrapper });
    await waitFor(() => expect(result.current.getActorName("agent", "copy-1")).toBe("Reviewer · Alex"));
    expect(result.current.getAgentName("copy-1")).toBe("Reviewer · Alex");
    expect(result.current.getActorAvatarUrl("agent", "copy-1")).toBe(copy.avatar_url);
    await waitFor(() => expect(result.current.hasActor("agent", "agent-1")).toBe(true));
    expect(result.current.hasActor("agent", "copy-1")).toBe(false);
    // The agent list answers first.
    expect(result.current.getActorName("agent", "agent-1")).toBe("Reviewer");
    expect(result.current.getActorName("agent", "gone")).toBe("Unknown Agent");
  });

  it("keeps the generic name when the copies cannot be read", async () => {
    for (const status of [400, 403, 404]) {
      serve(() => Promise.reject(new ApiError("no", status, "")));
      await expect(qc.fetchQuery(personalCopyListOptions(`ws-${status}`))).resolves.toEqual([]);
    }
    serve(() => Promise.reject(new ApiError("down", 500, "")));
    await expect(qc.fetchQuery(personalCopyListOptions("ws-500"))).rejects.toThrow();
    const { result } = renderHook(() => useActorName(), { wrapper });
    await waitFor(() => expect(result.current.getActorName("agent", "agent-1")).toBe("Reviewer"));
    expect(result.current.getActorName("agent", "copy-1")).toBe("Unknown Agent");
  });

  it("is refreshed with the agent list", () => {
    const parent = workspaceKeys.agents("ws-1");
    expect(personalCopyListOptions("ws-1").queryKey.slice(0, parent.length)).toEqual([...parent]);
  });

  it("resolves names from explicit snapshots, as the CSV export does", () => {
    const resolve = buildActorNameResolver({ members: [], agents: [], squads: [], personalCopies: [copy] });
    expect(resolve("agent", "copy-1")).toBe("Reviewer · Alex");
  });

  it("reads a drifted response row by row", async () => {
    const client = new ApiClient("https://api.example.test");
    const answer = (body: unknown) =>
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), {
        status: 200, headers: { "Content-Type": "application/json" },
      })));
    answer([copy, { id: "copy-2" }, null, { id: "copy-3", name: "Bo", avatar_url: 7, extra: true }]);
    await expect(client.listPersonalCopies("ws-1")).resolves.toEqual([
      copy,
      { id: "copy-3", name: "Bo", avatar_url: null, owner_id: null, definition_source_id: null },
    ]);
    answer({ unexpected: true });
    await expect(client.listPersonalCopies("ws-1")).resolves.toEqual([]);
  });
});
