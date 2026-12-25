import type {
  AgentTask,
  TaskContextReceiptResponse,
  TaskMessagePayload,
} from "@multica/core/types";
import { runTime } from "./time-model";
import { runUsage, type TokenBreakdown } from "./usage-model";

/**
 * Stage-level view of one task run, derived ONLY from fields that are already
 * persisted and returned by `GET /api/issues/:id/task-runs` (plus the two
 * on-demand run-detail endpoints for context receipts and transcripts).
 *
 * The daemon's measured per-phase breakdown lives in `phase-model.ts`; this
 * model covers the surrounding lifecycle stages and never invents a phase
 * duration or a per-stage token split:
 *
 * - queue / dispatch / execution durations are real timestamp spans. The
 *   daemon reports `started_at` only after skills and the environment are
 *   ready, so the `dispatch` stage is preparation and is labelled as such;
 * - the context stage has no duration boundary, so its time is `null`;
 * - tokens exist at run level (per task/provider/model), so they are shown on
 *   the execution stage with `tokenScope: "run"` and are `null` everywhere
 *   else. When the run reported real phases, the phase card is what splits
 *   them — this row keeps showing the run total, labelled as such.
 *
 * Anything missing stays `null` / `reported: false` and the UI renders it as
 * "Not reported" rather than zero.
 */

export type StageId = "queue" | "dispatch" | "context" | "execution";

export type StageSource =
  | "task_timestamps"
  | "context_receipt"
  | "task_messages"
  | "task_usage";

export type StageSignalId =
  | "status"
  | "attempt"
  | "failure"
  | "runtime"
  | "prompt_bytes"
  | "brief_bytes"
  | "context_bytes"
  | "context_sources"
  | "mcp_servers"
  | "session"
  | "recorded_at"
  | "models"
  | "tool_calls"
  | "tool_results"
  | "tool_latency"
  | "thinking"
  | "errors"
  | "token_scope";

export type StageAdviceId =
  | "none"
  | "queue_backlog"
  | "retry"
  | "context_size"
  | "context_sources"
  | "session_reuse"
  | "failures"
  | "tools"
  | "tool_latency"
  | "models";

export interface StageSignal {
  id: StageSignalId;
  /** Stringified value of a real field. Empty when `reported` is false. */
  value: string;
  reported: boolean;
}

export interface StageRow {
  id: StageId;
  /** Whole seconds; null when the boundary timestamps are missing. */
  seconds: number | null;
  /** Token totals; null unless this stage has real token evidence. */
  tokens: TokenBreakdown | null;
  /** "run" = run-level tokens shown here for reference, not stage-metered. */
  tokenScope: "none" | "run";
  signals: StageSignal[];
  advice: StageAdviceId[];
  sources: StageSource[];
}

export interface StageDetailOptions {
  /** Omitted when the transcript was not loaded — never treat as zero. */
  messages?: readonly TaskMessagePayload[];
  /** Null when the run has no receipt or it was not loaded. */
  receipt?: TaskContextReceiptResponse | null;
}

/** Whole-second span from two persisted timestamps. Invalid or reversed
 * spans are unreported, never clamped to a misleading zero. */
export function spanSeconds(
  from: string | null | undefined,
  to: string | null | undefined,
): number | null {
  if (!from || !to) return null;
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.floor((end - start) / 1000);
}

function signal(id: StageSignalId, value: string | number | null | undefined, reported: boolean): StageSignal {
  return { id, value: reported && value !== null && value !== undefined ? String(value) : "", reported };
}

function countMessages(
  messages: readonly TaskMessagePayload[] | undefined,
  type: TaskMessagePayload["type"],
): number | null {
  if (!messages) return null;
  return messages.filter((message) => message.type === type).length;
}

function uniqueModels(task: AgentTask): string[] {
  const models = new Set<string>();
  for (const usage of task.usage ?? []) if (usage.model) models.add(usage.model);
  return [...models].sort();
}

/**
 * Tool latency from the real transcript pair: `tool_use` and `tool_result`
 * carrying the same call_id, with both daemon-reported created_at values.
 * Unpaired or untimestamped calls contribute nothing rather than a fake zero.
 */
export function pairedToolLatencies(
  messages: readonly TaskMessagePayload[] | undefined,
): Array<{ tool: string; seconds: number | null }> {
  if (!messages) return [];
  const pending = new Map<string, { tool: string; at: string | null }>();
  const paired: Array<{ tool: string; seconds: number | null }> = [];
  for (const message of messages) {
    if (!message.call_id) continue;
    if (message.type === "tool_use") {
      pending.set(message.call_id, { tool: message.tool ?? "", at: message.created_at ?? null });
    } else if (message.type === "tool_result") {
      const use = pending.get(message.call_id);
      if (!use) continue;
      paired.push({
        tool: use.tool,
        seconds: spanSeconds(use.at, message.created_at ?? null),
      });
      pending.delete(message.call_id);
    }
  }
  return paired;
}

/** Whether a run may still write transcript messages, so its stage view
 * must follow it live. */
export function isLiveRun(task: Pick<AgentTask, "status">): boolean {
  return ["queued", "dispatched", "waiting_local_directory", "running"].includes(task.status);
}

/** Stage breakdown for one run. The four stages are shown independently:
 * the context stage overlaps the dispatch window and must not be added to the
 * other durations. */
export function buildStageRows(task: AgentTask, options: StageDetailOptions = {}): StageRow[] {
  const receipt = options.receipt?.receipt ?? null;
  const failure = task.failure_reason || task.error || null;
  const models = uniqueModels(task);
  const usage = runUsage(task);
  const runtime = runTime(task);

  const promptBytes = receipt?.prompt_bytes ?? null;
  const briefBytes = receipt?.brief_bytes ?? null;
  const contextBytes = receipt
    ? receipt.sources.reduce((sum, source) => sum + (Number.isFinite(source.bytes) ? source.bytes : 0), 0)
    : null;
  const sourceCount = receipt ? receipt.sources.length : null;
  const mcpCount = receipt ? receipt.mcp_servers.length : null;

  const queueAdvice: StageAdviceId[] = [];
  const queueSeconds = spanSeconds(task.created_at, task.dispatched_at ?? task.started_at);
  if (queueSeconds !== null && queueSeconds > 300) queueAdvice.push("queue_backlog");
  if ((typeof task.attempt === "number" && task.attempt > 1) || task.parent_task_id) queueAdvice.push("retry");

  const contextAdvice: StageAdviceId[] = [];
  if (promptBytes !== null && promptBytes > 120_000) contextAdvice.push("context_size");
  if (sourceCount !== null && sourceCount > 24) contextAdvice.push("context_sources");
  if (receipt && (!receipt.resumed_session || receipt.fresh_retry)) contextAdvice.push("session_reuse");

  const executionAdvice: StageAdviceId[] = [];
  const errors = countMessages(options.messages, "error");
  const toolCalls = countMessages(options.messages, "tool_use");
  const latencies = pairedToolLatencies(options.messages)
    .map((entry) => entry.seconds)
    .filter((seconds): seconds is number => seconds !== null);
  const maxLatency = latencies.length > 0 ? Math.max(...latencies) : null;
  if (failure || (errors !== null && errors > 0)) executionAdvice.push("failures");
  if (toolCalls !== null && toolCalls > 20) executionAdvice.push("tools");
  if (maxLatency !== null && maxLatency > 30) executionAdvice.push("tool_latency");
  if (models.length > 1) executionAdvice.push("models");

  return [
    {
      id: "queue",
      seconds: queueSeconds,
      tokens: null,
      tokenScope: "none",
      signals: [
        signal("status", task.status, true),
        signal("attempt", task.attempt, typeof task.attempt === "number" && Number.isFinite(task.attempt)),
        signal("failure", failure, !!failure),
      ],
      advice: queueAdvice,
      sources: ["task_timestamps"],
    },
    {
      id: "dispatch",
      seconds: spanSeconds(task.dispatched_at, task.started_at),
      tokens: null,
      tokenScope: "none",
      signals: [signal("runtime", task.runtime_id, !!task.runtime_id)],
      advice: [],
      sources: ["task_timestamps"],
    },
    {
      id: "context",
      // No persisted boundary timestamp for "context ready" → do not invent one.
      seconds: null,
      tokens: null,
      tokenScope: "none",
      signals: [
        signal("prompt_bytes", promptBytes, promptBytes !== null),
        signal("brief_bytes", briefBytes, briefBytes !== null),
        signal("context_bytes", contextBytes, contextBytes !== null),
        signal("context_sources", sourceCount, sourceCount !== null),
        signal("mcp_servers", mcpCount, mcpCount !== null),
        signal(
          "session",
          receipt ? `resumed=${receipt.resumed_session};fresh=${receipt.fresh_retry ?? false}` : null,
          !!receipt,
        ),
        signal("recorded_at", options.receipt?.recorded_at, !!options.receipt?.recorded_at),
      ],
      advice: contextAdvice,
      sources: ["context_receipt"],
    },
    {
      id: "execution",
      seconds: runtime.seconds,
      tokens: usage.reported ? {
        input: usage.input,
        output: usage.output,
        cacheRead: usage.cacheRead,
        cacheWrite: usage.cacheWrite,
        tokens: usage.tokens,
      } : null,
      tokenScope: usage.reported ? "run" : "none",
      signals: [
        signal("models", models.join(", "), models.length > 0),
        signal("tool_calls", toolCalls, toolCalls !== null),
        signal("tool_results", countMessages(options.messages, "tool_result"), !!options.messages),
        signal("tool_latency", maxLatency === null ? null : `${maxLatency}s`, maxLatency !== null),
        signal("thinking", countMessages(options.messages, "thinking"), !!options.messages),
        signal("errors", errors, errors !== null),
        signal("failure", failure, !!failure),
        signal("token_scope", "run", usage.reported),
      ],
      advice: executionAdvice,
      sources: ["task_timestamps", "task_usage", "task_messages"],
    },
  ];
}

/** All actionable hints for a run, de-duplicated in a stable stage order. */
export function collectStageAdvice(rows: readonly StageRow[]): StageAdviceId[] {
  const seen = new Set<StageAdviceId>();
  for (const row of rows) {
    for (const advice of row.advice) if (advice !== "none") seen.add(advice);
  }
  return [...seen];
}

export interface RunStageComparison {
  taskId: string;
  /** Issue identifier when the rows span tasks; empty for one task's runs. */
  issueLabel: string;
  status: string;
  attempt: number | null;
  isRetry: boolean;
  queueSeconds: number | null;
  dispatchSeconds: number | null;
  executionSeconds: number | null;
  tokens: number | null;
  models: string[];
}

/** Same-task-across-runs and same-stage-across-tasks share this row shape,
 * so the board can switch the comparison scope without a second model. */
export function buildRunStages(tasks: readonly AgentTask[]): RunStageComparison[] {
  return tasks.map((task) => {
    const rows = buildStageRows(task);
    const stage = (id: StageId) => rows.find((row) => row.id === id)!;
    const usage = runUsage(task);
    return {
      taskId: task.id,
      issueLabel: task.issue_identifier ?? "",
      status: task.status,
      attempt: typeof task.attempt === "number" && Number.isFinite(task.attempt) ? task.attempt : null,
      isRetry: (typeof task.attempt === "number" && task.attempt > 1) || !!task.parent_task_id,
      queueSeconds: stage("queue").seconds,
      dispatchSeconds: stage("dispatch").seconds,
      executionSeconds: stage("execution").seconds,
      tokens: usage.reported ? usage.tokens : null,
      models: uniqueModels(task),
    };
  }).sort((a, b) => (b.attempt ?? 0) - (a.attempt ?? 0));
}
