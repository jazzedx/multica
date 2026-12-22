// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { focusManager, QueryClient, QueryClientProvider, QueryObserver, type QueryKey } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  COALESCED_REFRESH_WINDOW_MS,
  discardCoalescedRefreshes,
  markForCoalescedRefresh,
  onCoalescedRefreshFocusChange,
} from "../realtime/coalesced-refresh";
import { collaborationKeys, invalidateCollaborationQueries } from "./keys";
import { useCollaborationLive } from "./index";
import type { Collaboration, CollaborationRun } from "./schema";

const handlers = vi.hoisted(() => new Map<string, (payload: unknown) => void>());
vi.mock("../realtime/hooks", () => ({
  useWSEvent: (event: string, handler: (payload: unknown) => void) => {
    handlers.set(event, handler);
  },
  useWSReconnect: (handler: () => void) => {
    handlers.set("reconnect", handler);
  },
}));

const run = (over: Partial<CollaborationRun> = {}): CollaborationRun => ({
  id: "run-1",
  agent_id: "agent-1",
  squad_id: null,
  restricted: false,
  runtime_id: "runtime-1",
  issue_id: "issue-1",
  status: "running",
  is_leader_task: false,
  sources: [],
  trigger_author_type: null,
  trigger_author_id: null,
  retry_of_task_id: null,
  rerun_of_task_id: null,
  originator_user_id: null,
  accountable_user_id: null,
  created_at: "2026-12-01T10:00:00Z",
  started_at: null,
  completed_at: null,
  failure_reason: null,
  tool_calls: 2,
  last_tool: "read_file",
  last_tool_seq: 5,
  ...over,
});

const snapshot = (): Collaboration => ({
  window_hours: 24,
  issue_durations: {},
  generated_at: "2026-12-01T10:05:00Z",
  issues: [],
  runs: [run()],
  unattached: [],
  truncated: false,
});

let qc: QueryClient;
const mount = () =>
  renderHook(() => useCollaborationLive("ws-1"), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  });
const emit = (event: string, payload: unknown) => handlers.get(event)!(payload);
const invalidated = () => qc.getQueryState(collaborationKeys.window("ws-1", 24))?.isInvalidated;
const SQUAD_KEY = collaborationKeys.squad("ws-1", "squad-1", 168);
const nextWindow = () => vi.advanceTimersByTimeAsync(COALESCED_REFRESH_WINDOW_MS);
/** Mounts `queryKey` with the data it already holds, so only a refetch calls `queryFn`. */
const observe = (queryKey: QueryKey, queryFn: () => Promise<unknown>) =>
  new QueryObserver(qc, { queryKey, queryFn, staleTime: Infinity }).subscribe(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  focusManager.setFocused(true);
  handlers.clear();
  qc = new QueryClient();
  qc.setQueryData(collaborationKeys.window("ws-1", 24), snapshot());
  qc.setQueryData(SQUAD_KEY, snapshot());
  qc.setQueryData(collaborationKeys.window("ws-2", 24), snapshot());
});
afterEach(() => {
  discardCoalescedRefreshes(qc);
  qc.clear();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

describe("useCollaborationLive", () => {
  it("does not let a streamed tool call pass for a refresh", async () => {
    mount();
    const key = collaborationKeys.window("ws-1", 24);
    const before = qc.getQueryState(key)!;
    vi.advanceTimersByTime(30_000);
    // Heard only when this tab has the run's transcript open.
    handlers.get("task:message")?.({ task_id: "run-1", issue_id: "issue-1", seq: 6, type: "tool_use", tool: "bash" });
    handlers.get("task:message")?.({ task_id: "run-9", issue_id: "issue-9", seq: 1, type: "tool_use", tool: "bash" });
    await nextWindow();
    expect(qc.getQueryState(key)).toMatchObject({ data: before.data, dataUpdatedAt: before.dataUpdatedAt });
    expect(invalidated()).toBe(false);
  });

  it("answers a burst of issue events with one refetch", async () => {
    const window = vi.fn(async () => snapshot());
    const squad = vi.fn(async () => snapshot());
    observe(collaborationKeys.window("ws-1", 24), window);
    observe(SQUAD_KEY, squad);
    mount();
    emit("issue:created", {});
    emit("issue:updated", { status_changed: true });
    emit("issue:deleted", {});
    expect(window).not.toHaveBeenCalled();

    await nextWindow();
    expect(window).toHaveBeenCalledTimes(1);
    expect(squad).toHaveBeenCalledTimes(1);

    // The next change after that asks again.
    emit("issue:updated", { assignee_changed: true });
    await nextWindow();
    expect(window).toHaveBeenCalledTimes(2);
  });

  it("refetches after a reconnect", async () => {
    mount();
    emit("reconnect", undefined);
    await nextWindow();
    expect(invalidated()).toBe(true);
  });

  it("does not refetch for an issue change no board draws", async () => {
    mount();
    emit("issue:updated", { description_changed: true });
    await nextWindow();
    expect(invalidated()).toBe(false);
  });
});

describe("invalidateCollaborationQueries", () => {
  it("requests nothing while the page is hidden and once when it is shown", async () => {
    const window = vi.fn(async () => snapshot());
    observe(collaborationKeys.window("ws-1", 24), window);
    focusManager.setFocused(false);
    for (let i = 0; i < 5; i++) {
      invalidateCollaborationQueries(qc, "ws-1");
      await nextWindow();
    }
    expect(window).not.toHaveBeenCalled();

    focusManager.setFocused(true);
    onCoalescedRefreshFocusChange(qc, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(window).toHaveBeenCalledTimes(1);
    await nextWindow();
    expect(window).toHaveBeenCalledTimes(1);
  });

  it("lets a slow refetch land before asking again, and holds back no other query meanwhile", async () => {
    let land!: () => void;
    const slow = vi.fn(() => new Promise((resolve) => { land = () => resolve(snapshot()); }));
    const sidebarKey = ["issues", "ws-1", "sidebar"];
    const sidebar = vi.fn(async () => []);
    qc.setQueryData(collaborationKeys.window("ws-1", 720), snapshot());
    qc.setQueryData(sidebarKey, []);
    observe(collaborationKeys.window("ws-1", 720), slow);
    observe(sidebarKey, sidebar);

    invalidateCollaborationQueries(qc, "ws-1");
    await nextWindow();
    expect(slow).toHaveBeenCalledTimes(1);

    // More events while that request is on the wire.
    for (let i = 1; i <= 3; i++) {
      invalidateCollaborationQueries(qc, "ws-1");
      markForCoalescedRefresh(qc, "ws-1", [{ queryKey: sidebarKey }]);
      await nextWindow();
      expect(sidebar).toHaveBeenCalledTimes(i);
    }
    expect(slow).toHaveBeenCalledTimes(1);

    land();
    await nextWindow();
    expect(slow).toHaveBeenCalledTimes(2);
  });
});
