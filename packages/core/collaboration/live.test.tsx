// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { collaborationKeys } from "./keys";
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

beforeEach(() => {
  vi.useFakeTimers();
  handlers.clear();
  qc = new QueryClient();
  qc.setQueryData(collaborationKeys.window("ws-1", 24), snapshot());
  qc.setQueryData(SQUAD_KEY, snapshot());
  qc.setQueryData(collaborationKeys.window("ws-2", 24), snapshot());
});
afterEach(() => vi.useRealTimers());

describe("useCollaborationLive", () => {
  it("counts a streamed tool call on the run it belongs to, without refetching", () => {
    mount();
    emit("task:message", { task_id: "run-1", issue_id: "issue-1", seq: 6, type: "tool_use", tool: "bash" });

    const patched = qc.getQueryData<Collaboration>(collaborationKeys.window("ws-1", 24))!;
    expect(patched.runs[0]).toMatchObject({ tool_calls: 3, last_tool: "bash", last_tool_seq: 6 });
    // A squad's snapshot of the same workspace holds the same run.
    expect(qc.getQueryData<Collaboration>(SQUAD_KEY)!.runs[0]).toMatchObject({ tool_calls: 3, last_tool: "bash" });
    // Not now, and not once a gathered refetch would have fired.
    vi.advanceTimersByTime(200);
    expect(invalidated()).toBe(false);
    // Another workspace's snapshot is not this one's.
    expect(qc.getQueryData<Collaboration>(collaborationKeys.window("ws-2", 24))!.runs[0]!.tool_calls).toBe(2);
  });

  it("leaves the snapshot alone for a frame it already counted or that is not a tool call", () => {
    mount();
    const before = qc.getQueryData(collaborationKeys.window("ws-1", 24));
    emit("task:message", { task_id: "run-1", issue_id: "issue-1", seq: 5, type: "tool_use", tool: "bash" });
    emit("task:message", { task_id: "run-1", issue_id: "issue-1", seq: 9, type: "text" });
    expect(qc.getQueryData(collaborationKeys.window("ws-1", 24))).toBe(before);
  });

  it("answers a burst of issue events with one refetch", () => {
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    mount();
    emit("issue:created", {});
    emit("issue:updated", { status_changed: true });
    emit("issue:deleted", {});
    expect(invalidate).not.toHaveBeenCalled();

    vi.advanceTimersByTime(200);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidated()).toBe(true);
    expect(qc.getQueryState(SQUAD_KEY)?.isInvalidated).toBe(true);

    // The next change after that asks again.
    emit("issue:updated", { assignee_changed: true });
    vi.advanceTimersByTime(200);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it("refetches after a reconnect", () => {
    mount();
    emit("reconnect", undefined);
    vi.advanceTimersByTime(200);
    expect(invalidated()).toBe(true);
  });

  it("does not refetch for an issue change no board draws", () => {
    mount();
    emit("issue:updated", { description_changed: true });
    vi.advanceTimersByTime(200);
    expect(invalidated()).toBe(false);
  });

  it("drops a pending refetch when the board unmounts", () => {
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const { unmount } = mount();
    emit("issue:created", {});
    unmount();
    vi.advanceTimersByTime(200);
    expect(invalidate).not.toHaveBeenCalled();
  });
});
