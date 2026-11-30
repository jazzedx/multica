// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { setApiInstance } from "../api";
import { ApiClient } from "../api/client";
import type { TaskMessagePayload } from "../types";
import { applyToolCallToSquadGraph, fetchSquadGraph, invalidateSquadGraphQueries, squadGraphKeys } from "./graph";
import type { SquadGraph, SquadGraphRun } from "./graph-schema";

afterEach(() => vi.unstubAllGlobals());

const fetchGraph = (body: unknown) => {
  const fetch = vi.fn().mockResolvedValue(Response.json(body));
  vi.stubGlobal("fetch", fetch);
  setApiInstance(new ApiClient("https://api.example.test"));
  return { fetch, graph: fetchSquadGraph("squad-1", 24) };
};

const run = (over: Partial<SquadGraphRun> = {}): SquadGraphRun => ({
  id: "run-1",
  agent_id: "agent-1",
  runtime_id: "runtime-1",
  issue_id: "issue-1",
  status: "running",
  restricted: false,
  is_leader_task: false,
  sources: [],
  trigger_author_type: null,
  trigger_author_id: null,
  retry_of_task_id: null,
  rerun_of_task_id: null,
  originator_user_id: null,
  accountable_user_id: null,
  created_at: "2026-11-30T10:00:00Z",
  started_at: null,
  completed_at: null,
  failure_reason: null,
  tool_calls: 2,
  last_tool: "read_file",
  last_tool_seq: 5,
  ...over,
});

const graph = (runs: SquadGraphRun[]): SquadGraph => ({
  squad_id: "squad-1",
  window_hours: 24,
  generated_at: "2026-11-30T10:05:00Z",
  issues: [],
  runs,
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

describe("fetchSquadGraph", () => {
  it("asks for the window and fills what an older server leaves out", async () => {
    const { fetch, graph: result } = fetchGraph({
      squad_id: "squad-1",
      issues: [{ id: "issue-1", identifier: "MUL-1", status: "on_hold", extra: true }],
      runs: [
        { id: "run-1", agent_id: "agent-1", issue_id: "issue-1", status: "paused_by_admin" },
        { id: "run-2", agent_id: "agent-2", restricted: true, sources: [{ task_id: "run-1", agent_id: "agent-1", via: "relayed" }] },
      ],
    });
    const parsed = await result;

    expect(String(fetch.mock.calls[0]![0])).toContain("/api/squads/squad-1/graph?window_hours=24");
    expect(parsed.window_hours).toBe(24);
    expect(parsed.truncated).toBe(false);
    expect(parsed.issues[0]).toMatchObject({
      status: "on_hold",
      blocked_by: [],
      blocked_count: 0,
      assignee_id: null,
      creator_type: "",
      creator_id: null,
    });
    expect(parsed.runs[0]).toMatchObject({
      status: "paused_by_admin",
      restricted: false,
      runtime_id: "",
      sources: [],
      originator_user_id: null,
      accountable_user_id: null,
      tool_calls: 0,
      last_tool: null,
      last_tool_seq: 0,
    });
    // A restricted run has no issue, and a source kind this client has never
    // heard of is still an upstream.
    expect(parsed.runs[1]).toMatchObject({
      restricted: true,
      issue_id: "",
      sources: [{ task_id: "run-1", agent_id: "agent-1", via: "relayed", comment_id: null }],
    });
  });

  // An empty fallback would draw a quiet squad; failing shows the retry state.
  it.each([
    ["a null body", null],
    ["a missing squad id", { issues: [], runs: [] }],
    ["runs that are not a list", { squad_id: "squad-1", runs: "none" }],
    ["a run without an agent", { squad_id: "squad-1", runs: [{ id: "run-1", issue_id: "issue-1" }] }],
    ["a source without a run", { squad_id: "squad-1", runs: [{ id: "run-1", agent_id: "agent-1", sources: [{ via: "trigger" }] }] }],
  ])("fails for %s", async (_name, body) => {
    await expect(fetchGraph(body).graph).rejects.toThrow("malformed");
  });
});

describe("applyToolCallToSquadGraph", () => {
  it("counts a new tool call and names it", () => {
    const before = graph([run(), run({ id: "run-2" })]);
    const after = applyToolCallToSquadGraph(before, frame());

    expect(after.runs[0]).toMatchObject({ tool_calls: 3, last_tool: "bash", last_tool_seq: 6 });
    expect(after.runs[1]).toBe(before.runs[1]);
  });

  it.each([
    ["a frame the snapshot already counted", frame({ seq: 5 })],
    ["a frame that is not a tool call", frame({ type: "text" })],
    ["a run that is not on the graph", frame({ task_id: "run-9" })],
  ])("ignores %s", (_name, ignored) => {
    const before = graph([run()]);
    expect(applyToolCallToSquadGraph(before, ignored)).toBe(before);
  });
});

describe("invalidateSquadGraphQueries", () => {
  it("marks every graph of the workspace stale and nothing else", () => {
    const qc = new QueryClient();
    const mine = squadGraphKeys.window("ws-1", "squad-1", 24);
    const wider = squadGraphKeys.window("ws-1", "squad-2", 168);
    const elsewhere = squadGraphKeys.window("ws-2", "squad-1", 24);
    const members = ["workspaces", "ws-1", "squads", "squad-1", "members-status"];
    for (const key of [mine, wider, elsewhere, members]) qc.setQueryData(key, {});

    invalidateSquadGraphQueries(qc, "ws-1");

    const stale = (key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated;
    expect([stale(mine), stale(wider), stale(elsewhere), stale(members)]).toEqual([true, true, false, false]);
  });
});
