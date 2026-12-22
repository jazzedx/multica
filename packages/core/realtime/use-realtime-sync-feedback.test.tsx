/**
 * @vitest-environment jsdom
 */
import { focusManager, QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WSClient } from "../api/ws-client";
import { experienceFeedbackKeys } from "../experience-feedback/queries";
import { COALESCED_REFRESH_WINDOW_MS, discardCoalescedRefreshes } from "./coalesced-refresh";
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

function mount(qc: QueryClient) {
  const handlers: Record<string, (p: unknown) => void> = {};
  const anyHandlers: ((msg: { type: string; payload: unknown }) => void)[] = [];
  const ws = {
    on: vi.fn((event: string, handler: (p: unknown) => void) => {
      handlers[event] = handler;
      return () => {};
    }),
    onAny: vi.fn((handler: (msg: { type: string; payload: unknown }) => void) => {
      anyHandlers.push(handler);
      return () => {};
    }),
    onReconnect: vi.fn(() => () => {}),
  } as unknown as WSClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  renderHook(() => useRealtimeSync(ws, stores), { wrapper });
  return { handlers, anyHandlers };
}

describe("useRealtimeSync — experience feedback", () => {
  let qc: QueryClient;
  beforeEach(() => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  afterEach(() => {
    cleanup();
    discardCoalescedRefreshes(qc);
    qc.clear();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  // The rail badge keeps the summary mounted in every tab.
  const mountSummary = () => {
    const queryKey = experienceFeedbackKeys.summary("ws-1");
    const queryFn = vi.fn(async () => ({}));
    qc.setQueryData(queryKey, {});
    new QueryObserver(qc, { queryKey, queryFn, staleTime: Infinity }).subscribe(() => {});
    return queryFn;
  };
  const settle = () => act(() => vi.advanceTimersByTimeAsync(COALESCED_REFRESH_WINDOW_MS * 2));

  it("leaves feedback alone on issue events", async () => {
    const { handlers } = mount(qc);
    const summary = mountSummary();

    act(() => {
      handlers["issue:updated"]?.({ issue: { id: "i1" }, status_changed: true, assignee_changed: true });
      handlers["issue:deleted"]?.({ issue_id: "i1" });
    });
    await settle();
    expect(summary).not.toHaveBeenCalled();
  });

  it("answers a burst of feedback:changed with one refresh, held while the page is hidden", async () => {
    const { anyHandlers } = mount(qc);
    const summary = mountSummary();
    const burst = async () => {
      for (let i = 0; i < 4; i++) {
        act(() => {
          for (const handler of anyHandlers) handler({ type: "feedback:changed", payload: {} });
        });
        await act(() => vi.advanceTimersByTimeAsync(200));
      }
    };
    await burst();
    await settle();
    expect(summary).toHaveBeenCalledTimes(1);

    act(() => focusManager.setFocused(false));
    await burst();
    await settle();
    expect(summary).toHaveBeenCalledTimes(1);

    act(() => focusManager.setFocused(true));
    await settle();
    expect(summary).toHaveBeenCalledTimes(2);
  });
});
