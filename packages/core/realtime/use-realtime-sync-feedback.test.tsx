/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WSClient } from "../api/ws-client";
import { experienceFeedbackKeys } from "../experience-feedback/queries";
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
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  afterEach(() => {
    cleanup();
    qc.clear();
    vi.useRealTimers();
  });

  const feedbackRefreshes = (calls: unknown[][]) =>
    calls.filter(([filters]) =>
      JSON.stringify((filters as { queryKey?: unknown } | undefined)?.queryKey) ===
        JSON.stringify(experienceFeedbackKeys.all("ws-1")),
    ).length;

  it("leaves feedback alone on issue events and refreshes it on feedback:changed", async () => {
    const { handlers, anyHandlers } = mount(qc);
    const spy = vi.spyOn(qc, "invalidateQueries");

    act(() => {
      handlers["issue:updated"]?.({ issue: { id: "i1" }, status_changed: true, assignee_changed: true });
      handlers["issue:deleted"]?.({ issue_id: "i1" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(feedbackRefreshes(spy.mock.calls)).toBe(0);

    act(() => {
      for (const handler of anyHandlers) handler({ type: "feedback:changed", payload: {} });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(feedbackRefreshes(spy.mock.calls)).toBe(1);
  });
});
