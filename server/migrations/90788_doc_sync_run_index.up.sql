CREATE INDEX CONCURRENTLY IF NOT EXISTS doc_sync_run_source_started_idx ON doc_sync_run (source_id, started_at DESC);
