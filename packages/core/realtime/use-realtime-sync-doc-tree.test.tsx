/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WSClient } from "../api/ws-client";
import { docKeys } from "../docs/queries";
import { useRealtimeSync, type RealtimeSyncStores } from "./use-realtime-sync";

vi.mock("../platform/workspace-storage", () => ({
  getCurrentWsId: () => "ws-1",
  getCurrentSlug: () => "test-ws",
  createWorkspaceAwareStorage: (adapter: unknown) => adapter,
  registerForWorkspaceRehydration: () => {},
}));

vi.mock("../paths", () => ({
  useHasOnboarded: () => true,
  resolvePostAuthDestination: () => "/",
}));

const stores = {
  authStore: Object.assign(() => ({}), {
    getState: () => ({ user: { id: "u1" } }),
    subscribe: () => () => {},
    setState: () => {},
    destroy: () => {},
  }),
} as unknown as RealtimeSyncStores;

describe("useRealtimeSync — doc tree events", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

  afterEach(() => {
    qc.clear();
    vi.restoreAllMocks();
  });

  function mount() {
    const handlers: Record<string, (p: unknown) => void> = {};
    const ws = {
      on: vi.fn((event: string, handler: (p: unknown) => void) => {
        handlers[event] = handler;
        return () => {};
      }),
      onAny: vi.fn(() => () => {}),
      onReconnect: vi.fn(() => () => {}),
    } as unknown as WSClient;
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });
    return (type: string, payload: unknown) => handlers[type]?.(payload);
  }

  // A recursive folder delete publishes one event per removed doc and folder;
  // the tree must be refetched once for the burst, not once per event.
  it("coalesces a burst of doc and folder deletions into one tree refresh", async () => {
    const deliver = mount();
    const tree = docKeys.tree("ws-1");
    qc.setQueryData(tree, { folders: [], docs: [] });
    qc.setQueryData(docKeys.detail("ws-1", "doc-0"), { id: "doc-0" });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const treeRefreshes = () =>
      invalidate.mock.calls.filter(
        ([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(tree),
      ).length;

    act(() => {
      for (let i = 0; i < 20; i++) deliver("doc:deleted", { doc_id: `doc-${i}` });
      deliver("doc_folder:deleted", { folder_id: "folder-1" });
    });
    expect(treeRefreshes()).toBe(0);

    await waitFor(() => expect(treeRefreshes()).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(treeRefreshes()).toBe(1);
    expect(qc.getQueryState(tree)?.isInvalidated).toBe(true);
    // Each deleted doc's own detail is still dropped right away.
    expect(qc.getQueryState(docKeys.detail("ws-1", "doc-0"))?.isInvalidated).toBe(true);
  });
});
