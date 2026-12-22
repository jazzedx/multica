/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider, type QueryKey } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WSClient } from "../api/ws-client";
import { deliveryIssueKeys, deliveryKeys } from "../delivery/queries";
import { issueKeys } from "../issues/queries";
import { builtinSidebarSource, projectSidebarSource } from "../issues/sidebar-list";
import { projectKeys } from "../projects/queries";
import { COALESCED_REFRESH_WINDOW_MS } from "./coalesced-refresh";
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

const sidebar = (source: string): QueryKey => [...issueKeys.sidebarAll("ws-1"), source, {}, 5];
const SHARED_ORDER: QueryKey[] = [
  sidebar(projectSidebarSource("p1")),
  [...deliveryIssueKeys.byProject("ws-1", "p1"), ""],
];
const UNRELATED: QueryKey[] = [
  sidebar(projectSidebarSource("p2")),
  sidebar(builtinSidebarSource("all_issues")),
  [...deliveryIssueKeys.byProject("ws-1", "p2"), ""],
  deliveryKeys.list("ws-1"),
  projectKeys.list("ws-1"),
  [...issueKeys.tableAll("ws-1"), "rows"],
];

describe("useRealtimeSync: shared project order", () => {
  let qc: QueryClient;
  let handlers: Record<string, (payload: unknown) => void>;
  let anyHandlers: ((msg: { type: string; payload: unknown }) => void)[];

  beforeEach(() => {
    vi.useFakeTimers();
    handlers = {};
    anyHandlers = [];
    const ws = {
      on: (event: string, handler: (payload: unknown) => void) => {
        handlers[event] = handler;
        return () => {};
      },
      onAny: (handler: (msg: { type: string; payload: unknown }) => void) => {
        anyHandlers.push(handler);
        return () => {};
      },
      onReconnect: () => () => {},
    } as unknown as WSClient;
    qc = new QueryClient();
    for (const key of [...SHARED_ORDER, ...UNRELATED]) qc.setQueryData(key, {});
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });
  });

  afterEach(() => {
    cleanup();
    qc.clear();
    vi.useRealTimers();
  });

  async function receive(payload: unknown) {
    await act(async () => {
      handlers["project_issue_order:changed"]?.(payload);
      for (const handler of anyHandlers) handler({ type: "project_issue_order:changed", payload });
      await vi.advanceTimersByTimeAsync(COALESCED_REFRESH_WINDOW_MS + 200);
    });
  }
  const stale = (keys: QueryKey[]) => keys.filter((key) => qc.getQueryState(key)?.isInvalidated);

  it("refreshes only that project's sidebar list and delivery issues", async () => {
    await receive({ project_id: "p1" });
    expect(stale(SHARED_ORDER)).toEqual(SHARED_ORDER);
    expect(stale(UNRELATED)).toEqual([]);
  });

  it.each([null, {}, { project_id: 7 }, { project_id: "" }])("ignores a malformed payload: %j", async (payload) => {
    await receive(payload);
    expect(stale([...SHARED_ORDER, ...UNRELATED])).toEqual([]);
  });
});
