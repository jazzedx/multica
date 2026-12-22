import type { AgentTask } from "@multica/core/types";

/**
 * Where a run's time went, derived from timestamps every run already carries,
 * so it also works for past runs:
 *
 * - queued: created -> dispatched (a machine claimed it);
 * - preparing: dispatched -> started (skills, workspace, any directory wait);
 * - first_reply: started -> first message in the run log;
 * - working: first message -> completed.
 *
 * A stage whose boundary is missing has `ms: null`, which readers show as "not
 * recorded", never as zero.
 */
export type RunStageId = "queued" | "preparing" | "first_reply" | "working";

const STAGES: readonly RunStageId[] = ["queued", "preparing", "first_reply", "working"];

export interface RunStage {
  id: RunStageId;
  ms: number | null;
}

export interface RunStageTiming {
  /** In order. Stages the run has not reached, or never reached, are left out. */
  stages: RunStage[];
  totalMs: number | null;
}

type TimedTask = Pick<AgentTask, "status" | "created_at" | "dispatched_at" | "started_at" | "completed_at">;

/** Message times come from the runtime's computer and the rest from the
 *  server. Clocks this close count as the same moment; a larger disagreement
 *  makes the timestamp unusable. */
const CLOCK_SKEW_TOLERANCE_MS = 5_000;

/** How long a run waits before it starts, before the wait is worth a mention. */
const NOTABLE_WAIT_MS = 10_000;

function parse(iso: string | null | undefined): number | null {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

function fit(at: number | null, min: number | null, max: number | null): number | null {
  if (at === null) return null;
  if (min !== null && at < min) return min - at <= CLOCK_SKEW_TOLERANCE_MS ? min : null;
  if (max !== null && at > max) return at - max <= CLOCK_SKEW_TOLERANCE_MS ? max : null;
  return at;
}

export function buildRunStageTiming(
  task: TimedTask,
  {
    firstMessageAt,
    now,
  }: {
    firstMessageAt?: string | null;
    /** The current time while the run is live; omit once it has ended. */
    now?: number;
  } = {},
): RunStageTiming {
  const completed = parse(task.completed_at);
  const live = completed === null && now !== undefined;

  // Start of each stage, in order, each kept between its neighbours.
  const starts: (number | null)[] = [];
  let latest: number | null = null;
  for (const iso of [task.created_at, task.dispatched_at, task.started_at, firstMessageAt]) {
    const at = fit(parse(iso), latest, completed);
    starts.push(at);
    latest = at ?? latest;
  }
  // The reader's clock can trail the server's.
  const end = completed ?? (live && latest !== null ? Math.max(now, latest) : null);

  // A run that ended without starting spent its time in the last stage it
  // reached. Any other ended run went through all of them.
  const neverStarted = (task.status === "cancelled" || task.status === "failed")
    && starts[2] === null && starts[3] === null;
  const lastStage = live || neverStarted
    ? Math.max(0, starts.findLastIndex((at) => at !== null))
    : STAGES.length - 1;

  const stages = STAGES.slice(0, lastStage + 1).map((id, index): RunStage => {
    const from = starts[index] ?? null;
    const to = index === lastStage ? end : (starts[index + 1] ?? null);
    return { id, ms: from !== null && to !== null && to >= from ? to - from : null };
  });
  const created = starts[0] ?? null;
  return { stages, totalMs: created !== null && end !== null && end >= created ? end - created : null };
}

/** Created -> started when the wait is long enough to mention, else null. */
export function notableRunWaitMs(task: Pick<AgentTask, "created_at" | "started_at">): number | null {
  const created = parse(task.created_at);
  const started = parse(task.started_at);
  if (created === null || started === null) return null;
  const waited = started - created;
  return waited > NOTABLE_WAIT_MS ? waited : null;
}
