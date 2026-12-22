/**
 * @vitest-environment jsdom
 */
import { focusManager, QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WSClient } from "../api/ws-client";
import { inboxKeys } from "../inbox/queries";
import { onInboxIssuesDeleted } from "../inbox/ws-updaters";
import { issueKeys } from "../issues/queries";
import type { Issue } from "../types";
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

const issue = {
  id: "issue-1",
  workspace_id: WS,
  project_id: "project-1",
  parent_issue_id: null,
  status: "in_review",
  assignee_type: "member",
  assignee_id: "u1",
  title: "Task",
  revision: 1,
} as Issue;
const NO_CHANGE = {
  status_changed: false,
  assignee_changed: false,
  project_changed: false,
  title_changed: false,
  priority_changed: false,
};
const question = { questions: [{ id: "q1", title: "Which one?", options: [] }] };

describe("useRealtimeSync — inbox decisions", () => {
  let qc: QueryClient;
  let send: (event: string, payload: unknown) => void;
  let sendAny: (msg: { type: string; payload: unknown }) => void;
  let decisions: ReturnType<typeof vi.fn<() => Promise<unknown[]>>>;

  beforeEach(() => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } } });
    decisions = vi.fn(async () => []);
    qc.setQueryData(inboxKeys.decisions(WS), []);
    new QueryObserver(qc, { queryKey: inboxKeys.decisions(WS), queryFn: decisions }).subscribe(() => {});
    qc.setQueryData(issueKeys.detail(WS, issue.id), issue);
    const handlers: Record<string, (p: unknown) => void> = {};
    const ws = {
      on: (event: string, handler: (p: unknown) => void) => {
        handlers[event] = handler;
        return () => {};
      },
      onAny: (handler: typeof sendAny) => {
        sendAny = handler;
        return () => {};
      },
      onReconnect: () => () => {},
    } as unknown as WSClient;
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });
    send = (event, payload) => act(() => handlers[event]?.(payload));
  });

  afterEach(() => {
    cleanup();
    discardCoalescedRefreshes(qc);
    qc.clear();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  const nextWindow = () => act(() => vi.advanceTimersByTimeAsync(COALESCED_REFRESH_WINDOW_MS));
  // Sent for every change to an app request; it carries ids only.
  const appRequestChanged = () => act(() => {
    sendAny({ type: "app_request:changed", payload: { request_id: "r1", issue_id: issue.id } });
    // The catalog handler debounces by prefix before it refreshes anything.
    vi.advanceTimersByTime(100);
  });
  const update = (patch: Partial<Issue>, flags: object) =>
    send("issue:updated", { issue: { ...issue, ...patch, revision: 2 }, ...NO_CHANGE, ...flags });

  it.each<[string, () => void]>([
    ["a finished review", () => update({ status: "done" }, { status_changed: true })],
    ["a reassignment", () => update({ assignee_id: "u2" }, { assignee_changed: true })],
    ["a move to another project", () => update({ project_id: "project-2" }, { project_changed: true })],
    ["a deleted issue", () => send("issue:deleted", { issue_id: issue.id })],
    ["this client's own delete", () => act(() => void onInboxIssuesDeleted(qc, WS, [issue.id]))],
    [
      "an answered question",
      () => send("comment:updated", {
        comment: { id: "c1", issue_id: issue.id, question, question_answered_at: "2026-12-22T10:00:00Z" },
      }),
    ],
    ["an app approval settled elsewhere", () => appRequestChanged()],
    ["a question opened again", () => send("comment:updated", { comment: { id: "c1", issue_id: issue.id, question } })],
  ])("rereads the list once after %s", async (_name, change) => {
    change();
    expect(decisions).not.toHaveBeenCalled();
    await nextWindow();
    expect(decisions).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void]>([
    ["a title", () => update({ title: "Renamed" }, { title_changed: true })],
    ["a description", () => update({ description: "Body" }, {})],
    ["an ordinary comment", () => send("comment:updated", { comment: { id: "c2", issue_id: issue.id, content: "Edited" } })],
  ])("leaves the list alone when %s changes", async (_name, change) => {
    change();
    await nextWindow();
    expect(decisions).not.toHaveBeenCalled();
  });

  describe("with an open question in the list", () => {
    beforeEach(() => {
      qc.setQueryData(inboxKeys.decisions(WS), [
        { kind: "question", id: "c1", issue_id: issue.id },
        { kind: "review", id: issue.id, issue_id: issue.id },
      ]);
    });

    it.each<[string, () => void]>([
      ["is deleted", () => send("comment:deleted", { comment_id: "c1", issue_id: issue.id })],
      // The server keeps an emptied comment in its place and sends an update.
      [
        "is deleted but has replies",
        () => send("comment:updated", {
          comment: { id: "c1", issue_id: issue.id, content: "", deleted_at: "2026-12-22T10:00:00Z" },
        }),
      ],
    ])("rereads the list once when it %s", async (_name, change) => {
      change();
      expect(decisions).not.toHaveBeenCalled();
      await nextWindow();
      expect(decisions).toHaveBeenCalledTimes(1);
    });

    it("leaves the list alone when another comment is deleted", async () => {
      send("comment:deleted", { comment_id: "c2", issue_id: issue.id });
      // Only a question row is a comment.
      send("comment:deleted", { comment_id: issue.id, issue_id: issue.id });
      await nextWindow();
      expect(decisions).not.toHaveBeenCalled();
    });
  });

  it("waits while the page is hidden", async () => {
    act(() => focusManager.setFocused(false));
    update({ status: "done" }, { status_changed: true });
    await nextWindow();
    expect(decisions).not.toHaveBeenCalled();
    act(() => focusManager.setFocused(true));
    await nextWindow();
    expect(decisions).toHaveBeenCalledTimes(1);
  });
});
