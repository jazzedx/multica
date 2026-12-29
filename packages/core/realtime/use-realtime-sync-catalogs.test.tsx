/**
 * @vitest-environment jsdom
 */
import { focusManager, QueryClient, QueryClientProvider, QueryObserver, type QueryKey } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WSClient } from "../api/ws-client";
import { deliveryKeys } from "../delivery/queries";
import { issueViewKeys } from "../issue-views/queries";
import { issueWorkflowKeys } from "../issue-workflows/queries";
import { issueKeys } from "../issues/queries";
import { projectKeys } from "../projects/queries";
import { workbenchKeys } from "../workbench/keys";
import { workspaceKeys } from "../workspace/queries";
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

const WS = "ws-1";
const stores = {
  authStore: Object.assign(() => ({}), {
    getState: () => ({ user: { id: "u1" } }),
    subscribe: () => () => {},
    setState: () => {},
    destroy: () => {},
  }),
} as unknown as RealtimeSyncStores;

const keys = {
  issue: issueKeys.detail(WS, "issue-1"),
  table: [...issueKeys.tableAll(WS), "rows"],
  otherWorkspaceIssue: issueKeys.detail("ws-2", "issue-1"),
  labels: ["labels", WS, "list"],
  skills: workspaceKeys.skills(WS),
  squads: workspaceKeys.squads(WS),
  projects: projectKeys.list(WS),
  progress: deliveryKeys.groupRisks(WS, "2026-01-01", "project-1"),
  deliveryRows: deliveryKeys.list(WS),
  workbench: workbenchKeys.viewer(WS, "u1"),
  workflows: issueWorkflowKeys.all(WS),
  views: issueViewKeys.all(WS),
} satisfies Record<string, QueryKey>;
type Name = keyof typeof keys;

describe("useRealtimeSync — label, squad and project catalogs", () => {
  let qc: QueryClient;
  let send: (type: string) => void;
  let requests: Record<string, ReturnType<typeof vi.fn<() => Promise<unknown>>>>;

  beforeEach(() => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } } });
    requests = {};
    for (const [name, queryKey] of Object.entries(keys)) {
      const queryFn = vi.fn(async (): Promise<unknown> => ({}));
      requests[name] = queryFn;
      qc.setQueryData(queryKey, {});
      new QueryObserver(qc, { queryKey, queryFn }).subscribe(() => {});
    }
    const anyHandlers: ((msg: { type: string; payload: unknown }) => void)[] = [];
    const ws = {
      on: () => () => {},
      onAny: (handler: (msg: { type: string; payload: unknown }) => void) => {
        anyHandlers.push(handler);
        return () => {};
      },
      onReconnect: () => () => {},
    } as unknown as WSClient;
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });
    send = (type) => act(() => anyHandlers.forEach((handler) => handler({ type, payload: {} })));
  });

  afterEach(() => {
    cleanup();
    discardCoalescedRefreshes(qc);
    qc.clear();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const counts = () =>
    Object.fromEntries(Object.entries(requests).flatMap(([name, fn]) => (fn.mock.calls.length ? [[name, fn.mock.calls.length]] : [])));
  const each = (names: Name[], times: number) => Object.fromEntries(names.map((name) => [name, times]));

  it.each<[string, Name[]]>([
    ["label:updated", ["issue", "table", "labels", "skills", "progress", "deliveryRows"]],
    ["squad:deleted", ["issue", "table", "squads"]],
    ["project:updated", ["table", "projects", "progress", "deliveryRows", "workbench", "workflows", "views"]],
  ])("refreshes once for a run of %s events, and only when the page is shown", async (type, expected) => {
    const burst = async () => {
      for (let i = 0; i < 4; i++) {
        send(type);
        await advance(200);
      }
      await advance(COALESCED_REFRESH_WINDOW_MS * 2);
    };
    await burst();
    expect(counts()).toEqual(each(expected, 1));

    act(() => focusManager.setFocused(false));
    await burst();
    expect(counts()).toEqual(each(expected, 1));

    act(() => focusManager.setFocused(true));
    await advance(COALESCED_REFRESH_WINDOW_MS);
    expect(counts()).toEqual(each(expected, 2));
  });

  it("does not cancel the first load of an issue that a caller is waiting for", async () => {
    let answer!: (issue: unknown) => void;
    const opened = qc.fetchQuery({
      queryKey: issueKeys.detail(WS, "MUL-7"),
      queryFn: () => new Promise((resolve) => { answer = resolve; }),
    });
    send("label:updated");
    await advance(COALESCED_REFRESH_WINDOW_MS * 2);
    answer({ id: "issue-7" });
    await expect(opened).resolves.toEqual({ id: "issue-7" });
  });
});
