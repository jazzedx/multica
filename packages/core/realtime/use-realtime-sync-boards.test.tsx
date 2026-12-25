/**
 * @vitest-environment jsdom
 */
import { focusManager, QueryClient, QueryClientProvider, type QueryKey } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WSClient } from "../api/ws-client";
import { deliveryIssueKeys, deliveryKeys } from "../delivery/queries";
import { issueWriteMovesWorkbench } from "../issues/board-refresh";
import { issueDeliveryKeys } from "../issues/delivery";
import { issueKeys } from "../issues/queries";
import type { Issue, IssueUpdatedPayload } from "../types";
import { workbenchKeys } from "../workbench/keys";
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

const boardKeys = {
  rows: deliveryKeys.list(WS),
  risks: deliveryKeys.risks(WS, "2026-12-22"),
  otherGroupRisks: deliveryKeys.groupRisks(WS, "2026-12-22", "project-9"),
  tasks: [...deliveryIssueKeys.byProject(WS, "project-1"), ""],
  otherTasks: [...deliveryIssueKeys.byProject(WS, "project-2"), ""],
  noProjectTasks: [...deliveryIssueKeys.noProject(WS), ""],
  noProjectProgress: [...deliveryIssueKeys.noProject(WS), "progress"],
  workbench: [...workbenchKeys.viewer(WS, "u1"), "scope=mine"],
} satisfies Record<string, QueryKey>;
type Board = keyof typeof boardKeys;

const issue = {
  id: "issue-1",
  workspace_id: WS,
  project_id: "project-1",
  parent_issue_id: null,
  status: "todo",
  priority: "none",
  assignee_type: null,
  assignee_id: null,
  start_date: null,
  due_date: null,
  stage: null,
  title: "Task",
  revision: 1,
} as Issue;

// UpdateIssue stamps every flag on every write.
const NO_CHANGE = {
  assignee_changed: false,
  status_changed: false,
  priority_changed: false,
  project_changed: false,
  start_date_changed: false,
  due_date_changed: false,
  title_changed: false,
  parent_changed: false,
  stage_changed: false,
  blockers_changed: false,
  prev_parent_issue_id: null,
  duplicate_of_issue_id: null,
  prev_duplicate_of_issue_id: null,
} satisfies Partial<IssueUpdatedPayload>;

describe("useRealtimeSync — delivery board and workbench", () => {
  let qc: QueryClient;
  let emit: (payload: Partial<IssueUpdatedPayload>) => void;
  let send: (event: string, payload: unknown) => void;

  beforeEach(() => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    qc = new QueryClient();
    for (const key of Object.values(boardKeys)) qc.setQueryData(key, {});
    const handlers: Record<string, (p: unknown) => void> = {};
    const ws = {
      on: (event: string, handler: (p: unknown) => void) => {
        handlers[event] = handler;
        return () => {};
      },
      onAny: () => () => {},
      onReconnect: () => () => {},
    } as unknown as WSClient;
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });
    send = (event, payload) => act(() => handlers[event]?.(payload));
    emit = (payload) => send("issue:updated", payload);
  });

  afterEach(() => {
    cleanup();
    discardCoalescedRefreshes(qc);
    qc.clear();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  const refreshed = () =>
    (Object.keys(boardKeys) as Board[]).filter((name) => qc.getQueryState(boardKeys[name])?.isInvalidated);
  const nextWindow = () => act(() => vi.advanceTimersByTimeAsync(COALESCED_REFRESH_WINDOW_MS));

  const everyRow: Board[] = ["rows", "risks", "otherGroupRisks", "workbench"];
  const projectTask: Board[] = ["rows", "risks", "otherGroupRisks", "tasks", "workbench"];

  it.each<[string, Partial<Issue>, Partial<IssueUpdatedPayload>, Board[]]>([
    ["a title, which only the task lists show", { title: "Renamed" }, { title_changed: true }, ["risks", "otherGroupRisks", "tasks"]],
    ["a description autosave", { description: "Body" }, {}, []],
    ["a start date, which no board reads", { start_date: "2026-12-22" }, { start_date_changed: true }, []],
    ["a status change", { status: "done" }, { status_changed: true }, projectTask],
    ["a reassignment", { assignee_type: "member", assignee_id: "u2" }, { assignee_changed: true }, projectTask],
    ["a project move", { project_id: "project-2" }, { project_changed: true }, [...projectTask, "otherTasks"]],
    [
      "a move out of its project",
      { project_id: null },
      { project_changed: true },
      [...projectTask, "noProjectTasks", "noProjectProgress"],
    ],
    ["a due date", { due_date: "2026-12-23" }, { due_date_changed: true }, everyRow],
    ["a priority, which only orders the risks", { priority: "high" }, { priority_changed: true }, ["risks", "otherGroupRisks"]],
    ["a blocker", {}, { blockers_changed: true }, everyRow],
    ["a stage", { stage: 2 }, { stage_changed: true }, everyRow],
    ["a new parent", { parent_issue_id: "parent-1" }, { parent_changed: true }, everyRow],
  ])("refreshes what %s moves", async (_name, patch, flags, expected) => {
    for (const cached of [true, false]) {
      for (const key of Object.values(boardKeys)) qc.setQueryData(key, {});
      qc.removeQueries({ queryKey: issueKeys.all(WS) });
      if (cached) qc.setQueryData(issueKeys.detail(WS, issue.id), issue);
      emit({ issue: { ...issue, ...patch, revision: 2 }, ...NO_CHANGE, ...flags });
      // Coalesced: nothing is refetched with the event itself.
      expect(refreshed()).toEqual([]);
      await nextWindow();
      if (!cached && flags.project_changed) {
        // The project it left is unknown, so every task list may be affected.
        expect(refreshed()).toEqual(Object.keys(boardKeys));
      } else {
        expect(new Set(refreshed())).toEqual(new Set(expected));
      }
    }
  });

  it("refreshes the tasks outside every project when one of them changes status", async () => {
    qc.setQueryData(issueKeys.detail(WS, issue.id), { ...issue, project_id: null });
    emit({ issue: { ...issue, project_id: null, status: "done", revision: 2 }, ...NO_CHANGE, status_changed: true });
    await nextWindow();
    expect(new Set(refreshed())).toEqual(new Set([...everyRow, "noProjectTasks", "noProjectProgress"]));
  });

  it("refreshes the boards an issue is created in, with or without a project", async () => {
    send("issue:created", { issue });
    expect(refreshed()).toEqual([]);
    await nextWindow();
    expect(new Set(refreshed())).toEqual(new Set(projectTask));

    for (const key of Object.values(boardKeys)) qc.setQueryData(key, {});
    send("issue:created", { issue: { ...issue, id: "issue-2", project_id: null } });
    await nextWindow();
    expect(new Set(refreshed())).toEqual(new Set([...everyRow, "noProjectTasks", "noProjectProgress"]));
  });

  it("refreshes every board query when an issue is deleted, since the event names no project", async () => {
    send("issue:deleted", { issue_id: issue.id });
    expect(refreshed()).toEqual([]);
    await nextWindow();
    expect(refreshed()).toEqual(Object.keys(boardKeys));
  });

  describe("delivery overview on an open parent issue", () => {
    const overview = issueDeliveryKeys.issue(WS, "root-1", "todo");
    const root = { ...issue, id: "root-1" };
    // Two levels down, so neither the event nor the cache leads to the root.
    const grandchild = { ...issue, id: "grandchild-1", parent_issue_id: "child-1" };
    const update = (target: Issue, flags: Partial<IssueUpdatedPayload>) =>
      emit({ issue: { ...target, revision: 2 }, ...NO_CHANGE, ...flags });
    const stale = () => qc.getQueryState(overview)?.isInvalidated;

    beforeEach(() => qc.setQueryData(overview, {}));

    it.each<[string, () => void]>([
      ["the parent itself changes status", () => update({ ...root, status: "done" }, { status_changed: true })],
      ["a nested sub-issue changes status", () => update({ ...grandchild, status: "done" }, { status_changed: true })],
      ["a nested sub-issue moves to another project", () => update({ ...grandchild, project_id: "project-2" }, { project_changed: true })],
      ["a nested sub-issue gets another parent", () => update({ ...grandchild, parent_issue_id: "child-2" }, { parent_changed: true })],
      ["a nested sub-issue is created", () => send("issue:created", { issue: grandchild })],
      ["a nested sub-issue is deleted", () => send("issue:deleted", { issue_id: grandchild.id })],
    ])("refreshes when %s", async (_name, change) => {
      change();
      expect(stale()).toBe(false);
      await nextWindow();
      expect(stale()).toBe(true);
    });

    it("stays as it is on a title, description, priority or date", async () => {
      update({ ...root, title: "Renamed" }, { title_changed: true });
      update({ ...root, description: "Body" }, {});
      update({ ...grandchild, priority: "high" }, { priority_changed: true });
      update({ ...grandchild, due_date: "2026-12-23" }, { due_date_changed: true });
      await nextWindow();
      expect(stale()).toBe(false);
    });
  });

  it("does not take a description event without a stage flag for a stage change", async () => {
    const { stage_changed: _stage, blockers_changed: _blockers, ...flags } = NO_CHANGE;
    emit({ issue: { ...issue, stage: 2, description: "Body", revision: 2 }, ...flags });
    await nextWindow();
    expect(refreshed()).toEqual([]);
  });

  it("holds the refresh while the page is hidden", async () => {
    focusManager.setFocused(false);
    emit({ issue: { ...issue, status: "done", revision: 2 }, ...NO_CHANGE, status_changed: true });
    await nextWindow();
    expect(refreshed()).toEqual([]);
    await act(async () => focusManager.setFocused(true));
    await nextWindow();
    expect(refreshed()).toContain("workbench");
  });
});

describe("issueWriteMovesWorkbench", () => {
  it("skips this client's own text, priority and start date writes", () => {
    expect(issueWriteMovesWorkbench({ title: "Renamed", title_base: "Task" })).toBe(false);
    expect(issueWriteMovesWorkbench({ description: "Body", priority: "high", start_date: null })).toBe(false);
  });

  it("keeps the writes the workbench reads, clearing included", () => {
    expect(issueWriteMovesWorkbench({ title: "Renamed", assignee_id: null })).toBe(true);
    expect(issueWriteMovesWorkbench({ due_date: null })).toBe(true);
    expect(issueWriteMovesWorkbench({ remove_blocked_by: ["issue-2"] })).toBe(true);
  });
});
