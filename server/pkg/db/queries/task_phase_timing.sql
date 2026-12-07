-- name: UpsertTaskPhaseTiming :exec
-- One row per (task, kind, phase). A re-report for the same task — the daemon
-- posting again after a retry, or a corrected measurement — overwrites rather
-- than accumulating, so a phase's time can never be double-counted.
INSERT INTO task_phase_timing (task_id, workspace_id, issue_id, kind, phase, phase_elapsed_ms, total_elapsed_ms, updated_at)
VALUES ($1, $2, sqlc.narg('issue_id'), $3, $4, $5, $6, now())
ON CONFLICT (task_id, kind, phase) DO UPDATE SET
    phase_elapsed_ms = EXCLUDED.phase_elapsed_ms,
    total_elapsed_ms = EXCLUDED.total_elapsed_ms,
    issue_id = EXCLUDED.issue_id,
    updated_at = now();

-- name: UpsertTaskPhaseUsage :exec
-- Same overwrite-not-accumulate rule as UpsertTaskUsage: the daemon reports a
-- phase's tokens as a delta it already accumulated, so re-posting the same
-- report must replace the row rather than add to it.
-- cost_usd_ticks is NULL when the provider reported no price for this phase,
-- which keeps "unpriced" distinct from "free".
INSERT INTO task_phase_usage (task_id, workspace_id, issue_id, phase, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd_ticks, updated_at)
VALUES ($1, $2, sqlc.narg('issue_id'), $3, $4, $5, $6, $7, $8, $9, sqlc.narg('cost_usd_ticks'), now())
ON CONFLICT (task_id, phase, provider, model) DO UPDATE SET
    input_tokens = EXCLUDED.input_tokens,
    output_tokens = EXCLUDED.output_tokens,
    cache_read_tokens = EXCLUDED.cache_read_tokens,
    cache_write_tokens = EXCLUDED.cache_write_tokens,
    cost_usd_ticks = EXCLUDED.cost_usd_ticks,
    issue_id = EXCLUDED.issue_id,
    updated_at = now();

-- name: ListTaskPhaseTimingByTaskIDs :many
-- Phase timings for exactly the runs a response is about. Only called with task
-- IDs selected through an authorized issue scope, so this cannot widen access.
-- Ordered by kind then phase so the client renders a stable breakdown.
SELECT task_id, kind, phase, phase_elapsed_ms, total_elapsed_ms
FROM task_phase_timing
WHERE task_id = ANY(sqlc.arg('task_ids')::uuid[])
ORDER BY task_id, kind, phase;

-- name: ListTaskPhaseUsageByTaskIDs :many
-- Per (task, phase, provider, model) token deltas for the same authorized runs.
-- The provider/model dimensions are preserved for the same reason task_usage
-- keeps them: cost is priced client-side from a per-model rate table, so a row
-- that had collapsed two models into one sum could no longer be priced.
SELECT task_id, phase, provider, model, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, cost_usd_ticks
FROM task_phase_usage
WHERE task_id = ANY(sqlc.arg('task_ids')::uuid[])
ORDER BY task_id, phase, model;
