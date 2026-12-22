// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { setApiInstance } from "../api";
import { ApiClient } from "../api/client";
import { COALESCED_REFRESH_WINDOW_MS } from "../realtime/coalesced-refresh";
import type { TaskMessagePayload } from "../types";
import {
  applyToolCallToCollaboration,
  collaborationKeys,
  collaborationOptions,
  fetchCollaboration,
  invalidateCollaborationQueries,
} from "./index";
import type { Collaboration, CollaborationRun } from "./schema";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const fetchSnapshot = (body: unknown, squadId?: string) => {
  const fetch = vi.fn().mockResolvedValue(Response.json(body));
  vi.stubGlobal("fetch", fetch);
  setApiInstance(new ApiClient("https://api.example.test"));
  return { fetch, snapshot: fetchCollaboration(168, squadId) };
};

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

const collaboration = (runs: CollaborationRun[]): Collaboration => ({
  window_hours: 24,
  issue_durations: {},
  generated_at: "2026-12-01T10:05:00Z",
  issues: [],
  runs,
  unattached: [],
  truncated: false,
});

const frame = (over: Partial<TaskMessagePayload> = {}): TaskMessagePayload => ({
  task_id: "run-1",
  issue_id: "issue-1",
  seq: 6,
  type: "tool_use",
  tool: "bash",
  ...over,
});

describe("fetchCollaboration", () => {
  it("asks for the window and fills what an older server leaves out", async () => {
    const { fetch, snapshot } = fetchSnapshot({
      issues: [{ id: "issue-1", identifier: "MUL-1", status: "on_hold", extra: true }],
      runs: [
        { id: "run-1", agent_id: "agent-1", issue_id: "issue-1", status: "paused_by_admin", squad_id: "squad-1" },
        { id: "run-2", agent_id: "agent-2", restricted: true, sources: [{ task_id: "run-1", agent_id: "agent-1", via: "relayed" }] },
      ],
      unattached: [{ agent_id: "agent-1", kind: "voice", runs: 3 }],
    });
    const parsed = await snapshot;

    const url = String(fetch.mock.calls[0]![0]);
    expect(url).toContain("/api/dashboard/collaboration?window_hours=168");
    // The whole workspace: no squad is named.
    expect(url).not.toContain("squad_id");
    expect(parsed.window_hours).toBe(24);
    expect(parsed.truncated).toBe(false);
    // With no root named, an issue is the top of its own tree.
    expect(parsed.issues[0]).toMatchObject({
      status: "on_hold",
      root_issue_id: "issue-1",
      parent_issue_id: null,
      assignee_id: null,
      creator_type: "",
      creator_id: null,
      blocked_by: [],
      blocked_count: 0,
    });
    expect(parsed.issues[0]!.requester_id).toBeNull();
    expect(parsed.runs[0]).toMatchObject({
      status: "paused_by_admin",
      squad_id: "squad-1",
      restricted: false,
      runtime_id: "",
      sources: [],
      originator_user_id: null,
      accountable_user_id: null,
      tool_calls: 0,
      last_tool: null,
      last_tool_seq: 0,
      transcript_purged_at: null,
      transcript_purged_by: "",
    });
    // A restricted run has no issue, and a source kind this client has never
    // heard of is still an upstream.
    expect(parsed.runs[1]).toMatchObject({
      restricted: true,
      issue_id: "",
      squad_id: null,
      sources: [{ task_id: "run-1", agent_id: "agent-1", via: "relayed", comment_id: null }],
    });
    // A kind this client has never heard of still counts.
    expect(parsed.unattached).toEqual([{ agent_id: "agent-1", kind: "voice", runs: 3, in_flight: 0, failed: 0 }]);
  });

  it("names the squad when one squad's snapshot is asked for", async () => {
    const { fetch, snapshot } = fetchSnapshot({ issues: [], runs: [] }, "squad-1");
    await snapshot;
    expect(String(fetch.mock.calls[0]![0])).toContain("/api/dashboard/collaboration?window_hours=168&squad_id=squad-1");
  });

  it("keeps an upstream's squad apart from one the server did not name", async () => {
    const parsed = await fetchSnapshot({
      issues: [{ id: "issue-1", identifier: "MUL-1", requester_id: "ann" }],
      runs: [
        {
          id: "run-2",
          agent_id: "agent-2",
          issue_id: "issue-1",
          sources: [
            { task_id: "a", agent_id: "agent-1", squad_id: "squad-1" },
            { task_id: "b", agent_id: "agent-1", squad_id: null },
            { task_id: "c", agent_id: "agent-1" },
          ],
        },
      ],
    }).snapshot;
    expect(parsed.issues[0]!.requester_id).toBe("ann");
    expect(parsed.runs[0]!.sources.map((source) => source.squad_id)).toEqual(["squad-1", null, undefined]);
  });

  it("reads an answer without the unattached count as none", async () => {
    const parsed = await fetchSnapshot({ issues: [], runs: [] }).snapshot;
    expect(parsed.unattached).toEqual([]);
  });

  // An empty fallback would draw a quiet workspace; failing shows the retry state.
  it.each([
    ["a null body", null],
    ["no runs", { issues: [] }],
    ["runs that are not a list", { issues: [], runs: "none" }],
    ["a run without an agent", { issues: [], runs: [{ id: "run-1", issue_id: "issue-1" }] }],
    ["a source without a run", { issues: [], runs: [{ id: "run-1", agent_id: "agent-1", sources: [{ via: "trigger" }] }] }],
    ["an issue without an identifier", { issues: [{ id: "issue-1" }], runs: [] }],
  ])("rejects %s", async (_name, body) => {
    await expect(fetchSnapshot(body).snapshot).rejects.toThrow(/malformed/);
  });
});

describe("collaborationOptions", () => {
  it("hands the request the query's abort signal, so a discarded refetch stops on the server too", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    setApiInstance(new ApiClient("https://api.example.test"));
    const qc = new QueryClient();
    const options = collaborationOptions("ws-1", 0);
    const request = qc.fetchQuery(options).catch(() => {});
    await vi.waitFor(() => expect(signals).toHaveLength(1));

    await qc.cancelQueries({ queryKey: options.queryKey });
    expect(signals[0]?.aborted).toBe(true);
    await request;
  });
});

describe("applyToolCallToCollaboration", () => {
  it("counts a new tool call and names it", () => {
    const before = collaboration([run(), run({ id: "run-2" })]);
    const after = applyToolCallToCollaboration(before, frame());

    expect(after.runs[0]).toMatchObject({ tool_calls: 3, last_tool: "bash", last_tool_seq: 6 });
    expect(after.runs[1]).toBe(before.runs[1]);
  });

  it.each([
    ["a frame the snapshot already counted", frame({ seq: 5 })],
    ["a frame that is not a tool call", frame({ type: "text" })],
    ["a run that is not in the snapshot", frame({ task_id: "run-9" })],
  ])("ignores %s", (_name, ignored) => {
    const before = collaboration([run()]);
    expect(applyToolCallToCollaboration(before, ignored)).toBe(before);
  });
});

describe("collaborationKeys", () => {
  it("keeps the workspace's snapshot, each squad's and each window apart", () => {
    const keys = [
      collaborationOptions("ws-1", 24).queryKey,
      collaborationOptions("ws-1", 168).queryKey,
      collaborationOptions("ws-1", 24, "squad-1").queryKey,
      collaborationOptions("ws-1", 168, "squad-1").queryKey,
      collaborationOptions("ws-1", 24, "squad-2").queryKey,
    ].map((key) => JSON.stringify(key));
    expect(new Set(keys).size).toBe(keys.length);
    expect(collaborationOptions("ws-1", 24).queryKey).toEqual(collaborationKeys.window("ws-1", 24));
    expect(collaborationOptions("ws-1", 24, "squad-1").queryKey).toEqual(collaborationKeys.squad("ws-1", "squad-1", 24));
  });
});

describe("invalidateCollaborationQueries", () => {
  it("refetches every snapshot of the workspace and nothing else", async () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    const mine = [
      collaborationKeys.window("ws-1", 24),
      collaborationKeys.window("ws-1", 168),
      collaborationKeys.squad("ws-1", "squad-1", 24),
      collaborationKeys.squad("ws-1", "squad-2", 168),
    ];
    const others = [
      collaborationKeys.window("ws-2", 24),
      collaborationKeys.squad("ws-2", "squad-1", 24),
      ["workspaces", "ws-1", "squads", "squad-1", "members-status"],
    ];
    for (const key of [...mine, ...others]) qc.setQueryData(key, {});

    invalidateCollaborationQueries(qc, "ws-1");
    await vi.advanceTimersByTimeAsync(COALESCED_REFRESH_WINDOW_MS);

    const stale = (key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated;
    expect(mine.map(stale)).toEqual([true, true, true, true]);
    expect(others.map(stale)).toEqual([false, false, false]);
  });
});
