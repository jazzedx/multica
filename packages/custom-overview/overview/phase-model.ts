import type { AgentTask, TaskPhaseTiming } from "@multica/core/types";
import { emptyBreakdown, type TokenBreakdown } from "./usage-model";

/**
 * Real per-phase breakdown of one run, built ONLY from the daemon's measured
 * `phase_timings` / `phase_usage` rows.
 *
 * This model exists because a run-level aggregate cannot answer "why did this
 * run take 34 minutes and 11.9M tokens". Every number here is a daemon
 * measurement, so the rules are strict:
 *
 * - a run that never reported phases produces NO rows at all — the caller must
 *   render "not reported", never a zero breakdown;
 * - a phase that reported no tokens has `tokens: null`, not zero;
 * - a measurement that is negative or non-finite is treated as unreported
 *   rather than clamped to a misleading zero.
 */

/** Lifecycle order the board renders. Unknown phases sort after it, so a newer
 * daemon's phase is kept rather than dropped — dropping it would silently
 * shrink the reported run time. */
export const PHASE_ORDER = ["prepare", "waiting", "reasoning", "tool", "finalize"] as const;

export type PhaseId = (typeof PHASE_ORDER)[number] | (string & {});

export interface PhaseBreakdownRow {
  phase: PhaseId;
  /** Whole seconds; null when this phase has no usable measurement. */
  seconds: number | null;
  /** Token totals for this phase; null unless it reported usage. */
  tokens: TokenBreakdown | null;
  /** "phase" = genuinely metered per phase. "none" = no token evidence. */
  tokenScope: "none" | "phase";
  /** Distinct models that contributed usage to this phase, sorted. */
  models: string[];
}

function measuredSeconds(entry: TaskPhaseTiming): number | null {
  const ms = entry.phase_elapsed_ms;
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  return Math.floor(ms / 1000);
}

/**
 * Whether this run reported any phase data at all. `false` is the historical
 * case: the run predates phase collection, or its daemon is older.
 */
export function phaseBreakdownReported(task: AgentTask): boolean {
  return (task.phase_timings?.length ?? 0) > 0;
}

function phaseRank(phase: string): number {
  const index = (PHASE_ORDER as readonly string[]).indexOf(phase);
  // Unknown phases sort last, keeping the server's relative order among them.
  return index === -1 ? PHASE_ORDER.length : index;
}

/**
 * Phase breakdown for one run. An empty array means the run reported no phase
 * data — which the caller must show as "not reported".
 */
export function buildPhaseBreakdown(task: AgentTask): PhaseBreakdownRow[] {
  const timings = (task.phase_timings ?? []).filter((entry) => entry.phase !== "");
  const usage = (task.phase_usage ?? []).filter((entry) => entry.phase !== "");
  if (timings.length === 0 && usage.length === 0) return [];

  const phases = new Map<string, PhaseBreakdownRow>();
  const ensure = (phase: string): PhaseBreakdownRow => {
    let row = phases.get(phase);
    if (!row) {
      row = { phase, seconds: null, tokens: null, tokenScope: "none", models: [] };
      phases.set(phase, row);
    }
    return row;
  };

  for (const entry of timings) {
    // A lifecycle mark is a boundary, not a phase: its elapsed time is the gap
    // since the previous mark and must never be shown as a phase duration.
    if (entry.kind === "mark") continue;
    const row = ensure(entry.phase);
    const seconds = measuredSeconds(entry);
    // Keep an existing measurement if this row has none; never overwrite real
    // evidence with a missing value.
    if (seconds !== null) row.seconds = seconds;
  }

  const tokensByPhase = new Map<string, TokenBreakdown>();
  const modelsByPhase = new Map<string, Set<string>>();
  for (const entry of usage) {
    const total = tokensByPhase.get(entry.phase) ?? emptyBreakdown();
    const input = entry.input_tokens ?? 0;
    const output = entry.output_tokens ?? 0;
    const cacheRead = entry.cache_read_tokens ?? 0;
    const cacheWrite = entry.cache_write_tokens ?? 0;
    total.input += input;
    total.output += output;
    total.cacheRead += cacheRead;
    total.cacheWrite += cacheWrite;
    total.tokens += input + output + cacheRead + cacheWrite;
    tokensByPhase.set(entry.phase, total);
    if (entry.model) {
      const models = modelsByPhase.get(entry.phase) ?? new Set<string>();
      models.add(entry.model);
      modelsByPhase.set(entry.phase, models);
    }
  }

  for (const [phase, total] of tokensByPhase) {
    const row = ensure(phase);
    // A phase whose reported usage is entirely zero said nothing; rendering 0
    // would assert it was free.
    if (total.tokens > 0) {
      row.tokens = total;
      row.tokenScope = "phase";
    }
    row.models = [...(modelsByPhase.get(phase) ?? [])].sort();
  }

  return [...phases.values()].sort((a, b) => {
    const rank = phaseRank(a.phase) - phaseRank(b.phase);
    return rank !== 0 ? rank : a.phase.localeCompare(b.phase);
  });
}
