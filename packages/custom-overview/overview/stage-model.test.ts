// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { AgentTask, TaskContextReceiptResponse, TaskMessagePayload } from "@multica/core/types";
import {
  buildRunStages,
  buildStageRows,
  collectStageAdvice,
  isLiveRun,
  pairedToolLatencies,
  spanSeconds,
  type StageId,
} from "./stage-model";

function task(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "t1",
    agent_id: "a1",
    runtime_id: "r1",
    issue_id: "i1",
    status: "completed",
    priority: 0,
    created_at: "2026-01-01T10:00:00Z",
    dispatched_at: "2026-01-01T10:01:00Z",
    started_at: "2026-01-01T10:02:00Z",
    completed_at: "2026-01-01T10:04:00Z",
    result: null,
    error: null,
    ...overrides,
  } as AgentTask;
}

const receipt: TaskContextReceiptResponse = {
  receipt: {
    schema_version: 1,
    runtime: "codebuddy",
    model: "hy4",
    prompt_bytes: 150_000,
    brief_bytes: 2_000,
    brief_delivery: "file",
    resumed_session: false,
    fresh_retry: true,
    mcp_servers: ["multica", "git"],
    sources: [
      { kind: "runtime_brief", bytes: 2_000, delivery: "file", load: "verified" },
      { kind: "doc", bytes: 8_000, delivery: "inline", load: "delivered" },
    ],
  },
  recorded_at: "2026-01-01T10:01:30Z",
};

function message(overrides: Partial<TaskMessagePayload> & { type: TaskMessagePayload["type"] }): TaskMessagePayload {
  return { task_id: "t1", issue_id: "i1", seq: 0, ...overrides };
}

function messages(...types: TaskMessagePayload["type"][]): TaskMessagePayload[] {
  return types.map((type, index) => message({ type, seq: index }));
}

function stage(rows: ReturnType<typeof buildStageRows>, id: StageId) {
  return rows.find((row) => row.id === id)!;
}

describe("spanSeconds", () => {
  it("truncates a real span to whole seconds", () => {
    expect(spanSeconds("2026-01-01T10:00:00.100Z", "2026-01-01T10:00:05.999Z")).toBe(5);
  });

  it("returns null for missing or invalid timestamps, never zero", () => {
    expect(spanSeconds(null, "2026-01-01T10:00:00Z")).toBeNull();
    expect(spanSeconds("not-a-date", "2026-01-01T10:00:00Z")).toBeNull();
    expect(spanSeconds("2026-01-01T11:00:00Z", "2026-01-01T10:00:00Z")).toBeNull();
  });
});

describe("pairedToolLatencies", () => {
  it("pairs tool_use with tool_result by call_id using real event timestamps", () => {
    const paired = pairedToolLatencies([
      message({ type: "tool_use", call_id: "c1", tool: "Read", created_at: "2026-01-01T10:02:00Z" }),
      message({ type: "tool_result", call_id: "c1", created_at: "2026-01-01T10:02:03Z" }),
      message({ type: "tool_use", call_id: "c2", tool: "Bash", created_at: "2026-01-01T10:02:04Z" }),
    ]);
    // Only completed pairs are evidence; an in-flight tool call is not a latency.
    expect(paired).toEqual([{ tool: "Read", seconds: 3 }]);
    expect(pairedToolLatencies([
      message({ type: "tool_use", call_id: "c2", tool: "Bash", created_at: "2026-01-01T10:02:04Z" }),
    ])).toEqual([]);
  });

  it("reports tool latency only when at least one pair has both timestamps", () => {
    const rows = buildStageRows(task(), {
      messages: [
        message({ type: "tool_use", call_id: "c1", tool: "Read", created_at: "2026-01-01T10:02:00Z" }),
        message({ type: "tool_result", call_id: "c1", created_at: "2026-01-01T10:02:45Z" }),
      ],
    });
    const signal = stage(rows, "execution").signals.find((item) => item.id === "tool_latency");
    expect(signal).toEqual({ id: "tool_latency", value: "45s", reported: true });
    expect(stage(rows, "execution").advice).toContain("tool_latency");
  });
});

describe("buildStageRows", () => {
  it("derives queue, dispatch and execution spans from persisted timestamps", () => {
    const rows = buildStageRows(task());
    expect(stage(rows, "queue").seconds).toBe(60);
    expect(stage(rows, "dispatch").seconds).toBe(60);
    expect(stage(rows, "execution").seconds).toBe(120);
  });

  it("falls back to started_at for the queue end when dispatched_at is absent", () => {
    const rows = buildStageRows(task({ dispatched_at: null }));
    expect(stage(rows, "queue").seconds).toBe(120);
    expect(stage(rows, "dispatch").seconds).toBeNull();
  });

  it("never invents a context duration or stage-level tokens", () => {
    const rows = buildStageRows(task(), { receipt, messages: messages("text") });
    expect(stage(rows, "context").seconds).toBeNull();
    expect(stage(rows, "context").tokens).toBeNull();
    expect(stage(rows, "queue").tokens).toBeNull();
    expect(stage(rows, "dispatch").tokens).toBeNull();
  });

  it("shows run-level tokens only on execution and marks their scope", () => {
    const rows = buildStageRows(task({
      usage: [{ model: "hy4", input_tokens: 100, output_tokens: 20, cache_read_tokens: 5, cache_write_tokens: 1 }],
    }));
    const execution = stage(rows, "execution");
    expect(execution.tokens?.tokens).toBe(126);
    expect(execution.tokenScope).toBe("run");
    expect(stage(rows, "execution").signals.find((s) => s.id === "token_scope")?.reported).toBe(true);
  });

  it("keeps missing usage unreported instead of turning it into zero", () => {
    const execution = stage(buildStageRows(task()), "execution");
    expect(execution.tokens).toBeNull();
    expect(execution.tokenScope).toBe("none");
    expect(execution.signals.find((s) => s.id === "token_scope")?.reported).toBe(false);
  });

  it("uses receipt fields as real context attribution signals", () => {
    const context = stage(buildStageRows(task(), { receipt }), "context");
    expect(context.signals.find((s) => s.id === "prompt_bytes")).toEqual({ id: "prompt_bytes", value: "150000", reported: true });
    expect(context.signals.find((s) => s.id === "context_bytes")?.value).toBe("10000");
    expect(context.signals.find((s) => s.id === "context_sources")?.value).toBe("2");
    expect(context.signals.find((s) => s.id === "mcp_servers")?.value).toBe("2");
    expect(context.signals.find((s) => s.id === "recorded_at")?.value).toBe("2026-01-01T10:01:30Z");
  });

  it("marks context attribution unreported when no receipt exists", () => {
    const context = stage(buildStageRows(task(), { receipt: { receipt: null } }), "context");
    expect(context.signals.every((s) => !s.reported)).toBe(true);
  });

  it("counts transcript events only when a transcript was loaded", () => {
    const loaded = stage(buildStageRows(task(), {
      messages: messages("thinking", "tool_use", "tool_result", "error", "text"),
    }), "execution");
    expect(loaded.signals.find((s) => s.id === "thinking")?.value).toBe("1");
    expect(loaded.signals.find((s) => s.id === "tool_calls")?.value).toBe("1");
    expect(loaded.signals.find((s) => s.id === "tool_results")?.value).toBe("1");
    expect(loaded.signals.find((s) => s.id === "errors")?.value).toBe("1");

    const absent = stage(buildStageRows(task()), "execution");
    expect(absent.signals.find((s) => s.id === "tool_calls")?.reported).toBe(false);
    expect(absent.signals.find((s) => s.id === "errors")?.reported).toBe(false);
  });

  it("leaves timestamps of in-flight runs unreported", () => {
    const rows = buildStageRows(task({ status: "running", completed_at: null }));
    expect(stage(rows, "execution").seconds).toBeNull();
  });

  it("produces actionable, evidence-backed advice", () => {
    const rows = buildStageRows(task({
      attempt: 2,
      parent_task_id: "parent",
      failure_reason: "agent_error.timeout",
    }), { receipt, messages: messages(...Array<TaskMessagePayload["type"]>(21).fill("tool_use"), "error") });
    expect(stage(rows, "queue").advice).toContain("retry");
    expect(stage(rows, "context").advice).toContain("context_size");
    expect(stage(rows, "context").advice).toContain("session_reuse");
    expect(stage(rows, "execution").advice).toContain("failures");
    expect(stage(rows, "execution").advice).toContain("tools");
    expect(collectStageAdvice(rows)).toContain("retry");
  });
});

describe("buildRunStages", () => {
  it("compares the same task's runs by attempt and flags retries", () => {
    const rows = buildRunStages([
      task({ id: "r1" }),
      task({ id: "r2", attempt: 2, parent_task_id: "r1" }),
    ]);
    expect(rows.map((row) => row.taskId)).toEqual(["r2", "r1"]);
    expect(rows[0]!.isRetry).toBe(true);
    expect(rows[0]!.attempt).toBe(2);
    expect(rows[1]!.isRetry).toBe(false);
    expect(rows[0]!.executionSeconds).toBe(120);
  });

  it("keeps cross-task rows distinguishable and unreported tokens honest", () => {
    const rows = buildRunStages([
      task({ id: "r1", issue_id: "i1", issue_identifier: "MULT-1", usage: undefined }),
      task({ id: "r2", issue_id: "i2", issue_identifier: "MULT-2", usage: [{ model: "m", input_tokens: 5, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }] }),
    ]);
    expect(rows.find((row) => row.taskId === "r1")?.issueLabel).toBe("MULT-1");
    expect(rows.find((row) => row.taskId === "r1")?.tokens).toBeNull();
    expect(rows.find((row) => row.taskId === "r2")?.tokens).toBe(5);
  });
});

describe("isLiveRun", () => {
  it("follows runs that can still write messages and stops at a final state", () => {
    for (const status of ["queued", "dispatched", "waiting_local_directory", "running"] as const) {
      expect(isLiveRun(task({ status }))).toBe(true);
    }
    for (const status of ["completed", "failed", "cancelled"] as const) {
      expect(isLiveRun(task({ status }))).toBe(false);
    }
  });
});
