-- Per-run phase breakdown (MULT-17): the daemon's measured lifecycle marks,
-- the activity phases that partition a run's wall time, and the per-phase token
-- deltas.
--
-- Every row is a daemon measurement. A run that predates phase collection has
-- NO rows here, which is what lets the API answer "not reported" instead of
-- fabricating a zero breakdown — so nothing is backfilled.
--
-- No foreign keys (repo rule): workspace teardown (DeleteTaskBatch and the
-- workspace leaf sweep) and issue deletion remove these rows in application
-- code. issue_id is copied from the task so issue deletion can find them after
-- the legacy issue -> agent_task_queue cascade has run.
--
-- kind discriminates the two timing grains so a reader never has to guess:
--   'mark'    — a one-shot lifecycle boundary the daemon already logs
--               (claimed, prepare_started, ..., finished); phase_elapsed_ms is
--               the time since the previous recorded mark.
--   'activity'— a repeatable activity phase (prepare / waiting / reasoning /
--               tool / finalize); phase_elapsed_ms is the accumulated time in
--               that phase and total_elapsed_ms is the running total.
CREATE TABLE IF NOT EXISTS task_phase_timing (
    task_id          UUID NOT NULL,
    workspace_id     UUID NOT NULL,
    issue_id         UUID,
    kind             TEXT NOT NULL,
    phase            TEXT NOT NULL,
    phase_elapsed_ms BIGINT NOT NULL,
    total_elapsed_ms BIGINT NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (task_id, kind, phase)
);

-- Per (task, phase, provider, model) token consumption. The counters are deltas
-- attributed to the phase that was open when the backend's cumulative counters
-- advanced, so summing every row for a run reconstructs that run's own usage
-- total — which is what makes a per-phase split trustworthy rather than a
-- restatement of the run total.
--
-- cost_usd_ticks is the provider's own price for this phase's usage (1e-10 USD),
-- NULL when it reported none — same tri-state as task_usage, so an unpriced
-- phase is never rendered as free.
CREATE TABLE IF NOT EXISTS task_phase_usage (
    task_id            UUID NOT NULL,
    workspace_id       UUID NOT NULL,
    issue_id           UUID,
    phase              TEXT NOT NULL,
    provider           TEXT NOT NULL DEFAULT '',
    model              TEXT NOT NULL,
    input_tokens       BIGINT NOT NULL DEFAULT 0,
    output_tokens      BIGINT NOT NULL DEFAULT 0,
    cache_read_tokens  BIGINT NOT NULL DEFAULT 0,
    cache_write_tokens BIGINT NOT NULL DEFAULT 0,
    cost_usd_ticks     BIGINT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (task_id, phase, provider, model)
);
